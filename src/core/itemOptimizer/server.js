import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { StableRoster } from '../stableRoster.js';
import { DEFAULT_TIER, LANE_LABELS, laneFromPosition, selectCandidates, TIERS } from './buildSources.js';
import { analyzeState, PickHold } from './analysis.js';
import { restoreGame } from './gameLog.js';
import { summarizeLiveGame } from './liveState.js';
import { reviewGame, reviewSummary, wholeContext } from './review.js';
import { compareBuild, sandboxItems } from './sandbox.js';
import { SquadBuilds } from './squadBuilds.js';

export const OPTIMIZER_PORT = 47633;
const LIVE_TTL_MS = 1500;
const ANALYSIS_TTL_MS = 2000;
const PAGE_SCRIPTS = ['optimizer.js', 'ui.js', 'live.js', 'builds.js', 'games.js', 'chart.js', 'sandbox.js', 'alerts.js'];
const MAX_REVIEWS = 12;
const GAME_LIST_TTL_MS = 60_000;
// A review without the result or without the stat site is tried again.
const REVIEW_RETRY_MS = 60_000;
// League can miss a single look. That is not the end of the game.
const DROPOUT_MS = 10_000;
const MAX_HOLDS = 8;
const PAGE_FILES = Object.freeze({
  '/': ['index.html', 'text/html; charset=utf-8'],
  ...Object.fromEntries(PAGE_SCRIPTS.map((name) => [`/${name}`, [name, 'text/javascript; charset=utf-8']])),
  '/optimizer.css': ['optimizer.css', 'text/css; charset=utf-8']
});
const CONTENT_POLICY = "default-src 'self'; img-src 'self' https://ddragon.leagueoflegends.com; " +
  "script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// The Item Optimizer page, served to the user's own browser. It listens on
// this computer only and answers read-only requests.
export class OptimizerServer {
  constructor({ pageDirectory, builds, staticData, abilities = null, readGame, readTracked = () => null, readTrend = () => [], games = null, port = OPTIMIZER_PORT, log = () => {} }) {
    this.pageDirectory = pageDirectory;
    this.builds = builds;
    this.staticData = staticData;
    this.abilities = abilities;
    this.readGame = readGame;
    this.readTracked = readTracked;
    this.readTrend = readTrend;
    // Saved games: { list(), log(ids), summary(id) }.
    this.games = games;
    this.reviews = new Map();
    this.analyses = new Map();
    this.port = port;
    this.log = log;
    this.server = null;
    this.starting = null;
    this.url = null;
    this.live = { at: 0, request: null, data: null };
    // One per rank bracket and role, so two tabs do not disturb each other.
    this.holds = new Map();
    this.roster = { time: -Infinity, names: new StableRoster() };
    this.squads = new SquadBuilds(builds);
    // The last look at the running game, and at reviewed ones, for the sandbox.
    this.contexts = new Map();
  }

  start() {
    if (this.url) return Promise.resolve(this.url);
    if (!this.starting) {
      this.starting = this.listen(this.port)
        .catch((error) => {
          if (error.code !== 'EADDRINUSE') throw error;
          return this.listen(0);
        })
        .then((server) => {
          this.server = server;
          this.url = `http://127.0.0.1:${server.address().port}/`;
          this.log(`Item optimizer: page available at ${this.url}`);
          return this.url;
        })
        .finally(() => { this.starting = null; });
    }
    return this.starting;
  }

  listen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((request, response) => { void this.handle(request, response); });
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        server.on('error', (error) => this.log(`Item optimizer: server error (${error.message}).`, 'warn'));
        resolve(server);
      });
    });
  }

  stop() {
    const server = this.server;
    this.server = null;
    this.url = null;
    if (!server) return Promise.resolve();
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  }

  // A page on another site must not be able to read this one, even by
  // pointing its own host name at this computer.
  allowed(request) {
    const port = this.server?.address()?.port;
    const host = String(request.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
    const origin = request.headers.origin;
    if (origin && origin !== `http://${host}`) return false;
    return request.headers['sec-fetch-site'] !== 'cross-site';
  }

  async handle(request, response) {
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    const send = (status, type, body) => {
      response.writeHead(status, { ...headers, 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const json = (status, value) => send(status, 'application/json; charset=utf-8', JSON.stringify(value));
    try {
      if (!this.allowed(request)) throw new RequestError(403, 'Not allowed.');
      if (request.method !== 'GET' && request.method !== 'HEAD') throw new RequestError(405, 'Read-only.');
      const url = new URL(request.url, 'http://127.0.0.1');
      const page = PAGE_FILES[url.pathname];
      if (page) {
        headers['Content-Security-Policy'] = CONTENT_POLICY;
        return send(200, page[1], fs.readFileSync(path.join(this.pageDirectory, page[0])));
      }
      if (url.pathname === '/api/options') return json(200, await this.options());
      if (url.pathname === '/api/live') return json(200, await this.liveState());
      if (url.pathname === '/api/build') return json(200, await this.build(url.searchParams));
      if (url.pathname === '/api/analysis') return json(200, await this.analysis(url.searchParams));
      if (url.pathname === '/api/whatif') return json(200, await this.whatIf(url.searchParams));
      if (url.pathname === '/api/games') return json(200, await this.savedGames());
      if (url.pathname === '/api/review') return json(200, await this.review(url.searchParams));
      throw new RequestError(404, 'Not found.');
    } catch (error) {
      if (!(error instanceof RequestError)) this.log(`Item optimizer: request failed (${error.message}).`, 'warn');
      if (response.headersSent) response.destroy();
      else json(error.status || 502, { error: error.message });
    }
  }

  async options() {
    const data = await this.staticData.get();
    return {
      version: data.version,
      champions: data.champions,
      itemIcons: data.itemIcons,
      championIcons: data.championIcons,
      lanes: Object.entries(LANE_LABELS).map(([id, label]) => ({ id, label })),
      tiers: Object.entries(TIERS).map(([id, tier]) => ({ id, label: tier.label })),
      defaultTier: DEFAULT_TIER,
      items: sandboxItems(data)
    };
  }

  async liveState() {
    const now = Date.now();
    if (!this.live.request && now - this.live.at >= LIVE_TTL_MS) {
      this.live.request = Promise.all([this.readGame(), this.staticData.get().catch(() => null)])
        .then(([game, data]) => {
          const steady = this.steadyNames(game);
          return { game: steady, state: summarizeLiveGame(steady, data?.champions), seen: Date.now() };
        })
        .catch(() => (this.live.data?.inGame && Date.now() - this.live.seen < DROPOUT_MS ? { game: this.live.game, state: this.live.data, seen: this.live.seen }
          : { game: null, state: { inGame: false }, seen: 0 }))
        .then(({ game, state, seen }) => { Object.assign(this.live, { data: state, game, seen, at: Date.now() }); })
        .finally(() => { this.live.request = null; });
    }
    if (this.live.request) await this.live.request;
    return this.live.data;
  }

  // Viego, Neeko and Gnar keep their own name while they are transformed.
  steadyNames(game) {
    const time = game?.gameData?.gameTime;
    if (!Array.isArray(game?.allPlayers) || !Number.isFinite(time)) return game;
    if (time < this.roster.time) this.roster.names = new StableRoster();
    this.roster.time = time;
    return { ...game, allPlayers: this.roster.names.apply(game.allPlayers, time) };
  }

  holdFor(key) {
    if (!this.holds.has(key)) this.holds.set(key, new PickHold());
    while (this.holds.size > MAX_HOLDS) this.holds.delete(this.holds.keys().next().value);
    return this.holds.get(key);
  }

  // Several tabs asking at once share one calculation.
  analysis(params) {
    const key = `${params.get('lane') || ''}|${params.get('tier') || ''}`;
    const saved = this.analyses.get(key);
    if (saved && Date.now() - saved.at < ANALYSIS_TTL_MS) return saved.result;
    const result = this.analyze(params);
    this.analyses.set(key, { at: Date.now(), result });
    result.catch(() => this.analyses.delete(key));
    return result;
  }

  // The game data with the ability formulas of `champion`. Those of `others`
  // follow in the background.
  async dataWithAbilities(data, champion, others = []) {
    if (!this.abilities) return data;
    for (const other of others) void this.abilities.load(other, data.version);
    await this.abilities.load(champion, data.version);
    return { ...data, abilities: this.abilities.table };
  }

  // Every candidate item for the champion in the running game, valued
  // against that game.
  async analyze(params) {
    const names = await this.staticData.get();
    const state = await this.liveState();
    const game = this.live.game;
    const me = state?.inGame ? state.me : null;
    if (!me?.championId) {
      this.contexts.delete('live');
      return { inGame: false };
    }
    const data = await this.dataWithAbilities(names, { id: me.championId, alias: me.alias },
      state.allies.filter((ally) => ally.championId && ally.alias).map((ally) => ({ id: ally.championId, alias: ally.alias })));
    const lane = params.get('lane') || me.lane || null;
    const tier = params.get('tier') || DEFAULT_TIER;
    let build = null;
    try {
      build = await this.builds.get({ championId: me.championId, alias: me.alias, lane, mode: state.mode, tier });
    } catch (error) {
      if (/^Unknown /.test(error.message)) throw new RequestError(400, error.message);
    }
    let tracked = null;
    try { tracked = this.readTracked() || null; } catch { /* Tracking is off or between games. */ }
    const opponent = state.mode === 'ranked' && me.lane
      ? state.enemies.find((enemy) => enemy.lane === me.lane && enemy.championId) : null;
    const matchup = opponent ? await this.builds.matchup({ championId: me.championId, alias: me.alias,
      vsChampionId: opponent.championId, vsAlias: opponent.alias, lane: me.lane, vsLane: opponent.lane, tier })
      .catch(() => null) : null;
    const squad = (player) => this.squads.get(player, { mode: state.mode, tier });
    const result = analyzeState({ state, game, tracked, data, build, matchup, opponent, hold: this.holdFor(`${lane || ''}|${tier}`), squad });
    if (!result) return { inGame: true, ready: false };
    this.contexts.set('live', result.context);
    return { inGame: true, ready: true, gameTime: state.gameTime, champion: { id: me.championId, name: me.name }, trend: this.trend(), ...result.view };
  }

  // A made-up build against the running game, or against a saved one.
  async whatIf(params) {
    const data = await this.staticData.get();
    const id = params.get('game') || 'live';
    let context = this.contexts.get(id);
    if (!context && id !== 'live') {
      await this.review(params);
      context = this.contexts.get(id);
    }
    if (!context) throw new RequestError(404, id === 'live' ? 'No game is running.' : 'This game was saved without the details a comparison needs.');
    const items = (params.get('items') || '').split(',').filter(Boolean).map(Number);
    if (items.length > 6 || items.some((item) => !data.items[item])) throw new RequestError(400, 'Unknown items.');
    return compareBuild({ context, items, data });
  }

  trend() {
    try { return this.readTrend() || []; } catch { return []; }
  }

  championNamed(data, name) {
    const wanted = String(name || '').toLowerCase();
    return data.champions.find((champion) => champion.name.toLowerCase() === wanted || champion.alias.toLowerCase() === wanted) || null;
  }

  // Reading every saved game takes a moment, so clicking through them does it once.
  gameList() {
    if (!this.games) return [];
    if (!this.listed || Date.now() - this.listed.at > GAME_LIST_TTL_MS) this.listed = { at: Date.now(), games: this.games.list() };
    return this.listed.games;
  }

  async savedGames() {
    const data = await this.staticData.get();
    this.listed = null;
    return { games: this.gameList().map((game) => ({ id: game.id, startedAt: game.startedAt, champion: this.championNamed(data, game.champion)?.name ?? game.champion ?? null,
      detail: game.recordings.some((part) => this.games.has(part.id)) })).filter((game) => game.champion) };
  }

  // A saved game does not change, so its review is worked out once.
  async review(params) {
    const id = params.get('game');
    const game = this.gameList().find((entry) => entry.id === id);
    if (!game) throw new RequestError(404, 'This game is not saved here.');
    const data = await this.staticData.get();
    const key = `${id}|${data.effectsLoaded}|${params.get('tier') || ''}`;
    const saved = this.reviews.get(key);
    if (saved && Date.now() < saved.until) return saved.result;
    const entry = { id, until: Infinity, result: this.reviewOf(game, data, params.get('tier') || DEFAULT_TIER) };
    this.reviews.set(key, entry);
    entry.result.then(({ complete }) => { if (!complete) entry.until = Date.now() + REVIEW_RETRY_MS; }, () => this.reviews.delete(key));
    while (this.reviews.size > MAX_REVIEWS) {
      const [oldest, { id: gone }] = this.reviews.entries().next().value;
      this.reviews.delete(oldest);
      if (![...this.reviews.values()].some((other) => other.id === gone)) this.contexts.delete(gone);
    }
    return entry.result;
  }

  async reviewOf(game, names, tier) {
    const log = this.games.log(game.recordings.map((part) => part.id));
    const moment = log && (log.visits[0] || log.end);
    const summary = moment ? null : this.games.summary(game.id);
    if (!moment && !summary) throw new RequestError(404, 'This game has nothing to review.');
    const state = moment ? summarizeLiveGame(restoreGame(moment.game), names.champions) : null;
    const own = summary?.gold?.teams?.flatMap((team) => team.players).find((player) => player.you);
    const champion = state?.me?.championId ? names.champions.find((entry) => entry.id === state.me.championId) : this.championNamed(names, game.champion);
    if (!champion) throw new RequestError(404, 'The champion of this game is unknown.');
    const data = await this.dataWithAbilities(names, champion);
    const mode = state ? state.mode : summary.healing?.aram === false || own?.position ? 'ranked' : 'aram';
    const lane = state ? state.me.lane : laneFromPosition(own?.position);
    let build = null;
    try { build = await this.builds.get({ championId: champion.id, alias: champion.alias, lane, mode, tier }); } catch { /* Items are then compared without the site. */ }
    const review = moment ? reviewGame({ log, data, build }) : reviewSummary({ summary, champion, data, build, mode });
    if (!review) throw new RequestError(404, 'There was too little fighting in this game to review it.');
    const context = log?.end ? wholeContext({ end: log.end, data, build }) : null;
    if (context) this.contexts.set(game.id, context);
    const team = moment?.game.players.find((player) => player.you)?.team;
    const mine = log?.result?.players.find((player) => player.championId === champion.id && (!team || player.team === team));
    return { id: game.id, startedAt: game.startedAt, champion: { id: champion.id, name: champion.name }, mode,
      modeLabel: state?.modeLabel ?? (mode === 'aram' ? 'ARAM' : 'Summoner\u2019s Rift'), lane,
      win: mine ? mine.win : null, duration: log?.result?.duration ?? log?.end?.time ?? summary?.gameTime ?? null,
      names: Object.fromEntries((review.trips || []).flatMap((trip) => trip.bought).map((item) => [item, data.items[item]?.name ?? `Item ${item}`])),
      points: log?.points ?? [], complete: !!build && (!log || !!log.result), rough: false, sandbox: context ? context.me.owned.filter((item) => data.items[item] && !data.items[item].minor) : null, ...review };
  }

  async build(params) {
    const data = await this.staticData.get();
    const championId = Number(params.get('champion'));
    const champion = data.champions.find((entry) => entry.id === championId);
    if (!champion) throw new RequestError(400, 'Unknown champion.');
    let build;
    try {
      build = await this.builds.get({ championId, alias: champion.alias, lane: params.get('lane'),
        mode: params.get('mode') || 'ranked', tier: params.get('tier') || DEFAULT_TIER });
    } catch (error) {
      throw new RequestError(/^Unknown /.test(error.message) ? 400 : 502, error.message);
    }
    const describe = (id) => {
      const item = data.items[id];
      return item ? { name: item.name, cost: item.cost } : { name: `Item ${id}`, cost: null };
    };
    const named = (row) => ({ ...row, ...describe(row.id) });
    const finished = (id) => !data.items[id] || data.items[id].finished;
    return {
      ...build,
      champion: { id: champion.id, name: champion.name },
      tierLabel: build.mode === 'aram' ? 'All ranks' : TIERS[build.tier]?.label,
      candidates: selectCandidates(build, { isFinished: finished }).map(named),
      slots: build.slots.map((rows) => rows.filter((row) => finished(row.id)).slice(0, 8).map(named)),
      boots: build.boots.filter((row) => !data.items[row.id] || data.items[row.id].boots).slice(0, 6).map(named),
      starting: build.starting.slice(0, 4).map((set) => ({ ...set, items: set.ids.map((id) => ({ id, ...describe(id) })) })),
      items: undefined
    };
  }
}

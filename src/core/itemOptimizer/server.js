import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DEFAULT_TIER, LANE_LABELS, selectCandidates, TIERS } from './buildSources.js';
import { evaluateItems, MIN_INCOMING, MIN_OUTGOING } from './engine.js';
import { buildContext, engineItem } from './gameContext.js';
import { COUNTER_ITEMS } from './itemEffects.js';
import { summarizeLiveGame } from './liveState.js';

export const OPTIMIZER_PORT = 47633;
const LIVE_TTL_MS = 1500;
const ANALYSIS_TTL_MS = 2000;
// Counter items only join when they fit the champion's build: no Ability
// Power items for Attack Damage champions, and the other way round.
const LEAN_AP_ONLY = 0.7;
const LEAN_AD_ONLY = 0.3;
const MATCHUP_MIN_GAMES = 30;
const PAGE_FILES = Object.freeze({
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/optimizer.js': ['optimizer.js', 'text/javascript; charset=utf-8'],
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
  constructor({ pageDirectory, builds, staticData, readGame, readTracked = () => null, port = OPTIMIZER_PORT, log = () => {} }) {
    this.pageDirectory = pageDirectory;
    this.builds = builds;
    this.staticData = staticData;
    this.readGame = readGame;
    this.readTracked = readTracked;
    this.analyses = new Map();
    this.port = port;
    this.log = log;
    this.server = null;
    this.starting = null;
    this.url = null;
    this.live = { at: 0, request: null, data: null };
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
      lanes: Object.entries(LANE_LABELS).map(([id, label]) => ({ id, label })),
      tiers: Object.entries(TIERS).map(([id, tier]) => ({ id, label: tier.label })),
      defaultTier: DEFAULT_TIER
    };
  }

  async liveState() {
    const now = Date.now();
    if (!this.live.request && now - this.live.at >= LIVE_TTL_MS) {
      this.live.request = Promise.all([this.readGame(), this.staticData.get().catch(() => null)])
        .then(([game, data]) => ({ game, state: summarizeLiveGame(game, data?.champions) }))
        .catch(() => ({ game: null, state: { inGame: false } }))
        .then(({ game, state }) => { this.live.data = state; this.live.game = game; this.live.at = Date.now(); })
        .finally(() => { this.live.request = null; });
    }
    if (this.live.request) await this.live.request;
    return this.live.data;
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

  // Every candidate item for the champion in the running game, valued
  // against that game.
  async analyze(params) {
    const data = await this.staticData.get();
    const state = await this.liveState();
    const game = this.live.game;
    const me = state?.inGame ? state.me : null;
    if (!me?.championId) return { inGame: false };
    const lane = params.get('lane') || me.lane || null;
    const tier = params.get('tier') || DEFAULT_TIER;
    const finished = (id) => !data.items[id] || data.items[id].finished;
    let build = null;
    try {
      build = await this.builds.get({ championId: me.championId, alias: me.alias, lane, mode: state.mode, tier });
    } catch (error) {
      if (/^Unknown /.test(error.message)) throw new RequestError(400, error.message);
    }
    const site = build ? selectCandidates(build, { isFinished: finished }) : [];
    let tracked = null;
    try { tracked = this.readTracked() || null; } catch { /* Tracking is off or between games. */ }
    const context = buildContext({ game, tracked, staticData: data, candidates: site });
    if (!context) return { inGame: true, ready: false };

    const rows = new Map(site.map((row) => [row.id, { site: row, counter: COUNTER_ITEMS[row.id] || null }]));
    const available = state.mode === 'aram' ? 'aram' : 'rift';
    for (const [key, label] of Object.entries(COUNTER_ITEMS)) {
      const id = Number(key);
      const item = data.items[id];
      if (rows.has(id) || !item?.finished || !item[available]) continue;
      const stats = item.stats || {};
      const magic = stats.ap > 0 || stats.magicPen > 0 || stats.magicPenPct > 0;
      const physical = stats.ad > 0 || stats.lethality > 0 || stats.crit > 0 || stats.armorPenPct > 0;
      if ((magic && !physical && context.apLean < LEAN_AD_ONLY) || (physical && !magic && context.apLean > LEAN_AP_ONLY)) continue;
      rows.set(id, { site: null, counter: label });
    }

    const opponent = state.mode === 'ranked' && me.lane
      ? state.enemies.find((enemy) => enemy.lane === me.lane && enemy.championId) : null;
    const matchup = opponent ? await this.builds.matchup({ championId: me.championId, alias: me.alias,
      vsChampionId: opponent.championId, vsAlias: opponent.alias, lane: me.lane, vsLane: opponent.lane, tier })
      .catch(() => null) : null;
    const versus = new Map((matchup?.items || []).map((row) => [row.id, row]));

    const engineItems = [...rows.keys()].map((id) => engineItem(id, data)).filter(Boolean);
    const items = evaluateItems(engineItems, context).map((result) => {
      const row = rows.get(result.id);
      const against = versus.get(result.id);
      return { ...result, name: data.items[result.id].name, counter: row.counter,
        site: row.site && { winRate: row.site.winRate, pickRate: row.site.pickRate, games: row.site.games,
          slot: row.site.slot, minute: row.site.minute ?? null },
        matchup: against && against.games >= MATCHUP_MIN_GAMES ? { winRate: against.winRate, games: against.games } : null };
    });
    return {
      inGame: true, ready: true, tracking: context.tracked,
      champion: { id: me.championId, name: me.name },
      opponent: matchup ? { name: opponent.name, games: matchup.games } : null,
      basis: context.basis,
      sample: { dealt: Math.round(context.outgoingTotal), taken: Math.round(context.incomingTotal),
        minDealt: MIN_OUTGOING, minTaken: MIN_INCOMING },
      effectNumbers: data.effectsLoaded ? 'game' : 'built-in',
      items
    };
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

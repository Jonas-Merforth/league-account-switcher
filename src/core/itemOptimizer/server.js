import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DEFAULT_TIER, LANE_LABELS, selectCandidates, TIERS } from './buildSources.js';
import { summarizeLiveGame } from './liveState.js';

export const OPTIMIZER_PORT = 47633;
const LIVE_TTL_MS = 1500;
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
  constructor({ pageDirectory, builds, staticData, readGame, port = OPTIMIZER_PORT, log = () => {} }) {
    this.pageDirectory = pageDirectory;
    this.builds = builds;
    this.staticData = staticData;
    this.readGame = readGame;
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
        .then(([game, data]) => summarizeLiveGame(game, data?.champions))
        .catch(() => ({ inGame: false }))
        .then((state) => { this.live.data = state; this.live.at = Date.now(); })
        .finally(() => { this.live.request = null; });
    }
    if (this.live.request) await this.live.request;
    return this.live.data;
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

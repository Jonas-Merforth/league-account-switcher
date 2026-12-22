import { fetchJson as defaultFetchJson } from './httpJson.js';
import {
  effectiveRequest, LANES, lolalyticsMatchupUrl, lolalyticsUrl, MODES, parseLolalytics, parseLolalyticsMatchup, parseUgg,
  TIERS, uggUrl
} from './buildSources.js';

export const BUILD_FRESH_MS = 6 * 60 * 60 * 1000;
export const BUILD_RETRY_MS = 2 * 60 * 1000;
// Below this a new patch (or a rare pick) is too thin to trust, so the last
// 30 days are used instead.
export const BUILD_MIN_GAMES = 500;
const UGG_PATCHES = 'https://static.bigbrain.gg/assets/lol/riot_patch_update/prod/ugg/patches.json';
const UGG_VERSIONS = 'https://static.bigbrain.gg/assets/lol/riot_patch_update/prod/ugg/ugg-api-versions.json';
const UGG_PATCH_TTL_MS = 60 * 60 * 1000;

export function normalizeBuildRequest({ championId, alias, lane, mode, tier } = {}) {
  const id = Number(championId);
  if (!Number.isInteger(id) || id <= 0 || id > 100_000) throw new Error('Unknown champion.');
  if (typeof alias !== 'string' || !/^[A-Za-z0-9]{1,40}$/.test(alias)) throw new Error('Unknown champion.');
  if (!MODES.includes(mode)) throw new Error('Unknown game mode.');
  // No lane means the champion's most played one.
  const auto = lane === null || lane === undefined || lane === '' || lane === 'auto';
  if (mode !== 'aram' && !auto && !LANES.includes(lane)) throw new Error('Unknown role.');
  if (mode !== 'aram' && !Object.hasOwn(TIERS, tier)) throw new Error('Unknown rank bracket.');
  return { championId: id, alias, ...effectiveRequest({ lane: auto ? null : lane, mode, tier }) };
}

const cacheName = ({ championId, mode, lane, tier }) => `build-${championId}-${mode}-${lane || 'any'}-${tier}`;

// Per-champion build statistics: Lolalytics first, U.GG when that fails, and
// the last saved answer when neither can be reached.
export class BuildDataService {
  constructor({ cache, fetchJson = defaultFetchJson, now = Date.now, log = () => {} }) {
    this.cache = cache;
    this.fetchJson = fetchJson;
    this.now = now;
    this.log = log;
    this.memory = new Map();
    this.pending = new Map();
    this.uggPatch = null;
    this.failed = new Map();
  }

  async get(input) {
    const request = normalizeBuildRequest(input);
    const name = cacheName(request);
    const saved = this.memory.get(name) || this.cache.read(name);
    if (saved?.fetchedAt && this.now() - saved.fetchedAt < BUILD_FRESH_MS) {
      this.memory.set(name, saved);
      return saved;
    }
    // Sites that just failed are left alone for a moment.
    if (this.now() - (this.failed.get(name) ?? -Infinity) < BUILD_RETRY_MS) return this.withoutSites(saved);
    if (!this.pending.has(name)) {
      this.pending.set(name, this.load(request, saved).finally(() => this.pending.delete(name)));
    }
    return this.pending.get(name);
  }

  withoutSites(saved) {
    if (saved?.fetchedAt) return { ...saved, stale: true, notice: 'The stat sites could not be reached. Showing the last saved numbers.' };
    throw new Error('Build data is unavailable right now. Lolalytics and U.GG could not be reached.');
  }

  async load(request, saved) {
    const name = cacheName(request);
    const failures = [];
    for (const [label, read] of [['Lolalytics', () => this.fromLolalytics(request)], ['U.GG', () => this.fromUgg(request)]]) {
      try {
        const build = { ...await read(), fetchedAt: this.now() };
        if (failures.length) build.notice = `${failures[0].label} could not be reached, so these numbers come from ${label}.`;
        this.memory.set(name, build);
        this.cache.write(name, build);
        return build;
      } catch (error) {
        failures.push({ label, message: error.message });
        this.log(`Item optimizer: ${label} build data failed (${error.message}).`, 'warn');
      }
    }
    this.failed.set(name, this.now());
    return this.withoutSites(saved);
  }

  // Builds against one lane opponent, or null. They are an extra: a missing
  // or unreadable answer is remembered for a while and never an error.
  async matchup({ championId, alias, vsChampionId, vsAlias, lane, vsLane, tier }) {
    const request = normalizeBuildRequest({ championId, alias, lane, mode: 'ranked', tier });
    const opponent = normalizeBuildRequest({ championId: vsChampionId, alias: vsAlias, lane: vsLane, mode: 'ranked', tier });
    if (!request.lane || !opponent.lane) return null;
    const name = `matchup-${request.championId}-${opponent.championId}-${request.lane}-${opponent.lane}-${request.tier}`;
    const saved = this.memory.get(name) || this.cache.read(name);
    if (saved?.fetchedAt && this.now() - saved.fetchedAt < BUILD_FRESH_MS) {
      this.memory.set(name, saved);
      return saved.missing ? null : saved;
    }
    if (!this.pending.has(name)) {
      this.pending.set(name, (async () => {
        let build;
        try {
          const json = await this.fetchJson(lolalyticsMatchupUrl({ alias: request.alias, vsAlias: opponent.alias,
            lane: request.lane, vsLane: opponent.lane, tier: request.tier }));
          build = { ...parseLolalyticsMatchup(json, { ...request, vsChampionId: opponent.championId }), fetchedAt: this.now() };
          this.cache.write(name, build);
        } catch (error) {
          this.log(`Item optimizer: matchup build data failed (${error.message}).`, 'warn');
          build = { missing: true, fetchedAt: this.now() };
        }
        this.memory.set(name, build);
        return build.missing ? null : build;
      })().finally(() => this.pending.delete(name)));
    }
    return this.pending.get(name);
  }

  async fromLolalytics(request) {
    const current = parseLolalytics(await this.fetchJson(lolalyticsUrl(request)), request);
    if (current.games >= BUILD_MIN_GAMES) return current;
    try {
      const month = parseLolalytics(await this.fetchJson(lolalyticsUrl({ ...request, patch: 30 })), request);
      if (month.games > current.games) return { ...month, patch: current.patch, window: 'last 30 days' };
    } catch { /* The thin current-patch numbers are still an answer. */ }
    return current;
  }

  async uggPatches() {
    if (this.uggPatch && this.now() - this.uggPatch.at < UGG_PATCH_TTL_MS) return this.uggPatch;
    const [patches, versions] = await Promise.all([this.fetchJson(UGG_PATCHES), this.fetchJson(UGG_VERSIONS)]);
    const list = (Array.isArray(patches) ? patches : []).filter((patch) => /^\d+_\d+$/.test(patch)).slice(0, 2);
    if (!list.length) throw new Error('no patch listed');
    this.uggPatch = { at: this.now(), list: list.map((patch) => ({ patch,
      version: /^\d+\.\d+\.\d+$/.test(versions?.[patch]?.items) ? versions[patch].items : '1.5.0' })) };
    return this.uggPatch;
  }

  // A patch that just went live has no file yet, so the previous one is next.
  async fromUgg(request) {
    const { list } = await this.uggPatches();
    let failure;
    for (const { patch, version } of list) {
      try {
        const json = await this.fetchJson(uggUrl({ championId: request.championId, mode: request.mode, patch, version }));
        return parseUgg(json, { ...request, patch });
      } catch (error) { failure = error; }
    }
    throw failure;
  }
}

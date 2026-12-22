// Ability formulas per champion, from CommunityDragon's mirror of the game
// files. Read once per game version and champion, and kept on disk.

import { abilityFormulas } from './abilityFormulas.js';
import { fetchJson as defaultFetchJson } from './httpJson.js';

const MIRROR = 'https://raw.communitydragon.org/latest';
// Bumped when the saved shape changes, so an old file is not read as new.
const CACHE_VERSION = 1;
const RETRY_MS = 2 * 60 * 1000;
// The mirror can be a day behind a new patch, so its files are read again.
const REFRESH_MS = 2 * 24 * 60 * 60 * 1000;
const SAFE_ALIAS = /^[a-z0-9]{1,40}$/i;

export class AbilityData {
  constructor({ cache, fetchJson = defaultFetchJson, now = Date.now }) {
    this.cache = cache;
    this.fetchJson = fetchJson;
    this.now = now;
    // By champion id, as the engine reads them.
    this.table = {};
    this.entries = new Map();
  }
  // Resolves once the champion's formulas are there or known to be missing.
  // Saved ones are used right away and refreshed in the background.
  async load(champion, version) {
    const id = Number(champion?.id);
    if (!Number.isInteger(id) || id <= 0 || !SAFE_ALIAS.test(champion.alias || '')) return;
    let entry = this.entries.get(id);
    if (!entry) {
      const saved = this.cache.read(this.nameOf(id));
      entry = { version: saved?.version ?? null, at: saved?.at ?? 0, triedAt: -Infinity, request: null };
      if (saved?.formulas) this.table[id] = saved.formulas;
      this.entries.set(id, entry);
    }
    const now = this.now();
    const stale = entry.version !== version || now - entry.at > REFRESH_MS;
    if (stale && !entry.request && now - entry.triedAt >= RETRY_MS) {
      entry.triedAt = now;
      entry.request = this.fetch(champion).then((formulas) => {
        this.table[id] = formulas;
        Object.assign(entry, { version, at: this.now() });
        this.cache.write(this.nameOf(id), { version, at: entry.at, formulas });
      }).catch(() => { /* The engine has a typical growth to go on with. */ }).finally(() => { entry.request = null; });
    }
    if (!this.table[id] && entry.request) await entry.request;
  }
  nameOf(id) { return `abilities-v${CACHE_VERSION}-${id}`; }
  async fetch(champion) {
    const folder = champion.alias.toLowerCase();
    const [client, game] = await Promise.all([
      this.fetchJson(`${MIRROR}/plugins/rcp-be-lol-game-data/global/default/v1/champions/${champion.id}.json`),
      this.fetchJson(`${MIRROR}/game/data/characters/${folder}/${folder}.bin.json`)
    ]);
    const formulas = abilityFormulas(client, game);
    if (!Object.keys(formulas).length) throw new Error('no ability formulas found');
    return formulas;
  }
}

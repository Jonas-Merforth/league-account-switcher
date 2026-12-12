import { fetchJson as defaultFetchJson } from './httpJson.js';

const DDRAGON = 'https://ddragon.leagueoflegends.com';
const REFRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const SUMMONERS_RIFT = '11';
const HOWLING_ABYSS = '12';

export function championList(json) {
  const champions = [];
  for (const entry of Object.values(json?.data || {})) {
    const id = Number(entry?.key);
    if (!Number.isInteger(id) || id <= 0 || typeof entry.id !== 'string' || typeof entry.name !== 'string') continue;
    champions.push({ id, alias: entry.id, name: entry.name });
  }
  return champions.sort((a, b) => a.name.localeCompare(b.name));
}

// `finished` marks items that take a build slot for good: no upgrade path,
// not boots, a consumable or a trinket.
export function itemTable(json) {
  const items = {};
  for (const [key, entry] of Object.entries(json?.data || {})) {
    const id = Number(key);
    if (!Number.isInteger(id) || id <= 0 || typeof entry?.name !== 'string') continue;
    const tags = Array.isArray(entry.tags) ? entry.tags : [];
    const cost = Number(entry.gold?.total) || 0;
    const boots = tags.includes('Boots');
    const finished = entry.gold?.purchasable !== false && !entry.into?.length && !boots &&
      !tags.includes('Consumable') && !tags.includes('Trinket') && cost >= 1500;
    items[id] = { name: entry.name.replace(/<[^>]*>/g, ''), cost, boots, finished,
      rift: entry.maps?.[SUMMONERS_RIFT] !== false, aram: entry.maps?.[HOWLING_ABYSS] !== false };
  }
  return items;
}

// Champion and item names from Riot's Data Dragon, refreshed a few times a
// day and kept on disk for when it cannot be reached.
export class StaticData {
  constructor({ cache, fetchJson = defaultFetchJson, now = Date.now }) {
    this.cache = cache;
    this.fetchJson = fetchJson;
    this.now = now;
    this.data = null;
    this.checkedAt = 0;
    this.request = null;
  }
  async get() {
    if (!this.data) this.data = this.cache.read('static');
    const age = this.now() - this.checkedAt;
    if (this.data && age < REFRESH_MS) return this.data;
    if (!this.request) {
      this.request = this.load().then((data) => {
        this.data = data;
        this.checkedAt = this.now();
        this.cache.write('static', data);
      }).catch((error) => {
        // Try again soon, and keep serving what is on disk.
        this.checkedAt = this.now() - REFRESH_MS + RETRY_MS;
        if (!this.data) throw new Error(`Item and champion names are unavailable (${error.message}).`);
      }).finally(() => { this.request = null; });
    }
    await this.request;
    return this.data;
  }
  async load() {
    const versions = await this.fetchJson(`${DDRAGON}/api/versions.json`);
    const version = Array.isArray(versions) ? versions.find((entry) => /^\d+\.\d+\.\d+$/.test(entry)) : null;
    if (!version) throw new Error('no game version listed');
    if (this.data?.version === version) return this.data;
    const [champions, items] = await Promise.all([
      this.fetchJson(`${DDRAGON}/cdn/${version}/data/en_US/champion.json`),
      this.fetchJson(`${DDRAGON}/cdn/${version}/data/en_US/item.json`)
    ]);
    const data = { version, champions: championList(champions), items: itemTable(items),
      itemIcons: `${DDRAGON}/cdn/${version}/img/item/` };
    if (!data.champions.length || !Object.keys(data.items).length) throw new Error('empty game data');
    return data;
  }
}

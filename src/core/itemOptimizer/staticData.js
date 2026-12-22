import { fetchJson as defaultFetchJson } from './httpJson.js';
import { effectValuesFromGameData, itemGroupsFromGameData } from './itemEffects.js';
import { hasItemEffect, parseItemStats } from './itemStats.js';

const DDRAGON = 'https://ddragon.leagueoflegends.com';
// CommunityDragon mirrors the game's own item file, which holds the exact
// numbers behind item effects.
const GAME_ITEMS = 'https://raw.communitydragon.org/latest/game/items.cdtb.bin.json';
const GAME_ITEMS_MAX_BYTES = 64 * 1024 * 1024;
// Bumped when the saved shape changes, so an old file is not read as new.
const CACHE_NAME = 'static-v5';
const REFRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const SUMMONERS_RIFT = '11';
const HOWLING_ABYSS = '12';

export function championList(json) {
  const champions = [];
  for (const entry of Object.values(json?.data || {})) {
    const id = Number(entry?.key);
    if (!Number.isInteger(id) || id <= 0 || typeof entry.id !== 'string' || typeof entry.name !== 'string') continue;
    champions.push({ id, alias: entry.id, name: entry.name,
      roles: (Array.isArray(entry.tags) ? entry.tags : []).map((tag) => String(tag).toLowerCase()) });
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
    items[id] = { name: entry.name.replace(/<[^>]*>/g, ''), cost, sell: Number(entry.gold?.sell) || 0, boots, finished,
      // Potions, wards and trinkets do not take up a build slot.
      part: !!entry.into?.length && !boots, minor: cost <= 0 || tags.includes('Consumable') || tags.includes('Trinket'),
      rift: entry.maps?.[SUMMONERS_RIFT] !== false, aram: entry.maps?.[HOWLING_ABYSS] !== false,
      stats: parseItemStats(entry.description), described: hasItemEffect(entry.description),
      from: (Array.isArray(entry.from) ? entry.from : []).map(Number).filter((part) => Number.isInteger(part) && part > 0) };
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
    this.effectsRequest = null;
  }
  async get() {
    if (!this.data) this.data = this.cache.read(CACHE_NAME);
    const age = this.now() - this.checkedAt;
    if (this.data && age < REFRESH_MS) return this.data;
    if (!this.request) {
      this.request = this.load().then((data) => {
        this.data = data;
        this.checkedAt = this.now();
        this.cache.write(CACHE_NAME, data);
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
    if (this.data?.version === version) {
      this.loadEffectValues(this.data);
      return this.data;
    }
    const [champions, items] = await Promise.all([
      this.fetchJson(`${DDRAGON}/cdn/${version}/data/en_US/champion.json`),
      this.fetchJson(`${DDRAGON}/cdn/${version}/data/en_US/item.json`)
    ]);
    const data = { version, champions: championList(champions), items: itemTable(items),
      itemIcons: `${DDRAGON}/cdn/${version}/img/item/`, championIcons: `${DDRAGON}/cdn/${version}/img/champion/`, effectValues: {}, itemGroups: {}, effectsLoaded: false };
    if (!data.champions.length || !Object.keys(data.items).length) throw new Error('empty game data');
    this.loadEffectValues(data);
    return data;
  }
  // The effect numbers are a large download, so nothing waits for them.
  // Until they arrive the engine uses the numbers it was written with.
  loadEffectValues(data) {
    if (data.effectsLoaded || this.effectsRequest) return;
    this.effectsRequest = this.fetchJson(GAME_ITEMS, { timeout: 60_000, maxBytes: GAME_ITEMS_MAX_BYTES })
      .then((bin) => {
        const values = effectValuesFromGameData(bin);
        if (!Object.keys(values).length) return;
        data.effectValues = values;
        data.itemGroups = itemGroupsFromGameData(bin);
        data.effectsLoaded = true;
        this.cache.write(CACHE_NAME, data);
      })
      .catch(() => { /* Tried again at the next refresh. */ })
      .finally(() => { this.effectsRequest = null; });
  }
}

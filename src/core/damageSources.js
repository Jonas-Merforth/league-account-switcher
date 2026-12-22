import fs from 'node:fs';
import path from 'node:path';
import { decompress } from 'fzstd';
import { SHARED_SOURCE_NAMES } from './damageSourceNames16_22.js';
import { elfHash, fnvHash } from './spellHash.js';
import { EFFECT_SCRIPTS, ENEMY_DEATHS_DANCE, EXTRA_SCRIPT_NAMES, LENT_DAMAGE, TRIGGER_NAMES_EFFECT } from './damageEffects.js';

export { elfHash, fnvHash };

export const ITEM_ORIGIN = fnvHash('SpellOriginItem');
export const RUNE_ORIGIN = fnvHash('SpellOriginPerk');
export const SCRIPT_NAME_FIELD = fnvHash('mScriptName');
export const RUNE_SCRIPT_FIELD = 0x2c13bd72;
const STRING_TYPE = 0x10;
const BIN_CHARACTER_RECORD = fnvHash('CharacterRecord');
const BIN_SPELL_OBJECT = fnvHash('SpellObject');
const BIN_ABILITY_OBJECT = fnvHash('AbilityObject');
const BIN_CHARACTER_NAME = fnvHash('mCharacterName');
const BIN_SPELL_NAMES = fnvHash('spellNames');
const BIN_PASSIVE_SPELL = fnvHash('passiveSpell');
const BIN_PASSIVE_LUA = fnvHash('passiveLuaName');
const BIN_ROOT_SPELL = fnvHash('mRootSpell');
const BIN_CHILD_SPELLS = fnvHash('mChildSpells');
const BIN_ABILITY_NAME = fnvHash('mName');
const BIN_ABILITY_TYPE = fnvHash('mType');
const BIN_SLOT_ORDER = ['Q', 'W', 'E', 'R'];
const SUMMONER_ALIASES = new Map([['snowballfollowupcast', 'SummonerSnowball'], ['porosnowballmissile', 'SummonerSnowball']]);

// League's Live Client Data API usually formats rawChampionName as
// game_character_displayname_<Model>, with a few champions (such as Aatrox
// and Seraphine) using Character_<Model>_Name.
export function championModelName(player) {
  const raw = typeof player === 'string' ? player : player?.rawChampionName;
  const match = /^(?:game_character_displayname_([a-z0-9]+)|character_([a-z0-9]+)_name)$/i.exec(raw || '');
  if (match) return match[1] || match[2];
  const fallback = typeof player === 'object' ? player?.championName : null;
  return typeof fallback === 'string' && /^[a-z][a-z0-9]*$/i.test(fallback) ? fallback : null;
}
const BASIC_ATTACK = /(?:basic|crit)attack\d*$/i;
const RUNE_SCRIPT = /^ASSETS\/Perks\/Styles\/[A-Za-z]+\/[A-Za-z0-9_]+\/([A-Za-z0-9_]+)\.lua$/;
// Multiple Mayhem augments apply the same burn script.
const MAYHEM_SHARED_BURN = elfHash('Augment_ARAM_SlowCooker_Bleed');
const MAYHEM_BURN_AUGMENTS = new Map([[1036, 'Firebrand'], [1045, 'Infernal Conduit'], [1075, 'Slow Cooker']]);
const yieldToEvents = () => new Promise((resolve) => setImmediate(resolve));

// Reads string values of the given property fields from the bin files in a
// version 3 WAD archive. Other entries are skipped.
export async function readWadScriptNames(file, { fields = [SCRIPT_NAME_FIELD], maxEntries = 20000,
  maxEntrySize = 2 * 1024 * 1024, maxNames = 50000, abilityLinks = null, model = null } = {}) {
  const needles = fields.map((field) => {
    const needle = Buffer.alloc(5);
    needle.writeUInt32LE(field);
    needle[4] = STRING_TYPE;
    return needle;
  });
  const handle = await fs.promises.open(file, 'r');
  const names = new Set();
  try {
    const { size: fileSize } = await handle.stat();
    const header = Buffer.alloc(272);
    await handle.read(header, 0, header.length, 0);
    if (header.toString('latin1', 0, 2) !== 'RW' || header[2] !== 3) throw new Error('Unsupported game data archive');
    const count = header.readUInt32LE(268);
    if (count > maxEntries || 272 + count * 32 > fileSize) throw new Error('Invalid game data archive');
    const table = Buffer.alloc(count * 32);
    await handle.read(table, 0, table.length, 272);
    let sliceStart = Date.now();
    for (let i = 0; i < count && names.size < maxNames; i++) {
      const entry = i * 32;
      const offset = table.readUInt32LE(entry + 8);
      const stored = table.readUInt32LE(entry + 12);
      const size = table.readUInt32LE(entry + 16);
      const type = table[entry + 20] & 15;
      if (![0, 3].includes(type) || size > maxEntrySize || stored > maxEntrySize || offset + stored > fileSize) continue;
      const raw = Buffer.alloc(stored);
      await handle.read(raw, 0, stored, offset);
      let data = raw;
      if (type === 3) {
        try { data = Buffer.from(decompress(raw, new Uint8Array(size))); } catch { continue; }
      }
      const magic = data.toString('latin1', 0, 4);
      if (magic === 'PROP' || magic === 'PTCH') {
        collectStrings(data, needles, names);
        if (abilityLinks && magic === 'PROP') collectAbilityLinks(data, model, abilityLinks);
      }
      if (Date.now() - sliceStart > 8) { await yieldToEvents(); sliceStart = Date.now(); }
    }
  } finally { await handle.close(); }
  return names;
}

function collectStrings(data, needles, names) {
  for (const needle of needles) {
    for (let at = data.indexOf(needle); at >= 0; at = data.indexOf(needle, at + 1)) {
      if (at + 7 > data.length) break;
      const length = data.readUInt16LE(at + 5);
      if (!length || length > 200 || at + 7 + length > data.length) continue;
      const value = data.toString('latin1', at + 7, at + 7 + length);
      if (/^[\x21-\x7e]+$/.test(value)) names.add(value);
    }
  }
}

// Extracts AbilityObject (root -> child spells) and CharacterRecord (slot -> root spell)
// relationships from a champion PROP bin so wrapper and renamed sub-spells resolve to
// their parent ability (e.g. RyzeQ -> RyzeQWrapper, BlueCardAttack -> PickACard).
function collectAbilityLinks(data, model, abilityLinks) {
  if (data.length < 16) return;
  let pos = 4;
  const version = data.readUInt32LE(pos); pos += 4;
  if (version >= 2) {
    if (pos + 4 > data.length) return;
    const linked = data.readUInt32LE(pos); pos += 4;
    for (let i = 0; i < linked; i++) {
      if (pos + 2 > data.length) return;
      pos += 2 + data.readUInt16LE(pos);
    }
  }
  if (pos + 4 > data.length) return;
  const entryCount = data.readUInt32LE(pos); pos += 4;
  if (pos + entryCount * 4 > data.length) return;
  const types = new Uint32Array(entryCount);
  let hasAbility = false;
  for (let i = 0; i < entryCount; i++) {
    const type = data.readUInt32LE(pos); pos += 4;
    types[i] = type;
    if (type === BIN_ABILITY_OBJECT) hasAbility = true;
  }
  if (!hasAbility) return;

  const readValue = (type, want, limit) => {
    switch (type) {
      case 0: return null;
      case 1: case 2: case 3: case 0x87: {
        if (pos + 1 > limit) return undefined;
        return data[pos++];
      }
      case 4: case 5: {
        if (pos + 2 > limit) return undefined;
        const v = data.readUInt16LE(pos); pos += 2; return v;
      }
      case 6: case 7: case 10: case 15: case 17: case 0x84: {
        if (pos + 4 > limit) return undefined;
        const v = data.readUInt32LE(pos); pos += 4; return v;
      }
      case 8: case 9: case 11: case 18: {
        if (pos + 8 > limit) return undefined;
        pos += 8; return null;
      }
      case 12: { if (pos + 12 > limit) return undefined; pos += 12; return null; }
      case 13: { if (pos + 16 > limit) return undefined; pos += 16; return null; }
      case 14: { if (pos + 64 > limit) return undefined; pos += 64; return null; }
      case 16: {
        if (pos + 2 > limit) return undefined;
        const len = data.readUInt16LE(pos); pos += 2;
        if (pos + len > limit) return undefined;
        const value = want ? data.toString('latin1', pos, pos + len) : null;
        pos += len;
        return value;
      }
      case 0x80: case 0x81: {
        if (pos + 5 > limit) return undefined;
        const elemType = data[pos++];
        const size = data.readUInt32LE(pos); pos += 4;
        const end = pos + size;
        if (end > limit) return undefined;
        if (!want) { pos = end; return null; }
        if (pos + 4 > end) { pos = end; return []; }
        const count = data.readUInt32LE(pos); pos += 4;
        const items = [];
        for (let i = 0; i < count && pos < end; i++) {
          const item = readValue(elemType, true, end);
          if (item === undefined) break;
          items.push(item);
        }
        pos = end;
        return items;
      }
      case 0x82: case 0x83: {
        if (pos + 4 > limit) return undefined;
        const cls = data.readUInt32LE(pos); pos += 4;
        if (cls === 0) return null;
        if (pos + 4 > limit) return undefined;
        const size = data.readUInt32LE(pos); pos += 4;
        if (pos + size > limit) return undefined;
        pos += size;
        return null;
      }
      case 0x85: {
        if (pos + 2 > limit) return undefined;
        const elemType = data[pos++];
        const present = data[pos++];
        return present ? readValue(elemType, want, limit) : null;
      }
      case 0x86: {
        if (pos + 6 > limit) return undefined;
        pos += 2;
        const size = data.readUInt32LE(pos); pos += 4;
        if (pos + size > limit) return undefined;
        pos += size;
        return null;
      }
      default: return undefined;
    }
  };

  const wanted = new Set([SCRIPT_NAME_FIELD, BIN_ROOT_SPELL, BIN_CHILD_SPELLS, BIN_ABILITY_NAME,
    BIN_ABILITY_TYPE, BIN_CHARACTER_NAME, BIN_SPELL_NAMES, BIN_PASSIVE_SPELL, BIN_PASSIVE_LUA]);
  const spells = new Map();
  const abilities = [];
  const characters = [];
  for (let i = 0; i < entryCount; i++) {
    if (pos + 4 > data.length) return;
    const size = data.readUInt32LE(pos); pos += 4;
    const end = pos + size;
    if (end > data.length) return;
    const type = types[i];
    if (type !== BIN_SPELL_OBJECT && type !== BIN_ABILITY_OBJECT && type !== BIN_CHARACTER_RECORD) {
      pos = end;
      continue;
    }
    if (pos + 6 > end) { pos = end; continue; }
    const pathHash = data.readUInt32LE(pos); pos += 4;
    const fieldCount = data.readUInt16LE(pos); pos += 2;
    const fields = {};
    let ok = true;
    for (let j = 0; j < fieldCount && pos < end; j++) {
      if (pos + 5 > end) { ok = false; break; }
      const fieldHash = data.readUInt32LE(pos); pos += 4;
      const fieldType = data[pos++];
      const want = wanted.has(fieldHash);
      const value = readValue(fieldType, want, end);
      if (value === undefined) { ok = false; break; }
      if (want) fields[fieldHash] = value;
    }
    pos = end;
    if (!ok) continue;
    if (type === BIN_SPELL_OBJECT && typeof fields[SCRIPT_NAME_FIELD] === 'string') {
      spells.set(pathHash, fields[SCRIPT_NAME_FIELD]);
    } else if (type === BIN_ABILITY_OBJECT) {
      abilities.push(fields);
    } else if (type === BIN_CHARACTER_RECORD) {
      characters.push(fields);
    }
  }

  const modelLower = model?.toLowerCase() || '';
  const skipJade = !modelLower.startsWith('jade_');
  const slotByRoot = new Map();
  for (const character of characters) {
    const name = typeof character[BIN_CHARACTER_NAME] === 'string' ? character[BIN_CHARACTER_NAME] : '';
    const spellNames = character[BIN_SPELL_NAMES];
    if (!Array.isArray(spellNames) || spellNames.length < 4) continue;
    if (modelLower ? name.toLowerCase() !== modelLower : (skipJade && name.toLowerCase().startsWith('jade_'))) continue;
    BIN_SLOT_ORDER.forEach((slot, index) => {
      const entry = spellNames[index];
      if (typeof entry !== 'string' || !entry) return;
      const script = entry.includes('/') ? entry.slice(entry.lastIndexOf('/') + 1) : entry;
      if (script) slotByRoot.set(script.toLowerCase(), slot);
    });
    const passive = character[BIN_PASSIVE_SPELL] || character[BIN_PASSIVE_LUA];
    if (typeof passive === 'string' && passive) {
      slotByRoot.set(passive.replace(/\.lua$/i, '').toLowerCase(), 'P');
    }
  }

  const resolved = [];
  for (const ability of abilities) {
    const abilityName = typeof ability[BIN_ABILITY_NAME] === 'string' ? ability[BIN_ABILITY_NAME] : '';
    if (skipJade && abilityName.toLowerCase().startsWith('jade_')) continue;
    const root = spells.get(ability[BIN_ROOT_SPELL]);
    if (!root) continue;
    const rootLower = root.toLowerCase();
    const slot = slotByRoot.get(rootLower) || (ability[BIN_ABILITY_TYPE] === 3 ? 'P' : null);
    const children = (Array.isArray(ability[BIN_CHILD_SPELLS]) ? ability[BIN_CHILD_SPELLS] : [])
      .map((hash) => spells.get(hash)).filter(Boolean);
    resolved.push({ root, rootLower, slot, children });
  }
  const allRoots = resolved.map((entry) => entry.root);
  for (const entry of resolved) {
    const members = [entry.rootLower];
    const seen = new Set(members);
    for (const child of entry.children) {
      const childLower = child.toLowerCase();
      if (seen.has(childLower)) continue;
      // Ignore Riot data quirks where another ability's root starts with this child
      // (such as KarthusLayWaste listed under KarthusFallenOne instead of KarthusLayWasteA1).
      const belongsToOtherRoot = allRoots.some((other) => other.toLowerCase() !== entry.rootLower &&
        other.toLowerCase().startsWith(childLower) && /[A-Z0-9_]/.test(other.charAt(child.length)));
      if (belongsToOtherRoot) continue;
      seen.add(childLower);
      members.push(childLower);
    }
    const group = { root: entry.rootLower, ...(entry.slot && { slot: entry.slot }), members };
    for (const member of members) {
      const existing = abilityLinks.get(member);
      if (existing === undefined) abilityLinks.set(member, group);
      else if (existing && existing.root !== group.root) abilityLinks.set(member, null);
    }
  }
}

const championCache = new Map();
// Champion spell names, including pets and sub-spells, come from the
// installed champion archive. Results are cached per archive version.
export async function readChampionScriptNames(leaguePath, model) {
  if (!/^[A-Za-z][A-Za-z0-9]{0,40}$/.test(model || '')) throw new Error('Invalid champion name');
  const file = path.join(leaguePath, 'Game', 'DATA', 'FINAL', 'Champions', `${model}.wad.client`);
  const stat = await fs.promises.stat(file);
  const key = `${file}:${stat.size}:${stat.mtimeMs}`;
  if (!championCache.has(key)) {
    const abilityLinks = new Map();
    const pending = readWadScriptNames(file, { abilityLinks, model }).then((names) => {
      names.abilityLinks = abilityLinks;
      return names;
    });
    championCache.set(key, pending);
    pending.catch(() => championCache.delete(key));
  }
  return championCache.get(key);
}

export function humanizeName(name) {
  return name.replace(/_+/g, ' ').replace(/([a-z])([A-Z0-9])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replace(/\s+/g, ' ').trim();
}

// ARAM Mayhem scripts start with Kiwi_. GoH marks a Guest of Honor effect,
// as in Kiwi_GoH_Bees_Missile_Bomb.
function mayhemName(name) {
  const parts = name.split('_').slice(1).filter(Boolean);
  let guest = false;
  while (parts.length > 1 && /^(?:GoH|S\d+|\d+S\d+|KiwiS\d+|ARAM|Augment)$/i.test(parts[0])) {
    if (/^GoH$/i.test(parts.shift())) guest = true;
  }
  const word = /^[A-Z]{4,}$/.test(parts[0] || '') ? parts[0][0] + parts[0].slice(1).toLowerCase() : parts[0];
  return { name: word ? humanizeName(word) : 'Mayhem', ...(guest && { detail: 'Guest of Honor' }) };
}

const augmentName = (name) =>
  humanizeName(name.replace(/^Augment_/i, '').replace(/^(?:ARAM|Kiwi|Cherry|Arena)_/i, '').split('_')[0]);
// Numbered parts of one spell, such as Crit and Crit 2, share a row.
const detailName = (rest) =>
  humanizeName(rest.replace(/(?:Missile|Damage|Dmg|Spell|Wrapper)\d*$/i, '').replace(/(?:^|(?<=[a-z0-9_]))(?:Mis|Cast)\d*$/, ''))
    .replace(/\s*\d+$/, '');
const plainKey = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
const augmentKey = (script) => plainKey(script.replace(/^(?:Augment|Kiwi)_/i, '').replace(/^(?:ARAM|Kiwi|Cherry|Arena)_/i, ''));
const generatedId = (raw, kind) => new RegExp(`^GeneratedTip_${kind}_([A-Za-z0-9_]+)_DisplayName$`).exec(raw || '')?.[1];
const SLOTS = { Q: 'Q', W: 'W', E: 'E', R: 'R', Passive: 'P' };
const KIT_SPELLS = ['Q', 'W', 'E', 'R', 'Passive', 'BasicAttack', 'BasicAttack2', 'BasicAttack3', 'CritAttack', 'CritAttack2'];
const EFFECT_SUFFIX = /(?:Attack|Missile|Damage|Dmg|Spell|Cast|Proc)\d*$/i;
const ATTACK_SCRIPTS = ['BasicAttack', 'CritAttack',
  ...Array.from({ length: 8 }, (_, index) => `BasicAttack${index + 2}`),
  ...Array.from({ length: 8 }, (_, index) => `CritAttack${index + 2}`)];

// Attacks that League sends under an ability's name without marking them.
const REPLACED_ATTACKS = { caitlyn: ['Passive'], ashe: ['Q'], twitch: ['FullAutomatic'], draven: ['Spinning'],
  lucian: ['PassiveAttack'], aphelios: ['W'] };

// Root spell hashes of a champion's basic attacks, as in AatroxBasicAttack2.
export function basicAttackHashes(model) {
  return new Set([...ATTACK_SCRIPTS, ...(REPLACED_ATTACKS[model.toLowerCase()] || [])].map((script) => elfHash(model + script)));
}

// Root spell hashes of a champion's critical strikes.
export function critAttackHashes(model) {
  return new Set(ATTACK_SCRIPTS.filter((script) => script.startsWith('Crit')).map((script) => elfHash(model + script)));
}

// Turns the three spell hashes of a damage event into a friendly label.
export class DamageSourceNames {
  constructor(shared = SHARED_SOURCE_NAMES) {
    this.names = new Map();
    for (const name of [...shared, ...EXTRA_SCRIPT_NAMES]) this.names.set(elfHash(name), name);
    this.championNames = new Set();
    this.abilityLinks = new Map();
    this.model = null;
    this.abilities = new Map();
    this.slotNames = new Map();
    this.summoners = new Map();
    this.items = new Map();
    this.runes = new Map();
    this.runeScripts = new Map();
    this.augments = new Map();
    this.ownItems = new Set();
    this.matchAugments = [];
    this.gameMode = null;
    this.enemyKits = new Map();
    this.enemyRoster = '';
  }
  addChampionNames(names, abilityLinks = names?.abilityLinks) {
    for (const name of names) {
      // The player's own kit wins the rare collision with a shared name.
      this.names.set(elfHash(name), name);
      this.championNames.add(name.toLowerCase());
    }
    if (abilityLinks instanceof Map) {
      for (const [child, link] of abilityLinks) {
        if (link) this.abilityLinks.set(child, link);
      }
    }
  }
  // Some item effects name their spell after the bare item ID.
  addItemNames(items) {
    for (const { id, name } of Array.isArray(items) ? items : []) {
      if (!Number.isSafeInteger(id) || id < 1000 || id > 999999 || typeof name !== 'string' || !name.trim()) continue;
      this.items.set(id, name.trim().slice(0, 80));
      const hash = elfHash(String(id));
      if (!this.names.has(hash)) this.names.set(hash, String(id));
    }
  }
  // Augment names as the game shows them. Their scripts often use another word:
  // Pin Cushion's script is called Overkill.
  addAugmentNames(augments) {
    for (const { augmentNameId, nameTRA } of Array.isArray(augments) ? augments : []) {
      if (typeof augmentNameId !== 'string' || typeof nameTRA !== 'string' || !nameTRA.trim()) continue;
      const key = augmentKey(augmentNameId);
      if (key.length >= 3 && !this.augments.has(key)) this.augments.set(key, nameTRA.trim().slice(0, 60));
    }
  }
  augmentTitle(script) {
    const key = augmentKey(script);
    let best = null;
    for (const [stem, name] of this.augments) {
      if (key.startsWith(stem) && (!best || stem.length > best.stem.length)) best = { stem, name };
    }
    return best?.name ?? null;
  }
  updateLive(data) {
    const active = data?.activePlayer;
    if (typeof data?.gameData?.gameMode === 'string') this.gameMode = data.gameData.gameMode;
    const me = (data?.allPlayers || []).find((player) =>
      (active?.riotId && player.riotId === active.riotId) || (active?.summonerName && player.summonerName === active.summonerName));
    const model = championModelName(me);
    if (model) this.model = model;
    this.readEnemyKits(data?.allPlayers, me);
    const modelKey = (this.model || '').toLowerCase();
    for (const [slot, ability] of Object.entries(active?.abilities || {})) {
      const code = SLOTS[slot];
      if (!code || typeof ability?.displayName !== 'string') continue;
      const displayName = ability.displayName.trim().slice(0, 80);
      if (displayName) {
        const slotKey = `${modelKey}:${code}`;
        let seen = this.slotNames.get(slotKey);
        if (!seen) this.slotNames.set(slotKey, seen = new Set());
        seen.add(displayName);
      }
      const id = typeof ability?.id === 'string' && ability.id ? ability.id
        : generatedId(ability?.rawDisplayName, slot === 'Passive' ? 'Passive' : 'Spell');
      if (!/^[A-Za-z0-9_]{1,80}$/.test(id || '')) continue;
      this.abilities.set(id.toLowerCase(), { slot: code, name: displayName });
      this.addChampionNames([id]);
    }
    for (const spell of Object.values(me?.summonerSpells || {})) {
      const id = generatedId(spell?.rawDisplayName, 'SummonerSpell');
      if (id && typeof spell.displayName === 'string') this.summoners.set(id.toLowerCase(), spell.displayName.slice(0, 80));
    }
    this.addItemNames((me?.items || []).map((item) => ({ id: item?.itemID, name: item?.displayName })));
    for (const item of me?.items || []) if (Number.isSafeInteger(item?.itemID)) this.ownItems.add(item.itemID).add(item.itemID % 10_000);
    const runes = active?.fullRunes;
    for (const rune of [runes?.keystone, ...(runes?.generalRunes || [])]) {
      if (typeof rune?.displayName !== 'string') continue;
      const key = generatedId(rune.rawDisplayName, 'Perk') || rune.displayName;
      this.runes.set(key.replace(/[^A-Za-z0-9]/g, '').toLowerCase(), rune.displayName.slice(0, 80));
      // Some runes deal damage under their plain name, such as ArcaneComet.
      this.runeScripts.set(elfHash(key.replace(/[^A-Za-z0-9]/g, '')), rune.displayName.slice(0, 80));
    }
  }
  // Some effects deal the player's damage in response to an enemy hit. Their
  // root spell is the enemy's own spell, such as PantheonQ.
  readEnemyKits(players, me) {
    const enemies = (players || []).filter((player) => me?.team && player.team && player.team !== me.team)
      .map((player) => championModelName(player)).filter(Boolean);
    const roster = enemies.join(',');
    if (roster === this.enemyRoster) return;
    this.enemyRoster = roster;
    this.enemyKits = new Map(enemies.flatMap((enemy) => KIT_SPELLS.map((spell) => [elfHash(enemy + spell), enemy])));
  }
  setMatchAugments(gameMode, ids) {
    const candidates = gameMode === 'KIWI' ? [...new Set(ids)].filter((id) => MAYHEM_BURN_AUGMENTS.has(id)) : [];
    this.burnAugment = candidates.length === 1 ? MAYHEM_BURN_AUGMENTS.get(candidates[0]) : null;
    this.matchAugments = gameMode === 'KIWI' ? [...new Set(ids)] : [];
  }
  describe(hash) {
    if (!hash) return null;
    if (hash === MAYHEM_SHARED_BURN) return { kind: 'augment', name: this.burnAugment || 'Burn' };
    if (hash === ITEM_ORIGIN) return { kind: 'itemOrigin' };
    if (hash === RUNE_ORIGIN) return { kind: 'runeOrigin' };
    const name = this.names.get(hash);
    if (!name) return null;
    const lower = name.toLowerCase();
    const itemId = /^(\d{4,6})(?![\d])/.exec(name)?.[1];
    if (itemId) return { kind: 'item', id: Number(itemId) };
    if (/^(?:augment|kiwi)_/.test(lower)) {
      const title = this.augmentTitle(name);
      if (title) return { kind: 'augment', name: title };
      return { kind: 'augment', ...(lower.startsWith('kiwi_') ? mayhemName(name) : { name: augmentName(name) }) };
    }
    const rune = RUNE_SCRIPT.exec(name)?.[1];
    if (rune) return { kind: 'rune', name: rune };
    const summoner = SUMMONER_ALIASES.get(lower) || (lower.startsWith('summoner') ? name : null);
    if (summoner) return { kind: 'summoner', name: summoner };
    // Older item scripts use names such as ItemHurricaneAttack.
    if (/^Item[A-Z]/.test(name)) return { kind: 'item', name: humanizeName(name.slice(4).replace(EFFECT_SUFFIX, '')) };
    if (this.championNames.has(lower) || (this.model && lower.startsWith(this.model.toLowerCase()))) return { kind: 'champion', name };
    return { kind: 'other', name };
  }
  // The key is "root:script:missile" in hex, as stored on tracked events.
  label(key) {
    const [root, script, missile] = String(key).split(':').map((part) => Number.parseInt(part, 16));
    const describedRoot = this.describe(root);
    const describedScript = this.describe(script);
    const describedMissile = this.describe(missile);
    const effect = (described) => ['item', 'augment', 'rune'].includes(described?.kind);
    if (script === ENEMY_DEATHS_DANCE) return { group: 'item', name: 'Enemy Death’s Dance', detail: 'your damage, dealt over time', id: 6333 };
    const unnamed = this.effectLabel(root, script, describedRoot, describedMissile);
    if (unnamed) return unnamed;
    if (effect(describedScript)) return this.present(describedScript);
    for (const [hash, described] of [[script, describedScript], [root, describedRoot]]) {
      if (LENT_DAMAGE.has(hash) && described?.kind !== 'champion' && !effect(describedRoot)) return { group: 'other', name: LENT_DAMAGE.get(hash) };
    }
    if (this.runeScripts.has(script)) return { group: 'rune', name: this.runeScripts.get(script) };
    if (describedRoot && !['itemOrigin', 'runeOrigin'].includes(describedRoot.kind)) return this.present(describedRoot);
    if (describedRoot?.kind === 'itemOrigin' && this.items.has(script)) return this.present({ kind: 'item', id: script });
    // Luden's second bounce repeats the hash of the spell that set it off.
    if (describedRoot?.kind === 'itemOrigin' && describedScript?.kind === 'champion' && this.ownItems.has(6655)) return this.present({ kind: 'item', id: 6655 });
    const origin = ['itemOrigin', 'runeOrigin'].includes(describedRoot?.kind);
    if (effect(describedMissile) && (!origin || !script || describedScript || TRIGGER_NAMES_EFFECT.has(script))) return this.present(describedMissile);
    if (describedRoot?.kind === 'itemOrigin') return { group: 'item', name: 'Other item effects' };
    if (describedRoot?.kind === 'runeOrigin') return { group: 'rune', name: 'Runes' };
    if (this.enemyKits.has(root)) return { group: 'other', name: 'Triggered by enemy hits' };
    for (const described of [describedScript, describedMissile]) {
      if (described && !['itemOrigin', 'runeOrigin'].includes(described.kind)) return this.present(described);
    }
    return { group: 'other', name: 'Other' };
  }
  // Effects whose script has no name in the game files.
  effectLabel(root, script, describedRoot, describedMissile) {
    const known = EFFECT_SCRIPTS.get(script);
    if (!known || (known.rootless && root) || (known.ownSpell && describedRoot?.kind !== 'champion')) return null;
    if (known.augment) {
      if (this.gameMode && this.gameMode !== 'KIWI') return null;
      const owned = this.matchAugments.map((id) => known.ids?.[id]).filter(Boolean);
      return { group: 'augment', name: owned.length === 1 ? owned[0] : known.augment };
    }
    if (known.rune) return { group: 'rune', name: known.rune };
    if (known.item) return this.present({ kind: 'item', id: known.item });
    // One script for a family of items. The trigger names it, or what the player owned.
    const id = known.family.includes(describedMissile?.id) ? describedMissile.id : known.family.find((item) => this.ownItems.has(item));
    return id ? this.present({ kind: 'item', id }) : null;
  }
  // Matches a script name such as Hurricane to Runaan's Hurricane.
  itemNamed(name) {
    const word = name.toLowerCase().split(' ')[0];
    const matches = [...new Set(this.items.values())].filter((item) => item.toLowerCase().split(/[^a-z0-9]+/).includes(word));
    return matches.length === 1 ? matches[0] : name;
  }
  present(described) {
    switch (described.kind) {
      case 'item': {
        const name = described.name ? this.itemNamed(described.name) : this.items.get(described.id) || `Item ${described.id}`;
        // The ID finds the item's icon.
        const id = described.id ?? [...this.items].find(([, item]) => item === name)?.[0];
        return { group: 'item', name, ...(id && { id }) };
      }
      case 'augment': return { group: 'augment', name: described.name || 'Augment', ...(described.detail && { detail: described.detail }) };
      case 'rune': {
        const key = described.name.replace(/Temp$/, '').toLowerCase();
        return { group: 'rune', name: this.runes.get(key) || humanizeName(described.name.replace(/Temp$/, '')) };
      }
      case 'summoner': {
        const id = described.name.toLowerCase();
        return { group: 'summoner', name: this.summoners.get(id) || humanizeName(described.name.replace(/^Summoner/i, '')) };
      }
      case 'champion': return this.presentChampion(described.name);
      default: return { group: 'other', name: humanizeName(described.name) };
    }
  }
  slotName(slot) {
    const modelKey = (this.model || '').toLowerCase();
    const seen = this.slotNames.get(`${modelKey}:${slot}`) || (modelKey ? this.slotNames.get(`:${slot}`) : null);
    if (seen?.size === 1) return [...seen][0];
    if (slot === 'P' && seen?.size) return [...seen][0];
    return null;
  }
  linkedAbility(lower) {
    const link = this.abilityLinks.get(lower);
    if (!link) return null;
    const byRoot = link.root ? this.abilities.get(link.root) : null;
    if (byRoot) return byRoot;
    for (const member of link.members || []) {
      const match = this.abilities.get(member);
      if (match) return match;
    }
    if (link.slot) {
      return { slot: link.slot, name: this.slotName(link.slot) || (link.slot === 'P' ? 'Passive' : `${link.slot} ability`) };
    }
    return null;
  }
  presentChampion(name) {
    const lower = name.toLowerCase();
    if (BASIC_ATTACK.test(lower) && !this.abilities.has(lower)) return { group: 'attack', slot: 'AA', name: 'Basic attacks' };
    let best = null;
    for (const [id, ability] of this.abilities) {
      // Sub-spells continue the ID at a CamelCase boundary, as in ZyraQPlant.
      const boundary = name.length === id.length || /[A-Z0-9_]/.test(name.charAt(id.length));
      if (lower.startsWith(id) && boundary && (!best || id.length > best.id.length)) best = { id, ...ability };
    }
    if (best) {
      const rest = name.slice(best.id.length);
      // Combo spells such as HweiQE keep their key sequence.
      const detail = /^[QWER]$/i.test(rest) ? `${best.slot}${rest.toUpperCase()}` : detailName(rest);
      return { group: 'ability', slot: best.slot, name: best.name, ...(detail && { detail }) };
    }
    const linked = this.linkedAbility(lower);
    if (linked) return { group: 'ability', slot: linked.slot, name: linked.name };
    const model = this.model?.toLowerCase();
    if (model && lower.startsWith(`${model}passive`)) {
      const detail = detailName(name.slice(model.length + 'passive'.length));
      return { group: 'ability', slot: 'P', name: this.slotName('P') || 'Passive', ...(detail && { detail }) };
    }
    const own = model && lower.startsWith(model) && lower.length > model.length ? name.slice(model.length) : name;
    // Kit spells whose live ID uses a wrapper (such as RyzeQWrapper -> RyzeQ) or
    // that arrive before live ability names still resolve via their slot key.
    const key = own !== name && /^([QWERP])($|[A-Z0-9_])/.exec(own);
    if (key) {
      const slot = key[1];
      const rest = own.slice(1);
      const detail = slot !== 'P' && /^[QWER]$/.test(rest) ? `${slot}${rest}` : detailName(rest);
      return { group: 'ability', slot, name: this.slotName(slot) || (slot === 'P' ? 'Passive' : `${slot} ability`), ...(detail && { detail }) };
    }
    return { group: 'ability', name: humanizeName(own) };
  }
}

// Relabel and merge tracker source totals for display.
export function labelSources(sources, names) {
  const merged = new Map();
  for (const { name, amount } of sources) {
    const label = name === 'Unknown source' ? { group: 'other', name: 'Other' } : names.label(name);
    const key = `${label.group}:${label.slot || ''}:${label.name}:${label.detail || ''}`;
    const entry = merged.get(key);
    if (entry) entry.amount += amount;
    else merged.set(key, { ...label, amount });
  }
  return [...merged.values()].sort((a, b) => b.amount - a.amount);
}

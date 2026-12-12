// The item effects the optimizer understands, beyond plain stats.
//
// Each entry turns the game's own numbers for an item (CommunityDragon's copy
// of the item data values, keyed by name) into effects the engine can price.
// The second argument of `v` is the 16.24 value, used when the game data
// could not be loaded. `complete` means stats plus these effects describe
// what the item does; the rest are marked as partly estimated.

// Item groups: League lets a player own only one item of each. The names
// are the game's own where it has one.
const LAST_WHISPER = 'LastWhisper';
const VOID = 'VoidPen';
const LIFELINE = 'LifelineItems';
const SPELLBLADE = 'Spellblade';
const ANNUL = 'Annul';
// Wounds from two items do not add up, but both can be owned.
const WOUNDS = 'wounds';

const EFFECTS = Object.freeze({
  // --- Damage ---
  3089: { complete: true, effects: (v) => [{ kind: 'apAmp', percent: v('APAmp', 0.3) }] },
  3135: { complete: true, groups: [VOID], effects: () => [] },
  3137: { groups: [VOID], effects: () => [] },
  3036: { complete: true, groups: [LAST_WHISPER], effects: (v) => [
    { kind: 'giantSlayer', max: v('MaxBonusDamagePercent', 0.15), maxHealth: v('MaxBonusHealth', 1500) }] },
  3033: { complete: true, groups: [LAST_WHISPER], effects: (v) => [
    { kind: 'wounds', percent: v('GrievousAmount', 0.4), unique: WOUNDS }] },
  6694: { groups: [LAST_WHISPER], effects: () => [] },
  3165: { complete: true, effects: (v) => [{ kind: 'wounds', percent: v('GrievousAmount', 0.4), unique: WOUNDS }] },
  6609: { complete: true, effects: (v) => [{ kind: 'wounds', percent: v('GrievousAmount', 0.4), unique: WOUNDS }] },
  6695: { complete: true, effects: (v) => [
    { kind: 'shieldReaver', melee: v('ShieldShred', 50) / 100, ranged: 0.35 }] },
  3071: { complete: true, effects: (v) => [{ kind: 'resistShred', school: 'physical',
    percent: v('ShredPerStack', 0.06) * v('MaxStacks', 5), rangedMod: v('RangedMod', 0.5), uptime: 0.7 }] },
  8010: { complete: true, groups: [VOID], effects: (v) => [{ kind: 'resistShred', school: 'magic',
    percent: v('ShredPerStack', 0.075) * v('MaxStacks', 4), uptime: 0.7 }] },
  8020: { effects: (v) => [{ kind: 'damageAmp', scope: 'magic', percent: v('DamageAmp', 0.12), uptime: 0.6 }] },
  3302: { groups: [LAST_WHISPER, VOID], effects: (v) => [
    { kind: 'percentPen', school: 'physical', percent: v('PenMax', 0.3), uptime: 0.6 },
    { kind: 'percentPen', school: 'magic', percent: v('PenMax', 0.3), uptime: 0.6 }] },
  6653: { complete: true, effects: (v) => [
    { kind: 'damageAmp', scope: 'all', percent: v('DamageIncreaseMax', 0.06), uptime: 0.6 },
    { kind: 'healthBurn', school: 'magic', perSecond: v('BurnPercentHealthDamage', 0.02) }] },
  2503: { effects: (v) => [
    { kind: 'abilityBurn', school: 'magic', base: v('BurnFlatDamagePerSecond', 20), apRatio: v('APRatio', 0.02) },
    // 4% Ability Power per burning champion; fights rarely keep more than two lit.
    { kind: 'apAmp', percent: v('APPerStack', 0.04) * 1.5 }] },
  4633: { effects: (v) => [{ kind: 'damageAmp', scope: 'all', percent: v('EternityDamageIncreaseMax', 0.08), uptime: 0.5 }] },
  3161: { effects: (v) => [{ kind: 'damageAmp', scope: 'ability',
    percent: v('SpellDamageIncrease', 0.03) * v('StackCount', 4), uptime: 0.6 }] },
  // 20% more magic and true damage to targets below 40% Health, where
  // roughly a third of champion damage lands.
  4645: { complete: true, effects: (v) => [{ kind: 'damageAmp', scope: 'magicTrue',
    percent: v('SpellItemDamageAmp', 0.2), uptime: 0.75 * v('HealthThreshold', 0.4) }] },
  2523: { effects: (v) => [{ kind: 'damageAmp', scope: 'attack', percent: v('MaxDamageAmp', 0.1), uptime: 0.6 }] },
  3153: { effects: (v) => [{ kind: 'currentHealthOnHit', school: 'physical',
    melee: v('MeleeValue', 0.09), ranged: v('RangedValue', 0.06) }] },
  3115: { complete: true, effects: (v) => [{ kind: 'onHit', school: 'magic',
    base: v('NashorsBaseValue', 15), apRatio: v('NashorsAPValue', 0.15) }] },
  3124: { effects: (v) => [{ kind: 'onHit', school: 'magic', base: v('OnHitDamage', 30), apRatio: 0 }] },
  3100: { complete: true, groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'magic',
    baseAdRatio: v('SpellbladeADRatio', 0.75), apRatio: v('LichBaneAPValue', 0.45) }] },
  3078: { groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'physical',
    baseAdRatio: v('SpellbladeMultiplier', 2), apRatio: 0 }] },
  6662: { groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'physical',
    baseAdRatio: v('SpellbladeMultiplier', 1.5), apRatio: 0 }] },
  3508: { groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'physical',
    baseAdRatio: v('BaseADRatio', 1.25), apRatio: 0 }] },

  // --- Survivability ---
  3143: { effects: (v) => [{ kind: 'critReduction', percent: v('PercentCritDamageReduction', 0.3) }] },
  3110: { complete: true, effects: (v) => [{ kind: 'attackSpeedSlow', percent: Math.abs(v('ASPDSlow', -0.2)), uptime: 0.7 }] },
  6665: { complete: true, effects: (v) => [{ kind: 'bonusResistAmp', percent: v('BonusResistPercentage', 0.3), uptime: 0.7 }] },
  4401: { effects: (v) => [{ kind: 'conditionalResist', school: 'magic', amount: v('BonusMagicResist', 70), uptime: 0.6 }] },
  3156: { groups: [LIFELINE], effects: (v) => [{ kind: 'shield', school: 'magic', availability: 0.6,
    base: v('ShieldSize', 200), bonusAdRatio: v('ShieldADScaling', 1.5), rangedMod: v('RangedShieldMod', 0.75) }] },
  3053: { groups: [LIFELINE], effects: (v) => [{ kind: 'shield', school: 'all', availability: 0.6,
    base: 0, bonusHealthRatio: v('BaseShieldRatio', 0.6) }] },
  // The game data keeps Shieldbow's level-scaled Shield in a script.
  6673: { groups: [LIFELINE], effects: () => [{ kind: 'shield', school: 'all', availability: 0.6, base: 400 }] },
  2504: { effects: (v) => [{ kind: 'shield', school: 'magic', availability: 0.8,
    base: 0, maxHealthRatio: v('ShieldAmount', 0.15) }] },
  3065: { complete: true, effects: (v) => [{ kind: 'healAmp', percent: v('HealingIncrease', 0.25) }] },
  3075: { effects: (v) => [{ kind: 'woundsWhenHit', percent: v('GrievousAmount', 0.4), unique: WOUNDS }] },

  // --- Worth knowing, not priced ---
  3157: { effects: (v) => [{ kind: 'utility', label: `Stasis for ${v('Duration', 2.5)} s` }] },
  3026: { effects: () => [{ kind: 'utility', label: 'Revives you once' }] },
  3102: { groups: [ANNUL], effects: () => [{ kind: 'utility', label: 'Blocks one enemy ability' }] },
  3814: { groups: [ANNUL], effects: () => [{ kind: 'utility', label: 'Blocks one enemy ability' }] },
  3139: { effects: () => [{ kind: 'utility', label: 'Removes crowd control' }] },
  6333: { effects: () => [{ kind: 'utility', label: 'Delays part of the damage you take' }] },
  2525: { groups: [LIFELINE], effects: () => [{ kind: 'utility', label: 'Heals you when low' }] }
});

export const EFFECT_ITEM_IDS = Object.freeze(Object.keys(EFFECTS).map(Number));

// What each counter item answers. These join the comparison even when the
// champion rarely builds them.
export const COUNTER_ITEMS = Object.freeze({
  3165: 'Anti-heal', 3033: 'Anti-heal', 6609: 'Anti-heal', 3075: 'Anti-heal',
  6695: 'Anti-shield',
  3135: 'Magic penetration', 3137: 'Magic penetration', 8010: 'Magic penetration',
  3036: 'Armor penetration', 6694: 'Armor penetration', 3071: 'Armor shred', 3302: 'Penetration',
  3157: 'Stasis', 3026: 'Revive', 3139: 'Cleanse', 3102: 'Spell shield', 3814: 'Spell shield',
  3143: 'Anti-crit', 3110: 'Anti attack speed',
  3156: 'Anti-magic', 4401: 'Anti-magic', 2504: 'Anti-magic'
});

// Game item data values, reduced to the items listed above: { id: { name: value } }.
export function effectValuesFromGameData(bin) {
  const wanted = new Set(EFFECT_ITEM_IDS);
  const values = {};
  for (const entry of Object.values(bin || {})) {
    if (!entry || typeof entry !== 'object' || !wanted.has(entry.itemID) || !Array.isArray(entry.mDataValues)) continue;
    const named = {};
    for (const value of entry.mDataValues) {
      if (typeof value?.mName === 'string' && Number.isFinite(value.mValue)) named[value.mName] = value.mValue;
    }
    values[entry.itemID] = named;
  }
  return values;
}

// The game's named item groups per item: { id: [group] }. Every item is in
// "Default"; unnamed groups (hashes) are not known to be exclusive.
export function itemGroupsFromGameData(bin) {
  const groups = {};
  for (const entry of Object.values(bin || {})) {
    if (!entry || typeof entry !== 'object' || !Number.isInteger(entry.itemID) || !Array.isArray(entry.mItemGroups)) continue;
    const named = entry.mItemGroups.map((group) => /^Items\/ItemGroups\/(\w+)$/.exec(String(group))?.[1])
      .filter((group) => group && group !== 'Default' && !/^BuildsFrom/.test(group));
    if (named.length) groups[entry.itemID] = named;
  }
  return groups;
}

// { effects, groups, complete } for one item. `described` says whether the
// tooltip names any passive or active at all.
export function itemEffects(id, { values = {}, groups = {}, described = false } = {}) {
  const entry = EFFECTS[id];
  const all = [...new Set([...(entry?.groups || []), ...(groups[id] || [])])];
  if (!entry) return { effects: [], groups: all, complete: !described };
  const own = values[id] || {};
  const read = (name, fallback) => (Number.isFinite(own[name]) ? own[name] : fallback);
  return { effects: entry.effects(read), groups: all, complete: !!entry.complete };
}

// The item effects the optimizer understands, beyond plain stats.
//
// Each entry turns the game's own numbers for an item (CommunityDragon's copy
// of the item data values, keyed by name) into effects the engine can price.
// The second argument of `v` is the 16.24 value, used when the game data
// could not be loaded. `complete` means stats plus these effects describe
// what the item does; the rest are marked as partly estimated.
//
// How often an effect really happens (how many bolts hit, how long an aura
// touches someone) was measured in about 190 recorded games: what the item was
// predicted to deal in the last ten minutes against what it did deal.

// Item groups: League lets a player own only one item of each. The names
// are the game's own where it has one.
const LAST_WHISPER = 'LastWhisper';
const VOID = 'VoidPen';
const LIFELINE = 'LifelineItems';
const SPELLBLADE = 'Spellblade';
const ANNUL = 'Annul';
const HYDRA = 'CleaveItems';
const IMMOLATE = 'ImmolateItems';
const TEAR = 'TearItems';
// Wounds from two items do not add up, but both can be owned.
const WOUNDS = 'wounds';

const wounds = (v) => ({ kind: 'wounds', percent: v('GrievousAmount', 0.4), unique: WOUNDS });
// A cleave reaches a second champion with roughly every fourth attack.
const cleave = (melee, ranged) => ({ kind: 'cleave', melee, ranged, reach: 0.25 });

const EFFECTS = Object.freeze({
  // --- Ability Power ---
  3089: { complete: true, effects: (v) => [{ kind: 'apAmp', percent: v('APAmp', 0.3) }] },
  8002: { complete: true, effects: () => [{ kind: 'apAmp', percent: 0.5 }] },
  3135: { complete: true, groups: [VOID], effects: () => [] },
  3137: { groups: [VOID], effects: () => [] },
  8010: { complete: true, groups: [VOID], effects: (v) => [{ kind: 'resistShred', school: 'magic',
    percent: v('ShredPerStack', 0.075) * v('MaxStacks', 4), uptime: 0.7 }] },
  8020: { complete: true, effects: (v) => [{ kind: 'damageAmp', scope: 'magic', percent: v('DamageAmp', 0.12), uptime: 0.6 }] },
  6653: { complete: true, effects: (v) => [
    { kind: 'damageAmp', scope: 'all', percent: v('DamageIncreaseMax', 0.06), uptime: 0.6 },
    { kind: 'healthBurn', school: 'magic', perSecond: v('BurnPercentHealthDamage', 0.02) }] },
  2503: { complete: true, effects: (v) => [
    { kind: 'abilityBurn', school: 'magic', base: v('BurnFlatDamagePerSecond', 20), apRatio: v('APRatio', 0.02) },
    // 4% Ability Power per burning champion; fights rarely keep more than two lit.
    { kind: 'apAmp', percent: v('APPerStack', 0.04) * 1.5 }] },
  4633: { complete: true, effects: (v) => [
    { kind: 'damageAmp', scope: 'all', percent: v('EternityDamageIncreaseMax', 0.08), uptime: 0.5 },
    { kind: 'bonusHealthToAp', ratio: v('HealthToAPConversionPercent', 0.02) },
    { kind: 'vamp', melee: v('VampAmountMelee', 0.1) * 0.5, ranged: v('VampAmountRanged', 0.06) * 0.5 }] },
  // 20% more magic and true damage to targets below 40% Health, where
  // roughly a third of champion damage lands.
  4645: { complete: true, effects: (v) => [{ kind: 'damageAmp', scope: 'magicTrue',
    percent: v('SpellItemDamageAmp', 0.2), uptime: 0.75 * v('HealthThreshold', 0.4) }] },
  // Each window sends two of its echoes into the same champion.
  6655: { complete: true, effects: (v) => [{ kind: 'cooldownProc', school: 'magic', cooldown: v('Cooldown', 12),
    base: v('BaseDamage', 75) * 1.9, apRatio: v('APRatio', 0.05) * 1.9 }] },
  4646: { complete: true, effects: (v) => [{ kind: 'cooldownProc', school: 'magic', cooldown: v('Cooldown', 30),
    base: v('BaseDamage', 125) * 0.75, apRatio: v('APRatio', 0.1) * 0.75 }] },
  3118: { complete: true, effects: (v) => [{ kind: 'ultimateProc', school: 'magic',
    base: v('BaseDamage', 60) * v('GroundDuration', 3) * 0.7, apRatio: v('APRatio', 0.05) * v('GroundDuration', 3) * 0.7 }] },
  3152: { effects: (v) => [{ kind: 'cooldownProc', school: 'magic', cooldown: v('Cooldown', 50),
    base: v('BaseDamage', 135) * 0.7, apRatio: v('APRatio', 0.15) * 0.7 }] },
  3115: { complete: true, effects: (v) => [{ kind: 'onHit', school: 'magic',
    base: v('NashorsBaseValue', 15), apRatio: v('NashorsAPValue', 0.15) }] },
  3100: { complete: true, groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'magic',
    baseAdRatio: v('SpellbladeADRatio', 0.75), apRatio: v('LichBaneAPValue', 0.45) }] },
  2510: { complete: true, groups: [SPELLBLADE], effects: () => [
    { kind: 'spellblade', school: 'magic', baseAdRatio: 0.75, apRatio: 0.1 },
    { kind: 'spellbladeHeal', apRatio: 0.1, maxHealthRatio: 0.03 }] },
  // The Tear items: mana becomes power, most of it after they transform.
  3003: { groups: [TEAR], effects: (v) => [{ kind: 'bonusStats', stats: { ap: 1100 * v('APFromMana', 0.01) * 1.6 } }] },
  3040: { groups: [TEAR, LIFELINE], effects: (v) => [{ kind: 'bonusStats', stats: { ap: 1300 * v('APFromMana', 0.02) } },
    { kind: 'shield', school: 'all', availability: 0.6, base: 250 }] },
  // Ten stacks over ten minutes; half of them on average.
  6657: { effects: (v) => [{ kind: 'bonusStats', stats: { ap: v('APPerStack', 3) * v('MaxStacks', 10) * 0.7,
    hp: v('HealthPerStack', 10) * v('MaxStacks', 10) * 0.7 } }] },
  2522: { effects: () => [{ kind: 'damageAmp', scope: 'ability', percent: 0.15, uptime: 0.2 }] },
  3116: { effects: () => [{ kind: 'utility', label: 'Your abilities slow' }] },
  4005: { effects: (v) => [{ kind: 'damageAmp', scope: 'all', percent: v('DamageAmp', 0.07), uptime: 0.3 }] },

  // --- Attack Damage ---
  3036: { complete: true, groups: [LAST_WHISPER], effects: (v) => [
    { kind: 'giantSlayer', max: v('MaxBonusDamagePercent', 0.15), maxHealth: v('MaxBonusHealth', 1500) }] },
  3033: { complete: true, groups: [LAST_WHISPER], effects: (v) => [wounds(v)] },
  6694: { complete: true, groups: [LAST_WHISPER], effects: () => [{ kind: 'utility', label: 'Your abilities slow' }] },
  3165: { complete: true, effects: (v) => [wounds(v)] },
  6609: { complete: true, effects: (v) => [wounds(v)] },
  6695: { complete: true, effects: (v) => [
    { kind: 'shieldReaver', melee: v('ShieldShred', 50) / 100, ranged: 0.35 }] },
  // The shop counts Black Cleaver as an Armor Penetration item.
  3071: { complete: true, groups: [LAST_WHISPER], effects: (v) => [{ kind: 'resistShred', school: 'physical',
    percent: v('ShredPerStack', 0.06) * v('MaxStacks', 5), rangedMod: v('RangedMod', 0.5), uptime: 0.7 }] },
  3302: { complete: true, groups: [LAST_WHISPER, VOID], effects: (v) => [
    { kind: 'percentPen', school: 'physical', percent: v('PenMax', 0.3), uptime: 0.75 },
    { kind: 'percentPen', school: 'magic', percent: v('PenMax', 0.3), uptime: 0.75 },
    { kind: 'onHit', school: 'magic', base: v('OnHitDamage', 30), apRatio: 0 }] },
  3161: { complete: true, effects: (v) => [{ kind: 'damageAmp', scope: 'ability',
    percent: v('SpellDamageIncrease', 0.03) * v('StackCount', 4), uptime: 0.6 }] },
  2523: { complete: true, effects: (v) => [{ kind: 'damageAmp', scope: 'attack', percent: v('MaxDamageAmp', 0.1), uptime: 0.6 }] },
  3153: { complete: true, effects: (v) => [{ kind: 'currentHealthOnHit', school: 'physical',
    melee: v('MeleeValue', 0.09), ranged: v('RangedValue', 0.06) }] },
  3124: { complete: true, effects: (v) => [
    { kind: 'onHit', school: 'magic', base: v('OnHitDamage', 30), apRatio: 0 },
    { kind: 'bonusStats', stats: { attackSpeed: v('AttackSpeedPerStack', 0.08) * v('MaxStacks', 4) * 0.7 } }] },
  3091: { complete: true, effects: () => [{ kind: 'onHit', school: 'magic', base: 45, apRatio: 0 }] },
  6672: { complete: true, effects: (v) => [{ kind: 'nthAttack', every: v('AttackCount', 3), school: 'physical',
    base: 150, perLevel: 5, fromLevel: 8, rangedMod: v('RangedDamageMultiplier', 0.8), amp: 1 + (v('MaxAmpNumber', 1.75) - 1) * 0.4 }] },
  // Two bolts of 40% each, and slightly under one of them finds a champion.
  3085: { complete: true, effects: () => [{ kind: 'attackCopies', share: 0.35 }] },
  // Energized attacks: moving charges them as well.
  3094: { complete: true, effects: (v) => [{ kind: 'nthAttack', every: 2.4, school: 'magic', base: v('BonusDamage', 40) }] },
  3095: { complete: true, effects: () => [{ kind: 'nthAttack', every: 2.4, school: 'magic', base: 100 }] },
  3087: { complete: true, effects: (v) => [{ kind: 'nthAttack', every: 2.5, school: 'magic', base: v('ChainDamage', 60) }] },
  6699: { complete: true, effects: (v) => [{ kind: 'maxHealthProc', school: 'physical', cooldown: 10,
    percent: v('PercentCurrentHPMelee', 8) / 100 * 0.6, rangedMod: 0.75 }] },
  // The crit is earned attack by attack, so the first minutes see half of it.
  // In 36 recorded purchases the full number was far too high.
  3032: { complete: true, effects: (v) => [{ kind: 'bonusStats',
    stats: { crit: v('CritMax', 25) / 100 * 0.6, attackSpeed: v('ASMod', 0.3) * 0.3 } }] },
  2512: { effects: () => [{ kind: 'damageAmp', scope: 'attack', percent: 0.15, uptime: 0.25 }] },
  3046: { complete: true, effects: () => [] },
  6675: { complete: true, effects: () => [{ kind: 'bonusStats', stats: { haste: 25 } }] },
  6676: { complete: true, effects: () => [{ kind: 'damageAmp', scope: 'all', percent: 0.01, uptime: 1 }] },
  3078: { complete: true, groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'physical',
    baseAdRatio: v('SpellbladeMultiplier', 2), apRatio: 0 }] },
  6662: { groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'physical',
    baseAdRatio: v('SpellbladeMultiplier', 1.5), apRatio: 0 }] },
  3508: { complete: true, groups: [SPELLBLADE], effects: (v) => [{ kind: 'spellblade', school: 'physical',
    baseAdRatio: v('BaseADRatio', 1.25), apRatio: 0 }] },
  3004: { groups: [TEAR], effects: () => [{ kind: 'bonusStats', stats: { ad: 25 } },
    { kind: 'cooldownProc', school: 'physical', cooldown: 6.5, base: 60 }] },
  3042: { groups: [TEAR], effects: () => [{ kind: 'bonusStats', stats: { ad: 35 } }, { kind: 'onHit', school: 'physical', base: 22, apRatio: 0 },
    { kind: 'cooldownProc', school: 'physical', cooldown: 6.5, base: 65 }] },
  6692: { complete: true, effects: (v) => [
    { kind: 'maxHealthProc', school: 'physical', cooldown: v('Cooldown', 6), percent: v('MeleePercMaxHP', 0.08), rangedMod: v('RangedPercMaxHPMult', 0.625) },
    { kind: 'fightShield', cooldown: v('Cooldown', 6), base: v('MeleeBaseShield', 150), bonusAdRatio: v('MeleeBonusADShieldRatio', 0.4),
      rangedMod: v('RangedShieldMult', 0.5) }] },
  6610: { complete: true, effects: (v) => [
    { kind: 'cooldownProc', school: 'physical', cooldown: v('Cooldown', 10), base: 0, adRatio: v('CritModifier', 0.8) },
    { kind: 'fightHeal', cooldown: v('Cooldown', 10), baseAdRatio: v('HealBaseADRatio', 0.9), maxHealthRatio: v('MissingHealthHeal', 0.04) * 0.5,
      rangedMod: v('RangedHealMod', 0.5) }] },
  3074: { complete: true, groups: [HYDRA], effects: (v) => [cleave(0.4, 0.2),
    { kind: 'cooldownProc', school: 'physical', cooldown: v('Cooldown', 10), base: 0, adRatio: v('ActiveADRatio', 0.8) }] },
  6698: { complete: true, groups: [HYDRA], effects: (v) => [cleave(0.4, 0.2),
    { kind: 'cooldownProc', school: 'physical', cooldown: v('Cooldown', 10), base: 0, adRatio: 0.8 }] },
  6631: { complete: true, groups: [HYDRA], effects: (v) => [cleave(0.4, 0.2),
    { kind: 'cooldownProc', school: 'physical', cooldown: v('Cooldown', 15), base: 0, adRatio: v('ADRatio', 0.8) }] },
  3748: { complete: true, groups: [HYDRA], effects: (v) => [
    { kind: 'maxHealthOnHit', school: 'physical', ratio: v('PrimaryTargetHPRatio', 0.01) + v('SplashHPRatio', 0.03) * 0.25 +
      v('ActivePrimaryTargetHPRatio', 0.04) * 0.1, rangedMod: v('RangedEffectiveness', 0.5) }] },
  3181: { complete: true, effects: (v) => [{ kind: 'nthAttack', every: 5, school: 'physical', base: 0,
    baseAdRatio: v('SkipperADRatio', 1.2), maxHealthRatio: v('MaxStackDamageHPRatio', 0.05), rangedMod: 0.7 }] },
  2501: { complete: true, effects: (v) => [{ kind: 'bonusHealthToAd', ratio: v('HPToADPercentage', 0.025) },
    { kind: 'adAmp', percent: v('MissingHealthAD', 0.1) * 0.4 }] },
  6697: { effects: (v) => [{ kind: 'bonusStats', stats: { ad: v('BaseADBonusMelee', 15) * 0.6 } }] },
  6696: { effects: () => [{ kind: 'utility', label: 'Ultimate back sooner after takedowns' }] },
  2520: { effects: () => [{ kind: 'cooldownProc', school: 'true', cooldown: 20, base: 67, rangedMod: 0.5 }] },
  2517: { complete: true, effects: () => [{ kind: 'bonusAdToHaste', base: 5, ratio: 0.1 }, { kind: 'vamp', melee: 0.05, ranged: 0.05 }] },
  3073: { complete: true, effects: (v) => [{ kind: 'bonusStats', stats: { attackSpeed: v('BonusASMelee', 50) / 100 * 0.25 } }] },
  3142: { complete: true, effects: () => [] },
  3179: { complete: true, effects: () => [] },

  // --- Survivability ---
  3143: { complete: true, effects: (v) => [{ kind: 'critReduction', percent: v('PercentCritDamageReduction', 0.3) }] },
  3110: { complete: true, effects: (v) => [{ kind: 'attackSpeedSlow', percent: Math.abs(v('ASPDSlow', -0.2)), uptime: 0.7 }] },
  6665: { complete: true, effects: (v) => [{ kind: 'bonusResistAmp', percent: v('BonusResistPercentage', 0.3), uptime: 0.71 }] },
  4401: { complete: true, effects: (v) => [{ kind: 'conditionalResist', school: 'magic', amount: v('BonusMagicResist', 70), uptime: 0.69 }] },
  3156: { complete: true, groups: [LIFELINE], effects: (v) => [{ kind: 'shield', school: 'magic', availability: 0.6,
    base: v('ShieldSize', 200), bonusAdRatio: v('ShieldADScaling', 1.5), rangedMod: v('RangedShieldMod', 0.75) }] },
  3053: { complete: true, groups: [LIFELINE], effects: (v) => [{ kind: 'baseAdToAd', ratio: v('ADtoAD', 0.5) },
    { kind: 'shield', school: 'all', availability: 0.6, base: 0, bonusHealthRatio: v('BaseShieldRatio', 0.6) }] },
  6673: { complete: true, groups: [LIFELINE], effects: () => [{ kind: 'shield', school: 'all', availability: 0.6,
    base: 400, perLevel: 30, fromLevel: 8, rangedMod: 0.8 }] },
  2525: { groups: [LIFELINE], effects: () => [{ kind: 'shield', school: 'all', availability: 0.6, base: 350 }] },
  2504: { complete: true, effects: (v) => [{ kind: 'magicBarrier', share: v('ShieldAmount', 0.15) * 0.6 }] },
  3065: { complete: true, effects: (v) => [{ kind: 'healAmp', percent: v('HealingIncrease', 0.25) }] },
  3075: { complete: true, effects: (v) => [{ kind: 'woundsWhenHit', percent: v('GrievousAmount', 0.4), unique: WOUNDS },
    { kind: 'thorns', school: 'magic', base: v('BaseDamage', 20), bonusArmorRatio: v('BonusArmorDamageRatio', 0.1) }] },
  2502: { complete: true, effects: (v) => [{ kind: 'drain', cooldown: v('Cooldown', 4), bonusHealthRatio: v('BonusHealthDrainPercentage', 0.03),
    heal: 0.06 }] },
  // Half a dozen charged hits, each of which also adds Health for good.
  3084: { complete: true, effects: (v) => [
    { kind: 'cooldownProc', school: 'physical', cooldown: v('PerTargetCooldown', 30), base: v('BaseDamage', 70) * 1.05, maxHealthRatio: v('HPRatio', 0.06) * 1.05 },
    { kind: 'growingHealth', stacks: 5, base: v('BaseDamage', 70) * v('DamageToMaxHealthRatio', 0.1),
      maxHealthRatio: v('HPRatio', 0.06) * v('DamageToMaxHealthRatio', 0.1) }] },
  3083: { complete: true, effects: (v) => [{ kind: 'itemHealthAmp', percent: v('HPAmp', 0.12) }] },
  // Enemies rarely stand in the aura: recorded games reached about a tenth of a full burn.
  3068: { complete: true, groups: [IMMOLATE], effects: (v) => [{ kind: 'aura', school: 'magic', base: v('BaseDamagePerTickTOOLTIPONLY', 20),
    bonusHealthRatio: v('HPRatioPerTickTOOLTIPONLY', 1.5) / 100, uptime: 0.12 }] },
  6664: { complete: true, groups: [IMMOLATE], effects: (v) => [{ kind: 'aura', school: 'magic', base: v('BaseDamagePerTickTOOLTIPONLY', 10),
    bonusHealthRatio: v('HPRatioPerTickTOOLTIPONLY', 1.75) / 100, uptime: 0.12 }] },
  3119: { groups: [TEAR], effects: () => [{ kind: 'bonusStats', stats: { hp: 100 } }] },
  3121: { groups: [TEAR], effects: () => [{ kind: 'bonusStats', stats: { hp: 150 } }, { kind: 'fightShield', cooldown: 12, base: 220 }] },
  3190: { effects: (v) => [{ kind: 'shield', school: 'all', availability: 0.6, base: (v('ShieldMinTOOLTIP', 290) + v('ShieldMaxTOOLTIP', 360)) / 2 },
    { kind: 'teamShield', cooldown: 90, amount: 325, allies: 1.5 }] },
  3742: { complete: true, effects: () => [{ kind: 'onHit', school: 'physical', base: 60, apRatio: 0 }] },
  3157: { complete: true, effects: (v) => [{ kind: 'stasis', seconds: v('Duration', 2.5), availability: 0.55 },
    { kind: 'utility', label: `Stasis for ${v('Duration', 2.5)} s` }] },
  3026: { complete: true, effects: () => [{ kind: 'revive', baseHealthShare: 0.5, availability: 0.35 }, { kind: 'utility', label: 'Revives you once' }] },
  3102: { complete: true, groups: [ANNUL], effects: () => [{ kind: 'spellShield', availability: 0.7 }, { kind: 'utility', label: 'Blocks one enemy ability' }] },
  3814: { complete: true, groups: [ANNUL], effects: () => [{ kind: 'spellShield', availability: 0.7 }, { kind: 'utility', label: 'Blocks one enemy ability' }] },
  3139: { effects: () => [{ kind: 'utility', label: 'Removes crowd control' }] },
  // The delayed part mostly still arrives; the heal after a takedown is what helps.
  6333: { effects: () => [{ kind: 'extraLife', melee: 0.08, ranged: 0.03 }, { kind: 'utility', label: 'Delays part of the damage you take' }] },

  // --- For teammates ---
  6617: { effects: (v) => [{ kind: 'healCopies', share: (v('ChainHeal', 0.3) + v('ChainShield', 0.35)) / 2 }] },
  3107: { effects: (v) => [{ kind: 'teamHeal', cooldown: v('Cooldown', 90), amount: (v('HealMin', 150) + v('HealMax', 350)) / 2, allies: 2.5 }] },
  6620: { effects: (v) => [{ kind: 'damageToHeal', share: v('DamageStorageRate', 0.3) * 0.6 }] },
  6621: { effects: () => [{ kind: 'bonusStats', stats: { ap: 35, healShieldPower: 0.045 } }] },
  6616: { effects: (v) => [{ kind: 'bonusStats', stats: { ap: v('APMod', 40) * 0.5, haste: v('AHMod', 15) * 0.5 } },
    { kind: 'utility', label: 'Gives the ally you heal Ability Power' }] },
  3504: { effects: () => [{ kind: 'utility', label: 'Gives the ally you heal attack speed' }] },
  3222: { effects: (v) => [{ kind: 'teamHeal', cooldown: v('Cooldown', 120), amount: (v('HealAmountMin', 100) + v('HealAmountMax', 250)) / 2, allies: 1 },
    { kind: 'utility', label: 'Removes crowd control from an ally' }] },
  3109: { effects: () => [{ kind: 'utility', label: 'Takes part of an ally’s damage' }] },
  2065: { effects: () => [{ kind: 'utility', label: 'Speeds up your team' }] },
  3050: { effects: () => [{ kind: 'ultimateProc', school: 'magic', base: 105, apRatio: 0 }] },
  2524: { effects: () => [{ kind: 'utility', label: 'Attack speed for your team' }] }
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

// The side of the comparison a counter item is an answer for. One that players
// hardly build on the champion is only named for that.
const DEFENSIVE = new Set(['Stasis', 'Revive', 'Cleanse', 'Spell shield', 'Anti-crit', 'Anti attack speed', 'Anti-magic']);
export function counterSides(id) {
  const label = COUNTER_ITEMS[id];
  if (!label) return ['offense', 'defense', 'support'];
  if (Number(id) === 3075) return ['offense', 'defense'];
  return DEFENSIVE.has(label) ? ['defense'] : ['offense'];
}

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

// What an item is worth in this game.
//
// Offense: how much more champion damage the player's tracked hits would have
// dealt with the item, against the enemies actually hit and their current
// Armor, Magic Resist and Health.
// Defense: how much more of the enemies' tracked damage the player would
// survive with the item.
//
// Penetration, resistances and Health follow League's formulas exactly. How
// far ability damage grows with Attack Damage or Ability Power is a general
// estimate (the app does not know each ability's ratios), as are the uptimes
// of conditional effects.

import { damageMultiplier, effectiveResist, giantSlayerBonus } from '../penetrationTracker.js';

// Below these, there is too little tracked champion damage to judge from.
export const MIN_OUTGOING = 1500;
export const MIN_INCOMING = 1000;
// Share of basic-attack damage dealt while attack speed limits it.
const ATTACK_SPEED_UPTIME = 0.75;
// Share of ability damage that more casts would repeat.
const HASTE_UPTIME = 0.5;
// Average share of max Health a target still has when hit.
const AVERAGE_CURRENT_HEALTH = 0.6;
// Share of basic attacks that follow an ability closely enough for Spellblade.
const SPELLBLADE_SHARE = 0.6;
const WOUND_UPTIME = 0.75;
// Burns measured in saved games reached about 70% of "every second after an
// ability hit": targets die, leave range, or were hit by a pet.
const BURN_EFFICIENCY = 0.7;
// Share of enemy shields that go up while the player's mark is on them.
const SHIELD_CUT_UPTIME = 0.6;
const SCHOOLS = ['physical', 'magic', 'true'];
const DEFAULT_CRIT_DAMAGE = 1.75;

// An ability's damage is base + ratio × stat. These are the typical base per
// point of ratio at a level, so stat / (K + stat) is the share that scales.
const abilityPowerBase = (level) => 130 + 15 * level;
const bonusAttackDamageBase = (level) => 50 + 9 * level;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function addStats(target, stats, factor = 1) {
  for (const [key, value] of Object.entries(stats || {})) target[key] = (target[key] || 0) + value * factor;
  return target;
}

// Components the player already holds are used up by the purchase: the item
// only adds what they did not already give, and only costs the rest.
export function purchase(item, owned, items) {
  const stock = new Map();
  for (const id of owned) stock.set(id, (stock.get(id) || 0) + 1);
  const consumed = [];
  const walk = (id) => {
    for (const part of items[id]?.from || []) {
      if (stock.get(part) > 0) {
        stock.set(part, stock.get(part) - 1);
        consumed.push(part);
      } else walk(part);
    }
  };
  walk(item.id);
  const stats = addStats({}, item.stats);
  const given = {};
  let cost = item.cost;
  for (const id of consumed) {
    addStats(stats, items[id]?.stats, -1);
    addStats(given, items[id]?.stats);
    cost -= items[id]?.cost || 0;
  }
  const kept = [...stock].flatMap(([id, count]) => Array(count).fill(id));
  return { stats, given, cost: Math.max(0, cost), consumed, kept };
}

// The owned item that shares a one-per-player group with this one, if any.
function conflict(item, kept, context) {
  if (!item.groups.length) return null;
  const id = kept.find((owned) => (context.me.groups.get(owned) || []).some((group) => item.groups.includes(group)));
  return id ? context.items[id]?.name || 'an item you own' : null;
}

function combinePercent(current, added) {
  return clamp(1 - (1 - clamp(current, 0, 1)) * (1 - clamp(added, -1, 1)), 0, 1);
}

// The player's numbers with the item bought.
function withItem(item, context, { stats: useStats = true, pen: usePen = true, effects: useEffects = true } = {}) {
  const { me } = context;
  const bought = purchase(item, me.owned, context.items);
  const stats = useStats ? bought.stats : {};
  const penStats = usePen ? bought.stats : {};
  const effects = useEffects
    ? item.effects.filter((effect) => !effect.unique || !me.uniques.has(effect.unique))
    : [];
  const of = (kind) => effects.filter((effect) => effect.kind === kind);

  const adaptive = stats.adaptive || 0;
  const ad = me.ad + (stats.ad || 0) + (context.apLean < 0.5 ? adaptive * 0.6 : 0);
  const apAmp = of('apAmp').reduce((total, effect) => total + effect.percent, 0);
  const rawAp = me.ap / (1 + me.apAmp) + (stats.ap || 0) + (context.apLean >= 0.5 ? adaptive : 0);
  const ap = rawAp * (1 + me.apAmp + apAmp);

  const pen = {};
  for (const school of ['physical', 'magic']) {
    const key = school === 'physical' ? 'armorPenPct' : 'magicPenPct';
    const flatStat = school === 'physical' ? penStats.lethality : penStats.magicPen;
    let percent = me.pen[school].percent;
    if (usePen && item.stats[key]) {
      // Percent penetration multiplies up, so a used-up component's share
      // is taken out before the finished item's is put in.
      const given = clamp(bought.given[key] || 0, 0, 0.99);
      percent = combinePercent(clamp(1 - (1 - percent) / (1 - given), 0, 1), item.stats[key]);
    }
    let shred = 0;
    if (usePen) {
      for (const effect of of('percentPen')) {
        if (effect.school === school) percent = combinePercent(percent, effect.percent * effect.uptime);
      }
      for (const effect of of('resistShred')) {
        if (effect.school === school) shred += effect.percent * effect.uptime * (me.ranged ? effect.rangedMod ?? 1 : 1);
      }
    }
    pen[school] = { percent, flat: me.pen[school].flat + (flatStat || 0), shred: clamp(shred, 0, 0.9) };
  }
  return {
    bought, effects, of, ad, ap, pen,
    bonusAd: me.bonusAd + (ad - me.ad),
    crit: clamp(me.crit + (stats.crit || 0), 0, 1),
    critDamage: me.critDamage + (stats.critDamage || 0),
    attackSpeed: 1 + me.attackSpeedBonus + (stats.attackSpeed || 0),
    haste: me.haste + (stats.haste || 0),
    armor: me.armor + (stats.armor || 0),
    mr: me.mr + (stats.mr || 0),
    hp: me.hp + (stats.hp || 0),
    bonusArmor: me.bonusArmor + (stats.armor || 0),
    bonusMr: me.bonusMr + (stats.mr || 0),
    bonusHp: me.bonusHp + (stats.hp || 0)
  };
}

const critFactor = (chance, damage) => 1 + chance * (damage - 1);

function resistOf(target, school) {
  return school === 'physical' ? target.armor : target.mr;
}

function multiplier(resist, pen) {
  return damageMultiplier(effectiveResist(resist * (1 - (pen.shred || 0)), pen.percent, pen.flat));
}

// Total champion damage the tracked hits would have dealt with these numbers.
function dealtWith(next, context) {
  const { me, apLean } = context;
  const level = me.level;
  const amp = (scope) => next.of('damageAmp')
    .filter((effect) => effect.scope === scope)
    .reduce((factor, effect) => factor * (1 + effect.percent * effect.uptime), 1);
  const attackGain = (next.ad / Math.max(1, me.ad)) *
    (critFactor(next.crit, next.critDamage) / critFactor(me.crit, me.critDamage)) *
    (1 + ATTACK_SPEED_UPTIME * (next.attackSpeed / (1 + me.attackSpeedBonus) - 1));
  const apGain = (next.ap - me.ap) / (abilityPowerBase(level) + me.ap);
  const adGain = (next.ad - me.ad) / (bonusAttackDamageBase(level) + me.bonusAd);
  const hasteGain = 1 + HASTE_UPTIME * ((100 + next.haste) / (100 + me.haste) - 1);
  const abilityGain = {
    physical: 1 + (apLean > 0.8 ? apGain : adGain),
    magic: 1 + apLean * apGain + (1 - apLean) * adGain,
    true: 1 + apLean * apGain + (1 - apLean) * adGain
  };
  const schoolAmp = { physical: 1, magic: amp('magic') * amp('magicTrue'), true: amp('magicTrue') };
  let total = 0;
  for (const target of context.outgoing) {
    const ratio = { true: 1 };
    const now = { true: 1 };
    for (const school of ['physical', 'magic']) {
      now[school] = multiplier(resistOf(target, school), next.pen[school]);
      ratio[school] = now[school] / multiplier(resistOf(target, school), me.pen[school]);
    }
    let everything = amp('all');
    for (const effect of next.of('giantSlayer')) {
      everything *= 1 + giantSlayerBonus(target.bonusHealth, effect.max, effect.maxHealth);
    }
    for (const school of SCHOOLS) {
      const scale = ratio[school] * schoolAmp[school] * everything;
      total += target.attack[school] * scale * attackGain * amp('attack');
      total += target.ability[school] * scale * abilityGain[school] * hasteGain * amp('ability');
      total += target.other[school] * scale;
    }
    for (const effect of next.of('healthBurn')) {
      total += target.burnSeconds * BURN_EFFICIENCY * effect.perSecond * target.maxHealth * now[effect.school] * everything;
    }
    for (const effect of next.of('abilityBurn')) {
      total += target.burnSeconds * BURN_EFFICIENCY * (effect.base + effect.apRatio * next.ap) * now[effect.school] * everything;
    }
    for (const effect of next.of('currentHealthOnHit')) {
      total += target.attackHits * (me.ranged ? effect.ranged : effect.melee) * target.maxHealth *
        AVERAGE_CURRENT_HEALTH * now[effect.school] * everything;
    }
    for (const effect of next.of('onHit')) {
      total += target.attackHits * (effect.base + effect.apRatio * next.ap) * now[effect.school] * everything;
    }
    for (const effect of next.of('spellblade')) {
      total += Math.min(target.attackHits, target.abilityHits) * SPELLBLADE_SHARE *
        (effect.baseAdRatio * (next.ad - next.bonusAd) + effect.apRatio * next.ap) * now[effect.school] * everything;
    }
  }
  return total;
}

// Enemy healing and shielding the item would have cut, as a share of the
// player's own champion damage over the same time.
function sustainCut(next, context) {
  if (!(context.gameOutgoing > 0)) return 0;
  let prevented = 0;
  for (const enemy of context.sustain) {
    for (const effect of next.of('wounds')) prevented += effect.percent * enemy.unwounded * enemy.presence * WOUND_UPTIME;
    for (const effect of next.of('woundsWhenHit')) prevented += effect.percent * enemy.unwounded * enemy.attackPresence * WOUND_UPTIME;
    for (const effect of next.of('shieldReaver')) {
      prevented += (context.me.ranged ? effect.ranged : effect.melee) * enemy.shieldAbsorbed * enemy.presence * SHIELD_CUT_UPTIME;
    }
  }
  return prevented / context.gameOutgoing;
}

function offense(item, context, cost) {
  if (context.outgoingTotal < MIN_OUTGOING) return null;
  const base = context.outgoingTotal;
  const gainOf = (flags) => {
    const next = withItem(item, context, flags);
    return dealtWith(next, context) / base - 1 + sustainCut(next, context);
  };
  const stats = gainOf({ pen: false, effects: false });
  const withPen = gainOf({ effects: false });
  const gain = gainOf();
  return { gain, perGold: cost > 0 ? gain / (cost / 1000) : null,
    parts: { stats, pen: withPen - stats, effects: gain - withPen } };
}

// Champion damage the player would have taken from the tracked hits, and
// the Health pool it is taken from.
function takenWith(next, context) {
  const { me } = context;
  let armor = next.armor;
  let mr = next.mr;
  for (const effect of next.of('bonusResistAmp')) {
    armor += next.bonusArmor * effect.percent * effect.uptime;
    mr += next.bonusMr * effect.percent * effect.uptime;
  }
  for (const effect of next.of('conditionalResist')) {
    if (effect.school === 'magic') mr += effect.amount * effect.uptime;
    else armor += effect.amount * effect.uptime;
  }
  const critCut = next.of('critReduction').reduce((total, effect) => total + effect.percent, 0);
  const slow = next.of('attackSpeedSlow').reduce((total, effect) => total + effect.percent * effect.uptime, 0);
  let taken = 0;
  let magicRaw = 0;
  let raw = 0;
  for (const attacker of context.incoming) {
    // Critical hits lose `critCut` of their damage; fewer attacks land when slowed.
    const critLoss = attacker.crit * DEFAULT_CRIT_DAMAGE * clamp(critCut, 0, 1) / critFactor(attacker.crit, DEFAULT_CRIT_DAMAGE);
    const attackFactor = (1 - critLoss) * (1 - clamp(slow, 0, 0.9));
    for (const [part, factor] of [['attack', attackFactor], ['other', 1]]) {
      for (const school of SCHOOLS) {
        const observed = attacker[part][school];
        if (!observed) continue;
        if (school === 'true') { taken += observed * factor; raw += observed; continue; }
        const resistNow = school === 'physical' ? me.armor : me.mr;
        const resistNext = school === 'physical' ? armor : mr;
        const before = observed / multiplier(resistNow, attacker.pen[school]);
        taken += before * multiplier(resistNext, attacker.pen[school]) * factor;
        raw += before;
        if (school === 'magic') magicRaw += before;
      }
    }
  }
  for (const effect of next.of('healAmp')) {
    taken -= Math.min(taken * 0.5, effect.percent * context.healingReceived);
  }
  let hp = next.hp;
  for (const effect of next.of('shield')) {
    const amount = (effect.base || 0) + (effect.bonusAdRatio || 0) * next.bonusAd +
      (effect.bonusHealthRatio || 0) * next.bonusHp + (effect.maxHealthRatio || 0) * next.hp;
    const share = effect.school === 'magic' ? (raw > 0 ? magicRaw / raw : 0) : 1;
    hp += amount * (me.ranged ? effect.rangedMod ?? 1 : 1) * share * effect.availability;
  }
  return { taken, hp };
}

function defense(item, context, cost) {
  if (context.incomingTotal < MIN_INCOMING) return null;
  const none = { bought: null, of: () => [], armor: context.me.armor, mr: context.me.mr, hp: context.me.hp,
    bonusArmor: context.me.bonusArmor, bonusMr: context.me.bonusMr, bonusHp: context.me.bonusHp, bonusAd: context.me.bonusAd };
  const base = takenWith(none, context);
  // How much more enemy damage it takes to bring the player down.
  const gainOf = (flags) => {
    const next = takenWith(withItem(item, context, flags), context);
    return next.taken > 0 ? (next.hp / base.hp) * (base.taken / next.taken) - 1 : 0;
  };
  const stats = gainOf({ effects: false });
  const gain = gainOf();
  return { gain, perGold: cost > 0 ? gain / (cost / 1000) : null, parts: { stats, effects: gain - stats } };
}

export function evaluateItem(item, context) {
  const owned = context.me.owned.includes(item.id);
  const bought = purchase(item, context.me.owned, context.items);
  const result = {
    id: item.id, cost: item.cost, remainingCost: bought.cost, owned,
    // Cannot be bought next to this owned item.
    blockedBy: owned ? null : conflict(item, bought.kept, context),
    partial: !item.complete,
    utility: item.effects.filter((effect) => effect.kind === 'utility').map((effect) => effect.label),
    offense: null, defense: null
  };
  if (owned || result.blockedBy) return result;
  // Owned components count: the gain is what the purchase adds on top of
  // them, per gold still to be paid.
  result.offense = offense(item, context, bought.cost);
  result.defense = defense(item, context, bought.cost);
  return result;
}

export function evaluateItems(items, context) {
  return items.map((item) => evaluateItem(item, context));
}

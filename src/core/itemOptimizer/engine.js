// What a change of build is worth in this game.
//
// Offense: how much more champion damage the player's tracked hits would have
// dealt, against the enemies actually hit and their current Armor, Magic
// Resist and Health.
// Defense: how much more of the enemies' tracked damage the player would
// survive.
// Support: how much more healing and shielding teammates would have received.
//
// Penetration, resistances and Health follow League's formulas exactly, and
// each ability grows the way the game's own files say. Without those, ability
// damage grows at a typical rate. The uptimes of conditional effects are
// estimates.

import { guessedRanks, slotDamage } from './abilityFormulas.js';
import { damageMultiplier, effectiveResist, giantSlayerBonus } from '../penetrationTracker.js';

// Below these, there is too little tracked champion damage to judge from.
export const MIN_OUTGOING = 1500;
export const MIN_INCOMING = 1000;
export const MIN_SUPPORT = 1500;
export const DEFAULT_SELL_SHARE = 0.7;
// Share of added attack speed that turns into hits. 229 purchases in recorded
// games gave 0.81 (± 0.08).
const ATTACK_SPEED_UPTIME = 0.75;
// The same for ability haste: 210 purchases gave 0.74 (± 0.18).
const HASTE_UPTIME = 0.6;
// Share of max Health a target still has when an attack effect hits it. In 72
// recorded games it was 0.58, a little less counting what the attack itself takes.
const AVERAGE_CURRENT_HEALTH = 0.5;
// Attack effects also ride on abilities that count as attacks, and with
// Guinsoo's Rageblade every third attack applies them twice.
const ON_HIT_RATE = 1.3;
const GUINSOO = 3124;
const GUINSOO_RATE = 1.3;
// Spellblade hits per second an ability burn would have been running.
const SPELLBLADE_RATE = 0.155;
const WOUND_UPTIME = 0.75;
// Burns measured in saved games reached about 70% of "every second after an
// ability hit": targets die, leave range, or were hit by a pet.
const BURN_EFFICIENCY = 0.7;
// Share of enemy shields that go up while the player's mark is on them.
const SHIELD_CUT_UPTIME = 0.6;
// Lifesteal heals nothing at full Health.
const VAMP_USED = 0.6;
const VAMP_MAX = 0.4;
// Tanks heal between hits and take about 2.4 times their Health per life, so
// each blocked point counts more than once. From the Defense card, where it
// was fitted to the real lives of 47 tank games.
const FRONT_RESIST_WEIGHT = 1.35;
// Percent of an ability's healing that grows with Ability Power.
const HEAL_POWER_SHARE = 0.5;
const SCHOOLS = ['physical', 'magic', 'true'];
const DEFAULT_CRIT_DAMAGE = 1.75;
const PROC_WINDOWS = [6, 10, 15, 30, 60];
// Effects that show up as damage of their own.
const PROC_KINDS = ['healthBurn', 'abilityBurn', 'currentHealthOnHit', 'onHit', 'nthAttack', 'maxHealthOnHit', 'spellblade', 'cooldownProc', 'maxHealthProc',
  'ultimateProc', 'aura', 'drain', 'thorns'];

// For abilities whose own numbers are not known. Damage is base + ratio ×
// stat, and these are the typical base per point of ratio at a level, so
// stat / (K + stat) is the share that scales. Fitted to recorded hits right
// before and after an item purchase.
const abilityPowerBase = (level) => 110 + 9 * level;
const bonusAttackDamageBase = (level) => 50 + 9 * level;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const levelValue = ({ base = 0, perLevel = 0, fromLevel = 0 }, level) => base + perLevel * Math.max(0, level - fromLevel);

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

export const sellValue = (item) => Math.round(item?.sell ?? (item?.cost || 0) * DEFAULT_SELL_SHARE);

// The owned item that shares a one-per-player group with this one, if any.
function conflict(item, kept, context) {
  if (!item.groups.length) return null;
  const id = kept.find((owned) => (context.me.groups.get(owned) || []).some((group) => item.groups.includes(group)));
  return id ?? null;
}

function combinePercent(current, added) {
  return clamp(1 - (1 - clamp(current, 0, 1)) * (1 - clamp(added, -1, 1)), 0, 1);
}
const withoutPercent = (current, given) => clamp(1 - (1 - current) / (1 - clamp(given || 0, 0, 0.99)), 0, 1);

const schoolPen = { physical: ['armorPenPct', 'lethality'], magic: ['magicPenPct', 'magicPen'] };

// The player's numbers after selling `remove` and buying `add`, in order.
// `gained` and `lost` are the item effects that come and go.
function project(context, { add = [], remove = [] }, { stats: useStats = true, pen: usePen = true, effects: useEffects = true } = {}) {
  const { me } = context;
  const stats = {};
  const pen = { physical: { ...me.pen.physical }, magic: { ...me.pen.magic } };
  const gained = [];
  let lost = [];
  let owned = [...me.owned];
  let cost = 0;
  let refund = 0;
  const known = me.items || new Map();
  for (const item of remove) {
    const at = owned.indexOf(item.id);
    if (at < 0) continue;
    owned.splice(at, 1);
    refund += sellValue(item);
    if (useStats) addStats(stats, item.stats, -1);
    if (usePen) {
      for (const [school, [percentKey, flatKey]] of Object.entries(schoolPen)) {
        if (item.stats[percentKey]) pen[school].percent = withoutPercent(pen[school].percent, item.stats[percentKey]);
        pen[school].flat -= item.stats[flatKey] || 0;
      }
    }
    if (useEffects) lost.push(...item.effects.map((effect) => ({ ...effect, from: item.id })));
  }
  // With nothing sold, the context already knows which effects are taken.
  const uniques = new Set(remove.length ? owned.flatMap((id) => (known.get(id)?.effects || []).map((effect) => effect.unique).filter(Boolean)) : me.uniques);
  // Another owned item still does the same.
  lost = lost.filter((effect) => !effect.unique || !uniques.has(effect.unique));
  for (const item of add) {
    const bought = purchase(item, owned, context.items);
    owned = [...bought.kept, item.id];
    cost += bought.cost;
    if (useStats) addStats(stats, bought.stats);
    if (usePen) {
      for (const [school, [percentKey, flatKey]] of Object.entries(schoolPen)) {
        // Percent penetration multiplies up, so a used-up component's share
        // is taken out before the finished item's is put in.
        if (item.stats[percentKey]) {
          pen[school].percent = combinePercent(withoutPercent(pen[school].percent, bought.given[percentKey]), item.stats[percentKey]);
        }
        pen[school].flat += bought.stats[flatKey] || 0;
      }
    }
    if (!useEffects) continue;
    for (const effect of item.effects) {
      if (effect.unique && uniques.has(effect.unique)) continue;
      if (effect.unique) uniques.add(effect.unique);
      gained.push(effect);
    }
  }
  const pick = (list, kind) => list.filter((effect) => effect.kind === kind);
  const of = (kind) => pick(gained, kind);
  const without = (kind) => pick(lost, kind);
  const sum = (kind, value) => of(kind).reduce((total, effect) => total + value(effect), 0) -
    without(kind).reduce((total, effect) => total + value(effect), 0);
  for (const effect of of('bonusStats')) addStats(stats, effect.stats);
  for (const effect of without('bonusStats')) addStats(stats, effect.stats, -1);

  const hp = Math.max(1, me.hp + (stats.hp || 0));
  const bonusHp = Math.max(0, me.bonusHp + (stats.hp || 0));
  const baseAd = Math.max(0, me.ad - me.bonusAd);
  const adaptive = stats.adaptive || 0;
  const physical = context.apLean < 0.5;
  const ad = Math.max(1, (me.ad + (stats.ad || 0) + (physical ? adaptive * 0.6 : 0) + sum('baseAdToAd', (effect) => effect.ratio * baseAd) +
    sum('bonusHealthToAd', (effect) => effect.ratio * bonusHp)) * (1 + sum('adAmp', (effect) => effect.percent)));
  const apAmp = sum('apAmp', (effect) => effect.percent);
  const rawAp = me.ap / (1 + me.apAmp) + (stats.ap || 0) + (physical ? 0 : adaptive) + sum('bonusHealthToAp', (effect) => effect.ratio * bonusHp);
  const ap = Math.max(0, rawAp * (1 + me.apAmp + apAmp));
  for (const school of ['physical', 'magic']) {
    for (const effect of of('percentPen')) {
      if (effect.school === school && usePen) pen[school].percent = combinePercent(pen[school].percent, effect.percent * effect.uptime);
    }
    for (const effect of without('percentPen')) {
      if (effect.school === school && usePen) pen[school].percent = withoutPercent(pen[school].percent, effect.percent * effect.uptime);
    }
    const shred = usePen ? sum('resistShred', (effect) => effect.school === school
      ? effect.percent * effect.uptime * (me.ranged ? effect.rangedMod ?? 1 : 1) : 0) : 0;
    pen[school] = { percent: pen[school].percent, flat: Math.max(0, pen[school].flat), shred: clamp(shred, -0.9, 0.9) };
  }
  const bonusAd = me.bonusAd + (ad - me.ad);
  return {
    of, without, sum, ad, ap, pen, bonusAd, baseAd, owned, cost, refund,
    crit: clamp(me.crit + (stats.crit || 0), 0, 1),
    critDamage: me.critDamage + (stats.critDamage || 0),
    attackSpeed: Math.max(0.2, 1 + me.attackSpeedBonus + (stats.attackSpeed || 0)),
    haste: Math.max(0, me.haste + (stats.haste || 0) + sum('bonusAdToHaste', (effect) => effect.base + effect.ratio * bonusAd)),
    armor: Math.max(0, me.armor + (stats.armor || 0)),
    mr: Math.max(0, me.mr + (stats.mr || 0)),
    hp, bonusHp,
    bonusArmor: Math.max(0, me.bonusArmor + (stats.armor || 0)),
    bonusMr: Math.max(0, me.bonusMr + (stats.mr || 0)),
    lifeSteal: stats.lifeSteal || 0,
    omnivamp: stats.omnivamp || 0,
    healShieldPower: stats.healShieldPower || 0
  };
}

const critFactor = (chance, damage) => 1 + chance * (damage - 1);
const resistOf = (target, school) => (school === 'physical' ? target.armor : target.mr);

function multiplier(resist, pen) {
  return damageMultiplier(effectiveResist(resist * (1 - (pen.shred || 0)), pen.percent, pen.flat));
}

// What the tracked hits deal at the enemy's current resistances. The tracker
// knows most hits before they were reduced; the rest are taken as they are.
function hits(target, part, school, now) {
  const raw = target.raw?.[part]?.[school];
  return raw > 0 ? raw * now : target[part][school];
}

function procs(target, cooldown) {
  const window = [...PROC_WINDOWS].reverse().find((seconds) => seconds <= cooldown) ?? PROC_WINDOWS[0];
  return (target.procs?.[window] || 0) * window / cooldown;
}

const now = (context, target, school) => (school === 'true' ? 1 : multiplier(resistOf(target, school), context.me.pen[school]));

// Champion damage per enemy at today's build, the base every gain is a share of.
export function baseline(context) {
  const list = context.outgoing.map((target) => ({ name: target.name, amount: ['attack', 'ability', 'other']
    .reduce((sum, part) => sum + SCHOOLS.reduce((all, school) => all + hits(target, part, school, now(context, target, school)), 0), 0) }));
  return { targets: list, total: list.reduce((sum, { amount }) => sum + amount, 0) };
}

const ABILITY_SLOTS = ['Q', 'W', 'E', 'R', 'P'];

const formulaStats = (body) => ({ ap: body.ap, ad: body.ad, bonusAd: body.bonusAd, baseAd: Math.max(0, body.ad - body.bonusAd),
  hp: body.hp, bonusHp: body.bonusHp, baseHp: Math.max(0, body.hp - body.bonusHp),
  armor: body.armor, bonusArmor: body.bonusArmor, baseArmor: Math.max(0, body.armor - body.bonusArmor),
  mr: body.mr, bonusMr: body.bonusMr, baseMr: Math.max(0, body.mr - body.bonusMr), crit: body.crit, critDamage: body.critDamage });

// How much one ability's damage of a type grows from today's stats to `next`.
// Null when its formula is not known.
function slotGain(slot, school, next, context) {
  const { me, abilities } = context;
  const known = abilities?.[slot];
  if (!known) return null;
  if (known.every((entry) => entry.school && entry.school !== school)) {
    // Physical damage the text does not mention is the attack that carries
    // the ability.
    return school === 'physical' ? next.ad / Math.max(1, me.ad) : null;
  }
  const { level } = me;
  const rank = me.ranks?.[slot] ?? guessedRanks(level)[slot];
  const health = context.outgoing.reduce((sum, target) => sum + target.maxHealth, 0) / Math.max(1, context.outgoing.length) || 2500;
  const damage = (body) => slotDamage(abilities, slot, school, { rank, level, stats: formulaStats(body) }, health);
  const today = damage(me);
  const after = today && damage(next);
  return after ? after / today : null;
}

// The same for all ability damage of a type, by what each ability dealt.
// `typical` is the growth of an ability without a known formula.
function abilityGrowth(school, typical, next, context) {
  const { slots, abilities } = context;
  if (!abilities) return typical;
  let weight = 0;
  let grown = 0;
  if (slots) {
    for (const [slot, split] of Object.entries(slots)) {
      const amount = split[school] || 0;
      if (!(amount > 0)) continue;
      weight += amount;
      grown += amount * (slotGain(slot, school, next, context) ?? typical);
    }
    return weight > 0 ? grown / weight : typical;
  }
  // Nobody counted this player's abilities one by one, so all count the same.
  for (const slot of ABILITY_SLOTS) {
    if (!abilities[slot]?.some((entry) => entry.school === school)) continue;
    weight++;
    grown += slotGain(slot, school, next, context) ?? typical;
  }
  return weight > 0 ? grown / weight : typical;
}

// Total champion damage the tracked hits would have dealt with these numbers.
function dealtWith(next, context) {
  const { me, apLean } = context;
  const { level } = me;
  const change = (kind, scope) => {
    const factor = (list) => list.filter((effect) => effect.scope === scope)
      .reduce((product, effect) => product * (1 + effect.percent * effect.uptime), 1);
    return factor(next.of(kind)) / factor(next.without(kind));
  };
  const amp = (scope) => change('damageAmp', scope);
  const attackGain = (next.ad / Math.max(1, me.ad)) *
    (critFactor(next.crit, next.critDamage) / critFactor(me.crit, me.critDamage)) *
    (1 + ATTACK_SPEED_UPTIME * (next.attackSpeed / (1 + me.attackSpeedBonus) - 1));
  const apGain = (next.ap - me.ap) / (abilityPowerBase(level) + me.ap);
  const adGain = (next.ad - me.ad) / (bonusAttackDamageBase(level) + me.bonusAd);
  const hasteGain = 1 + HASTE_UPTIME * ((100 + next.haste) / (100 + me.haste) - 1);
  const mixed = 1 + apLean * apGain + (1 - apLean) * adGain;
  const typical = { physical: 1 + (apLean > 0.8 ? apGain : adGain), magic: mixed, true: mixed };
  const abilityGain = Object.fromEntries(SCHOOLS.map((school) => [school, abilityGrowth(school, typical[school], next, context)]));
  const schoolAmp = { physical: 1, magic: amp('magic') * amp('magicTrue'), true: amp('magicTrue') };
  const rangedOr = (effect, melee, ranged) => (me.ranged ? effect[ranged] : effect[melee]);
  const rangedMod = (effect) => (me.ranged ? effect.rangedMod ?? 1 : 1);
  const all = amp('all');
  const attackAmp = amp('attack') * (1 + next.sum('attackCopies', (effect) => effect.share)) *
    (1 + next.sum('cleave', (effect) => rangedOr(effect, 'melee', 'ranged') * effect.reach));
  const abilityAmp = amp('ability');
  // What sold items really dealt, where the tracker labelled it. It is part of
  // the damage that is neither an attack nor an ability.
  const labelled = (effect) => context.itemDamage?.[effect.from] > 0;
  const soldItems = new Set(PROC_KINDS.flatMap((kind) => next.without(kind)).filter(labelled).map((effect) => effect.from));
  const otherNow = context.outgoing.reduce((sum, target) => sum + SCHOOLS.reduce((all, school) => all + hits(target, 'other', school, now(context, target, school)), 0), 0);
  const soldShare = otherNow > 0 ? Math.min(1, [...soldItems].reduce((sum, id) => sum + context.itemDamage[id], 0) / otherNow) : 0;
  let total = 0;
  let otherLeft = 0;
  const targets = [];
  for (const target of context.outgoing) {
    const after = { true: 1 };
    const ratio = { true: 1 };
    for (const school of ['physical', 'magic']) {
      after[school] = multiplier(resistOf(target, school), next.pen[school]);
      ratio[school] = after[school] / now(context, target, school);
    }
    const slayer = (list) => list.reduce((product, effect) => product * (1 + giantSlayerBonus(target.bonusHealth, effect.max, effect.maxHealth)), 1);
    const everything = all * slayer(next.of('giantSlayer')) / slayer(next.without('giantSlayer'));
    let amount = 0;
    let other = 0;
    for (const school of SCHOOLS) {
      const today = now(context, target, school);
      const scale = ratio[school] * schoolAmp[school] * everything;
      amount += hits(target, 'attack', school, today) * scale * attackGain * attackAmp;
      amount += hits(target, 'ability', school, today) * scale * abilityGain[school] * hasteGain * abilityAmp;
      other += hits(target, 'other', school, today) * scale;
    }
    // Extra hits the effects add. For a sold item the tracked damage goes, and
    // without a label the same estimate, but never more than there was.
    let gone = soldShare * other;
    const onHits = target.attackHits * ON_HIT_RATE * (next.owned.includes(GUINSOO) ? GUINSOO_RATE : 1);
    const flat = (effect) => (effect.base || 0) + (effect.apRatio || 0) * next.ap + (effect.adRatio || 0) * next.ad +
      (effect.baseAdRatio || 0) * next.baseAd + (effect.maxHealthRatio || 0) * next.hp;
    const extra = (kind, value) => {
      const worth = (effect) => value(effect) * after[effect.school] * everything;
      for (const effect of next.of(kind)) amount += worth(effect);
      for (const effect of next.without(kind)) if (!labelled(effect)) gone += worth(effect);
    };
    extra('healthBurn', (effect) => target.burnSeconds * BURN_EFFICIENCY * effect.perSecond * target.maxHealth);
    extra('abilityBurn', (effect) => target.burnSeconds * BURN_EFFICIENCY * flat(effect));
    extra('currentHealthOnHit', (effect) => onHits / (effect.every || 1) * rangedOr(effect, 'melee', 'ranged') * target.maxHealth * AVERAGE_CURRENT_HEALTH);
    extra('onHit', (effect) => onHits * flat(effect));
    extra('nthAttack', (effect) => onHits / effect.every * (flat(effect) + levelValue({ ...effect, base: 0 }, level)) * (effect.amp || 1) * rangedMod(effect));
    extra('maxHealthOnHit', (effect) => onHits * effect.ratio * next.hp * rangedMod(effect));
    extra('spellblade', (effect) => (target.attackHits > 0 ? target.burnSeconds * SPELLBLADE_RATE * flat(effect) : 0));
    extra('cooldownProc', (effect) => procs(target, effect.cooldown) * flat(effect) * rangedMod(effect));
    extra('maxHealthProc', (effect) => procs(target, effect.cooldown) * effect.percent * target.maxHealth * rangedMod(effect));
    extra('ultimateProc', (effect) => (target.ultimates || 0) * flat(effect));
    const kept = Math.max(0, other - gone);
    amount = Math.max(0, amount + kept);
    otherLeft += kept;
    targets.push({ name: target.name, amount });
    total += amount;
  }
  // Effects around the player reach whoever is near, so they are spread over
  // the enemies the way the player's damage is.
  const average = (school) => (context.outgoingTotal > 0 ? context.outgoing.reduce((sum, target) =>
    sum + multiplier(resistOf(target, school), next.pen[school]), 0) / Math.max(1, context.outgoing.length) : 1);
  const attacksTaken = context.incoming.reduce((sum, attacker) => sum + attacker.attackHits, 0);
  const reach = { aura: (effect) => context.fightSeconds * effect.uptime * (effect.base + effect.bonusHealthRatio * next.bonusHp),
    drain: (effect) => context.fightSeconds * 1.7 / effect.cooldown * effect.bonusHealthRatio * next.bonusHp,
    thorns: (effect) => attacksTaken * (effect.base + effect.bonusArmorRatio * next.bonusArmor) };
  let around = 0;
  for (const [kind, value] of Object.entries(reach)) {
    for (const effect of next.of(kind)) around += value(effect);
    for (const effect of next.without(kind)) if (!labelled(effect)) around -= value(effect);
  }
  if (around) {
    const amount = Math.max(-otherLeft, around * average('magic') * all);
    const share = targets.reduce((sum, target) => sum + target.amount, 0) || 1;
    for (const target of targets) target.amount += amount * target.amount / share;
    total += amount;
  }
  return { total: Math.max(0, total), targets };
}

// Enemy healing and shielding the change would have cut, as a share of the
// player's own champion damage over the same time.
function sustainCut(next, context) {
  if (!(context.gameOutgoing > 0)) return 0;
  let prevented = 0;
  for (const enemy of context.sustain) {
    prevented += next.sum('wounds', (effect) => effect.percent * enemy.unwounded * enemy.presence * WOUND_UPTIME);
    prevented += next.sum('woundsWhenHit', (effect) => effect.percent * enemy.unwounded * enemy.attackPresence * WOUND_UPTIME);
    prevented += next.sum('shieldReaver', (effect) => (context.me.ranged ? effect.ranged : effect.melee) * enemy.shieldAbsorbed *
      enemy.presence * SHIELD_CUT_UPTIME);
  }
  return prevented / context.gameOutgoing;
}

// Champion damage the player would have taken from the tracked hits, and
// the Health pool it is taken from.
function takenWith(next, context, dealt) {
  const { me } = context;
  const armor = next.armor + next.sum('bonusResistAmp', (effect) => next.bonusArmor * effect.percent * effect.uptime) +
    next.sum('conditionalResist', (effect) => (effect.school === 'magic' ? 0 : effect.amount * effect.uptime));
  const mr = next.mr + next.sum('bonusResistAmp', (effect) => next.bonusMr * effect.percent * effect.uptime) +
    next.sum('conditionalResist', (effect) => (effect.school === 'magic' ? effect.amount * effect.uptime : 0));
  const critCut = clamp(next.sum('critReduction', (effect) => effect.percent), -1, 1);
  const slow = clamp(next.sum('attackSpeedSlow', (effect) => effect.percent * effect.uptime), -0.9, 0.9);
  let taken = 0;
  let magicTaken = 0;
  let abilityHits = 0;
  let abilityDamage = 0;
  for (const attacker of context.incoming) {
    // Critical hits lose `critCut` of their damage; fewer attacks land when slowed.
    const critLoss = attacker.crit * DEFAULT_CRIT_DAMAGE * critCut / critFactor(attacker.crit, DEFAULT_CRIT_DAMAGE);
    const attackFactor = (1 - critLoss) * (1 - slow);
    for (const [part, factor] of [['attack', attackFactor], ['other', 1]]) {
      for (const school of SCHOOLS) {
        const observed = attacker[part][school];
        const raw = attacker.raw?.[part]?.[school];
        if (!observed && !raw) continue;
        if (school === 'true') { taken += (raw || observed) * factor; continue; }
        const resistNow = school === 'physical' ? me.armor : me.mr;
        const resistNext = school === 'physical' ? armor : mr;
        const before = raw > 0 ? raw : observed / multiplier(resistNow, attacker.pen[school]);
        const amount = before * multiplier(resistNext, attacker.pen[school]) * factor;
        taken += amount;
        if (school === 'magic') magicTaken += amount;
        if (part === 'other') abilityDamage += amount;
      }
    }
    abilityHits += attacker.otherHits || 0;
  }
  const { level } = me;
  const rangedMod = (effect) => (me.ranged ? effect.rangedMod ?? 1 : 1);
  const melee = (effect) => (me.ranged ? effect.ranged : effect.melee);
  const magicShare = taken > 0 ? magicTaken / taken : 0;
  // Healing and shields that come back during the tracked damage.
  let healed = Math.min(taken * 0.5, next.sum('healAmp', (effect) => effect.percent * context.healingReceived));
  if (dealt > 0) {
    const attackShare = context.attackShare ?? 0;
    const vamp = next.lifeSteal * attackShare + next.omnivamp + next.sum('vamp', melee);
    healed += clamp(vamp * dealt * VAMP_USED, -taken * VAMP_MAX, taken * VAMP_MAX);
  }
  const windows = (cooldown) => context.outgoing.reduce((sum, target) => sum + procs(target, cooldown), 0);
  healed += next.sum('fightShield', (effect) => windows(effect.cooldown) * (effect.base + (effect.bonusAdRatio || 0) * next.bonusAd) * rangedMod(effect) * 0.6);
  healed += next.sum('fightHeal', (effect) => windows(effect.cooldown) * (effect.baseAdRatio * next.baseAd + effect.maxHealthRatio * next.hp) * rangedMod(effect) * 0.7);
  healed += next.sum('spellbladeHeal', (effect) => context.outgoing.reduce((sum, target) => sum + target.burnSeconds, 0) * SPELLBLADE_RATE *
    (effect.apRatio * next.ap + effect.maxHealthRatio * next.hp) * 0.6);
  taken = Math.max(taken * 0.3, taken - healed);

  let hp = next.hp + next.sum('growingHealth', (effect) => effect.stacks * (effect.base + effect.maxHealthRatio * next.hp)) +
    next.sum('itemHealthAmp', (effect) => effect.percent * (next.bonusHp));
  hp += next.sum('shield', (effect) => {
    const amount = levelValue(effect, level) + (effect.bonusAdRatio || 0) * next.bonusAd +
      (effect.bonusHealthRatio || 0) * next.bonusHp + (effect.maxHealthRatio || 0) * next.hp;
    return amount * rangedMod(effect) * (effect.school === 'magic' ? magicShare : 1) * effect.availability;
  });
  hp += next.sum('revive', (effect) => effect.baseHealthShare * Math.max(0, next.hp - next.bonusHp) * effect.availability);
  // A second or two in which nothing can hit, at the pace of these fights.
  hp += next.sum('stasis', (effect) => Math.min(next.hp * 0.4, effect.seconds * taken / Math.max(20, context.fightSeconds) * effect.availability * 1.5));
  hp += next.sum('spellShield', (effect) => (abilityHits > 0 ? Math.min(next.hp * 0.25, abilityDamage / abilityHits * 1.8) * effect.availability : 0));
  const extra = next.sum('magicBarrier', (effect) => effect.share * Math.min(1, magicShare / 0.25)) +
    next.sum('drain', (effect) => effect.heal) + next.sum('extraLife', melee);
  return { taken, hp: hp * (1 + extra) };
}

const unchanged = (context) => project(context, {});

function offense(plan, context, base) {
  if ((context.measured?.dealt ?? context.outgoingTotal) < MIN_OUTGOING) return null;
  const gainOf = (flags) => {
    const next = project(context, plan, flags);
    const dealt = dealtWith(next, context);
    return { gain: dealt.total / base.total - 1 + sustainCut(next, context), targets: dealt.targets };
  };
  const stats = gainOf({ pen: false, effects: false }).gain;
  const withPen = gainOf({ effects: false }).gain;
  const { gain, targets } = gainOf();
  const before = new Map(base.targets.map((target) => [target.name, target.amount]));
  return { gain, parts: { stats, pen: withPen - stats, effects: gain - withPen },
    targets: targets.map(({ name, amount }) => ({ name, gain: before.get(name) > 0 ? amount / before.get(name) - 1 : 0,
      share: base.total > 0 ? (before.get(name) || 0) / base.total : 0 })) };
}

function defense(plan, context, base) {
  // How much was seen, not how much it comes to over another stretch of time.
  if ((context.incomingSeen ?? context.incomingTotal) < MIN_INCOMING) return null;
  const start = takenWith(unchanged(context), context, base.total);
  const weight = context.me.front ? FRONT_RESIST_WEIGHT : 1;
  // How much more enemy damage it takes to bring the player down.
  const gainOf = (flags) => {
    const next = project(context, plan, flags);
    const { taken, hp } = takenWith(next, context, base.total);
    const cut = start.taken > 0 ? 1 - taken / start.taken : 0;
    return (hp / start.hp) / Math.max(0.1, 1 - weight * cut) - 1;
  };
  const stats = gainOf({ effects: false });
  const gain = gainOf();
  return { gain, parts: { stats, effects: gain - stats } };
}

// Healing and shielding for teammates, for champions who do that.
function support(plan, context) {
  const given = context.support;
  if (!(given?.amount >= MIN_SUPPORT)) return null;
  const { me } = context;
  const next = project(context, plan);
  const power = (1 + (me.healShieldPower || 0) + next.healShieldPower) / (1 + (me.healShieldPower || 0));
  const strength = 1 + HEAL_POWER_SHARE * (next.ap - me.ap) / (abilityPowerBase(me.level) + me.ap);
  const haste = 1 + HASTE_UPTIME * ((100 + next.haste) / (100 + me.haste) - 1);
  const copies = 1 + next.sum('healCopies', (effect) => effect.share);
  const flat = next.sum('teamHeal', (effect) => given.fightSeconds / effect.cooldown * effect.amount * effect.allies) +
    next.sum('teamShield', (effect) => given.fightSeconds / effect.cooldown * effect.amount * effect.allies) +
    next.sum('damageToHeal', (effect) => effect.share * context.outgoingTotal * 0.5);
  const gain = power * strength * haste * copies * (1 + flat / given.amount) - 1;
  return { gain, parts: { stats: power * strength * haste - 1, effects: gain - (power * strength * haste - 1) } };
}

const perGold = (result, cost) => result && { ...result, perGold: cost > 0 ? result.gain / (cost / 1000) : null };

// What a whole change of build is worth: { add: [items], remove: [items] }.
export function evaluateBuild(plan, context) {
  const base = baseline(context);
  const { cost, refund, owned } = project(context, plan);
  const net = Math.max(0, cost - refund);
  return { cost, refund, net, owned, offense: perGold(offense(plan, context, base), net),
    defense: perGold(defense(plan, context, base), net), support: perGold(support(plan, context), net) };
}

export function evaluateItem(item, context) {
  const owned = context.me.owned.includes(item.id);
  const bought = purchase(item, context.me.owned, context.items);
  const blocker = owned ? null : conflict(item, bought.kept, context);
  const result = {
    id: item.id, cost: item.cost, remainingCost: bought.cost, owned,
    // Cannot be bought next to this owned item.
    blockedBy: blocker ? context.items[blocker]?.name || 'an item you own' : null, blockedById: blocker,
    partial: !item.complete,
    utility: item.effects.filter((effect) => effect.kind === 'utility').map((effect) => effect.label),
    offense: null, defense: null, support: null
  };
  if (owned || result.blockedBy) return result;
  // Owned components count: the gain is what the purchase adds on top of
  // them, per gold still to be paid.
  const { offense: damage, defense: life, support: help } = evaluateBuild({ add: [item] }, context);
  return { ...result, offense: damage, defense: life, support: help };
}

export function evaluateItems(items, context) {
  return items.map((item) => evaluateItem(item, context));
}

// The player as they would be with these changes, to ask what comes after.
export function contextAfter(plan, context) {
  const next = project(context, plan);
  const { me } = context;
  const before = baseline(context);
  const dealt = dealtWith(next, context);
  const grown = new Map(dealt.targets.map((target, index) => [target.name, before.targets[index].amount > 0 ? target.amount / before.targets[index].amount : 1]));
  const items = new Map(me.items || []);
  for (const item of plan.add || []) items.set(item.id, item);
  const uniques = new Set();
  const groups = new Map();
  let apAmp = 0;
  for (const id of next.owned) {
    const item = items.get(id);
    if (!item) continue;
    if (item.groups.length) groups.set(id, item.groups);
    for (const effect of item.effects) {
      if (effect.unique) uniques.add(effect.unique);
      if (effect.kind === 'apAmp') apAmp += effect.percent;
    }
  }
  const scaled = (split, factor) => Object.fromEntries(SCHOOLS.map((school) => [school, split[school] * factor]));
  const outgoing = context.outgoing.map((target) => {
    const factor = grown.get(target.name) ?? 1;
    // The growth already holds the new penetration, which the damage before
    // resistances gets again when it is read.
    const before = (school) => (school === 'true' ? 1 : now(context, target, school) /
      multiplier(resistOf(target, school), { percent: next.pen[school].percent, flat: next.pen[school].flat }));
    const rawParts = (split) => Object.fromEntries(SCHOOLS.map((school) => [school, split[school] * factor * before(school)]));
    return { ...target, attack: scaled(target.attack, factor), ability: scaled(target.ability, factor), other: scaled(target.other, factor),
      ...(target.raw && { raw: Object.fromEntries(Object.entries(target.raw).map(([part, split]) => [part, rawParts(split)])) }) };
  });
  const slots = context.slots && Object.fromEntries(Object.entries(context.slots).map(([slot, split]) => [slot,
    Object.fromEntries(SCHOOLS.map((school) => [school, (split[school] || 0) * (slotGain(slot, school, next, context) ?? 1)]))]));
  const itemDamage = context.itemDamage && Object.fromEntries(Object.entries(context.itemDamage).filter(([id]) => next.owned.includes(Number(id))));
  return {
    ...context, outgoing, itemDamage, slots, measured: context.measured ?? { dealt: context.outgoingTotal }, outgoingTotal: dealt.total, gameOutgoing: context.gameOutgoing * (before.total > 0 ? dealt.total / before.total : 1),
    me: { ...me, owned: next.owned, items, uniques, groups, apAmp,
      ad: next.ad, ap: next.ap, bonusAd: next.bonusAd, crit: next.crit, critDamage: next.critDamage, attackSpeedBonus: next.attackSpeed - 1,
      haste: next.haste, armor: next.armor, mr: next.mr, hp: next.hp, bonusArmor: next.bonusArmor, bonusMr: next.bonusMr, bonusHp: next.bonusHp,
      healShieldPower: (me.healShieldPower || 0) + next.healShieldPower,
      pen: { physical: { percent: next.pen.physical.percent, flat: next.pen.physical.flat }, magic: { percent: next.pen.magic.percent, flat: next.pen.magic.flat } } }
  };
}

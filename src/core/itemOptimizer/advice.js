// From item values to answers: the best damage item, the best defensive item
// (for healers, the best one for the team), which of them to buy, what to buy
// with the gold in hand, the next three items, and swaps once a build is full.

import { damageMultiplier } from '../penetrationTracker.js';
import { contextAfter, evaluateBuild, evaluateItem, evaluateItems, purchase, sellValue } from './engine.js';
import { counterSides } from './itemEffects.js';

export const BUILD_SLOTS = 6;
// An item the champion rarely buys has to be clearly better to be named, one
// that nobody buys even more so.
const UNLISTED_FACTOR = 0.8;
const RARE_FACTOR = 0.88;
const RARE_PICK_RATE = 3;
// Within this much of the best, what most players build decides.
const TIE_MARGIN = 0.93;
const MIN_GAIN = 0.03;
// How much each side counts per class, for one number across both.
const ROLE_WEIGHTS = Object.freeze({
  tank: { offense: 0.2, defense: 1, support: 0 },
  bruiser: { offense: 0.85, defense: 0.9, support: 0 },
  enchanter: { offense: 0.15, defense: 0.45, support: 1 },
  mage: { offense: 1, defense: 0.35, support: 0 },
  marksman: { offense: 1, defense: 0.35, support: 0 },
  assassin: { offense: 1, defense: 0.35, support: 0 }
});
const DEFAULT_WEIGHTS = { offense: 1, defense: 0.5, support: 0 };
// Damage dealers are only told to buy defense when they keep dying the same
// way. In recorded games that was the case about every tenth time.
const DEATH_WINDOW = 480;
const DEATHS_FOR_DEFENSE = 4;
const ONE_ATTACKER = 0.5;
const ONE_SCHOOL = 0.75;
const DEFENSE_NEARLY = 0.7;
// A swap costs a finished item, so the gain has to be clear. More so for what
// numbers do not show: effects like Stasis, Health a tank has collected, and
// auras or healing between fights.
const SWAP_MIN = 0.15;
const SWAP_FRONT_MIN = 0.2;
const SWAP_SPECIAL_MIN = 0.25;
const GROWING = new Set([3084, 3041, 6657, 3040, 3042, 3121]);
const SWAP_CANDIDATES = 8;

const SIDES = ['offense', 'defense', 'support'];
const sum = (split) => split.physical + split.magic + split.true;

export const weightsFor = (role) => ROLE_WEIGHTS[role] || DEFAULT_WEIGHTS;

// Both sides in one number, in the share of the item's own class.
export function combined(result, role, key = 'perGold') {
  const weights = weightsFor(role);
  return SIDES.reduce((total, side) => total + weights[side] * (result[side]?.[key] ?? 0), 0);
}

const listed = (row) => row.site !== null && row.site !== undefined;
// How far players' own choices back an item.
const trust = (row) => (!listed(row) ? UNLISTED_FACTOR : row.site.pickRate < RARE_PICK_RATE ? RARE_FACTOR : 1);
const scoreOf = (row, side) => (row[side]?.perGold ?? 0) * trust(row);

// Valued rows, best first. Items nobody builds step back a little.
export function rank(rows, side) {
  return rows.filter((row) => row[side] && row[side].gain >= MIN_GAIN && row[side].perGold !== null && !row.owned && !row.blockedBy &&
    (listed(row) || counterSides(row.id).includes(side)))
    .sort((a, b) => scoreOf(b, side) - scoreOf(a, side));
}

// The item to name: the best one, or what players trust more when it is as good.
export function pickItem(rows, side) {
  const ranked = rank(rows, side);
  const [top] = ranked;
  if (!top) return null;
  return ranked.filter((row) => scoreOf(row, side) >= TIE_MARGIN * scoreOf(top, side))
    .sort((a, b) => (b.site?.pickRate ?? 0) - (a.site?.pickRate ?? 0))[0];
}

// How the player has been dying lately, when there is a pattern.
export function deathPattern(context, now) {
  const recent = (context.deaths || []).filter((death) => death.time > now - DEATH_WINDOW && death.total > 0);
  if (recent.length < 2) return null;
  const by = new Map();
  const schools = { physical: 0, magic: 0, true: 0 };
  let total = 0;
  for (const death of recent) {
    total += death.total;
    for (const { name, amount } of death.by) by.set(name, (by.get(name) || 0) + amount);
    for (const school of Object.keys(schools)) schools[school] += death.schools[school];
  }
  const [attacker, amount] = [...by].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const [school, most] = Object.entries(schools).sort((a, b) => b[1] - a[1])[0];
  return { count: recent.length, attacker, attackerShare: amount / total, school, schoolShare: most / total, minutes: DEATH_WINDOW / 60,
    repeated: recent.length >= DEATHS_FOR_DEFENSE && (amount / total >= ONE_ATTACKER || most / total >= ONE_SCHOOL) };
}

// Which pick to buy: the side the class lives by, unless it is not worth much
// or a damage dealer keeps dying the same way.
export function markSide({ offense, defense, support }, { role, front, deaths }) {
  if (role === 'enchanter' && support) return { side: 'support', why: 'class' };
  if (!offense) return defense ? { side: 'defense', why: 'only' } : null;
  if (!defense) return { side: 'offense', why: 'only' };
  if (role === 'tank') return { side: 'defense', why: 'class' };
  const ratio = defense.defense.perGold / offense.offense.perGold;
  if (role === 'bruiser' || front) {
    const { offense: damage, defense: life } = weightsFor('bruiser');
    return ratio * life >= damage ? { side: 'defense', why: 'better' } : { side: 'offense', why: 'better' };
  }
  // Something the champion can use, not armor on someone who never wears it.
  const usable = (defense.site?.pickRate ?? 0) >= 3 || (defense.offense?.gain ?? 0) >= MIN_GAIN;
  if (deaths?.repeated && ratio >= DEFENSE_NEARLY && usable) return { side: 'defense', why: 'deaths' };
  return { side: 'offense', why: 'class' };
}

const percent = (value) => `${Math.round(value * 100)}%`;
const thousands = (value) => Math.round(value).toLocaleString('en-US');
const NAMES = { physical: 'physical', magic: 'magic', true: 'true' };

function outgoingSplit(context) {
  const total = { physical: 0, magic: 0, true: 0 };
  for (const target of context.outgoing) for (const part of ['attack', 'ability', 'other']) for (const school of Object.keys(total)) total[school] += target[part][school];
  const all = sum(total) || 1;
  return { physical: total.physical / all, magic: total.magic / all, true: total.true / all };
}

export function incomingSplit(context) {
  const total = { physical: 0, magic: 0, true: 0 };
  const attackers = [];
  let attacks = 0;
  for (const attacker of context.incoming) {
    let amount = 0;
    for (const part of ['attack', 'other']) {
      for (const school of Object.keys(total)) {
        const hit = attacker.raw?.[part]?.[school] || attacker[part][school];
        total[school] += hit;
        amount += hit;
        if (part === 'attack') attacks += hit;
      }
    }
    attackers.push({ name: attacker.name, amount });
  }
  const all = sum(total) || 1;
  attackers.sort((a, b) => b.amount - a.amount);
  return { physical: total.physical / all, magic: total.magic / all, true: total.true / all, attacks: attacks / all,
    attackers: attackers.map((attacker) => ({ ...attacker, share: attacker.amount / all })) };
}

const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '');

// Why this item, in at most two short sentences.
export function explain(row, item, side, context) {
  const reasons = [];
  const kinds = new Set(item.effects.map((effect) => effect.kind));
  if (side === 'offense') {
    const parts = row.offense.parts;
    const split = outgoingSplit(context);
    const school = split.physical >= split.magic ? 'physical' : 'magic';
    const stat = school === 'physical' ? 'armor' : 'mr';
    const label = school === 'physical' ? 'Armor' : 'Magic Resist';
    const weight = context.outgoing.reduce((all, target) => all + sum(target.attack) + sum(target.ability) + sum(target.other), 0) || 1;
    const targets = [...context.outgoing].map((target) => ({ target, share: (sum(target.attack) + sum(target.ability) + sum(target.other)) / weight }));
    if (parts.pen >= 0.04) {
      const thick = targets.filter(({ share }) => share >= 0.1).sort((a, b) => b.target[stat] - a.target[stat]).slice(0, 2);
      reasons.push(`${list(thick.map(({ target }) => `${target.name} (${Math.round(target[stat])})`))} ${thick.length > 1 ? 'have' : 'has'} the most ${label} among those you hit, and ${percent(split[school])} of your damage is ${NAMES[school]}.`);
    }
    const shred = item.effects.find((effect) => effect.kind === 'resistShred');
    if (shred) reasons.push(`It lowers the ${shred.school === 'physical' ? 'Armor' : 'Magic Resist'} of whoever you hit, which helps your team as well.`);
    if (kinds.has('spellblade')) reasons.push('Your attacks after an ability hit much harder with it.');
    const health = targets.reduce((all, { target, share }) => all + target.maxHealth * share, 0);
    if (kinds.has('healthBurn') || kinds.has('currentHealthOnHit') || kinds.has('maxHealthProc')) reasons.push(`It deals damage by Health, and those you hit average ${thousands(health)}.`);
    if (kinds.has('giantSlayer') && parts.effects >= 0.02) reasons.push('It hits enemies with a lot of extra Health harder.');
    if (kinds.has('wounds') || kinds.has('woundsWhenHit')) {
      const healers = [...context.sustain].sort((a, b) => b.unwounded - a.unwounded).filter((enemy) => enemy.unwounded >= 1500).slice(0, 2);
      if (healers.length && !context.me.uniques.has('wounds')) reasons.push(`It cuts healing: ${list(healers.map((enemy) => `${enemy.name} healed ${thousands(enemy.unwounded)}`))} without any anti-heal.`);
    }
    if (kinds.has('shieldReaver')) {
      const shielded = [...context.sustain].sort((a, b) => b.shieldAbsorbed - a.shieldAbsorbed).slice(0, 2).filter((enemy) => enemy.shieldAbsorbed >= 1500);
      if (shielded.length) reasons.push(`It cuts shields: ${list(shielded.map((enemy) => `${enemy.name}’s blocked ${thousands(enemy.shieldAbsorbed)}`))}.`);
    }
    if (kinds.has('apAmp') && context.me.ap >= 100 && !kinds.has('abilityBurn')) {
      const amp = item.effects.find((effect) => effect.kind === 'apAmp').percent;
      reasons.push(`It raises all of your Ability Power by ${percent(amp)}, and you already have ${thousands(context.me.ap)}.`);
    }
    if (kinds.has('attackCopies')) reasons.push(`Its extra bolts copy your attacks, which are ${percent(context.attackShare)} of your damage.`);
    if (!reasons.length) {
      reasons.push(parts.effects > parts.stats ? 'Its effect adds the most to the hits you land.'
        : context.attackShare >= 0.5 ? `Its stats fit how you deal damage: ${percent(context.attackShare)} is basic attacks.` : 'Its stats add the most to the abilities you land.');
    }
  } else if (side === 'defense') {
    const split = incomingSplit(context);
    const school = split.physical >= split.magic ? 'physical' : 'magic';
    const from = split.attackers.filter((attacker) => attacker.share >= 0.2).slice(0, 2);
    const { stats } = item;
    if ((school === 'physical' && stats.armor > 0) || (school === 'magic' && (stats.mr > 0 || kinds.has('magicBarrier')))) {
      reasons.push(`${percent(split[school])} of the damage thrown at you is ${NAMES[school]}${from.length ? `, most of it from ${list(from.map(({ name }) => name))}` : ''}.`);
    } else if ((school === 'physical' && stats.mr > 0 && !stats.armor && context.me.armor > 40) || (school === 'magic' && stats.armor > 0 && !stats.mr && context.me.mr > 40)) {
      const resist = school === 'physical' ? context.me.armor : context.me.mr;
      reasons.push(`Most damage is ${NAMES[school]}, but your ${Math.round(resist)} ${school === 'physical' ? 'Armor' : 'Magic Resist'} already blocks ${percent(1 - damageMultiplier(resist))} of it.`);
    } else if (from.length) reasons.push(`${list(from.map(({ name, share }) => `${name} (${percent(share)})`))} ${from.length > 1 ? 'deal' : 'deals'} most of your damage taken.`);
    if (kinds.has('critReduction') || kinds.has('attackSpeedSlow')) reasons.push(`Basic attacks are ${percent(split.attacks)} of it.`);
    if (kinds.has('healAmp') && context.healingReceived > 1000) reasons.push(`It strengthens the ${thousands(context.healingReceived)} healing you get in fights.`);
    if (kinds.has('stasis')) reasons.push('Stasis skips the burst that kills you.');
    if (kinds.has('spellShield')) reasons.push('It blocks the first ability of a fight.');
    if (kinds.has('shield')) reasons.push('Its shield catches you at low Health.');
  } else {
    reasons.push(item.stats.healShieldPower > 0 ? 'It makes every heal and shield you give stronger.' : 'It adds the most healing and shielding for your team.');
  }
  return reasons.slice(0, 2);
}

// The same sentence about a teammate.
export const aboutThem = (text) => text.replace(/\byour\b/g, 'their').replace(/\b(at|kills|catches) you\b/g, '$1 them').replace(/\byou\b/g, 'they');

const usesSlot = (id, items) => !!items[id] && !items[id].minor;
export const usedSlots = (owned, items) => owned.filter((id) => usesSlot(id, items)).length;

// The most the gold in hand buys towards an item: the item itself, or the
// parts of it that fit into the free slots.
export function shoppingList({ id, owned, gold, items }) {
  const item = items[id];
  if (!item || !Number.isFinite(gold)) return null;
  const whole = purchase({ id, stats: {}, cost: item.cost }, owned, items);
  const free = BUILD_SLOTS - usedSlots(whole.kept, items);
  if (whole.cost <= gold && free >= 1) return { complete: true, buy: [id], cost: whole.cost, left: Math.floor(gold - whole.cost), missing: 0 };
  const stock = new Map();
  for (const part of owned) stock.set(part, (stock.get(part) || 0) + 1);
  // Every way to pay for some of the missing parts of `part`.
  const options = (part, depth) => {
    if (stock.get(part) > 0) {
      stock.set(part, stock.get(part) - 1);
      return [[]];
    }
    const children = depth < 4 ? (items[part]?.from || []).map((child) => options(child, depth + 1)) : [];
    let some = [[]];
    for (const child of children) some = some.flatMap((one) => child.map((two) => [...one, ...two]));
    return depth === 0 ? some : [...some, [part]];
  };
  // Priced one after the other, because an owned part is only used up once.
  const priced = (buy) => {
    let stock = [...owned];
    let cost = 0;
    for (const part of buy) {
      const bought = purchase({ id: part, stats: {}, cost: items[part]?.cost || 0 }, stock, items);
      cost += bought.cost;
      stock = [...bought.kept, part];
    }
    return { buy, cost, slots: usedSlots(stock, items) };
  };
  const best = options(id, 0).map(priced).filter((option) => option.cost > 0 && option.cost <= gold && option.slots <= BUILD_SLOTS)
    .sort((a, b) => b.cost - a.cost || a.buy.length - b.buy.length)[0];
  return { complete: false, buy: best?.buy ?? [], cost: best?.cost ?? 0, left: Math.floor(gold - (best?.cost ?? 0)),
    missing: Math.max(0, Math.ceil(whole.cost - gold)), noSlot: free < 1 };
}

// The best order for the next items. Each purchase changes what is worth
// buying after it, so every step looks at the build as it would be then.
export function planItems({ context, pool, engineItem, role, first = null, count = 3 }) {
  const steps = [];
  let current = context;
  const hasBoots = context.me.owned.some((id) => context.items[id]?.boots);
  for (let step = 0; step < count; step++) {
    const rows = [...pool].map(([id, { site }]) => ({ item: engineItem(id), site })).filter(({ item }) => item)
      .map(({ item, site }) => ({ ...evaluateItem(item, current), site }));
    const score = (row) => combined(row, role) * trust(row);
    const open = rows.filter((row) => !row.owned && !row.blockedBy && (row.offense || row.defense || row.support));
    const chosen = (step === 0 && first && open.find((row) => row.id === first)) || open.sort((a, b) => score(b) - score(a))[0];
    if (!chosen || !(score(chosen) > 0)) break;
    const item = engineItem(chosen.id);
    const kept = purchase(item, current.me.owned, context.items).kept;
    // The last slot belongs to boots while there are none.
    if (usedSlots(kept, context.items) + 1 > BUILD_SLOTS - (hasBoots ? 0 : 1)) break;
    steps.push({ id: chosen.id, cost: chosen.remainingCost, offense: chosen.offense?.gain ?? null, defense: chosen.defense?.gain ?? null,
      support: chosen.support?.gain ?? null });
    current = contextAfter({ add: [item] }, current);
  }
  if (!steps.length) return null;
  const all = evaluateBuild({ add: steps.map((step) => engineItem(step.id)) }, context);
  return { steps, build: all.owned.filter((id) => usesSlot(id, context.items)), cost: all.cost, offense: all.offense?.gain ?? null, defense: all.defense?.gain ?? null, support: all.support?.gain ?? null };
}

// What a swap gives up besides numbers.
const special = (item) => item.effects.find((effect) => effect.kind === 'utility')?.label || null;

// With every slot taken, the best exchange of an owned item for another one.
export function swapAdvice({ context, pool, engineItem, role }) {
  const { items } = context;
  const { owned } = context.me;
  if (usedSlots(owned, items) < BUILD_SLOTS) return null;
  // While a part can still grow into a finished item, there is no need to sell.
  if (owned.some((id) => usesSlot(id, items) && items[id].part)) return { full: true, swap: null };
  const sellable = [...new Set(owned)].filter((id) => usesSlot(id, items) && !items[id].boots).map((id) => engineItem(id)).filter(Boolean);
  const candidates = evaluateItems([...pool.keys()].map((id) => engineItem(id)).filter(Boolean), context);
  let best = null;
  const top = new Set(candidates.filter((row) => !row.owned).sort((a, b) => combined(b, role) - combined(a, role)).slice(0, SWAP_CANDIDATES).map((row) => row.id));
  for (const row of candidates) if (row.blockedById && !row.owned) top.add(row.id);
  for (const sold of sellable) {
    for (const id of top) {
      const item = engineItem(id);
      const rest = owned.filter((other) => other !== sold.id);
      if (rest.some((other) => (engineItem(other)?.groups || []).some((group) => item.groups.includes(group)))) continue;
      const result = evaluateBuild({ add: [item], remove: [sold] }, context);
      const gain = combined(result, role, 'gain') - (listed({ site: pool.get(id)?.site }) ? 0 : 0.03);
      if (best && gain <= best.gain) continue;
      best = { sell: sold.id, buy: id, gain, refund: sellValue(sold), cost: item.cost, net: result.net, special: special(sold),
        offense: result.offense?.gain ?? null, defense: result.defense?.gain ?? null, support: result.support?.gain ?? null };
    }
  }
  const least = !best ? 0 : best.special || GROWING.has(best.sell) ? SWAP_SPECIAL_MIN : context.me.front ? SWAP_FRONT_MIN : SWAP_MIN;
  const worthIt = best && best.gain >= least;
  return { full: true, swap: worthIt ? best : null };
}

// Where Live Stats names another item, and why the two differ.
export function liveStatsNote({ tracked, picks, rows, nameOf }) {
  const notes = [];
  for (const [side, advice, scope] of [['offense', tracked?.penetration?.advice, 'only weighs penetration against two or three damage items'],
    ['defense', tracked?.defense?.advice, 'only weighs tank items by their stats and a few effects']]) {
    const other = advice?.buy;
    const pick = picks[side];
    if (!other?.id || !pick || other.id === pick.id) continue;
    const row = rows.find((entry) => entry.id === other.id);
    const mine = pick[side].perGold;
    const theirs = row?.[side]?.perGold;
    const name = nameOf(other.id) || other.name;
    const measured = Number.isFinite(theirs) && theirs >= 0.93 * mine ? 'Here both are about as good, so either is fine.' : Number.isFinite(theirs) ? `Here ${name} adds ${percent(theirs)} per 1,000 gold, ${nameOf(pick.id)} ${percent(mine)}.`
      : row?.blockedBy ? `${name} does not go with ${row.blockedBy}.` : `${name} is not among the items compared here.`;
    notes.push({ side, id: other.id, name, text: `Live Stats says ${name}. It ${scope}. ${measured}` });
  }
  return notes;
}

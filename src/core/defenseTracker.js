// What keeps a tank or bruiser alive longest for the next gold: Armor, Magic
// Resist or Health, and which item.
//
// Every hit from an enemy champion says what got through and what was blocked,
// so together they are the damage before Armor, Magic Resist and shields. That
// was checked on 117,899 recorded hits. How long the player lasts against the
// same damage is their Health divided by what gets through.
//
// Scored by replaying the real lives of 47 tank games with the stats added: a
// clear call named the best stat 80% of the time and lost 6% of the possible
// gain. The item named first lost 9%, a random one 49%. The evidence is mostly
// ARAM Mayhem, with four games on Summoner's Rift.
import { itemTraits } from './penetrationItems.js';

const UNIT_GOLD = 1000;
// Tanks heal between hits and take about 2.4 times their Health per life, so
// each blocked point counts more than once.
const RESIST_WEIGHT = 1.35;
// In units of max Health: raw damage needed before a call, and the weight of
// the enemy team's damage split until then.
const MIN_MEASURED = 3;
const PRIOR_HEALTH = 1;
// Second best over best. Above this the first pick is right only half the time.
const CLEAR_RATIO = 0.8;
const HOLD_SECONDS = 30;
const LEAD_MARGIN = 1.05;
const FINISH_PAID = 0.5;
const STARTED_PAID = 0.2;
const FINISH_MARGIN = 0.85;
// The item should add the stat in the title when one is nearly as good.
const FIT_MARGIN = 0.9;
const STAT_AVERAGE_SECONDS = 20;
// Under this share of one damage type it is a mix.
const MOSTLY = 0.55;

const STEELCAPS = [3047, 3174];
const STEELCAPS_CUT = 0.10;
const RANDUIN_CUT = 0.30;
const FROZEN_HEART_CUT = 0.20;
const NATURE = { mr: 70, hits: 8, window: 7, usual: 0.69 };
const JAKSHO = { amp: 0.30, delay: 5, usual: 0.71 };
const KAENIC = { shield: 0.15, used: 0.6 };
const VISAGE_AMP = 0.25;
const DESPAIR_HEAL = 0.06;
const WARMOG_AMP = 0.12;
const HEARTSTEEL_PROCS = 5;

// The shop allows one item of each group, as listed in the game's item data:
// burning auras, Lifeline, Spellblade, Hydras, Armor penetration, spell
// shields, Tear, Quicksilver, and Dead Man's Plate with Trailblazer.
const GROUPS = [[3068, 6664, 3069], [3053, 2525, 3156, 3155, 6673, 3003, 3040], [6662, 3078, 3057, 3100, 3508, 2510, 3877],
  [3748, 6631, 3074, 6698, 6668, 8006, 3077], [3071, 8005, 3035, 3036, 3033, 6694, 3302], [3102, 3814, 4632],
  [3119, 3121, 3003, 3004, 3040, 3042, 2526, 2530], [3139, 3140, 6035], [3742, 3002]];
const NOT_IN_ARAM = new Set([3026]);
const NOT_SOLD = new Set([4402, 4403]);
// What makes an item better than its stats.
const EFFECTS = {
  2504: 'Its shield against magic damage makes the difference.',
  3065: 'It also makes healing and shields on you 25% stronger.',
  6665: 'It also raises your bonus Armor and Magic Resist by 30% in fights.',
  4401: 'It also gives 70 more Magic Resist in fights.',
  3143: 'It also takes 30% off critical strikes.',
  3110: 'It also slows enemy attacks by 20%.'
};

const MIXES = { physical: [0.8, 0.12, 0.08], magic: [0.1, 0.84, 0.06], mixed: [0.45, 0.48, 0.07] };
const USUAL_DAMAGE = { marksman: 'physical', fighter: 'physical', mage: 'magic', support: 'magic' };
const STATS = ['armor', 'mr', 'health'];
const NAMES = { armor: 'Armor', mr: 'Magic Resist', health: 'Health' };

const list = (names) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
const adds = (item, key) => key === 'health' ? item.health > 0 && !(item.armor > 0 || item.mr > 0) : item[key] > 0;
const zero = () => [0, 0, 0];
const total = (values) => values[0] + values[1] + values[2];
const passes = (resist) => resist >= 0 ? 100 / (100 + resist) : 2 - 100 / (100 - resist);

export function defenseCatalog(items) {
  const traits = itemTraits(items);
  const byId = new Map();
  for (const item of items) {
    const id = Number(item?.id);
    if (!(id > 0) || !traits[id]) continue;
    const { stats, boots, offense, finished } = traits[id];
    // IDs above 10,000 are other modes' versions of the same item.
    const sold = id < 10_000 && item.inStore !== false && item.from?.length > 0 && !item.requiredAlly && !item.requiredChampion &&
      !item.requiredBuffCurrencyName && !NOT_SOLD.has(id);
    byId.set(id, { id, name: item.name, gold: Number(item.priceTotal) || 0, from: (item.from || []).map(Number), offense, ad: stats.ad,
      armor: stats.armor, mr: stats.mr, health: stats.health, finished, minor: traits[id].minor || !(item.priceTotal > 0),
      starter: item.categories.includes('Lane') && !item.categories.includes('GoldPer'),
      candidate: sold && finished && stats.armor * 20 + stats.mr * 20 + stats.health * 8 / 3 >= 300 });
  }
  // Items an augment hands out only exist as a mode's version.
  for (const [id, item] of [...byId]) if (id >= 100_000 && !byId.has(id % 10_000)) byId.set(id % 10_000, { ...item, id: id % 10_000 });
  const parts = (item, found = new Set()) => {
    for (const id of item.from) if (!found.has(id)) { found.add(id); if (byId.has(id)) parts(byId.get(id), found); }
    return found;
  };
  for (const item of byId.values()) if (item.candidate) item.parts = parts(item);
  const perUnit = (id, key, fallback) => { const item = byId.get(id); return item?.gold > 0 && item[key] > 0 ? UNIT_GOLD * item[key] / item.gold : fallback; };
  return { byId, unit: { armor: perUnit(1029, 'armor', 50), mr: perUnit(1033, 'mr', 50), health: perUnit(1028, 'health', 375) } };
}

export class DefenseTracker {
  constructor() {
    this.catalog = null;
    this.aram = false;
    this.reset();
  }
  // A new local player starts from nothing.
  reset() {
    this.enemies = new Map();
    this.split = null;
    this.stats = null;
    this.sampledAt = null;
    this.inventory = [];
    this.build = '';
    this.ready = false;
    this.fromHits = false;
    this.raw = { attack: zero(), crit: zero(), other: zero() };
    this.spells = new Map();
    this.sources = new Map();
    this.thrown = this.blocked = this.taken = this.received = 0;
    this.magicThrown = this.magicStacked = this.longThrown = 0;
    this.nature = { hits: 0, last: -Infinity, seen: new Map() };
    this.fight = { start: null, last: -Infinity };
    this.held = null;
    this.named = null;
  }
  setCatalog(catalog) { if (catalog?.byId) this.catalog = catalog; }
  // Champion class of every enemy, for the usual damage type.
  setEnemies(enemies) { this.enemies = new Map(enemies); }
  // Champion damage of the enemy team by type, from the spectator totals.
  teamSplit(rows) {
    const sum = zero();
    for (const { physical = 0, magic = 0, true: pure = 0 } of rows) { sum[0] += physical; sum[1] += magic; sum[2] += pure; }
    this.split = total(sum) > 1500 ? sum : null;
  }
  sustain(amount) { if (amount > 0) this.received += amount; }
  fighting(time) {
    if (time - this.fight.last > 5) this.fight.start = time;
    this.fight.last = Math.max(this.fight.last, time);
  }

  // Resistances move within a fight (Jak'Sho, abilities). A 20 second average
  // keeps the card still. Only a purchase starts it again: abilities move base
  // Armor too, so a new level can't be told from it.
  self({ time, armor, mr, bonusArmor = 0, bonusMr = 0, maxHealth, inventory = this.inventory }) {
    if (![time, armor, mr, maxHealth].every(Number.isFinite) || !(maxHealth > 0)) return;
    const now = { armor, mr, bonusArmor, bonusMr, maxHealth };
    // Wards, potions and moved items are no purchase.
    const build = inventory.filter((id) => !this.catalog?.byId.get(id)?.minor).sort((a, b) => a - b).join();
    if (!this.stats || build !== this.build) this.stats = now;
    else {
      const step = Math.min(1, Math.max(0, time - this.sampledAt) / STAT_AVERAGE_SECONDS);
      this.stats = { ...this.stats, maxHealth };
      for (const key of ['armor', 'mr', 'bonusArmor', 'bonusMr']) this.stats[key] += (now[key] - this.stats[key]) * step;
    }
    this.sampledAt = time;
    this.build = build;
    this.inventory = [...inventory];
  }

  // One hit from an enemy champion. `mitigated` is League's own figure for
  // everything that was blocked. Fully blocked hits have no damage type.
  hit({ time, sourceId, spell = 0, physical = 0, magic = 0, true: pure = 0, mitigated = 0, attack = false, crit = false }) {
    const taken = physical + magic + pure;
    let raw = taken + mitigated;
    if (!(raw > 0)) return;
    const key = `${sourceId}|${spell}`;
    let mix;
    if (taken > 0) {
      const hit = [physical, magic, pure];
      mix = hit.map((value) => value / taken);
      for (const [map, id] of [[this.spells, key], [this.sources, sourceId]]) {
        const seen = map.get(id) ?? zero();
        hit.forEach((value, index) => { seen[index] += value; });
        map.set(id, seen);
      }
    } else {
      const known = this.spells.get(key) ?? this.sources.get(sourceId);
      mix = known ? known.map((value) => value / total(known)) : this.usualMix(sourceId);
    }
    // Steelcaps shrink an attack before League counts it as blocked.
    if (attack && this.inventory.some((id) => STEELCAPS.includes(id))) raw /= 1 - STEELCAPS_CUT;
    const part = this.raw[crit ? 'crit' : attack ? 'attack' : 'other'];
    mix.forEach((share, index) => { part[index] += raw * share; });
    this.thrown += raw;
    this.taken += taken;
    this.blocked += mitigated;
    this.fighting(time);
    if (time - this.fight.start >= JAKSHO.delay) this.longThrown += raw;
    if (!(mix[1] > 0)) return;
    // Force of Nature: a spell counts once a second, and the stacks run out.
    const nature = this.nature;
    if (time - nature.last >= NATURE.window) nature.hits = 0;
    if (nature.hits >= NATURE.hits) this.magicStacked += raw * mix[1];
    this.magicThrown += raw * mix[1];
    if (time - (nature.seen.get(key) ?? -Infinity) >= 1) {
      nature.seen.set(key, time);
      nature.hits++;
    }
    nature.last = time;
  }
  usualMix(id) { return MIXES[USUAL_DAMAGE[this.enemies.get(id)?.[0]] ?? 'mixed']; }

  // Measured damage plus a light prior: the enemy team's split, or the usual
  // damage of its champions before the first totals.
  damage() {
    const prior = this.split ?? [...this.enemies.keys()].map((id) => this.usualMix(id)).reduce((sum, mix) => sum.map((value, index) => value + mix[index]), zero());
    const weight = total(prior) > 0 ? PRIOR_HEALTH * this.stats.maxHealth / total(prior) : 0;
    return { attack: this.raw.attack, crit: this.raw.crit, other: this.raw.other.map((value, index) => value + prior[index] * weight) };
  }
  // What gets through with these resistances. The factors cover items that cut
  // attacks (Steelcaps, Frozen Heart) and crits (Randuin's).
  through(raw, armor, mr, attackFactor = 1, critFactor = 1) {
    const factors = [passes(armor), passes(mr), 1];
    const sum = (values) => values.reduce((amount, value, index) => amount + value * factors[index], 0);
    return sum(raw.other) + attackFactor * (sum(raw.attack) + critFactor * sum(raw.crit));
  }
  // How much longer the player lasts with these stats and effects added.
  gain(raw, { armor = 0, mr = 0, health = 0, attackFactor, critFactor, nature = 0, jaksho = 0, extra = 0 }) {
    const { stats } = this;
    const before = this.through(raw, stats.armor, stats.mr);
    if (!(before > 0)) return 0;
    const at = (addArmor, addMr) => this.through(raw, stats.armor + addArmor, stats.mr + addMr, attackFactor, critFactor);
    let after = at(armor, mr);
    if (nature > 0) after = (1 - nature) * after + nature * at(armor, mr + NATURE.mr);
    if (jaksho > 0) {
      after = (1 - jaksho) * after + jaksho * at(armor + JAKSHO.amp * (stats.bonusArmor + armor), mr + JAKSHO.amp * (stats.bonusMr + mr));
    }
    return (1 + health / stats.maxHealth) * (1 + extra) / Math.max(0.1, 1 - RESIST_WEIGHT * (1 - after / before)) - 1;
  }
  // Effects worth numbers. Their uptime comes from this game, pulled toward
  // what tanks usually reach.
  effect(id, raw) {
    const { maxHealth } = this.stats;
    const uptime = (part, whole, usual) => (part + usual * maxHealth) / (whole + maxHealth);
    switch (id) {
      case 3143: return { critFactor: 1 - RANDUIN_CUT };
      case 3110: return { attackFactor: 1 - FROZEN_HEART_CUT };
      case 4401: return { nature: uptime(this.magicStacked, this.magicThrown, NATURE.usual) };
      case 6665: return { jaksho: uptime(this.longThrown, this.thrown, JAKSHO.usual) };
      case 2504: return { extra: KAENIC.shield * KAENIC.used * Math.min(1, this.shares(raw).magic / 0.25) };
      case 3065: return { extra: VISAGE_AMP * Math.min(1, this.taken > 0 ? this.received / this.taken : 0) };
      case 2502: return { extra: DESPAIR_HEAL };
      case 3083: return { health: WARMOG_AMP * (1000 + this.inventory.reduce((sum, item) => sum + (this.catalog.byId.get(item)?.health || 0), 0)) };
      case 3084: return { health: HEARTSTEEL_PROCS * (7 + 0.006 * maxHealth) };
      default: return {};
    }
  }
  shares(raw) {
    const sum = [0, 1, 2].map((index) => raw.attack[index] + raw.crit[index] + raw.other[index]);
    const all = total(sum) || 1;
    return { physical: sum[0] / all, magic: sum[1] / all, true: sum[2] / all };
  }
  // Gold and stats still missing for an item, with owned parts used once each.
  upgrade(item) {
    const left = [...this.inventory];
    const add = { armor: item.armor, mr: item.mr, health: item.health };
    let { gold } = item;
    const use = (id, depth) => {
      const part = this.catalog.byId.get(id);
      if (!part || depth > 5) return;
      const index = left.indexOf(id);
      if (index < 0) { for (const child of part.from) use(child, depth + 1); return; }
      left.splice(index, 1);
      gold -= part.gold;
      for (const key of STATS) add[key] -= part[key];
    };
    for (const id of item.from) use(id, 0);
    return { gold: Math.max(0, gold), add, paid: item.gold > 0 ? 1 - gold / item.gold : 0 };
  }
  // What the shop would sell now. A part of the item itself is used up, so it
  // doesn't block it.
  candidates(role) {
    const owned = new Set(this.inventory.map((id) => id % 10_000));
    const refused = (item) => GROUPS.some((group) => group.includes(item.id) && group.some((id) => owned.has(id) && !item.parts.has(id)));
    return [...this.catalog.byId.values()].filter((item) => item.candidate && !owned.has(item.id) && !refused(item) &&
      !(this.aram && NOT_IN_ARAM.has(item.id)) && (item.offense === 0 || (role === 'bruiser' && item.ad > 0)));
  }
  options(raw, role) {
    return this.candidates(role).map((item) => {
      const { gold, add, paid } = this.upgrade(item);
      const effect = this.effect(item.id, raw);
      const withEffect = (stats) => ({ ...stats, ...effect, health: stats.health + (effect.health || 0) });
      // Ranked by the whole item, so owned parts don't decide what is good.
      const value = this.gain(raw, withEffect({ armor: item.armor, mr: item.mr, health: item.health })) * UNIT_GOLD / item.gold;
      return { id: item.id, name: item.name, gold, paid, gain: this.gain(raw, withEffect(add)), value, armor: item.armor, mr: item.mr, health: item.health };
    }).sort((a, b) => b.value - a.value);
  }
  // `full` means six used slots, so no item can be added. What a swap would
  // give is left open: too much of what a tank sells, such as the healing from
  // Warmog's between fights or an aura, isn't in these numbers.
  snapshot({ role, time, full = false } = {}) {
    if (!this.stats || !this.catalog || !['tank', 'bruiser'].includes(role)) return null;
    const raw = this.damage();
    if (!(total(raw.attack) + total(raw.crit) + total(raw.other) > 0)) return null;
    // A starter item such as Doran's Shield is there to be replaced.
    full &&= !this.inventory.some((id) => this.catalog.byId.get(id)?.starter);
    const { maxHealth } = this.stats;
    // More Health from an item doesn't take back a call that was made.
    this.ready ||= this.thrown / maxHealth >= MIN_MEASURED;
    this.fromHits ||= this.thrown >= PRIOR_HEALTH * maxHealth;
    const { unit } = this.catalog;
    const units = STATS.map((key) => ({ key, amount: unit[key], gain: this.gain(raw, { [key]: unit[key] }) }));
    const [best, second] = [...units].sort((a, b) => b.gain - a.gain);
    const even = units.filter((entry) => entry.gain >= best.gain * CLEAR_RATIO).map((entry) => entry.key);
    const state = full ? 'full' : !this.ready ? 'early' : best.gain > 0 && second.gain / best.gain <= CLEAR_RATIO ? 'clear' : 'close';
    const items = full ? [] : this.options(raw, role);
    const { lead, ...answer } = this.hold({ state, best: best.key, second: second.key, even, units, items,
      lead: this.pick(items, state === 'clear' ? [best.key] : even, state === 'early') }, time);
    const attacks = total(this.raw.attack) + total(this.raw.crit);
    const view = { role, ...answer, items: lead ? [lead, ...answer.items.filter((item) => item.id !== lead.id)].slice(0, 3) : [],
      finishing: lead?.paid >= FINISH_PAID, full, split: this.shares(raw), measured: this.thrown > 0,
      thrown: this.thrown, blocked: this.blocked, blockedShare: this.taken + this.blocked > 0 ? this.blocked / (this.taken + this.blocked) : 0,
      attackShare: this.thrown > 0 ? attacks / this.thrown : 0, critShare: this.thrown > 0 ? total(this.raw.crit) / this.thrown : 0,
      stats: { armor: this.stats.armor, mr: this.stats.mr, maxHealth } };
    return { ...view, advice: defenseAdvice({ ...view, lead, fromHits: this.fromHits }) };
  }
  // The item to name. While it is nearly as good, a half-paid one goes first,
  // then the one the player has bought into since it was named, then one that
  // adds the resistance in the title. Pure Health items don't get that push,
  // because in replays they gave a tenth less than calculated. An early read
  // names no stat and is too young to stick to.
  pick(items, wanted, early) {
    const [top] = items;
    const nearly = items.filter((item) => item.value >= FINISH_MARGIN * top.value);
    const begun = nearly.filter((item) => item.paid >= FINISH_PAID).sort((a, b) => b.paid - a.paid)[0];
    if (early) return begun ?? top ?? null;
    const started = nearly.find((item) => item.id === this.named?.id && item.paid - this.named.paid >= STARTED_PAID);
    const fitting = wanted.some((key) => top && adds(top, key)) ? top
      : nearly.find((item) => item.value >= FIT_MARGIN * top.value && wanted.some((key) => key !== 'health' && item[key] > 0));
    return begun ?? started ?? fitting ?? top ?? null;
  }
  // Keeps the answer still. A purchase updates it at once, anything else has
  // to last, and a new item has to be clearly better. Until then the whole
  // answer stays, so the title, the numbers and the items belong together.
  hold(next, time) {
    const { held } = this;
    const name = ({ state, best, even }) => state === 'clear' ? best : state === 'early' ? state : `${state} ${even}`;
    const show = (answer) => {
      this.held = { build: this.build, at: time, answer, waiting: null, away: null };
      if (answer.lead?.id !== this.named?.id) this.named = answer.lead && { id: answer.lead.id, paid: answer.lead.paid };
      return answer;
    };
    // After a pause, such as a closed window, the old answer means nothing.
    if (!held || !Number.isFinite(time) || held.build !== this.build || time < held.at || time - held.at > HOLD_SECONDS ||
        ['early', 'full'].some((state) => (held.answer.state === state) !== (next.state === state))) return show(next);
    held.at = time;
    const lead = next.items.find((item) => item.id === held.answer.lead?.id) ?? null;
    if (name(next) === name(held.answer) && (next.lead ? !!lead && next.lead.value <= lead.value * LEAD_MARGIN : !held.answer.lead)) {
      return show({ ...next, lead });
    }
    const key = `${name(next)}|${next.lead?.id}`;
    if (held.waiting?.key !== key) held.waiting = { key, since: time };
    held.away ??= time;
    // When it keeps changing, twice the time is enough.
    return time - held.waiting.since >= HOLD_SECONDS || time - held.away >= 2 * HOLD_SECONDS ? show(next) : held.answer;
  }
}

const percent = (value) => `${Math.round(value * 100)}%`;

export function defenseAdvice({ role, state, best, even, units, items, lead, finishing, split, stats, fromHits }) {
  const buy = lead ? { id: lead.id, name: lead.name, gold: lead.gold, gain: lead.gain } : null;
  const figures = [...units.map((unit) => unit.gain), lead?.gain ?? 0];
  const last = lead && `you last ${percent(lead.gain)} longer for ${lead.gold.toLocaleString('en-US')}g`;
  if (state === 'early') {
    const main = split.magic > split.physical ? 'magic' : 'physical';
    const mostly = split[main] >= MOSTLY;
    const mix = mostly ? `${percent(split[main])} ${main}` : `${percent(split.physical)} physical, ${percent(split.magic)} magic`;
    return { tone: 'info', kind: 'early', title: `Early read · ${mostly ? `mostly ${main}` : 'mixed'} damage`,
      text: `${mix}${fromHits ? ' so far' : ', going by the enemy team'}.${lead ? ` Best item for now: ${lead.name}, ${last}.` : ''}`, figures, buy };
  }
  const order = `Per 1,000 gold: ${[...units].sort((a, b) => b.gain - a.gain).map((unit) => `${NAMES[unit.key]} +${percent(unit.gain)}`).join(', ')}.`;
  const names = list(even.map((key) => NAMES[key]));
  if (state === 'full') {
    const swap = even.length === STATS.length ? 'No stat stands out for a swap.' : `If you swap an item, ${names} help${even.length > 1 ? '' : 's'} you most.`;
    return { tone: 'ok', kind: 'full-build', title: 'Full build', text: `${swap} ${order}`, figures, buy };
  }
  // An item can win through its effect instead of the best stat. Then it is
  // the title, and the text says why.
  const fits = !lead || (state === 'clear' ? [best] : even).some((key) => adds(lead, key));
  const why = fits ? '' : ` ${finishing ? 'More than half of it is paid.' : items[1]?.value > lead.value ? 'You already own parts of it.'
    : EFFECTS[lead.id] ?? `It adds ${list(STATS.filter((key) => lead[key] > 0).map((key) => NAMES[key]))}.`}`;
  // The larger damage type isn't always the one to buy against.
  const [type, resist] = best === 'mr' ? ['physical', 'armor'] : ['magic', 'mr'];
  const already = fits && state === 'clear' && best !== 'health' && split[type] > 0.5 && stats[resist] > 0
    ? ` Most damage is ${type}, but your ${Math.round(stats[resist])} ${NAMES[resist]} already blocks ${percent(1 - passes(stats[resist]))} of it.` : '';
  const text = `${lead ? `${finishing ? 'Finish' : 'Best item'}: ${lead.name}, ${last}.${why}` : ''}${already} ${order}`.trim();
  if (state === 'close') return { tone: 'info', kind: 'close', title: `${names} are about even`, text, figures, buy };
  return { tone: role === 'tank' ? 'warn' : 'info', kind: best, title: fits ? `${NAMES[best]} first` : `${lead.name} next`, text, figures, buy };
}

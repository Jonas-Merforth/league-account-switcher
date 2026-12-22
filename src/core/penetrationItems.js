// Standard shop fallbacks when the client catalogue isn't available. Only
// stats relevant to repeating the same hits are included.
export const DEFAULT_DAMAGE_ITEMS = {
  3036: { name: 'LDR', gold: 3300, ad: 35, crit: .25, from: [3035, 6670] },
  3033: { name: 'Mortal Reminder', gold: 3000, ad: 35, crit: .25, from: [3123, 3035, 1018] },
  6694: { name: 'Serylda’s', gold: 3000, ad: 45, pen: .35, from: [3133, 3035] },
  3031: { name: 'Infinity Edge', gold: 3500, ad: 75, crit: .25, critDamage: .30, from: [1038, 1037, 1018] },
  3072: { name: 'Bloodthirster', gold: 3400, ad: 80, from: [1038, 1037, 1053] },
  3135: { name: 'Void Staff', gold: 3000, ap: 95, from: [4630, 1026] },
  3089: { name: 'Rabadon’s', gold: 3500, ap: 130, amp: .30, from: [1058, 1058] },
  4645: { name: 'Shadowflame', gold: 3200, ap: 110, magicFlat: 15, from: [3145, 1058] },
  6653: { name: 'Liandry’s', gold: 3000, ap: 60, from: [3147, 2508] },
  3302: { name: 'Terminus', gold: 3000, ad: 30, attackSpeed: .35, pen: .30, from: [3051, 1043] },
  // Mayhem augments can turn Rabadon's into this. The two passives don't stack.
  8002: { name: 'Wooglet’s Witchcap', gold: 6000, ap: 300, amp: .50 },
  3020: { name: 'Sorcerer’s Shoes', gold: 1100, magicFlat: 12, from: [1001] },
  1001: { gold: 300 },
  3035: { gold: 1450, ad: 20, pen: .18, from: [1036, 1036] },
  4630: { gold: 1100, ap: 25, pen: .13, from: [1052] },
  6670: { gold: 1300, ad: 15, crit: .20, from: [1036, 1018] },
  3123: { name: 'Executioner’s Calling', gold: 800, ad: 15, from: [1036] },
  3133: { gold: 1050, ad: 20, from: [1036, 2022, 1036] },
  1053: { gold: 900, ad: 15, from: [1036] },
  1018: { gold: 600, crit: .15 },
  1036: { gold: 350, ad: 10 },
  1037: { gold: 875, ad: 25 },
  1038: { gold: 1300, ad: 40 },
  1052: { gold: 400, ap: 20 },
  1058: { gold: 1200, ap: 65 },
  1026: { gold: 850, ap: 45 },
  2022: { gold: 250 },
  1043: { gold: 700, attackSpeed: .15 },
  3051: { gold: 1100, ad: 20, attackSpeed: .20, from: [1036] },
  2508: { gold: 900, ap: 30, from: [1052] },
  3145: { gold: 1100, ap: 45, from: [1052, 1052] },
  3147: { gold: 1300, ap: 30, from: [1052] },
  3916: { name: 'Oblivion Orb', gold: 800, ap: 25, from: [1052] },
  3165: { name: 'Morellonomicon', gold: 2850, ap: 75, from: [3916, 1026] },
  3076: { name: 'Bramble Vest', gold: 800 },
  3075: { name: 'Thornmail', gold: 2450, from: [3076] },
  6609: { name: 'Chempunk Chainsword', gold: 3000, ad: 45, from: [3123, 3133] }
};

const DEATHCAPS = [8002, 3089];
// The shop allows one item of Riot's Last Whisper group. Black Cleaver belongs
// to it too, although it works by lowering the target's Armor.
const ARMOR_PEN_SLOT = [3071, 8005];
// Terminus counts for this group and for the magic one. It uses up none of these.
const NO_TERMINUS = [...ARMOR_PEN_SLOT, 3035, 3036, 3033, 6694, 4630, 3135, 3137, 8010];

// Rough shop value of one point of each stat, to tell damage builds from
// tanks and enchanters. Heal and Shield Power counts as not dealing damage.
const OFFENSE = [[/(\d+) (?:Attack Damage|AD)\b/i, 35], [/(\d+) (?:Ability Power|AP)\b/i, 20], [/(\d+) Adaptive Force/i, 30],
  [/(\d+)% Attack Speed/i, 25], [/(\d+)% Critical Strike Chance/i, 40], [/(\d+)% Critical Strike Damage/i, 40], [/(\d+) Lethality/i, 40],
  [/(\d+)% Armor Penetration/i, 41], [/(\d+)% Magic Penetration/i, 41], [/(\d+) Magic Penetration/i, 46]];
const AD_STATS = [0, 3, 4, 5, 6, 7].map((index) => OFFENSE[index]);
const AP_STATS = [1, 8, 9].map((index) => OFFENSE[index]);
const DEFENSE = [[/(\d+) Health\b(?! Regen)/i, 8 / 3], [/(\d+) Armor\b(?! Pen)/i, 20], [/(\d+) Magic Resist/i, 20],
  [/(\d+)% Heal and Shield Power/i, 100]];
const statText = (item) => (/<stats>([\s\S]*?)<\/stats>/i.exec(item.description || '')?.[1] || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const statNumber = (text, regex) => Number(regex.exec(text)?.[1]) || 0;
const goldOf = (text, rates) => rates.reduce((sum, [regex, rate]) => sum + statNumber(text, regex) * rate, 0);

function special(item) {
  const text = String(item.description || '').replace(/<[^>]+>/g, ' ');
  if (/Enter\s+Stasis/i.test(text)) return 'Stasis';
  if (/lethal damage/i.test(text) && /restores/i.test(text)) return 'revive';
  if (/Spell\s+Shield/i.test(text)) return 'spell shield';
  return item.categories.includes('Active') && !item.categories.includes('Trinket') ? 'active effect' : null;
}

// What an owned item says about the build, from League's shop categories.
export function itemTraits(items) {
  const result = {};
  for (const item of items) {
    const id = Number(item?.id);
    if (!(id > 0) || !Array.isArray(item.categories)) continue;
    const has = (...names) => names.some(name => item.categories.includes(name));
    const ad = has('Damage'), crit = has('CriticalStrike'), boots = has('Boots');
    const finished = !boots && !item.to?.length && item.priceTotal >= 2000;
    const text = statText(item);
    // Yun Tal builds up its crit over time, so its stats say 0%.
    const growing = Number(/Critical Strike Chance permanently up to (\d+)%/i.exec(String(item.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '))?.[1]) || 0;
    result[id] = { ad, ap: has('SpellDamage'), crit, finished, name: item.name,
      offense: boots ? 0 : goldOf(text, OFFENSE), defense: boots ? 0 : goldOf(text, DEFENSE),
      adGold: boots ? 0 : goldOf(text, AD_STATS), apGold: boots ? 0 : goldOf(text, AP_STATS),
      stats: { ad: statNumber(text, OFFENSE[0][0]), ap: statNumber(text, OFFENSE[1][0]), attackSpeed: statNumber(text, OFFENSE[3][0]) / 100,
        crit: Math.max(growing, statNumber(text, OFFENSE[4][0])) / 100, critDamage: statNumber(text, OFFENSE[5][0]) / 100,
        flatPen: statNumber(text, OFFENSE[6][0]) || statNumber(text, OFFENSE[9][0]), health: statNumber(text, DEFENSE[0][0]),
        armor: statNumber(text, DEFENSE[1][0]), mr: statNumber(text, DEFENSE[2][0]), healPower: statNumber(text, DEFENSE[3][0]) },
      // What a player gives up besides stats when they sell it.
      special: special(item), minor: has('Consumable', 'Trinket'), boots,
      onHit: finished && has('OnHit') && has('AttackSpeed') && !crit,
      ...(!boots && item.priceTotal >= 600 && { tank: has('Health', 'Armor', 'SpellBlock') && !ad && !has('SpellDamage'),
        lethal: ad && !crit && has('ArmorPenetration'), power: /heal and shield power/i.test(String(item.description || '').replace(/<[^>]+>/g, '')) }),
      part: !boots && item.to?.length > 0,
      // Finished AD items for abilities, which point to Serylda's over crit.
      caster: finished && ad && !crit && !has('AttackSpeed') && has('AbilityHaste', 'CooldownReduction', 'ArmorPenetration') };
  }
  for (const id of Object.keys(result)) if (id >= 100000) result[id % 10000] ??= result[id];
  return result;
}

// Marksmen start with parts that hold no crit yet, and Yun Tal gains it
// gradually. So ranged champions count as crit builds unless their finished
// AD items say otherwise.
export function buildsCrit({ build, inventory = [], traits = {}, attackShare = 0 }) {
  return !!build?.isCritBuilder || inventory.includes(3032) || inventory.some(id => traits[id]?.crit) ||
    (build?.attackRange > 300 && (attackShare >= .5 ||
      (Object.keys(traits).length > 0 && !inventory.some(id => traits[id]?.caster))));
}

// Whether the player builds damage of this school. A tank's magic damage comes
// from items that ignore AP, so Void Staff or Rabadon's is no advice for them.
// Enchanters buy for their team, until they finish a damage item (Morgana).
export function buildsDamage(school, { build, inventory = [], traits, role = null }) {
  if (role === 'tank') return false;
  if (role === 'enchanter' && !inventory.some(id => traits?.[id]?.finished && traits[id].offense > traits[id].defense)) return false;
  if (!traits || !Object.keys(traits).length) return true;
  // Riftmaker on a tank still gives plenty of AP, so compare what the gold went into.
  const spent = (key) => inventory.reduce((sum, id) => sum + (traits[id]?.[key] || 0), 0);
  // A little slack keeps mages with Rod of Ages as their first item.
  if (spent('offense') < .9 * spent('defense')) return false;
  if (school === 'magic' && build?.abilityPower >= 60) return true;
  return inventory.some(id => school === 'magic' ? traits[id]?.ap : traits[id]?.ad || traits[id]?.crit);
}

// Blade of the Ruined King, Guinsoo's, Wit's End, Terminus, Recurve Bow.
const ON_HIT_ITEMS = [3153, 3124, 3091, 3302, 1043];

// What the player builds, from owned items first, then from damage and range.
export function buildKind({ build = {}, inventory = [], traits = {}, physicalShare = null }) {
  const count = (key) => inventory.filter((id) => traits[id]?.[key]).length;
  const [ad, ap, crit, tank] = [count('ad'), count('ap'), count('crit'), count('tank')];
  const melee = build.attackRange != null && build.attackRange <= 300;
  if (tank >= 2 && tank > ad + ap) return 'tank';
  if (!crit && ad >= ap && inventory.some((id) => ON_HIT_ITEMS.includes(id))) return 'onhit';
  if (crit || build.critChance >= 0.2) return ad + crit >= ap ? 'crit' : 'mage';
  if (ap > ad) return count('power') ? 'enchanter' : 'mage';
  if (ad) return count('lethal') ? (melee && tank ? 'bruiser' : 'lethality') : melee ? 'bruiser' : 'crit';
  if (tank) return 'tank';
  if (physicalShare === null) return null;
  return physicalShare < 0.5 ? 'mage' : melee ? 'bruiser' : 'crit';
}

// The Wounds item for that build. The 800 gold part already applies the full
// 40%, so it is what to buy now. `finish` is what it becomes, if that fits too.
const LAST_WHISPER_ITEMS = [3036, 6694, 3302];
const WOUND_PART_LINES = { 3123: 'physical', 3916: 'magic', 3076: 'thorns' };
export function woundsPick({ kind, inventory = [], items = DEFAULT_DAMAGE_ITEMS, traits = null, stop = null, last = null }) {
  if (!kind) return null;
  const pick = (part, finish, fit) => ({ kind, part, line: WOUND_PART_LINES[part], finish: finish ?? null, fit,
    gold: items[part]?.gold ? goldLeft(items, inventory, part) : 800, ...(items[part]?.name && { name: items[part].name }), ...(finish && items[finish]?.name && { finishName: items[finish].name }) });
  if (kind === 'crit') return inventory.some((id) => LAST_WHISPER_ITEMS.includes(id)) ? pick(3123, null, 'part') : pick(3123, 3033, 'good');
  if (kind === 'onhit') return pick(3123, null, 'part');
  if (kind === 'bruiser' || kind === 'lethality') return pick(3123, 6609, 'good');
  if (kind === 'mage') return pick(3916, 3165, 'good');
  if (kind === 'enchanter') return pick(3916, null, 'poor');
  // Bramble Vest only works when the healers basic-attack you. Compare what
  // each would have cut. Tanks do not buy the Orb unless they own AP already,
  // so a damage dealer should take over instead. Once named, an answer keeps
  // its place until the other clearly beats it.
  const lead = last === 'orb' ? 1.1 : last === 'vest' ? 2 : 1.5;
  if (!stop || !(stop.magic > stop.thorns * lead)) return { ...pick(3076, 3075, 'good'), answer: 'vest' };
  return traits && inventory.some((id) => traits[id]?.ap) ? { ...pick(3916, null, 'part'), answer: 'orb' }
    : { ...pick(3076, 3075, 'poor'), reason: 'rarely-attacked', answer: 'orb' };
}

export const armorPenSlotItem = (inventory) => ARMOR_PEN_SLOT.find(id => inventory.includes(id)) ?? null;

export function damageItemCatalog(items) {
  const result = { ...DEFAULT_DAMAGE_ITEMS };
  const byId = new Map(items.map(item => [Number(item?.id), item]));
  // Some mode items only exist as a variant, such as 228002.
  for (const [id, item] of [...byId]) if (id >= 100000 && !byId.has(id % 10000)) byId.set(id % 10000, item);
  const visited = new Set();
  function read(id) {
    const item = byId.get(id);
    if (!item || visited.has(id)) return;
    visited.add(id);
    const entry = { ...result[id] };
    if (item.priceTotal > 0) entry.gold = Number(item.priceTotal);
    if (Array.isArray(item.from) && item.from.length) entry.from = item.from.map(Number);
    const text = String(item.description || '').replace(/<\/stats>/i, '|').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    const stats = text.split('|')[0];
    const parse = (key, regex, divisor = 1) => {
      const match = regex.exec(stats);
      if (match) entry[key] = Number(match[1]) / divisor;
    };
    parse('ad', /(\d+) (?:Attack Damage|AD)\b/i);
    parse('ap', /(\d+) (?:Ability Power|AP)\b/i);
    parse('crit', /(\d+)% Critical Strike Chance/i, 100);
    parse('critDamage', /(\d+)% Critical Strike Damage/i, 100);
    parse('pen', /(\d+)% (?:Armor|Magic) Penetration/i, 100);
    parse('magicFlat', /(\d+) Magic Penetration/i);
    parse('attackSpeed', /(\d+)% Attack Speed/i, 100);
    if (DEATHCAPS.includes(id)) {
      const amp = /Ability Power by (\d+)%/i.exec(text);
      if (amp) entry.amp = Number(amp[1]) / 100;
    }
    result[id] = entry;
    for (const component of entry.from || []) read(component);
  }
  for (const id of Object.keys(result)) read(Number(id));
  return result;
}

// Each alternative starts with the same inventory. Consume a completed
// component OR its ingredients, never both, and match duplicates one for one.
function upgrade(items, inventory, id) {
  const remaining = [...inventory];
  const delta = { id, ...items[id], price: items[id].gold };
  function consume(component, depth) {
    const part = items[component];
    if (!part || depth > 6) return;
    const index = remaining.indexOf(component);
    if (index < 0) {
      for (const child of part.from || []) consume(child, depth + 1);
      return;
    }
    remaining.splice(index, 1);
    for (const key of ['ad', 'ap', 'crit', 'attackSpeed', 'gold']) {
      if (part[key]) delta[key] = (delta[key] || 0) - part[key];
    }
  }
  for (const component of delta.from || []) consume(component, 0);
  return delta;
}

export const goldLeft = (items, inventory, id) => upgrade(items, inventory, id).gold;

// What an item costs once another one is bought first. That one can be a part
// of it, or use up parts both need. `item` returns the price and parts of an ID.
export function goldAfter(item, inventory, first, id) {
  if (!item(first) || !item(id)) return null;
  // The free pair from Magical Footwear is worth a pair of Boots.
  const owned = inventory.map((part) => (part === 2422 ? 1001 : part));
  const paid = (part, depth) => {
    const index = owned.indexOf(part);
    if (index < 0) return depth > 6 ? 0 : (item(part)?.from || []).reduce((sum, child) => sum + paid(child, depth + 1), 0);
    owned.splice(index, 1);
    return item(part)?.gold || 0;
  };
  const cost = (target) => item(target).gold - (item(target).from || []).reduce((sum, part) => sum + paid(part, 0), 0);
  cost(first);
  owned.push(first);
  return Math.max(0, cost(id));
}

// Boots and the free pair from Magical Footwear turn into Sorcerer's Shoes.
const FIRST_BOOTS = [1001, 2422];
export function sorcerersShoes({ items, inventory, traits }) {
  if (inventory.some(id => traits[id]?.boots && !FIRST_BOOTS.includes(id))) return null;
  return upgrade(items, inventory.map(id => (id === 2422 ? 1001 : id)), 3020);
}

// With every slot full, selling an item makes room for the pen item. Weigh what
// it gives now (stats, attack speed, its own procs) against the pen item.
function swapOut({ inventory, traits, swings, build, evaluate, pen, procShares, share, stats, physical }) {
  const options = [];
  for (const id of new Set(inventory)) {
    const owned = traits[id];
    if (!owned?.finished || DEATHCAPS.includes(id) || !(owned.offense || owned.defense)) continue;
    // Too new to know what its own effect deals.
    if (procShares && !procShares.has(id)) continue;
    const { ad = 0, ap = 0, crit = 0, critDamage = 0, attackSpeed = 0, flatPen = 0, health = 0, armor = 0, mr = 0 } = owned.stats || {};
    const item = { ...pen, ad: (pen.ad || 0) - ad, ap: (pen.ap || 0) - ap, crit: (pen.crit || 0) - crit, critDamage: -critDamage };
    const speed = build.attackSpeed > 0 ? swings * attackSpeed * .65 / build.attackSpeed : 0;
    // Losing flat pen costs about what gaining it is worth, 18 Lethality or 15 Magic Pen at a time.
    const flat = share * flatPen * (physical ? (stats.flatPenGain || 0) / 18 : (stats.shadowPenGain || stats.flatPenGain || 0) / 15);
    const execute = id === 4645 ? .2 * (stats.lowHealthShare || 0) : 0;
    const gain = evaluate(item, true) - speed - flat - execute - (procShares?.get(id) || 0);
    options.push({ id, name: owned.name, gain, health, armor, mr, attackSpeed, ...(owned.special && { special: owned.special }) });
  }
  // Within a few points, keep the item with an effect that numbers can't weigh.
  options.sort((a, b) => b.gain - a.gain);
  return options.find((option) => !option.special && option.gain >= options[0].gain - .05) ?? options[0] ?? null;
}

const LETHALITY_ITEM = { name: 'a Lethality item', gold: 2800, ad: 55, lethality: 18 };

// Two finished on-hit items without crit. These builds finish Terminus, never
// Infinity Edge, Lord Dominik's or Void Staff. AP builds with Nashor's Tooth
// (Kayle) are mages here: 3 of 30 bought Terminus, against 30 of 67 AD ones.
export function buildsOnHit({ inventory = [], traits = {} }) {
  const spent = (key) => inventory.reduce((sum, id) => sum + (traits[id]?.[key] || 0), 0);
  return !inventory.some(id => traits[id]?.crit || id === 3032) && inventory.filter(id => traits[id]?.onHit).length >= 2 &&
    spent('adGold') >= spent('apGold');
}

const describeOption = ({ id, name, gold, ad, ap, crit, critDamage, amp, attackSpeed, lethality }, gain, price) =>
  ({ ...(id && { id }), name, gain, perGold: gain * 1000 / Math.max(1, gold || price), gold, ad, ap, crit, critDamage, amp,
    ...(attackSpeed && { attackSpeed }), ...(lethality && { lethality }) });

// Terminus gives 30% of both penetrations once stacked, which attacks do in a
// few seconds. Attack speed scales the attacks and everything that rides on them.
const TERMINUS_ON_HIT = 30;
function compareTerminus({ build, inventory, items, stats, otherStats, shares, school, swings, traits, procShares }) {
  const pen = upgrade(items, inventory, 3302);
  const [armor, magic] = school === 'physical' ? [stats, otherStats] : [otherStats, stats];
  const attacks = (shares.physical || 0) * (armor?.attackShare ?? 0);
  const power = build.attackDamage || 1;
  const penGain = (shares.physical || 0) * (armor?.terminusPenGain || 0) + (shares.magic || 0) * (magic?.terminusPenGain || 0);
  // Its own magic damage per attack, next to what an attack deals today.
  const onHit = armor?.perAttack > 0 ? attacks * TERMINUS_ON_HIT * (magic?.through ?? 1) / armor.perAttack : 0;
  const speed = (amount) => build.attackSpeed > 0 ? swings * amount * .65 / build.attackSpeed : 0;
  const evaluate = (item) => (1 + penGain) * (1 + speed(item.attackSpeed || 0) + attacks * item.ad / power + onHit) - 1;
  const gain = evaluate(pen);
  if (!(gain > 0)) return null;
  const amount = Math.round(pen.gold * items[1036].ad / items[1036].gold);
  const plainGain = attacks * amount / power;
  const asAd = (value) => (attacks > .05 ? value * power / attacks : null);
  return { pen: describeOption(pen, gain, pen.gold), alternatives: [describeOption({ name: `${amount} AD`, ad: amount }, plainGain, pen.gold)],
    equivalent: asAd(gain), penEquivalent: asAd(penGain), penWins: gain >= plainGain, finish: null, close: false, penId: 3302,
    swap: swapOut({ inventory, traits, swings, build, evaluate, pen, procShares, share: shares.physical || 0, stats: armor ?? {}, physical: true }) };
}

// Two items closer than this in damage per gold are marked as a close call. On
// the next five minutes of hits the shown order was right in 96% of the other
// comparisons and in 74% of these.
export const CLOSE_CALL = .10;

const expectedCrit = (chance, damage) => 1 + Math.max(0, Math.min(1, chance)) * (damage - 1);

// For a spell B + r * stat, the relative gain is delta / (stat + B/r). These are
// typical values: 200 + 0.67 AP, or 100 + 1.0 total AD.
export const SPELL_BASE = { physical: 100, magic: 300 };
export function compareDamageItems({ school, build, inventory, items, stats, shares, mortal, targetMix, traits = {}, procShares = null,
  otherStats = null, assassin = false, swings = 0 }) {
  if (buildsOnHit({ inventory, traits }) && !inventory.includes(3302)) {
    const blocked = inventory.filter(id => NO_TERMINUS.includes(id));
    if (!blocked.length) return compareTerminus({ build, inventory, items, stats, otherStats, shares, school, swings, traits, procShares });
    // Only a started Last Whisper or Blighting Jewel is worth finishing. The
    // items below are no advice for this build otherwise.
    if (!blocked.includes(school === 'physical' ? 3035 : 4630)) return null;
  }
  const physical = school === 'physical';
  const power = physical ? build.attackDamage : build.abilityPower;
  if (!(power > 0) || !stats.dealt || !stats.hasResists) return null;
  const share = shares[school];
  const attacks = physical ? stats.attackShare : 0;
  const spells = Math.max(0, 1 - attacks - stats.effectShare);
  if (attacks + spells < .05) return null;
  // Procs scale with things this comparison can't see, such as Health.
  // Burn mages pass half easily, and Magic Pen works on burns as well.
  if (stats.effectShare >= (physical ? .5 : .75)) return null;
  const critBuild = physical && buildsCrit({ build, inventory, traits, attackShare: attacks });
  const penId = !physical ? 3135 : !critBuild ? 6694 : mortal ? 3033 : 3036;
  const pen = upgrade(items, inventory, penId);
  const alternatives = [];
  if (physical) {
    if (critBuild && !build.hasInfinityEdge) alternatives.push(upgrade(items, inventory, 3031));
    if (!inventory.includes(3072)) alternatives.push(upgrade(items, inventory, 3072));
    // Assassins choose between more Lethality and % pen. Lethality wins until
    // enemies buy Armor.
    if (!critBuild && (assassin || inventory.some(id => traits[id]?.lethal))) alternatives.push(LETHALITY_ITEM);
  } else {
    if (!DEATHCAPS.some(id => inventory.includes(id))) alternatives.push(upgrade(items, inventory, 3089));
    if (shares.magic >= .65) {
      if (!inventory.includes(4645)) alternatives.push(upgrade(items, inventory, 4645));
      // The burn needs spells. Builds that deal their magic damage with attacks
      // (Kayle) always carry attack speed.
      if (!inventory.includes(6653) && !inventory.some(id => traits[id]?.stats?.attackSpeed > 0)) alternatives.push(upgrade(items, inventory, 6653));
    }
  }
  // Once the comparison items are owned, price raw stats at Long Sword /
  // Amplifying Tome rates for the gold still needed to complete the pen item.
  if (!alternatives.length) {
    const unit = physical ? items[1036] : items[1052];
    const key = physical ? 'ad' : 'ap';
    const amount = Math.round(pen.gold * unit[key] / unit.gold);
    alternatives.push({ name: `${amount} ${key.toUpperCase()}`, [key]: amount });
  }
  const gainKey = penId === 3036 ? 'ldrGain' : penId === 3033 ? 'mortalPenGain'
    : penId === 6694 ? 'seryldaGain' : 'pctPenGain';
  const penGain = stats[gainKey];
  // An ADC can spend most attacks on a tank and most spells on the backline.
  // Keep the cross terms (extra AD/AP damage amplified by pen) target-specific.
  const mix = targetMix ?? [{ attacks, spells, stats }];
  const attackPen = mix.reduce((sum, row) => sum + row.attacks * row.stats[gainKey], 0);
  const spellPen = mix.reduce((sum, row) => sum + row.spells * row.stats[gainKey], 0);
  const critDamage = build.critDamage ?? (2 + (build.hasInfinityEdge ? items[3031].critDamage : 0));
  const crit = expectedCrit(build.critChance, critDamage);
  const deathcap = DEATHCAPS.find(id => inventory.includes(id));
  const amp = deathcap ? 1 + items[deathcap].amp : 1;
  const evaluate = (item, asPen = false) => {
    const added = physical ? item.ad : item.amp ? (power + item.ap) * (1 + item.amp) - power : item.ap * amp;
    const attackGain = (1 + added / power) *
      expectedCrit(build.critChance + (item.crit || 0), critDamage + (item.critDamage || 0)) / crit - 1;
    const spellGain = added / (power + SPELL_BASE[school]);
    const rawGain = attacks * attackGain + spells * spellGain;
    // Shadowflame: 20% more against enemies under 40% Health, plus flat pen.
    if (item.name === items[4645]?.name) return share * ((1 + rawGain) * (1 + (stats.shadowPenGain || 0)) - 1) + .2 * (stats.lowHealthShare || 0);
    // Liandry's: the burn measured on these hits, plus Suffering at half its 6%.
    if (item.name === items[6653]?.name) return share * rawGain + (stats.burnShare || 0) + .03;
    if (item.lethality) return share * ((1 + rawGain) * (1 + (stats.flatPenGain || 0)) - 1);
    if (item !== pen && !asPen) return share * rawGain;
    // Pen applies to procs too. Giant Slayer can also amplify magic damage.
    return share * (penGain + rawGain + attackPen * attackGain + spellPen * spellGain)
      + (penId === 3036 ? shares.magic * stats.magicGiantSlayer : 0);
  };
  const penTotal = evaluate(pen);
  // Both items get bought sooner or later, so the one with the most damage per
  // gold still to spend goes first. That always gives an answer.
  const perGold = (item, gain) => gain / Math.max(1, item.gold || pen.gold);
  const choices = alternatives.map(item => ({ item, gain: evaluate(item) }))
    .sort((a, b) => perGold(b.item, b.gain) - perGold(a.item, a.gain));
  // Buying both items costs the same in either order, and loose parts take up
  // slots. So an item that is at least half paid for gets finished first.
  const paid = item => item.price > 0 ? 1 - item.gold / item.price : 0;
  const penStarted = inventory.includes(physical ? 3035 : 4630) || paid(pen) >= .5;
  // Parts can fit two items (B. F. Sword). Finish the one that gives more per gold.
  const begun = choices.find(choice => paid(choice.item) >= .5);
  const finish = penStarted === !!begun ? null : penStarted ? 'pen' : 'other';
  const best = finish === 'other' ? begun : choices[0];
  const [penRate, otherRate] = [perGold(pen, penTotal), perGold(best.item, best.gain)];
  const slope = share * (attacks / power + spells / (power + SPELL_BASE[school])) * (physical ? 1 : amp);
  const option = (item, gain) => describeOption(item, gain, pen.gold);
  return {
    pen: option(pen, penTotal),
    alternatives: [best, ...choices.filter(choice => choice !== best)].map(choice => option(choice.item, choice.gain)),
    equivalent: penTotal / slope,
    penEquivalent: share * (penId === 3036 ? stats.pctPenGain : penGain) / slope,
    penWins: penRate >= otherRate, finish, penId,
    close: !finish && Math.min(penRate, otherRate) > (1 - CLOSE_CALL) * Math.max(penRate, otherRate),
    swap: swapOut({ inventory, traits, swings, build, evaluate, pen, procShares, share, stats, physical })
  };
}

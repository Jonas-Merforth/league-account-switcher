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
  // Mayhem augments can turn Rabadon's into this. The two passives don't stack.
  8002: { name: 'Wooglet’s Witchcap', gold: 6000, ap: 300, amp: .50 },
  3035: { gold: 1450, ad: 20, pen: .18, from: [1036, 1036] },
  4630: { gold: 1100, ap: 25, pen: .13, from: [1052] },
  6670: { gold: 1300, ad: 15, crit: .20, from: [1036, 1018] },
  3123: { gold: 800, ad: 15, from: [1036] },
  3133: { gold: 1050, ad: 20, from: [1036, 2022, 1036] },
  1053: { gold: 900, ad: 15, from: [1036] },
  1018: { gold: 600, crit: .15 },
  1036: { gold: 350, ad: 10 },
  1037: { gold: 875, ad: 25 },
  1038: { gold: 1300, ad: 40 },
  1052: { gold: 400, ap: 20 },
  1058: { gold: 1200, ap: 65 },
  1026: { gold: 850, ap: 45 },
  2022: { gold: 250 }
};

const DEATHCAPS = [8002, 3089];

// What an owned item says about the build, from League's shop categories.
export function itemTraits(items) {
  const result = {};
  for (const item of items) {
    const id = Number(item?.id);
    if (!(id > 0) || !Array.isArray(item.categories)) continue;
    const has = (...names) => names.some(name => item.categories.includes(name));
    const ad = has('Damage'), crit = has('CriticalStrike'), boots = has('Boots');
    const finished = !boots && !item.to?.length && item.priceTotal >= 2000;
    result[id] = { ad, ap: has('SpellDamage'), crit, finished,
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
export function buildsDamage(school, { build, inventory = [], traits }) {
  if (!traits || !Object.keys(traits).length) return true;
  if (school === 'magic' && build?.abilityPower >= 60) return true;
  return inventory.some(id => school === 'magic' ? traits[id]?.ap : traits[id]?.ad || traits[id]?.crit);
}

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
  const delta = { ...items[id], price: items[id].gold };
  function consume(component, depth) {
    const part = items[component];
    if (!part || depth > 6) return;
    const index = remaining.indexOf(component);
    if (index < 0) {
      for (const child of part.from || []) consume(child, depth + 1);
      return;
    }
    remaining.splice(index, 1);
    for (const key of ['ad', 'ap', 'crit', 'gold']) {
      if (part[key]) delta[key] = (delta[key] || 0) - part[key];
    }
  }
  for (const component of delta.from || []) consume(component, 0);
  return delta;
}

const expectedCrit = (chance, damage) => 1 + Math.max(0, Math.min(1, chance)) * (damage - 1);

// For a spell B + r * stat, the relative gain is delta / (stat + B/r).
// Test a range around 200 + 0.67 AP or 100 + 1.0 total AD. A recommendation
// which flips across that range isn't robust to champion-specific ratios.
export function compareDamageItems({ school, build, inventory, items, stats, shares, mortal, targetMix, traits = {} }) {
  const physical = school === 'physical';
  const power = physical ? build.attackDamage : build.abilityPower;
  if (!(power > 0) || !stats.dealt || !stats.hasResists) return null;
  const share = shares[school];
  const attacks = physical ? stats.attackShare : 0;
  const spells = Math.max(0, 1 - attacks - stats.effectShare);
  if (attacks + spells < .05) return null;
  // Procs scale with things this comparison can't see, such as Health.
  if (stats.effectShare >= .5) return null;
  const critBuild = physical && buildsCrit({ build, inventory, traits, attackShare: attacks });
  const penId = !physical ? 3135 : mortal ? 3033 : critBuild ? 3036 : 6694;
  const pen = upgrade(items, inventory, penId);
  const alternatives = [];
  if (physical) {
    if (critBuild && !build.hasInfinityEdge) alternatives.push(upgrade(items, inventory, 3031));
    if (!inventory.includes(3072)) alternatives.push(upgrade(items, inventory, 3072));
  } else if (!DEATHCAPS.some(id => inventory.includes(id))) {
    alternatives.push(upgrade(items, inventory, 3089));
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
  const bases = physical ? [100, 0, 250] : [300, 150, 500];
  const evaluate = (item) => {
    const added = physical ? item.ad : item.amp ? (power + item.ap) * (1 + item.amp) - power : item.ap * amp;
    const attackGain = (1 + added / power) *
      expectedCrit(build.critChance + (item.crit || 0), critDamage + (item.critDamage || 0)) / crit - 1;
    return bases.map(base => {
      const spellGain = added / (power + base);
      const rawGain = attacks * attackGain + spells * spellGain;
      if (item !== pen) return share * rawGain;
      // Pen applies to procs too. Giant Slayer can also amplify magic damage.
      return share * (penGain + rawGain + attackPen * attackGain + spellPen * spellGain)
        + (penId === 3036 ? shares.magic * stats.magicGiantSlayer : 0);
    });
  };
  const gains = evaluate(pen);
  const choices = alternatives.map(item => ({ item, gains: evaluate(item) })).sort((a, b) => b.gains[0] - a.gains[0]);
  // Buying both items costs the same in either order, and loose parts take up
  // slots. So an item that is at least half paid for gets finished first.
  const paid = item => item.price > 0 ? 1 - item.gold / item.price : 0;
  const penStarted = inventory.includes(physical ? 3035 : 4630) || paid(pen) >= .5;
  // Take the item closest to done. Crit builds put the parts it shares with
  // Bloodthirster into Infinity Edge.
  const progress = ({ item }) => paid(item) + (item.critDamage ? .1 : 0);
  const begun = choices.filter(choice => paid(choice.item) >= .5).sort((a, b) => progress(b) - progress(a))[0];
  const finish = penStarted === !!begun ? null : penStarted ? 'pen' : 'other';
  const best = finish === 'other' ? begun : choices[0];
  const edges = gains.map((gain, i) => gain - Math.max(...choices.map(choice => choice.gains[i])));
  const close = Math.abs(edges[0]) < .02 || (Math.min(...edges) <= 0 && Math.max(...edges) >= 0);
  const winner = edges[0] > 0 ? pen : best.item;
  const cheaper = pen.gold < best.item.gold ? pen : best.item;
  const split = pen.gold > 0 && best.item.gold > 0 &&
    edges[0] * (gains[0] / pen.gold - best.gains[0] / best.item.gold) < 0;
  const slope = share * (attacks / power + spells / (power + bases[0])) * (physical ? 1 : amp);
  const option = ({ name, gold, ad, ap, crit, critDamage, amp }, gain) => ({ name, gain, gold, ad, ap, crit, critDamage, amp });
  return {
    pen: option(pen, gains[0]),
    alternatives: [best, ...choices.filter(choice => choice !== best)].map(choice => option(choice.item, choice.gains[0])),
    equivalent: gains[0] / slope,
    penEquivalent: share * (penId === 3036 ? stats.pctPenGain : penGain) / slope,
    close, split, penWins: winner === pen, cheaper: cheaper.name, finish,
    penId
  };
}

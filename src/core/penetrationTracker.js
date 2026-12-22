// Live penetration value & resistance tracking for the local player.
//
// Combines three live sources:
// - Unit replication Bank 2 (total Armor / MR) & Bank 3 (bonus Armor / MR)
//   for every visible enemy champion;
// - Personal outgoing champion hits (post-mitigation damage by school plus
//   mitigated damage at offset 40) to weight targets and compute hit-by-hit
//   counterfactual bonus damage at the resists active when each hit landed;
// - Live Client Data activePlayer.championStats & items (plus LCU items.json)
//   for the player's own live penetration stats and owned pen items.

import { armorPenSlotItem, buildKind, buildsCrit, buildsDamage, compareDamageItems, damageItemCatalog, DEFAULT_DAMAGE_ITEMS, goldLeft, itemTraits, sorcerersShoes, SPELL_BASE, woundsPick } from './penetrationItems.js';

const MAX_UNITS = 4096;
const MIN_HIT_DAMAGE = 0.005;
// Hits this close together belong to one attack and what it carries.
const SAME_ATTACK = .06;
// 30% of both kinds once stacked.
const TERMINUS_PEN = .30;
// Enemies keep buying resistances while you save up. Over the next five minutes
// they averaged 5 to 28% more Armor and 6 to 15% more MR, depending on mode and
// minute (197 games). So an item is weighed against that, not against this second.
const LOOK_AHEAD = { physical: 1.15, magic: 1.10 };
// Below this, selling a finished item is not worth the gold it loses.
const FULL_SWAP_MIN_GAIN = .10;

export const PEN_PCT_RECOMMENDED_GAIN = 0.20;
export const PEN_FLAT_PCT_MARGIN = 0.05;
export const PEN_PCT_MIN_DAMAGE = 2500;
export const PEN_FLAT_MIN_GAIN = 0.10;
export const PEN_FLAT_MIN_DAMAGE = 1500;
export const PEN_FLAT_MAX_ARMOR = 85;
export const PEN_FLAT_MAX_MR = 60;
export const PEN_MELEE_MAX_RANGE = 300;
export const PEN_HIT_WEIGHT_PRIOR = 0.35;
export const GW_HEAL_REDUCTION = 0.40;
export const GW_COMBAT_UPTIME = 0.75;
export const LDR_OVER_MORTAL_MARGIN = 1.02;

export const DEFAULT_PEN_CATALOG = Object.freeze({
  damageItems: DEFAULT_DAMAGE_ITEMS,
  itemTraits: Object.freeze({}),
  physicalPercent: 0.35,
  mortalPercent: 0.30,
  physicalFlat: 18,
  magicPercent: 0.40,
  magicFlat: 15,
  giantSlayerMax: 0.15,
  giantSlayerMaxHp: 1500,
  physicalPercentLabel: '35% Armor Pen',
  physicalFlatLabel: '+18 Lethality',
  magicPercentLabel: '40% Magic Pen',
  magicFlatLabel: '+15 Magic Pen',
  // Mortal Reminder, LDR, Terminus, Serylda's Grudge. Black Cleaver is left
  // out: it lowers the target's Armor, which the live Armor already shows, and
  // it stacks with % Armor Pen.
  physicalCompletedIds: Object.freeze([3033, 3036, 3302, 6694]),
  // Last Whisper
  physicalComponentIds: Object.freeze([3035]),
  // Void Staff, Cryptbloom, Terminus, Bloodletter's Curse
  magicCompletedIds: Object.freeze([3135, 3137, 3302, 8010]),
  // Blighting Jewel
  magicComponentIds: Object.freeze([4630]),
  // Infinity Edge (base ID; mode variants share id % 10000)
  infinityEdgeIds: Object.freeze([3031]),
  itemHealth: Object.freeze({})
});

const baseItemId = (id) => (id >= 100000 ? id % 10000 : id);
const clamp01 = (value) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
const stripHtml = (text) => String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// League's Live Client Data API encodes armorPenetrationPercent and
// magicPenetrationPercent as the remaining-resist multiplier (1 - pen), matching
// the engine's internal replication fields (1.0 = 0%, 0.65 = 35%, 0.60 = 40%).
export function normalizeLivePercentPen(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (raw <= 1) return clamp01(1 - raw);
  if (raw <= 2) return clamp01(raw - 1);
  if (raw <= 100) return clamp01(raw / 100);
  return 0;
}

// Effective resist after % pen and flat pen / Lethality. Penetration applies
// % pen before flat pen and cannot push positive resist below 0.
export function effectiveResist(resist, percentPen = 0, flatPen = 0) {
  if (!Number.isFinite(resist)) return 0;
  if (resist <= 0) return resist;
  const pct = clamp01(percentPen);
  const flat = Math.max(0, Number.isFinite(flatPen) ? flatPen : 0);
  return Math.max(0, resist * (1 - pct) - flat);
}

// When replication is late, mitigation / dealt gives the resistance *after*
// the player's penetration. Undo it before comparing alternative purchases.
function inferResist(amount, mitigated, pen) {
  if (!(mitigated > 0) || pen.percent >= 1) return null;
  return (100 * mitigated / amount + pen.flat) / (1 - pen.percent);
}

// League's damage multiplier for a given post-penetration resistance.
export function damageMultiplier(effectiveRes) {
  if (!Number.isFinite(effectiveRes)) return 1;
  return effectiveRes >= 0 ? 100 / (100 + effectiveRes) : 2 - 100 / (100 - effectiveRes);
}

// Share of pre-mitigation damage blocked by a positive resistance.
export function mitigationShare(effectiveRes) {
  return Number.isFinite(effectiveRes) && effectiveRes > 0 ? effectiveRes / (100 + effectiveRes) : 0;
}

// Relative damage increase when changing from `currentPen` to `nextPen`.
export function penGain(resist, currentPen, nextPen) {
  const m0 = damageMultiplier(effectiveResist(resist, currentPen?.percent, currentPen?.flat));
  const m1 = damageMultiplier(effectiveResist(resist, nextPen?.percent, nextPen?.flat));
  return m0 > 0 ? Math.max(0, m1 / m0 - 1) : 0;
}

// Relative damage increase your current pen already gives compared to 0 pen.
export function currentPenBoost(resist, currentPen) {
  return penGain(resist, { percent: 0, flat: 0 }, currentPen);
}

// Additive split of currentPenBoost into the % pen stage and the flat pen /
// Lethality stage (which applies after % pen). percent + flat === total.
export function currentPenSplit(resist, currentPen) {
  if (!Number.isFinite(resist)) return { total: 0, percent: 0, flat: 0 };
  const m0 = damageMultiplier(effectiveResist(resist, 0, 0));
  if (!(m0 > 0)) return { total: 0, percent: 0, flat: 0 };
  const mPct = damageMultiplier(effectiveResist(resist, currentPen?.percent, 0));
  const mAll = damageMultiplier(effectiveResist(resist, currentPen?.percent, currentPen?.flat));
  const percent = Math.max(0, (mPct - m0) / m0);
  const flat = Math.max(0, (mAll - mPct) / m0);
  return { total: percent + flat, percent, flat };
}

// Combine an existing % pen stat with a candidate completed % pen item.
// Divide out just the component's remaining-resist multiplier before upgrading.
function withoutComponent(current, component) {
  return component > 0 && component < 1 ? clamp01(1 - (1 - current) / (1 - component)) : 0;
}

export function combinePercentPen(currentPct, itemPct, { hasComponent = false, hasCompleted = false, componentPercent } = {}) {
  const cur = clamp01(currentPct);
  const item = clamp01(itemPct);
  if (hasCompleted) return cur;
  if (hasComponent && !componentPercent) return Math.max(cur, item);
  const other = hasComponent ? withoutComponent(cur, componentPercent) : cur;
  return other > 0 ? clamp01(1 - (1 - other) * (1 - item)) : item;
}

// Giant Slayer scales linearly up to maxBonus (15%) at maxBonusHp (1,500)
// enemy bonus Health.
export function giantSlayerBonus(
  bonusHealth,
  maxBonus = DEFAULT_PEN_CATALOG.giantSlayerMax,
  maxBonusHp = DEFAULT_PEN_CATALOG.giantSlayerMaxHp
) {
  if (!Number.isFinite(bonusHealth) || bonusHealth <= 0 || !(maxBonus > 0) || !(maxBonusHp > 0)) return 0;
  return Math.min(maxBonus, (bonusHealth / maxBonusHp) * maxBonus);
}

// Average League champion base Health at a given level, using Riot's stat
// growth curve (used alongside Bank 5 maxHealth and visible HP items to
// estimate enemy bonus Health for Giant Slayer).
export function estimatedBaseHealth(level) {
  if (!Number.isFinite(level) || level < 1) return null;
  const clamped = Math.min(30, level);
  return 610 + 105 * (clamped - 1) * (0.7025 + 0.0175 * (clamped - 1));
}

// Effective net-damage multiplier from Grievous Wounds against a target that
// heals back `healedShare` of damage taken, discounted by in-combat GW uptime.
export function grievousWoundsMultiplier(healedShare, uptime = GW_COMBAT_UPTIME, reduction = GW_HEAL_REDUCTION) {
  if (!Number.isFinite(healedShare) || healedShare <= 0) return 1;
  const h = Math.min(0.85, Math.max(0, healedShare));
  const cut = Math.min(1, Math.max(0, reduction * uptime));
  return (1 - (1 - cut) * h) / (1 - h);
}

// Parses current-patch pen item percentages, Giant Slayer scaling, flat HP, and
// item IDs from LCU items.json.
export function penItemCatalog(items) {
  if (!Array.isArray(items) || !items.length) return DEFAULT_PEN_CATALOG;
  let physicalPercent = DEFAULT_PEN_CATALOG.physicalPercent;
  let mortalPercent = DEFAULT_PEN_CATALOG.mortalPercent;
  let magicPercent = DEFAULT_PEN_CATALOG.magicPercent;
  let giantSlayerMax = DEFAULT_PEN_CATALOG.giantSlayerMax;
  let giantSlayerMaxHp = DEFAULT_PEN_CATALOG.giantSlayerMaxHp;
  const physCompleted = new Set(DEFAULT_PEN_CATALOG.physicalCompletedIds);
  const physComponents = new Set(DEFAULT_PEN_CATALOG.physicalComponentIds);
  const magicCompleted = new Set(DEFAULT_PEN_CATALOG.magicCompletedIds);
  const magicComponents = new Set(DEFAULT_PEN_CATALOG.magicComponentIds);
  const itemHealth = {};

  for (const item of items) {
    const id = Number(item?.id);
    if (!Number.isSafeInteger(id) || id <= 0 || typeof item.description !== 'string') continue;
    const base = baseItemId(id);
    const statsBlock = /<stats>([\s\S]*?)<\/stats>/i.exec(item.description)?.[1] || item.description;
    const hpMatch = /(?:\+\s*|<attention>\s*)(\d{2,4})(?:\s*<\/attention>)?\s*Health(?!\s*Regen)\b/i.exec(statsBlock);
    if (hpMatch) {
      const hp = Number(hpMatch[1]);
      if (hp >= 50 && hp <= 3000) itemHealth[id] = hp;
    }
    const text = stripHtml(item.description);
    const stats = stripHtml(statsBlock);
    const physMatch = /(\d{1,2})%\s*Armor Penetration/i.exec(stats);
    if (physMatch) {
      const pct = Number(physMatch[1]) / 100;
      if (pct >= 0.25 && pct <= 0.60) {
        physCompleted.add(id);
        if (base === 3036 && id === 3036) physicalPercent = pct;
        if (base === 3033 && id === 3033) mortalPercent = pct;
      } else if (pct >= 0.08 && pct < 0.25 && base !== 4015) {
        physComponents.add(id);
      }
    }
    if (base === 3036 && id === 3036 && /giant slayer|bonus health/i.test(text)) {
      const pctBonus = /up to\s*(\d{1,2})%/i.exec(text);
      const hpCap = /(\d[\d,]*)\s*(?:more\s*)?bonus health/i.exec(text);
      if (pctBonus) {
        const parsed = Number(pctBonus[1]) / 100;
        if (parsed > 0 && parsed <= 0.5) giantSlayerMax = parsed;
      }
      if (hpCap) {
        const parsed = Number(hpCap[1].replaceAll(',', ''));
        if (parsed >= 500 && parsed <= 5000) giantSlayerMaxHp = parsed;
      }
    }
    const magicMatch = /(\d{1,2})%\s*Magic Penetration/i.exec(stats);
    if (magicMatch) {
      const pct = Number(magicMatch[1]) / 100;
      if (pct >= 0.25 && pct <= 0.60) {
        magicCompleted.add(id);
        if (base === 3135 && id === 3135) magicPercent = pct;
      } else if (pct >= 0.08 && pct < 0.25 && base !== 3175) {
        magicComponents.add(id);
      }
    }
  }

  return {
    damageItems: damageItemCatalog(items),
    itemTraits: itemTraits(items),
    physicalPercent,
    mortalPercent,
    physicalFlat: DEFAULT_PEN_CATALOG.physicalFlat,
    magicPercent,
    magicFlat: DEFAULT_PEN_CATALOG.magicFlat,
    giantSlayerMax,
    giantSlayerMaxHp,
    physicalPercentLabel: `${Math.round(physicalPercent * 100)}% Armor Pen`,
    physicalFlatLabel: `+${DEFAULT_PEN_CATALOG.physicalFlat} Lethality`,
    magicPercentLabel: `${Math.round(magicPercent * 100)}% Magic Pen`,
    magicFlatLabel: `+${DEFAULT_PEN_CATALOG.magicFlat} Magic Pen`,
    physicalCompletedIds: [...physCompleted],
    physicalComponentIds: [...physComponents],
    magicCompletedIds: [...magicCompleted],
    magicComponentIds: [...magicComponents],
    infinityEdgeIds: DEFAULT_PEN_CATALOG.infinityEdgeIds,
    itemHealth
  };
}

function matchesItemSet(id, ids) {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  return ids.has(id) || ids.has(baseItemId(id));
}

function formatPct(value) {
  return `${Math.round(value * 100)}%`;
}

function formatWhole(value) {
  return Math.round(value).toLocaleString('en-US');
}

// "Terminus adds +21% ... · +583 bonus dmg so far", also when only the sum is left.
const sentence = (parts) => `${parts[0].startsWith('+') ? 'gave ' : ''}${parts.join(' · ')}`;

export function penetrationAdvice({
  primarySchool,
  defaultSchool,
  schoolShares,
  totals,
  currentPen,
  benchmarks,
  schools,
  later = schools,
  enemies,
  localBuild = null,
  inventory = [],
  items = DEFAULT_DAMAGE_ITEMS,
  traits = {},
  full = false,
  targetMix = {},
  ldrVsMortal = null,
  procShares = null,
  swings = 0,
  noBoots = false,
  gameTime = null,
  antiHealRecommended = false,
  antiShieldRecommended = false,
  antiShieldForTeammate = false,
  role = null
}) {
  const seenEnemies = enemies.filter((enemy) => enemy.armor !== null || enemy.mr !== null);
  if (!seenEnemies.length) return null;

  if (primarySchool === 'true' && totals.dealt >= PEN_PCT_MIN_DAMAGE) {
    return {
      tone: 'info',
      kind: 'true-heavy',
      school: defaultSchool,
      title: `Mostly true damage (${formatPct(schoolShares.true)})`,
      text: 'Penetration only boosts the physical and magic part of your damage.'
    };
  }

  const school = defaultSchool;
  const stats = schools[school];
  const cur = currentPen[school];
  const bench = benchmarks[school];
  const share = schoolShares[school] || 0;
  const resistName = school === 'physical' ? 'Armor' : 'MR';
  const schoolName = school === 'physical' ? 'physical' : 'magic';
  const isCritBuilder = school === 'physical' && !!localBuild?.isCritBuilder;
  const avgGiantSlayer = school === 'physical' ? (stats.avgGiantSlayer || 0) : 0;
  // 1) Already own a completed % pen item: show live value instead of nagging.
  if (cur.hasCompleted) {
    const otherSchool = school === 'physical' ? 'magic' : 'physical';
    const otherCur = currentPen[otherSchool];
    const otherStats = schools[otherSchool];
    const sharedHybridItem = primarySchool === 'hybrid' &&
      otherCur?.hasCompleted &&
      cur.itemName &&
      cur.itemName === otherCur.itemName;
    if (sharedHybridItem) {
      const physBonus = schools.physical.currentBonusDmg || 0;
      const magicBonus = schools.magic.currentBonusDmg || 0;
      const totalBonus = physBonus + magicBonus;
      const parts = [];
      if (stats.currentBoost >= 0.01) parts.push(`adds +${formatPct(stats.currentBoost)} ${schoolName} dmg right now`);
      if (otherStats.currentBoost >= 0.01) parts.push(`+${formatPct(otherStats.currentBoost)} ${otherSchool} right now`);
      if (totalBonus >= 100) {
        const splitNote = physBonus >= 50 && magicBonus >= 50
          ? ` (+${formatWhole(physBonus)} physical · +${formatWhole(magicBonus)} magic)` : '';
        parts.push(`+${formatWhole(totalBonus)} bonus dmg so far${splitNote}`);
      }
      const detail = parts.length
        ? `${cur.itemName} ${sentence(parts)}.`
        : `${cur.itemName} equipped (stacks in combat).`;
      return { tone: 'ok', kind: 'owned', school, title: 'Your penetration', text: detail };
    }

    const flatUnit = school === 'physical' ? 'Lethality' : 'flat Magic Pen';
    const penName = school === 'physical' ? 'Armor Pen' : 'Magic Pen';
    const hasFlat = cur.flat >= 1;
    const hasExtraPct = cur.percent > bench.percent + 0.02;
    let ownedLabel;
    if (cur.percent > 0 && hasFlat) {
      const base = `${formatPct(cur.percent)} + ${Math.round(cur.flat)} ${flatUnit}`;
      ownedLabel = cur.itemName ? `${base} (${cur.itemName})` : base;
    } else if (cur.percent <= 0 && hasFlat) {
      ownedLabel = cur.itemName ? `${Math.round(cur.flat)} ${flatUnit} + ${cur.itemName}` : `${Math.round(cur.flat)} ${flatUnit}`;
    } else if (hasExtraPct) {
      ownedLabel = cur.itemName ? `${formatPct(cur.percent)} ${penName} (${cur.itemName} + bonuses)` : `${formatPct(cur.percent)} ${penName}`;
    } else {
      ownedLabel = cur.itemName || (cur.percent > 0 ? `${formatPct(cur.percent)} ${penName}` : `${school === 'physical' ? 'Armor' : 'Magic'} shred`);
    }
    const parts = [];
    if (stats.currentBoost >= 0.01) parts.push(`adds +${formatPct(stats.currentBoost)} ${schoolName} dmg right now`);
    if (cur.hasGiantSlayer && avgGiantSlayer >= 0.02) parts.push(`+${formatPct(avgGiantSlayer)} Giant Slayer`);
    if (stats.currentBonusDmg >= 100) parts.push(`+${formatWhole(stats.currentBonusDmg)} bonus dmg so far`);
    const detail = parts.length
      ? `${ownedLabel} ${sentence(parts)}.`
      : `${ownedLabel} equipped against ${Math.round(stats.weightedResist)} avg ${resistName}.`;
    return { tone: 'ok', kind: 'owned', school, title: 'Your penetration', text: detail };
  }

  if (!buildsDamage(school, { build: localBuild, inventory, traits, role })) return null;

  if (cur.slotTaken) {
    const lethality = stats.flatPenGain >= .01 ? ` ${bench.flatLabel} still adds +${formatPct(stats.flatPenGain)} physical dmg.` : '';
    return { tone: 'ok', kind: 'owned', school, title: 'Black Cleaver fills your Armor Pen slot',
      text: `The shop allows only one. LDR, Mortal Reminder, Serylda’s and Terminus need it sold first.${lethality}` };
  }

  const enoughDamage = stats.dealt >= PEN_PCT_MIN_DAMAGE || (Number.isFinite(gameTime) && gameTime >= 720 && stats.dealt >= 1000);
  const flatCompetitive = stats.pctPenGain <= stats.flatPenGain + PEN_FLAT_PCT_MARGIN;
  const maxFlatResist = school === 'physical' ? PEN_FLAT_MAX_ARMOR : PEN_FLAT_MAX_MR;
  const flatEffective = stats.dealt >= PEN_FLAT_MIN_DAMAGE && stats.weightedResist > 0 &&
    stats.weightedResist <= maxFlatResist && stats.flatPenGain >= PEN_FLAT_MIN_GAIN && flatCompetitive;
  const suggestFang = flatEffective && school === 'physical' && antiShieldRecommended && !antiShieldForTeammate && !isCritBuilder;

  // Nobody opens with % Pen, so the comparison waits for a finished item.
  const hasFinished = !Object.keys(traits).length || inventory.some(id => traits[id]?.finished);
  if (enoughDamage && hasFinished && !suggestFang) {
    // Executioner's Calling already builds into Mortal Reminder.
    const ownsCalling = inventory.includes(3123);
    const wounds = school === 'physical' && (antiHealRecommended || ownsCalling);
    const preferLdr = wounds && !ownsCalling && isCritBuilder && ldrVsMortal?.ldrBeatsMortal && avgGiantSlayer >= 0.02;
    const comparison = localBuild && compareDamageItems({
      school, build: localBuild, inventory, items, stats: later[school], shares: schoolShares, mortal: wounds && !preferLdr,
      targetMix: targetMix[school], traits, procShares, swings, assassin: role === 'assassin',
      otherStats: later[school === 'physical' ? 'magic' : 'physical']
    });
    if (comparison) {
      const { pen, alternatives, penWins, finish, close, swap } = comparison;
      const other = alternatives[0];
      // Damage per 1,000 gold decides the order, so that is what the line shows.
      const rate = ({ perGold }) => `+${(perGold * 100).toFixed(1)}%`;
      const total = ({ gain, gold }) => `+${formatPct(gain)} for ${formatWhole(gold ?? pen.gold)}g`;
      const figures = [pen.gain, other.gain];
      const buy = ({ id, name, gold, gain }) => ({ id: id ?? null, name, gold: gold ?? null, gain });
      const top = enemies.filter(enemy => Number.isFinite(school === 'physical' ? enemy.armor : enemy.mr))
        .sort((a, b) => b[school].pctPenGain - a[school].pctPenGain)[0];
      const withTarget = { ...comparison, topTarget: top?.name };
      if (full) {
        const worth = swap && swap.gain >= FULL_SWAP_MIN_GAIN;
        const sold = swap?.name?.replaceAll("'", '’');
        const cost = swap ? formatPct(Math.max(0, pen.gain - swap.gain)) : '0%';
        const lost = worth ? [swap.health && `${swap.health} Health`, swap.armor && `${swap.armor} Armor`, swap.mr && `${swap.mr} MR`,
          swap.attackSpeed && `${formatPct(swap.attackSpeed)} Attack Speed`, swap.special && `its ${swap.special}`].filter(Boolean) : [];
        return {
          tone: 'info', kind: 'full-build', school,
          title: worth ? `Full build · swap ${sold} for ${pen.name}` : `Full build · ${pen.name} needs a swap`,
          text: worth ? `Est. +${formatPct(swap.gain)} total damage${lost.length ? `. You give up ${lost.join(', ')}` : ''}.`
            : `Est. +${formatPct(pen.gain)} total damage, minus what you lose with the item you sell.`,
          ...(worth ? { detail: `${pen.name} adds ${total(pen)}, selling ${sold} costs ${cost === '0%' ? 'no damage' : cost}` }
            : swap?.gain > 0 && { detail: `Best swap: ${sold}, only +${formatPct(swap.gain)}` }),
          figures: [worth ? swap.gain : pen.gain], ...(worth && { buy: buy({ ...pen, gain: swap.gain }) }), comparison: withTarget
        };
      }
      const penFirst = finish ? finish === 'pen' : penWins;
      const [first, second] = penFirst ? [pen, other] : [other, pen];
      const mortalPick = wounds && pen.name === items[3033]?.name;
      // Mortal Reminder is a crit item. On-hit builds stay with the 800 gold
      // part, other AD builds have Chempunk Chainsword.
      const note = finish === 'other' ? '' : preferLdr ? ' · ask an ally for anti-heal' : mortalPick ? (penFirst ? ' · cuts healing' : ' · Mortal cuts healing')
        : !wounds || inventory.includes(6609) ? '' : comparison.penId !== 3302 ? ' · Chempunk Chainsword cuts healing' : ownsCalling ? '' : ' · Executioner’s Calling cuts healing';
      const name = first.lethality ? 'Lethality' : first.id ? first.name : `More ${school === 'physical' ? 'AD' : 'AP'}`;
      return {
        tone: penFirst ? 'warn' : 'info',
        kind: finish === 'other' ? 'finish-first' : penFirst ? (preferLdr ? 'ldr-over-mortal' : mortalPick ? 'mortal-reminder' : 'percent-pen') : 'damage-first', school,
        title: (finish === 'other' ? `Finish ${name}, then ${pen.name}` : finish ? `Finish ${name}` : `${name} first`) + note,
        text: finish ? `Est. total damage · ${first.name} ${total(first)}, then ${second.name} ${total(second)}`
          : `Damage per 1,000 gold · ${first.name} ${rate(first)} vs ${second.name} ${rate(second)}${close ? ' · close call' : ''}`,
        detail: finish ? `Already started, so it goes first. Per 1,000 gold ${rate(first)} vs ${rate(second)}` : `In total ${total(first)} vs ${total(second)}`,
        ...(close && { closeCall: true }),
        figures, buy: first.id ? buy(first) : { id: null, name, gold: null, gain: first.gain },
        comparison: withTarget
      };
    }

    // Without a usable offensive stat or damage mix, quote only the measured
    // resistance effect. Avoid naming a winning item from a fixed cutoff.
    if (stats.pctPenGain >= PEN_PCT_RECOMMENDED_GAIN && !flatEffective) {
      return {
        tone: 'info', kind: 'percent-pen', school, title: `${bench.percentLabel} value`,
        text: `+${formatPct(stats.pctPenGain * share)} total damage from penetration alone (+${formatPct(stats.pctPenGain)} ${schoolName}).`
      };
    }
  }

  const critBuild = school === 'physical' && buildsCrit({ build: localBuild, inventory, traits, attackShare: stats.attackShare });
  if (flatEffective && !(critBuild && Object.keys(traits).length)) {
    if (suggestFang) {
      return {
        tone: 'info',
        kind: 'serpents-fang',
        school,
        title: 'Lethality + anti-shield (Serpent’s Fang)',
        text: `Enemies average ${Math.round(stats.weightedResist)} Armor and rely on shields. Serpent’s Fang gives Lethality (+${formatPct(stats.flatPenGain)} for ${bench.flatLabel}) and cuts shields.`
      };
    }
    // The cheap step comes first, although the full item adds more in total.
    const low = `Enemies average only ${Math.round(stats.weightedResist)} ${resistName}`;
    const shoes = school === 'magic' && !noBoots && stats.shoesPenGain > 0 ? sorcerersShoes({ items, inventory, traits }) : null;
    if (shoes) {
      return {
        tone: 'info', kind: 'flat-pen', school, title: `${shoes.name} before Void Staff`,
        text: `+${shoes.magicFlat} Magic Pen for ${formatWhole(shoes.gold)}g adds +${formatPct(stats.shoesPenGain)} magic dmg, ${bench.percentLabel} for ${formatWhole(goldLeft(items, inventory, 3135))}g adds +${formatPct(stats.pctPenGain)}.`,
        detail: `${low}. ${bench.flatLabel} would add +${formatPct(stats.flatPenGain)}`,
        figures: [stats.flatPenGain, stats.pctPenGain], buy: { id: 3020, name: shoes.name, gold: shoes.gold, gain: stats.shoesPenGain * share }
      };
    }
    return {
      tone: 'info', kind: 'flat-pen', school, title: school === 'physical' ? 'Lethality before % Armor Pen' : 'Flat Magic Pen before Void Staff',
      text: `${low}: ${bench.flatLabel} adds +${formatPct(stats.flatPenGain)} ${schoolName} dmg, ${bench.percentLabel} +${formatPct(stats.pctPenGain)}.`,
      figures: [stats.flatPenGain, stats.pctPenGain]
    };
  }

  // Non-completed flat pen already giving meaningful boost
  if (cur.flat > 0 && stats.currentBoost >= 0.08 && stats.dealt >= PEN_FLAT_MIN_DAMAGE) {
    const label = school === 'physical' ? `${Math.round(cur.flat)} Lethality` : `${Math.round(cur.flat)} flat Magic Pen`;
    const bonusNote = stats.currentBonusDmg >= 100 ? ` (+${formatWhole(stats.currentBonusDmg)} bonus dmg so far)` : '';
    return {
      tone: 'ok',
      kind: 'owned',
      school,
      title: 'Your penetration',
      text: `Your ${label} adds +${formatPct(stats.currentBoost)} ${schoolName} dmg right now${bonusNote}.`
    };
  }

  return null;
}

export class PenetrationTracker {
  constructor() {
    this.resists = new Map(); // unitId -> { armor, mr, bonusArmor, bonusMr, maxHealth, bonusHealth }
    this.targets = new Map(); // targetId -> per-target accumulated hit & counterfactual stats
    this.enemyProfiles = new Map(); // championName -> { level, itemBonusHp }
    this.catalog = DEFAULT_PEN_CATALOG;
    this.physCompletedSet = new Set(DEFAULT_PEN_CATALOG.physicalCompletedIds);
    this.physComponentSet = new Set(DEFAULT_PEN_CATALOG.physicalComponentIds);
    this.magicCompletedSet = new Set(DEFAULT_PEN_CATALOG.magicCompletedIds);
    this.magicComponentSet = new Set(DEFAULT_PEN_CATALOG.magicComponentIds);
    this.infinityEdgeSet = new Set(DEFAULT_PEN_CATALOG.infinityEdgeIds);
    this.itemHealth = DEFAULT_PEN_CATALOG.itemHealth;
    this.currentPen = {
      physical: { percent: 0, flat: 0, hasCompleted: false, hasComponent: false, hasGiantSlayer: false, itemName: null },
      magic: { percent: 0, flat: 0, hasCompleted: false, hasComponent: false, itemName: null }
    };
    this.localStats = {
      attackDamage: 0, abilityPower: 0, attackRange: null,
      critChance: 0, critDamage: null, hasInfinityEdge: false, attackSpeed: null
    };
    this.itemDamage = new Map(); // item name -> own damage its effects dealt to champions
    this.dealt = 0; // your damage to champions
    this.dealtBefore = new Map(); // owned item ID -> the same when you bought it
    this.burns = new Map(); // targetId -> the Liandry's burn these spells would keep up
    this.lowHealthDamage = this.burnDamage = this.spellPower = this.otherDamage = 0;
    this.inventory = [];
    this.occupiedSlots = 0;
    this.noBoots = false;
    this.hits = 0;
  }

  setCatalog(catalog) {
    if (!catalog) return;
    this.catalog = catalog;
    this.physCompletedSet = new Set(catalog.physicalCompletedIds || DEFAULT_PEN_CATALOG.physicalCompletedIds);
    this.physComponentSet = new Set(catalog.physicalComponentIds || DEFAULT_PEN_CATALOG.physicalComponentIds);
    this.magicCompletedSet = new Set(catalog.magicCompletedIds || DEFAULT_PEN_CATALOG.magicCompletedIds);
    this.magicComponentSet = new Set(catalog.magicComponentIds || DEFAULT_PEN_CATALOG.magicComponentIds);
    this.infinityEdgeSet = new Set(catalog.infinityEdgeIds || DEFAULT_PEN_CATALOG.infinityEdgeIds);
    this.itemHealth = catalog.itemHealth || DEFAULT_PEN_CATALOG.itemHealth;
  }

  resist({ id, armor, mr, bonusArmor, bonusMr, health, maxHealth, bonusHealth }, time = null) {
    if (!id) return;
    let entry = this.resists.get(id);
    if (!entry) {
      if (this.resists.size >= MAX_UNITS) return;
      this.resists.set(id, entry = { armor: null, mr: null, bonusArmor: null, bonusMr: null, health: null, maxHealth: null, bonusHealth: null });
    }
    if (Number.isFinite(armor)) entry.armor = armor;
    if (Number.isFinite(mr)) entry.mr = mr;
    if (Number.isFinite(bonusArmor)) entry.bonusArmor = bonusArmor;
    if (Number.isFinite(bonusMr)) entry.bonusMr = bonusMr;
    if (Number.isFinite(health) && health >= 0) {
      if (health === 0 && entry.health > 0 && Number.isFinite(time)) (entry.deaths ??= []).push(time);
      entry.health = health;
    }
    if (Number.isFinite(maxHealth) && maxHealth > 0) entry.maxHealth = maxHealth;
    if (Number.isFinite(bonusHealth) && bonusHealth >= 0) entry.bonusHealth = bonusHealth;
  }

  itemHealthValue(id) {
    if (!Number.isSafeInteger(id) || id <= 0) return 0;
    return this.itemHealth[id] ?? this.itemHealth[baseItemId(id)] ?? 0;
  }

  // Reads the local player's live pen stats, attack range, crit profile, owned
  // pen/IE items, and enemy levels & HP items from Riot's Live Client Data.
  sample(data) {
    const active = data?.activePlayer;
    const stats = active?.championStats;
    if (stats) {
      if (Number.isFinite(stats.attackDamage)) this.localStats.attackDamage = stats.attackDamage;
      if (Number.isFinite(stats.abilityPower)) this.localStats.abilityPower = stats.abilityPower;
      if (Number.isFinite(stats.attackSpeed) && stats.attackSpeed > 0) this.localStats.attackSpeed = stats.attackSpeed;
      if (Number.isFinite(stats.attackRange) && stats.attackRange > 0) this.localStats.attackRange = stats.attackRange;
      if (Number.isFinite(stats.critChance) && stats.critChance >= 0) {
        this.localStats.critChance = stats.critChance > 1 ? clamp01(stats.critChance / 100) : clamp01(stats.critChance);
      }
      const critDamage = stats.critDamage > 10 ? stats.critDamage / 100 : stats.critDamage;
      this.localStats.critDamage = Number.isFinite(critDamage) && critDamage > 1 ? critDamage : null;
      this.currentPen.physical.percent = normalizeLivePercentPen(stats.armorPenetrationPercent);
      this.currentPen.physical.flat = Math.max(0, (Number(stats.physicalLethality) || 0) + (Number(stats.armorPenetrationFlat) || 0));
      this.currentPen.magic.percent = normalizeLivePercentPen(stats.magicPenetrationPercent);
      this.currentPen.magic.flat = Math.max(0, (Number(stats.magicPenetrationFlat) || 0) + (Number(stats.magicLethality) || 0));
    }
    const players = Array.isArray(data?.allPlayers) ? data.allPlayers : [];
    const me = players.find((player) =>
      (active?.riotId && player.riotId === active.riotId) ||
      (active?.summonerName && player.summonerName === active.summonerName));
    // Cassiopeia is the one champion the shop sells no boots to.
    if (me) this.noBoots = /cassiopeia/i.test(`${me.rawChampionName} ${me.championName}`);
    if (me && Array.isArray(me.items)) {
      this.inventory = me.items.map(entry => baseItemId(entry?.itemID));
      this.dealtBefore = new Map(this.inventory.map(id => [id, this.dealtBefore.get(id) ?? this.dealt]));
      // Slots 0 to 5 hold items. Consumables can be used up to make room.
      this.occupiedSlots = new Set(me.items.filter(entry => entry?.slot >= 0 && entry.slot < 6 && !entry.consumable)
        .map(entry => entry.slot)).size;
      const physCompleted = me.items.find((entry) => matchesItemSet(entry?.itemID, this.physCompletedSet));
      const physComponent = me.items.find((entry) => matchesItemSet(entry?.itemID, this.physComponentSet));
      const magicCompleted = me.items.find((entry) => matchesItemSet(entry?.itemID, this.magicCompletedSet));
      const magicComponent = me.items.find((entry) => matchesItemSet(entry?.itemID, this.magicComponentSet));
      this.currentPen.physical.hasCompleted = !!physCompleted;
      this.currentPen.physical.hasComponent = !!physComponent && !physCompleted;
      this.currentPen.physical.componentPercent = this.catalog.damageItems?.[3035]?.pen ?? DEFAULT_DAMAGE_ITEMS[3035].pen;
      this.currentPen.physical.hasGiantSlayer = !!physCompleted &&
        baseItemId(physCompleted.itemID) === 3036 &&
        (this.catalog.giantSlayerMax ?? DEFAULT_PEN_CATALOG.giantSlayerMax) > 0;
      this.currentPen.physical.itemName = physCompleted?.displayName || null;
      // Black Cleaver takes the one slot the shop allows for Armor Pen items.
      this.currentPen.physical.slotTaken = !physCompleted && armorPenSlotItem(this.inventory) !== null;
      this.currentPen.magic.hasCompleted = !!magicCompleted;
      this.currentPen.magic.hasComponent = !!magicComponent && !magicCompleted;
      this.currentPen.magic.componentPercent = this.catalog.damageItems?.[4630]?.pen ?? DEFAULT_DAMAGE_ITEMS[4630].pen;
      this.currentPen.magic.itemName = magicCompleted?.displayName || null;
      this.localStats.hasInfinityEdge = me.items.some((entry) => matchesItemSet(entry?.itemID, this.infinityEdgeSet));
    }
    if (players.length <= 20) {
      for (const player of players) {
        if (me && player.team && me.team && player.team === me.team) continue;
        if (typeof player.championName !== 'string' || !player.championName) continue;
        const name = player.championName.slice(0, 40);
        const level = Number.isFinite(player.level) && player.level >= 1 ? player.level : null;
        const itemBonusHp = Array.isArray(player.items)
          ? player.items.reduce((sum, entry) => sum + this.itemHealthValue(entry?.itemID), 0)
          : 0;
        this.enemyProfiles.set(name, { level, itemBonusHp });
      }
    }
  }

  get localMelee() {
    return this.localStats.attackRange === null ? null : this.localStats.attackRange <= PEN_MELEE_MAX_RANGE;
  }

  get localCritBuilder() {
    return this.localStats.critChance >= 0.25 || this.localStats.hasInfinityEdge;
  }

  // What the player builds, and the Wounds item that fits it.
  localKind(physicalShare = null, role = null) {
    if (role === 'tank' || role === 'enchanter') return role;
    return buildKind({ build: this.localStats, inventory: this.inventory || [], traits: this.catalog.itemTraits, physicalShare });
  }
  woundsPick({ stop = null, physicalShare = null, last = null, role = null } = {}) {
    return woundsPick({ kind: this.localKind(physicalShare, role), inventory: this.inventory || [],
      items: this.catalog.damageItems ?? DEFAULT_DAMAGE_ITEMS, traits: this.catalog.itemTraits, stop, last });
  }
  // Six slots used, and no parts left that would combine and free one.
  get localFull() {
    return this.occupiedSlots === 6 && !this.inventory.some(id => this.catalog.itemTraits?.[id]?.part);
  }
  // Changes when the player buys or sells, not for wards, potions or moved items.
  get buildKey() {
    return this.inventory.filter(id => !this.catalog.itemTraits?.[id]?.minor).sort((a, b) => a - b).join();
  }

  get localHasInfinityEdge() {
    return this.localStats.hasInfinityEdge;
  }

  resetHits() {
    this.targets.clear();
    this.itemDamage.clear();
    for (const id of this.dealtBefore.keys()) this.dealtBefore.set(id, 0);
    this.dealt = 0;
    this.burns.clear();
    this.lowHealthDamage = this.burnDamage = this.spellPower = this.otherDamage = 0;
    this.hits = 0;
  }

  targetBucket(id) {
    let bucket = this.targets.get(id);
    if (!bucket) {
      if (this.targets.size >= MAX_UNITS) return null;
      this.targets.set(id, bucket = {
        physical: 0, magic: 0, true: 0, mitigated: 0,
        attacks: 0, attackHits: 0, attackPower: 0, physicalEffects: 0, magicEffects: 0,
        swings: 0, swungAt: null, landed: 0, landedAt: null,
        physMitigated: 0, magicMitigated: 0,
        physCurrentBonus: 0, physCurrentPctBonus: 0, physCurrentFlatBonus: 0,
        physPctExtra: 0, physFlatExtra: 0,
        magicCurrentBonus: 0, magicCurrentPctBonus: 0, magicCurrentFlatBonus: 0,
        magicPctExtra: 0, magicFlatExtra: 0
      });
    }
    return bucket;
  }

  // Records an outgoing personal damage hit using the target's live resists and
  // the local player's pen at the moment the hit landed.
  recordHit({ targetId, schools, extraAmount = 0, group, item = null, context = null }) {
    if (!targetId || !schools) return;
    const physical = Number.isFinite(schools.physical) && schools.physical > 0 ? schools.physical : 0;
    const magic = Number.isFinite(schools.magic) && schools.magic > 0 ? schools.magic : 0;
    const trueDmg = Number.isFinite(schools.true) && schools.true > 0 ? schools.true : 0;
    const total = physical + magic + trueDmg;
    if (!(total > MIN_HIT_DAMAGE)) return;
    const bucket = this.targetBucket(targetId);
    if (!bucket) return;

    this.hits++;
    bucket.physical += physical;
    bucket.magic += magic;
    bucket.true += trueDmg;
    if (group === 'attack') {
      bucket.attacks += physical;
      if (physical > 0 && this.localStats.attackDamage > 0) {
        bucket.attackHits++;
        bucket.attackPower += physical / this.localStats.attackDamage;
      }
    }
    this.recordSwing(bucket, group === 'attack', total, context?.time);
    if (['item', 'rune', 'summoner', 'augment'].includes(group)) {
      bucket.physicalEffects += physical;
      bucket.magicEffects += magic;
    }

    const mitigated = Number.isFinite(extraAmount) && extraAmount > 0 ? extraAmount : 0;
    bucket.mitigated += mitigated;
    const nonTrue = physical + magic;
    if (mitigated > 0 && nonTrue > 0) {
      bucket.physMitigated += mitigated * (physical / nonTrue);
      bucket.magicMitigated += mitigated * (magic / nonTrue);
    }

    const res = context ?? this.resists.get(targetId);
    // Hits on minions and monsters arrive here too. Only champions have known resistances.
    if (this.resists.has(targetId)) {
      const spells = group === 'ability' ? magic : 0;
      this.spellPower += spells / (this.localStats.abilityPower + SPELL_BASE.magic);
      this.otherDamage += total - spells;
      this.dealt += total;
      if (item) this.itemDamage.set(item, (this.itemDamage.get(item) || 0) + total);
    }
    this.recordSpellEffects(targetId, { magic, trueDmg, group, context });
    if (physical > 0) {
      const armor = res?.armor ?? (magic === 0 ? inferResist(physical, mitigated, this.currentPen.physical) : null);
      if (armor !== null) this.accrueCounterfactual(bucket, 'phys', physical, armor, this.currentPen.physical, this.catalog.physicalPercent, this.catalog.physicalFlat);
    }
    if (magic > 0) {
      const mr = res?.mr ?? (physical === 0 ? inferResist(magic, mitigated, this.currentPen.magic) : null);
      if (mr !== null) this.accrueCounterfactual(bucket, 'magic', magic, mr, this.currentPen.magic, this.catalog.magicPercent, this.catalog.magicFlat);
    }
  }

  // Damage that grows with Attack Speed: attacks, and the effects that land with
  // them. Those often arrive just before the attack itself.
  recordSwing(bucket, attack, total, time) {
    const together = (at) => at !== null && time - at <= SAME_ATTACK;
    if (attack) {
      bucket.swings += total + (together(bucket.landedAt) ? bucket.landed : 0);
      bucket.swungAt = time ?? null;
      bucket.landedAt = null;
    } else if (together(bucket.swungAt)) bucket.swings += total;
    else if (Number.isFinite(time)) {
      bucket.landed = total + (together(bucket.landedAt) ? bucket.landed : 0);
      bucket.landedAt = time;
    }
  }

  // What Shadowflame and Liandry's would have added on this hit.
  recordSpellEffects(targetId, { magic, trueDmg, group, context }) {
    if (!(context?.maxHealth > 0)) return;
    if (context.health > 0 && context.health < .4 * context.maxHealth) this.lowHealthDamage += magic + trueDmg;
    if (group !== 'ability' || !Number.isFinite(context.time)) return;
    // 2% max Health a second for 3 seconds, the first tick after half a second.
    // Later spells extend the burn. It ends when the target dies.
    const { time, maxHealth, mr } = context;
    const pen = this.currentPen.magic;
    const old = this.burns.get(targetId);
    const running = this.settleBurn(targetId, time);
    this.burns.set(targetId, { start: running ? time : time + .5, until: time + 3, last: running ? old.last : time,
      rate: .02 * maxHealth * damageMultiplier(effectiveResist(mr ?? 0, pen.percent, pen.flat)) });
  }

  // Adds a burn's damage up to `now`. Returns whether it is still running.
  settleBurn(targetId, now) {
    const burn = this.burns.get(targetId);
    if (!burn) return false;
    // The hit that kills lands a moment before the health update that shows it.
    const death = this.resists.get(targetId)?.deaths?.find((at) => at >= burn.last - .1) ?? Infinity;
    const end = Math.min(burn.until, now, death);
    if (end > burn.start) {
      this.burnDamage += (end - burn.start) * burn.rate;
      burn.start = end;
    }
    if (end < burn.until && end === death) { this.burns.delete(targetId); return false; }
    return now < burn.until;
  }

  // Everything a hit is measured against. Take it when the packet arrives,
  // because hits are only counted at the next poll.
  hitContext(targetId, time) {
    const res = this.resists.get(targetId);
    return res ? { armor: res.armor, mr: res.mr, health: res.health, maxHealth: res.maxHealth, time } : null;
  }

  accrueCounterfactual(bucket, prefix, amount, resist, curPen, benchPct, benchFlat) {
    const m0 = damageMultiplier(effectiveResist(resist, 0, 0));
    const mPct = damageMultiplier(effectiveResist(resist, curPen.percent, 0));
    const mCur = damageMultiplier(effectiveResist(resist, curPen.percent, curPen.flat));
    if (mCur > m0 && mCur > 0) {
      const pctBonus = Math.max(0, amount * ((mPct - m0) / mCur));
      const flatBonus = Math.max(0, amount * ((mCur - mPct) / mCur));
      bucket[`${prefix}CurrentPctBonus`] += pctBonus;
      bucket[`${prefix}CurrentFlatBonus`] += flatBonus;
      bucket[`${prefix}CurrentBonus`] += pctBonus + flatBonus;
    }
    const nextPct = { percent: combinePercentPen(curPen.percent, benchPct, curPen), flat: curPen.flat };
    const nextFlat = { percent: curPen.percent, flat: curPen.flat + benchFlat };
    bucket[`${prefix}PctExtra`] += amount * penGain(resist, curPen, nextPct);
    bucket[`${prefix}FlatExtra`] += amount * penGain(resist, curPen, nextFlat);
  }

  // Computes the Penetration card snapshot for all known opposing champions.
  snapshot({
    enemies = [],
    gameTime = null,
    antiHealRecommended = false,
    antiShieldRecommended = false,
    antiShieldForTeammate = false,
    enemyHealing = null,
    role = null
  } = {}) {
    if (!enemies.length) return null;
    const healingMap = enemyHealing instanceof Map ? enemyHealing
      : enemyHealing && typeof enemyHealing === 'object' ? new Map(Object.entries(enemyHealing)) : null;
    const gsMax = this.catalog.giantSlayerMax ?? DEFAULT_PEN_CATALOG.giantSlayerMax;
    const gsMaxHp = this.catalog.giantSlayerMaxHp ?? DEFAULT_PEN_CATALOG.giantSlayerMaxHp;
    const mortalPct = this.catalog.mortalPercent ?? DEFAULT_PEN_CATALOG.mortalPercent;
    const rows = [];
    let totalPhys = 0;
    let totalMagic = 0;
    let totalTrue = 0;
    let totalMitigated = 0;

    for (const enemy of enemies) {
      const res = this.resists.get(enemy.id);
      const bucket = this.targets.get(enemy.id);
      const profile = this.enemyProfiles.get(enemy.name);
      const phys = bucket?.physical || 0;
      const magic = bucket?.magic || 0;
      const trueDmg = bucket?.true || 0;
      const dealt = phys + magic + trueDmg;
      const mitigated = bucket?.mitigated || 0;
      totalPhys += phys;
      totalMagic += magic;
      totalTrue += trueDmg;
      totalMitigated += mitigated;

      const maxHealth = res?.maxHealth ?? null;
      const itemBonusHp = profile?.itemBonusHp || 0;
      const estBase = profile?.level != null ? estimatedBaseHealth(profile.level) : null;
      let bonusHealth = null;
      if (res?.bonusHealth != null) {
        bonusHealth = res.bonusHealth;
      } else if (maxHealth !== null && estBase !== null) {
        bonusHealth = Math.max(itemBonusHp, Math.max(0, maxHealth - estBase));
      } else if (itemBonusHp > 0) {
        bonusHealth = itemBonusHp;
      }
      const giantSlayer = giantSlayerBonus(bonusHealth, gsMax, gsMaxHp);

      const healInfo = healingMap?.get(enemy.name);
      let enemyHealShare = 0;
      if (healInfo) {
        if (Number.isFinite(healInfo.share)) {
          enemyHealShare = healInfo.share >= 0.12 ? healInfo.share : 0;
        } else if (Number.isFinite(healInfo.combatTaken) && healInfo.combatTaken >= 1500) {
          const received = Number.isFinite(healInfo.combatReceived) && healInfo.combatReceived > 0
            ? healInfo.combatReceived : (healInfo.combatTotal || 0);
          if (received >= 1000) {
            const ratio = received / healInfo.combatTaken;
            if (ratio >= 0.12) enemyHealShare = ratio;
          }
        } else if (healInfo.taken >= 1500) {
          const received = Number.isFinite(healInfo.received) && healInfo.received > 0 ? healInfo.received : healInfo.total;
          if (received >= 1000) {
            const ratio = received / healInfo.taken;
            if (ratio >= 0.12) enemyHealShare = ratio;
          }
        }
      }
      const gwMult = grievousWoundsMultiplier(enemyHealShare);

      const evalSchool = (resist, curPen, benchPct, benchFlat, prefix, isPhysical = false) => {
        if (resist === null) {
          return {
            effectiveResist: null, reduction: null,
            currentBoost: 0, currentPctBoost: 0, currentFlatBoost: 0,
            currentBonusDmg: bucket?.[`${prefix}CurrentBonus`] || 0,
            currentPctBonusDmg: bucket?.[`${prefix}CurrentPctBonus`] || 0,
            currentFlatBonusDmg: bucket?.[`${prefix}CurrentFlatBonus`] || 0,
            pctPenGain: 0, fullPctPenGain: 0, pctPenExtraDmg: bucket?.[`${prefix}PctExtra`] || 0,
            flatPenGain: 0, flatPenExtraDmg: bucket?.[`${prefix}FlatExtra`] || 0,
            ...(isPhysical && { ldrGain: giantSlayer, fullLdrGain: giantSlayer, mortalPenGain: 0, fullMortalPenGain: 0, gwMult })
          };
        }
        const eff = effectiveResist(resist, curPen.percent, curPen.flat);
        const split = currentPenSplit(resist, curPen);
        const nextPct = { percent: combinePercentPen(curPen.percent, benchPct, curPen), flat: curPen.flat };
        const nextFlat = { percent: curPen.percent, flat: curPen.flat + benchFlat };
        const pctPenGain = curPen.hasCompleted ? split.total : penGain(resist, curPen, nextPct);
        const zeroPctPen = { percent: withoutComponent(curPen.percent, curPen.componentPercent), flat: curPen.flat };
        const fullPctPenGain = curPen.hasComponent && !curPen.hasCompleted
          ? penGain(resist, zeroPctPen, nextPct)
          : pctPenGain;
        const base = {
          effectiveResist: eff,
          reduction: mitigationShare(eff),
          currentBoost: split.total,
          currentPctBoost: split.percent,
          currentFlatBoost: split.flat,
          currentBonusDmg: bucket?.[`${prefix}CurrentBonus`] || 0,
          currentPctBonusDmg: bucket?.[`${prefix}CurrentPctBonus`] || 0,
          currentFlatBonusDmg: bucket?.[`${prefix}CurrentFlatBonus`] || 0,
          pctPenGain,
          fullPctPenGain,
          pctPenExtraDmg: bucket?.[`${prefix}PctExtra`] || 0,
          flatPenGain: penGain(resist, curPen, nextFlat),
          flatPenExtraDmg: bucket?.[`${prefix}FlatExtra`] || 0
        };
        if (isPhysical) {
          const nextMortal = { percent: combinePercentPen(curPen.percent, mortalPct, curPen), flat: curPen.flat };
          base.ldrGain = (1 + pctPenGain) * (1 + giantSlayer) - 1;
          base.fullLdrGain = (1 + fullPctPenGain) * (1 + giantSlayer) - 1;
          base.mortalPenGain = curPen.hasCompleted ? split.total : penGain(resist, curPen, nextMortal);
          base.fullMortalPenGain = curPen.hasComponent && !curPen.hasCompleted
            ? penGain(resist, zeroPctPen, nextMortal)
            : base.mortalPenGain;
          base.gwMult = gwMult;
        }
        return base;
      };

      const armor = res?.armor ?? null;
      const mr = res?.mr ?? null;
      rows.push({
        id: enemy.id,
        name: enemy.name,
        armor,
        mr,
        bonusArmor: res?.bonusArmor ?? null,
        bonusMr: res?.bonusMr ?? null,
        maxHealth,
        bonusHealth,
        giantSlayer,
        dealt: { total: dealt, physical: phys, magic, true: trueDmg },
        mitigated,
        physical: evalSchool(armor, this.currentPen.physical, this.catalog.physicalPercent, this.catalog.physicalFlat, 'phys', true),
        magic: evalSchool(mr, this.currentPen.magic, this.catalog.magicPercent, this.catalog.magicFlat, 'magic', false)
      });
    }

    // Max Health divided by the share of your damage that gets through: how much
    // damage this enemy takes to kill, with your own mix and penetration.
    const raw = { physical: totalPhys, magic: totalMagic, true: totalTrue };
    for (const row of rows) {
      const bucket = this.targets.get(row.id);
      raw.physical += bucket?.physMitigated || 0;
      raw.magic += bucket?.magicMitigated || 0;
    }
    if (raw.physical + raw.magic + raw.true < 1000) {
      raw.magic = this.localStats.abilityPower > this.localStats.attackDamage * .9 ? 1 : 0;
      raw.physical = 1 - raw.magic;
      raw.true = 0;
    }
    const rawTotal = raw.physical + raw.magic + raw.true;
    for (const row of rows) {
      const through = (raw.physical * damageMultiplier(row.physical.effectiveResist ?? 0) +
        raw.magic * damageMultiplier(row.magic.effectiveResist ?? 0) + raw.true) / rawTotal;
      row.effectiveHealth = row.maxHealth && row.armor !== null && row.mr !== null ? row.maxHealth / through : null;
    }

    const hasResists = rows.some((row) => row.armor !== null || row.mr !== null);
    if (!hasResists && totalPhys + totalMagic + totalTrue <= 0) return null;

    if (Number.isFinite(gameTime)) for (const id of [...this.burns.keys()]) this.settleBurn(id, gameTime);
    const totalDealt = totalPhys + totalMagic + totalTrue;
    const schoolShares = totalDealt > 0
      ? { physical: totalPhys / totalDealt, magic: totalMagic / totalDealt, true: totalTrue / totalDealt }
      : { physical: 0, magic: 0, true: 0 };

    let primarySchool;
    if (totalDealt < 300) {
      primarySchool = this.localStats.abilityPower > this.localStats.attackDamage * 0.9 ? 'magic' : 'physical';
    } else if (schoolShares.true >= 0.55) {
      primarySchool = 'true';
    } else if (schoolShares.physical >= 0.65) {
      primarySchool = 'physical';
    } else if (schoolShares.magic >= 0.65) {
      primarySchool = 'magic';
    } else {
      primarySchool = 'hybrid';
    }

    const targetMix = {};
    const summarizeSchool = (school) => {
      const resistKey = school === 'physical' ? 'armor' : 'mr';
      const prefix = school === 'physical' ? 'phys' : 'magic';
      const seen = rows.filter((row) => row[resistKey] !== null);
      const dealt = school === 'physical' ? totalPhys : totalMagic;
      const mitigated = rows.reduce((sum, row) => sum + (this.targets.get(row.id)?.[`${prefix}Mitigated`] || 0), 0);
      const hitEnemies = seen.filter((row) => row.dealt[school] > 0).length;
      const weightedByHits = seen.length > 0 && (hitEnemies >= 3 || (dealt >= PEN_PCT_MIN_DAMAGE && hitEnemies >= 2));
      const prior = weightedByHits ? PEN_HIT_WEIGHT_PRIOR * (dealt / seen.length) : 1;
      const weights = seen.map((row) => (weightedByHits ? row.dealt[school] + prior : 1));
      const weightSum = weights.reduce((sum, w) => sum + w, 0);
      const avg = (getter) => (weightSum > 0 ? seen.reduce((sum, row, idx) => sum + getter(row) * weights[idx], 0) / weightSum : 0);
      const unweightedAvg = (getter) => (seen.length ? seen.reduce((sum, row) => sum + getter(row), 0) / seen.length : 0);
      const unweightedResist = unweightedAvg((row) => row[resistKey]);

      const summary = {
        dealt,
        hasResists: seen.length > 0,
        effectShare: dealt ? rows.reduce((sum, row) => sum + (this.targets.get(row.id)?.[`${school}Effects`] || 0), 0) / dealt : 0,
        mitigated,
        mitigatedShare: dealt + mitigated > 0 ? mitigated / (dealt + mitigated) : 0,
        avgResist: unweightedResist,
        weightedResist: avg((row) => row[resistKey]),
        currentBoost: avg((row) => row[school].currentBoost),
        currentPctBoost: avg((row) => row[school].currentPctBoost),
        currentFlatBoost: avg((row) => row[school].currentFlatBoost),
        currentBonusDmg: rows.reduce((sum, row) => sum + row[school].currentBonusDmg, 0),
        currentPctBonusDmg: rows.reduce((sum, row) => sum + row[school].currentPctBonusDmg, 0),
        currentFlatBonusDmg: rows.reduce((sum, row) => sum + row[school].currentFlatBonusDmg, 0),
        pctPenGain: avg((row) => row[school].pctPenGain),
        fullPctPenGain: avg((row) => row[school].fullPctPenGain),
        unweightedFullPctPenGain: unweightedAvg((row) => row[school].fullPctPenGain),
        pctPenExtraDmg: rows.reduce((sum, row) => sum + row[school].pctPenExtraDmg, 0),
        flatPenGain: avg((row) => row[school].flatPenGain),
        flatPenExtraDmg: rows.reduce((sum, row) => sum + row[school].flatPenExtraDmg, 0),
        weightedByHits
      };
      if (school === 'magic' && totalDealt) {
        const cur = this.currentPen.magic;
        summary.shoesPenGain = avg((row) => penGain(row.mr, cur, { percent: cur.percent, flat: cur.flat + (this.catalog.damageItems?.[3020] ?? DEFAULT_DAMAGE_ITEMS[3020]).magicFlat }));
        summary.lowHealthShare = this.lowHealthDamage / totalDealt;
        // Burns don't grow with AP, so weigh them against what the same spells
        // would deal today. Early fights still overstate them. The next five
        // minutes brought about half of that share plus 7% (37 mage games).
        const burns = this.burnDamage / (this.spellPower * (this.localStats.abilityPower + SPELL_BASE.magic) + this.otherDamage);
        summary.burnShare = burns > 0 ? .07 + .55 * burns : 0;
      }
      if (school === 'physical') {
        summary.attackShare = dealt ? rows.reduce((sum, row) => sum + (this.targets.get(row.id)?.attacks || 0), 0) / dealt : 0;
        summary.magicGiantSlayer = totalMagic ? rows.reduce((sum, row) => sum + row.giantSlayer * row.dealt.magic, 0) / totalMagic : 0;
        summary.avgGiantSlayer = avg((row) => row.giantSlayer);
        summary.ldrGain = avg((row) => row.physical.ldrGain);
        summary.fullLdrGain = avg((row) => row.physical.fullLdrGain);
        summary.unweightedFullLdrGain = unweightedAvg((row) => row.physical.fullLdrGain);
        summary.ldrScore = avg((row) => 1 + row.physical.fullLdrGain);
        summary.mortalScore = avg((row) => (1 + row.physical.fullMortalPenGain) * row.physical.gwMult);
        summary.mortalPenGain = avg((row) => row.physical.mortalPenGain);
      }
      // Apply the same target weights to the different sources of damage.
      // The prior for lightly hit enemies uses the overall attack/spell mix.
      const attacks = summary.attackShare || 0;
      const spells = Math.max(0, 1 - attacks - summary.effectShare);
      targetMix[school] = seen.map(row => {
        const bucket = this.targets.get(row.id);
        const attackDamage = weightedByHits && school === 'physical' ? bucket?.attacks || 0 : 0;
        const spellDamage = weightedByHits ? row.dealt[school] - attackDamage - (bucket?.[`${school}Effects`] || 0) : 0;
        return {
          row,
          weight: ((weightedByHits ? row.dealt[school] : 0) + prior) / weightSum,
          attacks: (attackDamage + prior * attacks) / weightSum,
          spells: (spellDamage + prior * spells) / weightSum
        };
      });
      return summary;
    };

    const schools = {
      physical: summarizeSchool('physical'),
      magic: summarizeSchool('magic')
    };
    // What each item's penetration is worth against the resistances of the next
    // minutes, for buying advice. The card itself shows today's values.
    const later = {};
    for (const school of ['physical', 'magic']) {
      const own = this.currentPen[school];
      const flat = (amount) => ({ percent: own.percent, flat: own.flat + amount });
      const percent = (amount) => ({ percent: combinePercentPen(own.percent, amount, own), flat: own.flat });
      const next = school === 'physical'
        ? { pctPenGain: percent(this.catalog.physicalPercent), ldrGain: percent(this.catalog.physicalPercent), mortalPenGain: percent(mortalPct),
            seryldaGain: percent(this.catalog.damageItems?.[6694]?.pen ?? DEFAULT_DAMAGE_ITEMS[6694].pen), flatPenGain: flat(this.catalog.physicalFlat), terminusPenGain: percent(TERMINUS_PEN) }
        : { pctPenGain: percent(this.catalog.magicPercent), flatPenGain: flat(this.catalog.magicFlat),
            shadowPenGain: flat(this.catalog.damageItems?.[4645]?.magicFlat ?? 15), terminusPenGain: percent(TERMINUS_PEN) };
      const keys = Object.keys(next);
      const average = { through: 0 };
      for (const key of keys) average[key] = 0;
      targetMix[school] = targetMix[school].map(({ row, weight, attacks, spells }) => {
        const resist = (school === 'physical' ? row.armor : row.mr) * LOOK_AHEAD[school];
        const stats = {};
        for (const key of keys) {
          stats[key] = penGain(resist, own, next[key]);
          if (key === 'ldrGain') stats[key] = (1 + stats[key]) * (1 + row.giantSlayer) - 1;
          average[key] += weight * stats[key];
        }
        average.through += weight * damageMultiplier(effectiveResist(resist, own.percent, own.flat));
        return { attacks, spells, stats };
      });
      later[school] = { ...schools[school], ...average };
    }

    const sum = (key) => rows.reduce((total, row) => total + (this.targets.get(row.id)?.[key] || 0), 0);
    const attackHits = sum('attackHits');
    if (attackHits) later.physical.perAttack = sum('attackPower') / attackHits * this.localStats.attackDamage;
    const swings = totalDealt ? sum('swings') / totalDealt : 0;

    const traits = this.catalog.itemTraits ?? {};
    // Share of your damage an owned item's effect deals, since you have it.
    const procShares = new Map();
    for (const [id, before] of this.dealtBefore) {
      if (this.dealt - before >= PEN_PCT_MIN_DAMAGE) procShares.set(id, (this.itemDamage.get(traits[id]?.name) || 0) / (this.dealt - before));
    }
    const buildSchools = ['physical', 'magic'].filter(school =>
      buildsDamage(school, { build: this.localStats, inventory: this.inventory, traits }));
    let defaultSchool;
    if (primarySchool === 'physical' || primarySchool === 'magic') {
      defaultSchool = primarySchool;
    } else if (primarySchool === 'hybrid' && buildSchools.length === 1) {
      defaultSchool = buildSchools[0];
    } else if (primarySchool === 'hybrid') {
      defaultSchool = schools.magic.pctPenGain * schoolShares.magic > schools.physical.pctPenGain * schoolShares.physical
        ? 'magic' : 'physical';
    } else {
      defaultSchool = totalMagic > totalPhys ? 'magic' : 'physical';
    }

    const benchmarks = {
      physical: {
        percent: this.catalog.physicalPercent,
        mortalPercent: mortalPct,
        flat: this.catalog.physicalFlat,
        giantSlayerMax: gsMax,
        giantSlayerMaxHp: gsMaxHp,
        percentLabel: this.catalog.physicalPercentLabel,
        flatLabel: this.catalog.physicalFlatLabel
      },
      magic: {
        percent: this.catalog.magicPercent,
        flat: this.catalog.magicFlat,
        percentLabel: this.catalog.magicPercentLabel,
        flatLabel: this.catalog.magicFlatLabel
      }
    };

    const currentPen = {
      physical: {
        ...this.currentPen.physical,
        hasMultipleSources: this.currentPen.physical.flat >= 1 && (this.currentPen.physical.percent > 0 || this.currentPen.physical.hasCompleted) ||
          this.currentPen.physical.percent > this.catalog.physicalPercent + 0.02
      },
      magic: {
        ...this.currentPen.magic,
        hasMultipleSources: this.currentPen.magic.flat >= 1 && (this.currentPen.magic.percent > 0 || this.currentPen.magic.hasCompleted) ||
          this.currentPen.magic.percent > this.catalog.magicPercent + 0.02
      }
    };

    const totals = {
      dealt: totalDealt,
      physical: totalPhys,
      magic: totalMagic,
      true: totalTrue,
      mitigated: totalMitigated,
      mitigatedShare: totalDealt + totalMitigated > 0 ? totalMitigated / (totalDealt + totalMitigated) : 0
    };

    const localBuild = {
      ...this.localStats,
      isCritBuilder: this.localCritBuilder
    };

    const ldrVsMortal = healingMap && schools.physical.mortalScore > 0
      ? {
          ldrScore: schools.physical.ldrScore,
          mortalScore: schools.physical.mortalScore,
          ldrEdge: schools.physical.ldrScore / schools.physical.mortalScore - 1,
          ldrBeatsMortal: schools.physical.ldrScore > schools.physical.mortalScore * LDR_OVER_MORTAL_MARGIN
        }
      : null;

    // Strip internal numeric object IDs from persisted snapshot rows.
    const enemyRows = rows.map(({ id: _id, ...rest }) => rest);
    const advice = penetrationAdvice({
      primarySchool,
      defaultSchool,
      schoolShares,
      totals,
      currentPen,
      benchmarks,
      schools,
      later,
      enemies: enemyRows,
      localBuild,
      inventory: this.inventory,
      targetMix,
      items: this.catalog.damageItems ?? DEFAULT_DAMAGE_ITEMS,
      traits,
      // Parts still free up a slot once they are combined.
      full: this.occupiedSlots === 6 && !this.inventory.some(id => traits[id]?.part),
      ldrVsMortal,
      procShares,
      swings,
      noBoots: this.noBoots,
      gameTime,
      antiHealRecommended,
      antiShieldRecommended,
      antiShieldForTeammate,
      role
    });

    return {
      primarySchool,
      defaultSchool,
      schoolShares,
      totals,
      currentPen,
      benchmarks,
      schools,
      localBuild,
      ...(ldrVsMortal && { ldrVsMortal }),
      enemies: enemyRows,
      advice
    };
  }
}

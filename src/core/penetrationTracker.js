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

const MAX_UNITS = 4096;
const MIN_HIT_DAMAGE = 0.005;

export const PEN_PCT_RECOMMENDED_GAIN = 0.20;
export const PEN_PRE_IE_LDR_GAIN = 0.28;
export const PEN_POST_IE_LDR_GAIN = 0.18;
export const PEN_LETHALITY_PCT_MIN_GAIN = 0.18;
export const PEN_LETHALITY_PCT_EDGE = 0.04;
export const PEN_FLAT_PCT_MARGIN = 0.05;
export const PEN_HYBRID_TOTAL_GAIN = 0.12;
export const PEN_PCT_MIN_DAMAGE = 2500;
export const PEN_FLAT_MIN_GAIN = 0.10;
export const PEN_FLAT_MIN_DAMAGE = 1500;
export const PEN_FLAT_MAX_ARMOR = 85;
export const PEN_FLAT_MAX_MR = 60;
export const PEN_MELEE_MAX_RANGE = 300;
export const PEN_HIT_WEIGHT_PRIOR = 0.35;
export const PEN_FRONTLINE_TANK_GAIN = 0.35;
export const GW_HEAL_REDUCTION = 0.40;
export const GW_COMBAT_UPTIME = 0.75;
export const LDR_OVER_MORTAL_MARGIN = 1.02;

export const DEFAULT_PEN_CATALOG = Object.freeze({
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
// Upgrading a component replaces the component's pen; innate kit % pen (when no
// component is owned) stacks multiplicatively.
export function combinePercentPen(currentPct, itemPct, { hasComponent = false, hasCompleted = false } = {}) {
  const cur = clamp01(currentPct);
  const item = clamp01(itemPct);
  if (hasCompleted) return cur;
  if (hasComponent || cur <= 0) return Math.max(cur, item);
  return clamp01(1 - (1 - cur) * (1 - item));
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
    const physMatch = /(\d{1,2})%\s*Armor Penetration/i.exec(text);
    if (physMatch) {
      const pct = Number(physMatch[1]) / 100;
      if (pct >= 0.25 && pct <= 0.60) {
        physCompleted.add(id);
        if (base === 3036 && id === 3036) physicalPercent = pct;
        if (base === 3033 && id === 3033) mortalPercent = pct;
      } else if (pct >= 0.08 && pct < 0.25) {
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
    const magicMatch = /(\d{1,2})%\s*Magic Penetration/i.exec(text);
    if (magicMatch) {
      const pct = Number(magicMatch[1]) / 100;
      if (pct >= 0.25 && pct <= 0.60) {
        magicCompleted.add(id);
        if (base === 3135 && id === 3135) magicPercent = pct;
      } else if (pct >= 0.08 && pct < 0.25) {
        magicComponents.add(id);
      }
    }
  }

  return {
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

export function penetrationAdvice({
  primarySchool,
  defaultSchool,
  schoolShares,
  totals,
  currentPen,
  benchmarks,
  schools,
  enemies,
  localBuild = null,
  ldrVsMortal = null,
  gameTime = null,
  antiHealRecommended = false,
  antiShieldRecommended = false,
  antiShieldForTeammate = false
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
  const hasInfinityEdge = !!localBuild?.hasInfinityEdge;
  const avgGiantSlayer = school === 'physical' ? (stats.avgGiantSlayer || 0) : 0;
  const ldrGain = school === 'physical' && Number.isFinite(stats.ldrGain) ? stats.ldrGain : stats.pctPenGain;
  const pctItemExamples = school === 'physical'
    ? (primarySchool === 'hybrid' ? 'LDR / Terminus' : 'LDR / Serylda’s')
    : (primarySchool === 'hybrid' ? 'Void Staff / Cryptbloom / Terminus' : 'Void Staff / Cryptbloom');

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
        ? `${cur.itemName} ${parts.join(' · ')}.`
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
      ? `${ownedLabel} ${parts.join(' · ')}.`
      : `${ownedLabel} equipped against ${Math.round(stats.weightedResist)} avg ${resistName}.`;
    return { tone: 'ok', kind: 'owned', school, title: 'Your penetration', text: detail };
  }

  const enoughDamage = stats.dealt >= PEN_PCT_MIN_DAMAGE || (Number.isFinite(gameTime) && gameTime >= 720 && stats.dealt >= 1000);
  // Opportunity-cost-aware % Pen threshold:
  // - When holding a % pen component (Last Whisper / Blighting Jewel), evaluate
  //   against the full completed item gain so we still guide finishing it.
  // - Crit builders without IE need combined LDR gain (35% pen × Giant Slayer)
  //   >= 28% to beat Infinity Edge; once IE is owned, >= 18% beats Zeal/AD items.
  // - Lethality builders trigger earlier (~18%) once % Pen beats another +18
  //   Lethality item by at least 4%.
  // - Mages and others use 20% (aligns with Void Staff vs Shadowflame / gold-adj Rabadon's).
  // - If an unhit frontline tank stacks massive resists (full gain >= 35%) and
  //   the unweighted team average clears the bar, don't let lane poke hide them.
  const fullPctGain = Number.isFinite(stats.fullPctPenGain) ? stats.fullPctPenGain : stats.pctPenGain;
  const fullLdrGain = school === 'physical' && Number.isFinite(stats.fullLdrGain) ? stats.fullLdrGain : ldrGain;
  const unweightedFullGain = isCritBuilder
    ? (Number.isFinite(stats.unweightedFullLdrGain) ? stats.unweightedFullLdrGain : fullLdrGain)
    : (Number.isFinite(stats.unweightedFullPctPenGain) ? stats.unweightedFullPctPenGain : fullPctGain);
  const topFullEnemyGain = enemies.reduce((best, enemy) => {
    const val = isCritBuilder
      ? (enemy.physical?.fullLdrGain ?? enemy.physical?.ldrGain ?? 0)
      : (enemy[school]?.fullPctPenGain ?? enemy[school]?.pctPenGain ?? 0);
    return val > best ? val : best;
  }, 0);

  let decisionGain = cur.hasComponent ? fullPctGain : stats.pctPenGain;
  let requiredGain = PEN_PCT_RECOMMENDED_GAIN;
  let pctThresholdMet;
  if (isCritBuilder) {
    decisionGain = cur.hasComponent ? fullLdrGain : ldrGain;
    requiredGain = hasInfinityEdge ? PEN_POST_IE_LDR_GAIN : PEN_PRE_IE_LDR_GAIN;
    pctThresholdMet = decisionGain >= requiredGain;
  } else if (school === 'physical' && cur.flat >= 10) {
    pctThresholdMet = decisionGain >= PEN_PCT_RECOMMENDED_GAIN ||
      (decisionGain >= PEN_LETHALITY_PCT_MIN_GAIN && decisionGain >= stats.flatPenGain + PEN_LETHALITY_PCT_EDGE);
  } else {
    pctThresholdMet = decisionGain >= PEN_PCT_RECOMMENDED_GAIN;
  }
  if (!pctThresholdMet && topFullEnemyGain >= PEN_FRONTLINE_TANK_GAIN && unweightedFullGain >= requiredGain) {
    pctThresholdMet = true;
  }
  const effectivePctGain = Math.max(decisionGain, topFullEnemyGain >= PEN_FRONTLINE_TANK_GAIN ? unweightedFullGain : 0);
  if (primarySchool === 'hybrid' && effectivePctGain * share < PEN_HYBRID_TOTAL_GAIN) {
    pctThresholdMet = false;
  }

  // 2) % Pen recommended (or finish pen component)
  if (enoughDamage && pctThresholdMet) {
    const finishing = !!cur.hasComponent;
    const enemyGain = (enemy) => (isCritBuilder && Number.isFinite(enemy.physical?.ldrGain)
      ? enemy.physical.ldrGain : enemy[school].pctPenGain);
    const topTarget = [...enemies]
      .filter((enemy) => enemyGain(enemy) > 0 && (school === 'physical' ? enemy.armor : enemy.mr) !== null)
      .sort((a, b) => enemyGain(b) - enemyGain(a))[0];
    const topRes = topTarget ? Math.round(school === 'physical' ? topTarget.armor : topTarget.mr) : null;
    const topGs = isCritBuilder && topTarget?.giantSlayer >= 0.02
      ? `, +${formatPct(topTarget.giantSlayer)} Giant Slayer` : '';
    const topClause = topTarget && topRes != null
      ? `up to +${formatPct(enemyGain(topTarget))}${finishing ? ' more' : ''} vs ${topTarget.name}, ${topRes} ${resistName}${topGs}` : '';
    const hybridClause = primarySchool === 'hybrid'
      ? `~+${formatPct(effectivePctGain * share)} total across your ${formatPct(share)} ${schoolName} split` : '';
    const detailNote = [hybridClause, topClause].filter(Boolean).join('; ');
    const paren = detailNote ? ` (${detailNote})` : '';
    const topParen = topClause ? ` (${topClause})` : '';

    if (school === 'physical' && antiHealRecommended) {
      // Giant Slayer only tips the scale toward LDR for crit builds.
      if (isCritBuilder && ldrVsMortal?.ldrBeatsMortal && avgGiantSlayer >= 0.02) {
        return {
          tone: 'warn',
          kind: 'ldr-over-mortal',
          school,
          title: finishing ? 'Finish LDR (let ally buy anti-heal)' : 'LDR recommended (let ally buy anti-heal)',
          text: finishing
            ? `Finishing LDR adds +${formatPct(ldrGain)} more physical dmg (+${formatPct(fullLdrGain)} total with ${bench.percentLabel} + ${formatPct(avgGiantSlayer)} Giant Slayer), beating Mortal Reminder by ~${formatPct(ldrVsMortal.ldrEdge)} — ask an ally for an 800g Wounds item${topParen}.`
            : `LDR adds +${formatPct(ldrGain)} physical dmg (${bench.percentLabel} + ${formatPct(avgGiantSlayer)} Giant Slayer), beating Mortal Reminder by ~${formatPct(ldrVsMortal.ldrEdge)} even with enemy healing — ask an ally for an 800g Wounds item${topParen}.`
        };
      }
      // Mortal Reminder has its own Armor Pen and no Giant Slayer, so its numbers
      // are worked out separately from LDR's.
      const mortalNote = isCritBuilder && avgGiantSlayer >= 0.02
        ? ` (beats LDR’s +${formatPct(avgGiantSlayer)} Giant Slayer vs their healing)` : '';
      const mortalLabel = `${formatPct(bench.mortalPercent)} Armor Pen`;
      const mortalGain = Number.isFinite(stats.mortalPenGain) ? stats.mortalPenGain : stats.pctPenGain;
      const mortalTop = [...enemies]
        .filter((enemy) => enemy.physical?.mortalPenGain > 0 && enemy.armor !== null)
        .sort((a, b) => b.physical.mortalPenGain - a.physical.mortalPenGain)[0];
      const mortalTopClause = mortalTop
        ? `up to +${formatPct(mortalTop.physical.mortalPenGain)}${finishing ? ' more' : ''} vs ${mortalTop.name}, ${Math.round(mortalTop.armor)} ${resistName}` : '';
      const mortalHybrid = primarySchool === 'hybrid'
        ? `~+${formatPct(mortalGain * share)} total across your ${formatPct(share)} ${schoolName} split` : '';
      const mortalParen = mortalTopClause ? ` (${mortalTopClause})` : '';
      const mortalHybridParen = mortalHybrid ? ` (${mortalHybrid})` : '';
      return {
        tone: 'warn',
        kind: 'mortal-reminder',
        school,
        title: finishing ? 'Finish Mortal Reminder (pen + anti-heal)' : 'Armor pen + anti-heal (Mortal Reminder)',
        text: finishing
          ? `Finishing Mortal Reminder upgrades your pen and cuts heavy enemy healing${mortalNote}${mortalParen}.`
          : `Mortal Reminder’s ${mortalLabel} adds +${formatPct(mortalGain)} physical dmg${mortalHybridParen} and enemies have heavy healing — it covers both${mortalNote}${mortalParen}.`
      };
    }

    if (isCritBuilder && (avgGiantSlayer >= 0.02 || finishing)) {
      const gsPart = avgGiantSlayer >= 0.02 ? ` + ${formatPct(avgGiantSlayer)} Giant Slayer` : '';
      return {
        tone: 'warn',
        kind: 'percent-pen',
        school,
        title: finishing ? 'Finish % Armor Pen (LDR)' : '% Armor Pen recommended (LDR)',
        text: finishing
          ? `Finishing LDR adds +${formatPct(ldrGain)} more physical dmg (+${formatPct(fullLdrGain)} total with ${bench.percentLabel}${gsPart})${paren}.`
          : `LDR adds +${formatPct(ldrGain)} physical dmg (${bench.percentLabel}${gsPart})${paren}.`
      };
    }

    return {
      tone: 'warn',
      kind: 'percent-pen',
      school,
      title: finishing
        ? (school === 'physical' ? 'Finish % Armor Pen' : 'Finish % Magic Pen')
        : (school === 'physical' ? '% Armor Pen recommended' : '% Magic Pen recommended'),
      text: finishing
        ? `Finishing ${bench.percentLabel} (${pctItemExamples}) adds +${formatPct(stats.pctPenGain)} more ${schoolName} dmg (+${formatPct(fullPctGain)} total)${paren}.`
        : `${bench.percentLabel} (${pctItemExamples}) adds +${formatPct(stats.pctPenGain)} ${schoolName} dmg${paren}.`
    };
  }

  // 3) Low resists -> Flat Pen / Lethality effective (when % Pen doesn't already clearly beat it)
  const maxFlatResist = school === 'physical' ? PEN_FLAT_MAX_ARMOR : PEN_FLAT_MAX_MR;
  const flatCompetitive = stats.pctPenGain <= stats.flatPenGain + PEN_FLAT_PCT_MARGIN;
  if (stats.dealt >= PEN_FLAT_MIN_DAMAGE && stats.weightedResist > 0 &&
      stats.weightedResist <= maxFlatResist && stats.flatPenGain >= PEN_FLAT_MIN_GAIN && flatCompetitive) {
    if (school === 'physical' && antiShieldRecommended && !antiShieldForTeammate && !isCritBuilder) {
      return {
        tone: 'info',
        kind: 'serpents-fang',
        school,
        title: 'Lethality + anti-shield (Serpent’s Fang)',
        text: `Enemies average ${Math.round(stats.weightedResist)} Armor and rely on shields — Serpent’s Fang gives Lethality (+${formatPct(stats.flatPenGain)} for ${bench.flatLabel}) and cuts shields.`
      };
    }
    return {
      tone: 'info',
      kind: 'flat-pen',
      school,
      title: school === 'physical' ? 'Lethality effective · % Pen not urgent' : 'Flat Magic Pen effective · % Pen not urgent',
      text: `Enemies average ${Math.round(stats.weightedResist)} ${resistName} — ${bench.flatLabel} adds +${formatPct(stats.flatPenGain)} ${schoolName} dmg (vs +${formatPct(stats.pctPenGain)} for ${bench.percentLabel}).`
    };
  }

  // 4) Non-completed flat pen already giving meaningful boost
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
      critChance: 0, hasInfinityEdge: false
    };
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

  resist({ id, armor, mr, bonusArmor, bonusMr, maxHealth, bonusHealth }) {
    if (!id) return;
    let entry = this.resists.get(id);
    if (!entry) {
      if (this.resists.size >= MAX_UNITS) return;
      this.resists.set(id, entry = { armor: null, mr: null, bonusArmor: null, bonusMr: null, maxHealth: null, bonusHealth: null });
    }
    if (Number.isFinite(armor)) entry.armor = armor;
    if (Number.isFinite(mr)) entry.mr = mr;
    if (Number.isFinite(bonusArmor)) entry.bonusArmor = bonusArmor;
    if (Number.isFinite(bonusMr)) entry.bonusMr = bonusMr;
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
      if (Number.isFinite(stats.attackRange) && stats.attackRange > 0) this.localStats.attackRange = stats.attackRange;
      if (Number.isFinite(stats.critChance) && stats.critChance >= 0) {
        this.localStats.critChance = stats.critChance > 1 ? clamp01(stats.critChance / 100) : clamp01(stats.critChance);
      }
      this.currentPen.physical.percent = normalizeLivePercentPen(stats.armorPenetrationPercent);
      this.currentPen.physical.flat = Math.max(0, (Number(stats.physicalLethality) || 0) + (Number(stats.armorPenetrationFlat) || 0));
      this.currentPen.magic.percent = normalizeLivePercentPen(stats.magicPenetrationPercent);
      this.currentPen.magic.flat = Math.max(0, (Number(stats.magicPenetrationFlat) || 0) + (Number(stats.magicLethality) || 0));
    }
    const players = Array.isArray(data?.allPlayers) ? data.allPlayers : [];
    const me = players.find((player) =>
      (active?.riotId && player.riotId === active.riotId) ||
      (active?.summonerName && player.summonerName === active.summonerName));
    if (me && Array.isArray(me.items)) {
      const physCompleted = me.items.find((entry) => matchesItemSet(entry?.itemID, this.physCompletedSet));
      const physComponent = me.items.find((entry) => matchesItemSet(entry?.itemID, this.physComponentSet));
      const magicCompleted = me.items.find((entry) => matchesItemSet(entry?.itemID, this.magicCompletedSet));
      const magicComponent = me.items.find((entry) => matchesItemSet(entry?.itemID, this.magicComponentSet));
      this.currentPen.physical.hasCompleted = !!physCompleted;
      this.currentPen.physical.hasComponent = !!physComponent && !physCompleted;
      this.currentPen.physical.hasGiantSlayer = !!physCompleted &&
        baseItemId(physCompleted.itemID) === 3036 &&
        (this.catalog.giantSlayerMax ?? DEFAULT_PEN_CATALOG.giantSlayerMax) > 0;
      this.currentPen.physical.itemName = physCompleted?.displayName || null;
      this.currentPen.magic.hasCompleted = !!magicCompleted;
      this.currentPen.magic.hasComponent = !!magicComponent && !magicCompleted;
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

  get localHasInfinityEdge() {
    return this.localStats.hasInfinityEdge;
  }

  resetHits() {
    this.targets.clear();
    this.hits = 0;
  }

  targetBucket(id) {
    let bucket = this.targets.get(id);
    if (!bucket) {
      if (this.targets.size >= MAX_UNITS) return null;
      this.targets.set(id, bucket = {
        physical: 0, magic: 0, true: 0, mitigated: 0,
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
  recordHit({ targetId, schools, extraAmount = 0 }) {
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

    const mitigated = Number.isFinite(extraAmount) && extraAmount > 0 ? extraAmount : 0;
    bucket.mitigated += mitigated;
    const nonTrue = physical + magic;
    if (mitigated > 0 && nonTrue > 0) {
      bucket.physMitigated += mitigated * (physical / nonTrue);
      bucket.magicMitigated += mitigated * (magic / nonTrue);
    }

    const res = this.resists.get(targetId);
    if (physical > 0) {
      // Fall back to inferring effective resist from extraAmount if Bank 2
      // hasn't seen this unit yet.
      const armor = res?.armor ?? (magic === 0 && mitigated > 0 ? (mitigated / physical) * 100 : null);
      if (armor !== null) this.accrueCounterfactual(bucket, 'phys', physical, armor, this.currentPen.physical, this.catalog.physicalPercent, this.catalog.physicalFlat);
    }
    if (magic > 0) {
      const mr = res?.mr ?? (physical === 0 && mitigated > 0 ? (mitigated / magic) * 100 : null);
      if (mr !== null) this.accrueCounterfactual(bucket, 'magic', magic, mr, this.currentPen.magic, this.catalog.magicPercent, this.catalog.magicFlat);
    }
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
    enemyHealing = null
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
        const zeroPctPen = { percent: 0, flat: curPen.flat };
        const fullPctPenGain = curPen.hasComponent && !curPen.hasCompleted
          ? penGain(resist, zeroPctPen, { percent: benchPct, flat: curPen.flat })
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
            ? penGain(resist, zeroPctPen, { percent: mortalPct, flat: curPen.flat })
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

    const hasResists = rows.some((row) => row.armor !== null || row.mr !== null);
    if (!hasResists && totalPhys + totalMagic + totalTrue <= 0) return null;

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
      if (school === 'physical') {
        summary.avgGiantSlayer = avg((row) => row.giantSlayer);
        summary.ldrGain = avg((row) => row.physical.ldrGain);
        summary.fullLdrGain = avg((row) => row.physical.fullLdrGain);
        summary.unweightedFullLdrGain = unweightedAvg((row) => row.physical.fullLdrGain);
        summary.ldrScore = avg((row) => 1 + row.physical.fullLdrGain);
        summary.mortalScore = avg((row) => (1 + row.physical.fullMortalPenGain) * row.physical.gwMult);
        summary.mortalPenGain = avg((row) => row.physical.mortalPenGain);
      }
      return summary;
    };

    const schools = {
      physical: summarizeSchool('physical'),
      magic: summarizeSchool('magic')
    };

    let defaultSchool;
    if (primarySchool === 'physical' || primarySchool === 'magic') {
      defaultSchool = primarySchool;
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
      critChance: this.localStats.critChance,
      hasInfinityEdge: this.localStats.hasInfinityEdge,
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
      enemies: enemyRows,
      localBuild,
      ldrVsMortal,
      gameTime,
      antiHealRecommended,
      antiShieldRecommended,
      antiShieldForTeammate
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

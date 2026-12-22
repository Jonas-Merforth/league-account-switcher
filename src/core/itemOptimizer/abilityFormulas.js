// How an ability's damage grows with the player's stats, from the game's own
// champion files (CommunityDragon mirrors them).
//
// The client's champion file says which formula each description shows as
// physical, magic or true damage. The game's file holds that formula. Both
// are turned into small trees that can be saved as JSON:
//   12.5                        a plain number
//   ['rank', [0, 80, 120, …]]   a value per ability rank
//   ['level', [1, 2, …]]        a value per champion level
//   ['stat', 'ap', node]        a share of a stat
//   ['+', …nodes]  ['*', …nodes]  ['clamp', node, low, high]

const MAX_LEVEL = 30;
const MAX_DEPTH = 12;
const SLOTS = ['Q', 'W', 'E', 'R'];
const SCHOOL_TAGS = { physicaldamage: 'physical', magicdamage: 'magic', truedamage: 'true' };
// The game numbers its stats and says which part of one a formula reads.
const STAT_NAMES = {
  0: ['ap', 'ap', 'ap'],
  1: ['armor', 'baseArmor', 'bonusArmor'],
  2: ['ad', 'baseAd', 'bonusAd'],
  6: ['mr', 'baseMr', 'bonusMr'],
  8: ['crit', 'crit', 'crit'],
  9: ['critDamage', 'critDamage', 'critDamage'],
  12: ['hp', 'baseHp', 'bonusHp']
};
// A share of current or missing Health works on about half of max Health.
const PARTIAL_HEALTH = 0.5;

const finite = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const round = (value) => Math.round(value * 1e5) / 1e5;
const lower = (value) => String(value ?? '').toLowerCase();
const plus = (nodes) => {
  const kept = nodes.filter((node) => node !== 0);
  return kept.length === 0 ? 0 : kept.length === 1 ? kept[0] : ['+', ...kept];
};
const times = (nodes) => {
  if (nodes.some((node) => node === 0)) return 0;
  const kept = nodes.filter((node) => node !== 1);
  return kept.length === 0 ? 1 : kept.length === 1 ? kept[0] : ['*', ...kept];
};

// A spell's named numbers, by rank. Rank 0 is "not learned yet".
function dataValues(spell) {
  const values = new Map();
  for (const entry of spell.DataValues || spell.mDataValues || []) {
    const name = entry?.mName ?? entry?.name;
    const list = entry?.mValues ?? entry?.values;
    if (!name) continue;
    const ranks = Array.isArray(list) ? list.map((value) => round(finite(value))) : [];
    values.set(lower(name), ranks.length ? (ranks.every((value) => value === ranks[0]) ? ranks[0] : ['rank', ranks]) : 0);
  }
  return values;
}

function statNode(part, amount) {
  const name = STAT_NAMES[part.mStat ?? 0]?.[part.mStatFormula ?? 0];
  // Stats that no item advice moves (movement speed, attack speed) are left out.
  return name && amount !== 0 ? ['stat', name, amount] : 0;
}

const perLevel = (valueAt) => ['level', Array.from({ length: MAX_LEVEL }, (_, index) => round(finite(valueAt(index + 1))))];

function breakpoints(part) {
  const steps = (part.mBreakpoints || []).filter((step) => Number.isFinite(step?.mLevel));
  return perLevel((level) => {
    let value = finite(part.mLevel1Value);
    let slope = finite(part.mInitialBonusPerLevel);
    for (let at = 2; at <= level; at++) {
      for (const step of steps) {
        if (step.mLevel !== at) continue;
        value += finite(step.mAdditionalBonusAtThisLevel);
        if (Number.isFinite(step.mBonusPerLevelAtAndAfter)) slope = step.mBonusPerLevelAtAndAfter;
      }
      value += slope;
    }
    return value;
  });
}

// League's growth curve: slower at first, all of it at level 18.
const growth = (level) => (level - 1) * (0.7025 + 0.0175 * (level - 1)) / 17;

class Reader {
  constructor(spell) {
    this.values = dataValues(spell);
    this.effects = spell.mEffectAmount || [];
    this.calculations = new Map(Object.entries(spell.mSpellCalculations || {}).map(([name, calculation]) => [lower(name), calculation]));
  }
  named(name) { return this.values.get(lower(name)) ?? 0; }
  // A name in a description is a formula or one of the spell's numbers.
  lookup(name) {
    const key = lower(name);
    if (this.calculations.has(key)) return this.calculation(this.calculations.get(key));
    if (this.values.has(key)) return this.values.get(key);
    const effect = /^effect(\d+)amount$/.exec(key);
    return effect ? this.effect(Number(effect[1])) : null;
  }
  effect(index) {
    const list = this.effects[index - 1]?.value;
    return Array.isArray(list) && list.length ? ['rank', list.map((value) => round(finite(value)))] : 0;
  }
  calculation(entry, depth = 0) {
    if (!entry || depth > MAX_DEPTH) return 0;
    const factor = entry.mMultiplier ? this.part(entry.mMultiplier, depth + 1) : 1;
    const inner = (name) => this.calculation(this.calculations.get(lower(name)), depth + 1);
    switch (entry.__type) {
      case 'GameCalculationModified': return times([inner(entry.mModifiedGameCalculation), factor]);
      case 'GameCalculationConditional': return inner(entry.mDefaultGameCalculation ?? entry.mConditionalGameCalculation);
      default: return times([plus((entry.mFormulaParts || []).map((part) => this.part(part, depth + 1))), factor]);
    }
  }
  part(part, depth) {
    if (!part || depth > MAX_DEPTH) return 0;
    const inner = (list) => (list || []).map((entry) => this.part(entry, depth + 1));
    switch (part.__type) {
      case 'NumberCalculationPart': return round(finite(part.mNumber));
      case 'NamedDataValueCalculationPart': return this.named(part.mDataValue);
      case 'EffectValueCalculationPart': return this.effect(part.mEffectIndex);
      case 'StatByCoefficientCalculationPart': return statNode(part, round(finite(part.mCoefficient)));
      case 'StatByNamedDataValueCalculationPart': return statNode(part, this.named(part.mDataValue));
      case 'StatBySubPartCalculationPart': return statNode(part, this.part(part.mSubpart, depth + 1));
      case 'SumOfSubPartsCalculationPart': return plus(inner(part.mSubparts));
      case 'ProductOfSubPartsCalculationPart': return times([this.part(part.mPart1, depth + 1), this.part(part.mPart2, depth + 1)]);
      case 'ClampSubPartsCalculationPart': return ['clamp', plus(inner(part.mSubparts)), part.mFloor ?? null, part.mCeiling ?? null];
      case 'CooldownMultiplierCalculationPart': return 1;
      case 'ByCharLevelBreakpointsCalculationPart': return breakpoints(part);
      case 'ByCharLevelInterpolationCalculationPart': {
        const start = finite(part.mStartValue);
        const end = finite(part.mEndValue);
        return perLevel((level) => start + (end - start) * (part.mScaleByStatProgressionMultiplier ? growth(Math.min(18, level)) : Math.min(17, level - 1) / 17));
      }
      case 'ByCharLevelFormulaCalculationPart': return perLevel((level) => part.values?.[level] ?? part.values?.at(-1));
      default:
        // Another formula of the same spell.
        if (part.mSpellCalculationKey) return this.calculation(this.calculations.get(lower(part.mSpellCalculationKey)), depth + 1);
        // Stacks and the like, which the app cannot see.
        return 0;
    }
  }
}

function usesStats(node) {
  return Array.isArray(node) && (node[0] === 'stat' || node.slice(1).some(usesStats));
}

// What a share in a description is a share of: the target's Health, or
// something else that is no damage of its own.
function shareOf(text) {
  if (!/health/i.test(text)) return null;
  return /current|missing/i.test(text) ? PARTIAL_HEALTH : 1;
}

// `client` is the League client's champion file, `game` the game's own.
// Returns { Q: [{ school, node, health? }], … }; a slot whose damage cannot be
// read is left out. `health` marks a share of the target's max Health.
export function abilityFormulas(client, game) {
  const spells = new Map();
  let record = null;
  for (const [path, entry] of Object.entries(game || {})) {
    if (entry?.__type === 'CharacterRecord') record ??= entry;
    if (!entry?.mSpell) continue;
    const reader = new Reader(entry.mSpell);
    spells.set(lower(path.split('/').pop()), reader);
    if (entry.mScriptName && !spells.has(lower(entry.mScriptName))) spells.set(lower(entry.mScriptName), reader);
  }
  const readerFor = (path) => spells.get(lower(String(path ?? '').split('/').pop()));
  const slots = {};
  for (const [index, slot] of SLOTS.entries()) {
    const own = readerFor(record?.spellNames?.[index]);
    const description = String(client?.spells?.find((spell) => lower(spell?.spellKey) === lower(slot))?.dynamicDescription || '');
    const found = [];
    const seen = new Set();
    for (const match of description.matchAll(/<(magicdamage|physicaldamage|truedamage)>(.*?)<\/\1>([^<]{0,60})/gi)) {
      const school = SCHOOL_TAGS[lower(match[1])];
      for (const reference of match[2].matchAll(/@([^@]+)@/g)) {
        const [, spellName, name, scale] = /^(?:spell\.([^:]+):)?([\w.]+?)(?:\*(-?[\d.]+))?$/i.exec(reference[1].trim()) || [];
        if (!name || seen.has(`${school}|${lower(name)}`)) continue;
        const reader = spellName ? spells.get(lower(spellName)) : own;
        const node = reader?.lookup(name);
        if (!node) continue;
        const shown = reader.calculations.get(lower(name))?.mDisplayAsPercent || Number(scale) === 100 || /%|percent/i.test(name);
        const health = shown ? shareOf(match[2] + match[3]) : null;
        if (shown && !health) continue;
        seen.add(`${school}|${lower(name)}`);
        found.push({ school, node, ...(health && { health }) });
      }
    }
    if (found.length) slots[slot] = found;
  }
  const passive = readerFor(record?.mCharacterPassiveSpell);
  if (passive) {
    // The client does not say which formula a passive's text shows.
    const found = [...passive.calculations].filter(([name, entry]) => /damage|dmg/.test(name) && !entry.mDisplayAsPercent)
      .map(([, entry]) => ({ school: null, node: passive.calculation(entry) })).filter(({ node }) => usesStats(node));
    if (found.length) slots.P = found;
  }
  return slots;
}

// `rank` may lie between two ranks when it is a guess.
export function evaluateFormula(node, { rank, level, stats }) {
  if (typeof node === 'number') return node;
  if (!Array.isArray(node)) return 0;
  const state = { rank, level, stats };
  const [kind, ...rest] = node;
  switch (kind) {
    case 'rank': {
      const at = Math.min(rest[0].length - 1, Math.max(0, rank));
      const below = Math.floor(at);
      const from = rest[0][below];
      return from + (at - below) * ((rest[0][below + 1] ?? from) - from);
    }
    case 'level': return rest[0][Math.min(rest[0].length, Math.max(1, Math.round(level))) - 1];
    case 'stat': return finite(stats[rest[0]]) * evaluateFormula(rest[1], state);
    case '+': return rest.reduce((sum, entry) => sum + evaluateFormula(entry, state), 0);
    case '*': return rest.reduce((product, entry) => product * evaluateFormula(entry, state), 1);
    case 'clamp': return Math.min(rest[2] ?? Infinity, Math.max(rest[1] ?? -Infinity, evaluateFormula(rest[0], state)));
    default: return 0;
  }
}

// Ranks at a level when League does not say: the ultimate at 6, 11 and 16,
// the rest spread evenly over the other three.
export function guessedRanks(level) {
  const ultimate = level >= 16 ? 3 : level >= 11 ? 2 : level >= 6 ? 1 : 0;
  const basic = Math.min(5, Math.max(1, (level - ultimate) / 3));
  return { Q: basic, W: basic, E: basic, R: Math.max(1, ultimate), P: 1 };
}

// One slot's damage of a type, as the sum of everything its text names.
// Null when the files do not say.
export function slotDamage(formulas, slot, school, state, targetHealth) {
  const all = formulas?.[slot];
  if (!all?.length) return null;
  const matching = all.filter((entry) => entry.school === school);
  const total = (matching.length ? matching : all).reduce((sum, { node, health }) =>
    sum + Math.max(0, evaluateFormula(node, state)) * (health ? health * targetHealth : 1), 0);
  return total > 0 ? total : null;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { AbilityData } from './abilityData.js';
import { abilityFormulas, evaluateFormula, guessedRanks, slotDamage } from './abilityFormulas.js';
import { summarizeCombat } from './combatEvents.js';
import { contextAfter, evaluateItem } from './engine.js';
import { abilityRanks, buildContext } from './gameContext.js';

const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

const value = (name, ...values) => ({ mName: name, mValues: values });
const named = (name) => ({ mDataValue: name, __type: 'NamedDataValueCalculationPart' });
const spell = (name, mSpell) => [`Characters/Test/Spells/${name}Ability/${name}`, { mScriptName: name, mSpell }];
// A made-up champion with the formula parts that occur in the real files.
const game = Object.fromEntries([
  ['Characters/Test/CharacterRecords/Root', { __type: 'CharacterRecord', spellNames: ['TestQAbility/TestQ', 'TestWAbility/TestW', 'TestEAbility/TestE', 'TestRAbility/TestR'],
    mCharacterPassiveSpell: 'Characters/Test/Spells/TestPAbility/TestP' }],
  spell('TestQ', { DataValues: [value('BaseDamage', 0, 80, 120, 160, 200, 240), value('APRatio', 0.5, 0.5, 0.5, 0.5, 0.5, 0.5)], mSpellCalculations: {
    TotalDamage: { __type: 'GameCalculation', mFormulaParts: [named('BaseDamage'), { mDataValue: 'APRatio', __type: 'StatByNamedDataValueCalculationPart' }] },
    MaxDamage: { __type: 'GameCalculationModified', mModifiedGameCalculation: 'TotalDamage', mMultiplier: { mNumber: 2, __type: 'NumberCalculationPart' } } } }),
  spell('TestW', { DataValues: [value('Share', 0, 0.04, 0.05, 0.06, 0.07, 0.08)], mSpellCalculations: {
    HealthDamage: { __type: 'GameCalculation', mDisplayAsPercent: true, mFormulaParts: [named('Share')] },
    AdShare: { __type: 'GameCalculation', mDisplayAsPercent: true, mFormulaParts: [{ mNumber: 1.2, __type: 'NumberCalculationPart' }] } } }),
  spell('TestE', { mSpellCalculations: { Slash: { __type: 'GameCalculation', mFormulaParts: [
    { mStat: 2, mStatFormula: 2, mCoefficient: 1, __type: 'StatByCoefficientCalculationPart' },
    { mStat: 12, mStatFormula: 2, mCoefficient: 0.05, __type: 'StatByCoefficientCalculationPart' },
    { mStat: 7, mCoefficient: 3, __type: 'StatByCoefficientCalculationPart' },
    { mBuffName: 'Stacks', mCoefficient: 1, __type: 'BuffCounterByCoefficientCalculationPart' },
    { mLevel1Value: 10, mBreakpoints: [{ mLevel: 6, mAdditionalBonusAtThisLevel: 20 }, { mLevel: 11, mBonusPerLevelAtAndAfter: 5 }], __type: 'ByCharLevelBreakpointsCalculationPart' }] } } }),
  spell('TestR', {}),
  spell('TestP', { mSpellCalculations: { PassiveDamage: { __type: 'GameCalculation', mFormulaParts: [
    { mStartValue: 10, mEndValue: 180, __type: 'ByCharLevelInterpolationCalculationPart' }, { mCoefficient: 0.2, __type: 'StatByCoefficientCalculationPart' }] } } })
]);
const client = { spells: [
  { spellKey: 'q', dynamicDescription: 'Deals <magicDamage>@TotalDamage@ magic damage</magicDamage>, up to <magicDamage>@MaxDamage@</magicDamage>.' },
  { spellKey: 'w', dynamicDescription: 'Deals <magicDamage>@HealthDamage@ of max Health</magicDamage> and hits for <physicalDamage>@AdShare@ Attack Damage</physicalDamage>.' },
  { spellKey: 'e', dynamicDescription: 'Deals <physicalDamage>@Spell.TestE:Slash@ physical damage</physicalDamage>.' },
  { spellKey: 'r', dynamicDescription: 'Runs fast.' }
] };
const formulas = abilityFormulas(client, game);
const body = (stats) => ({ ap: 0, bonusAd: 0, bonusHp: 0, ...stats });

test('ability formulas are read from the game files', () => {
  assert.deepEqual(Object.keys(formulas), ['Q', 'W', 'E', 'P']);
  const at = (slot, school, rank, level, stats, health = 3000) => slotDamage(formulas, slot, school, { rank, level, stats: body(stats) }, health);
  // The hit and its doubled maximum: 3 × (120 + half the Ability Power).
  near(at('Q', 'magic', 2, 9, { ap: 200 }), 3 * 220);
  // Half way between two ranks when the rank is a guess.
  near(at('Q', 'magic', 2.5, 9, {}), 3 * 140);
  // A share of the target's Health. A share of something else is no damage.
  assert.equal(formulas.W.length, 1);
  near(at('W', 'magic', 3, 9, {}, 2000), 0.06 * 2000);
  // Attack Damage, Health and level count; movement speed and stacks do not.
  near(at('E', 'physical', 1, 5, { bonusAd: 50, bonusHp: 1000 }), 50 + 50 + 10);
  near(at('E', 'physical', 1, 12, {}), 10 + 20 + 2 * 5);
  // A passive has no named damage type, so it answers for any.
  near(at('P', 'magic', 1, 18, { ap: 100 }), 180 + 20);
  assert.equal(at('R', 'magic', 1, 18, {}), null);
});

test('odd or missing champion files give no formulas instead of an error', () => {
  assert.deepEqual(abilityFormulas(null, null), {});
  assert.deepEqual(abilityFormulas(client, {}), {});
  assert.deepEqual(abilityFormulas({ spells: [{ spellKey: 'q', dynamicDescription: '<magicDamage>@Gone@</magicDamage>' }] }, game).Q, undefined);
  assert.equal(evaluateFormula(['unknown', 1], { rank: 1, level: 1, stats: {} }), 0);
  // A formula that refers to itself ends.
  const loop = { ...game, 'Characters/Test/Spells/TestRAbility/TestR': { mScriptName: 'TestR', mSpell: { mSpellCalculations: {
    Again: { __type: 'GameCalculationModified', mModifiedGameCalculation: 'Again', mMultiplier: { mNumber: 2, __type: 'NumberCalculationPart' } } } } } };
  assert.equal(abilityFormulas({ spells: [{ spellKey: 'r', dynamicDescription: '<magicDamage>@Again@</magicDamage>' }] }, loop).R, undefined);
});

test('League says the ability ranks, and without them the level does', () => {
  assert.deepEqual(guessedRanks(1), { Q: 1, W: 1, E: 1, R: 1, P: 1 });
  assert.equal(guessedRanks(18).Q, 5);
  assert.equal(guessedRanks(11).R, 2);
  const ranks = abilityRanks({ Q: { abilityLevel: 5 }, W: { abilityLevel: 0 }, Passive: {} }, 9);
  assert.equal(ranks.Q, 5);
  assert.equal(ranks.W, 1);
  near(ranks.E, 8 / 3);
});

const split = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage });
const wand = { id: 1, name: 'Wand', cost: 3000, stats: { ap: 100 }, effects: [], groups: [], complete: true };
const belt = { id: 2, name: 'Belt', cost: 3000, stats: { hp: 1000 }, effects: [], groups: [], complete: true };
function context(extra) {
  const outgoing = [{ name: 'Garen', attack: split(), ability: split(0, 4000), other: split(), attackHits: 0, abilityHits: 20, burnSeconds: 0,
    armor: 0, mr: 0, maxHealth: 3000, bonusHealth: 0 }];
  return { items: { 1: { cost: 3000, from: [] }, 2: { cost: 3000, from: [] } }, tracked: true, apLean: 1, sustain: [], incoming: [], incomingTotal: 0,
    outgoing, outgoingTotal: 4000, gameOutgoing: 4000, healingReceived: 0,
    me: { level: 9, ranks: { Q: 2, W: 2, E: 2, R: 1, P: 1 }, owned: [], uniques: new Set(), groups: new Map(), apAmp: 0, ranged: true, ad: 100, bonusAd: 0, ap: 200,
      crit: 0, critDamage: 1.75, attackSpeedBonus: 0, haste: 0, armor: 50, mr: 40, hp: 2000, bonusArmor: 0, bonusMr: 0, bonusHp: 0,
      pen: { physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } } }, ...extra };
}

test('an ability grows the way the game says, weighed by the damage it dealt', () => {
  // Q deals 120 + half the Ability Power: 220 now, 270 with the item.
  near(evaluateItem(wand, context({ abilities: formulas, slots: { Q: split(0, 4000) } })).offense.gain, 50 / 220);
  // W only counts the target's Health, so Ability Power adds nothing to it.
  near(evaluateItem(wand, context({ abilities: formulas, slots: { W: split(0, 4000) } })).offense.gain, 0);
  near(evaluateItem(wand, context({ abilities: formulas, slots: { Q: split(0, 1000), W: split(0, 3000) } })).offense.gain, 0.25 * 50 / 220);
  // Without the files the growth is the typical one.
  near(evaluateItem(wand, context({ slots: { Q: split(0, 4000) } })).offense.gain, 100 / (110 + 81 + 200));
  near(evaluateItem(wand, context({ abilities: {}, slots: { Q: split(0, 4000) } })).offense.gain, 100 / (110 + 81 + 200));
});

test('Health raises the damage of an ability that scales with it', () => {
  const outgoing = [{ ...context().outgoing[0], ability: split(4000) }];
  // E: 10 + 20 at level 9 plus 5% bonus Health.
  near(evaluateItem(belt, context({ outgoing, abilities: formulas, slots: { E: split(4000) } })).offense.gain, 50 / 30);
  assert.equal(evaluateItem(belt, context({ outgoing, slots: { E: split(4000) } })).offense.gain, 0);
});

test('physical damage of a magic ability is the attack that carries it', () => {
  const outgoing = [{ ...context().outgoing[0], ability: split(4000) }];
  const sword = { ...wand, id: 1, stats: { ad: 30 } };
  near(evaluateItem(sword, context({ outgoing, abilities: formulas, slots: { Q: split(4000) } })).offense.gain, 0.3);
});

test('a player whose abilities were not counted one by one gets their average', () => {
  // Q and W deal magic damage; W does not grow. The passive names no type.
  near(evaluateItem(wand, context({ abilities: formulas, slots: null })).offense.gain, 0.5 * 50 / 220);
});

test('what comes after a purchase starts from the grown abilities', () => {
  const after = contextAfter({ add: [wand] }, context({ abilities: formulas, slots: { Q: split(0, 2200), W: split(0, 1000) } }));
  near(after.slots.Q.magic, 2700);
  near(after.slots.W.magic, 1000);
});

test('hits are also counted per ability, and the damage dealt over five minutes', () => {
  const hit = (time, slot, amount, mitigated) => ({ sourceId: '10', targetId: 20, time, amount, mitigated, damageType: 'magic', slot });
  const taken = { sourceId: 20, targetId: '10', time: 650, amount: 100, damageType: 'magic', incoming: true };
  const result = summarizeCombat([hit(100, 'Q', 100, 50), hit(200, 'W', 40), hit(500, 'Q', 60), hit(650, undefined, 5), taken],
    { ownerId: 10, champions: new Map([[20, 'Garen']]), labelOf: ({ slot }) => ({ group: 'ability', slot }), now: 700 });
  assert.deepEqual(result.game.slots, { Q: split(0, 210), W: split(0, 40) });
  assert.deepEqual(result.recent.slots, { Q: split(0, 210), W: split(0, 40) });
  assert.deepEqual(result.close.slots, { Q: split(0, 60) });
  assert.equal(result.closeWindow, 300);
  assert.equal('incoming' in result.close, false);
});

const player = (championName, team, extra = {}) => ({ riotId: championName, championName, team, level: 9, items: [], ...extra });
const live = { gameData: { gameMode: 'CLASSIC' }, activePlayer: { riotId: 'Test', level: 9, abilities: { Q: { abilityLevel: 4 } },
  championStats: { attackDamage: 100, abilityPower: 200, maxHealth: 2000, armor: 50, magicResist: 40 } },
allPlayers: [player('Test', 'ORDER'), player('Garen', 'CHAOS')] };
const staticData = { items: {}, champions: [{ id: 7, alias: 'Test', name: 'Test', roles: ['mage'] }], abilities: { 7: formulas } };
const dealt = (amount) => [{ name: 'Garen', attack: split(), ability: split(0, amount), other: split(), attackHits: 0, abilityHits: 9, burnSeconds: 9 }];
const hurt = (amount) => [{ name: 'Garen', attack: split(amount), other: split(), attackHits: 10, otherHits: 0 }];

test('damage dealt is judged by the last five minutes, damage taken by ten', () => {
  const profile = { window: 600, closeWindow: 300, deaths: [],
    game: { outgoing: dealt(20000), incoming: hurt(9000), fightSeconds: 300, slots: { W: split(0, 20000) } },
    recent: { outgoing: dealt(10000), incoming: hurt(5000), fightSeconds: 100, slots: { W: split(0, 10000) } },
    close: { outgoing: dealt(6000), fightSeconds: 50, slots: { Q: split(0, 6000) } } };
  const read = (changed) => buildContext({ game: live, tracked: { gameTime: 900, profile: { ...profile, ...changed } }, staticData, candidates: [] });
  const both = read();
  assert.deepEqual(both.basis, { offense: 'close', defense: 'recent', offenseSeconds: 300, defenseSeconds: 600 });
  assert.equal(both.outgoingTotal, 6000);
  assert.deepEqual(both.slots, { Q: split(0, 6000) });
  assert.equal(both.abilities, formulas);
  assert.equal(both.me.ranks.Q, 4);
  // Half the fighting time, so half of what was taken in ten minutes.
  assert.equal(both.incomingTotal, 2500);
  assert.equal(both.incomingSeen, 5000);
  assert.equal(both.incoming[0].attackHits, 5);
  // Too little lately: the ten minutes, then the whole game.
  assert.equal(read({ close: { outgoing: dealt(2000), fightSeconds: 20 } }).basis.offense, 'recent');
  assert.equal(read({ close: null, recent: { outgoing: dealt(2000), incoming: [], fightSeconds: 20 } }).basis.offense, 'game');
});

function abilityFixture() {
  const saved = new Map();
  const state = { time: 1e12, requests: [], fail: false };
  const data = new AbilityData({ now: () => state.time, cache: { read: (name) => saved.get(name) ?? null, write: (name, entry) => saved.set(name, entry) },
    fetchJson: async (url) => { state.requests.push(url); if (state.fail) throw new Error('offline'); return url.includes('/champions/7.json') ? client : game; } });
  return { data, state, saved };
}

test('ability files are read once per champion and version', async () => {
  const { data, state, saved } = abilityFixture();
  const champion = { id: 7, alias: 'Test' };
  await Promise.all([data.load(champion, '16.24.1'), data.load(champion, '16.24.1')]);
  assert.deepEqual(data.table[7], formulas);
  assert.equal(state.requests.length, 2);
  assert.ok(state.requests.some((url) => url.endsWith('/game/data/characters/test/test.bin.json')));
  await data.load(champion, '16.24.1');
  assert.equal(state.requests.length, 2);
  // A new patch: the saved formulas stay in use while the new ones load.
  state.time += 10 * 60 * 1000;
  await data.load(champion, '16.25.1');
  assert.deepEqual(data.table[7], formulas);
  assert.equal(state.requests.length, 4);
  assert.equal(saved.size, 1);
  assert.deepEqual(JSON.parse(JSON.stringify([...saved.values()][0].formulas)), formulas);
});

test('unreachable ability files are left alone for a moment', async () => {
  const { data, state } = abilityFixture();
  state.fail = true;
  await data.load({ id: 7, alias: 'Test' }, '16.24.1');
  await data.load({ id: 7, alias: 'Test' }, '16.24.1');
  assert.equal(data.table[7], undefined);
  assert.equal(state.requests.length, 2);
  state.fail = false;
  state.time += 3 * 60 * 1000;
  await data.load({ id: 7, alias: 'Test' }, '16.24.1');
  assert.deepEqual(data.table[7], formulas);
  // Names that do not belong in an address are never asked for.
  await data.load({ id: 8, alias: '../x' }, '16.24.1');
  assert.equal(state.requests.length, 4);
});

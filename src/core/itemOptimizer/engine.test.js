import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCombat } from './combatEvents.js';
import { evaluateItem, MIN_OUTGOING, purchase } from './engine.js';
import { abilityPowerLean, buildContext, engineItem } from './gameContext.js';
import { effectValuesFromGameData, itemEffects, itemGroupsFromGameData } from './itemEffects.js';
import { hasItemEffect, parseItemStats } from './itemStats.js';

const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('item stats come from the shop tooltip, percentages as fractions', () => {
  const stats = parseItemStats('<mainText><stats><attention>40</attention> Attack Damage<br><attention>35%</attention> Armor Penetration' +
    '<br><attention>25%</attention> Critical Strike Chance<br><attention>15</attention> Lethality<br><attention>12</attention> Magic Penetration' +
    '<br><attention>40%</attention> Magic Penetration<br><attention>7</attention> Unknown Thing</stats><br><br><passive>Giant Slayer</passive> text</mainText>');
  assert.deepEqual(stats, { ad: 40, armorPenPct: 0.35, crit: 0.25, lethality: 15, magicPen: 12, magicPenPct: 0.4 });
  assert.deepEqual(parseItemStats('<mainText>No stats here</mainText>'), {});
  assert.equal(hasItemEffect('<stats></stats><passive>Giant Slayer</passive>'), true);
  assert.equal(hasItemEffect('<stats><attention>40</attention> Attack Damage</stats>'), false);
});

test('effect numbers and item groups are read from the game item file', () => {
  const bin = {
    'Items/3089': { itemID: 3089, mItemGroups: ['Items/ItemGroups/Default', '{ac92b6ad}', 'Items/ItemGroups/APMultiplier'],
      mDataValues: [{ mName: 'APAmp', mValue: 0.35 }, { mName: 'Broken', mValue: 'x' }] },
    'Items/3135': { itemID: 3135, mItemGroups: ['Items/ItemGroups/Default', 'Items/ItemGroups/VoidPen'] },
    'Items/1001': { itemID: 1001, mItemGroups: ['Items/ItemGroups/Default'], mDataValues: [{ mName: 'Speed', mValue: 25 }] },
    other: { mName: 'not an item' }
  };
  const values = effectValuesFromGameData(bin);
  assert.deepEqual(values, { 3089: { APAmp: 0.35 } });
  const groups = itemGroupsFromGameData(bin);
  assert.deepEqual(groups, { 3089: ['APMultiplier'], 3135: ['VoidPen'] });
  // The game's number wins over the built-in one, which is the fallback.
  assert.deepEqual(itemEffects(3089, { values }).effects, [{ kind: 'apAmp', percent: 0.35 }]);
  assert.deepEqual(itemEffects(3089).effects, [{ kind: 'apAmp', percent: 0.3 }]);
  assert.deepEqual(itemEffects(3302).groups.sort(), ['LastWhisper', 'VoidPen']);
  // An item nobody described is complete only when its tooltip names no effect.
  assert.deepEqual(itemEffects(1, { described: false }), { effects: [], groups: [], complete: true });
  assert.equal(itemEffects(1, { described: true }).complete, false);
});

test('tracked hits are split per enemy into attacks, abilities and the rest', () => {
  const champions = new Map([[20, 'Garen'], [30, 'Lux']]);
  const labelOf = ({ ability }) => ({ group: ({ aa: 'attack', q: 'ability' })[ability] || 'item', slot: ability === 'q' ? 'R' : undefined,
    id: ability === 'burn' ? 6653 : undefined });
  const hit = (time, targetId, ability, amount, damageType = 'physical') =>
    ({ sourceId: '10', targetId, time, amount, damageType, ability });
  const events = [
    hit(10, 20, 'aa', 100), hit(11, 20, 'q', 200, 'magic'), hit(12, 20, 'q', 50, 'magic'), hit(30, 20, 'q', 50, 'magic'),
    hit(31, 20, 'burn', 40, 'magic'), hit(700, 30, 'aa', 80),
    { sourceId: '10', targetId: 20, time: 701, amount: 60, schools: { physical: 20, magic: 30, true: 10 }, ability: 'q' },
    hit(702, 99, 'aa', 500), // a minion
    { sourceId: 20, targetId: '10', time: 705, amount: 300, damageType: 'physical', incoming: true, attack: true },
    { sourceId: 20, targetId: '10', time: 706, amount: 120, damageType: 'magic', incoming: true },
    { sourceId: 20, targetId: '77', time: 706, amount: 999, damageType: 'magic', incoming: true }, // hit an ally
    { sourceId: '11', targetId: 20, time: 707, amount: 999, damageType: 'magic', ability: 'q' } // an ally's hit
  ];
  const { game, recent, window } = summarizeCombat(events, { ownerId: 10, champions, labelOf, now: 710, window: 600, deaths: [706] });
  assert.equal(window, 600);
  const garen = game.outgoing.find((party) => party.name === 'Garen');
  assert.deepEqual(garen.attack, { physical: 100, magic: 0, true: 0 });
  assert.deepEqual(garen.ability, { physical: 20, magic: 330, true: 10 });
  assert.deepEqual(garen.other, { physical: 0, magic: 40, true: 0 });
  assert.equal(garen.attackHits, 1);
  assert.equal(garen.abilityHits, 4);
  // 11 to 15 (two overlapping hits), 30 to 33, 701 to 704.
  assert.equal(garen.burnSeconds, 10);
  assert.equal('burnUntil' in garen, false);
  // 11 and 12 are one ultimate, 30 and 701 one each.
  assert.equal(garen.ultimates, 3);
  assert.deepEqual(game.items, { 6653: 40 });
  // 10 to 15, 30 to 34, 700 to 704, 705 to 709.
  assert.equal(game.fightSeconds, 5 + 4 + 4 + 4);
  // A 10-second effect goes off at 10, 30 and 700, the last one on Lux.
  assert.equal(garen.procs[10], 2);
  assert.deepEqual(game.outgoing.map((party) => party.name), ['Garen', 'Lux']);
  assert.deepEqual(game.incoming.map(({ raw, ...party }) => party), [{ name: 'Garen', attack: { physical: 300, magic: 0, true: 0 },
    other: { physical: 0, magic: 120, true: 0 }, attackHits: 1, otherHits: 1 }]);
  // Only the last ten minutes.
  assert.deepEqual(recent.outgoing.map((party) => [party.name, party.attack.physical + party.ability.magic]), [['Lux', 80], ['Garen', 30]]);
});

const items = {
  1001: { name: 'Sword', cost: 1000, stats: { ad: 20 }, from: [] },
  1002: { name: 'Last Whisper', cost: 1450, stats: { ad: 20, armorPenPct: 0.18 }, from: [1001] },
  2001: { name: 'Big Sword', cost: 3000, stats: { ad: 50 }, from: [1001, 1001] },
  2002: { name: 'Armor Cutter', cost: 3000, stats: { ad: 30, armorPenPct: 0.35 }, from: [1002] },
  2003: { name: 'Other Cutter', cost: 3000, stats: { ad: 40, armorPenPct: 0.3 }, from: [1002] },
  2004: { name: 'Plate', cost: 2500, stats: { armor: 80, hp: 300 }, from: [] },
  2005: { name: 'Cloak', cost: 2500, stats: { mr: 80, hp: 300 }, from: [] },
  2006: { name: 'Wand', cost: 3000, stats: { ap: 100 }, from: [] }
};
const engine = (id, extra = {}) => ({ id, name: items[id].name, cost: items[id].cost, stats: items[id].stats,
  effects: [], groups: [], complete: true, ...extra });
const split = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage });

function context({ owned = [], outgoing, incoming, me = {}, sustain = [], groups = new Map() } = {}) {
  const dealt = outgoing || [{ name: 'Garen', attack: split(4000), ability: split(), other: split(), attackHits: 40, abilityHits: 0,
    burnSeconds: 0, armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 1000 }];
  const taken = incoming || [{ name: 'Garen', attack: split(1000), other: split(1000, 2000), attackHits: 10, crit: 0,
    pen: { physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } } }];
  const total = (parties, parts) => parties.reduce((sum, party) =>
    sum + parts.reduce((part, key) => part + party[key].physical + party[key].magic + party[key].true, 0), 0);
  return {
    items, tracked: true, apLean: 0, sustain,
    me: { level: 11, owned, uniques: new Set(), groups, apAmp: 0, ranged: false, ad: 200, ap: 0, bonusAd: 100, crit: 0, critDamage: 1.75,
      attackSpeedBonus: 0.5, haste: 0, armor: 100, mr: 50, hp: 2000, bonusArmor: 40, bonusMr: 0, bonusHp: 300,
      pen: { physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } }, ...me },
    outgoing: dealt, incoming: taken,
    outgoingTotal: total(dealt, ['attack', 'ability', 'other']), incomingTotal: total(taken, ['attack', 'other']),
    gameOutgoing: total(dealt, ['attack', 'ability', 'other']), healingReceived: 0
  };
}

test('owned components lower the price and are not counted twice', () => {
  assert.deepEqual(purchase(engine(2001), [1001], items), { stats: { ad: 30 }, given: { ad: 20 }, cost: 2000, consumed: [1001], kept: [] });
  // A component of a component counts, and unrelated items stay.
  const bought = purchase(engine(2002), [1001, 2004], items);
  assert.equal(bought.cost, 2000);
  assert.deepEqual(bought.stats, { ad: 10, armorPenPct: 0.35 });
  assert.deepEqual(bought.kept, [2004]);
  assert.equal(purchase(engine(2001), [1001, 1001, 1001], items).cost, 1000);
});

test('attack damage raises basic-attack damage in proportion', () => {
  const result = evaluateItem(engine(2001), context());
  near(result.offense.gain, 50 / 200);
  near(result.offense.perGold, (50 / 200) / 3);
  near(result.offense.parts.stats, 50 / 200);
  near(result.offense.parts.pen, 0);
  assert.equal(result.partial, false);
});

test('penetration is valued against the armor of the enemies actually hit', () => {
  // 100 Armor takes 50%; with 35% penetration it is 65 Armor and 60.6%.
  const result = evaluateItem(engine(2002, { stats: { armorPenPct: 0.35 } }), context());
  near(result.offense.gain, (100 / 165) / 0.5 - 1);
  near(result.offense.parts.pen, result.offense.gain);
  // Against a target with no Armor it does nothing.
  const squishy = context({ outgoing: [{ name: 'Lux', attack: split(4000), ability: split(), other: split(), attackHits: 40,
    abilityHits: 0, burnSeconds: 0, armor: 0, mr: 30, maxHealth: 2000, bonusHealth: 0 }] });
  near(evaluateItem(engine(2002, { stats: { armorPenPct: 0.35 } }), squishy).offense.gain, 0);
  // True damage and magic damage are untouched by armor penetration.
  const mixed = context({ outgoing: [{ name: 'Garen', attack: split(0, 2000, 2000), ability: split(), other: split(), attackHits: 40,
    abilityHits: 0, burnSeconds: 0, armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 0 }] });
  near(evaluateItem(engine(2002, { stats: { armorPenPct: 0.35 } }), mixed).offense.gain, 0);
});

test('a finished penetration item replaces its component instead of stacking on it', () => {
  // Owning Last Whisper (18%), the finished item ends at 35%, not 18% and 35%.
  const owning = context({ owned: [1002], me: { pen: { physical: { percent: 0.18, flat: 0 }, magic: { percent: 0, flat: 0 } } } });
  // It also adds the 10 Attack Damage the component did not have.
  const result = evaluateItem(engine(2002), owning);
  near(result.offense.gain, (210 / 200) * ((100 / 165) / (100 / 182)) - 1);
  assert.equal(result.remainingCost, 1550);
});

test('an item of a one-per-player group is blocked by the owned one, not by its own component', () => {
  const groups = new Map([[2003, ['LastWhisper']], [1002, ['LastWhisper']]]);
  const cutter = engine(2002, { groups: ['LastWhisper'] });
  const blocked = evaluateItem(cutter, context({ owned: [2003], groups }));
  assert.equal(blocked.blockedBy, 'Other Cutter');
  assert.equal(blocked.offense, null);
  const upgrade = evaluateItem(cutter, context({ owned: [1002], groups }));
  assert.equal(upgrade.blockedBy, null);
  assert.ok(upgrade.offense.gain > 0);
  const owned = evaluateItem(cutter, context({ owned: [2002], groups }));
  assert.equal(owned.owned, true);
  assert.equal(owned.offense, null);
});

test('resistances and health are valued against the damage actually taken', () => {
  // Taken: 2000 physical through 100 Armor, 2000 magic through 50 Magic Resist.
  const plate = evaluateItem(engine(2004), context()).defense;
  const physicalBefore = 2000 / 0.5;
  const taken = physicalBefore * (100 / 280) + 2000;
  near(plate.gain, (2300 / 2000) * (4000 / taken) - 1);
  const cloak = evaluateItem(engine(2005), context()).defense;
  near(cloak.gain, (2300 / 2000) * (4000 / (2000 + (2000 / (100 / 150)) * (100 / 230))) - 1);
  // Against only magic damage, Armor adds nothing beyond its Health.
  const magicOnly = context({ incoming: [{ name: 'Lux', attack: split(), other: split(0, 4000), attackHits: 0, crit: 0,
    pen: { physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } } }] });
  near(evaluateItem(engine(2004), magicOnly).defense.gain, 2300 / 2000 - 1);
  // The attacker's own penetration makes resistances worth less.
  const pierced = context({ incoming: [{ name: 'Garen', attack: split(1000), other: split(1000, 2000), attackHits: 10, crit: 0,
    pen: { physical: { percent: 0.35, flat: 18 }, magic: { percent: 0, flat: 0 } } }] });
  assert.ok(evaluateItem(engine(2004), pierced).defense.gain < plate.gain);
});

test('effects are priced on top of stats, and too little data gives no number', () => {
  const giant = engine(2001, { effects: [{ kind: 'giantSlayer', max: 0.15, maxHealth: 1500 }] });
  // 1000 bonus Health is two thirds of the way to the full 15%.
  near(evaluateItem(giant, context()).offense.gain, 1.25 * 1.1 - 1);
  near(evaluateItem(giant, context()).offense.parts.effects, 1.25 * 1.1 - 1.25);
  // Wounds: 40% of 5000 unwounded healing, on an enemy the player is always on.
  const wounds = engine(2006, { effects: [{ kind: 'wounds', percent: 0.4, unique: 'wounds' }] });
  const healer = context({ sustain: [{ name: 'Garen', unwounded: 5000, shieldAbsorbed: 0, presence: 1, attackPresence: 0 }] });
  near(evaluateItem(wounds, healer).offense.gain, 0.4 * 5000 * 0.75 / 4000);
  // Owning Wounds already, a second source adds nothing.
  healer.me.uniques.add('wounds');
  near(evaluateItem(wounds, healer).offense.gain, 0);
  const thin = context({ outgoing: [{ name: 'Garen', attack: split(MIN_OUTGOING - 1), ability: split(), other: split(), attackHits: 5,
    abilityHits: 0, burnSeconds: 0, armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 0 }], incoming: [] });
  const result = evaluateItem(engine(2001), thin);
  assert.equal(result.offense, null);
  assert.equal(result.defense, null);
  assert.deepEqual(evaluateItem(engine(2001, { complete: false, effects: [{ kind: 'utility', label: 'Stasis' }] }), context()).utility, ['Stasis']);
});

const staticData = {
  items: {
    ...items,
    3089: { name: "Rabadon's Deathcap", cost: 3500, stats: { ap: 130 }, from: [], described: true },
    3135: { name: 'Void Staff', cost: 3000, stats: { ap: 95, magicPenPct: 0.4 }, from: [], described: true }
  },
  effectValues: {}, itemGroups: {}
};

test('the build tells Ability Power champions from Attack Damage ones', () => {
  near(abilityPowerLean([{ id: 2006, pickRate: 50 }], items), 1);
  near(abilityPowerLean([{ id: 2001, pickRate: 50 }, { id: 2002, pickRate: 20 }], items), 0);
  assert.equal(abilityPowerLean([{ id: 2004, pickRate: 50 }], items), null);
  assert.equal(abilityPowerLean([], items), null);
});

test('the game context joins League stats with what the tracker saw', () => {
  const game = {
    activePlayer: { riotId: 'Player#TAG', level: 13, championStats: { attackDamage: 90, abilityPower: 400, armor: 70, magicResist: 45,
      maxHealth: 2100, attackRange: 550, critChance: 0, critDamage: 175, abilityHaste: 20, armorPenetrationPercent: 1,
      magicPenetrationPercent: 0.6, magicPenetrationFlat: 12, physicalLethality: 0 } },
    allPlayers: [
      { riotId: 'Player#TAG', championName: 'Lux', team: 'ORDER', level: 13, items: [{ itemID: 3089 }, { itemID: 3135 }] },
      { riotId: 'Ally#TAG', championName: 'Jinx', team: 'ORDER', level: 12, items: [] },
      { riotId: 'Enemy#TAG', championName: 'Garen', team: 'CHAOS', level: 14, items: [{ itemID: 2004 }, { itemID: 2002 }] },
      { riotId: 'Other#TAG', championName: 'Zed', team: 'CHAOS', level: 12, items: [] }
    ]
  };
  const party = (name, amount) => ({ name, attack: split(), ability: split(0, amount), other: split(), attackHits: 0, abilityHits: 9, burnSeconds: 12 });
  const attacker = (name, amount) => ({ name, attack: split(amount), other: split(), attackHits: 30 });
  const tracked = {
    gameTime: 1000,
    penetration: { enemies: [{ name: 'Garen', armor: 190, mr: 80, maxHealth: 3300, bonusHealth: 900 }] },
    healing: { players: [{ name: 'Garen', side: 'enemy', combatReceived: 3000, woundApplied: 1000, combatTaken: 10_000, shieldAbsorbed: 500 },
      { name: 'Lux', side: 'ally', you: true, combatReceived: 800 }] },
    profile: { window: 600,
      game: { outgoing: [party('Garen', 6000), party('Zed', 2000)], incoming: [attacker('Garen', 4000)] },
      recent: { outgoing: [party('Garen', 2500), party('Zed', 800)], incoming: [attacker('Garen', 1500)] } }
  };
  const built = buildContext({ game, tracked, staticData, candidates: [{ id: 2006, pickRate: 40 }] });
  assert.equal(built.tracked, true);
  assert.equal(built.apLean, 1);
  // Recent fights are used once they hold twice the minimum; otherwise the game.
  assert.deepEqual(built.basis, { offense: 'recent', defense: 'game', offenseSeconds: 600, defenseSeconds: null });
  assert.equal(built.outgoingTotal, 3300);
  assert.equal(built.incomingTotal, 4000);
  assert.equal(built.gameOutgoing, 8000);
  assert.deepEqual(built.me.pen.magic, { percent: 0.4, flat: 12 });
  assert.equal(built.me.pen.physical.percent, 0);
  assert.equal(built.me.ranged, true);
  near(built.me.apAmp, 0.3);
  assert.deepEqual(built.me.groups.get(3135), ['VoidPen']);
  const [garen, zed] = built.outgoing;
  assert.deepEqual([garen.armor, garen.mr, garen.maxHealth, garen.bonusHealth, garen.estimated], [190, 80, 3300, 900, false]);
  // No tracked numbers for Zed: base stats for his level.
  assert.equal(zed.estimated, true);
  near(zed.armor, 30 + 4.2 * 12);
  // Garen's own Armor Cutter pierces 35% of the player's Armor.
  assert.equal(built.incoming[0].pen.physical.percent, 0.35);
  const sustain = built.sustain[0];
  assert.equal(sustain.unwounded, 2000);
  near(sustain.presence, 1);
  near(sustain.attackPresence, 30 * 3 / 300);
  near(built.healingReceived, 800);
  // Tracking off: the player's stats are still known, the damage is not.
  const untracked = buildContext({ game, tracked: null, staticData, candidates: [] });
  assert.equal(untracked.tracked, false);
  assert.equal(untracked.outgoingTotal, 0);
  assert.equal(evaluateItem(engineItem(2006, staticData), untracked).offense, null);
  assert.equal(buildContext({ game: { activePlayer: {}, allPlayers: [] }, tracked, staticData, candidates: [] }), null);
});

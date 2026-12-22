import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeCombat, summarizeTeammate } from './combatEvents.js';
import { contextAfter, evaluateBuild, evaluateItem } from './engine.js';
import { itemEffects } from './itemEffects.js';
import { abilityPowerLean, fitsClass, itemPool } from './roles.js';

const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const split = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage });
const none = () => ({ physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } });

const items = {
  1: { name: 'Sword', cost: 1000, sell: 700, finished: true, stats: { ad: 20 }, from: [] },
  2: { name: 'Cutter', cost: 3000, sell: 2100, finished: true, stats: { ad: 30, armorPenPct: 0.35 }, from: [] },
  3: { name: 'Plate', cost: 2500, sell: 1750, finished: true, stats: { armor: 80, hp: 300 }, from: [] },
  4: { name: 'Bow', cost: 3000, sell: 2100, finished: true, stats: { attackSpeed: 0.4 }, from: [] },
  5: { name: 'Censer', cost: 2000, sell: 1400, finished: true, stats: { ap: 40, healShieldPower: 0.1 }, from: [] }
};
const engine = (id, extra = {}) => ({ id, name: items[id].name, cost: items[id].cost, sell: items[id].sell, stats: items[id].stats,
  effects: [], groups: [], complete: true, ...extra });
const target = (extra = {}) => ({ name: 'Garen', attack: split(4000), ability: split(), other: split(), attackHits: 40, abilityHits: 0,
  burnSeconds: 0, procs: { 6: 20, 10: 15, 15: 10, 30: 6, 60: 3 }, ultimates: 0, armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 0, ...extra });
function context({ me = {}, outgoing = [target()], ...extra } = {}) {
  return {
    items, tracked: true, apLean: 0, sustain: [],
    me: { level: 11, owned: [], items: new Map(), uniques: new Set(), groups: new Map(), apAmp: 0, ranged: false, front: false, ad: 200, ap: 0,
      bonusAd: 100, crit: 0, critDamage: 1.75, attackSpeedBonus: 0, haste: 0, armor: 100, mr: 50, hp: 2000, bonusArmor: 0, bonusMr: 0, bonusHp: 0,
      pen: none(), ...me },
    outgoing, incoming: [{ name: 'Garen', attack: split(2000), other: split(2000), attackHits: 20, otherHits: 10, crit: 0, pen: none() }],
    outgoingTotal: 4000, incomingTotal: 4000, gameOutgoing: 4000, healingReceived: 0, attackShare: 1, fightSeconds: 100, ...extra
  };
}

test('two items together are worth more than one after the other added up', () => {
  const now = context();
  const both = evaluateBuild({ add: [engine(1), engine(2)] }, now);
  near(both.offense.gain, (250 / 200) * ((100 / 165) / 0.5) - 1);
  assert.equal(both.cost, 4000);
  assert.deepEqual(both.owned, [1, 2]);
  near(both.offense.perGold, both.offense.gain / 4);
  // Buying the first changes what the second adds.
  const after = contextAfter({ add: [engine(1)] }, now);
  assert.equal(after.me.ad, 220);
  assert.deepEqual(after.me.owned, [1]);
  near(after.outgoingTotal, 4400);
  const second = evaluateItem(engine(2), after).offense.gain;
  near((1 + 20 / 200) * (1 + second) - 1, both.offense.gain);
});

test('selling an item takes its stats out and pays part of the next one', () => {
  const sword = engine(1);
  const plate = engine(3);
  const owning = context({ me: { owned: [1], items: new Map([[1, sword]]) } });
  const swap = evaluateBuild({ add: [plate], remove: [sword] }, owning);
  assert.deepEqual(swap.owned, [3]);
  assert.equal(swap.refund, 700);
  assert.equal(swap.net, 1800);
  near(swap.offense.gain, -20 / 200);
  assert.ok(swap.defense.gain > 0);
  // Selling and buying back the same item changes nothing.
  near(evaluateBuild({ add: [sword], remove: [sword] }, owning).offense.gain, 0);
  // An item that is not owned cannot be sold.
  near(evaluateBuild({ remove: [plate] }, owning).defense.gain, 0);
});

test('a sold penetration item takes its penetration and its effects with it', () => {
  const cutter = engine(2, { effects: [{ kind: 'giantSlayer', max: 0.15, maxHealth: 1500 }] });
  const pen = none();
  pen.physical.percent = 0.35;
  const owning = context({ outgoing: [target({ bonusHealth: 1500 })], me: { owned: [2], items: new Map([[2, cutter]]), pen } });
  const sold = evaluateBuild({ remove: [cutter] }, owning).offense.gain;
  near(sold, (170 / 200) * (0.5 / (100 / 165)) / 1.15 - 1);
});

test('damage before armor is used where the tracker knows it', () => {
  // 1000 got through at 300 Armor earlier; the enemy sold it and has 100 now.
  const outgoing = [target({ attack: split(1000), raw: { attack: split(4000), ability: split(), other: split() } })];
  const cutter = evaluateItem(engine(2, { stats: { armorPenPct: 0.35 } }), context({ outgoing, outgoingTotal: 1500 })).offense;
  near(cutter.gain, (100 / 165) / 0.5 - 1);
  assert.deepEqual(cutter.targets.map((row) => row.name), ['Garen']);
  // Tanks heal between hits, so what they block counts more.
  const squishy = evaluateItem(engine(3), context()).defense.gain;
  const tank = evaluateItem(engine(3), context({ me: { front: true } })).defense.gain;
  assert.ok(tank > squishy);
});

test('effects that add hits are priced per attack, cooldown and burn', () => {
  const at = (effects, extra) => evaluateItem(engine(1, { stats: {}, effects }), context(extra)).offense.gain;
  // 40 attacks, 1.6 effects each, 30 magic damage through 50 Magic Resist.
  near(at([{ kind: 'onHit', school: 'magic', base: 30, apRatio: 0 }]), 40 * 1.6 * 30 / 1.5 / 4000);
  near(at([{ kind: 'nthAttack', every: 4, school: 'magic', base: 100 }]), 40 * 1.6 / 4 * 100 / 1.5 / 4000);
  // A 12-second cooldown goes off five sixths as often as a 10-second one.
  near(at([{ kind: 'cooldownProc', school: 'true', cooldown: 12, base: 100 }]), 15 * 10 / 12 * 100 / 4000);
  near(at([{ kind: 'attackCopies', share: 0.35 }]), 0.35);
  near(at([{ kind: 'bonusStats', stats: { ad: 20 } }]), 0.1);
  near(at([{ kind: 'thorns', school: 'magic', base: 20, bonusArmorRatio: 0.1 }]), 20 * 20 / 1.5 / 4000);
  // Three quarters of the added attack speed turns into hits.
  near(evaluateItem(engine(4), context()).offense.gain, 0.3);
});

test('stasis, spell shields and lifesteal help to survive', () => {
  const at = (effects, stats = {}, extra = {}) => evaluateItem(engine(1, { stats, effects }), context(extra)).defense.gain;
  assert.ok(at([{ kind: 'stasis', seconds: 2.5, availability: 0.55 }]) > 0);
  assert.ok(at([{ kind: 'spellShield', availability: 0.7 }]) > 0);
  assert.ok(at([], { lifeSteal: 0.15 }) > 0.05);
  // Lifesteal only works on attacks.
  near(at([], { lifeSteal: 0.15 }, { attackShare: 0 }), 0);
  assert.ok(at([], { omnivamp: 0.1 }, { attackShare: 0 }) > 0);
});

test('healing for teammates is only valued for champions who give enough of it', () => {
  assert.equal(evaluateItem(engine(5), context()).support, null);
  const healer = context({ support: { amount: 8000, fightSeconds: 300 }, apLean: 1 });
  const censer = evaluateItem(engine(5), healer).support;
  near(censer.gain, 1.1 * (1 + 0.5 * 40 / (110 + 99)) - 1);
  const copies = evaluateItem(engine(5, { effects: [{ kind: 'healCopies', share: 0.3 }] }), healer).support;
  near(copies.gain, (1 + censer.gain) * 1.3 - 1);
});

test('every effect of the built-in table has numbers without the game file', () => {
  for (const id of [3089, 6653, 3031, 3153, 3084, 2502, 3085, 6672, 3157, 6673, 3042, 6610, 6617, 4633]) {
    for (const effect of itemEffects(id).effects) {
      for (const [key, value] of Object.entries(effect)) {
        if (typeof value === 'number') assert.ok(Number.isFinite(value), `${id} ${effect.kind} ${key}`);
      }
    }
  }
});

test('the own build decides between Attack Damage and Ability Power once there is one', () => {
  const table = {
    10: { name: 'Blade', cost: 3000, stats: { ad: 60 } },
    11: { name: 'Staff', cost: 3000, stats: { ap: 120 } }
  };
  const site = [{ id: 10, pickRate: 80 }, { id: 11, pickRate: 20 }];
  assert.ok(abilityPowerLean(site, table) < 0.35);
  assert.ok(abilityPowerLean(site, table, [11, 11]) > 0.5);
  assert.equal(abilityPowerLean([], table, [11]), 1);
  assert.equal(abilityPowerLean([], table, []), null);
});

test('counter items join only where they fit the class', () => {
  const table = {
    3165: { name: 'Morellonomicon', cost: 2850, finished: true, aram: true, rift: true, stats: { ap: 75 } },
    3033: { name: 'Mortal Reminder', cost: 3000, finished: true, aram: true, rift: true, stats: { ad: 35, crit: 0.25, armorPenPct: 0.35 } },
    2504: { name: 'Kaenic Rookern', cost: 2900, finished: true, aram: true, rift: true, stats: { hp: 400, mr: 80 } },
    3026: { name: 'Guardian Angel', cost: 3200, finished: true, aram: false, rift: true, stats: { ad: 55, armor: 45 } },
    9000: { name: 'Listed', cost: 3000, finished: true, aram: true, rift: true, stats: { hp: 900 } }
  };
  const build = { items: [{ id: 9000, pickRate: 20, games: 500 }] };
  const pool = (options) => [...itemPool({ build, staticData: { items: table }, mode: 'aram', ...options }).keys()].sort((a, b) => a - b);
  // What the site lists stays, whatever the class.
  assert.deepEqual(pool({ role: 'marksman', apLean: 0 }), [3033, 9000]);
  assert.deepEqual(pool({ role: 'mage', apLean: 1 }), [3165, 9000]);
  assert.deepEqual(pool({ role: 'tank', front: true, apLean: 1 }), [2504, 9000]);
  assert.deepEqual(pool({ role: 'bruiser', front: true, apLean: 0 }), [2504, 3033, 9000]);
  assert.ok(pool({ role: 'marksman', apLean: 0, mode: 'ranked' }).includes(3026));
  assert.equal(fitsClass(2504, table, { front: false, role: 'mage', apLean: 1 }), false);
});

test('blocked damage and deaths are read from the hits', () => {
  const champions = new Map([[20, 'Garen'], [30, 'Lux']]);
  const hit = (time, sourceId, amount, damageType, extra) => ({ sourceId, targetId: '10', time, amount, damageType, incoming: true, ...extra });
  const { game, deaths } = summarizeCombat([
    hit(90, 20, 100, 'physical', { mitigated: 50 }), hit(98, 30, 400, 'magic', { mitigated: 100 }), hit(99, 20, 300, 'physical', { attack: true }),
    hit(99.5, 20, 0, 'physical', { mitigated: 80, attack: true }), hit(140, 20, 50, 'physical')
  ], { ownerId: 10, champions, labelOf: () => ({ group: 'other' }), now: 200, deaths: [100] });
  const garen = game.incoming.find((party) => party.name === 'Garen');
  assert.equal(garen.raw.attack.physical, 380);
  assert.equal(garen.raw.other.physical, 200);
  assert.equal(garen.attackHits, 2);
  assert.equal(deaths.length, 1);
  assert.equal(deaths[0].total, 800);
  assert.deepEqual(deaths[0].by, [{ name: 'Garen', amount: 400 }, { name: 'Lux', amount: 400 }]);
  assert.deepEqual(deaths[0].schools, split(400, 400));
});

test('a teammate is summed up from who hit whom', () => {
  const names = new Map([[20, 'Garen'], [30, 'Lux']]);
  const events = [{ time: 10, sourceId: 5, targetId: 20, amount: 300 }, { time: 11, sourceId: 30, targetId: 5, amount: 200 },
    { time: 12, sourceId: 6, targetId: 20, amount: 999 }, { time: 500, sourceId: 5, targetId: 30, amount: 100 }];
  const view = summarizeTeammate(events, { id: 5, names, now: 600, window: 600, dealtSplit: split(300, 100) });
  assert.deepEqual(view.outgoing, [{ name: 'Garen', total: 300 }, { name: 'Lux', total: 100 }]);
  assert.deepEqual(view.incoming, [{ name: 'Lux', total: 200 }]);
  assert.deepEqual(view.dealtShare, { physical: 0.75, magic: 0.25, true: 0 });
  assert.equal(view.takenShare, null);
  assert.equal(view.fightSeconds, 7);
});

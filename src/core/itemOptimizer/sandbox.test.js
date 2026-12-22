import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChange, compareBuild, sandboxItems } from './sandbox.js';

const split = (physical = 0, magic = 0) => ({ physical, magic, true: 0 });
const none = () => ({ physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } });
const data = {
  items: {
    1: { name: 'Sword', cost: 1000, sell: 700, finished: false, part: true, rift: true, aram: true, stats: { ad: 20 }, from: [] },
    10: { name: 'Blade', cost: 3000, sell: 2100, finished: true, rift: true, aram: true, stats: { ad: 60 }, from: [1] },
    11: { name: 'Plate', cost: 2500, sell: 1750, finished: true, rift: true, aram: false, stats: { armor: 80, hp: 300 }, from: [] },
    3036: { name: 'Dominik', cost: 3000, sell: 2100, finished: true, rift: true, aram: true, stats: { ad: 35 }, from: [] },
    3033: { name: 'Reminder', cost: 3000, sell: 2100, finished: true, rift: true, aram: true, stats: { ad: 35 }, from: [] },
    20: { name: 'Boots', cost: 300, boots: true, rift: true, aram: true, stats: {}, from: [] },
    21: { name: 'Greaves', cost: 1100, boots: true, rift: true, aram: true, stats: { attackSpeed: 0.3 }, from: [] },
    30: { name: 'Potion', cost: 50, minor: true, rift: true, aram: true, stats: {}, from: [] }
  },
  effectValues: {}, itemGroups: {}
};
const context = (owned) => ({
  items: data.items, tracked: true, apLean: 0, sustain: [], role: 'marksman',
  me: { level: 11, owned, items: new Map(), uniques: new Set(), groups: new Map(), apAmp: 0, ranged: true, front: false, ad: 200, ap: 0, bonusAd: 100, crit: 0, critDamage: 1.75,
    attackSpeedBonus: 0.2, haste: 0, armor: 80, mr: 40, hp: 2000, bonusArmor: 0, bonusMr: 0, bonusHp: 0, pen: none() },
  outgoing: [{ name: 'Garen', attack: split(5000), ability: split(), other: split(), attackHits: 50, abilityHits: 0, burnSeconds: 0, ultimates: 0, armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 0 }],
  incoming: [{ name: 'Garen', attack: split(3000), other: split(), attackHits: 20, otherHits: 0, crit: 0, pen: none() }],
  outgoingTotal: 5000, incomingTotal: 3000, gameOutgoing: 5000, healingReceived: 0, attackShare: 1, fightSeconds: 100
});

test('the picker lists what fills a slot, with a kind to filter by', () => {
  const list = sandboxItems(data);
  assert.deepEqual(list.map((item) => [item.id, item.kind]), [[10, 'attack'], [3036, 'attack'], [21, 'boots'], [11, 'defense'], [3033, 'attack'], [1, 'part']]);
  assert.equal(list.find((item) => item.id === 11).aram, false);
});

test('parts are used up by the new items, the rest is sold', () => {
  assert.deepEqual(buildChange([1, 11, 30], [10], data), { add: [10], remove: [11] });
  assert.deepEqual(buildChange([10, 11], [11, 10], data), { add: [], remove: [] });
  assert.deepEqual(buildChange([], [10, 10], data), { add: [10, 10], remove: [] });
});

test('a made-up build is compared with the own one', () => {
  const result = compareBuild({ context: context([1, 11]), items: [10, 21], data });
  assert.equal(result.changed, true);
  // The Sword goes into the Blade, the Plate is sold.
  assert.equal(result.cost, 2000 + 1100);
  assert.equal(result.refund, 1750);
  assert.ok(result.offense.gain > 0.2);
  assert.ok(result.defense.gain < 0);
  assert.deepEqual([result.before.ad, result.after.ad, result.before.hp, result.after.hp], [200, 240, 2000, 1700]);
  assert.deepEqual(result.clashes, []);
  const same = compareBuild({ context: context([10]), items: [10], data });
  assert.equal(same.changed, false);
  // Two Last Whisper items, and the same item twice, cannot be bought in League.
  assert.deepEqual(compareBuild({ context: context([]), items: [3036, 3033], data }).clashes, ['Dominik and Reminder']);
  assert.deepEqual(compareBuild({ context: context([]), items: [10, 10], data }).clashes, ['two of Blade']);
});

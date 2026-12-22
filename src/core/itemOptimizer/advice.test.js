import test from 'node:test';
import assert from 'node:assert/strict';
import { PickHold } from './analysis.js';
import { combined, deathPattern, explain, liveStatsNote, markSide, pickItem, planItems, rank, shoppingList, swapAdvice, usedSlots } from './advice.js';

const split = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage });
const none = () => ({ physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } });
const items = {
  1: { name: 'Dagger', cost: 300, stats: { attackSpeed: 0.1 }, from: [], part: true },
  2: { name: 'Sword', cost: 350, stats: { ad: 10 }, from: [], part: true },
  3: { name: 'Pick', cost: 875, stats: { ad: 25 }, from: [], part: true },
  4: { name: 'Warhammer', cost: 1050, stats: { ad: 20 }, from: [2, 2], part: true },
  10: { name: 'Blade', cost: 3000, sell: 2100, finished: true, stats: { ad: 60 }, from: [4, 3] },
  11: { name: 'Great Blade', cost: 3000, sell: 2100, finished: true, stats: { ad: 80 }, from: [3, 3] },
  12: { name: 'Plate', cost: 2500, sell: 1750, finished: true, stats: { armor: 80, hp: 300 }, from: [] },
  13: { name: 'Weak Blade', cost: 3000, sell: 2100, finished: true, stats: { ad: 10 }, from: [] },
  20: { name: 'Boots', cost: 1100, boots: true, stats: {}, from: [] },
  30: { name: 'Potion', cost: 50, minor: true, stats: {}, from: [] }
};
const engineItem = (id, extra = {}) => items[id] && ({ id, name: items[id].name, cost: items[id].cost, sell: items[id].sell, stats: items[id].stats,
  effects: [], groups: [], complete: true, ...extra });
function context({ owned = [], ...me } = {}) {
  return {
    items, tracked: true, apLean: 0, sustain: [], role: 'marksman', deaths: [],
    me: { level: 11, owned, items: new Map(owned.map((id) => [id, engineItem(id)])), uniques: new Set(), groups: new Map(), apAmp: 0, ranged: true, front: false,
      ad: 200, ap: 0, bonusAd: 100, crit: 0, critDamage: 1.75, attackSpeedBonus: 0, haste: 0, armor: 100, mr: 50, hp: 2000, bonusArmor: 0, bonusMr: 0,
      bonusHp: 0, pen: none(), ...me },
    outgoing: [{ name: 'Garen', attack: split(4000), ability: split(), other: split(), attackHits: 40, abilityHits: 0, burnSeconds: 0, ultimates: 0,
      armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 0 }],
    incoming: [{ name: 'Garen', attack: split(3000), other: split(0, 1000), attackHits: 20, otherHits: 5, crit: 0, pen: none() }],
    outgoingTotal: 4000, incomingTotal: 4000, gameOutgoing: 4000, healingReceived: 0, attackShare: 1, fightSeconds: 100
  };
}
const pool = (...ids) => new Map(ids.map((id) => [id, { site: { pickRate: 10, winRate: 50 }, counter: null }]));
const row = (id, perGold, extra = {}) => ({ id, offense: { gain: perGold * 3, perGold }, defense: null, support: null, owned: false, blockedBy: null,
  site: { pickRate: 10 }, ...extra });

test('the best item wins, popularity breaks ties, and items nobody builds need a clear lead', () => {
  assert.equal(pickItem([row(10, 0.1), row(11, 0.2)], 'offense').id, 11);
  assert.equal(pickItem([row(10, 0.195, { site: { pickRate: 40 } }), row(11, 0.2)], 'offense').id, 10);
  assert.equal(pickItem([row(10, 0.18), row(11, 0.2, { site: null })], 'offense').id, 10);
  assert.equal(pickItem([row(10, 0.1), row(11, 0.2, { site: null })], 'offense').id, 11);
  assert.equal(pickItem([row(10, 0.2, { owned: true }), row(11, 0.1, { blockedBy: 'x' })], 'offense'), null);
  // Rarely built counter items are only named for what they counter: 6609 is anti-heal.
  const chainsword = row(6609, 0.3, { site: null, defense: { gain: 0.3, perGold: 0.1 } });
  assert.equal(rank([chainsword], 'offense').length, 1);
  assert.equal(rank([chainsword], 'defense').length, 0);
});

test('damage dealers are only sent to defense when they keep dying the same way', () => {
  const picks = { offense: { offense: { perGold: 0.1, gain: 0.3 } }, defense: { defense: { perGold: 0.08, gain: 0.2 }, site: { pickRate: 12 } }, support: null };
  const death = (time, name, amount, schools) => ({ time, total: amount, schools, by: [{ name, amount }] });
  const calm = { deaths: [death(700, 'Zed', 1000, split(1000))] };
  assert.equal(deathPattern(calm, 900), null);
  assert.equal(markSide(picks, { role: 'marksman', deaths: null }).side, 'offense');
  const zed = deathPattern({ deaths: [500, 600, 700, 800].map((time) => death(time, 'Zed', 1500, split(1500))) }, 900);
  assert.deepEqual([zed.count, zed.attacker, zed.attackerShare, zed.school, zed.repeated], [4, 'Zed', 1, 'physical', true]);
  assert.deepEqual(markSide(picks, { role: 'marksman', deaths: zed }), { side: 'defense', why: 'deaths' });
  // Not when the item is something the champion never uses, and not when it adds far less.
  assert.equal(markSide({ ...picks, defense: { ...picks.defense, site: null } }, { role: 'marksman', deaths: zed }).side, 'offense');
  assert.equal(markSide({ ...picks, defense: { ...picks.defense, defense: { perGold: 0.03, gain: 0.1 } } }, { role: 'marksman', deaths: zed }).side, 'offense');
  assert.equal(markSide(picks, { role: 'tank', front: true, deaths: null }).side, 'defense');
  assert.equal(markSide({ ...picks, support: {} }, { role: 'enchanter', deaths: null }).side, 'support');
  // Old deaths do not count.
  assert.equal(deathPattern({ deaths: [100, 120, 130, 140].map((time) => death(time, 'Zed', 1500, split(1500))) }, 900), null);
});

test('the gold in hand buys the item, or the most of its parts that fit', () => {
  assert.deepEqual(shoppingList({ id: 10, owned: [], gold: 3100, items }), { complete: true, buy: [10], cost: 3000, left: 100, missing: 0 });
  const some = shoppingList({ id: 10, owned: [], gold: 2000, items });
  assert.deepEqual(some.buy.sort(), [3, 4]);
  assert.equal(some.cost, 1925);
  assert.equal(some.missing, 1000);
  // Owned parts are used up, so finishing the Warhammer costs less.
  const upgrade = shoppingList({ id: 10, owned: [2], gold: 800, items });
  assert.deepEqual(upgrade.buy, [4]);
  assert.equal(upgrade.cost, 700);
  assert.deepEqual(shoppingList({ id: 10, owned: [], gold: 100, items }).buy, []);
  // Five slots taken: one part fits, two do not.
  const crowded = shoppingList({ id: 11, owned: [10, 10, 12, 12, 20], gold: 1800, items });
  assert.deepEqual(crowded.buy, [3]);
  assert.equal(crowded.noSlot, false);
  assert.equal(shoppingList({ id: 11, owned: [10, 10, 12, 12, 20, 13], gold: 5000, items }).noSlot, true);
  assert.equal(usedSlots([10, 20, 30], items), 2);
});

test('the plan starts with the pick, buys each item once and stops at six slots', () => {
  const plan = planItems({ context: context(), pool: pool(10, 11, 12), engineItem, role: 'marksman', first: 10 });
  assert.deepEqual(plan.steps.map((step) => step.id), [10, 11, 12]);
  assert.equal(plan.cost, 8500);
  assert.ok(plan.offense > plan.steps[0].offense);
  // The second item counts from the build with the first one in it.
  assert.ok(Math.abs(plan.steps[1].offense - 80 / 260) < 1e-9);
  // One slot is kept for boots.
  const full = planItems({ context: context({ owned: [13, 13, 13, 13] }), pool: pool(10, 11), engineItem, role: 'marksman' });
  assert.equal(full.steps.length, 1);
  assert.equal(planItems({ context: context({ owned: [13, 13, 13, 13, 13, 20] }), pool: pool(10), engineItem, role: 'marksman' }), null);
});

test('a swap is only suggested for a full build and a clear gain', () => {
  const advice = (owned, ids) => swapAdvice({ context: context({ owned }), pool: pool(...ids), engineItem, role: 'marksman' });
  assert.equal(advice([13, 20], [11]), null);
  const clear = advice([13, 10, 10, 10, 10, 20], [11]);
  assert.equal(clear.full, true);
  assert.deepEqual([clear.swap.sell, clear.swap.buy, clear.swap.net], [13, 11, 900]);
  // A small gain is not worth losing gold for.
  assert.equal(advice([10, 10, 10, 10, 10, 20], [11]).swap, null);
  // While a part can still become an item, nothing has to go.
  assert.equal(advice([13, 10, 10, 10, 3, 20], [11]).swap, null);
});

test('both sides count towards one number the way the class needs them', () => {
  const both = { offense: { perGold: 0.1 }, defense: { perGold: 0.1 } };
  assert.ok(combined(both, 'tank') > combined({ offense: { perGold: 0.2 }, defense: null }, 'tank'));
  assert.ok(combined({ offense: { perGold: 0.2 }, defense: null }, 'mage') > combined(both, 'mage'));
});

test('reasons name the enemies and numbers behind a pick', () => {
  const now = context();
  const pen = { offense: { gain: 0.3, parts: { stats: 0.05, pen: 0.25, effects: 0 } } };
  assert.match(explain(pen, engineItem(10), 'offense', now)[0], /Garen \(100\) has the most Armor.*100% of your damage is physical/);
  const plate = { defense: { gain: 0.3 } };
  assert.match(explain(plate, engineItem(12), 'defense', now)[0], /75% of the damage thrown at you is physical, most of it from Garen/);
  // Magic Resist against mostly physical damage needs a reason.
  assert.match(explain(plate, { ...engineItem(12), stats: { mr: 50 } }, 'defense', now)[0], /your 100 Armor already blocks 50%/);
});

test('a different answer in Live Stats is explained', () => {
  const nameOf = (id) => items[id]?.name;
  const tracked = { penetration: { advice: { buy: { id: 11, name: 'Great Blade' } } } };
  const note = (theirs) => liveStatsNote({ tracked, picks: { offense: row(10, 0.2) }, rows: [row(10, 0.2), row(11, theirs)], nameOf });
  assert.match(note(0.1)[0].text, /Live Stats says Great Blade\..*Great Blade adds 10% per 1,000 gold, Blade 20%/);
  assert.match(note(0.195)[0].text, /either is fine/);
  assert.deepEqual(liveStatsNote({ tracked, picks: { offense: row(11, 0.2) }, rows: [], nameOf }), []);
});

test('picks stay put while fights move the numbers, and follow a purchase at once', () => {
  const hold = new PickHold();
  const settle = (time, offense, inventory = 'a') => hold.settle({ key: 'game', time, inventory, picks: { offense, mark: 'offense' }, valid: () => true }).offense;
  assert.equal(settle(100, 10), 10);
  assert.equal(settle(105, 11), 10);
  assert.equal(settle(120, 10), 10);
  assert.equal(settle(125, 11), 10);
  assert.equal(settle(156, 11), 11);
  assert.equal(settle(160, 12, 'b'), 12);
  // A pick that is no longer possible gives way immediately.
  assert.equal(hold.settle({ key: 'game', time: 162, inventory: 'b', picks: { offense: 13, mark: 'offense' }, valid: (side, id) => id !== 12 }).offense, 13);
  // Another game starts from nothing.
  assert.equal(hold.settle({ key: 'next', time: 20, inventory: '', picks: { offense: 14, mark: 'offense' }, valid: () => true }).offense, 14);
});

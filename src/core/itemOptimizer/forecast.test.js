import test from 'node:test';
import assert from 'node:assert/strict';
import { forecast, likelyNext } from './forecast.js';
import { SquadBuilds } from './squadBuilds.js';

const split = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage });
const none = () => ({ physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } });
const item = (name, cost, stats, extra = {}) => ({ name, cost, finished: true, stats, from: [], ...extra });
const data = {
  items: {
    1: { name: 'Vest', cost: 800, finished: false, part: true, stats: { armor: 40 }, from: [] },
    10: item('Blade', 3000, { ad: 40 }),
    11: item('Cutter', 3000, { ad: 20, armorPenPct: 0.35 }),
    20: item('Plate', 2700, { armor: 120, hp: 300 }, { from: [1] }),
    21: item('Cloak', 2700, { mr: 80 }),
    22: item('Big Staff', 3000, { ap: 150 }),
    3036: item('Dominik', 3000, { ad: 10, armorPenPct: 0.35 }),
    3033: item('Reminder', 3000, { ad: 10, armorPenPct: 0.35 })
  },
  effectValues: {}, itemGroups: { 3036: ['LastWhisper'], 3033: ['LastWhisper'] }
};
const row = (id, games) => ({ id, games, winRate: 50, pickRate: 10 });
const context = (armor = 60) => ({
  items: data.items, tracked: true, apLean: 0, sustain: [], role: 'marksman', deaths: [],
  me: { level: 11, owned: [], items: new Map(), uniques: new Set(), groups: new Map(), apAmp: 0, ranged: true, front: false, ad: 200, ap: 0, bonusAd: 100, crit: 0,
    critDamage: 1.75, attackSpeedBonus: 0, haste: 0, armor: 80, mr: 40, hp: 2000, bonusArmor: 0, bonusMr: 0, bonusHp: 0, pen: none() },
  outgoing: [{ name: 'Garen', attack: split(5000), ability: split(), other: split(), attackHits: 50, abilityHits: 0, burnSeconds: 0, ultimates: 0, armor, mr: 50, maxHealth: 3000, bonusHealth: 0 }],
  incoming: [{ name: 'Garen', attack: split(3000), other: split(), attackHits: 20, otherHits: 0, crit: 0, pen: none() }],
  outgoingTotal: 5000, incomingTotal: 3000, gameOutgoing: 5000, healingReceived: 0, attackShare: 1, fightSeconds: 100
});
const pool = new Map([[10, { site: { pickRate: 10 } }], [11, { site: { pickRate: 10 } }]]);

test('the next item comes from the slot a player is at, and started parts weigh more', () => {
  const build = { slots: [[row(20, 600), row(21, 400)], [row(21, 900), row(20, 100), row(22, 10)]], items: [] };
  const next = likelyNext({ build, owned: [], data });
  assert.deepEqual(next.map((entry) => entry.id), [20, 21]);
  assert.equal(next[0].chance, 0.6);
  // With one finished item the second slot counts, without what is owned and without thin rows.
  assert.deepEqual(likelyNext({ build, owned: [20], data }).map((entry) => entry.id), [21]);
  const started = likelyNext({ build: { slots: [[row(21, 600), row(20, 400)]] }, owned: [1], data });
  assert.equal(started[0].id, 20);
  assert.equal(started[0].started, false);
  // One item of a group rules out the others.
  assert.deepEqual(likelyNext({ build: { slots: [[row(3036, 500)], [row(3033, 500), row(10, 100)]] }, owned: [3036], data }).map((entry) => entry.id), [10]);
  assert.deepEqual(likelyNext({ build: null, owned: [], data }), []);
});

test('an item the forecast makes better gets a hint with the reason, and the ranking stays', () => {
  const now = context();
  const enemies = [{ name: 'Garen', items: [], build: { slots: [[row(20, 900)]] } }];
  const picks = { offense: { id: 10 }, defense: null };
  const view = forecast({ enemies, context: now, pool, data, picks });
  assert.deepEqual(view.enemies, [{ name: 'Garen', next: [{ id: 20, name: 'Plate', chance: 1, started: false }] }]);
  assert.equal(view.hints.length, 1);
  assert.equal(view.hints[0].id, 11);
  assert.ok(view.hints[0].soon > view.hints[0].now);
  assert.match(view.hints[0].because, /Garen often buys Plate next \(\+120 Armor\)/);
  assert.equal(now.outgoing[0].armor, 60);
  // Magic Resist changes nothing for a physical damage dealer.
  assert.deepEqual(forecast({ enemies: [{ ...enemies[0], build: { slots: [[row(21, 900)]] } }], context: context(), pool, data, picks }).hints, []);
  assert.equal(forecast({ enemies: [{ name: 'Garen', items: [], build: null }], context: context(), pool, data, picks }), null);
});

test('builds of the other players load in the background, two at a time', async () => {
  let running = 0;
  let most = 0;
  const asked = [];
  const squad = new SquadBuilds({ get: async (request) => {
    asked.push(request);
    running++;
    most = Math.max(most, running);
    await new Promise((resolve) => setImmediate(resolve));
    running--;
    if (request.championId === 3) throw new Error('down');
    return { id: request.championId };
  } }, { now: () => 0 });
  const options = { mode: 'aram', tier: 'emerald_plus' };
  const players = [1, 2, 3, 4, 5].map((championId) => ({ championId, alias: `C${championId}`, lane: 'top' }));
  for (const player of players) assert.equal(squad.get(player, options), null);
  for (const player of players) squad.get(player, options);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(most, 2);
  assert.equal(asked.length, 5);
  assert.equal(asked[0].lane, null);
  assert.deepEqual(squad.get(players[0], options), { id: 1 });
  assert.equal(squad.get(players[2], options), null);
  assert.equal(squad.get({ championId: null }, options), null);
  // A site that was down is not asked again right away.
  assert.equal(asked.length, 5);
});

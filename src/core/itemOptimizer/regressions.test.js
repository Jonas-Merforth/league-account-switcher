import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shoppingList } from './advice.js';
import { BUILD_RETRY_MS, BuildDataService } from './buildData.js';
import { baseline, contextAfter, evaluateBuild } from './engine.js';
import { GameLogStore } from './gameLog.js';
import { OptimizerServer } from './server.js';

const near = (actual, expected, tolerance = 1e-6) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
const split = (physical = 0, magic = 0) => ({ physical, magic, true: 0 });
const none = () => ({ physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } });
const items = {
  1: { name: 'Tome', cost: 400, part: true, stats: { ap: 20 }, from: [] },
  2: { name: 'Chapter', cost: 1200, part: true, stats: { ap: 40 }, from: [1] },
  3: { name: 'Ashes', cost: 900, part: true, stats: { ap: 30 }, from: [1] },
  10: { name: 'Torch', cost: 2800, finished: true, stats: { ap: 80 }, from: [2, 3] },
  11: { name: 'Cutter', cost: 3000, finished: true, stats: { ad: 30, armorPenPct: 0.35 }, from: [] },
  12: { name: 'Bleeder', cost: 3000, finished: true, stats: {}, from: [] }
};
const item = (id, effects = []) => ({ id, name: items[id].name, cost: items[id].cost, stats: items[id].stats, effects, groups: [], complete: true });
const context = (owned, extra = {}) => ({
  items, tracked: true, apLean: 0, sustain: [], role: 'marksman',
  me: { level: 11, owned: owned.map((entry) => entry.id), items: new Map(owned.map((entry) => [entry.id, entry])), uniques: new Set(), groups: new Map(), apAmp: 0, ranged: true, front: false,
    ad: 200, ap: 0, bonusAd: 100, crit: 0, critDamage: 1.75, attackSpeedBonus: 0, haste: 0, armor: 80, mr: 40, hp: 2000, bonusArmor: 0, bonusMr: 0, bonusHp: 0, pen: none() },
  outgoing: [{ name: 'Garen', attack: split(4000), ability: split(), other: split(0, 1000), raw: { attack: split(8000), ability: split(), other: split(0, 1500) },
    attackHits: 400, abilityHits: 0, burnSeconds: 0, ultimates: 0, armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 0 }],
  incoming: [], outgoingTotal: 5000, incomingTotal: 0, gameOutgoing: 5000, healingReceived: 0, attackShare: 0.8, fightSeconds: 100, ...extra
});

test('the build after a change deals exactly what the change promised', () => {
  const now = context([]);
  const after = contextAfter({ add: [item(11)] }, now);
  near(baseline(after).total, after.outgoingTotal, 1e-3);
  near(after.outgoingTotal / baseline(now).total - 1, evaluateBuild({ add: [item(11)] }, now).offense.gain);
});

test('a sold item takes what it really dealt, never more than there was', () => {
  const bleeder = item(12, [{ kind: 'onHit', school: 'magic', base: 60, apRatio: 0 }]);
  // The estimate over 400 attacks would be far more than all item damage.
  near(evaluateBuild({ remove: [bleeder] }, context([bleeder])).offense.gain, -1000 / 5000, 1e-3);
  // The tracker labelled 600 of it.
  near(evaluateBuild({ remove: [bleeder] }, context([bleeder], { itemDamage: { 12: 600 } })).offense.gain, -600 / 5000, 1e-3);
});

test('selling one of two Wounds items keeps the Wounds', () => {
  const wounds = [{ kind: 'wounds', percent: 0.4, unique: 'wounds' }];
  const [first, second] = [item(12, wounds), item(10, wounds)];
  const sustain = [{ name: 'Garen', unwounded: 5000, shieldAbsorbed: 0, presence: 1, attackPresence: 0 }];
  near(evaluateBuild({ remove: [first] }, context([first, second], { sustain })).offense.gain, 0);
  assert.ok(evaluateBuild({ remove: [first] }, context([first], { sustain })).offense.gain < -0.1);
});

test('one owned part pays for one item only', () => {
  // The owned Tome goes into the Chapter (800 left). The Ashes need a new one.
  const cheap = shoppingList({ id: 10, owned: [1], gold: 1300, items });
  assert.deepEqual([cheap.buy, cheap.cost], [[2, 1], 800 + 400]);
  const both = shoppingList({ id: 10, owned: [1], gold: 1700, items });
  assert.deepEqual([both.buy, both.cost], [[2, 3], 1700]);
});

test('sites that are down are asked again after a pause, not at every look', async () => {
  let asked = 0;
  let now = 1_000_000;
  const service = new BuildDataService({ cache: { read: () => null, write() {} }, now: () => now, fetchJson: async () => { asked++; throw new Error('down'); } });
  const request = { championId: 103, alias: 'Ahri', lane: 'middle', mode: 'ranked', tier: 'emerald_plus' };
  await assert.rejects(service.get(request), /unavailable/);
  const first = asked;
  for (let look = 0; look < 5; look++) await assert.rejects(service.get(request), /unavailable/);
  assert.equal(asked, first);
  now += BUILD_RETRY_MS + 1;
  await assert.rejects(service.get(request), /unavailable/);
  assert.ok(asked > first);
});

test('after a reconnect the totals keep counting', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optimizer-parts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new GameLogStore(root);
  const [first, second] = ['2026-12-01T10-00-00.000Z-aaaaaaaa', '2026-12-01T10-20-00.000Z-bbbbbbbb'];
  const moment = (time, names) => ({ time, tracked: { profile: { deaths: [], game: { fightSeconds: 50, items: { 12: 100 }, incoming: [],
    outgoing: names.map(([name, amount]) => ({ name, attack: split(amount), ability: split(), other: split(), attackHits: 10 })) } } } });
  store.write(first, { version: 1, points: [{ t: 10, dealt: [0, 0, 0], taken: [0, 0, 0] }], visits: [], end: moment(600, [['Garen', 1000], ['Lux', 500]]) });
  store.write(second, { version: 1, points: [{ t: 700, dealt: [200, 0, 0], taken: [0, 0, 0] }], visits: [moment(710, [['Garen', 200]])], end: moment(900, [['Garen', 700], ['Zed', 300]]) });
  const game = store.readGame([first, second]);
  const amounts = (entry) => entry.tracked.profile.game.outgoing.map((party) => [party.name, party.attack.physical]);
  assert.deepEqual(amounts(game.visits[0]), [['Garen', 1200], ['Lux', 500]]);
  assert.deepEqual(amounts(game.end), [['Garen', 1700], ['Zed', 300], ['Lux', 500]]);
  assert.equal(game.end.tracked.profile.game.fightSeconds, 100);
  assert.equal(game.end.tracked.profile.game.items[12], 200);
  assert.deepEqual(game.points.map((point) => point.dealt[0]), [0, 1700]);
});

test('a transformed champion keeps its name, and one missed look is not the end of the game', async () => {
  let live = { champion: 'Gnar', time: 100 };
  const server = new OptimizerServer({ pageDirectory: '.', builds: {}, staticData: { get: async () => ({ champions: [{ id: 150, alias: 'Gnar', name: 'Gnar', roles: [] }] }) },
    readGame: async () => {
      if (!live) throw new Error('timed out');
      return { gameData: { gameMode: 'CLASSIC', gameTime: live.time }, activePlayer: { riotId: 'a#1' },
        allPlayers: [{ riotId: 'a#1', team: 'ORDER', championName: live.champion, rawChampionName: `game_character_displayname_${live.champion.replace(' ', '')}`, items: [] }] };
    } });
  const look = async () => { server.live.at = 0; return server.liveState(); };
  await look();
  await look();
  live = { champion: 'Mega Gnar', time: 104 };
  assert.equal((await look()).me.championId, 150);
  live = null;
  assert.equal((await look()).inGame, true);
  server.live.seen -= 20_000;
  assert.equal((await look()).inGame, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compactGame, compactNumbers, GameLog, GameLogStore, matchResult, restoreGame } from './gameLog.js';
import { acquisitions, gradeOf, profileBetween, reviewGame, reviewSummary } from './review.js';

const split = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage });
const item = (name, cost, stats, extra = {}) => ({ name, cost, sell: Math.round(cost * 0.7), finished: true, aram: true, rift: true, stats, from: [], ...extra });
const data = {
  champions: [{ id: 51, alias: 'Caitlyn', name: 'Caitlyn', roles: ['marksman'] }, { id: 86, alias: 'Garen', name: 'Garen', roles: ['fighter', 'tank'] }],
  items: {
    1: { name: 'Pickaxe', cost: 900, finished: false, part: true, stats: { ad: 25 }, from: [] },
    2: { name: 'Sword', cost: 350, finished: false, part: true, stats: { ad: 10 }, from: [] },
    10: item('Great Blade', 3000, { ad: 80 }, { from: [1, 1] }),
    11: item('Weak Blade', 3000, { ad: 15 }, { from: [2] }),
    12: item('Cutter', 3000, { ad: 30, armorPenPct: 0.35 }),
    20: { name: 'Boots', cost: 1100, boots: true, finished: false, stats: {}, from: [] }
  },
  effectValues: {}, itemGroups: {}, effectsLoaded: true
};
const build = { items: [10, 11, 12].map((id) => ({ id, pickRate: 20, winRate: 50, games: 900, slot: 1 })), slots: [], boots: [], starting: [] };

const liveGame = (time, items, extra = {}) => ({
  gameData: { gameMode: 'KIWI', mapNumber: 12, gameTime: time },
  activePlayer: { riotId: 'Secret Name#TAG', level: 9, currentGold: 500, championStats: { attackDamage: 150, abilityPower: 0, armor: 60, magicResist: 40, maxHealth: 1800,
    attackRange: 650, critChance: 0, critDamage: 175, somethingElse: 1, ...extra } },
  allPlayers: [
    { riotId: 'Secret Name#TAG', summonerName: 'Secret Name', championName: 'Caitlyn', rawChampionName: 'game_character_displayname_Caitlyn', team: 'ORDER', level: 9,
      items: items.map((itemID) => ({ itemID, displayName: 'x' })) },
    { riotId: 'Other Name#TAG', championName: 'Garen', rawChampionName: 'game_character_displayname_Garen', team: 'CHAOS', level: 10, items: [{ itemID: 12 }] }
  ]
});
const profile = (dealt, taken = dealt) => {
  const scope = { fightSeconds: dealt / 20, items: {},
    outgoing: [{ name: 'Garen', attack: split(dealt), ability: split(), other: split(), raw: { attack: split(dealt * 2), ability: split(), other: split() },
      attackHits: dealt / 100, abilityHits: 0, ultimates: 0, burnSeconds: 0, procs: { 6: 5, 10: 4, 15: 3, 30: 2, 60: 1 } }],
    incoming: [{ name: 'Garen', attack: split(taken), other: split(), raw: { attack: split(taken * 1.5), other: split() }, attackHits: 10, otherHits: 0 }] };
  return { window: 600, game: scope, recent: scope, deaths: [] };
};
const snapshot = (time, dealt) => ({ gameTime: time, role: { role: 'marksman', front: false },
  penetration: { enemies: [{ name: 'Garen', armor: 100, mr: 50, maxHealth: 3000, bonusHealth: 1000, dealt: { lots: 1 } }], advice: { buy: { id: 12, name: 'Cutter', gold: 3000 }, text: 'long' } },
  healing: { players: [] }, profile: profile(dealt) });

test('a game log keeps shopping trips, not names', () => {
  const log = new GameLog();
  let asked = 0;
  const look = (time, items) => log.sample(liveGame(time, items), () => { asked++; return snapshot(time, time * 10); });
  look(0, []);
  look(100, [2]);
  look(101, [2]);
  look(200, [2]);
  look(201, [2, 1]);
  look(205, [2, 1, 1]);
  look(400, [2, 10]);
  look(500, [2]); // Sold, which is no purchase.
  log.finish(() => snapshot(500, 5000));
  assert.deepEqual(log.visits.map((visit) => [visit.time, visit.before, visit.after]), [[200, [2], [2, 1, 1]], [205, [2, 1, 1], [2, 10]]]);
  // The state is the one right before the purchase.
  assert.equal(log.visits[0].game.gameData.gameTime, 200);
  assert.deepEqual(log.points.map((point) => point.t), [100, 200, 400, 500]);
  assert.deepEqual(log.points.at(-1).dealt, [5000, 0, 0]);
  assert.ok(asked < 10);
  const saved = JSON.stringify(log.data());
  assert.doesNotMatch(saved, /Secret|Other Name|somethingElse|long|lots/);
  assert.equal(log.empty, false);
  assert.equal(new GameLog().empty, true);
});

test('a saved moment turns back into what the engine reads', () => {
  const game = restoreGame(JSON.parse(JSON.stringify(compactGame(liveGame(300, [10])))));
  assert.equal(game.activePlayer.championStats.attackDamage, 150);
  const me = game.allPlayers.find((player) => player.riotId === game.activePlayer.riotId);
  assert.equal(me.championName, 'Caitlyn');
  assert.deepEqual(me.items, [{ itemID: 10 }]);
  assert.equal(restoreGame(null), null);
  assert.deepEqual(compactNumbers({ a: 1234.567, b: 0.123456, c: [NaN], d: 'x' }), { a: 1235, b: 0.123, c: [null], d: 'x' });
});

test('logs are written next to the recording, and parts of one game are joined', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'optimizer-logs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new GameLogStore(root);
  const [first, second] = ['2026-12-01T10-00-00.000Z-aaaaaaaa', '2026-12-01T10-20-00.000Z-bbbbbbbb'];
  store.write(second, { version: 1, points: [{ t: 700 }], visits: [{ time: 710 }], end: { time: 900 }, result: { players: [] } });
  store.write(first, { version: 1, points: [{ t: 10 }], visits: [{ time: 20 }], end: { time: 600 } });
  const game = store.readGame([second, first]);
  assert.deepEqual(game.visits.map((visit) => visit.time), [20, 710]);
  assert.equal(game.end.time, 900);
  assert.ok(game.result);
  assert.equal(store.has(first), true);
  assert.equal(store.has('2026-12-01T10-00-00.000Z-cccccccc'), false);
  assert.equal(store.has('../secret'), false);
  assert.equal(store.readGame(['../secret']), null);
  assert.throws(() => store.write('../secret', {}), /Unknown game/);
});

test('the result keeps champions and items only', () => {
  const result = matchResult({ gameDuration: 1500, participants: [{ championId: 51, teamId: 100, stats: { win: true, item0: 10, item1: 0, item2: 12 } }],
    participantIdentities: [{ player: { gameName: 'Secret' } }] }, { championNames: new Map([[51, 'Caitlyn']]) });
  assert.deepEqual(result, { duration: 1500, players: [{ championId: 51, champion: 'Caitlyn', team: 'ORDER', win: true, items: [10, 12] }] });
  assert.equal(matchResult({}), null);
});

test('an item counts from the trip that paid for a good part of it', () => {
  const visits = [{ time: 100, before: [], after: [2] }, { time: 200, before: [2], after: [2, 1] }, { time: 300, before: [2, 1], after: [2, 1, 1] },
    { time: 400, before: [2, 1, 1], after: [2, 10] }, { time: 500, before: [2, 10], after: [2, 10, 20] }];
  assert.deepEqual(acquisitions(visits, data.items), [{ id: 10, completed: 400, decided: 2 }]);
  assert.deepEqual([1, 0.93, 0.8, 0.5, 0.1].map(gradeOf), ['best', 'best', 'good', 'okay', 'poor']);
});

test('the time after a purchase is the difference between two moments', () => {
  const between = profileBetween(profile(9000, 3000), profile(4000, 3000));
  assert.equal(between.game.outgoing[0].attack.physical, 5000);
  assert.equal(between.game.outgoing[0].raw.attack.physical, 10000);
  assert.equal(between.game.outgoing[0].attackHits, 50);
  assert.equal(between.game.fightSeconds, 250);
  // Nothing new was taken, so nobody is left on that side.
  assert.deepEqual(between.game.incoming, []);
});

test('a review grades a purchase against the best item at that moment', () => {
  const moment = (time, items, dealt) => ({ time, game: compactGame(liveGame(time, items)), tracked: snapshot(time, dealt) });
  const visit = (time, before, after, dealt) => ({ ...moment(time, before, dealt), before, after });
  const log = { visits: [visit(60, [], [11], 200), visit(600, [11], [11, 10], 8000)], end: moment(1200, [11, 10], 20000), points: [], result: null };
  const review = reviewGame({ log, data, build });
  const [weak, great] = review.purchases;
  assert.equal(weak.grade, null);
  assert.equal(weak.site.pickRate, 20);
  // Later fights show what the first item was worth.
  assert.equal(weak.after.best.id, 10);
  assert.ok(weak.after.share < 0.5);
  assert.equal(great.grade, 'best');
  assert.equal(great.then.rank, 1);
  assert.equal(review.judged, 1);
  assert.equal(review.value, 1);
  assert.deepEqual(review.trips.map((trip) => trip.bought), [[11], [10]]);
  assert.deepEqual(review.whole.best.steps.map((step) => step.id).sort(), [10, 12]);
  assert.ok(review.whole.ahead.offense > 0.05);
  assert.equal(review.whole.incoming.attackers[0].name, 'Garen');
});

test('a game without an item log still gets a rough build', () => {
  const summary = { gameTime: 1500, dealt: { duration: 1400 }, penetration: { enemies: [{ name: 'Garen', armor: 220, mr: 60, maxHealth: 4000, bonusHealth: 1500 }] },
    scopes: { champion: { dealt: { targets: [{ kind: 'champion', name: 'Garen', amount: 20000, hits: 150, types: { physical: 19000, magic: 1000, true: 0 } }] },
      incoming: { attackers: [{ kind: 'champion', name: 'Garen', amount: 9000, hits: 60, attack: 4000, types: { physical: 9000, magic: 0, true: 0 } }] },
      meter: { total: { sources: [{ group: 'attack', amount: 15000 }, { group: 'ability', amount: 5000 }] } } } } };
  const review = reviewSummary({ summary, champion: data.champions[0], data, build, mode: 'aram' });
  assert.equal(review.rough, true);
  assert.equal(review.whole.best.steps[0].id, 12);
  assert.equal(review.whole.targets[0].armor, 220);
  assert.equal(reviewSummary({ summary: {}, champion: data.champions[0], data, build, mode: 'aram' }), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { DamageTracker, fightToShow } from './damageTracker.js';

const hit = (id, time, amount, extra = {}) => ({ id, time, amount, sourceId: 'me',
  targetKind: 'champion', damageType: 'physical', ...extra });

test('totals exclude minions; rolling window expires; fights split at the configured pause', () => {
  const t = new DamageTracker({ fightGap: 5 });
  t.add(hit('1', 1, 100));
  t.add(hit('2', 2, 50, { targetKind: 'neutral', damageType: 'magic', ability: 'Q' }));
  t.add(hit('3', 3, 1000, { targetKind: 'minion' }));
  t.add(hit('4', 7, 20, { damageType: 'true' }));
  t.add(hit('5', 8, 400, { sourceId: 'ally' }));
  assert.equal(t.add(hit('4', 7, 20)), false);
  const s = t.snapshot({ sourceId: 'me', now: 32 });
  assert.equal(s.total.total, 170);
  assert.deepEqual(s.total.types, { physical: 100, magic: 50, true: 20, unknown: 0 });
  assert.equal(s.last30.total, 20);
  assert.equal(s.last30.dps, 20 / 30);
  assert.equal(s.fights.length, 2);
  assert.equal(s.fights[0].dps, 150);
  assert.equal(s.fights[1].dps, null); // A single instant has no measurable duration.
  assert.equal(s.fights[1].active, false);
  assert.equal(t.snapshot({ sourceId: 'me', now: 40 }).last30.total, 0);
  assert.equal(t.snapshot({ sourceId: 'me', now: 40, target: 'champion' }).total.total, 120);
});

test('late starts remain partial; settings recompute intervals; resets isolate games', () => {
  const t = new DamageTracker();
  t.reset({ gameId: 'one', startedAt: 10 });
  t.add(hit('1', 11, 10)); t.add(hit('2', 17, 20, { damageType: 'unknown' }));
  assert.equal(t.snapshot({ sourceId: 'me', now: 18 }).fights.length, 1);
  t.setFightGap(5);
  const s = t.snapshot({ sourceId: 'me', now: 18 });
  assert.equal(s.fights.length, 2); assert.equal(s.partial, true);
  assert.equal(s.fights[1].active, true); assert.equal(s.last30.dps, 30 / 8);
  t.reset({ gameId: 'two' });
  assert.equal(t.snapshot({ sourceId: 'me', now: 0 }).total.dps, null);
  assert.equal(t.add(hit('1', 1, 5)), true);
});

test('malformed, reversed and over-limit events fail explicitly', () => {
  const t = new DamageTracker({ maxEvents: 2 });
  for (const patch of [{ amount: NaN }, { amount: -1 }, { time: Infinity }, { damageType: 'guessed' }]) {
    assert.throws(() => t.add(hit('bad', 1, 10, patch)));
  }
  t.add(hit('1', 2, 10));
  assert.throws(() => t.add(hit('2', 1, 10)), /ordered/);
  t.add(hit('2', 3, 10));
  assert.throws(() => t.add(hit('3', 4, 10)), /limit/);
  assert.throws(() => t.snapshot({ sourceId: 'me', now: 2 }), /clock/);
});

test('matches the recap window through respawn and starts a fresh champion fight', () => {
  const t = new DamageTracker({ fightGap: 8 });
  t.add(hit('before', 7, 1000, { packetTime: 97000 }));
  t.add(hit('start', 8, 50, { packetTime: 98000 }));
  t.add(hit('end', 13, 25, { packetTime: 103000 }));
  t.add(hit('delayed', 14, 30, { packetTime: 104000 }));
  t.add(hit('jungle', 15, 100, { packetTime: 105000, targetKind: 'neutral' }));
  const deathRecap = { time: 103000, duration: 5 };
  const state = { sourceId: 'me', now: 16, fightTarget: 'champion', deathRecap };
  const recap = t.snapshot({ ...state, nextFightAfter: 105000 });
  assert.equal(recap.total.total, 1205);
  assert.equal(recap.deathRecap.total, 75);
  assert.equal(recap.deathRecap.duration, 5);
  assert.equal(recap.deathRecap.dps, 15);
  t.add(hit('new fight', 17, 40, { packetTime: 107000 }));
  const next = t.snapshot({ ...state, now: 17, nextFightAfter: 105000 });
  assert.equal(next.deathRecap, null);
  assert.equal(next.fights.at(-1).total, 40);
});

test('uses server recap damage and hides captured source totals when a school disagrees', () => {
  const t = new DamageTracker();
  t.add(hit('burn', 14, 75.5, { packetTime: 14000, damageType: 'magic', ability: 'Burn' }));
  const deathRecap = { time: 15000, duration: 5, schools: { physical: 0, magic: 75.5, true: 0 },
    displayTypes: { physical: 0, magic: 76, true: 0 } };
  const state = { sourceId: 'me', now: 15, fightTarget: 'champion', deathRecap };
  const recap = t.snapshot(state).deathRecap;
  assert.equal(recap.total, 75.5);
  assert.equal(recap.displayTotal, 76);
  assert.deepEqual(recap.sources, [{ name: 'Burn', amount: 75.5 }]);

  const changed = { ...deathRecap, schools: { physical: 20, magic: 70.5, true: 0 },
    displayTypes: { physical: 20, magic: 71, true: 0 } };
  const mismatch = t.snapshot({ ...state, deathRecap: changed }).deathRecap;
  assert.equal(mismatch.total, 90.5);
  assert.equal(mismatch.dps, 18.1);
  assert.equal(mismatch.sourcesUnavailable, true);
  assert.deepEqual(mismatch.sources, []);
});

test('incoming champion hits advance the live fight clock without adding outgoing damage', () => {
  const t = new DamageTracker({ fightGap: 10 });
  const incoming = (id, time, sourceId, amount) => hit(id, time, amount, { incoming: true,
    sourceId, targetId: 1, packetTime: time * 1000 });
  const state = { sourceId: '1', target: 'champion', fightTarget: 'champion', estimateRecap: true,
    targetKinds: new Map([[2, 'champion'], [3, 'neutral']]) };
  t.add(incoming('shielded', 10, '2', 0));
  const opened = t.snapshot({ ...state, now: 12 });
  assert.equal(opened.fights[0].duration, 2);
  assert.equal(opened.fights[0].total, 0);
  t.add(hit('attack', 13, 80, { sourceId: '1', targetId: 2, packetTime: 13000 }));
  t.add(incoming('enemy', 19, '2', 25));
  t.add(incoming('neutral', 25, '3', 50));
  const live = t.snapshot({ ...state, now: 28 });
  assert.equal(live.fights[0].duration, 18);
  assert.equal(live.fights[0].total, 80);
  assert.equal(live.total.total, 80);
  assert.equal(live.last30.total, 80);
  const expired = t.snapshot({ ...state, now: 30 });
  assert.equal(expired.fights[0].active, false);
  // The pause that closed the fight is not part of it.
  assert.equal(expired.fights[0].duration, 9);
});

test('other incoming damage can connect champion exchanges without starting fights on its own', () => {
  const t = new DamageTracker({ fightGap: 10 });
  const state = { sourceId: '1', estimateRecap: true, fightTarget: 'champion',
    targetKinds: new Map([[2, 'champion']]) };
  const incoming = (time) => t.add(hit(String(time), time, 15, {
    incoming: true, sourceId: '3', targetId: 1, packetTime: time * 1000 }));
  incoming(1);
  incoming(11);
  assert.deepEqual(t.snapshot({ ...state, now: 12 }).fights, []);
  t.add(hit('attack', 14, 80, { sourceId: '1', targetId: 2, packetTime: 14000 }));
  incoming(22);
  t.add(hit('farm', 23, 90, { sourceId: '1', targetId: 3, targetKind: 'unclassified', packetTime: 23000 }));
  const quiet = t.snapshot({ ...state, now: 25 });
  assert.equal(quiet.fights[0].active, false);
  assert.equal(quiet.fights[0].start, 11);
  const marker = { time: 30, packetTime: 30000 };
  const joined = t.snapshot({ ...state, now: 31, fightMarkers: [marker] });
  assert.equal(joined.fights.length, 1);
  assert.equal(joined.fights[0].duration, 20);
  assert.equal(joined.fights[0].total, 80);
  assert.equal(joined.total.total, 170);
  assert.equal(joined.incoming.total, 45);
});

test('incoming prelude cannot clear a recap or reach back through respawn', () => {
  const t = new DamageTracker();
  const state = { sourceId: '1', estimateRecap: true, now: 28,
    deathRecap: { time: 20000, duration: 12.34 }, nextFightAfter: 24000 };
  for (const time of [19, 25]) {
    t.add(hit(String(time), time, 10, { incoming: true, sourceId: '3', targetId: 1, packetTime: time * 1000 }));
  }
  assert.equal(t.snapshot(state).deathRecap.duration, 12.34);
  const next = t.snapshot({ ...state, fightMarkers: [{ time: 27, packetTime: 27000 }] });
  assert.equal(next.deathRecap, null);
  assert.equal(next.fights.at(-1).start, 25);
});

test('long fights start on the first event still inside the rolling recap window', () => {
  const t = new DamageTracker();
  for (const time of [5, 12, 21, 30, 39, 48, 54]) t.add(hit(String(time), time, 10));
  const latest = (now) => t.snapshot({ sourceId: 'me', estimateRecap: true, now }).fights.at(-1);
  assert.equal(latest(55).duration, 43);
  assert.equal(latest(57).total, 60);
  assert.equal(latest(57.1).start, 21);
  assert.equal(latest(57.1).total, 50);
});

test('an ultimate or summoner spell opens the fight like Death Recap', () => {
  const t = new DamageTracker({ fightGap: 10 });
  const add = (time, sourceId, targetId, amount = 10) => t.add(hit(`${time}`, time, amount, { sourceId: String(sourceId), targetId,
    incoming: targetId === 1, packetTime: time * 1000 }));
  const cast = (time, sourceId) => ({ time, sourceId, packetTime: time * 1000 });
  const state = { sourceId: '1', estimateRecap: true, fightTarget: 'champion', now: 52,
    targetKinds: new Map([[2, 'champion'], [3, 'champion'], [4, 'champion']]) };
  const latest = (fightCasts, extra = {}) => t.snapshot({ ...state, ...extra, fightCasts }).fights.at(-1);
  add(27, 1, 2, 70);
  add(34, 2, 1);
  add(46, 1, 3, 40);
  add(50, 2, 1);
  assert.equal(latest([]).start, 46);
  // The caster hits the player later, so its spell counts and the player's
  // hits since then count towards the total. The spell does not link the
  // earlier fight, even though that one ended seconds before.
  assert.equal(latest([cast(35, 2)]).start, 35);
  assert.equal(latest([cast(35, 2)]).total, 40);
  assert.equal(latest([cast(26.5, 2)]).total, 110);
  assert.equal(latest([cast(40, 1)]).start, 40);
  // An enemy who never lands a hit, or a cast over 20 seconds earlier, does not.
  assert.equal(latest([cast(35, 4)]).start, 46);
  assert.equal(latest([cast(25.9, 2)]).start, 46);
  // Nor does a cast from before the respawn.
  const respawn = { deathRecap: { time: 36000, duration: 5 }, nextFightAfter: 42000 };
  assert.equal(latest([cast(41, 2)], respawn).start, 46);
  assert.equal(latest([cast(43, 2)], respawn).start, 43);
});

test('a cast cannot stretch the fight past the 45-second recap limit', () => {
  const t = new DamageTracker({ fightGap: 10 });
  for (const time of [30, 38, 46, 54, 62, 68]) t.add(hit(String(time), time, 10));
  const latest = (time) => t.snapshot({ sourceId: 'me', estimateRecap: true, now: 70,
    fightCasts: [{ time, sourceId: 'me', packetTime: time * 1000 }] }).fights.at(-1);
  assert.equal(latest(24).start, 30);
  assert.equal(latest(26).start, 26);
});

test('damage taken is split by attacker and school and counts every source like League', () => {
  const t = new DamageTracker();
  const taken = (id, time, sourceId, schools, extra = {}) => hit(id, time,
    Object.values(schools).reduce((sum, value) => sum + value, 0),
    { incoming: true, sourceId, targetId: 1, schools, ...extra });
  t.add(taken('blocked', 1, '2', { physical: 0 }));
  t.add(taken('auto', 2, '2', { physical: 100 }));
  t.add(taken('spell', 3, '3', { magic: 150, true: 20 }));
  t.add(taken('ignite', 4, '2', { true: 30 }));
  t.add(taken('turret', 5, '9', { physical: 300 }));
  t.add(taken('ally', 6, '3', { magic: 999 }, { targetId: 4 }));
  t.add(hit('mine', 7, 60, { sourceId: '1', targetId: 2 }));
  const state = { sourceId: '1', now: 10, targetKinds: new Map([[2, 'champion'], [3, 'champion']]) };

  const received = t.snapshot({ ...state, target: 'champion' }).incoming;
  assert.equal(received.total, 600);
  assert.equal(received.hits, 4); // The fully blocked hit is not counted.
  assert.equal(received.dps, 60);
  assert.deepEqual(received.types, { physical: 400, magic: 150, true: 50, unknown: 0 });
  assert.deepEqual(received.attackers.map(({ id, kind, amount, hits, types }) => [id, kind, amount, hits, types]), [
    ['9', 'unclassified', 300, 1, { physical: 300, magic: 0, true: 0, unknown: 0 }],
    ['3', 'champion', 170, 1, { physical: 0, magic: 150, true: 20, unknown: 0 }],
    ['2', 'champion', 130, 2, { physical: 100, magic: 0, true: 30, unknown: 0 }]
  ]);
  // The target filter only applies to the player's own damage.
  assert.deepEqual(t.snapshot({ ...state, target: 'all' }).incoming, received);
});

test('damage dealt is split by target and follows the target filter', () => {
  const t = new DamageTracker();
  t.add(hit('a', 1, 100, { sourceId: '1', targetId: 2 }));
  t.add(hit('b', 2, 40, { sourceId: '1', targetId: 3, schools: { magic: 30, true: 10 } }));
  t.add(hit('c', 3, 60, { sourceId: '1', targetId: 2, damageType: 'magic' }));
  t.add(hit('d', 4, 500, { sourceId: '1', targetId: 9, targetKind: 'unclassified' }));
  t.add(hit('e', 5, 999, { sourceId: '7', targetId: 2 }));
  const state = { sourceId: '1', now: 10, targetKinds: new Map([[2, 'champion'], [3, 'champion']]) };
  const champions = t.snapshot({ ...state, target: 'champion' }).dealt;
  assert.equal(champions.total, 200);
  assert.equal(champions.total, t.snapshot({ ...state, target: 'champion' }).total.total);
  assert.deepEqual(champions.targets.map(({ id, kind, amount, hits, types }) => [id, kind, amount, hits, types]), [
    ['2', 'champion', 160, 2, { physical: 100, magic: 60, true: 0, unknown: 0 }],
    ['3', 'champion', 40, 1, { physical: 0, magic: 30, true: 10, unknown: 0 }]
  ]);
  const all = t.snapshot({ ...state, target: 'all' }).dealt;
  assert.equal(all.total, 700);
  assert.deepEqual(all.targets.map(({ id, kind }) => [id, kind]), [['9', 'unclassified'], ['2', 'champion'], ['3', 'champion']]);
});

test('combat markers bridge measured hits and respect the recording and respawn boundaries', () => {
  const t = new DamageTracker({ fightGap: 10 });
  t.reset({ gameId: 'live', startedAt: 4 });
  t.add(hit('first', 9, 40, { packetTime: 9000 }));
  t.add(hit('second', 24, 80, { packetTime: 24000 }));
  const fightMarkers = [3, 5, 17, 26, 35].map(time => ({ time, packetTime: time * 1000 }));
  const state = { sourceId: 'me', estimateRecap: true, now: 30, fightMarkers };
  const live = t.snapshot(state);
  assert.equal(live.fights.length, 1);
  assert.equal(live.fights[0].duration, 25);
  assert.equal(live.fights[0].total, 120);
  assert.equal(live.fights[0].hits, 2);
  assert.equal(live.total.total, 120);
  const recap = { ...state, deathRecap: { time: 25000, duration: 11 }, nextFightAfter: 30000 };
  assert.equal(t.snapshot(recap).deathRecap.duration, 11);
  const next = t.snapshot({ ...recap, now: 37 });
  assert.equal(next.deathRecap, null);
  assert.equal(next.fights.at(-1).start, 35);
  assert.equal(next.fights.at(-1).total, 0);
});

test('the live estimate caps its damage window and switches out of recap on incoming combat', () => {
  const t = new DamageTracker({ fightGap: 10 });
  const state = { sourceId: '1', estimateRecap: true, fightTarget: 'champion',
    targetKinds: new Map([[2, 'champion']]) };
  for (let time = 5; time <= 54; time += 7) {
    t.add(hit(String(time), time, 10, { sourceId: '1', targetId: 2, packetTime: time * 1000 }));
  }
  const active = t.snapshot({ ...state, now: 55 }).fights.at(-1);
  assert.equal(active.start, 12);
  assert.equal(active.duration, 43);
  assert.equal(active.total, 70);
  const deathRecap = { time: 55000, duration: 41 };
  t.add(hit('late', 56, 10, { sourceId: '1', targetId: 2, packetTime: 56000 }));
  assert.equal(t.snapshot({ ...state, deathRecap, nextFightAfter: 57000, now: 57 }).deathRecap.duration, 41);
  t.add(hit('new incoming', 58, 50, { sourceId: '2', targetId: 1, incoming: true, packetTime: 58000 }));
  const renewed = t.snapshot({ ...state, deathRecap, nextFightAfter: 57000, now: 59 });
  assert.equal(renewed.deathRecap, null);
  assert.equal(renewed.fights.at(-1).duration, 1);
  assert.equal(renewed.fights.at(-1).total, 0);
});

test('the fight on screen and a Death Recap say who hit the player', () => {
  const tracker = new DamageTracker({ fightGap: 10 });
  tracker.reset({ gameId: 'taken', startedAt: 0 });
  const hit = (id, time, sourceId, amount) => tracker.add({ id, time, packetTime: time * 1000, incoming: true, sourceId, targetId: 1, amount,
    schools: { physical: amount }, targetKind: 'unclassified', ability: null });
  hit('early', 10, '9', 400);
  hit('a', 100, '9', 300);
  hit('minion', 102, '77', 50);
  hit('b', 104, '8', 700);
  const targetKinds = new Map([[9, 'champion'], [8, 'champion']]);
  const options = { sourceId: '1', now: 105, target: 'champion', targetKinds, estimateRecap: true };
  const live = tracker.snapshot(options);
  // Only the latest fight carries it, and earlier fights stay out of it.
  assert.equal(live.fights[0].taken, undefined);
  assert.deepEqual(live.fights.at(-1).taken.attackers.map((row) => [row.id, row.kind, row.amount]),
    [['8', 'champion', 700], ['9', 'champion', 300], ['77', 'unclassified', 50]]);
  assert.equal(live.fights.at(-1).taken.total, 1050);
  // The recap window ends with the killing blow and starts where League says.
  const recap = tracker.snapshot({ ...options, deathRecap: { time: 104_000, duration: 3, schools: { physical: 0, magic: 0, true: 0 } } }).deathRecap;
  assert.deepEqual(recap.taken.attackers.map((row) => [row.id, row.amount]), [['8', 700], ['77', 50]]);
});

test('a poke the player never answers keeps the last real fight or the Death Recap', () => {
  const tracker = new DamageTracker({ fightGap: 10 });
  tracker.reset({ gameId: 'poke', startedAt: 0 });
  const add = (id, time, amount, incoming) => tracker.add({ id, time, packetTime: time * 1000, incoming, sourceId: incoming ? '9' : '1', targetId: incoming ? 1 : 9,
    amount, schools: { physical: amount }, targetKind: 'champion', ability: null });
  const options = { sourceId: '1', target: 'champion', targetKinds: new Map([[9, 'champion']]), estimateRecap: true };
  add('mine', 20, 500, false);
  add('theirs', 22, 300, true);
  add('poke', 60, 80, true);
  // While the poke is running, it is the current fight.
  assert.equal(fightToShow(tracker.snapshot({ ...options, now: 62 }).fights).total, 0);
  const after = fightToShow(tracker.snapshot({ ...options, now: 90 }).fights);
  assert.deepEqual([after.total, after.duration, after.taken.total], [500, 2, 300]);
  // The same after a death: the recap comes back once the poke is over.
  const deathRecap = { time: 22_000, duration: 5, schools: { physical: 500, magic: 0, true: 0 } };
  assert.equal(tracker.snapshot({ ...options, now: 62, deathRecap, nextFightAfter: 40_000 }).deathRecap, null);
  assert.equal(tracker.snapshot({ ...options, now: 90, deathRecap, nextFightAfter: 40_000 }).deathRecap.total, 500);
  add('back', 100, 50, false);
  assert.equal(tracker.snapshot({ ...options, now: 130, deathRecap, nextFightAfter: 40_000 }).deathRecap, null);
  assert.equal(fightToShow([]), null);
});

test('a Death Recap uses League’s attacker list and finds hits just outside its window', () => {
  const tracker = new DamageTracker();
  tracker.reset({ gameId: 'edges', startedAt: 0 });
  const hit = (id, packetTime, amount) => tracker.add({ id, time: packetTime / 1000, packetTime, sourceId: '1', targetId: 9, amount,
    schools: { magic: amount }, targetKind: 'champion', ability: id });
  hit('early', 9_985, 100);
  hit('inside', 12_000, 40);
  const recap = (magic, attackers) => tracker.snapshot({ sourceId: '1', now: 16, target: 'champion', targetKinds: new Map([[9, 'champion'], [8, 'champion']]), estimateRecap: true,
    nextFightAfter: Infinity, deathRecap: { time: 15_000, duration: 5, schools: { physical: 0, magic, true: 0 }, attackers } }).deathRecap;
  // The first hit lies 15 ms before the window, and League counts it.
  assert.deepEqual(recap(140).sources.map((source) => source.name), ['early', 'inside']);
  // A list that does not add up to League's totals is still not shown.
  assert.equal(recap(175).sourcesUnavailable, true);
  const { taken } = recap(140, [{ id: 8, schools: { physical: 10, magic: 0, true: 0 } }, { id: 9, schools: { physical: 0, magic: 90, true: 5 } },
    { id: 77, schools: { physical: 20, magic: 0, true: 0 } }, { id: 5, schools: { physical: 0, magic: 0, true: 0 } }]);
  assert.deepEqual(taken.attackers.map((row) => [row.id, row.kind, row.amount]), [['9', 'champion', 95], ['77', 'unclassified', 20], ['8', 'champion', 10]]);
  assert.deepEqual([taken.total, taken.types.magic], [125, 90]);
});

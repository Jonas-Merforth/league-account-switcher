import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nextObjectives, readObjectives } from './objectives.js';
import { DamageRecorder } from './damageRecorder.js';

const START = { EventName: 'GameStart', EventTime: 0 };
// Team 100 is yours. The killer's name says its team here.
const teamOf = (name) => ({ blue: 100, red: 200 })[String(name).split(' ')[0]] ?? null;
const rift = (events, gameTime, more = {}) => nextObjectives({ events: [START, ...events], gameTime, gameMode: 'CLASSIC', mapNumber: 11, teamOf, myTeam: 'ORDER', ...more });
const dragon = (EventTime, DragonType, KillerName = 'blue jungler') => ({ EventName: 'DragonKill', EventTime, DragonType, KillerName });

test('counts down to dragon, five minutes after each kill, and counts dragons for both teams', () => {
  const opening = rift([], 100);
  assert.deepEqual(opening.dragon, { kind: 'elemental', at: 300, in: 200, up: false, counts: { ally: 0, enemy: 0 }, element: null, soul: null, soulPoint: [] });
  assert.equal(rift([], 320).dragon.up, true);
  const later = rift([dragon(340, 'Fire'), dragon(700, 'Air', 'red jungler')], 710);
  assert.equal(later.dragon.at, 1000);
  assert.deepEqual(later.dragon.counts, { ally: 1, enemy: 1 });
  // From the enemy's side the same list reads the other way round.
  assert.deepEqual(rift([dragon(340, 'Fire'), dragon(700, 'Air', 'red jungler'), dragon(1100, 'Earth', 'red jungler')], 1110, { myTeam: 'CHAOS' }).dragon.counts, { ally: 2, enemy: 1 });
});

test('names the soul once three dragons are taken, then waits for the Elder Dragon', () => {
  const three = [dragon(340, 'Fire'), dragon(700, 'Air'), dragon(1100, 'Water'), dragon(1500, 'Water', 'red jungler')];
  const point = rift(three, 1510).dragon;
  assert.deepEqual(point.soulPoint, ['ally']);
  // From the third dragon on every dragon has its element, and so does the soul.
  assert.equal(point.element, 'Ocean');
  assert.equal(point.soul, null);

  const soul = rift([...three, dragon(1850, 'Water')], 1900).dragon;
  assert.deepEqual(soul.soul, { side: 'ally', element: 'Ocean' });
  assert.deepEqual(soul.soulPoint, []);
  assert.equal(soul.kind, 'elder');
  assert.equal(soul.at, 1850 + 360);
  assert.equal(soul.element, null);
  const again = rift([...three, dragon(1850, 'Water'), dragon(2300, 'Elder', 'red jungler')], 2310).dragon;
  assert.equal(again.at, 2660);
  // An Elder does not count toward a soul.
  assert.deepEqual(again.counts, { ally: 4, enemy: 1 });
});

test('takes the dragon’s team from the assists when the killer’s name says nothing', () => {
  const event = { ...dragon(340, 'Fire', 'someone'), Assisters: ['red support'] };
  assert.deepEqual(rift([event], 350).dragon.counts, { ally: 0, enemy: 1 });
  assert.deepEqual(rift([dragon(340, 'Fire', 'someone')], 350).dragon.counts, { ally: 0, enemy: 0, unknown: 1 });
});

test('shows Voidgrubs, then the Herald, then Baron in the shared pit', () => {
  const grub = (EventTime) => ({ EventName: 'HordeKill', EventTime, KillerName: 'red jungler' });
  assert.deepEqual(rift([], 450).pit, { kind: 'grubs', left: 3, leaves: 885, at: 480, in: 30, up: false });
  assert.deepEqual(rift([grub(500), grub(503)], 510).pit, { kind: 'grubs', left: 1, leaves: 885, at: 480, in: 0, up: true });
  assert.equal(rift([grub(500), grub(503), grub(506)], 510).pit.kind, 'herald');
  // Voidgrubs nobody took leave before the Herald comes.
  assert.deepEqual(rift([], 890).pit, { kind: 'herald', leaves: 1185, at: 900, in: 10, up: false });
  const herald = { EventName: 'HeraldKill', EventTime: 950, KillerName: 'blue jungler' };
  assert.deepEqual(rift([herald], 1000).pit, { kind: 'baron', at: 1200, in: 200, up: false });
  assert.equal(rift([], 1190).pit.kind, 'baron');
  const baron = { EventName: 'BaronKill', EventTime: 1300, KillerName: 'blue jungler' };
  assert.deepEqual(rift([herald, baron], 1301).pit, { kind: 'baron', at: 1660, in: 359, up: false });
});

test('says whose inhibitor and nexus turret come back, and where', () => {
  const inhib = (EventTime, name) => ({ EventName: 'InhibKilled', EventTime, InhibKilled: name });
  const events = [{ EventName: 'TurretKilled', EventTime: 1500, TurretKilled: 'Turret_TChaos_L1_P5_342097928_0' }, inhib(1520, 'Inhib_TChaos_L0_P1_2116220407_0'),
    inhib(1600, 'Inhib_TOrder_L1_P1_2786523670_0'), { EventName: 'TurretKilled', EventTime: 1610, TurretKilled: 'Turret_TOrder_L2_P3_1509986696_0' }];
  assert.deepEqual(rift(events, 1620).structures, [
    { kind: 'nexusTurret', side: 'enemy', lane: null, at: 1680, in: 60 },
    { kind: 'inhibitor', side: 'enemy', lane: 'Bot', at: 1820, in: 200 },
    { kind: 'inhibitor', side: 'ally', lane: 'Mid', at: 1900, in: 280 }
  ]);
  // Back once League says so.
  const back = { EventName: 'InhibRespawned', EventTime: 1820.2, InhibRespawned: 'Inhib_TChaos_L0_P1_2116220407_0' };
  assert.deepEqual(rift([...events, back], 1830).structures.map((entry) => entry.side), ['ally']);
});

test('ARAM Mayhem only has inhibitors, back after 4:10', () => {
  const game = (events, gameTime) => nextObjectives({ events: [START, ...events], gameTime, gameMode: 'KIWI', mapNumber: 12, teamOf, myTeam: 200 });
  assert.deepEqual(game([], 300), { structures: [] });
  const down = { EventName: 'InhibKilled', EventTime: 600, InhibKilled: 'Inhib_TOrder_L1_P1_196971597_0' };
  assert.deepEqual(game([down], 700).structures, [{ kind: 'inhibitor', side: 'enemy', lane: null, at: 850, in: 150 }]);
  // A respawn at another time means the rules changed.
  assert.equal(game([down, { EventName: 'InhibRespawned', EventTime: 900, InhibRespawned: 'Inhib_TOrder_L1_P1_196971597_0' }], 901), null);
});

test('says nothing for other modes, a game that is over, or kills that do not fit the rules', () => {
  const at = (gameMode, mapNumber, events = []) => nextObjectives({ events: [START, ...events], gameTime: 600, gameMode, mapNumber, teamOf, myTeam: 100 });
  for (const [mode, map] of [['SWIFTPLAY', 11], ['URF', 11], ['PRACTICETOOL', 11], ['ARAM', 12], ['CHERRY', 30], ['CLASSIC', 12]]) assert.equal(at(mode, map), null, mode);
  assert.equal(at('CLASSIC', 11, [{ EventName: 'GameEnd', EventTime: 599 }]), null);
  assert.equal(at('CLASSIC', 11, [dragon(150, 'Fire')]), null);
  assert.equal(at('CLASSIC', 11, [{ EventName: 'BaronKill', EventTime: 500, KillerName: 'blue jungler' }]), null);
  // A list without its beginning may miss kills.
  assert.equal(nextObjectives({ events: [dragon(340, 'Fire')], gameTime: 600, gameMode: 'CLASSIC', mapNumber: 11, teamOf, myTeam: 100 }), null);
  assert.equal(nextObjectives({ events: [START], gameTime: 600, gameMode: 'CLASSIC', mapNumber: 11, teamOf, myTeam: null }), null);
});

test('reads one Live Client answer, with hidden names and names both teams share', () => {
  const players = [
    { riotId: 'Player One#EUW', summonerName: 'Player One#EUW', championName: 'Vi', team: 'ORDER' },
    // Players who hide their name are listed by champion.
    { riotId: '#', summonerName: 'Sejuani', championName: 'Sejuani', team: 'CHAOS' },
    { riotId: 'Twin#1', summonerName: 'Twin#1', championName: 'Ashe', team: 'ORDER' },
    { riotId: 'Twin#2', summonerName: 'Twin#2', championName: 'Jinx', team: 'CHAOS' }
  ];
  const data = (Events) => ({ gameData: { gameTime: 1500, gameMode: 'CLASSIC', mapNumber: 11 }, activePlayer: { riotId: 'Player One#EUW' }, allPlayers: players, events: { Events: [START, ...Events] } });
  // A recording that starts at 25 minutes still gets every kill from the list.
  const { dragon: next } = readObjectives(data([dragon(340, 'Fire', 'Sejuani'), dragon(700, 'Air', 'Player One'), dragon(1100, 'Water', 'Twin')]));
  assert.deepEqual(next.counts, { ally: 1, enemy: 1, unknown: 1 });
  assert.equal(next.element, 'Ocean');
  assert.equal(readObjectives({ ...data([]), activePlayer: { riotId: 'Someone#EUW' } }), null);
  assert.equal(readObjectives(null), null);
});

test('the recorder shows the next objectives only while the game runs', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'objectives-'));
  let gameTime = 330, events = [START], capture;
  const recorder = new DamageRecorder({ directory: root, leaguePath: () => root, readSpellNames: async () => [],
    readGame: async () => ({ gameData: { gameTime, gameMode: 'CLASSIC', mapNumber: 11 }, activePlayer: { riotId: 'Player One#EUW' },
      allPlayers: [{ riotId: 'Player One#EUW', championName: 'Vi', team: 'ORDER' }, { riotId: 'Player Two#EUW', championName: 'Lee Sin', team: 'CHAOS' }], events: { Events: events } }),
    captureFactory: ({ onUpdate }) => (capture = { busy: false, start() { this.busy = true; onUpdate({ state: 'capturing' }); }, stop() { this.busy = false; onUpdate({ state: 'complete' }); } }) });
  const saved = () => JSON.parse(fs.readFileSync(path.join(root, fs.readdirSync(root).find((name) => /^\d{4}-/.test(name)), 'summary.json'), 'utf8'));
  try {
    recorder.start('next');
    assert.equal('objectives' in recorder.status('champion'), false);
    await recorder.poll();
    assert.equal(recorder.status('champion').objectives.dragon.up, true);
    gameTime = 361;
    events = [START, dragon(360, 'Fire', 'Player Two')];
    await recorder.poll();
    const shown = recorder.status('champion').objectives.dragon;
    assert.deepEqual([shown.in, shown.counts], [299, { ally: 0, enemy: 1 }]);
    capture.stop();
    await recorder.poll();
    assert.equal('objectives' in recorder.status('champion'), false);
    assert.equal('objectives' in saved(), false);
  } finally { await recorder.shutdown(); fs.rmSync(root, { recursive: true, force: true }); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { DamageLive } from './damageLive.js';
import { teamFromTakedowns } from './damageTeam.js';
import { decodeCombatBody } from './damageCombatBody.js';
import { DEFAULT_DAMAGE_ITEMS, goldAfter, goldLeft, woundsPick } from './penetrationItems.js';
import { elfHash, fnvHash } from './spellHash.js';

const player = (name, model, riotId = `${name}#1`) => ({ riotId, championName: name, rawChampionName: `game_character_displayname_${model}` });
const sample = (gameTime, players, me = 'Galio#1') => ({ gameData: { gameTime }, activePlayer: { riotId: me }, allPlayers: players });
const roster = [player('Miss Fortune', 'MissFortune'), player('Sion', 'Sion'), player('Galio', 'Galio'), player('Viktor', 'Viktor'), player('Kayle', 'Kayle')];

test('a local champion combat marker opens the fight card without recording damage', () => {
  const live = new DamageLive('unused.pcapng');
  const championMarker = Buffer.from('a5706f1a8181', 'hex');
  const unitMarker = Buffer.from('f573579d4381', 'hex');
  live.wire = { stats: { checked: 1 } };
  live.tracker.reset({ gameId: 'live' });
  live.lastGameTime = 60;
  const receive = (bytes) => live.readTeamLive(live.protocol.marker, bytes, 100000);
  live.setOwner(0x4000003d, false);
  receive(unitMarker);
  receive(championMarker); // A different champion.
  assert.equal(live.snapshot('champion').meter, undefined);
  live.setOwner(0x40000035, false);
  live.lastGameTime = 50;
  receive(championMarker);
  const { meter, dealt, incoming } = live.snapshot('champion');
  assert.equal(meter.fights[0].start, 48.509124755859375);
  assert.equal(meter.fights[0].active, true);
  assert.equal(meter.fights[0].hits, 0);
  assert.deepEqual(meter.fights[0].sources, []);
  assert.deepEqual([meter.total.total, dealt.total, incoming.total], [0, 0, 0]);
  live.setOwner(0x4000003d, true);
  assert.equal(live.snapshot('champion').meter, undefined);
});

test('takedown subtotals retain early packets and include only identified opposing champions', () => {
  const live = new DamageLive('unused.pcapng');
  const rosterWithTeams = roster.map((p, i) => ({ ...p, team: i < 3 ? 'ORDER' : 'CHAOS' }));
  const ids = roster.map((_, i) => 0x40000040 + i);
  const kill = (sourceId, targetId) => live.addTakedown({ takedown: 'finalHit', sourceId, targetId, amount: 40 });
  kill(ids[0], ids[3]);
  kill(ids[0], ids[3]);
  kill(ids[0], ids[1]);
  kill(ids[0], 99);
  live.addTakedown({ takedown: 'assist', sourceId: ids[0], targetId: ids[4], schools: { physical: 6, magic: 15, true: 2 } });
  assert.equal(teamFromTakedowns(live, rosterWithTeams, 'Galio#1'), null);
  live.owner = ids[2];
  live.sample(sample(200, rosterWithTeams), 0, 0);
  assert.deepEqual(teamFromTakedowns(live, rosterWithTeams, 'Galio#1'), [{ side: 'ally', players: [
    { name: 'Miss Fortune', team: 100, you: false, finalHits: 80, onKills: 80, physical: 6, magic: 15, true: 2, total: 103 }
  ] }]);
  // Once the fight before a kill is known, the killer's part covers all of it.
  live.completeKill({ sourceId: ids[0], targetId: ids[3], final: 40, amount: 240, estimated: true });
  const [{ players: [row] }] = teamFromTakedowns(live, rosterWithTeams, 'Galio#1');
  assert.deepEqual([row.finalHits, row.onKills, row.total, row.estimated], [80, 280, 303, true]);
});

test('names champions from the roster order when the opening spawns were missed', () => {
  const live = new DamageLive('unused.pcapng');
  // At game time 0 League lists the local player first. That order is ignored.
  live.sample(sample(0, [roster[2], roster[0], roster[1], roster[3], roster[4]]), 0, 0);
  live.owner = 0x40000041;
  live.inferHeroes();
  assert.equal(live.heroes.size, 0);

  live.sample(sample(200, roster), 0, 0);
  assert.deepEqual([...live.heroes], [[0x4000003f, 'missfortune'], [0x40000040, 'sion'], [0x40000041, 'galio'],
    [0x40000042, 'viktor'], [0x40000043, 'kayle']]);
  assert.equal(live.heroesInferred, true);
  assert.equal(live.heroesKnown, true);
  const named = live.nameParties([
    { id: String(0x40000042), kind: 'champion', amount: 50, hits: 1, types: { magic: 50 } },
    { id: '1073742200', kind: 'unclassified', amount: 30, hits: 2, types: { magic: 30 } },
    { id: '1073742201', kind: 'unclassified', amount: 20, hits: 1, types: { magic: 20 } }
  ], 'Unidentified targets');
  assert.deepEqual(named.map(({ name, amount, hits }) => [name, amount, hits]),
    [['Viktor', 50, 1], ['Minions, turrets & monsters', 50, 3]]);

  // Viego's possession repeats a name. Such samples leave the mapping alone.
  live.sample(sample(300, [roster[0], roster[1], roster[2], roster[3], player('Kayle', 'Viktor', 'Viego#1')]), 0, 0);
  assert.equal(live.heroes.get(0x40000043), 'kayle');
});

test('spawn messages win over the roster and disagreeing rosters are not used', () => {
  const live = new DamageLive('unused.pcapng');
  live.owner = 0x40000041;
  live.heroModels.set(0x40000041, 'galio');
  live.heroModels.set(0x40000042, 'viktor');
  live.sample(sample(5, roster), 0, 0);
  assert.equal(live.heroes.get(0x4000003f), 'missfortune');
  assert.equal(live.heroes.get(0x40000041), 'galio');

  // A roster that would put another champion on a spawned ID is discarded.
  live.heroModels.set(0x40000043, 'zed');
  live.refreshHeroes();
  assert.equal(live.heroes, live.heroModels);
  assert.equal(live.heroesInferred, false);
});

test('a confirmed local champion keeps tracking through actions from temporary objects', () => {
  const live = new DamageLive('unused.pcapng');
  const local = 0x40000041;
  live.observeActionOwner(local);
  live.heroModels.set(local, 'galio');
  live.sample(sample(200, roster), 0, 0);
  live.observeActionOwner(0x400025c1);
  assert.equal(live.owner, local);
  assert.equal(live.ownerVerified, true);
  assert.equal(live.ownerConflict, false);
  assert.equal(live.teamLive.owner, local);
});

test('a late start resolves temporary action IDs against received damage in either order', () => {
  const local = 0x40000041, temporary = 0x400025c1;
  for (const damageFirst of [false, true]) {
    const live = new DamageLive('unused.pcapng');
    live.observeActionOwner(temporary);
    if (damageFirst) live.observeDamageRecipient(local);
    live.observeActionOwner(local);
    if (!damageFirst) live.observeDamageRecipient(local);
    assert.equal(live.owner, local);
    assert.equal(live.ownerConflict, false);
    live.observeActionOwner(temporary + 1);
    assert.equal(live.ownerConflict, false);
    live.observeDamageRecipient(temporary);
    assert.equal(live.ownerConflict, true);
    live.heroModels.set(local, 'galio');
    live.sample(sample(200, roster), 0, 0);
    assert.equal(live.ownerVerified, true);
    assert.equal(live.ownerConflict, false);
  }
});

test('mirrored picks allow spawn verification only for a unique local champion', () => {
  const players = [player('Galio', 'Galio'), player('Sion', 'Sion'), player('Sion', 'Sion', 'Enemy#1')];
  players.forEach((p, i) => { p.team = i < 2 ? 'ORDER' : 'CHAOS'; });
  const base = 0x40000041;
  const live = new DamageLive('unused.pcapng');
  live.heroModels.set(base, 'galio');
  live.sample(sample(2, players), 0, 0);
  assert.equal(live.ownerVerified, true);
  const mirror = new DamageLive('unused.pcapng');
  mirror.heroModels.set(base + 1, 'sion');
  mirror.sample(sample(2, players, 'Enemy#1'), 0, 0);
  assert.equal(mirror.ownerVerified, false);
  mirror.setTeamIds(new Map([[base, 100], [base + 1, 100], [base + 2, 200]]));
  assert.equal(mirror.ownerVerified, true);
  assert.equal(mirror.owner, base + 2);
});

test('confirming a different champion ID clears provisional attribution and flags incomplete coverage', () => {
  const live = new DamageLive('unused.pcapng');
  const local = 0x40000041;
  const other = 0x400025c1;
  live.observeActionOwner(other);
  live.tracker.reset({ gameId: 'live', startedAt: 10 });
  live.tracker.add({ id: 'provisional', time: 12, amount: 40, damageType: 'magic',
    sourceId: String(other), targetKind: 'champion', targetId: 0x40000042 });
  live.deathRecap = { time: 30, duration: 1 };
  live.observeActionOwner(local);
  assert.equal(live.ownerConflict, true);
  assert.match(live.snapshot().detail, /Multiple local player IDs/);

  live.heroModels.set(local, 'galio');
  live.sample(sample(20, roster), 0, 0);
  assert.equal(live.owner, local);
  assert.equal(live.ownerConflict, false);
  assert.equal(live.tracker.startedAt, 10);
  assert.deepEqual(live.tracker.events, []);
  assert.equal(live.deathRecap, null);
  assert.equal(live.clockLoss, true);
});

test('recognizes Character_<Model>_Name raw names for roster order, owner verification and teams', () => {
  const players = [
    { riotId: 'Enemy#1', championName: 'Seraphine', rawChampionName: 'Character_Seraphine_Name', team: 'ORDER' },
    { riotId: 'Enemy#2', championName: 'Aatrox', rawChampionName: 'Character_Aatrox_Name', team: 'ORDER' },
    { riotId: 'Me#1', championName: 'Kayle', rawChampionName: 'game_character_displayname_Kayle', team: 'CHAOS' }
  ];
  const live = new DamageLive('unused.pcapng');
  live.heroModels.set(0x40000043, 'kayle');
  live.sample(sample(10, players, 'Me#1'), 0, 0);
  assert.equal(live.ownerVerified, true);
  assert.equal(live.owner, 0x40000043);
  assert.equal(live.heroes.get(0x40000041), 'seraphine');
  assert.equal(live.heroes.get(0x40000042), 'aatrox');
  assert.equal(live.teamLive.teams.get(0x40000041), 100);
  assert.equal(live.teamLive.teams.get(0x40000042), 100);
  assert.equal(live.teamLive.teams.get(0x40000043), 200);
  // A conflicting spawn clears the model to null and drops the stale team entry.
  live.heroModels.set(0x40000041, null);
  live.refreshHeroes();
  assert.equal(live.teamLive.teams.has(0x40000041), false);
});

test('uses exact captured incoming damage for the local player on the healing snapshot', () => {
  const players = [
    { riotId: 'Me#1', championName: 'Kayle', rawChampionName: 'game_character_displayname_Kayle', team: 'ORDER' },
    { riotId: 'Enemy#1', championName: 'Brand', rawChampionName: 'game_character_displayname_Brand', team: 'CHAOS' }
  ];
  const live = new DamageLive('unused.pcapng');
  live.wire = { stats: { checked: 1, missing: 0, fragmentLoss: 0 } };
  live.heroModels.set(0x40000041, 'kayle');
  live.heroModels.set(0x40000042, 'brand');
  live.sample(sample(10, players, 'Me#1'), 0, 0);
  live.tracker.reset({ gameId: 'live', startedAt: 0 });
  live.tracker.add({ id: 'in-1', time: 10, amount: 250, incoming: true, damageType: 'magic',
    sourceId: String(0x40000042), targetKind: 'champion', targetId: 0x40000041 });
  live.healing.heal({ sourceId: 0x40000041, targetId: 0x40000041, amount: 100 });
  live.healing.health({ id: 0x40000041, health: 1000 });
  live.healing.health({ id: 0x40000041, health: 800 }); // Only 200 health lost (50 absorbed/overkill).
  const snap = live.snapshot('champion');
  const me = snap.healing.players.find((p) => p.you);
  assert.equal(me.taken, 250);
});

test('names what healed the player: runes by themselves, upgrades by the item, the rest by its cause', () => {
  const live = new DamageLive('unused.pcapng');
  live.owner = 7;
  live.heroes = new Map([[8, 'nami']]);
  live.rosterNames.set('nami', 'Nami');
  live.sourceNames.addItemNames([{ id: 6657, name: 'Rod of Ages' }, { id: 3803, name: 'Catalyst of Aeons' }]);
  live.sourceNames.gameMode = 'KIWI';
  const heal = (amount, cause, sourceId = 7) => { const key = live.healKey({ sourceId, cause }); live.ownHeals.set(key, (live.ownHeals.get(key) || 0) + amount); };
  // Triumph set off by an ability. The spell in front is only the trigger.
  heal(300, { root: 0x01234567, script: 0x015903a5, effect: fnvHash('SpellOriginPerk'), kind: 4 });
  heal(200, { root: 1, script: 0x0bad0bad, effect: fnvHash('SpellOriginPerk'), kind: 0 });
  heal(900, { root: 0x05bf74f4, script: 0, effect: 0, kind: 0 });
  heal(500, { root: elfHash('6657'), script: elfHash('3803'), effect: fnvHash('SpellOriginItem'), kind: 0 });
  heal(400, { root: 5, script: 6, effect: 7, kind: 1878 });
  heal(250, { root: 0x0191c3a3, script: 0, effect: 0, kind: 0 });
  heal(100, { root: 9, script: 9, effect: 9, kind: 9 }, 8);
  assert.deepEqual(live.healSources().map(({ group, name, amount }) => [group, name, amount]), [
    ['augment', 'Slime Time', 900], ['item', 'Rod of Ages', 500], ['attack', 'Lifesteal and omnivamp', 400], ['rune', 'Triumph', 300],
    ['other', 'Health packs', 250], ['rune', 'Runes', 200], ['ally', 'Nami', 100]]);
  // Slime Time is a Mayhem augment, so the Rift never names it.
  live.sourceNames.gameMode = 'CLASSIC';
  assert.deepEqual(live.healSources()[0], { group: 'other', name: 'Other', amount: 900 });
});

test('the kind of a heal has two bytes, and leftovers behind it do not hide lifesteal', () => {
  const event = (kind) => {
    const body = Buffer.alloc(52);
    body.writeUInt32LE(0x40000036, 4);
    body.writeFloatLE(25, 24);
    body.writeUInt32LE(kind, 48);
    return decodeCombatBody(0x40000035, 0x7c044fe1, 75, Buffer.from(body).reverse(), (value) => value);
  };
  // Both were recorded: the plain kind, and the same kind with two bytes of something else.
  assert.equal(event(0x00000756).cause.kind, 0x756);
  assert.equal(event(0x94700756).cause.kind, 0x756);
  const live = new DamageLive('unused.pcapng');
  live.owner = 0x40000035;
  assert.equal(live.healKey(event(0x27b00756)), 'lifesteal');
});

test('on the Rift only healing in champion fights counts toward the tank advice', () => {
  const live = new DamageLive('unused.pcapng');
  live.owner = 7;
  const seen = [];
  live.defense.sustain = (amount) => seen.push(amount);
  live.noteSustain({ amount: 500, time: 1000 });
  live.healing.marker(7, { champion: true, time: 2000 });
  live.noteSustain({ amount: 120, time: 3000 });
  live.noteSustain({ amount: 900, time: 60_000 });
  assert.deepEqual(seen, [120]);
  live.isAram = true;
  live.noteSustain({ amount: 900, time: 60_000 });
  assert.deepEqual(seen, [120, 900]);
});

test('the early Defense headline waits before it changes, like every other one', () => {
  const live = new DamageLive('unused.pcapng');
  let title = 'Early read · mixed damage';
  let even = 'armor,mr';
  live.defense.snapshot = () => ({ state: 'early', even, best: null, second: null, units: [], items: [{ id: 3075 }], advice: { kind: 'early', tone: 'info', title, text: title, figures: [] } });
  const at = (time) => { live.lastGameTime = time; return live.defenseSnapshot({ role: 'tank', front: true }).advice.title; };
  assert.equal(at(177), 'Early read · mixed damage');
  // What is about even keeps changing at this point, although the headline never names it.
  title = 'Early read · mostly physical damage'; even = 'mr,health';
  assert.equal(at(183), 'Early read · mixed damage');
  title = 'Early read · mixed damage'; even = 'armor,health';
  assert.equal(at(194), 'Early read · mixed damage');
  title = 'Early read · mostly physical damage';
  assert.equal(at(213), 'Early read · mixed damage');
  assert.equal(at(260), 'Early read · mostly physical damage');
});

test('the item after the anti-heal part is priced as if the part were bought', () => {
  // Executioner's Calling is a part of Mortal Reminder and takes one Long Sword with it.
  const item = (id) => DEFAULT_DAMAGE_ITEMS[id];
  assert.equal(goldAfter(item, [], 3123, 3033), 3000 - 800);
  assert.equal(goldAfter(item, [], 3123, 3031), 3500);
  // One Long Sword can't pay for both.
  assert.equal(goldLeft(DEFAULT_DAMAGE_ITEMS, [1036, 1036], 3036), 3300 - 700);
  assert.equal(goldAfter(item, [1036, 1036], 3123, 3036), 3300 - 350);
  assert.equal(goldAfter(item, [1036], 3123, 3036), 3300);
  assert.equal(goldAfter(item, [], 3123, 999), null);
  // The free boots from Magical Footwear count like a bought pair.
  assert.equal(goldAfter(item, [2422], 3916, 3020), 1100 - 300);
  // The part itself is cheaper with a Long Sword in the bag.
  assert.equal(woundsPick({ kind: 'crit', inventory: [1036] }).gold, 450);
  assert.equal(woundsPick({ kind: 'crit', inventory: [] }).gold, 800);
});

test('turrets in a Death Recap have no hit count, which does not spoil the sum', () => {
  const live = new DamageLive('unused.pcapng');
  live.heroes = new Map();
  const [others] = live.nameParties([{ id: 1, amount: 300, types: { physical: 300 }, kind: 'other' }, { id: 2, amount: 100, types: { physical: 100 }, hits: 2, kind: 'other' }], 'Others');
  assert.deepEqual([others.amount, others.hits], [400, 2]);
});

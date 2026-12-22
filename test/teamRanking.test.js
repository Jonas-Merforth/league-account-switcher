import test from 'node:test';
import assert from 'node:assert/strict';
import { RANK_STATS, teamRankings } from '../src/renderer/teamRanking.js';

const damage = (total) => ({ total, physical: total, magic: 0, true: 0 });

function state() {
  const ally = [
    { name: 'Jinx', you: true, kills: 6, deaths: 2, assists: 4, champion: damage(12000), taken: damage(6000), live: { champion: 600, estimated: 0 } },
    { name: 'Leona', you: false, kills: 1, deaths: 4, assists: 12, champion: damage(3000), taken: damage(15000) },
    { name: 'Ahri', you: false, kills: 5, deaths: 1, assists: 3, champion: damage(10500), taken: damage(3500) }
  ];
  const enemy = [
    { name: 'Draven', you: false, kills: 4, deaths: 5, assists: 2, champion: damage(9000), taken: damage(8000) },
    { name: 'Nautilus', you: false, kills: 0, deaths: 4, assists: 5, champion: damage(2500), taken: damage(14000) },
    { name: 'Zed', you: false, kills: 3, deaths: 3, assists: 1, champion: damage(8000), taken: damage(7000) }
  ];
  return {
    busy: true,
    team: { source: 'spectator', liveSince: 600, teams: [{ side: 'ally', players: ally }, { side: 'enemy', players: enemy }] },
    gold: { teams: [
      { side: 'ally', players: [
        { name: 'Jinx', you: true, position: 'BOTTOM', gold: 9000 },
        { name: 'Leona', position: 'UTILITY', gold: 5000 },
        { name: 'Ahri', position: 'MIDDLE', gold: 7000 }] },
      { side: 'enemy', players: [
        { name: 'Draven', position: 'BOTTOM', gold: 8200 },
        { name: 'Nautilus', position: 'UTILITY', gold: 5400 },
        { name: 'Zed', position: 'MIDDLE', gold: 7900 }] }] },
    healing: { players: [
      { name: 'Jinx', side: 'ally', you: true, allies: 0, shieldAllies: 0, taken: 6100 },
      { name: 'Leona', side: 'ally', allies: 400, shieldAllies: 1800, taken: 15200 },
      { name: 'Ahri', side: 'ally', allies: 0, shieldAllies: 0, taken: 3600 },
      { name: 'Draven', side: 'enemy', allies: 0, shieldAllies: 0, taken: 8000 }] }
  };
}

const byId = (rankings, id) => rankings.find((stat) => stat.id === id);

test('damage per kill comes second, includes live damage and skips players without kills', () => {
  const game = state();
  const ranking = teamRankings(game)[1];
  assert.equal(ranking.id, 'dmgKill');
  assert.deepEqual(ranking.rows.map(({ name, value, place }) => [name, value, place]),
    [['Leona', 3000, 1], ['Jinx', 2100, 2], ['Ahri', 2100, 2]]);

  game.team.source = 'matchHistory';
  game.team.teams[0].players[1].kills = 0;
  assert.deepEqual(teamRankings(game)[1].rows.map(({ name, value }) => [name, value]),
    [['Ahri', 2100], ['Jinx', 2000]]);
});

test('ranks the local player against teammates on every stat', () => {
  const rankings = teamRankings(state());
  assert.deepEqual(rankings.map((stat) => stat.id), RANK_STATS.map((stat) => stat.id));

  // Damage per gold counts the live part: Ahri 1.50, Jinx 12,600 / 9,000 = 1.40, Leona 0.60.
  const dmgGold = byId(rankings, 'dmgGold');
  assert.deepEqual(dmgGold.rows.map((row) => row.name), ['Ahri', 'Jinx', 'Leona']);
  assert.equal(dmgGold.place, 2);
  assert.equal(dmgGold.of, 3);
  assert.ok(Math.abs(dmgGold.rows[1].value - 1.4) < 1e-9);

  // Damage dealt and taken both include the live part: Jinx 12,600 / 6,000.
  const dmgTaken = byId(rankings, 'dmgTaken');
  assert.deepEqual(dmgTaken.rows.map((row) => row.name), ['Ahri', 'Jinx', 'Leona']);
  assert.equal(dmgTaken.rows[1].value, 2.1);
  // A death counts at once, so the damage behind it has to as well.
  const died = state();
  died.team.teams[0].players[0].live.taken = 3000;
  assert.equal(byId(teamRankings(died), 'tank').rows.find((row) => row.you).value, 4500);

  // Team kills are 12: Leona 13/12 caps at 100%, Jinx 10/12, Ahri 8/12.
  const kp = byId(rankings, 'kp');
  assert.deepEqual(kp.rows.map((row) => row.name), ['Leona', 'Jinx', 'Ahri']);
  assert.equal(kp.rows[0].value, 1);
  assert.equal(kp.place, 2);

  const kda = byId(rankings, 'kda');
  assert.deepEqual(kda.rows.map((row) => [row.name, row.value, row.detail]),
    [['Ahri', 8, '5/1/3'], ['Jinx', 5, '6/2/4'], ['Leona', 3.25, '1/4/12']]);

  // Gold against the lane opponent: Jinx +800, Leona -400, Ahri -900.
  const lane = byId(rankings, 'lane');
  assert.deepEqual(lane.rows.map((row) => [row.name, row.value]), [['Jinx', 800], ['Leona', -400], ['Ahri', -900]]);
  assert.equal(lane.place, 1);

  const tank = byId(rankings, 'tank');
  assert.deepEqual(tank.rows.map((row) => [row.name, row.value]), [['Leona', 3750], ['Ahri', 3500], ['Jinx', 3000]]);
  assert.equal(tank.place, 3);

  const support = byId(rankings, 'support');
  assert.equal(support.rows[0].name, 'Leona');
  assert.equal(support.rows[0].value, 2200);
});

test('a stat without its data has no rows and no place', () => {
  const partial = state();
  delete partial.gold;
  delete partial.healing;
  const rankings = teamRankings(partial);
  assert.equal(byId(rankings, 'dmgGold').place, 0);
  assert.equal(byId(rankings, 'dmgGold').rows.length, 0);
  assert.equal(byId(rankings, 'lane').rows.length, 0);
  assert.equal(byId(rankings, 'support').rows.length, 0);
  assert.equal(byId(rankings, 'kda').place, 2);
  for (const stat of teamRankings(null)) assert.deepEqual([stat.rows.length, stat.place], [0, 0]);
});

test('before confirmed totals, the live estimate and health lost stand in', () => {
  const live = state();
  live.team.source = 'live';
  for (const group of live.team.teams) {
    for (const player of group.players) {
      player.live = { champion: player.champion.total / 2, estimated: 0 };
      player.champion = damage(0);
      player.taken = damage(0);
    }
  }
  const dmgTaken = byId(teamRankings(live), 'dmgTaken');
  // Jinx 6,000 / 6,100, Ahri 5,250 / 3,600, Leona 1,500 / 15,200.
  assert.deepEqual(dmgTaken.rows.map((row) => row.name), ['Ahri', 'Jinx', 'Leona']);
  assert.ok(Math.abs(dmgTaken.rows[0].value - 5250 / 3600) < 1e-9);
});

test('unnamed teammates are only matched for the local player', () => {
  const unnamed = state();
  for (const view of [unnamed.team, unnamed.gold]) {
    for (const player of view.teams[0].players) player.name = 'Unidentified champion';
  }
  const dmgGold = byId(teamRankings(unnamed), 'dmgGold');
  assert.equal(dmgGold.rows.length, 1);
  assert.equal(dmgGold.rows[0].you, true);
});

test('lane lead only counts real lane opponents', () => {
  const aram = state();
  for (const group of aram.gold.teams) for (const player of group.players) delete player.position;
  const lane = byId(teamRankings(aram), 'lane');
  assert.equal(lane.hidden, true);
  assert.equal(lane.rows.length, 0);
  assert.equal(lane.place, 0);
});

test('ties share a place, and giving nothing earns no place', () => {
  const tied = state();
  for (const player of tied.healing.players) {
    player.allies = 0;
    player.shieldAllies = 0;
  }
  tied.healing.players[1].shieldAllies = 900;
  const support = byId(teamRankings(tied), 'support');
  assert.deepEqual(support.rows.map((row) => [row.name, row.place]), [['Leona', 1], ['Jinx', 0], ['Ahri', 0]]);
  assert.equal(support.place, 0);

  // Everyone at 0/0/0: nothing to tell apart.
  const early = state();
  for (const player of early.team.teams[0].players) Object.assign(player, { kills: 0, deaths: 0, assists: 0 });
  assert.equal(byId(teamRankings(early), 'kda').place, 0);

  // Two players level on KDA share 1st, and the next is 3rd.
  const level = state();
  Object.assign(level.team.teams[0].players[0], { kills: 5, deaths: 1, assists: 3 });
  assert.deepEqual(byId(teamRankings(level), 'kda').rows.map((row) => row.place), [1, 1, 3]);
});

test('kill participation waits for every teammate’s kills', () => {
  const partial = state();
  delete partial.team;
  delete partial.gold.teams[0].players[1].kills;
  for (const player of partial.gold.teams[0].players) {
    if (player.name !== 'Leona') Object.assign(player, { kills: 2, deaths: 1, assists: 1 });
  }
  assert.equal(byId(teamRankings(partial), 'kp').rows.length, 0);
});

test('a teammate who has dealt no damage yet still ranks on live damage per taken', () => {
  const live = state();
  live.team.source = 'live';
  for (const player of live.team.teams[0].players) {
    player.champion = damage(0);
    player.taken = damage(0);
    player.live = { champion: 2000, estimated: 0 };
  }
  delete live.team.teams[0].players[1].live;
  const dmgTaken = byId(teamRankings(live), 'dmgTaken');
  assert.deepEqual(dmgTaken.rows.map((row) => [row.name, row.value]).at(-1), ['Leona', 0]);
});

test('the local player is matched even when the team list has no names', () => {
  const unnamed = state();
  for (const player of unnamed.team.teams[0].players) player.name = 'Unidentified champion';
  delete unnamed.healing;
  const dmgGold = byId(teamRankings(unnamed), 'dmgGold');
  // Gold has names, so it leads; only your damage row can be joined to it.
  assert.deepEqual(dmgGold.rows.map((row) => row.name), ['Jinx']);
  assert.ok(Math.abs(dmgGold.rows[0].value - 1.4) < 1e-9);
});

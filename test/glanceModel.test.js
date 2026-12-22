import test from 'node:test';
import assert from 'node:assert/strict';
import { allyBoard, championDamage, enemyBoard, goldBoard, goldStanding, healingBoard, latestFight, placeBoard, steadyOrder, teamDamage, teamSupport, topSources, toughness } from '../src/renderer/glanceModel.js';
import { sortDecisions } from '../src/renderer/decisions.js';

const near = (actual, expected, slack = 1e-6) => assert.ok(Math.abs(actual - expected) < slack, `${actual} is not ${expected}`);
const damage = (total) => ({ total, physical: total, magic: 0, true: 0 });
const types = (physical = 0, magic = 0, trueDamage = 0) => ({ physical, magic, true: trueDamage, unknown: 0 });

function state() {
  return {
    busy: true,
    team: { source: 'spectator', liveSince: 600, teams: [
      { side: 'ally', players: [
        { name: 'Jinx', you: true, champion: damage(9000), live: { champion: 1000 } },
        { name: 'Leona', champion: damage(4000) },
        { name: 'Ahri', champion: damage(11000) }] },
      { side: 'enemy', players: [{ name: 'Zed', champion: damage(6000) }, { name: 'Sion', champion: damage(2000) }, { name: 'Lux', champion: damage(8000) }] }] },
    gold: { teams: [
      { side: 'ally', players: [{ name: 'Jinx', you: true, position: 'BOTTOM', gold: 9000, unspent: 850 }, { name: 'Leona', position: 'UTILITY', gold: 5000 }] },
      { side: 'enemy', players: [{ name: 'Zed', position: 'BOTTOM', gold: 8200 }, { name: 'Sion', position: 'UTILITY', gold: 6400 }] }] },
    incoming: { total: 5000, attackers: [
      { name: 'Zed', kind: 'champion', amount: 3000, types: types(2900, 0, 100) },
      { name: 'Lux', kind: 'champion', amount: 1000, types: types(0, 1000) },
      { name: 'Minions, turrets & monsters', kind: 'other', amount: 1000, types: types(1000) }] },
    healing: { players: [
      { name: 'Jinx', side: 'ally', you: true, allies: 0, shieldAllies: 0, taken: 5000, combatTaken: 3000, received: 200 },
      { name: 'Leona', side: 'ally', allies: 300, shieldAllies: 900, taken: 9000, combatTaken: 9000, received: 500 },
      { name: 'Sion', side: 'enemy', taken: 12000, combatTaken: 10000, combatReceived: 3000, shieldAbsorbed: 4000 }] },
    penetration: { defaultSchool: 'physical', totals: { true: 0 },
      schools: { physical: { dealt: 6000, mitigated: 4000 }, magic: { dealt: 0, mitigated: 0 } },
      enemies: [
        { name: 'Zed', maxHealth: 2000, armor: 100, mr: 40, physical: { reduction: 0.5, effectiveResist: 100 }, magic: { reduction: 0.3, effectiveResist: 40 } },
        { name: 'Sion', maxHealth: 4000, armor: 300, mr: 90, physical: { reduction: 0.75, effectiveResist: 300 }, magic: { reduction: 0.5, effectiveResist: 90 } },
        { name: 'Lux', maxHealth: 1800, armor: 0, mr: 30, physical: { reduction: 0, effectiveResist: 0 }, magic: { reduction: 0.2, effectiveResist: 30 } }] },
    meter: { fights: [{ total: 700, duration: 9, active: true, taken: { attackers: [
      { name: 'Zed', kind: 'champion', amount: 900, types: types(900) }, { name: 'x', kind: 'other', amount: 100, types: types(100) }] } }] }
  };
}

test('your place counts the live part, like the Team damage card', () => {
  const result = teamDamage(state());
  assert.deepEqual([result.place, result.of, result.amount], [2, 3, 10000]);
  near(result.share, 10000 / 25000);
  // Final totals leave out the live part. An empty team has no place.
  const final = state();
  final.team.source = 'matchHistory';
  assert.equal(teamDamage(final).amount, 9000);
  assert.equal(teamDamage({ team: { teams: [{ side: 'ally', players: [{ name: 'Jinx', you: true }] }] } }), null);
  assert.equal(teamDamage(null), null);
});

test('gold compares the teams and names a lane opponent only where lanes exist', () => {
  const lanes = goldStanding(state());
  assert.deepEqual([lanes.diff, lanes.unspent, lanes.lane, lanes.richest], [-600, 850, { diff: 800, name: 'Zed', estimated: false }, { name: 'Zed', gold: 8200 }]);
  // A small lead is only trusted when neither side is an estimate.
  const guess = state();
  guess.gold.teams[1].players[0].estimated = true;
  assert.equal(goldStanding(guess).lane.estimated, true);
  const aram = state();
  for (const group of aram.gold.teams) for (const player of group.players) delete player.position;
  assert.equal(goldStanding(aram).lane, null);
  assert.equal(goldStanding({ gold: { teams: [] } }), null);
});

test('damage types leave out minions and turrets, shares count everything like the card', () => {
  const hits = championDamage(state().incoming);
  assert.deepEqual([hits.total, hits.all, hits.others, hits.types.physical, hits.rows.length], [4000, 5000, 1000, 2900, 2]);
  assert.equal(hits.rows[0].share, 0.6);
  assert.equal(championDamage(null), null);
  // A death to a turret still has a cause.
  const turret = championDamage({ attackers: [{ name: 'Minions, turrets & monsters', kind: 'other', amount: 900, types: types(900) }] });
  assert.deepEqual([turret.total, turret.others, turret.rows], [0, 900, []]);
});

test('toughness is the damage before resistances an enemy takes from full health', () => {
  const { penetration } = state();
  near(toughness(penetration.enemies[0], penetration).needed, 4000);
  near(toughness(penetration.enemies[1], penetration).needed, 16000);
  // Half magic damage: Sion blocks 75% of one half and 50% of the other.
  penetration.schools.magic = { dealt: 5000, mitigated: 5000 };
  near(toughness(penetration.enemies[1], penetration).needed, 4000 / 0.375);
  // Resistance below zero raises the damage.
  near(toughness({ maxHealth: 1000, physical: { reduction: 0, effectiveResist: -25 } },
    { defaultSchool: 'physical', schools: {}, totals: {} }).needed, 1000 / 1.2);
  assert.equal(toughness({ maxHealth: null }, penetration), null);
  assert.equal(toughness({ maxHealth: 900, physical: { reduction: null }, magic: {} }, penetration), null);
});

test('one row per enemy joins threat, toughness, healing and shields', () => {
  const rows = enemyBoard(state());
  const by = (name) => rows.find((row) => row.name === name);
  assert.equal(rows.length, 3);
  near(by('Zed').needed, 4000);
  assert.equal(by('Zed').hits.share, 0.6);
  assert.equal(by('Sion').hits, null);
  near(by('Sion').heals, 0.3);
  near(by('Sion').shields, 0.25);
  // The engine's own figure wins over the fallback for older saved games.
  const fresh = state();
  fresh.penetration.enemies[0].effectiveHealth = 4321;
  assert.equal(enemyBoard(fresh).find((row) => row.name === 'Zed').needed, 4321);
  assert.deepEqual(enemyBoard(null), []);
});

test('rows keep their place until one clearly overtakes the row above', () => {
  const rows = (values) => Object.entries(values).map(([name, value]) => ({ name, value }));
  const order = (values, previous) => steadyOrder(rows(values), (row) => row.value, previous).map((row) => row.name);
  assert.deepEqual(order({ Lux: 10, Zed: 30, Sion: 20 }), ['Zed', 'Sion', 'Lux']);
  // 31 against 30 is noise, 40 is not.
  assert.deepEqual(order({ Lux: 10, Zed: 30, Sion: 31 }, ['Zed', 'Sion', 'Lux']), ['Zed', 'Sion', 'Lux']);
  assert.deepEqual(order({ Lux: 10, Zed: 30, Sion: 40 }, ['Zed', 'Sion', 'Lux']), ['Sion', 'Zed', 'Lux']);
  // Somebody new is sorted in, and names from another game do not matter.
  assert.deepEqual(order({ Lux: 10, Zed: 30, Ahri: 99 }, ['Zed', 'Sion', 'Lux']), ['Ahri', 'Zed', 'Lux']);
  assert.deepEqual(order({ Lux: 10, Zed: 30 }, ['Ornn', 'Nami']), ['Zed', 'Lux']);
  // The same name twice stays two rows, however often the page refreshes.
  const twins = [{ name: 'Lux', value: 5 }, { name: 'Lux', value: 9 }, { name: 'Zed', value: 7 }];
  let names = [];
  for (let refresh = 0; refresh < 5; refresh++) names = steadyOrder(twins, (row) => row.value, names).map((row) => row.name);
  assert.deepEqual([...names].sort(), ['Lux', 'Lux', 'Zed']);
});

test('the boards for bigger windows use the same figures as the cards', () => {
  const full = state();
  Object.assign(full.team.teams[0].players[0], { kills: 5, deaths: 2, assists: 7, taken: { total: 6000 }, live: { champion: 1000, taken: 500 } });
  Object.assign(full.team.teams[0].players[1], { taken: { total: 13500 } });
  const me = teamDamage(full).rows.find((row) => row.you);
  assert.deepEqual([me.score, me.taken, me.soak], ['5/2/7', 6500, 6500 / 20000]);
  // Lanes stay in order, and without lanes the pairs are places by gold.
  assert.deepEqual(goldBoard(full).rows.map((row) => row.laneLabel), ['Bot', 'Sup']);
  assert.deepEqual(topSources({ sources: [{ name: 'Q', amount: 100 }, { name: 'W', amount: 300 }], beforeRecording: 400 }, 1), [{ name: 'W', amount: 300, share: 0.375 }]);
  assert.ok(placeBoard(full).some((row) => row.id === 'kda'));
  const [sion] = healingBoard(full);
  near(sion.share, 0.3);
  // Before there is a fight share, the whole game stands in, and after that nothing.
  assert.equal(healingBoard({ healing: { players: [{ name: 'Lux', side: 'enemy' }] } })[0].share, null);
});

test('allies are listed by how much of the enemy’s damage they take', () => {
  assert.deepEqual(allyBoard(state()).map((row) => [row.name, row.share]), [['Leona', 0.75], ['Jinx', 0.25]]);
  assert.deepEqual(allyBoard({}), []);
});

test('the fight on screen says who hit you, and a Death Recap marks a death', () => {
  const live = latestFight(state());
  assert.deepEqual([live.died, live.active, live.dealt, live.taken.total, live.taken.all], [false, true, 700, 900, 1000]);
  const dead = state();
  dead.meter.deathRecap = { total: 500, displayTotal: 512, duration: 12.5, taken: dead.meter.fights[0].taken };
  assert.deepEqual([latestFight(dead).died, latestFight(dead).dealt], [true, 512]);
  // Games saved before this was tracked.
  assert.equal(latestFight({ meter: { fights: [{ total: 5, duration: 1 }] } }).taken, null);
  assert.equal(latestFight({ meter: { fights: [] } }), null);
  // A poke you did not answer does not replace the last real fight.
  const poked = state();
  poked.meter.fights = [{ total: 700, duration: 9 }, { total: 0, duration: 1 }];
  assert.equal(latestFight(poked).dealt, 700);
});

test('support counts healing and shields for teammates', () => {
  const support = state();
  support.healing.players[0].allies = 500;
  assert.deepEqual(teamSupport(support), { amount: 500, healing: 500, shields: 0, place: 2, of: 2 });
  assert.equal(teamSupport(state()), null);
});

test('open advice is ordered for the class that reads it', () => {
  const items = ['offense', 'antiHeal', 'defense', 'antiShield'].map((kind) => ({ kind, tone: 'warn' }));
  assert.deepEqual(sortDecisions(items, 'tank').map((item) => item.kind), ['defense', 'antiHeal', 'antiShield', 'offense']);
  assert.deepEqual(sortDecisions(items, 'marksman').map((item) => item.kind), ['offense', 'antiHeal', 'defense', 'antiShield']);
  // A clear call always comes before a hint.
  items[2].tone = 'info';
  assert.equal(sortDecisions(items, 'tank')[0].kind, 'antiHeal');
});

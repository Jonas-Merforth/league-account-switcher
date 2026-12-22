import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HealingTracker,
  antiHealAdvice,
  antiHealItemIds,
  antiShieldAdvice,
  antiShieldItemIds,
  fitThorns,
  healedBack,
  isAntiHealItem,
  isAntiShieldItem,
  judgeSecondWounds,
  shieldedShare,
  stoppable
} from './healingTracker.js';
import { DamageLive } from './damageLive.js';

test('credits heals to the healer and splits self from ally healing', () => {
  const tracker = new HealingTracker();
  tracker.heal({ sourceId: 1, targetId: 1, amount: 120 });
  tracker.heal({ sourceId: 1, targetId: 2, amount: 80 });
  tracker.heal({ sourceId: 1, targetId: 2, amount: 0 });
  tracker.heal({ sourceId: 1, targetId: 2, amount: Number.NaN });
  tracker.heal({ sourceId: 0, targetId: 2, amount: 50 });
  assert.deepEqual(tracker.totals(1), { total: 200, self: 120, allies: 80, received: 120, taken: 0 });
  assert.deepEqual(tracker.totals(2), { total: 0, self: 0, allies: 0, received: 80, taken: 0 });
  assert.equal(tracker.events, 2);
});

test('counts health lost, adding back the healing received since the last update', () => {
  const tracker = new HealingTracker();
  tracker.heal({ sourceId: 2, targetId: 1, amount: 40 });
  // The first record only sets the starting health.
  tracker.health({ id: 1, health: 1000 });
  tracker.health({ id: 1, health: 900 });
  // A heal of 50 in the same update as a 150 hit shows as a drop of 100.
  tracker.heal({ sourceId: 2, targetId: 1, amount: 50 });
  tracker.health({ id: 1, health: 800 });
  // Regeneration, a heal on its own and a respawn are not damage.
  tracker.health({ id: 1, health: 810 });
  tracker.heal({ sourceId: 1, targetId: 1, amount: 30 });
  tracker.health({ id: 1, health: 840 });
  tracker.health({ id: 1, health: 0 });
  tracker.health({ id: 1, health: 1200 });
  assert.equal(tracker.totals(1).taken, 100 + 150 + 840);
  assert.equal(tracker.totals(1).received, 120);
});

test('reads Wounds items from League item data and falls back to the known items', () => {
  const ids = antiHealItemIds([
    { id: 3075, description: '<passive>Thorns</passive> apply 40% <keyword>Wounds</keyword> for 3 seconds' },
    { id: 3123, description: '<passive>Grievous Wounds</passive> Dealing physical damage applies 40% Wounds' },
    { id: 3070, description: 'Grants mana. Woundsless' },
    { id: 1055, description: 'Restores health on hit.' }
  ]);
  assert.deepEqual(ids, [3075, 3123]);
  assert.equal(antiHealItemIds([{ id: 1055, description: 'Restores health.' }]), null);
  assert.equal(isAntiHealItem(3075, new Set(ids)), true);
  assert.equal(isAntiHealItem(3165, new Set(ids)), false);
  // Without item data, the built-in list also covers the mode variants.
  assert.equal(isAntiHealItem(3165), true);
  assert.equal(isAntiHealItem(223165), true);
  assert.equal(isAntiHealItem(1055), false);
  assert.equal(isAntiHealItem(undefined), false);
});

test('recommends anti-heal only for enemies who heal back a large share and when the team has none', () => {
  const players = [
    { name: 'Soraka', side: 'enemy', total: 9000, taken: 15000 },
    { name: 'Aatrox', side: 'enemy', total: 6000, taken: 20000 },
    { name: 'Lux', side: 'enemy', total: 1500, taken: 2000 },
    { name: 'Teemo', side: 'enemy', total: 2500, taken: 900 },
    { name: 'Vladimir', side: 'ally', total: 30000, taken: 31000 }
  ];
  const advice = antiHealAdvice(players);
  assert.deepEqual(advice.healers.map(({ name }) => name), ['Soraka', 'Aatrox']);
  assert.equal(advice.healers[0].share, 0.6);
  assert.equal(advice.recommended, true);
  assert.equal(healedBack(players[3]), null);

  const covered = antiHealAdvice(players, [
    { name: 'Malphite', item: 'Thornmail', side: 'ally', you: false },
    { name: 'Draven', item: 'Executioner’s Calling', side: 'enemy', you: false }
  ]);
  assert.deepEqual(covered.owners, [{ name: 'Malphite', item: 'Thornmail', you: false }]);
  assert.equal(covered.recommended, false);
  assert.equal(antiHealAdvice(players.slice(2)).healers.length, 0);
});

test('the live meter reports every champion’s healing by side with anti-heal holders from their items', () => {
  const live = new DamageLive('unused.pcapng');
  const players = [
    { riotId: 'Me#1', championName: 'Tahm Kench', rawChampionName: 'game_character_displayname_TahmKench', team: 'ORDER',
      items: [{ itemID: 1054, displayName: 'Doran’s Shield' }] },
    { riotId: 'Ally#1', championName: 'Malphite', rawChampionName: 'game_character_displayname_Malphite', team: 'ORDER',
      items: [{ itemID: 3076, displayName: 'Bramble Vest' }] },
    { riotId: 'Foe#1', championName: 'Soraka', rawChampionName: 'game_character_displayname_Soraka', team: 'CHAOS', items: [] }
  ];
  const data = { gameData: { gameTime: 300 }, activePlayer: { riotId: 'Me#1' }, allPlayers: players };
  const base = 0x40000040;
  live.heroModels.set(base, 'tahmkench');
  live.sample(data, 0, 0);
  assert.equal(live.owner, base);
  assert.equal(live.healingSnapshot(), null);
  live.healing.heal({ sourceId: base + 2, targetId: base + 2, amount: 2500 });
  live.healing.heal({ sourceId: base + 2, targetId: base + 2, amount: 0.5 });
  live.healing.heal({ sourceId: base, targetId: base, amount: 300 });
  for (const [health, id] of [[2000, base + 2], [0, base + 2]]) live.healing.health({ id, health });
  live.wire = { stats: { missing: 0, fragmentLoss: 0 } };
  const healing = live.healingSnapshot();
  assert.deepEqual(healing.players.map(({ name, side, you, total }) => [name, side, you, total]),
    [['Tahm Kench', 'ally', true, 300], ['Malphite', 'ally', false, 0], ['Soraka', 'enemy', false, 2500.5]]);
  assert.equal(healing.duration, 300);
  assert.equal(healing.partial, false);
  assert.deepEqual(healing.antiHeal, { healers: [{ name: 'Soraka', total: 2500.5, share: 2500.5 / 2000 }],
    owners: [{ name: 'Malphite', item: 'Bramble Vest', you: false, reflect: true }], recommended: false, combat: false });
  assert.deepEqual(live.snapshot().healing, healing);

  // League's item data replaces the built-in list.
  live.setAntiHealItems([3075]);
  live.sample(data, 0, 0);
  assert.equal(live.healingSnapshot().antiHeal.recommended, true);
});

test('tracks shield absorption only on combat-marker or HP-loss ticks and discounts smooth decay', () => {
  const tracker = new HealingTracker();
  // Shield grant pair (kind 242 granter, kind 241 target) does not double count.
  tracker.shieldGrant({ kind: 242, sourceId: 1, targetId: 1, amount: 300 });
  tracker.shieldGrant({ kind: 241, sourceId: 1, targetId: 1, amount: 300 });
  tracker.shieldGrant({ kind: 242, sourceId: 1, targetId: 2, amount: 200 });
  tracker.shieldGrant({ kind: 241, sourceId: 1, targetId: 2, amount: 200 });

  // Initial state: unit 1 has 1000 HP and 300 omni-shield + 200 magic shield.
  tracker.replication(10.0);
  tracker.vital({ id: 1, health: 1000, shield: 300, magicShield: 200 });
  // Out-of-combat expiration (no marker, no HP loss) must NOT count as absorbed.
  tracker.replication(10.1);
  tracker.vital({ id: 1, health: 1000, shield: 0, magicShield: 200 });
  assert.equal(tracker.shieldTotals(1).absorbed, 0);

  // Re-shield to 500, then absorb 350 with a combat marker (health untouched).
  tracker.replication(10.2);
  tracker.vital({ id: 1, health: 1000, shield: 500 });
  tracker.marker(1);
  tracker.replication(10.3);
  tracker.vital({ id: 1, health: 1000, shield: 150 });
  assert.equal(tracker.shieldTotals(1).absorbed, 350);

  // Decaying shield: drops 40/tick without a marker, then 140 on a combat-marker tick.
  tracker.replication(10.4);
  tracker.vital({ id: 1, health: 1000, shield: 400 });
  tracker.replication(10.5);
  tracker.vital({ id: 1, health: 1000, shield: 360 }); // 40 natural decay
  tracker.marker(1);
  tracker.replication(10.6);
  tracker.vital({ id: 1, health: 1000, shield: 220 }); // 140 drop - 40 decay = 100 absorbed
  // Remaining 220 breaks completely into HP loss (1000 -> 900): full 220 absorbed!
  tracker.replication(10.7);
  tracker.vital({ id: 1, health: 900, shield: 0, magicShield: 0 }); // 220 + 200 magic shield broke into HP loss

  const totals = tracker.shieldTotals(1);
  assert.equal(totals.absorbed, 350 + 100 + 220 + 200);
  assert.equal(totals.grantedSelf, 300);
  assert.equal(totals.grantedAllies, 200);
  assert.equal(totals.granted, 500);
  assert.equal(totals.received, 300);
  assert.equal(tracker.shieldTotals(2).received, 200);
});

test('reads Serpent’s Fang from League item data and evaluates mode-aware anti-shield advice', () => {
  const ids = antiShieldItemIds([
    { id: 6695, description: '<passive>Shield Reaver</passive> Dealing damage reduces enemy shields.' },
    { id: 3075, description: 'Applies 40% Wounds.' }
  ]);
  assert.deepEqual(ids, [6695]);
  assert.equal(isAntiShieldItem(6695, new Set(ids)), true);
  assert.equal(isAntiShieldItem(226695), true);
  assert.equal(isAntiShieldItem(3075), false);

  // Team-wide Summoner's Rift trigger: 5,000 absorbed across team (14.3% of 35,000 incoming).
  const srTeam = [
    { name: 'Lux', side: 'enemy', taken: 10000, shieldAbsorbed: 1800 },
    { name: 'Karma', side: 'enemy', taken: 10000, shieldAbsorbed: 1700 },
    { name: 'Jinx', side: 'enemy', taken: 10000, shieldAbsorbed: 1500 }
  ];
  const srAdvice = antiShieldAdvice(srTeam, [], { aram: false, localPhysicalShare: 0.85, localMelee: true });
  assert.equal(srAdvice.teamTriggered, true);
  assert.equal(srAdvice.recommended, true);
  assert.equal(srAdvice.forTeammate, false);
  assert.equal(srAdvice.cutRate, 0.5);
  assert.equal(shieldedShare(srTeam[0]), 1800 / 11800);

  // Same 5,000 / 14.3% does NOT trigger in ARAM / ARAM Mayhem (needs >=8,000 & >=15%).
  const aramUnder = antiShieldAdvice(srTeam, [], { aram: true, localPhysicalShare: 0.85, localMelee: false });
  assert.equal(aramUnder.teamTriggered, false);
  assert.equal(aramUnder.recommended, false);

  // Heavy ARAM Mayhem team shielding triggers and flags forTeammate when local player is AP.
  const aramHeavy = [
    { name: 'Sett', side: 'enemy', taken: 25000, shieldAbsorbed: 12000 },
    { name: 'Tahm Kench', side: 'enemy', taken: 30000, shieldAbsorbed: 8000 },
    { name: 'Orianna', side: 'enemy', taken: 15000, shieldAbsorbed: 3000 }
  ];
  const aramAdvice = antiShieldAdvice(aramHeavy, [], { aram: true, localPhysicalShare: 0.1, localMelee: false });
  assert.equal(aramAdvice.teamTriggered, true);
  assert.equal(aramAdvice.recommended, true);
  assert.equal(aramAdvice.forTeammate, true);
  assert.deepEqual(aramAdvice.flaggedNames, ['Sett']);

  // Owned Serpent's Fang on an ally flips recommended to false.
  const covered = antiShieldAdvice(aramHeavy, [
    { name: 'Zed', item: 'Serpent’s Fang', side: 'ally', you: false }
  ], { aram: true });
  assert.equal(covered.triggered, true);
  assert.equal(covered.recommended, false);
  assert.equal(covered.owners.length, 1);

  // Ranged AD (35% cut) at moderate 14.3% Classic shielding recommends it for a
  // melee AD ally first, then recommends personally once shields exceed 18%+ (or 22%+ for crit).
  const rangedModerate = antiShieldAdvice(srTeam, [], {
    aram: false, localPhysicalShare: 0.9, localMelee: false, localCritBuilder: true
  });
  assert.equal(rangedModerate.recommended, true);
  assert.equal(rangedModerate.forTeammate, true);
  assert.equal(rangedModerate.forTeammateReason, 'melee');

  const heavyShields = [
    { name: 'Karma', side: 'enemy', taken: 8000, shieldAbsorbed: 3000 },
    { name: 'Lulu', side: 'enemy', taken: 8000, shieldAbsorbed: 2500 },
    { name: 'Jinx', side: 'enemy', taken: 8000, shieldAbsorbed: 2000 }
  ]; // 7,500 / 31,500 = 23.8%
  const rangedHeavy = antiShieldAdvice(heavyShields, [], {
    aram: false, localPhysicalShare: 0.9, localMelee: false, localCritBuilder: true
  });
  assert.equal(rangedHeavy.recommended, true);
  assert.equal(rangedHeavy.forTeammate, false);
  assert.equal(rangedHeavy.forTeammateReason, null);
});

test('flags backline enchanters who heal teammates for a large share of enemy team damage taken', () => {
  const players = [
    { name: 'Soraka', side: 'enemy', total: 4500, self: 300, allies: 4200, taken: 700 },
    { name: 'Jinx', side: 'enemy', total: 0, self: 0, allies: 0, taken: 10000 },
    { name: 'Sion', side: 'enemy', total: 0, self: 0, allies: 0, taken: 12000 }
  ];
  const advice = antiHealAdvice(players);
  assert.equal(advice.recommended, true);
  assert.equal(advice.healers.length, 1);
  assert.equal(advice.healers[0].name, 'Soraka');
  assert.equal(advice.healers[0].teamHealer, true);
  assert.ok(Math.abs(advice.healers[0].share - (4200 / 22700)) < 1e-9);
});

test('separates champion-combat healing from out-of-combat jungle/fountain healing for anti-heal advice', () => {
  const tracker = new HealingTracker();
  // Unit 1 (jungler): takes 5,000 dmg in champion combat, heals only 500 in combat
  // plus 4,000 out of combat (jungle camps / fountain) -> 45% total, but only 10% in combat!
  tracker.replication(1, 10_000);
  tracker.vital({ id: 1, health: 2000 });
  tracker.marker(1, { champion: true, time: 11_000 });
  tracker.heal({ sourceId: 1, targetId: 1, amount: 500, time: 12_000 });
  tracker.replication(2, 12_500);
  tracker.vital({ id: 1, health: 500 }); // lost = 2000 - 500 + 500 = 2000 combatTaken
  // Out-of-combat heals 10s later (well outside 5s champion-combat window)
  tracker.heal({ sourceId: 1, targetId: 1, amount: 4000, time: 25_000 });
  tracker.replication(3, 25_500);
  tracker.vital({ id: 1, health: 2000 });

  // Unit 2 (drain healer): takes 6,000 dmg in champion combat, heals 2,400 in combat (40%)
  tracker.replication(4, 30_000);
  tracker.vital({ id: 2, health: 3000 });
  tracker.marker(2, { champion: true, time: 31_000 });
  tracker.heal({ sourceId: 2, targetId: 2, amount: 2400, time: 32_000 });
  tracker.replication(5, 32_500);
  tracker.vital({ id: 2, health: 400 }); // lost = 3000 - 400 + 2400 = 5000 combatTaken

  const jg = tracker.totals(1);
  const aatrox = tracker.totals(2);
  assert.equal(jg.total, 4500);
  assert.equal(jg.combatTotal, 500);
  assert.equal(jg.combatTaken, 2000);
  assert.equal(aatrox.combatTotal, 2400);
  assert.equal(aatrox.combatTaken, 5000);

  const advice = antiHealAdvice([
    { name: 'Diana', side: 'enemy', ...jg },
    { name: 'Aatrox', side: 'enemy', ...aatrox }
  ]);
  assert.equal(advice.recommended, true);
  assert.deepEqual(advice.healers.map((h) => h.name), ['Aatrox']);
  assert.ok(Math.abs(advice.healers[0].share - (2400 / 5000)) < 1e-9);
});

test('a second Wounds item counts only healing after the first, and only what it missed', () => {
  const tracker = new HealingTracker();
  const heal = (amount, time) => tracker.heal({ sourceId: 7, targetId: 7, amount, time });
  tracker.marker(7, { champion: true, time: 1000 });
  tracker.touch(7, 1000, 'magic');
  heal(500, 2000);
  assert.equal(tracker.totals(7).couldSince, undefined);
  // A teammate buys Wounds.
  tracker.trackWounds(true);
  assert.equal(tracker.woundsSince, 2000);
  tracker.marker(7, { champion: true, time: 5000 });
  tracker.touch(7, 5000, 'magic');
  heal(300, 5500);
  // Their hit covers this one, so yours adds nothing.
  tracker.wound(7, 6000);
  heal(700, 6500);
  assert.deepEqual(tracker.totals(7).could, { physical: 0, magic: 800, thorns: 0 });
  assert.deepEqual(tracker.totals(7).couldSince, { physical: 0, magic: 300, thorns: 0 });
  // They sell it and someone buys one again later.
  tracker.trackWounds(false);
  assert.equal(tracker.totals(7).couldSince, undefined);
  tracker.trackWounds(true);
  assert.equal(tracker.totals(7).couldSince, undefined);

  const stop = stoppable([{ couldSince: { physical: 0, magic: 5000, thorns: 0 } }, { couldSince: { physical: 100, magic: 0, thorns: 0 } }, {}], 'couldSince');
  assert.deepEqual(stop, { physical: 40, magic: 2000, thorns: 0 });
  assert.deepEqual(judgeSecondWounds({ stop, damage: 20_000 }, 'magic'), { line: 'magic', stopped: 2000, share: 0.1 });
  // Under 8% it stays quiet, unless it was already shown.
  assert.equal(judgeSecondWounds({ stop, damage: 27_000 }, 'magic'), null);
  assert.equal(judgeSecondWounds({ stop, damage: 27_000 }, 'magic', true).stopped, 2000);
  assert.equal(judgeSecondWounds({ stop, damage: 3000 }, 'magic'), null);
});

test('your own Thornmail settles the advice only while the healers attack you', () => {
  const swain = (thorns, applied = 0) => ({ name: 'Swain', side: 'enemy', combatReceived: 5000, combatTaken: 10_000, attackShare: 0.05,
    could: { physical: 0, magic: 0, thorns }, woundApplied: applied });
  const mine = [{ name: 'Malphite', item: 'Bramble Vest', side: 'ally', you: true, reflect: true }];
  // Reached by 4% of the healing: a damage dealer has to add the rest.
  const missed = antiHealAdvice([swain(200)], mine);
  assert.equal(missed.recommended, true);
  assert.equal(missed.thornsOnly, true);
  assert.equal(missed.ownReflectOnly, true);
  assert.deepEqual(missed.thorns, { reach: 0.04, missed: true });
  // 600 healing under it was 1,000 at full size, and 5,400 of 10,400 was reached.
  const reached = antiHealAdvice([swain(1000, 600)], mine);
  assert.equal(reached.recommended, false);
  assert.equal(reached.ownReflectOnly, undefined);
  assert.ok(Math.abs(reached.thorns.reach - 2000 / 5400) < 1e-9);
  // The first verdict falls at 12%. After that, only a clear change counts.
  const verdict = (thorns, thornsMissed) => antiHealAdvice([swain(thorns)], mine, { thornsMissed }).thorns.missed;
  assert.deepEqual([verdict(550, null), verdict(650, null)], [true, false]);
  assert.deepEqual([verdict(550, false), verdict(200, false)], [false, true]);
  assert.deepEqual([verdict(650, true), verdict(950, true)], [true, false]);

  // Healing a teammate already wounds is left out: 500 of the other 4,000.
  const mate2 = [{ name: 'Jinx', item: 'Mortal Reminder', side: 'ally', you: false, reflect: false }];
  assert.equal(antiHealAdvice([swain(500, 1000)], mate2).thorns.reach, 500 / 4000);

  // A teammate's Thornmail is judged by how the healers fight you.
  const mate = [{ name: 'Rammus', item: 'Thornmail', side: 'ally', you: false, reflect: true }];
  const attacker = { ...swain(0), name: 'Aatrox', attackShare: 0.5 };
  assert.equal(antiHealAdvice([swain(0), { ...attacker, combatReceived: 9000, combatTaken: 20_000 }], mate).recommended, false);
  const abilities = antiHealAdvice([swain(0), { ...attacker, combatReceived: 3000 }], mate);
  assert.equal(abilities.recommended, true);
  assert.equal(abilities.ownReflectOnly, undefined);
});

test('lists enemies whose Wounds items cut your own healing', () => {
  const advice = antiHealAdvice([{ name: 'Jinx', side: 'enemy' }], [
    { name: 'Jinx', item: 'Mortal Reminder', side: 'enemy', you: false, reflect: false },
    { name: 'Nautilus', item: 'Thornmail', side: 'enemy', you: false, reflect: true },
    { name: 'Brand', item: 'Morellonomicon', side: 'ally', you: true, reflect: false }
  ]);
  assert.deepEqual(advice.enemyOwners, [{ name: 'Jinx', item: 'Mortal Reminder' }, { name: 'Nautilus', item: 'Thornmail', reflect: true }]);
  assert.equal(antiHealAdvice([], []).enemyOwners, undefined);
});

test('a tank the healers rarely attack is not told to buy Bramble Vest', () => {
  assert.deepEqual(fitThorns({ part: 3076, line: 'thorns', fit: 'good' }, true), { part: 3076, line: 'thorns', fit: 'poor', reason: 'rarely-attacked' });
  assert.deepEqual(fitThorns({ part: 3076, line: 'thorns', fit: 'poor', reason: 'rarely-attacked' }, false), { part: 3076, line: 'thorns', fit: 'good' });
  // An Oblivion Orb a tank with AP can buy stays as it is.
  assert.deepEqual(fitThorns({ part: 3916, line: 'magic', fit: 'part' }, true), { part: 3916, line: 'magic', fit: 'part' });
  assert.equal(fitThorns(null, true), null);
});

// A live game with you, one teammate and one enemy healer.
function liveGame({ champion, roles, mate = 'Rammus' }) {
  const live = new DamageLive('unused.pcapng');
  const model = (name) => `game_character_displayname_${name}`;
  const base = 0x40000040;
  live.heroModels.set(base, champion.toLowerCase());
  live.setChampionRoles(new Map([[champion.toLowerCase(), roles]]));
  live.wire = { stats: { missing: 0, fragmentLoss: 0 } };
  live.tracker.reset({ gameId: 'test' });
  let gameTime = 300;
  const sample = (mine = [], mates = [], foes = []) => live.sample({ gameData: { gameTime: gameTime++, gameMode: 'KIWI', mapNumber: 12 }, activePlayer: { riotId: 'Me#1' }, allPlayers: [
    { riotId: 'Me#1', championName: champion, rawChampionName: model(champion), team: 'ORDER', items: mine },
    { riotId: 'Ally#1', championName: mate, rawChampionName: model(mate), team: 'ORDER', items: mates },
    { riotId: 'Foe#1', championName: 'Swain', rawChampionName: model('Swain'), team: 'CHAOS', items: foes }] }, 0, 0);
  sample();
  const [me, , foe] = [base, base + 1, base + 2];
  let time = 1000, health = 4000, hits = 0;
  // One exchange: your hit, their basic attack on you, then their heal.
  const exchange = ({ school = 'magic', damage = 1000, attacked = false, heal = 1000 }) => {
    time += 10_000;
    live.healing.marker(foe, { champion: true, time });
    live.healing.touch(foe, time, school);
    if (attacked) live.healing.touch(foe, time, 'thorns');
    if (damage) {
      live.penetration.recordHit({ targetId: foe, schools: { physical: school === 'physical' ? damage : 0, magic: school === 'magic' ? damage : 0, true: 0 } });
      live.tracker.add({ id: String(++hits), time: time / 1000, packetTime: time + 1, sourceId: String(me), targetId: foe, targetKind: 'unclassified', amount: damage,
        schools: { physical: school === 'physical' ? damage : 0, magic: school === 'magic' ? damage : 0, true: 0 } });
    }
    live.healing.heal({ sourceId: foe, targetId: foe, amount: heal, time: time + 1000 });
    live.healing.replication(time + 1500, time + 1500);
    live.healing.vital({ id: foe, health: health = Math.max(100, health - 1000 - heal) });
    live.healing.vital({ id: foe, health: health = 4000 });
  };
  return { live, sample, exchange, advice: () => live.snapshot().healing.antiHeal };
}

test('the live advice for a tank depends on whether the healers attack it', () => {
  const { live, sample, exchange, advice } = liveGame({ champion: 'Malphite', roles: ['tank'] });
  for (let i = 0; i < 5; i++) exchange({ school: 'physical' });
  const rare = advice();
  assert.equal(rare.recommended, true);
  assert.deepEqual([rare.pick.part, rare.pick.fit, rare.pick.reason], [3076, 'poor', 'rarely-attacked']);
  // With Bramble Vest on, no other item of theirs is named, and a damage dealer is still needed.
  sample([{ itemID: 3076, displayName: 'Bramble Vest' }]);
  const owned = advice();
  assert.equal(owned.ownReflectOnly, true);
  assert.equal(owned.pick, undefined);
  // The healer starts to attack them, and Thornmail reaches the healing.
  for (let i = 0; i < 4; i++) exchange({ school: 'physical', attacked: true });
  const reached = advice();
  assert.equal(reached.recommended, false);
  assert.equal(live.thornsMissed, false);
});

test('the live advice names your own item next to a teammate’s while it still adds enough', () => {
  const { sample, exchange, advice } = liveGame({ champion: 'Brand', roles: ['mage'], mate: 'Jinx' });
  for (let i = 0; i < 5; i++) exchange({});
  const first = advice();
  assert.deepEqual([first.recommended, first.pick.name, first.pick.fit], [true, 'Oblivion Orb', 'good']);
  // Jinx buys Executioner's Calling, and Swain buys a Wounds item that cuts your healing.
  sample([], [{ itemID: 3123, displayName: 'Executioner’s Calling' }], [{ itemID: 3165, displayName: 'Morellonomicon' }]);
  const bought = advice();
  assert.equal(bought.recommended, false);
  // Nothing healed since the purchase yet.
  assert.equal(bought.asSecond, undefined);
  assert.deepEqual(bought.enemyOwners, [{ name: 'Swain', item: 'Morellonomicon' }]);
  for (let i = 0; i < 5; i++) exchange({});
  const { asSecond } = advice();
  assert.ok(Math.abs(asSecond.share - 5 * 1000 * 0.4 / 5000) < 1e-9);
  assert.equal(asSecond.stopped, 2000);
  assert.equal(asSecond.pick.name, 'Oblivion Orb');
  // Once you own one too, nothing more is asked of you.
  sample([{ itemID: 3916, displayName: 'Oblivion Orb' }], [{ itemID: 3123, displayName: 'Executioner’s Calling' }]);
  assert.equal(advice().asSecond, undefined);
});

test('the Serpent’s Fang line does not blink while a share sits near the threshold', () => {
  // ARAM needs 15% for the team. One champion holds all shields, below its own line.
  const team = (share) => ['Lux', 'Karma', 'Jinx', 'Lulu', 'Sett'].map((name) => ({ name, side: 'enemy', taken: 20_000 * (1 - share), shieldAbsorbed: 20_000 * share }));
  const ask = (share, last = null) => antiShieldAdvice(team(share), [], { aram: true, localPhysicalShare: 0.9, localMelee: true, last });
  assert.equal(ask(0.149).triggered, false);
  const shown = ask(0.151);
  assert.equal(shown.recommended, true);
  assert.equal(ask(0.149, shown).recommended, true);
  // Clearly below the line it goes, and it needs the full share to come back.
  const gone = ask(0.115, shown);
  assert.equal(gone.triggered, false);
  assert.equal(ask(0.149, gone).triggered, false);
});

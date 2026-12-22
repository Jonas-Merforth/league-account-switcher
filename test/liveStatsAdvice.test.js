import test from 'node:test';
import assert from 'node:assert/strict';
import { HealingTracker, antiHealAdvice, healedBack, healingReceived, judgeOwnWounds } from '../src/core/healingTracker.js';
import { DamageLive } from '../src/core/damageLive.js';
import { DamageTracker } from '../src/core/damageTracker.js';
import { buildKind, woundsPick, itemTraits, DEFAULT_DAMAGE_ITEMS } from '../src/core/penetrationItems.js';
import { basicAttackHashes, elfHash, fnvHash } from '../src/core/damageSources.js';
import { antiHealMessage, antiShieldMessage, penetrationMessage } from '../src/renderer/adviceText.js';

test('anti-heal looks at healing received, so the healed carry is flagged and the enchanter is a team healer', () => {
  const players = [
    { name: 'Soraka', side: 'enemy', total: 6000, self: 500, allies: 5500, received: 600, taken: 2400,
      combatTotal: 5000, combatAllies: 4600, combatReceived: 500, combatTaken: 2000 },
    { name: 'Jinx', side: 'enemy', total: 300, self: 300, allies: 0, received: 3500, taken: 9000,
      combatTotal: 250, combatAllies: 0, combatReceived: 3000, combatTaken: 8000 }
  ];
  // Each row shows what the champion received: Soraka 600 / 2,400, Jinx 3,500 / 9,000.
  assert.equal(healingReceived(players[0]), 600);
  assert.equal(healedBack(players[0]), 0.25);
  assert.ok(Math.abs(healedBack(players[1]) - 3500 / 9000) < 1e-9);

  const advice = antiHealAdvice(players);
  assert.equal(advice.recommended, true);
  const jinx = advice.healers.find((healer) => healer.name === 'Jinx');
  const soraka = advice.healers.find((healer) => healer.name === 'Soraka');
  assert.equal(jinx.share, 3000 / 8000);
  assert.equal(jinx.teamHealer, undefined);
  assert.equal(soraka.teamHealer, true);
  assert.equal(soraka.share, 4600 / 10000);
  assert.ok(advice.healers.every((healer) => healer.share <= 1));
});

test('games saved before received healing was tracked fall back to self-healing', () => {
  assert.equal(healingReceived({ total: 900, self: 700, allies: 200 }), 700);
  assert.equal(healingReceived({ total: 900 }), 900);
});

test('tracks how much enemy fight healing landed under Wounds once an ally owns a Wounds item', () => {
  const tracker = new HealingTracker();
  tracker.marker(7, { champion: true, time: 1000 });
  // Before anyone owns Wounds, fight healing is not checked.
  tracker.heal({ sourceId: 7, targetId: 7, amount: 400, time: 1500 });
  assert.equal(tracker.totals(7).woundEligible, undefined);

  tracker.trackWounds(true);
  tracker.marker(7, { champion: true, time: 10_000 });
  tracker.heal({ sourceId: 7, targetId: 7, amount: 600, time: 10_500 });
  tracker.wound(7, 11_000);
  tracker.heal({ sourceId: 7, targetId: 7, amount: 240, time: 12_000 });
  // The 3 second effect has run out.
  tracker.heal({ sourceId: 7, targetId: 7, amount: 400, time: 14_500 });
  // Out of combat healing is left out.
  tracker.heal({ sourceId: 7, targetId: 7, amount: 900, time: 40_000 });
  const totals = tracker.totals(7);
  assert.equal(totals.woundEligible, 1240);
  assert.equal(totals.woundApplied, 240);

  const enemy = { name: 'Aatrox', side: 'enemy', ...totals, combatReceived: 3000, combatTaken: 6000 };
  const holders = [{ name: 'Brand', item: 'Morellonomicon', side: 'ally', you: true }];
  const advice = antiHealAdvice([enemy], holders);
  assert.equal(advice.recommended, false);
  assert.equal(advice.combat, true);
  // A wounded heal of 240 would have been 400 without Wounds: 400 / (400 + 1,000).
  assert.ok(Math.abs(advice.wounds.coverage - 400 / 1400) < 1e-9);
  assert.equal(advice.wounds.unwounded, 1000);
  // One owner usually covers about a quarter, so 29% is not called rare.
  assert.equal(advice.wounds.low, false);
  assert.ok(Math.abs(advice.wounds.stopped - 160) < 1e-9);
  assert.equal(antiHealAdvice([{ ...enemy, woundEligible: 6000, woundApplied: 200 }], holders).wounds.low, true);
  assert.equal(advice.wounds.upperBound, false);
  assert.deepEqual(advice.wounds.top, [{ name: 'Aatrox', unwounded: 1000 }]);
  // Without a Wounds owner, or with too little fight healing, there is no coverage figure.
  assert.equal(antiHealAdvice([enemy]).wounds, undefined);
  assert.equal(antiHealAdvice([{ ...enemy, woundEligible: 900, woundApplied: 0 }], holders).wounds, undefined);

  // Lifesteal on an enemy who is not a flagged healer does not drag the figure down.
  const bystander = { name: 'Zed', side: 'enemy', woundEligible: 5000, woundApplied: 0, combatReceived: 900, combatTaken: 9000 };
  const focused = antiHealAdvice([enemy, bystander], holders);
  assert.deepEqual(focused.healers.map((healer) => healer.name), ['Aatrox']);
  assert.equal(focused.wounds.unwounded, 1000);

  // A teammate's Thornmail is credited for abilities too, so the figure is a ceiling.
  const thorns = [{ name: 'Malphite', item: 'Thornmail', side: 'ally', you: false, reflect: true }];
  assert.equal(antiHealAdvice([enemy], thorns).wounds.upperBound, true);
  assert.equal(antiHealAdvice([enemy], [{ ...thorns[0], you: true }]).wounds.upperBound, false);
});

test('the live meter wounds enemies an ally Wounds owner damages, and attackers who hit a Thornmail owner', () => {
  const live = new DamageLive('unused.pcapng');
  live.owner = 1;
  live.heroModels.set(1, 'brand').set(2, 'malphite').set(3, 'aatrox').set(4, 'vladimir');
  live.heroes = live.heroModels;
  for (const [model, name] of [['brand', 'Brand'], ['malphite', 'Malphite'], ['aatrox', 'Aatrox'], ['vladimir', 'Vladimir']]) {
    live.rosterNames.set(model, name);
  }
  live.teamLive.setTeams(new Map([[1, 100], [2, 100], [3, 200], [4, 200]]));
  live.antiHealHolders = [
    { name: 'Brand', item: 'Morellonomicon', side: 'ally', you: true, reflect: false },
    { name: 'Malphite', item: 'Thornmail', side: 'ally', you: false, reflect: true },
    { name: 'Vladimir', item: 'Morellonomicon', side: 'enemy', you: false, reflect: false }
  ];
  live.refreshWoundHolders();
  assert.deepEqual([...live.woundHolders], [[1, 'hit'], [2, 'reflect']]);
  assert.equal(live.healing.woundsActive, true);

  // Brand damages Aatrox, Vladimir hits Malphite, and Malphite hits Vladimir back.
  live.teamLive.events.push({ sourceId: 1, targetId: 3, amount: 100, time: 10, exact: true });
  live.noteWounds(5000);
  assert.equal(live.healing.units.get(3).woundAt, 5000);
  live.teamLive.events.push({ sourceId: 4, targetId: 2, amount: 80, time: 11, exact: false });
  live.noteWounds(6000);
  assert.equal(live.healing.units.get(4).woundAt, 6000);
  // A Thornmail owner's own hits do not apply Wounds.
  live.teamLive.events.push({ sourceId: 2, targetId: 3, amount: 60, time: 12, exact: false });
  live.noteWounds(9000);
  assert.equal(live.healing.units.get(3).woundAt, 5000);

  live.antiHealHolders = [];
  live.refreshWoundHolders();
  assert.equal(live.healing.woundsActive, false);
});

test('your own Thornmail only wounds champions whose basic attacks hit you', () => {
  const live = new DamageLive('unused.pcapng');
  live.owner = 2;
  live.woundHolders = new Map([[2, 'reflect']]);
  live.heroModels.set(2, 'malphite').set(3, 'aatrox');
  live.heroes = live.heroModels;
  live.teamLive.setTeams(new Map([[2, 100], [3, 200]]));
  // The estimate's copy of a hit on you is not used for your own Thornmail.
  live.teamLive.events.push({ sourceId: 3, targetId: 2, amount: 80, time: 11, exact: true });
  live.noteWounds(4000);
  assert.equal(live.healing.units.get(3)?.woundAt ?? null, null);
  // Hits on you arrive on your own stream, where basic attacks can be told apart.
  live.initialize('Build Version: Version 16.24.850.1234\nCommand line: "127.0.0.1 5000 AAECAwQFBgcICQoLDA0ODw== 12345678"');
  live.ownerVerified = true;
  const hit = (slot, hash, time) => ({ statDirection: 'incoming', candidateTargetNetId: 2, candidateSourceNetId: 3,
    candidateSlot: slot, candidateHash: hash, candidateAmount: 120, time });
  const onDamage = (event) => live.wire.onDamage(event);
  onDamage(hit(0, elfHash('AatroxQ'), 5000));
  assert.equal(live.healing.units.get(3)?.woundAt ?? null, null);
  onDamage(hit(64, elfHash('AatroxBasicAttack'), 6000));
  assert.equal(live.healing.units.get(3).woundAt, 6000);
});

test('incoming hits are split into basic attacks and everything else', () => {
  const live = new DamageLive('unused.pcapng');
  live.heroModels.set(9, 'aatrox');
  live.heroes = live.heroModels;
  assert.ok(basicAttackHashes('Aatrox').has(elfHash('aatroxbasicattack2')));
  // A hit in a basic attack slot, a hit named as the attacker's basic attack, and an ability.
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 65, candidateHash: 1 }), true);
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 63, candidateHash: elfHash('AatroxCritAttack') }), true);
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 0, candidateHash: elfHash('AatroxQ') }), false);
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 77, candidateSlot: 4294967295, candidateHash: elfHash('AatroxBasicAttack') }), false);
  // League marks the attack itself, also when an ability replaces it. Heartsteel carries the mark too, but comes from an item.
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 1, candidateHash: elfHash('AatroxQ'), hitKind: 4 }), true);
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 1, candidateHash: fnvHash('SpellOriginItem'), hitKind: 4 }), false);
  // Burns and on-hit items that ride on an attack are effects.
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 65, candidateHash: elfHash('AatroxBasicAttack'), hitKind: 1 }), false);
  assert.equal(live.isBasicAttack({ candidateSourceNetId: 9, candidateSlot: 65, candidateHash: elfHash('AatroxBasicAttack'), hitKind: 0, candidateScriptHash: elfHash('6653Burn') }), false);
  assert.ok(basicAttackHashes('Caitlyn').has(elfHash('CaitlynPassive')));

  const tracker = new DamageTracker();
  tracker.reset({ gameId: 'test', startedAt: 0 });
  const hit = (id, amount, attack) => tracker.add({ id, time: 1, amount, incoming: true, sourceId: '9', targetId: 1,
    schools: { physical: amount }, targetKind: 'unclassified', ability: null, ...(attack && { attack: true }) });
  hit('a', 300, true);
  hit('b', 500, false);
  hit('c', 200, true);
  const { incoming } = tracker.snapshot({ sourceId: '1', now: 2, targetKinds: new Map([[9, 'champion']]) });
  assert.equal(incoming.attackers[0].kind, 'champion');
  assert.equal(incoming.attackers[0].amount, 1000);
  assert.equal(incoming.attackers[0].attack, 500);
});

// Percentages follow the system locale ("46 %" in some), so compare without the space.
const plain = (message) => ({ ...message, text: message.text.replace(/\u00a0|\s(?=%)/g, '') });

test('the anti-heal banner keeps healed champions and enchanters in separate sentences', () => {
  const advice = {
    healers: [
      { name: 'Soraka', total: 4600, share: 0.46, teamHealer: true },
      { name: 'Jinx', total: 3000, share: 0.375 },
      { name: 'Vladimir', total: 2800, share: 0.47 }
    ],
    owners: [], recommended: true, combat: true
  };
  const message = plain(antiHealMessage(advice, true));
  assert.equal(message.tone, 'warn');
  assert.match(message.text, /^Soraka heals teammates for 46% of their team’s damage taken in fights\. Jinx is healed back 38% of damage taken in fights, Vladimir 47%\./);
  // Saved games without fight data do not claim "in fights".
  assert.doesNotMatch(antiHealMessage({ ...advice, combat: false }, false).text, /in fights/);

  const covered = plain(antiHealMessage({ ...advice, recommended: false,
    owners: [{ name: 'Malphite', item: 'Thornmail', you: false }],
    wounds: { coverage: 0.3, unwounded: 4000, low: true, upperBound: true, top: [{ name: 'Jinx', unwounded: 2500 }] } }, true));
  assert.equal(covered.title, 'Anti-heal is rarely applied');
  assert.match(covered.text, /Wounds covered at most ≈30%/);
});

test('the Serpent’s Fang banner quotes the cut for whoever should buy it', () => {
  const base = { triggered: true, recommended: true, teamTriggered: true, teamShare: 0.2, teamAbsorbed: 6000,
    shielders: [{ name: 'Lulu', share: 0.3 }], owners: [], forTeammate: true, cutRate: 0.35 };
  assert.match(plain(antiShieldMessage({ ...base, forTeammateReason: 'melee' }, true)).text, /~50% shield cut/);
  assert.match(plain(antiShieldMessage({ ...base, forTeammateReason: 'ap' }, true)).text, /~35%–50% shield cut/);
  assert.match(plain(antiShieldMessage({ ...base, forTeammate: false, forTeammateReason: null }, true)).text, /~35% shield cut/);
});

test('finished games word the advice as a look back', () => {
  const heal = { recommended: true, healers: [{ name: 'Soraka', share: .4 }] };
  assert.match(antiHealMessage(heal, true).text, /has a Wounds item yet\.$/);
  assert.match(antiHealMessage(heal, false).text, /^Soraka was healed back 40\s?% .* had a Wounds item\.$/);

  const next = { kind: 'percent-pen', tone: 'warn', title: 'Void Staff first', text: 'Est. total damage · Void Staff +36% vs Rabadon’s +19%' };
  assert.equal(penetrationMessage(next, true).title, 'Void Staff first');
  assert.equal(penetrationMessage(next, false).title, 'Final build · Void Staff first');
  const owned = { kind: 'owned', tone: 'ok', title: 'Your penetration', text: 'Void Staff adds +20% magic dmg right now · +155 bonus dmg so far.' };
  assert.deepEqual(penetrationMessage(owned, false),
    { tone: 'ok', title: 'Your penetration', text: 'Void Staff added +20% magic dmg at the end · +155 bonus dmg.' });
  assert.equal(penetrationMessage(null, false), null);
});

test('a shield that runs out in a fight is not absorbed damage', () => {
  const tracker = new HealingTracker();
  const tick = (time, record, { hit = false } = {}) => {
    if (hit) tracker.marker(1, { champion: true, time });
    tracker.replication(time, time);
    tracker.vital({ id: 1, ...record });
    tracker.flushTick();
  };
  const absorbed = () => tracker.shieldTotals(1).absorbed;
  tick(1000, { health: 1000, shield: 300 });
  // Gone in a tick with a hit marker but no health lost: it ran out.
  tick(3000, { health: 1000, shield: 0 }, { hit: true });
  assert.equal(absorbed(), 0);
  // Partly used up by a hit.
  tick(4000, { health: 1000, shield: 300 });
  tick(4500, { health: 1000, shield: 180 }, { hit: true });
  assert.equal(absorbed(), 120);
  // A hit that breaks a shield also costs health.
  tick(5000, { health: 950, shield: 0 }, { hit: true });
  assert.equal(absorbed(), 300);
});

test('a flagged healer stays flagged until it clearly drops below the line', () => {
  const at = (share) => [{ name: 'Swain', side: 'enemy', combatReceived: share * 20_000, combatTaken: 20_000 }];
  assert.equal(antiHealAdvice(at(0.24)).healers.length, 0);
  const flagged = new Set(antiHealAdvice(at(0.26)).healers.map((healer) => healer.name));
  assert.equal(antiHealAdvice(at(0.21), [], { flagged }).healers.length, 1);
  assert.equal(antiHealAdvice(at(0.19), [], { flagged }).healers.length, 0);
});

test('measures what Wounds on your own hits would have stopped', () => {
  const tracker = new HealingTracker();
  tracker.marker(7, { champion: true, time: 1000 });
  tracker.touch(7, 1000, 'physical');
  tracker.heal({ sourceId: 7, targetId: 7, amount: 1000, time: 3000 });
  tracker.marker(7, { champion: true, time: 5000 });
  tracker.heal({ sourceId: 7, targetId: 7, amount: 1000, time: 5500 });
  assert.deepEqual(tracker.totals(7).could, { physical: 1000, magic: 0, thorns: 0 });
  const enemy = { name: 'Swain', side: 'enemy', combatReceived: 4000, combatTaken: 10_000, could: { physical: 2500, magic: 0, thorns: 0 } };
  const { own } = antiHealAdvice([enemy], [], { ownDamage: 10_000 });
  assert.equal(own.stop.physical, 1000);
  assert.deepEqual(judgeOwnWounds(own, 'physical'), { line: 'physical', stopped: 1000, share: 0.1, worthIt: true, rare: false });
  // Bramble Vest would have stopped nothing: they never attacked you.
  assert.equal(judgeOwnWounds(own, 'thorns').rare, true);
});

test('a teammate’s Thornmail does not settle the advice against ability healers', () => {
  const healer = (attackShare) => [{ name: 'Swain', side: 'enemy', combatReceived: 5000, combatTaken: 10_000, attackShare }];
  const holders = [{ name: 'Malphite', item: 'Thornmail', side: 'ally', you: false, reflect: true }];
  assert.equal(antiHealAdvice(healer(0.05), holders).recommended, true);
  assert.equal(antiHealAdvice(healer(0.05), holders).thornsOnly, true);
  assert.equal(antiHealAdvice(healer(0.8), holders).recommended, false);
  const both = [...holders, { name: 'Jinx', item: 'Mortal Reminder', side: 'ally', you: true, reflect: false }];
  assert.equal(antiHealAdvice(healer(0.05), both).recommended, false);
});

test('picks the Wounds item for the build', () => {
  const traits = itemTraits([
    { id: 3031, categories: ['Damage', 'CriticalStrike'], priceTotal: 3500 }, { id: 3124, categories: ['Damage', 'AttackSpeed', 'OnHit'], priceTotal: 3000 },
    { id: 6699, categories: ['Damage', 'ArmorPenetration'], priceTotal: 2900 }, { id: 6653, categories: ['Health', 'SpellDamage'], priceTotal: 3000 },
    { id: 3084, categories: ['Health'], priceTotal: 3000 }, { id: 3065, categories: ['Health', 'SpellBlock'], priceTotal: 2700 },
    { id: 6617, categories: ['SpellDamage', 'Health'], priceTotal: 2200, description: '10% <attention>Heal and Shield Power</attention>' }
  ]);
  const kind = (inventory, build = {}) => buildKind({ build, inventory, traits });
  const part = (...args) => { const pick = woundsPick({ kind: kind(...args), inventory: args[0], items: DEFAULT_DAMAGE_ITEMS }); return [pick.part, pick.finish, pick.fit]; };
  assert.deepEqual(part([3031], { attackRange: 550 }), [3123, 3033, 'good']);
  assert.deepEqual(part([3031, 3036], { attackRange: 550 }), [3123, null, 'part']);
  assert.deepEqual(part([3124], { attackRange: 550 }), [3123, null, 'part']);
  assert.deepEqual(part([6699], { attackRange: 125 }), [3123, 6609, 'good']);
  assert.deepEqual(part([6653], { attackRange: 550 }), [3916, 3165, 'good']);
  assert.deepEqual(part([6617], { attackRange: 550 }), [3916, null, 'poor']);
  assert.deepEqual(part([3084, 3065], { attackRange: 125 }), [3076, 3075, 'good']);
  // Tanks buy Bramble Vest. When the healers rarely attack them, a damage
  // dealer should buy instead, unless the tank already owns AP.
  const tank = (stop, last, inventory = [3084]) => { const pick = woundsPick({ kind: 'tank', stop, last, inventory, traits }); return [pick.part, pick.fit]; };
  assert.deepEqual(tank({ physical: 0, magic: 400, thorns: 300 }), [3076, 'good']);
  assert.deepEqual(tank({ physical: 0, magic: 900, thorns: 300 }), [3076, 'poor']);
  assert.deepEqual(tank({ physical: 0, magic: 900, thorns: 300 }, null, [3084, 6653]), [3916, 'part']);
  // Once given, an answer keeps its place until the other clearly beats it.
  assert.deepEqual(tank({ physical: 0, magic: 500, thorns: 300 }, 'vest'), [3076, 'good']);
  assert.deepEqual(tank({ physical: 0, magic: 400, thorns: 300 }, 'orb'), [3076, 'poor']);
});

test('regeneration counts toward anti-heal, but growth, respawns and gaps do not', () => {
  const tracker = new HealingTracker();
  const vital = (time, record) => { tracker.replication(time, time); tracker.vital({ id: 7, ...record }); tracker.flushTick(); };
  tracker.marker(7, { champion: true, time: 1000 });
  vital(1000, { health: 2000, maxHealth: 5000 });
  vital(1500, { health: 2040 });
  assert.equal(tracker.totals(7).regen, 40);
  assert.equal(tracker.totals(7).combatRegen, 40);
  // A heal explains part of the gain, a bigger health bar the rest.
  tracker.heal({ sourceId: 7, targetId: 7, amount: 100, time: 1800 });
  vital(2000, { health: 2200, maxHealth: 5060 });
  assert.equal(tracker.totals(7).regen, 40);
  // Out of sight for a while, and back from the dead.
  vital(9000, { health: 2300 });
  vital(9100, { health: 0 });
  vital(9300, { health: 5060 });
  assert.equal(tracker.totals(7).regen, 40);
  const mundo = { name: 'Dr. Mundo', side: 'enemy', combatReceived: 4200, combatRegen: 3200, combatTaken: 20_000 };
  assert.equal(antiHealAdvice([mundo]).healers.length, 1);
  assert.equal(antiHealAdvice([{ ...mundo, combatRegen: 0 }]).healers.length, 0);
});

test('the anti-heal banner names the item, its price and what it would have done', () => {
  const advice = { healers: [{ name: 'Vladimir', total: 9000, share: 0.57 }, { name: 'Swain', total: 6000, share: 0.47 }], owners: [], recommended: true, combat: true,
    pick: { part: 3123, line: 'physical', finish: 3033, fit: 'good', gold: 800, name: 'Executioner’s Calling', finishName: 'Mortal Reminder' },
    own: { stop: { physical: 2400, magic: 0, thorns: 0 }, damage: 40_000, line: 'physical', stopped: 2400, share: 0.06, worthIt: true, rare: false } };
  const message = plain(antiHealMessage(advice, true));
  assert.equal(message.title, 'Buy Executioner’s Calling (800g) · anti-heal');
  assert.match(message.text, /Yours would have stopped ≈2.400 healing so far \(6% of your damage\)\. The part is enough for now\. Mortal Reminder can wait\.$/);
  // From about 8% of the player's damage the finished item is worth it.
  assert.match(antiHealMessage({ ...advice, own: { ...advice.own, share: 0.09 } }, true).text, /Worth finishing into Mortal Reminder later\.$/);
  const rare = antiHealMessage({ ...advice, own: { ...advice.own, stopped: 200, share: 0.005, worthIt: false, rare: true } }, true);
  assert.equal(rare.teammate, true);
  assert.match(rare.text, /You rarely hit them/);
  const thorns = antiHealMessage({ ...advice, thornsOnly: true, owners: [{ name: 'Malphite', item: 'Thornmail', you: false, reflect: true }] }, true);
  assert.match(thorns.text, /Malphite’s Thornmail only wounds enemies who basic-attack them\.$/);
  // Without build data, the general advice stays.
  assert.equal(antiHealMessage({ ...advice, pick: undefined }, true).title, 'Anti-heal recommended');
  assert.match(antiHealMessage(advice, false).text, /Your Executioner’s Calling would have stopped/);
});

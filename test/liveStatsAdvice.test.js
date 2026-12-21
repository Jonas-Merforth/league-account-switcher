import test from 'node:test';
import assert from 'node:assert/strict';
import { HealingTracker, antiHealAdvice, healedBack, healingReceived } from '../src/core/healingTracker.js';
import { DamageLive } from '../src/core/damageLive.js';
import { DamageTracker } from '../src/core/damageTracker.js';
import { basicAttackHashes, elfHash } from '../src/core/damageSources.js';
import { antiHealMessage, antiShieldMessage, penetrationMessage } from '../src/renderer/damagePanel.js';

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
  assert.equal(advice.wounds.low, true);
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

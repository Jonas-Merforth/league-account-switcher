import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PenetrationTracker,
  combinePercentPen,
  currentPenBoost,
  currentPenSplit,
  damageMultiplier,
  effectiveResist,
  normalizeLivePercentPen,
  penGain,
  penItemCatalog
} from './penetrationTracker.js';
import { readChampionReplication } from './liveReplication.js';

function encodeCompressedFloat(value) {
  if (value === 0) return Buffer.from([0xff]);
  const raw = Buffer.alloc(4);
  raw.writeFloatLE(value);
  return raw[0] === 0xfe || raw[0] === 0xff ? Buffer.concat([Buffer.from([0xfe]), raw]) : raw;
}

test('reads Bank 2 Armor/MR, Bank 3 bonus resists, and Bank 5 health/shields from replication vectors', () => {
  const id = 0x40000042;
  // Bank 2: varints at fields 0, 1, 2 followed by float field 3 (Armor 250) and float field 29 (MR 160).
  const bank2Payload = Buffer.concat([
    Buffer.from([0x82, 0x80, 0x80, 0x28]), // field 0 varint
    Buffer.from([0x04]),                   // field 1 varint
    Buffer.from([0x02]),                   // field 2 varint
    encodeCompressedFloat(250),            // field 3 Armor
    encodeCompressedFloat(160)             // field 29 MR
  ]);
  const bank2Mask = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 29);

  // Bank 3: float field 3 (Bonus Armor 140) and field 4 (Bonus MR 100).
  const bank3Payload = Buffer.concat([encodeCompressedFloat(140), encodeCompressedFloat(100)]);
  const bank3Mask = (1 << 3) | (1 << 4);

  // Bank 5: field 0 (HP 1500), field 1 (Max HP 3000), field 3 (shield 400), field 5 (magic shield 600).
  const bank5Payload = Buffer.concat([
    encodeCompressedFloat(1500),
    encodeCompressedFloat(3000),
    encodeCompressedFloat(400),
    encodeCompressedFloat(600)
  ]);
  const bank5Mask = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 5);

  const bankHeader = (mask, payload) => {
    const head = Buffer.alloc(5);
    head.writeUInt32LE(mask, 0);
    head[4] = payload.length;
    return Buffer.concat([head, payload]);
  };
  const header = Buffer.alloc(5);
  header[0] = (1 << 2) | (1 << 3) | (1 << 5);
  header.writeUInt32LE(id, 1);
  const vector = Buffer.concat([
    header,
    bankHeader(bank2Mask, bank2Payload),
    bankHeader(bank3Mask, bank3Payload),
    bankHeader(bank5Mask, bank5Payload)
  ]);

  const updates = readChampionReplication(vector, (unitId) => unitId === id);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, id);
  assert.equal(updates[0].health, 1500);
  assert.equal(updates[0].shield, 400);
  assert.equal(updates[0].magicShield, 600);
  assert.equal(updates[0].armor, 250);
  assert.equal(updates[0].mr, 160);
  assert.equal(updates[0].bonusArmor, 140);
  assert.equal(updates[0].bonusMr, 100);
});

test('normalizes Riot Live Client percent penetration multipliers and computes exact League pen math', () => {
  // Riot encodes remaining-resist multiplier (1 - pen): 1.0 = 0%, 0.65 = 35%, 0.60 = 40%.
  assert.equal(normalizeLivePercentPen(1.0), 0);
  assert.ok(Math.abs(normalizeLivePercentPen(0.65) - 0.35) < 1e-9);
  assert.ok(Math.abs(normalizeLivePercentPen(0.60) - 0.40) < 1e-9);
  assert.ok(Math.abs(normalizeLivePercentPen(0.87) - 0.13) < 1e-9);
  assert.equal(normalizeLivePercentPen(0), 0);

  // % Pen applies before flat pen, and flat pen floors at 0.
  assert.equal(effectiveResist(100, 0.35, 18), 47);
  assert.equal(effectiveResist(30, 0.40, 25), 0);
  assert.equal(effectiveResist(-10, 0.40, 15), -10);
  assert.ok(Math.abs(damageMultiplier(100) - 0.5) < 1e-9);
  assert.ok(Math.abs(damageMultiplier(-25) - (2 - 100 / 125)) < 1e-9);

  // Against 200 Armor: 35% LDR reduces 200 -> 130, boosting dmg by 70 / 230 = 30.43%.
  assert.ok(Math.abs(penGain(200, { percent: 0, flat: 0 }, { percent: 0.35, flat: 0 }) - (70 / 230)) < 1e-6);
  // Against 50 Armor: +18 Lethality reduces 50 -> 32, boosting dmg by 18 / 132 = 13.64%.
  assert.ok(Math.abs(penGain(50, { percent: 0, flat: 0 }, { percent: 0, flat: 18 }) - (18 / 132)) < 1e-6);
  // Current pen boost compares against 0 pen.
  assert.ok(Math.abs(currentPenBoost(150, { percent: 0.40, flat: 15 }) - (75 / 175)) < 1e-6);

  // Component upgrade replaces component pen; innate pen stacks multiplicatively.
  assert.equal(combinePercentPen(0.18, 0.35, { hasComponent: true }), 0.35);
  assert.ok(Math.abs(combinePercentPen(0.40, 0.35, { hasComponent: false }) - (1 - 0.60 * 0.65)) < 1e-9);
  assert.equal(combinePercentPen(0.35, 0.35, { hasCompleted: true }), 0.35);
});

test('parses current-patch pen stats and item IDs from LCU items.json', () => {
  const catalog = penItemCatalog([
    { id: 3036, description: '<stats>+35 AD<br>+40% Armor Penetration</stats>' },
    { id: 3135, description: '<stats>+95 AP<br>+40% Magic Penetration</stats>' },
    { id: 9999, description: '<stats>+30% Armor Penetration</stats>' },
    { id: 9998, description: '<stats>+15% Magic Penetration</stats>' }
  ]);
  assert.equal(catalog.physicalPercent, 0.40);
  assert.equal(catalog.physicalPercentLabel, '40% Armor Pen');
  assert.equal(catalog.magicPercent, 0.40);
  assert.ok(catalog.physicalCompletedIds.includes(9999));
  assert.ok(catalog.magicComponentIds.includes(9998));
});

test('recommends % Pen, Mortal Reminder, Lethality/Serpent’s Fang, and switches to Your penetration when owned', () => {
  const tracker = new PenetrationTracker();
  const baseData = (stats, items = []) => ({
    activePlayer: {
      riotId: 'Me#1',
      championStats: {
        attackDamage: 180, abilityPower: 0, attackRange: 550,
        armorPenetrationPercent: 1.0, armorPenetrationFlat: 0, physicalLethality: 0,
        magicPenetrationPercent: 1.0, magicPenetrationFlat: 0,
        ...stats
      }
    },
    allPlayers: [{ riotId: 'Me#1', items }]
  });
  tracker.sample(baseData({}));
  assert.equal(tracker.localMelee, false);

  const enemies = [
    { id: 1, name: 'Tahm Kench' },
    { id: 2, name: 'Ornn' },
    { id: 3, name: 'Brand' }
  ];
  // Early low resists: record hits at 50 Armor first so counterfactual stays hit-timed.
  tracker.resist({ id: 1, armor: 50, mr: 45 });
  tracker.resist({ id: 2, armor: 55, mr: 45 });
  tracker.resist({ id: 3, armor: 45, mr: 40 });
  tracker.recordHit({ targetId: 1, schools: { physical: 1000, magic: 0, true: 0 }, extraAmount: 500 });
  tracker.recordHit({ targetId: 2, schools: { physical: 1000, magic: 0, true: 0 }, extraAmount: 550 });
  tracker.recordHit({ targetId: 3, schools: { physical: 1000, magic: 0, true: 0 }, extraAmount: 450 });

  const squishySnap = tracker.snapshot({ enemies, gameTime: 600 });
  assert.equal(squishySnap.primarySchool, 'physical');
  assert.equal(squishySnap.advice.kind, 'flat-pen');
  assert.equal(squishySnap.advice.tone, 'info');

  // With anti-shield recommended on squishy enemies, call out Serpent's Fang synergy.
  const fangSnap = tracker.snapshot({ enemies, gameTime: 600, antiShieldRecommended: true });
  assert.equal(fangSnap.advice.kind, 'serpents-fang');

  // Enemies stack heavy Armor later in the game.
  tracker.resist({ id: 1, armor: 250, mr: 120 });
  tracker.resist({ id: 2, armor: 220, mr: 110 });
  tracker.resist({ id: 3, armor: 90, mr: 45 });
  tracker.recordHit({ targetId: 1, schools: { physical: 1500, magic: 0, true: 0 }, extraAmount: 3750 });

  const heavySnap = tracker.snapshot({ enemies, gameTime: 1200 });
  assert.equal(heavySnap.advice.kind, 'percent-pen');
  assert.equal(heavySnap.advice.tone, 'warn');
  // Hit-by-hit counterfactual: 1,000 dmg at 50 Armor (~+13.2%) + 1,500 dmg at 250 Armor (~+33.3%) ≈ 632 extra dmg
  // (NOT 2,500 dmg retroactively priced at 250 Armor which would be ~833!).
  const tk = heavySnap.enemies.find((e) => e.name === 'Tahm Kench');
  assert.ok(tk.physical.pctPenExtraDmg > 600 && tk.physical.pctPenExtraDmg < 660);

  // With anti-heal also triggered on AD carry, recommend Mortal Reminder!
  const mortalSnap = tracker.snapshot({ enemies, gameTime: 1200, antiHealRecommended: true });
  assert.equal(mortalSnap.advice.kind, 'mortal-reminder');
  assert.match(mortalSnap.advice.title, /Mortal Reminder/);

  // Buying LDR flips advice to green 'Your penetration' and accrues bonus damage from your pen.
  tracker.sample(baseData(
    { armorPenetrationPercent: 0.65 },
    [{ itemID: 3036, displayName: 'Lord Dominik’s Regards' }]
  ));
  tracker.recordHit({ targetId: 1, schools: { physical: 1000, magic: 0, true: 0 }, extraAmount: 1625 });
  const ownedSnap = tracker.snapshot({ enemies, gameTime: 1300 });
  assert.equal(ownedSnap.advice.kind, 'owned');
  assert.equal(ownedSnap.advice.tone, 'ok');
  assert.ok(ownedSnap.schools.physical.currentBonusDmg > 200);
});

test('handles hybrid and true-damage-heavy profiles cleanly', () => {
  const hybrid = new PenetrationTracker();
  hybrid.resist({ id: 1, armor: 180, mr: 160 });
  hybrid.resist({ id: 2, armor: 160, mr: 150 });
  hybrid.resist({ id: 3, armor: 150, mr: 140 });
  hybrid.recordHit({ targetId: 1, schools: { physical: 2000, magic: 2200, true: 200 }, extraAmount: 4000 });
  hybrid.recordHit({ targetId: 2, schools: { physical: 1500, magic: 1800, true: 100 }, extraAmount: 3000 });
  const enemies = [{ id: 1, name: 'Sejuani' }, { id: 2, name: 'Nautilus' }, { id: 3, name: 'Galio' }];
  const hybridSnap = hybrid.snapshot({ enemies, gameTime: 1100 });
  assert.equal(hybridSnap.primarySchool, 'hybrid');
  assert.equal(hybridSnap.defaultSchool, 'magic');
  assert.equal(hybridSnap.advice.kind, 'percent-pen');
  assert.match(hybridSnap.advice.text, /\(~.*\btotal\b.*; up to \+/);
  assert.equal(hybridSnap.advice.text.includes(') ('), false);

  const trueDmg = new PenetrationTracker();
  trueDmg.resist({ id: 1, armor: 220, mr: 150 });
  trueDmg.recordHit({ targetId: 1, schools: { physical: 1000, magic: 0, true: 3000 }, extraAmount: 2200 });
  const trueSnap = trueDmg.snapshot({ enemies: [{ id: 1, name: 'Sion' }], gameTime: 1100 });
  assert.equal(trueSnap.primarySchool, 'true');
  assert.equal(trueSnap.advice.kind, 'true-heavy');
  assert.equal(trueSnap.advice.tone, 'info');
});

test('keeps single-item owned wording and splits % pen vs Lethality/flat pen when multiple sources are active', () => {
  // Exact additive decomposition: Lethality dominates on 80 Armor, % Pen dominates on 250 Armor.
  const squishy = currentPenSplit(80, { percent: 0.35, flat: 36 });
  assert.ok(Math.abs(squishy.total - currentPenBoost(80, { percent: 0.35, flat: 36 })) < 1e-9);
  assert.ok(Math.abs(squishy.percent + squishy.flat - squishy.total) < 1e-9);
  assert.ok(squishy.flat > squishy.percent);

  const tank = currentPenSplit(250, { percent: 0.35, flat: 36 });
  assert.ok(Math.abs(tank.total - currentPenBoost(250, { percent: 0.35, flat: 36 })) < 1e-9);
  assert.ok(tank.percent > tank.flat);

  const enemies = [
    { id: 1, name: 'Jinx' },
    { id: 2, name: 'Ornn' }
  ];

  // Single pen item (LDR only, 0 Lethality): concise item wording, hasMultipleSources = false.
  const single = new PenetrationTracker();
  single.resist({ id: 1, armor: 80, mr: 45 });
  single.resist({ id: 2, armor: 250, mr: 120 });
  single.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 250, abilityPower: 0, armorPenetrationPercent: 0.65, physicalLethality: 0 }
    },
    allPlayers: [{ riotId: 'Me#1', items: [{ itemID: 3036, displayName: 'Lord Dominik’s Regards' }] }]
  });
  single.recordHit({ targetId: 2, schools: { physical: 1500, magic: 0, true: 0 }, extraAmount: 2437 });
  const singleSnap = single.snapshot({ enemies, gameTime: 1400 });
  assert.equal(singleSnap.currentPen.physical.hasMultipleSources, false);
  assert.match(singleSnap.advice.text, /^Lord Dominik’s Regards adds \+/);

  // Lethality assassin with Serylda's Grudge (35%) + 36 Lethality: combined banner + per-enemy split!
  const assassin = new PenetrationTracker();
  assassin.resist({ id: 1, armor: 80, mr: 45 });
  assassin.resist({ id: 2, armor: 250, mr: 120 });
  assassin.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 300, abilityPower: 0, armorPenetrationPercent: 0.65, physicalLethality: 36 }
    },
    allPlayers: [{ riotId: 'Me#1', items: [{ itemID: 6694, displayName: 'Serylda’s Grudge' }] }]
  });
  assassin.recordHit({ targetId: 1, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 320 });
  assassin.recordHit({ targetId: 2, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 2530 });
  const assassinSnap = assassin.snapshot({ enemies, gameTime: 1500 });
  assert.equal(assassinSnap.currentPen.physical.hasMultipleSources, true);
  assert.match(assassinSnap.advice.text, /^35% \+ 36 Lethality \(Serylda’s Grudge\) adds \+/);
  const jinx = assassinSnap.enemies.find((e) => e.name === 'Jinx').physical;
  const ornn = assassinSnap.enemies.find((e) => e.name === 'Ornn').physical;
  assert.ok(jinx.currentFlatBoost > jinx.currentPctBoost);
  assert.ok(ornn.currentPctBoost > ornn.currentFlatBoost);
  assert.ok(Math.abs((jinx.currentPctBonusDmg + jinx.currentFlatBonusDmg) - jinx.currentBonusDmg) < 1e-6);
  assert.ok(Math.abs((ornn.currentPctBonusDmg + ornn.currentFlatBonusDmg) - ornn.currentBonusDmg) < 1e-6);

  // Black Cleaver (0% static pen) + 36 Lethality credits both rather than attributing Lethality to Cleaver alone.
  const cleaver = new PenetrationTracker();
  cleaver.resist({ id: 1, armor: 100, mr: 45 });
  cleaver.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 240, abilityPower: 0, armorPenetrationPercent: 1.0, physicalLethality: 36 }
    },
    allPlayers: [{ riotId: 'Me#1', items: [{ itemID: 3071, displayName: 'Black Cleaver' }] }]
  });
  cleaver.recordHit({ targetId: 1, schools: { physical: 1500, magic: 0, true: 0 }, extraAmount: 960 });
  const cleaverSnap = cleaver.snapshot({ enemies: [{ id: 1, name: 'Jinx' }], gameTime: 1400 });
  assert.equal(cleaverSnap.currentPen.physical.hasMultipleSources, true);
  assert.match(cleaverSnap.advice.text, /^36 Lethality \+ Black Cleaver adds \+/);
});

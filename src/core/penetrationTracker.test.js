import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PenetrationTracker,
  combinePercentPen,
  currentPenBoost,
  currentPenSplit,
  damageMultiplier,
  effectiveResist,
  estimatedBaseHealth,
  giantSlayerBonus,
  grievousWoundsMultiplier,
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
  assert.equal(updates[0].maxHealth, 3000);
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
    { id: 3036, description: '<stats>+35 AD<br>+40% Armor Penetration</stats><passive>Giant Slayer</passive> Deal up to 15% bonus damage based on 1,500 bonus health.' },
    { id: 3033, description: '<stats>+35 AD<br>+30% Armor Penetration</stats>' },
    { id: 3135, description: '<stats>+95 AP<br>+40% Magic Penetration</stats>' },
    { id: 3084, description: '<stats><attention>900</attention> Health<br><attention>100%</attention> Base Health Regen</stats>' },
    { id: 3065, description: '<stats>+400 Health<br>+100% Base Health Regen</stats>' },
    { id: 9999, description: '<stats>+30% Armor Penetration</stats>' },
    { id: 9998, description: '<stats>+15% Magic Penetration</stats>' }
  ]);
  assert.equal(catalog.physicalPercent, 0.40);
  assert.equal(catalog.mortalPercent, 0.30);
  assert.equal(catalog.giantSlayerMax, 0.15);
  assert.equal(catalog.giantSlayerMaxHp, 1500);
  assert.equal(catalog.itemHealth[3084], 900);
  assert.equal(catalog.itemHealth[3065], 400);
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
  assert.equal(squishySnap.advice.kind, 'close');
  assert.match(squishySnap.advice.text, /Serylda’s .* vs Bloodthirster/);
  assert.equal(squishySnap.advice.tone, 'info');
  assert.ok(squishySnap.schools.physical.flatPenGain > 0.1);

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
  assert.match(hybridSnap.advice.text, /total damage from penetration alone/);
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

  // Black Cleaver lowers the target's Armor instead of adding % Armor Pen, so owning it
  // neither counts as a finished % pen item nor hides the % pen advice.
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
  assert.equal(cleaverSnap.currentPen.physical.hasCompleted, false);
  assert.equal(cleaverSnap.advice.kind, 'percent-pen');
  assert.match(cleaverSnap.advice.title, /Serylda’s first/);
  assert.doesNotMatch(cleaverSnap.advice.text, /Black Cleaver/);
});

test('factors Giant Slayer, Infinity Edge timing, Lethality crossover, and LDR vs Mortal Reminder', () => {
  // Giant Slayer scales linearly 0 -> 15% up to 1,500 bonus HP.
  assert.equal(giantSlayerBonus(0), 0);
  assert.ok(Math.abs(giantSlayerBonus(750) - 0.075) < 1e-9);
  assert.equal(giantSlayerBonus(2500), 0.15);
  assert.ok(estimatedBaseHealth(14) > 1800 && estimatedBaseHealth(14) < 1950);
  assert.ok(grievousWoundsMultiplier(0.35) > 1.15 && grievousWoundsMultiplier(0.35) < 1.17);

  // 1) Crit ADC WITHOUT Infinity Edge vs ~100 Armor, 0 bonus HP squishies:
  //    Compare expected basic attacks with both complete items.
  const preIe = new PenetrationTracker();
  const adcData = (items, extraStats = {}) => ({
    activePlayer: {
      riotId: 'Me#1',
      championStats: {
        attackDamage: 200, abilityPower: 0, attackRange: 550, critChance: 0.50,
        armorPenetrationPercent: 1.0, physicalLethality: 0,
        ...extraStats
      }
    },
    allPlayers: [
      { riotId: 'Me#1', team: 'ORDER', items },
      { championName: 'Jinx', team: 'CHAOS', level: 14, items: [] },
      { championName: 'Lux', team: 'CHAOS', level: 14, items: [] }
    ]
  });
  preIe.sample(adcData([]));
  preIe.resist({ id: 1, armor: 100, mr: 45, maxHealth: 1850 });
  preIe.resist({ id: 2, armor: 100, mr: 45, maxHealth: 1850 });
  preIe.recordHit({ targetId: 1, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 2000, group: 'attack' });
  preIe.recordHit({ targetId: 2, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 2000, group: 'attack' });
  const enemies = [{ id: 1, name: 'Jinx' }, { id: 2, name: 'Lux' }];
  const preIeSquishy = preIe.snapshot({ enemies, gameTime: 1200 });
  assert.equal(preIeSquishy.localBuild.isCritBuilder, true);
  assert.equal(preIeSquishy.localBuild.hasInfinityEdge, false);
  assert.equal(preIeSquishy.advice.kind, 'damage-first');
  assert.equal(preIeSquishy.advice.title, 'Infinity Edge first');

  // After IE the alternative is raw AD.
  preIe.sample(adcData([{ itemID: 3031, displayName: 'Infinity Edge' }]));
  const postIe = preIe.snapshot({ enemies, gameTime: 1200 });
  assert.equal(postIe.localBuild.hasInfinityEdge, true);
  assert.equal(postIe.advice.kind, 'percent-pen');
  assert.equal(postIe.advice.comparison.alternatives[0].name, 'Bloodthirster');

  // Even WITHOUT IE, heavy bonus HP (+1,200 HP -> +12% Giant Slayer) pushes combined
  // LDR gain high enough to beat IE.
  preIe.sample(adcData([]));
  preIe.resist({ id: 1, armor: 100, mr: 45, maxHealth: 3100 });
  preIe.resist({ id: 2, armor: 100, mr: 45, maxHealth: 3100 });
  const preIeHp = preIe.snapshot({ enemies, gameTime: 1200 });
  assert.equal(preIeHp.advice.kind, 'percent-pen');
  assert.match(preIeHp.advice.title, /LDR/);
  assert.ok(preIeHp.advice.comparison.pen.gain > preIeSquishy.advice.comparison.alternatives[0].gain);

  // 2) LDR vs Mortal Reminder on a tanky team with 1 bruiser healer:
  //    Aatrox (+1,000 bonus HP, 35% healed) + Sejuani (+1,600 bonus HP, 0% healed) -> LDR wins!
  const vsMortal = new PenetrationTracker();
  vsMortal.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 260, abilityPower: 0, attackRange: 550, critChance: 0.75, armorPenetrationPercent: 1.0 }
    },
    allPlayers: [
      { riotId: 'Me#1', team: 'ORDER', items: [{ itemID: 3031, displayName: 'Infinity Edge' }] },
      { championName: 'Aatrox', team: 'CHAOS', level: 14, items: [] },
      { championName: 'Sejuani', team: 'CHAOS', level: 14, items: [] }
    ]
  });
  vsMortal.resist({ id: 1, armor: 150, mr: 60, bonusHealth: 1000 });
  vsMortal.resist({ id: 2, armor: 210, mr: 90, bonusHealth: 1600 });
  vsMortal.recordHit({ targetId: 1, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 3000 });
  vsMortal.recordHit({ targetId: 2, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 4200 });
  const tankTeam = [{ id: 1, name: 'Aatrox' }, { id: 2, name: 'Sejuani' }];
  const ldrWins = vsMortal.snapshot({
    enemies: tankTeam,
    gameTime: 1400,
    antiHealRecommended: true,
    enemyHealing: {
      Aatrox: { received: 5250, taken: 15000, total: 5250 },
      Sejuani: { received: 500, taken: 20000, total: 500 }
    }
  });
  assert.equal(ldrWins.ldrVsMortal.ldrBeatsMortal, true);
  assert.equal(ldrWins.advice.kind, 'ldr-over-mortal');
  assert.match(ldrWins.advice.title, /LDR first/);

  // When enemies are lower bonus HP and heavily healed (e.g. Soraka healing both), Mortal wins!
  vsMortal.resist({ id: 1, armor: 110, mr: 50, bonusHealth: 300 });
  vsMortal.resist({ id: 2, armor: 100, mr: 50, bonusHealth: 200 });
  const mortalWins = vsMortal.snapshot({
    enemies: tankTeam,
    gameTime: 1400,
    antiHealRecommended: true,
    enemyHealing: {
      Aatrox: { received: 6000, taken: 15000, total: 6000 },
      Sejuani: { received: 5000, taken: 15000, total: 1000 }
    }
  });
  assert.equal(mortalWins.ldrVsMortal.ldrBeatsMortal, false);
  assert.equal(mortalWins.advice.kind, 'mortal-reminder');
  // Mortal Reminder is quoted with its own 30% Armor Pen and gain, without LDR's Giant Slayer.
  assert.match(mortalWins.advice.text, /Mortal Reminder \+/);
  assert.doesNotMatch(mortalWins.advice.text, /35%|Giant Slayer\)?\.$|, \+\d+% Giant Slayer/);
  const mortalGain = mortalWins.schools.physical.mortalPenGain;
  assert.ok(Math.abs(mortalWins.advice.comparison.pen.gain - ((1 + 35 / 360) * (1 + mortalGain) - 1)) < 1e-9);
  assert.ok(mortalGain > 0 && mortalGain < mortalWins.schools.physical.pctPenGain);

  // Without crit, Giant Slayer never makes LDR the pick over Mortal Reminder.
  vsMortal.resist({ id: 1, armor: 150, mr: 60, bonusHealth: 1000 });
  vsMortal.resist({ id: 2, armor: 210, mr: 90, bonusHealth: 1600 });
  vsMortal.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 260, abilityPower: 0, attackRange: 175, critChance: 0, armorPenetrationPercent: 1.0 }
    },
    allPlayers: [
      { riotId: 'Me#1', team: 'ORDER', items: [] },
      { championName: 'Aatrox', team: 'CHAOS', level: 14, items: [] },
      { championName: 'Sejuani', team: 'CHAOS', level: 14, items: [] }
    ]
  });
  const bruiser = vsMortal.snapshot({
    enemies: tankTeam,
    gameTime: 1400,
    antiHealRecommended: true,
    enemyHealing: {
      Aatrox: { received: 5250, taken: 15000, total: 5250 },
      Sejuani: { received: 500, taken: 20000, total: 500 }
    }
  });
  assert.equal(bruiser.localBuild.isCritBuilder, false);
  assert.equal(bruiser.ldrVsMortal.ldrBeatsMortal, true);
  assert.equal(bruiser.advice.kind, 'mortal-reminder');

  // 3) Lethality assassin at 65 Armor with 18 Lethality already: % Pen (+18.3%) beats another +18 Lethality (+14.0%).
  const assassin = new PenetrationTracker();
  assassin.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 240, abilityPower: 0, attackRange: 175, armorPenetrationPercent: 1.0, physicalLethality: 18 }
    },
    allPlayers: [{ riotId: 'Me#1', team: 'ORDER', items: [] }]
  });
  assassin.resist({ id: 1, armor: 65, mr: 45 });
  assassin.resist({ id: 2, armor: 65, mr: 45 });
  assassin.recordHit({ targetId: 1, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 1300 });
  assassin.recordHit({ targetId: 2, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 1300 });
  const assassinSnap = assassin.snapshot({ enemies: [{ id: 1, name: 'Lux' }, { id: 2, name: 'Jinx' }], gameTime: 1100 });
  assert.equal(assassinSnap.advice.kind, 'percent-pen');

  // 4) Owning Last Whisper component + unhit 597 Armor Malphite still guides finishing LDR
  //    even when lane damage was mostly on botlane squishies, and ignores out-of-combat jungle heals.
  const lwMalph = new PenetrationTracker();
  lwMalph.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: {
        attackDamage: 250, abilityPower: 0, attackRange: 600, critChance: 0.75,
        armorPenetrationPercent: 0.82, physicalLethality: 0
      }
    },
    allPlayers: [
      { riotId: 'Me#1', team: 'ORDER', items: [{ itemID: 3031, displayName: 'Infinity Edge' }, { itemID: 3035, displayName: 'Last Whisper' }] },
      { championName: 'Malphite', team: 'CHAOS', level: 15, items: [] },
      { championName: 'Diana', team: 'CHAOS', level: 15, items: [] },
      { championName: 'Twitch', team: 'CHAOS', level: 14, items: [] },
      { championName: 'Lulu', team: 'CHAOS', level: 13, items: [] }
    ]
  });
  lwMalph.resist({ id: 1, armor: 597, mr: 108, bonusHealth: 1285 });
  lwMalph.resist({ id: 2, armor: 124, mr: 65, bonusHealth: 848 });
  lwMalph.resist({ id: 3, armor: 74, mr: 47, bonusHealth: 73 });
  lwMalph.resist({ id: 4, armor: 80, mr: 46, bonusHealth: 233 });
  lwMalph.recordHit({ group: 'attack', targetId: 1, schools: { physical: 400, magic: 0, true: 0 }, extraAmount: 1900 });
  lwMalph.recordHit({ group: 'attack', targetId: 2, schools: { physical: 980, magic: 0, true: 0 }, extraAmount: 1000 });
  lwMalph.recordHit({ group: 'attack', targetId: 3, schools: { physical: 7340, magic: 0, true: 0 }, extraAmount: 4400 });
  lwMalph.recordHit({ group: 'attack', targetId: 4, schools: { physical: 4907, magic: 0, true: 0 }, extraAmount: 3200 });
  const lwSnap = lwMalph.snapshot({
    enemies: [
      { id: 1, name: 'Malphite' },
      { id: 2, name: 'Diana' },
      { id: 3, name: 'Twitch' },
      { id: 4, name: 'Lulu' }
    ],
    gameTime: 1500,
    antiHealRecommended: false,
    enemyHealing: {
      Diana: { total: 6863, received: 6863, taken: 16653, combatTotal: 2091, combatReceived: 2091, combatTaken: 14098 }
    }
  });
  assert.equal(lwSnap.currentPen.physical.hasComponent, true);
  assert.equal(lwSnap.advice.kind, 'percent-pen');
  assert.match(lwSnap.advice.title, /Finish.*LDR/);
  assert.equal(lwSnap.advice.comparison.topTarget, 'Malphite');

  // 5) Hybrid Terminus sums both physical and magic bonus damage in the owned banner.
  const terminus = new PenetrationTracker();
  terminus.resist({ id: 1, armor: 150, mr: 100 });
  terminus.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 200, abilityPower: 80, armorPenetrationPercent: 0.70, magicPenetrationPercent: 0.70 }
    },
    allPlayers: [{ riotId: 'Me#1', team: 'ORDER', items: [{ itemID: 3302, displayName: 'Terminus' }] }]
  });
  terminus.recordHit({ targetId: 1, schools: { physical: 3000, magic: 3000, true: 0 }, extraAmount: 5000 });
  // Stacks decay out of combat (pen returns to 0%): banner still sums both schools cleanly.
  terminus.sample({
    activePlayer: {
      riotId: 'Me#1',
      championStats: { attackDamage: 200, abilityPower: 80, armorPenetrationPercent: 1.0, magicPenetrationPercent: 1.0 }
    },
    allPlayers: [{ riotId: 'Me#1', team: 'ORDER', items: [{ itemID: 3302, displayName: 'Terminus' }] }]
  });
  const termSnap = terminus.snapshot({ enemies: [{ id: 1, name: 'Blitzcrank' }], gameTime: 1800 });
  assert.equal(termSnap.primarySchool, 'hybrid');
  assert.equal(termSnap.advice.kind, 'owned');
  assert.match(termSnap.advice.text, /Terminus.*physical.*magic/);
});

function purchase({ stats, inventory = [], armor = 100, mr = 100, bonusHealth = 0, hits, items }) {
  const tracker = new PenetrationTracker();
  if (items) tracker.setCatalog(penItemCatalog(items));
  tracker.sample({
    activePlayer: { riotId: 'local', championStats: stats },
    allPlayers: [{ riotId: 'local', items: inventory.map(itemID => ({ itemID })) }]
  });
  tracker.resist({ id: 1, armor, mr, bonusHealth });
  for (const [group, schools] of hits) tracker.recordHit({ targetId: 1, group, schools });
  return tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 960 });
}

const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-8, `${value} vs ${expected}`);

test('one-item carry switches from IE to LDR, including the damage per gold crossover', () => {
  const build = { stats: { attackDamage: 150, critChance: 25, critDamage: 200 }, hits: [['attack', { physical: 5000 }]] };
  const low = purchase(build).advice;
  assert.equal(low.title, 'Infinity Edge first');
  // Expected damage of a volley, averaging crit and noncrit attacks separately.
  const volley = (ad, crits, multiplier, armor) => ((4 - crits) * ad + crits * ad * multiplier) * 100 / (100 + armor);
  const before = volley(150, 1, 2, 100);
  near(low.comparison.pen.gain, volley(185, 2, 2, 65) / before - 1);
  near(low.comparison.alternatives[0].gain, volley(225, 2, 2.3, 100) / before - 1);
  near(low.comparison.alternatives[1].gain, 80 / 150);
  near(low.comparison.equivalent, 150 * low.comparison.pen.gain);
  near(low.comparison.penEquivalent, 150 * (200 / 165 - 1));
  assert.equal(purchase({ ...build, armor: 200 }).advice.kind, 'tradeoff');
  assert.equal(purchase({ ...build, armor: 300 }).advice.title, 'LDR first');
  assert.equal(purchase({ ...build, armor: 150, bonusHealth: 1500 }).advice.title, 'LDR first');
});

test('only attacks scale with crit, capped at 100%, and procs still benefit from pen', () => {
  const snap = purchase({
    stats: { attackDamage: 200, critChance: .9, critDamage: 1.8, physicalLethality: 20 },
    hits: [['attack', { physical: 3000 }], ['ability', { physical: 2000, true: 2000 }], ['item', { physical: 1000 }]]
  });
  const { pen, alternatives } = snap.advice.comparison;
  const raw = 3000 * (235 / 200) * 1.8 / 1.72 + 2000 * 335 / 300 + 1000;
  near(pen.gain, (raw * 180 / 145 + 2000) / 8000 - 1);
  near(alternatives[0].gain, (3000 * (275 / 200) * 2.1 / 1.72 + 2000 * 375 / 300 + 3000) / 8000 - 1);
});

test('Void vs Deathcap changes with MR, flags ratio-sensitive results and scales only magic spell damage with AP', () => {
  const build = { stats: { abilityPower: 200 }, hits: [['ability', { magic: 5000 }]] };
  assert.equal(purchase({ ...build, mr: 35 }).advice.title, 'Rabadon’s first');
  assert.equal(purchase(build).advice.kind, 'close');
  assert.equal(purchase({ ...build, mr: 150 }).advice.title, 'Void Staff first');
  const snap = purchase({
    stats: { abilityPower: 200, magicPenetrationFlat: 15 },
    hits: [['ability', { magic: 5000, true: 1000 }], ['rune', { magic: 1000 }], ['attack', { physical: 1000 }]]
  });
  const { pen, alternatives } = snap.advice.comparison;
  near(pen.gain, ((5000 * 595 / 500 + 1000) * 185 / 145 + 2000) / 8000 - 1);
  near(alternatives[0].gain, 5000 / 8000 * ((200 + 130) * 1.3 - 200) / 500);
});

test('uses live shop data and consumes owned ingredients once, preserving independent % pen', () => {
  const items = [
    { id: 3031, description: '<stats><attention>80</attention> Attack Damage<br>20% Critical Strike Chance<br>35% Critical Strike Damage</stats>', priceTotal: 3600 },
    { id: 3089, description: '<stats>140 AP</stats>Increases your total Ability Power by 35%', priceTotal: 3700 },
    { id: 3135, description: '<stats>100 Ability Power<br>45% Magic Penetration</stats>' },
    { id: 3175, description: '<stats>20 Magic Penetration<br>8% Magic Penetration</stats>' }
  ];
  const adc = purchase({ items, stats: { attackDamage: 200, critChance: .45, armorPenetrationPercent: .82 * .8 },
    inventory: [3035, 6670, 1038], hits: [['attack', { physical: 5000 }]] });
  const { pen, alternatives } = adc.advice.comparison;
  assert.equal(pen.gold, 550);
  assert.equal(pen.ad, 0);
  near(pen.crit, .05);
  near(pen.gain, (1.50 / 1.45) * 165.6 / 152 - 1);
  const ie = alternatives.find(option => option.name === 'Infinity Edge');
  assert.equal(ie.gold, 2300);
  near(ie.gain, (240 / 200) * (1 + .65 * 1.35) / 1.45 - 1);

  const mage = purchase({ items, stats: { abilityPower: 300, magicPenetrationPercent: .87 * .92 },
    inventory: [3175, 4630, 1058, 1058], hits: [['ability', { magic: 5000 }]] });
  const voidStaff = mage.advice.comparison.pen;
  assert.equal(voidStaff.gold, 1900);
  near(voidStaff.gain, (675 / 600) * (100 + 87 * .92) / (100 + 55 * .92) - 1);
  const cap = mage.advice.comparison.alternatives[0];
  assert.equal(cap.gold, 1300);
  near(cap.gain, (310 * 1.35 - 300) / 600);
  assert.ok(!penItemCatalog(items).magicComponentIds.includes(3175));
});

test('owned Deathcap amplifies new AP once and changes the alternative to equal-gold AP', () => {
  const snap = purchase({ stats: { abilityPower: 520 }, inventory: [3089], hits: [['ability', { magic: 5000 }]] });
  const { pen, alternatives, equivalent } = snap.advice.comparison;
  assert.equal(alternatives[0].name, '150 AP');
  near(alternatives[0].gain, 150 * 1.3 / 820);
  near(pen.gain, (1 + 95 * 1.3 / 820) * 200 / 160 - 1);
  near(equivalent, pen.gain * 820 / 1.3);
});

test('preserves the correlation between armored targets and crit attacks', () => {
  const t = new PenetrationTracker();
  t.sample({ activePlayer: { championStats: { attackDamage: 200, critChance: .5 } } });
  t.resist({ id: 1, armor: 300 });
  t.resist({ id: 2, armor: 0 });
  t.recordHit({ targetId: 1, group: 'attack', schools: { physical: 2000 } });
  t.recordHit({ targetId: 2, group: 'ability', schools: { physical: 2000 } });
  const snap = t.snapshot({ enemies: [{ id: 1, name: 'Tank' }, { id: 2, name: 'Carry' }] });
  const attack = 235 / 200 * 1.75 / 1.5;
  const spell = 335 / 300;
  // Each target gets 700 points of prior damage, split 50/50.
  near(snap.advice.comparison.pen.gain,
    ((2350 * attack + 350 * spell) * 400 / 295 + 350 * attack + 2350 * spell) / 5400 - 1);
});

test('damage before seeing the target’s armor does not apply current pen twice', () => {
  const t = new PenetrationTracker();
  t.sample({ activePlayer: { championStats: { armorPenetrationPercent: .8, physicalLethality: 10 } } });
  t.recordHit({ targetId: 1, schools: { physical: 1000 }, extraAmount: 700 });
  t.resist({ id: 1, armor: 100 });
  const snap = t.snapshot({ enemies: [{ id: 1, name: 'Target' }] });
  near(snap.schools.physical.pctPenExtraDmg, 1000 * (170 / 142 - 1));
});

// Shop entries with League's categories, which reveal what a build is about.
const SHOP = [
  { id: 1036, priceTotal: 350, to: [1053], categories: ['Damage'] },
  { id: 1018, priceTotal: 600, to: [3031], categories: ['CriticalStrike'] },
  { id: 1037, priceTotal: 875, to: [3031], categories: ['Damage'] },
  { id: 1038, priceTotal: 1300, to: [3031], categories: ['Damage'] },
  { id: 1042, priceTotal: 250, to: [3085], categories: ['AttackSpeed'] },
  { id: 1053, priceTotal: 900, from: [1036], to: [3072], categories: ['Damage', 'LifeSteal'] },
  { id: 1058, priceTotal: 1200, to: [3089], categories: ['SpellDamage'] },
  { id: 3123, priceTotal: 800, to: [3033], categories: ['Damage'] },
  { id: 3006, priceTotal: 1100, to: [], categories: ['Boots', 'AttackSpeed'] },
  { id: 3032, priceTotal: 3000, to: [], categories: ['Damage', 'CriticalStrike', 'AttackSpeed'] },
  { id: 3085, priceTotal: 2650, to: [], categories: ['CriticalStrike', 'AttackSpeed'] },
  { id: 3042, priceTotal: 2900, to: [], categories: ['Damage', 'Mana', 'AbilityHaste'] },
  { id: 3031, priceTotal: 3500, from: [1038, 1037, 1018], to: [], categories: ['Damage', 'CriticalStrike'] },
  { id: 3072, priceTotal: 3400, to: [], categories: ['Damage', 'LifeSteal'] },
  { id: 3084, priceTotal: 3000, to: [], categories: ['Health', 'HealthRegen'] },
  { id: 6653, priceTotal: 3000, to: [], categories: ['SpellDamage', 'Health'] },
  { id: 6655, priceTotal: 2750, to: [], categories: ['SpellDamage', 'Mana'] },
  { id: 228002, priceTotal: 6000, to: [], categories: ['Armor', 'SpellDamage', 'Active'],
    description: '<stats>300 Ability Power<br>50 Armor</stats>Increases your total <scaleAP>Ability Power by 50% (0)</scaleAP>.' }
].map(item => ({ description: '', ...item }));
const shopping = (options) => purchase({ items: SHOP, ...options })?.advice;

test('a half-paid item is finished before starting the other one', () => {
  const adc = { stats: { attackDamage: 200, critChance: .5, attackRange: 550 }, armor: 150, hits: [['ability', { physical: 5000 }]] };
  assert.equal(shopping({ ...adc, inventory: [3032, 1038] }).title, 'LDR first');
  // B. F. Sword and Pickaxe fit two items. A crit build wants Infinity Edge.
  const parts = shopping({ ...adc, inventory: [3032, 1038, 1037] });
  assert.equal(parts.kind, 'finish-first');
  assert.equal(parts.title, 'Finish Infinity Edge, then LDR');
  assert.match(parts.text, /Infinity Edge \+\d+% for 1,325g, then LDR \+\d+%/);
  assert.equal(parts.comparison.alternatives[0].name, 'Infinity Edge');
  // A Vampiric Scepter settles it for Bloodthirster.
  assert.equal(shopping({ ...adc, inventory: [3032, 1038, 1053] }).title, 'Finish Bloodthirster, then LDR');
  // Last Whisper commits to the pen item, even when raw damage looks better.
  const whisper = shopping({ ...adc, armor: 60, inventory: [3032, 3035] });
  assert.equal(whisper.title, 'Finish LDR');
  assert.equal(whisper.tone, 'warn');
  const mage = shopping({ stats: { abilityPower: 400 }, inventory: [6655, 1058, 1058], hits: [['ability', { magic: 5000 }]] });
  assert.equal(mage.title, 'Finish Rabadon’s, then Void Staff');
});

test('Executioner’s Calling is finished into Mortal Reminder', () => {
  const adc = { stats: { attackDamage: 250, critChance: .75, attackRange: 550 }, armor: 250, hits: [['ability', { physical: 5000 }]] };
  assert.match(shopping({ ...adc, inventory: [3032, 3031] }).title, /^LDR first/);
  const calling = shopping({ ...adc, inventory: [3032, 3031, 3123] });
  assert.equal(calling.title, 'Mortal Reminder first · Mortal cuts healing');
  assert.equal(calling.comparison.pen.gold, 2200);
});

test('Wooglet’s Witchcap counts as an owned Deathcap with its own bonus', () => {
  const advice = shopping({ stats: { abilityPower: 1000 }, inventory: [6653, 228002], hits: [['ability', { magic: 5000 }]] });
  const { pen, alternatives } = advice.comparison;
  assert.deepEqual(alternatives.map(option => option.name), ['150 AP']);
  near(alternatives[0].gain, 150 * 1.5 / 1300);
  near(pen.gain, (1 + 95 * 1.5 / 1300) * 200 / 160 - 1);
});

test('tanks, first items and proc-heavy damage get no shopping comparison', () => {
  const magic = [['item', { magic: 3000 }], ['ability', { magic: 4000 }]];
  assert.equal(shopping({ stats: { abilityPower: 0, attackDamage: 120 }, inventory: [3084], hits: magic }), null);
  assert.ok(shopping({ stats: { abilityPower: 300, attackDamage: 120 }, inventory: [3084, 6653], hits: magic }).comparison);
  const marksman = { stats: { attackDamage: 120, critChance: 0, attackRange: 550 }, hits: [['ability', { physical: 5000 }]] };
  assert.equal(shopping({ ...marksman, inventory: [1038, 1036] }), null);
  // A ranged champion compares with Infinity Edge until a finished item says otherwise.
  assert.equal(shopping({ ...marksman, inventory: [3072] }).comparison.pen.name, 'LDR');
  assert.equal(shopping({ ...marksman, inventory: [3042] }).comparison.pen.name, 'Serylda’s');
  const procs = shopping({ stats: { attackDamage: 300, attackRange: 150 }, inventory: [3072], armor: 200,
    hits: [['item', { physical: 4000 }], ['ability', { physical: 3000 }]] });
  assert.equal(procs.comparison, undefined);
  assert.match(procs.title, /Armor Pen value/);
});

test('mixed damage follows the build, and six finished items need a swap', () => {
  const adc = { stats: { attackDamage: 300, critChance: 1, attackRange: 550 }, armor: 150, mr: 150 };
  const mixed = shopping({ ...adc, inventory: [3032, 3031], hits: [['attack', { physical: 3000 }], ['ability', { magic: 3000 }]] });
  assert.equal(mixed.school, 'physical');

  const advise = (inventory) => {
    const tracker = new PenetrationTracker();
    tracker.setCatalog(penItemCatalog(SHOP));
    tracker.sample({ activePlayer: { riotId: 'local', championStats: adc.stats },
      allPlayers: [{ riotId: 'local', items: inventory.map((itemID, slot) => ({ itemID, slot })) }] });
    tracker.resist({ id: 1, armor: 150, mr: 50 });
    tracker.recordHit({ targetId: 1, group: 'attack', schools: { physical: 5000 } });
    return tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 960 }).advice;
  };
  const full = advise([3032, 3031, 3085, 3072, 3042, 3006, 3340]);
  assert.equal(full.kind, 'full-build');
  assert.equal(full.title, 'Full build · LDR needs a swap');
  // A Dagger still turns into something, and the trinket slot doesn't count.
  assert.equal(advise([3032, 3031, 3085, 3072, 1042, 3006, 3340]).kind, 'percent-pen');
  assert.equal(advise([3032, 3031, 3085, 3072, 3006]).kind, 'percent-pen');
});

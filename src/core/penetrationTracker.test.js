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
  assert.match(cleaverSnap.advice.title, /% Armor Pen recommended/);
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
  //    35% Armor Pen gives +21.2%, which does NOT beat IE (needs >= 28% combined LDR gain).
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
  preIe.recordHit({ targetId: 1, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 2000 });
  preIe.recordHit({ targetId: 2, schools: { physical: 2000, magic: 0, true: 0 }, extraAmount: 2000 });
  const enemies = [{ id: 1, name: 'Jinx' }, { id: 2, name: 'Lux' }];
  const preIeSquishy = preIe.snapshot({ enemies, gameTime: 1200 });
  assert.equal(preIeSquishy.localBuild.isCritBuilder, true);
  assert.equal(preIeSquishy.localBuild.hasInfinityEdge, false);
  assert.equal(preIeSquishy.advice, null);

  // Buying Infinity Edge lowers the LDR bar to >= 18% -> now recommends % Pen!
  preIe.sample(adcData([{ itemID: 3031, displayName: 'Infinity Edge' }]));
  const postIe = preIe.snapshot({ enemies, gameTime: 1200 });
  assert.equal(postIe.localBuild.hasInfinityEdge, true);
  assert.equal(postIe.advice.kind, 'percent-pen');

  // Even WITHOUT IE, heavy bonus HP (+1,200 HP -> +12% Giant Slayer) pushes combined
  // LDR gain to ~35.7% (>= 28%), beating IE and recommending LDR early!
  preIe.sample(adcData([]));
  preIe.resist({ id: 1, armor: 100, mr: 45, maxHealth: 3100 });
  preIe.resist({ id: 2, armor: 100, mr: 45, maxHealth: 3100 });
  const preIeHp = preIe.snapshot({ enemies, gameTime: 1200 });
  assert.equal(preIeHp.advice.kind, 'percent-pen');
  assert.match(preIeHp.advice.title, /LDR/);
  assert.match(preIeHp.advice.text, /Giant Slayer/);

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
  assert.match(ldrWins.advice.title, /LDR recommended/);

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
  assert.match(mortalWins.advice.text, /^Mortal Reminder’s 30% Armor Pen adds \+/);
  assert.doesNotMatch(mortalWins.advice.text, /35%|Giant Slayer\)?\.$|, \+\d+% Giant Slayer/);
  const mortalGain = mortalWins.schools.physical.mortalPenGain;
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
  lwMalph.recordHit({ targetId: 1, schools: { physical: 400, magic: 0, true: 0 }, extraAmount: 1900 });
  lwMalph.recordHit({ targetId: 2, schools: { physical: 980, magic: 0, true: 0 }, extraAmount: 1000 });
  lwMalph.recordHit({ targetId: 3, schools: { physical: 7340, magic: 0, true: 0 }, extraAmount: 4400 });
  lwMalph.recordHit({ targetId: 4, schools: { physical: 4907, magic: 0, true: 0 }, extraAmount: 3200 });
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
  assert.match(lwSnap.advice.text, /Malphite/);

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

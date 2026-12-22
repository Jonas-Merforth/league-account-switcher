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
  // About the same damage, but Serylda’s costs less.
  assert.equal(squishySnap.advice.title, 'Serylda’s first');
  assert.match(squishySnap.advice.text, /^Damage per 1,000 gold · Serylda’s \+[\d.]+% vs Bloodthirster \+[\d.]+%$/);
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

  // With anti-heal also triggered on a crit carry, recommend Mortal Reminder!
  tracker.sample(baseData({ critChance: 0.5 }));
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

  // Black Cleaver lowers the target's Armor instead of adding % Armor Pen, but it
  // takes the one armor pen slot the shop allows.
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
  assert.equal(cleaverSnap.advice.kind, 'owned');
  assert.equal(cleaverSnap.advice.title, 'Black Cleaver fills your Armor Pen slot');
  assert.equal(cleaverSnap.currentPen.physical.slotTaken, true);
  // More Lethality is the one thing left that helps.
  assert.match(cleaverSnap.advice.text, /\+18 Lethality still adds \+\d+%/);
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
  assert.ok(mortalGain > 0 && mortalGain < mortalWins.schools.physical.pctPenGain);
  // The card shows today's value. The purchase counts what both will have soon.
  const soon = [110, 100].reduce((sum, armor) => sum + penGain(armor * LATER.armor, {}, { percent: .3 }) / 2, 0);
  assert.ok(soon > mortalGain);
  near(mortalWins.advice.comparison.pen.gain, (1 + 35 / 360) * (1 + soon) - 1);

  // Without crit, neither LDR nor Mortal Reminder fits.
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
  assert.equal(bruiser.advice.title, 'Serylda’s first · Chempunk Chainsword cuts healing');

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

// Items are weighed against 15% more Armor and 10% more MR than enemies have
// now. These helpers take the values the comparison ends up with.
const LATER = { armor: 1.15, mr: 1.10 };

function purchase({ stats, inventory = [], armor = 100, mr = 100, bonusHealth = 0, hits, items }) {
  const tracker = new PenetrationTracker();
  if (items) tracker.setCatalog(penItemCatalog(items));
  tracker.sample({
    activePlayer: { riotId: 'local', championStats: stats },
    allPlayers: [{ riotId: 'local', items: inventory.map(itemID => ({ itemID })) }]
  });
  tracker.resist({ id: 1, armor: armor / LATER.armor, mr: mr / LATER.mr, bonusHealth });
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
  // Infinity Edge adds slightly more here, but LDR costs less.
  const mid = purchase({ ...build, armor: 200 }).advice;
  assert.equal(mid.title, 'LDR first');
  assert.ok(mid.comparison.pen.gain < mid.comparison.alternatives[0].gain);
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
  // The same damage for 500 gold less, so there is no need for a close call.
  const even = purchase(build).advice;
  assert.equal(even.title, 'Void Staff first');
  assert.ok(Math.abs(even.comparison.pen.gain - even.comparison.alternatives[0].gain) < .03);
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
  const snap = purchase({ stats: { abilityPower: 520 }, inventory: [3089, 4645, 6653], hits: [['ability', { magic: 5000 }]] });
  const { pen, alternatives, equivalent } = snap.advice.comparison;
  assert.equal(alternatives[0].name, '150 AP');
  near(alternatives[0].gain, 150 * 1.3 / 820);
  near(pen.gain, (1 + 95 * 1.3 / 820) * 200 / 160 - 1);
  near(equivalent, pen.gain * 820 / 1.3);
});

test('preserves the correlation between armored targets and crit attacks', () => {
  const t = new PenetrationTracker();
  t.sample({ activePlayer: { championStats: { attackDamage: 200, critChance: .5 } } });
  t.resist({ id: 1, armor: 300 / LATER.armor });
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
  // B. F. Sword and Pickaxe fit two items. Attacks get more out of the crit, abilities out of plain AD.
  const attacks = [['attack', { physical: 5000 }]];
  const parts = shopping({ ...adc, hits: attacks, inventory: [3032, 1038, 1037] });
  assert.equal(parts.kind, 'finish-first');
  assert.equal(parts.title, 'Finish Infinity Edge, then LDR');
  assert.match(parts.text, /^Est\. total damage · Infinity Edge \+\d+% for 1,325g, then LDR \+\d+% for 3,300g$/);
  assert.match(parts.detail, /^Already started, so it goes first\. Per 1,000 gold \+[\d.]+% vs \+[\d.]+%$/);
  assert.equal(parts.closeCall, undefined);
  assert.equal(parts.comparison.alternatives[0].name, 'Infinity Edge');
  assert.equal(shopping({ ...adc, inventory: [3032, 1038, 1037] }).title, 'Finish Bloodthirster, then LDR');
  // A Vampiric Scepter settles it for Bloodthirster.
  assert.equal(shopping({ ...adc, hits: attacks, inventory: [3032, 1038, 1053] }).title, 'Finish Bloodthirster, then LDR');
  // Last Whisper commits to the pen item, even when raw damage looks better.
  const whisper = shopping({ ...adc, armor: 60, inventory: [3032, 3035] });
  assert.equal(whisper.title, 'Finish LDR');
  assert.equal(whisper.tone, 'warn');
  assert.match(whisper.text, /^Est\. total damage · LDR \+\d+% for 1,850g, then .+ \+\d+% for [\d,]+g$/);
  const mage = shopping({ stats: { abilityPower: 400 }, inventory: [6655, 1058, 1058], hits: [['ability', { magic: 5000 }]] });
  assert.equal(mage.title, 'Finish Rabadon’s, then Void Staff');
});

test('Executioner’s Calling is finished into Mortal Reminder', () => {
  const adc = { stats: { attackDamage: 250, critChance: .75, attackRange: 550 }, armor: 250, hits: [['ability', { physical: 5000 }]] };
  assert.match(shopping({ ...adc, inventory: [3032, 3031] }).title, /^LDR first/);
  const calling = shopping({ ...adc, inventory: [3032, 3031, 3123] });
  assert.equal(calling.title, 'Mortal Reminder first · cuts healing');
  assert.equal(calling.comparison.pen.gold, 2200);
});

test('Wooglet’s Witchcap counts as an owned Deathcap with its own bonus', () => {
  const advice = shopping({ stats: { abilityPower: 1000 }, inventory: [6653, 4645, 228002], hits: [['ability', { magic: 5000 }]] });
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
  // Burn mages deal more than half with burns, and Magic Pen works on those too.
  const burns = (item, ability) => shopping({ stats: { abilityPower: 300, attackDamage: 60 }, inventory: [6653], hits: [['item', { magic: item }], ['ability', { magic: ability }]] });
  assert.ok(burns(4200, 2800).comparison);
  assert.equal(burns(5600, 1400).comparison, undefined);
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

// Item texts as the client ships them, for the rules that read stats.
const TEXTS = [
  { id: 4633, name: 'Riftmaker', priceTotal: 3100, categories: ['SpellDamage', 'Health'], description: '<stats>70 Ability Power<br>350 Health<br>15 Ability Haste</stats>' },
  { id: 3084, name: 'Heartsteel', priceTotal: 3000, categories: ['Health'], description: '<stats>900 Health<br>100% Base Health Regen</stats>' },
  { id: 2502, name: 'Unending Despair', priceTotal: 2800, categories: ['Health', 'Armor'], description: '<stats>400 Health<br>50 Armor<br>15 Ability Haste</stats>' },
  { id: 3089, name: 'Rabadon’s Deathcap', priceTotal: 3500, categories: ['SpellDamage'], description: '<stats>130 Ability Power</stats>' },
  { id: 6653, name: 'Liandry’s Torment', priceTotal: 3000, categories: ['SpellDamage', 'Health'], description: '<stats>60 Ability Power<br>300 Health</stats>' },
  { id: 3116, name: 'Rylai’s Crystal Scepter', priceTotal: 2600, categories: ['SpellDamage', 'Health'], description: '<stats>65 Ability Power<br>400 Health</stats>' },
  { id: 4645, name: 'Shadowflame', priceTotal: 3200, categories: ['SpellDamage'], description: '<stats>110 Ability Power<br>15 Magic Penetration</stats>' },
  { id: 2503, name: 'Blackfire Torch', priceTotal: 2800, categories: ['SpellDamage'], description: '<stats>80 Ability Power<br>600 Mana</stats>' },
  { id: 3115, name: 'Nashor’s Tooth', priceTotal: 2900, categories: ['AttackSpeed', 'SpellDamage', 'OnHit'], description: '<stats>80 Ability Power<br>50% Attack Speed</stats>' },
  { id: 3504, name: 'Ardent Censer', priceTotal: 2200, categories: ['SpellDamage'], description: '<stats>45 Ability Power<br>10% Heal and Shield Power</stats>' },
  { id: 6617, name: 'Moonstone Renewer', priceTotal: 2200, categories: ['SpellDamage', 'Health'], description: '<stats>25 Ability Power<br>200 Health<br>10% Heal and Shield Power</stats>' },
  { id: 3008, name: 'Gluttonous Greaves', priceTotal: 1100, categories: ['Boots', 'SpellDamage'], description: '<stats>30 Ability Power</stats>' }
].map(item => ({ to: [], from: [], ...item }));

test('item advice goes to builds that spend more on damage than on durability', () => {
  const mage = { items: TEXTS, stats: { abilityPower: 300 }, hits: [['ability', { magic: 6000 }]] };
  // One Riftmaker doesn't turn a tank into a mage, however much AP it gives.
  assert.equal(purchase({ ...mage, inventory: [4633, 3084, 2502] }).advice, null);
  assert.equal(purchase({ ...mage, inventory: [4633, 4645] }).advice.kind, 'percent-pen');
  // Heal and Shield Power counts as utility.
  assert.equal(purchase({ ...mage, inventory: [3504, 6617] }).advice, null);
});

test('a full build names the item to sell, without the damage its own effect deals', () => {
  const advise = (hits) => {
    const tracker = new PenetrationTracker();
    tracker.setCatalog(penItemCatalog(TEXTS));
    tracker.sample({ activePlayer: { riotId: 'local', championStats: { abilityPower: 600 } },
      allPlayers: [{ riotId: 'local', items: [2503, 6653, 3116, 4645, 3089, 3008].map((itemID, slot) => ({ itemID, slot })) }] });
    tracker.resist({ id: 1, armor: 50, mr: 90 });
    for (const [group, magic, item] of hits) tracker.recordHit({ targetId: 1, group, item, schools: { magic } });
    return tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 960 }).advice;
  };
  const swap = advise([['ability', 8000]]);
  assert.equal(swap.kind, 'full-build');
  // Liandry’s has the least AP to give up when its burn isn't counted.
  assert.equal(swap.title, 'Full build · swap Liandry’s Torment for Void Staff');
  assert.match(swap.text, /^Est\. \+\d+% total damage\. You give up 300 Health\.$/);
  const burns = advise([['ability', 8000], ['item', 1500, 'Liandry’s Torment']]);
  assert.equal(burns.title, 'Full build · swap Rylai’s Crystal Scepter for Void Staff');
});

test('effective health uses your damage mix and your penetration', () => {
  const tracker = new PenetrationTracker();
  tracker.sample({ activePlayer: { championStats: { attackDamage: 200, armorPenetrationPercent: .65 } } });
  tracker.resist({ id: 1, armor: 200, mr: 50, maxHealth: 5000 });
  tracker.resist({ id: 2, armor: 50, mr: 100, maxHealth: 2500 });
  tracker.recordHit({ targetId: 1, schools: { physical: 1000 }, extraAmount: 1300 });
  tracker.recordHit({ targetId: 2, schools: { magic: 1000 }, extraAmount: 1000 });
  const [tank, carry] = tracker.snapshot({ enemies: [{ id: 1, name: 'Tank' }, { id: 2, name: 'Carry' }] }).enemies;
  // Before resistances: 2,300 physical and 2,000 magic.
  near(tank.effectiveHealth, 5000 / ((2300 / 2.3 + 2000 / 1.5) / 4300));
  near(carry.effectiveHealth, 2500 / ((2300 / 1.325 + 2000 / 2) / 4300));
});

test('spell mages also compare Shadowflame and Liandry’s with what their hits would have dealt', () => {
  const mage = (hits, inventory = []) => {
    const tracker = new PenetrationTracker();
    tracker.setCatalog(penItemCatalog(TEXTS));
    tracker.sample({ activePlayer: { riotId: 'local', championStats: { abilityPower: 300 } },
      allPlayers: [{ riotId: 'local', items: inventory.map(itemID => ({ itemID })) }] });
    tracker.resist({ id: 1, armor: 50, mr: 50 / LATER.mr, maxHealth: 4000, health: 4000 });
    for (const [group, time, health] of hits) tracker.recordHit({ targetId: 1, group, schools: { magic: 500 },
      context: { armor: 50, mr: 50, health, maxHealth: 4000, time } });
    return tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 960 }).advice.comparison.alternatives;
  };
  const spells = Array.from({ length: 10 }, (_, i) => ['ability', 100 + i * 10, i < 5 ? 3000 : 1000]);
  const gain = (list, name) => list.find((option) => option.name === name)?.gain;
  const list = mage(spells, [2503]);
  // Ten separate burns of 2.5 seconds at 2% of 4,000 Health a second, through 50 MR.
  // The past overstates the next minutes, so about half of it counts.
  near(gain(list, 'Liandry’s'), 60 / 600 + .07 + .55 * 10 * 2.5 * 80 / 1.5 / 5000 + .03);
  // Half the hits land under 40% Health, and 15 flat pen helps all of them.
  near(gain(list, 'Shadowflame'), (1 + 110 / 600) * (150 / 135) - 1 + .2 * .5);
  // Kayle's attacks don't start the burn. Shadowflame works with any magic damage.
  const kayle = mage(spells, [3115]);
  assert.equal(gain(kayle, 'Liandry’s'), undefined);
  assert.ok(gain(kayle, 'Shadowflame') > 0);
});

test('a burn stops when the target dies', () => {
  const tracker = new PenetrationTracker();
  tracker.sample({ activePlayer: { championStats: { abilityPower: 300 } } });
  tracker.resist({ id: 1, mr: 0, maxHealth: 1000, health: 500 });
  tracker.recordHit({ targetId: 1, group: 'ability', schools: { magic: 100 }, context: { mr: 0, health: 500, maxHealth: 1000, time: 50 } });
  tracker.resist({ id: 1, health: 0 }, 51.5);
  tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 60 });
  // From 50.5 to 51.5 instead of 53.
  near(tracker.burnDamage, 20);
});

const KIT = [...TEXTS,
  { id: 3153, name: 'Blade of The Ruined King', priceTotal: 3200, categories: ['Damage', 'AttackSpeed', 'LifeSteal', 'OnHit'], description: '<stats>40 Attack Damage<br>25% Attack Speed</stats>' },
  { id: 3124, name: 'Guinsoo’s Rageblade', priceTotal: 3000, categories: ['Damage', 'AttackSpeed', 'SpellDamage', 'OnHit'], description: '<stats>30 Attack Damage<br>30 Ability Power<br>25% Attack Speed</stats>' },
  { id: 3302, name: 'Terminus', priceTotal: 3000, categories: ['Damage', 'AttackSpeed', 'OnHit', 'MagicPenetration', 'ArmorPenetration'], description: '<stats>30 Attack Damage<br>35% Attack Speed</stats>' },
  { id: 3142, name: 'Youmuu’s Ghostblade', priceTotal: 2800, categories: ['Damage', 'Active', 'ArmorPenetration'], description: '<stats>55 Attack Damage<br>18 Lethality</stats>' },
  { id: 3157, name: 'Zhonya’s Hourglass', priceTotal: 3250, categories: ['Armor', 'SpellDamage', 'Active'], description: '<stats>105 Ability Power<br>50 Armor</stats><br>Time Stop<br>Enter Stasis for 2.5 seconds.' },
  { id: 3102, name: 'Banshee’s Veil', priceTotal: 3000, categories: ['SpellBlock', 'SpellDamage'], description: '<stats>105 Ability Power<br>40 Magic Resist</stats>Grants a <spellName>Spell Shield</spellName>' },
  { id: 2055, name: 'Control Ward', priceTotal: 75, categories: ['Consumable', 'Vision'], description: '' },
  { id: 2510, name: 'Dusk and Dawn', priceTotal: 3100, categories: ['Health', 'AttackSpeed', 'SpellDamage', 'OnHit'], description: '<stats>60 Ability Power<br>300 Health<br>20% Attack Speed</stats>' },
  { id: 3071, name: 'Black Cleaver', priceTotal: 3000, categories: ['Health', 'Damage', 'OnHit', 'ArmorPenetration'], description: '<stats>45 Attack Damage<br>400 Health</stats>' },
  { id: 6665, name: 'Jak’Sho, The Protean', priceTotal: 3200, categories: ['Health', 'Armor', 'SpellBlock'], description: '<stats>350 Health<br>45 Armor<br>45 Magic Resist</stats>' },
  { id: 3032, name: 'Yun Tal Wildarrows', priceTotal: 3000, categories: ['Damage', 'CriticalStrike', 'AttackSpeed'], description: '<stats>50 Attack Damage<br>45% Attack Speed<br>0% Critical Strike Chance</stats><passive>Practice Makes Lethal</passive><br>On-Attack, gain <scaleCrit>Critical Strike Chance</scaleCrit> permanently up to 25%.' },
  { id: 1001, name: 'Boots', priceTotal: 300, to: [3020], categories: ['Boots'], description: '<stats>25 Move Speed</stats>' },
  { id: 2422, name: 'Slightly Magical Footwear', priceTotal: 300, to: [3020], categories: ['Boots'], description: '<stats>25 Move Speed</stats>' },
  { id: 3035, name: 'Last Whisper', priceTotal: 1450, to: [3036], categories: ['ArmorPenetration', 'Damage'], description: '<stats>20 Attack Damage<br>18% Armor Penetration</stats>' }
].map(item => ({ to: [], from: [], ...item }));

function kitAdvice({ inventory, stats, hits, armor = 90, mr = 60, role = null, champion = 'Anyone', wounds = false, shields = false }) {
  const tracker = new PenetrationTracker();
  tracker.setCatalog(penItemCatalog(KIT));
  tracker.sample({ activePlayer: { riotId: 'local', championStats: stats }, allPlayers: [{ riotId: 'local', championName: champion, items: inventory.map((itemID, slot) => ({ itemID, slot })) }] });
  tracker.resist({ id: 1, armor, mr });
  for (const [group, schools, at] of hits) tracker.recordHit({ targetId: 1, group, schools, ...(at && { context: { armor, mr, ...at } }) });
  return tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 960, role, antiHealRecommended: wounds, antiShieldRecommended: shields }).advice;
}

test('on-hit builds compare Terminus, never crit items or Void Staff', () => {
  const stats = { attackDamage: 180, attackRange: 550, attackSpeed: 1.6 };
  // Forty attacks for 100. Half of the on-hit damage lands with them, just before the attack.
  const fight = [];
  for (let i = 0; i < 40; i++) {
    fight.push(['item', { magic: 25 }, { time: 100 + i }], ['attack', { physical: 100 }, { time: 100.02 + i }], ['item', { magic: 25 }, { time: 100.5 + i }]);
  }
  const onHit = kitAdvice({ inventory: [3153, 3124], stats, hits: fight });
  assert.equal(onHit.title, 'Terminus first');
  assert.equal(onHit.buy.id, 3302);
  assert.doesNotMatch(onHit.text, /Infinity|Mortal|LDR|Void/);
  // It works on both kinds of damage: 30% off 90 Armor and off 60 MR, 15% and 10% later.
  const [physical, magic] = [4000 / 6000, 2000 / 6000];
  const pen = physical * (203.5 / (100 + 103.5 * .7) - 1) + magic * (166 / (100 + 66 * .7) - 1);
  // Attack speed, 30 AD on 180, and 30 magic damage next to the 100 an attack deals.
  const attacks = .35 * .65 / 1.6 * (physical + magic / 2) + physical * 30 / 180 + physical * 30 / 1.66 / 100;
  near(onHit.comparison.pen.gain, (1 + pen) * (1 + attacks) - 1);
  near(onHit.comparison.alternatives[0].gain, physical * onHit.comparison.alternatives[0].ad / 180);
  // The same build with mostly magic damage gets the same numbers from the other side.
  const magicFirst = kitAdvice({ inventory: [3153, 3124], stats, hits: [...fight, ['ability', { magic: 9000 }, { time: 300 }]] });
  assert.equal(magicFirst.school, 'magic');
  assert.equal(magicFirst.title, 'Terminus first');
  assert.doesNotMatch(magicFirst.text, /\+0\.0%/);
});

test('Terminus is no advice for AP builds or where the shop refuses it', () => {
  const stats = { attackDamage: 180, abilityPower: 250, attackRange: 525, attackSpeed: 1.6 };
  const magic = [['ability', { magic: 6000 }], ['attack', { physical: 1000 }]];
  // Kayle with Nashor's Tooth and Dusk and Dawn builds like a mage.
  const kayle = kitAdvice({ inventory: [3115, 2510], stats, hits: magic });
  assert.equal(kayle.comparison.pen.name, 'Void Staff');
  assert.deepEqual(kayle.comparison.alternatives.map((option) => option.name).sort(), ['Rabadon’s', 'Shadowflame']);
  // One penetration item per group. Black Cleaver and Void Staff both block it.
  const attacks = [['attack', { physical: 3000 }], ['item', { magic: 7000 }]];
  assert.equal(kitAdvice({ inventory: [3153, 3124], stats, hits: attacks }).title, 'Terminus first');
  assert.doesNotMatch(kitAdvice({ inventory: [3153, 3124, 3071], stats, hits: attacks })?.title ?? '', /Terminus/);
  // A Last Whisper in the bag turns into LDR.
  const whisper = kitAdvice({ inventory: [3153, 3124, 3035], stats, hits: [['attack', { physical: 6000 }]] });
  assert.equal(whisper.title, 'Finish LDR');
});

test('anti-heal in the headline fits the build and says it once', () => {
  const attacks = [['attack', { physical: 6000 }]];
  const ranged = { attackDamage: 180, attackRange: 550, attackSpeed: 1.6 };
  assert.equal(kitAdvice({ inventory: [3153, 3124], stats: ranged, hits: attacks, wounds: true }).title, 'Terminus first · Executioner’s Calling cuts healing');
  assert.equal(kitAdvice({ inventory: [3153, 3124, 3123], stats: ranged, hits: attacks, wounds: true }).title, 'Terminus first');
  assert.equal(kitAdvice({ inventory: [3142], stats: { attackDamage: 200, attackRange: 125 }, armor: 160, hits: [['ability', { physical: 6000 }]], wounds: true }).title,
    'Serylda’s first · Chempunk Chainsword cuts healing');
});

test('assassins weigh another Lethality item, until enemies buy Armor', () => {
  const assassin = (armor) => kitAdvice({ inventory: [3142], armor, stats: { attackDamage: 200, attackRange: 125, physicalLethality: 18 }, role: 'assassin',
    hits: [['ability', { physical: 6000 }]] });
  const early = assassin(45);
  assert.equal(early.title, 'Lethality first');
  assert.equal(early.buy.gold, null);
  assert.equal(assassin(160).title, 'Serylda’s first');
});

test('a tank or enchanter gets no damage item advice, whatever its items say', () => {
  const build = { inventory: [4645], stats: { abilityPower: 300 }, hits: [['ability', { magic: 6000 }]] };
  assert.ok(kitAdvice(build).buy);
  assert.equal(kitAdvice({ ...build, role: 'tank' }), null);
  assert.equal(kitAdvice({ ...build, inventory: [3504], role: 'enchanter' }), null);
  // Not even cheap boots.
  const early = { inventory: [3145], mr: 45, stats: { abilityPower: 120 }, hits: [['ability', { magic: 2000 }]] };
  assert.equal(kitAdvice(early).title, 'Sorcerer’s Shoes before Void Staff');
  assert.equal(kitAdvice({ ...early, role: 'enchanter' }), null);
  // A support mage with a finished damage item builds damage, whoever they shield.
  assert.ok(kitAdvice({ ...build, inventory: [2503], role: 'enchanter' }).buy);
});

test('the line shows damage per gold, the detail both totals with their prices, and close calls are marked', () => {
  const mage = (mr) => kitAdvice({ inventory: [2503, 6653, 4645], mr: mr / LATER.mr, stats: { abilityPower: 400 }, hits: [['ability', { magic: 6000 }]] });
  const clear = mage(140);
  assert.equal(clear.title, 'Void Staff first');
  const [pen, other] = [clear.comparison.pen, clear.comparison.alternatives[0]];
  const percent = (value, digits = 0) => `+${(value * 100).toFixed(digits)}%`;
  assert.equal(clear.text, `Damage per 1,000 gold · Void Staff ${percent(pen.gain / 3, 1)} vs Rabadon’s ${percent(other.gain / 3.5, 1)}`);
  assert.equal(clear.detail, `In total ${percent(pen.gain)} for 3,000g vs ${percent(other.gain)} for 3,500g`);
  assert.equal('closeCall' in clear, false);
  // Both sides of the switch are close calls. The headline is the same as without the mark.
  const [before, after] = [mage(62), mage(73)];
  assert.deepEqual([before.title, after.title], ['Rabadon’s first', 'Void Staff first']);
  for (const advice of [before, after]) {
    assert.equal(advice.closeCall, true);
    assert.match(advice.text, /^Damage per 1,000 gold · .+ vs .+% · close call$/);
    assert.match(advice.detail, /^In total \+\d+% for 3,\d00g vs \+\d+% for 3,\d00g$/);
    assert.ok(Math.abs(advice.comparison.pen.perGold / advice.comparison.alternatives[0].perGold - 1) < .1);
  }
});

test('cheap Sorcerer’s Shoes come before Void Staff while enemies have little MR', () => {
  const early = (inventory) => kitAdvice({ inventory, mr: 45, stats: { abilityPower: 120 }, hits: [['ability', { magic: 2000 }]] });
  const shoes = early([3145]);
  assert.equal(shoes.title, 'Sorcerer’s Shoes before Void Staff');
  assert.match(shoes.text, /^\+12 Magic Pen for 1,100g adds \+9% magic dmg, 40% Magic Pen for 3,000g adds \+14%\.$/);
  assert.equal(shoes.detail, 'Enemies average only 45 MR. +15 Magic Pen would add +12%');
  assert.deepEqual([shoes.buy.id, shoes.buy.gold], [3020, 1100]);
  assert.equal(early([3145, 3008]).title, 'Flat Magic Pen before Void Staff');
  // Boots, bought or from Magical Footwear, are 300 gold of the price. So is a Blasting Wand for Void Staff.
  for (const boots of [1001, 2422]) {
    const started = early([3145, boots, 1026]);
    assert.match(started.text, /^\+12 Magic Pen for 800g adds .+ 40% Magic Pen for 2,150g adds/);
    assert.equal(started.buy.gold, 800);
  }
  // The shop sells no boots to Cassiopeia.
  const cassiopeia = kitAdvice({ champion: 'Cassiopeia', inventory: [3145], mr: 45, stats: { abilityPower: 120 }, hits: [['ability', { magic: 2000 }]] });
  assert.equal(cassiopeia.title, 'Flat Magic Pen before Void Staff');
});

test('a swap names everything it costs and keeps items with an effect numbers can’t weigh', () => {
  const full = (inventory) => kitAdvice({ inventory, mr: 120, stats: { abilityPower: 700 }, hits: [['ability', { magic: 9000 }]] });
  // Zhonya’s and Banshee’s cost about the same AP. Neither goes while a plain item is close.
  const swap = full([3157, 3116, 3089, 4645, 3102, 3008]);
  assert.equal(swap.title, 'Full build · swap Rylai’s Crystal Scepter for Void Staff');
  const costs = (swap.comparison.pen.gain - swap.comparison.swap.gain) * 100;
  assert.equal(swap.detail, `Void Staff adds +${(swap.comparison.pen.gain * 100).toFixed(0)}% for 3,000g, selling Rylai’s Crystal Scepter costs ${costs.toFixed(0)}%`);
  const forced = full([3157, 3089, 3157, 3157, 3157, 3008]);
  assert.match(forced.text, /You give up 50 Armor, its Stasis\.$/);
});

// Six slots, filled one purchase at a time.
function fullBuild({ stats, armor = 90, mr = 120, enemyHealth = 3000 }) {
  const tracker = new PenetrationTracker();
  tracker.setCatalog(penItemCatalog(KIT));
  const own = (inventory) => tracker.sample({ activePlayer: { riotId: 'local', championStats: stats },
    allPlayers: [{ riotId: 'local', items: inventory.map((itemID, slot) => ({ itemID, slot })) }] });
  tracker.resist({ id: 1, armor, mr, maxHealth: enemyHealth, health: enemyHealth });
  let time = 100;
  return { own, advice: () => tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 960 }).advice,
    hit: (group, schools, { item, gap = 1 } = {}) => {
      time += gap;
      tracker.recordHit({ targetId: 1, group, item, schools, context: { armor, mr, health: enemyHealth, maxHealth: enemyHealth, time } });
    } };
}

test('a new item is not up for sale before its own effect was seen, which counts since the purchase', () => {
  const game = fullBuild({ stats: { abilityPower: 600, attackDamage: 120 } });
  const items = [3157, 2503, 4645, 3089, 3008];
  game.own(items);
  game.hit('ability', { magic: 20000 });
  game.own([...items, 3153]);
  // Blade of the Ruined King gives no AP, so it would look worthless right away.
  assert.notEqual(game.advice().comparison.swap.name, 'Blade of The Ruined King');
  // Its effect then deals a third of the damage. Measured over the whole game that would be 6%.
  game.hit('ability', { magic: 3000 });
  game.hit('item', { physical: 1500 }, { item: 'Blade of The Ruined King' });
  assert.notEqual(game.advice().comparison.swap.name, 'Blade of The Ruined King');
  // An item without an effect on your damage goes.
  const idle = fullBuild({ stats: { abilityPower: 600, attackDamage: 120 } });
  idle.own([...items, 3153]);
  idle.hit('ability', { magic: 9000 });
  assert.match(idle.advice().title, /swap Blade of The Ruined King for Void Staff$/);
});

test('selling attack speed costs the damage that lands with attacks', () => {
  const sell = (gap) => {
    const game = fullBuild({ stats: { abilityPower: 500, attackDamage: 150, attackRange: 525, attackSpeed: 1.8 } });
    // Rabadon's never goes, so Nashor's Tooth is the only choice.
    game.own([3115, 3089, 3089, 3089, 3089, 3008]);
    for (let i = 0; i < 60; i++) {
      game.hit('ability', { magic: 150 });
      game.hit('attack', { physical: 20 }, { gap });
    }
    return game.advice().comparison.swap;
  };
  // Kayle's on-hit damage arrives an instant before the attack that carries it.
  const [together, apart] = [sell(.02), sell(.5)];
  assert.deepEqual([together.name, apart.name], ['Nashor’s Tooth', 'Nashor’s Tooth']);
  // 50% attack speed at 1.8 attacks a second. Only 20 of 170 damage are attacks otherwise.
  near(apart.gain - together.gain, .5 * .65 / 1.8 * (1 - 20 / 170));
});

test('an on-hit build without a free slot learns which item to sell for Terminus', () => {
  const game = fullBuild({ stats: { attackDamage: 180, attackRange: 550, attackSpeed: 1.6 } });
  game.own([3153, 3124, 6665, 3142, 3157, 3008]);
  for (let i = 0; i < 60; i++) game.hit('attack', { physical: 100 });
  const advice = game.advice();
  assert.match(advice.title, /^Full build · swap .+ for Terminus$/);
  assert.equal(advice.buy.id, 3302);
  assert.ok(advice.comparison.swap.gain >= .1);
  // Not one of the on-hit items.
  assert.doesNotMatch(advice.title, /Blade|Guinsoo/);
});

test('Yun Tal counts with the crit it builds up', () => {
  assert.equal(penItemCatalog(KIT).itemTraits[3032].stats.crit, .25);
});

test('burns are weighed against what the same spells deal with today’s AP', () => {
  const share = (abilityPower) => {
    const tracker = new PenetrationTracker();
    const ap = (value) => tracker.sample({ activePlayer: { championStats: { abilityPower: value } } });
    ap(100);
    tracker.resist({ id: 1, mr: 0, maxHealth: 2000, health: 2000 });
    for (let i = 0; i < 10; i++) tracker.recordHit({ targetId: 1, group: 'ability', schools: { magic: 400 }, context: { mr: 0, health: 2000, maxHealth: 2000, time: 100 + i * 10 } });
    ap(abilityPower);
    return tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 400 }).schools.magic.burnShare;
  };
  // 100 a burn, ten times, next to 4,000 damage. With 500 AP the spells would have dealt twice that.
  near(share(100), .07 + .55 * 1000 / 4000);
  near(share(500), .07 + .55 * 1000 / 8000);
});

test('damage to minions and monsters says nothing about items', () => {
  const tracker = new PenetrationTracker();
  tracker.sample({ activePlayer: { championStats: { abilityPower: 100 } } });
  tracker.resist({ id: 1, mr: 0, maxHealth: 2000, health: 2000 });
  tracker.recordHit({ targetId: 1, group: 'ability', schools: { magic: 400 }, context: { mr: 0, health: 2000, maxHealth: 2000, time: 100 } });
  const read = () => tracker.snapshot({ enemies: [{ id: 1, name: 'Target' }], gameTime: 400 }).schools.magic.burnShare;
  const before = read();
  // A wave of minions, with no context because nothing is known about them.
  for (let id = 100; id < 120; id++) tracker.recordHit({ targetId: id, group: 'item', item: 'Statikk Shiv', schools: { magic: 500 } });
  near(read(), before);
  assert.equal(tracker.dealt, 400);
  assert.equal(tracker.itemDamage.size, 0);
});

test('no text for the player has a dash or an empty number', () => {
  const texts = [];
  for (const mr of [30, 45, 60, 90, 150]) for (const inventory of [[3145], [2503], [2503, 1058, 1058], [3115, 2510], [3157, 3116, 3089, 4645, 3102, 3008]]) {
    const advice = kitAdvice({ inventory, mr, stats: { abilityPower: 300 }, hits: [['ability', { magic: 6000 }]] });
    if (advice) texts.push(advice.title, advice.text, advice.detail ?? '');
  }
  for (const armor of [40, 80, 160]) for (const inventory of [[3142], [3153, 3124], [3032], [3071]]) for (const shields of [false, true]) {
    const advice = kitAdvice({ inventory, armor, shields, stats: { attackDamage: 200, attackRange: 125, physicalLethality: 10 }, hits: [['ability', { physical: 3000 }], ['attack', { physical: 3000 }]] });
    if (advice) texts.push(advice.title, advice.text, advice.detail ?? '');
  }
  assert.ok(texts.length > 60);
  for (const text of texts) assert.doesNotMatch(text, /[—–]|NaN|undefined|null|\+0(\.0)?%|\+-/);
});

test('buying a ward or moving items does not count as a purchase', () => {
  const tracker = new PenetrationTracker();
  tracker.setCatalog(penItemCatalog(KIT));
  const key = (items) => { tracker.sample({ activePlayer: { riotId: 'local' }, allPlayers: [{ riotId: 'local', items: items.map(itemID => ({ itemID })) }] }); return tracker.buildKey; };
  const before = key([3142, 3153]);
  assert.equal(key([3153, 2055, 3142]), before);
  assert.notEqual(key([3153, 3142, 3124]), before);
});

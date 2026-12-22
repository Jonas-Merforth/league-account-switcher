import test from 'node:test';
import assert from 'node:assert/strict';
import { DefenseTracker, defenseCatalog } from './defenseTracker.js';
import { DamageLive } from './damageLive.js';
import { critAttackHashes } from './damageSources.js';
import { itemTraits } from './penetrationItems.js';
import { penItemCatalog } from './penetrationTracker.js';
import { classifyPlayer } from './playerRole.js';

const item = (id, name, priceTotal, categories, stats, from = [], extra = {}) =>
  ({ id, name, priceTotal, categories, from, to: [], inStore: true, description: `<stats>${stats}</stats>`, ...extra });
const part = (...args) => ({ ...item(...args), to: [1] });
const items = [
  part(1028, 'Ruby Crystal', 400, ['Health'], '150 Health'), part(1029, 'Cloth Armor', 300, ['Armor'], '15 Armor'),
  part(1033, 'Null-Magic Mantle', 400, ['SpellBlock'], '20 Magic Resist'), part(1011, 'Giant’s Belt', 900, ['Health'], '350 Health', [1028]),
  part(1031, 'Chain Vest', 800, ['Armor'], '40 Armor', [1029]), part(1057, 'Negatron Cloak', 850, ['SpellBlock'], '45 Magic Resist', [1033]),
  part(3155, 'Hexdrinker', 1300, ['Damage', 'SpellBlock'], '25 Attack Damage<br>25 Magic Resist', [1033]), part(3057, 'Sheen', 900, ['AbilityHaste'], '10 Ability Haste'),
  item(3143, 'Randuin’s Omen', 2700, ['Health', 'Armor'], '350 Health<br>75 Armor', [1031, 1011]),
  item(2504, 'Kaenic Rookern', 2900, ['Health', 'SpellBlock'], '400 Health<br>80 Magic Resist', [1057]),
  item(3065, 'Spirit Visage', 2700, ['Health', 'SpellBlock'], '400 Health<br>50 Magic Resist', [1033, 1028]),
  item(6665, 'Jak’Sho', 3200, ['Health', 'Armor', 'SpellBlock'], '350 Health<br>45 Armor<br>45 Magic Resist', [1011, 1031, 1057]),
  item(3083, 'Warmog’s Armor', 3100, ['Health'], '1000 Health', [1011, 1011]),
  item(3068, 'Sunfire Aegis', 2800, ['Health', 'Armor'], '350 Health<br>50 Armor', [1031]),
  item(6664, 'Hollow Radiance', 2800, ['Health', 'SpellBlock'], '400 Health<br>40 Magic Resist', [1057]),
  item(6662, 'Iceborn Gauntlet', 2900, ['Health', 'Armor'], '300 Health<br>50 Armor', [3057, 1031]),
  item(3078, 'Trinity Force', 3333, ['Health', 'Damage'], '36 Attack Damage<br>333 Health', [3057]),
  item(3156, 'Maw of Malmortius', 3100, ['Damage', 'SpellBlock'], '60 Attack Damage<br>40 Magic Resist', [3155]),
  item(3053, 'Sterak’s Gage', 3200, ['Health', 'Damage'], '400 Health', [1028]),
  item(3026, 'Guardian Angel', 3200, ['Armor', 'Damage'], '55 Attack Damage<br>45 Armor', [1031]),
  item(3047, 'Plated Steelcaps', 1200, ['Armor', 'Boots'], '25 Armor', [1029]),
  item(1054, 'Doran’s Shield', 450, ['Health', 'Lane'], '110 Health'), item(2003, 'Health Potion', 50, ['Consumable'], ''),
  item(3089, 'Rabadon’s Deathcap', 3500, ['SpellDamage'], '130 Ability Power', [1028]),
  // Not in the normal shop: another mode's version, an upgrade that comes by itself, an ally's item, and an augment's.
  item(223143, 'Randuin’s Omen', 2500, ['Health', 'Armor'], '350 Health<br>75 Armor'),
  item(3121, 'Fimbulwinter', 2400, ['Health'], '550 Health', [1028], { inStore: false }),
  item(7005, 'Frozen Fist', 2900, ['Health', 'Armor'], '400 Health<br>70 Armor', [6662], { requiredAlly: 'Ornn' }),
  item(223069, 'Void Immolation', 6000, ['Health', 'Armor', 'SpellBlock'], '1000 Health<br>100 Armor<br>80 Magic Resist')
];
const near = (value, expected, slack = 1e-6) => assert.ok(Math.abs(value - expected) <= slack, `${value} is not ${expected}`);

function tracker({ inventory = [], armor = 100, mr = 100, maxHealth = 4000, enemies = [[1, ['marksman']], [2, ['mage']]] } = {}) {
  const defense = new DefenseTracker();
  defense.setCatalog(defenseCatalog(items));
  defense.setEnemies(enemies);
  const at = (time, change = {}) => defense.self({ time, armor, mr, bonusArmor: 50, bonusMr: 50, maxHealth, inventory, ...change });
  at(0);
  return { defense, at };
}
// Fifty hits of 500 before resistances. The type is what they deal.
function pelt(defense, type, { time = 10, hits = 50 } = {}) {
  for (let i = 0; i < hits; i++) defense.hit({ time: time + i / 10, sourceId: 1, spell: 7, [type]: 250, mitigated: 250 });
}
const look = (defense, time = 20, extra = {}) => defense.snapshot({ role: 'tank', time, ...extra });
const names = (defense, role = 'tank') => defense.candidates(role).map((entry) => entry.name);

test('buys against the damage before resistances, and needs some of it first', () => {
  const { defense } = tracker();
  const early = look(defense);
  assert.equal(early.state, 'early');
  assert.equal(early.advice.kind, 'early');
  assert.equal(early.measured, false);
  assert.match(early.advice.text, /going by the enemy team\. Best item for now: /);
  pelt(defense, 'physical');
  const armor = look(defense);
  assert.deepEqual([armor.state, armor.best, armor.advice.title, armor.advice.tone], ['clear', 'armor', 'Armor first', 'warn']);
  assert.ok(armor.items[0].armor > 0);
  assert.deepEqual([armor.thrown, armor.blocked, armor.blockedShare], [25000, 12500, 0.5]);
  const { defense: burned } = tracker();
  pelt(burned, 'magic');
  assert.equal(look(burned).advice.title, 'Magic Resist first');
  assert.equal(burned.snapshot({ role: 'bruiser', time: 20 }).advice.tone, 'info');
  assert.equal(burned.snapshot({ role: 'mage', time: 20 }), null);
});

test('a call that was made does not turn back into an early read', () => {
  const { defense, at } = tracker({ maxHealth: 8000 });
  pelt(defense, 'magic');
  assert.equal(look(defense).state, 'clear');
  // An item with lots of Health puts the damage below three Health bars again.
  at(21, { maxHealth: 12000, inventory: [3083] });
  assert.equal(look(defense, 21).state, 'clear');
});

test('the early read only says mostly when one type leads', () => {
  const { defense } = tracker();
  defense.teamSplit([{ physical: 5000, magic: 4800, true: 200 }]);
  const mixed = look(defense).advice;
  assert.equal(mixed.title, 'Early read · mixed damage');
  assert.match(mixed.text, /^50% physical, 48% magic, going by the enemy team\./);
  defense.teamSplit([{ physical: 2000, magic: 8000, true: 0 }]);
  assert.equal(look(defense, 21).advice.title, 'Early read · mostly magic damage');
  pelt(defense, 'magic', { hits: 9 });
  assert.match(look(defense, 22).advice.text, /magic so far\. Best item for now: /);
});

test('puts back what Steelcaps took off basic attacks', () => {
  const { defense } = tracker({ inventory: [3047] });
  defense.hit({ time: 1, sourceId: 1, physical: 45, mitigated: 45, attack: true });
  near(defense.thrown, 100);
  near(defense.raw.attack[0], 100);
  defense.hit({ time: 2, sourceId: 1, physical: 45, mitigated: 45 });
  near(defense.thrown, 190);
  assert.equal(defense.blocked, 90);
  const { defense: barefoot } = tracker();
  barefoot.hit({ time: 1, sourceId: 1, physical: 45, mitigated: 45, attack: true });
  near(barefoot.thrown, 90);
});

test('crits and basic attacks only count for the items that cut them', () => {
  const { defense } = tracker();
  for (let i = 0; i < 40; i++) defense.hit({ time: i / 10, sourceId: 1, physical: 250, mitigated: 250, attack: true, crit: true });
  const raw = defense.damage();
  const plain = defense.gain(raw, { armor: 75, health: 350 });
  assert.ok(defense.gain(raw, { armor: 75, health: 350, ...defense.effect(3143, raw) }) > plain * 1.2);
  const view = look(defense);
  assert.deepEqual([view.attackShare, view.critShare], [1, 1]);
});

test('a fully blocked hit takes the type of the same spell, then of its champion', () => {
  const { defense } = tracker();
  defense.hit({ time: 1, sourceId: 1, spell: 7, magic: 100 });
  defense.hit({ time: 1, sourceId: 1, spell: 8, physical: 300 });
  defense.hit({ time: 2, sourceId: 1, spell: 7, mitigated: 1000 });
  assert.deepEqual(defense.raw.other, [300, 1100, 0]);
  // A spell that never got through: the champion's other hits, then the usual damage of its class.
  defense.hit({ time: 3, sourceId: 1, spell: 9, mitigated: 400 });
  assert.deepEqual(defense.raw.other, [600, 1200, 0]);
  defense.hit({ time: 4, sourceId: 2, spell: 1, mitigated: 100 });
  near(defense.raw.other[1], 1284);
  assert.deepEqual([defense.thrown, defense.taken, defense.blocked], [1900, 400, 1500]);
});

test('names only what the shop sells for this map', () => {
  const { defense } = tracker();
  const rift = names(defense, 'bruiser');
  for (const name of ['Randuin’s Omen', 'Guardian Angel', 'Maw of Malmortius']) assert.ok(rift.includes(name), name);
  assert.equal(rift.filter((name) => name === 'Randuin’s Omen').length, 1);
  for (const name of ['Fimbulwinter', 'Frozen Fist', 'Void Immolation', 'Plated Steelcaps', 'Doran’s Shield']) assert.ok(!rift.includes(name), name);
  assert.ok(!names(defense).includes('Guardian Angel'), 'a tank gets no damage items');
  defense.aram = true;
  assert.ok(!names(defense, 'bruiser').includes('Guardian Angel'));
  assert.ok(names(defense, 'bruiser').includes('Maw of Malmortius'));
});

test('leaves out items the shop refuses next to an owned one, but not the upgrade of an owned part', () => {
  const owning = (...inventory) => names(tracker({ inventory }).defense, 'bruiser');
  assert.ok(!owning(6664).includes('Sunfire Aegis'));
  assert.ok(!owning(6664).includes('Hollow Radiance'));
  assert.ok(!owning(3069).includes('Sunfire Aegis'), 'Void Immolation from an augment');
  assert.ok(!owning(3078).includes('Iceborn Gauntlet'));
  assert.ok(owning(3057).includes('Iceborn Gauntlet'));
  assert.ok(owning(3155).includes('Maw of Malmortius'));
  assert.ok(!owning(3155).includes('Sterak’s Gage'));
});

test('credits every owned part once', () => {
  const { defense } = tracker({ inventory: [1011, 1031, 1029] });
  const upgrade = (id) => defense.upgrade(defense.catalog.byId.get(id));
  assert.deepEqual(upgrade(6665), { gold: 1500, add: { armor: 5, mr: 45, health: 0 }, paid: 1 - 1500 / 3200 });
  // Two belts are needed and one is owned.
  assert.deepEqual([upgrade(3083).gold, upgrade(3083).add.health], [2200, 650]);
  // The Chain Vest is used, and the spare Cloth Armor is not part of it.
  assert.equal(upgrade(3068).gold, 2000);
});

test('averages resistances over 20 seconds and starts again after a purchase', () => {
  const { defense, at } = tracker({ inventory: [1031] });
  at(1, { armor: 200 });
  near(defense.stats.armor, 105);
  // Potions, wards and moved items are no purchase.
  at(2, { armor: 105, inventory: [2003, 1031] });
  near(defense.stats.armor, 105);
  at(3, { armor: 205, bonusArmor: 90 });
  near(defense.stats.armor, 110);
  near(defense.stats.bonusArmor, 52);
  assert.equal(defense.stats.maxHealth, 4000);
  at(4, { armor: 180, maxHealth: 4350, inventory: [1031, 1011] });
  assert.deepEqual([defense.stats.armor, defense.stats.maxHealth], [180, 4350]);
});

test('says when the build is full, and goes on while a starter item can be sold', () => {
  const { defense } = tracker({ inventory: [6664, 3083, 3143, 3047, 6665, 3121] });
  pelt(defense, 'magic');
  const full = look(defense, 20, { full: true });
  assert.deepEqual([full.items, full.advice.title, full.advice.tone, full.advice.buy], [[], 'Full build', 'ok', null]);
  assert.match(full.advice.text, /^If you swap an item, Magic Resist helps you most\. Per 1,000 gold: Magic Resist \+/);
  const { defense: lane } = tracker({ inventory: [6664, 3083, 3143, 3047, 6665, 1054] });
  pelt(lane, 'magic');
  assert.equal(look(lane, 20, { full: true }).advice.title, 'Magic Resist first');
});

test('keeps the whole answer for 30 seconds, and a purchase changes it at once', () => {
  const start = () => {
    const made = tracker();
    pelt(made.defense, 'magic');
    assert.equal(look(made.defense, 20).best, 'mr');
    pelt(made.defense, 'physical', { time: 21, hits: 400 });
    return made;
  };
  const { defense } = start();
  const before = look(defense, 20);
  for (const time of [21, 35, 49]) {
    const held = look(defense, time);
    assert.deepEqual([held.best, held.units, held.items], ['mr', before.units, before.items]);
    // The measured part stays current.
    assert.equal(held.thrown, 225000);
  }
  assert.equal(look(defense, 50).advice.title, 'Armor first');

  const { defense: buyer, at } = start();
  at(22, { inventory: [1031], armor: 140 });
  assert.equal(look(buyer, 22).best, 'armor');
  const { defense: drinker, at: sip } = start();
  sip(22, { inventory: [2003] });
  assert.equal(look(drinker, 22).best, 'mr');
  // Nobody looked for a minute, so there is nothing to keep still.
  assert.equal(look(start().defense, 81).best, 'armor');
});

test('title, text and item never disagree', () => {
  const { defense } = tracker({ armor: 60, mr: 60 });
  pelt(defense, 'physical', { hits: 40 });
  pelt(defense, 'magic', { time: 16, hits: 38 });
  const even = look(defense);
  assert.equal(even.state, 'close');
  assert.equal(even.advice.title, 'Armor and Magic Resist are about even');
  assert.match(even.advice.text, /^Best item: .+, you last \d+% longer for [\d,]+g\. Per 1,000 gold: /);
  assert.deepEqual(even.advice.buy, { id: even.items[0].id, name: even.items[0].name, gold: even.items[0].gold, gain: even.items[0].gain });

  // Healing makes Spirit Visage better than any Armor item. Then it is the title, with the reason.
  const { defense: healed } = tracker();
  pelt(healed, 'physical', { hits: 80 });
  healed.setCatalog(defenseCatalog(items.filter(({ id }) => ![3143, 6665, 3068, 6662].includes(id))));
  healed.sustain(1e6);
  const visage = look(healed).advice;
  assert.equal(visage.kind, 'armor');
  assert.equal(visage.title, 'Spirit Visage next');
  assert.match(visage.text, /^Best item: Spirit Visage, .+ It also makes healing and shields on you 25% stronger\. .*Per 1,000 gold: Armor/);

  assert.doesNotMatch(visage.text, /Most damage is/);

  // Most damage is physical, but there is far more Armor than Magic Resist.
  const { defense: plated } = tracker({ armor: 300, mr: 40 });
  pelt(plated, 'physical', { hits: 60 });
  pelt(plated, 'magic', { time: 16, hits: 40 });
  const other = look(plated).advice;
  assert.equal(other.title, 'Magic Resist first');
  assert.match(other.text, /Most damage is physical, but your 300 Armor already blocks 75% of it\. Per 1,000 gold: Magic Resist/);
});

test('finishes an item that is half paid and nearly as good', () => {
  const { defense } = tracker({ inventory: [1011, 1031] });
  pelt(defense, 'physical');
  const { finishing, items: [first], advice } = look(defense);
  assert.deepEqual([finishing, first.name, first.gold], [true, 'Randuin’s Omen', 1000]);
  assert.match(advice.text, /^Finish: Randuin’s Omen, you last \d+% longer for 1,000g\./);
});

test('stays with an item the player started after it was named', () => {
  const { defense, at } = tracker({ armor: 70, mr: 60 });
  pelt(defense, 'physical', { hits: 50 });
  pelt(defense, 'magic', { time: 16, hits: 45 });
  assert.equal(look(defense).items[0].name, 'Jak’Sho');
  at(21, { armor: 110, inventory: [1031] });
  const bought = look(defense, 21);
  assert.deepEqual([bought.items[0].name, bought.items[0].gold, bought.finishing], ['Jak’Sho', 2400, false]);
  // Another item is a little better by now, and would lead without the purchase.
  assert.ok(bought.items[1].value > bought.items[0].value);
  const { defense: fresh } = tracker({ armor: 110, mr: 60, inventory: [1031] });
  pelt(fresh, 'physical', { hits: 50 });
  pelt(fresh, 'magic', { time: 16, hits: 45 });
  assert.equal(look(fresh).items[0].id, bought.items[1].id);
});

test('a new local player starts from nothing', () => {
  const { defense } = tracker({ inventory: [3083] });
  defense.teamSplit([{ physical: 9000 }]);
  pelt(defense, 'magic');
  look(defense);
  defense.reset();
  assert.equal(look(defense), null);
  const fresh = new DefenseTracker();
  fresh.setCatalog(defense.catalog);
  assert.deepEqual({ ...defense }, { ...fresh });
});

test('the class follows what the player chose to build', () => {
  const traits = itemTraits([...items, item(994403, 'Golden Spatula', 2500, ['Health', 'Damage', 'SpellDamage'], '90 Attack Damage<br>110 Ability Power<br>40% Attack Speed<br>200 Health'),
    item(3153, 'Blade of the Ruined King', 3200, ['Damage'], '40 Attack Damage<br>25% Attack Speed'),
    item(3091, 'Wit’s End', 2800, ['SpellBlock', 'AttackSpeed'], '50% Attack Speed<br>45 Magic Resist')]);
  const build = (roles, ...inventory) => classifyPlayer({ roles, inventory, traits });
  // An augment's Golden Spatula has every stat and must not end a tank's advice.
  assert.equal(build(['tank', 'support'], 3083, 3143, 4403).role, 'tank');
  // One tank item doesn't make a bruiser of an on-hit marksman or an AP tank champion.
  assert.equal(build(['marksman'], 3153, 3153, 3153, 3091, 6665).role, 'marksman');
  assert.equal(build(['marksman'], 3153, 3153, 3153, 3091, 6665, 2504).role, 'bruiser');
  assert.equal(build(['tank', 'support'], 3089, 3089, 3089).role, 'mage');
  // A fighter without any durability keeps the name, but gets no defense card.
  assert.deepEqual([build(['fighter']).front, build(['fighter'], 3153, 3153).role, build(['fighter'], 3153, 3153).front], [true, 'bruiser', false]);
  assert.equal(build(['fighter'], 3153, 3153, 3143).front, true);
});

// The local player is a tank with three enemies. Hits go through the same queue as captured ones.
function engine() {
  const live = new DamageLive('unused.pcapng');
  const player = (name, model, team, inventory = []) => ({ riotId: `${name}#1`, championName: name, rawChampionName: `game_character_displayname_${model}`, team,
    isDead: false, items: inventory.map((itemID, slot) => ({ itemID, slot, consumable: itemID === 2003 })) });
  const [ally, me, ashe, viktor] = [0, 1, 2, 3].map((index) => 0x40000040 + index);
  live.reader = { offset: 0, remaining: 0, read() {} };
  live.wire = { stats: { checked: 1, missing: 0, fragmentLoss: 0 } };
  live.firstPacketAt = 0;
  live.setPenCatalog(penItemCatalog(items));
  live.setDefenseCatalog(defenseCatalog(items));
  live.setChampionRoles(new Map([['galio', ['tank', 'mage']], ['ashe', ['marksman', 'support']], ['viktor', ['mage']], ['sona', ['support', 'mage']]]));
  live.setOwner(me, true);
  live.penetration.resist({ id: me, armor: 100, mr: 100, bonusArmor: 50, bonusMr: 50, health: 4000, maxHealth: 4000 });
  let id = 0;
  const second = (time, inventory, hits = [], mode = 'CLASSIC') => {
    for (const hit of hits) {
      const { from = viktor, to = me, spell = 7, schools = {}, blocked = 0, ...event } = hit;
      const full = { physical: 0, magic: 0, true: 0, ...schools };
      live.pending.push({ id: `hit ${++id}`, time: time * 1000 - 500, statDirection: from === me ? 'outgoing' : 'incoming', candidateSourceNetId: from, candidateTargetNetId: to,
        candidateHash: spell, candidateScriptHash: 0, candidateMissileHash: 0, candidateSlot: 0, hitKind: 0, schools: full,
        candidateAmount: full.physical + full.magic + full.true, extraAmount: blocked, ...event });
    }
    live.sample({ gameData: { gameTime: time, gameMode: mode }, activePlayer: { riotId: 'Galio#1' },
      allPlayers: [player('Sona', 'Sona', 'ORDER'), player('Galio', 'Galio', 'ORDER', inventory), player('Ashe', 'Ashe', 'CHAOS'), player('Viktor', 'Viktor', 'CHAOS')] }, time * 1000, time * 1000);
    live.poll();
    return live.snapshot('champion').defense;
  };
  return { live, second, ids: { ally, me, ashe, viktor } };
}

test('hits, items and stats reach the advice through the live engine', () => {
  const { live, second, ids } = engine();
  const burst = Array.from({ length: 40 }, () => ({ schools: { magic: 200 }, blocked: 200 }));
  const first = second(100, [3047], [...burst,
    // A shield ate this one completely, so League sends no damage type.
    { blocked: 1000 },
    // Steelcaps, and a crit by the name of the attack.
    { from: ids.ashe, hitKind: 4, spell: 11, schools: { physical: 45 }, blocked: 45 },
    { from: ids.ashe, hitKind: 4, spell: [...critAttackHashes('ashe')][0], schools: { physical: 90 }, blocked: 90 },
    // Neither minions nor teammates belong here.
    { from: 0x40001234, schools: { physical: 500 } }, { from: ids.ally, schools: { magic: 500 } }]);
  assert.equal(first.role, 'tank');
  assert.equal(first.advice.title, 'Magic Resist first');
  near(live.defense.raw.other[1], 17000);
  near(live.defense.raw.attack[0], 100);
  near(live.defense.raw.crit[0], 200);
  near(first.thrown, 17300);
  assert.deepEqual([live.defense.taken, live.defense.blocked, live.clockLoss], [8135, 9135, false]);
  assert.equal(live.defense.aram, false);
  assert.deepEqual(live.defense.enemies.get(ids.viktor), ['mage']);
  assert.deepEqual([...live.defense.enemies.keys()], [ids.ashe, ids.viktor]);

  // The line and the rows show the same numbers, also while small changes wait.
  const next = second(101, [3047], [{ from: ids.ashe, schools: { physical: 60 }, blocked: 60 }]);
  assert.ok(next.thrown > first.thrown);
  assert.deepEqual([next.units, next.items, next.advice], [first.units, first.items, first.advice]);
  for (const unit of next.units) assert.ok(next.advice.text.includes(`+${Math.round(unit.gain * 100)}%`));

  // The tracker waits 30 seconds for a new call. The page must not add another 30.
  const shots = Array.from({ length: 200 }, () => ({ from: ids.ashe, schools: { physical: 200 }, blocked: 200 }));
  assert.equal(second(102, [3047], shots).advice.title, 'Magic Resist first');
  for (let time = 103; time < 132; time++) assert.equal(second(time, [3047]).best, 'mr');
  const settled = second(133, [3047]);
  assert.deepEqual([settled.best, settled.advice.title], ['armor', 'Armor first']);
  // A purchase shows at once, and a potion is none.
  assert.equal(second(134, [3047, 2003]).items[0].gold, settled.items[0].gold);
  assert.ok(second(135, [3047, 2003, 1031]).items.find(({ id }) => id === 3143).gold < 2700);
});

test('the enemy team’s damage split reaches the early read', () => {
  const { live, second, ids } = engine();
  assert.equal(second(10, []).advice.title, 'Early read · mixed damage');
  live.setTeamDamage(new Map([[ids.viktor, { team: 200, damageToChampions: { physical: 100, magic: 9000, true: 0 } }],
    [ids.ally, { team: 100, damageToChampions: { physical: 90000, magic: 0, true: 0 } }]]));
  assert.deepEqual(live.defense.split, [100, 9000, 0]);
  // The headline waits 30 seconds, like every other.
  assert.equal(second(11, []).advice.title, 'Early read · mixed damage');
  assert.equal(second(41, []).advice.title, 'Early read · mostly magic damage');
});

test('a new local player and other builds get no old advice', () => {
  const { live, second, ids } = engine();
  const burst = Array.from({ length: 60 }, () => ({ schools: { magic: 200 }, blocked: 200 }));
  assert.equal(second(100, [], burst).advice.title, 'Magic Resist first');
  live.setOwner(ids.ally, false);
  assert.equal(live.defense.thrown, 0);
  assert.equal(live.snapshot('champion').defense, undefined);
  // An enchanter's own damage to minions must not make a mage of them.
  const { live: other, second: tick, ids: { me } } = engine();
  other.setChampionRoles(new Map([['galio', ['support', 'mage']]]));
  other.healing.totals = () => ({ allies: 4000 });
  tick(600, [3089], [{ from: me, to: 0x40001234, schools: { magic: 90000 } }, { from: me, to: ids.viktor, schools: { magic: 5000 } }]);
  assert.equal(other.localRole().role, 'enchanter');
  assert.equal(other.snapshot('champion').defense, undefined);
});

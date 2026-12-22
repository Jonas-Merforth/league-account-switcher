import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyPlayer } from './playerRole.js';
import { DamageLive } from './damageLive.js';
import { itemTraits } from './penetrationItems.js';

const traits = itemTraits([
  [3084, 'Heartsteel', 3000, ['Health'], '900 Health'], [3075, 'Thornmail', 2450, ['Health', 'Armor'], '150 Health<br>75 Armor'],
  [3065, 'Spirit Visage', 2700, ['Health', 'SpellBlock'], '400 Health<br>50 Magic Resist'], [3089, 'Rabadon', 3500, ['SpellDamage'], '130 Ability Power'],
  [4645, 'Shadowflame', 3200, ['SpellDamage'], '110 Ability Power<br>15 Magic Penetration'], [3031, 'Infinity Edge', 3500, ['Damage', 'CriticalStrike'], '75 Attack Damage<br>25% Critical Strike Chance'],
  [3748, 'Titanic Hydra', 3300, ['Health', 'Damage'], '40 Attack Damage<br>600 Health'], [6617, 'Moonstone', 2200, ['SpellDamage'], '25 Ability Power<br>200 Health<br>10% Heal and Shield Power'],
  [3142, 'Youmuu', 2800, ['Damage', 'ArmorPenetration'], '55 Attack Damage<br>18 Lethality']
].map(([id, name, priceTotal, categories, stats]) => ({ id, name, priceTotal, categories, to: [], from: [1], description: `<stats>${stats}</stats>` })));
const role = (roles, inventory = [], extra = {}) => classifyPlayer({ roles, inventory, traits, ...extra }).role;

test('the champion’s class counts until the build says otherwise', () => {
  assert.deepEqual([role(['tank']), role(['fighter', 'tank']), role(['marksman']), role(['mage']), role(['assassin']), role(['support', 'mage']), role(['support', 'tank'])],
    ['tank', 'bruiser', 'marksman', 'mage', 'assassin', 'enchanter', 'tank']);
  // Malphite with AP items, and Soraka with tank items.
  assert.equal(role(['tank', 'mage'], [3089, 4645]), 'mage');
  assert.equal(role(['support', 'mage'], [3084, 3075, 3065]), 'tank');
  assert.equal(role(['marksman'], [3031]), 'marksman');
  assert.equal(role(['assassin'], [3142]), 'assassin');
  assert.equal(role(['fighter'], [3748, 3084, 3075]), 'tank');
  assert.equal(role(['fighter'], [3748, 3142]), 'bruiser');
});

test('healing teammates makes an enchanter, and nothing known makes no claim', () => {
  assert.equal(role(['mage', 'support'], [6617]), 'enchanter');
  assert.equal(role(['mage'], [3089], { support: 900, damage: 800 }), 'enchanter');
  assert.equal(role(['mage'], [3089], { support: 900, damage: 5000 }), 'mage');
  assert.equal(role([]), null);
  assert.equal(role([], [3084, 3075]), 'tank');
  assert.equal(classifyPlayer({ roles: ['tank'] }).front, true);
  assert.equal(classifyPlayer({ roles: ['mage'] }).front, false);
});

test('a class on the border has to last before the page changes, a purchase counts at once', () => {
  const live = new DamageLive('unused.pcapng');
  const at = (time, role) => { live.lastGameTime = time; return live.steadyRole({ role, share: 0.6, front: role === 'tank' }).role; };
  live.penetration.inventory = [3084];
  assert.equal(at(600, 'enchanter'), 'enchanter');
  // Back and forth within seconds changes nothing.
  assert.equal(at(605, 'tank'), 'enchanter');
  assert.equal(at(610, 'enchanter'), 'enchanter');
  assert.equal(at(615, 'tank'), 'enchanter');
  assert.equal(at(640, 'tank'), 'enchanter');
  assert.equal(at(645, 'tank'), 'tank');
  // A new item is a reason to change right away.
  assert.equal(at(650, 'enchanter'), 'tank');
  live.penetration.inventory = [3084, 6617];
  assert.equal(at(655, 'enchanter'), 'enchanter');
  // Until the class is known there is nothing to hold.
  const fresh = new DamageLive('unused.pcapng');
  fresh.lastGameTime = 5;
  assert.equal(fresh.steadyRole({ role: null }).role, null);
  fresh.lastGameTime = 6;
  assert.equal(fresh.steadyRole({ role: 'mage' }).role, 'mage');
});

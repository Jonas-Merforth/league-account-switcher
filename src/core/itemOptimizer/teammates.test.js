import test from 'node:test';
import assert from 'node:assert/strict';
import { pickChange } from '../../optimizer/alerts.js';
import { readChampionReplication } from '../liveReplication.js';
import { aboutThem } from './advice.js';
import { teammateAdvice, teammateContext } from './teammates.js';

const item = (name, cost, stats, extra = {}) => ({ name, cost, finished: true, rift: true, aram: true, stats, from: [], ...extra });
const data = {
  champions: [{ id: 222, alias: 'Jinx', name: 'Jinx', roles: ['marksman'] }, { id: 16, alias: 'Soraka', name: 'Soraka', roles: ['support', 'mage'] },
    { id: 86, alias: 'Garen', name: 'Garen', roles: ['fighter', 'tank'] }],
  items: {
    10: item('Blade', 3000, { ad: 60 }), 11: item('Cutter', 3000, { ad: 30, armorPenPct: 0.4 }), 12: item('Censer', 2200, { ap: 40, healShieldPower: 0.12 }),
    13: item('Redeemer', 2300, { hp: 200, healShieldPower: 0.1 }),
    20: { name: 'Boots', cost: 1100, boots: true, stats: {}, from: [] }
  },
  effectValues: {}, itemGroups: {}
};
const own = { me: { level: 12 }, outgoing: [{ name: 'Garen', armor: 220, mr: 60, maxHealth: 4000, bonusHealth: 1500 }],
  sustain: [{ name: 'Garen', unwounded: 6000, shieldAbsorbed: 0, takenAll: 20000, presence: 0.2, attackPresence: 0 }] };
const sheet = { baseAd: 100, bonusAd: 120, ap: 0, crit: 0.5, attackSpeed: 1.3, haste: 0, armor: 90, mr: 45, maxHealth: 2300, armorPenMult: 1, magicPenMult: 1 };
const combat = { fightSeconds: 200, dealtShare: { physical: 1, magic: 0, true: 0 }, takenShare: null, outgoing: [{ name: 'Garen', total: 8000 }], incoming: [{ name: 'Garen', total: 5000 }] };
const jinx = { championId: 222, alias: 'Jinx', name: 'Jinx', tracked: 'Jinx', level: 12, items: [{ id: 10 }] };
const garen = { championId: 86, alias: 'Garen', name: 'Garen', tracked: 'Garen', level: 12, items: [{ id: 11 }] };
const site = (...ids) => ({ items: ids.map((id, index) => ({ id, pickRate: 40 - index * 10, winRate: 50, games: 900, slot: 1 })), slots: [], boots: [], starting: [] });

test('a teammate is put together from packet stats and estimated fights', () => {
  const context = teammateContext({ player: jinx, tracked: { sheet, combat }, own, enemies: [garen], staticData: data, candidates: [] });
  assert.equal(context.role, 'marksman');
  assert.equal(context.me.ad, 220);
  assert.equal(context.me.bonusAd, 120);
  assert.equal(context.me.hp, 2300);
  assert.equal(context.outgoing[0].armor, 220);
  // Marksmen deal most of it with attacks.
  assert.ok(context.outgoing[0].attack.physical > context.outgoing[0].ability.physical);
  assert.equal(context.incoming[0].pen.physical.percent, 0.4);
  // 8000 of the 20,000 Garen took is this teammate's.
  assert.equal(context.sustain[0].presence, 1);
  assert.equal(teammateContext({ player: jinx, tracked: { sheet: null, combat }, own, enemies: [], staticData: data, candidates: [] }), null);
});

test('every teammate gets one item, or the reason there is none', () => {
  const soraka = { championId: 16, alias: 'Soraka', name: 'Soraka', tracked: 'Soraka', level: 11, items: [{ id: 12 }] };
  const tracked = { teammates: [{ name: 'Jinx', sheet, combat }, { name: 'Soraka', sheet: { ...sheet, bonusAd: 0, ap: 150 }, combat }] };
  const advise = (allies, squad) => teammateAdvice({ allies, tracked, own, enemies: [garen], squad, data, mode: 'aram' });
  const [marksman, healer] = advise([jinx, soraka], (player) => site(...(player.name === 'Jinx' ? [11, 10] : [12, 10])));
  assert.equal(marksman.pick.id, 11);
  assert.equal(marksman.pick.side, 'offense');
  assert.match(marksman.pick.reasons[0], /among those they hit, and 100% of their damage/);
  // A healer's work is not tracked for others, so the most built item is named.
  assert.deepEqual([healer.role, healer.pick.id, healer.pick.side, healer.pick.gain], ['enchanter', 10, 'site', null]);
  // One who already heals is not sent to the damage item most others build.
  assert.equal(advise([soraka], () => site(10, 12, 13))[0].pick.id, 13);
  assert.equal(advise([{ ...soraka, items: [] }], () => site(10, 12, 13))[0].pick.id, 10);
  assert.equal(advise([jinx], () => null)[0].note, 'Loading builds');
  assert.equal(advise([{ ...jinx, tracked: 'Nobody' }], () => site(10))[0].note, 'Not seen fighting yet');
  const slots = [10, 10, 10, 10, 10, 20].map((id) => ({ id }));
  assert.equal(advise([{ ...jinx, items: slots }], () => site(11))[0].note, 'Full build');
});

test('sentences turn from the player to a teammate', () => {
  assert.equal(aboutThem('72% of the damage thrown at you is magic, but your 80 Armor stays with those you hit.'),
    '72% of the damage thrown at them is magic, but their 80 Armor stays with those they hit.');
  assert.equal(aboutThem('Stasis skips the burst that kills you.'), 'Stasis skips the burst that kills them.');
});

test('offensive stats are only read when asked for', () => {
  const id = 0x40000001;
  const float = (value) => { const bytes = Buffer.alloc(4); bytes.writeFloatLE(value); return bytes[0] >= 0xfe ? Buffer.concat([Buffer.from([0xfe]), bytes]) : bytes; };
  // Bank 2 with total armor (3), base Attack Damage (7) and Ability Power (12).
  const payload = Buffer.concat([float(120), float(95), float(300)]);
  const head = Buffer.alloc(9);
  head[0] = 1 << 2;
  head.writeUInt32LE(id, 1);
  head.writeUInt32LE((1 << 3) | (1 << 7) | (1 << 12), 5);
  const vector = Buffer.concat([head, Buffer.from([payload.length]), payload]);
  assert.deepEqual(readChampionReplication(vector, () => true), [{ id, armor: 120 }]);
  assert.deepEqual(readChampionReplication(vector, () => true, { sheets: true }), [{ id, sheet: { armor: 120, baseAd: 95, ap: 300 }, armor: 120 }]);
});

test('a changed pick is noticed, a new game is not a change', () => {
  const last = { champion: 1, id: 10, owned: [] };
  assert.equal(pickChange(null, last), null);
  assert.equal(pickChange(last, { ...last, owned: [5] }), null);
  assert.equal(pickChange(last, { champion: 2, id: 11, owned: [] }), null);
  assert.equal(pickChange(last, { champion: 1, id: 11, owned: [] }).bought, false);
  assert.equal(pickChange(last, { champion: 1, id: 11, owned: [10] }).bought, true);
});

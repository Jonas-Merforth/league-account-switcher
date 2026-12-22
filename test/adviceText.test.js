import test from 'node:test';
import assert from 'node:assert/strict';
import { antiHealMessage, antiShieldMessage, cardMessage, defenseMessage, openAdvice, shortAdvice, shortAdviceList } from '../src/renderer/adviceText.js';

const healers = [{ name: 'Swain', share: 0.47 }, { name: 'Vladimir', share: 0.4 }];
const antiHeal = { healers, owners: [], recommended: true, combat: true, own: { stopped: 1234, share: 0.09, worthIt: true, rare: false },
  pick: { part: 3916, name: 'Oblivion Orb', gold: 800, finish: 3165, finishName: 'Morellonomicon', fit: 'good' } };
const antiShield = { triggered: true, recommended: true, teamTriggered: true, teamShare: 0.2, teamAbsorbed: 6000,
  shielders: [{ name: 'Lulu', share: 0.3 }], owners: [], forTeammate: true, forTeammateReason: 'melee', cutRate: 0.35 };
const offense = { kind: 'percent-pen', tone: 'warn', title: 'Void Staff first', text: 'Best damage per gold.', buy: { id: 3135, name: 'Void Staff', gold: 2300, gain: 0.24 } };
const armor = { kind: 'armor', tone: 'warn', title: 'Armor first', text: 'Best item: Thornmail, you last 14% longer for 2,450g. Per 1,000 gold: Armor +9%, Health +6%, Magic Resist +4%.',
  buy: { id: 3075, name: 'Thornmail', gold: 2450, gain: 0.14 } };
const titles = (items) => items.map((item) => item.title);

test('the cheap anti-heal part comes before a full item, and the item says so', () => {
  const state = { busy: true, build: { role: 'mage' }, healing: { antiHeal }, penetration: { advice: offense } };
  assert.deepEqual(titles(openAdvice(state)), ['Buy Oblivion Orb (800g) · anti-heal', 'Then Void Staff']);
  const finish = { ...offense, title: 'Finish Void Staff' };
  assert.deepEqual(titles(openAdvice({ ...state, penetration: { advice: finish } })), ['Buy Oblivion Orb (800g) · anti-heal', 'Then finish Void Staff']);
  // An item that is nearly paid for is not held up by the part.
  const nearly = { ...finish, buy: { ...offense.buy, gold: 300 } };
  assert.deepEqual(titles(openAdvice({ ...state, penetration: { advice: nearly } })), ['Finish Void Staff', 'Buy Oblivion Orb (800g) · anti-heal']);
  assert.deepEqual(openAdvice({ ...state, penetration: { advice: finish } }, { compact: true }).map((item) => shortAdvice(item).title), ['Oblivion Orb', 'Then finish Void Staff']);
  const swap = { ...offense, kind: 'full-build', tone: 'info', title: 'Full build · swap Rabadon’s for Void Staff' };
  assert.deepEqual(shortAdvice(openAdvice({ ...state, healing: {}, penetration: { advice: swap } })[0], { live: true, unspent: 0 }),
    { title: 'Void Staff', text: '+24% damage · sell Rabadon’s' });
  // Without a second item nothing changes.
  assert.deepEqual(titles(openAdvice({ ...state, healing: {} })), ['Void Staff first']);
});

test('tanks read their resistance on top, bruisers only in Compact and on the card', () => {
  const state = (role, advice = armor) => ({ busy: true, build: { role }, defense: { role, advice }, penetration: { advice: offense } });
  assert.deepEqual(titles(openAdvice(state('tank'))), ['Armor first', 'Void Staff first']);
  assert.deepEqual(titles(openAdvice(state('bruiser'))), ['Void Staff first']);
  assert.deepEqual(titles(openAdvice(state('bruiser'), { compact: true })), ['Void Staff first', 'Armor first']);
  // The first minutes go by the enemy team, and say so.
  const early = { kind: 'early', tone: 'info', title: 'Early read · mostly magic damage', text: '62% magic, going by the enemy team. Best item for now: Thornmail, you last 14% longer for 2,450g.', buy: armor.buy };
  const [read] = openAdvice({ busy: true, build: { role: 'tank' }, defense: { role: 'tank', advice: early } });
  assert.equal(shortAdvice(read, { live: true, unspent: 0 }).text, 'Last 14% longer · early read · 2,450g to go');
  // A full build has nothing left to buy, so it stays on the card.
  const full = { kind: 'full-build', tone: 'ok', title: 'Full build', text: 'If you swap an item, Armor and Health help you most. Per 1,000 gold: Armor +9%.' };
  assert.deepEqual(openAdvice(state('tank', full)).map((item) => item.kind), ['offense']);
  assert.equal(defenseMessage(full, false).text, 'With a swap, Armor and Health would have helped you most. Per 1,000 gold at the end: Armor +9%.');
});

test('advice only a teammate can follow stays visible and comes last', () => {
  const items = openAdvice({ busy: true, build: { role: 'mage' }, healing: { antiHeal, antiShield } });
  assert.deepEqual(items.map((item) => [item.kind, item.tone]), [['antiHeal', 'warn'], ['antiShield', 'info']]);
  assert.equal(items[1].title, 'Anti-shield recommended for melee AD ally');
  // Settled advice stays on its card.
  assert.deepEqual(openAdvice({ busy: true, healing: { antiHeal: { ...antiHeal, recommended: false, owners: [{ name: 'Brand', item: 'Morellonomicon' }] } } }), []);
});

test('anti-heal says who should buy it when yours would do little', () => {
  const vest = { part: 3076, name: 'Bramble Vest', gold: 800, finish: 3075, finishName: 'Thornmail', fit: 'poor', reason: 'rarely-attacked' };
  const tank = antiHealMessage({ ...antiHeal, pick: vest }, true);
  assert.equal(tank.title, 'Anti-heal needed · better on a damage dealer');
  assert.match(tank.text, /They rarely attack you, so Bramble Vest would stop little\.$/);
  // The player already owns Thornmail, so only somebody else can add more.
  const own = antiHealMessage({ ...antiHeal, thornsOnly: true, ownReflectOnly: true, owners: [{ name: 'Nautilus', item: 'Thornmail', you: true }] }, true);
  assert.equal(own.teammate, true);
  assert.match(own.text, /Your Thornmail only wounds enemies who basic-attack you\.$/);
  const full = antiHealMessage({ ...antiHeal, full: true }, true);
  assert.equal(full.title, 'Full build · anti-heal needs a swap');
  assert.equal(full.tone, 'info');
});

test('shield advice says whose damage the shields absorbed', () => {
  assert.match(antiShieldMessage(antiShield, true).text, /^Enemy shields absorb 20% of the damage aimed at them \(6,000\): Lulu 30%\./);
  assert.match(antiShieldMessage({ ...antiShield, teamTriggered: false }, false).text,
    /^Shields absorbed much of the damage aimed at these champions: Lulu 30%\. Enemy team total 6,000\./);
});

test('finished games word the tank advice as a look back', () => {
  const message = defenseMessage(armor, false);
  assert.equal(message.title, 'Final build · Armor first');
  assert.match(message.text, /^Best item: Thornmail, you would have lasted 14% longer/);
  assert.equal(defenseMessage(null, true), null);
});

test('the Compact view shows the item, what it does and the gold still missing', () => {
  const state = { busy: true, build: { role: 'mage' }, healing: { antiHeal, antiShield }, penetration: { advice: offense } };
  const short = (unspent) => openAdvice(state, { compact: true }).map((item) => shortAdvice(item, { live: true, unspent }));
  assert.deepEqual(short(900), [
    { title: 'Oblivion Orb', text: 'Anti-heal against Swain and Vladimir · buy now' },
    { title: 'Then Void Staff', text: '+24% damage · 1,400g to go' },
    { title: 'Ask an AD ally for Serpent’s Fang', text: 'Cuts the shields of Lulu' }]);
  assert.equal(short(null)[1].text, '+24% damage · 2,300g');
  // Both lines come out of one purse: 900 gold buy the Orb and leave 100 for Void Staff.
  assert.deepEqual(shortAdviceList(openAdvice(state, { compact: true }), { live: true, unspent: 900 }).map((line) => line.text),
    ['Anti-heal against Swain and Vladimir · buy now', '+24% damage · 2,200g to go', 'Cuts the shields of Lulu']);
  assert.equal(shortAdviceList(openAdvice(state, { compact: true }), { live: true, unspent: 300 })[1].text, '+24% damage · 2,800g to go');
  const [tank] = openAdvice({ busy: true, build: { role: 'tank' }, defense: { role: 'tank', advice: armor } }, { compact: true });
  assert.deepEqual(shortAdvice(tank, { live: true, unspent: 2450 }), { title: 'Thornmail', text: 'Last 14% longer · Armor · buy now' });
  const [past] = openAdvice({ busy: false, build: { role: 'tank' }, defense: { role: 'tank', advice: armor } }, { compact: true });
  assert.deepEqual(shortAdvice(past), { title: 'Thornmail', text: 'You would have lasted 14% longer · Armor · 2,450g' });
});

test('a card agrees with the strip on top, and says “next” where the strip says “then”', () => {
  const state = { busy: true, build: { role: 'mage' }, healing: { antiHeal }, penetration: { advice: offense } };
  const title = (view, kind, message) => cardMessage(view, kind, message).title;
  assert.equal(title(state, 'offense', { title: 'Void Staff first' }), 'Void Staff next');
  assert.equal(title({ ...state, healing: {} }, 'offense', { title: 'Void Staff first' }), 'Void Staff first');
  assert.equal(title({ ...state, penetration: { advice: { ...offense, title: 'Finish Void Staff first' } } }, 'offense', { title: 'x' }), 'Finish Void Staff next');
  assert.equal(title({ ...state, penetration: { advice: { ...offense, title: 'Mortal Reminder first · cuts healing' } } }, 'offense', { title: 'x' }), 'Mortal Reminder next · cuts healing');
  const tank = { busy: true, build: { role: 'tank' }, healing: { antiHeal }, defense: { role: 'tank', advice: armor } };
  assert.equal(title(tank, 'defense', { title: 'Armor first' }), 'Armor next');
  assert.equal(cardMessage(state, 'defense', null), null);
});

test('the second line knows what the first one costs and what it already pays for', () => {
  const calling = { ...antiHeal, pick: { part: 3123, name: 'Executioner’s Calling', gold: 800, finish: 3033, finishName: 'Mortal Reminder', fit: 'good' } };
  const mortal = { ...offense, title: 'Mortal Reminder first · cuts healing', buy: { id: 3033, name: 'Mortal Reminder', gold: 2650, gain: 0.3, after: { id: 3123, gold: 1850 } } };
  const lines = (advice, unspent) => shortAdviceList(openAdvice({ busy: true, build: { role: 'marksman' }, healing: { antiHeal: calling }, penetration: { advice } }, { compact: true }),
    { live: true, unspent }).map((line) => line.text.split(' · ').at(-1));
  assert.deepEqual(lines(mortal, 1000), ['buy now', '1,650g to go']);
  // Infinity Edge does not contain it, so those 800 gold are gone.
  assert.deepEqual(lines({ ...offense, title: 'Infinity Edge first', buy: { id: 3031, name: 'Infinity Edge', gold: 1325, gain: 0.2, after: { id: 3123, gold: 1325 } } }, 1914), ['buy now', '250g to go']);
  // Not enough for the first one yet, so the second one waits for the rest of it too.
  assert.deepEqual(lines({ ...offense, title: 'Infinity Edge first', buy: { id: 3031, name: 'Infinity Edge', gold: 900, gain: 0.2 } }, 700), ['100g to go', '1,000g to go']);
  // The price after another item only counts when that item is the line before.
  const alone = openAdvice({ busy: true, build: { role: 'marksman' }, penetration: { advice: mortal } }, { compact: true });
  assert.match(shortAdviceList(alone, { live: true, unspent: 1000 })[0].text, /1,650g to go$/);
  // Only one of these fits a build, so nobody is sent toward both.
  const [heal] = openAdvice({ busy: true, build: { role: 'marksman' }, healing: { antiHeal: calling }, penetration: { advice: { ...offense, title: 'Serylda’s first', buy: { id: 6694, name: 'Serylda’s', gold: 3000, gain: 0.2 } } } });
  assert.doesNotMatch(heal.text, /Mortal Reminder/);
});

test('the short lines give the reason and look back after the game', () => {
  const resist = { ...armor, kind: 'mr', title: 'Magic Resist first', buy: { id: 3065, name: 'Spirit Visage', gold: 2700, gain: 0.43 },
    text: 'Best item: Spirit Visage, you last 43% longer for 2,700g. Most damage is physical, but your 131 Armor already blocks 57% of it. Per 1,000 gold: Magic Resist +18%, Armor +13%, Health +3%.' };
  const short = (state) => openAdvice(state, { compact: true }).map((item) => shortAdvice(item, { live: state.busy }));
  const stats = { armor: 131, mr: 60, maxHealth: 4000 };
  assert.equal(short({ busy: true, build: { role: 'tank' }, defense: { role: 'tank', stats, advice: resist } })[0].text, 'Last 43% longer · Magic Resist, Armor already blocks 57% · 2,700g');
  // Without the sentence in the advice, the hits decide. The tile next to the line shows the same ones.
  const plain = { ...resist, text: 'Best item: Spirit Visage, you last 43% longer for 2,700g.' };
  const hit = (physical, magic) => ({ attackers: [{ kind: 'champion', types: { physical, magic, true: 0 } }, { kind: 'other', types: { physical: 9000, magic: 0, true: 0 } }] });
  const line = (incoming) => short({ busy: true, build: { role: 'tank' }, incoming, defense: { role: 'tank', stats, advice: plain } })[0].text;
  assert.equal(line(hit(600, 400)), 'Last 43% longer · Magic Resist, Armor already blocks 57% · 2,700g');
  assert.equal(line(hit(400, 600)), 'Last 43% longer · Magic Resist · 2,700g');
  const over = short({ busy: false, build: { role: 'mage' }, healing: { antiShield }, penetration: { advice: offense }, defense: { role: 'tank', stats, advice: resist } });
  assert.ok(over.some((line) => line.text === 'You would have lasted 43% longer · Magic Resist, Armor already blocked 57% · 2,700g'));
  assert.ok(over.some((line) => line.text === 'Would have added +24% damage · 2,300g'));
  assert.ok(over.some((line) => line.title === 'Serpent’s Fang on an AD ally' && line.text === 'Would have cut the shields of Lulu'));
});

test('a price that counts the line above says “then”, also when the big item is cheaper', () => {
  const calling = { ...antiHeal, pick: { part: 3123, name: 'Executioner’s Calling', gold: 800, finish: 3033, finishName: 'Mortal Reminder', fit: 'good' } };
  // Only 725 gold are left for Infinity Edge, so neither card puts the other one second.
  const edge = { ...offense, title: 'Finish Infinity Edge', buy: { id: 3031, name: 'Infinity Edge', gold: 725, gain: 0.18, after: { id: 3123, gold: 725 } } };
  const state = { busy: true, build: { role: 'marksman' }, healing: { antiHeal: calling }, penetration: { advice: edge } };
  const lines = (unspent) => shortAdviceList(openAdvice(state, { compact: true }), { live: true, unspent });
  const [first, second] = lines(690);
  assert.deepEqual([first.title, second.title].map((title) => title.startsWith('Then ')), [false, true]);
  assert.match(second.text, /850g to go$/);
  // Without the gold in your purse there is only the plain price, which needs no order.
  assert.ok(lines(null).every((line) => !line.title.startsWith('Then ')));
  // A teammate's item costs you nothing.
  const other = shortAdviceList(openAdvice({ ...state, penetration: null, healing: { antiHeal: calling, antiShield } }, { compact: true }), { live: true, unspent: 100 });
  assert.equal(other[1].title, 'Ask an AD ally for Serpent’s Fang');
});

test('titles stay readable with two items in them, and after the game', () => {
  const both = { ...offense, title: 'Finish Rabadon’s, then Void Staff' };
  const state = { busy: true, build: { role: 'mage' }, healing: { antiHeal }, penetration: { advice: both } };
  assert.equal(cardMessage(state, 'offense', { title: 'x' }).title, 'Finish Rabadon’s, then Void Staff');
  const [line] = openAdvice({ busy: false, build: { role: 'marksman' }, penetration: { advice: { ...offense, title: 'Finish Mortal Reminder', buy: { id: 3033, name: 'Mortal Reminder', gold: 1200, gain: 0.08 } } } }, { compact: true });
  assert.deepEqual(shortAdvice(line, { live: false }), { title: 'Mortal Reminder', text: 'Would have added +8% damage · 1,200g' });
});

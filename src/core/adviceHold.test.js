import test from 'node:test';
import assert from 'node:assert/strict';
import { AdviceHold } from './adviceHold.js';

const advice = (title, text = title) => ({ kind: 'percent-pen', title, text });

test('a different headline has to hold for 30 seconds, a purchase shows it right away', () => {
  const hold = new AdviceHold();
  assert.equal(hold.settle(100, null, 'a'), null);
  // First advice waits as well.
  assert.equal(hold.settle(101, advice('Void Staff first'), 'a'), null);
  assert.equal(hold.settle(131, advice('Void Staff first'), 'a').title, 'Void Staff first');
  // The same headline keeps its numbers fresh.
  assert.equal(hold.settle(132, advice('Void Staff first', '+34%'), 'a').text, '+34%');
  // A short swing in a fight never reaches the screen.
  assert.equal(hold.settle(140, advice('Rabadon’s first'), 'a').title, 'Void Staff first');
  assert.equal(hold.settle(150, advice('Void Staff first'), 'a').title, 'Void Staff first');
  assert.equal(hold.settle(160, advice('Rabadon’s first'), 'a').title, 'Void Staff first');
  assert.equal(hold.settle(189, advice('Rabadon’s first'), 'a').title, 'Void Staff first');
  assert.equal(hold.settle(190, advice('Rabadon’s first'), 'a').title, 'Rabadon’s first');
  // Buying something changes the advice at once.
  assert.equal(hold.settle(200, advice('Your penetration'), 'a,b').title, 'Your penetration');
});

test('a new game or an unknown time never shows an old headline', () => {
  const hold = new AdviceHold();
  hold.settle(900, advice('LDR first'), 'a');
  assert.equal(hold.settle(60, null, ''), null);
  assert.equal(hold.settle(null, advice('Infinity Edge first'), 'a').title, 'Infinity Edge first');
});

test('numbers in a line that stays move only from two points on', () => {
  const hold = new AdviceHold();
  const line = (gain, other = 0.2) => ({ kind: 'percent-pen', title: 'Void Staff first', text: `+${Math.round(gain * 100)}%`, figures: [gain, other] });
  assert.equal(hold.settle(10, line(0.30), 'a').text, '+30%');
  assert.equal(hold.settle(11, line(0.315), 'a').text, '+30%');
  assert.equal(hold.settle(12, line(0.32), 'a').text, '+32%');
  // The other item's number counts as well, and a purchase refreshes at once.
  assert.equal(hold.settle(13, line(0.33, 0.25), 'a').text, '+33%');
  assert.equal(hold.settle(14, line(0.34, 0.25), 'b').text, '+34%');
});

test('totals and the close-call mark follow the numbers and never the headline', () => {
  const hold = new AdviceHold();
  const line = (gain, close) => ({ kind: 'percent-pen', title: 'Void Staff first', text: `+${Math.round(gain * 100)}%${close ? ' · close call' : ''}`,
    detail: `In total +${Math.round(gain * 100)}% for 3,000g`, ...(close && { closeCall: true }), figures: [gain, 0.3] });
  hold.settle(10, line(0.30, true), 'a');
  // Within two points everything stays as it was, so text, detail and mark always fit together.
  const same = hold.settle(11, line(0.31, false), 'a');
  assert.deepEqual([same.title, same.text, same.detail, same.closeCall], ['Void Staff first', '+30% · close call', 'In total +30% for 3,000g', true]);
  // A clearer lead updates all of them at once, without waiting 30 seconds.
  const clear = hold.settle(12, line(0.34, false), 'a');
  assert.deepEqual([clear.title, clear.text, clear.detail, clear.closeCall], ['Void Staff first', '+34%', 'In total +34% for 3,000g', undefined]);
});

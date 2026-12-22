import test from 'node:test';
import assert from 'node:assert/strict';
import { columnCount, columnsFor, splitOrder } from '../src/renderer/cardLayout.js';
import { CARD_IDS, DEFAULT_COLUMNS } from '../src/renderer/damagePanel.js';

const defaults = { 1: [['a', 'b', 'c', 'd', 'e']], 2: [['a', 'c', 'e'], ['b', 'd']], 3: [['a', 'd'], ['b', 'e'], ['c']] };

test('the column count follows the window: one by default, four on a wide second screen', () => {
  // Content widths of the default window, a portrait and a landscape monitor.
  assert.equal(columnCount(468), 1);
  assert.equal(columnCount(1038), 2);
  assert.equal(columnCount(1500), 3);
  assert.equal(columnCount(2518), 4);
  assert.equal(columnCount(5000), 4);
  assert.equal(columnCount(0), 1);
});

test('every default arrangement holds each card exactly once', () => {
  for (const [count, columns] of Object.entries(DEFAULT_COLUMNS)) {
    assert.equal(columns.length, Number(count));
    assert.deepEqual(columns.flat().sort(), [...CARD_IDS].sort());
    assert.ok(columns.every((column) => column.length));
  }
});

test('each column count keeps its own arrangement', () => {
  const saved = { 2: [['e', 'd'], ['c', 'b', 'a']] };
  assert.deepEqual(columnsFor(2, { defaults, saved }), [['e', 'd'], ['c', 'b', 'a']]);
  assert.deepEqual(columnsFor(3, { defaults, saved }), defaults[3]);
  assert.deepEqual(columnsFor(1, { defaults, saved }), defaults[1]);
});

test('a saved arrangement gains new cards, drops unknown ones and never doubles one', () => {
  const saved = { 2: [['a', 'gone', 'e'], ['a', 'd']] };
  // c follows a by default. b is first in the second column by default.
  assert.deepEqual(columnsFor(2, { defaults, saved }), [['a', 'c', 'e'], ['b', 'd']]);
  // Damaged storage falls back to the default.
  for (const broken of [{ 2: 'x' }, { 2: [[], []] }, { 2: [['a']] }, { 2: [null, 5] }, null]) {
    assert.deepEqual(columnsFor(2, { defaults, saved: broken }), defaults[2]);
  }
});

test('an order dragged together in the small window still leads the wide one', () => {
  const order = ['e', 'd', 'c', 'b', 'a'];
  assert.deepEqual(columnsFor(1, { defaults, order }), [order]);
  const columns = columnsFor(2, { defaults, order });
  assert.deepEqual(columns.flat(), order);
  assert.equal(columns[0][0], 'e');
  // The default order says nothing about what the player wants.
  assert.deepEqual(columnsFor(2, { defaults, order: defaults[1][0] }), defaults[2]);
});

test('splitting an order balances the columns by weight', () => {
  assert.deepEqual(splitOrder(['a', 'b', 'c', 'd'], 2, { a: 10, b: 2, c: 4, d: 4 }), [['a'], ['b', 'c', 'd']]);
  assert.deepEqual(splitOrder(['a', 'b'], 4).filter((column) => column.length).flat(), ['a', 'b']);
});

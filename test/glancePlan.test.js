import test from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_HEIGHTS, boardOrder, planGlance } from '../src/renderer/glancePlan.js';

const plan = (width, height, role = 'marksman', more = {}) => planGlance({ width, height, boards: boardOrder(role), ...more });
const shown = (result) => result.columns.flat();

test('a thin, tall window shows the whole game in one column', () => {
  const thin = plan(452, 1675);
  assert.equal(thin.columns.length, 1);
  assert.deepEqual(thin.columns[0].slice(0, 3), ['next', 'tiles', 'enemies']);
  for (const id of ['team', 'fight', 'gold', 'sources', 'ranks']) assert.ok(shown(thin).includes(id), id);
  assert.ok(thin.font >= 12.2);
});

test('fullscreen shows more boards and bigger text than the thin window', () => {
  const thin = plan(452, 1675);
  for (const [width, height, columns] of [[1048, 1685, 2], [2528, 1206, 3]]) {
    const full = plan(width, height);
    assert.equal(full.columns.length, columns);
    assert.ok(shown(full).length > shown(thin).length);
    assert.ok(full.font > thin.font * 1.2, `${full.font} against ${thin.font}`);
    // Everything there is to show fits.
    assert.equal(shown(full).length, boardOrder('marksman').length + 2);
  }
  assert.equal(plan(2528, 1206).roomy, true);
});

test('a small window keeps the most important board of the class', () => {
  assert.deepEqual(shown(plan(452, 515)), ['next', 'tiles', 'enemies']);
  assert.deepEqual(shown(plan(452, 515, 'enchanter')), ['next', 'tiles', 'team']);
  // Too small for anything: readable text that scrolls instead of tiny text.
  const tiny = plan(388, 200);
  assert.equal(tiny.scroll, true);
  assert.ok(tiny.font >= 12);
});

test('every board appears once, and all of them fit into the height', () => {
  for (const role of ['tank', 'bruiser', 'enchanter', 'mage']) for (const objectives of [false, true]) {
    for (const [width, height] of [[452, 515], [452, 1675], [668, 835], [768, 435], [1048, 1685], [1248, 555], [1888, 875], [2528, 1206], [3408, 1276]]) {
      const result = plan(width, height, role, { objectives });
      const ids = shown(result);
      assert.equal(new Set(ids).size, ids.length);
      const next = result.steps * 4.35 + (result.steps - 1) * 0.5 + (objectives ? 3.1 : 0);
      const tiles = result.columns.length > 1 ? BOARD_HEIGHTS.tilesStacked : BOARD_HEIGHTS.tiles;
      for (const column of result.columns) {
        const em = column.reduce((sum, id) => sum + (id === 'next' ? next : id === 'tiles' ? tiles : BOARD_HEIGHTS[id]), 0) + 0.65 * (column.length - 1);
        // With one board left it may be up to 5% too tall. That board has room to give.
        assert.ok(result.scroll || em * result.font * (ids.length > 3 ? 1 : 0.95) <= height + 2, `${role} ${width}x${height}: ${em * result.font}`);
      }
      // What is left out is always the least important.
      const boards = ids.filter((id) => !['next', 'tiles'].includes(id));
      assert.deepEqual([...boards].sort(), boardOrder(role).slice(0, boards.length).sort());
    }
  }
});

test('what does not fit the first screen comes below it, and nothing is lost', () => {
  for (const role of ['tank', 'bruiser', 'enchanter', 'mage']) {
    for (const [width, height] of [[372, 300], [452, 515], [452, 1195], [452, 1675], [1048, 1685], [1232, 530], [1888, 875], [2528, 1206]]) {
      const result = plan(width, height, role);
      const all = [...shown(result), ...result.rest.flat()].filter((id) => !['next', 'tiles'].includes(id));
      assert.deepEqual([...all].sort(), [...boardOrder(role)].sort(), `${role} ${width}x${height}`);
      if (result.rest.length) assert.equal(result.rest.length, result.columns.length);
      else assert.equal(result.peek, 0);
    }
  }
  // The next board looks in at the bottom, so it is clear that there is more.
  assert.ok(plan(452, 1195).peek > 2);
  assert.deepEqual(plan(2528, 1206).rest, []);
});

test('nothing to measure means no plan', () => {
  assert.equal(planGlance({ width: 0, height: 500, boards: ['enemies'] }), null);
  assert.deepEqual(shown(planGlance({ width: 500, height: 600, boards: [] })), ['next', 'tiles']);
});

test('the default window keeps two lines of advice, and four numbers in a row stay readable', () => {
  // 452x515 is what the default window leaves. The Rift also has the objectives line.
  assert.ok(plan(452, 515, 'marksman', { objectives: true }).steps >= 2);
  assert.ok(plan(452, 480).steps >= 2);
  // The smallest window scrolls, so nothing has to be left out.
  assert.equal(plan(372, 300).steps, 3);
  // In one column the text only grows with the width.
  for (let height = 515; height <= 1700; height += 20) {
    const { columns, font } = plan(452, height);
    assert.ok(columns.length > 1 || font <= 13.25, `${height}: ${font}`);
  }
});

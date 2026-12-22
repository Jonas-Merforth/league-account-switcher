import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadWindowBounds, normalizeBounds, saveWindowBounds, visibleOn, WINDOW_BOUNDS_FILE } from '../src/core/windowBounds.js';

const main = { x: 0, y: 0, width: 2560, height: 1392 };
const portrait = { x: 2560, y: -362, width: 1080, height: 1872 };

test('the window returns to the second screen, and to the first when that screen is gone', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'las-bounds-'));
  try {
    assert.equal(loadWindowBounds(directory, [main]), null);
    const bounds = { x: 2580.4, y: -300, width: 1040, height: 1700, maximized: false };
    assert.equal(saveWindowBounds(directory, bounds), true);
    assert.deepEqual(loadWindowBounds(directory, [main, portrait]), { ...bounds, x: 2580 });
    assert.equal(loadWindowBounds(directory, [main]), null);
    fs.writeFileSync(path.join(directory, WINDOW_BOUNDS_FILE), '{broken');
    assert.equal(loadWindowBounds(directory, [main, portrait]), null);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('sizes stay usable and nonsense is ignored', () => {
  assert.deepEqual(normalizeBounds({ x: 1, y: 2, width: 10, height: 10 }, { minWidth: 420, minHeight: 520 }),
    { x: 1, y: 2, width: 420, height: 520, maximized: false });
  assert.equal(normalizeBounds({ x: 1, y: 2, width: NaN, height: 10 }), null);
  assert.equal(normalizeBounds(null), null);
  assert.equal(saveWindowBounds(os.tmpdir(), null), false);
  // Enough of the title bar has to be reachable.
  assert.equal(visibleOn({ x: 2500, y: 100, width: 500, height: 680 }, [main]), false);
  assert.equal(visibleOn({ x: 2460, y: 100, width: 500, height: 680 }, [main]), true);
  assert.equal(visibleOn({ x: 100, y: 1380, width: 500, height: 680 }, [main]), false);
});

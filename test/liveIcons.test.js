import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LiveIcons } from '../src/core/liveIcons.js';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20, 1)]);
const champions = [{ id: 22, name: 'Ashe', squarePortraitPath: '/lol-game-data/assets/v1/champion-icons/22.png' },
  { id: -1, name: 'None', squarePortraitPath: '/lol-game-data/assets/v1/champion-icons/-1.png' }];
const items = [{ id: 3135, name: 'Void Staff', iconPath: '/lol-game-data/assets/ASSETS/Items/Icons2D/3135.png' },
  { id: 9, name: 'Bad', iconPath: '/lol-game-data/assets/../../secret.png' }];

test('icons come from the client once and from disk after that', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'las-icons-'));
  try {
    const read = [];
    const open = new LiveIcons({ directory, readChampions: async () => champions, readItems: async () => items,
      readAsset: async (endpoint) => { read.push(endpoint); return png; } });
    const request = { champions: ['Ashe', 'Nobody', 'None', 5], items: [3135, 9, -4, 'x'] };
    const first = await open.lookup(request);
    assert.deepEqual(Object.keys(first.champions), ['Ashe']);
    assert.deepEqual(Object.keys(first.items), ['3135']);
    assert.match(first.champions.Ashe, /^data:image\/png;base64,/);
    await open.lookup(request);
    assert.equal(read.length, 2);

    // League is closed now. Saved games still get their portraits.
    const fail = async () => { throw new Error('closed'); };
    const closed = new LiveIcons({ directory, readChampions: fail, readItems: fail, readAsset: fail });
    assert.deepEqual(await closed.lookup(request), first);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a champion listed twice keeps its current portrait, and items use their own full ID', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'las-icons-'));
  try {
    const read = [];
    const icon = (id) => `/lol-game-data/assets/v1/champion-icons/${id}.png`;
    const item = (id) => ({ id, name: `Item ${id}`, iconPath: `/lol-game-data/assets/ASSETS/Items/Icons2D/${id}.png` });
    const champion = (id, name) => ({ id, name, squarePortraitPath: icon(id) });
    // League lists 88 champions again with old art. The order must not matter.
    const setup = { directory, readChampions: async () => [champion(1, 'Annie'), champion(60001, 'Annie'), champion(3022, 'Ashe'), champion(22, 'Ashe')],
      readItems: async () => [item(3172), item(223172)], readAsset: async (endpoint) => { read.push(endpoint.split('/').pop()); return png; } };
    const icons = new LiveIcons(setup);
    // 223172 is Zephyr and 3172 is a pair of boots, so the ID is never shortened.
    const found = await icons.lookup({ champions: ['Annie', 'Ashe'], items: [223172] });
    assert.deepEqual(read.sort(), ['1.png', '22.png', '223172.png']);
    assert.deepEqual(Object.keys(found.items), ['223172']);
    // The list saved for when League is closed has the same order.
    const closed = async () => { throw new Error('closed'); };
    const later = new LiveIcons({ ...setup, readChampions: closed, readItems: closed, readAsset: closed });
    assert.deepEqual(Object.keys((await later.lookup({ champions: ['Annie', 'Ashe'] })).champions).sort(), ['Annie', 'Ashe']);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a champion that came with a patch gets a portrait while the app stays open', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'las-icons-'));
  try {
    let now = 0, reads = 0, list = champions;
    const icons = new LiveIcons({ directory, now: () => now, readItems: async () => items, readAsset: async () => png,
      readChampions: async () => { reads++; if (!list) throw new Error('closed'); return list; } });
    const names = async (...champions) => Object.keys((await icons.lookup({ champions })).champions);
    assert.deepEqual(await names('Ashe'), ['Ashe']);
    assert.deepEqual(await names('Ashe', 'Newcomer'), ['Ashe']);
    assert.equal(reads, 2);
    // An unknown name does not read the list again and again.
    assert.deepEqual(await names('Ashe', 'Newcomer'), ['Ashe']);
    assert.equal(reads, 2);
    now += 11 * 60_000; list = null;
    assert.deepEqual(await names('Ashe', 'Newcomer'), ['Ashe']);
    now += 11 * 60_000; list = [...champions, { id: 990, name: 'Newcomer', squarePortraitPath: '/lol-game-data/assets/v1/champion-icons/990.png' }];
    assert.deepEqual(await names('Ashe', 'Newcomer'), ['Ashe', 'Newcomer']);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('without the client or a saved copy there are no icons, and it is asked again later', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'las-icons-'));
  try {
    let now = 0, tries = 0, ready = false;
    const icons = new LiveIcons({ directory, now: () => now, readItems: async () => [],
      readChampions: async () => { tries++; if (!ready) throw new Error('closed'); return champions; }, readAsset: async () => Buffer.from('<html>') });
    assert.deepEqual(await icons.lookup({ champions: ['Ashe'] }), { champions: {}, items: {} });
    await icons.lookup({ champions: ['Ashe'] });
    assert.equal(tries, 1);
    now = 20_000; ready = true;
    // An answer that is not a picture is never shown.
    assert.deepEqual((await icons.lookup({ champions: ['Ashe'] })).champions, {});
    assert.equal(tries, 2);
    assert.deepEqual(await icons.lookup(null ?? undefined), { champions: {}, items: {} });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { OptimizerServer } from './server.js';
import { championList, itemTable } from './staticData.js';
import { summarizeLiveGame } from './liveState.js';

const staticData = {
  version: '16.24.1',
  itemIcons: 'https://ddragon.leagueoflegends.com/cdn/16.24.1/img/item/',
  champions: [{ id: 103, alias: 'Ahri', name: 'Ahri' }, { id: 62, alias: 'MonkeyKing', name: 'Wukong' }],
  items: {
    3118: { name: 'Malignance', cost: 2700, boots: false, finished: true },
    1052: { name: 'Amplifying Tome', cost: 400, boots: false, finished: false },
    3020: { name: "Sorcerer's Shoes", cost: 1100, boots: true, finished: false }
  }
};
const build = {
  source: 'lolalytics', sourceLabel: 'Lolalytics', mode: 'ranked', lane: 'middle', tier: 'emerald_plus',
  championId: 103, patch: '16.24', games: 1000, winRate: 52, fetchedAt: 5,
  slots: [[{ id: 3118, winRate: 53, pickRate: 60, games: 600 }, { id: 1052, winRate: 50, pickRate: 9, games: 90 }], [], [], [], []],
  boots: [{ id: 3020, winRate: 53, pickRate: 56, games: 560 }, { id: 3118, winRate: 1, pickRate: 1, games: 10 }],
  starting: [{ ids: [1052, 7777], winRate: 50, pickRate: 90, games: 900 }],
  items: [{ id: 3118, winRate: 53, pickRate: 60, games: 600, slot: 1 }, { id: 1052, winRate: 50, pickRate: 9, games: 90, slot: 1 },
    { id: 7777, winRate: 50, pickRate: 3, games: 40, slot: 2 }]
};

function request(url, { host, headers = {}, method = 'GET' } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request({ hostname: '127.0.0.1', port: target.port, path: target.pathname + target.search, method,
      headers: { Host: host || target.host, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(body); } catch { /* Page files are not JSON. */ }
        resolve({ status: res.statusCode, headers: res.headers, body, json });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function setup(t, { game, builds } = {}) {
  const pageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'optimizer-page-'));
  fs.writeFileSync(path.join(pageDirectory, 'index.html'), '<!doctype html><title>Item Optimizer</title>');
  fs.writeFileSync(path.join(pageDirectory, 'optimizer.js'), 'export {};');
  fs.writeFileSync(path.join(pageDirectory, 'optimizer.css'), 'body{}');
  fs.writeFileSync(path.join(pageDirectory, 'secret.txt'), 'not served');
  const asked = [];
  const server = new OptimizerServer({
    pageDirectory, port: 0,
    staticData: { get: async () => staticData },
    builds: { get: builds || (async (input) => { asked.push(input); return build; }) },
    readGame: game || (async () => { throw new Error('no game'); })
  });
  const url = await server.start();
  t.after(async () => {
    await server.stop();
    fs.rmSync(pageDirectory, { recursive: true, force: true });
  });
  return { server, url, asked };
}

test('the page is served on this computer only, with a strict content policy', async (t) => {
  const { server, url } = await setup(t);
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(server.server.address().address, '127.0.0.1');
  assert.equal(await server.start(), url);
  const page = await request(url);
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.match(page.headers['content-security-policy'], /default-src 'self'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal((await request(`${url}optimizer.js`)).status, 200);
  assert.equal((await request(`${url}optimizer.css`)).status, 200);
  assert.equal((await request(`${url}secret.txt`)).status, 404);
  assert.equal((await request(`${url}..%2Fsecret.txt`)).status, 404);
});

test('other sites and other host names are refused', async (t) => {
  const { url } = await setup(t);
  const port = new URL(url).port;
  assert.equal((await request(`${url}api/options`, { host: `evil.example:${port}` })).status, 403);
  assert.equal((await request(`${url}api/options`, { host: '127.0.0.1' })).status, 403);
  assert.equal((await request(`${url}api/options`, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await request(`${url}api/options`, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await request(`${url}api/options`, { host: `localhost:${port}` })).status, 200);
  assert.equal((await request(`${url}api/options`, { headers: { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
  assert.equal((await request(`${url}api/options`, { method: 'POST' })).status, 405);
});

test('options list champions, roles and rank brackets', async (t) => {
  const { url } = await setup(t);
  const { json } = await request(`${url}api/options`);
  assert.equal(json.version, '16.24.1');
  assert.equal(json.champions.length, 2);
  assert.deepEqual(json.lanes.map((lane) => lane.id), ['top', 'jungle', 'middle', 'bottom', 'support']);
  assert.equal(json.defaultTier, 'emerald_plus');
  assert.ok(json.tiers.some((tier) => tier.id === 'all'));
});

test('a build is named, priced and trimmed to finished items', async (t) => {
  const { url, asked } = await setup(t);
  const { status, json } = await request(`${url}api/build?champion=103&lane=middle&mode=ranked&tier=emerald_plus`);
  assert.equal(status, 200);
  assert.deepEqual(asked, [{ championId: 103, alias: 'Ahri', lane: 'middle', mode: 'ranked', tier: 'emerald_plus' }]);
  assert.deepEqual(json.champion, { id: 103, name: 'Ahri' });
  assert.equal(json.tierLabel, 'Emerald+');
  // The component is dropped; the item Riot's data does not know yet is kept.
  assert.deepEqual(json.candidates.map((item) => [item.id, item.name, item.cost]),
    [[3118, 'Malignance', 2700], [7777, 'Item 7777', null]]);
  assert.deepEqual(json.slots[0].map((item) => item.id), [3118]);
  assert.deepEqual(json.boots.map((item) => item.name), ["Sorcerer's Shoes"]);
  assert.deepEqual(json.starting[0].items.map((item) => item.name), ['Amplifying Tome', 'Item 7777']);
  assert.equal(json.items, undefined);
});

test('bad build requests and site failures are told apart', async (t) => {
  const { url } = await setup(t, { builds: async ({ lane }) => {
    throw new Error(lane === 'river' ? 'Unknown role.' : 'Build data is unavailable right now.');
  } });
  assert.equal((await request(`${url}api/build?champion=9999`)).status, 400);
  assert.equal((await request(`${url}api/build?champion=103&lane=river`)).status, 400);
  const down = await request(`${url}api/build?champion=103&lane=middle`);
  assert.equal(down.status, 502);
  assert.match(down.json.error, /unavailable/);
});

const liveGame = {
  activePlayer: { riotId: 'Me#TEST', currentGold: 812.6 },
  gameData: { gameMode: 'CLASSIC', gameTime: 754.3, mapNumber: 11 },
  allPlayers: [
    { riotId: 'Me#TEST', team: 'ORDER', championName: 'Wukong', rawChampionName: 'game_character_displayname_MonkeyKing',
      position: 'JUNGLE', level: 9, items: [{ itemID: 3118, displayName: 'Malignance', count: 1 }, { itemID: 0 }] },
    { riotId: 'Ally#TEST', team: 'ORDER', championName: 'Ahri', rawChampionName: 'game_character_displayname_Ahri',
      position: 'MIDDLE', level: 10, items: [] },
    { riotId: 'Enemy#TEST', team: 'CHAOS', championName: 'Someone New', rawChampionName: 'game_character_displayname_Newcomer',
      position: 'TOP', level: 11, isDead: true, items: [] }
  ]
};

test('the live game names your champion, role and items', async (t) => {
  let reads = 0;
  const { url } = await setup(t, { game: async () => { reads++; return liveGame; } });
  const { json } = await request(`${url}api/live`);
  assert.equal(json.inGame, true);
  assert.equal(json.gameTime, 754);
  assert.equal(json.mode, 'ranked');
  assert.deepEqual(json.me, { championId: 62, alias: 'MonkeyKing', name: 'Wukong', lane: 'jungle', level: 9, dead: false,
    items: [{ id: 3118, name: 'Malignance', count: 1 }], gold: 812 });
  assert.deepEqual(json.allies.map((player) => player.championId), [103]);
  assert.deepEqual(json.enemies, [{ championId: null, alias: null, name: 'Someone New', lane: 'top', level: 11, dead: true, items: [] }]);
  // Several open tabs share one read of the game.
  await request(`${url}api/live`);
  assert.equal(reads, 1);
});

test('no running game is an answer, not an error', async (t) => {
  const { url } = await setup(t);
  const { status, json } = await request(`${url}api/live`);
  assert.equal(status, 200);
  assert.deepEqual(json, { inGame: false });
});

test('ARAM games ask for ARAM builds', () => {
  const state = summarizeLiveGame({ ...liveGame, gameData: { gameMode: 'KIWI', gameTime: 10, mapNumber: 12 } }, staticData.champions);
  assert.equal(state.mode, 'aram');
  assert.equal(state.modeLabel, 'ARAM Mayhem');
  assert.deepEqual(summarizeLiveGame({ allPlayers: [] }), { inGame: false });
  assert.equal(summarizeLiveGame({ allPlayers: liveGame.allPlayers, gameData: {} }, staticData.champions).me, null);
});

test('Riot item and champion files become the tables the page needs', () => {
  assert.deepEqual(championList({ data: {
    MonkeyKing: { id: 'MonkeyKing', key: '62', name: 'Wukong' },
    Ahri: { id: 'Ahri', key: '103', name: 'Ahri' },
    Broken: { id: 'Broken', key: 'x', name: 'Broken' }
  } }), [{ id: 103, alias: 'Ahri', name: 'Ahri' }, { id: 62, alias: 'MonkeyKing', name: 'Wukong' }]);
  const items = itemTable({ data: {
    3157: { name: "Zhonya's Hourglass", gold: { total: 3250, purchasable: true }, tags: ['Armor'], maps: { 11: true, 12: true } },
    1058: { name: 'Needlessly Large Rod', gold: { total: 1200, purchasable: true }, tags: [], into: ['3157'] },
    3020: { name: "Sorcerer's Shoes", gold: { total: 1100, purchasable: true }, tags: ['Boots'] },
    2003: { name: 'Health Potion', gold: { total: 50, purchasable: true }, tags: ['Consumable'] },
    3901: { name: '<rarityLegendary>Odd</rarityLegendary>', gold: { total: 3000, purchasable: false }, tags: [], maps: { 11: false, 12: true } }
  } });
  assert.deepEqual(items[3157], { name: "Zhonya's Hourglass", cost: 3250, boots: false, finished: true, rift: true, aram: true });
  assert.equal(items[1058].finished, false);
  assert.equal(items[3020].finished, false);
  assert.equal(items[3020].boots, true);
  assert.equal(items[2003].finished, false);
  assert.deepEqual(items[3901], { name: 'Odd', cost: 3000, boots: false, finished: false, rift: false, aram: true });
});

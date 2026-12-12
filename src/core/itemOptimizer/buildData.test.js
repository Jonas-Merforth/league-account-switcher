import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILD_FRESH_MS, BuildDataService, normalizeBuildRequest } from './buildData.js';
import { JsonCache } from './jsonCache.js';

const lolalytics = (games = 60000, patch = '16.24') => ({
  header: { patch, cid: 103, lane: 'middle', queue: 420, wr: 52 }, n: games,
  item1: [[3118, 52, 60, Math.round(games * 0.6), 11]], boots: [], startSet: []
});
const ugg = { 12: { 17: { 5: [[], [[3118, 420, 750]], [], []] } } };
const request = { championId: 103, alias: 'Ahri', lane: 'middle', mode: 'ranked', tier: 'emerald_plus' };

function setup(routes) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'optimizer-builds-'));
  const calls = [];
  const clock = { now: 1_000_000 };
  const service = new BuildDataService({
    cache: new JsonCache(directory),
    now: () => clock.now,
    fetchJson: async (url) => {
      calls.push(url);
      for (const [pattern, answer] of routes) {
        if (!url.includes(pattern)) continue;
        if (answer instanceof Error) throw answer;
        return typeof answer === 'function' ? answer(url) : answer;
      }
      throw new Error(`unexpected ${url}`);
    }
  });
  return { service, calls, clock, directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test('builds come from Lolalytics and are reused while fresh', async (t) => {
  const { service, calls, clock, cleanup } = setup([['lolalytics', lolalytics()]]);
  t.after(cleanup);
  const first = await service.get(request);
  assert.equal(first.source, 'lolalytics');
  assert.equal(first.fetchedAt, clock.now);
  assert.equal(first.notice, undefined);
  clock.now += BUILD_FRESH_MS - 1;
  assert.equal(await service.get(request), first);
  assert.equal(calls.length, 1);
  clock.now += 2;
  assert.equal((await service.get(request)).fetchedAt, clock.now);
  assert.equal(calls.length, 2);
});

test('a second app start reads the saved build instead of asking again', async (t) => {
  const { service, calls, directory, cleanup } = setup([['lolalytics', lolalytics()]]);
  t.after(cleanup);
  await service.get(request);
  const restarted = new BuildDataService({ cache: new JsonCache(directory), now: () => 1_000_500,
    fetchJson: async () => { throw new Error('offline'); } });
  assert.equal((await restarted.get(request)).source, 'lolalytics');
  assert.equal(calls.length, 1);
});

test('simultaneous requests for one pick share a single download', async (t) => {
  const { service, calls, cleanup } = setup([['lolalytics', lolalytics()]]);
  t.after(cleanup);
  const [a, b] = await Promise.all([service.get(request), service.get(request)]);
  assert.equal(a, b);
  assert.equal(calls.length, 1);
});

test('U.GG steps in when Lolalytics fails, and says so', async (t) => {
  const { service, calls, cleanup } = setup([
    ['lolalytics', new Error('HTTP 503')],
    ['patches.json', ['16_24', '16_23']],
    ['ugg-api-versions.json', { '16_24': { items: '1.5.0' } }],
    ['stats2.u.gg', ugg]
  ]);
  t.after(cleanup);
  const build = await service.get(request);
  assert.equal(build.source, 'ugg');
  assert.match(build.notice, /Lolalytics could not be reached.*U\.GG/);
  assert.ok(calls.some((url) => url.endsWith('/table/items/16_24/ranked_solo_5x5/103/1.5.0.json')));
});

test('U.GG falls back to the previous patch while a new one has no file yet', async (t) => {
  const { service, cleanup } = setup([
    ['lolalytics', { status: 404 }],
    ['patches.json', ['16_24', '16_23']],
    ['ugg-api-versions.json', {}],
    ['/16_24/', new Error('HTTP 403')],
    ['/16_23/', ugg]
  ]);
  t.after(cleanup);
  const build = await service.get(request);
  assert.equal(build.patch, '16.23');
});

test('the last saved build is shown, marked old, when both sites are down', async (t) => {
  const online = setup([['lolalytics', lolalytics()]]);
  t.after(online.cleanup);
  const saved = await online.service.get(request);
  const offline = new BuildDataService({ cache: new JsonCache(online.directory),
    now: () => saved.fetchedAt + BUILD_FRESH_MS + 1, fetchJson: async () => { throw new Error('offline'); } });
  const build = await offline.get(request);
  assert.equal(build.stale, true);
  assert.equal(build.fetchedAt, saved.fetchedAt);
  assert.match(build.notice, /last saved numbers/);
});

test('with nothing saved and both sites down, the error says so', async (t) => {
  const { service, cleanup } = setup([['lolalytics', new Error('offline')], ['bigbrain', new Error('offline')]]);
  t.after(cleanup);
  await assert.rejects(service.get(request), /Build data is unavailable/);
});

test('a thin current patch is widened to the last 30 days', async (t) => {
  const { service, calls, cleanup } = setup([
    ['patch=30', lolalytics(40000, '30')],
    ['lolalytics', lolalytics(120)]
  ]);
  t.after(cleanup);
  const build = await service.get(request);
  assert.equal(build.games, 40000);
  assert.equal(build.window, 'last 30 days');
  assert.equal(build.patch, '16.24');
  assert.equal(calls.length, 2);
});

test('a thin current patch is kept when the wider window fails', async (t) => {
  const { service, cleanup } = setup([['patch=30', new Error('HTTP 500')], ['lolalytics', lolalytics(120)]]);
  t.after(cleanup);
  const build = await service.get(request);
  assert.equal(build.games, 120);
  assert.equal(build.window, undefined);
});

test('requests are checked before anything is fetched', () => {
  assert.deepEqual(normalizeBuildRequest(request),
    { championId: 103, alias: 'Ahri', mode: 'ranked', lane: 'middle', tier: 'emerald_plus' });
  assert.equal(normalizeBuildRequest({ ...request, lane: 'auto' }).lane, null);
  assert.deepEqual(normalizeBuildRequest({ ...request, mode: 'aram', lane: 'nowhere', tier: 'nothing' }),
    { championId: 103, alias: 'Ahri', mode: 'aram', lane: null, tier: 'all' });
  assert.throws(() => normalizeBuildRequest({ ...request, championId: '../1' }), /Unknown champion/);
  assert.throws(() => normalizeBuildRequest({ ...request, alias: 'ahri&patch=1' }), /Unknown champion/);
  assert.throws(() => normalizeBuildRequest({ ...request, lane: 'river' }), /Unknown role/);
  assert.throws(() => normalizeBuildRequest({ ...request, tier: 'wood' }), /Unknown rank/);
  assert.throws(() => normalizeBuildRequest({ ...request, mode: 'urf' }), /Unknown game mode/);
});

test('matchup builds are an extra: cached when found, quietly missing when not', async (t) => {
  const page = { _objs: [{ header: '1', n: '5', item1: '6', boots: '9', startSet: '9' },
    { patch: '2', cid: '3', vs: '4', lane: 'a', queue: 'b', wr: 'c' }, '16.24', 103, 157, 2000,
    ['7'], ['8', 'c', 'c', '5', 'c'], 3118, [], 'middle', 420, 52] };
  const { service, calls, clock, cleanup } = setup([['/vs/yasuo/', page], ['/vs/zed/', new Error('HTTP 404')]]);
  t.after(cleanup);
  const versus = { ...request, vsChampionId: 157, vsAlias: 'Yasuo', vsLane: 'middle' };
  const build = await service.matchup(versus);
  assert.equal(build.vsChampionId, 157);
  assert.equal(build.items[0].id, 3118);
  await service.matchup(versus);
  assert.equal(calls.length, 1);
  assert.equal(await service.matchup({ ...versus, vsChampionId: 238, vsAlias: 'Zed' }), null);
  await service.matchup({ ...versus, vsChampionId: 238, vsAlias: 'Zed' });
  assert.equal(calls.length, 2);
  clock.now += BUILD_FRESH_MS + 1;
  await service.matchup(versus);
  assert.equal(calls.length, 3);
  // No lane, no matchup.
  assert.equal(await service.matchup({ ...versus, lane: null }), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodePageData, laneFromPosition, lolalyticsMatchupUrl, lolalyticsSlug, lolalyticsUrl, parseLolalytics, parseLolalyticsMatchup,
  parseUgg, selectCandidates, uggUrl
} from './buildSources.js';

const lolalytics = (overrides = {}) => ({
  header: { patch: '16.24', cid: 103, lane: 'middle', queue: 420, wr: 52.7, n: 72843 },
  n: 72843,
  item: [[1052, 51.08, 287.29, 209271, 14], [3118, 52.77, 65.03, 47368, 12], [3157, 56.52, 32.76, 23864, 27]],
  item1: [[3118, 52.74, 62.68, 45657, 11], [2503, 53.65, 26.31, 19163, 12], ['x', 1, 1, 1, 1]],
  item2: [[4645, 52.39, 34.84, 25377, 20], [3157, 51.61, 3.92, 2854, 21]],
  item3: [[3157, 56.25, 21.53, 15685, 27]],
  item4: [],
  boots: [[3020, 53.61, 56.41, 41094, 13], [9999, 40.17, 0.31, 229, 0]],
  startSet: [['1056_2003_2003', 52.72, 98.98, 72103], ['', 64.71, 0.02, 17]],
  ...overrides
});

test('Lolalytics rows become named fields, with one overall row per item', () => {
  const build = parseLolalytics(lolalytics(), { championId: 103, lane: 'middle', mode: 'ranked', tier: 'emerald_plus' });
  assert.equal(build.source, 'lolalytics');
  assert.equal(build.patch, '16.24');
  assert.equal(build.games, 72843);
  assert.equal(build.lane, 'middle');
  assert.deepEqual(build.slots[0], [
    { id: 3118, winRate: 52.74, pickRate: 62.68, games: 45657, minute: 11 },
    { id: 2503, winRate: 53.65, pickRate: 26.31, games: 19163, minute: 12 }
  ]);
  assert.equal(build.slots.length, 5);
  assert.deepEqual(build.boots.map((row) => row.id), [3020]);
  assert.deepEqual(build.starting, [{ ids: [1056, 2003, 2003], winRate: 52.72, pickRate: 98.98, games: 72103 }]);
  // Zhonya's is bought 2nd or 3rd; the site's overall row wins over the slot sums.
  assert.deepEqual(build.items.find((item) => item.id === 3157),
    { id: 3157, winRate: 56.52, pickRate: 32.76, games: 23864, slot: 3, minute: 27 });
  // Without an overall row the slots are added up.
  assert.deepEqual(build.items.find((item) => item.id === 4645),
    { id: 4645, winRate: 52.39, pickRate: 34.84, games: 25377, slot: 2, minute: 20 });
  assert.deepEqual(build.items.map((item) => item.id), [3118, 4645, 3157, 2503]);
});

test('Lolalytics answers for another champion, queue or lane are refused', () => {
  const request = { championId: 103, lane: 'middle', mode: 'ranked', tier: 'emerald_plus' };
  assert.throws(() => parseLolalytics({ status: 404 }, request), /no build data/);
  assert.throws(() => parseLolalytics(lolalytics(), { ...request, championId: 1 }), /different champion/);
  assert.throws(() => parseLolalytics(lolalytics(), { ...request, lane: 'top' }), /different lane/);
  // An unknown queue name silently answers for ranked.
  assert.throws(() => parseLolalytics(lolalytics(), { ...request, mode: 'aram' }), /different queue/);
  assert.throws(() => parseLolalytics(lolalytics({ item1: [] }), request), /no item data/);
});

test('Lolalytics picks the most played lane when none is asked for, and ARAM has none', () => {
  const auto = parseLolalytics(lolalytics(), { championId: 103, lane: null, mode: 'ranked', tier: 'emerald_plus' });
  assert.equal(auto.lane, 'middle');
  const aram = parseLolalytics(lolalytics({ header: { patch: '16.24', cid: 103, lane: 'middle', queue: 450, wr: 52.3 } }),
    { championId: 103, lane: 'middle', mode: 'aram', tier: 'emerald_plus' });
  assert.equal(aram.lane, null);
  assert.equal(aram.tier, 'all');
  assert.equal(aram.mode, 'aram');
});

test('Lolalytics addresses champions by page name and leaves the lane out for ARAM', () => {
  assert.equal(lolalyticsSlug('MonkeyKing'), 'wukong');
  assert.equal(lolalyticsSlug('AurelionSol'), 'aurelionsol');
  assert.equal(lolalyticsUrl({ alias: 'Ahri', lane: 'middle', mode: 'ranked', tier: 'emerald_plus' }),
    'https://a1.lolalytics.com/mega/?ep=build-full&v=1&c=ahri&lane=middle&tier=emerald_plus&queue=ranked&region=all');
  assert.equal(lolalyticsUrl({ alias: 'Ahri', lane: 'middle', mode: 'aram', tier: 'emerald_plus', patch: 30 }),
    'https://a1.lolalytics.com/mega/?ep=build-full&v=1&patch=30&c=ahri&tier=all&queue=aram&region=all');
  assert.equal(lolalyticsUrl({ alias: 'Ahri', lane: null, mode: 'ranked', tier: 'all' }),
    'https://a1.lolalytics.com/mega/?ep=build-full&v=1&c=ahri&tier=all&queue=ranked&region=all');
});

// [starting sets, 1st item, boots, 2nd..6th item], under world (12) > rank > role.
const uggTable = [
  [[[1056, 2003, 2003], 600, 1000]],
  [[2503, 100, 250], [3118, 420, 750]],
  [[3020, 330, 600], [3158, 150, 300]],
  [[4645, 300, 600], [3157, 60, 100]],
  [[3157, 240, 400]],
  [], [], []
];
const ugg = { 12: { 17: { 5: uggTable, 4: [[], [[3118, 5, 10]], [], []] }, 8: { 6: uggTable } } };

test('U.GG wins and matches become win and pick rates', () => {
  const build = parseUgg(ugg, { championId: 103, lane: 'middle', mode: 'ranked', tier: 'emerald_plus', patch: '16_24' });
  assert.equal(build.source, 'ugg');
  assert.equal(build.patch, '16.24');
  assert.equal(build.games, 1000);
  assert.equal(build.winRate, 52);
  assert.deepEqual(build.slots[0], [
    { id: 3118, winRate: 56, pickRate: 75, games: 750 },
    { id: 2503, winRate: 40, pickRate: 25, games: 250 }
  ]);
  assert.equal(build.slots.length, 6);
  assert.deepEqual(build.boots.map((row) => row.id), [3020, 3158]);
  assert.deepEqual(build.starting, [{ ids: [1056, 2003, 2003], winRate: 60, pickRate: 100, games: 1000 }]);
  // Zhonya's: 100 games as 2nd item and 400 as 3rd.
  assert.deepEqual(build.items.find((item) => item.id === 3157),
    { id: 3157, winRate: 60, pickRate: 50, games: 500, slot: 3 });
});

test('U.GG picks the most played lane when none is asked for, and reads ARAM from its own table', () => {
  assert.equal(parseUgg(ugg, { championId: 103, lane: null, mode: 'ranked', tier: 'emerald_plus', patch: '16_24' }).lane, 'middle');
  assert.equal(parseUgg(ugg, { championId: 103, lane: 'top', mode: 'ranked', tier: 'emerald_plus', patch: '16_24' }).games, 10);
  const aram = parseUgg(ugg, { championId: 103, lane: 'top', mode: 'aram', tier: 'emerald_plus', patch: '16_24' });
  assert.equal(aram.lane, null);
  assert.equal(aram.games, 1000);
  assert.throws(() => parseUgg(ugg, { championId: 103, lane: 'jungle', mode: 'ranked', tier: 'emerald_plus' }), /no item data/);
  assert.throws(() => parseUgg({}, { championId: 103, lane: 'middle', mode: 'ranked', tier: 'emerald_plus' }), /no item data/);
});

test('U.GG files are addressed by patch, queue and champion', () => {
  assert.equal(uggUrl({ championId: 103, mode: 'ranked', patch: '16_24' }),
    'https://stats2.u.gg/lol/1.5/table/items/16_24/ranked_solo_5x5/103/1.5.0.json');
  assert.equal(uggUrl({ championId: 103, mode: 'aram', patch: '16_24', version: '1.6.2' }),
    'https://stats2.u.gg/lol/1.6/table/items/16_24/normal_aram/103/1.6.2.json');
});

test('candidates are finished items that are built often enough', () => {
  const build = { items: [
    { id: 1, pickRate: 40, games: 4000 },
    { id: 2, pickRate: 0.4, games: 400 },
    { id: 3, pickRate: 5, games: 12 },
    { id: 4, pickRate: 9, games: 900 }
  ] };
  assert.deepEqual(selectCandidates(build).map((item) => item.id), [1, 4]);
  assert.deepEqual(selectCandidates(build, { isFinished: (id) => id !== 4 }).map((item) => item.id), [1]);
  assert.deepEqual(selectCandidates(null), []);
});

test('game positions map to site lanes', () => {
  assert.equal(laneFromPosition('UTILITY'), 'support');
  assert.equal(laneFromPosition('middle'), 'middle');
  assert.equal(laneFromPosition(''), null);
});

// The site's page data: every value is an entry, every reference its index in base 36.
function pageData(value) {
  const entries = ['filler'];
  const add = (item) => {
    const at = entries.length;
    entries.push(null);
    if (Array.isArray(item)) entries[at] = item.map(add);
    else if (item && typeof item === 'object') entries[at] = Object.fromEntries(Object.entries(item).map(([key, inner]) => [key, add(inner)]));
    else entries[at] = item;
    return at.toString(36);
  };
  add(value);
  return { _entry: '0', _objs: entries };
}

test('matchup builds are read from the site page data', () => {
  assert.equal(lolalyticsMatchupUrl({ alias: 'MonkeyKing', vsAlias: 'Ahri', lane: 'jungle', vsLane: 'middle', tier: 'emerald_plus' }),
    'https://lolalytics.com/lol/wukong/vs/ahri/build/q-data.json?lane=jungle&vslane=middle&tier=emerald_plus');
  const json = pageData(lolalytics({ header: { patch: '16.24', cid: 103, vs: 157, lane: 'middle', queue: 420, wr: 51.4, n: 2604 }, n: 2604 }));
  assert.equal(decodePageData(json).item1[0][0], 3118);
  const build = parseLolalyticsMatchup(json, { championId: 103, vsChampionId: 157, lane: 'middle', tier: 'emerald_plus' });
  assert.equal(build.vsChampionId, 157);
  assert.equal(build.games, 2604);
  assert.equal(build.items.find((item) => item.id === 3157).winRate, 56.52);
  assert.throws(() => parseLolalyticsMatchup(json, { championId: 103, vsChampionId: 238, lane: 'middle', tier: 'emerald_plus' }), /different opponent/);
  assert.throws(() => parseLolalyticsMatchup({ _objs: ['nothing'] }, { championId: 103, vsChampionId: 157, lane: 'middle' }), /no matchup data/);
  assert.equal(decodePageData({}), null);
  // A reference that points at itself does not loop.
  assert.deepEqual(decodePageData({ _objs: [{ header: '0', item1: '1' }, ['1']] }).item1.length, 1);
});

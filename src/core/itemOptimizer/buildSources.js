// Item-build statistics from the stat sites, normalized into one shape.
// Both feeds are unofficial and positional, so every reader checks that the
// answer is for the champion, lane and queue that was asked for.

export const LANES = Object.freeze(['top', 'jungle', 'middle', 'bottom', 'support']);
export const LANE_LABELS = Object.freeze({ top: 'Top', jungle: 'Jungle', middle: 'Mid', bottom: 'Bot', support: 'Support' });
export const MODES = Object.freeze(['ranked', 'aram']);
export const DEFAULT_TIER = 'emerald_plus';

// `ugg` is U.GG's rank id. Checked against Lolalytics sample sizes on 16.24.
export const TIERS = Object.freeze({
  emerald_plus: { label: 'Emerald+', ugg: 17 },
  platinum_plus: { label: 'Platinum+', ugg: 10 },
  diamond_plus: { label: 'Diamond+', ugg: 11 },
  master_plus: { label: 'Master+', ugg: 14 },
  all: { label: 'All ranks', ugg: 8 }
});

const POSITION_LANES = Object.freeze({ TOP: 'top', JUNGLE: 'jungle', MIDDLE: 'middle', BOTTOM: 'bottom', UTILITY: 'support' });
const UGG_ROLES = Object.freeze({ jungle: 1, support: 2, bottom: 3, top: 4, middle: 5 });
const UGG_ARAM_ROLE = 6;
const UGG_ARAM_RANK = 8;
const UGG_WORLD = 12;
const LOLALYTICS_QUEUES = Object.freeze({ ranked: 420, aram: 450 });
// Lolalytics names champions by their page slug: the lowercase game alias,
// except where the site uses the display name.
const LOLALYTICS_SLUGS = Object.freeze({ monkeyking: 'wukong' });

export function laneFromPosition(position) {
  return POSITION_LANES[String(position || '').toUpperCase()] || null;
}

export function lolalyticsSlug(alias) {
  const slug = String(alias || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return LOLALYTICS_SLUGS[slug] || slug;
}

// ARAM has no lanes, and its ranked brackets are too thin to be useful.
export function effectiveRequest({ lane, mode, tier }) {
  const aram = mode === 'aram';
  return { mode: aram ? 'aram' : 'ranked', lane: aram ? null : lane || null, tier: aram ? 'all' : tier || DEFAULT_TIER };
}

export function lolalyticsUrl({ alias, lane, mode, tier, patch }) {
  const request = effectiveRequest({ lane, mode, tier });
  const params = new URLSearchParams({ ep: 'build-full', v: '1' });
  if (patch) params.set('patch', String(patch));
  params.set('c', lolalyticsSlug(alias));
  if (request.lane) params.set('lane', request.lane);
  params.set('tier', request.tier);
  params.set('queue', request.mode);
  params.set('region', 'all');
  return `https://a1.lolalytics.com/mega/?${params}`;
}

// Builds against one lane opponent. Only the site's own page data has them.
export function lolalyticsMatchupUrl({ alias, vsAlias, lane, vsLane, tier }) {
  const params = new URLSearchParams({ lane, vslane: vsLane, tier: tier || DEFAULT_TIER });
  return `https://lolalytics.com/lol/${lolalyticsSlug(alias)}/vs/${lolalyticsSlug(vsAlias)}/build/q-data.json?${params}`;
}

// The page data is a flat list of values in which every object field and
// array element is the base-36 index of another entry. Returns the entry
// that holds the build tables, with its references followed.
export function decodePageData(json) {
  const entries = json?._objs;
  if (!Array.isArray(entries) || entries.length > 200_000) return null;
  const index = entries.findIndex((entry) => entry && typeof entry === 'object' && !Array.isArray(entry) &&
    'header' in entry && 'item1' in entry);
  if (index < 0) return null;
  const seen = new Map();
  const follow = (reference, depth) => {
    if (typeof reference !== 'string' || !/^[0-9a-z]{1,6}$/.test(reference) || depth > 12) return undefined;
    const at = Number.parseInt(reference, 36);
    if (seen.has(at)) return seen.get(at);
    const entry = entries[at];
    if (entry === null || typeof entry !== 'object') return entry;
    const value = Array.isArray(entry) ? [] : {};
    seen.set(at, value);
    if (Array.isArray(entry)) for (const element of entry) value.push(follow(element, depth + 1));
    else for (const [key, element] of Object.entries(entry)) value[key] = follow(element, depth + 1);
    return value;
  };
  return follow(index.toString(36), 0);
}

export function parseLolalyticsMatchup(json, { championId, vsChampionId, lane, tier }) {
  const data = decodePageData(json);
  if (!data) throw new Error('Lolalytics sent no matchup data.');
  if (Number(data.header?.vs) !== vsChampionId) throw new Error('Lolalytics answered for a different opponent.');
  return { ...parseLolalytics(data, { championId, lane, mode: 'ranked', tier }), vsChampionId };
}

export function uggUrl({ championId, mode, patch, version = '1.5.0' }) {
  const queue = mode === 'aram' ? 'normal_aram' : 'ranked_solo_5x5';
  const api = version.split('.').slice(0, 2).join('.');
  return `https://stats2.u.gg/lol/${api}/table/items/${patch}/${queue}/${championId}/${version}.json`;
}

const round = (value, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};
const validId = (id) => Number.isInteger(id) && id > 0 && id < 1_000_000;
const count = (value) => (Number.isFinite(value) && value >= 0 ? Math.round(value) : null);

// Lolalytics row: [itemId, winRate %, pickRate %, games, average purchase minute].
function lolalyticsRow(row) {
  if (!Array.isArray(row)) return null;
  const [id, winRate, pickRate, games, minute] = row;
  const total = count(games);
  if (!validId(id) || total === null || !Number.isFinite(winRate) || !Number.isFinite(pickRate)) return null;
  return { id, winRate: round(winRate), pickRate: round(pickRate), games: total,
    ...(Number.isFinite(minute) && minute > 0 && { minute: Math.round(minute) }) };
}
const lolalyticsRows = (rows) => (Array.isArray(rows) ? rows.map(lolalyticsRow).filter(Boolean) : []);

function lolalyticsSets(rows) {
  if (!Array.isArray(rows)) return [];
  const sets = [];
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== 'string' || !row[0]) continue;
    const ids = row[0].split('_').map(Number);
    const games = count(row[3]);
    if (!ids.every(validId) || games === null || !Number.isFinite(row[1]) || !Number.isFinite(row[2])) continue;
    sets.push({ ids, winRate: round(row[1]), pickRate: round(row[2]), games });
  }
  return sets;
}

export function parseLolalytics(json, { championId, lane, mode, tier }) {
  const request = effectiveRequest({ lane, mode, tier });
  const header = json?.header;
  if (!header || typeof header !== 'object') throw new Error('Lolalytics sent no build data.');
  if (Number(header.cid) !== championId) throw new Error('Lolalytics answered for a different champion.');
  if (Number(header.queue) !== LOLALYTICS_QUEUES[request.mode]) throw new Error('Lolalytics answered for a different queue.');
  if (request.lane && header.lane !== request.lane) throw new Error('Lolalytics answered for a different lane.');
  // Asked without a lane, the site answers for the champion's most played one.
  if (request.mode === 'ranked' && !LANES.includes(header.lane)) throw new Error('Lolalytics named no lane.');
  if (request.mode === 'ranked') request.lane = header.lane;
  const slots = [1, 2, 3, 4, 5].map((slot) => lolalyticsRows(json[`item${slot}`]));
  if (!slots[0].length) throw new Error('Lolalytics has no item data for this pick.');
  const overall = new Map(lolalyticsRows(json.item).map((row) => [row.id, row]));
  return finishBuild({
    source: 'lolalytics', sourceLabel: 'Lolalytics', ...request, championId,
    patch: typeof header.patch === 'string' ? header.patch : null,
    games: count(Number(json.n ?? header.n)) ?? 0,
    winRate: Number.isFinite(header.wr) ? round(header.wr) : null,
    slots, boots: lolalyticsRows(json.boots).filter((row) => row.id !== 9999),
    starting: lolalyticsSets(json.startSet).slice(0, 8)
  }, overall);
}

// U.GG row: [itemId, wins, matches]. A slot's pick rate is its share of the
// games that reached the first item.
function uggRows(rows, total) {
  if (!Array.isArray(rows)) return [];
  const result = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const [id, wins, matches] = row;
    if (!validId(id) || !Number.isFinite(wins) || !(matches > 0) || wins > matches) continue;
    result.push({ id, winRate: round(wins / matches * 100), pickRate: total ? round(matches / total * 100) : 0,
      games: Math.round(matches), wins: Math.round(wins) });
  }
  return result.sort((a, b) => b.games - a.games);
}

export function parseUgg(json, { championId, lane, mode, tier, patch }) {
  const request = effectiveRequest({ lane, mode, tier });
  const aram = request.mode === 'aram';
  const rank = aram ? UGG_ARAM_RANK : TIERS[request.tier]?.ugg;
  const ranked = json?.[UGG_WORLD]?.[rank];
  const firstItemGames = (entry) => (Array.isArray(entry?.[1]) ? entry[1] : [])
    .reduce((sum, row) => sum + (row?.[2] > 0 ? row[2] : 0), 0);
  // Asked without a lane, use the champion's most played one.
  if (!aram && !request.lane) {
    request.lane = LANES.map((lane) => ({ lane, games: firstItemGames(ranked?.[UGG_ROLES[lane]]) }))
      .sort((a, b) => b.games - a.games)[0].lane;
  }
  const role = aram ? UGG_ARAM_ROLE : UGG_ROLES[request.lane];
  const table = ranked?.[role];
  // [starting sets, 1st item, boots, 2nd..6th item]
  if (!Array.isArray(table) || table.length < 4) throw new Error('U.GG has no item data for this pick.');
  const total = firstItemGames(table);
  if (!total) throw new Error('U.GG has no item data for this pick.');
  const slots = [table[1], ...table.slice(3, 8)].map((rows) => uggRows(rows, total));
  const starting = [];
  for (const row of Array.isArray(table[0]) ? table[0] : []) {
    const [ids, wins, matches] = Array.isArray(row) ? row : [];
    if (!Array.isArray(ids) || !ids.every(validId) || !(matches > 0) || !Number.isFinite(wins)) continue;
    starting.push({ ids, winRate: round(wins / matches * 100), pickRate: round(matches / total * 100), games: Math.round(matches) });
  }
  starting.sort((a, b) => b.games - a.games);
  const wins = slots[0].reduce((sum, row) => sum + row.wins, 0);
  return finishBuild({
    source: 'ugg', sourceLabel: 'U.GG', ...request, championId,
    patch: typeof patch === 'string' ? patch.replace('_', '.') : null,
    games: Math.round(total), winRate: round(wins / total * 100),
    slots, boots: uggRows(table[2], total), starting: starting.slice(0, 8)
  });
}

// One row per item across all slots. Lolalytics supplies overall numbers;
// for U.GG an item is bought once per game, so the slots add up.
function finishBuild(build, overall = new Map()) {
  const items = new Map();
  build.slots.forEach((rows, index) => {
    for (const row of rows) {
      let item = items.get(row.id);
      if (!item) items.set(row.id, item = { id: row.id, games: 0, wins: 0, slot: index + 1, slotGames: 0, minutes: 0 });
      item.games += row.games;
      item.wins += row.wins ?? row.winRate * row.games / 100;
      if (row.minute) item.minutes += row.minute * row.games;
      if (row.games > item.slotGames) { item.slot = index + 1; item.slotGames = row.games; }
    }
  });
  build.items = [...items.values()].map((item) => {
    const known = overall.get(item.id);
    const minute = known?.minute ?? (item.minutes ? Math.round(item.minutes / item.games) : null);
    return {
      id: item.id,
      winRate: known?.winRate ?? round(item.wins / item.games * 100),
      pickRate: known?.pickRate ?? (build.games ? round(item.games / build.games * 100) : 0),
      games: known?.games ?? item.games,
      slot: item.slot,
      ...(minute && { minute })
    };
  }).sort((a, b) => b.pickRate - a.pickRate || b.games - a.games);
  for (const rows of [...build.slots, build.boots]) for (const row of rows) delete row.wins;
  return build;
}

export const CANDIDATE_MIN_PICK_RATE = 1;
export const CANDIDATE_MIN_GAMES = 30;

// The items worth comparing: built often enough on this pick to be a real
// option. `isFinished` drops components and consumables when item data is
// known; unknown ids are kept.
export function selectCandidates(build, { minPickRate = CANDIDATE_MIN_PICK_RATE, minGames = CANDIDATE_MIN_GAMES,
  isFinished = () => true } = {}) {
  return (build?.items || []).filter((item) =>
    item.pickRate >= minPickRate && item.games >= minGames && isFinished(item.id));
}

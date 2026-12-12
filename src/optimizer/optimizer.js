const $ = (id) => document.getElementById(id);
const STORE_KEY = 'itemOptimizer.selection';
const LIVE_POLL_MS = 3000;
// The analysis is refreshed every other look at the live game.
const ANALYSIS_EVERY = 2;
const THIN_SAMPLE = 100;
const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th', '6th'];
const number = new Intl.NumberFormat('en-US');

const state = {
  options: null,
  live: { inGame: false },
  liveKey: null,
  follow: true,
  selection: { champion: null, mode: 'ranked', lane: '', tier: 'emerald_plus' },
  build: null,
  analysis: null,
  polls: 0,
  sort: { key: 'pickRate', descending: true },
  // Until a column is clicked, the table sorts by damage once that is known.
  sortChosen: false,
  loadId: 0
};

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    // The page's content policy refuses style attributes, not style properties.
    else if (key === 'barWidth') node.style.width = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

async function getJson(path) {
  const response = await fetch(path, { cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || 'The app did not answer.');
  return body;
}

function itemIcon(id) {
  const image = el('img', { src: `${state.options.itemIcons}${id}.png`, alt: '', loading: 'lazy', width: 30, height: 30 });
  image.addEventListener('error', () => image.replaceWith(el('span', { class: 'icon' })), { once: true });
  return image;
}

const percent = (value) => `${value.toFixed(1)}%`;
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const laneLabel = (lane) => state.options.lanes.find((entry) => entry.id === lane)?.label || '';

function ago(time) {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

function saveSelection() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ ...state.selection, follow: state.follow })); }
  catch { /* Private windows may refuse storage; the page still works. */ }
}

function restoreSelection() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE_KEY)); } catch { /* Start from defaults. */ }
  const { champions, lanes, tiers, defaultTier } = state.options;
  state.selection.tier = defaultTier;
  if (!saved || typeof saved !== 'object') return;
  if (champions.some((champion) => champion.id === saved.champion)) state.selection.champion = saved.champion;
  if (saved.mode === 'aram' || saved.mode === 'ranked') state.selection.mode = saved.mode;
  if (saved.lane === '' || lanes.some((lane) => lane.id === saved.lane)) state.selection.lane = saved.lane;
  if (tiers.some((tier) => tier.id === saved.tier)) state.selection.tier = saved.tier;
  state.follow = saved.follow !== false;
}

function fillControls() {
  const { champions, lanes, tiers } = state.options;
  $('champion').replaceChildren(el('option', { value: '', text: 'Choose a champion' }),
    ...champions.map((champion) => el('option', { value: champion.id, text: champion.name })));
  $('lane').replaceChildren(...[{ id: '', label: 'Auto' }, ...lanes].map((lane) =>
    el('label', {}, [el('input', { type: 'radio', name: 'lane', value: lane.id }), el('span', { text: lane.label })])));
  $('tier').replaceChildren(...tiers.map((tier) => el('option', { value: tier.id, text: tier.label })));
}

function showSelection() {
  const { champion, mode, lane, tier } = state.selection;
  $('champion').value = champion ?? '';
  $('tier').value = tier;
  for (const input of document.querySelectorAll('input[name="mode"]')) input.checked = input.value === mode;
  for (const input of document.querySelectorAll('input[name="lane"]')) input.checked = input.value === lane;
  $('laneField').classList.toggle('hidden', mode === 'aram');
  $('tierField').classList.toggle('hidden', mode === 'aram');
  $('follow').checked = state.follow;
}

function showMessage(text, error = false) {
  $('message').textContent = text;
  $('message').dataset.state = error ? 'error' : '';
  $('message').classList.toggle('hidden', !text);
}

function showLiveStatus() {
  const { live } = state;
  const pill = $('liveStatus');
  if (!live.inGame) {
    pill.dataset.state = 'off';
    pill.textContent = 'No live game';
    return;
  }
  pill.dataset.state = 'live';
  const parts = ['Live', live.me?.name, live.mode === 'aram' ? live.modeLabel : laneLabel(live.me?.lane),
    live.gameTime !== null ? clock(live.gameTime) : null];
  pill.textContent = parts.filter(Boolean).join(' · ');
}

function showSource() {
  const { build } = state;
  if (!build) { $('sourceLine').textContent = ''; return; }
  const scope = build.mode === 'aram' ? 'ARAM' : `${build.lane ? laneLabel(build.lane) : ''}${state.selection.lane === '' ? ' (most played role)' : ''}`;
  const parts = [build.champion.name, scope, build.sourceLabel, build.tierLabel,
    build.patch ? `Patch ${build.patch}${build.window ? `, ${build.window}` : ''}` : build.window,
    `${number.format(build.games)} games`, `updated ${ago(build.fetchedAt)}`];
  $('sourceLine').textContent = parts.filter(Boolean).join(' · ');
}

function ownedItems() {
  const me = state.live.inGame ? state.live.me : null;
  return new Set(me && me.championId === state.build?.champion.id ? me.items.map((item) => item.id) : []);
}

function winRateCell(row, average, opponent) {
  if (row.winRate == null) return el('td', { class: 'muted', text: '–' });
  const cell = el('td', {}, [document.createTextNode(percent(row.winRate))]);
  if (average !== null) {
    const delta = row.winRate - average;
    cell.append(el('span', { class: `delta ${delta >= 0 ? 'up' : 'down'}`,
      text: `${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}` }));
  }
  if (row.matchup && opponent) {
    cell.append(el('span', { class: 'versus', text: `vs ${opponent.name} ${percent(row.matchup.winRate)}`,
      title: `${number.format(row.matchup.games)} games against ${opponent.name}` }));
  }
  return cell;
}

// The analysis of the running game, when it is about the build on screen.
function activeAnalysis() {
  const { analysis, build, live } = state;
  if (!analysis?.ready || !build || !live.inGame) return null;
  return analysis.champion.id === build.champion.id && live.mode === build.mode ? analysis : null;
}

const signed = (fraction) => `${fraction >= 0 ? '+' : '−'}${Math.abs(fraction * 100).toFixed(1)}%`;

function gainCell(result, parts, best) {
  if (!result) return el('td', { class: 'analysis-col' }, el('span', { class: 'gain none' }, el('b', { text: '–' })));
  const detail = parts.filter(([, value]) => Math.abs(value) >= 0.0005).map(([label, value]) => `${label} ${signed(value)}`).join(', ');
  const tone = Math.abs(result.gain) < 0.0005 ? ' zero' : best ? ' best' : '';
  return el('td', { class: 'analysis-col', title: detail || null }, el('span', { class: `gain${tone}` }, [
    el('b', { text: signed(result.gain) }),
    result.perGold !== null && !tone.includes('zero') && el('small', { text: `${signed(result.perGold)} per 1,000 g` })
  ]));
}

function showAnalysisLine(analysis) {
  const line = $('analysisLine');
  const { live, build } = state;
  const relevant = live.inGame && build && live.me?.championId === build.champion.id && live.mode === build.mode;
  line.classList.toggle('hidden', !relevant);
  $('analysisFoot').classList.toggle('hidden', !analysis?.tracking);
  if (!relevant) return;
  line.dataset.state = 'wait';
  if (!analysis) { line.textContent = 'Reading your game…'; return; }
  if (!analysis.tracking) {
    line.textContent = 'Turn on tracking in the app’s Live Stats tab to see what each item gains in this game.';
    return;
  }
  const { sample, basis } = analysis;
  const enoughDealt = sample.dealt >= sample.minDealt;
  const enoughTaken = sample.taken >= sample.minTaken;
  if (!enoughDealt && !enoughTaken) {
    line.textContent = `Not enough fighting yet to value items: ${number.format(sample.dealt)} of ${number.format(sample.minDealt)} damage to champions.`;
    return;
  }
  line.dataset.state = '';
  const span = (side) => (basis[side] === 'recent' ? `the last ${Math.round(basis.window / 60)} minutes` : 'the whole game');
  const parts = [];
  if (enoughDealt) parts.push(`${number.format(sample.dealt)} damage dealt to champions (${span('offense')})`);
  if (enoughTaken) parts.push(`${number.format(sample.taken)} taken from them (${span('defense')})`);
  line.textContent = `Valued against this game: ${parts.join(', ')}.` +
    (enoughDealt ? '' : ' Damage needs more hits on champions.') + (enoughTaken ? '' : ' Survivability needs more damage taken.');
}

function renderCandidates() {
  const { build, sort } = state;
  const owned = ownedItems();
  const analysis = activeAnalysis();
  const valued = new Map((analysis?.items || []).map((item) => [item.id, item]));
  const listed = new Set(build.candidates.map((row) => row.id));
  // Counter items the site does not list join once the game is analysed.
  const extra = (analysis?.items || []).filter((item) => !listed.has(item.id) && !item.owned)
    .map((item) => ({ id: item.id, name: item.name, cost: item.cost, winRate: null, pickRate: null, games: null, slot: null, minute: null }));
  const perGold = (row, side) => valued.get(row.id)?.[side]?.perGold ?? null;
  const all = [...build.candidates, ...extra].map((row) => ({ ...row, matchup: valued.get(row.id)?.matchup || null,
    damage: perGold(row, 'offense'), survival: perGold(row, 'defense') }));
  const bestOf = (key) => all.reduce((best, row) => (row[key] !== null && (best === null || row[key] > best) ? row[key] : best), null);
  const best = { damage: bestOf('damage'), survival: bestOf('survival') };
  $('candidates').classList.toggle('no-analysis', !analysis?.tracking);
  showAnalysisLine(analysis);
  const rows = all.sort((a, b) => {
    const left = a[sort.key] ?? (sort.descending ? -Infinity : Infinity);
    const right = b[sort.key] ?? (sort.descending ? -Infinity : Infinity);
    const order = typeof left === 'string' ? left.localeCompare(right) : left - right;
    return sort.descending ? -order : order;
  });
  const top = Math.max(1, ...rows.map((row) => row.pickRate || 0));
  $('candidates').querySelector('tbody').replaceChildren(...rows.map((row) => {
    const item = valued.get(row.id);
    const thin = row.games !== null && row.games < THIN_SAMPLE;
    const cheaper = item && !item.owned && item.remainingCost < item.cost;
    return el('tr', { class: item?.blockedBy ? 'blocked' : thin ? 'thin' : null }, [
      el('td', { class: 'left' }, el('div', { class: 'item' }, [
        itemIcon(row.id),
        el('span', { class: 'item-name', text: row.name }),
        owned.has(row.id) && el('span', { class: 'chip', text: 'Owned' }),
        item?.counter && el('span', { class: 'chip counter', text: item.counter,
          title: row.games === null ? 'Rarely built on this champion; listed because it answers something specific.' : null }),
        item?.blockedBy && el('span', { class: 'chip block', text: `Not with ${item.blockedBy}`,
          title: 'League lets you own only one item of this kind.' }),
        item?.partial && !item.owned && !item.blockedBy && el('span', { class: 'chip est', text: '≈',
          title: 'Has an effect that is not fully counted. The numbers cover its stats and the part that is.' }),
        item?.utility.length > 0 && el('span', { class: 'item-note', text: item.utility.join(', ') })
      ])),
      el('td', { class: 'cost', text: row.cost ? number.format(cheaper ? item.remainingCost : row.cost) : '–',
        title: cheaper ? `${number.format(row.cost)} in full; you own parts of it` : null }),
      gainCell(item?.offense, item?.offense ? [['Stats', item.offense.parts.stats], ['Penetration', item.offense.parts.pen],
        ['Effects', item.offense.parts.effects]] : [], best.damage !== null && row.damage === best.damage),
      gainCell(item?.defense, item?.defense ? [['Stats', item.defense.parts.stats], ['Effects', item.defense.parts.effects]] : [],
        best.survival !== null && row.survival === best.survival),
      winRateCell(row, build.winRate, analysis?.opponent),
      row.pickRate === null ? el('td', { class: 'muted', text: '–' }) : el('td', {}, el('span', { class: 'bar-cell' }, [
        el('span', { class: 'bar' }, el('i', { barWidth: `${Math.min(100, row.pickRate / top * 100).toFixed(1)}%` })),
        document.createTextNode(percent(row.pickRate))
      ])),
      el('td', { class: row.games === null ? 'muted' : null, text: row.games === null ? '–' : number.format(row.games),
        title: thin ? 'Few games: treat the win rate with care' : null }),
      el('td', { class: row.slot ? null : 'muted', text: row.slot ? `${ORDINALS[row.slot - 1] || ''} item` : '–' }),
      el('td', { class: row.minute ? null : 'muted', text: row.minute ? `${row.minute} min` : '–' })
    ]);
  }));
  for (const header of $('candidates').querySelectorAll('th[data-sort]')) {
    if (header.dataset.sort === sort.key) header.setAttribute('aria-sort', sort.descending ? 'descending' : 'ascending');
    else header.removeAttribute('aria-sort');
  }
  $('candidatesSub').textContent = rows.length
    ? `${rows.length} items that players actually build on ${build.champion.name}, with how they do.`
    : `No item is built often enough on ${build.champion.name} here to compare.`;
}

function statRow(icons, label, row) {
  return el('div', { class: 'row' }, [
    el('span', { class: 'icons' }, icons),
    el('span', { class: 'label', text: label, title: label }),
    el('span', { class: 'nums' }, [el('b', { text: percent(row.winRate) }),
      el('span', { text: `${percent(row.pickRate)} pick` })])
  ]);
}

function renderLists() {
  const { build } = state;
  const slots = build.slots.map((rows, index) => ({ rows: rows.slice(0, 5), index })).filter((slot) => slot.rows.length);
  $('slots').replaceChildren(...slots.map(({ rows, index }) =>
    el('div', { class: 'slot' }, [
      el('h3', { text: `${ORDINALS[index]} item` }),
      el('div', { class: 'rows' }, rows.map((row) => statRow([itemIcon(row.id)], row.name, row)))
    ])));
  const empty = (text) => el('p', { class: 'empty', text });
  $('boots').replaceChildren(...(build.boots.length
    ? build.boots.map((row) => statRow([itemIcon(row.id)], row.name, row)) : [empty('No boots data.')]));
  $('starting').replaceChildren(...(build.starting.length
    ? build.starting.map((set) => statRow(set.items.map((item) => itemIcon(item.id)),
      set.items.map((item) => item.name).join(' + '), set)) : [empty('No starting item data.')]));
}

function render() {
  const { build } = state;
  $('content').classList.toggle('hidden', !build);
  $('notice').classList.toggle('hidden', !build?.notice);
  $('notice').textContent = build?.notice || '';
  showSource();
  if (!build) return;
  renderCandidates();
  renderLists();
}

async function loadBuild() {
  const { champion, mode, lane, tier } = state.selection;
  const loadId = ++state.loadId;
  if (!champion) {
    state.build = null;
    render();
    showMessage(state.follow ? 'Waiting for a live game. You can also choose a champion above.' : 'Choose a champion above.');
    return;
  }
  if (!state.build) showMessage('Loading builds…');
  const params = new URLSearchParams({ champion, mode, tier });
  if (mode !== 'aram' && lane) params.set('lane', lane);
  try {
    const build = await getJson(`/api/build?${params}`);
    if (loadId !== state.loadId) return;
    state.build = build;
    showMessage('');
  } catch (error) {
    if (loadId !== state.loadId) return;
    state.build = null;
    showMessage(error.message, true);
  }
  render();
}

function select(patch, { manual = true } = {}) {
  Object.assign(state.selection, patch);
  // Choosing something yourself takes over from the live game.
  if (manual && state.follow && state.live.inGame) state.follow = false;
  showSelection();
  saveSelection();
  return loadBuild();
}

function followLive() {
  const me = state.live.inGame ? state.live.me : null;
  if (!state.follow || !me?.championId) return;
  const key = `${me.championId}|${state.live.mode}|${me.lane || ''}`;
  if (key === state.liveKey) return;
  state.liveKey = key;
  void select({ champion: me.championId, mode: state.live.mode, lane: me.lane || '' }, { manual: false });
}

// Returns whether there is something new to draw.
async function refreshAnalysis(force) {
  const { live, build, selection } = state;
  const wanted = live.inGame && build && live.me?.championId === build.champion.id && live.mode === build.mode;
  if (!wanted) {
    const had = state.analysis !== null;
    state.analysis = null;
    return had;
  }
  if (!force && state.analysis && state.polls++ % ANALYSIS_EVERY) return false;
  const params = new URLSearchParams({ tier: selection.tier });
  if (selection.lane) params.set('lane', selection.lane);
  try {
    state.analysis = await getJson(`/api/analysis?${params}`);
  } catch {
    return false;
  }
  // The app's own ranking leads once it has numbers, unless a column was chosen.
  if (!state.sortChosen && state.analysis.tracking && state.analysis.items?.some((item) => item.offense)) {
    state.sort = { key: 'damage', descending: true };
  }
  return true;
}

async function pollLive() {
  if (!document.hidden) {
    try {
      const previous = ownedItems();
      state.live = await getJson('/api/live');
      showLiveStatus();
      if (!state.live.inGame) state.liveKey = null;
      followLive();
      const owned = ownedItems();
      const changed = owned.size !== previous.size || [...owned].some((id) => !previous.has(id));
      const analysed = await refreshAnalysis(changed);
      if (state.build && (changed || analysed)) renderCandidates();
    } catch {
      state.live = { inGame: false };
      $('liveStatus').dataset.state = 'off';
      $('liveStatus').textContent = 'App not reachable';
    }
  }
  setTimeout(pollLive, LIVE_POLL_MS);
}

function wireControls() {
  $('champion').addEventListener('change', (event) => {
    const champion = Number(event.target.value) || null;
    void select({ champion, lane: '' });
  });
  $('tier').addEventListener('change', (event) => void select({ tier: event.target.value }));
  $('mode').addEventListener('change', (event) => void select({ mode: event.target.value }));
  $('lane').addEventListener('change', (event) => void select({ lane: event.target.value }));
  $('follow').addEventListener('change', (event) => {
    state.follow = event.target.checked;
    state.liveKey = null;
    saveSelection();
    followLive();
  });
  for (const header of $('candidates').querySelectorAll('th[data-sort]')) {
    header.tabIndex = 0;
    const sortBy = () => {
      const key = header.dataset.sort;
      const ascendingFirst = key === 'name' || key === 'slot' || key === 'minute' || key === 'cost';
      state.sortChosen = true;
      state.sort = state.sort.key === key
        ? { key, descending: !state.sort.descending }
        : { key, descending: !ascendingFirst };
      renderCandidates();
    };
    header.addEventListener('click', sortBy);
    header.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); sortBy(); }
    });
  }
  setInterval(showSource, 30000);
}

async function start() {
  try {
    state.options = await getJson('/api/options');
  } catch (error) {
    showMessage(`${error.message} Reload the page to try again.`, true);
    return;
  }
  fillControls();
  restoreSelection();
  showSelection();
  wireControls();
  await loadBuild();
  void pollLive();
}

void start();

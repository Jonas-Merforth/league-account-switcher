const $ = (id) => document.getElementById(id);
const STORE_KEY = 'itemOptimizer.selection';
const LIVE_POLL_MS = 3000;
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
  sort: { key: 'pickRate', descending: true },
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

function winRateCell(row, average) {
  const cell = el('td', {}, [document.createTextNode(percent(row.winRate))]);
  if (average !== null) {
    const delta = row.winRate - average;
    cell.append(el('span', { class: `delta ${delta >= 0 ? 'up' : 'down'}`,
      text: `${delta >= 0 ? '+' : '−'}${Math.abs(delta).toFixed(1)}` }));
  }
  return cell;
}

function renderCandidates() {
  const { build, sort } = state;
  const owned = ownedItems();
  const rows = [...build.candidates].sort((a, b) => {
    const left = a[sort.key] ?? (sort.descending ? -Infinity : Infinity);
    const right = b[sort.key] ?? (sort.descending ? -Infinity : Infinity);
    const order = typeof left === 'string' ? left.localeCompare(right) : left - right;
    return sort.descending ? -order : order;
  });
  const top = Math.max(1, ...rows.map((row) => row.pickRate));
  $('candidates').querySelector('tbody').replaceChildren(...rows.map((row) =>
    el('tr', { class: row.games < THIN_SAMPLE ? 'thin' : null }, [
      el('td', { class: 'left' }, el('div', { class: 'item' }, [
        itemIcon(row.id),
        el('span', { class: 'item-name', text: row.name }),
        owned.has(row.id) && el('span', { class: 'chip', text: 'Owned' })
      ])),
      el('td', { class: 'cost', text: row.cost ? number.format(row.cost) : '–' }),
      winRateCell(row, build.winRate),
      el('td', {}, el('span', { class: 'bar-cell' }, [
        el('span', { class: 'bar' }, el('i', { barWidth: `${Math.min(100, row.pickRate / top * 100).toFixed(1)}%` })),
        document.createTextNode(percent(row.pickRate))
      ])),
      el('td', { text: number.format(row.games), title: row.games < THIN_SAMPLE ? 'Few games: treat the win rate with care' : null }),
      el('td', { text: `${ORDINALS[row.slot - 1] || ''} item` }),
      el('td', { class: row.minute ? null : 'muted', text: row.minute ? `${row.minute} min` : '–' })
    ])));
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

async function pollLive() {
  if (!document.hidden) {
    try {
      const previous = ownedItems();
      state.live = await getJson('/api/live');
      showLiveStatus();
      if (!state.live.inGame) state.liveKey = null;
      followLive();
      const owned = ownedItems();
      if (state.build && (owned.size !== previous.size || [...owned].some((id) => !previous.has(id)))) renderCandidates();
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

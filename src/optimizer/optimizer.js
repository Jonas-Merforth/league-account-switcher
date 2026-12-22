// The page's frame: switches views and keeps an eye on the running game.
import { soundOn, startAlerts } from './alerts.js';
import { ownsLive, startBuilds, state as builds, updateBuilds } from './builds.js';
import { openGames } from './games.js';
import { liveLabel, renderLive } from './live.js';
import { $, clock, getJson, readStored, shared, store } from './ui.js';

const VIEW_KEY = 'itemOptimizer.view';
const LIVE_POLL_MS = 3000;
// The analysis is refreshed every other look at the live game.
const ANALYSIS_EVERY = 2;
const views = [...document.querySelectorAll('.views button')];
let polls = 0;

function showView(name) {
  const known = views.some((button) => button.dataset.view === name) ? name : 'live';
  document.body.dataset.view = known;
  for (const button of views) button.setAttribute('aria-selected', String(button.dataset.view === known));
  store(VIEW_KEY, known);
  if (known === 'games' && shared.options) void openGames();
}

function showLiveStatus() {
  const { live } = shared;
  const pill = $('liveStatus');
  pill.dataset.state = live.inGame ? 'live' : 'off';
  pill.textContent = live.inGame ? [...liveLabel(live), live.gameTime !== null ? clock(live.gameTime) : null].filter(Boolean).join(' \u00b7 ')
    : 'No live game';
}

// Returns whether there is something new to draw.
async function refreshAnalysis(force) {
  const { live } = shared;
  if (!live.inGame || !live.me) {
    const had = shared.analysis !== null;
    shared.analysis = null;
    return had;
  }
  if (!force && shared.analysis && polls++ % ANALYSIS_EVERY) return false;
  const params = new URLSearchParams({ tier: builds.selection.tier });
  if (builds.selection.lane && builds.selection.champion === live.me.championId) params.set('lane', builds.selection.lane);
  try { shared.analysis = await getJson(`/api/analysis?${params}`); } catch { return false; }
  return true;
}

async function poll() {
  // With sound on, a covered page keeps listening during a game.
  if (!document.hidden || (soundOn() && shared.live.inGame)) {
    try {
      const before = ownsLive();
      const wasInGame = shared.live.inGame;
      shared.live = await getJson('/api/live');
      // A finished game joins the list of saved ones.
      if (wasInGame && !shared.live.inGame && document.body.dataset.view === 'games') void openGames(true);
      showLiveStatus();
      const now = ownsLive();
      const changed = now.size !== before.size || [...now].some((id) => !before.has(id));
      const analysed = await refreshAnalysis(changed);
      updateBuilds({ changed, analysed });
    } catch {
      shared.live = { inGame: false };
      $('liveStatus').dataset.state = 'off';
      $('liveStatus').textContent = 'App not reachable';
    }
    renderLive();
  }
  setTimeout(poll, LIVE_POLL_MS);
}

async function start() {
  for (const button of views) button.addEventListener('click', () => showView(button.dataset.view));
  startAlerts();
  showView(readStored(VIEW_KEY));
  try {
    shared.options = await getJson('/api/options');
  } catch (error) {
    for (const id of ['message', 'liveMessage']) {
      $(id).textContent = `${error.message} Reload the page to try again.`;
      $(id).dataset.state = 'error';
    }
    return;
  }
  if (document.body.dataset.view === 'games') void openGames();
  void startBuilds();
  void poll();
}

void start();

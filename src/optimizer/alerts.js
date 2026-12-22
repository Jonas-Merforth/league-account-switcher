// Says when the item to buy changes: the card lights up, a line says what it
// was before, and a short sound plays if you want one.
import { $, readStored, store } from './ui.js';

const STORE_KEY = 'itemOptimizer.sound';
const BANNER_MS = 45_000;
// Right after a purchase the next item is no surprise, so there is no sound.
const QUIET_AFTER_PURCHASE_MS = 8_000;
const state = { last: null, build: null, boughtAt: 0, timer: null, audio: null };

export const soundOn = () => $('sound').checked;

// Two soft notes. Browsers only allow sound after a click on the page.
function chime() {
  try {
    state.audio ??= new AudioContext();
    const { audio } = state;
    void audio.resume();
    [[660, 0], [880, 0.16]].forEach(([frequency, delay]) => {
      const at = audio.currentTime + 0.02 + delay;
      const note = audio.createOscillator();
      const volume = audio.createGain();
      note.type = 'sine';
      note.frequency.value = frequency;
      volume.gain.setValueAtTime(0, at);
      volume.gain.linearRampToValueAtTime(0.14, at + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      note.connect(volume).connect(audio.destination);
      note.start(at);
      note.stop(at + 0.5);
    });
  } catch { /* The highlight still shows. */ }
}

function hide() {
  clearTimeout(state.timer);
  $('pickChanged').classList.add('hidden');
  for (const card of document.querySelectorAll('.pick.changed')) card.classList.remove('changed');
}

// Whether this look at the game holds another answer than the last one.
// Kept apart from the page so it can be tested.
export function pickChange(last, next) {
  if (!next || !last || last.champion !== next.champion) return null;
  return last.id === next.id ? null : { from: last, to: next, bought: next.owned.includes(last.id) };
}

export function watchPick(view, champion) {
  const mark = view?.picks.mark;
  const pick = mark && view.picks[mark.side];
  if (!pick) return;
  const build = view.owned.join();
  if (state.build !== null && build !== state.build) state.boughtAt = Date.now();
  state.build = build;
  const next = { champion, id: pick.id, name: pick.name, owned: view.owned };
  const change = pickChange(state.last, next);
  state.last = next;
  document.title = `${pick.name} \u00b7 Item Optimizer`;
  if (!change) return;
  hide();
  const quiet = Date.now() - state.boughtAt < QUIET_AFTER_PURCHASE_MS;
  $('pickChanged').textContent = change.bought ? `Next up: ${pick.name}.` : `Changed: ${pick.name} is now better than ${change.from.name}. ${pick.reasons[0] ?? ''}`;
  $('pickChanged').classList.remove('hidden');
  document.querySelector('.pick.marked')?.classList.add('changed');
  state.timer = setTimeout(hide, BANNER_MS);
  if (soundOn() && !quiet) chime();
}

export function forgetPick() {
  if (!state.last) return;
  Object.assign(state, { last: null, build: null, boughtAt: 0 });
  document.title = 'Item Optimizer';
  hide();
}

export function startAlerts() {
  $('sound').checked = readStored(STORE_KEY) === true;
  $('sound').addEventListener('change', () => {
    store(STORE_KEY, soundOn());
    if (soundOn()) chime();
  });
  // A page that was reloaded needs one click before it may make a sound.
  document.addEventListener('pointerdown', () => { if (soundOn()) { state.audio ??= new AudioContext(); void state.audio.resume(); } }, { once: true });
}

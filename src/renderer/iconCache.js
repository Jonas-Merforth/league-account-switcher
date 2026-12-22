// Champion portraits and item icons, requested once and shown as soon as they
// arrive. Until then, or when League has never been open, letters stand in.
const known = { champions: new Map(), items: new Map() };
const asked = { champions: new Map(), items: new Map() };
const waiting = { champions: new Set(), items: new Set() };
const RETRY_MS = 20_000;
let queued = false;
let listener = null;

export function onIcons(callback) { listener = callback; }

async function flush() {
  queued = false;
  const request = { champions: [...waiting.champions], items: [...waiting.items] };
  waiting.champions.clear();
  waiting.items.clear();
  let icons = null;
  try { icons = await globalThis.window?.api?.getDamageIcons?.(request); } catch { /* Letters stay. */ }
  let added = false;
  for (const kind of ['champions', 'items']) {
    for (const [key, url] of Object.entries(icons?.[kind] || {})) {
      if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) continue;
      known[kind].set(key, url);
      added = true;
    }
  }
  if (added) listener?.();
}

// True when an icon that did not come may be asked for again. A finished game
// does not change, so the page has to draw once more for that.
export function iconsDue() {
  let due = false;
  for (const kind of ['champions', 'items']) {
    for (const [key, at] of asked[kind]) {
      if (known[kind].has(key) || Date.now() - at <= RETRY_MS) continue;
      asked[kind].delete(key);
      due = true;
    }
  }
  return due;
}

function icon(kind, key) {
  const url = known[kind].get(String(key));
  if (url || !key) return url ?? null;
  const last = asked[kind].get(String(key));
  if (last === undefined || Date.now() - last > RETRY_MS) {
    asked[kind].set(String(key), Date.now());
    waiting[kind].add(key);
    if (!queued) { queued = true; queueMicrotask(flush); }
  }
  return null;
}

export const championIcon = (name) => icon('champions', name);
export const itemIcon = (id) => icon('items', Number(id));

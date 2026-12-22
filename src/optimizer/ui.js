// Small helpers every view of the page shares.
export const $ = (id) => document.getElementById(id);

// What the app told the page once: champions, icons, roles and rank brackets.
export const shared = { options: null, live: { inGame: false }, analysis: null };

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    // The page's content policy refuses style attributes, not style properties.
    else if (key === 'barWidth') node.style.width = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'on') for (const [name, handler] of Object.entries(value)) node.addEventListener(name, handler);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

export async function getJson(path) {
  const response = await fetch(path, { cache: 'no-store' });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || 'The app did not answer.');
  return body;
}

export function itemIcon(id, size = 30, title = '') {
  const image = el('img', { src: `${shared.options.itemIcons}${id}.png`, alt: title, title: title || null, loading: 'lazy', width: size, height: size, class: 'item-icon' });
  image.addEventListener('error', () => image.replaceWith(el('span', { class: 'icon item-icon', title: title || null })), { once: true });
  return image;
}

export function championIcon(name, size = 28) {
  const champion = shared.options.champions.find((entry) => entry.name === name);
  if (!champion) return el('span', { class: 'icon champion-icon' });
  const image = el('img', { src: `${shared.options.championIcons}${champion.alias}.png`, alt: '', loading: 'lazy', width: size, height: size, class: 'champion-icon' });
  image.addEventListener('error', () => image.replaceWith(el('span', { class: 'icon champion-icon' })), { once: true });
  return image;
}

export const number = new Intl.NumberFormat('en-US');
export const gold = (amount) => `${number.format(Math.round(amount))} g`;
export const percent = (value) => `${value.toFixed(1)}%`;
export const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
export const signed = (fraction, digits = 1) => `${fraction >= 0 ? '+' : '\u2212'}${Math.abs(fraction * 100).toFixed(digits)}%`;
export const whole = (fraction) => signed(fraction, 0);
export const laneLabel = (lane) => shared.options.lanes.find((entry) => entry.id === lane)?.label || '';

export function ago(time) {
  const minutes = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

// Settings live in the browser. Private windows may refuse storage.
export function readStored(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
export function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* The page works without it. */ }
}

// Redraws a list only when its data changed, so hover, focus and opened rows
// survive the regular refresh.
const drawn = new WeakMap();
export function redraw(node, data, build) {
  const key = JSON.stringify(data);
  if (drawn.get(node) === key) return false;
  drawn.set(node, key);
  // Focus stays on the same thing when the list around it is rebuilt.
  const focused = node.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  node.replaceChildren(...[].concat(build()).filter(Boolean));
  if (focused) node.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  return true;
}

import { championIcon, itemIcon } from './iconCache.js';

// Small helpers shared by the Live Stats views.
export const TYPES = ['physical', 'magic', 'true'];
export const TYPE_NAMES = { physical: 'Physical', magic: 'Magic', true: 'True' };

export function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Makes a node look like another one and keeps every part that stays the same,
// so clicks, focus and tooltips survive the refresh every second.
export function morph(from, to) {
  if (from.nodeName !== to.nodeName || from.childNodes.length !== to.childNodes.length) {
    from.replaceWith(to);
    return;
  }
  if (from.nodeType === Node.TEXT_NODE) {
    if (from.data !== to.data) from.data = to.data;
    return;
  }
  for (const { name } of [...from.attributes]) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of [...to.attributes]) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  const next = [...to.childNodes];
  [...from.childNodes].forEach((child, index) => morph(child, next[index]));
}

// The same for a list of children.
export function morphChildren(box, nodes) {
  if (box.childNodes.length !== nodes.length) { box.replaceChildren(...nodes); return; }
  [...box.childNodes].forEach((child, index) => morph(child, nodes[index]));
}

function initials(name) {
  const words = name.split(/[\s.'’&,]+/).filter(Boolean);
  if (words.length > 1) return (words[0][0] + words[1][0]).toUpperCase();
  return name.slice(0, 2).replace(/^./, (letter) => letter.toUpperCase());
}

function picture(url) {
  const image = element('img');
  image.src = url;
  image.alt = '';
  image.draggable = false;
  return image;
}

// A portrait, or two letters until it is loaded.
export function championBadge(name, className = 'damage-slot') {
  const badge = element('span', className);
  badge.dataset.group = 'enemy';
  const url = championIcon(name);
  if (!url) { badge.textContent = initials(name); return badge; }
  badge.classList.add('has-icon');
  badge.append(picture(url));
  return badge;
}

// Swaps a badge's glyph for the item's icon once it is loaded.
export function showItemIcon(badge, id) {
  const url = id ? itemIcon(id) : null;
  if (!url) return false;
  badge.replaceChildren(picture(url));
  badge.classList.add('has-icon');
  return true;
}

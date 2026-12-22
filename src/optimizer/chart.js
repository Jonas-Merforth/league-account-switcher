// A small line chart for the trends: two lines, a crosshair with the values,
// and purchases marked along the bottom. No libraries, drawn as SVG.
import { clock, el, itemIcon, number } from './ui.js';

const NS = 'http://www.w3.org/2000/svg';
const WIDTH = 520;
const HEIGHT = 170;
const PAD = { left: 44, right: 14, top: 10, bottom: 24 };

function svg(tag, attributes = {}, children = []) {
  const node = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  for (const child of [].concat(children)) if (child) node.append(child);
  return node;
}

// Round numbers for the axis: 1, 2 or 5 times a power of ten.
export function niceStep(max, count = 3) {
  const raw = max / count;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  return [1, 2, 5, 10].map((factor) => factor * power).find((step) => step >= raw) ?? 10 * power;
}

// `series`: [{ name, tone, values }], `times` in seconds, `marks`: [{ time, id, name }].
export function lineChart({ title, note, series, times, format = (value) => number.format(Math.round(value)), marks = [] }) {
  const top = Math.max(1, ...series.flatMap((line) => line.values.filter((value) => value !== null)));
  const step = niceStep(top);
  const max = Math.ceil(top / step) * step;
  const [start, end] = [times[0], times.at(-1)];
  const x = (time) => PAD.left + (time - start) / Math.max(1, end - start) * (WIDTH - PAD.left - PAD.right);
  const y = (value) => HEIGHT - PAD.bottom - value / max * (HEIGHT - PAD.top - PAD.bottom);
  const grid = [];
  for (let value = 0; value <= max + step / 2; value += step) {
    grid.push(svg('line', { x1: PAD.left, x2: WIDTH - PAD.right, y1: y(value), y2: y(value), class: value ? 'grid-line' : 'axis-line' }));
    const label = svg('text', { x: PAD.left - 7, y: y(value) + 4, class: 'axis-text', 'text-anchor': 'end' });
    label.textContent = value >= 10_000 ? `${Math.round(value / 100) / 10}K` : number.format(value);
    grid.push(label);
  }
  const minutes = Math.max(1, Math.ceil((end - start) / 60 / 6));
  for (let minute = Math.ceil(start / 60 / minutes) * minutes; minute * 60 <= end; minute += minutes) {
    const label = svg('text', { x: x(minute * 60), y: HEIGHT - 6, class: 'axis-text', 'text-anchor': 'middle' });
    label.textContent = `${minute} min`;
    grid.push(label);
  }
  const lines = series.map((line) => {
    let path = '';
    let pen = false;
    line.values.forEach((value, index) => {
      if (value === null) { pen = false; return; }
      path += `${pen ? 'L' : 'M'}${x(times[index]).toFixed(1)} ${y(value).toFixed(1)}`;
      pen = true;
    });
    return svg('path', { d: path, class: `line ${line.tone}` });
  });
  const bought = marks.filter((mark) => mark.time >= start && mark.time <= end).map((mark) =>
    svg('line', { x1: x(mark.time), x2: x(mark.time), y1: PAD.top, y2: HEIGHT - PAD.bottom, class: 'buy-line' }));
  const cross = svg('line', { y1: PAD.top, y2: HEIGHT - PAD.bottom, class: 'cross hidden' });
  const dots = series.map((line) => svg('circle', { r: 4, class: `dot ${line.tone} hidden` }));
  const plot = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, class: 'chart', role: 'img', tabindex: 0,
    'aria-label': `${title}. ${series.map((line) => `${line.name}: ${format(line.values.filter((value) => value !== null).at(-1) ?? 0)} at the end`).join(', ')}` },
  [...grid, ...bought, ...lines, cross, ...dots]);
  const tip = el('div', { class: 'tip hidden', role: 'status' });
  const frame = el('div', { class: 'chart-frame' }, [plot, tip]);
  let at = times.length - 1;
  const show = (index) => {
    at = Math.max(0, Math.min(times.length - 1, index));
    const px = x(times[at]);
    cross.classList.remove('hidden');
    cross.setAttribute('x1', px);
    cross.setAttribute('x2', px);
    series.forEach((line, order) => {
      const value = line.values[at];
      dots[order].classList.toggle('hidden', value === null);
      if (value === null) return;
      dots[order].setAttribute('cx', px);
      dots[order].setAttribute('cy', y(value));
    });
    tip.replaceChildren(el('small', { text: clock(times[at]) }), ...series.map((line) => el('p', {}, [el('i', { class: `key ${line.tone}` }),
      el('b', { text: line.values[at] === null ? '\u2013' : format(line.values[at]) }), el('span', { text: line.name })])));
    tip.classList.remove('hidden');
    tip.classList.toggle('flip', px > WIDTH * 0.6);
    tip.style.left = `${px / WIDTH * 100}%`;
  };
  const hide = () => { cross.classList.add('hidden'); tip.classList.add('hidden'); for (const dot of dots) dot.classList.add('hidden'); };
  plot.addEventListener('pointermove', (event) => {
    const box = plot.getBoundingClientRect();
    const time = start + ((event.clientX - box.left) / box.width * WIDTH - PAD.left) / (WIDTH - PAD.left - PAD.right) * (end - start);
    let nearest = 0;
    times.forEach((value, index) => { if (Math.abs(value - time) < Math.abs(times[nearest] - time)) nearest = index; });
    show(nearest);
  });
  plot.addEventListener('pointerleave', hide);
  plot.addEventListener('focus', () => show(at));
  plot.addEventListener('blur', hide);
  plot.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    show(at + (event.key === 'ArrowRight' ? 1 : -1));
  });
  const icons = marks.filter((mark) => mark.time >= start && mark.time <= end).map((mark) => {
    const node = el('span', { class: 'buy-mark', title: `${mark.name} at ${clock(mark.time)}` }, itemIcon(mark.id, 18, mark.name));
    node.style.left = `${x(mark.time) / WIDTH * 100}%`;
    return node;
  });
  return el('figure', { class: 'trend' }, [
    el('figcaption', {}, [el('b', { text: title }), note && el('span', { class: 'sub', text: note }),
      el('span', { class: 'legend' }, series.map((line) => el('span', {}, [el('i', { class: `key ${line.tone}` }), document.createTextNode(line.name)])))]),
    frame, icons.length > 0 && el('div', { class: 'buys' }, icons)
  ]);
}

// Damage per minute between two running totals, averaged over two minutes.
function perMinute(points, key, school) {
  return points.map((point, index) => {
    let from = index;
    while (from > 0 && point.t - points[from - 1].t <= 125) from--;
    const seconds = point.t - points[from].t;
    return seconds >= 20 ? Math.max(0, (point[key][school] - points[from][key][school]) / seconds * 60) : null;
  });
}

// The three trends: what hits you, how tough the enemies are, how you hit.
export function trendCharts(points, marks = []) {
  if (!points || points.length < 5) return [];
  const times = points.map((point) => point.t);
  const average = (at) => points.map((point) => {
    // Enemies that were not seen yet have no number.
    const known = point.enemies.map((enemy) => enemy[at]).filter((value) => Number.isFinite(value));
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
  });
  return [
    lineChart({ title: 'Damage you take', note: 'per minute', times, marks, series: [
      { name: 'Physical', tone: 'physical', values: perMinute(points, 'taken', 0) }, { name: 'Magic', tone: 'magic', values: perMinute(points, 'taken', 1) }] }),
    lineChart({ title: 'Enemy resistances', note: 'average of the team', times, marks, series: [
      { name: 'Armor', tone: 'physical', values: average(1) }, { name: 'Magic Resist', tone: 'magic', values: average(2) }] }),
    lineChart({ title: 'Damage you deal', note: 'per minute, to champions', times, marks, series: [
      { name: 'Physical', tone: 'physical', values: perMinute(points, 'dealt', 0) }, { name: 'Magic', tone: 'magic', values: perMinute(points, 'dealt', 1) }] })
  ];
}

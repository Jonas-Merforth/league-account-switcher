// Column layout of the Live Stats cards. Pure and browser-safe.
//
// Cards keep the column they are in while live data changes their height, so
// nothing jumps around during a game. Every column count remembers its own
// arrangement: what you drag into place on the second screen stays there.

export const MIN_COLUMN_WIDTH = 400;
export const COLUMN_GAP = 12;
export const MAX_COLUMNS = 4;

export function columnCount(width, { min = MIN_COLUMN_WIDTH, gap = COLUMN_GAP, max = MAX_COLUMNS } = {}) {
  if (!(width > 0)) return 1;
  return Math.max(1, Math.min(max, Math.floor((width + gap) / (min + gap))));
}

const known = (columns, ids) => {
  const seen = new Set();
  return columns.map((column) => (Array.isArray(column) ? column : [])
    .filter((id) => ids.includes(id) && !seen.has(id) && seen.add(id)));
};

// Cards a saved arrangement does not know yet go below the card they follow
// by default, in whatever column that card is now.
function withMissing(columns, defaults) {
  const result = columns.map((column) => [...column]);
  const has = (id) => result.some((column) => column.includes(id));
  defaults.forEach((column, index) => column.forEach((id, position) => {
    if (has(id)) return;
    const previous = column.slice(0, position).reverse().find(has);
    const target = previous ? result.find((list) => list.includes(previous)) : result[Math.min(index, result.length - 1)];
    target.splice(previous ? target.indexOf(previous) + 1 : 0, 0, id);
  }));
  return result;
}

// Fills the columns from left to right, so the order still reads top to bottom.
export function splitOrder(order, count, weights = {}) {
  const weight = (id) => weights[id] ?? 1;
  const total = order.reduce((sum, id) => sum + weight(id), 0);
  const columns = Array.from({ length: count }, () => []);
  let used = 0;
  let index = 0;
  for (const id of order) {
    // Move on once a card would sit mostly past this column's share.
    while (index < count - 1 && columns[index].length && used + weight(id) / 2 > (total * (index + 1)) / count) index++;
    columns[index].push(id);
    used += weight(id);
  }
  return columns;
}

// The arrangement for one column count: the saved one, or the default for
// that count, or a customized single-column order spread over the columns.
export function columnsFor(count, { defaults, saved, order, weights } = {}) {
  const fallback = defaults[count] ?? [defaults[1][0]];
  const ids = defaults[1][0];
  const own = saved?.[count];
  if (Array.isArray(own) && own.length === count && own.some((column) => Array.isArray(column) && column.length)) {
    return withMissing(known(own, ids), fallback);
  }
  const customized = Array.isArray(order) && order.length > 0 && order.some((id, index) => id !== ids[index]);
  if (customized) return count === 1 ? [order] : splitOrder(order, count, weights);
  return fallback.map((column) => [...column]);
}

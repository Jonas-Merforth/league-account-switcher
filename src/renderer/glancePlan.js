// Which boards the Compact view shows, in how many columns and at what text
// size. A bigger window gets more boards first and bigger text second. Every
// board has a fixed height in em, so the plan depends on the window and the
// class, never on live numbers, and nothing moves during a game. What does not
// fit the first screen follows below it. Pure.
const GAP = 0.65;
// The next board looks in at the bottom edge, so it is clear that there is more.
const PEEK = 2.4;
// The rows of the first board can get this much tighter.
const FIRST_SLACK = 3;
const MAX_FONT = 22;
// Side by side, text has to be a bit larger to stay easy to scan.
const MIN_FONT = { single: 12.2, columns: 13.4 };
// Narrower than this, names and bars get cramped.
const MIN_COLUMN = 29.5;
// Four numbers in one row need more, or they are cut.
const MIN_SINGLE = 34.3;
// From this width a board has room for a few more numbers per row.
const ROOMY_COLUMN = 36;
const MAX_COLUMNS = 4;
const STEP = 4.35;
const OBJECTIVES = 2.6;

// Heights in em: a title and five rows for most.
export const BOARD_HEIGHTS = { tiles: 7.2, tilesStacked: 15, enemies: 17.4, team: 15, defense: 12.8, fight: 12.4, gold: 15.6, ranks: 11, sources: 14, threat: 15, healing: 15 };

// What matters most comes first. What does not fit comes below the first screen.
const ORDER = {
  tank: ['enemies', 'defense', 'fight', 'gold', 'team', 'ranks', 'threat', 'sources', 'healing'],
  bruiser: ['enemies', 'defense', 'fight', 'team', 'gold', 'ranks', 'threat', 'sources', 'healing'],
  enchanter: ['team', 'enemies', 'gold', 'fight', 'healing', 'ranks', 'threat', 'sources'],
  other: ['enemies', 'team', 'fight', 'gold', 'sources', 'ranks', 'threat', 'healing']
};
export const boardOrder = (role) => ORDER[role] ?? ORDER.other;

// The split with the most even columns. Among equals, the more important a
// board is, the higher up it sits. New columns open from left to right, so the
// most important boards end up next to the advice.
function arrange(boards, count, heights) {
  const ends = [heights.next + GAP + (count > 1 ? heights.tilesStacked : heights.tiles), ...new Array(count - 1).fill(0)];
  const place = [];
  let best = null;
  const fill = (at, depth, open) => {
    const tallest = Math.max(...ends);
    if (best && tallest > best.tallest + 0.01) return;
    if (at === boards.length) {
      if (open === count && (!best || tallest < best.tallest - 0.01 || depth < best.depth)) best = { tallest, depth, place: [...place] };
      return;
    }
    for (let column = 0; column < Math.min(count, open + 1); column++) {
      const before = ends[column];
      const top = before ? before + GAP : 0;
      ends[column] = top + heights[boards[at]];
      place[at] = column;
      fill(at + 1, depth + top * (boards.length - at), Math.max(open, column + 1));
      ends[column] = before;
    }
  };
  fill(0, 0, 1);
  if (!best) return null;
  const columns = Array.from({ length: count }, () => []);
  columns[0].push('next', 'tiles');
  boards.forEach((id, at) => columns[best.place[at]].push(id));
  return { columns, tallest: best.tallest };
}

export function planGlance({ width, height, boards = [], objectives = false }) {
  if (!(width > 0) || !(height > 0)) return null;
  let fallback = null;
  // Room for three lines of advice is kept free. Tiny windows make do with fewer.
  for (const steps of [3, 2, 1]) {
    const heights = { ...BOARD_HEIGHTS, next: steps * STEP + (steps - 1) * 0.5 + (objectives ? OBJECTIVES + 0.5 : 0) };
    for (let kept = boards.length; kept >= Math.min(1, boards.length); kept--) {
      let best = null;
      for (let count = 1; count <= Math.min(MAX_COLUMNS, kept + 1); count++) {
        const wide = count > 1 ? width / (count * MIN_COLUMN + (count - 1) * GAP)
          : Math.min(width / MIN_COLUMN, Math.max(MIN_FONT.single, width / MIN_SINGLE));
        if (count > 1 && wide < MIN_FONT.columns) break;
        const split = arrange(boards.slice(0, kept), count, heights);
        if (!split) continue;
        const peek = kept > 1 && kept < boards.length ? PEEK : 0;
        const font = Math.min(MAX_FONT, height / (split.tallest + peek), wide);
        // Nearly the same size in fewer columns leaves more room per board.
        if (!best || font > best.font * 1.08) best = { columns: split.columns, tallest: split.tallest, font, steps, rest: spread(boards.slice(kept), count) };
      }
      if (!best) continue;
      // The fallback scrolls anyway, so all the advice can stay.
      if (kept <= 1) fallback ??= best;
      const least = best.columns.length > 1 ? MIN_FONT.columns : MIN_FONT.single;
      // The last board gives way a little before a line of advice is left out.
      if (best.font >= least * (kept <= 1 ? 0.95 : 1)) return finish({ ...best, font: Math.max(least, best.font) }, width, height);
    }
  }
  // The smallest window keeps readable text and scrolls from the start.
  return fallback && { ...finish({ ...fallback, font: MIN_FONT.single }, width, height), scroll: true, peek: 0 };
}

// The boards below the first screen, each in the column that is shortest so far.
function spread(boards, count) {
  const columns = Array.from({ length: count }, () => []);
  const ends = new Array(count).fill(0);
  for (const id of boards) {
    const column = ends.indexOf(Math.min(...ends));
    columns[column].push(id);
    ends[column] += BOARD_HEIGHTS[id] + GAP;
  }
  return columns;
}

function finish({ columns, tallest, font, steps, rest }, width, height) {
  const column = (width / font - (columns.length - 1) * GAP) / columns.length;
  const more = rest.some((ids) => ids.length);
  const peek = more ? Math.max(0, Math.min(PEEK, height / font - tallest + FIRST_SLACK)) : 0;
  return { columns, rest: more ? rest : [], font: Math.floor(font * 20) / 20, steps, peek, roomy: column >= ROOMY_COLUMN, scroll: false };
}

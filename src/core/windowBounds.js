import fs from 'node:fs';
import path from 'node:path';

// Remembers where the window was, so Live Stats comes back on the second
// screen. A position on a screen that is no longer connected is ignored.
export const WINDOW_BOUNDS_FILE = 'window-bounds.json';
const MIN_VISIBLE = 80;

const whole = (value) => Number.isFinite(value) ? Math.round(value) : null;

export function normalizeBounds(input, { minWidth = 420, minHeight = 520 } = {}) {
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((key) => whole(input?.[key]));
  if ([x, y, width, height].includes(null) || width > 20_000 || height > 20_000) return null;
  return { x, y, width: Math.max(minWidth, width), height: Math.max(minHeight, height), maximized: !!input.maximized };
}

// Enough of the title bar has to be on a connected screen to grab it.
export function visibleOn(bounds, workAreas) {
  return workAreas.some((area) => {
    const width = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x);
    const top = bounds.y >= area.y - 8 && bounds.y <= area.y + area.height - MIN_VISIBLE;
    return width >= MIN_VISIBLE && top;
  });
}

export function loadWindowBounds(directory, workAreas, limits) {
  try {
    const bounds = normalizeBounds(JSON.parse(fs.readFileSync(path.join(directory, WINDOW_BOUNDS_FILE), 'utf8')), limits);
    return bounds && visibleOn(bounds, workAreas) ? bounds : null;
  } catch { return null; }
}

export function saveWindowBounds(directory, bounds) {
  const value = normalizeBounds(bounds);
  if (!value) return false;
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, WINDOW_BOUNDS_FILE), JSON.stringify(value));
    return true;
  } catch { return false; }
}

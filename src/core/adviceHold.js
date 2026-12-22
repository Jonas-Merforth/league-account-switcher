// Fights change resistances for seconds at a time, and an advice line that
// flips along can't be read on a second screen. A different headline has to
// hold for 30 seconds, unless the player just bought something. The numbers in
// a line that stays only move once they are off by two points.
export const ADVICE_HOLD_SECONDS = 30;
export const ADVICE_PURCHASE_SECONDS = 3;
export const ADVICE_NUMBER_STEP = 0.02;

const sameFigures = (shown, next) => Array.isArray(shown) && Array.isArray(next) && shown.length === next.length &&
  shown.every((value, index) => Math.abs(value - next[index]) < ADVICE_NUMBER_STEP);

export class AdviceHold {
  constructor() { this.reset(); }
  reset() {
    this.shown = null;
    this.waiting = null;
    this.items = null;
    this.boughtAt = -Infinity;
  }
  // `items` identifies the build. Wards, potions and moved items are not part of it.
  settle(now, advice, items = '') {
    if (!Number.isFinite(now)) return advice;
    if (this.items !== null && items !== this.items) this.boughtAt = now;
    this.items = items;
    const id = advice ? `${advice.kind}|${advice.title}` : null;
    const bought = now - this.boughtAt <= ADVICE_PURCHASE_SECONDS;
    if (this.shown && id !== null && id === this.shown.id && !bought && now >= this.shown.at && sameFigures(this.shown.advice.figures, advice.figures)) {
      this.waiting = null;
      return this.shown.advice;
    }
    if (!this.shown || id === this.shown.id || now < this.shown.at || bought) {
      this.shown = { id, advice, at: now };
      this.waiting = null;
      return advice;
    }
    if (this.waiting?.id !== id) this.waiting = { id, since: now };
    if (now - this.waiting.since < ADVICE_HOLD_SECONDS) return this.shown.advice;
    this.shown = { id, advice, at: now };
    this.waiting = null;
    return advice;
  }
}

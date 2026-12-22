// Build statistics for the other nine players. They only add to the page, so
// nothing waits for them: they load in the background, two at a time.

const PARALLEL = 2;
const RETRY_MS = 5 * 60 * 1000;

export class SquadBuilds {
  constructor(builds, { now = Date.now } = {}) {
    this.builds = builds;
    this.now = now;
    this.loaded = new Map();
    this.queue = [];
    this.running = 0;
  }
  // The build when it is there, else null while it is on its way.
  get(player, { mode, tier }) {
    if (!player?.championId || !player.alias) return null;
    const lane = mode === 'aram' ? null : player.lane;
    const key = `${player.championId}|${mode}|${lane || ''}|${tier}`;
    const entry = this.loaded.get(key);
    if (entry && (entry.build || entry.pending || this.now() - entry.at < RETRY_MS)) return entry.build;
    this.loaded.set(key, { build: null, pending: true, at: this.now() });
    this.queue.push({ key, request: { championId: player.championId, alias: player.alias, lane, mode, tier } });
    this.next();
    return null;
  }
  next() {
    while (this.running < PARALLEL && this.queue.length) {
      const { key, request } = this.queue.shift();
      this.running++;
      Promise.resolve().then(() => this.builds.get(request)).catch(() => null).then((build) => {
        this.running--;
        this.loaded.set(key, { build: build ?? null, pending: false, at: this.now() });
        this.next();
      });
    }
  }
}

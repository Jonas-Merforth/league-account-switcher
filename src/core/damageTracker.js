const TYPES = ['physical', 'magic', 'true', 'unknown'];
const TARGETS = ['champion', 'neutral', 'dummy', 'unclassified'];
export const DEFAULT_FIGHT_GAP = 10;
const ESTIMATED_RECAP_LIMIT = 45;

// League counts the damage each hit reports, including overkill.
function summarize(events, duration) {
  const types = Object.fromEntries(TYPES.map((type) => [type, 0]));
  const sources = new Map();
  let total = 0;
  let hits = 0;
  for (const e of events) {
    hits++;
    total += e.amount;
    if (!e.amount) continue;
    if (e.schools) {
      for (const [type, value] of Object.entries(e.schools)) types[type] += value;
    } else types[e.damageType] += e.amount;
    const key = e.ability || 'Unknown source';
    sources.set(key, (sources.get(key) || 0) + e.amount);
  }
  return { total, dps: duration > 0 ? total / duration : null, duration, hits, types,
    sources: [...sources].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount) };
}

// Damage split by the other side of each hit (attacker or target) and school.
function splitByParty(events, duration, partyOf, kindOf) {
  const types = Object.fromEntries(TYPES.map((type) => [type, 0]));
  const parties = new Map();
  let total = 0;
  let hits = 0;
  for (const e of events) {
    if (!e.amount) continue;
    hits++;
    total += e.amount;
    const id = partyOf(e);
    let party = parties.get(id);
    if (!party) {
      party = { id, kind: kindOf(e), amount: 0, hits: 0, attack: 0, types: Object.fromEntries(TYPES.map((type) => [type, 0])) };
      parties.set(id, party);
    }
    party.amount += e.amount;
    party.hits++;
    // Incoming hits say whether they were basic attacks.
    if (e.attack) party.attack += e.amount;
    for (const [type, value] of e.schools ? Object.entries(e.schools) : [[e.damageType, e.amount]]) {
      types[type] += value;
      party.types[type] += value;
    }
  }
  return { total, dps: duration > 0 ? total / duration : null, duration, hits, types,
    parties: [...parties.values()].sort((a, b) => b.amount - a.amount) };
}

// Aggregate normalized damage events by target, interval and source.
export class DamageTracker {
  constructor({ fightGap = DEFAULT_FIGHT_GAP, maxEvents = 200000 } = {}) {
    this.maxEvents = maxEvents;
    this.setFightGap(fightGap);
    this.reset();
  }
  reset({ gameId = null, startedAt = 0 } = {}) {
    if (!Number.isFinite(startedAt) || startedAt < 0) throw new Error('Invalid tracking start');
    this.gameId = gameId; this.startedAt = startedAt;
    this.events = []; this.ids = new Set(); this.lastTime = startedAt;
  }
  setFightGap(seconds) {
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 60) throw new Error('Fight pause must be 1–60 seconds');
    this.fightGap = seconds;
  }
  add(event) {
    if (!event || typeof event.id !== 'string' || !event.id || event.id.length > 200 ||
        typeof event.sourceId !== 'string' || !event.sourceId ||
        !Number.isFinite(event.time) || event.time < this.startedAt ||
        !Number.isFinite(event.amount) || event.amount < 0 ||
        !(event.schools ? validSchools(event.schools, event.amount) : TYPES.includes(event.damageType)) ||
        (event.ability != null && (typeof event.ability !== 'string' || event.ability.length > 200))) {
      throw new Error('Invalid damage event');
    }
    if (!TARGETS.includes(event.targetKind) || (event.amount === 0 && !event.incoming) || this.ids.has(event.id)) return false;
    if (event.time < this.lastTime) throw new Error('Damage events must be ordered by game time');
    if (this.events.length >= this.maxEvents) throw new Error('Damage event limit reached; coverage is incomplete');
    this.ids.add(event.id); this.lastTime = event.time;
    this.events.push({ ...event, schools: event.schools ? { ...event.schools } : undefined });
    return true;
  }
  snapshot({ sourceId, now, target = 'all', targetKinds, fightTarget = target, deathRecap,
    nextFightAfter, estimateRecap = false, fightMarkers = [] }) {
    if (!Number.isFinite(now) || now < this.lastTime) throw new Error('Invalid game clock');
    const validTargets = ['all', 'combat', ...TARGETS];
    if (!validTargets.includes(target) || !validTargets.includes(fightTarget)) throw new Error('Invalid target filter');
    const playerEvents = this.events.filter((e) => !e.incoming && e.sourceId === sourceId);
    const kindOf = (event) => targetKinds?.get(event.targetId) ?? event.targetKind;
    const eventsFor = (scope) => scope === 'all' ? playerEvents : playerEvents.filter((event) => {
      const kind = kindOf(event);
      return kind === scope || (scope === 'combat' && ['champion', 'neutral'].includes(kind));
    });
    const eligible = eventsFor(target);
    const fightEvents = fightTarget === target ? eligible : eventsFor(fightTarget);
    const fightActivity = estimateRecap ? this.events.filter((e) => e.incoming
      ? String(e.targetId) === sourceId && targetKinds?.get(Number(e.sourceId)) === 'champion'
      : e.sourceId === sourceId && kindOf(e) === 'champion') : fightEvents;
    // Match the recap window against packet timestamps. Game-clock samples are
    // only needed for the rolling and estimated fight intervals.
    const deathAt = deathRecap?.time ?? -Infinity;
    const resumeAfter = Math.max(deathAt, nextFightAfter ?? -Infinity);
    if (estimateRecap && fightMarkers.length) {
      for (const marker of fightMarkers) {
        if (marker.time >= this.startedAt && marker.time <= now) fightActivity.push(marker);
      }
      // Marker times come from the server, while measured hits use the sampled
      // game clock. Preserve the respawn boundary when the clocks differ.
      fightActivity.sort((a, b) => Number(a.packetTime > resumeAfter) - Number(b.packetTime > resumeAfter) ||
        a.time - b.time);
    }
    const recapIsLatest = deathRecap && !fightActivity.some((e) => e.packetTime > resumeAfter);
    let recap = null;
    if (recapIsLatest) {
      const recapStart = deathAt - deathRecap.duration * 1000;
      const recapEvents = fightEvents.filter((e) => e.packetTime >= recapStart && e.packetTime <= deathAt);
      recap = summarize(recapEvents, deathRecap.duration);
      const { schools: recapSchools, displayTypes } = deathRecap;
      if (recapSchools) {
        const schools = Object.entries(recapSchools);
        const total = schools.reduce((amount, [, value]) => amount + value, 0);
        const sourcesMatch = schools.every(([type, value]) => Math.abs(recap.types[type] - value) < 0.05) &&
          recap.types.unknown === 0;
        recap = { total, dps: deathRecap.duration > 0 ? total / deathRecap.duration : null,
          duration: deathRecap.duration, types: recapSchools, fromDeathRecap: true,
          ...(displayTypes && { displayTotal: Object.values(displayTypes).reduce((sum, value) => sum + value, 0), displayTypes }),
          sources: sourcesMatch ? recap.sources : [], sourcesUnavailable: !sourcesMatch };
      }
    }
    const fights = [];
    for (const event of fightActivity) {
      let fight = fights.at(-1);
      if (!fight || event.time - fight.end >= this.fightGap ||
          (event.packetTime > resumeAfter && fight.lastPacketTime <= resumeAfter)) {
        fight = { start: event.time, end: event.time, events: [] }; fights.push(fight);
      }
      fight.end = event.time;
      if (!event.incoming && event.amount !== undefined) fight.events.push(event);
      fight.lastPacketTime = event.packetTime;
    }
    const last30 = eligible.filter((e) => e.time > now - 30);
    // League's damage taken counts every source, whatever the target filter.
    // Attacker IDs are hero object IDs when the attacker is a champion.
    const attackerKind = (event) => targetKinds?.get(Number(event.sourceId)) ?? 'unclassified';
    const received = this.events.filter((e) => e.incoming && String(e.targetId) === sourceId);
    const { parties: attackers, ...taken } = splitByParty(received, now - this.startedAt, (e) => e.sourceId, attackerKind);
    // The player's damage by target follows the target filter, like the totals.
    const { parties: targets, ...dealt } = splitByParty(eligible, now - this.startedAt, (e) => String(e.targetId), kindOf);
    return { gameId: this.gameId, startedAt: this.startedAt, partial: this.startedAt > 0,
      incoming: { ...taken, attackers },
      dealt: { ...dealt, targets },
      observedHits: playerEvents.length,
      unclassifiedHits: playerEvents.filter((e) => kindOf(e) === 'unclassified').length,
      total: summarize(eligible, now - this.startedAt),
      last30: summarize(last30, Math.min(30, now - this.startedAt)),
      deathRecap: recap,
      fights: fights.map((f) => {
        const active = now - f.end < this.fightGap;
        const end = estimateRecap ? Math.min(now, f.end + this.fightGap) : f.end;
        const start = estimateRecap ? Math.max(f.start, end - ESTIMATED_RECAP_LIMIT) : f.start;
        const events = start > f.start ? f.events.filter((e) => e.time >= start) : f.events;
        return { start, end, active, ...summarize(events, end - start) };
      }) };
  }
}

function validSchools(schools, amount) {
  const entries = Object.entries(schools);
  return entries.length > 0 && entries.every(([kind, value]) => TYPES.includes(kind) && Number.isFinite(value) && value >= 0) &&
    Math.abs(entries.reduce((sum, [, value]) => sum + value, 0) - amount) < 0.0001;
}

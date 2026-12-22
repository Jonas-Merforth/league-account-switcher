const TYPES = ['physical', 'magic', 'true', 'unknown'];
const TARGETS = ['champion', 'neutral', 'dummy', 'unclassified'];
export const DEFAULT_FIGHT_GAP = 10;
const ESTIMATED_RECAP_LIMIT = 45;
// An ultimate or summoner spell cast this long before the first linked hit
// still opens the Death Recap window.
const RECAP_CAST_LEAD = 20;
// A hit can reach the app a few milliseconds outside League's recap window.
const RECAP_EDGES_MS = [0, 5, -5, 20, -20, 50, -50];

// The fight worth showing: the running one, or the last one with damage from
// the player. A poke that was never answered must not replace it.
export function fightToShow(fights) {
  const latest = fights?.at(-1) ?? null;
  return latest && !latest.active && !(latest.total > 0) ? fights.findLast((fight) => fight.total > 0) ?? latest : latest;
}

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
    nextFightAfter, estimateRecap = false, fightMarkers = [], fightCasts = [] }) {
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
    const fromChampion = (event) => targetKinds?.get(Number(event.sourceId)) === 'champion';
    let fightActivity = estimateRecap ? this.events.filter((e) => e.incoming
      ? String(e.targetId) === sourceId && (fromChampion(e) || e.amount > 0)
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
    if (estimateRecap) {
      // Other incoming damage can lead into or bridge champion combat. Only
      // keep a chain once a champion hit or marker confirms it, never across
      // respawn. Farming alone must leave the previous recap on screen.
      const confirmed = [];
      let next;
      for (let i = fightActivity.length - 1; i >= 0; i--) {
        const event = fightActivity[i];
        if (event.incoming && !fromChampion(event) &&
            (!next || next.time - event.time >= this.fightGap ||
              (next.packetTime > resumeAfter && event.packetTime <= resumeAfter))) continue;
        confirmed.push(event);
        next = event;
      }
      fightActivity = confirmed.reverse();
    }
    // League's damage taken counts every source, whatever the target filter.
    // Attacker IDs are hero object IDs when the attacker is a champion.
    const attackerKind = (event) => targetKinds?.get(Number(event.sourceId)) ?? 'unclassified';
    const received = this.events.filter((e) => e.incoming && String(e.targetId) === sourceId);
    // What hit the player during one fight, by attacker.
    const takenIn = (duration, inside) => {
      const { parties, ...sum } = splitByParty(received.filter(inside), duration, (e) => e.sourceId, attackerKind);
      return { ...sum, attackers: parties };
    };
    const buildRecap = () => {
      const recapStart = deathAt - deathRecap.duration * 1000;
      const within = (from = 0, to = 0) => (e) => e.packetTime >= recapStart + from && e.packetTime <= deathAt + to;
      let recap = summarize(fightEvents.filter(within()), deathRecap.duration);
      const { schools: recapSchools, displayTypes } = deathRecap;
      if (recapSchools) {
        const schools = Object.entries(recapSchools);
        const total = schools.reduce((amount, [, value]) => amount + value, 0);
        const agrees = (summary) => schools.every(([type, value]) => Math.abs(summary.types[type] - value) < 0.05) &&
          summary.types.unknown === 0;
        // Only a list that adds up to League's own totals is shown.
        for (const from of agrees(recap) ? [] : RECAP_EDGES_MS) {
          const match = RECAP_EDGES_MS.map((to) => summarize(fightEvents.filter(within(from, to)), deathRecap.duration)).find(agrees);
          if (match) { recap = match; break; }
        }
        const sourcesMatch = agrees(recap);
        recap = { total, dps: deathRecap.duration > 0 ? total / deathRecap.duration : null,
          duration: deathRecap.duration, types: recapSchools, fromDeathRecap: true,
          ...(displayTypes && { displayTotal: Object.values(displayTypes).reduce((sum, value) => sum + value, 0), displayTypes }),
          sources: sourcesMatch ? recap.sources : [], sourcesUnavailable: !sourcesMatch };
      }
      recap.taken = deathRecap.attackers ? takenFromRecap(deathRecap) : takenIn(deathRecap.duration, within());
      return recap;
    };
    // League lists what every attacker dealt in the recap window.
    const takenFromRecap = ({ attackers: list, duration }) => {
      const rows = list.map(({ id, schools }) => ({ id: String(id), schools,
        amount: Object.values(schools).reduce((sum, value) => sum + value, 0) })).filter((row) => row.amount > 0);
      const types = Object.fromEntries(TYPES.map((type) => [type, rows.reduce((sum, row) => sum + (row.schools[type] || 0), 0)]));
      const total = rows.reduce((sum, row) => sum + row.amount, 0);
      return { total, dps: duration > 0 ? total / duration : null, duration, types,
        attackers: rows.map(({ id, amount, schools }) => ({ id, kind: attackerKind({ sourceId: id }), amount,
          types: { ...Object.fromEntries(TYPES.map((type) => [type, 0])), ...schools } })).sort((a, b) => b.amount - a.amount) };
    };
    const fights = [];
    for (const [index, event] of fightActivity.entries()) {
      let fight = fights.at(-1);
      if (!fight || event.time - fight.end >= this.fightGap ||
          (event.packetTime > resumeAfter && fight.lastPacketTime <= resumeAfter)) {
        fight = { start: event.time, end: event.time, first: index, events: [] }; fights.push(fight);
      }
      fight.end = event.time;
      fight.last = index;
      if (!event.incoming && event.amount !== undefined) fight.events.push(event);
      fight.lastPacketTime = event.packetTime;
    }
    const last30 = eligible.filter((e) => e.time > now - 30);
    const { parties: attackers, ...taken } = splitByParty(received, now - this.startedAt, (e) => e.sourceId, attackerKind);
    // Death Recap lists the ultimates and summoner spells of everyone who hit
    // the player, plus the player's own. The earliest one opens the window,
    // but a cast never links to hits before it.
    const hitTimes = new Map();
    if (fightCasts.length) {
      for (const event of received) {
        if (!fromChampion(event)) continue;
        const id = Number(event.sourceId);
        if (!hitTimes.has(id)) hitTimes.set(id, []);
        hitTimes.get(id).push(event.time);
      }
    }
    const openingCast = (fight, start, end) => {
      const from = Math.max(start - RECAP_CAST_LEAD, end - ESTIMATED_RECAP_LIMIT);
      return fightCasts.find((cast) => cast.time >= from && cast.time < start &&
        (cast.packetTime > resumeAfter || fight.lastPacketTime <= resumeAfter) &&
        (String(cast.sourceId) === sourceId ||
          hitTimes.get(cast.sourceId)?.some((time) => time >= cast.time && time <= fight.end)));
    };
    // The player's damage by target follows the target filter, like the totals.
    const { parties: targets, ...dealt } = splitByParty(eligible, now - this.startedAt, (e) => String(e.targetId), kindOf);
    const views = fights.map((f) => {
      const active = now - f.end < this.fightGap;
      // While it runs, the window reaches up to the pause that would close it.
      const windowEnd = estimateRecap ? Math.min(now, f.end + this.fightGap) : f.end;
      const end = active ? windowEnd : f.end;
      let start = estimateRecap ? Math.max(f.start, windowEnd - ESTIMATED_RECAP_LIMIT) : f.start;
      // Long recaps start on the first remaining event, even if the
      // oldest part of the 45-second window was quiet.
      if (estimateRecap && start > f.start && start <= f.end) {
        let first = f.first;
        while (first < f.last && fightActivity[first].time < start) first++;
        start = fightActivity[first].time;
      }
      if (estimateRecap) start = openingCast(f, start, windowEnd)?.time ?? start;
      // League's recap total also counts the hits between that cast and the
      // linked fight, which belong to the previous one here.
      const events = start === f.start ? f.events : fightActivity.filter((e) =>
        !e.incoming && e.amount !== undefined && e.time >= start && e.time <= f.end);
      return { start, end, active, lastHit: f.end, ...summarize(events, end - start) };
    });
    // The recap stays until the next fight, and comes back after pokes the
    // player never answered.
    const since = fights.map((f, index) => ({ f, view: views[index] })).filter(({ f }) => f.lastPacketTime > resumeAfter);
    const recap = deathRecap && since.every(({ view }) => !view.active && !(view.total > 0)) ? buildRecap() : null;
    const shown = fightToShow(views);
    if (shown) shown.taken = takenIn(shown.end - shown.start, (e) => e.time >= shown.start && e.time <= shown.lastHit);
    return { gameId: this.gameId, startedAt: this.startedAt, partial: this.startedAt > 0,
      incoming: { ...taken, attackers },
      dealt: { ...dealt, targets },
      observedHits: playerEvents.length,
      unclassifiedHits: playerEvents.filter((e) => kindOf(e) === 'unclassified').length,
      total: summarize(eligible, now - this.startedAt),
      last30: summarize(last30, Math.min(30, now - this.startedAt)),
      deathRecap: recap,
      fights: views };
  }
}

function validSchools(schools, amount) {
  const entries = Object.entries(schools);
  return entries.length > 0 && entries.every(([kind, value]) => TYPES.includes(kind) && Number.isFinite(value) && value >= 0) &&
    Math.abs(entries.reduce((sum, [, value]) => sum + value, 0) - amount) < 0.0001;
}

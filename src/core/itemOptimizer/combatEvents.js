// Turns the damage tracker's hit list into what the item engine needs: per
// enemy champion, how the local player's damage splits into basic attacks,
// abilities and everything else, and how each enemy's damage to the player
// splits into basic attacks and the rest.

export const RECENT_WINDOW = 600;
// The player grows so fast that ten-minute-old hits understate what they deal
// now. Over 598 purchases in recorded games the last five minutes predicted
// the next ones better. Who hits the player is steadier over ten.
export const CLOSE_WINDOW = 300;
// An ability hit keeps a 3-second burn (Liandry's, Blackfire Torch) running.
const BURN_SECONDS = 3;
// A fight goes on while champion hits are at most this far apart.
const FIGHT_GAP_SECONDS = 3;
// Item effects with a cooldown go off once per window. Counted for these.
export const PROC_WINDOWS = Object.freeze([6, 10, 15, 30, 60]);
// What brought the player down: the enemy hits of the last seconds.
const DEATH_SECONDS = 12;
const MAX_DEATHS = 12;
const SCHOOLS = ['physical', 'magic', 'true'];

const emptySplit = () => ({ physical: 0, magic: 0, true: 0 });
const total = (split) => split.physical + split.magic + split.true;

// The hit by damage type, and the same hit before Armor, Magic Resist and
// shields. A hit is nearly always one type, so the blocked part is shared out
// the way the rest is. Fully blocked hits take `fallback`.
function schoolsOf(event, fallback) {
  const dealt = emptySplit();
  if (event.schools) for (const school of SCHOOLS) dealt[school] = event.schools[school] || 0;
  else if (SCHOOLS.includes(event.damageType)) dealt[event.damageType] = event.amount;
  const sum = total(dealt);
  const blocked = event.mitigated > 0 ? event.mitigated : 0;
  const raw = emptySplit();
  if (sum > 0) for (const school of SCHOOLS) raw[school] = dealt[school] * (1 + blocked / sum);
  else raw[fallback] = blocked;
  return { dealt, raw };
}

function addSplit(target, split) {
  for (const school of SCHOOLS) target[school] += split[school];
}

function newTarget(name) {
  return { name, attack: emptySplit(), ability: emptySplit(), other: emptySplit(),
    raw: { attack: emptySplit(), ability: emptySplit(), other: emptySplit() },
    attackHits: 0, abilityHits: 0, ultimates: 0, burnSeconds: 0,
    procs: Object.fromEntries(PROC_WINDOWS.map((seconds) => [seconds, 0])), burnUntil: -Infinity, ultimateUntil: -Infinity };
}

function newAttacker(name) {
  return { name, attack: emptySplit(), other: emptySplit(), raw: { attack: emptySplit(), other: emptySplit() },
    attackHits: 0, otherHits: 0 };
}

function finish(parties, amountOf) {
  return [...parties.values()].map(({ burnUntil, ultimateUntil, ...party }) => party)
    .filter((party) => amountOf(party) > 0)
    .sort((a, b) => amountOf(b) - amountOf(a));
}

const newScope = (from) => ({ outgoing: new Map(), incoming: new Map(), from, fightSeconds: 0, fightUntil: -Infinity, slots: new Map(),
  lastProc: Object.fromEntries(PROC_WINDOWS.map((seconds) => [seconds, -Infinity])), items: new Map() });

// `champions` maps enemy champion object ids to names. `labelOf` describes an
// outgoing hit: { group: 'attack' | 'ability' | anything else, slot, id }.
// `deaths` are the game times the player died at.
export function summarizeCombat(events, { ownerId, champions, labelOf, now, window = RECENT_WINDOW, deaths = [] }) {
  const owner = String(ownerId);
  const scopes = { game: newScope(-Infinity), recent: newScope(now - window), close: newScope(now - Math.min(window, CLOSE_WINDOW)) };
  const lives = deaths.slice(-MAX_DEATHS).map((time) => ({ time, total: 0, schools: emptySplit(), by: new Map() }));
  for (const event of events) {
    if (!(event.amount > 0) && !(event.mitigated > 0)) continue;
    const incoming = !!event.incoming;
    if (incoming ? String(event.targetId) !== owner : event.sourceId !== owner) continue;
    const otherId = Number(incoming ? event.sourceId : event.targetId);
    const name = champions.get(otherId);
    if (!name) continue;
    if (incoming) {
      for (const life of lives) {
        if (event.time > life.time + 1 || event.time < life.time - DEATH_SECONDS || !(event.amount > 0)) continue;
        life.total += event.amount;
        addSplit(life.schools, schoolsOf(event, 'physical').dealt);
        life.by.set(name, (life.by.get(name) || 0) + event.amount);
      }
    }
    const label = incoming ? null : labelOf(event);
    for (const scope of Object.values(scopes)) {
      if (event.time < scope.from) continue;
      const start = Math.max(event.time, scope.fightUntil);
      scope.fightUntil = event.time + FIGHT_GAP_SECONDS;
      scope.fightSeconds += Math.max(0, scope.fightUntil - start);
      if (incoming) {
        let attacker = scope.incoming.get(otherId);
        if (!attacker) scope.incoming.set(otherId, attacker = newAttacker(name));
        const part = event.attack ? 'attack' : 'other';
        const { dealt, raw } = schoolsOf(event, event.attack || attacker.other.physical >= attacker.other.magic ? 'physical' : 'magic');
        addSplit(attacker[part], dealt);
        addSplit(attacker.raw[part], raw);
        attacker[`${part}Hits`]++;
        continue;
      }
      let target = scope.outgoing.get(otherId);
      if (!target) scope.outgoing.set(otherId, target = newTarget(name));
      const part = label.group === 'attack' || label.group === 'ability' ? label.group : 'other';
      const { dealt, raw } = schoolsOf(event, 'physical');
      addSplit(target[part], dealt);
      addSplit(target.raw[part], raw);
      if (label.group === 'item' && label.id) scope.items.set(label.id, (scope.items.get(label.id) || 0) + event.amount);
      if (part === 'other') continue;
      target[`${part}Hits`]++;
      for (const seconds of PROC_WINDOWS) {
        if (event.time - scope.lastProc[seconds] < seconds) continue;
        scope.lastProc[seconds] = event.time;
        target.procs[seconds]++;
      }
      if (part !== 'ability') continue;
      if (label.slot) {
        if (!scope.slots.has(label.slot)) scope.slots.set(label.slot, emptySplit());
        addSplit(scope.slots.get(label.slot), raw);
      }
      // Time a burn refreshed by every ability hit would have been running.
      const lit = Math.max(event.time, target.burnUntil);
      target.burnUntil = event.time + BURN_SECONDS;
      target.burnSeconds += Math.max(0, target.burnUntil - lit);
      if (label.slot === 'R') {
        if (event.time >= target.ultimateUntil) target.ultimates++;
        target.ultimateUntil = event.time + BURN_SECONDS;
      }
    }
  }
  const view = (scope) => ({
    outgoing: finish(scope.outgoing, (party) => total(party.attack) + total(party.ability) + total(party.other)),
    incoming: finish(scope.incoming, (party) => total(party.raw.attack) + total(party.raw.other)),
    fightSeconds: scope.fightSeconds,
    items: Object.fromEntries(scope.items),
    // Damage per ability before resistances. They grow at different rates.
    slots: Object.fromEntries(scope.slots)
  });
  const close = view(scopes.close);
  delete close.incoming;
  return { window, closeWindow: Math.min(window, CLOSE_WINDOW), game: view(scopes.game), recent: view(scopes.recent), close,
    deaths: lives.map(({ by, ...life }) => ({ ...life,
      by: [...by].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount) })) };
}

// The same for a teammate, from the tracker's estimate of who hit whom. It
// knows no abilities and no damage types, so the spectator feed's totals by
// type (`dealtSplit`, `takenSplit`) fill those in.
export function summarizeTeammate(events, { id, names, now, window = RECENT_WINDOW, dealtSplit = null, takenSplit = null }) {
  const since = now - window;
  const outgoing = new Map();
  const incoming = new Map();
  let fightSeconds = 0;
  let fightUntil = -Infinity;
  const share = (split) => {
    const sum = split ? total(split) : 0;
    return sum > 0 ? Object.fromEntries(SCHOOLS.map((school) => [school, split[school] / sum])) : null;
  };
  const dealtShare = share(dealtSplit);
  const takenShare = share(takenSplit);
  for (const { time, sourceId, targetId, amount } of events) {
    if (time < since || !(amount > 0) || (sourceId !== id && targetId !== id)) continue;
    const other = sourceId === id ? targetId : sourceId;
    if (!names.has(other)) continue;
    const start = Math.max(time, fightUntil);
    fightUntil = Math.max(fightUntil, time + FIGHT_GAP_SECONDS);
    fightSeconds += Math.max(0, fightUntil - start);
    const parties = sourceId === id ? outgoing : incoming;
    parties.set(other, (parties.get(other) || 0) + amount);
  }
  const view = (parties) => [...parties].map(([other, amount]) => ({ name: names.get(other), total: amount }))
    .sort((a, b) => b.total - a.total);
  return { fightSeconds, dealtShare, takenShare, outgoing: view(outgoing), incoming: view(incoming) };
}

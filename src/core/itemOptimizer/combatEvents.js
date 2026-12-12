// Turns the damage tracker's hit list into what the item engine needs: per
// enemy champion, how the local player's damage splits into basic attacks,
// abilities and everything else, and how each enemy's damage to the player
// splits into basic attacks and the rest.

export const RECENT_WINDOW = 600;
// An ability hit keeps a 3-second burn (Liandry's, Blackfire Torch) running.
const BURN_SECONDS = 3;
const SCHOOLS = ['physical', 'magic', 'true'];
const ATTACK_GROUPS = new Set(['attack']);
const ABILITY_GROUPS = new Set(['ability']);

const emptySplit = () => ({ physical: 0, magic: 0, true: 0 });

function addSchools(split, event) {
  if (event.schools) {
    for (const school of SCHOOLS) split[school] += event.schools[school] || 0;
  } else if (SCHOOLS.includes(event.damageType)) split[event.damageType] += event.amount;
}

function newTarget(name) {
  return { name, attack: emptySplit(), ability: emptySplit(), other: emptySplit(),
    attackHits: 0, abilityHits: 0, burnSeconds: 0, burnUntil: -Infinity };
}

function newAttacker(name) {
  return { name, attack: emptySplit(), other: emptySplit(), attackHits: 0 };
}

const total = (split) => split.physical + split.magic + split.true;

function finish(parties, amountOf) {
  return [...parties.values()].map(({ burnUntil, ...party }) => party)
    .filter((party) => amountOf(party) > 0)
    .sort((a, b) => amountOf(b) - amountOf(a));
}

// `champions` maps enemy champion object ids to names. `groupOf` names the
// kind of source behind an outgoing hit: 'attack', 'ability', or anything else.
export function summarizeCombat(events, { ownerId, champions, groupOf, now, window = RECENT_WINDOW }) {
  const owner = String(ownerId);
  const since = now - window;
  const scopes = {
    game: { outgoing: new Map(), incoming: new Map(), from: -Infinity },
    recent: { outgoing: new Map(), incoming: new Map(), from: since }
  };
  for (const event of events) {
    if (!(event.amount > 0)) continue;
    const incoming = !!event.incoming;
    if (incoming ? String(event.targetId) !== owner : event.sourceId !== owner) continue;
    const otherId = Number(incoming ? event.sourceId : event.targetId);
    const name = champions.get(otherId);
    if (!name) continue;
    for (const scope of Object.values(scopes)) {
      if (event.time < scope.from) continue;
      if (incoming) {
        let attacker = scope.incoming.get(otherId);
        if (!attacker) scope.incoming.set(otherId, attacker = newAttacker(name));
        addSchools(event.attack ? attacker.attack : attacker.other, event);
        if (event.attack) attacker.attackHits++;
        continue;
      }
      let target = scope.outgoing.get(otherId);
      if (!target) scope.outgoing.set(otherId, target = newTarget(name));
      const group = groupOf(event.ability);
      if (ATTACK_GROUPS.has(group)) {
        addSchools(target.attack, event);
        target.attackHits++;
      } else if (ABILITY_GROUPS.has(group)) {
        addSchools(target.ability, event);
        target.abilityHits++;
        // Time a burn refreshed by every ability hit would have been running.
        const start = Math.max(event.time, target.burnUntil);
        target.burnUntil = event.time + BURN_SECONDS;
        target.burnSeconds += Math.max(0, target.burnUntil - start);
      } else addSchools(target.other, event);
    }
  }
  const view = (scope) => ({
    outgoing: finish(scope.outgoing, (party) => total(party.attack) + total(party.ability) + total(party.other)),
    incoming: finish(scope.incoming, (party) => total(party.attack) + total(party.other))
  });
  return { window, game: view(scopes.game), recent: view(scopes.recent) };
}

// What the Compact view shows, worked out from the same state as the cards.
// Pure and browser-safe, so it can be checked against recorded games.
import { fightToShow } from '../core/damageTracker.js';
import { combatHealedBack, healedBack, shieldedShare } from '../core/healingTracker.js';
import { pairGoldMatchups } from '../core/goldMatchups.js';
import { teamRankings } from './teamRanking.js';

const TYPES = ['physical', 'magic', 'true'];
const players = (view, side) => (view?.teams || []).find((group) => group.side === side)?.players || [];
const total = (list, value) => list.reduce((sum, entry) => sum + (value(entry) || 0), 0);
const positive = (value) => Number.isFinite(value) && value > 0 ? value : 0;

const scoreOf = (player) => ['kills', 'deaths', 'assists'].every((key) => Number.isInteger(player?.[key]))
  ? `${player.kills}/${player.deaths}/${player.assists}` : '';

// Champion damage as the Team damage card shows it: confirmed plus live part.
export function teamDamage(state, side = 'ally') {
  const team = state?.team;
  const live = !!team && team.source !== 'matchHistory' && team.liveSince != null;
  const taken = (player) => positive(player.taken?.total) + (live ? positive(player.live?.taken) : 0);
  const soaked = total(players(team, side), taken);
  const rows = players(team, side).map((player) => ({ name: player.name, you: !!player.you, types: player.champion,
    score: scoreOf(player), taken: taken(player), soak: soaked > 0 ? taken(player) / soaked : null,
    amount: positive(player.champion?.total) + (live ? positive(player.live?.champion) : 0) }))
    .sort((a, b) => b.amount - a.amount);
  const sum = total(rows, (row) => row.amount);
  if (!(sum > 0)) return null;
  for (const row of rows) row.share = row.amount / sum;
  const place = rows.findIndex((row) => row.you) + 1;
  return { rows, total: sum, of: rows.length, ...(place && { place, share: rows[place - 1].share, amount: rows[place - 1].amount }) };
}

export function goldStanding(state) {
  const allies = players(state?.gold, 'ally');
  const enemies = players(state?.gold, 'enemy');
  const me = allies.find((player) => player.you);
  if (!allies.length || !enemies.length) return null;
  const { hasLanes, rows } = pairGoldMatchups(state.gold.teams);
  const lane = hasLanes ? rows.find((row) => row.ally?.you && row.enemy && row.diff != null) : null;
  const place = me ? [...allies].sort((a, b) => b.gold - a.gold).indexOf(me) + 1 : 0;
  const richest = [...enemies].sort((a, b) => b.gold - a.gold)[0];
  return { diff: total(allies, (player) => player.gold) - total(enemies, (player) => player.gold), hasLanes,
    estimated: [...allies, ...enemies].some((player) => player.estimated),
    unspent: Number.isFinite(me?.unspent) ? me.unspent : null, place, of: allies.length,
    richest: richest ? { name: richest.name, gold: richest.gold } : null,
    lane: lane ? { diff: lane.diff, name: lane.enemy.name, estimated: !!(lane.ally.estimated || lane.enemy.estimated) } : null };
}

// Damage from enemy champions, split by type. Minions and turrets are left out
// of the types, as in the type bar of the Damage taken card. Shares count
// everything that hit you, as in the rows of that card.
export function championDamage(party) {
  const everyone = (party?.attackers || []).filter((attacker) => attacker.amount > 0);
  const rows = everyone.filter((attacker) => attacker.kind === 'champion');
  const all = total(everyone, (row) => row.amount);
  if (!(all > 0)) return null;
  const sum = total(rows, (row) => row.amount);
  return { total: sum, all, others: all - sum, types: Object.fromEntries(TYPES.map((type) => [type, total(rows, (row) => row.types?.[type])])),
    rows: [...rows].sort((a, b) => b.amount - a.amount).map((row) => ({ name: row.name, amount: row.amount, share: row.amount / all, types: row.types })) };
}

// How much damage before resistances your usual mix needs to take an enemy
// from full health to zero, with your penetration.
export function toughness(enemy, pen) {
  if (!(enemy?.maxHealth > 0) || !pen?.schools) return null;
  const raw = { physical: positive(pen.schools.physical?.dealt) + positive(pen.schools.physical?.mitigated),
    magic: positive(pen.schools.magic?.dealt) + positive(pen.schools.magic?.mitigated), true: positive(pen.totals?.true) };
  let sum = raw.physical + raw.magic + raw.true;
  if (sum < 300) {
    raw.physical = pen.defaultSchool === 'magic' ? 0 : 1;
    raw.magic = 1 - raw.physical;
    raw.true = 0;
    sum = 1;
  }
  let through = raw.true / sum;
  for (const school of ['physical', 'magic']) {
    if (!(raw[school] > 0)) continue;
    const { reduction, effectiveResist } = enemy[school] || {};
    if (!Number.isFinite(reduction)) return null;
    // Negative resistances raise the damage.
    through += (raw[school] / sum) * (effectiveResist < 0 ? 2 - 100 / (100 - effectiveResist) : 1 - reduction);
  }
  return through > 0 ? { needed: enemy.maxHealth / through, blocked: Math.max(0, 1 - through) } : null;
}

// One row per enemy: what it does to you and what your damage does to it.
export function enemyBoard(state) {
  const pen = state?.penetration;
  const hits = championDamage(state?.incoming);
  const names = [...new Set([...(pen?.enemies || []), ...players(state?.team, 'enemy'), ...(hits?.rows || [])].map((entry) => entry.name))]
    .filter((name) => name && name !== 'Unidentified champion').slice(0, 5);
  const damage = teamDamage(state, 'enemy');
  const scores = new Map([...players(state?.gold, 'enemy'), ...players(state?.team, 'enemy')].map((player) => [player.name, scoreOf(player)]));
  return names.map((name) => {
    const enemy = pen?.enemies?.find((entry) => entry.name === name);
    const healing = state?.healing?.players?.find((player) => player.side === 'enemy' && player.name === name);
    const hit = hits?.rows.find((row) => row.name === name);
    // Games saved before the engine worked it out fall back to the same sum.
    const tough = toughness(enemy, pen);
    return { name, armor: enemy?.armor ?? null, mr: enemy?.mr ?? null, score: scores.get(name) || '',
      hits: hit ? { share: hit.share, amount: hit.amount, types: hit.types } : null,
      damage: damage?.rows.find((row) => row.name === name)?.share ?? null,
      needed: enemy?.effectiveHealth ?? tough?.needed ?? null, blocked: tough?.blocked ?? null,
      heals: healing ? combatHealedBack(healing) : null, shields: healing ? shieldedShare(healing) : null };
  });
}

// Keeps rows where they are until one clearly overtakes the row above it, so
// the same champion stays in the same place while numbers move.
export function steadyOrder(rows, value, previous = [], margin = 1.15) {
  const left = [...rows];
  // Taken out once placed, because names can repeat.
  const known = previous.flatMap((name) => {
    const at = left.findIndex((row) => row.name === name);
    return at < 0 ? [] : left.splice(at, 1);
  });
  if (!known.length) return left.sort((a, b) => value(b) - value(a));
  const order = [...known, ...left];
  for (let index = 1; index < order.length; index++) {
    for (let at = index; at > 0 && value(order[at]) > value(order[at - 1]) * margin; at--) [order[at - 1], order[at]] = [order[at], order[at - 1]];
  }
  return order;
}

// Who on your team takes the most champion damage, for those who protect others.
export function allyBoard(state) {
  const damage = teamDamage(state);
  const allies = (state?.healing?.players || []).filter((player) => player.side === 'ally');
  const taken = (player) => positive(player.combatTaken ?? player.taken);
  const sum = total(allies, taken);
  if (!allies.length || !(sum > 0)) return [];
  return allies.map((player) => ({ name: player.name, you: !!player.you, taken: taken(player), share: taken(player) / sum,
    damage: damage?.rows.find((row) => row.name === player.name)?.share ?? null,
    received: positive(player.received) + positive(player.shieldAbsorbed) })).sort((a, b) => b.share - a.share);
}

export function latestFight(state) {
  const fight = state?.meter?.deathRecap ?? fightToShow(state?.meter?.fights);
  if (!fight) return null;
  const recap = !!state.meter.deathRecap;
  return { died: recap, active: !recap && !!fight.active, dealt: fight.displayTotal ?? fight.total, duration: fight.duration,
    taken: championDamage(fight.taken), sources: topSources(fight, 4) };
}

// The biggest damage sources of a fight or of the whole game.
export function topSources(result, count) {
  const rows = (result?.sources || []).filter((source) => source.amount > 0).sort((a, b) => b.amount - a.amount);
  const sum = total(rows, (row) => row.amount) + positive(result?.beforeRecording);
  return rows.slice(0, count).map((row) => ({ ...row, share: sum > 0 ? row.amount / sum : 0 }));
}

// Lane against lane on the Rift, equal places by gold elsewhere, as on the Gold card.
export function goldBoard(state) {
  const { rows, hasLanes } = pairGoldMatchups(state?.gold?.teams);
  return { hasLanes, rows: rows.filter((row) => row.ally || row.enemy).slice(0, 5) };
}

// Your place on the team for every stat that has one.
export function placeBoard(state) {
  return teamRankings(state).filter((stat) => !stat.hidden).map((stat) => ({ id: stat.id, label: stat.label, title: stat.title, format: stat.format, digits: stat.digits,
    unit: stat.unit, place: stat.place, of: stat.of, value: stat.rows.find((row) => row.you)?.value ?? null }));
}

// How much every enemy is healed back in fights, and what their shields absorb.
export function healingBoard(state) {
  return (state?.healing?.players || []).filter((player) => player.side === 'enemy').map((player) => ({ name: player.name,
    share: combatHealedBack(player) ?? healedBack(player), received: positive(player.received ?? player.self), shields: shieldedShare(player), flagged: (state.healing.antiHeal?.healers || []).some((healer) => healer.name === player.name) })).slice(0, 5);
}

// Healing and shielding given to teammates.
export function teamSupport(state) {
  const allies = (state?.healing?.players || []).filter((player) => player.side === 'ally');
  const given = (player) => positive(player.allies) + positive(player.shieldAllies);
  const me = allies.find((player) => player.you);
  if (!me || !(given(me) > 0)) return null;
  return { amount: given(me), healing: positive(me.allies), shields: positive(me.shieldAllies),
    place: 1 + allies.filter((player) => given(player) > given(me)).length, of: allies.length };
}

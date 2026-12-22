// Rankings of the local player against their teammates, built from the data
// the Team damage, Gold and Healing cards already show. Pure and browser-safe.
import { pairGoldMatchups } from '../core/goldMatchups.js';

const allyPlayers = (view) => (view?.teams || []).find((group) => group.side === 'ally')?.players || [];
const UNNAMED = 'Unidentified champion';
// A list whose champions can be told apart by name.
const named = (list) => !list.some((entry) => entry.name === UNNAMED) &&
  new Set(list.map((entry) => entry.name)).size === list.length;
const amount = (value) => Number.isFinite(value) && value >= 0 ? value : null;

// Kills, deaths and assists come with the team totals, or with gold before those arrive.
function scores(player) {
  const source = [player.team, player.gold].find((entry) =>
    ['kills', 'deaths', 'assists'].every((key) => Number.isInteger(entry?.[key])));
  return source ? { kills: source.kills, deaths: source.deaths, assists: source.assists } : null;
}

// Champion damage now: the confirmed total plus the live part since then.
function damageNow(player, context) {
  const confirmed = amount(player.team?.champion?.total);
  if (confirmed === null) return null;
  return confirmed + (context.liveDamage ? amount(player.team.live?.champion) || 0 : 0);
}

// Damage taken now, so a death and the damage behind it count together. Before
// the first confirmed totals, health lost since tracking began stands in.
function damageTaken(player, context) {
  if (context.liveOnly) return amount(player.healing?.taken);
  const confirmed = amount(player.team?.taken?.total);
  return confirmed === null ? null : confirmed + (context.liveDamage ? amount(player.team.live?.taken) || 0 : 0);
}

export const RANK_STATS = Object.freeze([
  { id: 'dmgGold', label: 'Dmg / gold', unit: 'damage per gold', format: 'ratio', digits: 2,
    title: 'Champion damage for every gold earned. Shows who turns their gold into damage best.',
    needs: 'team damage and gold',
    value: (player, context) => {
      const damage = damageNow(player, context);
      return damage !== null && player.gold?.gold > 0 ? damage / player.gold.gold : null;
    } },
  { id: 'dmgKill', label: 'Dmg / kill', unit: 'damage for each of your kills', format: 'whole',
    title: 'Champion damage behind each of your kills. High means others finish the targets you set up, low means you finish them yourself. Players enter the ranking after their first kill.',
    needs: 'team damage and at least one kill on your team',
    value: (player, context) => {
      const damage = damageNow(player, context);
      const kills = scores(player)?.kills;
      return damage !== null && kills > 0 ? damage / kills : null;
    } },
  { id: 'dmgTaken', label: 'Dmg / taken', unit: 'damage dealt per damage taken', format: 'ratio', digits: 2,
    title: 'Champion damage dealt for every point of damage taken. Shows who trades best.',
    needs: 'team damage',
    value: (player, context) => {
      // Live rows leave out the damage of champions who have dealt none yet.
      const dealt = context.liveOnly
        ? (player.team ? amount(player.team.live?.champion) ?? 0 : null)
        : damageNow(player, context);
      const taken = damageTaken(player, context);
      return dealt !== null && taken > 0 ? dealt / taken : null;
    } },
  { id: 'kp', label: 'Kill part.', unit: 'of your team’s kills', format: 'percent',
    title: 'Share of your team’s kills you had a kill or assist on.',
    needs: 'the scoreboard',
    value: (player, context) => {
      const score = scores(player);
      return score && context.teamKills > 0 ? Math.min(1, (score.kills + score.assists) / context.teamKills) : null;
    } },
  { id: 'kda', label: 'KDA', unit: 'kills and assists per death', format: 'ratio', digits: 1,
    title: 'Kills plus assists for every death.',
    needs: 'the scoreboard',
    value: (player) => {
      const score = scores(player);
      return score ? (score.kills + score.assists) / Math.max(1, score.deaths) : null;
    },
    detail: (player) => {
      const score = scores(player);
      return score ? `${score.kills}/${score.deaths}/${score.assists}` : '';
    } },
  { id: 'lane', label: 'Lane lead', unit: 'gold against your lane opponent', format: 'signed',
    title: 'Gold lead over the opposing champion in the same lane.',
    needs: 'gold for both teams',
    value: (player, context) => context.laneLead.get(player.gold) ?? null },
  { id: 'tank', label: 'Tanked / death', unit: 'damage taken per death', format: 'whole',
    title: 'Damage taken for every death. Shows who soaks the most before going down.',
    needs: 'team damage',
    value: (player, context) => {
      const taken = damageTaken(player, context);
      const score = scores(player);
      return taken !== null && score ? taken / Math.max(1, score.deaths) : null;
    } },
  { id: 'support', label: 'Heal + shield', unit: 'healing and shields on teammates', format: 'whole',
    title: 'Healing and shields given to teammates since tracking began.',
    needs: 'healing',
    // Nobody earns a place for giving nothing.
    zeroUnranked: true,
    value: (player) => player.healing
      ? (amount(player.healing.allies) || 0) + (amount(player.healing.shieldAllies) || 0) : null }
]);

// One entry per teammate, joined across the three cards by champion name.
// The local player is matched by the You flag, so an unnamed row still joins.
function teammates(state) {
  const team = allyPlayers(state?.team);
  const gold = allyPlayers(state?.gold);
  const healing = (state?.healing?.players || []).filter((player) => player.side === 'ally');
  const lists = [team, gold, healing];
  const base = lists.find((list) => list.length && named(list)) || lists.find((list) => list.length) || [];
  const match = (list, player) => {
    if (player.you) return list.find((entry) => entry.you) || null;
    return named(list) && player.name !== UNNAMED ? list.find((entry) => entry.name === player.name) || null : null;
  };
  return base.map((player) => {
    const pick = (list) => list === base ? player : match(list, player);
    return { name: player.name, you: !!player.you, team: pick(team), gold: pick(gold), healing: pick(healing) };
  });
}

// Every stat with the team sorted best first, and the local player's place in it.
export function teamRankings(state) {
  const players = teammates(state);
  const laneLead = new Map();
  // Only real lane pairs count. Without lanes (ARAM) the Gold card pairs
  // players by gold rank, which is no opponent.
  const matchups = pairGoldMatchups(state?.gold?.teams);
  for (const row of matchups.hasLanes ? matchups.rows : []) {
    if (row.lane && row.ally && row.diff != null) laneLead.set(row.ally, row.diff);
  }
  // Kill participation needs every teammate's kills, or it reads too high.
  const scored = players.length > 0 && players.every((player) => scores(player));
  const context = {
    liveOnly: state?.team?.source === 'live',
    liveDamage: state?.team?.source !== 'matchHistory' && state?.team?.liveSince != null,
    teamKills: scored ? players.reduce((sum, player) => sum + scores(player).kills, 0) : 0,
    laneLead
  };
  return RANK_STATS.map((stat) => {
    const rows = players.map((player) => ({ name: player.name, you: player.you, value: stat.value(player, context),
      detail: stat.detail?.(player) || '' }))
      .filter((row) => row.value !== null && Number.isFinite(row.value))
      .sort((a, b) => b.value - a.value);
    // Ties share a place. With nothing to tell players apart, nobody is placed.
    const spread = rows.length > 1 && rows[0].value !== rows[rows.length - 1].value;
    rows.forEach((row, index) => {
      const tied = index > 0 && row.value === rows[index - 1].value;
      row.place = !spread || (stat.zeroUnranked && row.value <= 0) ? 0
        : tied ? rows[index - 1].place : index + 1;
    });
    const place = rows.find((row) => row.you)?.place || 0;
    // ARAM has no lanes, so the stat can never fill in.
    const hidden = stat.id === 'lane' && matchups.rows.length > 0 && !matchups.hasLanes;
    return { ...stat, rows, place, of: rows.length, hidden };
  });
}

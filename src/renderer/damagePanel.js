import { combatHealedBack, healedBack, healingReceived, shieldedShare } from '../core/healingTracker.js';
import { fightToShow } from '../core/damageTracker.js';
import { pairGoldMatchups } from '../core/goldMatchups.js';
import { RANK_STATS, teamRankings } from './teamRanking.js';
import { antiHealMessage, antiShieldMessage, cardMessage, openAdvice, penetrationMessage } from './adviceText.js';
import { columnCount, columnsFor } from './cardLayout.js';
import { iconsDue, onIcons } from './iconCache.js';
import { renderDefense } from './defenseView.js';
import { renderGlance } from './glanceView.js';
import { objectiveNodes } from './objectivesView.js';
import { championBadge, element, morphChildren, showItemIcon, TYPE_NAMES, TYPES } from './liveDom.js';
import { clock, oneDecimal, ordinal, percent, percentOf, short, signedGold, whole } from './numbers.js';

let timer;
let initialized = false;
let pending = false;
let actionError = '';
let actionPending = '';
let targetScope = 'champion';
let teamView = 'match';
let goldView = 'team';
let healingView = 'healing';
let penView = '';
let rankView = RANK_STATS[0].id;
let layoutView = 'detailed';
let refreshQueued = false;
let lastState = null;
let recording = null;
let savedId = '';
let historyGames = [];
let historyRevision = null;
let lastRendered = '';
let panelActive = false;
// Long source lists show the top rows until expanded. Collapsed on every start.
const COLLAPSED_ROWS = 5;
const FIGHT_ATTACKERS = 3;
const LOSSY_PACKETS = 50;
const expandedCards = new Set();
const collapsedCards = new Set();
const lastCards = new Map();
const get = (id) => document.getElementById(id);
const gameDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
const recapTime = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1, maximumFractionDigits: 1, roundingMode: 'halfEven', useGrouping: false
});
const GROUP_GLYPHS = { attack: 'AA', item: '◆', augment: '✦', rune: '◈', summoner: '✶', other: '•' };
const GROUP_LABELS = { item: 'Item', augment: 'Augment', rune: 'Rune', summoner: 'Summoner spell' };
const STATUS = {
  off: 'Not recording',
  starting: 'Waiting for administrator permission',
  waiting: 'Ready. Start a League match.',
  capturing: 'Recording',
  stopping: 'Stopping…',
  converting: 'Stopping…',
  complete: 'Recording finished'
};

function recapSeconds(duration) {
  // League rounds the float to hundredths before formatting it to tenths.
  const hundredths = Math.trunc(Math.fround(Math.fround(duration * 100) + 0.4999999701976776));
  return `${recapTime.format(Math.fround(hundredths / 100))} s`;
}

// How a number came about, as [badge, explanation].
function sourceChip(id, result) {
  if (result?.fromDeathRecap) return ['Death Recap', 'Total and time come from League’s own Death Recap.'];
  if (id === 'damageFight') return ['Estimate', 'Where a fight starts and ends follows the rules behind League’s Death Recap. The hits in it are exact.'];
  if (result?.fromMatchHistory) return [result.includesPracticeDummies ? 'Match History · incl. dummies' : 'Match History', 'The final total League reports after the game.'];
  if (result?.beforeRecording != null) return ['Spectator + capture', 'Tracking started after the game did. The part before that comes from League’s spectator feed.'];
  return ['Exact', 'Every hit you land as League reports it.'];
}

// Short facts in one line, starting with a capital letter.
function joined(details) {
  const text = details.filter(Boolean).join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function renderTypes(card, types) {
  const box = card.querySelector('.damage-types');
  const values = TYPES.map((type) => Math.max(0, types?.[type] || 0));
  const sum = values.reduce((total, value) => total + value, 0);
  box.classList.toggle('hidden', !(sum > 0));
  if (!(sum > 0)) return;
  TYPES.forEach((type, index) => {
    const share = values[index] / sum;
    const segment = box.querySelector(`.damage-type-bar [data-type="${type}"]`);
    segment.style.width = `${share * 100}%`;
    segment.classList.toggle('hidden', values[index] <= 0);
    const legend = box.querySelector(`.damage-type-legend [data-type="${type}"]`);
    legend.classList.toggle('hidden', values[index] <= 0);
    legend.querySelector('b').textContent = whole.format(values[index]);
    legend.title = `${percent.format(share)} of typed damage`;
  });
}

const share = (amount, sum) => !(sum > 0) ? '' : amount / sum < 0.005 ? '<1%' : percent.format(amount / sum);

function sourceRow(source, top, sum) {
  const row = element('li', `damage-row group-${source.group || 'other'}`);
  const glyph = source.slot || GROUP_GLYPHS[source.group] || '•';
  const badge = element('span', 'damage-slot', glyph);
  badge.dataset.group = source.group || 'other';
  if (source.slot && source.group === 'ability') badge.dataset.slot = source.slot;
  if (GROUP_LABELS[source.group]) badge.title = GROUP_LABELS[source.group];
  showItemIcon(badge, source.id);
  const name = element('span', 'damage-row-name', source.name);
  const detail = source.detail || GROUP_LABELS[source.group];
  if (detail) name.append(element('small', null, detail));
  name.title = detail ? `${source.name} · ${detail}` : source.name;
  const bar = element('span', 'damage-row-bar');
  const fill = element('i');
  fill.style.width = `${top > 0 ? Math.max(1.5, (source.amount / top) * 100) : 0}%`;
  bar.append(fill);
  row.append(badge, name, element('span', 'damage-row-value', whole.format(source.amount)),
    element('span', 'damage-row-share', share(source.amount, sum)), bar);
  return row;
}

function renderCard(id, result, options = {}) {
  const { recap = false, live = false } = options;
  lastCards.set(id, [result, options]);
  const card = get(id);
  const total = result?.displayTotal ?? result?.total;
  card.querySelector('.damage-value').textContent = total != null ? whole.format(total) : '—';
  const chip = card.querySelector('.damage-source');
  [chip.textContent, chip.title] = sourceChip(id, result);
  chip.classList.toggle('hidden', !result);
  card.querySelector('.damage-live').classList.toggle('hidden', !live);
  const details = [];
  // Damage per second says nothing about a fight that has just begun.
  if (result?.dps != null && !(id === 'damageFight' && !recap && result.duration < 1)) details.push(`${oneDecimal.format(result.dps)} DPS`);
  if (result && recap) details.push(recapSeconds(result.duration));
  else if (result && id === 'damageFight') details.push(`${oneDecimal.format(result.duration)} s`);
  else if (result?.duration > 0) details.push(clock(result.duration));
  if (Number.isInteger(result?.hits)) {
    const label = result.beforeRecording != null ? 'captured ' : '';
    details.push(`${whole.format(result.hits)} ${label}${result.hits === 1 ? 'hit' : 'hits'}`);
  }
  if (result?.breakdownTotal != null && Math.trunc(result.breakdownTotal) !== result.total) {
    details.push(`Breakdown covers ${whole.format(result.breakdownTotal)}`);
  }
  if (result?.sourcesTotal != null) details.push(`Breakdown adds up to ${whole.format(result.sourcesTotal)}`);
  if (result?.sourcesUnavailable) details.push('No ability split for this fight');
  else if (result?.fromDeathRecap && result.sources.length) details.push('Split from captured hits');
  card.querySelector('.damage-rate').textContent = details.join(' · ');
  card.querySelector('.damage-rate').title = result?.sourcesTotal != null
    ? result.sourcesTotal > result.total
      ? 'League leaves some hits on buildings out of its total. The breakdown shows every captured hit.'
      : 'A few hits were not captured, so the breakdown is slightly low.' : '';
  renderTypes(card, result?.displayTypes ?? result?.types);

  const rows = (result?.sources || []).filter((source) => source.amount > 0);
  rows.sort((a, b) => b.amount - a.amount);
  const top = Math.max(rows[0]?.amount || 0, result?.beforeRecording || 0);
  const sources = rows.length;
  if (result?.beforeRecording > 0) {
    rows.push({ name: 'Before recording', group: 'before-recording', amount: result.beforeRecording });
  }
  const sum = rows.reduce((total, source) => total + source.amount, 0);
  // Shares stay relative to every source. Before recording is a summary row and always shows.
  const more = card.querySelector('.damage-more');
  const hidden = more && !expandedCards.has(id) ? Math.max(0, sources - COLLAPSED_ROWS) : 0;
  const shown = hidden ? [...rows.slice(0, COLLAPSED_ROWS), ...rows.slice(sources)] : rows;
  morphChildren(card.querySelector('.damage-breakdown'), shown.map((source) => sourceRow(source, top, sum)));
  if (more) {
    const expandable = sources > COLLAPSED_ROWS;
    more.classList.toggle('hidden', !expandable);
    more.setAttribute('aria-expanded', String(expandable && !hidden));
    more.textContent = hidden ? `Show ${hidden} more` : `Show top ${COLLAPSED_ROWS}`;
  }
  card.querySelector('.damage-empty').classList.toggle('hidden', !!result && (id === 'damageFight' || rows.length > 0 || result.total > 0));
}

// More per row when the card is wide enough. Narrow cards keep it in the tooltip.
function wideNote(row, parts, className = 'wide-only') {
  const text = parts.filter(Boolean).join(' · ');
  if (text) row.querySelector('.damage-row-name').append(element('small', className, text));
}
const mainSchool = (types) => {
  const known = TYPES.map((type) => [type, types?.[type] || 0]).sort((a, b) => b[1] - a[1]);
  const sum = known.reduce((total, [, value]) => total + value, 0);
  return sum > 0 ? `${percentOf(known[0][1] / sum)} ${known[0][0]}` : '';
};

function partyRow(attacker, top, sum) {
  const enemy = attacker.kind === 'champion';
  const row = element('li', `damage-row damage-attacker group-${enemy ? 'enemy' : 'other'}`);
  const badge = enemy ? championBadge(attacker.name) : element('span', 'damage-slot', '•');
  if (!enemy) badge.dataset.group = 'other';
  const name = element('span', 'damage-row-name', attacker.name);
  const types = TYPES.map((type) => [type, Math.max(0, attacker.types?.[type] || 0)]).filter(([, value]) => value > 0);
  row.title = [attacker.name, ...types.map(([type, value]) => `${TYPE_NAMES[type]} ${whole.format(value)}`)].join(' · ');
  // The killer's part has an amount but no verified damage school.
  if (attacker.finalHits > 0) types.push(['final-hit', attacker.finalHits]);
  // Damage since the last confirmed totals has no damage school yet either.
  if (attacker.live > 0) types.push(['live', attacker.live]);
  const bar = element('span', 'damage-row-bar');
  const split = element('span', 'damage-split');
  split.style.width = `${top > 0 ? Math.max(1.5, (attacker.amount / top) * 100) : 0}%`;
  const typed = types.reduce((total, [, value]) => total + value, 0);
  for (const [type, value] of types) {
    const segment = element('i');
    segment.dataset.type = type;
    segment.style.width = `${(value / typed) * 100}%`;
    split.append(segment);
  }
  bar.append(split);
  row.append(badge, name, element('span', 'damage-row-value', (attacker.estimated ? '≈ ' : '') + whole.format(attacker.amount)),
    element('span', 'damage-row-share', share(attacker.amount, sum)), bar);
  return row;
}

// Damage taken by attacker, or the player's damage by target.
// With `champions`, the damage type bar counts enemy champions only and the
// card shows how much of their damage came from basic attacks. Minions,
// turrets and monsters would otherwise skew an Armor or Magic Resist choice.
// `toKill` is how much of the player's damage each enemy takes to kill.
function renderParties(id, summary, parties, { champions = false, toKill } = {}) {
  const card = get(id);
  const has = summary?.total > 0;
  card.querySelector('.damage-value').textContent = has ? whole.format(summary.total) : '—';
  card.querySelector('.damage-source').classList.toggle('hidden', !has);
  const details = [];
  if (summary?.duration > 0 && has) details.push(clock(summary.duration));
  if (has) details.push(`${whole.format(summary.hits)} ${summary.hits === 1 ? 'hit' : 'hits'}`);
  card.querySelector('.damage-rate').textContent = details.join(' · ');
  const rows = (parties || []).filter((attacker) => attacker.amount > 0);
  const heroes = champions ? rows.filter((attacker) => attacker.kind === 'champion') : [];
  const heroTypes = heroes.length ? Object.fromEntries(TYPES.map((type) =>
    [type, heroes.reduce((total, attacker) => total + (attacker.types?.[type] || 0), 0)])) : null;
  renderTypes(card, has ? heroTypes ?? summary.types : null);
  const note = card.querySelector('.damage-type-note');
  if (note) {
    note.classList.toggle('hidden', !heroTypes);
    note.textContent = heroTypes ? `${whole.format(heroes.reduce((total, attacker) => total + attacker.amount, 0))} from enemy champions` : '';
  }
  const sum = rows.reduce((total, attacker) => total + attacker.amount, 0);
  morphChildren(card.querySelector('.damage-breakdown'), rows.map((attacker) => {
    const row = partyRow(attacker, Math.max(...rows.map((entry) => entry.amount)), sum);
    const needed = attacker.kind === 'champion' ? toKill?.get(attacker.name) : null;
    if (needed) {
      row.querySelector('.damage-row-name').append(element('small', null, `${(needed / 1000).toFixed(1)}k to kill`));
      wideNote(row, [mainSchool(attacker.types)]);
      row.title += ` · Takes ≈${whole.format(Math.round(needed / 10) * 10)} of your damage, before Armor and Magic Resist, from full Health`;
    }
    if (champions && attacker.kind === 'champion') {
      const attacks = Number.isFinite(attacker.attack) ? percentOf(attacker.attack / attacker.amount) : null;
      if (attacks) row.title += ` · Basic attacks ${attacks}`;
      wideNote(row, [mainSchool(attacker.types), attacks && `${attacks} basic attacks`]);
    }
    return row;
  }));
  card.querySelector('.damage-empty').classList.toggle('hidden', rows.length > 0);
  const foot = card.querySelector('.damage-attack-share');
  if (!foot) return;
  // Games saved before basic attacks were told apart have no attack amounts.
  const tracked = heroes.filter((attacker) => Number.isFinite(attacker.attack));
  const heroSum = tracked.reduce((total, attacker) => total + attacker.amount, 0);
  foot.classList.toggle('hidden', !(heroSum > 0));
  if (!(heroSum > 0)) return;
  const attack = Math.min(heroSum, tracked.reduce((total, attacker) => total + attacker.attack, 0));
  for (const [type, value] of [['attack', attack], ['ability', heroSum - attack]]) {
    foot.querySelector(`.damage-type-bar [data-type="${type}"]`).style.width = `${(value / heroSum) * 100}%`;
    const legend = foot.querySelector(`.damage-type-legend [data-type="${type}"]`);
    legend.querySelector('b').textContent = `${percentOf(value / heroSum)} · ${whole.format(value)}`;
  }
}

const TEAM_STATUS = {
  waiting: 'Waiting for the first confirmed team totals from League’s spectator feed.',
  unavailable: 'League has not published a spectator feed for this game.',
  unreadable: 'This version can’t read the team totals from League’s spectator feed.',
  error: 'Can’t reach League’s spectator feed. Retrying…'
};
const SIDE_NAMES = { ally: 'Your team', enemy: 'Enemy team', unknown: 'Players' };
const TEAM_DAMAGE_SOURCES = {
  matchHistory: ['Match History', 'Final damage totals reported by League after the match.'],
  spectator: ['Spectator feed', 'Damage totals from League’s delayed scoreboard. The Live badge marks damage added since the last update.'],
  live: ['Live estimate', 'Champion damage estimated from recent hits your game client sees.'],
  takedowns: ['Captured takedowns', 'Champion kills seen by your game client since tracking began. Counts the last 20 seconds before each kill. Assist damage comes from League. The killer’s part is exact for you and estimated for everyone else.']
};

function setTeamDamageSource(chip, source) {
  const [label, description] = TEAM_DAMAGE_SOURCES[source];
  chip.textContent = label;
  chip.title = description;
}

// The live part is the damage since the confirmed totals. A player's own
// hits are captured exactly. Everyone else's are estimated.
function teamRow(player, side, metric, top, sum, live, place) {
  const recent = live ? player.live?.champion || 0 : 0;
  const amount = (player[metric]?.total || 0) + recent;
  const estimated = live && player.live?.estimated > 0;
  const row = partyRow({ name: player.name, kind: 'champion', amount, types: player[metric], live: recent, estimated }, top, sum);
  row.className = `damage-row damage-attacker damage-team-row group-${side === 'unknown' ? 'other' : side}${player.you ? ' is-you' : ''}`;
  if (player.you) row.querySelector('.damage-row-name').append(element('span', 'damage-you', place ? `You · ${ordinal(place)}` : 'You'));
  if (recent > 0) row.title += ` · ${estimated ? 'Live estimate' : 'Captured live'} ${whole.format(recent)}`;
  if (player.taken?.total > 0) row.title += ` · Taken ${whole.format(player.taken.total)}`;
  row.title += ` · ${player.kills}/${player.deaths}/${player.assists}`;
  const taken = (player.taken?.total || 0) + (live ? player.live?.taken || 0 : 0);
  wideNote(row, [Number.isInteger(player.kills) && `${player.kills}/${player.deaths}/${player.assists}`, taken > 0 && `took ${short(taken)}`]);
  return row;
}

// The Full match view leads with your place on your team. Other views show a plain figure.
function setPlace(card, place, of) {
  const value = card.querySelector('.damage-value');
  const label = card.querySelector('.damage-place-of');
  if (place) value.dataset.place = String(place);
  else delete value.dataset.place;
  label.textContent = place ? `of ${of} on your team` : '';
  label.classList.toggle('hidden', !place);
}

// Without League's feed nobody's damage has a type for the whole game.
function teamLegend(card, shown, { live = false, finalHit = false, untyped = false } = {}) {
  const legend = card.querySelector('.damage-team-legend');
  legend.classList.toggle('hidden', !shown);
  for (const type of TYPES) legend.querySelector(`[data-type="${type}"]`).classList.toggle('hidden', untyped);
  const recent = legend.querySelector('[data-type="live"]');
  recent.classList.toggle('hidden', !live);
  recent.textContent = untyped ? 'Estimated from tracked hits, type not known' : 'Just now, type not known yet';
  legend.querySelector('[data-type="final-hit"]').classList.toggle('hidden', !finalHit);
}

function renderTakedowns(card, state) {
  const groups = state?.takedowns || [];
  const players = groups.flatMap((group) => group.players);
  const top = Math.max(0, ...players.map((player) => player.total));
  const allies = groups.find((group) => group.side === 'ally')?.players || [];
  const allyTotal = allies.reduce((sum, row) => sum + row.total, 0);
  const me = allies.find((player) => player.you);
  const place = me && allyTotal > 0 ? 1 + allies.filter((player) => player.total > me.total).length : 0;
  // Teammates without a takedown have no row yet.
  const team = state?.team?.teams?.find((group) => group.side === 'ally')?.players.length || 0;
  setPlace(card, place, Math.max(team, allies.length));
  const chip = card.querySelector('.damage-source');
  setTeamDamageSource(chip, 'takedowns');
  chip.classList.toggle('hidden', !players.length);
  card.querySelector('.damage-value').textContent = place ? ordinal(place) : allies.length ? whole.format(allyTotal) : '—';
  card.querySelector('.damage-rate').textContent = joined(place
    ? [`${share(me.total, allyTotal)} of your team’s damage on kills`, `${whole.format(me.total)} of ${whole.format(allyTotal)}`, 'since tracking began']
    : ['your team’s damage on kills since tracking began']);
  // Games saved before the killer's whole part was counted only have the final hits.
  const killPart = (player) => player.onKills ?? player.finalHits;
  teamLegend(card, players.length > 0, { finalHit: players.some((player) => killPart(player) > 0) });
  morphChildren(card.querySelector('.damage-team-list'), groups.flatMap(({ side, players }) => {
    const sum = players.reduce((value, row) => value + row.total, 0);
    const head = element('div', 'damage-team-head', SIDE_NAMES[side]);
    head.append(element('b', null, (players.some((player) => player.estimated) ? '≈ ' : '') + whole.format(sum)));
    const list = element('ol', 'damage-breakdown');
    for (const player of [...players].sort((a, b) => b.total - a.total)) {
      const row = partyRow({ name: player.name, kind: 'champion', amount: player.total, types: player, finalHits: killPart(player), estimated: player.estimated }, top, sum);
      row.className = `damage-row damage-attacker group-${side}${player.you ? ' is-you' : ''}`;
      if (player.you) row.querySelector('.damage-row-name').append(element('span', 'damage-you', place ? `You · ${ordinal(place)}` : 'You'));
      const assist = player.physical + player.magic + player.true;
      const detail = player.onKills == null ? `${whole.format(assist)} on assists · ${whole.format(player.finalHits)} on final hits`
        : [assist > 0 && `${whole.format(assist)} on assists`, player.onKills > 0 &&
          `${player.estimated ? '≈ ' : ''}${whole.format(player.onKills)} on own kills, ${whole.format(player.finalHits)} of it final hits`].filter(Boolean).join(' · ');
      row.append(element('small', 'damage-takedown-detail', detail));
      row.title += ` · ${detail}`;
      list.append(row);
    }
    return [head, list];
  }));
  const empty = card.querySelector('.damage-empty');
  empty.textContent = state?.busy ? 'Waiting for a captured champion takedown.' : 'No champion takedown damage recorded.';
  empty.classList.toggle('hidden', players.length > 0);
}

// Every player's damage from the latest spectator keyframe, or Match History
// after the game. The target switch picks champion or all-target damage.
function renderTeam(team, state) {
  const card = get('damageTeam');
  card.querySelector('.damage-live').classList.add('hidden');
  if (teamView === 'takedowns') { renderTakedowns(card, state); return; }
  const teams = (team?.teams || []).filter((group) => group.players.length);
  const final = team?.source === 'matchHistory';
  // Without spectator totals the live estimate is the only figure, and it covers champions.
  const liveOnly = team?.source === 'live';
  const metric = targetScope === 'all' && !liveOnly ? 'all' : 'champion';
  // The live part bridges the spectator delay. It counts champion damage only.
  const live = !final && metric === 'champion' && team?.liveSince != null;
  const chip = card.querySelector('.damage-source');
  setTeamDamageSource(chip, final ? 'matchHistory' : liveOnly ? 'live' : 'spectator');
  chip.classList.toggle('hidden', !teams.length);
  card.querySelector('.damage-live').classList.toggle('hidden', !live || liveOnly || !teams.length || !state?.busy);
  const amount = (player) => (player[metric]?.total || 0) + (live ? player.live?.champion || 0 : 0);
  const allies = teams.find((group) => group.side === 'ally')?.players || [];
  const me = allies.find((player) => player.you);
  const allyTotal = allies.reduce((total, player) => total + amount(player), 0);
  const ranked = me && allyTotal > 0;
  const place = ranked ? [...allies].sort((a, b) => amount(b) - amount(a)).indexOf(me) + 1 : 0;
  card.querySelector('.damage-value').textContent = ranked ? ordinal(place) : '—';
  setPlace(card, place, allies.length);
  const details = [];
  if (teams.length && metric === 'all') details.push('Damage to all targets');
  if (ranked) {
    details.push(`${share(amount(me), allyTotal)} of your team’s damage`, `${whole.format(amount(me))} of ${whole.format(allyTotal)}`);
    const everyone = teams.flatMap((group) => group.players);
    if (teams.length > 1) {
      const overall = [...everyone].sort((a, b) => amount(b) - amount(a)).indexOf(me) + 1;
      details.push(`${ordinal(overall)} of ${everyone.length} in the game`);
    }
  }
  if (final) details.push('Final');
  else if (liveOnly && teams.length) {
    details.push(targetScope === 'all' ? 'Champion damage only' : null, `estimated from tracked hits since ${clock(team.liveSince)}`);
  } else if (teams.length && Number.isFinite(team.gameTime)) {
    if (live) details.push(`exact until ${clock(team.gameTime)}, estimated since`);
    else {
      details.push(`as of ${clock(team.gameTime)}`);
      if (team.behind != null) details.push(`${clock(team.behind)} behind`);
    }
  }
  if (live && team.liveGaps) details.push('a few hits may be missing');
  if (teams.length && !team.identified) details.push('Champions unidentified');
  card.querySelector('.damage-rate').textContent = details.filter(Boolean).join(' · ');

  const top = Math.max(0, ...teams.flatMap((group) => group.players.map(amount)));
  teamLegend(card, teams.length > 0, { untyped: liveOnly, live: live && teams.some((group) => group.players.some((player) => player.live?.champion > 0)) });
  morphChildren(card.querySelector('.damage-team-list'), teams.flatMap((group) => {
    const players = [...group.players].sort((a, b) => amount(b) - amount(a));
    const sum = players.reduce((total, player) => total + amount(player), 0);
    const estimated = live && players.some((player) => player.live?.estimated > 0);
    const head = element('div', 'damage-team-head', SIDE_NAMES[group.side] || SIDE_NAMES.unknown);
    head.append(element('b', null, (estimated ? '≈ ' : '') + whole.format(sum)));
    const rows = element('ol', 'damage-breakdown');
    rows.append(...players.map((player) => teamRow(player, group.side, metric, top, sum, live, player === me ? place : 0)));
    return [head, rows];
  }));
  const empty = card.querySelector('.damage-empty');
  empty.textContent = TEAM_STATUS[team?.state] || (state?.busy ? 'Team stats start once the match is found.'
    : 'Start tracking to compare your damage with your team.');
  empty.classList.toggle('hidden', teams.length > 0);
}

// Healing a champion received, split into its own healing and healing from
// teammates. Wounds has to land on the champion being healed.
function healingParts(player) {
  const received = healingReceived(player);
  const self = Math.min(received, Math.max(0, player.self || 0));
  return { received, self, others: Math.max(0, received - self) };
}

// Healing bars split what a champion received from itself and from teammates.
// The percentage is the share of the damage it took that was healed back.
function healRow(player, top, flagged) {
  const { received, self, others } = healingParts(player);
  const side = player.side === 'unknown' ? 'other' : player.side;
  const row = element('li', `damage-row damage-attacker damage-team-row group-${side}${player.you ? ' is-you' : ''}${flagged ? ' is-flagged' : ''}`);
  const badge = championBadge(player.name);
  const name = element('span', 'damage-row-name', player.name);
  if (player.you) name.append(element('span', 'damage-you', 'You'));
  const bar = element('span', 'damage-row-bar');
  const split = element('span', 'damage-split');
  split.style.width = `${top > 0 && received > 0 ? Math.max(1.5, (received / top) * 100) : 0}%`;
  for (const [type, value] of [['heal-self', self], ['heal-allies', others]]) {
    if (!(value > 0)) continue;
    const segment = element('i');
    segment.dataset.type = type;
    segment.style.width = `${(value / received) * 100}%`;
    split.append(segment);
  }
  bar.append(split);
  const back = healedBack(player);
  const combatBack = combatHealedBack(player);
  row.append(badge, name, element('span', 'damage-row-value', whole.format(received)),
    element('span', 'damage-row-share', (combatBack ?? back) == null ? '' : percentOf(combatBack ?? back)), bar);
  row.title = [player.name, `Received ${whole.format(received)}`, `Self-healing ${whole.format(self)}`,
    `From others ${whole.format(others)}`, player.regen >= 100 && `Regeneration ≈${whole.format(player.regen)} (not in League’s heal total)`, player.allies > 0 && `Healed teammates for ${whole.format(player.allies)}`,
    `Damage taken ${whole.format(player.taken)}`,
    back != null && `Healed back ${percentOf(back)} of damage taken (whole game)`,
    combatBack != null && `${percentOf(combatBack)} in fights (what the row and the anti-heal advice use)`].filter(Boolean).join(' · ');
  wideNote(row, [self > 0 && others > 0 && `self ${short(self)}, others ${short(others)}`, player.regen >= 100 && `regeneration ≈\u00a0${short(player.regen)}`], 'extra-wide-only');
  return row;
}

function renderAntiHeal(card, state, live) {
  const box = card.querySelector('.damage-antiheal');
  const message = cardMessage(state, 'antiHeal', antiHealMessage(state?.healing?.antiHeal, live));
  box.classList.toggle('hidden', !message);
  if (!message) return;
  box.dataset.tone = message.tone;
  card.querySelector('.damage-antiheal-title').textContent = message.title;
  card.querySelector('.damage-antiheal-text').textContent = message.text;
}

function shieldRow(player, top, flagged) {
  const side = player.side === 'unknown' ? 'other' : player.side;
  const absorbed = player.shieldAbsorbed || 0;
  const row = element('li', `damage-row damage-attacker damage-team-row group-${side}${player.you ? ' is-you' : ''}${flagged ? ' is-flagged' : ''}`);
  const badge = championBadge(player.name);
  const name = element('span', 'damage-row-name', player.name);
  if (player.you) name.append(element('span', 'damage-you', 'You'));
  const bar = element('span', 'damage-row-bar');
  const split = element('span', 'damage-split');
  split.style.width = `${top > 0 && absorbed > 0 ? Math.max(1.5, (absorbed / top) * 100) : 0}%`;
  if (absorbed > 0) {
    const segment = element('i');
    segment.dataset.type = 'shield-absorbed';
    segment.style.width = '100%';
    split.append(segment);
  }
  bar.append(split);
  const blocked = shieldedShare(player);
  row.append(badge, name, element('span', 'damage-row-value', whole.format(absorbed)),
    element('span', 'damage-row-share', blocked == null ? '' : percentOf(blocked)), bar);
  const grantedDetail = player.shieldGranted > 0
    ? `Granted ${whole.format(player.shieldGranted)}` +
      (player.shieldAllies > 0 ? ` (self ${whole.format(player.shieldSelf || 0)}, allies ${whole.format(player.shieldAllies || 0)})` : '')
    : null;
  row.title = [
    player.name,
    `Absorbed ${whole.format(absorbed)}`,
    grantedDetail,
    player.shieldReceived > 0 && `Received ${whole.format(player.shieldReceived)}`,
    `Damage taken ${whole.format(player.taken || 0)}`,
    blocked != null && `Shields absorbed ${percentOf(blocked)} of the damage aimed at them`
  ].filter(Boolean).join(' · ');
  wideNote(row, [player.shieldAllies > 0 && `gave teammates ${short(player.shieldAllies)}`]);
  return row;
}

function renderAntiShield(card, advice, live) {
  const box = card.querySelector('.damage-antishield');
  if (!box) return;
  const message = antiShieldMessage(advice, live);
  box.classList.toggle('hidden', !message);
  if (!message) return;
  box.dataset.tone = message.tone;
  card.querySelector('.damage-antishield-title').textContent = message.title;
  card.querySelector('.damage-antishield-text').textContent = message.text;
}

// What healed you, folded to one line until you open it.
function renderHealSources(card, sources) {
  const box = card.querySelector('.heal-sources');
  box.classList.toggle('hidden', !sources?.length);
  if (!sources?.length) return;
  const sum = sources.reduce((total, source) => total + source.amount, 0);
  const named = sources.filter((source) => source.name !== 'Other');
  box.querySelector('summary').textContent = `What healed you: ${(named.length ? named : sources).slice(0, 2).map((source) => `${source.name} ${share(source.amount, sum)}`).join(', ')}`;
  morphChildren(box.querySelector('ol'), sources.map((source) => {
    const row = sourceRow({ ...source, group: source.group === 'ally' ? 'other' : source.group }, sources[0].amount, sum);
    if (source.group === 'ally') row.querySelector('.damage-slot').replaceWith(championBadge(source.name));
    return row;
  }));
}

// Every champion's healing or shield absorption since tracking began, grouped by team.
function renderHealing(healing, state) {
  const card = get('damageHealing');
  const players = healing?.players || [];
  const live = !!state?.busy && players.length > 0;
  const shieldsMode = healingView === 'shields';
  const hasShields = !!healing && 'antiShield' in healing;
  const me = players.find((player) => player.you);
  const chip = card.querySelector('.damage-source');
  card.querySelector('.damage-live').classList.toggle('hidden', !live);
  chip.classList.toggle('hidden', !players.length || (shieldsMode && !hasShields));
  if (shieldsMode) {
    chip.textContent = 'Estimate';
    chip.title = 'Damage absorbed by shields is estimated from live shield drops during combat ticks.';
  } else {
    chip.textContent = 'Exact';
    chip.title = 'Every heal League reports for all ten champions. Each row is the healing that champion received.';
  }
  renderAntiHeal(card, state, live);
  renderAntiShield(card, healing?.antiShield, live);
  renderHealSources(card, shieldsMode ? null : healing?.sources);

  const healLegend = card.querySelector('.damage-heal-legend');
  const shieldLegend = card.querySelector('.damage-shield-legend');
  const list = card.querySelector('.damage-team-list');
  const empty = card.querySelector('.damage-empty');

  if (shieldsMode) {
    healLegend.classList.add('hidden');
    shieldLegend.classList.toggle('hidden', !players.length || !hasShields);
    if (!players.length || !hasShields) {
      card.querySelector('.damage-value').textContent = '—';
      card.querySelector('.damage-rate').textContent = '';
      list.replaceChildren();
      empty.textContent = state?.busy ? 'Shields appear once the match starts.'
        : state?.sessionDirectory && !hasShields ? 'This game was saved before shields were tracked. Your next tracked game will show them.'
          : state?.sessionDirectory ? 'No shields were recorded for this game.' : 'Start tracking to see everyone’s healing and shields.';
      empty.classList.remove('hidden');
      return;
    }
    const enemies = players.filter((player) => player.side === 'enemy');
    const allies = players.filter((player) => player.side === 'ally');
    const enemyAbs = enemies.reduce((sum, player) => sum + (player.shieldAbsorbed || 0), 0);
    const enemyTaken = enemies.reduce((sum, player) => sum + (player.taken || 0), 0);
    const enemyShare = enemyAbs + enemyTaken > 0 ? enemyAbs / (enemyAbs + enemyTaken) : 0;
    const allyAbs = allies.reduce((sum, player) => sum + (player.shieldAbsorbed || 0), 0);
    const headline = enemies.length ? enemyAbs : (me?.shieldAbsorbed || 0);
    card.querySelector('.damage-value').textContent = whole.format(headline);
    const details = [];
    if (enemies.length) {
      details.push(`absorbed by enemy shields${enemyAbs + enemyTaken > 0 ? `, ${percentOf(enemyShare)} of the damage aimed at them` : ''}`);
    }
    if (allies.length) details.push(`your team ${whole.format(allyAbs)}`);
    if (me?.shieldAbsorbed > 0) details.push(`you ${whole.format(me.shieldAbsorbed)}`);
    if (healing.partial) details.push(`tracked from ${clock(healing.startedAt)}`);
    if (healing.gaps) details.push('a few hits may be missing');
    card.querySelector('.damage-rate').textContent = joined(details);
    const flagged = new Set(healing.antiShield?.flaggedNames || []);
    const top = Math.max(0, ...players.map((player) => player.shieldAbsorbed || 0));
    morphChildren(list, ['ally', 'enemy', 'unknown'].flatMap((side) => {
      const group = players.filter((player) => player.side === side)
        .sort((a, b) => (b.shieldAbsorbed || 0) - (a.shieldAbsorbed || 0));
      if (!group.length) return [];
      const sumAbs = group.reduce((sum, player) => sum + (player.shieldAbsorbed || 0), 0);
      const sumTaken = group.reduce((sum, player) => sum + (player.taken || 0), 0);
      const teamShare = sumAbs + sumTaken > 0 ? sumAbs / (sumAbs + sumTaken) : 0;
      const head = element('div', 'damage-team-head', SIDE_NAMES[side]);
      head.append(element('b', null, sumAbs > 0 && sumTaken > 0
        ? `${whole.format(sumAbs)} (${percentOf(teamShare)})` : whole.format(sumAbs)));
      const rows = element('ol', 'damage-breakdown');
      rows.append(...group.map((player) => shieldRow(player, top, side === 'enemy' && flagged.has(player.name))));
      return [head, rows];
    }));
    empty.classList.add('hidden');
    return;
  }

  shieldLegend?.classList.add('hidden');
  const mine = me ? healingParts(me) : null;
  card.querySelector('.damage-value').textContent = mine ? whole.format(mine.received) : '—';
  const details = [];
  if (mine) details.push('healing you received');
  if (mine && healing.duration > 0) details.push(`${whole.format(mine.received / healing.duration * 60)} per minute`);
  if (me?.regen >= 100) details.push(`plus ≈${whole.format(me.regen)} regeneration`);
  if (mine?.others > 0) details.push(`self ${whole.format(mine.self)}`, `from others ${whole.format(mine.others)}`);
  if (me?.allies > 0) details.push(`you healed teammates for ${whole.format(me.allies)}`);
  // Their Wounds items cut what you and your team are healed for.
  const cutters = healing?.antiHeal?.enemyOwners || [];
  if (cutters.length) details.push(`enemy anti-heal: ${cutters.map((owner) => `${owner.name} (${owner.item})`).join(', ')}`);
  if (players.length && healing.partial) details.push(`tracked from ${clock(healing.startedAt)}`);
  if (players.length && healing.gaps) details.push('a few heals may be missing');
  card.querySelector('.damage-rate').textContent = joined(details);
  healLegend.classList.toggle('hidden', !players.length);
  const flagged = new Set((healing?.antiHeal?.healers || []).map((healer) => healer.name));
  const top = Math.max(0, ...players.map((player) => healingReceived(player)));
  morphChildren(list, ['ally', 'enemy', 'unknown'].flatMap((side) => {
    const group = players.filter((player) => player.side === side)
      .sort((a, b) => healingReceived(b) - healingReceived(a));
    if (!group.length) return [];
    const head = element('div', 'damage-team-head', SIDE_NAMES[side]);
    head.append(element('b', null, whole.format(group.reduce((sum, player) => sum + healingReceived(player), 0))));
    const rows = element('ol', 'damage-breakdown');
    rows.append(...group.map((player) => healRow(player, top, side === 'enemy' && flagged.has(player.name))));
    return [head, rows];
  }));
  // Games saved before healing was tracked have no healing entry at all.
  empty.textContent = state?.busy ? 'Healing appears once the match starts.'
    : state?.sessionDirectory && !('healing' in state) ? 'This game was saved before healing was tracked. Your next tracked game will show it.'
      : state?.sessionDirectory ? 'No healing was recorded for this game.' : 'Start tracking to see everyone’s healing and shields.';
  empty.classList.toggle('hidden', players.length > 0);
}

const formatSignedPct = (value) => value >= 0.005 ? `+${percent.format(value)}` : '0%';

function penEnemyRow(enemy, school, mode, isOwnedView, showOwnedSplit, bench, maxGain) {
  const resist = school === 'physical' ? enemy.armor : enemy.mr;
  const stats = enemy[school];
  const resistCode = school === 'physical' ? 'AR' : 'MR';
  const resistName = school === 'physical' ? 'Armor' : 'MR';
  const flatName = school === 'physical' ? 'Lethality' : 'Flat';
  const gain = isOwnedView ? stats.currentBoost : mode === 'flat' ? stats.flatPenGain : stats.pctPenGain;
  const extra = isOwnedView ? stats.currentBonusDmg : mode === 'flat' ? stats.flatPenExtraDmg : stats.pctPenExtraDmg;
  const hasSplit = showOwnedSplit && resist != null && stats.currentPctBoost != null && stats.currentFlatBoost != null && gain > 0;
  const highlight = isOwnedView
    ? (gain >= 0.05 ? ' is-owned-gain' : '')
    : (gain >= 0.20 ? ' is-high-gain' : '');
  const row = element('li', `damage-row damage-attacker group-enemy pen-row${highlight}`);
  const badge = championBadge(enemy.name);
  const name = element('span', 'damage-row-name', enemy.name);
  const tag = element('span', 'pen-resist', resist != null ? `${Math.round(resist)} ${resistCode}` : '—');
  if (resist != null) tag.dataset.school = school;
  name.append(tag);
  if (resist != null && stats.reduction != null) name.append(element('small', null, `blocks ${percentOf(stats.reduction)}`));

  const bar = element('span', 'damage-row-bar');
  const split = element('span', 'damage-split');
  split.style.width = `${resist != null && maxGain > 0 && gain > 0 ? Math.max(2, (gain / maxGain) * 100) : 0}%`;
  if (hasSplit) {
    for (const [type, value] of [[school, stats.currentPctBoost], [`${school}-flat`, stats.currentFlatBoost]]) {
      if (!(value > 0)) continue;
      const segment = element('i');
      segment.dataset.type = type;
      segment.style.width = `${(value / gain) * 100}%`;
      split.append(segment);
    }
  } else if (resist != null && gain > 0) {
    const segment = element('i');
    segment.dataset.type = school;
    segment.style.width = '100%';
    split.append(segment);
  }
  bar.append(split);

  const valueText = resist == null ? '—' : formatSignedPct(gain);
  if (enemy.effectiveHealth) name.append(element('small', 'extra-wide-only', `${(enemy.effectiveHealth / 1000).toFixed(1)}k to kill`));
  const subText = extra >= 10 ? `+${whole.format(extra)}` : '';
  row.append(badge, name, element('span', 'damage-row-value', valueText),
    element('span', 'damage-row-share', subText), bar);

  if (hasSplit) {
    const pctPart = `% Pen ${formatSignedPct(stats.currentPctBoost)}` +
      (stats.currentPctBonusDmg >= 10 ? ` (+${whole.format(stats.currentPctBonusDmg)})` : '');
    const flatPart = `${flatName} ${formatSignedPct(stats.currentFlatBoost)}` +
      (stats.currentFlatBonusDmg >= 10 ? ` (+${whole.format(stats.currentFlatBonusDmg)})` : '');
    row.append(element('small', 'pen-split-detail', `${pctPart} · ${flatPart}`));
  }

  const tipParts = [enemy.name];
  if (enemy.effectiveHealth) tipParts.push(`Takes ≈${whole.format(Math.round(enemy.effectiveHealth / 10) * 10)} of your damage to kill (${whole.format(enemy.maxHealth)} max Health)`);
  if (resist != null) {
    tipParts.push(`${Math.round(resist)} ${resistName}` +
      (stats.effectiveResist != null && Math.abs(stats.effectiveResist - resist) >= 0.5
        ? ` (${Math.round(stats.effectiveResist)} after your pen, blocks ${percentOf(stats.reduction)})`
        : stats.reduction != null ? ` (blocks ${percentOf(stats.reduction)})` : ''));
  }
  if (isOwnedView) {
    if (hasSplit) {
      tipParts.push(`Your pen: ${formatSignedPct(stats.currentBoost)} (% Pen ${formatSignedPct(stats.currentPctBoost)}, ${flatName} ${formatSignedPct(stats.currentFlatBoost)})` +
        (stats.currentBonusDmg >= 10 ? ` (+${whole.format(stats.currentBonusDmg)} bonus dmg)` : ''));
    } else {
      tipParts.push(`Your pen: ${formatSignedPct(stats.currentBoost)}` +
        (stats.currentBonusDmg >= 10 ? ` (+${whole.format(stats.currentBonusDmg)} bonus dmg)` : ''));
    }
  } else {
    tipParts.push(`${bench.percentLabel}: ${formatSignedPct(stats.pctPenGain)}` +
      (stats.pctPenExtraDmg >= 10 ? ` (+${whole.format(stats.pctPenExtraDmg)} dmg)` : ''));
  }
  tipParts.push(`${bench.flatLabel}: ${formatSignedPct(stats.flatPenGain)}` +
    (stats.flatPenExtraDmg >= 10 ? ` (+${whole.format(stats.flatPenExtraDmg)} dmg)` : ''));
  if (school === 'physical' && enemy.giantSlayer >= 0.01) {
    const hpNote = enemy.bonusHealth >= 50 ? ` (+${whole.format(enemy.bonusHealth)} bonus HP)` : '';
    tipParts.push(`Giant Slayer: ${formatSignedPct(enemy.giantSlayer)}${hpNote}`);
  }
  if (enemy.dealt?.[school] > 0) {
    tipParts.push(`Your ${school} dmg: ${whole.format(enemy.dealt[school])}`);
  }
  if (enemy.mitigated > 0) tipParts.push(`Blocked: ${whole.format(enemy.mitigated)}`);
  row.title = tipParts.join(' · ');
  return row;
}

function purchaseTip(pen) {
  const comparison = pen?.advice?.comparison;
  if (!comparison) return '';
  const { pen: item, alternatives, equivalent, topTarget, penId } = comparison;
  const school = pen.advice.school;
  const physical = school === 'physical';
  const stat = physical ? 'AD' : 'AP';
  const stats = pen.schools[school];
  const build = pen.localBuild;
  const current = physical
    ? `${Math.round(build.attackDamage)} AD · ${percentOf(build.critChance)} crit · ${percentOf(stats.attackShare)} of physical damage from attacks`
    : `${Math.round(build.abilityPower)} AP`;
  const lines = [`Estimated total damage gain from your current build (${current}).`];
  for (const option of [item, ...alternatives]) {
    const details = [];
    if (option.gold) details.push(`${whole.format(option.gold)}g to finish`);
    if (option.gold && option.ad) details.push(`+${option.ad} AD`);
    if (option.gold && option.ap) details.push(`+${option.ap} AP`);
    if (option.crit) details.push(`+${percentOf(option.crit)} crit`);
    if (option.critDamage) details.push(`+${percentOf(option.critDamage)} crit damage`);
    if (option.amp) details.push(`+${percentOf(option.amp)} total AP`);
    if (option === item && penId === 3036 && stats.avgGiantSlayer >= .005) {
      details.push(`${formatSignedPct(stats.avgGiantSlayer)} avg Giant Slayer`);
    }
    lines.push(`${option.name}  ${formatSignedPct(option.gain)}${details.length ? '  ·  ' + details.join(' · ') : ''}`);
  }
  // With almost no damage from attacks there is no amount of AD that would match.
  const worth = [['Pen alone', comparison.penEquivalent], ['Full upgrade', equivalent]].filter(([, amount]) => Number.isFinite(amount));
  if (worth.length) lines.push(`${worth.map(([label, amount]) => `${label} ≈ +${whole.format(amount)} ${stat}`).join(' · ')}.`);
  if (!alternatives[0].gold) lines.push(`Raw ${/ (AD|AP)$/.exec(alternatives[0].name)?.[1] ?? stat} uses the same gold at basic component prices.`);
  if (topTarget) lines.push(`Penetration helps most against ${topTarget}.`);
  lines.push('Same hits, against the Armor and Magic Resist enemies usually reach in the next minutes. Spell scaling is approximate. Most item and rune effects only gain from penetration. Excludes healing reduction and utility.');
  if (pen.advice.kind === 'full-build') lines.push('Every slot holds a finished item, so the real gain is smaller than shown.');
  if (/^Finish /.test(pen.advice.title)) lines.push('Your parts already cover at least half of the first item.');
  else if (pen.advice.kind !== 'full-build') lines.push('The order follows the damage gained for each gold you still have to spend.');
  if (pen.advice.closeCall) lines.push('The two are close, so either one is fine.');
  return lines.join('\n');
}

function renderPenetration(pen, state) {
  const card = get('damagePen');
  if (!card) return;
  const enemies = pen?.enemies || [];
  const hasData = enemies.length > 0;
  const live = !!state?.busy && hasData;
  card.querySelector('.damage-live').classList.toggle('hidden', !live);
  card.querySelector('.damage-source').classList.toggle('hidden', !hasData);
  const controls = card.querySelector('.pen-controls');
  const adviceBox = card.querySelector('.damage-pen-advice');
  const legend = card.querySelector('.damage-pen-legend');
  const list = card.querySelector('.pen-enemy-list');
  const empty = card.querySelector('.damage-empty');

  if (!hasData) {
    controls.classList.add('hidden');
    adviceBox.classList.add('hidden');
    legend.classList.add('hidden');
    card.querySelector('.damage-value').textContent = '—';
    card.querySelector('.damage-rate').textContent = '';
    list.replaceChildren();
    empty.textContent = state?.busy ? 'Penetration value appears once enemy champions are seen.'
      : state?.sessionDirectory && !('penetration' in state) ? 'This game was saved before penetration was tracked. Your next tracked game will show it.'
        : state?.sessionDirectory ? 'No penetration data was recorded for this game.' : 'Start tracking to see enemy Armor, MR, and penetration value.';
    empty.classList.remove('hidden');
    return;
  }

  const hybrid = pen.primarySchool === 'hybrid';
  const firstHybrid = pen.defaultSchool === 'magic' ? 'magic' : 'physical';
  const secondHybrid = firstHybrid === 'magic' ? 'physical' : 'magic';
  // Only one % Armor Pen item fits a build. With Black Cleaver in it, Lethality is what is left to buy.
  const view = penView || (!hybrid && pen.currentPen[pen.defaultSchool]?.slotTaken ? 'flat' : 'percent');
  card.querySelector(`[name="penView"][value="${view}"]`).checked = true;
  const school = hybrid ? (view === 'flat' ? secondHybrid : firstHybrid) : pen.defaultSchool;
  const mode = hybrid || view !== 'flat' ? 'percent' : 'flat';
  const bench = pen.benchmarks[school];
  const curPen = pen.currentPen[school];
  const stats = pen.schools[school];
  const isOwnedView = mode === 'percent' && !!curPen.hasCompleted;

  controls.classList.remove('hidden');
  if (hybrid) {
    const hybridLabel = (side) => pen.currentPen[side]?.hasCompleted
      ? `Your ${side === 'magic' ? 'Magic' : 'Armor'} pen`
      : `${side === 'magic' ? 'Magic' : 'Armor'} (${percent.format(pen.benchmarks[side].percent)})`;
    card.querySelector('.pen-seg-a').textContent = hybridLabel(firstHybrid);
    card.querySelector('.pen-seg-b').textContent = hybridLabel(secondHybrid);
  } else {
    card.querySelector('.pen-seg-a').textContent = curPen.hasCompleted ? 'Your pen' : bench.percentLabel;
    card.querySelector('.pen-seg-b').textContent = bench.flatLabel;
  }
  // A hybrid damage split turns the switch into a choice of damage type.
  const resistLabel = (side) => side === 'magic' ? 'Magic Resist' : 'Armor';
  const tips = hybrid
    ? [firstHybrid, secondHybrid].map((side) =>
      `See what ${side === 'magic' ? 'Magic' : 'Armor'} Pen adds against each enemy’s live ${resistLabel(side)}.`)
    : ['Compare percentage penetration against each enemy’s live resistance.',
      'Compare flat penetration or Lethality against each enemy’s live resistance.'];
  [card.querySelector('.pen-seg-a'), card.querySelector('.pen-seg-b')].forEach((segment, index) => {
    const label = segment.closest('label');
    label.title = tips[index];
    label.querySelector('input').setAttribute('aria-description', tips[index]);
  });

  const headlineGain = isOwnedView ? stats.currentBoost : mode === 'flat' ? stats.flatPenGain : stats.pctPenGain;
  const headlineExtra = isOwnedView ? stats.currentBonusDmg : mode === 'flat' ? stats.flatPenExtraDmg : stats.pctPenExtraDmg;
  const showOwnedSplit = isOwnedView && curPen.percent > 0 && curPen.flat >= 1 && stats.currentPctBoost != null;
  // Pen only boosts one damage type. The headline is the gain on all of the
  // player's damage, so it scales with that type's share of it.
  const knownShare = pen.totals?.dealt >= 300;
  const schoolShare = knownShare ? pen.schoolShares?.[school] || 0 : 1;
  const scaled = knownShare && schoolShare < 0.995;
  card.querySelector('.damage-value').textContent = formatSignedPct(scaled ? headlineGain * schoolShare : headlineGain);

  const schoolName = school === 'physical' ? 'physical' : 'magic';
  const flatLabelShort = school === 'physical' ? 'Lethality' : 'Flat MPen';
  let penSource;
  if (isOwnedView) {
    if (showOwnedSplit) {
      penSource = `from ${percent.format(curPen.percent)} + ${Math.round(curPen.flat)} ${flatLabelShort}`;
    } else if (curPen.hasMultipleSources && curPen.percent > 0) {
      penSource = `from ${percent.format(curPen.percent)} ${school === 'physical' ? 'Armor' : 'Magic'} Pen`;
    } else if (curPen.percent <= 0 && curPen.flat < 1 && stats.currentBonusDmg >= 100) {
      penSource = `from ${curPen.itemName || 'your pen'} (stacks in combat)`;
    } else {
      penSource = `from ${curPen.itemName || 'your pen'}`;
    }
  } else {
    penSource = `with ${mode === 'flat' ? bench.flatLabel : bench.percentLabel} alone`;
  }
  const details = scaled
    ? [`more damage ${penSource}`,
      `${formatSignedPct(headlineGain)} on ${schoolName} damage, ${percentOf(schoolShare)} of what you deal`]
    : [`more ${schoolName} damage ${penSource}`];
  if (stats.mitigated >= 100) {
    details.push(`${resistLabel(school)} blocked ${whole.format(stats.mitigated)} (${percentOf(stats.mitigatedShare)})`);
  }
  if (headlineExtra >= 100) {
    details.push(isOwnedView ? `+${whole.format(headlineExtra)} damage so far` : `≈\u00a0+${whole.format(headlineExtra)} on what you dealt so far`);
  }
  if (hybrid && stats.flatPenGain >= 0.05) {
    details.push(`${bench.flatLabel}: ${formatSignedPct(stats.flatPenGain)}`);
  }
  if (pen.gaps) details.push('a few hits may be missing');
  card.querySelector('.damage-rate').textContent = joined(details);

  const message = cardMessage(state, 'offense', penetrationMessage(pen.advice, live));
  if (message) {
    adviceBox.classList.remove('hidden');
    adviceBox.title = purchaseTip(pen);
    adviceBox.dataset.tone = message.tone;
    card.querySelector('.damage-pen-advice-title').textContent = message.title;
    card.querySelector('.damage-pen-advice-text').textContent = message.text;
    card.querySelector('.damage-pen-advice-detail').textContent = message.detail ?? '';
  } else {
    adviceBox.classList.add('hidden');
  }

  legend.classList.remove('hidden');
  const primaryLegend = card.querySelector('.pen-legend-primary');
  const secondaryLegend = card.querySelector('.pen-legend-secondary');
  primaryLegend.dataset.type = school;
  if (showOwnedSplit) {
    primaryLegend.textContent = `% Pen (${formatSignedPct(stats.currentPctBoost)})`;
    secondaryLegend.dataset.type = `${school}-flat`;
    secondaryLegend.textContent = `${flatLabelShort} (${formatSignedPct(stats.currentFlatBoost)})`;
    secondaryLegend.classList.remove('hidden');
  } else {
    primaryLegend.textContent = `${school === 'physical' ? 'Armor' : 'Magic Resist'} · avg ${Math.round(stats.weightedResist)}`;
    secondaryLegend.classList.add('hidden');
  }
  card.querySelector('.pen-legend-note').textContent = isOwnedView
    ? `+% ${schoolName} damage from your pen · right: bonus damage so far`
    : `+% ${schoolName} damage it would add · right: on what you dealt so far`;

  const sorted = [...enemies].sort((a, b) =>
    (b.dealt?.[school] || 0) - (a.dealt?.[school] || 0) ||
    ((school === 'physical' ? b.armor : b.mr) ?? -1) - ((school === 'physical' ? a.armor : a.mr) ?? -1));
  const gains = sorted.map((enemy) => {
    const s = enemy[school];
    return isOwnedView ? s.currentBoost : mode === 'flat' ? s.flatPenGain : s.pctPenGain;
  });
  const maxGain = Math.max(0.05, ...gains);
  morphChildren(list, sorted.map((enemy) => penEnemyRow(enemy, school, mode, isOwnedView, showOwnedSplit, bench, maxGain)));
  empty.classList.add('hidden');
}

const GOLD_SOURCES = {
  matchHistory: ['Match History', 'Final total gold earned reported by League after the match.'],
  spectator: ['Spectator + live', 'Confirmed gold from League’s spectator feed, with live estimated income added since the last keyframe.'],
  live: ['Live estimate', 'Live gold estimated from passive income, CS, kills, assists, objectives and visible items. Your own gold is tracked directly.']
};

// Smaller leads than this are within the error of an estimate, so they get no colour.
const LANE_NOISE = 150;
const TEAM_NOISE = 300;
function goldDiff(diff, estimated, noise) {
  const unsure = estimated && Math.abs(diff) < noise;
  return { text: diff === 0 ? 'Even' : `${unsure ? '≈ ' : ''}${signedGold(diff)}`, tone: unsure || diff === 0 ? 'even' : diff > 0 ? 'ahead' : 'behind' };
}

function goldPlayerTitle(player) {
  if (!player) return '';
  const parts = [player.name, `${player.estimated ? '≈ ' : ''}${whole.format(player.gold)} gold`];
  if (player.confirmedGold != null && player.liveGold > 0) {
    parts.push(`${whole.format(player.confirmedGold)} confirmed + ${player.estimated ? '≈ ' : ''}${whole.format(player.liveGold)} live`);
  }
  if (player.itemGold != null) parts.push(`Items ${whole.format(player.itemGold)}`);
  if (player.unspent != null) parts.push(`${player.you ? 'Unspent' : 'Est. unspent'} ${unspentGold(player)}`);
  if (player.cs != null) parts.push(`${player.csPartial ? 'at least ' : ''}${whole.format(player.cs)} CS`);
  if ([player.kills, player.deaths, player.assists].every((value) => Number.isInteger(value))) {
    parts.push(`${player.kills}/${player.deaths}/${player.assists}`);
  }
  return parts.join(' · ');
}

// Late in ARAM an opponent's unspent gold is a rough guess.
const unspentGold = (player) => `${player.unspentRough ? '≈ ' : ''}${whole.format(player.unspent)}${player.unspentRough ? ' (rough)' : ''}`;

function goldSideNode(player, side, hasLanes) {
  const box = element('div', `gold-side ${side}${player?.you ? ' is-you' : ''}${!player ? ' is-empty' : ''}`);
  if (!player) return box;
  box.title = goldPlayerTitle(player);
  const badge = championBadge(player.name, 'damage-slot gold-badge');
  const name = element('span', 'gold-name', player.name);
  if (player.you) name.append(element('span', 'damage-you', 'You'));
  // With CS next to it there is only room for the number. The line above says what it is.
  const showCs = hasLanes && player.cs != null;
  const notes = [player.unspent != null && `${player.unspentRough ? '≈ ' : ''}${short(player.unspent)}${showCs ? 'g' : ' unspent'}`,
    showCs && `${player.csPartial ? '≥ ' : ''}${whole.format(player.cs)} CS`].filter(Boolean).join(' · ');
  if (notes) name.append(element('small', 'gold-note', notes));
  const value = element('span', 'gold-value', `${player.estimated ? '≈' : ''}${whole.format(player.gold)}`);
  if (side === 'ally') box.append(badge, name, value);
  else box.append(value, name, badge);
  return box;
}

function goldMatchupRow(matchup, compact, hasLanes) {
  const row = element('li', `gold-row${matchup.isYou ? ' is-you' : ''}${compact ? ' is-compact' : ''}`);
  const center = element('div', 'gold-center');
  if (matchup.laneLabel) center.append(element('span', 'gold-lane', matchup.laneLabel));
  const diffValue = matchup.diff;
  if (diffValue != null) {
    const { text, tone } = goldDiff(diffValue, matchup.ally?.estimated || matchup.enemy?.estimated, LANE_NOISE);
    const diff = element('span', 'gold-diff', text);
    // Without lanes the two are only equally high in their teams, not opponents.
    diff.dataset.tone = hasLanes ? tone : 'even';
    center.append(diff);
    if (!hasLanes) center.title = `Both teams are sorted by gold. This is the difference between the two players at ${matchup.laneLabel}, not a lane.`;
  }
  const allyGold = Math.max(0, matchup.ally?.gold || 0);
  const enemyGold = Math.max(0, matchup.enemy?.gold || 0);
  const sum = allyGold + enemyGold;
  const bar = element('span', 'gold-row-bar');
  const allyFill = element('i');
  allyFill.dataset.side = 'ally';
  allyFill.style.width = `${sum > 0 ? (allyGold / sum) * 100 : 50}%`;
  const enemyFill = element('i');
  enemyFill.dataset.side = 'enemy';
  enemyFill.style.width = `${sum > 0 ? (enemyGold / sum) * 100 : 50}%`;
  bar.append(allyFill, enemyFill);
  row.append(goldSideNode(matchup.ally, 'ally', hasLanes), center, goldSideNode(matchup.enemy, 'enemy', hasLanes), bar);
  if (compact) {
    const subParts = [];
    if (matchup.ally?.itemGold != null) {
      subParts.push(`Your items ${whole.format(matchup.ally.itemGold)}${matchup.ally.unspent != null ? ` · Unspent ${unspentGold(matchup.ally)}` : ''}`);
    }
    if (matchup.enemy?.itemGold != null) {
      subParts.push(`Their items ${whole.format(matchup.enemy.itemGold)}${matchup.enemy.unspent != null ? ` · Est. unspent ${unspentGold(matchup.enemy)}` : ''}`);
    }
    if (subParts.length) row.append(element('small', 'gold-compact-detail', subParts.join(' · ')));
  }
  return row;
}

function renderGold(gold, state) {
  const card = get('damageGold');
  if (!card) return;
  const teams = (gold?.teams || []).filter((group) => group.players?.length);
  const hasData = teams.length > 0;
  const final = gold?.source === 'matchHistory';
  const liveOnly = gold?.source === 'live';
  const live = !final && hasData && !!state?.busy;

  const chip = card.querySelector('.damage-source');
  const [label, description] = GOLD_SOURCES[final ? 'matchHistory' : liveOnly ? 'live' : 'spectator'];
  chip.textContent = label;
  chip.title = description;
  chip.classList.toggle('hidden', !hasData);
  card.querySelector('.damage-live').classList.toggle('hidden', !live);

  const box = card.querySelector('.gold-team-box');
  box.classList.toggle('hidden', !hasData);

  const list = card.querySelector('.gold-matchups');
  const empty = card.querySelector('.damage-empty');
  if (!hasData) {
    list.replaceChildren();
    empty.textContent = state?.busy ? 'Gold appears once the match starts.'
      : state?.sessionDirectory && !('gold' in state) ? 'This game was saved before gold was tracked. Your next tracked game will show it.'
        : state?.sessionDirectory ? 'No gold was recorded for this game.' : 'Start tracking to compare everyone’s live gold.';
    empty.classList.remove('hidden');
    return;
  }

  const allyGroup = teams.find((group) => group.side === 'ally') || teams[0];
  const enemyGroup = teams.find((group) => group.side === 'enemy') || (teams.length > 1 ? teams[1] : null);
  const allyTotal = (allyGroup?.players || []).reduce((sum, player) => sum + (player.gold || 0), 0);
  const enemyTotal = (enemyGroup?.players || []).reduce((sum, player) => sum + (player.gold || 0), 0);
  const allyEstimated = (allyGroup?.players || []).some((player) => player.estimated);
  const enemyEstimated = (enemyGroup?.players || []).some((player) => player.estimated);
  const teamSum = allyTotal + enemyTotal;

  card.querySelector('.gold-ally-total').textContent = `${allyEstimated ? '≈ ' : ''}${whole.format(allyTotal)}`;
  card.querySelector('.gold-enemy-total').textContent = enemyGroup ? `${enemyEstimated ? '≈ ' : ''}${whole.format(enemyTotal)}` : '—';
  const diffNode = card.querySelector('.gold-team-diff');
  if (enemyGroup) {
    const { text, tone } = goldDiff(allyTotal - enemyTotal, allyEstimated || enemyEstimated, TEAM_NOISE);
    diffNode.textContent = text;
    diffNode.dataset.tone = tone;
  } else {
    diffNode.textContent = '';
    diffNode.dataset.tone = 'even';
  }
  const allyBar = card.querySelector('.gold-team-bar [data-side="ally"]');
  const enemyBar = card.querySelector('.gold-team-bar [data-side="enemy"]');
  allyBar.style.width = `${teamSum > 0 ? (allyTotal / teamSum) * 100 : 50}%`;
  enemyBar.style.width = `${teamSum > 0 ? (enemyTotal / teamSum) * 100 : 50}%`;
  enemyBar.classList.toggle('hidden', !enemyGroup);

  const me = teams.flatMap((group) => group.players).find((player) => player.you);
  const details = [];
  if (final) details.push('Final total gold');
  else if (liveOnly) details.push('Estimated live');
  else if (Number.isFinite(gold.gameTime)) {
    details.push(gold.liveSince != null ? `Exact until ${clock(gold.gameTime)}, estimated since` : `As of ${clock(gold.gameTime)}`);
  }
  if (!final && me?.unspent != null) details.push(`Your unspent: ${whole.format(me.unspent)}`);
  const richest = [...(enemyGroup?.players || [])].sort((a, b) => b.gold - a.gold)[0];
  if (richest?.gold > 0 && enemyGroup.players.length > 1) details.push(`Richest enemy: ${richest.name} ${richest.estimated ? '≈\u00a0' : ''}${whole.format(richest.gold)}`);
  card.querySelector('.gold-meta').textContent = details.join(' · ');

  const { rows, hasLanes } = pairGoldMatchups(teams);
  if (hasLanes && !final) card.querySelector('.gold-meta').append(element('span', 'gold-note', ' · Next to the names: unspent gold and CS'));
  const views = hasLanes
    ? { team: 'Compare every opposing lane side by side, plus the total team gold bar.', compact: 'Keep the team gold bar on top and show only you against your lane opponent.' }
    : { team: 'Both teams sorted by gold, plus the total team gold bar.', compact: 'Keep the team gold bar on top and show only you and the enemy at your place in their team.' };
  for (const option of card.querySelectorAll('[name="goldView"]')) {
    option.closest('label').title = views[option.value];
    option.setAttribute('aria-description', views[option.value]);
  }
  const compact = goldView === 'compact';
  const visible = compact ? [rows.find((row) => row.isYou) || rows[0]].filter(Boolean) : rows;
  morphChildren(list, visible.map((row) => goldMatchupRow(row, compact, hasLanes)));
  empty.classList.add('hidden');
}

// The strip on top, so a glance is enough mid-game.
function renderAdvice(state) {
  const box = get('damageAdvice');
  if (!box) return;
  const items = openAdvice(state, { tip: purchaseTip(state?.penetration) });
  box.classList.toggle('hidden', !items.length);
  // Updated in place, so a click is never lost to a refresh.
  morphChildren(box, items.map((message) => {
    const item = element('button', 'damage-advice-item');
    item.type = 'button';
    item.dataset.card = message.card;
    if (message.view) item.dataset.view = message.view;
    item.dataset.tone = message.tone;
    item.title = message.tip || 'Show this card';
    const icon = element('span', 'damage-advice-icon', message.glyph);
    showItemIcon(icon, message.buy?.id);
    const body = element('span', 'damage-advice-body');
    body.append(element('strong', null, message.title), element('span', null, message.text));
    item.append(icon, body);
    return item;
  }));
}

// When dragon, Baron and inhibitors are back.
function renderObjectives(state) {
  const box = get('damageObjectives');
  const nodes = objectiveNodes(state);
  box.classList.toggle('hidden', !nodes.length);
  morphChildren(box, nodes);
}

const RANK_FORMATS = {
  ratio: (value, stat) => value.toLocaleString('en-US', { minimumFractionDigits: stat.digits, maximumFractionDigits: stat.digits }),
  percent: (value) => percent.format(value),
  signed: (value) => signedGold(value),
  whole: (value) => whole.format(value)
};

// You against your teammates on one stat at a time. Every tab shows your place.
function renderRank(state) {
  const card = get('damageRank');
  if (!card) return;
  const rankings = teamRankings(state);
  const tabs = get('damageRankTabs');
  for (const stat of rankings) {
    const place = tabs.querySelector(`[data-stat="${stat.id}"] .rank-tab-place`);
    if (!place) continue;
    place.closest('label').classList.toggle('hidden', stat.hidden);
    place.textContent = stat.place ? ordinal(stat.place) : '—';
    if (stat.place) place.dataset.place = String(stat.place);
    else delete place.dataset.place;
  }
  // Keep the saved choice for the next game that has the stat.
  const stat = rankings.find((entry) => entry.id === rankView && !entry.hidden) || rankings[0];
  const option = tabs.querySelector(`[data-stat="${stat.id}"] input`);
  if (option) option.checked = true;
  const format = (value) => RANK_FORMATS[stat.format](value, stat);
  const has = stat.rows.length > 0;
  const mine = stat.rows.find((row) => row.you);
  card.querySelector('.damage-live').classList.toggle('hidden', !(state?.busy && has));
  card.querySelector('.damage-source').classList.toggle('hidden', !has);
  card.querySelector('.damage-value').textContent = stat.place ? ordinal(stat.place) : '—';
  setPlace(card, stat.place, stat.of);
  card.querySelector('.damage-rate').textContent = mine ? `${format(mine.value)} ${stat.unit}` : has ? stat.unit : '';
  card.querySelector('.damage-rate').title = stat.title;
  const values = stat.rows.map((row) => Math.abs(row.value));
  const top = Math.max(0, ...values);
  morphChildren(card.querySelector('.damage-breakdown'), stat.rows.map((player) => {
    const behind = stat.format === 'signed' && player.value < 0;
    const row = element('li', `damage-row damage-team-row group-${behind ? 'enemy' : 'ally'}${player.you ? ' is-you' : ''}`);
    const badge = championBadge(player.name);
    const name = element('span', 'damage-row-name', player.name);
    if (player.you) name.append(element('span', 'damage-you', 'You'));
    if (player.detail) name.append(element('small', null, player.detail));
    const bar = element('span', 'damage-row-bar');
    const fill = element('i');
    fill.style.width = `${top > 0 ? Math.max(1.5, (Math.abs(player.value) / top) * 100) : 0}%`;
    bar.append(fill);
    row.append(badge, name, element('span', 'damage-row-value', format(player.value)),
      element('span', 'damage-row-share', player.place ? ordinal(player.place) : '—'), bar);
    row.title = `${player.name} · ${format(player.value)} ${stat.unit}`;
    return row;
  }));
  const empty = card.querySelector('.damage-empty');
  empty.textContent = state?.busy || state?.sessionDirectory
    ? `${stat.label} needs ${stat.needs}. It appears once that data is in.`
    : 'Start tracking to see how you rank on your team.';
  empty.classList.toggle('hidden', has);
}

function renderStatus(state, view) {
  const box = get('damageStatus');
  const stateName = actionError || state.error ? 'error' : state.state || 'off';
  box.dataset.state = stateName;
  const text = actionError || state.error || (state.state === 'error' && state.detail) ||
    state.captureLimit ||
    (state.continuous && state.state === 'waiting' && 'Always on · waiting for a match') ||
    (!state.busy && state.viewId && STATUS.complete) ||
    // A starting recorder may be waiting for the previous one rather than for Windows.
    (state.state === 'starting' && state.detail) ||
    (state.state === 'complete' && /before a game/i.test(state.detail || '') ? state.detail : STATUS[state.state]) ||
    state.detail || STATUS.off;
  get('damageRecordingStatus').textContent = text;
  const gameTime = state.busy ? state.gameTime : view.gameTime;
  get('damageGameTime').textContent = gameTime == null ? '' : clock(gameTime);
  const toggle = get('damageToggle');
  const stopping = ['stopping', 'converting'].includes(state.state);
  toggle.textContent = state.busy ? (stopping ? 'Stopping…' : 'Stop') : 'Start tracking';
  toggle.title = state.busy ? 'Stop tracking' : '';
  toggle.classList.toggle('primary', !state.busy);
  toggle.classList.toggle('danger', !!state.busy);
  toggle.disabled = stopping || actionPending === 'damageToggle';
  get('damageMode').disabled = state.busy || actionPending === 'damageToggle';
  get('damageFolder').disabled = !view.sessionDirectory || actionPending === 'damageFolder';
  const fightGap = get('damageFightGap');
  fightGap.disabled = !!(savedId && state.viewId);
  if (fightGap.disabled || document.activeElement !== fightGap) {
    const gap = fightGap.disabled ? view.fightGap : state.fightGap;
    fightGap.value = gap ?? fightGap.defaultValue;
  }
  get('damageRetentionDetails').textContent = state.retainResearch
    ? 'Development builds keep game traffic, snapshots and the League log on this computer for replay and debugging.'
    : 'The app saves a damage summary and champion lineup for each match. Game traffic is temporarily captured while tracking.';
  get('damageRecordingDetails').textContent = view.sessionDirectory && view.retainResearch !== false
    ? `This recording: ${whole.format(view.samples)} game snapshots · ${view.originalLogSaved ? 'game log saved' : 'game log not saved yet'}.` : '';
}

function render(recordingState) {
  recording = recordingState;
  const state = recording.view ?? recording;
  lastState = state;
  renderStatus(recording, state);
  // Skip DOM work when the meter has not changed since the last refresh.
  const signature = JSON.stringify(state);
  if (signature === lastRendered && !iconsDue()) return;
  lastRendered = signature;
  const meter = state.meter;
  // Games that lost a handful of packets still matched League's final totals.
  const lossy = meter?.missed >= LOSSY_PACKETS;
  const coverage = meter
    ? [meter.partial && `tracked from ${clock(meter.startedAt)}`, meter.gaps && (lossy ? 'some hits are missing' : 'a few hits may be missing'),
      meter.missed && `${whole.format(meter.missed)} lost ${meter.missed === 1 ? 'packet' : 'packets'}`].filter(Boolean).join(' · ')
    : state.meterStatus || (state.busy ? 'Waiting for game data.' : 'Start tracking to see your live stats.');
  get('damageCoverage').textContent = coverage.charAt(0).toUpperCase() + coverage.slice(1);
  get('damageCoverage').classList.toggle('warn', !!(meter?.partial || lossy));
  if (layoutView === 'compact') {
    renderCompact(state);
    return;
  }
  const matchTotal = state.matchTotals?.[targetScope];
  renderCard('damageTotal', matchTotal ?? meter?.total);
  renderTeam(state.team, state);
  renderHealing(state.healing, state);
  renderDefense(get('damageDefense'), state);
  renderPenetration(state.penetration, state);
  renderFight(meter);
  renderParties('damageTaken', state.incoming, state.incoming?.attackers, { champions: true });
  renderParties('damageDealt', state.dealt, state.dealt?.targets, { toKill: new Map((state.penetration?.enemies || []).map((enemy) => [enemy.name, enemy.effectiveHealth])) });
  renderGold(state.gold, state);
  renderRank(state);
  renderAdvice(state);
  renderObjectives(state);
}

function renderCompact(state) {
  const decisions = openAdvice(state, { compact: true, tip: purchaseTip(state?.penetration) });
  // The first line says why there are no numbers. With advice in its place, the line under the toolbar does.
  get('damageCoverage').classList.toggle('is-reason', !state?.meter && !!state?.meterStatus && decisions.length > 0);
  renderGlance(get('damageGlance'), state, { decisions, live: !!state?.busy });
}

// The Compact view picks its boards by the size of the window.
function watchGlanceSize() {
  new ResizeObserver(() => { if (layoutView === 'compact' && lastState) renderCompact(lastState); }).observe(get('damageGlance'));
}

// Compact and Detailed show the same game. Only the visible one is drawn.
function setLayoutView(view) {
  layoutView = view === 'compact' ? 'compact' : 'detailed';
  const compact = layoutView === 'compact';
  get('damageTabPanel').dataset.view = layoutView;
  get('damageGlance').classList.toggle('hidden', !compact);
  for (const option of document.querySelectorAll('[name="damageLayout"]')) option.checked = option.value === layoutView;
  // The window may have changed size since the cards were last visible.
  if (!compact) fitColumns();
  lastRendered = '';
  if (recording) render(recording);
  if (targetScope === 'all') void refresh();
}

function renderFight(meter) {
  const recap = meter?.deathRecap;
  // A poke you did not answer does not wipe the last real fight.
  const fight = recap ?? fightToShow(meter?.fights);
  renderCard('damageFight', fight, { recap: !!recap, live: !recap && !!fight?.active });
  // Games saved before this was tracked have no received damage per fight.
  const box = get('damageFight').querySelector('.fight-taken');
  const attackers = (fight?.taken?.attackers || []).filter((attacker) => attacker.amount > 0).sort((a, b) => b.amount - a.amount);
  box.classList.toggle('hidden', !attackers.length);
  if (!attackers.length) return;
  box.querySelector('.fight-taken-title').textContent = recap ? 'Who hit you before you died' : 'Who hit you';
  box.querySelector('b').textContent = whole.format(fight.taken.total);
  morphChildren(box.querySelector('.damage-breakdown'), attackers.slice(0, FIGHT_ATTACKERS)
    .map((attacker) => partyRow(attacker, attackers[0].amount, fight.taken.total)));
}

function renderHistory(games) {
  historyGames = games;
  const selector = get('damageHistory');
  selector.replaceChildren(element('option', null, 'Current / latest'));
  selector.options[0].value = '';
  for (const game of games) {
    const time = Date.parse(game.startedAt);
    const label = [game.champion, Number.isFinite(time) && gameDate.format(time)].filter(Boolean).join(' · ');
    const option = element('option', null, label || 'Saved game');
    option.value = game.id;
    selector.append(option);
  }
  const selected = games.find(game => game.recordings.some(part => part.id === savedId));
  selector.value = selected?.id || '';
  selector.title = selector.selectedOptions[0]?.textContent || '';
  const parts = get('damageRecording');
  parts.replaceChildren();
  get('damageRecordingSelect').classList.toggle('hidden', !(selected?.recordings.length > 1));
  if (selected?.recordings.length > 1) {
    for (const [index, part] of selected.recordings.entries()) {
      const option = element('option', null, `Part ${selected.recordings.length - index} · ${gameDate.format(Date.parse(part.startedAt))}`);
      option.value = part.id;
      parts.append(option);
    }
    parts.value = savedId;
  }
}

// Compact counts damage to champions. The switch for all targets belongs to the cards.
const scope = () => layoutView === 'compact' ? 'champion' : targetScope;

function selectSaved(id) {
  savedId = id;
  // Compact has no game picker, except while an old game is on screen.
  get('damageTabPanel').classList.toggle('has-saved', !!id);
}

async function refresh() {
  if (!panelActive) return;
  if (pending) { refreshQueued = true; return; }
  pending = true;
  const requestedScope = scope();
  const requestedId = savedId;
  try {
    const state = await window.api.getDamageStatus(requestedScope, requestedId);
    if (requestedScope === scope() && requestedId === savedId) render(state);
    if (state.historyRevision !== historyRevision) {
      renderHistory(await window.api.getDamageHistory());
      historyRevision = state.historyRevision;
      if (!state.sessionDirectory && !state.view) refreshQueued = true;
    }
  }
  catch (error) {
    get('damageStatus').dataset.state = 'error';
    get('damageRecordingStatus').textContent = error.message;
  }
  finally {
    pending = false;
    if (refreshQueued) { refreshQueued = false; void refresh(); }
  }
}

function refreshDamageSelection({ changingGame = false } = {}) {
  lastRendered = '';
  get('damageCoverage').textContent = 'Loading damage…';
  renderCard('damageTotal');
  renderTeam(changingGame ? null : lastState?.team, changingGame ? null : lastState);
  renderHealing(changingGame ? null : lastState?.healing, changingGame ? null : lastState);
  renderDefense(get('damageDefense'), changingGame ? null : lastState);
  renderPenetration(changingGame ? null : lastState?.penetration, changingGame ? null : lastState);
  renderFight();
  renderParties('damageTaken', null, null, { champions: true });
  renderParties('damageDealt');
  renderGold(changingGame ? null : lastState?.gold, changingGame ? null : lastState);
  renderRank(changingGame ? null : lastState);
  renderAdvice(changingGame ? null : lastState);
  renderObjectives(changingGame ? null : lastState);
  void refresh();
}

export const CARD_IDS = ['damageTotal', 'damageFight', 'damageTeam', 'damageGold', 'damageHealing', 'damageDefense', 'damagePen', 'damageTaken', 'damageDealt', 'damageRank'];

// A saved card order, with cards it does not know placed after the nearest
// card that comes before them by default.
export function mergeCardOrder(saved, defaults) {
  const order = [...new Set(saved.filter((id) => defaults.includes(id)))];
  defaults.forEach((id, index) => {
    if (order.includes(id)) return;
    const previous = defaults.slice(0, index).reverse().find((card) => order.includes(card));
    order.splice(previous ? order.indexOf(previous) + 1 : 0, 0, id);
  });
  return order;
}
const cards = () => [...document.querySelectorAll('#damageCards .damage-card')];

// Default arrangement per column count. Your own numbers and what hits you sit
// on the left, both teams on the right. The columns are close to equally tall.
export const DEFAULT_COLUMNS = {
  1: [CARD_IDS],
  2: [['damageTotal', 'damageTaken', 'damageDefense', 'damagePen', 'damageDealt', 'damageFight'],
    ['damageTeam', 'damageGold', 'damageHealing', 'damageRank']],
  3: [['damageTotal', 'damageFight', 'damageDealt', 'damageRank'], ['damageTaken', 'damageDefense', 'damagePen', 'damageGold'],
    ['damageTeam', 'damageHealing']],
  4: [['damageTotal', 'damageFight', 'damageDealt'], ['damageTaken', 'damageDefense', 'damagePen'], ['damageTeam', 'damageRank'],
    ['damageGold', 'damageHealing']]
};
// Rough card heights, for spreading a reordered list over several columns.
const CARD_WEIGHTS = { damageTotal: 35, damageFight: 33, damageTeam: 59, damageGold: 33, damageHealing: 64,
  damageDefense: 40, damagePen: 44, damageTaken: 48, damageDealt: 32, damageRank: 36 };
const COLLAPSED_WEIGHT = 13;
// Arrangements used since the start, so a card is where it was when a window size comes back.
let arranged = {};
let columns = 0;
let savedOrder = null;
let savedColumns = {};

function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage unavailable. */ }
}

// Every column count keeps its own arrangement, so the wide window on the
// second screen and the small one do not disturb each other.
function saveCardOrder() {
  const lists = [...document.querySelectorAll('#damageCards > .damage-col')]
    .map((column) => [...column.children].map((card) => card.id));
  savedColumns = { ...savedColumns, [lists.length]: lists };
  // The single column is the base for every width without its own arrangement.
  arranged = lists.length === 1 ? {} : { ...arranged, [lists.length]: lists };
  store('damageCardColumns', savedColumns);
  if (lists.length === 1) store('damageCardOrder', savedOrder = lists[0]);
}

function layoutCards(count) {
  columns = count;
  // A collapsed card only shows its summary, and a card without data takes no room.
  const weights = Object.fromEntries(Object.entries(CARD_WEIGHTS).map(([id, weight]) =>
    [id, id === 'damageDefense' && !lastState?.defense ? 0 : collapsedCards.has(id) ? Math.min(weight, COLLAPSED_WEIGHT) : weight]));
  const lists = arranged[count] ??= columnsFor(count, { defaults: DEFAULT_COLUMNS, saved: savedColumns, order: savedOrder, weights });
  get('damageCards').replaceChildren(...lists.map((ids) => {
    const column = element('div', 'damage-col');
    column.append(...ids.map(get));
    return column;
  }));
}

function fitColumns() {
  const count = columnCount(get('damageCards').clientWidth);
  if (get('damageCards').clientWidth && count !== columns) layoutCards(count);
}

// Up and down stay in the column. Left and right change it.
function moveCard(card, key) {
  if (key === 'ArrowUp') card.previousElementSibling?.before(card);
  else if (key === 'ArrowDown') card.nextElementSibling?.after(card);
  else {
    const column = card.parentElement;
    const target = key === 'ArrowLeft' ? column.previousElementSibling : column.nextElementSibling;
    if (!target) return;
    const place = [...column.children].indexOf(card);
    target.insertBefore(card, target.children[place] ?? null);
  }
  saveCardOrder();
}

export function normalizeCollapsedCards(saved, validIds = CARD_IDS) {
  if (!Array.isArray(saved)) return [];
  return [...new Set(saved.filter((id) => validIds.includes(id)))];
}

function saveCollapsedCards() {
  try { localStorage.setItem('damageCollapsedCards', JSON.stringify([...collapsedCards])); } catch { /* Storage unavailable. */ }
}

function syncCollapseButtons() {
  const list = cards();
  const total = list.length;
  let collapsedCount = 0;
  for (const card of list) {
    const collapsed = collapsedCards.has(card.id);
    if (collapsed) collapsedCount++;
    card.classList.toggle('is-collapsed', collapsed);
    const btn = card.querySelector('.damage-collapse');
    if (btn) {
      const title = card.querySelector('.damage-card-head h3')?.textContent || 'card';
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.setAttribute('aria-label', `${collapsed ? 'Expand' : 'Collapse'} the ${title} card`);
      btn.title = collapsed ? 'Expand card' : 'Collapse card';
    }
  }
  const collapseAll = get('damageCollapseAll');
  const expandAll = get('damageExpandAll');
  if (collapseAll) collapseAll.disabled = total === 0 || collapsedCount === total;
  if (expandAll) expandAll.disabled = total === 0 || collapsedCount === 0;
}

function setCardCollapsed(id, collapsed) {
  if (collapsed) collapsedCards.add(id);
  else collapsedCards.delete(id);
  saveCollapsedCards();
  syncCollapseButtons();
}

function setAllCardsCollapsed(collapsed) {
  collapsedCards.clear();
  if (collapsed) for (const card of cards()) collapsedCards.add(card.id);
  saveCollapsedCards();
  syncCollapseButtons();
}

// Cards reorder by dragging their header, or with the arrow keys on the grip.
function setupCardOrder() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('damageCardOrder')); } catch { /* Storage unavailable. */ }
  // Cards added after the order was saved go after the card they follow by default.
  savedOrder = Array.isArray(saved) ? mergeCardOrder(saved, CARD_IDS) : null;
  try { savedColumns = JSON.parse(localStorage.getItem('damageCardColumns')) || {}; } catch { savedColumns = {}; }
  let savedCollapsed = null;
  try { savedCollapsed = JSON.parse(localStorage.getItem('damageCollapsedCards')); } catch { /* Storage unavailable. */ }
  for (const id of normalizeCollapsedCards(savedCollapsed, CARD_IDS)) collapsedCards.add(id);
  const box = get('damageCards');
  let dragged = null;
  layoutCards(columnCount(box.clientWidth));
  // Only a new column count moves cards. Live data never does.
  new ResizeObserver(() => { if (!dragged) fitColumns(); }).observe(box);

  const panel = get('damageTabPanel');
  panel.addEventListener('dragover', (event) => {
    if (!dragged) return;
    event.preventDefault();
    // The free space below a column takes the card at its end.
    const column = event.target.closest?.('.damage-col');
    if (column && event.target === column && column.lastElementChild !== dragged) column.append(dragged);
  });
  panel.addEventListener('drop', (event) => { if (dragged) event.preventDefault(); });
  for (const card of cards()) {
    const head = card.querySelector('.damage-card-head');
    const title = head.querySelector('h3').textContent;
    const grip = element('button', 'damage-grip');
    grip.type = 'button';
    grip.title = 'Drag to move. Arrow keys work too.';
    grip.setAttribute('aria-label', `Move the ${title} card`);
    grip.addEventListener('keydown', (event) => {
      if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      moveCard(card, event.key);
      grip.focus();
    });
    const toggle = element('button', 'damage-collapse');
    toggle.type = 'button';
    toggle.draggable = false;
    toggle.addEventListener('click', (event) => {
      event.stopPropagation();
      setCardCollapsed(card.id, !collapsedCards.has(card.id));
    });
    head.prepend(grip);
    head.append(toggle);
    head.draggable = true;
    head.addEventListener('click', (event) => {
      if (event.target.closest('button')) return;
      setCardCollapsed(card.id, !collapsedCards.has(card.id));
    });
    head.addEventListener('dragstart', (event) => {
      if (event.target.closest('.damage-collapse')) { event.preventDefault(); return; }
      dragged = card;
      card.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', card.id);
    });
    head.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      dragged = null;
      saveCardOrder();
    });
    card.addEventListener('dragover', (event) => {
      if (!dragged || dragged === card) return;
      const { top, height } = card.getBoundingClientRect();
      if (event.clientY > top + height / 2) card.after(dragged);
      else card.before(dragged);
    });
  }
  get('damageCollapseAll')?.addEventListener('click', () => setAllCardsCollapsed(true));
  get('damageExpandAll')?.addEventListener('click', () => setAllCardsCollapsed(false));
  syncCollapseButtons();
}

function bind(id, action) {
  get(id).addEventListener('click', async () => {
    if (actionPending) return;
    const button = get(id);
    actionPending = id;
    button.disabled = true;
    actionError = '';
    try { await action(); }
    catch (error) { actionError = error.message; }
    finally {
      actionPending = '';
      button.disabled = false;
      lastRendered = '';
      await refresh();
    }
  });
}

export function setDamagePanelActive(active) {
  if (!active && !initialized) return;
  if (!initialized) {
    bind('damageToggle', async () => {
      if (recording?.busy) return window.api.stopDamageRecording();
      await window.api.startDamageRecording(get('damageMode').value);
      if (savedId) {
        const history = get('damageHistory');
        history.value = '';
        history.title = history.selectedOptions[0]?.textContent || '';
        selectSaved('');
        renderHistory(historyGames);
      }
    });
    bind('damageFolder', () => window.api.openDamageFolder(recording?.viewId));
    get('damageHistory').addEventListener('change', (event) => {
      selectSaved(event.target.value);
      renderHistory(historyGames);
      refreshDamageSelection({ changingGame: true });
    });
    get('damageRecording').addEventListener('change', (event) => {
      selectSaved(event.target.value);
      refreshDamageSelection({ changingGame: true });
    });
    setupCardOrder();
    watchGlanceSize();
    // Portraits arrive a moment after the numbers.
    onIcons(() => { lastRendered = ''; if (recording && panelActive) render(recording); });
    for (const more of document.querySelectorAll('#damageCards .damage-more')) {
      const id = more.closest('.damage-card').id;
      more.addEventListener('click', () => {
        if (!expandedCards.delete(id)) expandedCards.add(id);
        if (lastCards.has(id)) renderCard(id, ...lastCards.get(id));
      });
    }
    try { teamView = localStorage.getItem('teamDamageView') === 'takedowns' ? 'takedowns' : 'match'; } catch { /* Use default. */ }
    for (const option of document.querySelectorAll('[name="teamDamageView"]')) {
      option.setAttribute('aria-description', option.closest('label').title);
      option.checked = option.value === teamView;
      option.addEventListener('change', () => {
        if (!option.checked) return;
        teamView = option.value;
        try { localStorage.setItem('teamDamageView', teamView); } catch { /* Session preference still applies. */ }
        renderTeam(lastState?.team, lastState);
      });
    }
    try { goldView = localStorage.getItem('goldView') === 'compact' ? 'compact' : 'team'; } catch { /* Use default. */ }
    for (const option of document.querySelectorAll('[name="goldView"]')) {
      option.setAttribute('aria-description', option.closest('label').title);
      option.checked = option.value === goldView;
      option.addEventListener('change', () => {
        if (!option.checked) return;
        goldView = option.value;
        try { localStorage.setItem('goldView', goldView); } catch { /* Session preference still applies. */ }
        renderGold(lastState?.gold, lastState);
      });
    }
    try { healingView = localStorage.getItem('healingView') === 'shields' ? 'shields' : 'healing'; } catch { /* Use default. */ }
    for (const option of document.querySelectorAll('[name="healingView"]')) {
      option.setAttribute('aria-description', option.closest('label').title);
      option.checked = option.value === healingView;
      option.addEventListener('change', () => {
        if (!option.checked) return;
        healingView = option.value;
        try { localStorage.setItem('healingView', healingView); } catch { /* Session preference still applies. */ }
        renderHealing(lastState?.healing, lastState);
      });
    }
    try { penView = ['flat', 'percent'].find((view) => view === localStorage.getItem('penView')) || ''; } catch { /* Follow the build. */ }
    for (const option of document.querySelectorAll('[name="penView"]')) {
      option.setAttribute('aria-description', option.closest('label').title);
      option.checked = option.value === (penView || 'percent');
      option.addEventListener('change', () => {
        if (!option.checked) return;
        penView = option.value;
        try { localStorage.setItem('penView', penView); } catch { /* Session preference still applies. */ }
        renderPenetration(lastState?.penetration, lastState);
      });
    }
    const healSources = get('damageHealing').querySelector('.heal-sources');
    try { healSources.open = localStorage.getItem('healSources') === 'open'; } catch { /* Stay folded. */ }
    healSources.addEventListener('toggle', () => {
      try { localStorage.setItem('healSources', healSources.open ? 'open' : 'closed'); } catch { /* Session preference still applies. */ }
    });
    try {
      const saved = localStorage.getItem('rankView');
      if (RANK_STATS.some((stat) => stat.id === saved)) rankView = saved;
    } catch { /* Use default. */ }
    get('damageRankTabs').replaceChildren(...RANK_STATS.map((stat) => {
      const label = element('label');
      label.title = stat.title;
      label.dataset.stat = stat.id;
      const option = element('input');
      option.type = 'radio';
      option.name = 'rankView';
      option.value = stat.id;
      option.checked = stat.id === rankView;
      option.setAttribute('aria-description', stat.title);
      option.addEventListener('change', () => {
        if (!option.checked) return;
        rankView = stat.id;
        try { localStorage.setItem('rankView', rankView); } catch { /* Session preference still applies. */ }
        renderRank(lastState);
      });
      const text = element('span', null, stat.label);
      text.append(element('b', 'rank-tab-place', '—'));
      label.append(option, text);
      return label;
    }));
    try { setLayoutView(localStorage.getItem('damageLayout')); } catch { setLayoutView('detailed'); }
    for (const option of document.querySelectorAll('[name="damageLayout"]')) {
      option.setAttribute('aria-description', option.closest('label').title);
      option.addEventListener('change', () => {
        if (!option.checked) return;
        setLayoutView(option.value);
        try { localStorage.setItem('damageLayout', layoutView); } catch { /* Session preference still applies. */ }
      });
    }
    // An advice line opens its card.
    const openCard = (event) => {
      const item = event.target.closest('.damage-advice-item, .glance-step[data-card]');
      const card = get(item?.dataset.card);
      if (!card) return;
      // A look at one card is not a new preference, so the choice is not saved.
      if (layoutView === 'compact') setLayoutView('detailed');
      if (collapsedCards.has(card.id)) setCardCollapsed(card.id, false);
      // Serpent's Fang advice opens the Shields view of the Healing card.
      const view = card.querySelector(`[name="healingView"][value="${item.dataset.view}"]`);
      if (view && !view.checked) {
        view.checked = true;
        view.dispatchEvent(new Event('change'));
      }
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    get('damageAdvice').addEventListener('click', openCard);
    get('damageGlance').addEventListener('click', openCard);
    for (const option of document.querySelectorAll('[name="damageTargets"]')) {
      option.checked = option.value === targetScope;
      option.addEventListener('change', () => {
        if (!option.checked) return;
        targetScope = option.value;
        refreshDamageSelection();
      });
    }
    const fightGap = get('damageFightGap');
    let saved = null;
    try { saved = Number(localStorage.getItem('damageFightGap')); } catch { /* Storage unavailable. */ }
    if (Number.isInteger(saved) && saved >= 1 && saved <= 60) {
      fightGap.value = saved;
      window.api.setDamageFightGap(saved).catch(() => {});
    }
    fightGap.addEventListener('change', async () => {
      if (!fightGap.checkValidity() || !fightGap.value) {
        fightGap.value = localStorage.getItem('damageFightGap') || fightGap.defaultValue;
        return;
      }
      try {
        const state = await window.api.setDamageFightGap(Number(fightGap.value));
        localStorage.setItem('damageFightGap', String(state.fightGap));
        await refresh();
      } catch (error) { actionError = error.message; await refresh(); }
    });
    // Stop polling while the window is minimized, hidden in the tray or covered by the game.
    document.addEventListener('visibilitychange', schedule);
    initialized = true;
  }
  panelActive = active;
  schedule();
}

function schedule() {
  clearInterval(timer);
  timer = null;
  if (!panelActive || document.hidden) return;
  refresh();
  timer = setInterval(refresh, 1000);
}

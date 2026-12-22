// Looks back at a saved game: every finished item, judged by what was known
// when the player decided for it, and once more by what happened after.

import { incomingSplit, planItems, combined, usedSlots } from './advice.js';
import { analyzeState } from './analysis.js';
import { contextAfter, evaluateItem, MIN_INCOMING, MIN_OUTGOING, purchase } from './engine.js';
import { engineItem, enemyBody } from './gameContext.js';
import { restoreGame } from './gameLog.js';
import { summarizeLiveGame } from './liveState.js';
import { abilityPowerLean, itemPool } from './roles.js';

// A player has decided for an item once this much of it is paid.
const COMMITTED = 0.4;
// How far the look back reaches. Longer says more about the rest of the game
// than about the purchase.
const LOOK_BACK = 600;
const LOOK_BACK_MIN = 150;
const UNLISTED_FACTOR = 0.8;
const GRADES = [[0.93, 'best'], [0.72, 'good'], [0.45, 'okay'], [-Infinity, 'poor']];
const SCHOOLS = ['physical', 'magic', 'true'];

// Whether the fights so far say enough about what this class buys items for.
const measured = ({ view }) => (view.role === 'tank' ? view.sample.taken >= MIN_INCOMING : view.sample.dealt >= MIN_OUTGOING);

export const gradeOf = (share) => GRADES.find(([least]) => share >= least)[1];

// Every finished item with the trip it was completed on and the one the
// player decided on. Boots, potions and parts are not judged.
export function acquisitions(visits, items) {
  const found = [];
  visits.forEach((visit, index) => {
    const stock = [...visit.before];
    for (const id of visit.after) {
      const at = stock.indexOf(id);
      if (at >= 0) { stock.splice(at, 1); continue; }
      const item = items[id];
      if (!item?.finished || found.some((entry) => entry.id === id)) continue;
      let decided = index;
      for (let back = index - 1; back >= 0; back--) {
        const left = purchase({ id, stats: {}, cost: item.cost }, visits[back].after, items).cost;
        if (left > item.cost * (1 - COMMITTED)) break;
        decided = back;
      }
      found.push({ id, completed: visit.time, decided });
    }
  });
  return found;
}

const minus = (later, earlier) => Object.fromEntries(SCHOOLS.map((school) => [school, Math.max(0, (later?.[school] || 0) - (earlier?.[school] || 0))]));

// The fighting between two moments of a game, in the shape of a profile.
export function profileBetween(later, earlier) {
  const side = (name, parts) => (later?.game?.[name] || []).map((party) => {
    const before = (earlier?.game?.[name] || []).find((entry) => entry.name === party.name);
    const count = (key) => Math.max(0, (party[key] || 0) - (before?.[key] || 0));
    const result = { name: party.name, raw: {} };
    for (const part of parts) {
      result[part] = minus(party[part], before?.[part]);
      result.raw[part] = minus(party.raw?.[part], before?.raw?.[part]);
    }
    for (const key of ['attackHits', 'abilityHits', 'otherHits', 'ultimates', 'burnSeconds']) if (key in party) result[key] = count(key);
    if (party.procs) result.procs = Object.fromEntries(Object.entries(party.procs).map(([key, value]) => [key, Math.max(0, value - (before?.procs?.[key] || 0))]));
    return result;
  }).filter((party) => parts.some((part) => SCHOOLS.some((school) => party[part][school] > 0 || party.raw[part][school] > 0)));
  const scope = { outgoing: side('outgoing', ['attack', 'ability', 'other']), incoming: side('incoming', ['attack', 'other']),
    fightSeconds: Math.max(0, (later?.game?.fightSeconds || 0) - (earlier?.game?.fightSeconds || 0)), items: {},
    ...(later?.game?.slots && { slots: Object.fromEntries(Object.entries(later.game.slots).map(([slot, split]) => [slot, minus(split, earlier?.game?.slots?.[slot])])) }) };
  return { window: null, game: scope, recent: scope, deaths: [] };
}

function analyze({ moment, tracked = moment.tracked, data, build, basis = null, planCount = 0 }) {
  const game = restoreGame(moment.game);
  if (!game?.activePlayer.championStats) return null;
  const state = summarizeLiveGame(game, data.champions);
  return analyzeState({ state, game, tracked, data, build, basis, planCount });
}

// Every item that could have been bought, best first, by what it adds in the
// player's class. The bought one is always in the list. Loose parts are left
// out, so every item is judged by its full price.
function ranking(result, id, data) {
  const { role } = result.view;
  const parts = result.context.me.owned.filter((owned) => data.items[owned]?.part).map((owned) => engineItem(owned, data)).filter(Boolean);
  const context = parts.length ? contextAfter({ remove: parts }, result.context) : result.context;
  const rows = [...new Set([...result.pool.keys(), id])].map((other) => engineItem(other, data)).filter(Boolean)
    .map((item) => ({ ...evaluateItem(item, context), name: item.name, site: result.pool.get(item.id)?.site ?? null }));
  const score = (row) => combined(row, role) * (row.site || row.id === id ? 1 : UNLISTED_FACTOR);
  const list = rows.filter((row) => !row.owned && !row.blockedBy && (row.offense || row.defense || row.support)).map((row) => ({ row, score: score(row) }))
    .sort((a, b) => b.score - a.score);
  const at = list.findIndex((entry) => entry.row.id === id);
  if (at < 0 || !(list[0].score > 0)) return null;
  const gains = (row) => ({ id: row.id, name: row.name, offense: row.offense?.gain ?? null, defense: row.defense?.gain ?? null, support: row.support?.gain ?? null,
    cost: row.remainingCost });
  return { rank: at + 1, of: list.length, share: Math.max(0, Math.min(1, list[at].score / list[0].score)), own: gains(list[at].row), best: gains(list[0].row),
    better: list.slice(0, 3).filter((entry) => entry.row.id !== id).map((entry) => gains(entry.row)) };
}

export function reviewGame({ log, data, build }) {
  const { visits, end } = log;
  const { items } = data;
  const moments = [...visits, ...(end ? [end] : [])];
  const purchases = acquisitions(visits, items).map((entry) => {
    const moment = visits[entry.decided];
    const { mode } = summarizeLiveGame(restoreGame(moment.game), data.champions);
    const site = build?.items?.find((row) => row.id === entry.id) || null;
    const result = { id: entry.id, name: items[entry.id].name, cost: items[entry.id].cost, decidedAt: moment.time, completedAt: entry.completed, mode,
      site: site && { pickRate: site.pickRate, winRate: site.winRate, slot: site.slot }, then: null, after: null, grade: null };
    const now = analyze({ moment, data, build });
    // Judged by the fights before the purchase, once there were enough.
    if (now && measured(now)) result.then = ranking(now, entry.id, data);
    if (result.then) result.grade = gradeOf(result.then.share);
    const later = moments.filter((other) => other.tracked?.profile && other.time >= entry.completed + LOOK_BACK_MIN)
      .find((other, index, list) => other.time >= entry.completed + LOOK_BACK || index === list.length - 1);
    if (later) {
      const profile = profileBetween(later.tracked.profile, moment.tracked?.profile);
      const hindsight = analyze({ moment, tracked: { ...later.tracked, profile }, data, build, basis: 'game' });
      if (hindsight && measured(hindsight)) {
        const ranked = ranking(hindsight, entry.id, data);
        if (ranked) result.after = { ...ranked, minutes: Math.round((later.time - entry.completed) / 60) };
      }
    }
    return result;
  });
  const judged = purchases.filter((entry) => entry.then);
  const weight = judged.reduce((sum, entry) => sum + entry.cost, 0);
  const value = weight > 0 ? judged.reduce((sum, entry) => sum + entry.then.share * entry.cost, 0) / weight : null;
  const miss = [...judged].filter((entry) => entry.grade === 'poor' || entry.grade === 'okay').sort((a, b) => a.then.share * 1e4 - a.cost - (b.then.share * 1e4 - b.cost))[0] || null;
  return { purchases, value, judged: judged.length, miss: miss?.id ?? null, trips: visits.map((visit) => ({ time: visit.time, bought: boughtOn(visit) })),
    whole: end ? wholeGame({ end, data, build }) : null };
}

function boughtOn(visit) {
  const stock = [...visit.before];
  return visit.after.filter((id) => {
    const at = stock.indexOf(id);
    if (at >= 0) stock.splice(at, 1);
    return at < 0;
  });
}

// The end of a game with all of its fighting, to try other builds against.
export function wholeContext({ end, data, build }) {
  const result = analyze({ moment: end, data, build, basis: 'game' });
  return result?.view.sample.dealt >= MIN_OUTGOING ? result.context : null;
}

// The build that fits the whole game best, from an empty inventory, next to
// the one the player ended with.
export function wholeGame({ end, data, build }) {
  const result = analyze({ moment: end, data, build, basis: 'game' });
  if (!result || result.view.sample.dealt < MIN_OUTGOING) return null;
  return bestBuild({ context: result.context, pool: result.pool, data, view: result.view });
}

function bestBuild({ context, pool, data, view }) {
  const read = (id) => engineItem(id, data);
  const { role } = context;
  const finished = context.me.owned.filter((id) => data.items[id]?.finished);
  const boots = context.me.owned.find((id) => data.items[id]?.boots) ?? null;
  const removed = context.me.owned.filter((id) => usedSlots([id], data.items) && !data.items[id].boots).map(read).filter(Boolean);
  const bare = contextAfter({ remove: removed }, context);
  const slots = Math.max(1, Math.min(5, finished.length));
  const own = new Map(pool);
  for (const id of finished) if (!own.has(id)) own.set(id, { site: null, counter: null });
  const best = planItems({ context: bare, pool, engineItem: read, role, count: slots });
  const mine = planItems({ context: bare, pool: new Map(finished.map((id) => [id, own.get(id)])), engineItem: read, role, count: slots });
  // How far the player's items were from the best ones, per side.
  const ratio = (side) => (best?.[side] != null && mine?.[side] != null ? (1 + best[side]) / (1 + mine[side]) - 1 : null);
  const named = (plan) => plan && { ...plan, steps: plan.steps.map((step) => ({ ...step, name: data.items[step.id]?.name })) };
  return { role, best: named(best), mine: named(mine), ahead: { offense: ratio('offense'), defense: ratio('defense'), support: ratio('support') }, boots, incoming: view.incoming, targets: view.targets, deaths: context.deaths?.length ?? 0 };
}

// Games saved before the app kept item logs: only the totals of the whole game
// are left, so the player's own numbers are typical ones for the class.
export function reviewSummary({ summary, champion, data, build, mode }) {
  const scope = summary?.scopes?.champion || summary || {};
  const targets = (scope.dealt?.targets || summary.dealt?.targets || []).filter((row) => row.kind === 'champion');
  const attackers = (scope.incoming?.attackers || summary.incoming?.attackers || []).filter((row) => row.kind === 'champion');
  if (!targets.length && !attackers.length) return null;
  const sources = scope.meter?.total?.sources || [];
  const total = sources.reduce((sum, source) => sum + source.amount, 0);
  const share = (group) => (total > 0 ? sources.filter((source) => source.group === group).reduce((sum, source) => sum + source.amount, 0) / total : group === 'ability' ? 1 : 0);
  const attack = share('attack');
  const ability = Math.max(0, total > 0 ? share('ability') : 1 - attack);
  const scale = (types, factor) => Object.fromEntries(SCHOOLS.map((school) => [school, (types?.[school] || 0) * factor]));
  const enemies = new Map((summary.penetration?.enemies || []).map((enemy) => [enemy.name, enemy]));
  const seconds = summary.dealt?.duration || summary.gameTime || 1200;
  const fightSeconds = seconds * 0.3;
  const outgoing = targets.map((row) => {
    const part = targets.reduce((sum, other) => sum + other.amount, 0) || 1;
    const hits = row.hits || 1;
    return { name: row.name, attack: scale(row.types, attack), ability: scale(row.types, ability), other: scale(row.types, Math.max(0, 1 - attack - ability)),
      attackHits: hits * attack, abilityHits: hits * ability, burnSeconds: fightSeconds * ability * 0.6 * row.amount / part, ultimates: 0,
      procs: Object.fromEntries([6, 10, 15, 30, 60].map((window) => [window, fightSeconds / window * row.amount / part])),
      ...enemyBody({ known: enemies.get(row.name), level: 17, items: data.items }) };
  });
  const none = { physical: { percent: 0, flat: 0 }, magic: { percent: 0, flat: 0 } };
  const incoming = attackers.map((row) => {
    const basic = row.amount > 0 ? (row.attack || 0) / row.amount : 0;
    return { name: row.name, attack: { physical: Math.min(row.attack || 0, row.types?.physical || 0), magic: 0, true: 0 },
      other: { ...scale(row.types, 1), physical: Math.max(0, (row.types?.physical || 0) - (row.attack || 0)) },
      attackHits: (row.hits || 0) * basic, otherHits: (row.hits || 0) * (1 - basic), crit: 0, pen: none };
  });
  const sum = (list, parts) => list.reduce((all, party) => all + parts.reduce((part, key) => part + SCHOOLS.reduce((one, school) => one + party[key][school], 0), 0), 0);
  const sample = { dealt: sum(outgoing, ['attack', 'ability', 'other']), taken: sum(incoming, ['attack', 'other']) };
  if (sample.dealt < MIN_OUTGOING) return null;
  const roles = data.champions.find((entry) => entry.id === champion.id)?.roles || [];
  const role = summary.build?.role ?? { tank: 'tank', fighter: 'bruiser', support: roles.includes('tank') ? 'tank' : 'enchanter' }[roles[0]] ?? roles[0] ?? null;
  const front = role === 'tank' || role === 'bruiser';
  const magic = abilityPowerLean(build?.items, data.items) ??
    outgoing.reduce((all, party) => all + party.attack.magic + party.ability.magic, 0) / sample.dealt;
  const own = summary.penetration?.localBuild;
  const body = summary.defense?.stats;
  const pool = itemPool({ build, staticData: data, mode, role, front, apLean: magic });
  const context = {
    items: data.items, tracked: true, apLean: magic, role, basis: { offense: 'game', defense: 'game', offenseSeconds: null, defenseSeconds: null }, sustain: [], deaths: [],
    me: { level: 15, owned: [], items: new Map(), uniques: new Set(), groups: new Map(), apAmp: 0, front, ranged: (own?.attackRange ?? 550) > 300,
      ad: 100 + (magic < 0.5 && !front ? 60 : 0), ap: magic >= 0.5 && !front ? 120 : 0, bonusAd: magic < 0.5 && !front ? 60 : 0, crit: 0, critDamage: 1.75,
      attackSpeedBonus: 0.35, haste: 0, armor: Math.min(100, body?.armor ?? 85), mr: Math.min(70, body?.mr ?? 50), hp: front ? 3200 : 2300,
      bonusArmor: 0, bonusMr: 0, bonusHp: 0, healShieldPower: 0, pen: none },
    outgoing, incoming, outgoingTotal: sample.dealt, incomingTotal: sample.taken, gameOutgoing: sample.dealt, healingReceived: 0, attackShare: attack,
    fightSeconds, support: null
  };
  const read = (id) => engineItem(id, data);
  const best = planItems({ context, pool, engineItem: read, role, count: 5 });
  if (!best) return null;
  const dealt = outgoing.map((target) => ({ name: target.name, armor: Math.round(target.armor), mr: Math.round(target.mr), maxHealth: Math.round(target.maxHealth),
    estimated: target.estimated, share: sum([target], ['attack', 'ability', 'other']) / sample.dealt }));
  return { rough: true, purchases: [], value: null, judged: 0, miss: null, trips: [],
    whole: { role, best: { ...best, steps: best.steps.map((step) => ({ ...step, name: data.items[step.id]?.name })) }, mine: null, boots: null,
      incoming: incomingSplit(context), targets: dealt, deaths: 0 } };
}

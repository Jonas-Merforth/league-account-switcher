// One look at a game: every item valued, the picks with their reasons, what
// the gold buys, the plan and the swap. Used for the running game and for
// moments of saved ones.

import { AdviceHold } from '../adviceHold.js';
import {
  deathPattern, explain, incomingSplit, liveStatsNote, markSide, pickItem, planItems, shoppingList, swapAdvice, usedSlots, BUILD_SLOTS
} from './advice.js';
import { selectCandidates } from './buildSources.js';
import { evaluateItems, MIN_INCOMING, MIN_OUTGOING } from './engine.js';
import { forecast } from './forecast.js';
import { buildContext, engineItem } from './gameContext.js';
import { itemPool } from './roles.js';
import { teammateAdvice } from './teammates.js';

const MATCHUP_MIN_GAMES = 30;
const SIDES = ['offense', 'defense', 'support'];
const sum = (split) => split.physical + split.magic + split.true;

// Keeps the picks still while fights move the numbers. A purchase changes them
// at once, anything else has to last. One per game.
export class PickHold {
  constructor() { this.reset(); }
  reset() {
    this.key = null;
    this.time = -Infinity;
    this.holds = Object.fromEntries([...SIDES, 'mark'].map((side) => [side, new AdviceHold()]));
  }
  // `picks` are ids per side. Returns the ids to show.
  settle({ key, time, inventory, picks, valid }) {
    if (key !== this.key || time < this.time) this.reset();
    this.key = key;
    this.time = time;
    const shown = {};
    for (const side of Object.keys(this.holds)) {
      const next = picks[side] ?? null;
      const settled = this.holds[side].settle(time, next === null ? null : { kind: side, title: String(next), id: next }, inventory);
      const id = settled?.id ?? null;
      shown[side] = id !== null && valid(side, id) ? id : next;
    }
    return shown;
  }
}

function targetsView(context) {
  const total = context.outgoing.reduce((all, target) => all + sum(target.attack) + sum(target.ability) + sum(target.other), 0) || 1;
  return context.outgoing.map((target) => ({ name: target.name, armor: Math.round(target.armor), mr: Math.round(target.mr),
    maxHealth: Math.round(target.maxHealth), estimated: target.estimated,
    share: (sum(target.attack) + sum(target.ability) + sum(target.other)) / total }));
}

// `state` is the summarized game (liveState.js), `build` the site's numbers
// for the champion (null when neither site answers).
export function analyzeState({ state, game, tracked, data, build, matchup = null, opponent = null, hold = null, basis = null, planCount = 3,
  squad = null }) {
  const { me } = state;
  const finished = (id) => !data.items[id] || data.items[id].finished;
  const site = build ? selectCandidates(build, { isFinished: finished }) : [];
  const context = buildContext({ game, tracked, staticData: data, candidates: site, basis });
  if (!context) return null;
  const { role } = context;
  const { front, owned } = context.me;
  const pool = itemPool({ build, staticData: data, mode: state.mode, role, front, apLean: context.apLean });
  const read = (id) => engineItem(id, data);
  const versus = new Map((matchup?.items || []).map((row) => [row.id, row]));
  const rows = evaluateItems([...pool.keys()].map(read).filter(Boolean), context).map((result) => {
    const { site: row, counter } = pool.get(result.id);
    const against = versus.get(result.id);
    return { ...result, name: data.items[result.id].name, counter,
      site: row && { winRate: row.winRate, pickRate: row.pickRate, games: row.games, slot: row.slot, minute: row.minute ?? null },
      matchup: against && against.games >= MATCHUP_MIN_GAMES ? { winRate: against.winRate, games: against.games } : null };
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const healer = role === 'enchanter';
  const fresh = { offense: pickItem(rows, 'offense'), defense: pickItem(rows, 'defense'), support: healer ? pickItem(rows, 'support') : null };
  const now = state.gameTime ?? 0;
  const deaths = deathPattern(context, now);
  const freshMark = markSide(fresh, { role, front, deaths });
  const settled = hold ? hold.settle({ key: `${me?.championId}|${state.mode}`, time: now, inventory: owned.filter((id) => !data.items[id]?.minor).sort((a, b) => a - b).join(),
    picks: { offense: fresh.offense?.id, defense: fresh.defense?.id, support: fresh.support?.id, mark: freshMark?.side },
    valid: (side, id) => (side === 'mark' ? !!fresh[id] : !!byId.get(id)?.[side] && byId.get(id)[side].gain > 0) }) : null;
  const picks = settled ? Object.fromEntries(SIDES.map((side) => [side, settled[side] ? byId.get(settled[side]) : null])) : fresh;
  const mark = settled?.mark && settled.mark !== freshMark?.side ? { side: settled.mark, why: 'class' } : freshMark;

  const gold = me?.gold ?? null;
  const inventory = owned;
  const pickView = (side) => {
    const row = picks[side];
    if (!row) return null;
    return { id: row.id, name: row.name, gain: row[side].gain, perGold: row[side].perGold, cost: row.cost, remainingCost: row.remainingCost,
      partial: row.partial, utility: row.utility, site: row.site, counter: row.counter,
      reasons: explain(row, read(row.id), side, context), targets: row[side].targets ?? null,
      shopping: gold === null ? null : shoppingList({ id: row.id, owned: inventory, gold, items: data.items }) };
  };
  const shown = Object.fromEntries(SIDES.map((side) => [side, pickView(side)]));
  const first = mark ? picks[mark.side]?.id ?? null : null;
  const plan = first && planCount ? planItems({ context, pool, engineItem: read, role, first, count: planCount }) : null;
  const swap = swapAdvice({ context, pool, engineItem: read, role });
  const nameOf = (id) => data.items[id]?.name;
  const targets = targetsView(context);
  const incoming = incomingSplit(context);
  const ahead = squad && context.tracked ? forecast({ enemies: state.enemies.map((enemy) => ({ name: enemy.tracked, items: enemy.items.map((item) => item.id), build: squad(enemy) })),
    context, pool, data, picks }) : null;
  const enemies = state.enemies.map((enemy) => {
    const body = targets.find((target) => target.name === enemy.tracked);
    const next = ahead?.enemies.find((entry) => entry.name === enemy.tracked)?.next ?? [];
    return { name: enemy.name, level: enemy.level, dead: enemy.dead, items: enemy.items.map((item) => item.id).filter((id) => data.items[id] && !data.items[id].minor),
      armor: body?.armor ?? null, mr: body?.mr ?? null, maxHealth: body?.maxHealth ?? null, estimated: body?.estimated ?? true, dealt: body?.share ?? 0,
      taken: incoming.attackers.find((attacker) => attacker.name === enemy.tracked)?.share ?? 0, next };
  });
  return {
    context, pool,
    view: {
      tracking: context.tracked, role, front,
      opponent: matchup && opponent ? { name: opponent.name, games: matchup.games } : null,
      basis: context.basis,
      sample: { dealt: Math.round(context.outgoingTotal), taken: Math.round(context.incomingSeen ?? context.incomingTotal), minDealt: MIN_OUTGOING, minTaken: MIN_INCOMING },
      effectNumbers: data.effectsLoaded ? 'game' : 'built-in',
      gold,
      owned: owned.filter((id) => data.items[id] && !data.items[id].minor),
      slots: { used: usedSlots(owned, data.items), total: BUILD_SLOTS },
      items: rows,
      picks: { ...shown, mark: mark && { ...mark, deaths: mark.why === 'deaths' ? deaths : null } },
      plan: plan && { ...plan, steps: plan.steps.map((step) => ({ ...step, name: nameOf(step.id) })) },
      full: swap?.full ?? false,
      swap: swap?.swap ? { ...swap.swap, sellName: nameOf(swap.swap.sell), buyName: nameOf(swap.swap.buy) } : null,
      notes: liveStatsNote({ tracked, picks, rows, nameOf }),
      names: Object.fromEntries([...new Set(SIDES.flatMap((side) => shown[side]?.shopping?.buy ?? []))].map((id) => [id, nameOf(id)])),
      targets, incoming, enemies,
      team: squad && context.tracked ? teammateAdvice({ allies: state.allies, tracked, own: context, enemies: state.enemies, squad, data, mode: state.mode }) : [],
      hints: ahead?.hints ?? []
    }
  };
}

// The what-if sandbox: a made-up build next to the one the player has.

import { evaluateBuild, contextAfter, purchase } from './engine.js';
import { engineItem } from './gameContext.js';
import { itemTraits } from './roles.js';

const MIN_BOOTS_COST = 900;

// Everything that can fill a slot for good, for the picker. Parts come along
// for their names.
export function sandboxItems(data) {
  const traits = itemTraits(data.items);
  return Object.entries(data.items).filter(([id, item]) => Number(id) < 10_000 && (item.finished || item.part || (item.boots && item.cost >= MIN_BOOTS_COST)) && (item.rift || item.aram))
    .map(([id, item]) => {
      const trait = traits[id];
      const kind = item.part ? 'part' : item.boots ? 'boots' : (trait?.adGold || 0) + (trait?.apGold || 0) > (trait?.defense || 0)
        ? ((trait?.apGold || 0) > (trait?.adGold || 0) ? 'magic' : 'attack') : 'defense';
      return { id: Number(id), name: item.name, cost: item.cost, rift: !!item.rift, aram: !!item.aram, kind };
    }).sort((a, b) => a.name.localeCompare(b.name));
}

const take = (list, id) => {
  const at = list.indexOf(id);
  if (at >= 0) list.splice(at, 1);
  return at >= 0;
};

// What has to be bought and sold to get from one build to the other. Parts
// that the new items use up are not sold.
export function buildChange(owned, wanted, data) {
  const rest = owned.filter((id) => data.items[id] && !data.items[id].minor);
  const add = wanted.filter((id) => !take(rest, id));
  let left = [...rest];
  for (const id of add) left = purchase({ id, stats: {}, cost: data.items[id].cost }, left, data.items).kept;
  return { add, remove: left };
}

const sheet = (me) => ({ ad: Math.round(me.ad), ap: Math.round(me.ap), attackSpeed: Math.round(me.attackSpeedBonus * 100), crit: Math.round(me.crit * 100),
  haste: Math.round(me.haste), armor: Math.round(me.armor), mr: Math.round(me.mr), hp: Math.round(me.hp) });

export function compareBuild({ context, items, data }) {
  const { add, remove } = buildChange(context.me.owned, items, data);
  const read = (id) => engineItem(id, data);
  const plan = { add: add.map(read), remove: remove.map(read) };
  const result = evaluateBuild(plan, context);
  // League would not sell these together.
  const groups = new Map();
  for (const id of new Set(items)) {
    for (const group of read(id)?.groups || []) (groups.get(group) ?? groups.set(group, []).get(group)).push(data.items[id].name);
  }
  const clashes = [...new Set([...groups.values()].filter((names) => names.length > 1).map((names) => names.join(' and ')))];
  const twice = items.filter((id, index) => data.items[id].finished && items.indexOf(id) !== index).map((id) => `two of ${data.items[id].name}`);
  return { items, changed: add.length > 0 || remove.length > 0, cost: result.cost, refund: result.refund, offense: result.offense, defense: result.defense, support: result.support,
    partial: items.filter((id) => !read(id)?.complete).map((id) => data.items[id].name), clashes: [...clashes, ...new Set(twice)],
    before: sheet(context.me), after: sheet(contextAfter(plan, context).me) };
}

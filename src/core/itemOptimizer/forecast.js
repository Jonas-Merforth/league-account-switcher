// What the enemies will probably buy next, from what most players build on
// their champions, and which items that makes better for the player. It never
// changes the ranking: the numbers of right now decide, this only hints.

import { pickItem, rank } from './advice.js';
import { evaluateItems, purchase } from './engine.js';
import { engineItem } from './gameContext.js';
import { itemTraits } from './roles.js';

// Owned parts say more than averages.
const STARTED_WEIGHT = 4;
const SHOWN = 2;
const MIN_CHANCE = 0.12;
const MIN_GAMES = 50;
// An item has to gain this much from the forecast to be worth a hint.
const HINT_GROWTH = 1.08;
const HINT_TOP = 4;
// Gold an enemy's damage rests on before any item: levels and base stats.
const BASE_DAMAGE_GOLD = 5000;
const STATS = [['armor', 'Armor'], ['mr', 'Magic Resist'], ['hp', 'Health']];

// The likely next items of one player: [{ id, chance, started }].
export function likelyNext({ build, owned, data }) {
  if (!build) return [];
  const { items } = data;
  const finished = owned.filter((id) => items[id]?.finished);
  const taken = new Set(finished.flatMap((id) => engineItem(id, data)?.groups || []));
  const usable = (rows) => (rows || []).filter((row) => items[row.id]?.finished && row.games >= MIN_GAMES && !owned.includes(row.id) &&
    !(engineItem(row.id, data)?.groups || []).some((group) => taken.has(group)));
  // The slot they are at, or any later item once the site has no rows for it.
  const slots = build.slots || [];
  const rows = usable(slots[Math.min(finished.length, Math.max(0, slots.length - 1))]);
  const list = rows.length ? rows : usable(build.items);
  const weighted = list.map((row) => {
    const { cost } = items[row.id];
    const paid = cost > 0 ? 1 - purchase({ id: row.id, stats: {}, cost }, owned, items).cost / cost : 0;
    return { id: row.id, weight: row.games * (1 + STARTED_WEIGHT * paid), started: paid >= 0.3 };
  });
  const total = weighted.reduce((sum, row) => sum + row.weight, 0);
  return total > 0 ? weighted.map(({ id, weight, started }) => ({ id, chance: weight / total, started })).sort((a, b) => b.chance - a.chance) : [];
}

// Stats the next item adds on average over everything they may buy.
function expected(next, data) {
  const add = { armor: 0, mr: 0, hp: 0, damage: 0 };
  const traits = itemTraits(data.items);
  for (const { id, chance } of next) {
    for (const [key] of STATS) add[key] += chance * (data.items[id].stats?.[key] || 0);
    add.damage += chance * ((traits[id]?.adGold || 0) + (traits[id]?.apGold || 0));
  }
  return add;
}

const scale = (split, factor) => ({ physical: split.physical * factor, magic: split.magic * factor, true: split.true * factor });

// `enemies`: [{ name, items: [ids], build }]. Returns null without any build.
export function forecast({ enemies, context, pool, data, picks }) {
  const known = enemies.filter((enemy) => enemy.build);
  if (!known.length) return null;
  const traits = itemTraits(data.items);
  const looks = new Map(known.map((enemy) => {
    const next = likelyNext({ build: enemy.build, owned: enemy.items, data });
    const spent = enemy.items.reduce((sum, id) => sum + (traits[id]?.adGold || 0) + (traits[id]?.apGold || 0), 0);
    const add = expected(next, data);
    return [enemy.name, { next, add, growth: 1 + add.damage / (BASE_DAMAGE_GOLD + spent) }];
  }));
  const view = known.map((enemy) => ({ name: enemy.name, next: looks.get(enemy.name).next.slice(0, SHOWN).filter(({ chance }) => chance >= MIN_CHANCE)
    .map(({ id, chance, started }) => ({ id, name: data.items[id].name, chance, started })) }));
  const soon = {
    ...context,
    outgoing: context.outgoing.map((target) => {
      const add = looks.get(target.name)?.add;
      return add ? { ...target, armor: target.armor + add.armor, mr: target.mr + add.mr, maxHealth: target.maxHealth + add.hp, bonusHealth: target.bonusHealth + add.hp } : target;
    }),
    incoming: context.incoming.map((attacker) => {
      const growth = looks.get(attacker.name)?.growth ?? 1;
      return { ...attacker, attack: scale(attacker.attack, growth), other: scale(attacker.other, growth),
        ...(attacker.raw && { raw: { attack: scale(attacker.raw.attack, growth), other: scale(attacker.raw.other, growth) } }) };
    })
  };
  const value = (state) => evaluateItems([...pool.keys()].map((id) => engineItem(id, data)).filter(Boolean), state)
    .map((row) => ({ ...row, name: data.items[row.id].name, site: pool.get(row.id).site }));
  const now = new Map(value(context).map((row) => [row.id, row]));
  const later = value(soon);
  const hints = [];
  for (const side of ['offense', 'defense']) {
    const best = pickItem(later, side);
    const top = rank(later, side).slice(0, HINT_TOP);
    for (const row of top) {
      const before = now.get(row.id)?.[side]?.perGold;
      const current = picks[side]?.id;
      if (!(before > 0) || row.id === current) continue;
      const takesOver = best?.id === row.id && current != null;
      if (!takesOver && row[side].perGold < before * HINT_GROWTH) continue;
      const because = reason(side, row, { context, looks, data });
      if (because) hints.push({ side, id: row.id, name: row.name, takesOver, now: before, soon: row[side].perGold, because });
    }
  }
  return { enemies: view, hints: hints.sort((a, b) => Number(b.takesOver) - Number(a.takesOver) || b.soon - a.soon).slice(0, 3) };
}

// The enemy purchase behind a hint, in words.
function reason(side, row, { context, looks, data }) {
  const item = engineItem(row.id, data);
  const has = (...kinds) => item.effects.some((effect) => kinds.includes(effect.kind));
  if (side === 'offense') {
    const shred = (school) => item.effects.some((effect) => ['percentPen', 'resistShred'].includes(effect.kind) && effect.school === school);
    const stat = item.stats.armorPenPct || item.stats.lethality || shred('physical') ? 'armor' : item.stats.magicPenPct || item.stats.magicPen || shred('magic') ? 'mr'
      : has('healthBurn', 'currentHealthOnHit', 'maxHealthProc', 'giantSlayer') ? 'hp' : null;
    if (!stat) return null;
    const label = STATS.find(([key]) => key === stat)[1];
    const total = context.outgoingTotal || 1;
    const best = context.outgoing.map((target) => {
      const look = looks.get(target.name);
      const next = look?.next.find(({ id }) => data.items[id].stats?.[stat] > 0);
      const share = ['attack', 'ability', 'other'].reduce((sum, part) => sum + target[part].physical + target[part].magic + target[part].true, 0) / total;
      return next && { name: target.name, item: data.items[next.id].name, amount: data.items[next.id].stats[stat], chance: next.chance, worth: next.chance * data.items[next.id].stats[stat] * share };
    }).filter(Boolean).sort((a, b) => b.worth - a.worth)[0];
    return best && best.chance >= MIN_CHANCE ? `${best.name} often buys ${best.item} next (+${Math.round(best.amount)} ${label})` : null;
  }
  const school = item.stats.mr > 0 && !item.stats.armor ? 'magic' : item.stats.armor > 0 && !item.stats.mr ? 'physical' : null;
  const best = context.incoming.map((attacker) => {
    const look = looks.get(attacker.name);
    const next = look?.next[0];
    const hits = (split) => (school ? split[school] : split.physical + split.magic + split.true);
    const amount = hits(attacker.raw?.attack ?? attacker.attack) + hits(attacker.raw?.other ?? attacker.other);
    return next && look.growth > 1.05 && { name: attacker.name, item: data.items[next.id].name, chance: next.chance, worth: amount * (look.growth - 1) };
  }).filter(Boolean).sort((a, b) => b.worth - a.worth)[0];
  return best && best.chance >= MIN_CHANCE && best.worth > 0 ? `${best.name} often buys ${best.item} next and will hit harder` : null;
}

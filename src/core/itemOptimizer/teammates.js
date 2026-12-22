// One suggestion per teammate. Their stats come from the game's own packets,
// who they fight from the tracker's estimate, and how their damage splits into
// attacks and abilities from their class. So this is rougher than the advice
// for the local player, and the page says so.

import { aboutThem, explain, markSide, pickItem, usedSlots, BUILD_SLOTS } from './advice.js';
import { selectCandidates } from './buildSources.js';
import { evaluateItems, MIN_INCOMING, MIN_OUTGOING } from './engine.js';
import { engineItem, enemyOffense, ownedEffects, statTotals } from './gameContext.js';
import { normalizeLivePercentPen } from '../penetrationTracker.js';
import { abilityPowerLean, classify, itemPool } from './roles.js';

// Share of champion damage from basic attacks, by class.
const ATTACK_SHARE = { marksman: 0.7, bruiser: 0.45, assassin: 0.3, tank: 0.25, mage: 0.08, enchanter: 0.15 };
const ENEMY_ATTACK_SHARE = { marksman: 0.7, fighter: 0.45, assassin: 0.3, tank: 0.3, mage: 0.08, support: 0.15 };
const RANGED = new Set(['marksman', 'mage', 'enchanter']);
const PRESENCE_FULL_SHARE = 0.4;
const SCHOOLS = ['physical', 'magic', 'true'];

const scaled = (split, factor) => Object.fromEntries(SCHOOLS.map((school) => [school, (split?.[school] || 0) * factor]));
const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);

// `own` is the local player's context, which already knows every enemy.
export function teammateContext({ player, tracked, own, enemies, staticData, candidates }) {
  const sheet = tracked?.sheet;
  if (!sheet || !(sheet.maxHealth > 0)) return null;
  const { items } = staticData;
  const owned = player.items.map((item) => item.id).filter((id) => items[id]);
  const fromItems = statTotals(owned, items);
  const roles = staticData.champions.find((champion) => champion.id === player.championId)?.roles || [];
  const { role, front } = classify({ roles, inventory: owned, items });
  const lean = abilityPowerLean(candidates, items, owned) ?? (number(sheet.ap) > number(sheet.bonusAd) * 1.5 ? 1 : 0);
  const { combat } = tracked;
  const attacks = ATTACK_SHARE[role] ?? 0.4;
  const dealtShare = combat.dealtShare ?? { physical: 1 - lean, magic: lean, true: 0 };
  const dealt = combat.outgoing.reduce((sum, party) => sum + party.total, 0);
  const taken = combat.incoming.reduce((sum, party) => sum + party.total, 0);
  const ad = Math.max(1, number(sheet.baseAd, 60) + number(sheet.bonusAd));
  const bodies = new Map(own.outgoing.map((target) => [target.name, target]));
  const foe = new Map(enemies.map((enemy) => [enemy.tracked, enemy]));
  const outgoing = combat.outgoing.map((party) => {
    const known = bodies.get(party.name);
    const share = dealt > 0 ? party.total / dealt : 0;
    const split = scaled(dealtShare, party.total);
    return { name: party.name, attack: scaled(split, attacks), ability: scaled(split, 1 - attacks), other: scaled(split, 0),
      attackHits: party.total * attacks / Math.max(60, ad * 0.8), abilityHits: party.total * (1 - attacks) / 150, ultimates: 0,
      burnSeconds: combat.fightSeconds * (1 - attacks) * 0.5 * share,
      procs: Object.fromEntries([6, 10, 15, 30, 60].map((seconds) => [seconds, combat.fightSeconds / seconds * share])),
      armor: known?.armor ?? 90, mr: known?.mr ?? 50, maxHealth: known?.maxHealth ?? 2800, bonusHealth: known?.bonusHealth ?? 800, estimated: true };
  });
  const incoming = combat.incoming.map((party) => {
    const enemy = foe.get(party.name);
    const kind = staticData.champions.find((champion) => champion.id === enemy?.championId)?.roles?.[0];
    const basic = ENEMY_ATTACK_SHARE[kind] ?? 0.3;
    // A mage's hits are magic, whatever the whole team deals.
    const usual = kind === 'mage' ? { physical: 0.1, magic: 0.9, true: 0 } : kind === 'marksman' ? { physical: 0.9, magic: 0.1, true: 0 } : combat.takenShare ?? { physical: 0.55, magic: 0.45, true: 0 };
    const split = scaled(usual, party.total);
    return { name: party.name, attack: { physical: split.physical * basic, magic: 0, true: 0 },
      other: { physical: split.physical * (1 - basic), magic: split.magic, true: split.true }, attackHits: party.total * basic / 90, otherHits: party.total * (1 - basic) / 130,
      ...enemyOffense((enemy?.items || []).map((item) => item.id), items) };
  });
  const effects = ownedEffects(owned, staticData);
  const byName = new Map(combat.outgoing.map((party) => [party.name, party.total]));
  const level = player.level ?? own.me.level;
  return {
    items, tracked: true, apLean: lean, role, deaths: [], basis: { offense: 'recent', defense: 'recent', offenseSeconds: null, defenseSeconds: null },
    abilities: staticData.abilities?.[player.championId] ?? null, slots: null,
    me: { level, owned, ...effects, front, ranged: RANGED.has(role), ad, ap: number(sheet.ap), bonusAd: number(sheet.bonusAd),
      crit: Math.min(1, number(sheet.crit)), critDamage: 1.75 + number(fromItems.critDamage), attackSpeedBonus: Math.max(0, number(sheet.attackSpeed, 0.65) / 0.65 - 1),
      haste: number(sheet.haste), armor: Math.max(0, number(sheet.armor, 60)), mr: Math.max(0, number(sheet.mr, 40)), hp: sheet.maxHealth,
      bonusArmor: number(sheet.bonusArmor, number(fromItems.armor)), bonusMr: number(sheet.bonusMr, number(fromItems.mr)), bonusHp: number(fromItems.hp),
      healShieldPower: number(fromItems.healShieldPower),
      pen: { physical: { percent: normalizeLivePercentPen(sheet.armorPenMult), flat: Math.max(0, number(sheet.lethality)) },
        magic: { percent: normalizeLivePercentPen(sheet.magicPenMult), flat: Math.max(0, number(sheet.magicPenFlat)) } } },
    outgoing, incoming,
    // Enemy healing is the same for everyone. How much a teammate could cut
    // depends on how much of that enemy's damage is theirs.
    sustain: own.sustain.map((enemy) => ({ ...enemy, attackPresence: 0,
      presence: enemy.takenAll > 0 ? Math.min(1, number(byName.get(enemy.name)) / (PRESENCE_FULL_SHARE * enemy.takenAll)) : 0 })),
    outgoingTotal: dealt, incomingTotal: taken, gameOutgoing: dealt, healingReceived: 0, attackShare: attacks, fightSeconds: Math.max(1, combat.fightSeconds), support: null
  };
}

// [{ name, items, role, pick: { id, name, side, gain, cost, reasons } | null, note }]
export function teammateAdvice({ allies, tracked, own, enemies, squad, data, mode }) {
  const known = new Map((tracked?.teammates || []).map((entry) => [entry.name, entry]));
  return allies.map((player) => {
    const base = { name: player.name, dead: player.dead, items: player.items.map((item) => item.id).filter((id) => data.items[id] && !data.items[id].minor), role: null, pick: null, note: null };
    const build = squad(player);
    if (!build) return { ...base, note: 'Loading builds' };
    const site = selectCandidates(build, { isFinished: (id) => !!data.items[id]?.finished });
    const context = teammateContext({ player, tracked: known.get(player.tracked), own, enemies, staticData: data, candidates: site });
    if (!context) return { ...base, note: 'Not seen fighting yet' };
    const { role } = context;
    const full = usedSlots(context.me.owned, data.items) >= BUILD_SLOTS && !context.me.owned.some((id) => data.items[id]?.part);
    if (full) return { ...base, role, note: 'Full build' };
    if (role === 'enchanter') {
      // What a healer gives is not tracked for others, so the stat site answers.
      // In ARAM many build these champions for damage. Someone who already
      // bought healing items is not one of them.
      const open = site.filter((row) => !context.me.owned.includes(row.id)).sort((a, b) => b.pickRate - a.pickRate);
      const heals = (id) => data.items[id]?.stats?.healShieldPower > 0;
      const next = (context.me.owned.some(heals) && open.find((row) => heals(row.id))) || open[0];
      return { ...base, role, pick: next ? { id: next.id, name: data.items[next.id].name, side: 'site', gain: null, cost: data.items[next.id].cost,
        reasons: [`${next.pickRate.toFixed(0)}% of players build it.`] } : null };
    }
    if (context.outgoingTotal < MIN_OUTGOING && context.incomingTotal < MIN_INCOMING) return { ...base, role, note: 'Too little fighting yet' };
    const pool = itemPool({ build, staticData: data, mode, role, front: context.me.front, apLean: context.apLean });
    const rows = evaluateItems([...pool.keys()].map((id) => engineItem(id, data)).filter(Boolean), context).map((row) => ({ ...row, site: pool.get(row.id).site }));
    const picks = { offense: pickItem(rows, 'offense'), defense: pickItem(rows, 'defense'), support: null };
    const side = markSide(picks, { role, front: context.me.front, deaths: null })?.side;
    const row = side && picks[side];
    if (!row) return { ...base, role, note: 'Nothing stands out' };
    return { ...base, role, pick: { id: row.id, name: data.items[row.id].name, side, gain: row[side].gain, cost: row.remainingCost,
      reasons: explain(row, engineItem(row.id, data), side, context).slice(0, 1).map(aboutThem) } };
  });
}

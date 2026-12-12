// Gathers what the item engine needs to know about the running game: the
// player's own numbers (League's Live Client Data), every enemy's
// resistances and Health (the tracker, else an estimate from their items),
// and who dealt what to whom (the tracker's combat profile).

import { estimatedBaseHealth, normalizeLivePercentPen } from '../penetrationTracker.js';
import { MIN_INCOMING, MIN_OUTGOING } from './engine.js';
import { itemEffects } from './itemEffects.js';

const MELEE_MAX_RANGE = 300;
const DEFAULT_CRIT_DAMAGE = 1.75;
// Gold value of a point of each stat, to tell AP builds from AD builds.
const AP_GOLD = 20;
const AD_GOLD = 35;
const CRIT_GOLD = 4000;
const ATTACK_SPEED_GOLD = 2500;
const LETHALITY_GOLD = 30;
const PRESENCE_FULL_SHARE = 0.4;
const WOUND_SECONDS = 3;
// Rough share of a game spent fighting champions.
const FIGHT_TIME_SHARE = 0.3;

const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const sum = (split) => split.physical + split.magic + split.true;
const partyTotal = (party, parts) => parts.reduce((total, part) => total + sum(party[part]), 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function itemIds(player) {
  return (Array.isArray(player?.items) ? player.items : [])
    .map((item) => item?.itemID).filter((id) => Number.isInteger(id) && id > 0);
}

function statTotals(ids, items) {
  const totals = {};
  for (const id of ids) {
    for (const [key, value] of Object.entries(items[id]?.stats || {})) totals[key] = (totals[key] || 0) + value;
  }
  return totals;
}

// 0 for a pure Attack Damage build, 1 for a pure Ability Power build.
export function abilityPowerLean(rows, items) {
  let ap = 0;
  let ad = 0;
  for (const row of rows || []) {
    const stats = items[row.id]?.stats;
    if (!stats) continue;
    const weight = number(row.pickRate, 1);
    ap += weight * number(stats.ap) * AP_GOLD;
    ad += weight * (number(stats.ad) * AD_GOLD + number(stats.crit) * CRIT_GOLD +
      number(stats.attackSpeed) * ATTACK_SPEED_GOLD + number(stats.lethality) * LETHALITY_GOLD);
  }
  return ap + ad > 0 ? ap / (ap + ad) : null;
}

// One item as the engine reads it.
export function engineItem(id, staticData) {
  const item = staticData.items[id];
  if (!item) return null;
  const { effects, groups, complete } = itemEffects(id,
    { values: staticData.effectValues, groups: staticData.itemGroups, described: item.described });
  return { id, name: item.name, cost: item.cost, stats: item.stats || {}, effects, groups, complete };
}

function ownPen(stats) {
  return {
    physical: { percent: normalizeLivePercentPen(stats.armorPenetrationPercent),
      flat: Math.max(0, number(stats.physicalLethality) + number(stats.armorPenetrationFlat)) },
    magic: { percent: normalizeLivePercentPen(stats.magicPenetrationPercent),
      flat: Math.max(0, number(stats.magicPenetrationFlat) + number(stats.magicLethality)) }
  };
}

// What an enemy's items say about how hard they hit through resistances.
function enemyOffense(ids, items) {
  const totals = statTotals(ids, items);
  const most = (key) => Math.max(0, ...ids.map((id) => number(items[id]?.stats?.[key])));
  return {
    crit: clamp(number(totals.crit), 0, 1),
    pen: {
      physical: { percent: most('armorPenPct'), flat: number(totals.lethality) },
      magic: { percent: most('magicPenPct'), flat: number(totals.magicPen) }
    }
  };
}

// Effects of owned items that a second copy would not add to, the one-per-
// player groups each owned item is in, and the Ability Power multiplier.
function ownedEffects(ids, staticData) {
  const uniques = new Set();
  const groups = new Map();
  let apAmp = 0;
  for (const id of ids) {
    const item = engineItem(id, staticData);
    if (!item) continue;
    if (item.groups.length) groups.set(id, item.groups);
    for (const effect of item.effects) {
      if (effect.unique) uniques.add(effect.unique);
      if (effect.kind === 'apAmp') apAmp += effect.percent;
    }
  }
  return { uniques, groups, apAmp };
}

// `game` is League's Live Client Data; `tracked` is the recorder's optimizer
// snapshot (null when tracking is off). Returns null without a local player.
export function buildContext({ game, tracked, staticData, candidates }) {
  const active = game?.activePlayer;
  const players = Array.isArray(game?.allPlayers) ? game.allPlayers : [];
  const me = players.find((player) => (active?.riotId && player.riotId === active.riotId) ||
    (active?.summonerName && player.summonerName === active.summonerName));
  const stats = active?.championStats;
  if (!me || !stats) return null;
  const { items } = staticData;
  const owned = itemIds(me);
  const fromItems = statTotals(owned, items);
  const level = clamp(number(active.level, number(me.level, 1)), 1, 30);
  const ad = Math.max(1, number(stats.attackDamage, 60));
  const ap = Math.max(0, number(stats.abilityPower));
  const critDamage = number(stats.critDamage);
  const { uniques, groups, apAmp } = ownedEffects(owned, staticData);
  const lean = abilityPowerLean(candidates, items) ??
    (ap * AP_GOLD + number(fromItems.ad) * AD_GOLD > 0 ? ap * AP_GOLD / (ap * AP_GOLD + number(fromItems.ad) * AD_GOLD) : 0.5);

  const enemies = players.filter((player) => player.team !== me.team);
  const byName = (list) => new Map((list || []).map((entry) => [entry.name, entry]));
  const resists = byName(tracked?.penetration?.enemies);
  const healing = byName((tracked?.healing?.players || []).filter((player) => player.side === 'enemy'));
  const enemyItems = new Map(enemies.map((player) => [player.championName, itemIds(player)]));
  const enemyLevel = new Map(enemies.map((player) => [player.championName, clamp(number(player.level, level), 1, 30)]));

  // Recent fights say more about what to buy now, once there is enough of them.
  const profile = tracked?.profile;
  const pick = (side, parts, minimum) => {
    const recent = profile?.recent?.[side] || [];
    const total = recent.reduce((amount, party) => amount + partyTotal(party, parts), 0);
    return total >= minimum * 2 ? { basis: 'recent', parties: recent } : { basis: 'game', parties: profile?.game?.[side] || [] };
  };
  const dealt = pick('outgoing', ['attack', 'ability', 'other'], MIN_OUTGOING);
  const taken = pick('incoming', ['attack', 'other'], MIN_INCOMING);

  const outgoing = dealt.parties.map((party) => {
    const known = resists.get(party.name);
    const ids = enemyItems.get(party.name) || [];
    const fromEnemyItems = statTotals(ids, items);
    const enemyLevelNow = enemyLevel.get(party.name) || level;
    // Without the tracker's live numbers, base stats by level plus items.
    const bonusHealth = number(known?.bonusHealth, number(fromEnemyItems.hp));
    return { ...party,
      armor: number(known?.armor, 30 + 4.2 * enemyLevelNow + number(fromEnemyItems.armor)),
      mr: number(known?.mr, 30 + 1.3 * enemyLevelNow + number(fromEnemyItems.mr)),
      maxHealth: number(known?.maxHealth, (estimatedBaseHealth(enemyLevelNow) || 600) + bonusHealth),
      bonusHealth,
      estimated: !known };
  });
  const incoming = taken.parties.map((party) => ({ ...party, ...enemyOffense(enemyItems.get(party.name) || [], items) }));

  // Healing and shields are whole-game numbers, so they are weighed against
  // the whole game's damage.
  const gameDealt = new Map((profile?.game?.outgoing || []).map((party) =>
    [party.name, partyTotal(party, ['attack', 'ability', 'other'])]));
  const gameHits = new Map((profile?.game?.incoming || []).map((party) => [party.name, party.attackHits]));
  const fightSeconds = number(tracked?.gameTime) * FIGHT_TIME_SHARE;
  const sustain = [...healing.values()].map((enemy) => {
    const takenByEnemy = number(enemy.combatTaken, number(enemy.taken));
    return {
      name: enemy.name,
      // Healing in fights that no Wounds were on.
      unwounded: Math.max(0, number(enemy.combatReceived, number(enemy.received)) - number(enemy.woundApplied)),
      shieldAbsorbed: number(enemy.shieldAbsorbed),
      // An effect applied on hit stays on an enemy all fight once the player
      // deals about 40% of what that enemy takes; an even share is 20%.
      presence: takenByEnemy > 0 ? clamp(number(gameDealt.get(enemy.name)) / (PRESENCE_FULL_SHARE * takenByEnemy), 0, 1) : 0,
      // Thornmail wounds an enemy for 3 seconds per basic attack on the player.
      attackPresence: fightSeconds > 0 ? clamp(number(gameHits.get(enemy.name)) * WOUND_SECONDS / fightSeconds, 0, 1) : 0
    };
  });
  const mine = (tracked?.healing?.players || []).find((player) => player.you);
  const gameIncoming = (profile?.game?.incoming || []).reduce((amount, party) => amount + partyTotal(party, ['attack', 'other']), 0);
  const incomingTotal = incoming.reduce((amount, party) => amount + partyTotal(party, ['attack', 'other']), 0);

  return {
    items,
    tracked: !!profile,
    apLean: lean,
    basis: { offense: dealt.basis, defense: taken.basis, window: profile?.window ?? null },
    me: {
      level, owned, uniques, groups, apAmp,
      ranged: number(stats.attackRange, 550) > MELEE_MAX_RANGE,
      ad, ap,
      bonusAd: clamp(number(fromItems.ad), 0, ad),
      crit: clamp(number(stats.critChance) > 1 ? stats.critChance / 100 : number(stats.critChance), 0, 1),
      critDamage: critDamage > 10 ? critDamage / 100 : critDamage > 1 ? critDamage : DEFAULT_CRIT_DAMAGE,
      attackSpeedBonus: number(fromItems.attackSpeed) + 0.025 * (level - 1),
      haste: Math.max(0, number(stats.abilityHaste)),
      armor: Math.max(0, number(stats.armor)),
      mr: Math.max(0, number(stats.magicResist)),
      hp: Math.max(1, number(stats.maxHealth, 1)),
      bonusArmor: number(fromItems.armor), bonusMr: number(fromItems.mr), bonusHp: number(fromItems.hp),
      pen: ownPen(stats)
    },
    outgoing, incoming, sustain,
    outgoingTotal: outgoing.reduce((amount, party) => amount + partyTotal(party, ['attack', 'ability', 'other']), 0),
    incomingTotal,
    gameOutgoing: [...gameDealt.values()].reduce((amount, value) => amount + value, 0),
    // The player's own combat healing, scaled to the damage window in use.
    healingReceived: gameIncoming > 0 ? number(mine?.combatReceived) * incomingTotal / gameIncoming : 0
  };
}

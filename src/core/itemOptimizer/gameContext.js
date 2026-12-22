// Gathers what the item engine needs to know about the running game: the
// player's own numbers (League's Live Client Data), every enemy's
// resistances and Health (the tracker, else an estimate from their items),
// and who dealt what to whom (the tracker's combat profile).

import { championModelName } from '../damageSources.js';
import { isAramGame } from '../goldTracker.js';
import { estimatedBaseHealth, normalizeLivePercentPen } from '../penetrationTracker.js';
import { MIN_INCOMING, MIN_OUTGOING } from './engine.js';
import { itemEffects } from './itemEffects.js';
import { guessedRanks } from './abilityFormulas.js';
import { abilityPowerLean, classify } from './roles.js';

export { abilityPowerLean };

const MELEE_MAX_RANGE = 300;
const DEFAULT_CRIT_DAMAGE = 1.75;
const PRESENCE_FULL_SHARE = 0.4;
const WOUND_SECONDS = 3;
// Rough share of a game spent fighting champions.
const FIGHT_TIME_SHARE = 0.3;
const SCHOOLS = ['physical', 'magic', 'true'];

const number = (value, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const sum = (split) => SCHOOLS.reduce((total, school) => total + number(split?.[school]), 0);
const partyTotal = (party, parts) => parts.reduce((total, part) => total + sum(party[part]), 0);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function itemIds(player) {
  return (Array.isArray(player?.items) ? player.items : [])
    .map((item) => (Number.isInteger(item) ? item : item?.itemID ?? item?.id)).filter((id) => Number.isInteger(id) && id > 0);
}

export function statTotals(ids, items) {
  const totals = {};
  for (const id of ids) {
    for (const [key, value] of Object.entries(items[id]?.stats || {})) totals[key] = (totals[key] || 0) + value;
  }
  return totals;
}

const engineItems = new WeakMap();
// One item as the engine reads it.
export function engineItem(id, staticData) {
  const item = staticData.items[id];
  if (!item) return null;
  // The exact effect numbers can arrive later, which starts a new cache.
  const key = staticData.effectValues || staticData;
  if (!engineItems.has(key)) engineItems.set(key, new Map());
  const cache = engineItems.get(key);
  if (!cache.has(id)) {
    const { effects, groups, complete } = itemEffects(id,
      { values: staticData.effectValues, groups: staticData.itemGroups, described: item.described });
    cache.set(id, { id, name: item.name, cost: item.cost, sell: item.sell, stats: item.stats || {}, effects, groups, complete, finished: !!item.finished });
  }
  return cache.get(id);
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
export function enemyOffense(ids, items) {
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

// The owned items as the engine reads them, the effects a second copy would
// not add to, the one-per-player groups, and the Ability Power multiplier.
export function ownedEffects(ids, staticData) {
  const items = new Map();
  const uniques = new Set();
  const groups = new Map();
  let apAmp = 0;
  for (const id of ids) {
    const item = engineItem(id, staticData);
    if (!item) continue;
    items.set(id, item);
    if (item.groups.length) groups.set(id, item.groups);
    for (const effect of item.effects) {
      if (effect.unique) uniques.add(effect.unique);
      if (effect.kind === 'apAmp') apAmp += effect.percent;
    }
  }
  return { items, uniques, groups, apAmp };
}

export function findLocalPlayer(game) {
  const active = game?.activePlayer;
  const players = Array.isArray(game?.allPlayers) ? game.allPlayers : [];
  return players.find((player) => (active?.riotId && player.riotId === active.riotId) ||
    (active?.summonerName && player.summonerName === active.summonerName)) || null;
}

const championOf = (player, staticData) => {
  const model = String(championModelName(player) || '').toLowerCase();
  return (staticData.champions || []).find((champion) => champion.alias?.toLowerCase() === model ||
    champion.name === player?.championName) || null;
};

// League says the player's own ability ranks. Saved games from before they
// were kept get the usual ones for the level.
export function abilityRanks(abilities, level) {
  const ranks = guessedRanks(level);
  for (const slot of ['Q', 'W', 'E', 'R']) {
    const known = abilities?.[slot]?.abilityLevel;
    if (Number.isInteger(known) && known >= 0) ranks[slot] = Math.max(1, known);
  }
  return ranks;
}

// An enemy's resistances and Health: what the tracker saw, else base stats by
// level plus their items.
export function enemyBody({ known, ids = [], level, items }) {
  const fromItems = statTotals(ids, items);
  const bonusHealth = number(known?.bonusHealth, number(fromItems.hp));
  return {
    armor: number(known?.armor, 30 + 4.2 * level + number(fromItems.armor)),
    mr: number(known?.mr, 30 + 1.3 * level + number(fromItems.mr)),
    maxHealth: number(known?.maxHealth, (estimatedBaseHealth(level) || 600) + bonusHealth),
    bonusHealth, estimated: !known
  };
}

// One enemy's damage to the player as it would add up over another amount of
// fighting.
function atPace(party, factor) {
  const split = (parts) => parts && Object.fromEntries(Object.entries(parts).map(([school, amount]) => [school, amount * factor]));
  return { ...party, attack: split(party.attack), other: split(party.other),
    ...(party.raw && { raw: { attack: split(party.raw.attack), other: split(party.raw.other) } }),
    attackHits: party.attackHits * factor, otherHits: party.otherHits * factor };
}

// `game` is League's Live Client Data; `tracked` is the recorder's optimizer
// snapshot (null when tracking is off). Returns null without a local player.
// `basis` 'game' looks at the whole game instead of the recent fights.
export function buildContext({ game, tracked, staticData, candidates, basis = null }) {
  const active = game?.activePlayer;
  const players = Array.isArray(game?.allPlayers) ? game.allPlayers : [];
  const me = findLocalPlayer(game);
  const stats = active?.championStats;
  if (!me || !stats) return null;
  const { items } = staticData;
  const owned = itemIds(me);
  const fromItems = statTotals(owned, items);
  const level = clamp(number(active.level, number(me.level, 1)), 1, 30);
  const ad = Math.max(1, number(stats.attackDamage, 60));
  const ap = Math.max(0, number(stats.abilityPower));
  const critDamage = number(stats.critDamage);
  const { items: ownedItems, uniques, groups, apAmp } = ownedEffects(owned, staticData);
  const lean = abilityPowerLean(candidates, items, owned) ?? 0.5;
  const champion = championOf(me, staticData);

  const enemies = players.filter((player) => player.team !== me.team);
  const byName = (list) => new Map((list || []).map((entry) => [entry.name, entry]));
  const resists = byName(tracked?.penetration?.enemies);
  const healing = byName((tracked?.healing?.players || []).filter((player) => player.side === 'enemy'));
  const enemyItems = new Map(enemies.map((player) => [player.championName, itemIds(player)]));
  const enemyLevel = new Map(enemies.map((player) => [player.championName, clamp(number(player.level, level), 1, 30)]));

  // Recent fights say more about what to buy now, once there is enough of them.
  const profile = tracked?.profile;
  const guessedFights = number(tracked?.gameTime) * FIGHT_TIME_SHARE;
  const gameFights = number(profile?.game?.fightSeconds, guessedFights) || guessedFights;
  const pick = (side, parts, minimum) => {
    const enough = (scope) => (profile?.[scope]?.[side] || []).reduce((amount, party) => amount + partyTotal(party, parts), 0) >= minimum * 2;
    const scope = basis === 'game' ? 'game' : ['close', 'recent'].find(enough) ?? 'game';
    return { basis: scope, parties: profile?.[scope]?.[side] || [], fightSeconds: number(profile?.[scope]?.fightSeconds, 0) || gameFights };
  };
  const secondsOf = (scope) => ({ close: profile?.closeWindow, recent: profile?.window })[scope] ?? null;
  const dealt = pick('outgoing', ['attack', 'ability', 'other'], MIN_OUTGOING);
  const taken = pick('incoming', ['attack', 'other'], MIN_INCOMING);

  const outgoing = dealt.parties.map((party) => ({ ...party,
    ...enemyBody({ known: resists.get(party.name), ids: enemyItems.get(party.name) || [], level: enemyLevel.get(party.name) || level, items }) }));
  // Both sides over the same time in fights, so what the player heals by
  // dealing damage is weighed against the damage taken meanwhile.
  const sameTime = dealt.basis !== taken.basis && dealt.fightSeconds > 0 && taken.fightSeconds > 0 ? dealt.fightSeconds / taken.fightSeconds : 1;
  const incoming = taken.parties.map((party) => ({ ...(sameTime === 1 ? party : atPace(party, sameTime)), ...enemyOffense(enemyItems.get(party.name) || [], items) }));

  // Healing and shields are whole-game numbers, so they are weighed against
  // the whole game's damage.
  const gameDealt = new Map((profile?.game?.outgoing || []).map((party) =>
    [party.name, partyTotal(party, ['attack', 'ability', 'other'])]));
  const gameHits = new Map((profile?.game?.incoming || []).map((party) => [party.name, party.attackHits]));
  const sustain = [...healing.values()].map((enemy) => {
    const takenByEnemy = number(enemy.combatTaken, number(enemy.taken));
    return {
      name: enemy.name,
      // Healing in fights that no Wounds were on.
      unwounded: Math.max(0, number(enemy.combatReceived, number(enemy.received)) - number(enemy.woundApplied)),
      shieldAbsorbed: number(enemy.shieldAbsorbed),
      takenAll: takenByEnemy,
      // An effect applied on hit stays on an enemy all fight once the player
      // deals about 40% of what that enemy takes; an even share is 20%.
      presence: takenByEnemy > 0 ? clamp(number(gameDealt.get(enemy.name)) / (PRESENCE_FULL_SHARE * takenByEnemy), 0, 1) : 0,
      // Thornmail wounds an enemy for 3 seconds per basic attack on the player.
      attackPresence: gameFights > 0 ? clamp(number(gameHits.get(enemy.name)) * WOUND_SECONDS / gameFights, 0, 1) : 0
    };
  });
  const mine = (tracked?.healing?.players || []).find((player) => player.you);
  const gameIncoming = (profile?.game?.incoming || []).reduce((amount, party) => amount + partyTotal(party, ['attack', 'other']), 0);
  const incomingTotal = incoming.reduce((amount, party) => amount + partyTotal(party, ['attack', 'other']), 0);
  const outgoingTotal = outgoing.reduce((amount, party) => amount + partyTotal(party, ['attack', 'ability', 'other']), 0);
  const gameOutgoing = [...gameDealt.values()].reduce((amount, value) => amount + value, 0);
  const givenToAllies = number(mine?.allies) + number(mine?.shieldAllies);
  const minutes = Math.max(1, number(tracked?.gameTime, 60) / 60);
  const kind = tracked?.role?.role ? tracked.role : classify({ roles: champion?.roles || [], inventory: owned, items,
    support: givenToAllies / minutes, damage: gameOutgoing / minutes });

  return {
    items,
    tracked: !!profile,
    apLean: lean,
    role: kind?.role ?? null,
    basis: { offense: dealt.basis, defense: taken.basis, offenseSeconds: secondsOf(dealt.basis), defenseSeconds: secondsOf(taken.basis) },
    // How each ability grows, and how much of the damage each one dealt.
    abilities: staticData.abilities?.[champion?.id] ?? null,
    slots: profile?.[dealt.basis]?.slots ?? null,
    me: {
      level, ranks: abilityRanks(active.abilities, level), owned, items: ownedItems, uniques, groups, apAmp,
      front: !!kind?.front,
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
      healShieldPower: number(fromItems.healShieldPower),
      pen: ownPen(stats)
    },
    outgoing, incoming, sustain, outgoingTotal, incomingTotal, incomingSeen: incomingTotal / sameTime, gameOutgoing,
    fightSeconds: dealt.fightSeconds,
    // What owned item effects dealt in the same fights.
    itemDamage: profile?.[dealt.basis]?.items ?? null,
    // Lifesteal only works on basic attacks.
    attackShare: outgoingTotal > 0 ? outgoing.reduce((amount, party) => amount + sum(party.attack), 0) / outgoingTotal : 0,
    support: givenToAllies > 0 ? { amount: givenToAllies, fightSeconds: gameFights } : null,
    deaths: profile?.deaths || [],
    // The player's own healing, scaled to the damage window in use. In ARAM
    // healing between fights counts as well, like in the Defense card.
    healingReceived: gameIncoming > 0 ? number(isAramGame(game.gameData) ? mine?.received ?? mine?.combatReceived : mine?.combatReceived) * incomingTotal / gameIncoming : 0
  };
}

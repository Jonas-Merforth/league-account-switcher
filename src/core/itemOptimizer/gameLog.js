// What the item optimizer keeps of a game while it is recorded, so it can be
// reviewed later: every shopping trip with the state of the game right before
// it, and a line of numbers every few seconds for the trend graphs.
//
// It holds champions, items and damage, and no player names.

import fs from 'node:fs';
import path from 'node:path';
import { championModelName } from '../damageSources.js';
import { DAMAGE_SESSION_ID } from '../damageIpCapture.js';
import { findLocalPlayer, itemIds } from './gameContext.js';

export const GAME_LOG_FILE = 'optimizer.json';
const VERSION = 1;
const POINT_SECONDS = 15;
// Purchases this close together are one trip to the shop.
const VISIT_SECONDS = 20;
const MAX_VISITS = 80;
const MAX_POINTS = 600;
const STATS = ['attackDamage', 'abilityPower', 'armor', 'magicResist', 'maxHealth', 'attackRange', 'critChance', 'critDamage', 'abilityHaste',
  'armorPenetrationPercent', 'armorPenetrationFlat', 'magicPenetrationPercent', 'magicPenetrationFlat', 'magicLethality', 'physicalLethality', 'attackSpeed'];
const HEALING = ['name', 'side', 'you', 'allies', 'shieldAllies', 'combatReceived', 'received', 'woundApplied', 'combatTaken', 'taken', 'shieldAbsorbed'];

const pick = (source, keys) => Object.fromEntries(keys.filter((key) => source?.[key] !== undefined).map((key) => [key, source[key]]));

// Damage to the point, ratios to three digits. Keeps a saved game small.
export function compactNumbers(value) {
  if (typeof value === 'number') return !Number.isFinite(value) ? null : Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 1000) / 1000;
  if (Array.isArray(value)) return value.map(compactNumbers);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, compactNumbers(entry)]));
  return value;
}

// League's Live Client Data, reduced to what the engine reads.
export function compactGame(data) {
  const me = findLocalPlayer(data);
  const active = data?.activePlayer;
  if (!me) return null;
  return {
    gameData: pick(data.gameData, ['gameMode', 'mapNumber', 'mapName', 'gameTime']),
    level: active.level ?? me.level, gold: active.currentGold, stats: active.championStats ? pick(active.championStats, STATS) : null,
    ranks: Object.fromEntries(['Q', 'W', 'E', 'R'].map((slot) => [slot, active.abilities?.[slot]?.abilityLevel]).filter(([, rank]) => Number.isInteger(rank))),
    players: data.allPlayers.map((player) => ({ champion: player.championName, model: championModelName(player), team: player.team,
      ...(player === me && { you: true }), ...(player.position && { position: player.position }), level: player.level, items: itemIds(player) }))
  };
}

// And back into the shape the engine expects.
export function restoreGame(saved) {
  if (!saved?.players) return null;
  return {
    gameData: saved.gameData || {},
    activePlayer: { riotId: 'you', level: saved.level, currentGold: saved.gold, championStats: saved.stats,
      abilities: Object.fromEntries(Object.entries(saved.ranks || {}).map(([slot, abilityLevel]) => [slot, { abilityLevel }])) },
    allPlayers: saved.players.map((player, index) => ({ riotId: player.you ? 'you' : `player ${index}`, championName: player.champion,
      rawChampionName: player.model ? `game_character_displayname_${player.model}` : undefined, team: player.team, position: player.position,
      level: player.level, items: (player.items || []).map((itemID) => ({ itemID })) }))
  };
}

export function compactTracked(tracked) {
  if (!tracked) return null;
  const advice = (card) => (card?.advice?.buy ? { advice: { buy: pick(card.advice.buy, ['id', 'name', 'gold']) } } : {});
  return compactNumbers({
    gameTime: tracked.gameTime, role: tracked.role,
    penetration: { enemies: (tracked.penetration?.enemies || []).map((enemy) => pick(enemy, ['name', 'armor', 'mr', 'maxHealth', 'bonusHealth'])), ...advice(tracked.penetration) },
    ...(tracked.defense && { defense: advice(tracked.defense) }),
    healing: { players: (tracked.healing?.players || []).map((player) => pick(player, HEALING)) },
    profile: tracked.profile
  });
}

const sameItems = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const added = (before, after) => {
  const stock = [...before];
  return after.filter((id) => {
    const at = stock.indexOf(id);
    if (at < 0) return true;
    stock.splice(at, 1);
    return false;
  });
};

function schoolTotals(parties, parts) {
  const total = { physical: 0, magic: 0, true: 0 };
  for (const party of parties || []) for (const part of parts) for (const school of Object.keys(total)) total[school] += party[part]?.[school] || 0;
  return [total.physical, total.magic, total.true];
}

export class GameLog {
  constructor() {
    this.points = [];
    this.visits = [];
    this.last = null;
    this.lastPoint = -Infinity;
    this.end = null;
  }
  // Once per look at the running game. `snapshot()` is only called when its
  // numbers are kept.
  sample(data, snapshot) {
    const game = compactGame(data);
    const time = game?.gameData.gameTime;
    if (!game || !Number.isFinite(time) || time < 1) return;
    const items = game.players.find((player) => player.you).items;
    const before = this.last;
    const open = this.visits.at(-1);
    if (before && !sameItems(before.items, items)) {
      const bought = added(before.items, items);
      if (open && time - open.time <= VISIT_SECONDS) {
        open.after = items;
      } else if (bought.length && this.visits.length < MAX_VISITS) {
        this.visits.push({ time: before.time, before: before.items, after: items, game: compactNumbers(before.game), tracked: compactTracked(snapshot()) });
      }
    }
    this.last = { time, items, game };
    if (time - this.lastPoint < POINT_SECONDS || this.points.length >= MAX_POINTS) return;
    this.lastPoint = time;
    const tracked = snapshot();
    this.addPoint(time, game, tracked);
  }
  addPoint(time, game, tracked) {
    const profile = tracked?.profile?.game;
    this.points.push(compactNumbers({ t: time, me: pick(game.stats, ['attackDamage', 'abilityPower', 'armor', 'magicResist', 'maxHealth']), gold: game.gold,
      enemies: (tracked?.penetration?.enemies || []).map((enemy) => [enemy.name, enemy.armor, enemy.mr, enemy.maxHealth]),
      dealt: schoolTotals(profile?.outgoing, ['attack', 'ability', 'other']), taken: schoolTotals(profile?.incoming, ['attack', 'other']) }));
  }
  finish(snapshot) {
    if (!this.last || this.end) return;
    const tracked = snapshot();
    this.end = { time: this.last.time, game: compactNumbers(this.last.game), tracked: compactTracked(tracked) };
    if (this.last.time > this.lastPoint + 1) this.addPoint(this.last.time, this.last.game, tracked);
  }
  get empty() { return !this.last || (!this.visits.length && this.points.length < 2); }
  data(extra = {}) {
    return { version: VERSION, ...extra, points: this.points, visits: this.visits, end: this.end };
  }
}

// The result and everyone's final items, from Match History.
export function matchResult(match, { championNames } = {}) {
  const participants = Array.isArray(match?.participants) ? match.participants : [];
  if (!participants.length) return null;
  return {
    duration: Number(match.gameDuration) || null,
    players: participants.map((player) => ({ championId: player.championId, champion: championNames?.get(player.championId) ?? null,
      team: player.teamId === 100 ? 'ORDER' : 'CHAOS', win: !!player.stats?.win,
      items: [0, 1, 2, 3, 4, 5].map((slot) => player.stats?.[`item${slot}`]).filter((id) => id > 0) }))
  };
}

// Two running totals of the same shape added up, party by party.
function addTotals(later, earlier) {
  if (typeof earlier === 'number') return (typeof later === 'number' ? later : 0) + earlier;
  if (Array.isArray(earlier)) {
    const rest = [...earlier];
    const joined = (later || []).map((party) => {
      const at = rest.findIndex((entry) => entry.name === party.name);
      return at < 0 ? party : addTotals(party, rest.splice(at, 1)[0]);
    });
    return [...joined, ...rest];
  }
  if (!earlier || typeof earlier !== 'object') return later ?? earlier;
  return Object.fromEntries([...new Set([...Object.keys(later || {}), ...Object.keys(earlier)])].map((key) => [key, addTotals(later?.[key], earlier[key])]));
}

// After a reconnect the tracker counts from zero. Later parts of a game get
// what the earlier ones had, so the totals keep growing.
function continueFrom(part, earlier) {
  const total = earlier?.tracked?.profile?.game;
  if (!total) return part;
  const carry = (moment) => (moment?.tracked?.profile ? { ...moment, tracked: { ...moment.tracked,
    profile: { ...moment.tracked.profile, game: addTotals(moment.tracked.profile.game, total), deaths: [...(earlier.tracked.profile.deaths || []), ...(moment.tracked.profile.deaths || [])] } } } : moment);
  const dealt = schoolTotals(total.outgoing, ['attack', 'ability', 'other']);
  const taken = schoolTotals(total.incoming, ['attack', 'other']);
  return { ...part, visits: part.visits.map(carry), end: carry(part.end),
    points: part.points.map((point) => ({ ...point, dealt: point.dealt.map((value, index) => value + dealt[index]), taken: point.taken.map((value, index) => value + taken[index]) })) };
}

// The saved logs next to the recordings. A game with a reconnect has several.
export class GameLogStore {
  constructor(directory) { this.directory = directory; }
  file(id) {
    if (typeof id !== 'string' || !DAMAGE_SESSION_ID.test(id)) throw new Error('Unknown game.');
    return path.join(this.directory, id, GAME_LOG_FILE);
  }
  write(id, data) {
    const file = this.file(id);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
    fs.renameSync(`${file}.tmp`, file);
  }
  has(id) {
    try { return fs.statSync(this.file(id)).size > 0; } catch { return false; }
  }
  read(id) {
    try {
      const data = JSON.parse(fs.readFileSync(this.file(id), 'utf8'));
      return data?.version === VERSION ? data : null;
    } catch { return null; }
  }
  // All parts of one game as one log.
  readGame(ids) {
    const parts = ids.map((id) => this.read(id)).filter(Boolean).sort((a, b) => (a.points[0]?.t ?? 0) - (b.points[0]?.t ?? 0));
    if (!parts.length) return null;
    for (let index = 1; index < parts.length; index++) parts[index] = continueFrom(parts[index], parts[index - 1].end);
    return { ...parts[0], result: parts.find((part) => part.result)?.result ?? null, points: parts.flatMap((part) => part.points),
      visits: parts.flatMap((part) => part.visits), end: parts.at(-1).end };
  }
}

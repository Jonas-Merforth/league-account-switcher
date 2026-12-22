// When the next objectives come up, from the kills the whole game sees. No Node
// built-ins, so the page can use it too.
//
// The Live Client lists every event since the game started. A recording that
// starts mid-game therefore gets the same answer as one from the beginning.
//
// Rules for season 2026, checked against every recorded kill up to patch 26.24:
// - Elemental dragon: 5:00, then 5:00 after each kill.
// - Elder Dragon: 6:00 after a team's fourth dragon, then 6:00 after each Elder.
// - Voidgrubs: 8:00, one camp of three. They leave at 14:45.
// - Rift Herald: 15:00, once. It leaves at 19:45.
// - Baron: 20:00, then 6:00 after each kill.
// - Inhibitors: back after 5:00, in ARAM Mayhem after 4:10.
// - Nexus turrets: back after 3:00 on Summoner's Rift.
const RIFT = {
  dragon: { first: 300, respawn: 300 },
  elder: { respawn: 360 },
  grubs: { first: 480, leaves: 885, count: 3 },
  herald: { first: 900, leaves: 1185 },
  baron: { first: 1200, respawn: 360 },
  inhibitor: 300,
  nexusTurret: 180
};
const MAYHEM = { inhibitor: 250 };
const SOUL_DRAGONS = 4;
// The first three dragons can differ. From the third on, the map keeps its element.
const ELEMENT_DRAGON = 3;
// Events are stamped to the frame, and the respawn runs on the server's clock.
const TOLERANCE_SECONDS = 1.5;

const DRAGONS = { fire: 'Infernal', earth: 'Mountain', water: 'Ocean', air: 'Cloud', hextech: 'Hextech', chemtech: 'Chemtech' };
const TEAM_CODES = { ORDER: 100, CHAOS: 200, 100: 100, 200: 200 };
// Names read Inhib_TChaos_L1_P1_... or Turret_TOrder_L1_P5_...: lane 0 is bot,
// 1 mid and 2 top. Places 4 and 5 are the turrets at the nexus.
const STRUCTURE = /^(Turret|Inhib)_T(Order|Chaos)_L(\d)_P(\d)/;
const LANES = ['Bot', 'Mid', 'Top'];

function rulesFor(gameMode, mapNumber) {
  const mode = String(gameMode || '').toUpperCase();
  if (mode === 'CLASSIC' && Number(mapNumber) === 11) return RIFT;
  // Regular ARAM was never recorded, so its timers are not claimed here.
  if (mode === 'KIWI' && Number(mapNumber) === 12) return MAYHEM;
  return null;
}

// `events` is the Live Client's list, `teamOf(name)` the team code of a player
// named in it, `myTeam` the local player's. Null for a mode with other rules,
// for a game that is over, and when a kill does not fit the rules.
export function nextObjectives({ events, gameTime, gameMode, mapNumber, teamOf, myTeam }) {
  const rules = rulesFor(gameMode, mapNumber);
  const mine = TEAM_CODES[myTeam];
  if (!rules || !mine || !Array.isArray(events) || !Number.isFinite(gameTime)) return null;
  // Without the opening event the list may miss kills, and every timer with it.
  if (!events.some((event) => event?.EventName === 'GameStart') || events.some((event) => event?.EventName === 'GameEnd')) return null;
  const side = (team) => team === mine ? 'ally' : 'enemy';
  const teamBehind = (event) => [event.KillerName, ...(Array.isArray(event.Assisters) ? event.Assisters : [])]
    .map((name) => TEAM_CODES[teamOf?.(name)] ?? null).find((team) => team !== null) ?? null;

  const down = new Map();
  const dragons = { 100: 0, 200: 0, unknown: 0 };
  const kinds = [];
  let dragonAt = rules.dragon?.first ?? null;
  let baronAt = rules.baron?.first ?? null;
  let elder = false;
  let soul = null;
  let grubs = 0;
  let heraldKilled = false;
  const ordered = events.filter((event) => Number.isFinite(event?.EventTime)).sort((a, b) => a.EventTime - b.EventTime);
  for (const event of ordered) {
    const time = event.EventTime;
    const early = (expected) => time < expected - TOLERANCE_SECONDS;
    if (rules.dragon && event.EventName === 'DragonKill') {
      if (early(dragonAt)) return null;
      const kind = String(event.DragonType || '').toLowerCase();
      if (kind === 'elder') {
        elder = true;
        dragonAt = time + rules.elder.respawn;
        continue;
      }
      const team = teamBehind(event);
      dragons[team ?? 'unknown']++;
      kinds.push(DRAGONS[kind] ?? null);
      if (!soul && team && dragons[team] >= SOUL_DRAGONS) {
        soul = { side: side(team), element: kinds.at(-1) };
        elder = true;
      }
      dragonAt = time + (elder ? rules.elder.respawn : rules.dragon.respawn);
    } else if (rules.baron && event.EventName === 'BaronKill') {
      if (early(baronAt)) return null;
      baronAt = time + rules.baron.respawn;
    } else if (rules.grubs && event.EventName === 'HordeKill') {
      if (early(rules.grubs.first)) return null;
      grubs++;
    } else if (rules.herald && event.EventName === 'HeraldKill') {
      if (early(rules.herald.first)) return null;
      heraldKilled = true;
    } else if (event.EventName === 'InhibKilled' || event.EventName === 'TurretKilled') {
      const name = event.InhibKilled ?? event.TurretKilled;
      const [, type, owner, lane, place] = STRUCTURE.exec(String(name || '')) || [];
      if (!type) continue;
      const inhibitor = type === 'Inhib';
      const wait = inhibitor ? rules.inhibitor : Number(place) >= 4 ? rules.nexusTurret : null;
      if (!wait) continue;
      const team = owner === 'Order' ? 100 : 200;
      down.set(name, { kind: inhibitor ? 'inhibitor' : 'nexusTurret', side: side(team),
        lane: rules === RIFT && inhibitor ? LANES[Number(lane)] ?? null : null, at: time + wait });
    } else if (event.EventName === 'InhibRespawned') {
      const name = event.InhibRespawned;
      const entry = down.get(name);
      // The game brought it back at another time than these rules say.
      if (entry && Math.abs(time - entry.at) > 5) return null;
      down.delete(name);
    }
  }

  const timer = (at) => ({ at, in: Math.max(0, at - gameTime), up: gameTime >= at });
  const structures = [...down.values()].filter((entry) => entry.at > gameTime)
    .map((entry) => ({ ...entry, in: entry.at - gameTime })).sort((a, b) => a.at - b.at);
  if (!rules.dragon) return { structures };

  // Voidgrubs, the Herald and Baron share one pit, in that order.
  const { grubs: camp, herald } = rules;
  const pit = grubs < camp.count && gameTime < camp.leaves
    ? { kind: 'grubs', left: camp.count - grubs, leaves: camp.leaves, ...timer(camp.first) }
    : !heraldKilled && gameTime < herald.leaves
      ? { kind: 'herald', leaves: herald.leaves, ...timer(herald.first) }
      : { kind: 'baron', ...timer(baronAt) };
  const soulPoint = elder ? [] : [100, 200].filter((team) => dragons[team] === SOUL_DRAGONS - 1).map(side)
    .sort((a, b) => Number(b === 'ally') - Number(a === 'ally'));
  return {
    dragon: {
      kind: elder ? 'elder' : 'elemental', ...timer(dragonAt),
      counts: { ally: dragons[mine], enemy: dragons[mine === 100 ? 200 : 100], ...(dragons.unknown && { unknown: dragons.unknown }) },
      element: !elder && kinds.length >= ELEMENT_DRAGON ? kinds[ELEMENT_DRAGON - 1] : null,
      soul, soulPoint
    },
    pit,
    structures
  };
}

// The same from one Live Client answer. Events name players without their tag,
// and players who hide their name by their champion, which is what League puts
// in their summoner name.
export function readObjectives(data) {
  const players = Array.isArray(data?.allPlayers) ? data.allPlayers : [];
  const active = data?.activePlayer;
  const me = players.find((player) => (active?.riotId && player.riotId === active.riotId) ||
    (active?.summonerName && player.summonerName === active.summonerName));
  if (!me || players.length > 20) return null;
  const normalize = (name) => String(name ?? '').trim().toLowerCase();
  const teams = new Map();
  for (const player of players) {
    const team = TEAM_CODES[player.team] ?? null;
    const names = new Set([player.riotId, player.summonerName, player.riotIdGameName].flatMap((name) => [normalize(name), normalize(String(name ?? '').split('#')[0])]));
    // A name on both teams says nothing.
    for (const name of names) if (name && name !== '#') teams.set(name, teams.has(name) && teams.get(name) !== team ? null : team);
  }
  const game = data.gameData;
  return nextObjectives({ events: data.events?.Events, gameTime: game?.gameTime, gameMode: game?.gameMode, mapNumber: game?.mapNumber,
    teamOf: (name) => teams.get(normalize(name)) ?? teams.get(normalize(String(name ?? '').split('#')[0])) ?? null, myTeam: TEAM_CODES[me.team] });
}

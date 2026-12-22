import { championModelName } from '../damageSources.js';
import { isAramGame, isMayhemGame } from '../goldTracker.js';
import { laneFromPosition } from './buildSources.js';

const text = (value, max = 60) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

function playerItems(player) {
  return (Array.isArray(player?.items) ? player.items : [])
    .filter((item) => Number.isInteger(item?.itemID) && item.itemID > 0)
    .map((item) => ({ id: item.itemID, name: text(item.displayName), count: Number(item.count) || 1 }));
}

// What the page needs to know about the running game, from League's own
// Live Client Data: who you play, where, and what everyone has bought.
export function summarizeLiveGame(data, champions = []) {
  const players = Array.isArray(data?.allPlayers) ? data.allPlayers : [];
  if (!players.length) return { inGame: false };
  const byAlias = new Map(champions.map((champion) => [champion.alias.toLowerCase(), champion]));
  const byName = new Map(champions.map((champion) => [champion.name.toLowerCase(), champion]));
  const active = data.activePlayer;
  const isMe = (player) => (active?.riotId && player.riotId === active.riotId) ||
    (active?.summonerName && player.summonerName === active.summonerName);
  const me = players.find(isMe);
  const describe = (player) => {
    const champion = byAlias.get(String(championModelName(player) || '').toLowerCase()) ||
      byName.get(text(player.championName).toLowerCase());
    return {
      championId: champion?.id ?? null,
      alias: champion?.alias ?? null,
      name: champion?.name || text(player.championName) || 'Unknown champion',
      // The name the damage tracker uses, which follows the client's language.
      tracked: text(player.championName),
      lane: laneFromPosition(player.position),
      level: Number.isInteger(player.level) ? player.level : null,
      dead: !!player.isDead,
      items: playerItems(player)
    };
  };
  const aram = isAramGame(data.gameData);
  const state = {
    inGame: true,
    gameTime: Number.isFinite(data.gameData?.gameTime) ? Math.max(0, Math.round(data.gameData.gameTime)) : null,
    mode: aram ? 'aram' : 'ranked',
    modeLabel: isMayhemGame(data.gameData) ? 'ARAM Mayhem' : aram ? 'ARAM' : 'Summoner’s Rift',
    me: null, allies: [], enemies: []
  };
  if (!me) return state;
  state.me = { ...describe(me),
    gold: Number.isFinite(active?.currentGold) ? Math.floor(active.currentGold) : null };
  for (const player of players) {
    if (player === me) continue;
    (player.team === me.team ? state.allies : state.enemies).push(describe(player));
  }
  return state;
}

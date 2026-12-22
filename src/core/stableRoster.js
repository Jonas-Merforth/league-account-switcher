import { championModelName } from './damageSources.js';

// The Live Client lists Viego, Neeko and Gnar under another name while they are
// transformed, and a disguised Neeko even as a minion. Following that would
// rename rows mid-game and give an enemy's disguise away, so every player keeps
// the name seen most often.
export class StableRoster {
  constructor() { this.slots = new Map(); }
  // Before game time 1 the list still changes its order.
  apply(players, gameTime = Infinity) {
    if (!Array.isArray(players)) return players;
    return players.map((player, index) => {
      const name = player?.championName;
      if (typeof name !== 'string' || !name) return player;
      // Players who hide their name all share one ID, so the place counts too.
      const key = `${index}|${player.team}|${player.riotId || player.summonerName || ''}`;
      let slot = this.slots.get(key);
      if (gameTime >= 1) {
        if (!slot) this.slots.set(key, slot = new Map());
        const entry = slot.get(name) ?? { count: 0, name, raw: player.rawChampionName, champion: championModelName(player) !== null };
        entry.count++;
        slot.set(name, entry);
      }
      if (!slot) return player;
      const best = [...slot.values()].reduce((a, b) => (Number(b.champion) - Number(a.champion) || b.count - a.count) > 0 ? b : a);
      return best.name === name ? player : { ...player, championName: best.name, rawChampionName: best.raw };
    });
  }
}

// What a player builds and which items fit that, from Data Dragon alone. Works
// for every player in the game, not only the local one.
import { classifyPlayer } from '../playerRole.js';
import { COUNTER_ITEMS } from './itemEffects.js';
import { selectCandidates } from './buildSources.js';

// Gold value of one point of each stat.
const AD_GOLD = { ad: 35, attackSpeed: 2500, crit: 4000, critDamage: 4000, lethality: 40, armorPenPct: 4100 };
const AP_GOLD = { ap: 20, magicPenPct: 4100, magicPen: 46 };
const DEFENSE_GOLD = { hp: 8 / 3, armor: 20, mr: 20, healShieldPower: 10_000 };
// What most players build counts like this much gold of the player's own.
const SITE_LEAN_GOLD = 3000;
// Outside this range a champion builds one kind of damage only.
const LEAN_AP_ONLY = 0.7;
const LEAN_AD_ONLY = 0.3;

const worth = (stats, rates) => Object.entries(rates).reduce((sum, [key, rate]) => sum + (stats?.[key] || 0) * rate, 0);

const traitCache = new WeakMap();
// Per item: gold spent on Attack Damage, Ability Power and durability.
export function itemTraits(items) {
  let traits = traitCache.get(items);
  if (traits) return traits;
  traits = {};
  for (const [id, item] of Object.entries(items)) {
    if (item.boots) continue;
    traits[id] = { adGold: worth(item.stats, AD_GOLD), apGold: worth(item.stats, AP_GOLD), defense: worth(item.stats, DEFENSE_GOLD),
      stats: { healPower: (item.stats?.healShieldPower || 0) * 100 } };
  }
  traitCache.set(items, traits);
  return traits;
}

export function classify({ roles = [], inventory = [], items, support = 0, damage = 0 }) {
  return classifyPlayer({ roles, inventory, traits: itemTraits(items), support, damage });
}

// 0 for a pure Attack Damage build, 1 for a pure Ability Power build. Site
// rows say what most players build; the player's own items soon say more.
export function abilityPowerLean(rows, items, owned = []) {
  const traits = itemTraits(items);
  let ap = 0;
  let ad = 0;
  for (const row of rows || []) {
    const weight = Number.isFinite(row.pickRate) ? row.pickRate : 1;
    ap += weight * (traits[row.id]?.apGold || 0);
    ad += weight * (traits[row.id]?.adGold || 0);
  }
  let site = ap + ad > 0 ? ap / (ap + ad) : null;
  const own = owned.reduce((sum, id) => ({ ap: sum.ap + (traits[id]?.apGold || 0), ad: sum.ad + (traits[id]?.adGold || 0) }), { ap: 0, ad: 0 });
  const gold = own.ap + own.ad;
  if (site === null) return gold > 0 ? own.ap / gold : null;
  return (site * SITE_LEAN_GOLD + own.ap) / (SITE_LEAN_GOLD + gold);
}

const offensive = (trait) => (trait?.adGold || 0) + (trait?.apGold || 0);
// A tank item has nothing for someone who deals damage from afar, and the
// other way round. Items the site lists for the champion are always fine.
export function fitsClass(id, items, { front, role, apLean }) {
  const trait = itemTraits(items)[id];
  if (!trait) return true;
  const damage = offensive(trait);
  if (role === 'tank') return damage === 0;
  if (!front && damage === 0) return false;
  const magic = trait.apGold > 0;
  const physical = trait.adGold > 0;
  if (magic && !physical && apLean < LEAN_AD_ONLY) return false;
  if (physical && !magic && apLean > LEAN_AP_ONLY) return false;
  return true;
}

// The items worth comparing for one player: what the site lists for the
// champion, plus the counter items that fit. { id: { site, counter } }.
export function itemPool({ build, staticData, mode, role = null, front = false, apLean = 0.5 }) {
  const { items } = staticData;
  const finished = (id) => !items[id] || items[id].finished;
  const rows = new Map();
  for (const row of build ? selectCandidates(build, { isFinished: finished }) : []) {
    rows.set(row.id, { site: row, counter: COUNTER_ITEMS[row.id] || null });
  }
  const available = mode === 'aram' ? 'aram' : 'rift';
  for (const [key, counter] of Object.entries(COUNTER_ITEMS)) {
    const id = Number(key);
    const item = items[id];
    if (rows.has(id) || !item?.finished || !item[available]) continue;
    if (fitsClass(id, items, { front, role, apLean })) rows.set(id, { site: null, counter });
  }
  return rows;
}

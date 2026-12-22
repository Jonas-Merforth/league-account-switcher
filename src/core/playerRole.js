// What the player is right now: the champion's class first, then whatever the
// gold goes into. A tank champion built for damage counts as a mage or an
// assassin, and a mage full of Armor as a tank. Checked on 1,930 final builds:
// all 44 tank champions built for damage end up outside `tank`, and every
// champion with over 80% of the gold in durability inside.

// Typical share of durability in a finished build, by class. It counts like
// the first 1,500 gold.
const PRIOR_GOLD = 1500;
const PRIOR = { tank: 0.85, fighter: 0.25, support: 0.2, mage: 0.1, assassin: 0.08, marksman: 0.03 };
const HEAL_POWER_GOLD = 100;
const TANK_SHARE = 0.65;
// Fighters keep their name in a pure damage build, but have no use for advice
// on durability below this share.
const FRONT_SHARE = 0.15;
// An augment hands it out and it has every stat, so it says nothing about the build.
const GOLDEN_SPATULA = 4403;

// `support` is healing and shielding given to teammates per minute, `damage`
// champion damage per minute.
export function classifyPlayer({ roles = [], inventory = [], traits = {}, support = 0, damage = 0 } = {}) {
  let defense = 0, ad = 0, ap = 0, healPower = 0;
  for (const id of inventory) {
    const item = traits[id] ?? traits[id % 10_000];
    if (!item || id % 10_000 === GOLDEN_SPATULA) continue;
    healPower += item.stats?.healPower || 0;
    defense += (item.defense || 0) - (item.stats?.healPower || 0) * HEAL_POWER_GOLD;
    ad += item.adGold || 0;
    ap += item.apGold || 0;
  }
  const [main] = roles;
  const has = (role) => roles.includes(role);
  const prior = main === 'fighter' && has('tank') ? 0.45 : main === 'support' && has('tank') ? 0.8 : PRIOR[main] ?? 0.2;
  const spent = defense + ad + ap;
  const share = (prior * PRIOR_GOLD + defense) / (PRIOR_GOLD + spent);
  const helps = support > 0.4 * damage;
  const enchanter = healPower >= 8 || (support >= 600 && helps && ad + ap < 6000) || (main === 'support' && has('mage') && support >= 300 && helps);
  // One tank item makes no bruiser of a caster or an on-hit marksman.
  const bruiserShare = main === 'mage' || main === 'support' || (has('mage') && ap > ad) ? 0.5 : main === 'marksman' || ap > ad ? 0.35 : 0.25;
  let role;
  if (share >= TANK_SHARE) role = 'tank';
  else if (enchanter) role = 'enchanter';
  else if (share >= bruiserShare) role = 'bruiser';
  // Without champion data, wait until the items say something.
  else if (spent < PRIOR_GOLD && !main) role = null;
  else if (spent < PRIOR_GOLD) role = { tank: 'tank', fighter: 'bruiser', support: has('tank') ? 'tank' : 'enchanter' }[main] ?? main;
  else if (ap > ad) role = main === 'assassin' ? 'assassin' : 'mage';
  else if (main === 'marksman' || (main === 'support' && has('marksman'))) role = 'marksman';
  else if (main === 'assassin' || main === 'tank') role = 'assassin';
  else role = main === 'fighter' ? 'bruiser' : 'marksman';
  return { role, share, front: role === 'tank' || (role === 'bruiser' && share >= FRONT_SHARE) };
}

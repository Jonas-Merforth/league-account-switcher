// Healing for every champion, and the health each one lost.
//
// The server sends a heal event for all ten champions, owned by the healer,
// whether or not the champion is in vision. Unit replication carries every
// champion's current health. Health lost in an update, plus the healing
// received since the previous one, is the damage that champion took.
//
// Checked against Match History by replaying 150 full games (ARAM Mayhem and
// Summoner's Rift, 16.22 to 16.24). Match History cuts every heal to a whole
// number. With the same cut, the heals credited to each champion match its
// totalHeal within 0.1%. Health lost is a median 4% below its totalDamageTaken,
// and above it for champions who pay health, such as Vladimir and Soraka.
const MIN_LOSS = 0.005;
const MAX_UNITS = 4096;
// Regeneration has no event of its own. It is the health gained beyond heals
// and maximum health growth, in small steps while the champion is visible.
const MAX_REGEN_STEP = 0.03;
const REGEN_GAP_MS = 600;

// An enemy is worth anti-heal once it has healed a meaningful amount during
// champion combat (excluding jungle camps, fountain recalls, and passive
// out-of-combat sustain) and heals back a large share of combat damage taken,
// or heals allies for a large share of enemy team combat damage taken.
export const ANTI_HEAL_MIN_HEALING = 2000;
export const ANTI_HEAL_MIN_TAKEN = 1500;
export const ANTI_HEAL_MIN_SHARE = 0.25;
// Fight healing includes regeneration, which Wounds cut by the same 40%.
export const ANTI_HEAL_MIN_COMBAT_SHARE = 0.25;
export const ANTI_HEAL_ALLY_TEAM_MIN_TAKEN = 4000;
export const ANTI_HEAL_ALLY_TEAM_SHARE = 0.15;
// A flagged champion stays flagged until it clearly drops below the line, so
// the banner does not flicker while its share hovers around 20%.
export const ANTI_HEAL_KEEP = 0.8;
// What Wounds on your own hits would have stopped, as a share of your champion
// damage. From here an 800 gold Wounds part pays for itself.
export const OWN_WOUNDS_MIN_SHARE = 0.04;
export const OWN_WOUNDS_MIN_HEALING = 300;
// Below this, after enough damage to judge, a teammate should buy it instead.
export const OWN_WOUNDS_LOW_SHARE = 0.03;
export const OWN_WOUNDS_MIN_DAMAGE = 4000;
// How each Wounds item is applied: your physical or magic damage, or basic attacks on you.
const WOUND_LINES = ['physical', 'magic', 'thorns'];
// Thornmail only wounds enemies who basic-attack its owner. In 39 recorded tank
// games one on the player reached a median 19% of the healers' fight healing,
// against about 26% for a damage dealer's item. Under 12% it does too little to
// settle the advice. Once judged, only a clear change turns the answer around.
export const THORNS_REACH = 0.12;
export const THORNS_WEAK_REACH = 0.05;
export const THORNS_CLEAR_REACH = 0.18;
// A teammate's Thornmail can only be judged by how the healers fight you. In the
// same games, healers with at most 5% of their damage from basic attacks were
// reached in a median 6% of their healing, all others in 20% or more.
export const THORNS_MIN_ATTACK_SHARE = 0.05;
// A second Wounds item on the team is worth naming from this share of your
// damage, and stays named until it falls below 80% of it.
export const SECOND_WOUNDS_MIN_SHARE = 0.08;
export const COMBAT_HEAL_WINDOW_MS = 5000;
// Grievous Wounds lasts 3 seconds after the hit that applies it and cuts
// healing by 40%. A fight heal counts as wounded when an ally who owns a Wounds
// item traded damage with the healed enemy inside that window.
export const WOUND_WINDOW_MS = 3250;
export const WOUND_HEAL_REDUCTION = 0.4;
export const WOUND_MIN_SAMPLE = 1000;
// One Wounds owner usually covers a quarter to a third of the healing.
export const WOUND_LOW_COVERAGE = 0.1;
// Fight healing it takes to call the coverage low.
export const WOUND_LOW_MIN_SAMPLE = 5000;

// Wounds items on the current patch, for when League's item data is
// unavailable. Mode variants (Arena, ARAM) add a prefix to the same ID.
const DEFAULT_ANTI_HEAL_ITEMS = [3011, 3033, 3075, 3076, 3123, 3165, 3916, 6609];
// Serpent's Fang (and mode variants sharing the base ID).
const DEFAULT_ANTI_SHIELD_ITEMS = [6695];
const MIN_SHIELD_DROP = 0.5;
const SHIELD_KEYS = ['shield', 'physShield', 'magicShield'];

// Empirical Serpent's Fang thresholds calibrated across 111 games (Summoner's
// Rift vs ARAM / ARAM Mayhem). ARAM modes see 2x–5x higher raw shielding from
// constant teamfighting and augments, so they require higher flat & team share
// cutoffs.
export const ANTI_SHIELD_RULES = Object.freeze({
  classic: Object.freeze({
    teamMinAbsorbed: 4000,
    teamMinIncoming: 8000,
    teamMinShare: 0.12,
    rangedTeamMinShare: 0.18,
    unitMinAbsorbed: 2500,
    unitMinIncoming: 2000,
    unitMinShare: 0.25,
    rangedUnitMinShare: 0.32,
    unitMinTeamShare: 0.06
  }),
  aram: Object.freeze({
    teamMinAbsorbed: 8000,
    teamMinIncoming: 20000,
    teamMinShare: 0.15,
    rangedTeamMinShare: 0.21,
    unitMinAbsorbed: 5000,
    unitMinIncoming: 2000,
    unitMinShare: 0.28,
    rangedUnitMinShare: 0.35,
    unitMinTeamShare: 0.06
  })
});

export class HealingTracker {
  constructor() {
    this.healers = new Map();
    this.shielders = new Map();
    this.units = new Map();
    this.events = 0;
    this.shieldEvents = 0;
    this.combatMarkers = 0;
    this.lastTime = null;
    this.openTick = null;
    this.woundsActive = false;
    this.woundsTracked = false;
    this.woundsSince = null;
  }
  // Fight healing is checked against Wounds only while an ally owns a Wounds item.
  trackWounds(active) {
    if (active && !this.woundsActive) {
      // A second item only gets credit for healing after the first one.
      this.woundsSince = this.lastTime ?? -Infinity;
      for (const unit of this.units.values()) unit.couldBefore = { ...unit.could };
    }
    this.woundsActive = !!active;
    if (active) this.woundsTracked = true;
  }
  // An ally who applies Wounds traded damage with this champion.
  wound(id, time) {
    if (!id || !Number.isFinite(time)) return;
    const unit = this.unit(id);
    if (unit) unit.woundAt = time;
  }
  // Your own hit on this champion, or its basic attack on you: where your
  // Wounds would have been, had you owned the matching item.
  touch(id, time, line) {
    if (!id || !Number.isFinite(time)) return;
    const unit = this.unit(id);
    if (unit && line in unit.touched) unit.touched[line] = time;
  }
  unit(id) {
    let unit = this.units.get(id);
    if (!unit && this.units.size < MAX_UNITS) {
      this.units.set(id, unit = {
        health: null, healthAt: null, maxHealth: null, pending: 0, received: 0, combatReceived: 0, regen: 0, combatRegen: 0,
        lost: 0, combatLost: 0, lastChampMarker: null,
        shields: [0, 0, 0], decay: [0, 0, 0], marker: false,
        shieldAbsorbed: 0, shieldReceived: 0,
        woundAt: null, woundEligible: 0, woundApplied: 0,
        touched: { physical: null, magic: null, thorns: null }, could: { physical: 0, magic: 0, thorns: 0 }, couldBefore: null
      });
    }
    return unit;
  }
  inChampionCombat(id, time) {
    if (!Number.isFinite(time)) return false;
    const last = this.units.get(id)?.lastChampMarker;
    return last !== null && last !== undefined && time - last >= 0 && time - last <= COMBAT_HEAL_WINDOW_MS;
  }
  heal({ sourceId, targetId, amount, time }) {
    if (!sourceId || !targetId || !Number.isFinite(amount) || !(amount > 0)) return;
    if (Number.isFinite(time)) this.lastTime = time;
    this.flushTick();
    let healer = this.healers.get(sourceId);
    if (!healer) {
      if (this.healers.size >= MAX_UNITS) return;
      this.healers.set(sourceId, healer = { self: 0, others: 0, combatSelf: 0, combatOthers: 0 });
    }
    const eventTime = Number.isFinite(time) ? time : this.lastTime;
    const combat = this.inChampionCombat(targetId, eventTime) || this.inChampionCombat(sourceId, eventTime);
    if (sourceId === targetId) {
      healer.self += amount;
      if (combat) healer.combatSelf += amount;
    } else {
      healer.others += amount;
      if (combat) healer.combatOthers += amount;
    }
    const target = this.unit(targetId);
    if (target) {
      target.received += amount;
      if (combat) target.combatReceived += amount;
      target.pending += amount;
      if (combat) this.noteWoundable(target, amount, eventTime);
    }
    this.events++;
  }
  // Fight healing or regeneration, checked against the Wounds on this champion
  // and against the ones your own hits could have applied.
  noteWoundable(unit, amount, time) {
    const within = (at) => at !== null && time - at >= 0 && time - at <= WOUND_WINDOW_MS;
    const wounded = this.woundsActive && within(unit.woundAt);
    if (this.woundsActive) {
      unit.woundEligible += amount;
      if (wounded) unit.woundApplied += amount;
    }
    if (!wounded) for (const line of WOUND_LINES) if (within(unit.touched[line])) unit.could[line] += amount;
  }
  noteRegeneration(unit, id, gained, maxHealth, time) {
    if (!(unit.health > 0) || !(maxHealth > 0) || !Number.isFinite(time) || unit.healthAt === null || time - unit.healthAt > REGEN_GAP_MS) return;
    const amount = gained - Math.max(0, maxHealth - (unit.maxHealth ?? maxHealth));
    if (!(amount > MIN_LOSS) || amount > maxHealth * MAX_REGEN_STEP) return;
    unit.regen += amount;
    if (!this.inChampionCombat(id, time)) return;
    unit.combatRegen += amount;
    this.noteWoundable(unit, amount, time);
  }
  // Shield grant events (schema 0x8f7f3f4e): kind 242 is granter-owned and
  // kind 241 is target-owned. Track granted (self/allies) and received without
  // double-counting the paired events.
  shieldGrant({ kind, sourceId, targetId, amount }) {
    if (!sourceId || !targetId || !Number.isFinite(amount) || !(amount > 0)) return;
    if (kind === 242) {
      let granter = this.shielders.get(sourceId);
      if (!granter) {
        if (this.shielders.size >= MAX_UNITS) return;
        this.shielders.set(sourceId, granter = { self: 0, others: 0 });
      }
      if (sourceId === targetId) granter.self += amount;
      else granter.others += amount;
      this.shieldEvents++;
    } else if (kind === 241) {
      const target = this.unit(targetId);
      if (target) { target.shieldReceived += amount; this.shieldEvents++; }
    }
  }
  // Combat markers precede the replication tick that reflects their hits.
  // Champion combat markers also mark the 5s window used to separate in-combat
  // healing from jungle-camp, fountain, and out-of-combat sustain.
  marker(id, { champion = false, time = null } = {}) {
    if (!id) return;
    if (Number.isFinite(time)) this.lastTime = time;
    this.flushTick();
    const unit = this.unit(id);
    if (!unit) return;
    unit.marker = true;
    if (champion && Number.isFinite(time)) {
      unit.lastChampMarker = time;
      this.combatMarkers++;
    }
  }
  // Opens or continues a replication tick so multi-packet ticks share markers.
  replication(tickTime = null, packetTime = null) {
    if (Number.isFinite(packetTime)) this.lastTime = packetTime;
    if (this.openTick && tickTime !== null && this.openTick.time === tickTime) return;
    this.flushTick();
    this.openTick = { time: tickTime, at: Number.isFinite(packetTime) ? packetTime : this.lastTime, vitals: new Map() };
  }
  // Buffers a champion's Bank 5 vital update into the open tick (or applies
  // immediately when called outside replication ticks).
  vital(record) {
    if (!record?.id) return;
    if (!this.openTick) { this.applyVital(record, this.lastTime); return; }
    const existing = this.openTick.vitals.get(record.id);
    this.openTick.vitals.set(record.id, existing ? { ...existing, ...record } : { ...record });
  }
  flushTick() {
    const tick = this.openTick;
    if (!tick) return;
    this.openTick = null;
    for (const record of tick.vitals.values()) this.applyVital(record, tick.at);
    for (const unit of this.units.values()) unit.marker = false;
  }
  applyVital(record, packetTime = null) {
    const unit = this.unit(record.id);
    if (!unit) return;
    let hpLost = false;
    const maxHealth = record.maxHealth > 0 ? record.maxHealth : unit.maxHealth;
    if (Number.isFinite(record.health) && record.health >= 0) {
      if (unit.health !== null) {
        const lost = unit.health - record.health + unit.pending;
        if (lost > MIN_LOSS) {
          unit.lost += lost;
          if (this.inChampionCombat(record.id, packetTime)) unit.combatLost += lost;
          if (lost > MIN_SHIELD_DROP) hpLost = true;
        } else this.noteRegeneration(unit, record.id, -lost, maxHealth, packetTime);
      }
      unit.health = record.health;
      unit.healthAt = packetTime;
      unit.pending = 0;
    }
    unit.maxHealth = maxHealth;
    this.applyShields(unit, record, hpLost);
  }
  // Counts what hits took from a champion's shields. A hit that breaks a shield
  // also costs health, so a shield that ends without that has run out.
  applyShields(unit, record, hpLost) {
    for (let index = 0; index < SHIELD_KEYS.length; index++) {
      const now = record[SHIELD_KEYS[index]];
      if (!Number.isFinite(now) || now < 0) continue;
      const before = unit.shields[index];
      const ended = now <= MIN_SHIELD_DROP;
      if (before > now + MIN_SHIELD_DROP) {
        const drop = before - now;
        if (unit.marker || hpLost) {
          // Discount smooth natural decay on decaying shields when the shield
          // didn't break into HP loss.
          const absorbed = hpLost ? drop : ended ? 0 : Math.max(0, drop - unit.decay[index]);
          if (absorbed > MIN_LOSS) {
            unit.shieldAbsorbed += absorbed;
            this.shieldEvents++;
          }
          if (ended) unit.decay[index] = 0;
        } else {
          unit.decay[index] = ended ? 0 : drop;
        }
      } else if (now > before + MIN_SHIELD_DROP || ended) {
        unit.decay[index] = 0;
      }
      unit.shields[index] = now;
    }
  }
  // Call for each champion health record, in stream order with the heals.
  health({ id, health }) {
    if (!Number.isFinite(health) || health < 0) return;
    this.flushTick();
    this.applyVital({ id, health });
  }
  // Healing done and received, and health lost, for one unit.
  // Includes champion-combat subtotals once champion combat markers are observed.
  totals(id) {
    this.flushTick();
    const healer = this.healers.get(id);
    const unit = this.units.get(id);
    const self = healer?.self || 0;
    const others = healer?.others || 0;
    const result = { total: self + others, self, allies: others, received: unit?.received || 0, taken: unit?.lost || 0 };
    if (this.combatMarkers > 0) {
      const combatSelf = healer?.combatSelf || 0;
      const combatAllies = healer?.combatOthers || 0;
      result.combatTotal = combatSelf + combatAllies;
      result.combatAllies = combatAllies;
      result.combatReceived = unit?.combatReceived || 0;
      result.combatTaken = unit?.combatLost || 0;
      if (unit?.combatRegen > 0) result.combatRegen = unit.combatRegen;
    }
    if (unit?.regen > 0) result.regen = unit.regen;
    if (unit && WOUND_LINES.some((line) => unit.could[line] > 0)) result.could = { ...unit.could };
    // Healing since your team's first Wounds item that nobody had wounded yet.
    if (this.woundsActive && result.could) {
      const since = Object.fromEntries(WOUND_LINES.map((line) => [line, unit.could[line] - (unit.couldBefore?.[line] || 0)]));
      if (WOUND_LINES.some((line) => since[line] > 0)) result.couldSince = since;
    }
    if (this.woundsTracked) {
      result.woundEligible = unit?.woundEligible || 0;
      result.woundApplied = unit?.woundApplied || 0;
    }
    return result;
  }
  // Shield damage absorbed and shield amounts granted/received for one unit.
  shieldTotals(id) {
    this.flushTick();
    const granter = this.shielders.get(id);
    const unit = this.units.get(id);
    const grantedSelf = granter?.self || 0;
    const grantedAllies = granter?.others || 0;
    return {
      absorbed: unit?.shieldAbsorbed || 0,
      grantedSelf,
      grantedAllies,
      granted: grantedSelf + grantedAllies,
      received: unit?.shieldReceived || 0
    };
  }
}

// League's item data names the Wounds effect in each item's description.
export function antiHealItemIds(items) {
  if (!Array.isArray(items)) return null;
  const ids = items.filter((item) => Number.isSafeInteger(item?.id) && typeof item.description === 'string' &&
    /\bwounds\b/i.test(item.description)).map((item) => item.id);
  return ids.length ? ids : null;
}

export function isAntiHealItem(id, ids) {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (ids) return ids.has(id);
  return DEFAULT_ANTI_HEAL_ITEMS.includes(id >= 100000 ? id % 10000 : id);
}

// Serpent's Fang (Shield Reaver) reduces enemy shields in League's item data.
export function antiShieldItemIds(items) {
  if (!Array.isArray(items)) return null;
  const ids = items.filter((item) => Number.isSafeInteger(item?.id) && typeof item.description === 'string' &&
    /shield reaver|reduces?\s+(?:any\s+|all\s+|enemy\s+)?shields?/i.test(item.description.replace(/<[^>]+>/g, ''))).map((item) => item.id);
  return ids.length ? ids : null;
}

export function isAntiShieldItem(id, ids) {
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (ids) return ids.has(id);
  return DEFAULT_ANTI_SHIELD_ITEMS.includes(id >= 100000 ? id % 10000 : id);
}

// Healing a champion received from itself and from teammates. Wounds has to
// land on the champion being healed, so this is the figure anti-heal cuts.
// Games saved before received healing was tracked fall back to self-healing.
export function healingReceived(player) {
  if (Number.isFinite(player?.received)) return player.received;
  return Number.isFinite(player?.self) ? player.self : player?.total || 0;
}

// The share of the damage a champion took that was healed back on it.
export function healedBack(player) {
  return player.taken >= ANTI_HEAL_MIN_TAKEN ? healingReceived(player) / player.taken : null;
}

function combatHealingReceived(player) {
  if (Number.isFinite(player?.combatReceived)) return player.combatReceived + (player.combatRegen || 0);
  return player?.combatTotal || 0;
}

// The share of champion-combat damage a champion healed back during champion
// combat (excludes jungle camps, fountain recalls, and out-of-combat sustain).
export function combatHealedBack(player) {
  if (!Number.isFinite(player?.combatTaken)) return null;
  return player.combatTaken >= ANTI_HEAL_MIN_TAKEN ? combatHealingReceived(player) / player.combatTaken : null;
}

// The share of incoming damage (HP damage taken + shield absorbed) that shields
// blocked for one champion.
export function shieldedShare(player, minIncoming = ANTI_SHIELD_RULES.classic.unitMinIncoming) {
  const absorbed = player?.shieldAbsorbed || 0;
  const incoming = (player?.taken || 0) + absorbed;
  return incoming >= minIncoming ? absorbed / incoming : null;
}

// Healing Wounds would have stopped, by the kind of item that would have done it.
export function stoppable(players, key) {
  return Object.fromEntries(WOUND_LINES.map((line) =>
    [line, players.reduce((sum, player) => sum + (player[key]?.[line] || 0), 0) * WOUND_HEAL_REDUCTION]));
}

// How much of the healers' fight healing a Thornmail on you reaches: heals after
// their basic attacks on you, plus what your own Thornmail already cut, at full
// size. Healing a teammate's item wounds is left out. Null until there is
// enough to judge.
function thornsReach(healers, ownThorns) {
  let fight = 0;
  let reached = 0;
  for (const player of healers) {
    const applied = player.woundApplied || 0;
    const full = ownThorns ? applied / (1 - WOUND_HEAL_REDUCTION) : 0;
    fight += combatHealingReceived(player) - applied + full;
    reached += (player.could?.thorns || 0) + full;
  }
  return fight >= WOUND_MIN_SAMPLE ? reached / fight : null;
}

// Enemies that are healed back a large part of their damage during champion
// combat (or backline enchanters who heal teammates for a large share of team
// combat damage taken), and the players on your team who already apply Wounds.
// Falls back to total healing / total taken when combat-window totals are absent.
// Once your team owns Wounds, `wounds` says how much of the enemy's fight
// healing it actually covered.
// `flagged` holds the names flagged last time. `thornsMissed` (null before the
// first verdict) and `thornsOpen` say how Thornmail was judged then, so the
// answer does not flip at the line.
// `own` is your champion damage, which turns the healing your hits could have
// cut into a share you can judge.
export function antiHealAdvice(players, holders = [], { flagged = null, ownDamage = null, thornsMissed = null, thornsOpen = false } = {}) {
  const enemies = players.filter((player) => player.side === 'enemy');
  const hasCombat = enemies.some((player) => Number.isFinite(player.combatTaken) &&
    (Number.isFinite(player.combatReceived) || Number.isFinite(player.combatTotal)));
  const enemyTeamTaken = enemies.reduce((sum, player) => sum + (hasCombat ? (player.combatTaken || 0) : (player.taken || 0)), 0);
  const minShare = hasCombat ? ANTI_HEAL_MIN_COMBAT_SHARE : ANTI_HEAL_MIN_SHARE;
  const healers = enemies.map((player) => {
    const keep = flagged?.has(player.name) ? ANTI_HEAL_KEEP : 1;
    const healAmount = hasCombat ? combatHealingReceived(player) : healingReceived(player);
    const share = hasCombat ? combatHealedBack(player) : healedBack(player);
    if (healAmount >= ANTI_HEAL_MIN_HEALING && share >= minShare * keep) {
      return { name: player.name, total: healAmount, share };
    }
    const allies = hasCombat ? (player.combatAllies || 0) : (player.allies || 0);
    if (allies >= ANTI_HEAL_MIN_HEALING && enemyTeamTaken >= ANTI_HEAL_ALLY_TEAM_MIN_TAKEN &&
        allies / enemyTeamTaken >= ANTI_HEAL_ALLY_TEAM_SHARE * keep) {
      return { name: player.name, total: allies, share: allies / enemyTeamTaken, teamHealer: true };
    }
    return null;
  }).filter(Boolean).sort((a, b) => b.total - a.total);
  const owners = holders.filter((holder) => holder.side === 'ally')
    .map(({ name, item, you, reflect }) => ({ name, item, you: !!you, ...(reflect && { reflect: true }) }));
  // Thornmail only wounds champions who basic-attack its owner. Yours is judged
  // by how much of the healing it reaches, a teammate's by how the healers fight
  // you. A healer who has barely hit you counts as an attacker.
  const flaggedHealed = enemies.filter((player) => healers.some((healer) => !healer.teamHealer && healer.name === player.name));
  const healed = flaggedHealed.length ? flaggedHealed : enemies;
  const healing = (list) => list.reduce((sum, player) => sum + (hasCombat ? combatHealingReceived(player) : healingReceived(player)), 0);
  const reflectOnly = owners.length > 0 && owners.every((owner) => owner.reflect);
  const mine = owners.some((owner) => owner.you);
  const reach = thornsReach(healed, reflectOnly && mine);
  const missed = reach !== null && reach < (thornsMissed === null ? THORNS_REACH : thornsMissed ? THORNS_CLEAR_REACH : THORNS_WEAK_REACH);
  const teammateReaches = owners.some((owner) => !owner.you) &&
    healing(healed.filter((player) => (player.attackShare ?? 1) > THORNS_MIN_ATTACK_SHARE)) >= healing(healed) * (thornsOpen ? 0.6 : 0.4);
  const thornsOnly = healers.length > 0 && reflectOnly && (!mine || missed) && !teammateReaches;
  const advice = { healers, owners, recommended: healers.length > 0 && (!owners.length || thornsOnly), combat: hasCombat,
    // With only your own Thornmail on the team, a damage dealer has to add the rest.
    ...(thornsOnly && { thornsOnly, ...(owners.length === 1 && mine && { ownReflectOnly: true }) }) };
  // Next to an item of yours that wounds on hit, Thornmail makes no difference.
  if (healers.length > 0 && reach !== null && (!mine || reflectOnly)) advice.thorns = { reach, missed };
  // Wounds items on the enemy team cut your own healing.
  const enemyOwners = holders.filter((holder) => holder.side === 'enemy')
    .map(({ name, item, reflect }) => ({ name, item, ...(reflect && { reflect: true }) }));
  if (enemyOwners.length) advice.enemyOwners = enemyOwners;
  // Healing your own hits could have cut so far, by the kind of item that would have done it.
  if (ownDamage > 0 && enemies.some((player) => player.could)) {
    advice.own = { stop: stoppable(enemies, 'could'), damage: ownDamage };
  }
  // Coverage only counts the flagged healers: incidental healing on the rest of
  // the enemy team is not what anti-heal was bought for.
  const healerNames = new Set(healers.map((healer) => healer.name));
  const tracked = enemies.filter((player) => healerNames.has(player.name));
  const eligible = tracked.reduce((sum, player) => sum + (player.woundEligible || 0), 0);
  if (owners.length && eligible >= WOUND_MIN_SAMPLE) {
    const applied = tracked.reduce((sum, player) => sum + (player.woundApplied || 0), 0);
    const unwounded = Math.max(0, eligible - applied);
    // Wounded heals arrive already cut, so compare them at their full size.
    const appliedFull = applied / (1 - WOUND_HEAL_REDUCTION);
    const coverage = appliedFull + unwounded > 0 ? appliedFull / (appliedFull + unwounded) : 0;
    advice.wounds = {
      coverage,
      unwounded,
      // Heals under Wounds arrive at 60% of their size.
      stopped: appliedFull - applied,
      low: coverage < WOUND_LOW_COVERAGE && eligible >= WOUND_LOW_MIN_SAMPLE,
      // A teammate's Thornmail is credited for every hit on them, abilities
      // included, so the figure is a ceiling.
      upperBound: holders.some((holder) => holder.side === 'ally' && holder.reflect && !holder.you),
      top: tracked.map((player) => ({ name: player.name, unwounded: Math.max(0, (player.woundEligible || 0) - (player.woundApplied || 0)) }))
        .filter((entry) => entry.unwounded >= 200).sort((a, b) => b.unwounded - a.unwounded).slice(0, 2)
    };
  }
  return advice;
}

// Whether one Wounds item is worth its gold on your own hits. `wasRare` keeps
// the answer steady while the share sits near the line.
export function judgeOwnWounds({ stop, damage }, line, wasRare = false) {
  const stopped = stop?.[line] || 0;
  const share = damage > 0 ? stopped / damage : 0;
  return { line, stopped, share,
    worthIt: stopped >= OWN_WOUNDS_MIN_HEALING && share >= OWN_WOUNDS_MIN_SHARE,
    rare: damage >= OWN_WOUNDS_MIN_DAMAGE && share < (wasRare ? OWN_WOUNDS_MIN_SHARE : OWN_WOUNDS_LOW_SHARE) };
}

// What your own Wounds item would add next to a teammate's. `shown` keeps the
// note steady while the share sits near the line.
export function judgeSecondWounds({ stop, damage }, line, shown = false) {
  const stopped = stop?.[line] || 0;
  if (!(damage >= OWN_WOUNDS_MIN_DAMAGE) || stopped < OWN_WOUNDS_MIN_HEALING) return null;
  const share = stopped / damage;
  return share >= SECOND_WOUNDS_MIN_SHARE * (shown ? ANTI_HEAL_KEEP : 1) ? { line, stopped, share } : null;
}

// Thornmail only fits a tank it reaches the healers through. Otherwise a damage
// dealer should buy the Wounds item, and the page can say why.
export function fitThorns(pick, missed) {
  if (pick?.line !== 'thorns') return pick ?? null;
  const { reason, ...rest } = pick;
  return missed ? { ...rest, fit: 'poor', reason: 'rarely-attacked' } : { ...rest, fit: 'good' };
}

// Anti-shield (Serpent's Fang) advice using mode-aware team and single-carry
// thresholds on absorbed shield damage and shield share of incoming damage.
// Ranged champions (35% shield cut vs 50% melee) and crit carries need a higher
// shield share before Serpent's Fang beats core damage items, so mid-level
// shielding recommends it for a melee AD ally first. `last` is the previous
// answer, so the line does not blink while a share sits near a threshold.
export function antiShieldAdvice(
  players,
  holders = [],
  { aram = false, localPhysicalShare = null, localMelee = null, localCritBuilder = false, localKind = null, last = null } = {}
) {
  const rules = aram ? ANTI_SHIELD_RULES.aram : ANTI_SHIELD_RULES.classic;
  const enemies = players.filter((player) => player.side === 'enemy');
  const teamAbsorbed = enemies.reduce((sum, player) => sum + (player.shieldAbsorbed || 0), 0);
  const teamTaken = enemies.reduce((sum, player) => sum + (player.taken || 0), 0);
  const teamIncoming = teamTaken + teamAbsorbed;
  const teamShare = teamIncoming > 0 ? teamAbsorbed / teamIncoming : 0;
  // Once shown, the advice stays until the share is clearly below the line.
  const line = (value, shown) => value * (shown ? ANTI_HEAL_KEEP : 1);
  const teamTriggered = teamAbsorbed >= rules.teamMinAbsorbed &&
    teamIncoming >= rules.teamMinIncoming &&
    teamShare >= line(rules.teamMinShare, last?.teamTriggered);

  const flagged = enemies.filter((player) => {
    const absorbed = player.shieldAbsorbed || 0;
    const share = shieldedShare(player, rules.unitMinIncoming);
    if (share === null) return false;
    const teamContrib = teamIncoming > 0 ? absorbed / teamIncoming : 1;
    const shown = !!last?.flaggedNames?.includes(player.name);
    return absorbed >= rules.unitMinAbsorbed && share >= line(rules.unitMinShare, shown) && teamContrib >= line(rules.unitMinTeamShare, shown);
  }).sort((a, b) => (b.shieldAbsorbed || 0) - (a.shieldAbsorbed || 0));

  const topContributors = (flagged.length ? flagged : enemies.filter((player) => (player.shieldAbsorbed || 0) >= 1000)
    .sort((a, b) => (b.shieldAbsorbed || 0) - (a.shieldAbsorbed || 0)))
    .slice(0, 3)
    .map((player) => ({
      name: player.name,
      absorbed: player.shieldAbsorbed || 0,
      share: shieldedShare(player, 1) || 0
    }));

  const owners = holders.filter((holder) => holder.side === 'ally')
    .map(({ name, item, you }) => ({ name, item, you: !!you }));
  const triggered = teamTriggered || flagged.length > 0;
  const cutRate = localMelee === true ? 0.5 : 0.35;

  let forTeammate = false;
  let forTeammateReason = null;
  if (['tank', 'mage', 'enchanter'].includes(localKind) || (localPhysicalShare !== null && localPhysicalShare < 0.4)) {
    forTeammate = true;
    forTeammateReason = 'ap';
  } else if (localMelee === false) {
    const wasMine = !!last?.triggered && !last.forTeammate;
    const rangedTeamCutoff = rules.rangedTeamMinShare + (localCritBuilder ? 0.04 : 0);
    const rangedTeamMet = teamAbsorbed >= rules.teamMinAbsorbed &&
      teamIncoming >= rules.teamMinIncoming &&
      teamShare >= line(rangedTeamCutoff, wasMine);
    const rangedUnitMet = flagged.some((player) => (shieldedShare(player, rules.unitMinIncoming) || 0) >= line(rules.rangedUnitMinShare, wasMine));
    if (!rangedTeamMet && !rangedUnitMet) {
      forTeammate = true;
      forTeammateReason = 'melee';
    }
  }

  return {
    aram: !!aram,
    teamAbsorbed,
    teamIncoming,
    teamShare,
    teamTriggered,
    shielders: topContributors,
    flaggedNames: flagged.map((player) => player.name),
    owners,
    triggered,
    recommended: triggered && !owners.length,
    forTeammate,
    forTeammateReason,
    cutRate,
    estimatedCut: teamAbsorbed * cutRate
  };
}

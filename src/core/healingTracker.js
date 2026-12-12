// Healing for every champion, and the health each one lost.
//
// The server sends a heal event for all ten champions, owned by the healer,
// whether or not the champion is in vision. Unit replication carries every
// champion's current health. Health lost in an update, plus the healing
// received since the previous one, is the damage that champion took.
//
// Checked against Match History by replaying four recorded games (ARAM
// Mayhem and Summoner's Rift, 16.22 and 16.23). Recorded from the start,
// the heals credited to each champion were within 3% of its totalHeal and
// health lost within 7% of its totalDamageTaken, for allies and enemies.
const MIN_LOSS = 0.005;
const MAX_UNITS = 4096;

// An enemy is worth anti-heal once it has healed a meaningful amount during
// champion combat (excluding jungle camps, fountain recalls, and passive
// out-of-combat sustain) and heals back a large share of combat damage taken,
// or heals allies for a large share of enemy team combat damage taken.
export const ANTI_HEAL_MIN_HEALING = 2000;
export const ANTI_HEAL_MIN_TAKEN = 1500;
export const ANTI_HEAL_MIN_SHARE = 0.25;
export const ANTI_HEAL_MIN_COMBAT_SHARE = 0.20;
export const ANTI_HEAL_ALLY_TEAM_MIN_TAKEN = 4000;
export const ANTI_HEAL_ALLY_TEAM_SHARE = 0.15;
export const COMBAT_HEAL_WINDOW_MS = 5000;
// Grievous Wounds lasts 3 seconds after the hit that applies it and cuts
// healing by 40%. A fight heal counts as wounded when an ally who owns a Wounds
// item traded damage with the healed enemy inside that window.
export const WOUND_WINDOW_MS = 3250;
export const WOUND_HEAL_REDUCTION = 0.4;
export const WOUND_MIN_SAMPLE = 1000;
export const WOUND_LOW_COVERAGE = 0.5;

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
  }
  // Fight healing is checked against Wounds only while an ally owns a Wounds item.
  trackWounds(active) {
    this.woundsActive = !!active;
    if (active) this.woundsTracked = true;
  }
  // An ally who applies Wounds traded damage with this champion.
  wound(id, time) {
    if (!id || !Number.isFinite(time)) return;
    const unit = this.unit(id);
    if (unit) unit.woundAt = time;
  }
  unit(id) {
    let unit = this.units.get(id);
    if (!unit && this.units.size < MAX_UNITS) {
      this.units.set(id, unit = {
        health: null, pending: 0, received: 0, combatReceived: 0,
        lost: 0, combatLost: 0, lastChampMarker: null,
        shields: [0, 0, 0], decay: [0, 0, 0], marker: false,
        shieldAbsorbed: 0, shieldReceived: 0,
        woundAt: null, woundEligible: 0, woundApplied: 0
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
      if (combat && this.woundsActive) {
        target.woundEligible += amount;
        const since = target.woundAt === null ? null : eventTime - target.woundAt;
        if (since !== null && since >= 0 && since <= WOUND_WINDOW_MS) target.woundApplied += amount;
      }
    }
    this.events++;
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
    if (Number.isFinite(record.health) && record.health >= 0) {
      if (unit.health !== null) {
        const lost = unit.health - record.health + unit.pending;
        if (lost > MIN_LOSS) {
          unit.lost += lost;
          if (this.inChampionCombat(record.id, packetTime)) unit.combatLost += lost;
          if (lost > MIN_SHIELD_DROP) hpLost = true;
        }
      }
      unit.health = record.health;
      unit.pending = 0;
    }
    for (let index = 0; index < SHIELD_KEYS.length; index++) {
      const now = record[SHIELD_KEYS[index]];
      if (!Number.isFinite(now) || now < 0) continue;
      const before = unit.shields[index];
      if (before > now + MIN_SHIELD_DROP) {
        const drop = before - now;
        if (unit.marker || hpLost) {
          // Discount smooth natural decay on decaying shields when the shield
          // didn't break into HP loss.
          const absorbed = !hpLost && now > MIN_SHIELD_DROP && unit.decay[index] > 0
            ? Math.max(0, drop - unit.decay[index]) : drop;
          if (absorbed > MIN_LOSS) {
            unit.shieldAbsorbed += absorbed;
            this.shieldEvents++;
          }
          if (now <= MIN_SHIELD_DROP) unit.decay[index] = 0;
        } else {
          unit.decay[index] = now > MIN_SHIELD_DROP ? drop : 0;
        }
      } else if (now > before + MIN_SHIELD_DROP || now <= MIN_SHIELD_DROP) {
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
    /(?:shield reaver|reduces?[^.<]*shields?|shields?[^.<]*reduced)/i.test(item.description)).map((item) => item.id);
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
  if (Number.isFinite(player?.combatReceived)) return player.combatReceived;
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

// Enemies that are healed back a large part of their damage during champion
// combat (or backline enchanters who heal teammates for a large share of team
// combat damage taken), and the players on your team who already apply Wounds.
// Falls back to total healing / total taken when combat-window totals are absent.
// Once your team owns Wounds, `wounds` says how much of the enemy's fight
// healing it actually covered.
export function antiHealAdvice(players, holders = []) {
  const enemies = players.filter((player) => player.side === 'enemy');
  const hasCombat = enemies.some((player) => Number.isFinite(player.combatTaken) &&
    (Number.isFinite(player.combatReceived) || Number.isFinite(player.combatTotal)));
  const enemyTeamTaken = enemies.reduce((sum, player) => sum + (hasCombat ? (player.combatTaken || 0) : (player.taken || 0)), 0);
  const minShare = hasCombat ? ANTI_HEAL_MIN_COMBAT_SHARE : ANTI_HEAL_MIN_SHARE;
  const healers = enemies.map((player) => {
    const healAmount = hasCombat ? combatHealingReceived(player) : healingReceived(player);
    const share = hasCombat ? combatHealedBack(player) : healedBack(player);
    if (healAmount >= ANTI_HEAL_MIN_HEALING && share >= minShare) {
      return { name: player.name, total: healAmount, share };
    }
    const allies = hasCombat ? (player.combatAllies || 0) : (player.allies || 0);
    if (allies >= ANTI_HEAL_MIN_HEALING && enemyTeamTaken >= ANTI_HEAL_ALLY_TEAM_MIN_TAKEN &&
        allies / enemyTeamTaken >= ANTI_HEAL_ALLY_TEAM_SHARE) {
      return { name: player.name, total: allies, share: allies / enemyTeamTaken, teamHealer: true };
    }
    return null;
  }).filter(Boolean).sort((a, b) => b.total - a.total);
  const owners = holders.filter((holder) => holder.side === 'ally')
    .map(({ name, item, you }) => ({ name, item, you: !!you }));
  const advice = { healers, owners, recommended: healers.length > 0 && !owners.length, combat: hasCombat };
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
      low: coverage < WOUND_LOW_COVERAGE,
      // A teammate's Thornmail is credited for every hit on them, abilities
      // included, so the figure is a ceiling.
      upperBound: holders.some((holder) => holder.side === 'ally' && holder.reflect && !holder.you),
      top: tracked.map((player) => ({ name: player.name, unwounded: Math.max(0, (player.woundEligible || 0) - (player.woundApplied || 0)) }))
        .filter((entry) => entry.unwounded >= 200).sort((a, b) => b.unwounded - a.unwounded).slice(0, 2)
    };
  }
  return advice;
}

// Anti-shield (Serpent's Fang) advice using mode-aware team and single-carry
// thresholds on absorbed shield damage and shield share of incoming damage.
// Ranged champions (35% shield cut vs 50% melee) and crit carries need a higher
// shield share before Serpent's Fang beats core damage items, so mid-level
// shielding recommends it for a melee AD ally first.
export function antiShieldAdvice(
  players,
  holders = [],
  { aram = false, localPhysicalShare = null, localMelee = null, localCritBuilder = false } = {}
) {
  const rules = aram ? ANTI_SHIELD_RULES.aram : ANTI_SHIELD_RULES.classic;
  const enemies = players.filter((player) => player.side === 'enemy');
  const teamAbsorbed = enemies.reduce((sum, player) => sum + (player.shieldAbsorbed || 0), 0);
  const teamTaken = enemies.reduce((sum, player) => sum + (player.taken || 0), 0);
  const teamIncoming = teamTaken + teamAbsorbed;
  const teamShare = teamIncoming > 0 ? teamAbsorbed / teamIncoming : 0;
  const teamTriggered = teamAbsorbed >= rules.teamMinAbsorbed &&
    teamIncoming >= rules.teamMinIncoming &&
    teamShare >= rules.teamMinShare;

  const flagged = enemies.filter((player) => {
    const absorbed = player.shieldAbsorbed || 0;
    const share = shieldedShare(player, rules.unitMinIncoming);
    if (share === null) return false;
    const teamContrib = teamIncoming > 0 ? absorbed / teamIncoming : 1;
    return absorbed >= rules.unitMinAbsorbed && share >= rules.unitMinShare && teamContrib >= rules.unitMinTeamShare;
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
  if (localPhysicalShare !== null && localPhysicalShare < 0.4) {
    forTeammate = true;
    forTeammateReason = 'ap';
  } else if (localMelee === false) {
    const rangedTeamCutoff = rules.rangedTeamMinShare + (localCritBuilder ? 0.04 : 0);
    const rangedTeamMet = teamAbsorbed >= rules.teamMinAbsorbed &&
      teamIncoming >= rules.teamMinIncoming &&
      teamShare >= rangedTeamCutoff;
    const rangedUnitMet = flagged.some((player) => (shieldedShare(player, rules.unitMinIncoming) || 0) >= rules.rangedUnitMinShare);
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

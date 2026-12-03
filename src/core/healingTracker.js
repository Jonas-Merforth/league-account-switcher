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

// An enemy is worth anti-heal once it has healed a meaningful amount and
// heals back a large part of the damage it takes.
export const ANTI_HEAL_MIN_HEALING = 2000;
export const ANTI_HEAL_MIN_TAKEN = 1500;
export const ANTI_HEAL_MIN_SHARE = 0.25;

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
    unitMinAbsorbed: 2500,
    unitMinIncoming: 2000,
    unitMinShare: 0.25,
    unitMinTeamShare: 0.06
  }),
  aram: Object.freeze({
    teamMinAbsorbed: 8000,
    teamMinIncoming: 20000,
    teamMinShare: 0.15,
    unitMinAbsorbed: 5000,
    unitMinIncoming: 2000,
    unitMinShare: 0.28,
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
    this.openTick = null;
  }
  unit(id) {
    let unit = this.units.get(id);
    if (!unit && this.units.size < MAX_UNITS) {
      this.units.set(id, unit = {
        health: null, pending: 0, received: 0, lost: 0,
        shields: [0, 0, 0], decay: [0, 0, 0], marker: false,
        shieldAbsorbed: 0, shieldReceived: 0
      });
    }
    return unit;
  }
  heal({ sourceId, targetId, amount }) {
    if (!sourceId || !targetId || !Number.isFinite(amount) || !(amount > 0)) return;
    this.flushTick();
    let healer = this.healers.get(sourceId);
    if (!healer) {
      if (this.healers.size >= MAX_UNITS) return;
      this.healers.set(sourceId, healer = { self: 0, others: 0 });
    }
    if (sourceId === targetId) healer.self += amount;
    else healer.others += amount;
    const target = this.unit(targetId);
    if (target) { target.received += amount; target.pending += amount; }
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
  marker(id) {
    if (!id) return;
    this.flushTick();
    const unit = this.unit(id);
    if (unit) unit.marker = true;
  }
  // Opens or continues a replication tick so multi-packet ticks share markers.
  replication(tickTime = null) {
    if (this.openTick && tickTime !== null && this.openTick.time === tickTime) return;
    this.flushTick();
    this.openTick = { time: tickTime, vitals: new Map() };
  }
  // Buffers a champion's Bank 5 vital update into the open tick (or applies
  // immediately when called outside replication ticks).
  vital(record) {
    if (!record?.id) return;
    if (!this.openTick) { this.applyVital(record); return; }
    const existing = this.openTick.vitals.get(record.id);
    this.openTick.vitals.set(record.id, existing ? { ...existing, ...record } : { ...record });
  }
  flushTick() {
    const tick = this.openTick;
    if (!tick) return;
    this.openTick = null;
    for (const record of tick.vitals.values()) this.applyVital(record);
    for (const unit of this.units.values()) unit.marker = false;
  }
  applyVital(record) {
    const unit = this.unit(record.id);
    if (!unit) return;
    let hpLost = false;
    if (Number.isFinite(record.health) && record.health >= 0) {
      if (unit.health !== null) {
        const lost = unit.health - record.health + unit.pending;
        if (lost > MIN_LOSS) {
          unit.lost += lost;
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
  totals(id) {
    this.flushTick();
    const healer = this.healers.get(id);
    const unit = this.units.get(id);
    const self = healer?.self || 0;
    const others = healer?.others || 0;
    return { total: self + others, self, allies: others, received: unit?.received || 0, taken: unit?.lost || 0 };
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

// The share of the damage a champion took that it healed back.
export function healedBack(player) {
  return player.taken >= ANTI_HEAL_MIN_TAKEN ? player.total / player.taken : null;
}

// The share of incoming damage (HP damage taken + shield absorbed) that shields
// blocked for one champion.
export function shieldedShare(player, minIncoming = ANTI_SHIELD_RULES.classic.unitMinIncoming) {
  const absorbed = player?.shieldAbsorbed || 0;
  const incoming = (player?.taken || 0) + absorbed;
  return incoming >= minIncoming ? absorbed / incoming : null;
}

// Enemies that heal back a large part of their damage, and the players on
// your team who already apply Wounds.
export function antiHealAdvice(players, holders = []) {
  const healers = players.filter((player) => {
    const share = healedBack(player);
    return player.side === 'enemy' && player.total >= ANTI_HEAL_MIN_HEALING && share >= ANTI_HEAL_MIN_SHARE;
  }).sort((a, b) => b.total - a.total).map((player) => ({ name: player.name, total: player.total, share: healedBack(player) }));
  const owners = holders.filter((holder) => holder.side === 'ally')
    .map(({ name, item, you }) => ({ name, item, you: !!you }));
  return { healers, owners, recommended: healers.length > 0 && !owners.length };
}

// Anti-shield (Serpent's Fang) advice using mode-aware team and single-carry
// thresholds on absorbed shield damage and shield share of incoming damage.
export function antiShieldAdvice(players, holders = [], { aram = false, localPhysicalShare = null, localMelee = null } = {}) {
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
    forTeammate: localPhysicalShare !== null && localPhysicalShare < 0.4,
    cutRate,
    estimatedCut: teamAbsorbed * cutRate
  };
}

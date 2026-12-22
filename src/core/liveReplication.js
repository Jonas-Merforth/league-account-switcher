import { PacketReader } from './livePacketReader.js';

// Unit replication, after the build-specific envelope has been decoded.
// Each record is a bank mask and the unit's object ID. Every bank in the
// mask follows as a field mask and a length-prefixed payload:
// - Bank 0: field 0 is unspent gold and field 1 total gold earned. League only
//   sends it for the local champion.
// - Bank 2: fields 0–2 are varints; fields 3..31 are compressed floats, with
//   field 3 holding total armor and field 29 total magic resist.
// - Bank 3: compressed floats, with field 3 bonus armor and field 4 bonus MR.
// - Bank 5: fields 0–5 are compressed floats (current health, max health,
//   unused, all-shield, physical shield, magic shield).
// Checked across 111 recordings (688k Bank 2 and 3.6M Bank 5 records) with zero
// framing mismatches. Note: TeamLiveEstimate still leaves shields out because
// League's own damage figures omit what shields absorb.
const STATS_BANK = 2;
const BONUS_STATS_BANK = 3;
const HEALTH_BANK = 5;
const GOLD_BANK = 0;
const MAX_GOLD = 500_000;
const MAX_HEALTH = 1_000_000;
const MIN_RESIST = -200;
const MAX_RESIST = 10_000;
const BANK2_VARINTS = new Set([0, 1, 2]);
const BANK2_RESIST_MASK = (1 << 3) | (1 << 29);
const BANK3_BONUS_MASK = (1 << 3) | (1 << 4);
const BANK0_GOLD_MASK = 1 << 1;
const BANK5_VITAL_MASK = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 4) | (1 << 5);

// A float whose first byte would read as a marker is escaped with 0xfe.
// A lone 0xff stands for zero.
function leadingFloat(payload) {
  if (!payload.length) return null;
  if (payload[0] === 0xff) return 0;
  const offset = payload[0] === 0xfe ? 1 : 0;
  return payload.length >= offset + 4 ? payload.readFloatLE(offset) : null;
}

function readBankFields(payload, fieldMask, varints, maxField) {
  const values = {};
  let offset = 0;
  for (let field = 0; field <= maxField; field++) {
    if (!(fieldMask & (1 << field))) continue;
    if (offset >= payload.length) return null;
    if (varints?.has(field)) {
      let shift = 0;
      let val = 0;
      let ended = false;
      while (offset < payload.length && shift <= 28) {
        const current = payload[offset++];
        val |= (current & 0x7f) << shift;
        if (!(current & 0x80)) { ended = true; break; }
        shift += 7;
      }
      if (!ended) return null;
      values[field] = val >>> 0;
    } else {
      const marker = payload[offset];
      if (marker === 0xff) {
        values[field] = 0;
        offset += 1;
      } else if (marker === 0xfe) {
        if (offset + 5 > payload.length) return null;
        values[field] = payload.readFloatLE(offset + 1);
        offset += 5;
      } else {
        if (offset + 4 > payload.length) return null;
        values[field] = payload.readFloatLE(offset);
        offset += 4;
      }
    }
  }
  return values;
}

const validHealth = (value) => Number.isFinite(value) && value >= 0 && value < MAX_HEALTH;
const validGold = (value) => Number.isFinite(value) && value >= 0 && value < MAX_GOLD;
const validResist = (value) => Number.isFinite(value) && value >= MIN_RESIST && value <= MAX_RESIST;

// Offensive stats League sends for every champion, by bank and field. Compared
// with the shop values of owned items in recorded games.
const SHEET_FIELDS = {
  [STATS_BANK]: { 3: 'armor', 5: 'attackSpeed', 7: 'baseAd', 8: 'crit', 12: 'ap', 13: 'magicPenFlat', 15: 'bonusAd', 19: 'armorPenMult', 23: 'magicPenMult', 29: 'mr' },
  [BONUS_STATS_BANK]: { 0: 'haste', 3: 'bonusArmor', 4: 'bonusMr', 22: 'lethality' }
};
const sheetMask = (bank) => Object.keys(SHEET_FIELDS[bank]).reduce((mask, field) => mask | (1 << Number(field)), 0);
const SHEET_MASKS = { [STATS_BANK]: sheetMask(STATS_BANK), [BONUS_STATS_BANK]: sheetMask(BONUS_STATS_BANK) };
const validStat = (value) => Number.isFinite(value) && value >= -100 && value < 100_000;

// With `sheets`, every update also carries the offensive stats it holds.
export function readChampionReplication(vector, isChampion, { sheets = false } = {}) {
  const records = new PacketReader(vector);
  const updates = [];
  while (records.offset < vector.length) {
    const banks = records.next();
    const id = records.vector(4).readUInt32LE();
    const champion = isChampion(id);
    let entry = null;
    const ensure = () => (entry ??= { id });
    for (let bank = 0; bank < 8; bank++) {
      if (!(banks & (1 << bank))) continue;
      const fields = records.vector(4).readUInt32LE();
      const payload = records.vector(records.next());
      if (!champion) continue;
      if (sheets && (fields & (SHEET_MASKS[bank] ?? 0))) {
        const names = SHEET_FIELDS[bank];
        const vals = readBankFields(payload, fields, bank === STATS_BANK ? BANK2_VARINTS : null, bank === STATS_BANK ? 29 : 22);
        if (vals) for (const [field, name] of Object.entries(names)) if (validStat(vals[field])) (ensure().sheet ??= {})[name] = vals[field];
      }
      if (bank === HEALTH_BANK && (fields & BANK5_VITAL_MASK)) {
        const vals = readBankFields(payload, fields, null, 5);
        if (!vals) continue;
        if (vals[0] !== undefined && validHealth(vals[0])) ensure().health = vals[0];
        if (vals[1] !== undefined && validHealth(vals[1])) ensure().maxHealth = vals[1];
        if (vals[3] !== undefined && validHealth(vals[3])) ensure().shield = vals[3];
        if (vals[4] !== undefined && validHealth(vals[4])) ensure().physShield = vals[4];
        if (vals[5] !== undefined && validHealth(vals[5])) ensure().magicShield = vals[5];
      } else if (bank === GOLD_BANK && (fields & BANK0_GOLD_MASK)) {
        const vals = readBankFields(payload, fields, null, 1);
        if (!vals) continue;
        if (vals[1] !== undefined && validGold(vals[1])) ensure().goldTotal = vals[1];
      } else if (bank === STATS_BANK && (fields & BANK2_RESIST_MASK)) {
        const vals = readBankFields(payload, fields, BANK2_VARINTS, 29);
        if (!vals) continue;
        if (vals[3] !== undefined && validResist(vals[3])) ensure().armor = vals[3];
        if (vals[29] !== undefined && validResist(vals[29])) ensure().mr = vals[29];
      } else if (bank === BONUS_STATS_BANK && (fields & BANK3_BONUS_MASK)) {
        const vals = readBankFields(payload, fields, null, 4);
        if (!vals) continue;
        if (vals[3] !== undefined && validResist(vals[3])) ensure().bonusArmor = vals[3];
        if (vals[4] !== undefined && validResist(vals[4])) ensure().bonusMr = vals[4];
      }
    }
    if (entry) updates.push(entry);
  }
  return updates;
}

export function readHealthUpdates(vector, isChampion) {
  const records = new PacketReader(vector);
  const updates = [];
  while (records.offset < vector.length) {
    const banks = records.next();
    const id = records.vector(4).readUInt32LE();
    for (let bank = 0; bank < 8; bank++) {
      if (!(banks & (1 << bank))) continue;
      const fields = records.vector(4).readUInt32LE();
      const payload = records.vector(records.next());
      if (bank !== HEALTH_BANK || !(fields & 1) || !isChampion(id)) continue;
      const health = leadingFloat(payload);
      if (health !== null && health >= 0 && health < MAX_HEALTH) updates.push({ id, health });
    }
  }
  return updates;
}

// The envelope readers hand back the vector in transmitted order. The
// client fills it from both ends in turn.
export function unfoldReplicationVector(encoded, decodeByte) {
  const size = encoded.length;
  const decoded = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i++) decoded[i % 2 ? size - 1 - (i >>> 1) : i >>> 1] = decodeByte(encoded[i]);
  return decoded;
}

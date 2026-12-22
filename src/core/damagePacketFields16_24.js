import { byte, netIdTable, PacketReader, readDisplayVarint, readOwner, rotateLeft, swapBits } from './livePacketReader.js';
import { decodeCombatBody } from './damageCombatBody.js';
import { heroStatFields } from './heroStats.js';
import { unfoldReplicationVector } from './liveReplication.js';

export { decodeSpellCast } from './damageSpellCast16_24.js';

// Verified against the macOS deserializers for 16.24.8469498. The common
// object ID and decoded stat layouts are shared with 16.22/16.23, while
// packet 1104 writes its combat body forwards and packet 599 unfolds both
// batch lengths and body outside-in.
const combatBodyByte = (value) => rotateLeft(rotateLeft(byte(rotateLeft(value, 6) + 0x94), 5) ^ 0x1a, 3);
const combatKindByte = (value) => netIdTable[swapBits(swapBits(byte(swapBits(value) + 0x0e)) ^ 0x35)];
const combatSchemaByte = (value) => byte(rotateLeft(swapBits(rotateLeft(value, 3)) ^ 255, 5) + 0x6b);
const kinds = [65535, 0, null, null, 1, 2, null, null];
const schemas = [null, 0xffffffff, 0, 2, null, null, null, 1];

export function decodeCombatEvent(data) {
  if (!(data instanceof Uint8Array) || !data.length || data.length >= 0x7000) {
    throw new RangeError('Invalid damage event envelope size');
  }
  const reader = new PacketReader(data);
  const owner = readOwner(reader);
  const flags = reader.next();
  const kind = kinds[flags >>> 4 & 7] ?? reader.varint(combatKindByte, 0xffff);
  const vector = reader.vector(!(flags & 1) ? reader.varint(combatBodyByte, 0x7000) : 0);
  const schema = schemas[flags >>> 1 & 7] ?? reader.varint(combatSchemaByte, 0xffffffff);
  if (reader.offset !== data.length) throw new RangeError('Trailing bytes in damage event envelope');
  return decodeCombatBody(owner, schema, kind, vector, combatBodyByte, {
    reverse: false,
    killSize: 112,
    shieldReceivedKind: 243,
    shieldGrantedKind: 244
  });
}

const heroStatByte = (value) => byte((rotateLeft(rotateLeft(value, 1) ^ 0x31, 1) ^ 0xfa) + 0xcb);

export function decodeHeroStatVector(data) {
  if (!(data instanceof Uint8Array) || data.length !== 1263) return null;
  const reader = new PacketReader(data);
  const flags = reader.next();
  if ((flags & 1) || ![1, 2, 5, 7].includes(flags >>> 1 & 7)) return null;
  const size = reader.varint(heroStatByte, 0x7000);
  if (size !== 1260) return null;
  const encoded = reader.vector(size);
  if (reader.offset !== data.length) throw new RangeError('Trailing bytes in hero stats');
  const vector = Buffer.allocUnsafe(size);
  for (let i = 0; i < size; i++) vector[size - i - 1] = heroStatByte(encoded[i]);
  return vector;
}

export function decodeHeroStatSnapshot(data) {
  return heroStatFields(decodeHeroStatVector(data));
}

const batchLengthByte = (value) => byte(rotateLeft(byte(rotateLeft(byte(rotateLeft(netIdTable[value] ^ 255, 6) + 0x26), 4) + 0x75), 1) + 0x75);
const batchBodyByte = (value) => byte(netIdTable[byte((value ^ 0x90) + 0x95)] + 0x78);

export function decodeDamageBatch(data) {
  const reader = new PacketReader(data);
  readOwner(reader);
  const flags = reader.next();
  const count = !(flags & 1) ? reader.varint(batchLengthByte, 4096) : 0;
  const lengths = new Array(count);
  for (let i = 0; i < count; i++) {
    const position = (i & 1) ? count - 1 - (i >>> 1) : (i >>> 1);
    lengths[position] = reader.varint(batchLengthByte, 0xffff);
  }
  const size = !(flags & 2) ? reader.varint(batchBodyByte, 0x7000) : 0;
  const encodedBody = reader.vector(size);
  if (reader.offset !== data.length || lengths.some((length) => !length) ||
      lengths.reduce((sum, length) => sum + length, 0) !== size) {
    throw new RangeError('Invalid damage batch boundaries');
  }
  const body = unfoldReplicationVector(encodedBody, batchBodyByte);
  let offset = 0;
  return lengths.map((length) => {
    const start = offset;
    offset += length;
    return body.subarray(start, offset);
  });
}

// Type 1268 floating damage row. Source and target IDs sit at +0x14 and +0x1c,
// damage school at +0x18 and amount at +0x2c.
const displayUnusedIdByte = (value) => byte(netIdTable[byte(value + 0xa0)] + 0xd8) ^ 0x1f;
const displaySourceByte = (value) => swapBits(byte((value ^ 0xf3) + 0x89) ^ 0x64);
const displaySchoolByte = (value) => rotateLeft(rotateLeft(netIdTable[byte((netIdTable[value ^ 255] ^ 0x48) + 0x67)], 6) ^ 255, 2);
const displayTargetByte = (value) => byte(0xeb - swapBits(rotateLeft(swapBits(rotateLeft(value, 6)), 2)));
const displayHashByte = (value) => byte((rotateLeft(rotateLeft(value ^ 0x38, 3) ^ 0x73, 3) ^ 0xca) + 0xf4) ^ 0x78;
const displayAmountByte = (value) => byte(rotateLeft(swapBits(byte(rotateLeft(value, 2) + 0x23)) ^ 255, 5) + 0x38);

function decodeWord(value, transform) {
  const raw = Buffer.alloc(4);
  raw.writeUInt32LE(value);
  return raw.map(transform);
}

const sourceDefaults = { 0: decodeWord(0xe1e1e1e1, displaySourceByte).readUInt32LE(),
  3: decodeWord(0x28282828, displaySourceByte).readUInt32LE() };
const schoolDefaults = [0x81, null, null, 0x52, 0x97, null, 0xcf, null]
  .map((value) => value == null ? null : displaySchoolByte(value));
const targetDefaults = { 0: decodeWord(0xecececec, displayTargetByte).readUInt32LE(),
  1: decodeWord(0xebebebeb, displayTargetByte).readUInt32LE() };
const amountDefaults = [0xd4d4d4d4, 0x17d4d4d4, null, 0x28d6d4d4, null, null, null, 0x2ad6d4d4]
  .map((value) => value == null ? null : decodeWord(value, displayAmountByte).readFloatLE());

export function decodeSpectatorDamageDisplay(_owner, payload) {
  const reader = new PacketReader(payload);
  const [first, second, third, fourth] = reader.vector(4);
  if (![6, 7].includes((first >>> 6) + (second & 1) * 4)) {
    readDisplayVarint(reader, displayUnusedIdByte, true, 0);
  }
  const sourceId = sourceDefaults[fourth >>> 1 & 7] ?? readDisplayVarint(reader, displaySourceByte, true);
  const typeCode = schoolDefaults[first >>> 3 & 7] ?? displaySchoolByte(reader.next());
  const targetId = targetDefaults[second >>> 5] ?? readDisplayVarint(reader, displayTargetByte, true);
  if ([1, 3, 4, 7].includes(third >>> 3 & 7)) readDisplayVarint(reader, displayHashByte, false);
  if ([1, 2, 3, 4].includes(third & 7)) reader.vector(4);
  if ([3, 4, 5, 7].includes(first & 7)) reader.next();
  if ([0, 1, 2, 4].includes(second >>> 2 & 7)) reader.next();
  const amount = amountDefaults[(third >>> 6) + (fourth & 1) * 4] ??
    Buffer.from(reader.vector(4)).map(displayAmountByte).readFloatBE();
  if (reader.offset !== payload.length) throw new RangeError('Trailing bytes in damage display');
  if (!Number.isFinite(amount) || amount < 0) throw new RangeError('Invalid damage display amount');
  return { sourceId, targetId, amount, typeCode };
}

const recapObjectIdByte = (value) => netIdTable[rotateLeft(swapBits(netIdTable[rotateLeft(byte(value + 0xdc), 1)]), 1)];
const spawnUnusedWordByte = (value) => byte(rotateLeft(swapBits(rotateLeft(netIdTable[byte(value + 0x5d)], 5)), 2) + 0x1e);
const modelBytes = [
  (value) => rotateLeft(byte(netIdTable[rotateLeft(byte(0x2e - value), 4)] + 0x69), 4),
  (value) => byte(netIdTable[byte(rotateLeft(byte(rotateLeft(value, 1) + 0xe3), 5) + 0xb0)] + 0x86),
  null,
  (value) => netIdTable[swapBits(byte(netIdTable[value] + 0x48) ^ 0xaf)]
];
const displayNameBytes = [
  (value) => byte((rotateLeft(value, 5) ^ 0xc6) + 0x8c),
  (value) => rotateLeft(netIdTable[byte((netIdTable[value] ^ 0x2b) + 0x41)] ^ 255, 2) ^ 0x7f,
  null,
  (value) => byte(0xb0 - swapBits(byte((value ^ 0x6f) + 0x0a)))
];

// Type 110 identifies the spawned hero and model, including Practice Tool
// dummies. Model is first (+0x10), object ID is at +0x40.
export function decodeDamageHeroSpawn(data, { spectator = false } = {}) {
  if (!(data instanceof Uint8Array) || !data.length || data.length >= 0x7000) {
    throw new RangeError('Invalid hero spawn size');
  }
  const reader = new PacketReader(data);
  if (!spectator) readOwner(reader);
  const [first, second, third, fourth, fifth, sixth] = reader.vector(6);
  const modelEncoding = (fifth >>> 7) + (sixth & 1) * 2;
  const transform = modelBytes[modelEncoding];
  const encoded = transform ? reader.vector(reader.varint(transform, 128)) : [];
  const model = Buffer.alloc(encoded.length);
  for (let i = 0; i < encoded.length; i++) {
    const position = modelEncoding === 0 ? encoded.length - 1 - i
      : modelEncoding === 1 ? ((i & 1) ? encoded.length - 1 - (i >>> 1) : (i >>> 1))
      : i;
    model[position] = transform(encoded[i]);
  }
  if ([1, 3, 4, 5].includes(fifth >>> 4 & 7)) reader.next();
  if ([0, 3, 4, 7].includes(second >>> 4 & 7)) reader.vector(4);
  if ([1, 4, 6, 7].includes(fifth >>> 1 & 7)) reader.vector(4);
  if ([1, 2, 3, 6].includes((first >>> 6) + (second & 1) * 4)) reader.next();
  if (third & 0x40) reader.vector(12);
  if ([0, 3, 5, 6].includes(sixth >>> 4 & 7)) reader.next();
  if ([3, 5, 6, 7].includes(fourth >>> 2 & 7)) reader.next();
  const idField = third >>> 3 & 7;
  const idValue = idField === 2 || idField === 7 ? 0 : reader.varint(recapObjectIdByte, 0xffffffff);
  const id = ((idValue & 0xffffff) ? idValue ^ 0x40000000 : idValue) >>> 0;
  if (!(second & 2)) reader.next();
  if (fifth & 1) reader.next();

  const nameEncoding = first >>> 4 & 3;
  const nameDecoder = displayNameBytes[nameEncoding];
  if (nameDecoder) reader.vector(reader.varint(nameDecoder, 0x7000, nameEncoding === 1 ? 0 : 128));
  if ([2, 3, 4, 7].includes(fourth >>> 5)) reader.varint(spawnUnusedWordByte, 0xffffffff);
  if (!(sixth & 8)) reader.vector(12);
  if ([4, 5, 6, 7].includes((third >>> 7) + (fourth & 3) * 2)) reader.next();
  if ([2, 4, 6, 7].includes(third & 7)) reader.vector(4);
  if ([0, 1, 4, 7].includes(first & 7)) reader.next();
  if (reader.offset !== data.length) throw new RangeError('Trailing bytes in hero spawn');
  const name = model.toString('latin1');
  return id && /^[A-Za-z][A-Za-z0-9_]*$/.test(name) ? { id, model: name } : null;
}

const recapDurationByte = (value) => byte(rotateLeft(swapBits(netIdTable[value ^ 0x3d] ^ 7), 4) + 0x3b) ^ 0x23;
const recapEntryCountByte = (value) => netIdTable[rotateLeft(netIdTable[rotateLeft(byte(rotateLeft(value, 5) + 0x48), 7)], 4)];
const recapDetailCountByte = (value) => rotateLeft(netIdTable[netIdTable[byte(rotateLeft(byte(value + 0x52), 5) + 0x5f) ^ 0x4b]], 2);
const recapEntryNameBytes = [
  (value) => byte(netIdTable[swapBits(byte((value ^ 0x40) + 0xa2)) ^ 0xca] + 0x78),
  (value) => swapBits(rotateLeft(byte(rotateLeft(byte((rotateLeft(value, 1) ^ 9) + 0xd9), 3) + 0xa1), 3)) ^ 0x7f,
  null,
  (value) => rotateLeft(netIdTable[rotateLeft(byte(value + 0x59), 1)], 6) ^ 0x4e
];
const recapTrueByte = (value) => byte(swapBits(rotateLeft(swapBits(rotateLeft(swapBits(value), 7) ^ 0xe2), 5)) + 0xa4);
const recapDetailIndexByte = (value) => rotateLeft(byte(value + 0x1d), 1) ^ 0x40;
const recapMagicByte = (value) => swapBits(byte(0x31 - netIdTable[byte(rotateLeft(value, 7) + 0x70)]));
const recapPhysicalByte = (value) => byte(netIdTable[swapBits(byte(swapBits(value) + 0x27)) ^ 255] + 0x4a);
const recapTrueDefaults = [0x57f1f0f0, 0xd1f0f0f0, null, null, null, null, 0xf0f0f0f0, 0x56f1f0f0];
const recapMagicDefaults = [0x8e4a5252, null, 0x68525252, null, 0x52525252, null, null, 0x584a5252];
const recapPhysicalDefaults = [0xb4181818, null, 0xd6bb1818, 0xc1bb1818, 0x18181818, null, null, null];
const recapDurationDefaults = [null, 0x40651313, 0x77131313, null, 0x13131313, null, null, 0xc3651313];

function recapFloat(reader, encodedDefault, transform, littleEndian = false) {
  if (encodedDefault != null) return decodeWord(encodedDefault, transform).readFloatLE();
  const decoded = Buffer.from(reader.vector(4)).map(transform);
  return littleEndian ? decoded.readFloatLE() : decoded.readFloatBE();
}

function readRecapDetail(reader, outgoing) {
  const [first, second, third] = reader.vector(3);
  const trueDamage = recapFloat(reader, recapTrueDefaults[(second >>> 6) + (third & 1) * 4], recapTrueByte);
  if ([0, 1, 4, 7].includes(first >>> 1 & 7)) reader.varint(recapDetailIndexByte, 0xffffffff);
  const magic = recapFloat(reader, recapMagicDefaults[second >>> 3 & 7], recapMagicByte, true);
  const physical = recapFloat(reader, recapPhysicalDefaults[second & 7], recapPhysicalByte);
  if ([0, 1, 3, 6].includes(first >>> 5)) reader.varint(recapDurationByte, 0xffffffff);
  if (!outgoing) return;
  for (const [school, amount] of Object.entries({ physical, magic, true: trueDamage })) {
    if (!Number.isFinite(amount) || amount < 0) {
      outgoing.valid = false;
      continue;
    }
    outgoing.schools[school] += amount;
    outgoing.displayTypes[school] += Math.ceil(amount);
  }
}

// Returns the object ID the entry is about: the attacker, or the player for
// their own damage.
function readRecapEntry(reader, outgoing) {
  const flags = reader.next();
  if (flags & 0x20) {
    const count = reader.varint(recapDetailCountByte, 0x7000);
    for (let i = 0; i < count; i++) readRecapDetail(reader, outgoing);
  }
  const value = [2, 7].includes(flags >>> 2 & 7) ? 0 : reader.varint(recapObjectIdByte, 0xffffffff);
  const nameEncoding = flags & 3;
  const transform = recapEntryNameBytes[nameEncoding];
  if (transform) reader.vector(reader.varint(transform, 0x7000, nameEncoding === 0 ? 128 : 0));
  return ((value & 0xffffff) ? value ^ 0x40000000 : value) >>> 0;
}

const recapDamage = () => ({ schools: { physical: 0, magic: 0, true: 0 }, displayTypes: { physical: 0, magic: 0, true: 0 }, valid: true });

// Type 997 supplies the fight duration (+0x40), the damage of every attacker
// and the final outgoing damage entry (+0x10).
export function decodeDeathRecap(data) {
  if (!(data instanceof Uint8Array) || !data.length || data.length >= 0x7000) {
    throw new RangeError('Invalid death recap size');
  }
  const reader = new PacketReader(data);
  readOwner(reader);
  const [first, second, third] = reader.vector(3);
  const attackers = [];
  const outgoing = recapDamage();
  const { schools } = outgoing;
  if (second & 0x20) readRecapEntry(reader, outgoing);
  const duration = recapFloat(reader, recapDurationDefaults[(second >>> 6) + (third & 1) * 4], recapDurationByte, true);
  if ([2, 3, 4, 5].includes((first >>> 6) + (second & 1) * 4)) reader.vector(4);
  if ([1, 5, 6, 7].includes(first & 7)) reader.vector(4);
  if (!(second & 2)) {
    const count = reader.varint(recapEntryCountByte, 0x7000);
    for (let i = 0; i < count; i++) {
      const entry = recapDamage();
      const id = readRecapEntry(reader, entry);
      if (id && entry.valid) attackers.push({ id, schools: entry.schools });
    }
  }
  if (![2, 7].includes(first >>> 3 & 7)) reader.varint(recapObjectIdByte, 0xffffffff);
  if ([1, 3, 5, 6].includes(second >>> 2 & 7)) reader.vector(4);
  if (reader.offset !== data.length || !Number.isFinite(duration)) throw new RangeError('Invalid death recap fields');
  return { duration: duration >= 0 ? duration : null, schools: outgoing.valid ? schools : null,
    displayTypes: outgoing.valid ? outgoing.displayTypes : null, ...(attackers.length && { attackers }) };
}

// Type 220 marks a champion as having dealt or taken damage at a server time.
// Selector value 2 decodes to plain 0 (champion hit) and 6 to plain 1 (unit).
const combatMarkerTimeByte = (value) => netIdTable[byte((swapBits(byte(rotateLeft(value ^ 0xde, 4) + 0x5f)) ^ 0x0b) + 0xcf)];
const MARKER_CHAMPION = 2;
const MARKER_UNIT = 6;

export function decodeCombatMarker(data) {
  if (!(data instanceof Uint8Array) || data.length < 3 || data.length > 16) return null;
  const reader = new PacketReader(data);
  const owner = readOwner(reader);
  const flags = reader.next();
  const kind = flags & 7;
  if (![0, 1, 2, 4].includes(flags >>> 3 & 7)) return null;
  const time = Buffer.from(reader.vector(4)).map(combatMarkerTimeByte).readFloatBE();
  if (reader.offset !== data.length || !owner || !Number.isFinite(time) || time < 0) return null;
  return { owner, time, kind, champion: kind === MARKER_CHAMPION, unit: kind === MARKER_UNIT };
}

// Type 693 carries replicated unit fields. Counter comes first, then tick time,
// then the outside-in unfolded vector, then the optional trailing byte.
const replicationCounterByte = (value) => rotateLeft(netIdTable[swapBits(byte(swapBits(value) + 0xd8)) ^ 255], 2);
const replicationTimeByte = (value) => rotateLeft(byte(netIdTable[netIdTable[value] ^ 255] + 0x49) ^ 0xee, 4);
const replicationVectorByte = (value) => swapBits(rotateLeft(swapBits(byte(rotateLeft(swapBits(value ^ 255), 5) + 0x0c)), 6) ^ 0x9f);
const replicationTimeDefaults = { 0: -1, 1: 1, 2: 2, 4: 0 };

export function decodeReplication(data) {
  if (!(data instanceof Uint8Array) || data.length < 3 || data.length >= 0x7000) return null;
  const reader = new PacketReader(data);
  readOwner(reader);
  const [first, second] = reader.vector(2);
  if ([2, 3, 4, 7].includes(first & 7)) reader.varint(replicationCounterByte, 0xffffffff);
  const timeSelector = (first >>> 7) + (second & 3) * 2;
  const time = timeSelector in replicationTimeDefaults
    ? replicationTimeDefaults[timeSelector]
    : Buffer.from(reader.vector(4)).map(replicationTimeByte).readFloatLE();
  const encoded = !(first & 0x40) ? reader.vector(reader.varint(replicationVectorByte, 0x7000)) : Buffer.alloc(0);
  if ([0, 4, 6, 7].includes(first >>> 3 & 7)) reader.next();
  if (reader.offset !== data.length) throw new RangeError('Trailing bytes in replication');
  return { time: Number.isFinite(time) ? time : null, vector: unfoldReplicationVector(encoded, replicationVectorByte) };
}

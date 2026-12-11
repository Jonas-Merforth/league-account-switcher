import { PacketReader, byte, netIdTable as table, rotateLeft, swapBits } from '../livePacketReader.js';

// Packet 52, build 16.24.846.9498. Read the canonical name from +0x10 and the
// destroyed flag from +0x29 (first & 2). Entity IDs vary with the match; the
// scoreboard counts destroyed towers by defending side, lane and position.
const nameBytes = [
  (v) => rotateLeft(swapBits(byte(rotateLeft(byte(v + 0xeb), 5) + 0xf7)), 1),
  (v) => table[rotateLeft(byte(table[swapBits(byte(v + 0xda))] + 0xc4) ^ 0x3b, 5) ^ 0xd8],
  (v) => byte(table[swapBits(byte(rotateLeft(v, 7) + 0xdd)) ^ 255] + 0x7c),
  null
];
const typeBytes = [
  null,
  (v) => byte(rotateLeft(byte(swapBits(rotateLeft(v, 4)) + 0x46), 4) + 0x24),
  (v) => swapBits(rotateLeft(swapBits(byte(swapBits(v) + 0xbc)), 2) ^ 0x7f) ^ 255,
  (v) => rotateLeft(rotateLeft(table[byte((table[v ^ 255] ^ 0x48) + 0x67)], 6) ^ 255, 2)
];
const timeByte = (v) => byte(v + 0x9c);
const idByte = (v) => byte((v ^ 0x6d) + 0xe8);
const destroyedTimeByte = (v) => table[table[swapBits(rotateLeft(v, 6))]];
const classByte = (v) => byte(table[byte(0x4b - rotateLeft(v, 2))] + 0xf9) ^ 1;
const extraByte = (v) => byte(0xc8 - table[byte(v + 0xdf)]);

export function decodeTurret(payload) {
  const reader = new PacketReader(payload);
  const [first, second, third] = reader.vector(3);

  const nameSelector = (third >>> 2) & 3;
  const transform = nameBytes[nameSelector];
  if (!transform) throw new Error('Missing turret name.');
  const length = reader.varint(transform, 64);
  const name = Buffer.from(reader.vector(length)).map(transform);
  // All three non-empty 16.24 turret name encodings write bytes in reverse.
  name.reverse();
  // Patch 16.24 appends a trailing entity ID (_<id>) to canonical turret names.
  const match = /^Turret_T(Order|Chaos)_L([012])_P([0-5])_\d+_0(?:_\d+)?$/.exec(name.toString('latin1'));
  if (!match) throw new Error('Unrecognized Rift turret.');

  if (!(first & 1)) reader.varint(timeByte, 0xffffffff);
  const ownerSelector = (first >>> 3) & 7;
  if (ownerSelector !== 1 && ownerSelector !== 2) reader.varint(idByte, 0xffffffff);
  if ([0, 2, 5, 6].includes(second >>> 4 & 7)) reader.next();
  const destroyed = Boolean(first & 2);

  const typeSelector = third & 3;
  const typeByte = typeBytes[typeSelector];
  if (typeByte) reader.vector(reader.varint(typeByte, 64));
  if (!(first & 4)) reader.varint(destroyedTimeByte, 0xffffffff);
  if ([0, 1, 5, 7].includes((first >>> 6) + (second & 1) * 4)) reader.varint(classByte, 0xffffffff, 0);
  if ([2, 3, 5, 6].includes(second >>> 1 & 7)) reader.varint(extraByte, 0xffffffff);
  if (reader.offset !== payload.length) throw new Error('Trailing turret data.');

  const [, side, lane, position] = match;
  if ((lane !== '1' && (position === '0' || position > '3')) || (position === '0' && destroyed)) {
    throw new Error('Unexpected Rift turret position or state.');
  }
  return { side, lane, position, destroyed };
}

export function countRiftTurrets(blocks, packetId) {
  const positions = new Set();
  const entities = new Set();
  const totals = { 100: 0, 200: 0 };
  for (const block of blocks) {
    if (block.packetId !== packetId) continue;
    if (entities.has(block.param) || block.length !== block.payload?.length) throw new Error('Invalid turret block.');
    const { side, lane, position, destroyed } = decodeTurret(block.payload);
    const key = `${side}/${lane}/${position}`;
    if (positions.has(key)) throw new Error('Duplicate Rift turret position.');
    positions.add(key);
    entities.add(block.param);
    if (destroyed) totals[side === 'Order' ? 200 : 100]++;
  }
  if (positions.size !== 24) throw new Error('Incomplete Rift turret set.');
  return totals;
}

import { PacketReader, byte, readOwner, rotateLeft } from './livePacketReader.js';

// Type 901 announces a spell cast by its owner. Only the spell slot is needed,
// so the fields sent before it are stepped over. The tables come from the
// 16.24.8469498 macOS deserializer: first selector bit, the selector values
// that put the field on the wire, then its byte size or, for a
// variable-length integer, the set of wire bytes that another byte follows.
const TARGETS = 'targets';
const UNSEEN = 'unseen';
const FIELDS_BEFORE_SLOT = [
  [55, 0xf3, 'cccccccccccccccccccccccc6666c6cc6666666666c66c66cccc6c666666c6cc'],
  [62, 0x01, 12],
  [88, 0x0f, 1],
  [77, 0x9a, 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'],
  [45, 0x4e, 4],
  [54, 0x01, TARGETS],
  [42, 0x33, 4],
  [9, 0x56, 1],
  [81, 0x47, 4],
  [74, 0xe1, 4],
  [18, 0xe8, 4],
  [24, 0x4d, 'ff7f0080fcff0300ff7f0080feff0100ff3f00c0feff0100ff3f00c0fe7f0180'],
  [63, 0x0f, 1],
  [98, 0x02, UNSEEN],
  [39, 0x99, 4],
  [87, 0x02, 12],
  [51, 0xa9, 4],
  [30, 0xb7, '6666666666666666666666666666666666666666666666666666666666663333'],
  [99, 0xc5, 'fffffff30000000cc00000003ffffffffffffff70000000810000000efffffff'],
  [84, 0xde, 'f99602d292cff3b33cc59edabdd61cc8e6ca547c643fc1c600051f12026e97f2'],
  [71, 0xa5, '00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff00ff'],
  [58, 0x1d, '00fcffd3ff2f000000fcffd3ff2f000000fcffd3ff2f000000fcffd3ff2f0000'],
  [80, 0x02, 12],
  [97, 0x02, UNSEEN],
  [0, 0x78, 'dd64a3002e915a145b5bdc5869bed35b072931d47a08ca8e8f8937ffd685ce25'],
  [69, 0x01, 12]
].map(([bit, reads, kind]) => ({ bit, reads,
  kind: typeof kind === 'string' && kind.length === 64 ? Buffer.from(kind, 'hex') : kind }));
const SEQUENCE_BYTES = Buffer.from('ff7faaaaaa0a000000000000000000000080aaaaaafaffffffffffffffffffff', 'hex');
const TARGET_ID_BYTES = Buffer.from('e1e1e1f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0', 'hex');
const targetCountByte = Buffer.from('4utYflBZsAWlbRWXh3jYM0LgC9dlYvMqXxM7rcNjYY/L6IyE/cR7+9anVxctc0sIQ7K57mh3iHUxAXIbnpFd50o+xfySKxEHPAJrjnzfYLf33bhMOMGkyrvJ0b4ZRfQsdJ0oJjeKRuHZWjYWgCJBzDA01aFeP6LkqHZHrlQJcH2C' +
  'tMibg+OLU5AE0y7HHfEMqq+pHGSWIO2flWy9mCTCDun4NSWUtsBRI+V/CnGFFG9JQKt6HyfQmi/mVk6/abOg9joehhjNT9S6eT2s/1vv7BINBlUh/rVnMinyGkgAxqZNbvCZZgNcalLP+hA59bFEiZza0o2Tzt68o9zbger5Dw==', 'base64');
const SELECTOR_BYTES = 13;
const SLOT_BIT = 33;
const slotDefaults = [null, null, 0, 255, null, null, 2, 1];
const slotByte = (value) => rotateLeft(byte(value + 42), 7) ^ 127;

function skipVarint(reader, continues) {
  for (let i = 0; i < 5; i++) {
    const value = reader.next();
    if (!(continues[value >>> 3] >>> (value & 7) & 1)) return;
  }
  throw new RangeError('Spell cast varint exceeds its field width');
}

// The cast's spell slot: 0 to 3 are Q to R, 4 and 5 the summoner spells.
export function decodeSpellCast(data) {
  if (!(data instanceof Uint8Array) || !data.length || data.length >= 0x7000) throw new RangeError('Invalid spell cast size');
  const reader = new PacketReader(data);
  const sourceId = readOwner(reader);
  const outer = reader.next();
  if (0x4b >>> (outer & 7) & 1) skipVarint(reader, SEQUENCE_BYTES);
  if (outer & 16) return null;
  const selectors = reader.vector(SELECTOR_BYTES);
  // Every optional list occupies one selector bit, every other field up to three.
  const selector = (bit) => ((selectors[bit >>> 3] | (selectors[(bit >>> 3) + 1] ?? 0) << 8) >>> (bit & 7)) & 7;
  for (const { bit, reads, kind } of FIELDS_BEFORE_SLOT) {
    // Masks of 1 and 2 belong to single-bit selectors.
    const value = reads <= 2 ? selector(bit) & 1 : selector(bit);
    if (!(reads >>> value & 1)) continue;
    if (kind === UNSEEN) return null;
    if (typeof kind === 'number') reader.vector(kind);
    else if (kind !== TARGETS) skipVarint(reader, kind);
    else {
      const count = targetCountByte[reader.next()];
      if (count > 127) throw new RangeError('Too many spell cast targets');
      for (let i = 0; i < count; i++) {
        const flags = reader.next();
        if (0xdb >>> (flags >>> 3 & 7) & 1) skipVarint(reader, TARGET_ID_BYTES);
        if (0xb1 >>> (flags >>> 0 & 7) & 1) reader.next();
      }
    }
  }
  return { sourceId, slot: slotDefaults[selector(SLOT_BIT)] ?? slotByte(reader.next()) };
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { DamageLive } from './damageLive.js';
import { DamageRecorder } from './damageRecorder.js';
import { DamageWire, readDamageSession } from './damageWire.js';
import { decodeNetId, netIdTable } from './livePacketReader.js';
import { decodeTeamChunk } from './damageTeam.js';
import {
  decodeCombatMarker,
  decodeDamageBatch,
  decodeDamageHeroSpawn,
  decodeDeathRecap,
  decodeReplication,
  decodeSpellCast
} from './damagePacketFields16_24.js';

const session = (build) => readDamageSession(
  `Build Version: Version ${build}\nCommand line: "127.0.0.1 5000 AAECAwQFBgcICQoLDA0ODw== 12345678"`
);

test('selects the 16.24 damage decoder for the verified build and newer same-patch hotfixes', () => {
  const current = session('16.24.846.9498');
  assert.equal(current.protocol.combat, 1104);
  assert.equal(current.unverifiedHotfix, false);
  const hotfix = session('16.24.850.1234');
  assert.equal(hotfix.protocol.combat, 1104);
  assert.equal(hotfix.unverifiedHotfix, true);
  assert.throws(() => session('16.24.846.9497'), /unsupported/);
  assert.throws(() => session('16.25.850.1000'), /unsupported/);

  // Unicorn-verified 16.24.8469498 packet 1104 personal outgoing hit (forward body).
  const combatFields = Buffer.from(
    'fc209570f0f0f0f0c4f0f0f3f0f0f0f0f0f0f0f0003d79b4f0f0f0f0f0f0f0f0f0f04efbf0f045fbf0f0f3f7f0f073f3f0f0f0f0134c88c7f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0225f9bd6f8f0f0f0f0f0f0f0f0f0f0f071a985d170',
    'hex'
  );
  const events = [];
  const wire = new DamageWire({ ...current, onDamage: (event) => events.push(event) });
  // Packet ID 1104 >= 251 uses two-byte extended framing: 251 + (254 - 251) * 256 + 85 = 1104.
  wire.dispatch(Buffer.concat([Buffer.from([254, 85]), combatFields]), 'in', 'sample', 1000, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].candidateSourceNetId, 0x40000010);
  assert.equal(events[0].candidateTargetNetId, 0x40000015);
  assert.equal(events[0].candidateHash, 0x99aabbcc);
  assert.equal(events[0].candidateScriptHash, 0x11223344);
  assert.equal(events[0].candidateMissileHash, 0x55667788);
  assert.equal(events[0].candidateSlot, 2);
  assert.deepEqual(events[0].schools, { physical: 123.5, magic: 45.25, true: 12 });
});

test('decodes 16.24 112-byte kill final-hit records with shifted victim and amount offsets', () => {
  const current = session('16.24.846.9498');
  const takedowns = [];
  const wire = new DamageWire({ ...current, onTakedown: (event) => takedowns.push(event) });
  const rol = (v, n) => ((v << n) | (v >>> (8 - n))) & 255;
  const swap = (v) => ((v >>> 1) & 0x55) | ((v << 1) & 0xaa);
  const invert = (fn) => {
    const out = new Uint8Array(256);
    for (let i = 0; i < 256; i++) out[fn(i)] = i;
    return out;
  };
  const invOwner = invert(decodeNetId);
  const invKind = invert((v) => netIdTable[swap(swap((swap(v) + 0x0e) & 255) ^ 0x35)]);
  const invBody = invert((v) => rol(rol(((rol(v, 6) + 0x94) & 255), 5) ^ 0x1a, 3));
  const invSchema = invert((v) => ((rol(swap(rol(v, 3)) ^ 255, 5) + 0x6b) & 255));
  const encVarint = (val, inv) => {
    const out = [];
    let n = val >>> 0;
    do {
      const low = n & 127;
      n >>>= 7;
      out.push(inv[low | (n ? 128 : 0)]);
    } while (n);
    return Buffer.from(out);
  };
  const encodeKill = (body) => Buffer.concat([
    Buffer.from([254, 85]),
    encVarint(0x15, invOwner),
    Buffer.from([0x20]),
    encVarint(4, invKind),
    encVarint(body.length, invBody),
    Buffer.from(body).map((b) => invBody[b]),
    encVarint(0xd83b6b03, invSchema)
  ]);

  const body112 = Buffer.alloc(112);
  body112.writeUInt32LE(0x40000010, 4);
  body112.writeFloatLE(400, 8);
  body112.writeFloatLE(0, 12);
  body112.writeUInt32LE(0x40000015, 16);
  body112.writeFloatLE(58.25, 108);
  wire.dispatch(encodeKill(body112), 'in', 'kill-112', 2000, 0);
  assert.equal(takedowns.length, 1);
  assert.equal(takedowns[0].takedown, 'finalHit');
  assert.equal(takedowns[0].sourceId, 0x40000010);
  assert.equal(takedowns[0].targetId, 0x40000015);
  assert.equal(takedowns[0].amount, 58.25);

  // Old 108-byte kill layout must still fail closed on 16.24.
  assert.throws(() => wire.dispatch(encodeKill(Buffer.alloc(108)), 'in', 'kill-108', 2001, 0), /body size/);

  // 16.24 shield grant events shifted from kind 241/242 to 243 (received) / 244 (granted).
  const supports = [];
  const shieldWire = new DamageWire({ ...current, onSupport: (event) => supports.push(event) });
  const encodeShield = (kind, ownerId, sourceId, targetId, amount) => {
    const body = Buffer.alloc(20);
    body.writeUInt32LE(sourceId, 8);
    body.writeUInt32LE(targetId, 12);
    body.writeFloatLE(amount, 16);
    return Buffer.concat([
      Buffer.from([254, 85]),
      encVarint(ownerId & 0xffffff, invOwner),
      Buffer.from([0x20]),
      encVarint(kind, invKind),
      encVarint(body.length, invBody),
      Buffer.from(body).map((b) => invBody[b]),
      encVarint(0x8f7f3f4e, invSchema)
    ]);
  };
  shieldWire.dispatch(encodeShield(243, 0x40000015, 0x40000010, 0x40000015, 175.5), 'in', 'sh-rx', 3000, 0);
  shieldWire.dispatch(encodeShield(244, 0x40000010, 0x40000010, 0x40000015, 175.5), 'in', 'sh-tx', 3001, 0);
  shieldWire.dispatch(encodeShield(241, 0x40000015, 0x40000010, 0x40000015, 175.5), 'in', 'sh-old', 3002, 0);
  assert.deepEqual(supports, [
    { support: 'shield', kind: 241, sourceId: 0x40000010, targetId: 0x40000015, amount: 175.5, time: 3000 },
    { support: 'shield', kind: 242, sourceId: 0x40000010, targetId: 0x40000015, amount: 175.5, time: 3001 }
  ]);
});

test('reads the 16.24 spectator clock and the damage row after it', () => {
  const payload = Buffer.from('32ed010b14440097112233440f2fd4d4', 'hex');
  const header = Buffer.alloc(19);
  header[0] = 1;
  header.writeFloatLE(540.25, 1);
  header.writeFloatLE(575.5, 5);
  header.writeUInt32LE(payload.length, 9);
  header.writeUInt16LE(1268, 13);
  header.writeUInt32LE(0x40000054, 15);
  const result = decodeTeamChunk(Buffer.concat([header, payload]), undefined, session('16.24.846.9498').protocol);
  assert.equal(result.end, 540.25);
  assert.equal(result.rejected, 0);
  assert.deepEqual(result.hits, [
    { time: 540.25, sourceId: 0x40000024, targetId: 0x40000054, amount: 46.5, school: 'true' }
  ]);
});

test('unpacks 16.24 outside-in nested batch messages in order and rejects a truncated batch', () => {
  const fields = Buffer.from('fc00ebebd0e818197937d6bb4676bd768671add34b712f404c7623d04764311e', 'hex');
  assert.deepEqual(
    decodeDamageBatch(fields).map((packet) => packet.toString('latin1')),
    ['hello', 'world!', '1234567', 'ab', 'XYZ']
  );
  assert.throws(() => decodeDamageBatch(fields.subarray(0, -1)), /Truncated/);
});

test('decodes 16.24 hero spawn in both live and spectator forms', () => {
  const live = Buffer.from(
    '9ff7c11080d70440c7069f50e9bb5144776839c3c510319859f801209839f8aaaaaaaaaaaaaaaaaaaaaaaabbdd',
    'hex'
  );
  const spectator = Buffer.from(
    'c11080d70440c7069f50e9bb5144776839c3c510319859f801209839f8aaaaaaaaaaaaaaaaaaaaaaaabbdd',
    'hex'
  );
  assert.deepEqual(decodeDamageHeroSpawn(live), { id: 0x40000100, model: 'Ahri_0' });
  assert.deepEqual(decodeDamageHeroSpawn(spectator, { spectator: true }), { id: 0x40000100, model: 'Ahri_0' });
});

test('reads 16.24 Death Recap fight duration and rounds the three schools per detail', () => {
  const fields = Buffer.from(
    'fc5a3000209d00000059048112608d00d1d8f0f059045252a5e42fe9181881128b8246c6e090239013132945922927608d00d1d8f0f059045252a5e42fe918188112e3354b4b4713451ebf',
    'hex'
  );
  assert.deepEqual(decodeDeathRecap(fields), {
    duration: 14.5,
    schools: { physical: 22, magic: 11.25, true: 6.5 },
    displayTypes: { physical: 22, magic: 12, true: 7 }
  });
});

test('decodes 16.24 combat markers and outside-in unit replication payloads', () => {
  assert.deepEqual(decodeCombatMarker(Buffer.from('fc029fd9d94d', 'hex')), {
    owner: 0x40000010,
    time: 321.25,
    kind: 2,
    champion: true,
    unit: false
  });
  const rep = decodeReplication(Buffer.from('a6000062616271b2e1a2f132232233f0a3e0b370636073b0e3a8f3382877', 'hex'));
  assert.equal(rep.time, -1);
  assert.equal(
    Buffer.from(rep.vector).toString('hex'),
    '0102030405060708090a0b0c0d0e0f10111213141516171819'
  );
});

test('unverified 16.24 hotfix fails closed on malformed role packets or unreadable spectator data', () => {
  const hotfixLog = 'Build Version: Version 16.24.850.1234\nCommand line: "127.0.0.1 5000 AAECAwQFBgcICQoLDA0ODw== 12345678"';

  const badCombat = new DamageLive('unused.pcapng');
  badCombat.initialize(hotfixLog);
  badCombat.reader.read = () => {};
  assert.throws(() => badCombat.wire.dispatch(Buffer.from([254, 85, 0xff]), 'in', 'bad', 1000, 0));
  assert.throws(() => badCombat.poll(), /hotfix.*unsupported/i);

  let stopped = false;
  const recorder = new DamageRecorder({ captureFactory: () => ({ busy: true, stop() { stopped = true; } }) });
  recorder.live = new DamageLive('unused.pcapng');
  recorder.live.initialize(hotfixLog);
  recorder.saveUnreadableSpectatorData('keyframe-1', Buffer.from([1, 2, 3]));
  assert.equal(stopped, true);
  assert.match(recorder.error, /hotfix.*unsupported/i);
  assert.equal(recorder.teamSnapshot(), null);
});

test('reads the caster and spell slot from captured 16.24 casts', () => {
  const casts = [
    // One target in the list, an ultimate.
    ['ebe623f05b2f869a2c3aab37061af1e90501a43565b78fbecfc2cf50c8ee8f3eab27cb58397b7bb170b1b15a4678895aeb2367aa60739cfb12c06a471c7adbdb130bb46233aaaaaaaadb2d649bf35ebac1478bc38b6f5177c1ce0cfec854893c4141808070014ea568f3b966c52f1756d325d8d399b29c9821519ac6f7ed4eda37', 0x40000041, 3],
    ['1fe615b361af878ed4390b71071af1f91d01a8af66468f8efa40cfb1db058fbeb777e27cb170b1b11ac008c01ac394254ad829d9f7a2e902489adbdb1303da4f01aaaaaaaa034872a164f4a6c127a7a58ba3e39bc1ccdde19965774141415c5c5c014e6825506d81012e9c5f735f6c0a142cb69a31fc86550f455cc7d2a537', 0x40000040, 4],
    // Four targets in the list, a Q.
    ['f5e3d99f5b6f869e8c340b37061a90b30531f47658648f9cde40cf3accab8f0e633bea4c89438b4b4c494364214bb7498585e995b170b1b15a4678895aeb2367aa60739ceb1cc0ab227f6adbdb13fb0410b0aaaaaaaadb2f607edcb1f0c128bca58b2109a1c1eefb1e893c41418080f0004e9e66ec79af912e813af4ebeb477a4fcd47f40a13209af640430ebd3a37', 0x4000003d, 0]
  ];
  for (const [hex, sourceId, slot] of casts) {
    const packet = Buffer.from(hex, 'hex');
    assert.deepEqual(decodeSpellCast(packet), { sourceId, slot });
    assert.throws(() => decodeSpellCast(packet.subarray(0, 40)), RangeError);
  }
  assert.throws(() => decodeSpellCast(Buffer.alloc(0)), RangeError);
});

test('only ultimates and summoner spells reach the fight timer, and bad casts are skipped', () => {
  const live = new DamageLive('unused');
  live.protocol = session('16.24.846.9498').protocol;
  live.anchors = [{ time: 100000, gameTime: 60 }];
  const receive = (hex, time) => live.readSpellCast(Buffer.from(hex, 'hex'), time);
  receive('ebe623f05b2f869a2c3aab37061af1e90501a43565b78fbecfc2cf50c8ee8f3eab27cb58397b7bb170b1b15a4678895aeb2367aa60739cfb12c06a471c7adbdb130bb46233aaaaaaaadb2d649bf35ebac1478bc38b6f5177c1ce0cfec854893c4141808070014ea568f3b966c52f1756d325d8d399b29c9821519ac6f7ed4eda37', 101500);
  receive('f5e3d99f5b6f869e8c340b37061a90b30531f47658648f9cde40cf3accab8f0e633bea4c89438b4b4c494364214bb7498585e995b170b1b15a4678895aeb2367aa60739ceb1cc0ab227f6adbdb13fb0410b0aaaaaaaadb2f607edcb1f0c128bca58b2109a1c1eefb1e893c41418080f0004e9e66ec79af912e813af4ebeb477a4fcd47f40a13209af640430ebd3a37', 101600);
  receive('ebe623f05b2f', 101700);
  assert.deepEqual(live.fightCasts, [{ sourceId: 0x40000041, time: 61.5, packetTime: 101500 }]);
  assert.equal(live.protocolError, null);
});

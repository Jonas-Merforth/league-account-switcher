import assert from 'node:assert/strict';
import test from 'node:test';
import { DamageLive } from './damageLive.js';
import { DamageRecorder } from './damageRecorder.js';
import { DamageWire, readDamageSession } from './damageWire.js';
import { decodeTeamChunk } from './damageTeam.js';
import {
  decodeCombatMarker,
  decodeDamageBatch,
  decodeDamageHeroSpawn,
  decodeDeathRecap,
  decodeReplication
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

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DamageSourceNames, championModelName, elfHash, fnvHash, labelSources, readWadScriptNames, SCRIPT_NAME_FIELD } from './damageSources.js';

const key = (...names) => names.map((name) => (typeof name === 'number' ? name : name ? elfHash(name) : 0).toString(16)).join(':');
const live = {
  activePlayer: {
    riotId: 'Me#EUW',
    abilities: {
      Passive: { displayName: 'Garden of Thorns', id: 'ZyraP', rawDisplayName: 'GeneratedTip_Passive_ZyraP_DisplayName' },
      Q: { displayName: 'Deadly Spines', id: 'ZyraQ' },
      E: { displayName: 'Grasping Roots', rawDisplayName: 'GeneratedTip_Spell_ZyraE_DisplayName' },
      R: { displayName: 'Stranglethorns', id: 'ZyraR' }
    },
    fullRunes: { keystone: { displayName: 'Fleet Footwork', rawDisplayName: 'perk_displayname_FleetFootwork' } }
  },
  allPlayers: [{
    riotId: 'Me#EUW', rawChampionName: 'game_character_displayname_Zyra',
    summonerSpells: { summonerSpellOne: { displayName: 'Mark', rawDisplayName: 'GeneratedTip_SummonerSpell_SummonerSnowball_DisplayName' } },
    items: [{ itemID: 6653, displayName: "Liandry's Torment" }]
  }]
};

test('hashes match the names League puts on damage events', () => {
  assert.equal(elfHash('AnnieQ'), 109400001);
  assert.equal(elfHash('AnnieBasicAttack2'), 56275586);
  assert.equal(elfHash('ZyraQPlant'), 0x088f08d4);
  assert.equal(elfHash('zyraqplant'), elfHash('ZyraQPlant'));
  assert.equal(fnvHash('SpellOriginItem'), 0x6a4229fc);
});

test('labels abilities, pets, attacks, items, augments and summoner spells', () => {
  const names = new DamageSourceNames(['6653Burn', 'Augment_ARAM_MagicMissile_Missile1', 'SnowballFollowupCast', 'SummonerSnowball']);
  names.updateLive(live);
  names.addChampionNames(['ZyraQPlant', 'ZyraQPlantMissile', 'ZyraBasicAttack2', 'ZyraRSplash']);
  assert.deepEqual(names.label(key('ZyraQ', 'ZyraQ', 'ZyraQ')), { group: 'ability', slot: 'Q', name: 'Deadly Spines' });
  assert.deepEqual(names.label(key('ZyraQPlant', 'ZyraQPlantMissile', 'ZyraQPlantMissile')),
    { group: 'ability', slot: 'Q', name: 'Deadly Spines', detail: 'Plant' });
  assert.deepEqual(names.label(key('ZyraE', 'ZyraE', 'ZyraE')), { group: 'ability', slot: 'E', name: 'Grasping Roots' });
  assert.deepEqual(names.label(key('ZyraR', 'ZyraR', 'ZyraRSplash')), { group: 'ability', slot: 'R', name: 'Stranglethorns' });
  assert.deepEqual(names.label(key('ZyraBasicAttack2', 0, 'ZyraBasicAttack2')), { group: 'attack', slot: 'AA', name: 'Basic attacks' });
  // Damage over time has no root spell. Its script names the item or augment.
  assert.deepEqual(names.label(key(0, '6653Burn', '6653Burn')), { group: 'item', name: "Liandry's Torment", id: 6653 });
  assert.deepEqual(names.label(key('ZyraQ', 'Augment_ARAM_MagicMissile_Missile1', 0)), { group: 'augment', name: 'Magic Missile' });
  assert.deepEqual(names.label(key('SnowballFollowupCast', 'SnowballFollowupCast', 0)), { group: 'summoner', name: 'Mark' });
  // Some item effects carry the raw item ID or only the origin.
  assert.deepEqual(names.label(key(fnvHash('SpellOriginItem'), 6653, 0)), { group: 'item', name: "Liandry's Torment", id: 6653 });
  assert.deepEqual(names.label(key(fnvHash('SpellOriginItem'), 0x0ef8db75, 0)), { group: 'item', name: 'Other item effects' });
  assert.deepEqual(names.label(key(0x0abcdef1, 0, 0)), { group: 'other', name: 'Other' });
  // A passive whose script name differs from the live ID still gets its name.
  names.addChampionNames(['ZyraPassiveSeed']);
  assert.deepEqual(names.label(key('ZyraPassiveSeed', 0, 0)), { group: 'ability', slot: 'P', name: 'Garden of Thorns', detail: 'Seed' });
  names.addItemNames([{ id: 2508, name: 'Fated Ashes' }]);
  assert.deepEqual(names.label(key(fnvHash('SpellOriginItem'), '2508', 0)), { group: 'item', name: 'Fated Ashes', id: 2508 });
});

test('combo spells keep their key sequence and kit spells without live names keep their key', () => {
  const names = new DamageSourceNames([]);
  names.updateLive({ activePlayer: { riotId: 'a', abilities: { Q: { id: 'HweiQ', displayName: 'Subject: Disaster' } } },
    allPlayers: [{ riotId: 'a', rawChampionName: 'game_character_displayname_Hwei' }] });
  names.addChampionNames(['HweiQE', 'HweiWE']);
  assert.deepEqual(names.label(key('HweiQE', 0, 0)), { group: 'ability', slot: 'Q', name: 'Subject: Disaster', detail: 'QE' });
  assert.deepEqual(names.label(key('HweiWE', 0, 0)), { group: 'ability', slot: 'W', name: 'W ability', detail: 'WE' });
  // Without live names, kit spells still get their key and sub-spell detail.
  names.addChampionNames(['HweiR', 'HweiRDespair', 'HweiPassiveMark']);
  assert.deepEqual(names.label(key('HweiR', 0, 0)), { group: 'ability', slot: 'R', name: 'R ability' });
  assert.deepEqual(names.label(key('HweiRDespair', 0, 0)), { group: 'ability', slot: 'R', name: 'R ability', detail: 'Despair' });
  assert.deepEqual(names.label(key('HweiPassiveMark', 0, 0)), { group: 'ability', slot: 'P', name: 'Passive', detail: 'Mark' });
});

test('labels ARAM Mayhem scripts, including Guest of Honor effects', () => {
  const scripts = ['Kiwi_GoH_Bees_GigaMissile_Bomb', 'Kiwi_Augment_BEES_Bomb', 'Kiwi_26S3_PoroKing_Snowball'];
  const names = new DamageSourceNames(scripts);
  names.updateLive(live);
  // The Bees bomb is its own root spell, with an unnamed missile.
  assert.deepEqual(names.label(`${elfHash(scripts[0]).toString(16)}:0:b1afd02`),
    { group: 'augment', name: 'Bees', detail: 'Guest of Honor' });
  assert.deepEqual(names.label(key(scripts[1], 0, 0)), { group: 'augment', name: 'Bees' });
  assert.deepEqual(names.label(key('ZyraQ', scripts[2], 0)), { group: 'augment', name: 'Poro King' });
});

test('labels item scripts and damage triggered by enemy hits', () => {
  const names = new DamageSourceNames(['ItemHurricaneAttack', 'ItemHurricaneJinxAttack']);
  names.updateLive({ activePlayer: { riotId: 'Me#1' }, allPlayers: [
    { riotId: 'Me#1', team: 'CHAOS', rawChampionName: 'game_character_displayname_Twitch',
      items: [{ itemID: 3085, displayName: "Runaan's Hurricane" }] },
    { riotId: 'Ally#1', team: 'CHAOS', rawChampionName: 'game_character_displayname_Karma' },
    { riotId: 'Enemy#1', team: 'ORDER', rawChampionName: 'game_character_displayname_Pantheon' }
  ] });
  assert.deepEqual(names.label(key(0, 'ItemHurricaneAttack', 0x068e2233)), { group: 'item', name: "Runaan's Hurricane", id: 3085 });
  assert.deepEqual(names.label(key(0, 'ItemHurricaneJinxAttack', 0)), { group: 'item', name: "Runaan's Hurricane", id: 3085 });
  // The root is the enemy spell that set the player's effect off.
  assert.deepEqual(names.label(key('PantheonBasicAttack2', 0x05bf74f4, 0x05bf74f4)), { group: 'other', name: 'Triggered by enemy hits' });
  assert.deepEqual(names.label(key('KarmaQ', 0x05bf74f4, 0x05bf74f4)), { group: 'other', name: 'Other' });
});

test('extracts champion models from Character_<Model>_Name raw names as well as displayname keys', () => {
  assert.equal(championModelName({ rawChampionName: 'Character_Seraphine_Name', championName: 'Seraphine' }), 'Seraphine');
  assert.equal(championModelName({ rawChampionName: 'Character_Aatrox_Name', championName: 'Localized' }), 'Aatrox');
  assert.equal(championModelName({ rawChampionName: 'game_character_displayname_Velkoz', championName: "Vel'Koz" }), 'Velkoz');
  const names = new DamageSourceNames([]);
  names.updateLive({ activePlayer: { riotId: 'Me#1' }, allPlayers: [
    { riotId: 'Me#1', team: 'ORDER', championName: 'Seraphine', rawChampionName: 'Character_Seraphine_Name' },
    { riotId: 'Enemy#1', team: 'CHAOS', championName: 'Aatrox', rawChampionName: 'Character_Aatrox_Name' }
  ] });
  assert.equal(names.model, 'Seraphine');
  assert.deepEqual(names.label(key('AatroxQ', 0x05bf74f4, 0x05bf74f4)), { group: 'other', name: 'Triggered by enemy hits' });
});

test('labels a shared Mayhem burn using the confirmed local augments', () => {
  const names = new DamageSourceNames(['Augment_PressureCooker_Bleed']);
  names.updateLive({ ...live, gameData: { gameMode: 'ARAM' } });
  // Twitch's crit hit and its shared burn script. The resolver needs neither
  // the script name in the catalog nor a live mode string to recognize it.
  const burn = '12b09b:79bcfa4:79bcfa4';
  assert.deepEqual(names.label(burn), { group: 'augment', name: 'Burn' });
  names.setMatchAugments('ARAM', [1075]);
  assert.deepEqual(names.label(burn), { group: 'augment', name: 'Burn' });
  names.setMatchAugments('KIWI', [1036, 1225, 1310, 2010]);
  assert.deepEqual(names.label(burn), { group: 'augment', name: 'Firebrand' });
  names.setMatchAugments('KIWI', [3081, 1373, 1045, 1205]);
  assert.deepEqual(names.label(burn), { group: 'augment', name: 'Infernal Conduit' });
  names.setMatchAugments('KIWI', [1075]);
  assert.deepEqual(names.label(burn), { group: 'augment', name: 'Slow Cooker' });
  names.setMatchAugments('KIWI', [1045, 1075]);
  assert.deepEqual(names.label(burn), { group: 'augment', name: 'Burn' });
  assert.deepEqual(names.label(key(0, 'Augment_PressureCooker_Bleed', 0)), { group: 'augment', name: 'Pressure Cooker' });
});

test('merges sources that share a label and sorts by damage', () => {
  const names = new DamageSourceNames([]);
  names.updateLive(live);
  names.addChampionNames(['ZyraBasicAttack', 'ZyraBasicAttack2']);
  assert.deepEqual(labelSources([
    { name: key('ZyraBasicAttack', 0, 'ZyraBasicAttack'), amount: 10 },
    { name: key('ZyraQ', 'ZyraQ', 'ZyraQ'), amount: 25 },
    { name: key('ZyraBasicAttack2', 0, 'ZyraBasicAttack2'), amount: 20 },
    { name: 'Unknown source', amount: 1 }
  ], names), [
    { group: 'attack', slot: 'AA', name: 'Basic attacks', amount: 30 },
    { group: 'ability', slot: 'Q', name: 'Deadly Spines', amount: 25 },
    { group: 'other', name: 'Other', amount: 1 }
  ]);
});

test('reads script names from bin files in a game data archive', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'damage-wad-'));
  const file = path.join(directory, 'Test.wad.client');
  const field = (name) => {
    const value = Buffer.from(name, 'latin1');
    const header = Buffer.alloc(7);
    header.writeUInt32LE(SCRIPT_NAME_FIELD);
    header[4] = 0x10;
    header.writeUInt16LE(value.length, 5);
    return Buffer.concat([header, value]);
  };
  const entries = [
    Buffer.concat([Buffer.from('PROP'), Buffer.alloc(12), field('TestQ'), Buffer.alloc(3), field('TestQMissile')]),
    Buffer.concat([Buffer.from('TEX\0'), field('NotABin')])
  ];
  const header = Buffer.alloc(272 + entries.length * 32);
  header.write('RW', 0, 'latin1');
  header[2] = 3; header[3] = 4;
  header.writeUInt32LE(entries.length, 268);
  let offset = header.length;
  entries.forEach((data, index) => {
    const entry = 272 + index * 32;
    header.writeUInt32LE(offset, entry + 8);
    header.writeUInt32LE(data.length, entry + 12);
    header.writeUInt32LE(data.length, entry + 16);
    offset += data.length;
  });
  fs.writeFileSync(file, Buffer.concat([header, ...entries]));
  try {
    assert.deepEqual([...await readWadScriptNames(file)], ['TestQ', 'TestQMissile']);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('resolves wrapper live IDs and model-prefixed passive spells via slot names even without WAD links', () => {
  const names = new DamageSourceNames([]);
  names.updateLive({
    activePlayer: {
      riotId: 'Me#1',
      abilities: {
        Q: { id: 'RyzeQWrapper', displayName: 'Overload' },
        W: { id: 'RyzeW', displayName: 'Rune Prison' },
        E: { id: 'RyzeE', displayName: 'Spell Flux' },
        R: { id: 'DravenRCast', displayName: 'Whirling Death' },
        Passive: { displayName: 'Unseen Threat', rawDisplayName: 'game_character_passiveName_Ryze' }
      }
    },
    allPlayers: [{ riotId: 'Me#1', rawChampionName: 'game_character_displayname_Ryze' }]
  });
  names.addChampionNames(['RyzeQ', 'RyzeQMissile', 'RyzeR', 'RyzeRDoublecast', 'RyzeQLineMis', 'RyzePDamage', 'RyzePassive']);
  assert.deepEqual(names.label(key('RyzeQ', 'RyzeQMissile', 0)), { group: 'ability', slot: 'Q', name: 'Overload' });
  assert.deepEqual(names.label(key('RyzeQMissile', 0, 0)), { group: 'ability', slot: 'Q', name: 'Overload' });
  assert.deepEqual(names.label(key('RyzeR', 0, 0)), { group: 'ability', slot: 'R', name: 'Whirling Death' });
  assert.deepEqual(names.label(key('RyzeRDoublecast', 0, 0)), { group: 'ability', slot: 'R', name: 'Whirling Death', detail: 'Doublecast' });
  assert.deepEqual(names.label(key('RyzeQLineMis', 0, 0)), { group: 'ability', slot: 'Q', name: 'Overload', detail: 'Line' });
  // Passive display names without a live ID still label <Model>P... and <Model>Passive spells.
  assert.deepEqual(names.label(key('RyzePDamage', 0, 0)), { group: 'ability', slot: 'P', name: 'Unseen Threat' });
  assert.deepEqual(names.label(key('RyzePassive', 0, 0)), { group: 'ability', slot: 'P', name: 'Unseen Threat' });
});

test('reads AbilityObject links from champion PROP bins to label wrapper, renamed, recast, sibling and passive sub-spells', async () => {
  const u32 = (value) => { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); return b; };
  const u16 = (value) => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b; };
  const strVal = (text) => { const raw = Buffer.from(text, 'latin1'); return Buffer.concat([u16(raw.length), raw]); };
  const field = (name, type, payload) => Buffer.concat([u32(fnvHash(name)), Buffer.from([type]), payload]);
  const listField = (name, elemType, items) => {
    const body = Buffer.concat([u32(items.length), ...items]);
    return field(name, 0x80, Buffer.concat([Buffer.from([elemType]), u32(body.length), body]));
  };
  const propEntry = (className, pathName, fields) => {
    const body = Buffer.concat([u32(fnvHash(pathName)), u16(fields.length), ...fields]);
    return { type: fnvHash(className), data: Buffer.concat([u32(body.length), body]) };
  };
  const spell = (name) => propEntry('SpellObject', `Spells/${name}`, [field('mScriptName', 0x10, strVal(name))]);
  const ability = (name, root, children, type) => propEntry('AbilityObject', `Abilities/${name}`, [
    field('mName', 0x10, strVal(name)),
    field('mRootSpell', 0x84, u32(fnvHash(`Spells/${root}`))),
    listField('mChildSpells', 0x84, children.map((c) => u32(fnvHash(`Spells/${c}`)))),
    ...(type != null ? [field('mType', 0x03, Buffer.from([type]))] : [])
  ]);

  const binEntries = [
    propEntry('CharacterRecord', 'Chars/Demo', [
      field('mCharacterName', 0x10, strVal('Demo')),
      listField('spellNames', 0x10, [
        strVal('DemoQWrapperAbility/DemoQWrapper'),
        strVal('PickACardAbility/PickACard'),
        strVal('DemoEAbility/DemoE'),
        strVal('DemoBulletTimeAbility/DemoBulletTime')
      ])
    ]),
    ...['DemoQWrapper', 'DemoQ', 'DemoRShotExtra', 'PickACard', 'BlueCardAttack',
      'DemoE', 'DemoEb', 'DemoSpiderQ', 'DemoSpiderQCast',
      'DemoBulletTime', 'DemoLayWaste', 'DemoLayWasteA1', 'DemoShared',
      'DemoPassiveMarker', 'DemoPassiveHit'].map(spell),
    ability('DemoQWrapperAbility', 'DemoQWrapper', ['DemoQWrapper', 'DemoQ', 'DemoRShotExtra', 'DemoShared']),
    ability('PickACardAbility', 'PickACard', ['PickACard', 'BlueCardAttack', 'DemoShared']),
    ability('DemoEAbility', 'DemoE', ['DemoE', 'DemoEb']),
    ability('DemoSpiderQAbility', 'DemoSpiderQ', ['DemoSpiderQ', 'DemoSpiderQCast']),
    ability('DemoLayWasteA1Ability', 'DemoLayWasteA1', ['DemoLayWasteA1']),
    ability('DemoBulletTimeAbility', 'DemoBulletTime', ['DemoBulletTime', 'DemoLayWaste']),
    ability('DemoPassiveAbility', 'DemoPassiveMarker', ['DemoPassiveMarker', 'DemoPassiveHit'], 3)
  ];

  const prop = Buffer.concat([
    Buffer.from('PROP', 'latin1'), u32(2), u32(0), u32(binEntries.length),
    ...binEntries.map((entry) => u32(entry.type)),
    ...binEntries.map((entry) => entry.data)
  ]);

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'damage-wad-links-'));
  const file = path.join(directory, 'Demo.wad.client');
  const header = Buffer.alloc(272 + 32);
  header.write('RW', 0, 'latin1');
  header[2] = 3; header[3] = 4;
  header.writeUInt32LE(1, 268);
  header.writeUInt32LE(header.length, 272 + 8);
  header.writeUInt32LE(prop.length, 272 + 12);
  header.writeUInt32LE(prop.length, 272 + 16);
  fs.writeFileSync(file, Buffer.concat([header, prop]));

  try {
    const abilityLinks = new Map();
    const scriptNames = await readWadScriptNames(file, { abilityLinks, model: 'Demo' });
    scriptNames.abilityLinks = abilityLinks;

    const names = new DamageSourceNames([]);
    names.updateLive({
      activePlayer: {
        riotId: 'Me#1',
        abilities: {
          Q: { id: 'DemoQWrapper', displayName: 'Overload' },
          W: { id: 'PickACard', displayName: 'Pick A Card' },
          E: { id: 'DemoE', displayName: 'Shuriken Flip' },
          R: { id: 'DemoBulletTime', displayName: 'Bullet Time' },
          Passive: { displayName: 'Icathian Surprise', rawDisplayName: 'game_character_passiveName_Demo' }
        }
      },
      allPlayers: [{ riotId: 'Me#1', rawChampionName: 'game_character_displayname_Demo' }]
    });
    // Also simulate switching to a secondary form whose live ID is a child spell (like EliseSpiderQCast).
    names.updateLive({
      activePlayer: {
        riotId: 'Me#1',
        abilities: { Q: { id: 'DemoSpiderQCast', displayName: 'Venomous Bite' } }
      },
      allPlayers: [{ riotId: 'Me#1', rawChampionName: 'game_character_displayname_Demo' }]
    });
    names.addChampionNames(scriptNames);

    assert.deepEqual(names.label(key('DemoQ', 0, 0)), { group: 'ability', slot: 'Q', name: 'Overload' });
    // Child starting with "R" under Q (like MissFortuneRShotExtra) resolves to Q, not R.
    assert.deepEqual(names.label(key('DemoRShotExtra', 0, 0)), { group: 'ability', slot: 'Q', name: 'Overload' });
    assert.deepEqual(names.label(key('BlueCardAttack', 0, 0)), { group: 'ability', slot: 'W', name: 'Pick A Card' });
    assert.deepEqual(names.label(key('DemoEb', 0, 0)), { group: 'ability', slot: 'E', name: 'Shuriken Flip' });
    assert.deepEqual(names.label(key('DemoSpiderQ', 0, 0)), { group: 'ability', slot: 'Q', name: 'Venomous Bite' });
    assert.deepEqual(names.label(key('DemoPassiveHit', 0, 0)), { group: 'ability', slot: 'P', name: 'Icathian Surprise' });
    // Ambiguous spell shared across multiple abilities is not forced onto one slot.
    assert.deepEqual(names.label(key('DemoShared', 0, 0)), { group: 'ability', name: 'Shared' });
    // Misplaced child matching another ability's root prefix (like KarthusLayWaste under KarthusFallenOne) is not hijacked to R.
    assert.deepEqual(names.label(key('DemoLayWaste', 0, 0)), { group: 'ability', name: 'Lay Waste' });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('item and rune effects are named by what they are, not by the spell that set them off', () => {
  const item = fnvHash('SpellOriginItem');
  const names = new DamageSourceNames(['6653Burn', '3084Heartsteel', '6333Bleed', 'ZacRebirth']);
  names.addItemNames([[2502, 'Unending Despair'], [6653, "Liandry's Torment"], [3078, 'Trinity Force'], [3057, 'Sheen'], [6333, "Death's Dance"], [6655, "Luden's Echo"]]
    .map(([id, name]) => ({ id, name })));
  names.updateLive({ gameData: { gameMode: 'KIWI' }, activePlayer: { riotId: 'Me#1', fullRunes: { keystone: { displayName: 'Arcane Comet', rawDisplayName: 'GeneratedTip_Perk_ArcaneComet_DisplayName' } } },
    allPlayers: [{ riotId: 'Me#1', rawChampionName: 'game_character_displayname_Lux', items: [{ itemID: 3057, displayName: 'Sheen' }, { itemID: 3078, displayName: 'Trinity Force' }] }] });
  // Unending Despair, set off next to a Liandry's burn.
  assert.equal(names.label(key(item, 0x01f1aaf2, '6653Burn')).name, 'Unending Despair');
  // An unknown script stays unknown, but Heartsteel has no script and is named by its missile.
  assert.equal(names.label(key(item, 0x01234567, '6653Burn')).name, 'Other item effects');
  assert.equal(names.label(key(item, 0, '3084Heartsteel')).name, 'Item 3084');
  // One script for all Spellblade items: the finished one the player owns.
  assert.equal(names.label(key(item, 0x086621d4, 0x05bf74f4)).name, 'Trinity Force');
  assert.deepEqual(names.label(key('LuxQ', '6333Bleed', '6333Bleed')), { group: 'item', name: 'Enemy Death’s Dance', detail: 'your damage, dealt over time', id: 6333 });
  assert.deepEqual(names.label(key(fnvHash('SpellOriginPerk'), 'ArcaneComet', 0)), { group: 'rune', name: 'Arcane Comet' });
  assert.deepEqual(names.label(key('ZacRebirth', 'ZacRebirth', 0)), { group: 'other', name: 'Zac’s blobs' });
});

test('augments carry the name the game shows, also when an ability sets them off', () => {
  const names = new DamageSourceNames(['Augment_ARAM_Overkill_Missile', 'Augment_ARAM_TakeemDownDownDownStacks', 'Kiwi_GoH_Bees_Missile_Bomb']);
  names.addAugmentNames([{ augmentNameId: 'Overkill', nameTRA: 'Pin Cushion' }, { augmentNameId: 'PinCushion', nameTRA: 'Porcupine' },
    { augmentNameId: 'ARAM_TakeemDownDownDown', nameTRA: 'Take’em Down Down Down' }, { augmentNameId: 'BEES', nameTRA: 'BEES!!!' }, { augmentNameId: null }]);
  names.model = 'Malzahar';
  names.addChampionNames(['MalzaharE', 'EzrealR']);
  assert.equal(names.label(key(0, 'Augment_ARAM_Overkill_Missile', 0)).name, 'Pin Cushion');
  assert.equal(names.label(key(0, 'Augment_ARAM_TakeemDownDownDownStacks', 0)).name, 'Take’em Down Down Down');
  assert.deepEqual(names.label(key(0, 'Kiwi_GoH_Bees_Missile_Bomb', 0)), { group: 'augment', name: 'Bees', detail: 'Guest of Honor' });
  assert.deepEqual(names.label(key('MalzaharE', 0x05bf74f4, 0x05bf74f4)), { group: 'augment', name: 'BEES!!!' });
  // Twin Fire shares its number with Ezreal's ultimate, which has a root spell.
  assert.equal(names.label(key(0, 0x0d18b852, 0)).name, 'Twin Fire / Typhoon');
  assert.equal(names.label(key('EzrealR', 0x0d18b852, 0)).group, 'ability');
  names.setMatchAugments('KIWI', [1087]);
  assert.equal(names.label(key(0, 0x0d18b852, 0)).name, 'Typhoon');
  // Summoner's Rift has no augments.
  names.gameMode = 'CLASSIC';
  assert.equal(names.label(key('MalzaharE', 0x05bf74f4, 0x05bf74f4)).group, 'ability');
});

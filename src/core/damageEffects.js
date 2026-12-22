import { elfHash } from './spellHash.js';

// Damage effects the shared name list cannot label. Checked against 197
// recorded games (16.22 to 16.24) and the items and augments in Match History.

// Script hashes without a name in the game files, and what they turned out to be.
export const EFFECT_SCRIPTS = new Map([
  // Unending Despair: all 2,257 hits fell while the item was held, 4.3 s apart.
  [0x01f1aaf2, { item: 2502 }],
  // Void Immolation, in both games that built it, never before it was bought.
  [0x08db76a2, { item: 223069 }],
  // Luden's Echo: 121 of 121 hits while held.
  [0x0ba5ae55, { item: 6655 }],
  // Immolate: Hollow Radiance, Sunfire Aegis, Bami's Cinder.
  [0x0ef8db75, { family: [6664, 3068, 6660] }],
  // Spellblade: Dusk and Dawn, Lich Bane, Trinity Force, Essence Reaver,
  // Iceborn Gauntlet, Bloodsong, Sheen.
  [0x086621d4, { family: [2510, 3100, 3078, 3508, 6662, 3877, 3057] }],
  [0x0377af31, { rune: 'Grasp of the Undying' }],
  // Shared by two augments. The number is also the hash of EzrealR, so it only
  // counts without a root spell, as in all recorded hits.
  [0x0d18b852, { augment: 'Twin Fire / Typhoon', ids: { 1415: 'Twin Fire', 1087: 'Typhoon' }, rootless: true }],
  // Hidden behind the ability that set them off. The first number is also a
  // placeholder on many item hits, so the root has to be the player's own spell.
  [0x05bf74f4, { augment: 'BEES!!!', ownSpell: true }],
  [0x08d2b445, { augment: 'From Downtown', ownSpell: true }]
]);

// The spell that set an item or rune effect off names the effect only in these
// families. Elsewhere it is just the trigger, sometimes even an enemy's spell.
export const TRIGGER_NAMES_EFFECT = new Set([0x0de64d7e, 0x0797a8b5, 0x0ae473a5, 0x05f29dd1, 0x020a50a1,
  0x0bc6ec11, 0x0bc6ec12, 0x07c34f11, 0x07c34f12]);

// Death's Dance stores the player's damage on its owner and deals it over time.
export const ENEMY_DEATHS_DANCE = elfHash('6333Bleed');

// Damage lent by the map or another champion.
export const LENT_DAMAGE = new Map(Object.entries({
  SRX_DragonSoulBuffHextech: 'Hextech Dragon Soul', SRX_DragonSoulBuffHextech_Primed: 'Hextech Dragon Soul',
  SRX_DragonSoulBuffInfernal: 'Infernal Dragon Soul', ElderDragonBuff: 'Elder Dragon', FeeneyPultTargeting: 'ARAM cannon landing',
  ZacRebirth: 'Zac’s blobs', LeonaSunlight: 'Leona’s Sunlight', IllaoiESpirit: 'Illaoi’s spirit', IllaoiE: 'Illaoi’s spirit',
  MilioPBuff: 'Milio’s Fired Up!', IvernE: 'Ivern’s Triggerseed', LuluPassiveMissile: 'Pix', RenataW: 'Renata’s Bailout',
  Burning: 'Jungle pet burn'
}).map(([script, label]) => [elfHash(script), label]));

// Script names newer than the generated list.
export const EXTRA_SCRIPT_NAMES = ['Augment_ARAM_SlimeTime', 'HextechGunbladeSpell'];

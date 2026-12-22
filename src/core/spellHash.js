// Damage events identify spells by the lowercase ELF hash of the spell's
// script name. Item and rune origins use an FNV-1a hash of the origin name.
export function elfHash(name) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    hash = ((hash << 4) + (code >= 65 && code <= 90 ? code + 32 : code)) >>> 0;
    const high = hash & 0xf0000000;
    if (high) hash = ((hash ^ (high >>> 24)) & ~high) >>> 0;
  }
  return hash;
}

export function fnvHash(name) {
  let hash = 0x811c9dc5;
  for (const char of name.toLowerCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  return hash;
}

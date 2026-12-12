// Item stats as League lists them in the shop tooltip. Riot's `stats` field
// leaves out haste, lethality and penetration; the tooltip has all of them.

const LABELS = Object.freeze({
  'health': 'hp',
  'ability haste': 'haste',
  'attack damage': 'ad',
  'ability power': 'ap',
  'armor': 'armor',
  'magic resist': 'mr',
  'mana': 'mana',
  'lethality': 'lethality',
  'magic penetration': 'magicPen',
  'move speed': 'moveSpeed',
  'adaptive force': 'adaptive'
});
// Shown as percentages; kept as fractions.
const PERCENT_LABELS = Object.freeze({
  'attack speed': 'attackSpeed',
  'critical strike chance': 'crit',
  'critical strike damage': 'critDamage',
  'armor penetration': 'armorPenPct',
  'magic penetration': 'magicPenPct',
  'life steal': 'lifeSteal',
  'omnivamp': 'omnivamp',
  'heal and shield power': 'healShieldPower',
  'tenacity': 'tenacity',
  'move speed': 'moveSpeedPct'
});

export function parseItemStats(description) {
  const stats = {};
  const block = /<stats>([\s\S]*?)<\/stats>/i.exec(String(description || ''))?.[1];
  if (!block) return stats;
  for (const line of block.split(/<br\s*\/?>/i)) {
    const match = /^([\d.]+)(%?)\s+(.+)$/.exec(line.replace(/<[^>]+>/g, '').trim());
    if (!match) continue;
    const value = Number(match[1]);
    const key = (match[2] ? PERCENT_LABELS : LABELS)[match[3].trim().toLowerCase()];
    if (!key || !Number.isFinite(value)) continue;
    stats[key] = (stats[key] || 0) + (match[2] ? value / 100 : value);
  }
  return stats;
}

// An effect the stat line does not describe: a named passive or active.
export function hasItemEffect(description) {
  return /<(passive|active)>/i.test(String(description || ''));
}

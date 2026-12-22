// Order of the open recommendations: what the player can act on first, most
// useful for their class. The strip on top of the cards and the Compact view
// share it.
const ORDER = {
  tank: ['defense', 'antiHeal', 'antiShield', 'offense'],
  bruiser: ['offense', 'defense', 'antiHeal', 'antiShield'],
  enchanter: ['antiHeal', 'defense', 'antiShield', 'offense'],
  other: ['offense', 'antiHeal', 'defense', 'antiShield']
};
export const GLYPHS = { offense: '⚔', antiHeal: '✚', antiShield: '⬡', defense: '⛨' };

export function sortDecisions(items, role) {
  const order = ORDER[role] ?? ORDER.other;
  const rank = (item) => (item.teammate ? 20 : item.tone === 'warn' ? 0 : 10) + order.indexOf(item.kind);
  return [...items].sort((a, b) => rank(a) - rank(b));
}

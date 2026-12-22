// The Defense card: what keeps a tank or bruiser alive longest for the next
// gold. It stays away for every other build, where the answer is damage.
import { cardMessage, defenseMessage } from './adviceText.js';
import { element, morphChildren, showItemIcon, TYPES } from './liveDom.js';
import { percentOf, whole } from './numbers.js';

const STATS = { armor: ['AR', 'Armor'], mr: ['MR', 'Magic Resist'], health: ['HP', 'Health'] };
const longer = (gain) => gain >= 0.005 ? `+${percentOf(gain)}` : '0%';
const blocks = (resist) => resist > 0 ? resist / (100 + resist) : 0;

function row(className, badge, name, detail, value, share, width) {
  const node = element('li', `damage-row defense-row ${className}`);
  const label = element('span', 'damage-row-name', name);
  if (detail) label.append(element('small', null, detail));
  const bar = element('span', 'damage-row-bar');
  const fill = element('i');
  fill.style.width = `${Math.max(1.5, Math.min(1, width) * 100)}%`;
  bar.append(fill);
  node.append(badge, label, element('span', 'damage-row-value', value), element('span', 'damage-row-share', share), bar);
  return node;
}

// What 1,000 gold of a stat is worth, next to what the player has now.
function statRow({ key, amount, gain }, { stats, best }, top) {
  const [short, name] = STATS[key];
  const now = key === 'health' ? stats.maxHealth : stats[key];
  const badge = element('span', 'damage-slot', short);
  badge.dataset.group = 'attack';
  const node = row(`stat-${key}${key === best ? ' is-best' : ''}`, badge, name, `${whole.format(now)} now, +${whole.format(amount)}`, '', longer(gain), top > 0 ? gain / top : 0);
  node.title = [`${whole.format(amount)} more ${name} costs about 1,000 gold and lets you last ${longer(gain)} longer against the damage of this game`,
    key !== 'health' && `Your ${whole.format(now)} ${name} blocks ${percentOf(blocks(now))} of ${key === 'armor' ? 'physical' : 'magic'} damage`].filter(Boolean).join('. ');
  return node;
}

function itemRow(item, top) {
  const badge = element('span', 'damage-slot', '◆');
  badge.dataset.group = 'item';
  showItemIcon(badge, item.id);
  const gives = Object.keys(STATS).filter((key) => item[key] > 0).map((key) => `${whole.format(item[key])} ${STATS[key][0]}`);
  // "Jak'Sho, The Protean" is too long for a narrow card. The tooltip has the full name.
  const node = row('group-item', badge, item.name.split(',')[0], gives.join(' · '), `${whole.format(item.gold)}g`, longer(item.gain), top > 0 ? item.gain / top : 0);
  node.title = [`${item.name}: you last ${longer(item.gain)} longer`, `${whole.format(item.gold)} gold ${item.paid >= 0.01 ? `left to pay, ${percentOf(item.paid)} already paid with your parts` : 'in total'}`,
    Object.keys(STATS).filter((key) => item[key] > 0).map((key) => `${whole.format(item[key])} ${STATS[key][1]}`).join(', ')].filter(Boolean).join(' · ');
  return node;
}

const hasGame = (state) => !!(state?.meter || state?.team || state?.penetration || state?.gold);

export function renderDefense(card, state) {
  const view = state?.defense;
  const live = !!state?.busy && !!view;
  card.classList.toggle('hidden', !view && hasGame(state));
  card.querySelector('.damage-live').classList.toggle('hidden', !live);
  card.querySelector('.damage-source').classList.toggle('hidden', !view);
  card.querySelector('.defense-body').classList.toggle('hidden', !view);
  card.querySelector('.damage-empty').classList.toggle('hidden', !!view);
  const box = card.querySelector('.damage-defense-advice');
  const message = cardMessage(state, 'defense', defenseMessage(view?.advice, live));
  box.classList.toggle('hidden', !message);
  card.querySelector('.damage-value').textContent = view?.measured ? percentOf(view.blockedShare) : '—';
  if (!view) {
    card.querySelector('.damage-rate').textContent = '';
    return;
  }
  if (message) {
    box.dataset.tone = message.tone;
    box.querySelector('strong').textContent = message.title;
    box.querySelector('span').textContent = message.text;
  }
  const { stats, split } = view;
  card.querySelector('.damage-rate').textContent = view.measured
    ? `of the ${whole.format(view.thrown)} damage enemy champions threw at you was blocked` : 'Nobody has hit you yet';

  // Before Armor and Magic Resist, so a stat you already have does not hide the damage it stops.
  for (const type of TYPES) {
    card.querySelector(`.damage-type-bar [data-type="${type}"]`).style.width = `${split[type] * 100}%`;
    card.querySelector(`.damage-type-legend [data-type="${type}"] b`).textContent = percentOf(split[type]);
  }
  const attacks = card.querySelector('.defense-attacks');
  attacks.classList.toggle('hidden', !(view.attackShare >= 0.005));
  attacks.textContent = `${percentOf(view.attackShare)} from basic attacks${view.critShare >= 0.05 ? `, ${percentOf(view.critShare)} crits` : ''}`;

  const units = [...view.units].sort((a, b) => b.gain - a.gain);
  morphChildren(card.querySelector('.defense-stats'), units.map((unit) => statRow(unit, view, units[0].gain)));
  const best = Math.max(...view.items.map((item) => item.gain), 0);
  morphChildren(card.querySelector('.defense-items'), view.items.map((item) => itemRow(item, best)));
  card.querySelector('.defense-items-head').classList.toggle('hidden', !view.items.length);
}

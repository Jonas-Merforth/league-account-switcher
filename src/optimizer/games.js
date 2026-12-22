// The Past games view: every item you bought, judged by what was known then
// and by what came after, and the build that would have fit the game best.
import { trendCharts } from './chart.js';
import { SIDES } from './live.js';
import { createSandbox } from './sandbox.js';
import { $, championIcon, clock, el, getJson, gold, itemIcon, number, percent, whole } from './ui.js';

const SHOWN = 25;
const GRADES = {
  best: { label: 'Best pick', tone: 'best' }, good: { label: 'Good', tone: 'good' }, okay: { label: 'Okay', tone: 'okay' }, poor: { label: 'Weak here', tone: 'poor' }
};
const state = { games: null, selected: null, shown: SHOWN, loadId: 0, loadedAt: 0 };

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const hour = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
const when = (time) => { const date = new Date(time); return Number.isNaN(date.getTime()) ? '' : `${day.format(date)}, ${hour.format(date)}`; };
const ordinal = (value) => `${value}${value % 100 >= 11 && value % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][value % 10] ?? 'th'}`;

const MAIN = { tank: 'defense', enchanter: 'support' };
// What an item gave, in the words of the class: damage first for most.
function gains(entry, role) {
  const main = MAIN[role] ?? 'offense';
  const sides = [main, ...['offense', 'defense', 'support'].filter((side) => side !== main)];
  const parts = sides.filter((side) => Math.abs(entry[side] ?? 0) >= 0.01).slice(0, 2).map((side) => `${whole(entry[side])} ${SIDES[side].noun}`);
  return parts.length ? parts.join(' and ') : 'hardly anything';
}

function purchaseRow(entry, role) {
  const grade = GRADES[entry.grade];
  const lines = [];
  if (entry.then) {
    const { rank, of, own, best } = entry.then;
    if (rank === 1) lines.push(`The best of ${of} items at that moment: ${gains(own, role)}.`);
    else {
      lines.push(`${ordinal(rank)} of ${of} items at that moment: ${gains(own, role)} for ${gold(own.cost)}.`);
      if (entry.grade !== 'best') lines.push(`${best.name} would have given ${gains(best, role)} for ${gold(best.cost)}.`);
      else lines.push(`${best.name} was only slightly ahead.`);
    }
  } else {
    lines.push(`Too early to judge by your fights.${entry.site ? ` ${percent(entry.site.pickRate)} of players build it, ${percent(entry.site.winRate)} win rate.` : ''}`);
  }
  if (entry.after) {
    const { share, best, minutes } = entry.after;
    const span = `the ${minutes} minutes after`;
    if (share >= 0.93) lines.push(`Looking back at ${span}, it was the right call.`);
    else if (entry.then && share - entry.then.share > 0.1) lines.push(`It turned out better than it looked: ${Math.round(share * 100)}% of the best item, ${best.name}, over ${span}.`);
    else lines.push(`Looking back at ${span}, ${best.name} would have helped most.`);
  }
  if (entry.then && entry.grade === 'poor' && entry.site?.pickRate >= 25) lines.push(`Many players build it (${percent(entry.site.pickRate)}), so part of its value may be something numbers do not show.`);
  return el('li', { class: 'bought' }, [
    el('span', { class: 'bought-time', text: clock(entry.completedAt) }),
    itemIcon(entry.id, 40, entry.name),
    el('div', { class: 'bought-text' }, [
      el('p', { class: 'bought-name' }, [el('b', { text: entry.name }), grade ? el('span', { class: `grade ${grade.tone}`, text: grade.label }) : el('span', { class: 'grade', text: 'Not judged' })]),
      ...lines.map((text) => el('p', { text }))
    ])
  ]);
}

const buildIcons = (steps) => el('span', { class: 'build-icons' }, steps.map((step) => itemIcon(step.id, 36, step.name)));

function wholeCard(review) {
  const fit = review.whole;
  if (!fit?.best) return null;
  const { best, mine, ahead } = fit;
  const main = MAIN[fit.role] ?? 'offense';
  const lead = ahead ? ['offense', 'defense', 'support'].filter((side) => Math.abs(ahead[side] ?? 0) >= 0.02)
    .sort((a, b) => Number(b === main) - Number(a === main)).map((side) => `${whole(ahead[side])} ${SIDES[side].noun}`) : [];
  return el('section', { class: 'card' }, [
    el('header', { class: 'card-head' }, el('div', {}, [el('h2', { text: 'Best build for this game' }),
      el('p', { class: 'sub', text: review.rough ? 'Rough: this game was saved before the app kept item details, so your own stats are typical ones.'
        : 'Judged by the whole game, with what you know now.' })])),
    el('dl', { class: 'builds' }, [
      el('dt', { text: 'Best' }), el('dd', {}, buildIcons(best.steps)),
      mine && el('dt', { text: 'Yours' }), mine && el('dd', {}, buildIcons(mine.steps))
    ]),
    el('p', { class: 'foot', text: `${best.steps.map((step) => step.name).join(', ')}.${lead.length ? ` Next to your items: ${lead.join(', ')}.` : mine ? ' Your items were about as good.' : ''}` })
  ]);
}

function sandboxCard(review) {
  if (!review.sandbox) return null;
  const root = el('div');
  createSandbox(root, { game: review.id }).update({ owned: review.sandbox, mode: review.mode, plan: review.whole?.best && [review.whole.boots, ...review.whole.best.steps.map((step) => step.id)].filter(Boolean) });
  return el('section', { class: 'card' }, [
    el('header', { class: 'card-head' }, el('div', {}, [el('h2', { text: 'What if' }), el('p', { class: 'sub', text: 'Try another build against everything that happened in this game.' })])),
    root
  ]);
}

function threatCard(review) {
  if (!review.whole) return null;
  const { incoming, targets } = review.whole;
  const parts = [['physical', 'Physical'], ['magic', 'Magic'], ['true', 'True']].filter(([key]) => incoming[key] >= 0.005);
  return el('section', { class: 'card' }, [
    el('header', { class: 'card-head' }, el('div', {}, [el('h2', { text: 'Who you were up against' }), el('p', { class: 'sub', text: 'What was thrown at you, and how tough they were at the end.' })])),
    el('div', { class: 'split-bar' }, parts.map(([key]) => el('i', { class: key, barWidth: `${(incoming[key] * 100).toFixed(1)}%` }))),
    el('p', { class: 'legend' }, parts.map(([key, label]) => el('span', {}, [el('i', { class: `key ${key}` }), document.createTextNode(`${label} ${Math.round(incoming[key] * 100)}%`)]))),
    el('ul', { class: 'foes' }, targets.map((target) => {
      const attacker = incoming.attackers.find((entry) => entry.name === target.name);
      return el('li', {}, [championIcon(target.name, 28), el('b', { text: target.name }),
        el('span', { class: 'muted', text: `${number.format(target.armor)} Armor, ${number.format(target.mr)} Magic Resist, ${number.format(target.maxHealth)} Health${target.estimated ? ' (estimated)' : ''}` }),
        el('span', { class: 'foe-share', text: `${Math.round((attacker?.share ?? 0) * 100)}% of what hit you` })]);
    }))
  ]);
}

function renderReview(review) {
  const facts = [review.modeLabel, when(review.startedAt), review.duration ? clock(review.duration) : null].filter(Boolean).join(' \u00b7 ');
  const marks = review.purchases.map((entry) => ({ time: entry.completedAt, id: entry.id, name: entry.name }));
  const charts = trendCharts(review.points, marks);
  const miss = review.purchases.find((entry) => entry.id === review.miss);
  $('review').replaceChildren(...[
    el('header', { class: 'review-head' }, [championIcon(review.champion.name, 48),
      el('div', {}, [el('h2', { text: review.champion.name }), el('p', { class: 'sub', text: facts })]),
      review.win !== null && el('span', { class: `outcome ${review.win ? 'win' : 'loss'}`, text: review.win ? 'Victory' : 'Defeat' })]),
    review.value !== null && el('p', { class: 'headline' }, [el('strong', { text: `${Math.round(review.value * 100)}%` }),
      el('span', { text: ` of what the best item would have given you, on average over ${review.judged} ${review.judged === 1 ? 'item' : 'items'}.${miss ? ` The biggest difference: ${miss.name}.` : ''}` })]),
    review.purchases.length > 0 && el('section', { class: 'card' }, [
      el('header', { class: 'card-head' }, el('div', {}, [el('h2', { text: 'Your items' }),
        el('p', { class: 'sub', text: 'Judged by the fights before you decided for each one, then by the fights after it.' })])),
      el('ol', { class: 'purchases' }, review.purchases.map((entry) => purchaseRow(entry, review.whole?.role)))
    ]),
    wholeCard(review), sandboxCard(review), threatCard(review),
    charts.length > 0 && el('section', { class: 'card' }, [
      el('header', { class: 'card-head' }, el('div', {}, [el('h2', { text: 'How the game moved' }), el('p', { class: 'sub', text: 'Your finished items are marked along the bottom.' })])),
      el('div', { class: 'trends' }, charts)
    ])
  ].filter(Boolean));
}

function message(text, error = false) {
  $('gamesMessage').textContent = text;
  $('gamesMessage').dataset.state = error ? 'error' : '';
  $('gamesMessage').classList.toggle('hidden', !text);
}

async function openGame(id) {
  state.selected = id;
  renderList();
  const loadId = ++state.loadId;
  $('review').classList.add('loading');
  message('');
  try {
    const review = await getJson(`/api/review?game=${encodeURIComponent(id)}`);
    if (loadId !== state.loadId) return;
    renderReview(review);
  } catch (error) {
    if (loadId !== state.loadId) return;
    $('review').replaceChildren();
    message(error.message, true);
  }
  $('review').classList.remove('loading');
}

function renderList() {
  const { games, selected, shown } = state;
  $('gamesList').replaceChildren(...games.slice(0, shown).map((game) => el('li', {}, el('button', { type: 'button', class: 'game-row',
    'aria-current': game.id === selected ? 'true' : null, on: { click: () => void openGame(game.id) } }, [
    championIcon(game.champion, 32),
    el('span', {}, [el('b', { text: game.champion }), el('small', { text: `${when(game.startedAt)}${game.detail ? '' : ' \u00b7 totals only'}` })])
  ]))), games.length > shown && el('li', {}, el('button', { type: 'button', class: 'link', text: `Show older games (${games.length - shown})`,
    on: { click: () => { state.shown += SHOWN; renderList(); } } })) || '');
}

// Reads the list when the view opens, and again once a game may have ended.
export async function openGames(force = false) {
  if (state.games && !force && Date.now() - state.loadedAt < 60_000) return;
  if (!state.games) message('Loading your saved games\u2026');
  try {
    state.games = (await getJson('/api/games')).games;
    state.loadedAt = Date.now();
  } catch (error) { message(error.message, true); return; }
  if (!state.games.length) { message('No saved games yet. Games are saved while tracking is on in Live Stats.'); return; }
  message('');
  renderList();
  if (!state.selected) await openGame((state.games.find((game) => game.detail) ?? state.games[0]).id);
}

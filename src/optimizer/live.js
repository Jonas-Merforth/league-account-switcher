// The Live game view: what to buy next and why.
import { trendCharts } from './chart.js';
import { forgetPick, watchPick } from './alerts.js';
import { createSandbox } from './sandbox.js';
import { $, championIcon, el, gold, itemIcon, laneLabel, number, percent, redraw, shared, signed, whole } from './ui.js';

export const SIDES = {
  offense: { title: 'Damage', noun: 'damage', best: 'Best damage item', sub: 'How much more damage your hits would have dealt.' },
  defense: { title: 'Staying alive', noun: 'time alive', best: 'Best item to stay alive', sub: 'How much more damage it would take to kill you.' },
  support: { title: 'For your team', noun: 'healing and shields', best: 'Best item for your team', sub: 'How much more healing and shielding your team would have got.' }
};
// A big monitor has room for more rows.
const shownRows = () => (window.innerWidth >= 1700 ? 10 : 6);
const expanded = { first: false, second: false };
let sandbox = null;
// Rows the player opened stay open while the numbers move.
const opened = new Set();

// Tanks and healers read their own side first. It only changes with the class,
// so the cards keep their place while the marked one moves.
export function sideOrder(view) {
  if (view.role === 'enchanter' && view.picks.support) return ['support', 'defense'];
  return view.role === 'tank' || (view.front && view.role !== 'bruiser') ? ['defense', 'offense'] : ['offense', 'defense'];
}

export function siteLine(site, counter) {
  if (!site) return counter ? `Rarely built on your champion. ${counter}.` : 'Rarely built on your champion';
  return `${percent(site.pickRate)} of players build it, ${percent(site.winRate)} win rate`;
}

function shoppingLine(pick) {
  const { shopping } = pick;
  if (!shopping) return null;
  if (shopping.complete) {
    return el('p', { class: 'shop ready' }, [el('b', { text: 'You can buy it now.' }),
      document.createTextNode(shopping.left >= 50 ? ` ${gold(shopping.left)} left over.` : '')]);
  }
  if (shopping.noSlot && !shopping.buy.length) {
    return el('p', { class: 'shop' }, [document.createTextNode(shopping.missing > 0 ? `${gold(shopping.missing)} to go, and all six slots are full.`
      : 'You have the gold, but all six slots are full.')]);
  }
  if (!shopping.buy.length) {
    return el('p', { class: 'shop' }, [document.createTextNode(`${gold(shopping.missing)} to go. Nothing for it fits your gold and slots yet, so save up.`)]);
  }
  const names = shopping.names || [];
  return el('p', { class: 'shop' }, [
    el('span', { class: 'shop-label', text: 'Buy now' }),
    ...shopping.buy.map((id, index) => el('span', { class: 'shop-item' }, [itemIcon(id, 22), el('b', { text: names[index] || '' })])),
    el('span', { class: 'shop-rest', text: `${gold(shopping.cost)}, then ${gold(Math.max(0, pick.remainingCost - shopping.cost))} to go` })
  ]);
}

function markText(mark, view) {
  if (mark.why === 'deaths' && mark.deaths) {
    const { count, minutes, attacker, attackerShare, school, schoolShare } = mark.deaths;
    const from = attackerShare >= 0.5 ? `${Math.round(attackerShare * 100)}% of it to ${attacker}` : `${Math.round(schoolShare * 100)}% of it to ${school} damage`;
    return `You died ${count} times in the last ${minutes} minutes, ${from}. Staying alive pays off more right now.`;
  }
  if (mark.why === 'better') return mark.side === 'defense' ? 'For your build, staying alive longer is worth more right now.' : 'For your build, damage is worth more right now.';
  if (mark.why === 'class' && view.role === 'tank') return 'Your team needs you alive the longest.';
  return null;
}

export function pickCard(pick, side, view) {
  const meta = SIDES[side];
  if (!pick) {
    const { sample } = view;
    const short = side === 'defense' ? sample.taken < sample.minTaken : sample.dealt < sample.minDealt;
    const [have, need] = side === 'defense' ? [sample.taken, sample.minTaken] : [sample.dealt, sample.minDealt];
    return [el('header', { class: 'pick-head' }, el('span', { class: 'pick-side', text: meta.title })),
      el('p', { class: 'pick-empty', text: short
        ? `Not enough fighting yet: ${number.format(have)} of ${number.format(need)} damage ${side === 'defense' ? 'taken from' : 'dealt to'} champions.`
        : 'Nothing here is clearly worth buying right now.' })];
  }
  const { mark } = view.picks;
  const marked = mark?.side === side;
  const why = marked ? markText(mark, view) : null;
  return [
    el('header', { class: 'pick-head' }, [el('span', { class: 'pick-side', text: meta.title }), marked && el('span', { class: 'buy-tag', text: 'Buy this' })]),
    el('div', { class: 'pick-main' }, [
      itemIcon(pick.id, 56, pick.name),
      el('div', { class: 'pick-name' }, [
        el('h2', { text: pick.name }),
        el('p', { class: 'pick-cost' }, [el('span', { class: 'cost', text: gold(pick.remainingCost) }),
          pick.remainingCost < pick.cost && el('span', { class: 'muted', text: ` left of ${gold(pick.cost)}` })])
      ]),
      el('p', { class: 'pick-gain' }, [el('strong', { text: whole(pick.gain) }), el('span', { text: meta.noun })])
    ]),
    why && el('p', { class: 'pick-why strong', text: why }),
    ...pick.reasons.map((text) => el('p', { class: 'pick-why', text })),
    shoppingLine(pick),
    el('p', { class: 'pick-site', text: `${siteLine(pick.site, pick.counter)}${pick.partial ? ' \u00b7 \u2248 one effect is not fully counted' : ''}` }),
    ...view.hints.filter((hint) => hint.side === side).slice(0, 1).map((hint) => el('p', { class: 'pick-hint' }, [el('span', { class: 'chip soon', text: 'Better soon' }),
      document.createTextNode(` ${hint.name}${hint.takesOver ? ' may take over' : ''}: ${hint.because}.`)])),
    ...view.notes.filter((note) => note.side === side).map((note) => el('p', { class: 'pick-note', text: note.text }))
  ];
}

const chips = (row) => [
  row.counter && el('span', { class: 'chip counter', text: row.counter,
    title: row.site ? null : 'Rarely built on this champion. Listed because it answers something specific.' }),
  row.partial && el('span', { class: 'chip est', text: '\u2248', title: 'Has an effect that is not fully counted. The numbers cover its stats and the part that is.' })
];

const PARTS = { stats: 'Stats', pen: 'Penetration', effects: 'Effects' };

function rankRow(row, side, { top, picked, hint }) {
  const value = row[side];
  const parts = Object.entries(value.parts).filter(([, amount]) => Math.abs(amount) >= 0.005).map(([key, amount]) => `${PARTS[key]} ${signed(amount)}`);
  const key = `${side}-${row.id}`;
  const detail = el('div', { class: `rank-detail${opened.has(key) ? '' : ' hidden'}` }, [
    el('p', { text: `${gold(row.remainingCost)}${row.remainingCost < row.cost ? ` left of ${gold(row.cost)}` : ''} \u00b7 ${siteLine(row.site, row.counter)}${row.matchup ? ` \u00b7 ${percent(row.matchup.winRate)} against your lane opponent (${number.format(row.matchup.games)} games)` : ''}` }),
    parts.length > 0 && el('p', { text: `Where it comes from: ${parts.join(', ')}` }),
    row.utility.length > 0 && el('p', { text: `Also: ${row.utility.join(', ')}` }),
    value.targets?.length > 0 && el('ul', { class: 'targets' }, value.targets.filter((target) => target.share >= 0.03).map((target) =>
      el('li', {}, [el('span', { text: target.name }), el('b', { text: whole(target.gain) }), el('span', { class: 'muted', text: `${Math.round(target.share * 100)}% of your damage` })])))
  ]);
  const button = el('button', { type: 'button', class: 'rank-row', 'data-key': key, 'aria-expanded': String(opened.has(key)), on: { click: () => {
    const open = !detail.classList.toggle('hidden');
    if (open) opened.add(key); else opened.delete(key);
    button.setAttribute('aria-expanded', String(open));
  } } }, [
    itemIcon(row.id, 32),
    el('span', { class: 'rank-name' }, [
      el('span', { class: 'rank-title' }, [el('b', { text: row.name }), ...chips(row), hint && el('span', { class: 'chip soon', text: 'Better soon', title: hint.because })]),
      el('small', { text: `${whole(value.gain)} for ${gold(row.remainingCost)}${row.site ? ` \u00b7 ${percent(row.site.winRate)} win \u00b7 ${percent(row.site.pickRate)} pick` : ''}` })
    ]),
    el('span', { class: 'rank-value' }, [
      el('b', { text: signed(value.perGold) }),
      el('span', { class: 'bar' }, el('i', { barWidth: `${Math.max(2, Math.min(100, value.perGold / top * 100)).toFixed(1)}%` }))
    ])
  ]);
  return el('li', { class: picked ? 'picked' : null }, [button, detail]);
}

function renderRank(slot, side, view) {
  const base = slot === 'first' ? 'rankFirst' : 'rankSecond';
  $(`${base}Title`).textContent = SIDES[side].title;
  const rows = view.items.filter((row) => row[side] && row[side].perGold !== null && row[side].gain >= 0.005 && !row.owned && !row.blockedBy)
    .sort((a, b) => b[side].perGold - a[side].perGold);
  const blocked = view.items.filter((row) => row.blockedBy);
  $(base).classList.toggle('hidden', !rows.length);
  $(`${base}Sub`).textContent = rows.length ? `${SIDES[side].sub} Sorted by gain per 1,000 gold.` : '';
  const limit = shownRows();
  const shown = expanded[slot] ? rows : rows.slice(0, limit);
  const picked = view.picks[side]?.id;
  const hints = new Map(view.hints.filter((hint) => hint.side === side).map((hint) => [hint.id, hint]));
  redraw($(`${base}List`), { shown, picked, more: rows.length, open: expanded[slot], blocked, hints: [...hints.keys()] }, () => [
    ...shown.map((row) => rankRow(row, side, { top: rows[0][side].perGold, picked: row.id === picked, hint: hints.get(row.id) })),
    ...(expanded[slot] ? blocked.map((row) => el('li', { class: 'blocked' }, el('div', { class: 'rank-row' }, [itemIcon(row.id, 32),
      el('span', { class: 'rank-name' }, [el('span', { class: 'rank-title' }, el('b', { text: row.name })), el('small', { text: `Not possible together with ${row.blockedBy}` })])]))) : []),
    rows.length > limit && el('li', { class: 'more' }, el('button', { type: 'button', class: 'link', text: expanded[slot] ? 'Show fewer' : `Show all ${rows.length}`,
      on: { click: () => { expanded[slot] = !expanded[slot]; renderRank(slot, side, view); } } }))
  ]);
}

function gains(entry) {
  return ['offense', 'defense', 'support'].filter((side) => (entry[side] ?? 0) >= 0.005 || (entry[side] ?? 0) <= -0.005)
    .map((side) => `${whole(entry[side])} ${SIDES[side].noun}`).join(', ');
}

function renderPlan(view) {
  const { plan, swap, full, slots } = view;
  $('planCard').classList.toggle('hidden', !plan && !full);
  redraw($('plan'), { plan, swap, full, slots }, () => [
    plan && el('ol', { class: 'plan' }, plan.steps.map((step) => el('li', {}, [
      itemIcon(step.id, 40, step.name),
      el('div', {}, [el('b', { text: step.name }), el('small', { text: gold(step.cost) }), el('small', { text: gains(step) })])
    ]))),
    plan && plan.steps.length > 1 && el('p', { class: 'foot', text: `Together: ${gains(plan)} for ${gold(plan.cost)}.` }),
    full && !swap && !plan && el('p', { class: 'empty', text: 'All six slots are full, and no swap is clearly better right now.' }),
    swap && el('div', { class: 'swap' }, [
      el('span', { class: 'swap-label', text: 'Swap' }),
      el('span', { class: 'swap-item' }, [itemIcon(swap.sell, 32), el('span', {}, [el('small', { text: 'Sell' }), el('b', { text: swap.sellName })])]),
      el('span', { class: 'arrow', text: '\u2192', 'aria-hidden': 'true' }),
      el('span', { class: 'swap-item' }, [itemIcon(swap.buy, 32), el('span', {}, [el('small', { text: 'Buy' }), el('b', { text: swap.buyName })])]),
      el('p', { text: `${gains(swap)} for ${gold(swap.net)} after selling.${swap.special ? ` You give up: ${swap.special}.` : ''}` })
    ])
  ]);
}

function renderEnemies(view) {
  const { enemies } = view;
  $('enemyCard').classList.toggle('hidden', !enemies.length);
  const share = (value) => `${Math.round(value * 100)}%`;
  redraw($('enemies'), enemies, () => enemies.map((enemy) => el('li', { class: enemy.dead ? 'dead' : null }, [
    championIcon(enemy.name, 34),
    el('div', { class: 'squad-main' }, [
      el('p', { class: 'squad-name' }, [el('b', { text: enemy.name }), el('span', { class: 'squad-items' }, enemy.items.map((id) => itemIcon(id, 20)))]),
      el('p', { class: 'squad-stats', text: enemy.armor === null ? 'Not fought yet'
        : `${number.format(enemy.armor)} Armor \u00b7 ${number.format(enemy.mr)} Magic Resist \u00b7 ${number.format(enemy.maxHealth)} Health${enemy.estimated ? ' (estimated)' : ''}` }),
      (enemy.taken > 0 || enemy.dealt > 0) && el('p', { class: 'squad-stats', text: `Deals ${share(enemy.taken)} of what hits you, takes ${share(enemy.dealt)} of your damage` })
    ]),
    enemy.next.length > 0 && el('div', { class: 'squad-next' }, [el('small', { text: 'Next' }), ...enemy.next.map((item) =>
      el('span', { title: `${item.name}${item.started ? ', already started' : ''}` }, [itemIcon(item.id, 26, item.name), el('small', { text: share(item.chance) })]))])
  ])));
}

function renderTeam(view) {
  const { team } = view;
  $('teamCard').classList.toggle('hidden', !team.length);
  redraw($('team'), team, () => team.map((mate) => el('li', { class: mate.dead ? 'dead' : null }, [
    championIcon(mate.name, 34),
    el('div', { class: 'squad-main' }, [
      el('p', { class: 'squad-name' }, [el('b', { text: mate.name }), el('span', { class: 'squad-items' }, mate.items.map((id) => itemIcon(id, 20)))]),
      el('p', { class: 'squad-stats', text: mate.pick ? mate.pick.reasons.join(' ') : mate.note })
    ]),
    mate.pick && el('div', { class: 'mate-pick' }, [itemIcon(mate.pick.id, 32, mate.pick.name), el('div', {}, [el('b', { text: mate.pick.name }),
      el('small', { text: `${mate.pick.gain === null ? '' : `about ${whole(mate.pick.gain)} ${SIDES[mate.pick.side].noun}, `}${gold(mate.pick.cost)}` })])])
  ])));
}

function renderTrends(view) {
  const points = view.trend || [];
  $('trendCard').classList.toggle('hidden', points.length < 5);
  redraw($('trends'), points.length < 5 ? null : points.at(-1).t, () => trendCharts(points));
}

// Before there is enough fighting, what most players buy next is the best answer.
function usualNext(view) {
  const bought = view.items.filter((row) => row.owned).length;
  return view.items.filter((row) => row.site && !row.owned && !row.blockedBy && row.site.slot === bought + 1)
    .sort((a, b) => b.site.pickRate - a.site.pickRate).slice(0, 3);
}

export function renderLive() {
  const { live, analysis } = shared;
  const message = $('liveMessage');
  const say = (text, state = '') => {
    message.textContent = text;
    message.dataset.state = state;
    message.classList.toggle('hidden', !text);
  };
  const view = live.inGame && analysis?.ready && analysis.champion.id === live.me?.championId ? analysis : null;
  $('liveContent').classList.toggle('hidden', !view);
  if (!live.inGame) {
    forgetPick();
    opened.clear();
    // The next game starts with its own build in the sandbox.
    sandbox = null;
  }
  if (!live.inGame) return say('No game is running. This page wakes up by itself when your match starts.');
  if (!view) return say('Reading your game\u2026');
  const [first, second] = sideOrder(view);
  const measured = view.tracking && (view.picks[first] || view.picks[second]);
  if (measured) say('');
  else say(view.tracking ? `Not enough fighting yet to compare items: ${number.format(view.sample.dealt)} of ${number.format(view.sample.minDealt)} damage to champions.`
    : 'Tracking is off, so items cannot be measured. Turn it on in the app under Live Stats.', 'wait');
  $('usual').classList.toggle('hidden', !!measured);
  $('measured').classList.toggle('hidden', !measured);
  if (!measured) {
    const usual = usualNext(view);
    redraw($('usualList'), usual, () => usual.map((row) => el('li', {}, [itemIcon(row.id, 40, row.name),
      el('div', {}, [el('b', { text: row.name }), el('small', { text: gold(row.remainingCost) }), el('small', { text: `${percent(row.site.pickRate)} build it here, ${percent(row.site.winRate)} win rate` })])])));
    if (!usual.length) $('usual').classList.add('hidden');
    return undefined;
  }
  for (const [node, side] of [[$('pickFirst'), first], [$('pickSecond'), second]]) {
    const pick = view.picks[side];
    if (pick?.shopping) pick.shopping.names = pick.shopping.buy.map((id) => view.names?.[id] || '');
    node.classList.toggle('marked', view.picks.mark?.side === side);
    redraw(node, { pick, side, mark: view.picks.mark, notes: view.notes, hints: view.hints, sample: pick ? null : view.sample }, () => pickCard(pick, side, view));
  }
  watchPick(view, live.me.championId);
  renderPlan(view);
  renderEnemies(view);
  renderTeam(view);
  sandbox ??= createSandbox($('sandbox'));
  sandbox.update({ owned: view.owned, mode: shared.live.mode, plan: view.plan?.build });
  renderTrends(view);
  renderRank('first', first, view);
  renderRank('second', second, view);
  return undefined;
}

export function liveLabel(live) {
  return ['Live', live.me?.name, live.mode === 'aram' ? live.modeLabel : laneLabel(live.me?.lane)];
}

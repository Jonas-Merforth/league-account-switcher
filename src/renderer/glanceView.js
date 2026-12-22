import { shortAdviceList } from './adviceText.js';
import { allyBoard, championDamage, enemyBoard, goldBoard, goldStanding, healingBoard, latestFight, placeBoard, steadyOrder, teamDamage, teamSupport, topSources } from './glanceModel.js';
import { BOARD_HEIGHTS, boardOrder, planGlance } from './glancePlan.js';
import { championBadge, element, morphChildren, showItemIcon, TYPES } from './liveDom.js';
import { ordinal, percentOf, short, signedGold, signedShort, whole } from './numbers.js';
import { objectiveNodes } from './objectivesView.js';

// The Compact view: what to do next, four numbers and as many boards as the
// window has room for, all on one screen. glancePlan.js decides which ones.
// Every number comes from the same data as the cards.
const FRONTLINE = new Set(['tank', 'bruiser']);
// Smaller leads than this are within the error of an estimate.
const LANE_NOISE = 150;
const TEAM_NOISE = 300;
// Below these the "Heals" and "Shields" notes are not worth the space.
const NOTE_SHARE = 0.2;

// Which four numbers, and in which order. It depends on the class only, so
// every number keeps its place for the whole game.
const TILES = {
  tank: ['hits', 'soak', 'gold', 'fight'],
  bruiser: ['hits', 'damage', 'gold', 'fight'],
  enchanter: ['support', 'hits', 'gold', 'fight'],
  other: ['damage', 'fight', 'gold', 'hits']
};
const GLYPHS = { attack: 'AA', item: '◆', augment: '✦', rune: '◈', summoner: '✶', other: '•' };
const orders = new Map();
let plan = null;
let planned = '';

const span = (className, text) => element('span', className, text);

function typeBar(types, width = 1) {
  const bar = span('glance-bar');
  const fill = span('glance-fill');
  fill.style.width = `${Math.max(0, Math.min(1, width)) * 100}%`;
  const sum = TYPES.reduce((total, type) => total + Math.max(0, types?.[type] || 0), 0);
  // Before the first confirmed totals the type is not known yet.
  if (!(sum > 0)) fill.classList.add('is-plain');
  for (const type of TYPES) {
    const value = Math.max(0, types?.[type] || 0);
    if (!(value > 0)) continue;
    const part = element('i');
    part.dataset.type = type;
    part.style.width = `${(value / sum) * 100}%`;
    fill.append(part);
  }
  bar.append(fill);
  return bar;
}

function plainBar(width) {
  const bar = span('glance-bar');
  const fill = span('glance-fill is-plain');
  fill.style.width = `${Math.max(0, Math.min(1, width)) * 100}%`;
  bar.append(fill);
  return bar;
}

function mainType(types) {
  const sum = TYPES.reduce((total, type) => total + (types?.[type] || 0), 0);
  if (!(sum > 0)) return null;
  const type = TYPES.reduce((best, next) => (types[next] || 0) > (types[best] || 0) ? next : best);
  return { type, share: types[type] / sum };
}

function step(decision, { title, text }) {
  const node = element('button', 'glance-step');
  node.type = 'button';
  node.dataset.card = decision.card;
  if (decision.view) node.dataset.view = decision.view;
  node.dataset.tone = decision.tone;
  node.title = [decision.title, decision.text, decision.detail, decision.tip].filter(Boolean).join('\n');
  const icon = span('glance-step-icon', decision.glyph || '•');
  showItemIcon(icon, decision.buy?.id);
  const body = span('glance-step-body');
  body.append(element('strong', null, title), element('span', null, text));
  node.append(icon, body);
  return node;
}

// Until the first hit nothing is wrong, there is only nothing to show yet.
const noNumbers = (state, live) => live && /^Waiting/.test(state.meterStatus || 'Waiting') ? 'No hits yet' : 'No damage data';
const whyNot = (state) => /^Waiting for decoded damage/.test(state.meterStatus || '') ? 'Your numbers start with the first hit on a champion.' : state.meterStatus;

function tile(label, value, detail, { tone, place, title, more, extra } = {}) {
  const box = element('div', 'glance-tile');
  if (title) box.title = title;
  const strong = element('strong', null, value);
  if (tone) strong.dataset.tone = tone;
  if (tone === 'name' && value.length > 10) strong.classList.add('is-long');
  if (place) strong.dataset.place = String(place);
  const small = span('glance-detail', detail || ' ');
  // Room for this only in wide tiles.
  if (more) small.append(span('glance-more', ` · ${more}`));
  box.append(typeof label === 'string' ? span('glance-label', label) : label, strong, small);
  if (extra) box.append(extra);
  return box;
}

function lead(diff, estimated, noise) {
  if (diff === 0 || (estimated && Math.abs(diff) < noise)) return { text: 'Even', tone: null };
  return { text: signedShort(diff), tone: diff > 0 ? 'good' : 'bad' };
}

// Everything that hit you in a fight, biggest first. What is no champion is one entry.
function attackers(taken) {
  if (!taken) return [];
  const others = taken.others > 0 ? [{ name: 'Minions, turrets & monsters', amount: taken.others, share: taken.others / taken.all, others: true }] : [];
  return [...taken.rows, ...others].sort((a, b) => b.amount - a.amount);
}

const DRAW = {
  damage(state) {
    const damage = teamDamage(state);
    if (!damage?.place) return tile('Your damage', state?.meter?.total?.total > 0 ? short(state.meter.total.total) : '—', 'to champions');
    return tile('Your damage', ordinal(damage.place), `${percentOf(damage.share)} of team`, { place: damage.place, more: short(damage.amount),
      title: `${whole.format(damage.amount)} champion damage, ${ordinal(damage.place)} of ${damage.of} on your team` });
  },
  gold(state) {
    const gold = goldStanding(state);
    if (!gold) return tile('Gold lead', '—');
    const team = lead(gold.diff, gold.estimated, TEAM_NOISE);
    const spare = gold.unspent != null ? `${whole.format(gold.unspent)}g ${state.busy ? 'to spend' : 'unspent'}` : '';
    const title = [gold.lane && `You ${signedGold(gold.lane.diff)} against ${gold.lane.name}`, `Your team ${signedGold(gold.diff)}`, gold.unspent != null && `${whole.format(gold.unspent)} unspent`,
      gold.richest && `Richest enemy: ${gold.richest.name} ${whole.format(gold.richest.gold)}`].filter(Boolean).join(' · ');
    // Rift: your lane first. Without lanes only the team lead means something.
    if (gold.lane) {
      const lane = lead(gold.lane.diff, gold.lane.estimated, LANE_NOISE);
      const { name } = gold.lane;
      const label = span('glance-label', name.length > 6 ? null : 'Gold ');
      // Next to a long name there is only room for the word in wide tiles.
      if (name.length > 6) label.append(span('glance-more', 'Gold '));
      label.append(`vs ${name}`);
      return tile(label, lane.text, `team ${team.text.replace('Even', 'even')}`, { tone: lane.tone, title, more: spare });
    }
    return tile('Team gold', team.text, spare, { tone: team.tone, title });
  },
  fight(state) {
    const fight = latestFight(state);
    if (!fight) return tile('Last fight', '—', 'no fight yet');
    const [top] = attackers(fight.taken);
    if (fight.died && top) {
      const main = top.others ? null : mainType(fight.taken.types);
      return tile('Last death', top.others ? 'Turrets, minions' : top.name, `${percentOf(top.share)} of ${short(fight.taken.all)}`, { tone: 'name', more: main && `mostly ${main.type}`,
        title: `${top.name} dealt ${whole.format(top.amount)} of the ${whole.format(fight.taken.all)} damage you took. You dealt ${whole.format(fight.dealt)}.` });
    }
    return tile(fight.active ? 'This fight' : 'Last fight', short(fight.dealt), fight.taken ? `${short(fight.taken.all)} taken` : 'dealt',
      { more: fight.duration >= 1 && `${Math.round(fight.duration)} s`, title: `You dealt ${whole.format(fight.dealt)}${fight.taken ? ` and took ${whole.format(fight.taken.all)}` : ''}` });
  },
  hits(state) {
    const taken = championDamage(state?.incoming);
    const main = mainType(taken?.types);
    if (!main) return tile('Hits you', '—', 'no hits yet');
    const blocked = state?.defense?.measured ? `you block ${percentOf(state.defense.blockedShare)}` : `${short(taken.total)} taken`;
    return tile('Hits you', percentOf(main.share), main.type === 'true' ? 'true damage' : main.type, { tone: main.type, more: blocked, extra: typeBar(taken.types),
      title: `Enemy champions dealt ${whole.format(taken.total)} damage to you: ${TYPES.filter((type) => taken.types[type] > 0).map((type) => `${percentOf(taken.types[type] / taken.total)} ${type}`).join(', ')}` });
  },
  soak(state) {
    // The same figure as in the team list. Health lost in fights stands in before the first totals.
    const row = teamDamage(state)?.rows.find((entry) => entry.you && entry.soak != null);
    const me = row ? { share: row.soak, taken: row.taken } : allyBoard(state).find((entry) => entry.you);
    return me ? tile('You soak', percentOf(me.share), 'of hits on team', { more: short(me.taken), title: `Your share of the damage your team takes. You took ${whole.format(me.taken)}.` }) : DRAW.damage(state);
  },
  support(state) {
    const support = teamSupport(state);
    return support ? tile('Heal + shield', short(support.amount), `${ordinal(support.place)} on your team`, { place: support.place,
      title: `${whole.format(support.healing)} healing and ${whole.format(support.shields)} shields for teammates` }) : tile('Heal + shield', '—', 'for teammates');
  }
};

// One table: a title row and lines of cells. `columns` is the class that sets the widths.
function board(id, label, columns, head, lines) {
  const box = element('div', `glance-board glance-${id} ${columns}`);
  box.style.flexGrow = String(BOARD_HEIGHTS[id]);
  box.setAttribute('role', 'table');
  box.setAttribute('aria-label', label);
  const top = element('div', 'glance-row glance-head');
  top.append(...head.map(([text, title]) => {
    const cell = span(null, text);
    cell.setAttribute('role', 'columnheader');
    if (title) cell.title = title;
    return cell;
  }));
  box.append(top, ...lines);
  for (const row of box.children) {
    row.setAttribute('role', 'row');
    if (row !== top) for (const cell of row.children) cell.setAttribute('role', 'cell');
  }
  return box;
}

function line(className, cells, title) {
  const row = element('div', `glance-row ${className}`);
  row.append(...cells.filter(Boolean));
  if (title) row.title = title;
  return row;
}

function nameCell(row, tags = [], badge = championBadge(row.name, 'damage-slot glance-badge')) {
  const cell = span('glance-name');
  const words = span('glance-words');
  words.append(element('b', null, row.name));
  const notes = tags.filter(Boolean);
  if (notes.length) {
    const small = span('glance-tags');
    small.append(...notes.map(([text, tone]) => { const tag = element('i', null, text); if (tone) tag.dataset.tone = tone; return tag; }));
    words.append(small);
  }
  cell.append(badge, words);
  return cell;
}

function hitCell(bar, text) {
  const cell = span('glance-hit');
  cell.append(bar, element('b', null, text));
  return cell;
}

function resists(row) {
  const cell = span('glance-num');
  const part = (value, type) => { const node = element('i', null, value == null ? '—' : String(Math.round(value))); node.dataset.type = type; return node; };
  cell.append(part(row.armor, 'physical'), ' · ', part(row.mr, 'magic'));
  return cell;
}

function sourceBadge(source) {
  const badge = span('damage-slot glance-badge', source.slot || GLYPHS[source.group] || '•');
  badge.dataset.group = source.group || 'other';
  showItemIcon(badge, source.id);
  return badge;
}

const sourceLine = (source, top) => line(`group-${source.group || 'other'}`, [nameCell(source, [source.detail && [source.detail]], sourceBadge(source)), hitCell(plainBar(source.amount / top), percentOf(source.share))],
  `${source.name} · ${whole.format(source.amount)}`);

// Rows stay where they are until one clearly overtakes the row above it.
function steady(key, rows, value, margin) {
  const order = steadyOrder(rows, value, orders.get(key), margin);
  orders.set(key, order.map((row) => row.name));
  return order;
}

const TO_KILL = 'How much damage you have to deal to kill them from full Health, counted before their Armor and Magic Resist reduce it.';
function killCell(row) {
  const cell = span('glance-kill', row.needed != null ? short(Math.round(row.needed / 100) * 100) : '—');
  if (row.needed != null) cell.title = `${row.name}: you have to deal about ${whole.format(Math.round(row.needed / 100) * 100)} damage to kill them from full Health, counted before their Armor and Magic Resist reduce it. The lower, the easier to kill.`;
  return cell;
}

const BOARDS = {
  enemies(state, { role, roomy }) {
    const rows = enemyBoard(state);
    if (!rows.length) return null;
    const threat = (row) => row.hits?.share || 0;
    // Frontliners care who hits them. Everyone else sees the easiest target first.
    const byThreat = FRONTLINE.has(role) || !rows.some((row) => row.needed != null);
    const order = steady('enemies', rows, byThreat ? threat : (row) => row.needed ? 1 / row.needed : 0);
    const top = Math.max(0.01, ...rows.map(threat));
    return board('enemies', 'Enemies', roomy ? 'has-stats' : 'has-value', [['Enemies'], roomy && ['AR · MR', 'Armor and Magic Resist right now'], roomy && ['K/D/A'],
      ['Hits you', 'Share of all damage you took, by damage type'],
      ['To kill', `${TO_KILL} The lower, the easier to kill.`]].filter(Boolean), order.map((row) => line('group-enemy', [
      nameCell(row, [row.heals >= NOTE_SHARE && [`heals ${percentOf(row.heals)}`, 'heal'], row.shields >= NOTE_SHARE && [`shields ${percentOf(row.shields)}`, 'shield']]),
      roomy && resists(row), roomy && span('glance-num', row.score || '—'),
      hitCell(typeBar(row.hits?.types, threat(row) / top), row.hits ? percentOf(row.hits.share) : '—'),
      killCell(row)],
    [row.name, row.armor != null && `${Math.round(row.armor)} Armor`, row.mr != null && `${Math.round(row.mr)} Magic Resist`,
      row.blocked != null && `blocks ${percentOf(row.blocked)} of your damage`, row.hits && `dealt ${whole.format(row.hits.amount)} to you`,
      row.heals != null && `healed back ${percentOf(row.heals)} in fights`].filter(Boolean).join(' · '))));
  },
  // Enchanters see who gets hit, everyone else who deals the damage.
  team(state, { role, roomy }) {
    const protect = role === 'enchanter';
    const damage = teamDamage(state)?.rows || [];
    const rows = protect ? allyBoard(state) : damage;
    if (!rows.length) return null;
    // No margin here, or the list could disagree with your place above.
    const order = steady('team', rows, (row) => row.share, 1);
    const top = Math.max(0.01, ...rows.map((row) => row.share));
    const about = (row) => damage.find((entry) => entry.name === row.name);
    return board('team', protect ? 'Who the enemy hits' : 'Team damage', roomy ? 'has-stats' : 'has-bar', [['Your team'], roomy && ['K/D/A'],
      roomy && (protect ? ['Damage', 'Share of your team’s champion damage'] : ['Soaks', 'Share of the damage your team took']),
      protect ? ['Gets hit', 'Share of the champion damage your team took'] : ['Damage', 'Share of your team’s champion damage']].filter(Boolean),
    order.map((row) => line(`group-ally${row.you ? ' is-you' : ''}`, [nameCell(row), roomy && span('glance-num', about(row)?.score || '—'),
      roomy && span('glance-num', (protect ? about(row)?.share : row.soak) == null ? '—' : percentOf(protect ? about(row).share : row.soak)),
      hitCell(plainBar(row.share / top), percentOf(row.share))])));
  },
  threat(state) {
    const damage = teamDamage(state, 'enemy');
    if (!damage) return null;
    const order = steady('threat', damage.rows, (row) => row.share, 1);
    const top = Math.max(0.01, ...damage.rows.map((row) => row.share));
    return board('threat', 'Enemy team damage', 'has-bar', [['Enemy damage'], ['Share', 'Share of the enemy team’s champion damage, by damage type']],
      order.map((row) => line('group-enemy', [nameCell(row), hitCell(typeBar(row.types, row.share / top), percentOf(row.share))], `${row.name} · ${whole.format(row.amount)} champion damage · ${row.score}`)));
  },
  // What the next gold should go into, and the runners-up.
  defense(state) {
    const view = state?.defense;
    if (!view) return null;
    const stats = { armor: ['AR', 'Armor'], mr: ['MR', 'Magic Resist'], health: ['HP', 'Health'] };
    const units = [...view.units].sort((a, b) => b.gain - a.gain);
    const others = view.items.slice(1, 3);
    const box = board('defense', 'What 1,000 gold of each stat gives you', 'has-bar', [['1,000 gold in'],
      ['You last longer by', 'How much longer you last against the damage of this game with 1,000 gold more of one stat']], units.map(({ key, amount, gain }) => {
      const [code, name] = stats[key];
      return line(`stat-${key}`, [nameCell({ name }, [[`${whole.format(key === 'health' ? view.stats.maxHealth : view.stats[key])} now`]], span('damage-slot glance-badge', code)),
        hitCell(plainBar(units[0].gain > 0 ? gain / units[0].gain : 0), `+${percentOf(gain)}`)], `${whole.format(amount)} more ${name} costs about 1,000 gold`);
    }));
    if (others.length) box.append(element('div', 'glance-foot', `Also: ${others.map((item) => `${item.name.split(',')[0]} +${percentOf(item.gain)} (${whole.format(item.gold)}g)`).join(' · ')}`));
    return box;
  },
  fight(state) {
    const fight = latestFight(state);
    if (!fight) return null;
    const hits = attackers(fight.taken).slice(0, 4);
    const lines = hits.length ? hits.map((row) => line(row.others ? 'group-other' : 'group-enemy', [row.others ? nameCell(row, [], sourceBadge({})) : nameCell(row),
      hitCell(row.others ? plainBar(row.amount / hits[0].amount) : typeBar(row.types, row.amount / hits[0].amount), percentOf(row.share))], `${row.name} · ${whole.format(row.amount)}`))
      : fight.sources.map((source) => sourceLine(source, fight.sources[0].amount));
    if (!lines.length) return null;
    // Few attackers leave room for what you dealt.
    const room = 4 - hits.length;
    if (hits.length && room >= 2 && fight.sources.length) {
      lines.push(line('glance-subhead', [span(null, 'You dealt it with')]), ...fight.sources.slice(0, room - 1).map((source) => sourceLine(source, fight.sources[0].amount)));
    }
    const when = fight.died ? 'Before you died' : fight.active ? 'Right now' : 'Last fight';
    return board('fight', 'Your last fight', 'has-bar', [[hits.length ? `${when}, hit by` : `${when}, your damage`],
      [[`${short(fight.dealt)} dealt`, fight.taken && `${short(fight.taken.all)} taken`].filter(Boolean).join(' · '), 'Champion damage you dealt and all damage you took in this fight']], lines);
  },
  gold(state) {
    const { rows, hasLanes } = goldBoard(state);
    if (!rows.length) return null;
    const side = (player, name) => {
      const cell = span(`glance-side ${name}${player?.you ? ' is-you' : ''}`);
      if (player) cell.append(championBadge(player.name, 'damage-slot glance-badge'), span('glance-side-name', player.name), element('b', null, short(player.gold)));
      return cell;
    };
    return board('gold', 'Gold', 'has-sides', [['Gold'], [hasLanes ? '' : 'by place', hasLanes ? '' : 'Both teams sorted by gold. These are not lane opponents.'], ['Enemies']], rows.map((row) => {
      const { text, tone } = row.diff == null ? { text: '', tone: null } : lead(row.diff, row.ally?.estimated || row.enemy?.estimated, LANE_NOISE);
      const middle = span('glance-lane');
      const diff = element('b', null, text);
      if (hasLanes && tone) diff.dataset.tone = tone;
      middle.append(element('small', null, row.laneLabel || ''), diff);
      return line(row.isYou ? 'is-you' : '', [side(row.ally, 'ally'), middle, side(row.enemy, 'enemy')],
        [row.ally && `${row.ally.name} ${whole.format(row.ally.gold)}`, row.enemy && `${row.enemy.name} ${whole.format(row.enemy.gold)}`, row.enemy?.unspent != null && `about ${whole.format(row.enemy.unspent)} unspent`].filter(Boolean).join(' · '));
    }));
  },
  sources(state) {
    const rows = topSources(state?.matchTotals?.champion ?? state?.meter?.total, 5);
    if (!rows.length) return null;
    return board('sources', 'Your damage by source', 'has-bar', [['Your damage from'], ['Share', 'Share of your champion damage']], rows.map((source) => sourceLine(source, rows[0].amount)));
  },
  ranks(state) {
    const rows = placeBoard(state);
    if (!rows.some((row) => row.place)) return null;
    const show = ({ value, format, digits }) => value == null ? '—' : format === 'ratio' ? value.toFixed(digits) : format === 'percent' ? percentOf(value) : format === 'signed' ? signedShort(value) : short(value);
    const box = element('div', 'glance-board glance-ranks');
    box.style.flexGrow = String(BOARD_HEIGHTS.ranks);
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Your place on the team');
    const head = element('div', 'glance-row glance-head');
    head.append(span(null, 'Your place on the team'));
    const grid = element('div', 'glance-places');
    grid.append(...rows.map((row) => {
      const cell = span('glance-place');
      cell.title = `${row.title}${row.value == null ? '' : ` You: ${show(row)} ${row.unit}.`}`;
      const place = element('b', null, row.place ? ordinal(row.place) : '—');
      if (row.place) place.dataset.place = String(row.place);
      cell.append(span(null, row.label), place, element('small', null, show(row)));
      return cell;
    }));
    box.append(head, grid);
    return box;
  },
  healing(state) {
    const rows = healingBoard(state);
    if (!rows.length) return null;
    const order = steady('healing', rows, (row) => row.share ?? 0);
    const top = Math.max(0.01, ...rows.map((row) => row.share ?? 0));
    return board('healing', 'Enemy healing', 'has-bar', [['Enemy healing'], ['Healed back', 'Healing in fights as a share of the damage they take in them']], order.map((row) => line('group-heal', [
      nameCell(row, [row.shields >= 0.05 && [`shields ${percentOf(row.shields)}`, 'shield']]), hitCell(plainBar((row.share ?? 0) / top), row.share == null ? '—' : percentOf(row.share))], `${row.name} · ${whole.format(row.received)} healing received`)));
  }
};

// Boards that have nothing to show yet keep their place with a quiet line, so
// the layout is the same from the first minute to the last.
function boardFor(id, state, context) {
  const box = BOARDS[id](state, context);
  if (box) return box;
  const names = { enemies: 'Enemies', team: 'Your team', threat: 'Enemy damage', defense: 'Defense', fight: 'Last fight', gold: 'Gold', sources: 'Your damage from', ranks: 'Your place on the team', healing: 'Enemy healing' };
  const empty = element('div', `glance-board glance-${id} is-empty`);
  empty.style.flexGrow = String(BOARD_HEIGHTS[id]);
  const head = element('div', 'glance-row glance-head');
  head.append(span(null, names[id]));
  empty.append(head, element('p', null, id === 'fight' ? 'No champion fight yet.' : 'Shows up once the data is in.'));
  return empty;
}

// The lines that did not fit on the first screen. Prices still count what is above.
function moreAdvice(decisions, state, live, steps) {
  if (decisions.length <= steps) return [];
  const next = element('section', 'glance-next');
  next.setAttribute('aria-label', 'More advice');
  const lines = shortAdviceList(decisions, { live, unspent: goldStanding(state)?.unspent });
  next.append(...decisions.slice(steps).map((decision, index) => step(decision, lines[steps + index])));
  return [next];
}

function advice(decisions, state, live, steps) {
  const next = element('section', 'glance-next');
  next.setAttribute('aria-label', live ? 'What to do next' : 'What would have helped');
  const shown = decisions.slice(0, steps);
  const lines = shortAdviceList(shown, { live, unspent: goldStanding(state)?.unspent });
  if (shown.length) next.append(...shown.map((decision, index) => step(decision, lines[index])));
  else {
    // A green check needs data behind it.
    const blind = !state.meter;
    const calm = element('div', `glance-step is-calm${blind ? ' is-blind' : ''}`);
    const body = span('glance-step-body');
    body.append(element('strong', null, blind ? noNumbers(state, live) : live ? 'No advice right now' : 'No open advice'),
      element('span', null, blind ? whyNot(state) || (live ? 'Waiting for the first hits.' : 'This game was saved without it.')
        : live ? 'Your items and the enemy’s healing and shields are being watched.' : 'Your build covered what this game asked for.'));
    calm.append(span('glance-step-icon', blind ? '–' : '✓'), body);
    next.append(calm);
  }
  const objectives = objectiveNodes(state);
  if (objectives.length) {
    const row = element('div', 'objectives');
    row.append(...objectives);
    next.append(row);
  }
  return next;
}

export function renderGlance(box, state, { decisions = [], live = false } = {}) {
  const role = state?.build?.role ?? state?.defense?.role ?? null;
  if (!(state?.meter || state?.team || state?.penetration || state?.gold)) {
    const wait = element('div', 'glance-wait');
    // A running game without numbers is not a wait for the next match.
    const blind = !!state?.meterStatus && state.gameTime != null;
    wait.append(element('strong', null, blind ? noNumbers(state, live) : state?.busy ? 'Waiting for a match' : 'Not tracking'),
      element('span', null, (state && whyNot(state)) || (state?.busy ? 'Your numbers appear here as soon as the game starts.' : 'Start tracking, then play. Everything you need shows up here.')));
    morphChildren(box, [wait]);
    return;
  }
  // A finished game gets no more data, so a board without any only takes room.
  const boards = boardOrder(role).filter((id) => (id !== 'defense' || state.defense) && (live || BOARDS[id](state, { role })));
  // Dragon and Baron exist for the whole game on the Rift, so their line has its place from the start.
  const objectives = !!(live && state.objectives?.dragon);
  const width = box.clientWidth - (parseFloat(getComputedStyle(box).paddingRight) || 0);
  const key = [width, box.clientHeight, objectives, ...boards].join('|');
  if (key !== planned) {
    plan = planGlance({ width, height: box.clientHeight, boards, objectives });
    planned = key;
  }
  if (!plan) return;
  const grid = element('div', `glance-grid${plan.columns.length > 1 ? ' is-wide' : ''}${plan.scroll ? ' can-scroll' : ''}`);
  grid.style.fontSize = `${plan.font}px`;
  if (plan.peek) grid.style.minHeight = `calc(100% - ${plan.peek.toFixed(2)}em)`;
  const columnOf = (ids) => {
    const column = element('div', 'glance-col');
    column.append(...ids.map((id) => {
      if (id === 'next') return advice(decisions, state, live, plan.steps);
      if (id !== 'tiles') return boardFor(id, state, { role, roomy: plan.roomy, live });
      const numbers = element('section', 'glance-tiles');
      numbers.append(...(TILES[role] ?? TILES.other).map((name) => DRAW[name](state)));
      return numbers;
    }));
    return column;
  };
  grid.append(...plan.columns.map(columnOf));
  const more = moreAdvice(decisions, state, live, plan.steps);
  if (!plan.rest.length && !more.length) { morphChildren(box, [grid]); return; }
  const rest = element('div', `glance-grid glance-rest${plan.columns.length > 1 ? ' is-wide' : ''}`);
  rest.style.fontSize = `${plan.font}px`;
  rest.append(...(plan.rest.length ? plan.rest : [[]]).map(columnOf));
  rest.firstChild.prepend(...more);
  morphChildren(box, [grid, rest]);
}

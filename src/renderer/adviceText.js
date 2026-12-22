// Every line of advice in Live Stats, worded for the strip on top, the cards
// and the Compact view. Pure and browser-safe, so the wording can be tested.
import { OWN_WOUNDS_MIN_HEALING } from '../core/healingTracker.js';
import { GLYPHS, sortDecisions } from './decisions.js';
import { percent, percentOf, whole } from './numbers.js';

// From this share of the player's damage a finished anti-heal item pays off.
// Below it the 800 gold part is enough.
const FINISH_WOUNDS_SHARE = 0.08;
const SERPENTS_FANG = 6695;
const MORTAL_REMINDER = 3033;
// Lord Dominik's Regards, Serylda's Grudge and Terminus. The shop sells one of them or Mortal Reminder.
const SHARES_SLOT = new Set([3036, 6694, 3302]);
// Estimates that move every second are easier to read in steps.
const rounded = (value, step) => whole.format(Math.round(value / step) * step);
const sentence = (...parts) => parts.filter(Boolean).join(' ');
const list = (names) => names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
const owned = (owners) => `${owners.map((owner) => `${owner.you ? 'You' : owner.name}: ${owner.item}`).join(' · ')}.`;

// The anti-heal banner. Once your team owns a Wounds item, it also says how
// much of the enemy's fight healing the item actually covered.
export function antiHealMessage(advice, live) {
  const healers = (advice?.healers || []).slice(0, 3);
  if (!healers.length) return null;
  const owners = advice.owners || [];
  // Champions healed back and enchanters healing teammates get a sentence each,
  // led by whichever group holds the biggest healer.
  const fights = advice.combat === false ? '' : ' in fights';
  const others = (group) => group.slice(1).map((healer) => `${healer.name} ${percent.format(healer.share)}`);
  const healed = healers.filter((healer) => !healer.teamHealer);
  const enchanters = healers.filter((healer) => healer.teamHealer);
  const sentences = [
    healed.length && [`${healed[0].name} ${live ? 'is' : 'was'} healed back ${percent.format(healed[0].share)} of damage taken${fights}`,
      ...others(healed)].join(', '),
    enchanters.length && [`${enchanters[0].name} ${live ? 'heals' : 'healed'} teammates for ${percent.format(enchanters[0].share)} of their team’s damage taken${fights}`,
      ...others(enchanters)].join(', ')
  ].filter(Boolean);
  if (healers[0].teamHealer) sentences.reverse();
  const healing = sentences.map((text) => `${text}.`).join(' ');
  if (advice.recommended) return antiHealPurchase(advice, { healing, names: healers.map((healer) => healer.name), owners, live });

  const wounds = advice.wounds;
  const second = live && advice.asSecond && `A second one from you${advice.asSecond.pick?.name ? ` (${advice.asSecond.pick.name})` : ''} would add healing cuts worth ${percentOf(advice.asSecond.share)} of your damage.`;
  if (!wounds) return { tone: 'ok', title: 'Your team has anti-heal', text: sentence(owned(owners), healing, second) };
  const most = wounds.upperBound ? 'at most ' : '';
  const names = (wounds.top || []).map((entry) => `${entry.name} ${whole.format(entry.unwounded)}`).join(', ');
  const missed = names && `Healed without Wounds: ${whole.format(wounds.unwounded)} (${names}).`;
  // Games saved before the amount was tracked only know the share.
  const coverage = sentence(Number.isFinite(wounds.stopped)
    ? `Wounds cut ${most}≈${whole.format(wounds.stopped)} healing and covered ${percent.format(wounds.coverage)} of it in fights.`
    : `Wounds covered ${most}≈${percent.format(wounds.coverage)} of their fight healing since your team bought it.`, missed);
  return { tone: wounds.low ? 'warn' : 'ok',
    title: wounds.low ? (live ? 'Anti-heal is rarely applied' : 'Anti-heal was rarely applied') : 'Your team has anti-heal',
    text: sentence(owned(owners), coverage, healing, second),
    short: { title: live ? 'Anti-heal is rarely applied' : 'Anti-heal was rarely applied', text: `Wounds covered ${percent.format(wounds.coverage)} of the healing` } };
}

function antiHealPurchase(advice, { healing, names, owners, live }) {
  const { pick, own } = advice;
  const reflects = list(owners.map((owner) => `${owner.you ? 'your' : `${owner.name}’s`} ${owner.item}`));
  const missing = advice.thornsOnly
    ? `${reflects.replace(/^y/, 'Y')} only ${live ? 'wounds' : 'wounded'} enemies who basic-attack ${owners[0].you ? 'you' : 'them'}.`
    : `Nobody on your team ${live ? 'has a Wounds item yet' : 'had a Wounds item'}.`;
  const general = { tone: 'warn', title: live ? 'Anti-heal recommended' : 'Anti-heal would have helped', text: sentence(healing, missing),
    short: { title: live ? 'Anti-heal recommended' : 'Anti-heal would have helped', text: `Against ${list(names)}` } };
  if (!pick) return general;
  const value = own ? `would have stopped ≈${rounded(own.stopped, 100)} healing` : '';
  if (!live) return own?.stopped >= OWN_WOUNDS_MIN_HEALING ? { ...general, text: sentence(general.text, `Your ${pick.name} ${value}.`) } : general;

  // Someone who hits the healers has to buy it.
  const teammate = (who, why) => ({ tone: 'info', teammate: true, title: `Anti-heal needed · better on a ${who}`, text: sentence(healing, missing, why),
    short: { title: `Ask a ${who} for anti-heal`, text: `${list(names)} heal${names.length > 1 ? '' : 's'} a lot` } });
  if (advice.ownReflectOnly) return teammate('damage dealer');
  if (pick.reason === 'rarely-attacked') return teammate('damage dealer', `They rarely attack you, so ${pick.name} would stop little.`);
  if (own?.rare) return teammate('teammate', 'You rarely hit them in fights, so yours would stop little.');
  if (pick.fit === 'poor') return teammate('teammate', `Your only option is ${pick.name} (${whole.format(pick.gold)}g), which doesn’t fit your build.`);

  const worth = own?.worthIt && `Yours ${value} so far (${percentOf(own.share)} of your damage).`;
  const item = pick.finishName ?? pick.name;
  if (advice.full) {
    return { tone: 'info', title: 'Full build · anti-heal needs a swap', text: sentence(healing, worth, missing, `${item} would take the place of a finished item.`),
      buy: { id: pick.finish ?? pick.part, name: item, gold: null }, short: { title: item, text: `Anti-heal against ${list(names)} · needs a swap` } };
  }
  const finish = !pick.finishName ? 'The part alone applies the full effect.'
    : own?.share >= FINISH_WOUNDS_SHARE ? `Worth finishing into ${pick.finishName} later.` : `The part is enough for now. ${pick.finishName} can wait.`;
  return { tone: 'warn', title: `Buy ${pick.name} (${whole.format(pick.gold)}g) · anti-heal`, text: sentence(healing, worth, finish, advice.thornsOnly && missing),
    buy: { id: pick.part, name: pick.name, gold: pick.gold, ...(pick.finish && { into: pick.finish }) }, short: { title: pick.name, text: `Anti-heal against ${list(names)}` } };
}

export function antiShieldMessage(advice, live) {
  if (!advice?.triggered) return null;
  const owners = advice.owners || [];
  const shielders = (advice.shielders || []).slice(0, 3);
  const shares = shielders.map((entry) => `${entry.name} ${percent.format(entry.share)}`).join(', ');
  const absorbed = whole.format(advice.teamAbsorbed);
  const summary = advice.teamTriggered
    ? `Enemy shields ${live ? 'absorb' : 'absorbed'} ${percent.format(advice.teamShare)} of the damage aimed at them (${absorbed})${shares ? `: ${shares}.` : '.'}`
    : `Shields ${live ? 'absorb' : 'absorbed'} much of the damage aimed at these champions: ${shares}. Enemy team total ${absorbed}.`;
  // The cut depends on who buys it: 50% for melee, 35% for ranged.
  const cutPct = advice.forTeammateReason === 'melee' ? percent.format(0.5)
    : advice.forTeammateReason === 'ap' ? `${percent.format(0.35)}–${percent.format(0.5)}`
      : percent.format(advice.cutRate || 0.35);
  if (!advice.recommended) return { tone: 'ok', title: 'Your team has anti-shield', text: sentence(owned(owners), summary) };
  const text = sentence(summary, `Nobody on your team ${live ? 'has Serpent’s Fang yet' : 'had Serpent’s Fang'} (~${cutPct} shield cut).`);
  const against = `Cuts the shields of ${list(shielders.map((entry) => entry.name)) || 'the enemy team'}`;
  if (advice.forTeammate) {
    const ally = advice.forTeammateReason === 'melee' ? 'melee AD ally' : 'AD ally';
    return { tone: 'info', teammate: true, title: live ? `Anti-shield recommended for ${ally}` : 'Anti-shield would have helped', text,
      short: { title: live ? 'Ask an AD ally for Serpent’s Fang' : 'Serpent’s Fang on an AD ally', text: live ? against : against.replace('Cuts', 'Would have cut') } };
  }
  return { tone: 'warn', title: live ? 'Serpent’s Fang recommended' : 'Serpent’s Fang would have helped', text,
    buy: { id: SERPENTS_FANG, name: 'Serpent’s Fang', gold: null }, short: { title: 'Serpent’s Fang', text: live ? against : against.replace('Cuts', 'Would have cut') } };
}

// Finished games keep the last live advice, so word it as a look back.
export function penetrationMessage(advice, live) {
  if (!advice) return null;
  const tone = advice.tone || 'warn';
  const past = (text) => text.replaceAll('adds +', 'added +').replaceAll('would add +', 'would have added +').replaceAll(' right now', ' at the end').replace(' so far', '')
    .replace(' equipped', ' was equipped').replace('what you lose with the item you sell', 'what selling an item would have cost')
    .replace('You give up', 'You would have given up').replace('Already started, so it goes first', 'Already started, so it came first').replace('Enemies average', 'Enemies averaged').replace(/selling (.+?) costs/, 'selling $1 would have cost');
  const extra = { ...(advice.detail && { detail: `${live ? advice.detail : past(advice.detail)}.` }), ...(advice.buy && { buy: advice.buy }) };
  if (live) return { tone, title: advice.title, text: advice.text, ...extra };
  const text = past(advice.text);
  if (advice.kind === 'full-build') return { tone, title: advice.title.replace('needs a swap', 'needed a swap'), text, ...extra };
  return { tone, title: advice.kind === 'owned' ? advice.title : `Final build · ${advice.title}`, text, ...extra };
}

export function defenseMessage(advice, live) {
  if (!advice) return null;
  const { tone, title, buy } = advice;
  if (live) return { tone, title, text: advice.text, ...(buy && { buy }) };
  const text = advice.text.replace('you last', 'you would have lasted').replace('Per 1,000 gold:', 'Per 1,000 gold at the end:')
    .replace('Best item for now:', 'Best item:').replace(' so far.', '.').replace(/^If you swap an item, (.+?) helps? you most/, 'With a swap, $1 would have helped you most')
    .replace('No stat stands out for a swap.', 'No stat stood out for a swap.')
    .replace('Most damage is', 'Most damage was').replace('already blocks', 'already blocked');
  return { tone, title: advice.kind === 'full-build' ? title : `Final build · ${title.replace('Early read · ', '')}`, text, ...(buy && { buy }) };
}

// Two cards can each name an item. The cheap anti-heal part comes first, so
// the other line has to say "then".
function inBuyingOrder(items) {
  const heal = items.find((item) => item.kind === 'antiHeal' && !item.teammate && item.buy?.gold > 0);
  const big = items.find((item) => ['offense', 'defense'].includes(item.kind) && item.buy?.gold > 0);
  if (!heal || !big || heal.buy.gold > 1000 || big.buy.gold <= heal.buy.gold) return items;
  const title = big.title.startsWith('Finish ') ? big.title.replace(/^Finish /, 'Then finish ').replace(/ first$/, '')
    : big.title.replace(/^(.+?) (?:first|next)(?= ·|$)/, 'Then $1');
  return [heal, { ...big, title, then: true }, ...items.filter((item) => item !== heal && item !== big)];
}

// Magic Resist looks wrong next to mostly physical hits without the reason:
// that your Armor already blocks most of those.
function blockedReason(state, live) {
  const best = state?.defense?.advice?.kind;
  const other = { armor: 'mr', mr: 'armor' }[best];
  const resist = state?.defense?.stats?.[other];
  if (!(resist > 0)) return '';
  const got = (key) => (state.incoming?.attackers || []).reduce((sum, hit) => sum + (hit.kind === 'champion' ? hit.types?.[key] || 0 : 0), 0);
  const [mine, theirs] = best === 'mr' ? [got('magic'), got('physical')] : [got('physical'), got('magic')];
  if (theirs <= mine && !/already blocks/.test(state.defense.advice.text)) return '';
  return `${other === 'armor' ? 'Armor' : 'Magic Resist'} already block${live ? 's' : 'ed'} ${percentOf(resist / (100 + resist))}`;
}

// Every open recommendation, most useful first. Advice that is already covered
// stays on its card, and what only a teammate can do comes last. The Compact
// view has no cards, so it also gets what a card would say.
export function openAdvice(state, { compact = false, tip = '' } = {}) {
  const live = !!state?.busy;
  const role = state?.build?.role ?? state?.defense?.role ?? null;
  const pen = penetrationMessage(state?.penetration?.advice, live);
  const heal = antiHealMessage(state?.healing?.antiHeal, live);
  const shield = antiShieldMessage(state?.healing?.antiShield, live);
  const defense = compact || role === 'tank' ? defenseMessage(state?.defense?.advice, live) : null;
  const items = [
    defense && { kind: 'defense', card: 'damageDefense', ...defense, reason: blockedReason(state, live) },
    heal && { kind: 'antiHeal', card: 'damageHealing', view: 'healing', ...heal },
    shield && { kind: 'antiShield', card: 'damageHealing', view: 'shields', ...shield },
    pen && { kind: 'offense', card: 'damagePen', ...pen, ...(tip && { tip }) }
  ].filter((message) => message && message.tone !== 'ok');
  const part = items.find((item) => item.kind === 'antiHeal' && item.buy?.into === MORTAL_REMINDER);
  if (part && items.some((item) => item.kind === 'offense' && SHARES_SLOT.has(item.buy?.id))) {
    part.text = part.text.replace(/ (?:Worth finishing into|The part is enough for now\.) Mortal Reminder(?: later| can wait)\./, ' The part alone applies the full effect.');
  }
  return inBuyingOrder(sortDecisions(items, role)).map((item) => ({ glyph: GLYPHS[item.kind], ...item }));
}

// What an item costs from here. During a game that is the gold still missing.
function price(buy, live, unspent) {
  if (!(buy?.gold > 0)) return '';
  if (!live || unspent == null) return `${whole.format(buy.gold)}g`;
  const missing = buy.gold - unspent;
  return missing <= 0 ? 'buy now' : `${whole.format(Math.ceil(missing / 50) * 50)}g to go`;
}

// A card agrees with the strip on top. "Then" needs the line before it, which a
// card does not have, so there it reads "next".
export function cardMessage(state, kind, message) {
  const line = openAdvice(state).find((item) => item.kind === kind);
  if (!line || !message) return message;
  const title = line.then ? line.title.replace(/^Then (.)(.*?)(?= ·|$)/, (_all, first, rest) => `${first.toUpperCase()}${rest}${rest.includes(', then ') ? '' : ' next'}`) : line.title;
  return { ...message, title, text: line.text };
}

// The short lines in buying order. They share one purse: the first item is paid
// before the second one is looked at, and may already be a part of it.
export function shortAdviceList(items, { live = false, unspent = null } = {}) {
  let left = unspent;
  let bought = null;
  return items.map((item) => {
    const after = bought && item.buy?.after?.id === bought ? item.buy.after.gold : null;
    const buy = after == null ? item.buy : { ...item.buy, gold: after };
    // This price counts the line above, so the title has to say so.
    const then = item.then || (live && left != null && bought != null && buy?.gold > 0 && !item.teammate);
    const line = shortAdvice({ ...item, buy, then }, { live, unspent: left });
    if (buy?.gold > 0 && !item.teammate) {
      if (left != null) left -= buy.gold;
      bought ??= buy.id;
    }
    return line;
  });
}

// The same line in a few words, for reading from a distance.
export function shortAdvice(item, { live = false, unspent = null } = {}) {
  const { buy } = item;
  const cost = price(buy, live, unspent);
  const join = (...parts) => parts.filter(Boolean).join(' · ');
  const finish = /^(?:Then f|F)inish /.test(item.title);
  const name = (value) => `${item.then ? (finish ? 'Then finish ' : 'Then ') : finish ? 'Finish ' : ''}${value}`;
  if (item.short) return { title: `${item.then ? 'Then ' : ''}${item.short.title}`, text: join(item.short.text, cost) };
  if (item.kind === 'defense' && buy) {
    const stat = /^(?:Final build · |Then )?(Armor|Magic Resist|Health)(?: first)?$/.exec(item.title)?.[1] ?? (item.title.startsWith('Early read') && 'early read');
    return { title: name(buy.name), text: join(`${live ? 'Last' : 'You would have lasted'} ${percentOf(buy.gain)} longer`,
      stat && item.reason ? `${stat}, ${item.reason}` : stat, cost) };
  }
  if (item.kind === 'offense' && buy) {
    const sold = /swap (.+) for /.exec(item.title)?.[1];
    return { title: name(buy.name), text: join(`${live ? '' : 'Would have added '}+${percentOf(buy.gain)} damage`, sold ? `${live ? 'sell' : 'instead of'} ${sold}` : cost) };
  }
  return { title: item.title, text: item.text };
}

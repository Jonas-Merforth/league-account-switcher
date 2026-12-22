// The next objectives in one line: dragon with the soul, whatever waits in the
// other pit, and inhibitors on their way back.
import { element } from './liveDom.js';
import { clock } from './numbers.js';

const SOON_SECONDS = 60;
const PITS = { grubs: 'Voidgrubs', herald: 'Rift Herald', baron: 'Baron' };
const whose = (side) => side === 'ally' ? 'Your' : 'Their';
// Rounded up, so 0:00 only shows once it is there.
const wait = (seconds) => clock(Math.ceil(seconds));

// Pure, so the wording can be tested. `tone` marks what needs attention:
// soon, good for your team or bad for it.
export function objectiveLines(objectives, gameTime = null) {
  if (!objectives) return [];
  const lines = [];
  const { dragon, pit, structures = [] } = objectives;
  const status = ({ in: left, up }) => ({ value: up ? 'up' : wait(left), tone: up || left <= SOON_SECONDS ? 'soon' : null });
  if (dragon) {
    const { ally = 0, enemy = 0 } = dragon.counts || {};
    const [point] = dragon.soulPoint || [];
    const both = dragon.soulPoint?.length > 1;
    const soul = dragon.element ? `${dragon.element} Soul` : 'Dragon Soul';
    const note = dragon.kind === 'elder'
      ? dragon.soul && `${dragon.soul.side === 'ally' ? 'you have' : 'they have'} the ${dragon.soul.element ? `${dragon.soul.element} ` : ''}Soul`
      : both ? `decides the ${soul}` : point ? `next is ${whose(point).toLowerCase()} ${soul}` : ally + enemy > 0 ? `you ${ally}, they ${enemy}` : '';
    lines.push({ name: dragon.kind === 'elder' ? 'Elder Dragon' : 'Dragon', ...status(dragon), note,
      ...(point && { tone: both ? 'soon' : point === 'ally' ? 'good' : 'bad' }),
      title: `Dragons: your team ${ally}, enemy team ${enemy}. The fourth one gives the Dragon Soul.` });
  }
  if (pit) {
    const leaving = pit.up && pit.leaves != null && Number.isFinite(gameTime) ? pit.leaves - gameTime : null;
    lines.push({ name: PITS[pit.kind], ...status(pit), note: [pit.kind === 'grubs' && pit.up && pit.left < 3 && `${pit.left} left`,
      leaving > 0 && `${pit.kind === 'grubs' ? 'leave' : 'leaves'} in ${wait(leaving)}`].filter(Boolean).join(', ') });
  }
  // One line per team is enough when several are down.
  for (const kind of ['inhibitor', 'nexusTurret']) for (const side of ['enemy', 'ally']) {
    const down = structures.filter((entry) => entry.kind === kind && entry.side === side);
    if (!down.length) continue;
    const thing = kind === 'inhibitor' ? 'inhibitor' : 'nexus turret';
    const lane = down.length === 1 && down[0].lane ? `${down[0].lane.toLowerCase()} ` : '';
    lines.push({ name: `${whose(side)} ${down.length > 1 ? `${down.length} ${thing}s` : `${lane}${thing}`}`, value: wait(down[0].in), note: down.length > 1 ? 'until the first is back' : 'until it is back', timer: true,
      tone: side === 'enemy' ? 'good' : 'bad' });
  }
  return lines;
}

export function objectiveNodes(state) {
  return objectiveLines(state?.busy ? state.objectives : null, state?.gameTime).map(({ name, value, note, tone, title, timer }) => {
    const node = element('span', 'objective');
    if (tone) node.dataset.tone = tone;
    if (title || timer) node.title = title || `${name}: ${note}`;
    node.append(element('span', 'objective-name', name), element('b', null, value));
    // Compact leaves this one out, so two inhibitors fit in one line.
    if (note) node.append(element('small', timer ? 'objective-timer' : null, note));
    return node;
  });
}

// The what-if sandbox: put any six items together and see what they would
// change, in the running game or in a saved one.
import { el, getJson, gold, itemIcon, number, shared, whole } from './ui.js';

const SLOTS = 6;
const KINDS = [['all', 'All'], ['attack', 'Attack'], ['magic', 'Magic'], ['defense', 'Defense'], ['boots', 'Boots']];
const STATS = [['ad', 'Attack Damage'], ['ap', 'Ability Power'], ['attackSpeed', 'Attack speed', '%'], ['crit', 'Crit', '%'], ['haste', 'Haste'],
  ['armor', 'Armor'], ['mr', 'Magic Resist'], ['hp', 'Health']];
const NOUNS = { offense: 'damage', defense: 'time alive', support: 'healing and shields' };

// One sandbox in `root`. `update({ owned, mode, plan })` tells it about the
// real build; it follows that until the player changes something.
export function createSandbox(root, { game = null } = {}) {
  const state = { items: [], owned: [], plan: null, mode: 'aram', touched: false, kind: 'all', search: '', open: false, details: false, loadId: 0, result: null };
  const slots = el('div', { class: 'sand-slots' });
  const outcome = el('div', { class: 'sand-result', 'aria-live': 'polite' });
  const search = el('input', { type: 'search', placeholder: 'Search items', 'aria-label': 'Search items', on: { input: () => { state.search = search.value.trim().toLowerCase(); drawPicker(); } } });
  const kinds = el('div', { class: 'seg', role: 'group', 'aria-label': 'Kind of item' }, KINDS.map(([id, label]) =>
    el('button', { type: 'button', 'data-kind': id, 'aria-pressed': String(id === 'all'), text: label, on: { click: () => {
      state.kind = id;
      for (const button of kinds.children) button.setAttribute('aria-pressed', String(button.dataset.kind === id));
      drawPicker();
    } } })));
  const grid = el('div', { class: 'sand-grid' });
  const picker = el('div', { class: 'sand-picker hidden' }, [el('div', { class: 'sand-filter' }, [search, kinds]), grid]);
  const reset = el('button', { type: 'button', class: 'link', text: 'Back to my items', on: { click: () => { state.touched = false; set([...state.owned], false); } } });
  const usePlan = el('button', { type: 'button', class: 'link', text: 'Try the planned items', on: { click: () => { if (state.plan) set(state.plan, true); } } });
  root.replaceChildren(slots, el('div', { class: 'sand-tools' }, [reset, usePlan]), picker, outcome);

  const available = () => shared.options.items.filter((item) => (state.mode === 'aram' ? item.aram : item.rift));
  const nameOf = (id) => shared.options.items.find((item) => item.id === id)?.name || '';

  function set(items, touched = true) {
    state.items = items.slice(0, SLOTS);
    state.touched = touched;
    draw();
    void load();
  }
  function draw() {
    slots.replaceChildren(...Array.from({ length: SLOTS }, (_, index) => {
      const id = state.items[index];
      if (!id) {
        return el('button', { type: 'button', class: 'sand-slot empty', 'aria-label': 'Add an item', text: '+', on: { click: () => {
          state.open = !state.open;
          picker.classList.toggle('hidden', !state.open);
          if (state.open) { drawPicker(); search.focus({ preventScroll: true }); }
        } } });
      }
      const name = nameOf(id);
      const added = !state.owned.includes(id);
      return el('button', { type: 'button', class: `sand-slot${added ? ' added' : ''}`, title: `${name}. Click to take it out.`, 'aria-label': `Take out ${name || 'this part'}`,
        on: { click: () => set(state.items.filter((_, at) => at !== index)) } }, itemIcon(id, 44, name));
    }));
    reset.classList.toggle('hidden', !state.touched);
    usePlan.classList.toggle('hidden', !state.plan?.length);
  }
  function drawPicker() {
    const list = available().filter((item) => item.kind !== 'part' && (state.kind === 'all' || item.kind === state.kind) && (!state.search || item.name.toLowerCase().includes(state.search)) && !state.items.includes(item.id));
    grid.replaceChildren(...(list.length ? list.map((item) => el('button', { type: 'button', title: `${item.name}, ${gold(item.cost)}`, 'aria-label': `Add ${item.name}`,
      on: { click: () => {
        if (state.items.length < SLOTS) set([...state.items, item.id]);
        if (state.items.length >= SLOTS) { state.open = false; picker.classList.add('hidden'); } else drawPicker();
      } } }, [itemIcon(item.id, 34, ''), el('span', { text: item.name })])) : [el('p', { class: 'empty', text: 'No item matches.' })]));
  }
  function drawResult(error = '') {
    const { result } = state;
    if (error || !result) { outcome.replaceChildren(el('p', { class: 'empty', text: error || 'Comparing\u2026' })); return; }
    if (!result.changed) { outcome.replaceChildren(el('p', { class: 'empty', text: 'This is your build. Click an item to take it out, or + to add one.' })); return; }
    const sides = ['offense', 'defense', 'support'].filter((side) => result[side]);
    const changed = STATS.filter(([key]) => result.before[key] !== result.after[key]);
    const net = result.cost - result.refund;
    outcome.replaceChildren(...[
      el('div', { class: 'sand-gains' }, [...sides.map((side) => el('p', { class: result[side].gain >= 0.005 ? 'up' : result[side].gain <= -0.005 ? 'down' : null },
        [el('strong', { text: whole(result[side].gain) }), el('span', { text: NOUNS[side] })])),
      el('p', {}, [el('strong', { text: gold(Math.abs(net)) }), el('span', { text: net >= 0 ? 'to pay' : 'back' })])]),
      result.clashes.length > 0 && el('p', { class: 'sand-warn', text: `League does not allow ${result.clashes.join(', or ')}.` }),
      changed.length > 0 && el('ul', { class: 'sand-stats' }, changed.map(([key, label, unit = '']) => el('li', {}, [el('span', { text: label }),
        el('b', { text: `${number.format(result.before[key])}${unit} \u2192 ${number.format(result.after[key])}${unit}` })]))),
      result.offense?.targets?.length > 0 && el('details', { open: state.details, on: { toggle: (event) => { state.details = event.target.open; } } }, [el('summary', { text: 'Damage against each enemy' }), el('ul', { class: 'targets' },
        result.offense.targets.map((target) => el('li', {}, [el('span', { text: target.name }), el('b', { text: whole(target.gain) })])))]),
      result.partial.length > 0 && el('p', { class: 'sub', text: `\u2248 Not everything is counted for ${result.partial.join(', ')}.` })
    ].filter(Boolean));
  }
  async function load() {
    const loadId = ++state.loadId;
    const params = new URLSearchParams({ items: state.items.join(',') });
    if (game) params.set('game', game);
    try {
      const result = await getJson(`/api/whatif?${params}`);
      if (loadId !== state.loadId) return;
      // Same numbers, same picture: keeps what is opened open.
      const same = JSON.stringify(result) === JSON.stringify(state.result);
      state.result = result;
      if (!same) drawResult();
    } catch (error) {
      if (loadId !== state.loadId) return;
      state.result = null;
      drawResult(error.message);
    }
  }
  return {
    update({ owned, mode, plan = null }) {
      const moved = owned.join() !== state.owned.join() || mode !== state.mode;
      state.owned = owned;
      state.mode = mode;
      const next = plan?.length ? plan.slice(0, SLOTS) : null;
      const planned = next?.join() !== state.plan?.join();
      state.plan = next;
      if (!state.touched && (moved || !state.result)) set([...owned], false);
      else {
        if (moved || planned) draw();
        void load();
      }
    }
  };
}

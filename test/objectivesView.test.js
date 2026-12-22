import test from 'node:test';
import assert from 'node:assert/strict';
import { objectiveLines } from '../src/renderer/objectivesView.js';

const timer = (left) => ({ at: 0, in: Math.max(0, left), up: left <= 0 });
const dragon = (more = {}) => ({ kind: 'elemental', ...timer(200), counts: { ally: 1, enemy: 2 }, element: null, soul: null, soulPoint: [], ...more });
const line = (objectives, gameTime) => objectiveLines(objectives, gameTime).map((entry) => [entry.name, entry.value, entry.note, entry.tone ?? null].join('|'));

test('dragon counts down and names the soul once it is one away', () => {
  assert.deepEqual(line({ dragon: dragon() }), ['Dragon|3:20|you 1, they 2|']);
  assert.deepEqual(line({ dragon: dragon({ ...timer(0), counts: { ally: 0, enemy: 0 } }) }), ['Dragon|up||soon']);
  assert.deepEqual(line({ dragon: dragon({ soulPoint: ['enemy'], element: 'Ocean' }) }), ['Dragon|3:20|next is their Ocean Soul|bad']);
  assert.deepEqual(line({ dragon: dragon({ soulPoint: ['ally'], element: 'Ocean' }) }), ['Dragon|3:20|next is your Ocean Soul|good']);
  assert.deepEqual(line({ dragon: dragon({ soulPoint: ['ally', 'enemy'], element: 'Cloud' }) }), ['Dragon|3:20|decides the Cloud Soul|soon']);
  assert.deepEqual(line({ dragon: dragon({ kind: 'elder', soul: { side: 'ally', element: 'Cloud' } }) }), ['Elder Dragon|3:20|you have the Cloud Soul|']);
});

test('the other pit says when its camp comes and when it leaves', () => {
  assert.deepEqual(line({ pit: { kind: 'grubs', left: 3, leaves: 885, ...timer(30) } }, 450), ['Voidgrubs|0:30||soon']);
  assert.deepEqual(line({ pit: { kind: 'grubs', left: 1, leaves: 885, ...timer(0) } }, 765), ['Voidgrubs|up|1 left, leave in 2:00|soon']);
  assert.deepEqual(line({ pit: { kind: 'herald', leaves: 1185, ...timer(0) } }, 1125), ['Rift Herald|up|leaves in 1:00|soon']);
  assert.deepEqual(line({ pit: { kind: 'baron', ...timer(61.2) } }, 1200), ['Baron|1:02||']);
});

test('inhibitors say whose they are and when the first is back', () => {
  const down = (side, lane, left) => ({ kind: 'inhibitor', side, lane, at: 0, in: left });
  assert.deepEqual(line({ structures: [down('enemy', 'Mid', 130)] }), ['Their mid inhibitor|2:10|until it is back|good']);
  assert.deepEqual(line({ structures: [down('ally', 'Bot', 40), down('ally', 'Top', 130)] }), ['Your 2 inhibitors|0:40|until the first is back|bad']);
  // ARAM has one inhibitor per side, so there is no lane to name.
  assert.deepEqual(line({ structures: [down('ally', null, 250)] }), ['Your inhibitor|4:10|until it is back|bad']);
  assert.deepEqual(line(null), []);
});

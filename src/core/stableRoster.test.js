import test from 'node:test';
import assert from 'node:assert/strict';
import { StableRoster } from './stableRoster.js';

const player = (name, team, riotId = `${name}#EUW`, raw = `game_character_displayname_${name}`) => ({ riotId, team, championName: name, rawChampionName: raw });
const names = (list) => list.map((entry) => entry.championName);

test('a transformed or disguised champion keeps its name', () => {
  const roster = new StableRoster();
  const list = (name, raw) => [player('Ahri', 'ORDER'), { ...player('Neeko', 'CHAOS'), championName: name, ...(raw && { rawChampionName: raw }) }];
  for (let time = 100; time < 110; time++) roster.apply(list('Neeko'), time);
  const disguised = roster.apply(list('Blue Caster Minion', 'game_character_displayname_SRU_OrderMinionRanged'), 110);
  assert.deepEqual(names(disguised), ['Ahri', 'Neeko']);
  assert.equal(disguised[1].rawChampionName, 'game_character_displayname_Neeko');
  // The caller's list is left alone.
  const original = list('Ahri');
  roster.apply(original, 111);
  assert.equal(original[1].championName, 'Ahri');
});

test('tracking that starts during a disguise finds the real name', () => {
  const roster = new StableRoster();
  const list = (name, raw) => [{ ...player('Neeko', 'CHAOS'), championName: name, rawChampionName: raw ?? `game_character_displayname_${name}` }];
  // A minion is no champion, so the first real name wins at once.
  assert.deepEqual(names(roster.apply(list('Purple Caster Minion', 'x_y'), 200)), ['Purple Caster Minion']);
  assert.deepEqual(names(roster.apply(list('Neeko'), 201)), ['Neeko']);
  // Another champion's name needs to be outnumbered.
  const viego = new StableRoster();
  for (const [time, name] of [[200, 'Zed'], [201, 'Zed'], [202, 'Viego'], [203, 'Viego']]) viego.apply(list(name), time);
  assert.deepEqual(names(viego.apply(list('Viego'), 204)), ['Viego']);
});

test('players who hide their name stay apart, and the loading screen does not count', () => {
  const roster = new StableRoster();
  const hidden = (name) => player(name, 'ORDER', '#');
  assert.deepEqual(names(roster.apply([hidden('Jhin'), hidden('Ahri')], 0)), ['Jhin', 'Ahri']);
  for (let time = 5; time < 8; time++) assert.deepEqual(names(roster.apply([hidden('Ahri'), hidden('Jhin')], time)), ['Ahri', 'Jhin']);
  assert.equal(roster.apply(null, 5), null);
});

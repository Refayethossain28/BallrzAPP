import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanCabinPrefs, cabinBrief } from './cabinPrefs.ts';

test('cleanCabinPrefs keeps only chosen, allowed values', () => {
  assert.deepEqual(cleanCabinPrefs({ temperature: 'cool', music: 'jazz', convo: 'nope', newspaper: null, discrete: false, extra: 'x' }),
    { temperature: 'cool', music: 'jazz' });
  assert.deepEqual(cleanCabinPrefs({ discrete: true }), { discrete: true });
});

test('cleanCabinPrefs is null when nothing was chosen', () => {
  for (const v of [null, undefined, '', 'cool', [], {}, { temperature: null, music: '' }, { discrete: 'yes' }]) {
    assert.equal(cleanCabinPrefs(v), null);
  }
});

test('cabinBrief: one line per real choice, nothing invented', () => {
  assert.deepEqual(cabinBrief(null), []);
  assert.deepEqual(cabinBrief({}), []);
  assert.deepEqual(cabinBrief({ music: 'silence', convo: 'silent' }), ['No music', 'Quiet journey: don’t start a conversation']);
  const all = cabinBrief({ temperature: 'warm', music: 'classical', convo: 'friendly', newspaper: 'ft', discrete: true });
  assert.equal(all.length, 5);
  assert.match(all[4], /Discreet pickup/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RATE_CARD_DEFAULTS, RATE_CARD_KEYS, effectiveRateCard, rateCardProblems } from './rateCard.ts';

test('nothing saved: every price is the default', () => {
  assert.deepEqual(effectiveRateCard(null), { ...RATE_CARD_DEFAULTS });
  assert.deepEqual(effectiveRateCard({}), { ...RATE_CARD_DEFAULTS });
});

test('saved prices win; unusable ones fall back to the default', () => {
  const card = effectiveRateCard({
    per_km_s: 2.5, // used
    per_km_v: 0, // a zero price: default
    per_min_s: '', // blank: default
    per_min_v: -1, // negative: default
    min_fare_v: 60, // used
    day_s: 'abc', // not a number: default
    hourly_s_rate: '70', // numeric string: used
  });
  assert.equal(card.per_km_s, 2.5);
  assert.equal(card.per_km_v, RATE_CARD_DEFAULTS.per_km_v);
  assert.equal(card.per_min_s, RATE_CARD_DEFAULTS.per_min_s);
  assert.equal(card.per_min_v, RATE_CARD_DEFAULTS.per_min_v);
  assert.equal(card.min_fare_v, 60);
  assert.equal(card.day_s, RATE_CARD_DEFAULTS.day_s);
  assert.equal(card.hourly_s_rate, 70);
});

test('zero is kept where it means "none"', () => {
  const card = effectiveRateCard({ base_v: 0, evening_supplement: 0, peak_surcharge_pct: 0, cc_charge: 0, membership: 0 });
  assert.equal(card.base_v, 0);
  assert.equal(card.evening_supplement, 0);
  assert.equal(card.peak_surcharge_pct, 0);
  assert.equal(card.cc_charge, 0);
  assert.equal(card.membership, RATE_CARD_DEFAULTS.membership);
});

test('other keys in the saved document pass through untouched', () => {
  assert.equal(effectiveRateCard({ note: 'x' }).note, 'x');
});

test('rateCardProblems flags exactly the boxes that cannot be saved', () => {
  const good = Object.fromEntries(RATE_CARD_KEYS.map((k) => [k, String(RATE_CARD_DEFAULTS[k])]));
  assert.deepEqual(rateCardProblems(good), []);
  assert.deepEqual(
    rateCardProblems({ ...good, per_km_s: '', airport_v: '0', base_s: '0', cc_charge: '-3', day_v: 'x' }),
    ['airport_v', 'day_v', 'per_km_s', 'cc_charge'],
  );
  // Keys that weren't on the form aren't checked.
  assert.deepEqual(rateCardProblems({ per_km_s: '2.4' }), []);
});

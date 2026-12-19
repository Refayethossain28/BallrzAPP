import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewYear, tripYearMonth, yearInReview, type ReviewTrip } from './yearReview.ts';

const trip = (o: Partial<ReviewTrip>): ReviewTrip => ({
  status: 'completed', date: '2026-03-10', pickup: 'Mayfair', dropoff: 'The Savoy',
  vehicle: 'Mercedes S-Class', driverId: 'd1', driverName: 'Tom', ...o,
});

test('reviewYear covers last year during January, this year otherwise', () => {
  assert.equal(reviewYear(new Date(2027, 0, 15)), 2026);
  assert.equal(reviewYear(new Date(2026, 1, 1)), 2026);
  assert.equal(reviewYear(new Date(2026, 11, 19)), 2026);
});

test('tripYearMonth reads booking dates and rejects junk', () => {
  assert.deepEqual(tripYearMonth('2026-03-10'), { year: 2026, month: 2 });
  assert.deepEqual(tripYearMonth('2026-12-31'), { year: 2026, month: 11 });
  assert.equal(tripYearMonth(''), null);
  assert.equal(tripYearMonth('soon'), null);
  assert.equal(tripYearMonth('2026-13-01'), null);
  assert.equal(tripYearMonth(undefined), null);
});

test('only completed journeys dated in the year count', () => {
  const r = yearInReview([
    trip({}),
    trip({ status: 'upcoming' }),
    trip({ status: 'cancelled' }),
    trip({ date: '2025-12-31' }),
    trip({ date: '' }),
  ], 2026);
  assert.equal(r.journeys, 1);
});

test('a convoy counts once, however many vans', () => {
  const r = yearInReview([trip({ convoyVan: 1 }), trip({ convoyVan: 2 }), trip({ convoyVan: 3 })], 2026);
  assert.equal(r.journeys, 1);
});

test('airport journeys are detected at either end', () => {
  const r = yearInReview([
    trip({ dropoff: 'Heathrow T5' }),
    trip({ pickup: 'Gatwick North Terminal', dropoff: 'Chelsea' }),
    trip({ dropoff: 'Luton' }),
    trip({ dropoff: 'Luton Road, Harpenden' }),
  ], 2026);
  assert.equal(r.airport, 3);
});

test('chauffeurs are counted once each and unassigned trips are ignored', () => {
  const r = yearInReview([
    trip({ driverId: 'd1' }), trip({ driverId: 'd1' }), trip({ driverId: 'd2' }),
    trip({ driverId: null, driverName: 'TBA' }), trip({ driverId: null, driverName: '' }),
  ], 2026);
  assert.equal(r.chauffeurs, 2);
});

test('top vehicle, destination and busiest month are the most frequent', () => {
  const r = yearInReview([
    trip({ dropoff: 'Heathrow T5', vehicle: 'Mercedes V-Class', date: '2026-06-01' }),
    trip({ dropoff: 'heathrow t5 ', date: '2026-06-20' }),
    trip({ dropoff: 'The Savoy', date: '2026-06-21' }),
    trip({ dropoff: 'Heathrow T5', date: '2026-02-01' }),
  ], 2026);
  assert.deepEqual(r.topDestination, { name: 'Heathrow T5', count: 3 });
  assert.deepEqual(r.topVehicle, { name: 'Mercedes S-Class', count: 3 });
  assert.deepEqual(r.busiestMonth, { month: 5, count: 3 });
});

test('no journeys gives zeros and no highlights', () => {
  const r = yearInReview([], 2026);
  assert.deepEqual(r, {
    year: 2026, journeys: 0, airport: 0, chauffeurs: 0,
    topVehicle: null, topDestination: null, busiestMonth: null,
  });
});

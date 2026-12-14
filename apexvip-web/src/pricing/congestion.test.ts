import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inCongestionZone, routeEntersCongestionZone, congestionHours, congestionCharge, easterSunday,
} from './congestion.ts';

const P = (lat: number, lng: number) => ({ lat, lng });
const INSIDE = {
  trafalgarSquare: P(51.5080, -0.1281), bank: P(51.5133, -0.0890), oxfordCircus: P(51.5152, -0.1419),
  waterloo: P(51.5031, -0.1132), londonBridge: P(51.5050, -0.0865), liverpoolStreet: P(51.5178, -0.0823),
  russellSquare: P(51.5230, -0.1246), borough: P(51.5011, -0.0943), westminsterAbbey: P(51.4993, -0.1273),
  mayfair: P(51.5098, -0.1460),
};
const OUTSIDE = {
  paddington: P(51.5154, -0.1755), camdenTown: P(51.5392, -0.1426), kensington: P(51.5009, -0.1925),
  canaryWharf: P(51.5054, -0.0235), heathrow: P(51.4700, -0.4543), upperStreet: P(51.5410, -0.1028),
  brixton: P(51.4613, -0.1156), whitechapel: P(51.5194, -0.0612), pimlico: P(51.4893, -0.1334),
  hydePark: P(51.5073, -0.1657), bermondsey: P(51.4979, -0.0637),
};

test('well-known places sit on the right side of the zone boundary', () => {
  for (const [name, p] of Object.entries(INSIDE)) assert.equal(inCongestionZone(p), true, name);
  for (const [name, p] of Object.entries(OUTSIDE)) assert.equal(inCongestionZone(p), false, name);
});

test('junk points are never in the zone', () => {
  assert.equal(inCongestionZone(P(NaN, -0.12)), false);
  assert.equal(inCongestionZone(null as never), false);
  assert.equal(inCongestionZone(P(91, 0)), false);
});

test('a route enters when a point is inside or a leg crosses the zone', () => {
  assert.equal(routeEntersCongestionZone([OUTSIDE.paddington, INSIDE.oxfordCircus]), true);
  // Two outside ends, but the straight leg runs through the City.
  assert.equal(routeEntersCongestionZone([OUTSIDE.hydePark, OUTSIDE.whitechapel]), true);
  // Around the outside: Heathrow to Paddington never comes near.
  assert.equal(routeEntersCongestionZone([OUTSIDE.heathrow, P(51.49, -0.30), OUTSIDE.paddington]), false);
  assert.equal(routeEntersCongestionZone([OUTSIDE.brixton, OUTSIDE.canaryWharf]), false);
  assert.equal(routeEntersCongestionZone([]), false);
  assert.equal(routeEntersCongestionZone(null), false);
  assert.equal(routeEntersCongestionZone([P(NaN, 0), INSIDE.bank]), true);
});

test('Easter dates', () => {
  assert.deepEqual(easterSunday(2026), [4, 5]);
  assert.deepEqual(easterSunday(2027), [3, 28]);
  assert.deepEqual(easterSunday(2025), [4, 20]);
});

test('charging hours: weekdays, weekends, bank holidays and the Christmas break', () => {
  const WD = { start: 420, end: 1080 }, WE = { start: 720, end: 1080 };
  assert.deepEqual(congestionHours('2026-12-14'), WD); // Monday
  assert.deepEqual(congestionHours('2026-12-12'), WE); // Saturday
  assert.deepEqual(congestionHours('2026-12-13'), WE); // Sunday
  assert.deepEqual(congestionHours('2026-12-24'), WD); // Christmas Eve is charged
  for (const d of ['2026-12-25', '2026-12-28', '2026-12-31', '2027-01-01']) assert.equal(congestionHours(d), null, d);
  assert.deepEqual(congestionHours('2027-01-04'), WD); // first Monday back
  // 1 Jan 2028 is a Saturday: the bank holiday is Monday 3rd, so the break runs to then.
  assert.equal(congestionHours('2028-01-03'), null);
  assert.deepEqual(congestionHours('2028-01-04'), WD);
  // 2026 bank holidays run weekend hours.
  for (const d of ['2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31']) {
    assert.deepEqual(congestionHours(d), WE, d);
  }
  assert.deepEqual(congestionHours('2026-05-05'), WD);
  // No usable date: assume a weekday.
  assert.deepEqual(congestionHours(''), WD);
  assert.deepEqual(congestionHours('2026-02-30'), WD);
});

test('congestionCharge adds the amount only for zone routes in charging hours', () => {
  const route = [OUTSIDE.paddington, INSIDE.bank];
  const base = { path: route, date: '2026-12-14', durationMin: 30, amount: 18 };
  assert.equal(congestionCharge({ ...base, time: '08:00' }), 18);
  assert.equal(congestionCharge({ ...base, time: '17:59' }), 18);
  assert.equal(congestionCharge({ ...base, time: '18:00' }), 0);
  assert.equal(congestionCharge({ ...base, time: '06:00' }), 0);
  assert.equal(congestionCharge({ ...base, time: '06:45' }), 18); // still driving at 07:00
  assert.equal(congestionCharge({ ...base, date: '2026-12-12', time: '10:00' }), 0); // Saturday morning
  assert.equal(congestionCharge({ ...base, date: '2026-12-12', time: '12:30' }), 18);
  assert.equal(congestionCharge({ ...base, date: '2026-12-25', time: '12:30' }), 0);
  assert.equal(congestionCharge({ ...base, time: '' }), 18); // no time: the charge runs that day
  assert.equal(congestionCharge({ ...base, time: '08:00', path: [OUTSIDE.heathrow, OUTSIDE.paddington] }), 0);
});

test('congestionCharge treats a missing or zero amount as switched off', () => {
  const trip = { path: [INSIDE.bank], date: '2026-12-14', time: '09:00', durationMin: 20 };
  assert.equal(congestionCharge({ ...trip, amount: 0 }), 0);
  assert.equal(congestionCharge({ ...trip, amount: -5 }), 0);
  assert.equal(congestionCharge({ ...trip, amount: 'x' }), 0);
  assert.equal(congestionCharge({ ...trip, amount: undefined }), 0);
  assert.equal(congestionCharge({ ...trip, amount: '15.5' }), 15.5);
});

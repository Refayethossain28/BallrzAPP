import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isValidFix, straightLineEta, roadEta, needsReroute, currentEta, isArriving,
  etaLabel, distanceLabel, locationFreshness,
  STALE_AFTER_MS, REROUTE_AFTER_MS, MAX_ACCURACY_M,
} from './eta.ts';

// Two real London points ~2.0 km apart (Mayfair → Soho, roughly east).
const MAYFAIR = { lat: 51.5099, lng: -0.1478 };
const SOHO = { lat: 51.5136, lng: -0.1365 };

test('isValidFix rejects junk, null island and vague fixes', () => {
  assert.equal(isValidFix(51.5, -0.12), true);
  assert.equal(isValidFix('51.5', '-0.12'), true);
  assert.equal(isValidFix(0, 0), false);
  assert.equal(isValidFix(null, -0.1), false);
  assert.equal(isValidFix('', ''), false);
  assert.equal(isValidFix(NaN, 1), false);
  assert.equal(isValidFix(91, 0), false);
  assert.equal(isValidFix(51.5, 181), false);
  assert.equal(isValidFix(51.5, -0.12, 30), true);
  assert.equal(isValidFix(51.5, -0.12, MAX_ACCURACY_M + 1), false);
});

test('straightLineEta: distance × road factor at city speed, never 0 min', () => {
  const e = straightLineEta(MAYFAIR, SOHO);
  assert.equal(e.source, 'estimate');
  assert.ok(e.km > 1.0 && e.km < 1.5, `km ${e.km}`);          // ~0.88 km straight × 1.35
  assert.equal(e.minutes, Math.round(e.km * 2.5));
  assert.equal(straightLineEta(MAYFAIR, MAYFAIR).minutes, 1);
});

test('roadEta converts OSRM seconds/metres; rejects junk', () => {
  assert.deepEqual(roadEta(540, 2300), { minutes: 9, km: 2.3, source: 'road' });
  assert.deepEqual(roadEta(10, 50), { minutes: 1, km: 0.1, source: 'road' });
  assert.equal(roadEta(NaN, 100), null);
  assert.equal(roadEta(-1, 100), null);
});

test('needsReroute: first fix, after a minute, or after moving 250 m', () => {
  const t = 1_000_000;
  assert.equal(needsReroute(null, MAYFAIR, t), true);
  const last = { ...MAYFAIR, at: t };
  assert.equal(needsReroute(last, MAYFAIR, t + 10_000), false);
  assert.equal(needsReroute(last, MAYFAIR, t + REROUTE_AFTER_MS), true);
  assert.equal(needsReroute(last, { lat: MAYFAIR.lat + 0.001, lng: MAYFAIR.lng }, t + 5_000), false); // ~110 m
  assert.equal(needsReroute(last, { lat: MAYFAIR.lat + 0.003, lng: MAYFAIR.lng }, t + 5_000), true);  // ~330 m
});

test('currentEta: road route shrinks as the driver closes in; else straight line', () => {
  const route = { minutes: 10, km: 2.0, source: 'road' as const, fromKm: 0.88 };
  // Same spot as when routed → the route as given.
  const atStart = currentEta(MAYFAIR, SOHO, { ...route, fromKm: straightKm(MAYFAIR, SOHO) });
  assert.deepEqual(atStart, { minutes: 10, km: 2.0, source: 'road' });
  // Halfway there → about half.
  const mid = { lat: (MAYFAIR.lat + SOHO.lat) / 2, lng: (MAYFAIR.lng + SOHO.lng) / 2 };
  const half = currentEta(mid, SOHO, { ...route, fromKm: straightKm(MAYFAIR, SOHO) });
  assert.equal(half.minutes, 5);
  assert.equal(half.source, 'road');
  // No route yet → straight-line estimate.
  assert.equal(currentEta(MAYFAIR, SOHO, null).source, 'estimate');
});

test('isArriving within 150 m', () => {
  assert.equal(isArriving(SOHO, { lat: SOHO.lat + 0.001, lng: SOHO.lng }), true);  // ~110 m
  assert.equal(isArriving(MAYFAIR, SOHO), false);
});

test('etaLabel and distanceLabel', () => {
  assert.equal(etaLabel(0.2), '1 min');
  assert.equal(etaLabel(14), '14 min');
  assert.equal(etaLabel(65), '1 h 05 min');
  assert.equal(distanceLabel(0.43), '0.4 km away');
  assert.equal(distanceLabel(12.6), '13 km away');
  assert.equal(distanceLabel(NaN), '');
});

test('locationFreshness: live while recent, "last seen" once stale', () => {
  const now = 10_000_000;
  assert.deepEqual(locationFreshness(now - 3_000, now), { stale: false, label: 'Live GPS · updated just now' });
  assert.deepEqual(locationFreshness(now - 42_000, now), { stale: false, label: 'Live GPS · updated 42s ago' });
  assert.deepEqual(locationFreshness(now - STALE_AFTER_MS, now), { stale: true, label: 'Last seen 2 min ago' });
  assert.deepEqual(locationFreshness(now - 3 * 3600_000, now), { stale: true, label: 'Last seen over an hour ago' });
  assert.equal(locationFreshness(null, now).stale, true);
  // Server clock slightly ahead of ours: never "updated -2s ago".
  assert.equal(locationFreshness(now + 2_000, now).label, 'Live GPS · updated just now');
});

function straightKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371, r = (d: number) => (d * Math.PI) / 180;
  const x = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

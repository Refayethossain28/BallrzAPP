/**
 * Live trip ETA from the chauffeur's real GPS position.
 *
 * The driver app streams its position to `driver_locations/{uid}` while a trip
 * is under way; the client's tracker turns each fix into an arrival estimate.
 * A road route (OSRM) is preferred and re-fetched only when the driver has
 * moved or the last one is old; between routes — or when routing is down — a
 * straight-line estimate fills in. Every value shown to the client says how
 * fresh the position behind it is, so a stalled phone never reads as "live".
 */

import { haversineKm } from '../dispatch/match.ts';

export interface LatLng { lat: number; lng: number }

/** City roads are rarely straight: straight-line km × this ≈ road km. */
export const ROAD_FACTOR = 1.35;
/** London average including traffic, ~24 km/h. */
export const CITY_MIN_PER_KM = 2.5;
/** A position older than this is "last seen", not live. */
export const STALE_AFTER_MS = 2 * 60_000;
/** Re-fetch the road route at most this often … */
export const REROUTE_AFTER_MS = 60_000;
/** … or sooner once the driver has moved this far from where it was fetched. */
export const REROUTE_AFTER_M = 250;
/** Closer than this, the chauffeur is effectively there. */
export const ARRIVING_WITHIN_M = 150;
/** Fixes vaguer than this (cell-tower / IP guesses) aren't plotted. */
export const MAX_ACCURACY_M = 1500;

/** A usable GPS fix: real numbers, on Earth, not the 0,0 "null island". */
export function isValidFix(lat: unknown, lng: unknown, accuracyM?: unknown): boolean {
  const a = Number(lat), b = Number(lng);
  if (lat === null || lng === null || lat === '' || lng === '') return false;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  if (Math.abs(a) > 90 || Math.abs(b) > 180) return false;
  if (a === 0 && b === 0) return false;
  if (accuracyM != null && Number.isFinite(Number(accuracyM)) && Number(accuracyM) > MAX_ACCURACY_M) return false;
  return true;
}

export interface Eta {
  minutes: number;
  km: number;
  source: 'road' | 'estimate';
}

/** Straight-line estimate: distance × road factor at city speed (≥ 1 min). */
export function straightLineEta(from: LatLng, to: LatLng): Eta {
  const km = haversineKm(from.lat, from.lng, to.lat, to.lng) * ROAD_FACTOR;
  return { km: round1(km), minutes: Math.max(1, Math.round(km * CITY_MIN_PER_KM)), source: 'estimate' };
}

/** A road route's duration/distance, as an Eta (≥ 1 min). */
export function roadEta(durationSec: number, distanceM: number): Eta | null {
  if (!Number.isFinite(durationSec) || !Number.isFinite(distanceM) || durationSec < 0 || distanceM < 0) return null;
  return { minutes: Math.max(1, Math.round(durationSec / 60)), km: round1(distanceM / 1000), source: 'road' };
}

export interface RoutedAt { lat: number; lng: number; at: number }

/** Fetch a fresh road route? Yes when there's none, it's old, or the driver has moved on. */
export function needsReroute(last: RoutedAt | null, pos: LatLng, now: number): boolean {
  if (!last) return true;
  if (now - last.at >= REROUTE_AFTER_MS) return true;
  return haversineKm(last.lat, last.lng, pos.lat, pos.lng) * 1000 >= REROUTE_AFTER_M;
}

/**
 * The best current estimate: the road route, scaled by how much of its
 * straight-line distance is left (so it keeps moving between fetches), else
 * the straight-line estimate.
 */
export function currentEta(pos: LatLng, target: LatLng, route: (Eta & { fromKm: number }) | null): Eta {
  const est = straightLineEta(pos, target);
  if (!route || route.source !== 'road' || !(route.fromKm > 0)) return est;
  const leftKm = haversineKm(pos.lat, pos.lng, target.lat, target.lng);
  const share = Math.min(1.5, leftKm / route.fromKm);
  return { minutes: Math.max(1, Math.round(route.minutes * share)), km: round1(route.km * share), source: 'road' };
}

/** Within arriving distance of the target. */
export function isArriving(pos: LatLng, target: LatLng): boolean {
  return haversineKm(pos.lat, pos.lng, target.lat, target.lng) * 1000 <= ARRIVING_WITHIN_M;
}

/** "1 min", "14 min", "1 h 05 min". */
export function etaLabel(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  return `${h} h ${String(r).padStart(2, '0')} min`;
}

/** "0.4 km away", "12 km away". */
export function distanceLabel(km: number): string {
  if (!Number.isFinite(km) || km < 0) return '';
  return km < 10 ? `${km.toFixed(1)} km away` : `${Math.round(km)} km away`;
}

export interface Freshness { stale: boolean; label: string }

/** How recent the position is, in words, from its server timestamp. */
export function locationFreshness(updatedAtMs: number | null | undefined, now: number): Freshness {
  if (!updatedAtMs || !Number.isFinite(updatedAtMs)) return { stale: true, label: 'Waiting for location…' };
  const s = Math.max(0, Math.round((now - updatedAtMs) / 1000));
  if (now - updatedAtMs >= STALE_AFTER_MS) {
    const m = Math.round(s / 60);
    return { stale: true, label: m < 60 ? `Last seen ${m} min ago` : 'Last seen over an hour ago' };
  }
  return { stale: false, label: s < 10 ? 'Live GPS · updated just now' : `Live GPS · updated ${s}s ago` };
}

function round1(n: number): number { return Math.round(n * 10) / 10; }

/**
 * Year in review, worked out from the client's own bookings. Every figure is
 * counted from what a booking actually records (date, status, places, car,
 * chauffeur); nothing is estimated.
 */

import { airportFor } from '../pricing/airports.ts';

export interface ReviewTrip {
  status?: string;
  date?: string;
  pickup?: string;
  dropoff?: string;
  vehicle?: string;
  driverId?: string | null;
  driverName?: string;
  /** Convoy bookings are one document per van; only van 1 counts as the journey. */
  convoyVan?: number | null;
}

export interface Tally { name: string; count: number }

export interface YearReview {
  year: number;
  /** Completed journeys dated in `year`. */
  journeys: number;
  /** Of those, journeys to or from a London airport. */
  airport: number;
  /** Different chauffeurs who drove those journeys. */
  chauffeurs: number;
  topVehicle: Tally | null;
  topDestination: Tally | null;
  /** month is 0–11. */
  busiestMonth: { month: number; count: number } | null;
}

/** The year the review covers: last year during January, otherwise this year. */
export function reviewYear(now: Date): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

/** Year and month (0–11) of a booking date, or null when it can't be read. */
export function tripYearMonth(date: unknown): { year: number; month: number } | null {
  const s = String(date ?? '').trim();
  const iso = /^(\d{4})-(\d{2})-\d{2}/.exec(s);
  if (iso) {
    const month = Number(iso[2]) - 1;
    return month >= 0 && month <= 11 ? { year: Number(iso[1]), month } : null;
  }
  if (!s) return null;
  const t = Date.parse(s);
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  return { year: d.getFullYear(), month: d.getMonth() };
}

function topOf(values: string[]): Tally | null {
  const counts = new Map<string, Tally>();
  for (const v of values) {
    const name = v.trim();
    if (!name) continue;
    const key = name.toLowerCase();
    const cur = counts.get(key);
    if (cur) cur.count++;
    else counts.set(key, { name, count: 1 });
  }
  let best: Tally | null = null;
  for (const t of counts.values()) if (!best || t.count > best.count) best = t;
  return best;
}

export function yearInReview(trips: readonly ReviewTrip[], year: number): YearReview {
  const done = (trips || []).filter((t) => {
    if (!t || t.status !== 'completed') return false;
    if (t.convoyVan != null && Number(t.convoyVan) > 1) return false;
    const ym = tripYearMonth(t.date);
    return !!ym && ym.year === year;
  });

  const airport = done.filter((t) => airportFor(t.pickup) || airportFor(t.dropoff)).length;

  const drivers = new Set<string>();
  for (const t of done) {
    const id = String(t.driverId || t.driverName || '').trim().toLowerCase();
    if (id && id !== 'tba') drivers.add(id);
  }

  const months = new Array(12).fill(0);
  for (const t of done) months[tripYearMonth(t.date)!.month]++;
  let busiestMonth: YearReview['busiestMonth'] = null;
  months.forEach((count, month) => {
    if (count > 0 && (!busiestMonth || count > busiestMonth.count)) busiestMonth = { month, count };
  });

  return {
    year,
    journeys: done.length,
    airport,
    chauffeurs: drivers.size,
    topVehicle: topOf(done.map((t) => t.vehicle || '')),
    topDestination: topOf(done.map((t) => t.dropoff || '')),
    busiestMonth,
  };
}

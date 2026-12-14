/**
 * London Congestion Charge — when a quoted trip has to pay it.
 *
 * The fare engine adds the operator's congestion amount (settings/pricing
 * `cc_charge`) to a point-to-point or airport fare when BOTH hold:
 *   1. the driving route crosses into the zone, and
 *   2. the trip runs during charging hours.
 * The amount is a pass-through: it is added after the £5 rounding and is
 * not subject to the weekend surcharge, so the guest sees the exact charge.
 *
 * ZONE. The charging zone is the area inside London's Inner Ring Road
 * (Marylebone/Euston/Pentonville Roads, City Road, Old Street, Great Eastern
 * Street, Commercial Street, Mansell Street, Tower Bridge, New Kent Road,
 * Kennington Lane, Vauxhall Bridge Road, Grosvenor Place, Park Lane and
 * Edgware Road). The outline below follows those roads junction to
 * junction, so it is accurate to within roughly 100 m. The boundary roads
 * themselves are free to drive, and a route that only runs along them may
 * be judged either way.
 *
 * HOURS (TfL). 07:00–18:00 Monday to Friday, 12:00–18:00 at weekends and on
 * bank holidays, and no charge from Christmas Day to the New Year's Day bank
 * holiday inclusive. England's regular bank holidays are computed; one-off
 * extra ones (a coronation, say) are not.
 */

import type { LatLng } from '../trips/eta.ts';

/** Zone outline as [lat, lng], clockwise from Marble Arch. */
export const CONGESTION_ZONE: ReadonlyArray<readonly [number, number]> = [
  [51.5131, -0.1589], // Marble Arch
  [51.5204, -0.1697], // Edgware Road / Marylebone flyover
  [51.5229, -0.1570], // Marylebone Road / Baker Street
  [51.5239, -0.1440], // Euston Road / Great Portland Street
  [51.5257, -0.1350], // Euston Road / Gower Street
  [51.5296, -0.1260], // Euston Road / St Pancras
  [51.5308, -0.1205], // King's Cross / Pentonville Road
  [51.5322, -0.1057], // Angel
  [51.5256, -0.0876], // Old Street roundabout
  [51.5262, -0.0832], // Old Street / Great Eastern Street
  [51.5237, -0.0772], // Shoreditch: Great Eastern St / Commercial St
  [51.5154, -0.0721], // Commercial Street / Whitechapel High Street
  [51.5140, -0.0737], // Aldgate: Mansell Street
  [51.5098, -0.0730], // Mansell Street / Tower Hill
  [51.5076, -0.0753], // Tower Bridge, north end
  [51.5036, -0.0752], // Tower Bridge, south end
  [51.4947, -0.0838], // Tower Bridge Road / New Kent Road
  [51.4952, -0.0995], // Elephant & Castle
  [51.4889, -0.1047], // Newington Butts / Kennington Lane
  [51.4863, -0.1232], // Vauxhall Cross
  [51.4889, -0.1271], // Vauxhall Bridge, north end
  [51.4960, -0.1425], // Vauxhall Bridge Road / Victoria
  [51.5026, -0.1519], // Hyde Park Corner
];

/** Charging hours as minutes after midnight: [opens, closes). */
export const WEEKDAY_HOURS = { start: 7 * 60, end: 18 * 60 } as const;
export const WEEKEND_HOURS = { start: 12 * 60, end: 18 * 60 } as const;

const isPoint = (p: unknown): p is LatLng =>
  !!p && Number.isFinite((p as LatLng).lat) && Number.isFinite((p as LatLng).lng)
  && Math.abs((p as LatLng).lat) <= 90 && Math.abs((p as LatLng).lng) <= 180;

/** Is this point inside the charging zone? (Ray casting; x = lng, y = lat.) */
export function inCongestionZone(p: LatLng): boolean {
  if (!isPoint(p)) return false;
  let inside = false;
  const z = CONGESTION_ZONE;
  for (let i = 0, j = z.length - 1; i < z.length; j = i++) {
    const [yi, xi] = z[i];
    const [yj, xj] = z[j];
    if ((yi > p.lat) !== (yj > p.lat) && p.lng < ((xj - xi) * (p.lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function cross(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** Do segments a→b and c→d properly cross? */
function segmentsCross(a: LatLng, b: LatLng, c: readonly [number, number], d: readonly [number, number]): boolean {
  const d1 = cross(c[1], c[0], d[1], d[0], a.lng, a.lat);
  const d2 = cross(c[1], c[0], d[1], d[0], b.lng, b.lat);
  const d3 = cross(a.lng, a.lat, b.lng, b.lat, c[1], c[0]);
  const d4 = cross(a.lng, a.lat, b.lng, b.lat, d[1], d[0]);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Does a driving route enter the zone? `path` is the route's points in order
 * (a simplified road geometry is enough, because every leg is also checked for
 * crossing the boundary). With only a start and an end, this is the straight
 * line between them, a rougher guess.
 */
export function routeEntersCongestionZone(path: ReadonlyArray<LatLng> | null | undefined): boolean {
  const pts = (path || []).filter(isPoint);
  if (!pts.length) return false;
  if (pts.some(inCongestionZone)) return true;
  const z = CONGESTION_ZONE;
  for (let i = 1; i < pts.length; i++) {
    for (let k = 0, m = z.length - 1; k < z.length; m = k++) {
      if (segmentsCross(pts[i - 1], pts[i], z[m], z[k])) return true;
    }
  }
  return false;
}

/** Easter Sunday for a year, as [month 1–12, day] (anonymous Gregorian). */
export function easterSunday(year: number): [number, number] {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

const DAY_MS = 86_400_000;
const utc = (y: number, m: number, d: number): number => Date.UTC(y, m - 1, d);
const weekday = (t: number): number => new Date(t).getUTCDay(); // 0 = Sunday
/** The first Monday on or after a date. */
const mondayFrom = (t: number): number => t + ((8 - weekday(t)) % 7) * DAY_MS;
/** The last Monday on or before a date. */
const mondayUpTo = (t: number): number => t - ((weekday(t) + 6) % 7) * DAY_MS;

/** England & Wales bank holidays between Easter and August (the rest fall in the free Christmas break). */
function springSummerBankHolidays(year: number): number[] {
  const [em, ed] = easterSunday(year);
  const easter = utc(year, em, ed);
  return [
    easter - 2 * DAY_MS, // Good Friday
    easter + DAY_MS, // Easter Monday
    mondayFrom(utc(year, 5, 1)), // Early May
    mondayUpTo(utc(year, 5, 31)), // Spring
    mondayUpTo(utc(year, 8, 31)), // Summer
  ];
}

/** New Year's Day bank holiday: 1 January, or the Monday after when it falls at a weekend. */
function newYearBankHoliday(year: number): number {
  const jan1 = utc(year, 1, 1);
  const wd = weekday(jan1);
  return wd === 6 ? jan1 + 2 * DAY_MS : wd === 0 ? jan1 + DAY_MS : jan1;
}

function parseDate(date: string | null | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || '').trim());
  if (!m) return null;
  const t = utc(+m[1], +m[2], +m[3]);
  const d = new Date(t);
  return d.getUTCMonth() + 1 === +m[2] && d.getUTCDate() === +m[3] ? t : null;
}

/**
 * Charging hours on a London date ('YYYY-MM-DD'), or null when the charge
 * doesn't apply all day. With no date, a weekday is assumed.
 */
export function congestionHours(date?: string | null): { start: number; end: number } | null {
  const t = parseDate(date);
  if (t == null) return { ...WEEKDAY_HOURS };
  const d = new Date(t);
  const year = d.getUTCFullYear();
  if (d.getUTCMonth() === 11 && d.getUTCDate() >= 25) return null;
  if (d.getUTCMonth() === 0 && t <= newYearBankHoliday(year)) return null;
  const wd = weekday(t);
  if (wd === 0 || wd === 6 || springSummerBankHolidays(year).includes(t)) return { ...WEEKEND_HOURS };
  return { ...WEEKDAY_HOURS };
}

const parseTime = (time: string | null | undefined): number | null => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(time || '').trim());
  if (!m || +m[1] > 23 || +m[2] > 59) return null;
  return +m[1] * 60 + +m[2];
};

export interface CongestionInput {
  /** The driving route's points, start to end. */
  path: ReadonlyArray<LatLng> | null | undefined;
  /** Pickup date, 'YYYY-MM-DD' (London). */
  date?: string | null;
  /** Pickup time, 'HH:MM' (London). */
  time?: string | null;
  /** Expected journey length in minutes. */
  durationMin?: number | null;
  /** The operator's congestion amount in £ (settings/pricing cc_charge). */
  amount: unknown;
}

/**
 * The congestion amount to add to a fare (£, 2dp), or 0. A trip counts when
 * any part of it, from pickup to the expected arrival, falls in charging
 * hours. With no pickup time, it counts on any day the charge runs.
 */
export function congestionCharge(input: CongestionInput): number {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (!routeEntersCongestionZone(input.path)) return 0;
  const hours = congestionHours(input.date);
  if (!hours) return 0;
  const start = parseTime(input.time);
  if (start != null) {
    const mins = Number(input.durationMin);
    const end = start + (Number.isFinite(mins) && mins > 0 ? mins : 0);
    if (!(start < hours.end && end >= hours.start)) return 0;
  }
  return Math.round(amount * 100) / 100;
}

/**
 * Fixed airport fares. The admin Pricing screen sets one S-Class and one
 * V-Class price per airport (heathrow_s, gatwick_v, …). A trip gets the fixed
 * price when exactly one end is one of these airports and the other end is in
 * the London area; anything else is priced by distance.
 */

export type AirportKey = 'heathrow' | 'gatwick' | 'stansted' | 'luton' | 'city';
export type LatLng = { lat: number; lng: number };

export const AIRPORT_NAMES: Record<AirportKey, string> = {
  heathrow: 'Heathrow',
  gatwick: 'Gatwick',
  stansted: 'Stansted',
  luton: 'Luton',
  city: 'London City',
};

/** Charing Cross, the traditional centre of London. */
export const CENTRAL_LONDON: LatLng = { lat: 51.5074, lng: -0.1278 };
/** Fixed fares cover a pickup or drop-off within 20 miles of central London. */
export const FIXED_AIRPORT_RADIUS_KM = 32.2;

/**
 * The fixed-rate airport a place names, or null. Matches the app's airport
 * list ("Heathrow T5", "Gatwick North", "City Airport", …) and typed addresses
 * that name the airport. Bare "Stansted" and "Luton" count only on their own,
 * since both are also towns; "LHR", "LGW" and "LCY" count as airport codes.
 */
export function airportFor(place: unknown): AirportKey | null {
  const s = String(place ?? '').toLowerCase().trim();
  if (!s) return null;
  if (/\bheathrow\b|\blhr\b/.test(s)) return 'heathrow';
  if (/\bgatwick\b|\blgw\b/.test(s)) return 'gatwick';
  if (/\bstansted airport\b|^stansted$/.test(s)) return 'stansted';
  if (/\bluton airport\b|^luton$/.test(s)) return 'luton';
  if (/\bcity airport\b|\blcy\b/.test(s)) return 'city';
  return null;
}

function km(a: LatLng, b: LatLng): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const dLat = r(b.lat - a.lat);
  const dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function isLatLng(p: unknown): p is LatLng {
  const q = p as LatLng | null | undefined;
  return !!q && Number.isFinite(q.lat) && Number.isFinite(q.lng);
}

/**
 * Which airport's fixed fare applies to a trip, or null for distance pricing.
 * Exactly one end must be a fixed-rate airport (airport to airport is priced
 * by distance). When the other end's position is known it must be within
 * FIXED_AIRPORT_RADIUS_KM of central London; when it isn't known (the route
 * couldn't be looked up) the fixed fare applies.
 */
export function fixedAirportFor(trip: {
  from: unknown;
  to: unknown;
  fromAt?: unknown;
  toAt?: unknown;
}): AirportKey | null {
  const a = airportFor(trip.from);
  const b = airportFor(trip.to);
  if ((a && b) || (!a && !b)) return null;
  const other = a ? trip.toAt : trip.fromAt;
  if (isLatLng(other) && km(other, CENTRAL_LONDON) > FIXED_AIRPORT_RADIUS_KM) return null;
  return (a || b) as AirportKey;
}

/** The admin's fixed price for an airport and vehicle class (rate-card keys heathrow_s, …). */
export function fixedAirportRate(card: Record<string, unknown>, airport: AirportKey, cls: 's' | 'v'): number {
  return Number(card[`${airport}_${cls}`]) || 0;
}

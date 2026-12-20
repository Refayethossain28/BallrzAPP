/**
 * Booking payload assembly — the money-path document the client writes to
 * `bookings/` on confirmation. Lifted from `confirmBooking()` in
 * apexvip-client.html so the field mapping (service labels, fare figures,
 * payment status, PA mode) has ONE tested implementation.
 *
 * Pure: the caller appends `createdAt: serverTimestamp()` and writes the doc.
 */

import { cleanCabinPrefs } from '../trips/cabinPrefs.ts';
import { cleanCostCode } from '../../../functions/src/statement.ts';

export const SERVICE_LABELS: Record<string, string> = {
  airport: 'Airport Transfer',
  hourly: 'By the Hour',
  day: 'By the Day',
  point: 'Point to Point',
};

export interface BookingDraft {
  serviceType?: string;
  pickup?: string;
  dropoff?: string;
  airport?: string;
  flight?: string;
  date?: string;
  time?: string;
  vehicle?: string;
  vehicleId?: string;
  concierge?: unknown;
}

export interface BookingPayloadInput {
  ref: string;
  clientId: string;
  clientName?: string;
  clientEmail?: string;
  /** E.164-ish phone from the profile — the lifecycle SMS sender reads
   *  booking.clientPhone; without it every SMS silently skips. */
  clientPhone?: string;
  booking: BookingDraft;
  /** VAT-inclusive total, base fare, discount and VAT from the fare engine. */
  fare: { total: number; base: number; discount: number; vat: number };
  /** APEX applied against this fare at checkout (0 when paid fully in cash). */
  apexRedeemed?: number;
  promoApplied?: boolean;
  squarePaymentId?: string | null;
  /** Stripe hold taken at booking (manual capture on completion). */
  stripePaymentIntentId?: string | null;
  /** Card saved for a journey too far ahead to hold. */
  stripeSetupIntentId?: string | null;
  paMode?: boolean;
  paPassenger?: unknown;
  location?: string;
  /** The client's own cabin choices (Journey preferences), for the driver's
   *  brief. Cleaned to known values; null when they chose nothing. */
  cabinPrefs?: unknown;
  /** The client's company cost code for this trip (their default, or one
   *  typed at checkout). Shown on statements and to the operations team. */
  costCode?: unknown;
}

/**
 * Build the bookings/ document. Throws on a payload that would produce an
 * undispatschable booking (no client, or no pickup AND no airport) — the
 * screens validate first, so throwing here is a last-line guard.
 */
export function buildBookingPayload(input: BookingPayloadInput): Record<string, unknown> {
  if (!input.clientId) throw new Error('booking payload requires clientId');
  const b = input.booking || {};
  if (!(b.pickup || '').trim() && !(b.airport || '').trim()) {
    throw new Error('booking payload requires a pickup or an airport');
  }
  const serviceType = b.serviceType || 'airport';
  const stripePI = input.stripePaymentIntentId || null;
  const stripeSI = stripePI ? null : (input.stripeSetupIntentId || null);
  // Optimistic until the server verifies the payment (onBookingCreated).
  const paymentStatus = input.squarePaymentId ? 'paid'
    : stripePI ? 'authorized'
    : stripeSI ? 'card_saved'
    : 'pending';
  return {
    ref: input.ref,
    clientId: input.clientId,
    clientName: input.clientName || '',
    clientEmail: input.clientEmail || '',
    clientPhone: input.clientPhone || '',
    serviceType,
    serviceLabel: SERVICE_LABELS[serviceType] || 'Airport Transfer',
    pickup: b.pickup || '',
    dropoff: b.dropoff || '',
    airport: b.airport || '',
    flight: b.flight || '',
    date: b.date || '',
    time: b.time || '',
    vehicle: b.vehicle || 'Mercedes S-Class',
    vehicleId: b.vehicleId || '',
    price: input.fare.total,
    baseFare: input.fare.base,
    discount: input.fare.discount,
    vat: input.fare.vat,
    apexRedeemed: Math.max(0, Math.floor(Number(input.apexRedeemed) || 0)),
    promoApplied: !!input.promoApplied,
    status: 'confirmed',
    squarePaymentId: input.squarePaymentId || null,
    paymentProvider: stripePI || stripeSI ? 'stripe' : (input.squarePaymentId ? 'square' : null),
    stripePaymentIntentId: stripePI,
    stripeSetupIntentId: stripeSI,
    paymentStatus,
    driverName: '',
    driverRating: null,
    driverPlate: '',
    location: input.location || 'london',
    concierge: b.concierge || null,
    cabinPrefs: cleanCabinPrefs(input.cabinPrefs),
    costCode: cleanCostCode(input.costCode) || null,
    paMode: !!input.paMode,
    paPassenger: input.paMode ? (input.paPassenger ?? null) : null,
  };
}

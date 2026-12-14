/**
 * ApexVIP — Firestore document shapes & callable I/O types.
 *
 * These describe the documents the Cloud Functions read and write. They are the
 * single place to see (and correct) the field names the three apps and the
 * backend must agree on — the reconciliation hazard called out in
 * docs/apexvip-backend-consolidation.md. All fields are optional because
 * documents are written incrementally from several clients; the functions defend
 * with `|| default` exactly as before. Cast a snapshot's `.data()` to one of
 * these at the read boundary, e.g. `snap.data() as Booking`.
 */

import type { FieldValue, Timestamp } from 'firebase-admin/firestore';

/** A Firestore timestamp as it can appear when read back (or being written). */
export type Stamp = Timestamp | FieldValue;

export type UserRole = 'admin' | 'driver' | 'client';

/** users/{uid} */
export interface User {
  role?: UserRole;
  referralCode?: string;
  referredBy?: string;
  apexBalance?: number;
  /** Signature-verified external wallet (set only by linkChainWallet) —
   *  the sole wallet whose on-chain deposits credit this account. */
  chainAddress?: string;
}

/** bookings/{bookingId} — the central object the three apps share. */
export interface Booking {
  status?: string; // 'pending'|'confirmed'|'paid'|'driver_assigned'|'en_route'|'arriving'|'completed'|'cancelled'
  ref?: string;
  bookingRef?: string;
  squarePaymentId?: string;
  /** 'stripe' for bookings paid through Stripe; absent for Square and bookings the team makes. */
  paymentProvider?: string;
  /** pending | authorized | card_saved | captured | auth_failed | capture_failed |
   *  released | not_charged | cancel_fee_review | cancel_fee_captured | refunded |
   *  partially_refunded | review. Set server-side once verified. */
  paymentStatus?: string;
  /** Fare held on the card (authorized at booking, or by authorizeSavedCards). */
  stripePaymentIntentId?: string;
  /** Card saved for a journey too far ahead to hold (authorized later). */
  stripeSetupIntentId?: string;
  stripeCustomerId?: string;
  stripePaymentMethodId?: string;
  /** Amount the client agreed to pay by card, in pence (server-verified). */
  stripeAmountMinor?: number;
  /** Convoy lead van: the whole party's total, which its payment covers. */
  convoyTotal?: number;
  /** Shared by every van of a convoy; the lead van carries the payment. */
  convoyId?: string;
  /** 1 for the lead van, which carries the payment. */
  convoyVan?: number;
  /** Set only by Cloud Functions once the payment is checked at Stripe. */
  paymentVerified?: boolean;
  paymentCapturedAt?: unknown;
  /** Pickup fixed at checkout (ms since epoch), from the intent's metadata. */
  stripePickupAtMs?: number | null;
  paymentChargeAttempt?: number;
  cancelledBy?: string;

  clientId?: string;
  clientName?: string;
  clientEmail?: string;
  clientPhone?: string;
  email?: string;
  phone?: string;

  driverId?: string;
  driverName?: string;

  baseFare?: number;
  price?: number;
  /**
   * London Congestion Charge included in baseFare, in pounds (per vehicle).
   * It goes to the driver in full rather than being split (driverEarning).
   */
  congestionCharge?: number;
  /** Amount taken off baseFare by a voucher (or the legacy promo), in pounds. */
  discount?: number;
  currency?: string;
  /** Voucher code the client applied (vouchers/{code}). */
  voucherCode?: string;
  /** Set only by Cloud Functions once the voucher use is counted and checked. */
  voucherVerified?: boolean;
  /** APEX applied against this fare at checkout (set by the client for display;
   *  the authoritative deduction is the coin_ledger redeem row). */
  apexRedeemed?: number;
  /** Set server-side when the client-written fare fails integrity checks. */
  fareFlagged?: boolean;

  pickup?: string;
  dropoff?: string;
  airport?: string;
  date?: string;
  time?: string;

  serviceType?: string;
  serviceLabel?: string;
  vehicle?: string;
  flight?: string;
  location?: string; // market, e.g. 'london'
  concierge?: { instructions?: string };

  rating?: number;
  ratingComment?: string;
  ratedAt?: Stamp;
}

/** open_jobs/{bookingId} — a booking surfaced to the driver app for claiming. */
export interface OpenJob {
  status: 'open' | string;
  market: string;
  bookingDocId: string;
  bookingRef: string;
  clientId: string;
  clientName: string;
  type: string;
  serviceLabel: string;
  pickup: string;
  dropoff: string;
  date: string;
  time: string;
  vehicle: string;
  flight: string;
  notes: string;
  pay: number;
  createdAt: Stamp;
}

/** A single vetted credential under drivers/{id}.compliance.docs. */
export interface ComplianceDoc {
  approved?: boolean;
  expiresAt?: string; // ISO YYYY-MM-DD
}

export interface DriverPayoutProfile {
  provider?: 'stripe' | string;
  accountId?: string;
  status?: 'onboarding' | 'active' | 'restricted' | string;
  detailsSubmitted?: boolean;
  payoutsEnabled?: boolean;
  /** Stripe's transfers capability is active: money can be sent to the account. */
  transfersActive?: boolean;
  mock?: boolean;
}

/** drivers/{driverId} */
export interface Driver {
  name?: string;
  email?: string;
  rating?: number;
  ratingCount?: number;
  ratingSum?: number;
  /** AXC wallet balance — written only by the coin ledger functions. */
  apexcoin?: number;
  compliance?: {
    compliant?: boolean;
    docs?: Record<string, ComplianceDoc>;
  };
  payout?: DriverPayoutProfile;
}

/**
 * coin_ledger/{id} — the append-only ApexCoin ledger, one row per earn/redeem.
 * Written exclusively by Cloud Functions (deterministic ids make the
 * booking-triggered awards idempotent); a user may read their own rows.
 */
export interface CoinLedgerEntry {
  uid: string;
  role: 'client' | 'driver';
  type: 'earn' | 'redeem' | 'withdraw' | 'deposit';
  amount: number;
  reason: string;
  ref?: string;
  at?: Stamp;
  /** On-chain rows: the mint/deposit transaction hash + confirmation state. */
  txHash?: string;
  status?: 'confirmed' | string;
}

/** vehicles/{id} */
export interface Vehicle {
  driverId?: string;
  reg?: string;
  active?: boolean;
  motExpiry?: string; // ISO YYYY-MM-DD
  taxExpiry?: string; // ISO YYYY-MM-DD
}

/** driver_payouts/{bookingId} — the 80%-per-trip earnings ledger. */
export interface DriverPayout {
  driverId: string;
  bookingRef: string;
  amount: number;
  currency: string;
  status: 'owed' | 'settling' | 'paid';
  /** 'trip' = a completed booking (counts toward milestones); 'axc' = a coin cash-out. */
  source?: 'trip' | 'axc';
  createdAt?: Stamp;
  paidAt?: Stamp;
  transferId?: string | null;
  /** The trip's card charge the transfer was drawn from (absent: paid from the balance). */
  sourceCharge?: string | null;
  /** 'auto' when paid on completion; 'admin' when the team pressed Pay out. */
  paidBy?: 'auto' | 'admin';
  /** Why the trip couldn't be paid from its own card payment on completion. */
  autoPayNote?: string;
  settlementId?: string;
  /** When the row was claimed for sending (ms); a stale claim is checked with Stripe. */
  settlingAt?: number;
  /** The Stripe transfer_group a per-trip transfer was sent under. */
  transferGroup?: string;
  /** Balance transfers Stripe refused for this row (keeps each retry's key fresh). */
  balanceTries?: number;
}

/** settings/pricing — operator rate card used to bound a charge. */
export interface Pricing {
  min_fare_s?: number;
  min_fare_v?: number;
  day_v?: number;
  hourly_v_rate?: number;
  peak_surcharge_pct?: number;
}

/** audit_log/{auto} — append-only governance trail. */
export interface AuditEntry {
  ts: Stamp;
  actorUid: string;
  actorName: string;
  action: string;
  target: string;
  detail: string;
}

// ── Callable request payloads ───────────────────────────────────────────────
// The apps send these as `request.data`. Validated at the top of each handler.

export interface GetHotelRatesInput {
  name?: string;
  lat?: number;
  lng?: number;
  checkIn?: string;
  nights?: number;
  guests?: number;
  currency?: string;
}

export interface ProcessSquarePaymentInput {
  sourceId?: string;
  idempotencyKey?: string;
  amount?: number;
  currency?: string;
  bookingRef?: string;
  verificationToken?: string;
}

export interface RefundSquarePaymentInput {
  paymentId?: string;
  idempotencyKey?: string;
  amount?: number;
  currency?: string;
  reason?: string;
}

export interface ChatTurn {
  role?: string;
  content?: string;
}

export interface ParseBookingInput {
  message?: string;
  history?: ChatTurn[];
  trips?: unknown[];
  now?: string;
  mode?: string;
  context?: unknown;
}

/** parseWhatsAppBooking — a pasted WhatsApp message or thread (staff only). */
export interface ParseWhatsAppInput {
  message?: string;
  now?: string;
}

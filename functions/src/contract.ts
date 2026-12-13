/**
 * ApexVIP — callable contract (shared by the backend and the web client).
 *
 * One source of truth for every callable Cloud Function: its request `data` and
 * its `result`. The `data` side reuses the same input interfaces the handlers in
 * index.ts are typed against (./types.ts), so the request shapes are genuinely
 * shared. The `result` side mirrors exactly what each handler returns.
 *
 * The web build imports `ApexCallables` (see apexvip-web/src/apexClient.ts) to get
 * compile-time-checked calls — passing the wrong field, or reading a field the
 * function never returns, becomes a type error instead of a runtime surprise.
 *
 * Only *callable* functions appear here. The Firestore/schedule triggers
 * (onBookingWrite, onBookingCreated, remindExpiringDocs) are not client-callable.
 */

import type {
  GetHotelRatesInput,
  ProcessSquarePaymentInput,
  RefundSquarePaymentInput,
  ParseBookingInput,
  ParseWhatsAppInput,
} from './types.js';

// ── Result shapes ───────────────────────────────────────────────────────────

/** getHotelRates: a live quote, or `available:false` when there's no inventory. */
export type HotelRateResult =
  | { name?: string; currency: string; checkIn: string; available: false }
  | {
      nightly: number;
      from: number;
      total: number;
      nights: number;
      guests: number;
      currency: string;
      checkIn: string;
      available: true;
    };

export interface CreateStripeCheckoutInput {
  /** Card amount in GBP (cash due after any ApexCoin). */
  amount: number;
  currency?: string;
  bookingRef: string;
  /** Pickup date (YYYY-MM-DD) and time (HH:MM). */
  date?: string;
  time?: string;
  idempotencyKey: string;
}

export interface StripeCheckoutResult {
  /** Chosen by the server from the pickup: 'payment' holds the fare now,
   *  'setup' saves the card (pickup more than 5 days out). */
  mode: 'payment' | 'setup';
  /** True when the backend has no Stripe key (demo/test). */
  mock: boolean;
  clientSecret: string | null;
  intentId: string;
  /** Whether the server's Stripe key is live; the app refuses a checkout
   *  whose mode differs from its publishable key's. */
  livemode?: boolean;
}

export interface ManageBookingPaymentInput {
  bookingId: string;
  action: 'release' | 'charge_fee' | 'collect' | 'refund';
  /** GBP, for 'collect' and 'refund' only; omit for the full amount. */
  amount?: number;
  /** A fresh value per operator click: a retried request replays at Stripe. */
  idempotencyKey: string;
}

export interface ManageBookingPaymentResult {
  paymentStatus: string;
}

export interface SquarePaymentResult {
  paymentId?: string;
  status?: string;
  receiptUrl: string | null;
}

export interface SquareCaptureResult {
  paymentId: string;
  status: string;
}

export interface SquareRefundResult {
  refundId?: string;
  status?: string;
}

export interface ReferralCodeResult {
  code: string;
}

export interface ApplyReferralResult {
  message: string;
  creditsAwarded: number;
}

export interface OkResult {
  ok: true;
}

/** checkFlightStatus: neutral (`available:false`) until a provider key is set. */
export interface FlightStatusResult {
  flight: string;
  available: boolean;
  delayed: boolean;
  delayMins: number;
  origin?: string;
  originCity?: string;
  originIata?: string;
  terminal?: string;
  belt?: string;
  scheduled?: string;
  estimated?: string;
  duration?: string;
}

export interface PayoutAccountResult {
  url: string;
  accountId: string;
  mock?: boolean;
}

export interface PayoutStatusResult {
  onboarded: boolean;
  payoutsEnabled: boolean;
  /** Money can be sent to the account (it reaches the bank once payoutsEnabled). */
  transfersActive?: boolean;
  status?: 'active' | 'restricted' | 'onboarding';
  mock?: boolean;
}

export interface PayoutSettleResult {
  paid: number;
  count: number;
  currency?: string;
  transferId?: string | null;
  mock?: boolean;
  /** Trips paid from their own card payment, and the total of those. */
  fromTrips?: number;
  fromTripsAmount?: number;
  /** Rows paid together from the Stripe balance, and the total of those. */
  fromBalance?: number;
  fromBalanceAmount?: number;
  /** Rows still owed after this run (e.g. the balance was short), and why. */
  left?: number;
  note?: string;
}

/** createDriverAccount: the Add Driver form in the admin console. */
export interface CreateDriverAccountInput {
  name: string;
  email: string;
  phone?: string;
  vehicle?: string;
  reg?: string;
  /** Make an email that already has a client account a driver too. */
  convertExisting?: boolean;
}

/**
 * createDriverAccount result.
 *   created    a new sign-in (or an earlier one nobody used).
 *   converted  an existing sign-in became a driver and keeps its password.
 *   already    was already a driver; the details were updated.
 * `setupLink` is set when nobody has used the sign-in yet.
 * Refused with `already-exists` (details `{ existing: 'client', name }`) when
 * the email has a client account and `convertExisting` isn't set.
 */
export interface DriverAccountResult {
  uid: string;
  outcome: 'created' | 'converted' | 'already';
  /** The welcome email with the link went out (SendGrid). */
  emailed: boolean;
  /** Choose-a-password link for a sign-in nobody has used; it works for one hour. */
  setupLink: string | null;
  /** The account can already sign in with an email and password. */
  hasPassword: boolean;
  loginUrl: string;
}

/**
 * redeemApexCoins: the coins actually applied (server-clamped to the caller's
 * balance — may be less than requested) and the balance after deduction.
 */
export interface CoinRedeemResult {
  redeemed: number;
  balance: number;
}

/** redeemDriverCoins: AXC cashed out (1 AXC = £1, lands in driver_payouts as owed). */
export interface DriverCoinRedeemResult {
  redeemed: number;
  balance: number;
}

/** linkChainWallet: the checksummed, signature-verified wallet address. */
export interface LinkWalletResult {
  address: string;
}

/** withdrawCoinsOnchain: coins moved out as minted AXC (idempotent per key). */
export interface CoinWithdrawResult {
  withdrawn: number;
  txHash: string;
  balance: number;
  /** Block-explorer link for the mint tx ('' when no explorer configured). */
  explorer: string;
}

/** depositCoinsOnchain: coins credited back from a verified on-chain transfer. */
export interface CoinDepositResult {
  deposited: number;
  alreadyClaimed: boolean;
  balance: number;
}

/** runCoinBonuses: how many users were paid in this month's (idempotent) run. */
export interface CoinBonusRunResult {
  month: string;
  clients: number;
  drivers: number;
}

/** coinSupplyStats: public transparency totals from the coin ledger. */
export interface CoinSupplyStatsResult {
  issued: number;
  redeemed: number;
  circulating: number;
  onchain: number;
  chain: { contractAddress?: string; chainId?: number | null; explorerBase?: string };
  at: string;
}

/**
 * parseBookingIntent (ApexAI): the structured booking intent, or `{ reply }` in
 * driver mode. The exact fields mirror the client's `_parseIntentLocal` shape;
 * left open here because the model fills a variable subset.
 */
export interface BookingIntentResult {
  reply?: string;
  intent?: string;
  serviceType?: string;
  pickup?: string;
  dropoff?: string;
  airport?: string;
  flight?: string;
  date?: string;
  time?: string;
  vehicle?: string;
  passengers?: number;
  suggestedPickupTime?: string;
  stops?: Array<{ name: string; address?: string }>;
  paPassenger?: { name?: string; notes?: string };
  suggestions?: string[];
  modifyBookingRef?: string;
  modifyFields?: { date?: string; time?: string; pickup?: string; dropoff?: string };
  recurringPattern?: string;
  priceEstimate?: number;
  [key: string]: unknown;
}

/**
 * parseWhatsAppBooking (WhatsApp Booking Desk): the booking extracted from a
 * pasted WhatsApp message/thread, for operator review before creation.
 */
export interface WhatsAppBookingResult {
  summary?: string;
  clientName?: string;
  clientPhone?: string;
  pickup?: string;
  dropoff?: string;
  airport?: string;
  flight?: string;
  date?: string;
  time?: string;
  vehicle?: string;
  passengers?: number;
  serviceType?: string;
  notes?: string;
  confidence?: number;
  missing?: string[];
  [key: string]: unknown;
}

/** checkVoucher: whether the signed-in client may use a code, and what it gives. */
export interface CheckVoucherResult {
  ok: boolean;
  /** The code as stored (upper case). */
  code: string;
  kind?: 'percent' | 'amount';
  /** Percent off, or pounds off. */
  value?: number;
  /** "20% off" / "£25 off". */
  label?: string;
  /** Why the code can't be used, when ok is false. */
  message?: string;
}

// ── The callable map ────────────────────────────────────────────────────────

export interface CallableSpec<Data, Result> {
  data: Data;
  result: Result;
}

export interface ApexCallables {
  getHotelRates: CallableSpec<GetHotelRatesInput, HotelRateResult>;
  processSquarePayment: CallableSpec<ProcessSquarePaymentInput, SquarePaymentResult>;
  captureSquarePayment: CallableSpec<{ paymentId: string }, SquareCaptureResult>;
  refundSquarePayment: CallableSpec<RefundSquarePaymentInput, SquareRefundResult>;
  createStripeCheckout: CallableSpec<CreateStripeCheckoutInput, StripeCheckoutResult>;
  manageBookingPayment: CallableSpec<ManageBookingPaymentInput, ManageBookingPaymentResult>;
  checkVoucher: CallableSpec<{ code: string }, CheckVoucherResult>;
  parseBookingIntent: CallableSpec<ParseBookingInput, BookingIntentResult>;
  parseWhatsAppBooking: CallableSpec<ParseWhatsAppInput, WhatsAppBookingResult>;
  generateReferralCode: CallableSpec<void, ReferralCodeResult>;
  applyReferralCode: CallableSpec<{ code: string }, ApplyReferralResult>;
  sendChauffeurMessage: CallableSpec<{ bookingRef: string; message: string; fromRole?: 'client' | 'driver' | 'concierge' }, OkResult>;
  submitTripRating: CallableSpec<{ rating: number; bookingRef: string; comment?: string; driverId?: string }, OkResult>;
  checkFlightStatus: CallableSpec<{ flight: string }, FlightStatusResult>;
  validateApplePayMerchant: CallableSpec<{ validationURL: string }, unknown>;
  createDriverPayoutAccount: CallableSpec<void, PayoutAccountResult>;
  getDriverPayoutStatus: CallableSpec<void, PayoutStatusResult>;
  payoutDriver: CallableSpec<{ driverId: string }, PayoutSettleResult>;
  createDriverAccount: CallableSpec<CreateDriverAccountInput, DriverAccountResult>;
  syncDriverAccess: CallableSpec<void, { driver: boolean; changed: boolean }>;
  redeemApexCoins: CallableSpec<{ amount: number; bookingRef: string }, CoinRedeemResult>;
  redeemDriverCoins: CallableSpec<void, DriverCoinRedeemResult>;
  linkChainWallet: CallableSpec<{ address: string; signature: string }, LinkWalletResult>;
  withdrawCoinsOnchain: CallableSpec<{ amount: number; address: string; idempotencyKey: string }, CoinWithdrawResult>;
  depositCoinsOnchain: CallableSpec<{ txHash: string }, CoinDepositResult>;
  runCoinBonuses: CallableSpec<void, CoinBonusRunResult>;
  coinSupplyStats: CallableSpec<void, CoinSupplyStatsResult>;
}

/** Every client-callable function name, as a union. */
export type ApexCallableName = keyof ApexCallables;

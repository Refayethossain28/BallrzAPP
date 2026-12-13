/**
 * Shared Stripe plumbing — one secret, one lazy client, used by both the
 * driver-payout functions (index.ts) and the Velvet membership billing
 * (velvet.ts). Secrets are params and may only be defined once per name,
 * so they live here rather than in either consumer.
 *
 * Set with:
 *   firebase functions:secrets:set STRIPE_SECRET_KEY
 *   firebase functions:secrets:set STRIPE_WEBHOOK_SECRET   (Velvet webhook only)
 *
 * With no STRIPE_SECRET_KEY set, stripeClient() returns null and every caller
 * falls back to a mock flow, so the whole backend stays testable without keys.
 */
import Stripe from 'stripe';
import { defineSecret } from 'firebase-functions/params';
import { secretValue } from './logic.js';

export const STRIPE_SECRET_KEY = defineSecret('STRIPE_SECRET_KEY');
export const STRIPE_WEBHOOK_SECRET = defineSecret('STRIPE_WEBHOOK_SECRET');

let _stripe: Stripe | null = null;
let _stripeKey: string | null = null;
export function stripeClient(): Stripe | null {
  const fake = emulatorStripeApi();
  const k = secretValue(STRIPE_SECRET_KEY) || (fake ? 'sk_test_emulator' : '');
  if (!k) return null;
  if (!_stripe || _stripeKey !== k) { _stripe = fake ? new Stripe(k, fake) : new Stripe(k); _stripeKey = k; }
  return _stripe;
}

// Tests only: inside the Functions emulator, STRIPE_TEST_API points the client
// at a local fake Stripe (functions/test/payout.emulator.mjs). Never set in
// production, where FUNCTIONS_EMULATOR is never 'true'.
function emulatorStripeApi(): { host: string; port: number; protocol: 'http' } | null {
  if (process.env.FUNCTIONS_EMULATOR !== 'true' || !process.env.STRIPE_TEST_API) return null;
  const u = new URL(process.env.STRIPE_TEST_API);
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
  return { host: u.hostname, port: Number(u.port) || 80, protocol: 'http' };
}

import Stripe from 'stripe'
import { FieldValue } from 'firebase-admin/firestore'
import { adminDb } from './admin'

// ApexFX Pro — Stripe Billing, no webhook needed.
//
// Stripe is the source of truth. Each user's entitlement is cached in
// apexfx_members/{uid} (server-only: no Firestore rule lets a client read or
// write it) and re-checked against Stripe when the cache is older than
// CACHE_MS, or on demand right after checkout. The scheduled push function
// (functions-side/apexfx.js) reads and refreshes the same document.
//
// Fails CLOSED: with no APEXFX_STRIPE_SECRET_KEY nobody gets Pro — unlike the
// Velvet mock mode, there is no free fallback.
//
// Prices live HERE, never taken from the client. Changing the price: bump
// PRO_LOOKUP_KEY (e.g. apexfx_pro_monthly_v2) so a new Stripe Price is made;
// existing subscribers stay on their old price until moved in Stripe.

export const PRO_PRICE_PENCE = 999
export const PRO_PRICE_LABEL = '£9.99/month'
export const PRO_TRIAL_DAYS = 7
const PRO_LOOKUP_KEY = 'apexfx_pro_monthly'
const CACHE_MS = 10 * 60 * 1000
const PRO_STATUSES = new Set(['active', 'trialing', 'past_due'])

// Fair-use caps per Pro user per UTC day — protects the Anthropic bill from a
// leaked account or a runaway script, far above normal trading use.
export const DAILY_LIMITS = { ai: 300, vision: 60 } as const
export type QuotaKind = keyof typeof DAILY_LIMITS

let _stripe: Stripe | null = null
export function stripe(): Stripe | null {
  const key = process.env.APEXFX_STRIPE_SECRET_KEY?.trim()
  if (!key) return null
  if (!_stripe) _stripe = new Stripe(key)
  return _stripe
}

export interface Entitlement {
  pro: boolean
  status: string | null          // Stripe subscription status, or null if never subscribed
  periodEnd: number | null       // ms — when the current paid/trial period ends
  trialEnd: number | null        // ms
  cancelAtPeriodEnd: boolean
  hasBillingAccount: boolean
}

interface MemberDoc {
  stripeCustomerId?: string
  subscriptionId?: string | null
  status?: string | null
  periodEnd?: number | null
  trialEnd?: number | null
  cancelAtPeriodEnd?: boolean
  checkedAt?: number
}

function memberRef(uid: string) {
  return adminDb().collection('apexfx_members').doc(uid)
}

function toEntitlement(m: MemberDoc): Entitlement {
  const now = Date.now()
  const pro = !!m.status && PRO_STATUSES.has(m.status) && (m.periodEnd ?? 0) > now
  return {
    pro,
    status: m.status ?? null,
    periodEnd: m.periodEnd ?? null,
    trialEnd: m.trialEnd ?? null,
    cancelAtPeriodEnd: !!m.cancelAtPeriodEnd,
    hasBillingAccount: !!m.stripeCustomerId,
  }
}

// Picks the subscription that matters: a live one first, else the newest.
function pickSubscription(subs: Stripe.Subscription[]): Stripe.Subscription | null {
  const live = subs.find(s => PRO_STATUSES.has(s.status))
  return live ?? subs[0] ?? null
}

function periodEndOf(sub: Stripe.Subscription): number | null {
  const ends = sub.items.data.map(i => i.current_period_end).filter((n): n is number => typeof n === 'number')
  return ends.length ? Math.max(...ends) * 1000 : null
}

async function refreshFromStripe(uid: string, m: MemberDoc): Promise<MemberDoc> {
  const s = stripe()
  if (!s || !m.stripeCustomerId) return m
  const list = await s.subscriptions.list({ customer: m.stripeCustomerId, status: 'all', limit: 10 })
  const sub = pickSubscription(list.data)
  const next: MemberDoc = {
    ...m,
    subscriptionId: sub?.id ?? null,
    status: sub?.status ?? null,
    periodEnd: sub ? periodEndOf(sub) : null,
    trialEnd: sub?.trial_end ? sub.trial_end * 1000 : null,
    cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
    checkedAt: Date.now(),
  }
  await memberRef(uid).set({ ...next, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  return next
}

export async function getEntitlement(uid: string, opts: { fresh?: boolean } = {}): Promise<Entitlement> {
  const snap = await memberRef(uid).get()
  let m = (snap.data() ?? {}) as MemberDoc
  const stale = !m.checkedAt || Date.now() - m.checkedAt > CACHE_MS
  if (m.stripeCustomerId && (opts.fresh || stale)) {
    try {
      m = await refreshFromStripe(uid, m)
    } catch (err) {
      // Stripe unreachable: keep the cached answer (periodEnd still bounds it).
      console.error('[billing] refresh failed:', err)
    }
  }
  return toEntitlement(m)
}

async function ensureCustomer(s: Stripe, uid: string, email: string | null): Promise<string> {
  const ref = memberRef(uid)
  const existing = ((await ref.get()).data() ?? {}) as MemberDoc
  if (existing.stripeCustomerId) return existing.stripeCustomerId
  const customer = await s.customers.create({
    email: email ?? undefined,
    metadata: { app: 'apexfx', uid },
  })
  await ref.set({ stripeCustomerId: customer.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  return customer.id
}

async function proPriceId(s: Stripe): Promise<string> {
  const found = await s.prices.list({ lookup_keys: [PRO_LOOKUP_KEY], active: true, limit: 1 })
  if (found.data.length) return found.data[0].id
  const product = await s.products.create({
    name: 'ApexFX Pro',
    description: 'Claude AI verdicts, screenshot trade plans and real-time TP/SL alerts.',
    metadata: { app: 'apexfx' },
  })
  const price = await s.prices.create({
    product: product.id,
    currency: 'gbp',
    unit_amount: PRO_PRICE_PENCE,
    recurring: { interval: 'month' },
    lookup_key: PRO_LOOKUP_KEY,
    metadata: { app: 'apexfx' },
  })
  return price.id
}

export class BillingError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function createCheckoutUrl(uid: string, email: string | null, origin: string): Promise<string> {
  const s = stripe()
  if (!s) throw new BillingError('Subscriptions are not switched on yet.', 503)

  const current = await getEntitlement(uid, { fresh: true })
  if (current.pro) throw new BillingError('You already have ApexFX Pro.', 409)

  const customer = await ensureCustomer(s, uid, email)
  // One free trial per customer: no trial if they've ever subscribed before.
  const history = await s.subscriptions.list({ customer, status: 'all', limit: 1 })
  const trial = history.data.length === 0 ? PRO_TRIAL_DAYS : undefined

  const session = await s.checkout.sessions.create({
    mode: 'subscription',
    customer,
    line_items: [{ price: await proPriceId(s), quantity: 1 }],
    subscription_data: {
      ...(trial ? { trial_period_days: trial } : {}),
      metadata: { app: 'apexfx', uid },
    },
    metadata: { app: 'apexfx', uid },
    allow_promotion_codes: true,
    success_url: `${origin}/account?checkout=success`,
    cancel_url: `${origin}/account?checkout=cancelled`,
  })
  if (!session.url) throw new BillingError('Stripe did not return a checkout page.', 502)
  return session.url
}

export async function createPortalUrl(uid: string, origin: string): Promise<string> {
  const s = stripe()
  if (!s) throw new BillingError('Subscriptions are not switched on yet.', 503)
  const m = ((await memberRef(uid).get()).data() ?? {}) as MemberDoc
  if (!m.stripeCustomerId) throw new BillingError('No billing account yet — subscribe first.', 404)
  const session = await s.billingPortal.sessions.create({
    customer: m.stripeCustomerId,
    return_url: `${origin}/account`,
  })
  return session.url
}

// Counts one use against today's cap. Returns false when the cap is reached.
export async function consumeQuota(uid: string, kind: QuotaKind): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10)
  const ref = memberRef(uid).collection('usage').doc(day)
  return adminDb().runTransaction(async tx => {
    const snap = await tx.get(ref)
    const used = (snap.data()?.[kind] as number | undefined) ?? 0
    if (used >= DAILY_LIMITS[kind]) return false
    tx.set(ref, { [kind]: used + 1 }, { merge: true })
    return true
  })
}

// The public origin to send Stripe back to. App Hosting sits behind a proxy,
// so prefer the forwarded host over the internal request URL.
export function publicOrigin(request: Request): string {
  const h = request.headers
  const host = h.get('x-forwarded-host') ?? h.get('host')
  const proto = h.get('x-forwarded-proto') ?? 'https'
  if (host) return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`
  return new URL(request.url).origin
}

import type { SignedInUser } from './admin'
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
// Prices live HERE, never taken from the client. Changing a price: bump its
// lookupKey (e.g. apexfx_pro_monthly_v2) so a new Stripe Price is made;
// existing subscribers stay on their old price until moved in Stripe.

export type PlanId = 'monthly' | 'yearly'
export const PLANS: Record<PlanId, { pence: number; interval: 'month' | 'year'; lookupKey: string; label: string }> = {
  monthly: { pence: 2999, interval: 'month', lookupKey: 'apexfx_pro_monthly_2999', label: '£29.99/month' },
  yearly: { pence: 24999, interval: 'year', lookupKey: 'apexfx_pro_yearly_24999', label: '£249.99/year' },
}
export const PRO_TRIAL_DAYS = 7
const CACHE_MS = 10 * 60 * 1000
const PRO_STATUSES = new Set(['active', 'trialing', 'past_due'])

// Fair-use caps per Pro user. Each Claude call costs real money (roughly
// $0.03–0.06 per pair verdict on Opus 4.8, $0.10–0.30 per screenshot on
// Fable 5), so the MONTHLY caps keep even a subscriber who uses every one
// at roughly £15–20 of Claude cost against £29.99; a typical subscriber uses
// far less. Verdicts served from the shared cache are free and don't count.
// Days and months are UTC.
export const DAILY_LIMITS = { ai: 30, vision: 10 } as const
export const MONTHLY_LIMITS = { ai: 200, vision: 50 } as const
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
  owner: boolean                 // master access: always Pro, no fair-use caps
  plan: PlanId | null
  status: string | null          // Stripe subscription status, or null if never subscribed
  periodEnd: number | null       // ms — when the current paid/trial period ends
  trialEnd: number | null        // ms
  cancelAtPeriodEnd: boolean
  hasBillingAccount: boolean
  comp: boolean                  // complimentary Pro, granted by hand
  source: 'stripe' | 'apple' | null  // who bills the live subscription
}

// apexfx_members/{uid} is server-only (no client rule matches it). Set
// `comp: true` on a member by hand in the Firebase console to give that
// account Pro without billing (you, testers, friends); remove it to undo.
export interface MemberDoc {
  comp?: boolean
  stripeCustomerId?: string
  plan?: PlanId | null
  subscriptionId?: string | null
  status?: string | null
  periodEnd?: number | null
  trialEnd?: number | null
  cancelAtPeriodEnd?: boolean
  checkedAt?: number
  // Apple In-App Purchase, as reported by RevenueCat (see refreshFromApple).
  appleSeen?: boolean            // has ever had an Apple purchase: keep re-checking
  appleProduct?: string | null
  appleExpires?: number | null   // ms; Pro while this is in the future
  appleWillRenew?: boolean
  appleTrial?: boolean
  appleCheckedAt?: number
}

function memberRef(uid: string) {
  return adminDb().collection('apexfx_members').doc(uid)
}

export function toEntitlement(m: MemberDoc): Entitlement {
  const now = Date.now()
  const paid = !!m.status && PRO_STATUSES.has(m.status) && (m.periodEnd ?? 0) > now
  const applePaid = (m.appleExpires ?? 0) > now
  const pro = m.comp === true || paid || applePaid
  const base = {
    pro,
    hasBillingAccount: !!m.stripeCustomerId,
    comp: m.comp === true && !paid && !applePaid,
    owner: false,
  }
  // A live Stripe subscription wins; otherwise describe the Apple one.
  if (applePaid && !paid) {
    return {
      ...base,
      plan: /year|annual/i.test(m.appleProduct ?? '') ? 'yearly' : 'monthly',
      status: m.appleTrial ? 'trialing' : 'active',
      periodEnd: m.appleExpires ?? null,
      trialEnd: m.appleTrial ? m.appleExpires ?? null : null,
      cancelAtPeriodEnd: m.appleWillRenew === false,
      source: 'apple',
    }
  }
  return {
    ...base,
    plan: m.plan ?? null,
    status: m.status ?? null,
    periodEnd: m.periodEnd ?? null,
    trialEnd: m.trialEnd ?? null,
    cancelAtPeriodEnd: !!m.cancelAtPeriodEnd,
    source: paid ? 'stripe' : null,
  }
}

// ── Apple In-App Purchase (iPhone app) via RevenueCat ───────────────────
// The iPhone app buys through Apple with RevenueCat, using the Firebase uid
// as RevenueCat's app user id. Here we ask RevenueCat whether that user's
// "pro" entitlement is live. Off (no Apple check) without the secret key.
export const REVENUECAT_ENTITLEMENT = 'pro'

function revenueCatKey(): string | null {
  return process.env.APEXFX_REVENUECAT_SECRET_KEY?.trim() || null
}

// The public iOS SDK key the app configures RevenueCat with. Null hides
// Apple purchases in the app.
export function revenueCatAppKey(): string | null {
  if (!revenueCatKey()) return null
  return process.env.APEXFX_REVENUECAT_IOS_KEY?.trim() || null
}

export interface RevenueCatSubscriber {
  subscriber?: {
    entitlements?: Record<string, { expires_date?: string | null; product_identifier?: string }>
    subscriptions?: Record<string, { unsubscribe_detected_at?: string | null; period_type?: string; expires_date?: string | null }>
  }
}

// RevenueCat's subscriber record → the Apple fields cached on the member.
export function appleFieldsFrom(body: RevenueCatSubscriber, seenBefore: boolean): Partial<MemberDoc> {
  const ent = body.subscriber?.entitlements?.[REVENUECAT_ENTITLEMENT]
  const product = ent?.product_identifier ?? null
  const sub = product ? body.subscriber?.subscriptions?.[product] : undefined
  // No expiry on a granted entitlement would mean lifetime; Pro is sold only
  // as subscriptions, so treat a missing date as "not active".
  const expires = ent?.expires_date ? Date.parse(ent.expires_date) : NaN
  return {
    appleSeen: seenBefore || !!ent,
    appleProduct: product,
    appleExpires: Number.isFinite(expires) ? expires : null,
    appleWillRenew: !!sub && !sub.unsubscribe_detected_at,
    appleTrial: sub?.period_type === 'trial',
    appleCheckedAt: Date.now(),
  }
}

async function refreshFromApple(uid: string, m: MemberDoc): Promise<MemberDoc> {
  const key = revenueCatKey()
  if (!key) return m
  const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  })
  if (!res.ok) throw new Error(`RevenueCat ${res.status}`)
  const next: MemberDoc = { ...m, ...appleFieldsFrom(await res.json() as RevenueCatSubscriber, m.appleSeen === true) }
  await memberRef(uid).set({ ...next, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  return next
}

// Removes the user's RevenueCat record (account deletion). Apple itself
// bills the subscription: only the user can cancel it, in their Apple ID.
export async function deleteAppleCustomer(uid: string): Promise<void> {
  const key = revenueCatKey()
  if (!key) return
  const res = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(8_000),
  })
  if (!res.ok && res.status !== 404) throw new Error(`RevenueCat delete ${res.status}`)
}

// Picks the subscription that matters: a live one first, else the newest.
function pickSubscription(subs: Stripe.Subscription[]): Stripe.Subscription | null {
  const live = subs.find(s => PRO_STATUSES.has(s.status))
  return live ?? subs[0] ?? null
}

function planOf(sub: Stripe.Subscription): PlanId | null {
  const interval = sub.items.data[0]?.price?.recurring?.interval
  return interval === 'year' ? 'yearly' : interval === 'month' ? 'monthly' : null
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
    plan: sub ? planOf(sub) : null,
    status: sub?.status ?? null,
    periodEnd: sub ? periodEndOf(sub) : null,
    trialEnd: sub?.trial_end ? sub.trial_end * 1000 : null,
    cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
    checkedAt: Date.now(),
  }
  await memberRef(uid).set({ ...next, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  return next
}

// ── Owner (master) access ───────────────────────────────────────────────
// APEXFX_OWNER_EMAILS (comma-separated; from Secret Manager, so the address
// never sits in this public repo). A signed-in account whose VERIFIED email
// is listed is always Pro, with no fair-use caps, and needs no Stripe.
export function isOwner(user: SignedInUser): boolean {
  if (!user.emailVerified || !user.email) return false
  const owners = (process.env.APEXFX_OWNER_EMAILS ?? '')
    .split(',').map(e => e.trim().toLowerCase()).filter(Boolean)
  return owners.includes(user.email.toLowerCase())
}

// getEntitlement for a signed-in user, with owner access applied. An owner's
// member doc is marked comp so the scheduled push-alert function (which has
// no email list) treats them as Pro too.
export async function entitlementFor(user: SignedInUser, opts: { fresh?: boolean } = {}): Promise<Entitlement> {
  const ent = await getEntitlement(user.uid, opts)
  if (!isOwner(user)) return ent
  if (!ent.pro || !ent.comp) {
    await memberRef(user.uid).set({ comp: true, owner: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true })
  }
  return { ...ent, pro: true, owner: true }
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
  // Apple: checked on demand (the app asks right after a purchase or
  // restore), then every CACHE_MS for anyone who has ever bought through it.
  const appleStale = !m.appleCheckedAt || Date.now() - m.appleCheckedAt > CACHE_MS
  if (revenueCatKey() && (opts.fresh || (m.appleSeen && appleStale))) {
    try {
      m = await refreshFromApple(uid, m)
    } catch (err) {
      // RevenueCat unreachable: keep the cached answer (appleExpires bounds it).
      console.error('[billing] Apple refresh failed:', (err as Error).message)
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

// The ApexFX Pro product, found by metadata or created once.
async function proProductId(s: Stripe): Promise<string> {
  const found = await s.products.search({ query: "metadata['app']:'apexfx' AND active:'true'", limit: 1 })
  if (found.data.length) return found.data[0].id
  const product = await s.products.create({
    name: 'ApexFX Pro',
    description: 'Claude AI verdicts, screenshot trade plans and real-time TP/SL alerts.',
    metadata: { app: 'apexfx' },
  })
  return product.id
}

async function proPriceId(s: Stripe, plan: PlanId): Promise<string> {
  const p = PLANS[plan]
  const found = await s.prices.list({ lookup_keys: [p.lookupKey], active: true, limit: 1 })
  if (found.data.length) return found.data[0].id
  const price = await s.prices.create({
    product: await proProductId(s),
    currency: 'gbp',
    unit_amount: p.pence,
    recurring: { interval: p.interval },
    lookup_key: p.lookupKey,
    metadata: { app: 'apexfx', plan },
  })
  return price.id
}

export class BillingError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

export async function createCheckoutUrl(uid: string, email: string | null, origin: string, plan: PlanId): Promise<string> {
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
    line_items: [{ price: await proPriceId(s, plan), quantity: 1 }],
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

// Counts one use against today's and this month's caps, atomically.
// Returns which cap blocked it, or 'ok' (and the use is counted).
export async function consumeQuota(uid: string, kind: QuotaKind): Promise<'ok' | 'daily' | 'monthly'> {
  const iso = new Date().toISOString()
  const usage = memberRef(uid).collection('usage')
  const dayRef = usage.doc(iso.slice(0, 10))   // e.g. 2026-12-12
  const monthRef = usage.doc(iso.slice(0, 7))  // e.g. 2026-12
  return adminDb().runTransaction(async tx => {
    const [day, month] = await Promise.all([tx.get(dayRef), tx.get(monthRef)])
    const usedDay = (day.data()?.[kind] as number | undefined) ?? 0
    const usedMonth = (month.data()?.[kind] as number | undefined) ?? 0
    if (usedMonth >= MONTHLY_LIMITS[kind]) return 'monthly'
    if (usedDay >= DAILY_LIMITS[kind]) return 'daily'
    tx.set(dayRef, { [kind]: usedDay + 1 }, { merge: true })
    tx.set(monthRef, { [kind]: usedMonth + 1 }, { merge: true })
    return 'ok'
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

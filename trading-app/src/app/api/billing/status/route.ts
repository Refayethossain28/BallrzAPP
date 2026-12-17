import { NextRequest, NextResponse } from 'next/server'
import { signedInUser } from '@/server/admin'
import {
  entitlementFor, stripe, revenueCatAppKey, PLANS, PRO_TRIAL_DAYS, DAILY_LIMITS, MONTHLY_LIMITS,
} from '@/server/billing'

// The signed-in user's ApexFX Pro status. ?fresh=1 re-checks Stripe now
// and Apple now (used straight after checkout or an in-app purchase);
// otherwise a short-lived cache answers. iapKey is RevenueCat's public iOS
// key for the iPhone app (null: Apple purchases are off).
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const plan = {
    plans: { monthly: { label: PLANS.monthly.label, pence: PLANS.monthly.pence }, yearly: { label: PLANS.yearly.label, pence: PLANS.yearly.pence } },
    trialDays: PRO_TRIAL_DAYS,
    limits: { daily: DAILY_LIMITS, monthly: MONTHLY_LIMITS },
    billingEnabled: !!stripe(),
    iapKey: revenueCatAppKey(),
  }
  const user = await signedInUser(request)
  if (!user) return NextResponse.json({ signedIn: false, pro: false, ...plan })
  try {
    const fresh = request.nextUrl.searchParams.get('fresh') === '1'
    const ent = await entitlementFor(user, { fresh })
    return NextResponse.json({ signedIn: true, ...ent, ...plan })
  } catch (err) {
    console.error('billing status error:', err)
    return NextResponse.json({ error: 'Could not check your subscription.' }, { status: 500 })
  }
}

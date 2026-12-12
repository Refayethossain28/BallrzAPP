import { NextRequest, NextResponse } from 'next/server'
import { signedInUser } from '@/server/admin'
import { getEntitlement, stripe, PLANS, PRO_TRIAL_DAYS, DAILY_LIMITS, MONTHLY_LIMITS } from '@/server/billing'

// The signed-in user's ApexFX Pro status. ?fresh=1 re-checks Stripe now
// (used straight after checkout); otherwise a short-lived cache answers.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const plan = {
    plans: { monthly: { label: PLANS.monthly.label, pence: PLANS.monthly.pence }, yearly: { label: PLANS.yearly.label, pence: PLANS.yearly.pence } },
    trialDays: PRO_TRIAL_DAYS,
    limits: { daily: DAILY_LIMITS, monthly: MONTHLY_LIMITS },
    billingEnabled: !!stripe(),
  }
  const user = await signedInUser(request)
  if (!user) return NextResponse.json({ signedIn: false, pro: false, ...plan })
  try {
    const fresh = request.nextUrl.searchParams.get('fresh') === '1'
    const ent = await getEntitlement(user.uid, { fresh })
    return NextResponse.json({ signedIn: true, ...ent, ...plan })
  } catch (err) {
    console.error('billing status error:', err)
    return NextResponse.json({ error: 'Could not check your subscription.' }, { status: 500 })
  }
}

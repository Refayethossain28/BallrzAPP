import { NextRequest, NextResponse } from 'next/server'
import { signedInUser } from '@/server/admin'
import { BillingError, createCheckoutUrl, publicOrigin } from '@/server/billing'

// Starts ApexFX Pro: returns a Stripe Checkout URL for the signed-in user.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const user = await signedInUser(request)
  if (!user) return NextResponse.json({ error: 'Sign in to subscribe.' }, { status: 401 })
  try {
    const url = await createCheckoutUrl(user.uid, user.email, publicOrigin(request))
    return NextResponse.json({ url })
  } catch (err) {
    if (err instanceof BillingError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('checkout error:', err)
    return NextResponse.json({ error: 'Could not start checkout. Please try again.' }, { status: 500 })
  }
}

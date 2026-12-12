import { NextRequest, NextResponse } from 'next/server'
import { signedInUser } from '@/server/admin'
import { BillingError, createPortalUrl, publicOrigin } from '@/server/billing'

// Stripe's self-serve billing page: change card, see invoices, cancel.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const user = await signedInUser(request)
  if (!user) return NextResponse.json({ error: 'Sign in first.' }, { status: 401 })
  try {
    return NextResponse.json({ url: await createPortalUrl(user.uid, publicOrigin(request)) })
  } catch (err) {
    if (err instanceof BillingError) return NextResponse.json({ error: err.message }, { status: err.status })
    console.error('portal error:', err)
    return NextResponse.json({ error: 'Could not open billing. Please try again.' }, { status: 500 })
  }
}

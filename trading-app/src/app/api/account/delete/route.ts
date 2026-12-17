import { NextResponse } from 'next/server'
import { getAuth } from 'firebase-admin/auth'
import { adminApp, adminDb, signedInUser } from '@/server/admin'
import { deleteAppleCustomer, stripe } from '@/server/billing'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// Deletes the signed-in user's ApexFX account for good (App Store rule
// 5.1.1(v) requires this inside the app):
// 1. the Stripe customer, which cancels any subscription straight away
//    (Stripe keeps past invoices for the business's records), and the
//    RevenueCat record (an Apple subscription can only be cancelled by the
//    user, in their Apple ID settings: the app tells them so);
// 2. their journal, push subscriptions and Pro record in Firestore;
// 3. the Firebase sign-in account itself.
export async function POST(request: Request) {
  const user = await signedInUser(request)
  if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })

  try {
    const db = adminDb()
    const memberRef = db.collection('apexfx_members').doc(user.uid)
    const member = (await memberRef.get()).data() as { stripeCustomerId?: string } | undefined

    const s = stripe()
    if (member?.stripeCustomerId) {
      if (!s) {
        return NextResponse.json(
          { error: 'Billing is unavailable right now, so your subscription can’t be cancelled. Please try again later.' },
          { status: 503 },
        )
      }
      try {
        await s.customers.del(member.stripeCustomerId)
      } catch (err) {
        // Already deleted in Stripe is fine; anything else stops here so a
        // subscription is never left running for a deleted account.
        if ((err as { code?: string }).code !== 'resource_missing') throw err
      }
    }

    await deleteAppleCustomer(user.uid).catch(err =>
      console.error('RevenueCat delete failed:', (err as Error).message))

    await db.recursiveDelete(db.collection('apexfx').doc(user.uid))
    await memberRef.delete()
    await getAuth(adminApp()).deleteUser(user.uid)
    return NextResponse.json({ deleted: true })
  } catch (err) {
    console.error('Account deletion failed:', { uid: user.uid, message: (err as Error).message })
    return NextResponse.json({ error: 'Couldn’t delete your account. Please try again.' }, { status: 500 })
  }
}

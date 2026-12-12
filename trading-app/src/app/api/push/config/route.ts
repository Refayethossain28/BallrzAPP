import { NextResponse } from 'next/server'

// Exposes the public half of the VAPID keypair so the browser can subscribe.
// (Public by design — the private key never leaves the server.)
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET() {
  const publicKey = process.env.VAPID_PUBLIC_KEY ?? null
  // Alerts are sent either by the scheduled Cloud Function apexfxScoreTrades
  // (Firebase App Hosting sets APEXFX_SCHEDULED_SCORING=1) or by the
  // in-process worker when this server holds the admin + push secrets.
  const scheduled = process.env.APEXFX_SCHEDULED_SCORING === '1'
  const inProcess = Boolean(process.env.VAPID_PRIVATE_KEY && process.env.FIREBASE_SERVICE_ACCOUNT)
  return NextResponse.json({
    enabled: Boolean(publicKey && (scheduled || inProcess)),
    publicKey,
  })
}

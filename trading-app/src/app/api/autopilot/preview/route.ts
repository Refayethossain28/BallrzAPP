import { NextRequest, NextResponse } from 'next/server'
import { requireOwner } from '@/server/ownerTrading'
import { AUTOPILOT_PAIRS, AUTOPILOT_TIMEFRAMES, pairLabel } from '@/server/autopilot'
import { getCandles } from '@/server/oanda'
import { chartPng } from '@/server/chartImage'

// Owner only: the chart image the autopilot would send the AI, to check it.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  const pair = request.nextUrl.searchParams.get('pair') ?? 'EUR_USD'
  const tf = AUTOPILOT_TIMEFRAMES.find(t => t.g === request.nextUrl.searchParams.get('tf')) ?? AUTOPILOT_TIMEFRAMES[1]
  if (!(AUTOPILOT_PAIRS as readonly string[]).includes(pair)) return NextResponse.json({ error: 'Unknown pair' }, { status: 400 })
  try {
    const png = await chartPng(await getCandles(pair, tf.g, 120), pairLabel(pair), tf.label)
    return new NextResponse(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' } })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 })
  }
}

import { NextRequest, NextResponse } from 'next/server'
import { requireOwner } from '@/server/ownerTrading'
import { videoCandles } from '@/server/tradeVideos'

// Owner only: hourly prices around one trade, for its result video's chart.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  const id = request.nextUrl.searchParams.get('id') ?? ''
  const settledAt = request.nextUrl.searchParams.get('settledAt') ?? ''
  if (!/^[A-Za-z0-9]{1,64}$/.test(id)) return NextResponse.json({ error: 'Bad id' }, { status: 400 })
  return NextResponse.json({ candles: await videoCandles(id, settledAt) })
}

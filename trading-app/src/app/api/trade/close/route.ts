import { NextRequest, NextResponse } from 'next/server'
import { requireOwner, saveSettings } from '@/server/ownerTrading'
import { closeTrade, getOpenTrades } from '@/server/oanda'

// Owner only: close one trade, or with { all: true } switch trading off and
// close every open trade (the off switch).
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  try {
    const body = (await request.json()) as { tradeId?: string; all?: boolean }
    if (body.all) {
      await saveSettings({ enabled: false })
      const trades = await getOpenTrades()
      const results = await Promise.allSettled(trades.map(t => closeTrade(t.id)))
      const failed = results.filter(r => r.status === 'rejected').length
      return NextResponse.json({ closed: trades.length - failed, failed, enabled: false })
    }
    if (!body.tradeId || !/^\d{1,20}$/.test(body.tradeId)) {
      return NextResponse.json({ error: 'Missing trade.' }, { status: 400 })
    }
    await closeTrade(body.tradeId)
    return NextResponse.json({ closed: 1 })
  } catch (err) {
    console.error('Trade close error:', (err as Error).message)
    return NextResponse.json({ error: (err as Error).message }, { status: 502 })
  }
}

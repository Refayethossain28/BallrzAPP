import { NextRequest, NextResponse } from 'next/server'
import { requireOwner, tradingStatus } from '@/server/ownerTrading'

// Owner only: OANDA demo account, open trades and trading settings.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  try {
    return NextResponse.json(await tradingStatus())
  } catch (err) {
    console.error('Trade status error:', (err as Error).message)
    return NextResponse.json({ error: (err as Error).message }, { status: 502 })
  }
}

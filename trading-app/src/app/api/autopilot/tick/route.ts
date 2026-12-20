import { NextRequest, NextResponse } from 'next/server'
import { autopilotTick } from '@/server/autopilot'

// Called every few minutes by the scheduled function (functions-side/apexfx.js)
// with the key saved in apexfx_trading/autopilot. Anything else gets 404.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  try {
    const result = await autopilotTick(request.headers.get('x-apexfx-tick'))
    if (result === 'forbidden') return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(result)
  } catch (err) {
    console.error('Autopilot tick failed:', (err as Error).message)
    return NextResponse.json({ error: 'Autopilot tick failed' }, { status: 500 })
  }
}

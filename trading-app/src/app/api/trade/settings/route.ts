import { NextRequest, NextResponse } from 'next/server'
import { requireOwner, saveSettings, type TradingSettings } from '@/server/ownerTrading'

// Owner only: save risk %, limits and the on/off switch (clamped to safe bounds).
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  try {
    const body = (await request.json()) as Partial<TradingSettings>
    return NextResponse.json({ settings: await saveSettings(body) })
  } catch (err) {
    console.error('Trade settings error:', (err as Error).message)
    return NextResponse.json({ error: 'Could not save the settings.' }, { status: 500 })
  }
}

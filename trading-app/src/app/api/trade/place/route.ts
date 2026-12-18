import { NextRequest, NextResponse } from 'next/server'
import { placePlan, requireOwner } from '@/server/ownerTrading'

// Owner only: place this plan on the OANDA demo account (all checks run again).
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  try {
    const { planId } = (await request.json()) as { planId?: string }
    if (!planId || typeof planId !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(planId)) {
      return NextResponse.json({ error: 'Missing plan.' }, { status: 400 })
    }
    return NextResponse.json(await placePlan(planId))
  } catch (err) {
    console.error('Trade place error:', (err as Error).message)
    return NextResponse.json({ error: (err as Error).message }, { status: 502 })
  }
}

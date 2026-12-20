import { NextRequest, NextResponse } from 'next/server'
import { requireOwner } from '@/server/ownerTrading'
import { autopilotStatus, saveAutopilot, type AutopilotSettings } from '@/server/autopilot'

// Owner only: the autopilot's settings and what it has been doing.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  return NextResponse.json(await autopilotStatus())
}

export async function POST(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  const body = await request.json().catch(() => ({})) as Partial<AutopilotSettings>
  await saveAutopilot(body)
  return NextResponse.json(await autopilotStatus())
}

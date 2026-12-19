import { NextRequest, NextResponse } from 'next/server'
import { requireOwner } from '@/server/ownerTrading'
import { listVideoItems, rememberOwner } from '@/server/tradeVideos'

// Owner only: every finished trade that gets a result video.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  try {
    await rememberOwner(owner.uid).catch(err => console.error('rememberOwner failed:', (err as Error).message))
    return NextResponse.json(await listVideoItems())
  } catch (err) {
    console.error('Trade videos error:', (err as Error).message)
    return NextResponse.json({ error: 'Couldn’t load your results.' }, { status: 500 })
  }
}

import { NextRequest, NextResponse } from 'next/server'
import { requireOwner } from '@/server/ownerTrading'
import { diaryVoice } from '@/server/diary'

// Owner only: a diary day's spoken lines (WAV, base64) with their start times.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  const lines = await diaryVoice(request.nextUrl.searchParams.get('date') ?? '').catch(() => null)
  if (!lines) return NextResponse.json({ error: 'The voice isn’t ready yet.' }, { status: 404 })
  return NextResponse.json({ lines })
}

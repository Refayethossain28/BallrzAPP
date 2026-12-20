import { NextRequest, NextResponse } from 'next/server'
import { requireOwner } from '@/server/ownerTrading'
import { diarySettings, listDiary, setDiaryStart, takeDiarySnapshot } from '@/server/diary'

// Owner only: the daily diary entries, and its settings.
//   GET                         → { items, startDate }
//   POST { startDate?, refresh? } → set day 1's date and/or retake today's numbers
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  try {
    const [items, { startDate }] = await Promise.all([listDiary(), diarySettings()])
    return NextResponse.json({ items, startDate })
  } catch (err) {
    console.error('Diary list failed:', (err as Error).message)
    return NextResponse.json({ error: 'Couldn’t load the diary.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const owner = await requireOwner(request)
  if (owner instanceof NextResponse) return owner
  const body = await request.json().catch(() => ({})) as { startDate?: unknown; refresh?: unknown }
  try {
    if (body.startDate !== undefined) await setDiaryStart(String(body.startDate))
    if (body.refresh) await takeDiarySnapshot()
    const [items, { startDate }] = await Promise.all([listDiary(), diarySettings()])
    return NextResponse.json({ items, startDate })
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 })
  }
}

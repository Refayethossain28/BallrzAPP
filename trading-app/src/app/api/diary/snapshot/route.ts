import { NextRequest, NextResponse } from 'next/server'
import { diaryKeyOk, takeDiarySnapshot } from '@/server/diary'

// Called each weekday evening by the voice function (functions-voice/) with
// the autopilot's tick key. Anything else gets 404.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  if (!(await diaryKeyOk(request.headers.get('x-apexfx-tick')))) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  try {
    const doc = await takeDiarySnapshot()
    return NextResponse.json({ date: doc.date, day: doc.stats.day, voice: doc.voice })
  } catch (err) {
    console.error('Diary snapshot failed:', (err as Error).message)
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}

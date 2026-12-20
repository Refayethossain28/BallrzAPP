import { FieldValue, Timestamp } from 'firebase-admin/firestore'
import { adminDb } from './admin'
import { getAccount, getTrade, oandaConfigured } from './oanda'
import { diaryCaption, diaryLines, dayNumber, isDate, nextWeekday, type DiaryEvents, type DiaryLine, type DiaryStats, type DiaryTrade } from '@/lib/diary'

// The AI trading diary (see src/lib/diary.ts). Once each weekday evening the
// voice function (functions-voice/) asks /api/diary/snapshot for the day's
// numbers from the OANDA DEMO account; this writes apexfx_diary/{date} with
// the stats, the spoken script and the caption, marked voice: 'pending'. The
// function then speaks the script into apexfx_diary/{date}/voice/{i} and
// marks it 'ready'; functions-side tells the owner's phone. The owner makes
// the video on /trading/videos.

const COL = 'apexfx_diary'
const cfgRef = () => adminDb().collection('apexfx_trading').doc('diary')
const ordersCol = () => adminDb().collection('apexfx_trading_orders')
const todayUTC = () => new Date().toISOString().slice(0, 10)

interface DiaryCfg { startDate?: string; startBalance?: number }

export interface DiaryDoc {
  date: string
  stats: DiaryStats
  lines: DiaryLine[]
  caption: string
  takenAt: number
  voice: 'pending' | 'ready' | 'failed'
  voiceError?: string
}

// The scheduled function proves itself with the autopilot's tick key.
export async function diaryKeyOk(key: string | null): Promise<boolean> {
  const tickKey = (await adminDb().collection('apexfx_trading').doc('autopilot').get()).data()?.tickKey
  return Boolean(key && tickKey && key === tickKey)
}

export async function diarySettings(): Promise<{ startDate: string | null }> {
  const cfg = ((await cfgRef().get()).data() ?? {}) as DiaryCfg
  return { startDate: cfg.startDate ?? null }
}

export async function setDiaryStart(startDate: string) {
  if (!isDate(startDate)) throw new Error('Use a date like 2026-12-20.')
  await cfgRef().set({ startDate }, { merge: true })
}

const label = (instrument: string) => instrument.replace('_', '/')
const msOf = (v: unknown) => v instanceof Timestamp ? v.toMillis() : typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN

interface OrderDoc {
  result?: { tradeId?: string }
  filledAt?: unknown
  closed?: { at: string; pl: number; instrument: string; side: 'BUY' | 'SELL' }
}

// Demo trades closed and opened since `since`. A trade seen closed is noted
// on its order, so later diaries don't ask OANDA about it again.
async function tradesSince(since: number): Promise<{ closed: DiaryTrade[]; opened: number }> {
  const snap = await ordersCol().where('status', '==', 'filled').get()
  const closed: { at: number; t: DiaryTrade }[] = []
  let opened = 0
  const unknown: { id: string; tradeId: string }[] = []
  for (const d of snap.docs) {
    const o = d.data() as OrderDoc
    if (msOf(o.filledAt) >= since) opened++
    if (o.closed) {
      const at = Date.parse(o.closed.at)
      if (at >= since) closed.push({ at, t: { instrument: o.closed.instrument, side: o.closed.side, pl: o.closed.pl } })
    } else if (o.result?.tradeId) {
      unknown.push({ id: d.id, tradeId: o.result.tradeId })
    }
  }
  for (let i = 0; i < unknown.length; i += 10) {
    await Promise.all(unknown.slice(i, i + 10).map(async ({ id, tradeId }) => {
      const t = await getTrade(tradeId)
      if (!t || t.state !== 'CLOSED' || !t.closeTime) return
      const c = { at: t.closeTime, pl: t.realizedPL, instrument: label(t.instrument), side: t.units < 0 ? 'SELL' as const : 'BUY' as const }
      await ordersCol().doc(id).set({ closed: c }, { merge: true })
      const at = Date.parse(c.at)
      if (at >= since) closed.push({ at, t: { instrument: c.instrument, side: c.side, pl: c.pl } })
    }))
  }
  closed.sort((a, b) => b.at - a.at)
  return { closed: closed.map(c => c.t), opened }
}

// Takes today's snapshot (UTC day) and writes the diary entry. Re-running it
// the same day refreshes the numbers; the voice is remade only if the script
// changed.
export async function takeDiarySnapshot(): Promise<DiaryDoc> {
  if (!oandaConfigured()) throw new Error('OANDA is not connected.')
  const db = adminDb()
  const date = todayUTC()
  const cfg = ((await cfgRef().get()).data() ?? {}) as DiaryCfg
  const account = await getAccount()

  const startDate = cfg.startDate ?? date
  const startBalance = cfg.startBalance ?? Math.round((account.balance - account.pl) * 100) / 100
  if (!cfg.startDate || cfg.startBalance === undefined) await cfgRef().set({ startDate, startBalance }, { merge: true })

  // Since the previous diary (or the start of today, for the first one).
  const prev = await db.collection(COL).where('date', '<', date).orderBy('date', 'desc').limit(1).get()
  const since = prev.empty ? Date.parse(`${date}T00:00:00Z`) : Number(prev.docs[0].data().takenAt)
  const { closed, opened } = await tradesSince(since)
  const ap = (await db.collection('apexfx_trading').doc(`autopilot-day-${date}`).get()).data() ?? {}
  const charts = Number(ap.scans ?? 0)
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)
  const events: DiaryEvents = {
    ...(num(ap.calls) !== undefined ? { calls: num(ap.calls) } : {}),
    ...(num(ap.sameBet) ? { sameBet: num(ap.sameBet) } : {}),
    ...(num(ap.sameBet) && typeof ap.sameBetWhat === 'string' ? { sameBetWhat: ap.sameBetWhat } : {}),
    ...(num(ap.lowConfidence) ? { lowConfidence: num(ap.lowConfidence) } : {}),
  }

  const day = dayNumber(startDate, date)
  const stats: DiaryStats = {
    date, day, nextDay: dayNumber(startDate, nextWeekday(date)), currency: account.currency,
    startBalance, balance: account.balance, openTrades: account.openTradeCount, closed, opened, charts, events,
  }
  const lines = diaryLines(stats)
  const ref = db.collection(COL).doc(date)
  const old = (await ref.get()).data() as DiaryDoc | undefined
  const sameScript = old?.voice === 'ready' && JSON.stringify(old.lines) === JSON.stringify(lines)
  const doc: DiaryDoc = {
    date, stats, lines, caption: diaryCaption(stats), takenAt: Date.now(),
    voice: sameScript ? 'ready' : 'pending',
  }
  await ref.set({ ...doc, voiceError: FieldValue.delete(), ...(sameScript ? {} : { notify: false }) }, { merge: true })
  return doc
}

export async function listDiary(limit = 30): Promise<DiaryDoc[]> {
  const snap = await adminDb().collection(COL).orderBy('date', 'desc').limit(limit).get()
  return snap.docs.map(d => {
    const x = d.data() as DiaryDoc
    return { date: x.date, stats: x.stats, lines: x.lines, caption: x.caption, takenAt: x.takenAt, voice: x.voice, voiceError: x.voiceError }
  })
}

// The spoken lines as WAV files (base64), each with its start time.
export async function diaryVoice(date: string): Promise<{ start: number; wav: string }[] | null> {
  if (!isDate(date)) return null
  const ref = adminDb().collection(COL).doc(date)
  const doc = (await ref.get()).data() as DiaryDoc | undefined
  if (!doc || doc.voice !== 'ready') return null
  const snap = await ref.collection('voice').orderBy('i').get()
  return snap.docs.map(d => {
    const v = d.data() as { start: number; wav: Buffer | Uint8Array }
    return { start: v.start, wav: Buffer.from(v.wav).toString('base64') }
  })
}

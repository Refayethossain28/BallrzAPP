'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Check, Copy, Download, Film, Loader2, Mic, RefreshCw, Share2 } from 'lucide-react'
import { authedFetch } from '@/lib/apiFetch'
import { fmtMoney, fmtSigned, summary, type DiaryLine, type DiaryStats } from '@/lib/diary'
import { H, W, decodeVoice, drawDiaryFrame, loadDiaryFonts, recordDiaryVideo, type VoiceLine } from '@/lib/diaryRenderer'
import { loadImage, pickMime } from '@/lib/videoRenderer'

// Owner only: the daily "Day N of letting an AI trade" videos. Each weekday
// evening the numbers are taken from the OANDA demo account and the script is
// spoken by the voice function; here the video is recorded with them.

export interface DiaryEntry {
  date: string
  stats: DiaryStats
  lines: DiaryLine[]
  caption: string
  takenAt: number
  voice: 'pending' | 'ready' | 'failed'
  voiceError?: string
}

export function DiarySection({ onOpen }: { onOpen: (e: DiaryEntry) => void }) {
  const [items, setItems] = useState<DiaryEntry[] | null>(null)
  const [startDate, setStartDate] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const apply = (data: { items?: DiaryEntry[]; startDate?: string | null; error?: string }) => {
    if (data.error) setError(data.error)
    if (data.items) setItems(data.items)
    if (data.startDate !== undefined) setStartDate(data.startDate ?? '')
  }
  const load = useCallback(async () => {
    const res = await authedFetch('/api/diary').catch(() => null)
    apply(res ? await res.json().catch(() => ({ error: 'Couldn’t load the diary.' })) : { error: 'Couldn’t load the diary.' })
  }, [])
  useEffect(() => { void load() }, [load])

  const post = async (body: object, what: string) => {
    setBusy(what); setError(null)
    try {
      const res = await authedFetch('/api/diary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      apply(await res.json().catch(() => ({ error: 'Something went wrong.' })))
    } finally { setBusy(null) }
  }

  return (
    <section className="card p-4 space-y-3">
      <div className="flex items-center gap-2">
        <Mic className="w-4 h-4 text-yellow-400" />
        <h2 className="text-white font-bold flex-1">Daily AI diary</h2>
        <button onClick={() => void load()} className="text-gray-400 hover:text-white" aria-label="Refresh diary"><RefreshCw className="w-4 h-4" /></button>
      </div>
      <p className="text-xs text-gray-400">
        Every weekday at about 10pm UK time, today’s demo account numbers become a “Day N” video with a voiceover.
        You get a notification when it’s ready.
      </p>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <label className="text-gray-400" htmlFor="diary-start">Day 1 was</label>
        <input id="diary-start" type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
          className="bg-surface-DEFAULT border border-surface-border rounded-lg px-2 py-1 text-white" />
        <button onClick={() => void post({ startDate, refresh: true }, 'start')} disabled={!startDate || busy !== null}
          className="rounded-lg border border-surface-border px-3 py-1 text-gray-200 disabled:opacity-50">
          {busy === 'start' ? 'Saving…' : 'Save'}
        </button>
        <button onClick={() => void post({ refresh: true }, 'refresh')} disabled={busy !== null}
          className="rounded-lg border border-surface-border px-3 py-1 text-gray-200 disabled:opacity-50 ml-auto">
          {busy === 'refresh' ? 'Updating…' : 'Update today’s numbers'}
        </button>
      </div>
      {error && <p className="text-xs text-sell">{error}</p>}
      {!items ? (
        <div className="flex justify-center py-4"><Loader2 className="w-5 h-5 text-gray-500 animate-spin" /></div>
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-400 text-center py-2">No diary days yet. The first one is made this evening, or tap <b>Update today’s numbers</b>.</p>
      ) : items.map(e => {
        const { change } = summary(e.stats)
        return (
          <button key={e.date} onClick={() => onOpen(e)}
            className="w-full rounded-xl border border-surface-border p-3 flex items-center gap-3 text-left hover:border-blue-500/50 transition">
            <span className="text-xs font-bold px-2 py-1 rounded bg-yellow-400/15 text-yellow-300">DAY {e.stats.day}</span>
            <div className="flex-1 min-w-0">
              <p className="text-white font-semibold">{fmtMoney(e.stats.balance, e.stats.currency)}</p>
              <p className="text-[11px] text-gray-500">
                {new Date(`${e.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
                {' · '}{e.voice === 'ready' ? 'voice ready' : e.voice === 'failed' ? 'voice failed' : 'voice being made…'}
              </p>
            </div>
            <p className={`font-bold text-sm ${change > 0 ? 'text-buy' : change < 0 ? 'text-sell' : 'text-gray-300'}`}>{fmtSigned(change, e.stats.currency, 0)}</p>
            <Film className="w-4 h-4 text-gray-500" />
          </button>
        )
      })}
    </section>
  )
}

interface Made { url: string; file: File }

export function DiaryMaker({ entry, onBack }: { entry: DiaryEntry; onBack: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [logo, setLogo] = useState<HTMLImageElement | null>(null)
  const [voice, setVoice] = useState<VoiceLine[] | null | undefined>(undefined)
  const [progress, setProgress] = useState<number | null>(null)
  const [made, setMade] = useState<Made | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [fonts, setFonts] = useState(false)
  const supported = typeof window !== 'undefined' && pickMime() !== null
  const s = entry.stats

  useEffect(() => {
    let live = true
    void loadImage('/icons/icon-192.png').then(img => { if (live) setLogo(img) })
    void loadDiaryFonts().then(() => { if (live) setFonts(true) })
    void (async () => {
      if (entry.voice !== 'ready') { setVoice(null); return }
      try {
        const res = await authedFetch(`/api/diary/voice?date=${entry.date}`)
        const data = res.ok ? await res.json() as { lines: { start: number; wav: string }[] } : null
        const decoded = data ? await decodeVoice(data.lines) : null
        if (live) setVoice(decoded)
      } catch { if (live) setVoice(null) }
    })()
    return () => { live = false }
  }, [entry])

  // Still preview: the account scene.
  useEffect(() => {
    const g = canvasRef.current?.getContext('2d')
    if (g && progress === null) drawDiaryFrame(g, 6.5, s, logo)
  }, [s, logo, progress, fonts])

  const madeRef = useRef<Made | null>(null)
  madeRef.current = made
  useEffect(() => () => { if (madeRef.current) URL.revokeObjectURL(madeRef.current.url) }, [])

  const make = async () => {
    if (!canvasRef.current || voice === undefined) return
    setError(null); setProgress(0)
    try {
      const { blob, ext } = await recordDiaryVideo(canvasRef.current, s, logo, voice ?? [], setProgress)
      const name = `apexfx-day-${s.day}-${entry.date}.${ext}`
      setMade(prev => { if (prev) URL.revokeObjectURL(prev.url); return { url: URL.createObjectURL(blob), file: new File([blob], name, { type: blob.type }) } })
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setProgress(null)
    }
  }

  const share = async () => {
    if (!made) return
    try {
      if (navigator.canShare?.({ files: [made.file] })) { await navigator.share({ files: [made.file], text: entry.caption }); return }
    } catch { /* cancelled: fall through to download */ }
    const a = document.createElement('a'); a.href = made.url; a.download = made.file.name; a.click()
  }

  const copy = async () => {
    await navigator.clipboard.writeText(entry.caption).catch(() => {})
    setCopied(true); setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="text-sm text-gray-400 hover:text-white flex items-center gap-1"><ArrowLeft className="w-4 h-4" /> All videos</button>
      <div className="flex flex-col sm:flex-row gap-4">
        <div className="sm:w-64 shrink-0">
          {made && progress === null && (
            <video src={made.url} controls playsInline className="w-full rounded-xl border border-surface-border bg-black" style={{ aspectRatio: `${W}/${H}` }} />
          )}
          <canvas ref={canvasRef} width={W} height={H}
            className={`w-full rounded-xl border border-surface-border bg-black ${made && progress === null ? 'hidden' : ''}`} />
        </div>
        <div className="flex-1 space-y-3">
          {!supported && <p className="card p-3 text-sm text-sell">This browser can’t record video. Open this page in Safari or Chrome.</p>}
          {!made || progress !== null ? (
            <button onClick={() => void make()} disabled={!supported || voice === undefined || progress !== null}
              className="w-full rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold py-3 flex items-center justify-center gap-2">
              {progress !== null
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Recording… {Math.round(progress * 100)}%</>
                : voice === undefined ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading the voice…</>
                : <><Film className="w-4 h-4" /> Make Day {s.day} video (20 s)</>}
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => void share()} className="rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold py-3 flex items-center justify-center gap-2">
                <Share2 className="w-4 h-4" /> Save or share
              </button>
              <button onClick={() => void make()} className="rounded-xl border border-surface-border text-gray-300 py-3 flex items-center justify-center gap-2">
                <Download className="w-4 h-4" /> Make again
              </button>
            </div>
          )}
          {progress !== null && <p className="text-xs text-gray-500">The video plays once while it records. Keep the screen on and this page open.</p>}
          {voice === null && (
            <p className="text-xs text-yellow-300/80">
              {entry.voice === 'pending' ? 'The voiceover is still being made (a few minutes). Come back for it, or make the video now without it.'
                : entry.voice === 'failed' ? `The voiceover couldn’t be made${entry.voiceError ? ` (${entry.voiceError})` : ''}. The video works without it.`
                : 'The voiceover couldn’t be loaded. The video works without it.'}
            </p>
          )}
          {error && <p className="text-sm text-sell">{error}</p>}
          <div className="card p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-white font-semibold text-sm">Caption</h3>
              <button onClick={() => void copy()} className="text-xs text-blue-400 flex items-center gap-1">
                {copied ? <><Check className="w-3 h-3" /> Copied</> : <><Copy className="w-3 h-3" /> Copy</>}
              </button>
            </div>
            <pre className="whitespace-pre-wrap text-xs text-gray-300 font-sans">{entry.caption}</pre>
          </div>
          <details className="card p-4 text-xs text-gray-400">
            <summary className="text-white font-semibold text-sm cursor-pointer">What the voice says</summary>
            <ol className="mt-2 space-y-1 list-decimal list-inside">{entry.lines.map((l, i) => <li key={i}>{l.text}</li>)}</ol>
          </details>
          <p className="text-[11px] text-gray-500">
            On iPhone: <b>Save or share</b> → <b>Save Video</b> (or straight to TikTok), then paste the caption.
          </p>
        </div>
      </div>
    </div>
  )
}

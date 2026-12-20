'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft, Check, Copy, Download, Film, Loader2, RefreshCw, Share2 } from 'lucide-react'
import { authedFetch } from '@/lib/apiFetch'
import { useAuth } from '@/lib/useAuth'
import { captionFor, fmtMoney, fmtR, type VideoItem } from '@/lib/tradeVideo'
import { DiaryMaker, DiarySection, type DiaryEntry } from '@/components/DiaryVideos'
import { H, W, drawFrame, loadImage, pickMime, planChart, recordVideo, type Candle, type ChartPlan } from '@/lib/videoRenderer'

// Owner only: a result video for every finished trade, wins and losses, for
// posting to TikTok. The video is made here in the browser (it plays once
// while it records), then saved or shared from the phone.

interface Made { url: string; file: File }

export default function TradeVideosPage() {
  const { user, ready } = useAuth()
  const [items, setItems] = useState<VideoItem[] | null>(null)
  const [denied, setDenied] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [demoError, setDemoError] = useState<string | null>(null)
  const [active, setActive] = useState<VideoItem | null>(null)
  const [diary, setDiary] = useState<DiaryEntry | null>(null)

  const load = useCallback(async () => {
    setError(null)
    const res = await authedFetch('/api/trade-videos')
    if (res.status === 404) { setDenied(true); return }
    const data = await res.json().catch(() => ({})) as { items?: VideoItem[]; demoError?: string; error?: string }
    if (!res.ok) { setError(data.error ?? 'Couldn’t load your results.'); setItems([]); return }
    setItems(data.items ?? [])
    setDemoError(data.demoError ?? null)
  }, [])

  useEffect(() => { if (ready) void load() }, [ready, user, load])

  return (
    <div className="min-h-screen bg-surface-DEFAULT">
      <header className="border-b border-surface-border bg-surface-card/50 backdrop-blur sticky top-0 z-40">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between">
          <Link href="/trading" className="flex items-center gap-2 text-gray-300 hover:text-white text-sm">
            <ArrowLeft className="w-4 h-4" /> Trading
          </Link>
          <h1 className="text-white font-bold">Result videos</h1>
          <button onClick={() => void load()} className="text-gray-400 hover:text-white" aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-4">
        {!ready || (!items && !denied) ? (
          <div className="flex justify-center py-20"><Loader2 className="w-6 h-6 text-gray-500 animate-spin" /></div>
        ) : denied ? (
          <p className="text-center text-gray-400 py-20">This page isn’t available. <Link href="/" className="text-blue-400">Back to the app</Link></p>
        ) : diary ? (
          <DiaryMaker entry={diary} onBack={() => setDiary(null)} />
        ) : active ? (
          <Maker item={active} onBack={() => setActive(null)} />
        ) : (
          <>
            <DiarySection onOpen={setDiary} />
            <h2 className="text-white font-bold pt-2">Trade results</h2>
            <p className="text-sm text-gray-400">
              Every finished trade gets a video: <b className="text-white">wins and losses</b>. Posting both is what makes the record believable,
              and it keeps the account clear of cherry-picking rules.
            </p>
            {error && <p className="card p-4 text-sm text-sell">{error}</p>}
            {demoError && <p className="card p-4 text-xs text-gray-400">OANDA demo trades couldn’t be loaded ({demoError}). AI plan results are still listed.</p>}
            {items && items.length === 0 && !error && (
              <p className="card p-6 text-sm text-gray-400 text-center">No finished trades yet. When a plan hits its target or stop, or a demo trade closes, it appears here.</p>
            )}
            {items?.map(v => (
              <button key={`${v.source}-${v.id}`} onClick={() => setActive(v)}
                className="card w-full p-4 flex items-center gap-3 text-left hover:border-blue-500/50 transition">
                <span className={`text-xs font-bold px-2 py-1 rounded ${v.verdict === 'BUY' ? 'bg-buy/15 text-buy' : 'bg-sell/15 text-sell'}`}>{v.verdict}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-white font-semibold">{v.instrument} <span className="text-gray-500 font-normal">{v.timeframe}</span></p>
                  <p className="text-[11px] text-gray-500">
                    {v.source === 'demo' ? 'OANDA demo trade' : 'AI plan result'}{v.auto ? ' · autopilot' : ''} · {new Date(v.settledAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
                  </p>
                </div>
                <div className="text-right">
                  <p className={`font-bold ${v.outcome === 'win' ? 'text-buy' : 'text-sell'}`}>{fmtR(v.r)}</p>
                  {v.demo && <p className="text-[11px] text-gray-400">{fmtMoney(v.demo.pl, v.demo.currency)}</p>}
                </div>
                <Film className="w-4 h-4 text-gray-500" />
              </button>
            ))}
          </>
        )}
      </main>
    </div>
  )
}

function Maker({ item, onBack }: { item: VideoItem; onBack: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [chart, setChart] = useState<ChartPlan | null | undefined>(undefined)
  const [logo, setLogo] = useState<HTMLImageElement | null>(null)
  const [progress, setProgress] = useState<number | null>(null)
  const [made, setMade] = useState<Made | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const caption = captionFor(item)
  const supported = typeof window !== 'undefined' && pickMime() !== null

  useEffect(() => {
    let live = true
    void loadImage('/icons/icon-192.png').then(img => { if (live) setLogo(img) })
    void (async () => {
      const qs = new URLSearchParams({ id: item.id, settledAt: item.settledAt })
      const res = await authedFetch(`/api/trade-videos/candles?${qs}`).catch(() => null)
      const data = res?.ok ? await res.json() as { candles?: Candle[] } : {}
      if (live) setChart(planChart(item, (data as { candles?: Candle[] }).candles ?? []))
    })()
    return () => { live = false }
  }, [item])

  // Still preview: the chart scene with the result marked.
  useEffect(() => {
    const g = canvasRef.current?.getContext('2d')
    if (g && chart !== undefined && progress === null) drawFrame(g, 11.6, item, chart, logo)
  }, [chart, logo, item, progress])

  const madeRef = useRef<Made | null>(null)
  madeRef.current = made
  useEffect(() => () => { if (madeRef.current) URL.revokeObjectURL(madeRef.current.url) }, [])

  const make = async () => {
    if (!canvasRef.current || chart === undefined) return
    setError(null); setProgress(0)
    try {
      const { blob, ext } = await recordVideo(canvasRef.current, item, chart, logo, setProgress)
      const name = `apexfx-${item.instrument.replace(/[^A-Za-z]/g, '').toLowerCase()}-${item.outcome}-${item.settledAt.slice(0, 10)}.${ext}`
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
      if (navigator.canShare?.({ files: [made.file] })) {
        await navigator.share({ files: [made.file], text: caption })
        return
      }
    } catch { /* cancelled: fall through to download */ }
    const a = document.createElement('a')
    a.href = made.url
    a.download = made.file.name
    a.click()
  }

  const copy = async () => {
    await navigator.clipboard.writeText(caption).catch(() => {})
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="text-sm text-gray-400 hover:text-white flex items-center gap-1"><ArrowLeft className="w-4 h-4" /> All results</button>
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
            <button onClick={() => void make()} disabled={!supported || chart === undefined || progress !== null}
              className="w-full rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold py-3 flex items-center justify-center gap-2">
              {progress !== null
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Recording… {Math.round(progress * 100)}%</>
                : chart === undefined ? <><Loader2 className="w-4 h-4 animate-spin" /> Loading prices…</>
                : <><Film className="w-4 h-4" /> Make video (18 s)</>}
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
          {chart === null && <p className="text-xs text-gray-500">Price history isn’t available for this one, so the chart shows a simple path from entry to the result.</p>}
          {error && <p className="text-sm text-sell">{error}</p>}
          <div className="card p-4 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-white font-semibold text-sm">Caption</h3>
              <button onClick={() => void copy()} className="text-xs text-blue-400 flex items-center gap-1">
                {copied ? <><Check className="w-3 h-3" /> Copied</> : <><Copy className="w-3 h-3" /> Copy</>}
              </button>
            </div>
            <pre className="whitespace-pre-wrap text-xs text-gray-300 font-sans">{caption}</pre>
          </div>
          <p className="text-[11px] text-gray-500">
            On iPhone: <b>Save or share</b> → <b>Save Video</b> (or straight to TikTok), then paste the caption.
          </p>
        </div>
      </div>
    </div>
  )
}

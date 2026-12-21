'use client'
import { useCallback, useEffect, useState } from 'react'
import { Bot, Loader2 } from 'lucide-react'
import { authedFetch } from '@/lib/apiFetch'

// Owner only (on /trading): switch the autopilot on or off, set its daily cap,
// and see what it has done. The server side is src/server/autopilot.ts.

interface Status {
  settings: { enabled: boolean; maxScansPerDay: number; placeOnDemo: boolean }
  stoppedReason: string | null
  scansToday: number
  tradesToday?: number
  estCostPerScanGBP: number
  marketClosed: boolean
  spreadWindow?: boolean
  pairs: string[]
  timeframes: string[]
  recent: Array<{ id: string; lastAt: number | null; note: string }>
}

const gbp = (n: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(n)

export function AutopilotCard() {
  const [s, setS] = useState<Status | null>(null)
  const [cap, setCap] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const apply = (data: Status) => { setS(data); setCap(String(data.settings.maxScansPerDay)) }

  const load = useCallback(async () => {
    const res = await authedFetch('/api/autopilot')
    if (res.ok) apply(await res.json() as Status)
  }, [])

  useEffect(() => { void load() }, [load])

  const save = async (patch: Partial<Status['settings']>, msg: string) => {
    setBusy(true); setNote(null)
    try {
      const res = await authedFetch('/api/autopilot', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      })
      if (!res.ok) { setNote('Couldn’t save.'); return }
      apply(await res.json() as Status)
      setNote(msg)
    } finally {
      setBusy(false)
    }
  }

  if (!s) return null
  const on = s.settings.enabled
  const capNum = Number(cap)

  return (
    <div className="card p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-white font-bold flex items-center gap-2"><Bot className="w-4 h-4" /> Autopilot</h2>
        <span className={`text-xs font-bold px-2 py-1 rounded ${on ? 'bg-buy/15 text-buy' : 'bg-surface-muted text-gray-400'}`}>{on ? 'ON' : 'OFF'}</span>
      </div>
      <p className="text-sm text-gray-400">
        The AI analyses {s.pairs.length} markets on {s.timeframes.join(', ')} charts by itself, once per new candle, and
        {s.settings.placeOnDemo ? ' places its BUY/SELL calls on this demo account (within your limits below).' : ' records its calls.'}{' '}
        Every call is scored on the public results page, marked “autopilot”. A market with an open call waits until
        it settles, so one move is never called twice.
      </p>
      {s.stoppedReason && <p className="text-sm text-sell">{s.stoppedReason}</p>}

      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="rounded-lg bg-surface-muted/50 p-3">
          <p className="text-white font-bold">{s.scansToday}</p>
          <p className="text-[11px] text-gray-500 uppercase tracking-wide">Analyses today</p>
        </div>
        <div className="rounded-lg bg-surface-muted/50 p-3">
          <p className="text-white font-bold">{s.tradesToday ?? 0}</p>
          <p className="text-[11px] text-gray-500 uppercase tracking-wide">Trades started today</p>
        </div>
        <div className="rounded-lg bg-surface-muted/50 p-3">
          <p className="text-white font-bold">≈ {gbp(s.scansToday * s.estCostPerScanGBP)}</p>
          <p className="text-[11px] text-gray-500 uppercase tracking-wide">AI cost today</p>
        </div>
      </div>

      <label className="block text-sm">
        <span className="text-gray-300">Most analyses per day</span>
        <input type="number" min={0} max={5000} value={cap} onChange={e => setCap(e.target.value)}
          className="mt-1 w-full rounded-lg bg-surface-muted px-3 py-2 text-white" />
        <span className="text-[11px] text-gray-500">
          Up to ≈ {gbp((Number.isFinite(capNum) ? capNum : 0) * s.estCostPerScanGBP)} a day in AI costs. In practice it runs fewer: each chart is analysed at most once per candle, and not while its market has a call still open.
        </span>
      </label>
      <label className="flex items-center gap-2 text-sm text-gray-300">
        <input type="checkbox" checked={s.settings.placeOnDemo} disabled={busy}
          onChange={e => void save({ placeOnDemo: e.target.checked }, e.target.checked ? 'Calls will be placed on the demo account.' : 'Calls will be recorded only.')} />
        Place BUY/SELL calls on the OANDA demo account
      </label>

      <div className="grid grid-cols-2 gap-2">
        <button disabled={busy} onClick={() => void save({ maxScansPerDay: capNum }, 'Saved.')}
          className="rounded-xl border border-surface-border text-gray-200 py-2.5 text-sm disabled:opacity-50">Save cap</button>
        <button disabled={busy} onClick={() => void save({ enabled: !on, maxScansPerDay: capNum }, on ? 'Autopilot off.' : 'Autopilot on. The first charts are analysed within 5 minutes.')}
          className={`rounded-xl py-2.5 text-sm font-bold text-ink disabled:opacity-50 ${on ? 'bg-red-600 hover:bg-red-500' : 'bg-gold-600 hover:bg-gold-500'}`}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : on ? 'Switch off' : 'Switch on'}
        </button>
      </div>
      {note && <p className="text-xs text-gray-400">{note}</p>}
      {on && s.marketClosed && <p className="text-xs text-gray-500">The market is closed: the autopilot waits until it opens (Sunday evening).</p>}
      {on && !s.marketClosed && s.spreadWindow && <p className="text-xs text-gray-500">Spreads are wide around the nightly rollover (about 9:45–11pm UK): the autopilot pauses until they settle.</p>}

      {s.recent.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-xs text-gray-500 uppercase tracking-wide">Latest</h3>
          {s.recent.map(r => (
            <div key={r.id} className="flex items-start justify-between gap-3 text-xs">
              <span className="text-gray-300 shrink-0">{r.id.replace('_', '/').replace('-', ' · ')}</span>
              <span className="text-gray-500 text-right">{r.note}{r.lastAt ? ` · ${new Date(r.lastAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

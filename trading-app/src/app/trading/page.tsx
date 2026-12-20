'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { Film, Loader2, OctagonX, RefreshCw } from 'lucide-react'
import { authedFetch } from '@/lib/apiFetch'
import { useAuth } from '@/lib/useAuth'
import { AutopilotCard } from '@/components/AutopilotCard'

// Owner only: the OANDA demo account the one-tap trades go to. The API
// answers 404 for everyone else, and this page then shows nothing useful.

interface Settings { enabled: boolean; riskPct: number; maxOpenTrades: number; dailyLossPct: number; minConfidence: number }
interface Trade { id: string; instrument: string; units: number; price: number; openTime: string; unrealizedPL: number; stopLoss: number | null; takeProfit: number | null }
interface Status {
  configured: boolean
  environment: string
  settings: Settings
  account?: { balance: number; nav: number; currency: string; openTradeCount: number; unrealizedPL: number; marginAvailable: number }
  trades?: Trade[]
  dayStartNav?: number
  error?: string
}

const FIELDS: Array<{ key: keyof Omit<Settings, 'enabled'>; label: string; hint: string; step: number; min: number; max: number }> = [
  { key: 'riskPct', label: 'Risk per trade (%)', hint: 'Lost if the stop loss is hit', step: 0.1, min: 0.1, max: 2 },
  { key: 'maxOpenTrades', label: 'Max open trades', hint: 'No new trades beyond this', step: 1, min: 1, max: 10 },
  { key: 'dailyLossPct', label: 'Daily loss limit (%)', hint: 'No new trades for the rest of the day', step: 0.5, min: 0.5, max: 10 },
  { key: 'minConfidence', label: 'Minimum AI confidence', hint: 'Plans below this can’t be placed', step: 5, min: 0, max: 100 },
]

const DEFAULT_DRAFT: Settings = { enabled: true, riskPct: 1, maxOpenTrades: 3, dailyLossPct: 3, minConfidence: 60 }

export default function TradingPage() {
  const { user, ready } = useAuth()
  const [status, setStatus] = useState<Status | null>(null)
  const [denied, setDenied] = useState(false)
  const [draft, setDraft] = useState<Settings | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await authedFetch('/api/trade/status')
    if (res.status === 404) { setDenied(true); return }
    const s = await res.json().catch(() => ({})) as Status
    if (!res.ok) {
      setStatus(prev => ({ ...(prev ?? { environment: 'practice', settings: DEFAULT_DRAFT }), configured: true, error: s.error ?? 'Couldn’t load the OANDA account.' }))
      return
    }
    setStatus(s)
    if (s.settings) setDraft(s.settings)
  }, [])

  useEffect(() => { if (ready) void load() }, [ready, user, load])

  const post = async (url: string, body: unknown, label: string) => {
    setBusy(label); setNote(null)
    try {
      const res = await authedFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json() as { error?: string; closed?: number; failed?: number }
      if (!res.ok) setNote(data.error ?? 'Something went wrong.')
      else if (label === 'stop') setNote(`Trading switched off. Closed ${data.closed ?? 0} trade(s)${data.failed ? `, ${data.failed} failed: check OANDA` : ''}.`)
      else if (label === 'save') setNote('Settings saved.')
      await load()
    } catch {
      setNote('Couldn’t reach the server.')
    } finally {
      setBusy(null)
    }
  }

  const a = status?.account
  const fmt = (n: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: a?.currency ?? 'GBP' }).format(n)
  const dayPct = a && status?.dayStartNav ? ((a.nav - status.dayStartNav) / status.dayStartNav) * 100 : null

  return (
    <div className="min-h-screen bg-surface-DEFAULT">
      <header className="border-b border-surface-border bg-surface-card/50 backdrop-blur sticky top-0 z-40">
        <div className="max-w-3xl mx-auto px-4 py-3 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white text-sm font-bold">FX</div>
            <div>
              <h1 className="text-white font-bold text-base leading-none">ApexFX</h1>
              <p className="text-gray-400 text-xs">Trading · OANDA demo</p>
            </div>
          </Link>
          <div className="flex items-center gap-4">
            {!denied && <Link href="/trading/videos" className="text-xs font-semibold text-blue-400 hover:text-blue-300 flex items-center gap-1"><Film className="w-4 h-4" /> Result videos</Link>}
            <button onClick={() => void load()} className="text-gray-400 hover:text-white" aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button>
          </div>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-4 py-6 space-y-5">
        {!ready || (!status && !denied) ? (
          <div className="flex justify-center py-20"><Loader2 className="w-6 h-6 text-gray-500 animate-spin" /></div>
        ) : denied ? (
          <p className="text-center text-gray-400 py-20">This page isn’t available. <Link href="/" className="text-blue-400">Back to the app</Link></p>
        ) : !status?.configured ? (
          <div className="card p-6 space-y-4 text-sm text-gray-300">
            <h2 className="text-white text-lg font-bold">Connect your OANDA demo account</h2>
            <ol className="list-decimal pl-5 space-y-2">
              <li>Open a free OANDA demo (fxTrade Practice) account at oanda.com.</li>
              <li>In OANDA’s account area, open <b>Manage API Access</b> and generate a personal access token.</li>
              <li>Note your demo account ID (it looks like <code>101-004-1234567-001</code>).</li>
              <li>Save both in Google Cloud Secret Manager for the Firebase project, as <code>OANDA_API_TOKEN</code> and <code>OANDA_ACCOUNT_ID</code>, and give the App Hosting backend access.</li>
              <li>Tell Claude they’re saved, so they can be added to the app’s settings and deployed.</li>
            </ol>
            <p className="text-gray-500 text-xs">Never paste the token into a chat or an email. Only the demo server is supported.</p>
          </div>
        ) : (
          <>
            {status.error && <p className="card p-4 text-sm text-sell">{status.error}</p>}
            {a && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  ['Balance', fmt(a.balance)],
                  ['Value now', fmt(a.nav)],
                  ['Today', dayPct === null ? '—' : `${dayPct >= 0 ? '+' : ''}${dayPct.toFixed(2)}%`],
                  ['Open trades', String(a.openTradeCount)],
                ].map(([k, v]) => (
                  <div key={k} className="card p-4 text-center">
                    <p className="text-white text-lg font-bold">{v}</p>
                    <p className="text-[11px] text-gray-500 uppercase tracking-wide mt-0.5">{k}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="card p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="text-white font-bold">Open trades</h2>
                <span className="text-xs text-gray-500">Demo account</span>
              </div>
              {!status.trades?.length ? (
                <p className="text-sm text-gray-500">No open trades.</p>
              ) : status.trades.map(t => (
                <div key={t.id} className="flex items-center gap-3 rounded-lg bg-surface-muted/50 px-3 py-2.5 text-sm">
                  <span className={`font-bold ${t.units > 0 ? 'text-buy' : 'text-sell'}`}>{t.units > 0 ? 'BUY' : 'SELL'}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-white font-semibold">{t.instrument.replace('_', '/')} · {Math.abs(t.units).toLocaleString()} @ {t.price}</p>
                    <p className="text-[11px] text-gray-500">SL {t.stopLoss ?? '—'} · TP {t.takeProfit ?? '—'}</p>
                  </div>
                  <span className={t.unrealizedPL >= 0 ? 'text-buy' : 'text-sell'}>{fmt(t.unrealizedPL)}</span>
                  <button
                    onClick={() => void post('/api/trade/close', { tradeId: t.id }, `close-${t.id}`)} disabled={!!busy}
                    className="text-xs rounded-md border border-surface-border px-2.5 py-1 text-gray-300 hover:border-gray-500 disabled:opacity-50"
                  >{busy === `close-${t.id}` ? '…' : 'Close'}</button>
                </div>
              ))}
            </div>

            <AutopilotCard />

            {draft && (
              <div className="card p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-white font-bold">Limits</h2>
                  <label className="flex items-center gap-2 text-sm text-gray-300">
                    <input type="checkbox" checked={draft.enabled} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />
                    Trading on
                  </label>
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  {FIELDS.map(f => (
                    <label key={f.key} className="block text-sm">
                      <span className="text-gray-300">{f.label}</span>
                      <input
                        type="number" step={f.step} min={f.min} max={f.max} value={draft[f.key]}
                        onChange={e => setDraft({ ...draft, [f.key]: Number(e.target.value) })}
                        className="mt-1 w-full rounded-lg bg-surface-muted border border-surface-border px-3 py-2 text-white"
                      />
                      <span className="text-[11px] text-gray-500">{f.hint}</span>
                    </label>
                  ))}
                </div>
                <button
                  onClick={() => void post('/api/trade/settings', draft, 'save')} disabled={!!busy}
                  className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 px-5 py-2.5 text-sm font-bold text-white"
                >{busy === 'save' ? 'Saving…' : 'Save'}</button>
              </div>
            )}

            <button
              onClick={() => { if (confirm('Switch trading off and close every open trade on the demo account?')) void post('/api/trade/close', { all: true }, 'stop') }}
              disabled={!!busy}
              className="w-full rounded-xl border border-sell/50 bg-sell/10 hover:bg-sell/20 py-3.5 font-bold text-sell flex items-center justify-center gap-2 disabled:opacity-60"
            >
              <OctagonX className="w-5 h-5" />{busy === 'stop' ? 'Stopping…' : 'Stop everything: switch off and close all trades'}
            </button>
          </>
        )}
        {note && <p className="text-center text-sm text-gray-300">{note}</p>}
      </main>
    </div>
  )
}

'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Loader2, CheckCircle2, Ban } from 'lucide-react'
import { authedFetch } from '@/lib/apiFetch'

// Owner only (the server adds planId to a plan only for the owner): shows what
// placing this plan on the OANDA demo account would do, and places it on one tap.

interface Sizing { side: 'BUY' | 'SELL'; entryNow: number; stopLoss: string; takeProfit: string; units: number; riskAmount: number; rrNow: number }
interface Preview {
  configured: boolean
  instrument?: string
  currency?: string
  sizing?: Sizing
  riskPct?: number
  blocked?: string
  placed?: { tradeId: string; price: number; units: number }
  error?: string
}

const money = (n: number, ccy = 'GBP') =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: ccy, maximumFractionDigits: 2 }).format(n)

export default function OandaTradeButton({ planId }: { planId: string }) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [placing, setPlacing] = useState(false)

  useEffect(() => {
    let live = true
    authedFetch('/api/trade/preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planId }) })
      .then(r => r.json() as Promise<Preview>)
      .then(p => { if (live) setPreview(p) })
      .catch(() => { if (live) setPreview({ configured: true, blocked: 'Couldn’t reach OANDA.' }) })
    return () => { live = false }
  }, [planId])

  const place = async () => {
    setPlacing(true)
    try {
      const res = await authedFetch('/api/trade/place', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planId }) })
      setPreview(await res.json() as Preview)
    } catch {
      setPreview(p => ({ ...(p ?? { configured: true }), blocked: 'Couldn’t reach the server. Check the Trading page before trying again.' }))
    } finally {
      setPlacing(false)
    }
  }

  const box = 'rounded-xl border p-4 text-sm'
  if (!preview) {
    return <div className={`${box} border-surface-border bg-surface-card text-gray-400 flex items-center gap-2`}><Loader2 className="w-4 h-4 animate-spin" />Checking OANDA demo…</div>
  }
  if (!preview.configured) {
    return (
      <div className={`${box} border-surface-border bg-surface-card text-gray-400`}>
        OANDA demo isn’t connected yet. <Link href="/trading" className="text-blue-400 hover:text-blue-300">Set it up</Link>
      </div>
    )
  }
  if (preview.placed) {
    const p = preview.placed
    return (
      <div className={`${box} border-buy/40 bg-buy/10 text-gray-200 flex items-start gap-2`}>
        <CheckCircle2 className="w-5 h-5 text-buy shrink-0" />
        <div>Placed on OANDA demo: {p.units > 0 ? 'BUY' : 'SELL'} {Math.abs(p.units).toLocaleString()} units at {p.price} (trade #{p.tradeId}), with its stop loss and take profit.{' '}
          <Link href="/trading" className="text-blue-400 hover:text-blue-300">Open trades</Link></div>
      </div>
    )
  }
  if (preview.blocked || preview.error || !preview.sizing) {
    return (
      <div className={`${box} border-surface-border bg-surface-card text-gray-400 flex items-start gap-2`}>
        <Ban className="w-4 h-4 shrink-0 mt-0.5" />
        <div>Not placed on OANDA demo: {preview.blocked ?? preview.error ?? 'unavailable.'} <Link href="/trading" className="text-blue-400 hover:text-blue-300">Trading settings</Link></div>
      </div>
    )
  }
  const s = preview.sizing
  return (
    <div className={`${box} border-blue-500/40 bg-blue-500/10`}>
      <p className="text-gray-300">
        <b className="text-white">OANDA demo:</b> {s.side} {Math.abs(s.units).toLocaleString()} units {preview.instrument?.replace('_', '/')} at about {s.entryNow},
        stop {s.stopLoss}, target {s.takeProfit}. Risk {money(s.riskAmount, preview.currency)} ({preview.riskPct}%), target {s.rrNow.toFixed(1)}× the risk.
      </p>
      <button
        onClick={() => void place()} disabled={placing}
        className="mt-3 w-full rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-60 py-3 font-bold text-white flex items-center justify-center gap-2 transition-colors"
      >
        {placing ? <><Loader2 className="w-4 h-4 animate-spin" />Placing…</> : 'Approve and place on OANDA demo'}
      </button>
      <p className="mt-2 text-[11px] text-gray-500 text-center">Demo account only. Prices are checked again when you tap.</p>
    </div>
  )
}

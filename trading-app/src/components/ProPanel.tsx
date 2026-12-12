'use client'
import { useEffect, useState } from 'react'
import { authedFetch } from '@/lib/apiFetch'
import { usePro } from '@/lib/usePro'
import { Sparkles, Check, Loader2, CreditCard } from 'lucide-react'

// ApexFX Pro: status, start/resume a subscription (Stripe Checkout) and
// manage it (Stripe Billing Portal). Rendered on the Account page for
// signed-in users.

const FEATURES = [
  'Claude’s AI verdict on every pair you analyse',
  'Screenshot trade plans — entry, take profit and stop loss',
  'Real-time push alerts when a trade hits TP or SL',
]

const RISK_NOTICE =
  'AI-generated analysis (Claude by Anthropic) can be wrong and is not financial advice. ' +
  'CFDs are complex instruments and come with a high risk of losing money rapidly due to leverage. ' +
  'Only trade with money you can afford to lose.'

function fmtDate(ms: number | null | undefined): string {
  if (!ms) return ''
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

export default function ProPanel() {
  const { pro, refresh } = usePro()
  const [busy, setBusy] = useState<'checkout' | 'portal' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Back from Stripe Checkout: re-check Stripe straight away, then tidy the URL.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const outcome = params.get('checkout')
    if (!outcome) return
    if (outcome === 'success') {
      setNotice('Payment set up — welcome to ApexFX Pro.')
      void refresh(true)
    }
    window.history.replaceState(null, '', window.location.pathname)
  }, [refresh])

  const go = async (kind: 'checkout' | 'portal') => {
    setBusy(kind)
    setError(null)
    try {
      const res = await authedFetch(`/api/billing/${kind}`, { method: 'POST' })
      const data = await res.json() as { url?: string; error?: string }
      if (!res.ok || !data.url) throw new Error(data.error ?? 'Something went wrong. Please try again.')
      window.location.href = data.url
    } catch (err) {
      setError((err as Error).message)
      setBusy(null)
    }
  }

  if (!pro) {
    return (
      <div className="card p-6 text-center">
        <Loader2 className="w-5 h-5 text-blue-400 animate-spin mx-auto" />
      </div>
    )
  }

  const trialing = pro.status === 'trialing'
  const pastDue = pro.status === 'past_due'

  return (
    <div className="card p-6 space-y-4 text-left">
      <div className="flex items-center gap-2">
        <Sparkles className="w-5 h-5 text-blue-300" />
        <h2 className="text-white font-bold text-lg">ApexFX Pro</h2>
        {pro.pro && (
          <span className="ml-auto text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-buy/15 text-buy border border-buy/30">
            {trialing ? 'Free trial' : 'Active'}
          </span>
        )}
      </div>

      {notice && <p className="text-buy text-xs">{notice}</p>}

      {pro.pro ? (
        <>
          <p className="text-gray-300 text-sm">
            {trialing && pro.trialEnd
              ? `Your free trial runs until ${fmtDate(pro.trialEnd)}, then ${pro.priceLabel}.`
              : pro.cancelAtPeriodEnd
                ? `Cancelled — Pro stays on until ${fmtDate(pro.periodEnd)}.`
                : `Renews on ${fmtDate(pro.periodEnd)} at ${pro.priceLabel}.`}
          </p>
          {pastDue && (
            <p className="text-yellow-400 text-xs">
              Your last payment didn’t go through. Update your card to keep Pro.
            </p>
          )}
          <button
            onClick={() => void go('portal')}
            disabled={busy !== null}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-surface-border text-sm text-gray-300 hover:text-white hover:border-gray-500 transition-colors disabled:opacity-50"
          >
            {busy === 'portal' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
            Manage billing
          </button>
        </>
      ) : !pro.billingEnabled ? (
        <p className="text-gray-400 text-sm">Subscriptions are coming soon.</p>
      ) : (
        <>
          <ul className="space-y-2">
            {FEATURES.map(f => (
              <li key={f} className="flex items-start gap-2 text-sm text-gray-300">
                <Check className="w-4 h-4 text-buy shrink-0 mt-0.5" /> {f}
              </li>
            ))}
          </ul>
          <p className="text-white text-sm font-semibold">
            {pro.priceLabel}
            {!pro.hasBillingAccount && (
              <span className="text-gray-400 font-normal"> · {pro.trialDays}-day free trial, cancel any time</span>
            )}
          </p>
          <button
            onClick={() => void go('checkout')}
            disabled={busy !== null}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
          >
            {busy === 'checkout' && <Loader2 className="w-4 h-4 animate-spin" />}
            {pro.hasBillingAccount ? 'Subscribe to Pro' : 'Start free trial'}
          </button>
          {pro.hasBillingAccount && (
            <button
              onClick={() => void go('portal')}
              disabled={busy !== null}
              className="w-full text-xs text-gray-500 hover:text-gray-300"
            >
              Past invoices &amp; billing
            </button>
          )}
        </>
      )}

      {error && <p className="text-sell text-xs">{error}</p>}
      <p className="text-gray-500 text-[11px] leading-relaxed">{RISK_NOTICE}</p>
    </div>
  )
}

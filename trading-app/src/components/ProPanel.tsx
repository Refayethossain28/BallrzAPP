'use client'
import { useEffect, useState } from 'react'
import { authedFetch } from '@/lib/apiFetch'
import { usePro, type PlanId } from '@/lib/usePro'
import { useNativeApp } from '@/lib/native'
import { useAuth } from '@/lib/useAuth'
import { iapSupported, loadPlans, buyPlan, restore, type IapPlan } from '@/lib/iap'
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
  // In the iPhone app nothing is sold and nothing links to billing
  // (App Store rule 3.1.1); Pro bought on the web still works there.
  const native = useNativeApp()
  const { user } = useAuth()
  // Apple In-App Purchase (iPhone app with RevenueCat keys set up).
  const [iapPlans, setIapPlans] = useState<IapPlan[] | null>(null)
  const [iapPlan, setIapPlan] = useState<'monthly' | 'yearly'>('monthly')
  const [iapBusy, setIapBusy] = useState<'buy' | 'restore' | null>(null)
  const [busy, setBusy] = useState<'checkout' | 'portal' | null>(null)
  const [plan, setPlan] = useState<PlanId>('monthly')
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

  const iapKey = pro?.iapKey ?? null
  const needsPlans = native && !!iapKey && !!user && pro?.pro === false
  useEffect(() => {
    if (!needsPlans || !iapKey || !user) return
    let cancelled = false
    ;(async () => {
      try {
        if (!(await iapSupported())) return
        const plans = await loadPlans(iapKey, user.uid)
        if (!cancelled) setIapPlans(plans)
      } catch (err) {
        console.error('Loading App Store plans failed:', err)
        if (!cancelled) setIapPlans([])
      }
    })()
    return () => { cancelled = true }
  }, [needsPlans, iapKey, user])

  // After Apple confirms, ask the server to check with RevenueCat; it can
  // take a few seconds to show up there.
  const confirmApple = async (): Promise<boolean> => {
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise(r => setTimeout(r, 2500))
      const next = await refresh(true)
      if (next?.pro) return true
    }
    return false
  }

  const appleBuy = async () => {
    const plan = iapPlans?.find(p => p.id === iapPlan)
    if (!plan || !iapKey || !user) return
    setIapBusy('buy')
    setError(null)
    try {
      if (!(await buyPlan(iapKey, user.uid, plan))) return
      if (await confirmApple()) setNotice('Welcome to ApexFX Pro.')
      else setNotice('Purchase complete. Pro will switch on in a moment; if it doesn’t, tap Restore Purchases.')
    } catch (err) {
      setError((err as Error).message || 'The purchase didn’t go through. Please try again.')
    } finally {
      setIapBusy(null)
    }
  }

  const appleRestore = async () => {
    if (!iapKey || !user) return
    setIapBusy('restore')
    setError(null)
    try {
      await restore(iapKey, user.uid)
      if (await confirmApple()) setNotice('Purchases restored. Welcome back to ApexFX Pro.')
      else setNotice('No active App Store subscription was found for this Apple ID.')
    } catch (err) {
      setError((err as Error).message || 'Couldn’t restore purchases. Please try again.')
    } finally {
      setIapBusy(null)
    }
  }

  const go = async (kind: 'checkout' | 'portal') => {
    setBusy(kind)
    setError(null)
    try {
      const res = await authedFetch(`/api/billing/${kind}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: kind === 'checkout' ? JSON.stringify({ plan }) : undefined,
      })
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
  const myPlanLabel = pro.plans[pro.plan ?? 'monthly'].label
  const yearlySaving = Math.round((1 - pro.plans.yearly.pence / (pro.plans.monthly.pence * 12)) * 100)

  return (
    <div className="card p-6 space-y-4 text-left">
      <div className="flex items-center gap-2">
        <Sparkles className="w-5 h-5 text-blue-300" />
        <h2 className="text-white font-bold text-lg">ApexFX Pro</h2>
        {pro.pro && (
          <span className="ml-auto text-[11px] font-bold uppercase tracking-wide px-2 py-0.5 rounded-full bg-buy/15 text-buy border border-buy/30">
            {pro.owner ? 'Owner' : pro.comp ? 'Complimentary' : trialing ? 'Free trial' : 'Active'}
          </span>
        )}
      </div>

      {notice && <p className="text-buy text-xs">{notice}</p>}

      {pro.pro ? (
        <>
          <p className="text-gray-300 text-sm">
            {pro.owner
              ? 'Owner access: every Pro feature, no daily or monthly limits.'
              : pro.comp
              ? 'You have complimentary Pro. No billing.'
              : trialing && pro.trialEnd
              ? native
                ? `Your free trial runs until ${fmtDate(pro.trialEnd)}.`
                : `Your free trial runs until ${fmtDate(pro.trialEnd)}, then ${myPlanLabel}.`
              : pro.cancelAtPeriodEnd
                ? `Cancelled — Pro stays on until ${fmtDate(pro.periodEnd)}.`
                : native
                  ? `Renews on ${fmtDate(pro.periodEnd)}.`
                  : `Renews on ${fmtDate(pro.periodEnd)} at ${myPlanLabel}.`}
          </p>
          {pastDue && !native && (
            <p className="text-yellow-400 text-xs">
              Your last payment didn’t go through. Update your card to keep Pro.
            </p>
          )}
          {pro.source === 'apple' && (
            <p className="text-gray-400 text-xs">
              Billed by Apple. Manage or cancel it in your iPhone’s Settings → your name → Subscriptions.
            </p>
          )}
          {native && pro.source === 'apple' && (
            <a
              href="https://apps.apple.com/account/subscriptions"
              className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-surface-border text-sm text-gray-300 hover:text-white"
            >
              Manage subscription
            </a>
          )}
          {!native && pro.source !== 'apple' && ((!pro.comp && !pro.owner) || pro.hasBillingAccount) && <button
            onClick={() => void go('portal')}
            disabled={busy !== null}
            className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl border border-surface-border text-sm text-gray-300 hover:text-white hover:border-gray-500 transition-colors disabled:opacity-50"
          >
            {busy === 'portal' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
            Manage billing
          </button>}
        </>
      ) : native ? (
        <>
          <ul className="space-y-2">
            {FEATURES.map(f => (
              <li key={f} className="flex items-start gap-2 text-sm text-gray-300">
                <Check className="w-4 h-4 text-buy shrink-0 mt-0.5" /> {f}
              </li>
            ))}
          </ul>
          {iapPlans && iapPlans.length > 0 ? (
            <AppleOffer
              plans={iapPlans}
              selected={iapPlan}
              onSelect={setIapPlan}
              busy={iapBusy}
              onBuy={() => void appleBuy()}
              onRestore={() => void appleRestore()}
            />
          ) : needsPlans && iapPlans === null ? (
            <Loader2 className="w-5 h-5 text-blue-400 animate-spin mx-auto" />
          ) : (
            <p className="text-gray-400 text-sm">ApexFX Pro isn’t available to buy in this app.</p>
          )}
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
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Billing period">
            {(['monthly', 'yearly'] as const).map(id => (
              <button
                key={id}
                role="radio"
                aria-checked={plan === id}
                onClick={() => setPlan(id)}
                className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                  plan === id ? 'border-blue-500 bg-blue-500/10' : 'border-surface-border hover:border-gray-500'
                }`}
              >
                <span className="block text-white text-sm font-semibold">{pro.plans[id].label}</span>
                <span className="block text-[11px] text-gray-400 mt-0.5">
                  {id === 'yearly' ? `Save ${yearlySaving}%` : 'Cancel any time'}
                </span>
              </button>
            ))}
          </div>
          {!pro.hasBillingAccount && (
            <p className="text-gray-400 text-xs">{pro.trialDays}-day free trial, then billed {plan === 'yearly' ? 'yearly' : 'monthly'}. Cancel any time before it ends and you won’t be charged.</p>
          )}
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
      {!pro.owner && <p className="text-gray-500 text-[11px] leading-relaxed">
        Fair use: up to {pro.limits.daily.ai} Claude pair verdicts and {pro.limits.daily.vision} screenshot
        analyses a day ({pro.limits.monthly.ai} and {pro.limits.monthly.vision} a month).
      </p>}
      <p className="text-gray-500 text-[11px] leading-relaxed">{RISK_NOTICE}</p>
    </div>
  )
}

// The App Store offer. Apple requires the price, period, auto-renewal terms,
// and links to the Terms of Use and privacy policy beside the button, plus a
// way to restore purchases.
function AppleOffer({ plans, selected, onSelect, busy, onBuy, onRestore }: {
  plans: IapPlan[]
  selected: 'monthly' | 'yearly'
  onSelect: (id: 'monthly' | 'yearly') => void
  busy: 'buy' | 'restore' | null
  onBuy: () => void
  onRestore: () => void
}) {
  const plan = plans.find(p => p.id === selected) ?? plans[0]
  return (
    <>
      <div className={`grid gap-2 ${plans.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`} role="radiogroup" aria-label="Billing period">
        {plans.map(p => (
          <button
            key={p.id}
            role="radio"
            aria-checked={plan.id === p.id}
            onClick={() => onSelect(p.id)}
            className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
              plan.id === p.id ? 'border-blue-500 bg-blue-500/10' : 'border-surface-border hover:border-gray-500'
            }`}
          >
            <span className="block text-white text-sm font-semibold">{p.priceString}/{p.periodLabel}</span>
            <span className="block text-[11px] text-gray-400 mt-0.5">{p.freeTrial ?? 'Cancel any time'}</span>
          </button>
        ))}
      </div>
      <button
        onClick={onBuy}
        disabled={busy !== null}
        className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold transition-colors disabled:opacity-50"
      >
        {busy === 'buy' && <Loader2 className="w-4 h-4 animate-spin" />}
        {plan.freeTrial ? 'Start free trial' : 'Subscribe'}
      </button>
      <p className="text-gray-500 text-[11px] leading-relaxed">
        {plan.freeTrial ? `${plan.freeTrial}, then ` : ''}{plan.priceString} per {plan.periodLabel}, paid through
        your Apple ID. Renews automatically unless you cancel at least 24 hours before the end of the
        period; manage or cancel any time in Settings → your name → Subscriptions.{' '}
        <a href="https://www.apple.com/legal/internet-services/itunes/dev/stdeula/" className="underline">Terms of Use</a>
        {' · '}
        <a href="/privacy" className="underline">Privacy policy</a>
      </p>
      <button
        onClick={onRestore}
        disabled={busy !== null}
        className="w-full flex items-center justify-center gap-2 text-xs text-gray-400 hover:text-white disabled:opacity-50"
      >
        {busy === 'restore' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        Restore Purchases
      </button>
    </>
  )
}

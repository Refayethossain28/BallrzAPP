'use client'
import { useCallback, useEffect, useState } from 'react'
import { useAuth } from './useAuth'
import { authedFetch } from './apiFetch'

export type PlanId = 'monthly' | 'yearly'

export interface ProStatus {
  signedIn: boolean
  pro: boolean
  plan?: PlanId | null
  status?: string | null
  periodEnd?: number | null
  trialEnd?: number | null
  cancelAtPeriodEnd?: boolean
  hasBillingAccount?: boolean
  comp?: boolean
  owner?: boolean
  source?: 'stripe' | 'apple' | null
  plans: Record<PlanId, { label: string; pence: number }>
  trialDays: number
  limits: { daily: { ai: number; vision: number }; monthly: { ai: number; vision: number } }
  billingEnabled: boolean
  iapKey: string | null   // RevenueCat public iOS key; null = no Apple purchases
}

// The signed-in user's ApexFX Pro status, re-fetched when the user changes.
export function usePro(): { pro: ProStatus | null; refresh: (fresh?: boolean) => Promise<ProStatus | null> } {
  const { user, ready } = useAuth()
  const [pro, setPro] = useState<ProStatus | null>(null)

  const refresh = useCallback(async (fresh = false) => {
    try {
      const res = await authedFetch(`/api/billing/status${fresh ? '?fresh=1' : ''}`)
      if (!res.ok) return null
      const next = await res.json() as ProStatus
      setPro(next)
      return next
    } catch { return null /* keep the last known status */ }
  }, [])

  useEffect(() => {
    if (ready) void refresh()
  }, [ready, user, refresh])

  return { pro, refresh }
}

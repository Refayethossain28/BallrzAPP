'use client'
import Link from 'next/link'
import { Sparkles } from 'lucide-react'
import { useNativeApp } from '@/lib/native'

// Shown where a Pro feature was asked for but not unlocked.
export type LockReason = 'signin' | 'pro' | 'limit' | 'unavailable'

const COPY: Record<LockReason, { title: string; body: string; cta?: string }> = {
  signin: {
    title: 'Sign in for Claude’s AI verdicts',
    body: 'You’re seeing the free rule-based read. Sign in and start ApexFX Pro for Claude’s analysis, screenshot trade plans and TP/SL alerts.',
    cta: 'Sign in',
  },
  pro: {
    title: 'Claude’s AI analysis is part of ApexFX Pro',
    body: 'You’re seeing the free rule-based read. Pro adds Claude’s verdicts, screenshot trade plans and real-time TP/SL alerts.',
    cta: 'See ApexFX Pro',
  },
  limit: {
    title: 'Fair-use limit reached',
    body: 'You’ve used your Claude allowance for now — you’re seeing the free rule-based read. Daily limits reset at midnight UTC, monthly ones on the 1st.',
  },
  unavailable: {
    title: 'Couldn’t check your subscription',
    body: 'Something went wrong on our side. Please try again in a moment.',
  },
}

// The iPhone app sells nothing (App Store rule 3.1.1), so its copy never
// invites the user to subscribe.
const NATIVE_COPY: Partial<Record<LockReason, { title: string; body: string; cta?: string }>> = {
  signin: {
    title: 'Sign in for Claude’s AI verdicts',
    body: 'You’re seeing the free rule-based read. Sign in with an ApexFX Pro account for Claude’s analysis and screenshot trade plans.',
    cta: 'Sign in',
  },
  pro: {
    title: 'Claude’s AI analysis is part of ApexFX Pro',
    body: 'You’re seeing the free rule-based read. Claude’s verdicts and screenshot trade plans are available to ApexFX Pro accounts.',
  },
}

export default function ProUpsell({ reason, compact = false }: { reason: LockReason; compact?: boolean }) {
  const native = useNativeApp()
  const c = (native && NATIVE_COPY[reason]) || COPY[reason]
  return (
    <div className={`rounded-xl border border-blue-500/30 bg-blue-500/10 ${compact ? 'p-3' : 'p-4'} flex items-start gap-3`}>
      <Sparkles className="w-5 h-5 text-blue-300 shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0">
        <p className="text-white text-sm font-semibold">{c.title}</p>
        <p className="text-gray-400 text-xs mt-1">{c.body}</p>
        {c.cta && (
          <Link href="/account" className="inline-block mt-2.5 px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold transition-colors">
            {c.cta}
          </Link>
        )}
      </div>
    </div>
  )
}

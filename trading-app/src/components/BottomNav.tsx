'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BarChart3, BookOpen, Camera, CandlestickChart, Trophy, UserCircle2 } from 'lucide-react'
import { usePro } from '@/lib/usePro'

// The app's main navigation: a tab bar along the bottom, like an iPhone app,
// on every page except the marketing site and the privacy policy. The owner
// also gets a Trading tab (OANDA demo, autopilot, result videos). The owner
// flag is remembered on the device so the tab doesn't pop in on each launch.

const OWNER_KEY = 'apexfx-owner'
const HIDDEN = ['/welcome', '/privacy']

interface Tab { href: string; label: string; icon: typeof Camera; match: (p: string) => boolean; main?: boolean }

const TABS: Tab[] = [
  { href: '/', label: 'Markets', icon: BarChart3, match: p => p === '/' },
  { href: '/journal', label: 'Journal', icon: BookOpen, match: p => p.startsWith('/journal') },
  { href: '/screenshot', label: 'Analyse', icon: Camera, match: p => p.startsWith('/screenshot'), main: true },
  { href: '/results', label: 'Results', icon: Trophy, match: p => p.startsWith('/results') },
  { href: '/account', label: 'Account', icon: UserCircle2, match: p => p.startsWith('/account') },
]
const TRADING: Tab = { href: '/trading', label: 'Trading', icon: CandlestickChart, match: p => p.startsWith('/trading') }

export default function BottomNav() {
  const pathname = usePathname() ?? '/'
  const { pro } = usePro()
  const [owner, setOwner] = useState(false)
  const hidden = HIDDEN.some(h => pathname.startsWith(h))

  useEffect(() => { setOwner(localStorage.getItem(OWNER_KEY) === '1') }, [])
  useEffect(() => {
    if (!pro) return
    setOwner(Boolean(pro.owner))
    if (pro.owner) localStorage.setItem(OWNER_KEY, '1'); else localStorage.removeItem(OWNER_KEY)
  }, [pro])

  // Room at the bottom of the page so the bar never covers content.
  useEffect(() => {
    document.body.classList.toggle('has-tabs', !hidden)
    return () => document.body.classList.remove('has-tabs')
  }, [hidden])

  if (hidden) return null
  const tabs = owner ? [...TABS.slice(0, 4), TRADING, TABS[4]] : TABS

  return (
    <nav aria-label="Main"
      className="fixed bottom-0 inset-x-0 z-50 border-t border-surface-border bg-surface-card/95 backdrop-blur"
      style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}>
      <ul className="max-w-lg mx-auto flex items-stretch justify-around">
        {tabs.map(t => {
          const active = t.match(pathname)
          const Icon = t.icon
          return (
            <li key={t.href} className="flex-1">
              <Link href={t.href} aria-current={active ? 'page' : undefined}
                className={`flex flex-col items-center justify-center gap-0.5 h-14 text-[10px] font-semibold transition-colors ${active ? 'text-blue-400' : 'text-gray-500 hover:text-gray-300'}`}>
                {t.main ? (
                  <span className={`flex items-center justify-center w-9 h-9 -mt-1 rounded-full ${active ? 'bg-blue-500' : 'bg-blue-600'} text-white`}>
                    <Icon className="w-5 h-5" />
                  </span>
                ) : <Icon className="w-5 h-5" />}
                <span>{t.label}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

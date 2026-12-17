import type { Metadata } from 'next'
import Link from 'next/link'
import { headers } from 'next/headers'
import {
  Camera, Layers, Target, PauseCircle, Calculator, NotebookPen, BellRing, BarChart3, Check, ChevronDown,
  ScanLine, Scale, Brain, Gauge,
} from 'lucide-react'
import { getPublicResults, type PublicResults } from '@/server/signals'
import { PLANS, PRO_TRIAL_DAYS } from '@/server/billing'
import { POPULAR_PAIRS } from '@/lib/types'

// The public website: what ApexFX is, how it works, what it costs.
// Linked from TikTok ("link in bio"); the app itself stays at /.

export const metadata: Metadata = {
  title: 'ApexFX — AI trade plans from any forex chart',
  description:
    'Screenshot a forex or gold chart and get an AI trade plan: entry, stop loss, take profit and the reasoning. Every AI plan is published, wins and losses, and the AI learns from every result.',
  openGraph: {
    title: 'ApexFX — AI trade plans from any forex chart',
    description: 'Screenshot a chart. Get the entry, stop, target and the reasoning. Every AI call published, losses included.',
    images: [{ url: '/icons/icon-512.png', width: 512, height: 512 }],
    type: 'website',
  },
}
export const dynamic = 'force-dynamic'

// Same marker as NATIVE_UA_MARKER in lib/native.ts (a client module, so its
// exports can't be read as plain values here).
const NATIVE_UA_MARKER = 'ApexFXiOS'
const SMALL_SAMPLE = 30
const GOLD = 'text-[#e6c27a]'

const FEATURES = [
  { icon: Camera, title: 'Screenshot analyser', body: 'Upload a chart from any platform. The AI reads the trend, the key levels and the structure, then writes a plan.' },
  { icon: Layers, title: 'Up to 3 timeframes', body: 'Add the 4H, 1H and 15M together. You get one plan that checks they agree.' },
  { icon: Target, title: 'Entry, stop and target', body: 'Every plan has an entry, stop loss and take profit, with the risk to reward worked out.' },
  { icon: PauseCircle, title: 'It says “no trade”', body: 'When the chart is choppy the AI tells you to wait, and what it would wait for.' },
  { icon: Calculator, title: 'Position size', body: 'Enter your balance and risk %. ApexFX turns the plan’s stop into a size per pip.' },
  { icon: NotebookPen, title: 'Self-scoring journal', body: 'Log a trade and ApexFX checks it against real price data, marking TP or SL for you.' },
  { icon: BellRing, title: 'TP and SL alerts', body: 'Get a notification when one of your open trades hits its target or its stop.' },
  { icon: BarChart3, title: 'Live market dashboard', body: `Prices, indicators, news and an AI read on ${POPULAR_PAIRS.length} pairs, including gold.` },
]

const LOOP = [
  { icon: ScanLine, title: 'It makes a plan', body: 'Every screenshot gets a plan: direction, entry, stop, target, confidence and the reasons.' },
  { icon: Scale, title: 'Price decides', body: 'Each plan is checked against real prices until it hits its target or its stop.' },
  { icon: Brain, title: 'It studies the record', body: 'Before each new chart it sees what has worked and what hasn’t: by pair, direction, timeframe and its own reasoning.' },
  { icon: Gauge, title: 'It recalibrates', body: 'Less confident where it has been overconfident, stricter on setups that keep losing, better-placed stops and targets.' },
]

const FAQ = [
  ['Is this financial advice?', 'No. ApexFX gives AI-generated analysis for education. You decide whether to trade, and you are responsible for your own risk.'],
  ['Which markets does it cover?', `The live dashboard covers ${POPULAR_PAIRS.length} pairs, including EUR/USD, GBP/USD, USD/JPY and gold (XAU/USD). The screenshot analyser works on a chart of any forex pair or gold.`],
  ['Which AI does it use?', 'ApexFX Pro uses Claude, by Anthropic, to read charts and write the plans. Free users see a rule-based read from the indicators.'],
  ['Does the AI learn?', 'Yes, from its own results. Every plan is scored against real prices, and before each new analysis the AI is shown how its past plans turned out: which pairs and setups have worked, whether its confidence matched reality, and the reasoning behind recent wins and losses. It uses that to calibrate its confidence and be stricter on setups that keep losing. It starts once there are enough scored plans to be meaningful. It can’t guarantee better results: markets change.'],
  ['How do you know if the AI is any good?', 'Every screenshot plan the AI makes is logged and scored automatically against real price history, then published on the results page. Nothing is picked out or deleted.'],
  ['Can I cancel?', 'Yes, any time, from your Account page. You keep Pro until the end of the period you have paid for.'],
  ['Is there a limit?', 'Pro has generous fair-use limits (for example 10 screenshot analyses a day) so the service stays fast for everyone.'],
  ['Is there an iPhone app?', 'You can add ApexFX to your home screen from Safari today; it opens full-screen like an app.'],
] as const

function pct(n: number | null) { return n === null ? '—' : `${Math.round(n * 100)}%` }
function fmtR(r: number | null) { return r === null ? '—' : `${r >= 0 ? '+' : ''}${r.toFixed(2)}R` }

function PlanCard() {
  // A static, clearly-labelled example of what a plan looks like.
  const row = 'rounded-xl bg-[#0f1117] px-4 py-3'
  return (
    <div className="card p-5 shadow-2xl shadow-black/50 w-full max-w-sm">
      <div className="flex items-center gap-3">
        <span className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1 text-sm font-extrabold text-red-400">SELL</span>
        <b className="text-white text-lg">XAU/USD</b>
        <span className="text-gray-500 text-sm">4H</span>
        <span className="ml-auto rounded-full border border-surface-border px-2.5 py-0.5 text-[11px] text-gray-500">Example</span>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <div className={row}><p className="text-[11px] text-gray-500">Entry</p><b className="text-white">2,331.40</b></div>
        <div className={row}><p className="text-[11px] text-gray-500">Take profit</p><b className="text-green-400">2,309.80</b></div>
        <div className={row}><p className="text-[11px] text-gray-500">Stop loss</p><b className="text-red-400">2,342.20</b></div>
        <div className={row}><p className="text-[11px] text-gray-500">Risk : reward</p><b className="text-white">1 : 2.0</b></div>
      </div>
      <div className="mt-4 space-y-2 text-sm text-gray-300">
        <p className="text-[11px] uppercase tracking-wider text-gray-500">Why</p>
        <p><span className={GOLD}>1</span>&nbsp; Three lower highs on the 4H</p>
        <p><span className={GOLD}>2</span>&nbsp; Sellers defending 2,340</p>
        <p><span className={GOLD}>3</span>&nbsp; Stop above the last high, target 2× the risk</p>
      </div>
    </div>
  )
}

function ResultsBlock({ data }: { data: PublicResults | null }) {
  const settled = data ? data.wins + data.losses : 0
  if (data && settled >= SMALL_SAMPLE) {
    const tile = 'card p-5 text-center'
    return (
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className={tile}><p className="text-3xl font-bold text-white">{pct(data.winRate)}</p><p className="text-xs text-gray-500 mt-1">Win rate</p></div>
        <div className={tile}><p className="text-3xl font-bold text-white">{fmtR(data.avgR)}</p><p className="text-xs text-gray-500 mt-1">Average result per plan</p></div>
        <div className={tile}><p className="text-3xl font-bold text-white">{settled}</p><p className="text-xs text-gray-500 mt-1">Plans settled (TP or SL)</p></div>
      </div>
    )
  }
  return (
    <div className="card p-6 text-center text-gray-300 text-sm max-w-xl mx-auto">
      The track record is still building. Every plan is published from day one, so you can watch it grow, wins and losses.
    </div>
  )
}

export default async function WelcomePage() {
  // The iPhone app may not show prices or purchase prompts (App Store 3.1.1).
  const native = ((await headers()).get('user-agent') ?? '').includes(NATIVE_UA_MARKER)

  let data: PublicResults | null = null
  try { data = await getPublicResults() } catch (err) { console.error('Welcome results failed:', (err as Error).message) }

  const monthly = PLANS.monthly.pence / 100
  const yearly = PLANS.yearly.pence / 100
  const saving = Math.round((1 - yearly / (monthly * 12)) * 100)
  const primaryCta = native
    ? { href: '/screenshot', label: 'Analyse a chart' }
    : { href: '/account', label: `Start your ${PRO_TRIAL_DAYS}-day free trial` }

  return (
    <div className="min-h-screen bg-[#07090f] text-gray-200">
      {/* Nav */}
      <header className="sticky top-0 z-40 border-b border-white/5 bg-[#07090f]/80 backdrop-blur">
        <div className="max-w-6xl mx-auto px-5 py-3 flex items-center gap-6">
          <Link href="/welcome" className="flex items-center gap-2.5">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icons/icon-192.png" alt="" width={32} height={32} className="rounded-lg" />
            <span className={`font-extrabold tracking-[0.2em] ${GOLD}`}>APEXFX</span>
          </Link>
          <nav className="hidden md:flex items-center gap-6 text-sm text-gray-400">
            <a href="#how" className="hover:text-white">How it works</a>
            <a href="#features" className="hover:text-white">Features</a>
            <a href="#results" className="hover:text-white">Results</a>
            {!native && <a href="#pricing" className="hover:text-white">Pricing</a>}
            <a href="#faq" className="hover:text-white">FAQ</a>
          </nav>
          <Link href="/" className="ml-auto rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-sm font-bold text-white transition-colors">
            Open the app
          </Link>
        </div>
      </header>

      <main>
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_30%_0%,#151a2b_0%,transparent_60%)]" />
          <div className="relative max-w-6xl mx-auto px-5 pt-16 pb-20 grid md:grid-cols-[1.1fr_0.9fr] gap-12 items-center">
            <div>
              <p className={`text-xs font-bold uppercase tracking-[0.25em] ${GOLD}`}>AI trade plans for forex and gold</p>
              <h1 className="mt-4 text-4xl sm:text-6xl font-extrabold leading-[1.05] tracking-tight text-white">
                Screenshot any chart.<br />Get the plan <span className={GOLD}>and the reasoning.</span>
              </h1>
              <p className="mt-6 text-lg text-gray-400 max-w-xl">
                ApexFX reads your chart and gives you an entry, a stop loss and a take profit, with the reasons behind them.
                When there is no good trade, it says so. And it learns from how every past plan turned out.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href={primaryCta.href} className="rounded-xl bg-blue-600 hover:bg-blue-500 px-6 py-3.5 font-bold text-white transition-colors">
                  {primaryCta.label}
                </Link>
                <Link href="/results" className="rounded-xl border border-surface-border hover:border-gray-500 px-6 py-3.5 font-bold text-white transition-colors">
                  See the AI’s results
                </Link>
              </div>
              {!native && <p className="mt-4 text-sm text-gray-500">Free to use. Pro from £{monthly.toFixed(2)} a month. Cancel any time.</p>}
            </div>
            <div className="flex justify-center">
              <div className="relative w-[280px] rounded-[2.5rem] border-4 border-[#2a3044] bg-black p-1.5 shadow-2xl shadow-black/60">
                <video
                  className="block w-full rounded-[2rem]"
                  src="/welcome/promo.mp4" poster="/welcome/promo-poster.jpg"
                  autoPlay muted loop playsInline preload="metadata"
                  aria-label="ApexFX promo video"
                />
              </div>
            </div>
          </div>
        </section>

        {/* How it works */}
        <section id="how" className="max-w-6xl mx-auto px-5 py-20 scroll-mt-16">
          <h2 className="text-3xl sm:text-4xl font-extrabold text-white text-center">How it works</h2>
          <div className="mt-12 grid md:grid-cols-[1fr_1fr] gap-12 items-center">
            <ol className="space-y-8">
              {[
                ['Screenshot your chart', 'From MetaTrader, TradingView or your broker’s app. Add up to three timeframes.'],
                ['Upload it to ApexFX', 'The AI reads the trend, the swing highs and lows and the levels price keeps reacting to.'],
                ['Read the plan, then decide', 'Entry, stop, target, risk to reward and the reasons. Or “no trade”, and what to wait for.'],
              ].map(([t, b], i) => (
                <li key={t} className="flex gap-5">
                  <span className="shrink-0 w-11 h-11 rounded-full bg-blue-600 flex items-center justify-center font-extrabold text-white">{i + 1}</span>
                  <div><h3 className="text-xl font-bold text-white">{t}</h3><p className="mt-1 text-gray-400">{b}</p></div>
                </li>
              ))}
            </ol>
            <div className="flex justify-center"><PlanCard /></div>
          </div>
        </section>

        {/* Features */}
        <section id="features" className="border-y border-white/5 bg-[#0b0e16] scroll-mt-16">
          <div className="max-w-6xl mx-auto px-5 py-20">
            <h2 className="text-3xl sm:text-4xl font-extrabold text-white text-center">Everything in one place</h2>
            <p className="mt-3 text-center text-gray-400">From reading the chart to sizing the trade and keeping score.</p>
            <div className="mt-12 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {FEATURES.map(({ icon: Icon, title, body }) => (
                <div key={title} className="card p-5">
                  <Icon className={`w-6 h-6 ${GOLD}`} />
                  <h3 className="mt-4 font-bold text-white">{title}</h3>
                  <p className="mt-1.5 text-sm text-gray-400 leading-relaxed">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Results */}
        <section id="results" className="max-w-6xl mx-auto px-5 py-20 scroll-mt-16">
          <h2 className="text-3xl sm:text-4xl font-extrabold text-white text-center">
            Most signal sellers hide their losses. <span className={GOLD}>We publish ours, and learn from them.</span>
          </h2>
          <p className="mt-4 text-center text-gray-400 max-w-2xl mx-auto">
            Every screenshot plan the AI makes is logged, scored automatically against real price history and shown on a public page.
            Check the record before you pay.
          </p>
          <div className="mt-10"><ResultsBlock data={data} /></div>
          <p className="mt-6 text-center">
            <Link href="/results" className="text-blue-400 hover:text-blue-300 font-semibold">See every result →</Link>
          </p>

          {/* The learning loop */}
          <div className="mt-20">
            <h3 className="text-2xl sm:text-3xl font-extrabold text-white text-center">An AI that learns from every result</h3>
            <p className="mt-3 text-center text-gray-400 max-w-2xl mx-auto">
              The AI keeps a scored record of its own calls and reads it before every new chart, like a trader rereading their journal.
            </p>
            <ol className="mt-10 grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
              {LOOP.map(({ icon: Icon, title, body }, i) => (
                <li key={title} className="card p-5 relative">
                  <span className="absolute top-4 right-5 text-xs font-bold text-gray-600">{i + 1}/{LOOP.length}</span>
                  <Icon className={`w-6 h-6 ${GOLD}`} />
                  <h4 className="mt-4 font-bold text-white">{title}</h4>
                  <p className="mt-1.5 text-sm text-gray-400 leading-relaxed">{body}</p>
                </li>
              ))}
            </ol>
            <p className="mt-6 text-center text-xs text-gray-500 max-w-2xl mx-auto">
              Learning starts once enough plans have been scored to mean something, and small samples are ignored.
              Learning from the past can’t guarantee future results.
            </p>
          </div>
        </section>

        {/* Pricing (not shown inside the iPhone app) */}
        {!native && (
          <section id="pricing" className="border-y border-white/5 bg-[#0b0e16] scroll-mt-16">
            <div className="max-w-5xl mx-auto px-5 py-20">
              <h2 className="text-3xl sm:text-4xl font-extrabold text-white text-center">Simple pricing</h2>
              <p className="mt-3 text-center text-gray-400">Start free. Upgrade when you want the AI.</p>
              <div className="mt-12 grid md:grid-cols-2 gap-5">
                <div className="card p-7 flex flex-col">
                  <h3 className="text-lg font-bold text-white">Free</h3>
                  <p className="mt-2"><span className="text-4xl font-extrabold text-white">£0</span></p>
                  <ul className="mt-6 space-y-3 text-sm text-gray-300 flex-1">
                    {['Live prices, charts and indicators', 'Rule-based buy/sell read', 'Market news', 'Self-scoring trade journal'].map(f => (
                      <li key={f} className="flex gap-2.5"><Check className="w-4 h-4 text-green-400 shrink-0 mt-0.5" />{f}</li>
                    ))}
                  </ul>
                  <Link href="/" className="mt-8 block text-center rounded-xl border border-surface-border hover:border-gray-500 py-3 font-bold text-white transition-colors">
                    Open the app
                  </Link>
                </div>
                <div className="card p-7 flex flex-col border-[#e6c27a]/50 relative">
                  <span className="absolute -top-3 left-7 rounded-full bg-[#e6c27a] px-3 py-0.5 text-xs font-extrabold text-black">
                    {PRO_TRIAL_DAYS}-day free trial
                  </span>
                  <h3 className={`text-lg font-bold ${GOLD}`}>ApexFX Pro</h3>
                  <p className="mt-2">
                    <span className="text-4xl font-extrabold text-white">£{monthly.toFixed(2)}</span>
                    <span className="text-gray-400"> / month</span>
                  </p>
                  <p className="text-sm text-gray-500">or £{yearly.toFixed(2)} a year (save {saving}%)</p>
                  <ul className="mt-6 space-y-3 text-sm text-gray-300 flex-1">
                    {['Everything in Free', 'Claude’s AI analysis on every pair', 'Screenshot trade plans, up to 3 timeframes', 'Entry, stop, target and the reasoning', 'An AI that learns from its scored results', 'Position size calculator', 'Real-time TP and SL alerts', 'Cancel any time'].map(f => (
                      <li key={f} className="flex gap-2.5"><Check className={`w-4 h-4 shrink-0 mt-0.5 ${GOLD}`} />{f}</li>
                    ))}
                  </ul>
                  <Link href="/account" className="mt-8 block text-center rounded-xl bg-blue-600 hover:bg-blue-500 py-3 font-bold text-white transition-colors">
                    Start free trial
                  </Link>
                  <p className="mt-3 text-center text-xs text-gray-500">Free trial for new subscribers. Fair-use limits apply.</p>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* FAQ */}
        <section id="faq" className="max-w-3xl mx-auto px-5 py-20 scroll-mt-16">
          <h2 className="text-3xl sm:text-4xl font-extrabold text-white text-center">Questions</h2>
          <div className="mt-10 space-y-3">
            {FAQ.filter(([q]) => !(native && q === 'Can I cancel?')).map(([q, a]) => (
              <details key={q} className="card group px-5 py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-semibold text-white">
                  {q}<ChevronDown className="w-5 h-5 text-gray-500 transition-transform group-open:rotate-180" />
                </summary>
                <p className="mt-3 text-sm text-gray-400 leading-relaxed">{a}</p>
              </details>
            ))}
          </div>
        </section>

        {/* Closing CTA */}
        <section className="max-w-6xl mx-auto px-5 pb-20">
          <div className="card p-10 text-center bg-[radial-gradient(ellipse_at_50%_0%,#1b2135_0%,#1a1d2e_70%)]">
            <h2 className="text-3xl sm:text-4xl font-extrabold text-white">Your next chart, <span className={GOLD}>read for you.</span></h2>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <Link href={primaryCta.href} className="rounded-xl bg-blue-600 hover:bg-blue-500 px-6 py-3.5 font-bold text-white transition-colors">{primaryCta.label}</Link>
              <Link href="/" className="rounded-xl border border-surface-border hover:border-gray-500 px-6 py-3.5 font-bold text-white transition-colors">Open the app</Link>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/5">
        <div className="max-w-6xl mx-auto px-5 py-10 space-y-6 text-sm">
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-gray-400">
            <Link href="/" className="hover:text-white">App</Link>
            <Link href="/screenshot" className="hover:text-white">Screenshot analyser</Link>
            <Link href="/journal" className="hover:text-white">Journal</Link>
            <Link href="/results" className="hover:text-white">AI results</Link>
            <Link href="/account" className="hover:text-white">Account</Link>
            <Link href="/privacy" className="hover:text-white">Privacy policy</Link>
          </div>
          <p className="text-xs text-gray-500 leading-relaxed max-w-4xl">
            ApexFX provides AI-generated analysis for education only. It is not financial advice and not a recommendation to buy or sell.
            CFDs and forex are complex instruments and come with a high risk of losing money rapidly due to leverage. Only trade with money
            you can afford to lose. Past results do not guarantee future results.
          </p>
          <p className="text-xs text-gray-600">© {new Date().getFullYear()} ApexFX</p>
        </div>
      </footer>
    </div>
  )
}

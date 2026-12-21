import type { Metadata } from 'next'
import Link from 'next/link'
import { getPublicResults, type PublicResults } from '@/server/signals'
import { MAX_TRADE_AGE_DAYS } from '@/lib/scoring'

export const metadata: Metadata = {
  title: 'Results — ApexFX',
  description: 'Every ApexFX AI trade plan, scored automatically against real price history.',
}
// Live numbers (cached on the server for 15 minutes).
export const dynamic = 'force-dynamic'

const SMALL_SAMPLE = 30

function pct(n: number | null): string {
  return n === null ? '—' : `${Math.round(n * 100)}%`
}
function fmtR(r: number | null): string {
  if (r === null) return '—'
  return `${r >= 0 ? '+' : ''}${r.toFixed(2)}R`
}
function fmtDate(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

export default async function ResultsPage() {
  let data: PublicResults | null = null
  try {
    data = await getPublicResults()
  } catch (err) {
    console.error('Results page failed:', (err as Error).message)
  }

  const settled = data ? data.wins + data.losses : 0
  const tile = 'card p-4 text-center'

  return (
    <div className="min-h-screen bg-surface-DEFAULT">
      <header className="border-b border-surface-border bg-surface-card/50 backdrop-blur sticky top-0 z-40">
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-3">
            <img src="/icons/icon-192.png" alt="" width={32} height={32} className="w-8 h-8 rounded-lg" />
            <div>
              <h1 className="text-white font-bold text-base leading-none">ApexFX</h1>
              <p className="text-gray-400 text-xs">Results</p>
            </div>
          </Link>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-4 py-8 space-y-6">
        <div className="text-center space-y-2">
          <h2 className="text-white text-2xl font-bold">The AI’s track record</h2>
          <p className="text-gray-400 text-sm max-w-xl mx-auto">
            Every screenshot trade plan the AI has made{data?.since ? ` since ${fmtDate(data.since)}` : ''}, scored
            automatically against real price history. Nothing is picked out or edited.
          </p>
        </div>

        {!data ? (
          <div className="card p-6 text-center text-gray-400 text-sm">Results are unavailable right now. Please try again shortly.</div>
        ) : data.plans === 0 ? (
          <div className="card p-6 text-center text-gray-400 text-sm">
            Tracking has started. Results appear here as the AI’s trade plans hit their target or stop loss.
          </div>
        ) : (
          <>
            {settled < SMALL_SAMPLE && (
              <p className="text-center text-yellow-400 text-xs">
                Early days: only {settled} settled plan{settled === 1 ? '' : 's'} so far, too few to judge the AI on.
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className={tile}>
                <p className="text-gray-500 text-xs">Win rate</p>
                <p className="text-white text-2xl font-bold mt-1">{pct(data.winRate)}</p>
                <p className="text-gray-500 text-[11px] mt-1">{data.wins} wins · {data.losses} losses</p>
              </div>
              <div className={tile}>
                <p className="text-gray-500 text-xs">Average result</p>
                <p className={`text-2xl font-bold mt-1 ${data.avgR !== null && data.avgR < 0 ? 'text-sell' : 'text-white'}`}>{fmtR(data.avgR)}</p>
                <p className="text-gray-500 text-[11px] mt-1">per settled plan, in units of risk</p>
              </div>
              <div className={tile}>
                <p className="text-gray-500 text-xs">Last 30 days</p>
                <p className="text-white text-2xl font-bold mt-1">
                  {pct(data.last30.wins + data.last30.losses ? data.last30.wins / (data.last30.wins + data.last30.losses) : null)}
                </p>
                <p className="text-gray-500 text-[11px] mt-1">{data.last30.wins} wins · {data.last30.losses} losses</p>
              </div>
              <div className={tile}>
                <p className="text-gray-500 text-xs">Trade plans</p>
                <p className="text-white text-2xl font-bold mt-1">{data.plans}</p>
                <p className="text-gray-500 text-[11px] mt-1">{data.open} still open · {data.expired} expired</p>
              </div>
            </div>

            {data.bySource.autopilot.plans > 0 && (
              <div className="card p-5">
                <h3 className="text-white font-semibold text-sm mb-1">Where the plans came from</h3>
                <p className="text-gray-500 text-xs mb-3">
                  Autopilot plans are charts the AI picked up and analysed on its own, every few hours, to build this record faster.
                  They use the same analysis as screenshots and are scored the same way.
                </p>
                <div className="space-y-2">
                  {([['From screenshots', data.bySource.screenshots], ['Autopilot', data.bySource.autopilot]] as const).map(([label, st]) => (
                    <div key={label} className="flex items-center justify-between text-sm">
                      <span className="text-gray-300">{label}</span>
                      <span className="text-gray-400 text-xs">
                        {pct(st.winRate)} · {st.wins}W {st.losses}L · avg {fmtR(st.avgR)} · {st.plans} plans
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.byPair.length > 0 && (
              <div className="card p-5">
                <h3 className="text-white font-semibold text-sm mb-3">By instrument</h3>
                <div className="space-y-2">
                  {data.byPair.map(p => (
                    <div key={p.instrument} className="flex items-center justify-between text-sm">
                      <span className="text-gray-300">{p.instrument}</span>
                      <span className="text-gray-400 text-xs">
                        {pct(p.wins / (p.wins + p.losses))} · {p.wins}W {p.losses}L
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {data.recent.length > 0 && (
              <div className="card p-5">
                <h3 className="text-white font-semibold text-sm mb-3">Latest settled plans</h3>
                <div className="divide-y divide-surface-border">
                  {data.recent.map((t, i) => (
                    <div key={i} className="flex items-center justify-between py-2 text-sm">
                      <span className="text-gray-300">
                        <span className={t.verdict === 'BUY' ? 'text-buy' : 'text-sell'}>{t.verdict}</span> {t.instrument}
                        {t.timeframe && <span className="text-gray-500"> · {t.timeframe}</span>}
                        {t.auto && <span className="ml-2 text-[10px] uppercase tracking-wide text-gray-500">autopilot</span>}
                      </span>
                      <span className="text-gray-500 text-xs">{fmtDate(t.date)}</span>
                      <span className={`text-xs font-semibold ${t.outcome === 'tp1' ? 'text-buy' : 'text-sell'}`}>
                        {t.outcome === 'tp1' ? `Target hit ${t.r !== null ? `(+${t.r.toFixed(1)}R)` : ''}` : 'Stopped out (−1R)'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}

        {data?.correction && (
          <div className="card p-5 space-y-2 text-xs text-gray-400 leading-relaxed border-gold-500/30">
            <h3 className="text-white font-semibold text-sm">Correction, 21 Dec 2026</h3>
            <p>
              Gold and silver plans were being scored against futures prices, which trade a few dollars above the
              spot price the charts show. That could mark a SELL as stopped out (or a BUY as a win) when spot never
              got there. We now use spot prices, and re-checked {data.correction.rechecked} earlier gold/silver
              plan{data.correction.rechecked === 1 ? '' : 's'} with them: {data.correction.changed} result
              {data.correction.changed === 1 ? ' changed' : 's changed'}. Nothing else was touched.
            </p>
          </div>
        )}

        <div className="card p-5 space-y-2 text-xs text-gray-400 leading-relaxed">
          <h3 className="text-white font-semibold text-sm">How this is scored</h3>
          <p>
            Each plan is recorded by our server the moment the AI makes it, before anyone knows how it turns out.
            We then check hourly prices from that moment: if the first take-profit level is reached first, it’s a
            win; if the stop loss is reached first, it’s a loss. If both are touched within the same hour, the plan
            stays open, since we can’t tell which came first. A plan still open after {MAX_TRADE_AGE_DAYS} days counts as expired,
            not as a win or loss. NEUTRAL calls (no trade) aren’t counted. Plans marked “autopilot” come from charts the app analyses on
            its own on a fixed schedule, not from screenshots; they are recorded and scored in exactly the same way.
          </p>
          <p>
            “R” is the plan’s risk: a win earns the distance to the first target divided by the distance to the
            stop loss, and a loss costs 1R. Results ignore spreads, fees and slippage, and assume entry at the
            price shown in the screenshot. Gold and silver are checked against spot prices from OANDA.
          </p>
          <p className="text-gray-500">
            Past results don’t guarantee future results. This is AI-generated analysis for education, not
            financial advice. CFDs are complex instruments and come with a high risk of losing money rapidly due
            to leverage.
          </p>
          {data && <p className="text-gray-600">Updated {new Date(data.updatedAt).toLocaleString('en-GB')}.</p>}
        </div>
      </main>
    </div>
  )
}

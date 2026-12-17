import { NextRequest, NextResponse } from 'next/server'
import { aiCacheInput, heuristicInsight, runAIModel, type AIModelInput } from '@/lib/aiModel'
import { chargeQuota, requirePro } from '@/server/gate'
import { cacheKey, getCached, putCached } from '@/server/aiCache'
import { getLessons } from '@/server/signals'
import { lessonsBrief } from '@/lib/lessons'

// Runs the AI model server-side so ANTHROPIC_API_KEY stays off the client.
// Claude runs only for signed-in ApexFX Pro members; everyone else gets the
// free rule-based insight, flagged with `locked` so the app can offer Pro.
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as Partial<AIModelInput>

    if (!body.pair || !body.indicators || !body.signal) {
      return NextResponse.json(
        { error: 'Missing required fields: pair, indicators, signal' },
        { status: 400 },
      )
    }

    const input: AIModelInput = {
      pair: body.pair,
      currentPrice: body.currentPrice ?? 0,
      priceChangePct24h: body.priceChangePct24h ?? 0,
      indicators: body.indicators,
      signal: body.signal,
      news: (body.news ?? []).slice(0, 15),
    }

    const gate = await requirePro(request)
    if ('denied' in gate) {
      return NextResponse.json({ ...heuristicInsight(input), locked: gate.code })
    }

    // Learn from how past plans on this pair played out (part of the brief,
    // so the shared cache refreshes when the track record changes).
    input.trackRecord = lessonsBrief(await getLessons(), input.pair)

    // Same market, same question: reuse the shared answer (free, no quota).
    let key: string | null = null
    try {
      const { model, brief } = aiCacheInput(input)
      key = cacheKey(model, brief)
    } catch {
      return NextResponse.json({ error: 'Malformed indicators' }, { status: 400 })
    }
    const cached = await getCached(key)
    if (cached) return NextResponse.json(cached)

    const overQuota = await chargeQuota(gate, 'ai')
    if (overQuota) {
      return NextResponse.json({ ...heuristicInsight(input), locked: overQuota.code })
    }

    const insight = await runAIModel(input)
    // Only real Claude answers are shared — never a fallback after an error.
    if (insight.source === 'ai') await putCached(key, insight)
    return NextResponse.json(insight)
  } catch (err) {
    console.error('AI route error:', err)
    return NextResponse.json({ error: 'Failed to generate AI insight' }, { status: 500 })
  }
}

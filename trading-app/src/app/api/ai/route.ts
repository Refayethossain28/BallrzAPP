import { NextRequest, NextResponse } from 'next/server'
import { heuristicInsight, runAIModel, type AIModelInput } from '@/lib/aiModel'
import { requirePro } from '@/server/gate'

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

    const gate = await requirePro(request, 'ai')
    if ('denied' in gate) {
      return NextResponse.json({ ...heuristicInsight(input), locked: gate.code })
    }

    return NextResponse.json(await runAIModel(input))
  } catch (err) {
    console.error('AI route error:', err)
    return NextResponse.json({ error: 'Failed to generate AI insight' }, { status: 500 })
  }
}

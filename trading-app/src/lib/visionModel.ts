import Anthropic from '@anthropic-ai/sdk'
import { isOutOfCredits, OUT_OF_CREDITS_MESSAGE } from './anthropicErrors'
import type { ScreenshotAnalysis, SignalType } from './types'
import { LESSONS_GUIDE } from './lessons'

// Reads a trading-platform screenshot (Plus500, MT4, TradingView, ...) with
// Claude vision and produces a trade plan: BUY/SELL verdict, entry, take
// profit, and stop loss. Runs server-side only — the API key never reaches
// the browser. Unlike the pair analyzer there is no heuristic fallback:
// without a vision model there is nothing to read the image with.

// Claude Fable 5, with Opus 4.8 as a server-side fallback: if Fable 5's
// safety classifiers decline a request, the API re-runs it on Opus in the
// same call. The response's `model` field reports which one answered.
const MODEL = 'claude-fable-5'
const FALLBACK_MODEL = 'claude-opus-4-8'

// App Hosting cuts a request off at about 60 seconds, and the browser then
// gets an HTML error page instead of JSON. The whole analysis therefore has
// its own budget, a little under that, so we can always answer in JSON.
// Override with APEXFX_VISION_BUDGET_MS if the platform limit changes.
const TOTAL_BUDGET_MS = Number(process.env.APEXFX_VISION_BUDGET_MS) || 55_000
// If the search attempt runs out of time, a chart-only retry needs at least
// this much of the budget left to be worth starting.
const MIN_RETRY_MS = 15_000
// Several screenshots take longer to read, so with them the search attempt
// stops early enough to leave room for a chart-only retry.
const MULTI_RETRY_RESERVE_MS = 22_000

const TIMEOUT_SINGLE = 'The analysis took too long. Please try again.'
const TIMEOUT_MULTI = 'This took too long. Try fewer screenshots, or try again.'

class DeadlineError extends Error {
  constructor() {
    super('Vision analysis ran out of time')
    this.name = 'DeadlineError'
  }
}

function isTimeout(err: unknown): boolean {
  return err instanceof DeadlineError || err instanceof Anthropic.APIConnectionTimeoutError
}

export type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp'

// Structured-output schema. Numeric min/max constraints aren't supported by
// structured outputs, so confidence is clamped in code. Prices are strings so
// the model can carry the instrument's native precision (162.224, 1.08453, ...).
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    isChart: {
      type: 'boolean',
      description: 'Whether the image actually shows a tradeable price chart or trading platform screen',
    },
    instrument: { type: 'string', description: 'e.g. "USD/JPY", "XAU/USD", "Unknown"' },
    timeframe: { type: 'string', description: 'Chart timeframe if visible, e.g. "30m", else "unknown"' },
    currentPrice: { type: 'string', description: 'Current/last price read from the screenshot' },
    verdict: { type: 'string', enum: ['BUY', 'SELL', 'NEUTRAL'] },
    confidence: { type: 'integer', description: 'Conviction from 0 to 100' },
    entry: { type: 'string', description: 'Suggested entry price' },
    takeProfit1: { type: 'string', description: 'First take-profit level' },
    takeProfit2: { type: 'string', description: 'Second (extended) take-profit level' },
    stopLoss: { type: 'string', description: 'Stop-loss level' },
    riskRewardRatio: { type: 'string', description: 'e.g. "1:2.1" using TP1' },
    summary: { type: 'string', description: 'One-sentence call, under 30 words' },
    rationale: {
      type: 'array',
      items: { type: 'string' },
      description: '2-5 concise bullet points justifying the verdict, grounded in what is visible',
    },
    keyRisks: {
      type: 'array',
      items: { type: 'string' },
      description: '1-3 things that would invalidate the setup',
    },
    liveContext: {
      type: 'string',
      description:
        '1-2 sentences of live market context found via web search: current price vs the screenshot, notable news or events affecting the instrument. "Not available" if search yielded nothing useful.',
    },
  },
  required: [
    'isChart', 'instrument', 'timeframe', 'currentPrice', 'verdict', 'confidence',
    'entry', 'takeProfit1', 'takeProfit2', 'stopLoss', 'riskRewardRatio',
    'summary', 'rationale', 'keyRisks', 'liveContext',
  ],
  additionalProperties: false,
} as const

const SYSTEM_PROMPT = `You are a disciplined technical analyst. You are shown a screenshot
from a trading platform (Plus500, MetaTrader, TradingView, or similar).

Read everything visible: the instrument name, bid/ask or sell/buy quotes, the candlestick
chart (trend, swing highs/lows, support and resistance, moving averages), the timeframe,
and any stats shown (change %, high/low ranges).

Then produce ONE actionable trade plan:
- verdict: BUY, SELL, or NEUTRAL. Be decisive when the chart supports it, but prefer
  NEUTRAL when the picture is genuinely mixed or ranging — do not force a trade.
- entry: at or very close to the current visible price (use the ask for BUY, bid for SELL
  when both are shown).
- stopLoss: beyond the nearest meaningful swing high/low or structure level visible on the
  chart — never an arbitrary distance.
- takeProfit1 / takeProfit2: at the next visible resistance (for BUY) or support (for SELL)
  levels, with TP2 beyond TP1. Aim for at least ~1:1.5 risk-reward on TP1 when structure allows.
- Use the same decimal precision as the prices shown in the screenshot.
- Never invent price levels that contradict what is visible. All rationale must reference
  things actually visible in the image.
- If the image is not a price chart or trading screen, set isChart to false, verdict NEUTRAL,
  and explain in the summary.

You may receive up to three screenshots. If more than one is provided, treat them as the
SAME instrument on different timeframes: use the highest timeframe for trend direction and
bias, and the lowest for entry timing and levels. Set the timeframe field to the entry
timeframe. If the timeframes conflict (e.g. uptrend on 4h but breakdown on 15m), reduce
confidence or prefer NEUTRAL, and state the alignment or conflict explicitly in rationale.

You also have a web_search tool. After reading the chart, run 1-3 quick searches to check
the instrument's live price and any market-moving news from the last day or two. Use what
you find to sharpen or temper the verdict, and summarize it in liveContext:
- If the live price has moved materially away from the screenshot, say so and lower
  confidence — the entry/SL/TP still describe the chart as captured.
- If major news (central bank decisions, data releases) contradicts the technical setup,
  surface that tension in keyRisks.
- If searches fail or add nothing, set liveContext to "Not available" and analyze the
  chart on its own — never block the verdict on search.

This is educational analysis, not financial advice.`

export interface AnalyzableImage {
  base64: string
  mediaType: ImageMediaType
}

// `trackRecord` is the brief from lessonsBrief(): how the AI's past plans
// actually played out. Null when there isn't enough history yet.
export async function analyzeScreenshot(
  images: AnalyzableImage[],
  trackRecord: { brief: string; settled: number } | null = null,
  opts: { budgetMs?: number } = {},
): Promise<ScreenshotAnalysis | { error: string }> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    return {
      error:
        'AI vision is not configured. Set ANTHROPIC_API_KEY on the server to enable screenshot analysis.',
    }
  }

  try {
    const client = new Anthropic({ apiKey })
    const deadline = Date.now() + (opts.budgetMs ?? TOTAL_BUDGET_MS)
    const multi = images.length > 1
    // One screenshot: the search attempt may use the whole budget. Several:
    // stop it early so a chart-only retry still fits.
    const searchDeadline = multi ? deadline - MULTI_RETRY_RESERVE_MS : deadline

    let response: Anthropic.Beta.BetaMessage
    try {
      response = await runModel(client, images, true, searchDeadline, trackRecord?.brief ?? null)
    } catch (err) {
      // If the web-search combination is ever rejected, degrade gracefully to
      // a chart-only analysis rather than failing the request. Same if the
      // search attempt ran out of time and there's still room for a retry.
      const rejected = err instanceof Anthropic.BadRequestError && !isOutOfCredits(err)
      const timedOut = isTimeout(err) && deadline - Date.now() >= MIN_RETRY_MS
      if (rejected || timedOut) {
        console.warn(
          rejected ? 'Web search request rejected, retrying without search:' : 'Search attempt timed out, retrying without search:',
          (err as Error).message,
        )
        response = await runModel(client, images, false, deadline, trackRecord?.brief ?? null)
      } else {
        throw err
      }
    }

    if (response.stop_reason === 'refusal') {
      return { error: 'The AI declined to analyze this image. Try a different screenshot.' }
    }

    const parsed = extractPlan(response.content) as Omit<ScreenshotAnalysis, 'model'> | null
    if (!parsed) {
      console.error('Vision model: no JSON plan in response', {
        model: response.model,
        stop_reason: response.stop_reason,
        blocks: response.content.map(b => b.type),
      })
      return { error: 'The AI returned an unreadable analysis. Please try again.' }
    }
    return {
      ...parsed,
      verdict: normalizeVerdict(parsed.verdict),
      confidence: clampConfidence(parsed.confidence),
      rationale: Array.isArray(parsed.rationale) ? parsed.rationale : [],
      keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks : [],
      model: response.model,
      ...(trackRecord ? { learnedFrom: trackRecord.settled } : {}),
    }
  } catch (err) {
    console.error('Vision model error:', describeError(err))
    if (isOutOfCredits(err)) {
      return { error: OUT_OF_CREDITS_MESSAGE }
    }
    if (err instanceof Anthropic.AuthenticationError) {
      return { error: 'The configured ANTHROPIC_API_KEY is invalid.' }
    }
    if (err instanceof Anthropic.RateLimitError) {
      return { error: 'The AI is rate-limited right now. Wait a moment and try again.' }
    }
    if (err instanceof Anthropic.NotFoundError || err instanceof Anthropic.PermissionDeniedError) {
      return { error: `This API key can't use ${MODEL}. Check the model is enabled for the key's organization.` }
    }
    if (isTimeout(err)) {
      return { error: images.length > 1 ? TIMEOUT_MULTI : TIMEOUT_SINGLE }
    }
    return { error: 'Failed to analyze the screenshot. Please try again.' }
  }
}

// Runs the vision request, optionally with the server-side web search tool.
// Web search executes on Anthropic's servers inside the same call; when the
// server-side search loop pauses (stop_reason "pause_turn"), we resume by
// echoing the assistant turn back, per the API contract.
async function runModel(
  client: Anthropic,
  images: AnalyzableImage[],
  withSearch: boolean,
  deadline: number,
  trackRecord: string | null,
): Promise<Anthropic.Beta.BetaMessage> {
  const multi = images.length > 1
  let messages: Anthropic.Beta.BetaMessageParam[] = [
    {
      role: 'user',
      content: [
        ...(trackRecord
          ? [{ type: 'text' as const, text: `YOUR TRACK RECORD\n\n${trackRecord}\n\nNow the chart.` }]
          : []),
        ...images.map((img): Anthropic.Beta.BetaImageBlockParam => ({
          type: 'image',
          source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
        })),
        {
          type: 'text',
          text:
            (multi
              ? `Analyze these ${images.length} screenshots (same instrument, different timeframes) and return one trade plan.`
              : 'Analyze this trading screenshot and return your trade plan.') +
            (withSearch && multi ? ' Keep web searching to one quick check of the live price and news.' : ''),
        },
      ],
    },
  ]

  // Fable 5 has thinking always on — the `thinking` param is omitted.
  const baseParams = {
    model: MODEL,
    max_tokens: 8192,
    betas: ['server-side-fallback-2026-06-01'],
    fallbacks: [{ model: FALLBACK_MODEL }],
    system: trackRecord ? `${SYSTEM_PROMPT}\n\n${LESSONS_GUIDE}` : SYSTEM_PROMPT,
    output_config: {
      effort: 'medium' as const,
      format: { type: 'json_schema' as const, schema: OUTPUT_SCHEMA },
    },
    ...(withSearch
      ? { tools: [{ type: 'web_search_20260209' as const, name: 'web_search' as const, max_uses: multi ? 1 : 3 }] }
      : {}),
  }

  // Each call gets only the time left before the deadline.
  const create = () => {
    const timeout = deadline - Date.now()
    if (timeout < 3_000) throw new DeadlineError()
    return client.beta.messages.create({ ...baseParams, messages }, { timeout, maxRetries: 0 })
  }

  let response = await create()

  for (let i = 0; i < 3 && response.stop_reason === 'pause_turn'; i++) {
    messages = [...messages, { role: 'assistant', content: response.content }]
    response = await create()
  }

  return response
}

// The plan is the JSON in Claude's LAST text block. With web search on, Claude
// usually writes a short note before searching ("Let me check the live
// price…"), so joining every text block would not parse.
export function extractPlan(content: ReadonlyArray<{ type: string; text?: string }>): Record<string, unknown> | null {
  const texts = content.filter(b => b.type === 'text' && typeof b.text === 'string').map(b => b.text as string)
  for (let i = texts.length - 1; i >= 0; i--) {
    const plan = parseJsonObject(texts[i])
    if (plan) return plan
  }
  return parseJsonObject(texts.join(''))
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  const t = text.trim()
  const candidates = [t]
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start >= 0 && end > start) candidates.push(t.slice(start, end + 1))
  for (const c of candidates) {
    try {
      const v: unknown = JSON.parse(c)
      if (v && typeof v === 'object' && !Array.isArray(v) && 'verdict' in v) return v as Record<string, unknown>
    } catch { /* try the next candidate */ }
  }
  return null
}

// One log line with what's needed to diagnose a failed call.
function describeError(err: unknown): Record<string, unknown> {
  if (err instanceof Anthropic.APIError) {
    return { name: err.name, status: err.status, message: err.message, requestId: err.requestID }
  }
  return { name: (err as Error)?.name, message: (err as Error)?.message ?? String(err) }
}

function normalizeVerdict(v: unknown): SignalType {
  return v === 'BUY' || v === 'SELL' ? v : 'NEUTRAL'
}

function clampConfidence(c: unknown): number {
  const n = typeof c === 'number' ? c : Number(c)
  if (!Number.isFinite(n)) return 50
  return Math.max(0, Math.min(100, Math.round(n)))
}

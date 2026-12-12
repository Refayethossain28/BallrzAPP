import { createHash } from 'node:crypto'
import { adminDb } from './admin'
import type { AIInsight } from '@/lib/types'

// Shared cache of Claude pair verdicts, so one answer serves every Pro user
// looking at the same market at the same time.
//
// The key is a hash of the exact market brief sent to the model (plus the
// model id), not the pair name. Users only share an answer when Claude would
// have seen byte-identical input — and a user who posts doctored indicators
// can only ever populate a key no honest user will hit, so the cache can't
// be poisoned. Market data refreshes every minute or so, which naturally
// rotates keys; TTL_MS is a backstop.
//
// Firestore (shared by every server instance) with a small in-memory layer.
// Old entries are swept by the scheduled function in functions-side/apexfx.js.

const TTL_MS = 10 * 60 * 1000
const MEMORY_MAX = 200
const memory = new Map<string, { insight: AIInsight; at: number }>()

export function cacheKey(model: string, brief: string): string {
  return createHash('sha256').update(model).update('\n').update(brief).digest('hex')
}

export async function getCached(key: string): Promise<AIInsight | null> {
  const now = Date.now()
  const hit = memory.get(key)
  if (hit && now - hit.at < TTL_MS) return hit.insight
  try {
    const snap = await adminDb().collection('apexfx_ai_cache').doc(key).get()
    const data = snap.data() as { insight?: AIInsight; createdAt?: number } | undefined
    if (data?.insight && data.createdAt && now - data.createdAt < TTL_MS) {
      remember(key, data.insight, data.createdAt)
      return data.insight
    }
  } catch (err) {
    console.error('[aiCache] read failed:', err) // a miss just costs one Claude call
  }
  return null
}

export async function putCached(key: string, insight: AIInsight): Promise<void> {
  const at = Date.now()
  remember(key, insight, at)
  try {
    await adminDb().collection('apexfx_ai_cache').doc(key).set({ insight, createdAt: at })
  } catch (err) {
    console.error('[aiCache] write failed:', err)
  }
}

function remember(key: string, insight: AIInsight, at: number) {
  memory.delete(key)
  memory.set(key, { insight, at })
  if (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value as string)
}

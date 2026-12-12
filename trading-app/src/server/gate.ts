import { NextResponse } from 'next/server'
import { signedInUser } from './admin'
import { consumeQuota, getEntitlement, type QuotaKind } from './billing'

// The lock in front of every Claude-backed route: signed in, ApexFX Pro, and
// under today's fair-use cap. Returns the uid when allowed, or the error
// response to send. `code` tells the client which prompt to show.
export type GateCode = 'signin' | 'pro' | 'limit' | 'unavailable'

export async function requirePro(
  request: Request,
  kind: QuotaKind,
): Promise<{ uid: string } | { denied: NextResponse; code: GateCode }> {
  const user = await signedInUser(request)
  if (!user) {
    return deny('signin', 401, 'Sign in to use the AI features.')
  }
  try {
    const ent = await getEntitlement(user.uid)
    if (!ent.pro) {
      return deny('pro', 402, 'This is an ApexFX Pro feature.')
    }
    if (!(await consumeQuota(user.uid, kind))) {
      return deny('limit', 429, 'You have reached today’s fair-use limit. It resets at midnight UTC.')
    }
  } catch (err) {
    // Fail closed: if the subscription can't be checked, don't spend on Claude.
    console.error('[gate] entitlement check failed:', err)
    return deny('unavailable', 503, 'Could not check your subscription. Please try again in a moment.')
  }
  return { uid: user.uid }
}

function deny(code: GateCode, status: number, error: string) {
  return { code, denied: NextResponse.json({ error, code }, { status }) }
}

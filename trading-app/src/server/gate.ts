import { NextResponse } from 'next/server'
import { signedInUser } from './admin'
import { consumeQuota, entitlementFor, type QuotaKind } from './billing'

// The lock in front of every Claude-backed route, in two steps:
//   requirePro()   — signed in and an active ApexFX Pro member
//   chargeQuota()  — under today's and this month's fair-use caps (only
//                    called when Claude will actually run; cache hits are free)
// Each returns the error response to send when it says no. `code` tells the
// client which prompt to show.
export type GateCode = 'signin' | 'pro' | 'limit' | 'unavailable'
export interface Denial { denied: NextResponse; code: GateCode }

export interface Member { uid: string; owner: boolean }

export async function requirePro(request: Request): Promise<Member | Denial> {
  const user = await signedInUser(request)
  if (!user) return deny('signin', 401, 'Sign in to use the AI features.')
  let owner = false
  try {
    const ent = await entitlementFor(user)
    if (!ent.pro) return deny('pro', 402, 'This is an ApexFX Pro feature.')
    owner = ent.owner
  } catch (err) {
    // Fail closed: if the subscription can't be checked, don't spend on Claude.
    console.error('[gate] entitlement check failed:', err)
    return deny('unavailable', 503, 'Could not check your subscription. Please try again in a moment.')
  }
  return { uid: user.uid, owner }
}

export async function chargeQuota(member: Member, kind: QuotaKind): Promise<Denial | null> {
  if (member.owner) return null   // master access: no fair-use caps
  try {
    const result = await consumeQuota(member.uid, kind)
    if (result === 'daily') {
      return deny('limit', 429, 'You’ve reached today’s fair-use limit. It resets at midnight UTC.')
    }
    if (result === 'monthly') {
      return deny('limit', 429, 'You’ve reached this month’s fair-use limit. It resets on the 1st.')
    }
    return null
  } catch (err) {
    console.error('[gate] quota check failed:', err)
    return deny('unavailable', 503, 'Could not check your usage. Please try again in a moment.')
  }
}

function deny(code: GateCode, status: number, error: string): Denial {
  return { code, denied: NextResponse.json({ error, code }, { status }) }
}

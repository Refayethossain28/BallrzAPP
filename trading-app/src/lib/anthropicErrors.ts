import Anthropic from '@anthropic-ai/sdk'

// The Anthropic API answers 400 invalid_request_error "Your credit balance is
// too low to access the Anthropic API" when the account's prepaid credit is
// used up. Every Claude call fails until it's topped up, so say so plainly
// instead of a generic error. (The /api/health check stays green: it uses
// the free Models API.)
export function isOutOfCredits(err: unknown): boolean {
  return err instanceof Anthropic.APIError && err.status === 400 && /credit balance/i.test(err.message)
}

export const OUT_OF_CREDITS_MESSAGE =
  'The AI is unavailable right now: the AI credits have run out. Please try again later.'

/**
 * Cabin preferences — what the client chose on the Journey preferences screen
 * (temperature, music, conversation, reading, discreet pickup). The booking
 * carries a cleaned copy so the chauffeur's brief shows only what this client
 * actually picked; nothing is filled in on their behalf.
 *
 * Mirrored in functions/src/logic.ts (cleanCabinPrefs), which re-cleans the
 * copy the server puts on the open job.
 */

export const CABIN_PREF_OPTIONS = {
  temperature: ['cool', 'neutral', 'warm'],
  music: ['jazz', 'classical', 'pop', 'hip-hop', 'silence'],
  convo: ['friendly', 'professional', 'silent'],
  newspaper: ['ft', 'times', 'telegraph', 'none'],
} as const;

export type CabinPrefKey = keyof typeof CABIN_PREF_OPTIONS;

export interface CabinPrefs {
  temperature?: string;
  music?: string;
  convo?: string;
  newspaper?: string;
  discrete?: true;
}

/** Keep only known keys with allowed values; null when nothing was chosen. */
export function cleanCabinPrefs(raw: unknown): CabinPrefs | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const src = raw as Record<string, unknown>;
  const out: CabinPrefs = {};
  for (const key of Object.keys(CABIN_PREF_OPTIONS) as CabinPrefKey[]) {
    const v = src[key];
    if (typeof v === 'string' && (CABIN_PREF_OPTIONS[key] as readonly string[]).includes(v)) out[key] = v;
  }
  if (src.discrete === true) out.discrete = true;
  return Object.keys(out).length ? out : null;
}

const BRIEF: Record<CabinPrefKey, Record<string, string>> = {
  temperature: { cool: 'Cool cabin, around 18°C', neutral: 'Cabin at a neutral temperature', warm: 'Warm cabin, around 22°C' },
  music: { jazz: 'Jazz, kept low', classical: 'Classical, kept low', pop: 'Pop or contemporary music', 'hip-hop': 'Hip-hop', silence: 'No music' },
  convo: { friendly: 'Happy to chat', professional: 'Professional manner, no small talk', silent: 'Quiet journey: don’t start a conversation' },
  newspaper: { ft: 'Financial Times', times: 'The Times', telegraph: 'The Telegraph', none: 'No newspaper' },
};

/** One plain line per chosen preference, for the chauffeur's brief. */
export function cabinBrief(raw: unknown): string[] {
  const p = cleanCabinPrefs(raw);
  if (!p) return [];
  const lines: string[] = [];
  for (const key of Object.keys(BRIEF) as CabinPrefKey[]) {
    const v = p[key];
    if (v && BRIEF[key][v]) lines.push(BRIEF[key][v]);
  }
  if (p.discrete) lines.push('Discreet pickup: confirm the exact spot only at collection');
  return lines;
}

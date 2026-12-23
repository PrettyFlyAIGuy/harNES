/**
 * DID THE PANE'S OWN LAST TURN DIE, by its record. When Claude Code gives up on
 * a turn (a used-up limit, an overloaded server, a lost connection, a sign-in
 * that ran out) it writes that as an assistant entry of its own, marked
 * `isApiErrorMessage`. The screen shows it as one line among others, and the
 * pane went WORKING and then a green DONE. The record says it outright, so it
 * decides, and the phrases core/status looks for on a screen (looksErrored) are
 * for a pane that has no record to ask.
 *
 * Pure: entries in, a verdict out. Shapes from 106 real ones, 2.1.282 to 2.1.353.
 */

import type { TranscriptEntry } from '@core/transcript'

/** A limit the account ran into: which one, and when it opens again (epoch ms) if the record says. */
export interface LimitReached {
  /** `five_hour`, `seven_day`, or another the record names. */
  type: string | null
  resetsAt: number | null
}

export interface TurnFailure {
  /** The record's own word: rate_limit, server_error, authentication_failed, invalid_request, … */
  error: string
  /** The connection went, or the answer was cut off, rather than an error coming back. */
  cut: boolean
  limit: LimitReached | null
}

/** The newest turn in the record: when its last word was written, and how it died if it did. */
export interface NewestTurn {
  at: number | null
  failed: TurnFailure | null
}

/** Entries the owner's own slash and shell commands leave (/model, !ls). They start no turn, so they end no failure. */
const LOCAL = ['<local-command', '<command-name>', '<command-message>', '<bash-']

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** A user entry that only notes a local command. One that starts a turn is followed by its prompt, a further entry. */
function isLocal(e: TranscriptEntry): boolean {
  const content = obj(e['message'])?.['content']
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) && content.every((b) => obj(b)?.['type'] === 'text') ? content.map((b) => String(obj(b)?.['text'] ?? '')).join('\n') : null
  return text !== null && LOCAL.some((p) => text.trimStart().startsWith(p))
}

/** What an entry marked as an API error says. */
function failureOf(e: TranscriptEntry): TurnFailure {
  const quota = obj(e['quotaLimits'])
  const resets = quota?.['resetsAt']
  const spent = e['apiError'] === 'usage_limit_reached' || (e['error'] === 'rate_limit' && quota?.['status'] === 'rejected')
  return {
    error: typeof e['error'] === 'string' && e['error'] ? e['error'] : 'unknown',
    cut: e['apiError'] === 'connection_failed' || e['apiError'] === 'stream_idle_timeout' || typeof e['streamCutCause'] === 'string',
    limit: spent
      ? {
          type: typeof quota?.['rateLimitType'] === 'string' ? quota['rateLimitType'] : null,
          // In seconds, as the server sends it.
          resetsAt: typeof resets === 'number' && Number.isFinite(resets) && resets > 0 ? resets * 1000 : null,
        }
      : null,
  }
}

/**
 * THE NEWEST TURN OF THE PANE'S OWN CONVERSATION. Whatever was written after the
 * error means the agent went on: its next answer, a new prompt, a notice that
 * woke it, its own continuation when a limit reset, or an Esc (a cancelled turn
 * is not a failure). A helper's entries (`isSidechain`) and local commands say
 * nothing. Null: nothing here to judge by.
 */
export function newestTurn(entries: readonly TranscriptEntry[]): NewestTurn | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e['isSidechain'] === true || (e.type !== 'assistant' && e.type !== 'user') || !obj(e['message'])) continue
    if (e.type === 'user' && isLocal(e)) continue
    const t = typeof e['timestamp'] === 'string' ? Date.parse(e['timestamp']) : NaN
    return { at: Number.isFinite(t) ? t : null, failed: e.type === 'assistant' && e['isApiErrorMessage'] === true ? failureOf(e) : null }
  }
  return null
}

const DAY_MS = 86_400_000

/** "3:00 PM" today, "Thu 3:00 PM" on another day, "Jan 4, 3:00 PM" past a week. */
function clock(at: number, now: number): string {
  const d = new Date(at)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ')
  if (d.toDateString() === new Date(now).toDateString()) return time
  if (at - now < 6 * DAY_MS) return `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`
  return `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${time}`
}

/** WHAT HAPPENED, for the card's last line and the banner: plain words, no full stop. A reset time only when the record gave one. */
export function failureWords(f: TurnFailure, now: number): string {
  if (f.limit) {
    const what = f.limit.type?.startsWith('seven_day') ? 'Weekly limit' : 'Usage limit'
    if (f.limit.resetsAt === null) return `${what} used up`
    return f.limit.resetsAt > now ? `${what} used up until ${clock(f.limit.resetsAt, now)}` : `Stopped at its ${what.toLowerCase()}, which has reset`
  }
  if (f.cut) return 'Lost the connection before it finished'
  switch (f.error) {
    case 'rate_limit': return 'Too many requests at once, so it stopped'
    case 'server_error': return 'A server error stopped it'
    case 'authentication_failed': return 'Sign-in failed. Run /login in it'
    case 'invalid_request': return 'Its request was refused'
    default: return 'An API error stopped it'
  }
}

/** Is the limit it stopped at still closed? With no reset time in the record, not known: false. */
export const limitStands = (f: TurnFailure | null, now: number): boolean => (f?.limit?.resetsAt ?? 0) > now

/**
 * ITS LAST TURN STOPPED AT A LIMIT THAT IS STILL CLOSED, by its record's own word. Never by the pane's FAILED
 * (Pane.failure): START and WATCH count as a prompt sent there, which hides that for some seconds, and the
 * message went in a second later.
 */
export const stoppedAtLimit = (p: { lastReading: { turn?: NewestTurn | null } | null }, now: number): boolean =>
  limitStands(p.lastReading?.turn?.failed ?? null, now)

/**
 * ONE LIMIT, SAID ONCE. A used-up limit belongs to the account, and stops every
 * pane on it within minutes: each card says FAILED, but one sound and one banner
 * are enough. The same limit is the same account, kind and reset time (every pane
 * records the same one). Null: not a limit, or one that cannot be told apart.
 */
export function limitKey(account: string | null, f: TurnFailure | null): string | null {
  return f?.limit?.resetsAt ? `${account ?? ''}|${f.limit.type ?? ''}|${f.limit.resetsAt}` : null
}

/** Was this limit told already? `tells`: this pane's banner and sound go out now, so from here on it was. */
export function createLimitsTold(): (key: string | null, tells: boolean) => boolean {
  const told = new Set<string>()
  return (key, tells) => {
    if (key === null) return false
    if (told.has(key)) return true
    if (tells) told.add(key)
    return false
  }
}

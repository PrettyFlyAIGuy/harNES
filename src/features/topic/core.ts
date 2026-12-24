/**
 * WHAT A PANE IS WORKING ON NOW, in a few words, kept up by harNES.
 *
 * Two panes on one project are the same card twice. The agent's own title for
 * a conversation would tell them apart, but Claude Code writes it once and
 * never changes it (one title for each session on record), so it says what a pane was STARTED for. The owner wanted a line
 * that needs no upkeep and follows the focus when it moves.
 *
 * So at the end of a turn a small model is shown the pane's current line and
 * its latest requests, and asked whether the focus moved. It answers with the
 * same line, or a new one of a few words. Pure here; the call is in main.ts.
 */

import { settingValue, type SettingContribution, type Settings } from '@core/settings'
import { isHumanText } from '@core/transcript'

export const TOPIC_KEY = 'topic'

/** Which panes get a line: those sharing a project, all, or none (the default). */
export type TopicScope = 'shared' | 'all' | 'off'
export const TOPIC_SCOPES: TopicScope[] = ['shared', 'all', 'off']

/** A call is not made more often than this for one pane. */
export const PANE_INTERVAL_MS = 3 * 60_000
/** Above this load per core, no call is made: the machine has enough to do. */
export const MAX_LOAD_PER_CORE = 1.5
/** One call's input past this many tokens switches the feature off. See main.ts. */
export const TOKEN_GUARD = 3_000
/** How long a call may take. */
export const CALL_TIMEOUT_MS = 20_000
/** The latest requests shown to the model, and how much of each. */
export const REQUESTS_SHOWN = 3
export const REQUEST_CHARS = 400
/** A label, at most. */
export const LABEL_CHARS = 26
export const LABEL_WORDS = 4

/**
 * The instruction. Tested on real panes: without the
 * length rule it answered in seven words with a "Session topic:" prefix.
 */
export const INSTRUCTION =
  'You label what a coding session is working on right now. You are given the current label and the latest requests from the user, oldest first. ' +
  'If the topic is unchanged, or the requests say nothing new (for example "continue" or "yes"), reply with the current label exactly. ' +
  'Otherwise reply with a new label. A new label is two to four words, at most 26 characters, sentence case, no prefix, no punctuation, ' +
  'naming the specific thing being worked on. Reply with the label only.'

export const topicSettings: readonly SettingContribution[] = [
  {
    key: 'topicLine',
    // OFF for a new board since 1.0: it spends the owner's allowance.
    fallback: 'off',
    before: 'shared',
    clean: (v) => (TOPIC_SCOPES.includes(v as TopicScope) ? v : 'off'),
    row: {
      after: 'stayAwake',
      tab: 'background',
      key: 'topicLine',
      label: 'AI PANE LABELS',
      detail:
        'A few words on a Claude Code card saying what the pane works on now. SHARED: only panes that share a project. ALL: every Claude Code pane. OFF: none. Names you gave a pane stay.',
      effect: 'Each update sends that pane’s latest requests to your own Claude and uses a little of your allowance. Never for panes on a named LOGIN.',
      kind: 'choice',
      choices: TOPIC_SCOPES,
    },
  },
  {
    key: 'topicDailyCap',
    fallback: 400,
    clean: (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(5000, Math.round(v))) : 400),
  },
]

export function topicScope(settings: Settings): TopicScope {
  return settingValue(settings, 'topicLine', topicSettings) as TopicScope
}

export function topicDailyCap(settings: Settings): number {
  return settingValue(settings, 'topicDailyCap', topicSettings) as number
}

/**
 * Lines that arrive as a user entry without the owner having typed them.
 * The transcript reader's own list, plus a message from another session.
 */
const NOT_TYPED = [
  '[PARTY MESSAGE]', '<', 'Another Claude session sent a message',
  'This session is being continued from a previous conversation',
]

/** The owner's own requests in these entries, oldest first. Anything injected is skipped. */
export function typedRequests(entries: readonly Record<string, unknown>[]): Array<{ text: string; at: number | null }> {
  const out: Array<{ text: string; at: number | null }> = []
  for (const e of entries) {
    if (!e || e['type'] !== 'user' || e['isMeta'] === true || e['isSidechain'] === true) continue
    const msg = e['message']
    const content = msg && typeof msg === 'object' ? (msg as Record<string, unknown>)['content'] : null
    let text = ''
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      // A tool result is the agent's own traffic, not a request.
      if (content.some((b) => b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'tool_result')) continue
      text = content
        .map((b) => (b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'text' ? String((b as Record<string, unknown>)['text'] ?? '') : ''))
        .join(' ')
    }
    text = text.replace(/\s+/g, ' ').trim()
    // The host's own test first (injected shapes, harNES's keep-alives), then
    // the shapes only this line has met.
    if (!isHumanText(text) || NOT_TYPED.some((p) => text.startsWith(p))) continue
    const ts = typeof e['timestamp'] === 'string' ? Date.parse(e['timestamp'] as string) : NaN
    out.push({ text, at: Number.isFinite(ts) ? ts : null })
  }
  return out
}

/** "continue", "yes", "go": a request that cannot move the focus. */
export function saysSomething(text: string): boolean {
  return text.split(/\s+/).filter(Boolean).length > 3
}

/** What the model is shown. */
export function buildInput(current: string | null, requests: readonly string[]): string {
  const shown = requests.slice(-REQUESTS_SHOWN).map((r, i) => `${i + 1}. ${r.slice(0, REQUEST_CHARS)}`)
  return `Current label: ${current?.trim() || '(none)'}\nRequests:\n${shown.join('\n')}`
}

/**
 * The model's reply as a label, or null to keep the old one. Never trusted:
 * first line, quotes and end punctuation off, and refused when it is too long
 * to be a label at all.
 */
export function cleanLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const line = raw.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  const text = line.replace(/^["'“‘`]+|["'”’`]+$/g, '').replace(/[.!?:;,]+$/, '').trim()
  if (!text || text.length > LABEL_CHARS) return null
  if (text.split(/\s+/).length > LABEL_WORDS) return null
  if (/^(current label|label)\b/i.test(text)) return null
  return text
}

/** A short, stable fingerprint, so the same requests are never asked about twice. */
export function fingerprint(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(36)
}

export interface PaneTopic {
  label: string | null
  /** The input last asked about. */
  asked: string | null
  askedAt: number
}

/** Whether a pane may be asked about now. Everything except "is it idle" and "is the app busy". */
export function mayAsk(
  state: PaneTopic | undefined,
  input: string,
  now: number,
  loadPerCore: number,
): boolean {
  if (loadPerCore > MAX_LOAD_PER_CORE) return false
  if (!state) return true
  if (state.asked === fingerprint(input)) return false
  return now - state.askedAt >= PANE_INTERVAL_MS
}

/** The day a count belongs to, so the daily ceiling resets at midnight. */
export function dayOf(now: number): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

/** What the window reads: each pane's line. */
export type TopicView = Record<string, string>

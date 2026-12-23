/**
 * Transcript reading.
 *
 * Parent transcripts run to tens of megabytes, so nothing here ever wants the whole
 * file: main tail-reads ~256KB and hands the text in. The one exception is the
 * title, which lives at the TOP of the file and needs a separate cached head read.
 *
 * Pure string in, structured data out - no file I/O.
 */

import type { Usage } from '@core/context'

/** How much of the tail main should read. Big enough for a turn, small enough to be free. */
export const TAIL_BYTES = 256 * 1024
/** Enough of the head to reach the ai-title entry. */
export const HEAD_BYTES = 64 * 1024

export interface TranscriptEntry {
  type: string
  [key: string]: unknown
}

/**
 * Drop the leading partial line from a blob that began at an arbitrary byte offset.
 *
 * Reading from an offset almost always lands mid-object; that first fragment is
 * unparsable and must go, or every tail read logs a spurious parse error.
 *
 * Kept separate from `tailSlice` because callers that did their OWN truncation (a
 * positional file read) still need this step - folding the two together let a blob
 * that was already exactly `maxBytes` long skip the drop entirely.
 */
export function dropPartialFirstLine(text: string): string {
  if (typeof text !== 'string') return ''
  const firstNewline = text.indexOf('\n')
  return firstNewline === -1 ? '' : text.slice(firstNewline + 1)
}

/**
 * Trim a blob to its last `maxBytes` and drop whatever partial line that exposes.
 * When no truncation is needed the text starts at a real line boundary already.
 */
export function tailSlice(text: string, maxBytes: number = TAIL_BYTES): string {
  if (typeof text !== 'string') return ''
  if (text.length <= maxBytes) return text
  return dropPartialFirstLine(text.slice(text.length - maxBytes))
}

/**
 * Parse JSONL, skipping anything unparsable.
 *
 * Transcripts are appended to live, so the final line is routinely half-written.
 * One bad line must never cost us the other 4,000.
 */
export function parseJsonl(text: string): TranscriptEntry[] {
  if (typeof text !== 'string' || text.length === 0) return []
  const out: TranscriptEntry[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0) continue
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entry = parsed as Record<string, unknown>
        out.push({ ...entry, type: typeof entry['type'] === 'string' ? (entry['type'] as string) : '' })
      }
    } catch {
      // Half-written or corrupt: skip it.
    }
  }
  return out
}

/**
 * When the HUMAN last wrote to this conversation, read off the transcript -
 * the backfill for a pane this app has no stamp for yet (one restored from a
 * layout written before stamps existed, or started elsewhere).
 *
 * A `user` entry is not a person. Tool results come back as user entries,
 * compaction and hooks inject meta ones, a sidechain is a subagent's, and a
 * Summons relay or another session's message arrives as a user entry that
 * starts with a stamp or a tag. Only an entry with plain text of its own
 * counts, and anything that opens with `<` is taken to be injected. An
 * estimate, and it says so by being null when unsure - from here on the
 * stamp main records on every Enter is the record.
 */
export function lastHumanPromptAt(entries: readonly TranscriptEntry[]): number | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.type !== 'user' || e['isMeta'] === true || e['isSidechain'] === true) continue
    const msg = e['message']
    const content = msg && typeof msg === 'object' ? (msg as Record<string, unknown>)['content'] : null
    // Every text block, not the first: a prompt that leads with a pasted
    // file or an image still has the human's words in a later block.
    const texts: string[] = []
    if (typeof content === 'string') texts.push(content)
    else if (Array.isArray(content)) {
      for (const b of content) {
        const t = b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'text' ? (b as Record<string, unknown>)['text'] : null
        if (typeof t === 'string') texts.push(t)
      }
    }
    if (!texts.some((t) => isHumanText(t))) continue
    return stampOf(e)
  }
  // NO PROMPT IN WHAT WAS READ, but something was: the last one is older than
  // the oldest entry here. That bound is the honest answer - "at least this
  // long" - and a pane a tail's worth of work ago is exactly the kind the
  // review is for. Nothing read at all stays unknown.
  for (const e of entries) {
    const at = stampOf(e)
    if (at !== null) return at
  }
  return null
}

/** What arrives as a user entry without a human having typed it. */
const INJECTED = ['[PARTY MESSAGE]', '<teammate-message', '<command-name>', '<command-message>', '<local-command', '<system-reminder>', '<task-notification>', '<ide_']

/**
 * THE MARK ON A KEEP-ALIVE: a small message harNES sends a pane whose agent is
 * idle while its jobs run, so the conversation's cache does not expire. See
 * the keep-alive feature. It lands in the transcript as a user entry, and it is not the
 * owner speaking: nothing that asks "when did the owner last ask" may count it,
 * or the card's age, the focus line and the walk-away timer (which would then
 * renew itself) would all read harNES's ping as the owner's prompt.
 *
 * Kept in core, like `[PARTY MESSAGE]`, because old transcripts hold these
 * whether or not the feature that wrote them is still installed.
 */
export const KEEP_ALIVE_PREFIX = 'harNES keep-alive:'

/**
 * Whether a user entry's text is a keep-alive: it opens with the mark, or a
 * wrapper the agent puts round a message posted from outside (an inbox
 * delivery) opens and the mark follows soon after.
 */
export function isKeepAlive(text: string): boolean {
  const lead = text.trimStart()
  if (lead.startsWith(KEEP_ALIVE_PREFIX)) return true
  const wrapped = lead.startsWith('<') || lead.startsWith('Another Claude session')
  return wrapped && lead.slice(0, 400).includes(KEEP_ALIVE_PREFIX)
}

/**
 * Text a person typed, as far as a transcript can say: not empty, not one of
 * the shapes the agent or harNES inject, not a keep-alive. Shared by every
 * reader of "the owner's own requests" (here, the focus line) so a new
 * machine-written kind is taught to all of them at once.
 */
export function isHumanText(text: string): boolean {
  const lead = text.trimStart()
  return lead.length > 0 && !INJECTED.some((p) => lead.startsWith(p)) && !isKeepAlive(lead)
}

function stampOf(e: TranscriptEntry): number | null {
  const ts = typeof e['timestamp'] === 'string' ? Date.parse(e['timestamp']) : NaN
  return Number.isFinite(ts) ? ts : null
}

/** Entries that carry no signal for the rail and only cost time. */
export function isSkippable(entry: TranscriptEntry): boolean {
  return entry.type === 'attachment' || entry.type === 'file-history-snapshot'
}

export interface AssistantReading {
  /** When the entry was written: the agent's newest request, near enough. */
  at: number | null
  usage: Usage | null
  model: string | null
  /** The entry's top-level `effort` - what Claude Code ran this turn at. */
  effort: string | null
  stopReason: string | null
  /** The entry's own uuid, so two turns with the same count and stop reason still differ. */
  uuid: string | null
}

/**
 * The newest assistant turn - the one that describes the session right now.
 * Returns nulls rather than throwing when the tail happens to contain none.
 */
export function latestAssistant(entries: TranscriptEntry[]): AssistantReading {
  const empty: AssistantReading = { at: null, usage: null, model: null, effort: null, stopReason: null, uuid: null }
  if (!Array.isArray(entries)) return empty
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (!e || e.type !== 'assistant') continue
    const message = e['message']
    if (!message || typeof message !== 'object') continue
    const msg = message as Record<string, unknown>
    return {
      at: stampOf(e),
      usage: (msg['usage'] as Usage | undefined) ?? null,
      model: typeof msg['model'] === 'string' ? (msg['model'] as string) : null,
      effort: typeof e['effort'] === 'string' && e['effort'] ? (e['effort'] as string) : null,
      stopReason: typeof msg['stop_reason'] === 'string' ? (msg['stop_reason'] as string) : null,
      uuid: typeof e['uuid'] === 'string' ? (e['uuid'] as string) : null,
    }
  }
  return empty
}

/**
 * Whether this turn's cache was written on the FIVE-MINUTE lifetime. Claude
 * Code writes on the one-hour one (measured on real transcripts) and drops to five minutes in
 * usage overage. Only a
 * write says: a turn that only read the cache leaves both counts at zero, and
 * that is "not known", not "one hour".
 */
export function writesFiveMinuteCache(usage: Usage | null | undefined): boolean {
  const n = usage?.cache_creation?.ephemeral_5m_input_tokens
  return typeof n === 'number' && n > 0
}

/**
 * Whether this turn used a prompt cache at all: it read one or wrote one.
 * Claude Code against Anthropic always does (its own system prompt is cached).
 * A pane pointed at another provider or a local model may show neither, and
 * then there is no cache to keep.
 */
export function usesPromptCache(usage: Usage | null | undefined): boolean {
  const read = usage?.cache_read_input_tokens
  const wrote = usage?.cache_creation_input_tokens
  return (typeof read === 'number' && read > 0) || (typeof wrote === 'number' && wrote > 0)
}

/**
 * WHEN THE AGENT WAS LAST WOKEN by something other than a keep-alive: the
 * newest user entry that starts a turn, whoever wrote it. The owner's prompt,
 * and also a finished job's notice or a teammate's message, which are real
 * work arriving. Tool results, meta entries and a subagent's sidechain do not
 * start a turn. Null when the tail holds none.
 */
export function lastWakeAt(entries: readonly TranscriptEntry[]): number | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.type !== 'user' || e['isMeta'] === true || e['isSidechain'] === true) continue
    const msg = e['message']
    const content = msg && typeof msg === 'object' ? (msg as Record<string, unknown>)['content'] : null
    const texts: string[] = []
    if (typeof content === 'string') texts.push(content)
    else if (Array.isArray(content)) {
      if (content.some((b) => b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'tool_result')) continue
      for (const b of content) {
        const t = b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'text' ? (b as Record<string, unknown>)['text'] : null
        if (typeof t === 'string') texts.push(t)
      }
    }
    if (!texts.some((t) => t.trim().length > 0 && !isKeepAlive(t))) continue
    return stampOf(e)
  }
  return null
}

export interface CompactBoundary {
  trigger?: string
  preTokens?: number
}

/** The newest compaction boundary in this slice, if any. Feeds ContextTracker. */
export function latestCompactBoundary(entries: TranscriptEntry[]): CompactBoundary | null {
  if (!Array.isArray(entries)) return null
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (!e || e.type !== 'system' || e['subtype'] !== 'compact_boundary') continue
    const meta = e['compactMetadata']
    if (meta && typeof meta === 'object') return meta as CompactBoundary
    return {}
  }
  return null
}

/**
 * The session's AI-generated title.
 *
 * This entry sits near the TOP of the file and is rewritten in place, so a tail read
 * will not find it - callers must pass head text. The newest one in the given slice
 * wins, since the title is refined as the session goes on.
 */
export function titleFromEntries(entries: TranscriptEntry[]): string | null {
  if (!Array.isArray(entries)) return null
  let title: string | null = null
  for (const e of entries) {
    if (!e || e.type !== 'ai-title') continue
    const t = e['aiTitle']
    if (typeof t === 'string' && t.trim()) title = t.trim()
  }
  return title
}

/** A readable fallback when a session has no AI title yet. */
export function fallbackTitle(cwd: string | null | undefined): string {
  if (typeof cwd !== 'string' || !cwd.trim()) return 'new session'
  const parts = cwd.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || 'new session'
}

/**
 * Claude Code's on-disk slug for a working directory.
 *
 * Every non-alphanumeric run becomes a dash, which is why `~/projects-a/harNES`
 * lands at `-Users-you-projects-a-harNES`.
 */
export function projectSlug(cwd: string): string {
  if (typeof cwd !== 'string') return ''
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Count of completed assistant turns - the HUD's TASKS number for one session. */
export function completedTurns(entries: TranscriptEntry[]): number {
  if (!Array.isArray(entries)) return 0
  let n = 0
  for (const e of entries) {
    if (!e || e.type !== 'assistant') continue
    const message = e['message']
    if (!message || typeof message !== 'object') continue
    if ((message as Record<string, unknown>)['stop_reason'] === 'end_turn') n++
  }
  return n
}

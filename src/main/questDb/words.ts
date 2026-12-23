/**
 * THE WORDS OF A QUEST, kept apart from its facts. A record's title, cause,
 * command and any other free text leave it here before it becomes event data,
 * so erasing the `texts` rows erases them all. Pure.
 */

import type { QuestRecord } from '@core/quests'

/** `x:<key>`: free text a reader kept in `extra` under that key. */
export type WordRole = 'title' | 'prompt' | 'command' | 'result' | 'cause' | `x:${string}`

export interface Word {
  role: WordRole
  body: string
  /** Its size where it was read, in bytes. */
  fullBytes: number
  truncated: boolean
}

/** The most bytes kept of each. */
export const WORD_MAX: Record<string, number> = { title: 2_048, cause: 2_048, command: 16_384, prompt: 65_536, result: 65_536 }
export const WORD_MAX_OTHER = 4_096

/** `extra` keys that are facts though they may hold a space or run long: paths, ids, a limit. */
const FACT_KEYS: ReadonlySet<string> = new Set(['file', 'outputFile', 'outFile', 'workDir', 'slug', 'procs', 'candidates', 'timeLimit', 'agentId', 'helper', 'launch', 'toolUseId', 'noticeToolUseId'])
/** `extra` keys that are words however short. `helperName` is what the hiring helper was asked to do. */
const WORD_KEYS: ReadonlySet<string> = new Set(['command', 'helperName', 'prompt', 'result', 'answer'])
const LONG = 200

/** Anything else with a space in it was written by somebody, under whatever key. */
const isWordExtra = (key: string, v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && (WORD_KEYS.has(key) || (!FACT_KEYS.has(key) && (/\s/.test(v) || v.length > LONG)))

/** Half a character (a title cut through an emoji) cannot be stored: made whole first, so it is the same when read back. */
export const wellFormed = (s: string): string => Buffer.from(s, 'utf8').toString('utf8')

/** Cut to at most `max` bytes, never through a character. */
export function cutBytes(s: string, max: number): string {
  const b = Buffer.from(s, 'utf8')
  if (b.length <= max) return s
  let end = max
  while (end > 0 && (b[end]! & 0xc0) === 0x80) end -= 1
  return b.toString('utf8', 0, end)
}

/** One field as it is kept. `beyond`: how much its reader had already cut. */
export function makeWord(role: WordRole, given: string, opts: { fullBytes?: number; truncated?: boolean; beyond?: number } = {}): Word {
  const text = wellFormed(given)
  const size = Buffer.byteLength(text, 'utf8')
  const body = cutBytes(text, WORD_MAX[role] ?? WORD_MAX_OTHER)
  const fullBytes = Math.max(size + (opts.beyond ?? 0), opts.fullBytes ?? 0)
  return { role, body, fullBytes, truncated: opts.truncated === true || Buffer.byteLength(body, 'utf8') < fullBytes }
}

/** A record without its words, and the words. */
export function splitWords(r: QuestRecord): { bare: QuestRecord; words: Word[] } {
  const words: Word[] = []
  if (r.title) words.push(makeWord('title', r.title))
  if (r.cause) words.push(makeWord('cause', r.cause))
  let extra = r.extra
  if (extra) {
    const kept: NonNullable<QuestRecord['extra']> = {}
    for (const [k, v] of Object.entries(extra)) {
      if (!isWordExtra(k, v)) {
        kept[k] = v
        continue
      }
      const cut = k === 'command' && typeof extra['commandCut'] === 'number' ? extra['commandCut'] : 0
      words.push(makeWord(k === 'command' ? 'command' : `x:${k}`, v, { beyond: cut }))
    }
    extra = kept
  }
  return { bare: { ...r, title: null, cause: null, extra }, words }
}

/** Is this role read off the record itself (so its absence there means something)? Prompts and results are fetched. */
export const inRecord = (role: string): boolean => role !== 'prompt' && role !== 'result'

/** The words put back where they came from. A prompt or result has no place in a record. */
export function joinWords(bare: QuestRecord, words: ReadonlyArray<{ role: string; body: string | null }>): QuestRecord {
  const out: QuestRecord = { ...bare, extra: bare.extra ? { ...bare.extra } : null }
  for (const w of words) {
    if (w.body === null) continue
    if (w.role === 'title') out.title = w.body
    else if (w.role === 'cause') out.cause = w.body
    else if (w.role === 'command') out.extra = { ...(out.extra ?? {}), command: w.body }
    else if (w.role.startsWith('x:')) out.extra = { ...(out.extra ?? {}), [w.role.slice(2)]: w.body }
  }
  return out
}

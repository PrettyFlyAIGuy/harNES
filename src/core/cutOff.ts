/**
 * AN AGENT CUT OFF IN THE MIDDLE OF A TURN (2026-12-23): harNES quit, was killed or crashed, or the Mac restarted, while it
 * worked. It comes back in its chat and does nothing, and nobody said so: its owner went on believing it was at work.
 * Its card and its pane say so until it works again. harNES never tells it to go on by itself.
 *
 * TWO WITNESSES, OR NOTHING IS SAID: harNES had written down while it ran that this agent was at work (the board is saved as
 * a turn starts and as it ends), and its chat stops in the middle of a turn of that run, with nothing in it from later.
 * A real one missed is acceptable, a false one is not: a chat that ends in a notice, went on elsewhere, is held by another
 * program, is not the one the pane was on (/clear), or does not answer in time says nothing.
 */

import type { TranscriptEntry } from './transcript'

/** `end`: the last entry of its chat then; another one since, and it went on. `seen`: its owner opened it, put it away or dismissed the line. `many`: so many were cut off together that one line says it for all. */
export interface CutOff { at: number; end: number; seen?: true; many?: true }

/** How a chat ends: `open` in the middle of a turn. `other`: finished, stopped with Esc, an error, a question to the owner, a notice. */
export type ChatEnd = { at: number; how: 'open' | 'other' }

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)
/** Tools that put a question to the owner. */
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode'])
/** Who a prompt that starts a turn is from: its owner, or another agent. Older chats do not say. */
const WRITERS = new Set<unknown>([undefined, 'human', 'peer'])
/** What no owner wrote: Claude Code's note of an Esc, and a notice. */
const ENDS = ['[Request interrupted by user', '<task-notification>', '<system-reminder>']
/** What the owner's own slash and shell commands leave: no turn. */
const LOCAL = ['<local-command', '<command-name>', '<command-message>', '<bash-']

/** The end of Claude Code's record of a chat. Null: nothing here to go by. */
export function chatEnd(entries: readonly TranscriptEntry[]): ChatEnd | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!
    const m = obj(e['message'])
    if (e['isSidechain'] === true || (e.type !== 'assistant' && e.type !== 'user') || !m) continue
    const parts = Array.isArray(m['content']) ? m['content'].map(obj) : []
    const text = (typeof m['content'] === 'string' ? m['content'] : parts.map((b) => (b?.['type'] === 'text' ? String(b['text'] ?? '') : '')).join('\n')).trimStart()
    const result = parts.some((b) => b?.['type'] === 'tool_result')
    if (e.type === 'user' && !result && (LOCAL.some((p) => text.startsWith(p)) || e['isMeta'] === true)) continue
    const at = typeof e['timestamp'] === 'string' ? Date.parse(e['timestamp']) : NaN
    if (!Number.isFinite(at)) return null
    const calls = parts.filter((b) => b?.['type'] === 'tool_use')
    const open = e.type === 'assistant'
      ? calls.length > 0 && !calls.some((b) => ASKS.has(String(b!['name'])))
      // A notice may have begun no turn, and an Esc ends one.
      : result || !(e['isCompactSummary'] === true || !WRITERS.has(obj(e['origin'])?.['kind']) || text === '' || ENDS.some((p) => text.startsWith(p)))
    return { at, how: open ? 'open' : 'other' }
  }
  return null
}

/** The run of harNES that saved the board: when it started, when it last saved, and when it quit. No `closedAt`: it crashed or was killed. */
export interface BoardRun { openedAt: number; savedAt: number; closedAt?: number }

const time = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0

export function cleanBoardRun(v: unknown): BoardRun | undefined {
  const r = obj(v)
  return r && time(r['openedAt']) && time(r['savedAt']) ? { openedAt: r['openedAt'], savedAt: r['savedAt'], ...(time(r['closedAt']) ? { closedAt: r['closedAt'] } : {}) } : undefined
}

export function cleanCutOff(v: unknown): CutOff | undefined {
  const c = obj(v)
  return c && time(c['at']) && time(c['end']) ? { at: c['at'], end: c['end'], ...(c['seen'] === true ? { seen: true } : {}), ...(c['many'] === true ? { many: true } : {}) } : undefined
}

/** `savedAt` moves in these steps, so that it alone does not write the board at every push. */
export const SAVED_STEP_MS = 15_000
/** What an agent writes as it goes down, on top of that step. A later entry was written by somebody else. */
const LAST_WORDS_MS = 5_000

/** What the saved board says of one pane as it was last seen. */
export interface CutOffPane { midTurn?: true; cutOff?: CutOff; diedAt?: number | null }

/** Is there anything to ask its chat about? A board from before this says nothing. */
export const needsChat = (p: CutOffPane, run: BoardRun | undefined): boolean => !!run && !p.diedAt && (p.midTurn === true || p.cutOff !== undefined)

/** WAS IT CUT OFF? One said before stands while its chat still ends where it did. */
export function cutOffOf(p: CutOffPane, run: BoardRun | undefined, end: ChatEnd | null): CutOff | undefined {
  if (!needsChat(p, run) || !end) return undefined
  if (!p.midTurn) return p.cutOff && end.at === p.cutOff.end ? p.cutOff : undefined
  const last = (run!.closedAt ?? run!.savedAt + SAVED_STEP_MS) + LAST_WORDS_MS
  return end.how === 'open' && end.at >= run!.openedAt && end.at <= last ? { at: run!.closedAt ?? end.at, end: end.at } : undefined
}

/** More than this many cut off together say it in one line, and their cards do not go to NEEDS YOU. */
export const CUT_OFF_CARDS = 3

/** "CUT OFF 9:40 AM", another day "CUT OFF DEC 22, 9:40 AM": the card's last line. */
export function cutOffWords(at: number, now: number): string {
  const d = new Date(at)
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s/g, ' ')
  const day = d.toDateString() === new Date(now).toDateString() ? '' : `${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()}, `
  return `CUT OFF ${day}${time}`
}

/** In the pane, over its terminal. */
export const CUT_OFF_SAY = 'This was cut off when harNES quit. Type “continue” to pick up where it left off.'
/** The same where a pane is narrow: the sentence would take the terminal's last lines. */
export const CUT_OFF_SHORT = 'Cut off.'
/** The one line for many. */
export const cutOffManyHead = (n: number): string => `${n} ${n === 1 ? 'AGENT WAS' : 'AGENTS WERE'} CUT OFF`
/** YOUR TURN's words for the same, where it would say ALL CLEAR. */
export const cutOffTurn = (n: number): string => `${n} CUT OFF`
export const CUT_OFF_MANY_SAY = 'They were at work when harNES quit. Their cards say CUT OFF. Open each one and type “continue” to pick up where it left off.'

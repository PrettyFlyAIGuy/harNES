/**
 * WHAT A PERSON READS IN THE QUEST LOG: the word on a row, and the
 * line under it that says how it stands. The stored states and the adapters'
 * own words stay as they are; this is the one place they are put into plain
 * ones, so every kind of quest reads alike. Pure: `now` is passed in.
 */

import type { Mercenary } from '@shared/types'
import { ORPHAN_UNKNOWN } from './orphanIds'

/** The log's own boxes, for quests no pane on the board owns: a gone pane's has its name (core/closedPanes); this is the stored one's word. */
export const PANE_CLOSED = 'CLOSED PANES'
export const UNKNOWN_PANE = 'UNKNOWN PANE'
export const orphanTitle = (id: string): string => (id === ORPHAN_UNKNOWN ? UNKNOWN_PANE : PANE_CLOSED)

/** An ended row that its agent may still pick up. */
export const WAITING_FOR_AGENT = 'WAITING FOR ITS AGENT'
/** Why a finished quest needs somebody. */
export const AGENT_UNAWARE = "Its agent hasn't seen this."
/** In its place when the chat that would say so cannot be read (main/deciding). */
export const CHAT_UNREADABLE = "harNES can't read this chat."

const WORDS: Record<string, string> = {
  DONE: '✓ DONE',
  FAILED: '✗ FAILED',
  KILLED: 'STOPPED',
  IDLE: 'RESTING',
  'LOST CONTACT': 'WENT QUIET',
  'TURN LIMIT': 'RAN OUT OF TURNS',
  // Whose it is, or that it is gone, is no answer to how it ended.
  DETACHED: 'ENDED',
  'OWNER UNKNOWN': 'ENDED',
  GONE: 'ENDED',
}

/** A state's word as people read it, with one mark for each ending: ✓ done, ✗ failed, none for anything else. */
export function plainWord(word: string): string {
  const bare = word.replace(/^[✓✗]\s*/, '')
  return WORDS[bare] ?? bare
}

const two = (n: number): string => String(n).padStart(2, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "17:00", "yesterday at 17:00", "19 Dec at 17:00", in the viewer's own time: after "since". */
export function sinceTime(t: number, now: number): string {
  const d = new Date(t)
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate())
  const today = day(new Date(now))
  if (day(d).getTime() === today.getTime()) return clock
  today.setDate(today.getDate() - 1)
  if (day(d).getTime() === today.getTime()) return `yesterday at ${clock}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]} at ${clock}`
}

/** The same, after a verb: "at 17:00", "yesterday at 17:00", "on 19 Dec at 17:00". */
export function atTime(t: number, now: number): string {
  const s = sinceTime(t, now)
  return /^\d\d:/.test(s) ? `at ${s}` : /^\d/.test(s) ? `on ${s}` : s
}

const known = (t: number | null | undefined): t is number => typeof t === 'number' && Number.isFinite(t) && t > 0

/** How a helper or a job stands, in one line, from what its row proves. Null when its word says it all. */
export function standingLine(m: Mercenary, word: string, now: number): string | null {
  if (m.checkedAt !== undefined) {
    if (m.unconfirmed) return known(m.checkedAt) ? `last seen at work ${atTime(m.checkedAt, now)}, not confirmed since` : 'not confirmed at work'
    // Shown as it was saved, at work or ended, until it is read again.
    if (m.state === 'working' || m.state === 'joined') return known(m.checkedAt) ? `at work when last seen, ${sinceTime(m.checkedAt, now)}. Checking again.` : 'not seen at work yet. Checking its record.'
    return known(m.checkedAt) ? `last checked ${atTime(m.checkedAt, now)}, checking again` : 'checking its record'
  }
  if (m.uncertain && m.owner?.whileShut) return 'ended while harNES was closed'
  if (m.uncertain?.state === 'lost-contact') return known(m.uncertain.since) ? `no word from it since ${sinceTime(m.uncertain.since, now)}` : 'no word from it since harNES last looked'
  if (m.uncertain) return 'how it ended is not on record'
  if (m.stopped?.by === 'harNES') return known(m.stopped.at) ? `stopped when harNES quit ${atTime(m.stopped.at, now)}` : 'stopped when harNES quit'
  if (m.stopped) return known(m.stopped.at) ? `last active ${atTime(m.stopped.at, now)}, then its session closed` : 'its session closed'
  const o = m.outcome
  if (o?.state === 'idle') return known(o.at) ? `resting since ${sinceTime(o.at, now)}` : 'waiting for its next job'
  if (o?.state === 'waiting') return 'waiting on its background work'
  if (o?.state === 'ended-unknown') return known(o.after) ? `last active ${atTime(o.after, now)}, how it ended is not on record` : 'how it ended is not on record'
  const at = known(o?.at) ? ` ${atTime(o.at, now)}` : !o && known(m.finishedAt) ? ` ${atTime(m.finishedAt, now)}` : ''
  switch (word) {
    case '✗ FAILED': return at ? `failed${at}` : null
    case 'STOPPED': if (o?.closed) return `stopped when its pane was closed${at}`
      return at ? `stopped${at}, harNES can't tell by what` : "harNES can't tell what stopped it"
    case 'RAN OUT OF TURNS': return `used all its turns${at}`
  }
  return m.state === 'working' && m.currentTool ? `using ${m.currentTool}` : null
}

/** The last line of a row under NEEDS YOU: what somebody can do about it, or else why it is theirs. */
export function needsLine(word: string, panel: string | null): string {
  return (word === 'WENT QUIET' || word === 'OUTCOME UNKNOWN') && panel ? `Open ${panel} to see how far it got.` : AGENT_UNAWARE
}

/**
 * A Claude background job idle for a while that no evidence says waits for the owner (the jobs feature decides, by restOf). Said on its
 * row under AT WORK, and nowhere counted: such jobs mostly go on by themselves. Short, so that it is never cut: the row
 * holds about 33 characters, fewer in a wide terminal font.
 */
export const QUIET_LINE = 'Quiet. It may need you.'

/** The command that opens a Claude background job, to answer it. Null for any other quest: harNES knows no way to it. */
export function answerCommand(m: Pick<Mercenary, 'agentId'>): string | null {
  const id = /^claude-job:([\w-]+)$/.exec(m.agentId)?.[1]
  return id ? `claude attach ${id}` : null
}

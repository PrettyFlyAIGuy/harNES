/**
 * ONE CODEX RECORD, READ AS IT GROWS (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`).
 *
 * A record is followed line by line from a checkpoint (main/checkpoint.ts), so
 * the facts it has given so far must be small and complete in themselves: this
 * file folds each line into them. Pure.
 *
 * TURNS, NOT FILES. A job is a session (`session_meta.payload.id`); each time it
 * is asked something it runs a turn (`event_msg` `task_started` .. `task_complete`,
 * both carrying `turn_id`). `codex exec resume` adds a turn to an old record, so
 * a job read as done can start working again: a `task_started` clears the earlier
 * turn's answer and end, and only the `task_complete` for the turn now open closes
 * it as done. A `turn_aborted` for it closes it as stopped. A complete for some
 * other turn is old news and changes nothing. (Seen in a real rollout.)
 *
 * THE TITLE is the first thing it was asked, wherever that sits in the file: the
 * first `item_completed` UserMessage. It can come after a line of megabytes, so it is kept
 * in the facts once met, never looked for in a slice.
 */

import { teardownSignalled, type QuestRecord, type Teardown } from '@core/quests'
import { coveringTeardown } from '@core/subagents'

/** A process by pid and birth: never pid alone. */
export interface ProcIdentity {
  pid: number
  birth: number
}

/** How much of the first user message is kept: enough for a title and the report's prompt. */
export const ASKED_KEEP = 4000

export interface TurnFacts {
  /** `turn_id`, when the record carries one (older Codex did not). */
  id: string | null
  startedAt: number | null
  endedAt: number | null
  outcome: 'open' | 'done' | 'aborted'
  /** Why an aborted turn stopped, as Codex words it (`interrupted`). */
  reason: string | null
  /** The turn's own final answer: `task_complete.last_agent_message`, or its final_answer message. */
  answer: string | null
  /**
   * WHERE ITS TEXTS ARE: the byte offsets of the line holding the
   * turn's own request and of the line its answer came from, so RESULT reads
   * them whole from the record on demand. Absent in facts saved before.
   */
  askedAt?: number | null
  answerAt?: number | null
}

export interface RolloutFacts {
  v: 1
  id: string | null
  cwd: string
  startedAt: number | null
  originator: string | null
  provider: string | null
  model: string | null
  effort: string | null
  /** The first user message, up to ASKED_KEEP. */
  asked: string | null
  /** The byte offset of the line it was on. */
  askedAt: number | null
  /** The newest turn; null before any `task_started` (an older record, or one just begun). */
  turn: TurnFacts | null
  /** How many turns have started. */
  turns: number
  /** The last thing it said in the newest turn. */
  lastSaid: string | null
  /** The byte offset of that line. */
  lastSaidAt?: number | null
  /** The last command it ran in the newest turn. */
  lastCommand: string | null
  /** When the newest event the record states happened. */
  lastEventAt: number | null
}

export const newRolloutFacts = (): RolloutFacts => ({
  v: 1, id: null, cwd: '', startedAt: null, originator: null, provider: null, model: null, effort: null,
  asked: null, askedAt: null, turn: null, turns: 0, lastSaid: null, lastCommand: null, lastEventAt: null,
})

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const time = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : null
}

function textOf(content: unknown): string | null {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return null
  const parts = content.map((b) => rec(b)['text']).filter((t): t is string => typeof t === 'string')
  return parts.length ? parts.join('\n') : null
}

/** A checkpoint's facts are these, or the reader starts over. */
export function isRolloutFacts(x: unknown): x is RolloutFacts {
  const o = rec(x)
  return o['v'] === 1 && typeof o['cwd'] === 'string' && typeof o['turns'] === 'number' && (o['turn'] === null || typeof o['turn'] === 'object')
}

/**
 * A line worth parsing, judged from its first bytes: only these kinds say
 * anything here. Most of a record is `response_item` (the model's own traffic,
 * lines of megabytes), never decoded.
 */
export function rolloutLineWanted(head: string): boolean {
  return head.includes('"type":"event_msg"') || head.includes('"type":"session_meta"') || head.includes('"type":"turn_context"')
}

/** Fold one line into the facts. Returns true when anything changed. */
export function absorbRollout(f: RolloutFacts, line: string, offset: number | null = null): boolean {
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(line))
  } catch {
    return false
  }
  const at = time(o['timestamp'])
  const p = rec(o['payload'])
  if (o['type'] === 'session_meta') {
    // A resumed session may restate its header; the first one is the job's.
    if (f.id !== null || !str(p['id'])) return false
    f.id = (p['id'] as string).toLowerCase()
    f.cwd = str(p['cwd']) ?? ''
    f.startedAt = time(p['timestamp']) ?? at
    f.originator = str(p['originator'])
    f.provider = str(p['model_provider'])
    f.lastEventAt = at ?? f.lastEventAt
    return true
  }
  if (o['type'] === 'turn_context') {
    // Both restated per turn: the newest is what it runs on now.
    if (str(p['model'])) f.model = p['model'] as string
    if (str(p['effort'])) f.effort = p['effort'] as string
    return true
  }
  if (o['type'] !== 'event_msg') return false
  if (at !== null) f.lastEventAt = Math.max(f.lastEventAt ?? at, at)
  const kind = p['type']
  const turnId = str(p['turn_id'])
  if (kind === 'task_started') {
    f.turn = { id: turnId, startedAt: at, endedAt: null, outcome: 'open', reason: null, answer: null, askedAt: null, answerAt: null }
    f.turns += 1
    f.lastSaid = null
    f.lastSaidAt = null
    f.lastCommand = null
    return true
  }
  if (kind === 'task_complete' || kind === 'turn_aborted') {
    const t = f.turn
    // No turn opened: an older record, which never said task_started. Its complete closes it.
    if (t === null) {
      f.turn = { id: turnId, startedAt: f.startedAt, endedAt: at, outcome: kind === 'task_complete' ? 'done' : 'aborted', reason: str(p['reason']), answer: null, askedAt: f.askedAt, answerAt: null }
      if (kind === 'task_complete') {
        const own = str(p['last_agent_message'])
        f.turn.answer = own ?? f.lastSaid
        f.turn.answerAt = own ? offset : f.lastSaid ? (f.lastSaidAt ?? null) : null
      }
      return true
    }
    // Some other turn's end, or a second end for this one: old news.
    if (t.outcome !== 'open') return false
    // A named turn closes only on an end that names it: an end with no id says nothing about it.
    if (t.id !== null && t.id !== turnId) return false
    t.endedAt = at
    if (kind === 'task_complete') {
      t.outcome = 'done'
      const own = str(p['last_agent_message'])
      if (own) t.answerAt = offset
      else if (!t.answer && f.lastSaid) t.answerAt = f.lastSaidAt ?? null
      t.answer = own ?? t.answer ?? f.lastSaid
    } else {
      t.outcome = 'aborted'
      t.reason = str(p['reason'])
    }
    return true
  }
  if (kind !== 'item_completed') return false
  const item = rec(p['item'])
  if (item['type'] === 'UserMessage') {
    const said = textOf(item['content'])
    if (!said || !said.trim()) return false
    let changed = false
    // THE TURN'S OWN REQUEST: its first message, where it is (a resumed turn's is not the first turn's).
    const t = f.turn
    if (t && t.outcome === 'open' && t.askedAt == null && (t.id === null || turnId === null || turnId === t.id)) {
      t.askedAt = offset
      changed = true
    }
    if (f.asked === null) {
      f.asked = said.trim().slice(0, ASKED_KEEP)
      f.askedAt = offset
      changed = true
    }
    return changed
  }
  if (item['type'] === 'AgentMessage') {
    const said = textOf(item['content'])
    if (!said) return false
    f.lastSaid = said
    f.lastSaidAt = offset
    if (item['phase'] === 'final_answer' && f.turn && f.turn.outcome === 'open') {
      f.turn.answer = said
      f.turn.answerAt = offset
    }
    return true
  }
  if (item['type'] === 'CommandExecution') {
    const cmd = item['command']
    const parts = Array.isArray(cmd) ? cmd.filter((c): c is string => typeof c === 'string') : []
    // `/bin/zsh -lc "<the command>"`: the command is the last part.
    f.lastCommand = parts.length ? parts[parts.length - 1]! : null
    return true
  }
  return false
}

/** The turn now in force, as an attempt token (core/quests): a new turn is a new attempt. */
export function rolloutAttempt(f: Pick<RolloutFacts, 'turn' | 'turns'>): string {
  return `turn:${f.turn?.id ?? f.turns}`
}

/** The newest turn is still open: nothing has closed it. */
export function turnOpen(f: Pick<RolloutFacts, 'turn'>): boolean {
  return f.turn === null || f.turn.outcome === 'open'
}

/**
 * Who is writing the record, from the process table: `present` (a `codex exec`
 * holds it open), `gone` (two looks since its last write found none), or
 * `unknown` (no look yet, or the process table could not be read).
 */
export type WriterState = 'present' | 'gone' | 'unknown'

/** A job silent this long, open, with no way to ask after its writer, is taken as lost. */
export const SILENT_LOST_MS = 30 * 60_000

export type RolloutState = 'working' | 'done' | 'stopped' | 'lost-contact' | 'outcome-unknown'

/**
 * WHERE THE JOB STANDS. Done only on the open turn's own `task_complete`;
 * stopped on its `turn_aborted`. An open turn is working while its writer
 * lives. A writer gone with no end written is LOST CONTACT when harNES saw it
 * at work, OUTCOME UNKNOWN when it never did (found already over, on a history
 * read): neither is DONE, and neither waits thirty minutes when the process
 * table can say. Without the process table, silence that long is LOST CONTACT.
 */
export function rolloutState(
  f: Pick<RolloutFacts, 'turn'>,
  writer: WriterState,
  /** Its last sign of life: its last write, or a later proof of its writer. */
  lastSignMs: number,
  now: number,
  seenAtWork: boolean,
): RolloutState {
  const t = f.turn
  if (t && t.outcome === 'done') return 'done'
  if (t && t.outcome === 'aborted') return 'stopped'
  if (writer === 'present') return 'working'
  const lost = seenAtWork ? 'lost-contact' : 'outcome-unknown'
  if (writer === 'gone') return lost
  return now - lastSignMs >= SILENT_LOST_MS ? lost : 'working'
}

/**
 * A JOB HARNES'S OWN QUIT CUT OFF: its writer is gone with no end written, a
 * recorded teardown covers the last time the run that quit saw it at work
 * (core/subagents coveringTeardown), that teardown lists this very turn as
 * at work when it began (exactly, by key and turn id, from the feature's own
 * atTeardown), and signalled its writer (core/quests teardownSignalled, by
 * pid and birth). STOPPED at that quit's time, as helpers and shells say
 * it; otherwise it stays LOST CONTACT. Once on the record it stands (core/questFacts).
 */
export function quitStop(
  state: RolloutState,
  prev: Pick<QuestRecord, 'state' | 'attemptId'> | null | undefined,
  attempt: string | null,
  /** When a writer was last proved to hold its record (the previous record's `extra.aliveAt`). */
  lastAlive: number | null,
  teardowns: readonly Teardown[],
  /** The writer last proved to hold it (the previous record's `process`). */
  writer: ProcIdentity | null = null,
  /** Its record key (core/quests questKey). */
  key: string | null = null,
): Teardown | null {
  if (state !== 'lost-contact' || !prev) return null
  if (prev.state !== 'working' || prev.attemptId !== attempt) return null
  const td = coveringTeardown(teardowns, lastAlive)
  // The teardown names this very turn: no record-only or attempt-less entry stands for it.
  if (!td || key === null || attempt === null || !td.covered?.some((c) => c.key === key && c.attempt === attempt)) return null
  return teardownSignalled(td, writer) ? td : null
}

/**
 * A TEXT READ WHOLE FROM ONE LINE OF A RECORD, checked to be what
 * the facts said was there: the turn's request (a `UserMessage`), or its
 * answer (`task_complete.last_agent_message` or an `AgentMessage`), of that
 * turn when the line names one. Null when the line is not that: the record
 * changed under the offset, and the caller reads the record again.
 */
export function textAtLine(line: string, want: 'asked' | 'answer', turnId: string | null): string | null {
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(line))
  } catch {
    return null
  }
  if (o['type'] !== 'event_msg') return null
  const p = rec(o['payload'])
  const lineTurn = str(p['turn_id'])
  if (turnId !== null && lineTurn !== null && lineTurn !== turnId) return null
  if (want === 'answer' && p['type'] === 'task_complete') return str(p['last_agent_message'])
  if (p['type'] !== 'item_completed') return null
  const item = rec(p['item'])
  if (item['type'] !== (want === 'asked' ? 'UserMessage' : 'AgentMessage')) return null
  const said = textOf(item['content'])
  if (!said) return null
  return want === 'asked' ? said.trim() || null : said
}

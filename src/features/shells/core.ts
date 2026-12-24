/**
 * BACKGROUND SHELLS: the commands a pane's agent, or one of its helpers, leaves
 * running.
 *
 * Claude Code can start a command in the background (Bash with
 * `run_in_background`, or a foreground command moved there when it outlives its
 * timeout), go idle and wait for it. A shell is a command, not an agent: no
 * model, no tokens, no answer, only output and an exit status. They are
 * frequent and most finish fine, so one that finished cleanly is never listed.
 *
 * Pure here: reading the transcript lines that matter, and deciding what state
 * each shell is in from the evidence main collects. The rules,
 * in short:
 *
 *  START  a Bash result naming `backgroundTaskId`, in the pane's transcript or
 *         in any of its helpers' transcripts, joined to its `tool_use` by id.
 *         A Monitor result (`taskId` and `timeoutMs`) starts a MONITOR: a
 *         watcher command Claude Code runs and reads, listed the same way.
 *         A Workflow result (`taskType: local_workflow`, a `w` task id) starts
 *         a WORKFLOW: a script Claude Code runs in its own process, hiring
 *         agents of its own (their records are under the workflow's own
 *         folder, `subagents/workflows/<run>`, and are the workflow's: one
 *         row, never a helper row each).
 *  END    only with proof: a terminal notice from its producer (never a quote
 *         of one in a tool's output or in prose), a successful TaskStop, the
 *         output's own end mark with no process holding the file to write, or
 *         for a monitor its producer's expiry notice (never inferred from
 *         its process gone near its time: that is OUTCOME UNKNOWN).
 *  ALIVE  a process holding the output to write (wherever it now lives), the
 *         output growing while watched, a launch read as it happened, for
 *         a monitor its own process under the pane's agent, and for a
 *         workflow the agent process that launched it (it runs inside it)
 *         or a write to its own folder while watched.
 *  OTHERWISE it is not guessed: LOST CONTACT when harNES saw it alive and now
 *         nothing writes to it, OUTCOME UNKNOWN when it never did.
 */

import type { Mercenary } from '@shared/types'
import { runsCommand, simpleArgs } from '@core/runsCommand'
import { cleanRecords, newRecord, questKey, stoppedWithSession, teardownSignalled, type QuestRecord, type QuestState, type Teardown } from '@core/quests'
import { CLOSE_GRACE_MS, PANE_CLOSED_CAUSE, SESSION_ENDED_CAUSE, TERMINATED, endStands } from '@core/questFacts'
import { atTime, sinceTime } from '@core/questPlain'
import { queueDelivery } from '@core/delivery'
import { QUEST_FRESH_MS } from '@core/questView'
import { outerTimeLimitOf, reachedLimit } from './limit'

export const SHELLS_KEY = 'shells'

/** A resolved shell (proven end) is listed this long after that end, then forgotten. */
export const RECENT_MS = 24 * 60 * 60_000
/** How old a proof of life may be and still count as one (main looks again well within it). */
export const ALIVE_MS = 4 * 60_000
/** A notice that harNES's own quit stopped a shell lands this soon after the recorded quit. */
export const QUIT_GRACE_MS = 60_000
/**
 * A monitor this far past its time with no word of its end and no fresh
 * proof of life is no longer RUNNING: Claude Code ends every monitor at its
 * time, so either its end was never written or its process outlived its
 * session. Without a proven end it is OUTCOME UNKNOWN, and leaves the log
 * RECENT_MS after its deadline (never TIME LIMIT on the clock alone).
 */
export const MONITOR_LATE_MS = 10 * 60_000
/** How many Bash calls are remembered while waiting to hear whether they went to the background. */
const PENDING_MAX = 512
/**
 * How many notices for not-yet-known shells a book keeps. A session's own chat is read before most of its helpers'
 * (main readTrack), so all of their notices wait here for the launches: 2,624 in the owner's biggest chat (2026-12-23).
 */
const UNPLACED_MAX = 20_000
/** How many ended shells a book remembers by id, so a replayed launch cannot bring one back. */
const ENDED_MAX = 20_000

/** A background shell's id: `b` and letters or digits. A helper's id never starts with `b`. */
const SHELL_ID = /^b[a-z0-9]{1,15}$/
/** A workflow's task id: `w` and letters or digits (wz4demo7c). */
const WORKFLOW_ID = /^w[a-z0-9]{1,15}$/
/** Any task id this feature lists: a notice or stop for one not yet known is kept for it. */
const TASK_ID = /^[bw][a-z0-9]{1,15}$/

/** `done`: a workflow that completed (a shell that did is forgotten). */
export type ShellState = 'running' | 'done' | 'stopped' | 'failed' | 'time-limit' | 'ended' | 'lost-contact' | 'outcome-unknown'

/** Why a shell is not running, as data: the window words it and formats the time. */
/** A process as a teardown names it: pid and birth (epoch ms, to the second). */
export interface ProcId {
  pid: number
  birth: number
}

/** What a task is: a background Bash command, a Monitor watcher, or a Workflow run. */
export type TaskKind = 'shell' | 'monitor' | 'workflow'

export type ShellReason =
  /** A restart took it. `harNES`: only when a recorded harNES quit covers its end. */
  /**
   * `at`: when a record proves it ended (a teardown, or an earlier failure or
   * kill notice). With none, `after`: the last proof of life harNES saw, the
   * most that is known (the orphan notice says only that it did not
   * outlive its session, not when).
   */
  | { kind: 'restart'; by: 'harNES' | 'session'; at: number | null; after?: number | null }
  | { kind: 'exit'; code: number | null }
  | { kind: 'stopped' }
  /** Stopped on purpose: the agent's own TaskStop (`by: 'agent'`), or a `killed` notice. */
  /** `code`: it ended by a signal (exit 143, 144) while its agent's own kill call was open (agentKill), not by TaskStop. */
  | { kind: 'killed'; by: 'agent' | null; code?: number }
  /** Its own outer `timeout` fired: exit 124 about that long after it started. A monitor's expiry has no code. */
  | { kind: 'time-limit'; limit: string; code: number | null }
  /** The output says it exited while detached from Claude Code; how is not known. */
  | { kind: 'detached' }
  /** The owner closed its pane while it ran, and nothing says it went on. */
  | { kind: 'closed'; at: number }
  /** Seen alive by harNES; now nothing writes to its output and nothing said how it ended. */
  | { kind: 'lost'; since: number | null }
  /** Never seen alive by harNES, and nothing on record says how it ended. */
  | { kind: 'unknown' }

interface Notice {
  status: string
  exitCode: number | null
  at: number | null
  /** Named in the notice Claude Code writes after a restart for shells it lost track of. */
  orphan: boolean
  /** For an orphan: when the failure written as the old process went was, if one was. */
  diedAt?: number | null
  /** `stop`: the result of the agent's TaskStop on this shell, not a notice. */
  from?: 'stop'
  /** The call the notice names (`<tool-use-id>`): it must be this shell's launch when both are known. */
  toolUseId?: string | null
  /**
   * WHEN IT REACHED THE AGENT THAT LAUNCHED IT: the delivered
   * row's own time (a `task-notification` user or system row), never the
   * enqueue's. Null or absent: read only as queued. Kept when the same notice
   * is read again (offer). The receipt the quest log goes by (shellReceipt).
   */
  deliveredAt?: number | null
  /** `deliveredAt` is from the helper's own copy, which carries the time it was queued: a receipt with its own time replaces it. */
  copied?: true
}

/** The end mark Claude Code writes as the output file's last line. */
export interface Trailer {
  status: 'completed' | 'failed' | 'killed' | 'detached'
  exitCode: number | null
  /** The output's last write when it was read: when the mark was written. */
  at: number | null
}

/** One shell as its transcripts and main's looks tell it. */
export interface ShellRecord {
  id: string
  toolUseId: string
  description: string
  command: string
  /** Characters of the command a saved record left out: its launch, read again, gives it whole. */
  commandCut?: number
  startedAt: number | null
  outputFile: string | null
  notice: Notice | null
  /** The helper whose transcript launched it (its agent id); null: the pane's own agent. */
  helper: string | null
  /** That helper's own description, when its record says. */
  helperName: string | null
  trailer: Trailer | null
  /** The latest proof of life: a writer seen, the output written while watched, a launch read live. */
  aliveAt: number | null
  /**
   * The latest successful look AT THIS TASK that found no process holding its
   * output to write (or, for a monitor or workflow, its own process gone).
   * Only a look that worked sets it: a failed look is never evidence of absence.
   */
  noWriterAt: number | null
  /**
   * When a long run of FAILED looks left it with no proof either way (main
   * failedProbe): no proof of life, and no proof of death either. It never
   * lets an end mark end it, never dates an end, and the task is looked at
   * again on a schedule. Absent: none.
   */
  probeFailedAt?: number | null
  /**
   * Its outer `timeout` said it fired (`timeout -v`: "timeout: sending signal
   * TERM to command ..." in its output): the wrapper's own word that the
   * limit ended it (limit.ts). Absent: not seen.
   */
  limitFired?: boolean
  /** A background command, or a Monitor watcher. */
  kind: TaskKind
  /** A monitor's own limit, from its launch result; null for a shell or a persistent monitor. */
  timeoutMs: number | null
  /** When the launch's result was written: a monitor's process is born between the call and this. */
  launchedAt: number | null
  /** The processes last verified as it (pid and birth): what a teardown must have signalled to have stopped it. */
  procs: ProcId[]
  /** A workflow's own folder (its agents' records): written to while it runs. Null for a shell or monitor. */
  workDir: string | null
  /** Put back from its output file because its producer named it (recoverShell): its identity. Absent: not that way. */
  named?: boolean
  /**
   * THE OUTPUT FILE'S FINAL WRITE (the moment its end mark was written), read
   * for an exit 124 under an outer `timeout` once its end is known: the end
   * time the limit is tested against. Null: the file is gone (the notice's
   * time is used). Absent: not looked at yet.
   */
  outputEndAt?: number | null
  /**
   * TIME LIMIT, AS FIRST PROVED: the limit as written and the end it
   * was tested against (the output file's final write, or with the wrapper's
   * own `timeout -v` line, the end on record), saved with the record when the
   * proof was first made. Claude Code deletes output files, so once proved it
   * is read from here, never proved again from the notice's time. Absent: not
   * proved (yet).
   */
  timeLimit?: { limit: string; endAt: number | null }
  /**
   * FIRST SEEN UNDER A GUESSED BINDING: the transcript it was read
   * from was only a guess for its candidate pane when harNES first listed it.
   * It stays OWNER UNKNOWN until that binding is proved, whatever becomes of
   * the watcher that read it. Absent: not so.
   */
  ownerGuess?: boolean
  /**
   * ITS OWN AGENT KILLED IT: it ended by a signal while a Bash
   * call of the agent that launched it, one that runs `kill`, `pkill` or
   * `killall`, was still open (settleKills). Set once, saved with the record.
   */
  agentKill?: boolean
  /** That verdict is an older KILL_RULE's, not found again yet (settleOldKill). */
  killOld?: boolean
  /**
   * WHEN HARNES FIRST SAW IT ENDED (core/quests settleFacts), for an end no
   * record times. Kept with it, dropped if it proves to be running after all.
   */
  endSeenAt?: number
  /**
   * STOPPED BY A HARNES QUIT, as its record says (core/questFacts): the quit's
   * own list is kept for the last few quits only, so once it named this
   * command that is read from here. Absent: not so, or not saved yet.
   */
  quit?: { at: number; endedAt: number | null; code: number | null }
  /** The Codex jobs its output named (claimIdsIn), read once while the output was there. Absent: not read yet. */
  jobs?: string[]
  /** When the owner closed its pane, it being at work then (core/questFacts PANE_CLOSED_CAUSE). Absent: not so. */
  closedAt?: number
  /** A look of harNES's own found it at work, or it was read as it was launched. Absent: known from the log alone. */
  watched?: boolean
  /** When the lead stopped the helper that ran it, it being at work then (settleLeadStop). */
  leadStop?: number
  /** The session that launched it. Absent: not said yet. */
  session?: string
}

/**
 * A Bash call waiting for its answer, or a foreground one answered. `kill`: it runs a kill, for this launcher (`helper`,
 * null the pane's own agent). `task`: that call went to the background, so its answer is not its end; the task's is.
 */
export interface PendingCall {
  description: string
  command: string
  at: number | null
  tool?: 'Monitor' | 'Workflow'
  answeredAt?: number | null
  kill?: boolean
  helper?: string | null
  task?: string
}

/** Did this answered kill call run? A refused or cancelled call stopped nothing; one that ended with an error code did run. */
function callRan(result: Record<string, unknown>): boolean {
  return result['is_error'] !== true || /^\s*(?:Error:\s*)?(?:Exit code -?\d+|Command timed out)\b/.test(resultText(result['content']))
}

/** Everything read from one session's transcripts so far. Grows only by `absorb`. */
export interface ShellBook {
  /** Bash calls not yet answered, by tool-use id: the next result says if they went to the background. */
  pending: Map<string, PendingCall>
  shells: Map<string, ShellRecord>
  /**
   * Notices and stops for ids not (yet) in `shells`: a shell whose launch is in
   * a helper's transcript not read that far yet, or one put back later from
   * its output file or a saved record.
   */
  unplaced: Map<string, ShellRecord>
  /** Shells that ended and were forgotten, by id, with when: never brought back by a replay. */
  ended: Map<string, number>
  /** The kill calls not yet answered, by tool-use id: their answers are read whatever shape they come in (mayMatter). */
  kills: Set<string>
}

export const newBook = (): ShellBook => ({ pending: new Map(), shells: new Map(), unplaced: new Map(), ended: new Map(), kills: new Set() })

const blank = (id: string): ShellRecord => ({
  id, toolUseId: '', description: 'Background command', command: '', startedAt: null, outputFile: null, notice: null,
  helper: null, helperName: null, trailer: null, aliveAt: null, noWriterAt: null, kind: 'shell', timeoutMs: null, launchedAt: null, procs: [], workDir: null,
})

/** The holder for an unknown id's notices, made on first need. */
function unplacedFor(book: ShellBook, id: string): ShellRecord {
  let s = book.unplaced.get(id)
  if (!s) {
    s = { ...blank(id), ...(WORKFLOW_ID.test(id) ? { kind: 'workflow' as const, description: 'Workflow' } : {}) }
    book.unplaced.set(id, s)
    if (book.unplaced.size > UNPLACED_MAX) book.unplaced.delete(book.unplaced.keys().next().value!)
  }
  return s
}

/** A shell is forgotten: it ended (when, if known) and will not come back from a replay. */
export function forget(book: ShellBook, id: string, at: number | null): void {
  book.shells.delete(id)
  book.unplaced.delete(id)
  book.ended.set(id, at ?? 0)
  if (book.ended.size > ENDED_MAX) book.ended.delete(book.ended.keys().next().value!)
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const time = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN
  return Number.isFinite(t) ? t : null
}

/**
 * A FORK'S LAUNCH ROW: a user row with the fork call's result and a
 * text part that opens with `<fork-boilerplate>`. An inline fork's record
 * begins with its parent's transcript copied in; its own rows start at its
 * last such row (a `fork-context-ref` fork has it on line 3 and copies
 * nothing). Returns the row's time (null when it has none), or undefined for
 * any other line.
 */
export function forkLaunchAt(line: string): number | null | undefined {
  if (!line.includes('<fork-boilerplate>') || !line.includes('"user"')) return undefined
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(line))
  } catch {
    return undefined
  }
  if (o['type'] !== 'user') return undefined
  const content = rec(o['message'])['content']
  if (!Array.isArray(content)) return undefined
  const launch = content.some((b) => { const r = rec(b); return r['type'] === 'text' && typeof r['text'] === 'string' && r['text'].trimStart().startsWith('<fork-boilerplate>') })
  return launch ? time(o['timestamp']) : undefined
}

/** The plain text of a tool result's content: the launch result says where its output goes. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (typeof rec(b)['text'] === 'string' ? (rec(b)['text'] as string) : '')).join('\n')
}

/**
 * THE TEXT OF A PRODUCER'S NOTICE ROW, or null when the row is not one.
 *
 * Claude Code writes a notice twice or more where it counts: queued (a
 * `queue-operation` enqueue whose content IS the envelope) and delivered (a
 * user or system row whose `origin.kind` is `task-notification`; in a helper's
 * transcript the envelope follows a fixed preamble), or taken off the queue
 * into the agent's running turn (core/delivery). A HELPER'S OWN FILE
 * may hold the only word of its command's end: an attachment, as it was put into
 * the helper's context (`queued_command`, Claude Code's own origin). Nothing else is a notice:
 * not any other queue removal, attachment or request copy, and never a tool
 * result or ordinary prose that quotes one (a helper's Bash output once carried the markup of an
 * older failure).
 */
function noticeText(o: Record<string, unknown>): string | null {
  const type = o['type']
  if (type === 'queue-operation') {
    // Off the queue and into the agent's turn: the same notice, delivered (core/delivery).
    const got = queueDelivery(o)
    if (got) return got.content
    if (o['operation'] !== 'enqueue') return null
    const c = str(o['content'])
    return c !== null && c.trimStart().startsWith('<task-notification>') ? c : null
  }
  if (type === 'attachment' && o['isSidechain'] === true) {
    const a = rec(o['attachment'])
    const c = str(a['prompt'])
    return a['type'] === 'queued_command' && a['commandMode'] === 'task-notification' && rec(a['origin'])['kind'] === 'task-notification' && c?.trimStart().startsWith('<task-notification>') ? c : null
  }
  if (type !== 'user' && type !== 'system') return null
  if (rec(o['origin'])['kind'] !== 'task-notification') return null
  const content = rec(o['message'])['content'] ?? o['content']
  if (typeof content === 'string') return content
  // Plain text blocks only: a tool result inside is a tool's output, whoever's row it rides in.
  if (!Array.isArray(content)) return null
  return content.map((b) => (rec(b)['type'] === 'text' && typeof rec(b)['text'] === 'string' ? (rec(b)['text'] as string) : '')).join('\n')
}

/** The start of TaskStop's result when it stopped something. Its `task_id` names what. */
const STOPPED_TEXT = 'Successfully stopped task'

/** A line worth parsing at all. Most of a transcript is neither, and JSON.parse is the cost. */
export function mayMatter(line: string, book?: Pick<ShellBook, 'kills'>): boolean {
  // The answer to a kill call, whatever shape it came in: an error's row has no result object to know it by.
  if (book) for (const id of book.kills) if (line.includes(id)) return true
  // `"interrupted"`: a Bash call's result, read for when a foreground call was answered (foregroundOutput).
  return line.includes('"Bash"') || line.includes('"Monitor"') || line.includes('"Workflow"') || line.includes('local_workflow') || line.includes('backgroundTaskId') || line.includes('"interrupted"') || line.includes('timeoutMs') || line.includes('<task-notification>') || line.includes(STOPPED_TEXT) || line.includes('"task_status"')
}

const NOTICE = /<task-notification>([\s\S]*?)<\/task-notification>/g
/** The statuses that end a task. Anything else (a Monitor event has none) changes no state. */
const TERMINAL: ReadonlySet<string> = new Set(['completed', 'failed', 'killed', 'stopped'])
/** "… failed with exit code 144", "Monitor "…" script failed (exit 255)": at the summary's end, after any quoted description. */
const EXIT = /(?:exit code|\(exit) (-?\d+)\)?\s*$/i
/** `Background command "…" completed`: the description, when the launch was not read. Greedy: a command can carry quotes of its own. */
const NAMED = /Background command "([\s\S]*)"/

/** The longest title taken from a command or a notice's summary; past it, cut and marked. */
export const TITLE_MAX = 120

/**
 * A TITLE FROM A COMMAND (a call with no description, or a notice's summary):
 * its first line, up to TITLE_MAX. Anything left out (the rest of a long line,
 * or the lines after the first) is marked with an ellipsis, so a cut title
 * never reads as whole (helpers'
 * foreground calls moved to the background at their 120 s timeout, titled by
 * their commands cut at 120 characters with nothing to show it).
 */
export function commandTitle(command: string): string {
  const text = command.trim()
  const first = text.split('\n')[0]!.trimEnd()
  if (first.length > TITLE_MAX) {
    const head = first.slice(0, TITLE_MAX - 1)
    const word = head.lastIndexOf(' ')
    return `${(word >= TITLE_MAX - 40 ? head.slice(0, word) : head).trimEnd()}\u2026`
  }
  return first.length < text.length ? `${first}\u2026` : first
}

/** A notice's summary text as written: markup characters come escaped. */
const unescapeXml = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
/** `Dynamic workflow "…" completed`, `Background workflow "…" (run …) didn't finish`: a workflow's summary. */
const NAMED_WORKFLOW = /(?:Dynamic|Background) workflow "([^"]*)"/
/** "Background shell command didn't finish before the previous session ended". */
const ORPHANED = /didn.t finish before the previous session ended/
/** A Monitor's own expiry, as Claude Code words its last event. */
const EXPIRED = /^\s*\[Monitor expired after\b/

/** One envelope's fields. Identity is read from its head, before any summary, note, result or event. */
interface Envelope {
  ids: string[]
  toolUseId: string | null
  status: string | null
  summary: string
  event: string | null
}

function envelopesIn(text: string): Envelope[] {
  const out: Envelope[] = []
  for (const m of text.matchAll(NOTICE)) {
    const block = m[1]!
    const cut = block.search(/<summary>|<note>|<result>|<event>/)
    const head = cut >= 0 ? block.slice(0, cut) : block
    out.push({
      ids: [...head.matchAll(/<task-id>\s*([^<\s]+)\s*<\/task-id>/g)].map((x) => x[1]!),
      toolUseId: /<tool-use-id>\s*([^<\s]+)\s*<\/tool-use-id>/.exec(head)?.[1] ?? null,
      status: /<status>\s*(\w+)\s*<\/status>/.exec(head)?.[1] ?? null,
      summary: /<summary>([\s\S]*?)<\/summary>/.exec(block)?.[1] ?? '',
      event: /<event>([\s\S]*?)<\/event>/.exec(block)?.[1] ?? null,
    })
  }
  return out
}

/** The notice names another call than this task's launch: not about this task. */
const otherCall = (s: ShellRecord, n: Notice): boolean => !!(n.toolUseId && s.toolUseId && n.toolUseId !== s.toolUseId)

/** The order of authority between two notices for one shell. See absorb. */
function weight(n: Notice): number {
  if (n.status === 'completed') return 2
  // A stop on purpose outranks the failure (exit 143) the killed process may write after it.
  if (n.orphan || n.from === 'stop' || n.status === 'killed' || n.status === 'expired') return 1
  return 0
}

/** Take a notice for one shell, by the order of authority (see absorb). Returns true when it was taken. */
function offer(s: ShellRecord, notice: Notice, summary = ''): boolean {
  if (otherCall(s, notice)) return false
  // ONE NOTICE, WRITTEN TWICE (queued, then delivered): an older Claude Code
  // wrote no `sentAtMs` on the delivery, which can come hours later (a workflow's came five
  // hours on). The same
  // envelope is one event, at its earliest time.
  const n0 = s.notice
  if (n0 && !n0.from && !notice.from && n0.status === notice.status && n0.exitCode === notice.exitCode && n0.orphan === notice.orphan && (n0.toolUseId ?? null) === (notice.toolUseId ?? null)) {
    let next = n0
    if (notice.at !== null && (n0.at === null || notice.at < n0.at)) next = { ...next, at: notice.at }
    // ITS DELIVERY IS KEPT: the first one read.
    const d = notice.deliveredAt ?? null
    const better = next.deliveredAt == null || (next.copied === notice.copied ? d !== null && d < next.deliveredAt : next.copied === true)
    if (d !== null && better) next = { ...next, deliveredAt: d, copied: notice.copied }
    if (next === n0) return false
    s.notice = next
    return true
  }
  const at = notice.at
  if (s.notice && (weight(s.notice) > weight(notice) || (weight(s.notice) === weight(notice) && (s.notice.at ?? 0) > (at ?? 0)))) return false
  if (s.notice && weight(s.notice) === weight(notice) && s.notice.at === at && s.notice.status === notice.status && s.notice.exitCode === notice.exitCode) return false
  // The failure the old process wrote as it went is when the shell really stopped.
  // The same notice is written twice (queued, then delivered), so it is carried over.
  // So is a `killed` notice written as the old session went.
  const died = s.notice?.orphan ? (s.notice.diedAt ?? null) : s.notice?.status === 'failed' || (s.notice?.status === 'killed' && !s.notice.from) ? s.notice.at : null
  s.notice = notice.orphan && died !== null ? { ...notice, diedAt: died } : notice
  if (s.description === 'Background command') {
    const named = NAMED.exec(summary)?.[1]
    if (named !== undefined && named.trim()) s.description = commandTitle(unescapeXml(named))
  }
  if (s.description === 'Workflow') s.description = NAMED_WORKFLOW.exec(summary)?.[1] ?? s.description
  return true
}

/** The bodies of heredocs: text a command writes, not what it runs. */
const HEREDOC_BODY = /<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1(?=\s|$)/g
/** `kill`, `pkill` or `killall` where a command stands (also after `xargs`), `kill -0` aside: that only asks. */
const KILL_CALL = /(?:^|[;&|(){}\n`]|\b(?:then|do|else|xargs|sudo|exec|env|command)\b[^\n;&|]{0,40}?)\s*(?:\/bin\/|\/usr\/bin\/)?(?:kill(?!\s+-0\b)|pkill|killall)(?=\s|$)/
const QUOTED = /'([^']*)'|"((?:[^"\\]|\\.)*)"/g
/** What runs its quoted argument as a command: `ssh host '…'`, `bash -c "…"`, `eval "…"`. */
const RUNS_QUOTED = /(?:\b(?:ssh|eval)\b[^;&|\n]*|\s-[a-z]*c\s*)$/

/** Does this command run a kill? Quoted text is a word (a commit message, a pattern), unless something there runs it. */
export function runsKill(command: string): boolean {
  if (!command.includes('kill')) return false
  const text = command.replace(HEREDOC_BODY, '')
  return KILL_CALL.test(text.replace(QUOTED, (_all, one: string | undefined, two: string | undefined, at: number) => (RUNS_QUOTED.test(text.slice(0, at)) ? `;${one ?? two ?? ''};` : ' _ ')))
}

/** One simple command of a line, its words unquoted. `asked`: a word that was quoted whole (what `ssh`, `bash -c` and `eval` run). */
interface Simple { words: string[]; quoted: Set<number> }

/** A shell line as the simple commands in it: quotes hold together what they enclose, and separate nothing. */
function simpleCommands(line: string): Simple[] {
  const out: Simple[] = []
  let cur: Simple = { words: [], quoted: new Set() }
  let word = ''
  let open = false
  let wasQuoted = false
  const endWord = () => {
    if (open) {
      if (wasQuoted) cur.quoted.add(cur.words.length)
      cur.words.push(word)
    }
    word = ''
    open = wasQuoted = false
  }
  const endCommand = () => {
    endWord()
    if (cur.words.length) out.push(cur)
    cur = { words: [], quoted: new Set() }
  }
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === "'" || ch === '"') {
      open = wasQuoted = true
      // Between double quotes a backslash keeps the next one from ending them.
      for (i += 1; i < line.length && line[i] !== ch; i++) word += ch === '"' && line[i] === '\\' && i + 1 < line.length ? line[++i]! : line[i]!
    // A comment runs to the end of its line.
    } else if (ch === '#' && !open) {
      while (i + 1 < line.length && line[i + 1] !== '\n') i += 1
    } else if (ch === '\\' && i + 1 < line.length) {
      word += line[++i]!
      open = true
    } else if (/\s/.test(ch) && ch !== '\n') endWord()
    // `2>&1` and `>&2` are of the word they stand in, not the end of a command.
    else if (ch === '&' && /[<>]$/.test(word)) word += ch
    else if (/[;&|\n(){}`]/.test(ch)) endCommand()
    else {
      word += ch
      open = true
    }
  }
  endCommand()
  return out
}

/** Words that stand before a command and run it. */
const LEADS: ReadonlySet<string> = new Set(['sudo', 'exec', 'env', 'command', 'nohup', 'time', 'then', 'do', 'else', 'if', 'while', 'until', '!'])
/** pkill's options that take a value in the next word. */
const PKILL_VALUE = /^-[PgGtuUFsd]$/

/**
 * DOES THIS KILL NAME THIS COMMAND? It must be the kill's own target: the pid
 * (or process group) of a process verified as it, or a pattern its own command
 * line matches. What is only asked about (`kill -0`), only spoken of (in
 * quotes, a commit message), worked out as it ran (`kill $PID`), or matches
 * nothing of it, ties it to nothing: some kill was open, and whose end it was
 * is not known.
 */
export function killNames(command: string, s: Pick<ShellRecord, 'command' | 'procs'>, depth = 0): boolean {
  if (depth > 3) return false
  const isIts = (pid: number) => s.procs.some((p) => p.pid === pid)
  const programs = s.command.split(/[\s;&|()'"]+/).map((w) => w.slice(w.lastIndexOf('/') + 1)).filter(Boolean)
  for (const { words, quoted } of simpleCommands(command.replace(HEREDOC_BODY, ''))) {
    let i = 0
    while (i < words.length && !quoted.has(i) && (LEADS.has(words[i]!) || /^\w+=/.test(words[i]!) || (i > 0 && words[i]!.startsWith('-')))) i += 1
    const name = (words[i] ?? '').replace(/^.*\//, '')
    const args = words.slice(i + 1)
    // What another shell is given to run. Not `ssh`: that kills on another machine.
    if (name === 'eval' || (/^(?:ba|z|da|k)?sh$/.test(name) && args.some((x) => /^-[a-z]*c$/.test(x)))) {
      if (words.some((w, at) => at > i && quoted.has(at) && killNames(w, s, depth + 1))) return true
      continue
    }
    if (name === 'kill') {
      const targets: number[] = []
      let signal: string | null = null
      let rest = false
      for (let k = 0; k < args.length; k++) {
        const x = args[k]!
        if (/[<>]/.test(x)) break
        if (!rest && x === '--') rest = true
        else if (!rest && (x === '-s' || x === '-n')) signal = args[++k] ?? ''
        // The first option is the signal; a negative number after it is a process group.
        else if (!rest && signal === null && targets.length === 0 && /^-\w+$/.test(x)) signal = x.slice(1)
        else if (/^-?\d+$/.test(x)) targets.push(Math.abs(Number(x)))
      }
      if (signal !== '0' && signal !== 'l' && targets.some(isIts)) return true
      continue
    }
    if (name !== 'pkill' && name !== 'killall') continue
    let whole = false
    let asks = false
    let pattern: string | null = null
    for (let k = 0; k < args.length && pattern === null; k++) {
      const x = args[k]!
      if (/^\d*[<>]/.test(x)) break
      if (name === 'pkill' && PKILL_VALUE.test(x) || x === '--signal') k += 1
      else if (x.startsWith('-') && !quoted.has(i + 1 + k)) {
        if (x === '-0') asks = true
        if (/^-[a-z]*f[a-z]*$/.test(x)) whole = true
      } else pattern = x
    }
    if (asks || pattern === null || pattern.length < 2 || pattern.includes('$')) continue
    if (name === 'killall') {
      if (programs.includes(pattern)) return true
      continue
    }
    const text = whole ? [s.command] : programs
    try {
      const re = new RegExp(pattern)
      if (text.some((t) => re.test(t))) return true
    } catch {
      if (text.some((t) => t.includes(pattern!))) return true
    }
  }
  return false
}

/**
 * THE KILL RULE'S VERSION, saved with each verdict it gave (`extra.killRule`).
 * Raise it when the rule changes: a verdict of an older one is judged again,
 * once, when its session has been read to its end (`killOld`, settleOldKill).
 */
// 3: only a kill that names the command (killNames), not any kill open as it ended.
// 4: the command must be the kill's own target, not something its line mentions.
export const KILL_RULE = 4

/** How long after a kill call went to the background it is still taken for the one that ended a command it names, its own end not on record. */
const KILL_TASK_MS = 10 * 60_000

/** Claude Code stamps an end just after the process went: a kill answered this shortly before the stamp was still open at the end. */
const KILL_SLACK_MS = 1_000

/**
 * WHO SENT THE SIGNAL. An exit of 143 or 144 says a SIGTERM ended
 * the command (143: the program inside it; 144: the shell Claude Code wraps it
 * in, tested on 2.1.354), never who sent it. When the agent that launched it
 * had its own kill call open at that moment (asked before the end, answered
 * after it), and that call names this command (killNames), the agent stopped
 * it. With no such call it stays a failure with its code: a signal alone names
 * nobody, and a kill of something else at that moment hides nothing. Returns true when a shell was settled now.
 */
function settleKills(book: ShellBook, only?: ShellRecord): boolean {
  let changed = false
  for (const s of only ? [only] : book.shells.values()) {
    const n = s.notice
    if ((s.agentKill && !s.killOld) || s.kind !== 'shell' || n?.status !== 'failed' || n.at === null || !TERMINATED.has(n.exitCode)) continue
    for (const p of book.pending.values()) {
      if (!p.kill || p.at === null || p.answeredAt == null || (p.helper ?? null) !== s.helper) continue
      // SENT TO THE BACKGROUND, at once or after a while (2026-12-23): its kill may come any time until it ends.
      const own = p.task === undefined ? undefined : book.shells.get(p.task)
      const until = p.task === undefined ? p.answeredAt : Math.max(p.answeredAt, own?.notice?.at ?? p.answeredAt + KILL_TASK_MS)
      if (p.at > n.at || until + KILL_SLACK_MS < n.at || !killNames(p.command, s)) continue
      s.agentKill = true
      delete s.killOld
      changed = true
      break
    }
  }
  return changed
}

/** Its session read to its end, and no kill call of its agent's found under today's rule: the older verdict goes. True when it did. */
export function settleOldKill(book: ShellBook, s: ShellRecord): boolean {
  // Once more with all that is now known of it: its processes come from the saved record.
  if (!s.agentKill || s.killOld) settleKills(book, s)
  if (!s.killOld) return false
  delete s.killOld
  delete s.agentKill
  return true
}

/** Where a line was read: a helper's transcript names the helper. */
export interface LineSource {
  /** The helper whose transcript this is; null or absent for the pane's own. */
  helper?: string | null
  helperName?: string | null
  /** Set when the line was read as it was written (not a backfill): a launch then is proof of life. */
  now?: number
}

/** Fill what a shell does not know yet from another account of it. */
function fill(s: ShellRecord, from: Partial<ShellRecord>): void {
  if (s.description === 'Background command' && from.description && from.description !== 'Background command') s.description = from.description
  if (!s.command && from.command) s.command = from.command
  if (!s.toolUseId && from.toolUseId) s.toolUseId = from.toolUseId
  if (s.startedAt === null && from.startedAt != null) s.startedAt = from.startedAt
  if (!s.outputFile && from.outputFile) s.outputFile = from.outputFile
  if (!s.helper && from.helper) s.helper = from.helper
  if (!s.helperName && from.helperName) s.helperName = from.helperName
}

/**
 * Take in one transcript line. Returns true when it changed what is known.
 *
 *  launch   an `assistant` entry with a Bash or Monitor `tool_use`, remembered
 *           until its result says whether it went to the background.
 *  result   a `user` entry whose `toolUseResult.backgroundTaskId` names the
 *           shell, joined to the launch by `tool_result.tool_use_id`. The
 *           output file is `backgroundOutputPath`, else the result's text.
 *           A Monitor's result is `{ taskId, timeoutMs, persistent }`.
 *  notice   a producer's `<task-notification>` (see noticeText), naming the
 *           task in its head, with a terminal status (completed, failed,
 *           killed, stopped). A Monitor's event notice has no status: its
 *           expiry ends it, any other event is a proof of life. Helpers use
 *           the same notices; only ids shaped like a shell's are kept for a
 *           task not known yet.
 *  stop     a `user` entry with the result of the agent's TaskStop.
 *  status   an `attachment` of type `task_status` for a `local_bash` task:
 *           only its description and output file, never its state.
 *
 * Notices can arrive twice and out of order (enqueued, then delivered), so a
 * later one does not simply replace an earlier: `completed` is final, the
 * orphan notice and a stop on purpose outrank the failure written as the
 * process was killed, and between equals the newer wins.
 */
export function absorb(book: ShellBook, line: string, src: LineSource = {}): boolean {
  if (!mayMatter(line, book)) return false
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(line))
  } catch {
    return false
  }
  const type = o['type']
  const at = time(o['timestamp'])
  const msg = rec(o['message'])
  let changed = false

  if (type === 'assistant' && Array.isArray(msg['content'])) {
    for (const b of msg['content']) {
      const block = rec(b)
      const name = block['name']
      if (block['type'] !== 'tool_use' || (name !== 'Bash' && name !== 'Monitor' && name !== 'Workflow') || typeof block['id'] !== 'string') continue
      const input = rec(block['input'])
      // A workflow's "command" is its script: the path when it names one; its launch result names it too.
      const command = name === 'Workflow' ? (str(input['scriptPath']) ?? '') : (str(input['command']) ?? '')
      const description = str(input['description'])?.trim() || (name === 'Workflow' ? '' : commandTitle(command))
      book.pending.set(block['id'], { description, command, at, ...(name === 'Monitor' || name === 'Workflow' ? { tool: name } : {}), ...(name === 'Bash' && runsKill(command) ? { kill: true, helper: src.helper ?? null } : {}) })
      if (book.pending.get(block['id'])!.kill) book.kills.add(block['id'])
      if (book.pending.size > PENDING_MAX) {
        const oldest = book.pending.keys().next().value!
        book.pending.delete(oldest)
        book.kills.delete(oldest)
      }
    }
    return false
  }

  if (type === 'attachment' && noticeText(o) === null) {
    const a = rec(o['attachment'])
    const id = str(a['taskId'])
    if (a['type'] !== 'task_status' || a['taskType'] !== 'local_bash' || !id || book.ended.has(id)) return false
    const s = book.shells.get(id) ?? (SHELL_ID.test(id) ? unplacedFor(book, id) : null)
    if (!s) return false
    const before = `${s.description}|${s.outputFile}`
    fill(s, { description: str(a['description']) ?? undefined, outputFile: str(a['outputFilePath']) })
    return book.shells.has(id) && before !== `${s.description}|${s.outputFile}`
  }

  if (type === 'user') {
    const toolResult = rec(o['toolUseResult'])
    // A Monitor's launch: a task id and its limit, no output path (the file appears once it prints).
    const monitor = typeof toolResult['timeoutMs'] === 'number' && toolResult['taskType'] === undefined
    // A WORKFLOW'S LAUNCH: `{ status: async_launched, taskId, taskType: local_workflow, summary, runId, transcriptDir, scriptPath }`.
    const wf = toolResult['taskType'] === 'local_workflow' && typeof toolResult['taskId'] === 'string' && WORKFLOW_ID.test(toolResult['taskId'])
    if (wf && !book.ended.has(toolResult['taskId'] as string)) {
      const wid = toolResult['taskId'] as string
      const result = Array.isArray(msg['content']) ? msg['content'].map(rec).find((b) => b['type'] === 'tool_result') : undefined
      const toolUseId = str(result?.['tool_use_id']) ?? ''
      const launch = book.pending.get(toolUseId)
      book.pending.delete(toolUseId)
      const startedAt = launch?.at ?? at
      const told: Partial<ShellRecord> = {
        toolUseId,
        description: str(toolResult['summary'])?.trim() || str(toolResult['workflowName']) || launch?.description || 'Workflow',
        command: str(toolResult['scriptPath']) ?? launch?.command ?? '',
        startedAt,
        helper: src.helper ?? null,
        helperName: src.helperName ?? null,
      }
      const workDir = str(toolResult['transcriptDir'])
      const known = book.shells.get(wid)
      if (known) {
        const before = JSON.stringify(known)
        if (known.description === 'Workflow' && told.description) known.description = told.description
        fill(known, told)
        known.helper = told.helper ?? null
        known.helperName = told.helperName ?? null
        Object.assign(known, { kind: 'workflow' as const, workDir: known.workDir ?? workDir, launchedAt: known.launchedAt ?? at })
        if (JSON.stringify(known) !== before) changed = true
      } else {
        const early = book.unplaced.get(wid)
        book.unplaced.delete(wid)
        const s: ShellRecord = { ...blank(wid), ...told, description: told.description!, command: told.command!, toolUseId, startedAt: startedAt ?? null, kind: 'workflow', workDir, launchedAt: at }
        if (early) {
          if (early.notice && !otherCall(s, early.notice)) s.notice = early.notice
          if (early.aliveAt !== null) s.aliveAt = early.aliveAt
        }
        if (src.now !== undefined && startedAt !== null && src.now - startedAt <= ALIVE_MS) Object.assign(s, { aliveAt: Math.max(s.aliveAt ?? 0, startedAt), watched: true })
        book.shells.set(wid, s)
        changed = true
      }
    }
    const id = wf ? null : (str(toolResult['backgroundTaskId']) ?? (monitor ? str(toolResult['taskId']) : null))
    if (id && (!monitor || SHELL_ID.test(id)) && !book.ended.has(id)) {
      const result = Array.isArray(msg['content']) ? msg['content'].map(rec).find((b) => b['type'] === 'tool_result') : undefined
      const toolUseId = str(result?.['tool_use_id']) ?? ''
      const launch = book.pending.get(toolUseId)
      // A kill it runs is not over with this answer: kept, and marked with the task it goes on as (settleKills).
      if (launch?.kill) launch.task = id
      else book.pending.delete(toolUseId)
      const file = monitor ? null : (str(toolResult['backgroundOutputPath']) ?? /Output is being written to: (\S+?\.output)\b/.exec(resultText(result?.['content']))?.[1] ?? null)
      const startedAt = launch?.at ?? at
      const kind: TaskKind = monitor ? 'monitor' : 'shell'
      const timeoutMs = monitor && toolResult['persistent'] !== true ? num(toolResult['timeoutMs']) : null
      const told: Partial<ShellRecord> = {
        toolUseId,
        description: launch?.description || (monitor ? 'Monitor' : 'Background command'),
        command: launch?.command ?? '',
        startedAt,
        outputFile: file,
        helper: src.helper ?? null,
        helperName: src.helperName ?? null,
      }
      const known = book.shells.get(id)
      if (known) {
        // Put back from a saved record or its output file before its launch was read: now it is named.
        const before = JSON.stringify(known)
        fill(known, told)
        // WHOSE IT IS, FROM ITS LAUNCH: a launch result is written in
        // one transcript only, its launcher's. What a saved record or an older
        // read said (a fork's copy of its parent's launch credited the fork) gives way to the
        // launch read now.
        known.helper = told.helper ?? null
        known.helperName = told.helperName ?? null
        // A COMMAND A SAVED RECORD CUT: the launch read now has it whole.
        if (known.commandCut && told.command && told.command.length > known.command.length && told.command.startsWith(known.command)) {
          known.command = told.command
          delete known.commandCut
        }
        if (monitor && known.kind !== 'monitor') Object.assign(known, { kind, timeoutMs, launchedAt: at })
        if (known.launchedAt === null) known.launchedAt = at
        if (JSON.stringify(known) !== before) changed = true
      } else {
        const early = book.unplaced.get(id)
        book.unplaced.delete(id)
        const s: ShellRecord = { ...blank(id), ...told, description: told.description!, command: told.command!, toolUseId, startedAt: startedAt ?? null, outputFile: file, kind, timeoutMs, launchedAt: at }
        if (early) {
          if (early.notice && !otherCall(s, early.notice)) s.notice = early.notice
          if (early.aliveAt !== null) s.aliveAt = early.aliveAt
          if (s.description === 'Background command') s.description = early.description
          if (!s.outputFile) s.outputFile = early.outputFile
        }
        // Read as it happened: Claude Code started it a moment ago.
        if (src.now !== undefined && startedAt !== null && src.now - startedAt <= ALIVE_MS) Object.assign(s, { aliveAt: Math.max(s.aliveAt ?? 0, startedAt), watched: true })
        book.shells.set(id, s)
        settleKills(book, s)
        changed = true
      }
    }
    // A FOREGROUND CALL ANSWERED: kept (bounded by PENDING_MAX) with its
    // answer's time, so the output file Claude Code wrote for it while it ran
    // is never taken for a background shell (see foregroundOutput).
    if (Array.isArray(msg['content'])) {
      for (const b of msg['content']) {
        const r = rec(b)
        const p = r['type'] === 'tool_result' && typeof r['tool_use_id'] === 'string' ? book.pending.get(r['tool_use_id']) : undefined
        book.kills.delete(r['tool_use_id'] as string)
        if (p && p.answeredAt == null) {
          p.answeredAt = at
          if (p.kill && !callRan(r)) delete p.kill
          if (p.kill && settleKills(book)) changed = true
        }
      }
    }
    // The agent's TaskStop on one of its shells or monitors.
    const stopped = str(toolResult['task_id'])
    const s = stopped && !book.ended.has(stopped) ? (book.shells.get(stopped) ?? (TASK_ID.test(stopped) ? unplacedFor(book, stopped) : undefined)) : undefined
    const stopType = toolResult['task_type']
    const typeFits = s && (s.kind === 'workflow' ? stopType === 'local_workflow' : stopType === undefined || stopType === 'local_bash')
    if (s && typeFits && (str(toolResult['message']) ?? '').startsWith(STOPPED_TEXT)) {
      if (offer(s, { status: 'killed', exitCode: null, at, orphan: false, from: 'stop' })) changed = book.shells.has(s.id) || changed
    }
  }

  const text = noticeText(o)
  if (text === null || !text.includes('<task-notification>')) return changed
  // The producer's time: a delivery repeats its enqueue's as `sentAtMs` (a notice can be delivered hours late).
  const noticeAt = type === 'queue-operation' ? at : (num(o['sentAtMs']) ?? at)
  for (const e of envelopesIn(text)) {
    // For several shells the notice carries an extra orphan id; for one it is
    // the shell's own id and only the summary says why.
    const orphan = e.ids.some((i) => i.startsWith('__orphan_summary__:shell')) || (e.status === 'stopped' && ORPHANED.test(e.summary))
    const code = EXIT.exec(e.summary.replace(/"[^"]*"/g, '""'))?.[1]
    const terminal = e.status !== null && TERMINAL.has(e.status)
    // A Monitor's expiry is its end; its other events are word from it, no more.
    const expired = e.status === null && e.event !== null && EXPIRED.test(e.event)
    const notice: Notice | null = terminal || expired
      ? { status: expired ? 'expired' : e.status!, exitCode: code === undefined ? null : Number(code), at: noticeAt, orphan, ...(e.toolUseId ? { toolUseId: e.toolUseId } : {}), ...((type !== 'queue-operation' || o['operation'] === 'remove') && at !== null ? { deliveredAt: at, ...(type === 'attachment' ? { copied: true as const } : {}) } : {}) }
      : null
    for (const id of e.ids) {
      if (id.startsWith('__') || book.ended.has(id)) continue
      const s = book.shells.get(id)
      if (notice) {
        if (s && offer(s, notice, e.summary)) {
          settleKills(book, s)
          changed = true
        }
        else if (!s && TASK_ID.test(id)) offer(unplacedFor(book, id), notice, e.summary)
      } else if (e.status === null && e.event !== null && noticeAt !== null) {
        // Word from a running monitor: a proof of life at that moment.
        const m = s ?? (SHELL_ID.test(id) ? unplacedFor(book, id) : null)
        if (m && (m.aliveAt === null || noticeAt > m.aliveAt)) {
          m.aliveAt = noticeAt
          if (s) changed = true
        }
      }
    }
  }
  return changed
}

/** How much of a shell's output is read for its end mark. The mark is the last line. */
export const END_TAIL_BYTES = 128
/**
 * `[exited with code 0]`, `[killed]`, or `[process exited while detached; exit
 * code unknown]`, alone on the last line: Claude Code's own end mark.
 */
const END_MARK = /(?:^|\n)\[(?:exited with code (-?\d+)|(killed)|(process exited while detached)[^\]\n]*)\]\s*$/

/** The end mark an output's last bytes carry, or null. */
export function trailerOf(tail: string, at: number | null): Trailer | null {
  const m = END_MARK.exec(tail)
  if (!m) return null
  const code = m[1] === undefined ? null : Number(m[1])
  const status: Trailer['status'] = m[2] ? 'killed' : m[3] ? 'detached' : code === 0 ? 'completed' : 'failed'
  return { status, exitCode: code, at }
}

/**
 * THE OUTPUT'S END MARK, kept beside the transcript's account. It ends the
 * shell only once a look finds no process holding the file to write (judge),
 * and any notice outranks it. Returns true when it changed what is known.
 */
export function absorbOutputEnd(s: ShellRecord, tail: string, at: number | null): boolean {
  const t = trailerOf(tail, at)
  if (!t) {
    // The mark is gone (the file was written again): it was not the end.
    if (s.trailer) {
      s.trailer = null
      return true
    }
    return false
  }
  if (s.trailer && s.trailer.status === t.status && s.trailer.exitCode === t.exitCode) return false
  s.trailer = t
  return true
}

/** Claude Code's name for a background shell's output file: `b` and eight letters or digits. */
const SHELL_OUTPUT = /^(b[a-z0-9]{8})\.output$/

/** The shell id an output file's name gives, or null for anything else (a subagent's link, say). */
export function shellIdOfOutput(name: string): string | null {
  return SHELL_OUTPUT.exec(name)?.[1] ?? null
}

/** The output's last bytes end with Claude Code's end mark. */
export function hasEndMark(tail: string): boolean {
  return END_MARK.test(tail)
}

/**
 * A SHELL KNOWN ONLY FROM ITS OUTPUT FILE, in the pane's own session folder,
 * held open to write by some process. What was asked comes from any notice or
 * status line already read for it. Returns true when it was added.
 */
/** The longest a foreground Bash call runs (Claude Code's own cap is 10 minutes), with slack. */
const FOREGROUND_MAX_MS = 11 * 60_000

/**
 * A FOREGROUND CALL'S OUTPUT, not a background shell: Claude Code writes a
 * task output file for a foreground Bash call while it runs too. A file born
 * from just before a Bash call (its timestamp can trail the start by a
 * moment) until that call was answered (or, unanswered, its longest run) is
 * that call's. Hooks and permission prompts can hold the start back by
 * seconds, so the window runs to the answer, not to a second after the call.
 */
export function foregroundOutput(book: ShellBook, bornMs: number): boolean {
  for (const p of book.pending.values()) {
    // A Monitor or a Workflow call writes no foreground output of its own.
    if (p.at === null || p.tool !== undefined || p.task !== undefined) continue
    const until = Math.min(p.answeredAt ?? Infinity, p.at + FOREGROUND_MAX_MS)
    if (bornMs >= p.at - 10_000 && bornMs <= until + 1_000) return true
  }
  return false
}

/**
 * SOMETHING CLAUDE CODE WROTE NAMES THIS TASK as a background task: a notice
 * or a stop for it, its `task_status` line (description or output path), or
 * a monitor event (a proof of life read from its producer).
 */
export function producerNamed(told: ShellRecord): boolean {
  return told.notice !== null || told.outputFile !== null || told.aliveAt !== null || told.description !== 'Background command'
}

/**
 * A SHELL WITH A LAUNCH OR PRODUCER IDENTITY: its launch result was read
 * (backgroundTaskId, a Monitor or Workflow task id), or its producer named it
 * (a notice, a stop, a status line). A shell known only from an output file
 * some process writes (an older build put those back) has none.
 */
export function hasIdentity(s: ShellRecord): boolean {
  return !!s.toolUseId || s.launchedAt !== null || s.notice !== null || s.named === true || s.kind !== 'shell' || s.description !== 'Background command'
}

export function recoverShell(book: ShellBook, id: string, outputFile: string, startedAt: number | null, aliveAt: number | null = null): boolean {
  if (book.shells.has(id) || book.ended.has(id)) return false
  const told = book.unplaced.get(id)
  // NO PRODUCER IDENTITY, NO ROW: Claude Code writes a
  // task output file for every Bash call while it runs, so a file some process
  // writes proves a writer, not a background task. Only a notice, a stop, a
  // task status line or a monitor event naming this id makes it one.
  if (!told || !producerNamed(told)) return false
  book.unplaced.delete(id)
  book.shells.set(id, { ...blank(id), description: told.description, startedAt, outputFile, notice: told.notice, aliveAt, named: true })
  return true
}

/**
 * SHELLS SAVED IN THE LEGACY SHAPE (`running` per pane), put back in a book
 * before its transcript is read. Anything malformed is dropped.
 */
export function seedRecords(book: ShellBook, saved: unknown): number {
  if (!Array.isArray(saved)) return 0
  let n = 0
  for (const v of saved) {
    const o = rec(v)
    const id = str(o['id'])
    if (!id || book.shells.has(id) || book.ended.has(id)) continue
    const told = book.unplaced.get(id)
    book.unplaced.delete(id)
    book.shells.set(id, {
      ...blank(id),
      toolUseId: str(o['toolUseId']) ?? '',
      description: str(o['description']) || told?.description || 'Background command',
      command: str(o['command']) ?? '',
      startedAt: num(o['startedAt']),
      outputFile: str(o['outputFile']),
      notice: told?.notice ?? null,
    })
    n += 1
  }
  return n
}

/** What the clock, the pane and the app's recorded quits add to a record. */
export interface ShellContext {
  now: number
  /** When the pane's current agent process started. */
  paneStartedAt: number | null
  /** When this harNES started. Kept for callers; no longer names a killer on its own. */
  appStartedAt?: number
  /** harNES's recorded quits (core/quests Teardown): the only evidence that harNES stopped something. */
  teardowns?: readonly Teardown[]
  /** Has the owner yet to look at this one (main/askBook awaits)? */
  awaits?: (id: string) => boolean
}

export interface ShellJudgement {
  state: ShellState
  endedAt: number | null
  reason: ShellReason | null
  exitCode: number | null
  /** Running, with a proof of life no older than ALIVE_MS. Only these count for the quit warning and keep-alives. */
  alive: boolean
  /**
   * An unresolved state that still leaves the log RECENT_MS after this (a
   * monitor long past its own deadline with no proof of how it ended: Claude
   * Code ended it then or its end was never written; either way it is history).
   */
  agesFrom?: number | null
}

/** When a judged task leaves the log (RECENT_MS after this), or null while it stays: a proven end, or an unresolved one that ages out. */
export function listedFrom(j: ShellJudgement): number | null {
  if (isResolvedState(j.state)) return j.endedAt ?? j.agesFrom ?? null
  return j.agesFrom ?? null
}

/** Exit codes past 128 are a signal: the command was killed, not wrong. */
const signalled = (code: number | null): boolean => code === null || code > 128

/** When this quit's signal reached the session that ran this task (core/quests stoppedWithSession), or null. */
const withSession = (q: Teardown, s: ShellRecord): number | null => stoppedWithSession(q, { sessionId: s.session, startedAt: s.startedAt, seenAt: s.aliveAt ?? s.startedAt, names: [shellKey(s.id)] })

/** The quest key of a shell or monitor (core/quests questKey): what a teardown's `covered` names. */
export const shellKey = (id: string): string => questKey({ kind: 'shell', profile: null, nativeId: id })

/**
 * DID THIS RECORDED QUIT STOP THIS TASK? The one switch for "harNES restarted":
 * the teardown names this exact attempt as one it found at work when it began
 * (FeatureHandle.atTeardown), AND one of the processes it signalled is this
 * task's (pid and birth, verified when harNES last saw it alive). A teardown
 * recorded before those lists existed covers nothing; a task whose processes
 * harNES never verified goes by its session's process (withSession), or keeps
 * its own exit, or reads LOST CONTACT.
 */
export function quitCovers(q: Teardown, s: ShellRecord): { covered: boolean; signalled: boolean } {
  const signalled = s.procs.some((p) => teardownSignalled(q, p))
  // THE EXACT ATTEMPT AND A VERIFIED PROCESS, both: a
  // loose or stamp-only entry names the key, not this launch, and an attempt
  // found at work says nothing about whether its process was the one signalled.
  const exact = !!q.covered?.some((c) => c.key === shellKey(s.id) && c.attempt === s.id)
  // ITS OWN PROCESS NEVER FOUND YET (the first look comes about a minute after launch): the quit stopped its session, and it with that.
  if (s.procs.length === 0 && withSession(q, s) !== null) return { covered: true, signalled: true }
  return { covered: signalled && exact, signalled }
}

/**
 * WHEN THIS QUIT'S SIGNAL REACHED THIS TASK: the delivery time the teardown
 * recorded (`processes[].at`) for one of the task's own verified processes,
 * the earliest if several. Null when none is recorded with a time: the quit
 * cannot be shown to have come before the end.
 */
export function deliveredAt(q: Teardown, s: ShellRecord): number | null {
  if (s.procs.length === 0) return withSession(q, s)
  let best: number | null = null
  for (const p of q.processes ?? []) {
    if (typeof p.at !== 'number' || !Number.isFinite(p.at)) continue
    if (!s.procs.some((x) => x.pid === p.pid && Math.abs(x.birth - p.birth) < 1_000)) continue
    if (best === null || p.at < best) best = p.at
  }
  return best
}

/**
 * A RECORDED QUIT THAT COVERS AN END AT `t`: the quit names this task, and
 * the end came in the moments after ITS SIGNAL WAS DELIVERED to the task's
 * own process (not after the teardown began; the drain and the
 * signals to other panes come between). Never before it: Claude Code stamps
 * an end after the process went, so an exit stamped before the delivery was
 * not the quit's.
 */
function quitAt(s: ShellRecord, t: number | null, teardowns: readonly Teardown[]): Teardown | null {
  if (t === null) return null
  for (const q of teardowns) {
    if (s.startedAt !== null && s.startedAt >= q.at) continue
    if (!quitCovers(q, s).covered) continue
    const sent = deliveredAt(q, s)
    if (sent === null || t < sent || t > sent + QUIT_GRACE_MS) continue
    return q
  }
  return null
}

/**
 * A RECORDED QUIT INSIDE THE SPAN where the task's end must lie: last known
 * alive (or launched) at `from`, by the run that quit, and not yet found dead
 * then; gone by `to`. The latest such quit that names it.
 */
function quitWithin(s: ShellRecord, from: number | null, to: number | null, teardowns: readonly Teardown[]): Teardown | null {
  if (from === null || to === null) return null
  const dead = s.noWriterAt
  let best: Teardown | null = null
  for (const q of teardowns) {
    // The signal's own delivery to this task lies in the span, not merely the teardown's start.
    const sent = quitCovers(q, s).covered ? deliveredAt(q, s) : null
    if (sent !== null && q.appStartedAt <= from && from <= sent && sent <= to && (dead === null || dead >= sent)) best = q
  }
  return best
}

const restartBy = (q: Teardown): ShellJudgement => ({ state: 'stopped', endedAt: q.at, reason: { kind: 'restart', by: 'harNES', at: q.at }, exitCode: null, alive: false })

/**
 * TIME LIMIT (limit.ts): the call's outermost command is `timeout D`, it
 * exited 124, and either the wrapper said it fired (`timeout -v`,
 * limitFired) or the producer's own end time falls where the limit did
 * (reachedLimit: at or after the launch result + D, within a minute of the
 * call + D + any `-k` grace). Otherwise FAILED, exit 124.
 */
function exited(s: ShellRecord, code: number | null, at: number | null, teardowns: readonly Teardown[], fromNotice = false): ShellJudgement {
  const proof = code === 124 && s.kind === 'shell' ? (s.timeLimit ?? limitProof(s, code, at, fromNotice)) : null
  if (proof) return { state: 'time-limit', endedAt: proof.endAt ?? at, reason: { kind: 'time-limit', limit: proof.limit, code: 124 }, exitCode: code, alive: false }
  const q = signalled(code) ? quitAt(s, at, teardowns) : null
  if (q) return { ...restartBy(q), endedAt: at ?? q.at, exitCode: code }
  if (s.agentKill && code !== null) return { state: 'stopped', endedAt: at, reason: { kind: 'killed', by: 'agent', code }, exitCode: code, alive: false }
  return { state: 'failed', endedAt: at, reason: { kind: 'exit', code }, exitCode: code, alive: false }
}

/**
 * THE PROOF THAT AN EXIT 124 WAS ITS OUTER `timeout` FIRING, from what is on
 * record now, or null. The end it is tested against is the output file's own:
 * for a notice, the file's final write (`outputEndAt`, its end mark); for an
 * end mark, that mark's write. A notice's time is never that end (a
 * notice can be delivered late, and with the file gone a late notice landing
 * at the limit would earn TIME LIMIT by itself). The wrapper's own `timeout
 * -v` line is proof alone. Neither on record: no proof (FAILED, exit 124).
 */
export function limitProof(s: ShellRecord, code: number | null, at: number | null, fromNotice: boolean): { limit: string; endAt: number | null } | null {
  const limit = s.kind === 'shell' ? outerTimeLimitOf(s.command) : null
  if (!limit || code !== 124) return null
  const end = fromNotice ? (typeof s.outputEndAt === 'number' ? s.outputEndAt : null) : at
  // The outer wrapper's own line, last in the output (limit.ts firedLast): proof once the final write, that
  // line's time, is at or after the limit fell due (the launch result + D, the latest it can
  // have). Before it: some other wrapper's line, not this limit; the final-write rule decides.
  if (s.limitFired === true && end !== null && s.launchedAt !== null && end >= s.launchedAt + limit.seconds * 1000) return { limit: limit.text, endAt: end }
  if (end !== null && reachedLimit(limit, code, s.startedAt, s.launchedAt, end)) return { limit: limit.text, endAt: end }
  return null
}

/**
 * KEEP A TIME LIMIT ONCE PROVED: the proof (limit and end) goes on
 * the record the first time the evidence makes it, so it outlives the output
 * file Claude Code deletes and a saved command cut short. Returns true when
 * it was set now.
 */
export function settleTimeLimit(s: ShellRecord): boolean {
  if (s.timeLimit || s.kind !== 'shell') return false
  const n = s.notice
  const t = s.trailer
  const p = n ? (n.status === 'failed' && !n.orphan && !n.from ? limitProof(s, n.exitCode, n.at, true) : null)
    // An end mark only once it ends the shell (judge): no writer found since it was written.
    : t?.status === 'failed' && s.noWriterAt !== null && s.noWriterAt >= (t.at ?? 0) ? limitProof(s, t.exitCode, t.at, false) : null
  if (!p) return false
  s.timeLimit = p
  return true
}

/** "5m", "30m", "90s": a monitor's limit as the window says it. */
function limitWords(ms: number | null): string {
  if (ms === null) return 'time'
  const s = Math.round(ms / 1000)
  if (s % 3600 === 0) return `${s / 3600}h`
  if (s % 60 === 0) return `${s / 60}m`
  return `${s}s`
}

/** How close to a monitor's deadline its process found gone makes OUTCOME UNKNOWN (history) rather than LOST CONTACT: it may have expired. */
export const EXIT_NEAR_MS = 2 * 60_000

export { runsCommand, simpleArgs }

/** A monitor that ran out its own time: planned, DONE, no exit code. */
const expiredAt = (s: ShellRecord, at: number | null): ShellJudgement => ({
  state: 'time-limit', endedAt: at, reason: { kind: 'time-limit', limit: limitWords(s.timeoutMs), code: null }, exitCode: null, alive: false,
})

/**
 * WHAT STATE A SHELL IS IN, or null for one that finished cleanly.
 *
 * Ends need proof, in this order: a notice from Claude Code (the newest of
 * equal authority), a successful TaskStop, or the output's end mark once a
 * look AT THIS FILE that worked found no process holding it to write (a run
 * of failed looks never does); for a monitor also its expiry notice (its
 * process gone near its deadline is OUTCOME UNKNOWN). "harNES restarted"
 * only when a recorded quit names it (quitCovers); a launch from before the
 * pane's process started is not, by that alone, a stopped shell (a reparented command keeps
 * running). With no proof of an end, a recent
 * proof of life is RUNNING; a look that found no writer is LOST CONTACT
 * (harNES saw it alive) or OUTCOME UNKNOWN (it never did); no look yet, or
 * only looks that failed, is RUNNING, unproven
 * (`alive` false), which main shows held as UNCONFIRMED, never RUNNING.
 */
function judgeNow(s: ShellRecord, ctx: ShellContext): ShellJudgement | null {
  const n = s.notice
  const teardowns = ctx.teardowns ?? []
  // A workflow that completed is DONE, and listed (its result is worth reading); a command that did is forgotten.
  if (n?.status === 'completed') return s.kind === 'workflow' ? { state: 'done', endedAt: n.at, reason: null, exitCode: null, alive: false } : null
  if (n) {
    if (n.orphan) {
      const died = n.diedAt ?? null
      const q = died !== null ? quitAt(s, died, teardowns) : quitWithin(s, s.aliveAt ?? s.startedAt, n.at, teardowns)
      if (q) return { ...restartBy(q), endedAt: died ?? q.at }
      // NO END TIME ON RECORD without an earlier failure or kill: the
      // notice is written when the next session starts, and the pane's start
      // is not the old session's end. It said only that the shell did not
      // outlive its session: "its session ended after" its last proof of life.
      // The notice's time only ages the row out.
      if (died === null) return { state: 'stopped', endedAt: null, reason: { kind: 'restart', by: 'session', at: null, after: s.aliveAt }, exitCode: null, alive: false, agesFrom: n.at }
      return { state: 'stopped', endedAt: died, reason: { kind: 'restart', by: 'session', at: died }, exitCode: null, alive: false }
    }
    if (n.from === 'stop') return { state: 'stopped', endedAt: n.at, reason: { kind: 'killed', by: 'agent' }, exitCode: null, alive: false }
    if (n.status === 'expired') return expiredAt(s, n.at)
    if (n.status === 'killed') {
      const q = quitAt(s, n.at, teardowns)
      if (q) return { ...restartBy(q), endedAt: n.at }
      // KILLED, CAUSE NOT ON RECORD: a notice written before the
      // pane's current process started is not, by its time alone, the old
      // session closing (nothing Claude Code writes records a session's end),
      // and a bare `killed` names no one who asked.
      return { state: 'stopped', endedAt: n.at, reason: { kind: 'killed', by: null }, exitCode: null, alive: false }
    }
    if (n.status === 'failed') return exited(s, n.exitCode, n.at, teardowns, true)
    if (n.status === 'stopped') return { state: 'stopped', endedAt: n.at, reason: { kind: 'stopped' }, exitCode: n.exitCode, alive: false }
    // Any other status (none is taken by absorb, but a saved record is read hostilely) proves nothing.
  }
  // THE OUTPUT'S END MARK, once nothing holds the file to write. A writer seen after it outranks it.
  const t = s.trailer
  if (t && s.noWriterAt !== null && s.noWriterAt >= (t.at ?? 0) && !(s.aliveAt !== null && s.aliveAt > s.noWriterAt)) {
    if (t.status === 'completed') return null
    if (t.status === 'failed') return exited(s, t.exitCode, t.at, teardowns)
    if (t.status === 'killed') {
      const q = quitAt(s, t.at, teardowns)
      if (q) return { ...restartBy(q), endedAt: t.at }
      // A MONITOR'S `[killed]` says nothing of why: Claude Code writes it at its
      // expiry and at a TaskStop alike (seen for both in real
      // records). With no notice and no stop
      // read, how it ended is not on record.
      if (s.kind === 'monitor') return { state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' }, exitCode: null, alive: false, agesFrom: t.at ?? s.noWriterAt }
      return { state: 'stopped', endedAt: t.at, reason: { kind: 'stopped' }, exitCode: null, alive: false }
    }
    return { state: 'ended', endedAt: t.at, reason: { kind: 'detached' }, exitCode: null, alive: false }
  }
  // A proof of life newer than every look that found nothing. Looks that FAILED say nothing, however many.
  const proved = s.aliveAt !== null && s.aliveAt >= (s.noWriterAt ?? -Infinity)
  if (proved && ctx.now - s.aliveAt! <= ALIVE_MS) return { state: 'running', endedAt: null, reason: null, exitCode: null, alive: true }
  // A MONITOR AND ITS OWN DEADLINE. TIME LIMIT only on its producer's expiry
  // notice (above), never inferred from its process going near the deadline.
  // Merely passing the deadline, or its process gone about then,
  // proves nothing about how it ended: OUTCOME UNKNOWN, history.
  const monitorDeadline = s.kind === 'monitor' && s.timeoutMs !== null && s.startedAt !== null ? s.startedAt + s.timeoutMs : null
  if (monitorDeadline !== null && !proved && s.noWriterAt !== null && s.noWriterAt >= monitorDeadline - EXIT_NEAR_MS) {
    const q = quitWithin(s, s.aliveAt ?? s.startedAt, s.noWriterAt, teardowns)
    if (q) return restartBy(q)
    return { state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' }, exitCode: null, alive: false, agesFrom: s.noWriterAt }
  }
  // Well past it with no proof of life and no proven end: OUTCOME UNKNOWN,
  // history, leaving the log RECENT_MS after its deadline (listedFrom).
  if (monitorDeadline !== null && ctx.now > monitorDeadline + MONITOR_LATE_MS) {
    const q = s.noWriterAt !== null && !proved ? quitWithin(s, s.aliveAt ?? s.startedAt, s.noWriterAt, teardowns) : null
    const sent = q ? deliveredAt(q, s) : null
    if (q && sent !== null && sent < monitorDeadline) return restartBy(q)
    return { state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' }, exitCode: null, alive: false, agesFrom: monitorDeadline }
  }
  if (!proved && s.noWriterAt !== null) {
    const q = quitWithin(s, s.aliveAt ?? s.startedAt, s.noWriterAt, teardowns)
    if (q) return restartBy(q)
    if (s.aliveAt !== null) return { state: 'lost-contact', endedAt: null, reason: { kind: 'lost', since: s.aliveAt }, exitCode: null, alive: false }
    return { state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' }, exitCode: null, alive: false }
  }
  return { state: 'running', endedAt: null, reason: null, exitCode: null, alive: false }
}

/** A judgement as a record's end (core/questFacts); null finished cleanly. */
function questStateOf(j: ShellJudgement | null): QuestState {
  if (j === null) return 'done'
  if (j.reason?.kind === 'restart' && j.reason.by === 'harNES') return 'stopped-on-quit'
  return j.reason?.kind === 'killed' ? 'killed' : QUEST_STATE[j.state]
}

/**
 * WHERE IT STANDS: what its evidence says now (judgeNow), unless its record
 * already says a harNES quit stopped it and nothing read now is better
 * evidence (core/questFacts endStands). Everything else that decides is on
 * the shell itself, and saved with it.
 */
export function judge(s: ShellRecord, ctx: ShellContext): ShellJudgement | null {
  const j = judgeNow(s, ctx)
  // ITS LEAD STOPPED THE HELPER THAT RAN IT, and it went with that: the launcher's side did it, and knows.
  if (s.leadStop !== undefined && j && j.state !== 'running' && j.state !== 'done' && !(j.state === 'failed' && !TERMINATED.has(j.exitCode)) && j.state !== 'time-limit') {
    return { state: 'stopped', endedAt: j.endedAt ?? s.leadStop, reason: { kind: 'killed', by: 'agent', ...(j.exitCode !== null ? { code: j.exitCode } : {}) }, exitCode: j.exitCode, alive: false }
  }
  // THE OWNER CLOSED ITS PANE while it ran: gone since, or ended by the signal the close sent, that is what stopped it.
  if (s.closedAt !== undefined && j && (j.state === 'lost-contact' || j.state === 'outcome-unknown' || (j.state === 'failed' && TERMINATED.has(j.exitCode)))
    && (s.aliveAt ?? 0) <= s.closedAt + CLOSE_GRACE_MS && (j.endedAt === null || j.endedAt >= s.closedAt - CLOSE_GRACE_MS)) {
    return { state: 'stopped', endedAt: s.closedAt, reason: { kind: 'closed', at: s.closedAt }, exitCode: j.exitCode, alive: false }
  }
  const state = questStateOf(j)
  if (!s.quit || state === 'stopped-on-quit') return j
  const { at, endedAt, code } = s.quit
  const cause = j?.reason?.kind === 'restart' ? SESSION_ENDED_CAUSE : null
  const stands = endStands(
    { state: 'stopped-on-quit', cause: null, endedAt, exitCode: code, aliveAt: (endedAt ?? at) + QUIT_GRACE_MS },
    { state, cause, endedAt: j?.endedAt ?? null, exitCode: j?.exitCode ?? null, aliveAt: s.aliveAt },
  )
  return stands ? { state: 'stopped', endedAt: endedAt ?? at, reason: { kind: 'restart', by: 'harNES', at }, exitCode: code, alive: false } : j
}

/**
 * WHAT ANOTHER ACCOUNT OF THIS SHELL KNOWS AND THIS ONE DOES NOT: its saved
 * record, or its session as read before a file was replaced. The newest proof
 * of life and of death; anything else only where nothing is known. `said`:
 * what the transcript said is taken too (not from a read that credited it with
 * another's rows).
 */
export function learn(s: ShellRecord, from: ShellRecord, said: boolean): void {
  const newest = (a: number | null | undefined, b: number | null | undefined): number | null => (a == null ? (b ?? null) : b == null ? a : Math.max(a, b))
  s.aliveAt = newest(s.aliveAt, from.aliveAt)
  s.noWriterAt = newest(s.noWriterAt, from.noWriterAt)
  const failed = newest(s.probeFailedAt, from.probeFailedAt)
  if (failed !== null) s.probeFailedAt = failed
  if (from.limitFired) s.limitFired = true
  if (from.watched) s.watched = true
  if (s.leadStop === undefined && from.leadStop !== undefined) s.leadStop = from.leadStop
  if (s.closedAt === undefined && from.closedAt !== undefined) s.closedAt = from.closedAt
  if (from.ownerGuess) s.ownerGuess = true
  if (s.outputEndAt === undefined && from.outputEndAt !== undefined) s.outputEndAt = from.outputEndAt
  if (!s.timeLimit && from.timeLimit) s.timeLimit = from.timeLimit
  if (!s.quit && from.quit) s.quit = from.quit
  if (!s.jobs?.length && from.jobs) s.jobs = from.jobs
  s.trailer ??= from.trailer
  // The processes harNES verified as it: what a teardown's list is checked against.
  if (s.procs.length === 0) s.procs = from.procs
  if (!said) return
  // Whose it is comes from its launch, once that was read.
  const launcher = s.toolUseId ? { helper: s.helper, helperName: s.helperName } : null
  fill(s, from)
  if (launcher) Object.assign(s, launcher)
  if (!s.notice) s.notice = from.notice
  else if (from.notice) offer(s, from.notice)
  if (from.agentKill && (!s.agentKill || !from.killOld)) {
    s.agentKill = true
    if (from.killOld) s.killOld = true
    else delete s.killOld
  }
  if (s.endSeenAt === undefined && from.endSeenAt !== undefined) s.endSeenAt = from.endSeenAt
}

/** A stopped helper's commands are gone within this of the stop. */
const LEAD_STOP_MS = 15_000

/**
 * THE STOP OF A HELPER IS PASSED ON to what it had running (`at`: when it was
 * stopped, on record). Only to a command at work then: one whose end is on record
 * before the stop, or later than it by more than a moment, keeps its own; one with
 * no end on record must have been seen at work about then. True when marked now.
 */
export function settleLeadStop(s: ShellRecord, j: ShellJudgement | null, at: number | null): boolean {
  if (at === null || s.leadStop !== undefined || !j || j.state === 'running' || s.startedAt === null || s.startedAt > at) return false
  const near = j.endedAt !== null
    ? j.endedAt >= at - KILL_SLACK_MS && j.endedAt <= at + LEAD_STOP_MS
    : s.aliveAt !== null && s.aliveAt >= at - 2 * 60_000 && s.aliveAt <= at + LEAD_STOP_MS
  if (!near) return false
  s.leadStop = at
  return true
}

/** Ended with proof: forgotten RECENT_MS after that end. */
export const isResolvedState = (state: ShellState): boolean => state !== 'running' && state !== 'lost-contact' && state !== 'outcome-unknown'

/** One shell, as the window draws it. The command and output are fetched when opened. */
export interface ShellView {
  id: string
  paneId: string
  description: string
  state: ShellState
  startedAt: number | null
  endedAt: number | null
  lastOutputAt: number | null
  reason: ShellReason | null
  /**
   * It is serving a port (a dev server): a port the pane listens on is held by
   * a process writing to this shell's output file (main/ports taskOf). Such a
   * shell is a running service, not work the pane waits on, so it never keeps
   * its pane WORKING. False until the port scan has tied one to it.
   */
  serving: boolean
  /** The owner has seen it (see seenMatters); absent or false otherwise. */
  seen?: boolean
  /** Ended: did the agent that launched it get the outcome (shellReceipt)? Absent while it runs. */
  receipt?: NonNullable<Mercenary['receipt']>
  /** Ended with no time on record: when harNES first saw it (endSeenOf). */
  endSeenAt?: number
  /** Running with a fresh proof of life. Only these keep a pane at work or warn at quit. */
  alive?: boolean
  /** The helper that started it, by its description (or id); absent for the pane's own agent. */
  helper?: string | null
  exitCode?: number | null
  /** Its pane is closed: listed in the board's DETACHED window, with whose it was. */
  detached?: { label: string | null; at?: number | null; aliveAt?: number | null }
  /**
   * ITS OWNER IS NOT PROVED: the transcript it was read from is
   * only a guess for its candidate pane (main/panes bindingIsGuess). Listed in
   * the board's OWNER UNKNOWN window naming that candidate, counted for no pane.
   */
  ownerUnknown?: { label: string | null }
  /** A Monitor watcher or a Workflow run rather than a background command; absent for a shell. */
  kind?: 'monitor' | 'workflow'
  /**
   * A SAVED ROW NOT CONFIRMED YET: put back from the saved board,
   * and neither a look this run nor the read has spoken for it. Shown as last
   * recorded, with when harNES last checked it (null: never); never proved
   * alive, so a quit names it under "may still be running". Also
   * every RUNNING row no fresh proof of life made by this harNES confirms
   * (read or restored); it reads UNCONFIRMED and is in no live count (isLive).
   */
  checkedAt?: number | null
}

/**
 * NEEDS ATTENTION, or not. A shell a restart took, or one harNES lost contact
 * with, is news until the owner has seen it. A stop on purpose, a command that
 * ran to its own time limit, and one that exited detached are DONE at once. A
 * real failure stays until it is cleared. OUTCOME UNKNOWN is history.
 */
export function needsAttention(s: Pick<ShellView, 'state' | 'reason' | 'seen'>): boolean {
  if (s.state === 'running' || s.state === 'done' || s.state === 'time-limit' || s.state === 'ended' || s.state === 'outcome-unknown') return false
  if (s.reason?.kind === 'killed') return false
  if (s.state === 'lost-contact' || s.reason?.kind === 'restart') return s.seen !== true
  return true
}

/** A shell whose being opened matters: any that ended. Its owner has read the outcome, so it leaves NEEDS YOU (core/questView, `read`). */
export const seenMatters = (s: Pick<ShellView, 'state'>): boolean => s.state !== 'running'

/** A shell as the host's row reads it, and as mercWork counts it. Ended ones ride on `left`. */
export function asMerc(s: ShellView): Mercenary {
  const uncertain = s.state === 'lost-contact' || s.state === 'outcome-unknown'
  const running = s.state === 'running' && !s.detached
  return {
    agentId: s.id,
    label: s.description,
    agentType: 'shell',
    model: null,
    state: running ? 'working' : 'left',
    currentTool: null,
    tokens: 0,
    hasReport: true,
    finishedAt: s.endedAt ?? (uncertain && s.reason?.kind === 'lost' ? s.reason.since : null),
    startedAt: s.startedAt,
    parentKey: null,
    // One launch, one id: the task id is its attempt.
    attempt: s.id,
    ...(s.receipt ? { receipt: s.receipt } : {}),
    ...(s.endSeenAt !== undefined ? { endSeenAt: s.endSeenAt } : {}),
    // Its pane is closed, or not proved its own; it is still going.
    ...(s.state === 'running' && s.detached ? { running: true } : {}),
    ...(uncertain
      ? { uncertain: { state: s.state as 'lost-contact' | 'outcome-unknown', since: s.reason?.kind === 'lost' ? s.reason.since : null } }
      : {}),
    // Its output was opened: collected (core/questView).
    ...(uncertain || (!running && s.seen === true) ? { read: s.seen === true } : {}),
    ...(s.detached ? { owner: { state: 'detached' as const, ...s.detached } } : {}),
    ...(s.ownerUnknown && !s.detached ? { owner: { state: 'unknown' as const, label: s.ownerUnknown.label } } : {}),
    ...(s.checkedAt !== undefined ? { checkedAt: s.checkedAt } : {}),
  }
}

/**
 * A pane's shells as core/subagents mercWork takes them, the same list in main
 * and in the window: commands, never mercs; a running one keeps the pane at
 * work only with a proof of life, and never while it serves a port.
 */
export function shellWorkList(list: readonly ShellView[]): { kind: string; name: string; counts: false; mercs: Mercenary[]; holds: (m: Mercenary) => boolean; stalled: (m: Mercenary) => boolean; word: (m: Mercenary) => string } {
  const holding = new Set(list.filter((s) => isLive(s) && !s.serving && !s.ownerUnknown).map((s) => s.id))
  const byId = new Map(list.map(s => [s.id, s]))
  return {
    kind: SHELLS_KEY, name: 'SHELLS', counts: false, mercs: list.map(asMerc),
    holds: m => holding.has(m.agentId),
    word: m => shellWord(byId.get(m.agentId)),
    stalled: m => {
      const shell = byId.get(m.agentId)
      return !!shell && (!!shell.detached || needsAttention(shell))
    },
  }
}

/**
 * RUNNING, CONFIRMED: the only rows that read RUNNING, light the
 * prompt, are in the card's chip and the band, and (unless serving a port or
 * of no proved pane) keep a pane at work, are named as running by the quit
 * warning and are covered by a teardown. A running row no look this run has
 * confirmed is held (`checkedAt`): it reads UNCONFIRMED with when it was last
 * seen running, and a quit names it under "may still be running".
 */
export function isLive(s: Pick<ShellView, 'state' | 'alive' | 'checkedAt' | 'detached'>): boolean {
  return s.state === 'running' && s.alive === true && s.checkedAt === undefined && !s.detached
}

/** What the window reads: each pane's shells worth listing, newest first. Detached ones under core/quests ORPHAN_DETACHED. */
export type ShellsView = Record<string, ShellView[]>

/** The shells of one book worth listing. */
export function listShells(
  book: ShellBook,
  paneId: string,
  ctx: ShellContext,
  extra: {
    lastOutputAt?: ReadonlyMap<string, number>
    cleared?: ReadonlySet<string>
    serving?: ReadonlySet<string>
    seen?: ReadonlySet<string>
    /** Only these (a book still being read lists only what was saved). */
    only?: ReadonlySet<string> | null
  } = {},
): ShellView[] {
  const out: ShellView[] = []
  for (const s of book.shells.values()) {
    if (extra.only && !extra.only.has(s.id)) continue
    const v = viewOf(s, paneId, ctx, extra)
    if (v) out.push(v)
  }
  return out.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
}

/**
 * AN END WITH NO TIME ON RECORD: when harNES first saw it (the record's own
 * mark), else the notice it ages from, else the look that found nothing left.
 * Null while it runs, or when its end is on record.
 */
export function endSeenOf(s: Pick<ShellRecord, 'endSeenAt' | 'noWriterAt'>, j: Pick<ShellJudgement, 'state' | 'endedAt' | 'agesFrom'>): number | null {
  if (j.state === 'running' || j.endedAt !== null) return null
  return s.endSeenAt ?? j.agesFrom ?? s.noWriterAt ?? null
}

/** Keep the first sight of an untimed end on the shell; let it go if it runs after all. Returns true when it changed. */
/**
 * `wroteAt`: its output's last write. FIRST FOUND IN A LOG, already over, with no
 * time for its end: as old as its own last sign of life, never as new as the look.
 */
export function noteEndSeen(s: ShellRecord, j: ShellJudgement | null, now: number, wroteAt: number | null = null): boolean {
  if (j?.state === 'running') {
    if (s.endSeenAt === undefined) return false
    delete s.endSeenAt
    return true
  }
  if (!j || j.endedAt !== null || s.endSeenAt !== undefined) return false
  const signs = [wroteAt, s.aliveAt].filter((x): x is number => x !== null)
  s.endSeenAt = s.watched ? (endSeenOf(s, j) ?? now) : signs.length ? Math.max(...signs) : (s.startedAt ?? endSeenOf(s, j) ?? now)
  return true
}

/**
 * ENDED, ITS LAUNCHER NEVER TOLD, NOT OPENED, IN THE LAST DAY (core/questView):
 * it needs the owner, and closing its pane must not take it away (core/quests owedEnding).
 */
export function owedShell(s: ShellRecord, j: ShellJudgement, seen: boolean, now: number, awaits?: (id: string) => boolean): boolean {
  if (j.state === 'running' || seen || shellReceipt(s, j).state === 'delivered') return false
  // NOTHING IS FILED UNSEEN (main/askBook awaits): however old its end.
  if (awaits?.(s.id)) return true
  const from = j.endedAt ?? endSeenOf(s, j)
  return from === null || now - from < QUEST_FRESH_MS
}

/** Past a day since its end, and still nobody was told or looked: listed, and kept. */
export const unlooked = (s: ShellRecord, j: ShellJudgement, seen: boolean, ctx: ShellContext): boolean =>
  ctx.awaits?.(s.id) === true && owedShell(s, j, seen, ctx.now, ctx.awaits)

/** One shell as a row, or null when it is not listed (finished cleanly, cleared, a day past its end). */
export function viewOf(
  s: ShellRecord,
  paneId: string,
  ctx: ShellContext,
  extra: { lastOutputAt?: ReadonlyMap<string, number>; cleared?: ReadonlySet<string>; serving?: ReadonlySet<string>; seen?: ReadonlySet<string> } = {},
): ShellView | null {
  const j = judge(s, ctx)
  if (!j) return null
  if (j.state !== 'running') {
    if (extra.cleared?.has(s.id)) return null
    const from = listedFrom(j)
    if (from !== null && ctx.now - from > RECENT_MS && !unlooked(s, j, extra.seen?.has(s.id) === true, ctx)) return null
  }
  return {
    id: s.id,
    paneId,
    description: s.description,
    state: j.state,
    startedAt: s.startedAt,
    endedAt: j.endedAt,
    lastOutputAt: extra.lastOutputAt?.get(s.id) ?? null,
    reason: j.reason,
    serving: j.state === 'running' && (extra.serving?.has(s.id) ?? false),
    alive: j.alive,
    helper: s.helper ? (s.helperName ?? s.helper) : null,
    exitCode: j.exitCode,
    ...(seenMatters(j) && extra.seen?.has(s.id) ? { seen: true } : {}),
    ...(s.kind !== 'shell' ? { kind: s.kind } : {}),
    ...(j.state !== 'running' ? { receipt: shellReceipt(s, j) } : {}),
    ...((at) => (at !== null ? { endSeenAt: at } : {}))(endSeenOf(s, j)),
  }
}

/**
 * DID THE AGENT THAT LAUNCHED IT GET THE OUTCOME? Only a record says so:
 *  - its notice read as delivered (a user or system row in the launcher's
 *    transcript, the pane's or a helper's): delivered, at that row's time;
 *  - its launcher's own TaskStop, or its own kill (agentKill): the agent stopped it, so it knows;
 *  - stopped by a harNES quit on record: settled when it happened. The quit
 *    took the agent too and the owner asked for it, so nothing waits on anyone;
 *  - an end mark, a lost writer, a notice read only as queued: unconfirmed.
 */
export function shellReceipt(s: Pick<ShellRecord, 'notice'>, j: Pick<ShellJudgement, 'state' | 'reason'>): NonNullable<Mercenary['receipt']> {
  const n = s.notice
  if (n?.from === 'stop') return { state: 'delivered', at: n.at }
  if (n?.deliveredAt != null) return { state: 'delivered', at: n.deliveredAt }
  if (j.reason?.kind === 'killed' && j.reason.by === 'agent') return { state: 'delivered', at: n?.at ?? null }
  if (j.reason?.kind === 'restart' && j.reason.by === 'harNES') return { state: 'delivered', at: j.reason.at }
  if (j.reason?.kind === 'closed') return { state: 'delivered', at: j.reason.at }
  return { state: 'unconfirmed', at: null }
}

/** A shell record's receipt, as core/quests recordReceipt reads it back. Nothing while it runs. */
function shellReceiptExtra(s: Pick<ShellRecord, 'notice'>, j: Pick<ShellJudgement, 'state' | 'reason'> | null): { receipt?: string; receiptAt?: number | null } {
  if (j === null || j.state === 'running') return {}
  const r = shellReceipt(s, j)
  return { receipt: r.state, receiptAt: r.at }
}

/** HH:MM in the viewer's own time. */
export function clockOf(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** A reason in words: "harNES restarted at 12:26", "exit 1". */
export function reasonText(r: ShellReason | null, now?: number): string | null {
  if (!r) return null
  // On the screen a time says its day once it is not today's (`now`); saved, the clock alone.
  const at = (t: number) => (now === undefined ? `at ${clockOf(t)}` : atTime(t, now))
  const since = (t: number) => (now === undefined ? clockOf(t) : sinceTime(t, now))
  switch (r.kind) {
    case 'restart': {
      // The helpers' words for the same facts (core/questPlain standingLine). No proven end: only what is known.
      if (r.by === 'harNES') return r.at !== null ? `stopped when harNES quit ${at(r.at)}` : 'stopped when harNES quit'
      const last = r.at ?? r.after
      return typeof last === 'number' ? `last active ${at(last)}, then its session closed` : 'its session closed'
    }
    case 'exit':
      if (r.code !== null && TERMINATED.has(r.code)) return `a stop signal ended it, exit ${r.code}; who sent it is not known`
      return r.code !== null ? `exit ${r.code}` : 'it failed'
    case 'stopped':
      return 'stopped before it finished'
    case 'killed':
      // A bare `killed` notice: who or what killed it is not on record, so no cause is given.
      return r.by === 'agent' ? (r.code !== undefined ? `its agent killed it, exit ${r.code}` : 'its agent stopped it') : null
    case 'time-limit':
      return `ran to its ${r.limit.replace(/^timeout /, '').replace(/^([\d.]+)$/, '$1s')} limit${r.code !== null ? `, exit ${r.code}` : ''}`
    case 'detached':
      return 'it ended, exit code unknown'
    case 'closed':
      return `stopped when its pane was closed ${at(r.at)}`
    case 'lost':
      return r.since !== null ? `no word from it since ${since(r.since)}` : 'nothing writes to it now'
    case 'unknown':
      return 'how it ended is not on record'
  }
}

/** The quit warning's words, or null when nothing would be lost. */
export function quitWarning(running: number, panes: readonly string[], unproven = 0, unprovenPanes: readonly string[] = []): string | null {
  const out: string[] = []
  if (running > 0) {
    const where = panes.length ? ` (${panes.join(', ')})` : ''
    out.push(`${running} background command${running === 1 ? ' is' : 's are'} still running${where}. Quitting stops ${running === 1 ? 'it' : 'them'}.`)
  }
  // Listed running, with no proof either way: said as such, never left out.
  if (unproven > 0) {
    const where = unprovenPanes.length ? ` (${unprovenPanes.join(', ')})` : ''
    out.push(`${unproven}${running > 0 ? ' more' : ''} background command${unproven === 1 ? '' : 's'}${where} may still be running. harNES cannot check ${unproven === 1 ? 'it' : 'them'} yet.`)
  }
  return out.length ? out.join(' ') : null
}

/**
 * The quit warning's words for workflows, or null. A workflow runs inside its
 * agent's process: quitting harNES stops that process, and the workflow with it.
 */
export function workflowWarning(running: number, panes: readonly string[], unproven = 0, unprovenPanes: readonly string[] = []): string | null {
  const out: string[] = []
  if (running > 0) {
    const where = panes.length ? ` (${panes.join(', ')})` : ''
    out.push(`${running} workflow${running === 1 ? ' is' : 's are'} still running${where}. Quitting stops ${running === 1 ? 'it' : 'them'}.`)
  }
  if (unproven > 0) {
    const where = unprovenPanes.length ? ` (${unprovenPanes.join(', ')})` : ''
    out.push(`${unproven}${running > 0 ? ' more' : ''} workflow${unproven === 1 ? '' : 's'}${where} may still be running. harNES cannot check ${unproven === 1 ? 'it' : 'them'} yet.`)
  }
  return out.length ? out.join(' ') : null
}

/** How much of an output file the window is sent. The file has the rest. */
export const OUTPUT_TAIL_BYTES = 16 * 1024
/** How much of a command the window is sent: the whole of any real one, a cut past it said as cut. */
export const COMMAND_MAX = 256 * 1024
/** How much of a command a saved record keeps. */
export const RECORD_COMMAND_MAX = 2000

/** An output's tail made readable: colour codes out, carriage-return redraws collapsed. */
export function cleanOutput(text: string): string {
  return text
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .split('\n')
    .map((l) => (l.includes('\r') ? l.split('\r').filter(Boolean).pop() ?? '' : l))
    .join('\n')
    .replace(/\s+$/, '')
}

/**
 * WHAT A SHELL'S OUTPUT SAYS IT IS, for another feature to claim.
 *
 * `codex exec` prints `session id: <uuid>` in the header at the top of its
 * output, and that uuid is the id of the Codex job another feature may already
 * list. The shell asks the host whether any id here is claimed and, if one is,
 * leaves the shell out: one job, one row. (A copy of the Codex camp's own
 * reader, on purpose: features do not import each other.)
 */
export function claimIdsIn(text: string): string[] {
  const out: string[] = []
  const re = /session id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) out.push(m[1]!.toLowerCase())
  return out
}

/** How much of an output file's head is read for those ids. Codex's header is a few hundred bytes. */
export const CLAIM_HEAD_BYTES = 4 * 1024
/**
 * A running shell whose head has none is looked at again until its output
 * passes this size or it has run this long: the header can land a moment
 * after the shell starts, and a server that prints little must not be read
 * every few seconds for days.
 */
export const CLAIM_LOOK_BYTES = 2 * 1024
export const CLAIM_LOOK_MS = 2 * 60_000

// --- the reading checkpoint (main/checkpoint facts) ----------------------------

/** The facts kind of this reader's checkpoints: a new shape reads an old file as none. */
/**
 * v2: notices only from their producer, monitors, process
 * identities, and each helper transcript's own identity. A v1 checkpoint may
 * hold a notice quoted in a tool's output, so it is read as
 * none and the session is read again from its start.
 */
// v3: a notice keeps when it was delivered to its launcher (deliveredAt); a v2 book merged that away.
// v4: deliveries into a running turn (core/delivery), and the kill calls open as a shell was signalled (agentKill).
export const SHELL_FACTS = 'shells-book-v7'

/** One helper transcript's cursor, with what tells this file from a replacement. */
export interface ChildCursorFacts {
  through: number
  helper: string | null
  /** Inode and birth when the host's stat gave them. */
  ino?: number | null
  born?: number | null
  /** The hash of its first `headLen` bytes, read when it was read. */
  head?: string | null
  headLen?: number | null
  /**
   * A FORK'S RECORD: its meta says it is a fork; how many launch
   * rows (`<fork-boilerplate>`) the read has passed, how many it must pass
   * before a row is its own, and the time of the one that started its own
   * rows. Absent for a helper that is no fork.
   */
  fork?: { seen: number; need: number; at: number | null } | null
}

export interface ShellFacts {
  /** 3 since fork cursors; a 2 is read only for a session with no fork read into (see the reader). */
  v: 2 | 3
  shells: ShellRecord[]
  unplaced: ShellRecord[]
  pending: Array<[string, PendingCall]>
  ended: Array<[string, number]>
  /** Each helper transcript's cursor, by file: read through `through`, and which file it was. */
  children: Record<string, ChildCursorFacts>
}

/** One shell from anywhere off disk, parsed hostilely. */
export function cleanShell(v: unknown): ShellRecord | null {
  const o = rec(v)
  const id = str(o['id'])
  if (!id) return null
  const n = rec(o['notice'])
  const t = rec(o['trailer'])
  const notice: Notice | null = typeof n['status'] === 'string'
    ? {
        status: n['status'],
        exitCode: num(n['exitCode']),
        at: num(n['at']),
        orphan: n['orphan'] === true,
        ...(n['diedAt'] !== undefined ? { diedAt: num(n['diedAt']) } : {}),
        ...(n['from'] === 'stop' ? { from: 'stop' as const } : {}),
        ...(typeof n['toolUseId'] === 'string' ? { toolUseId: n['toolUseId'] } : {}),
        ...(typeof n['deliveredAt'] === 'number' && Number.isFinite(n['deliveredAt']) ? { deliveredAt: n['deliveredAt'] } : {}),
      }
    : null
  const ts = t['status']
  const trailer: Trailer | null = ts === 'completed' || ts === 'failed' || ts === 'killed' || ts === 'detached' ? { status: ts, exitCode: num(t['exitCode']), at: num(t['at']) } : null
  return {
    id,
    toolUseId: str(o['toolUseId']) ?? '',
    description: str(o['description']) || 'Background command',
    command: str(o['command']) ?? '',
    startedAt: num(o['startedAt']),
    outputFile: str(o['outputFile']),
    notice,
    helper: str(o['helper']),
    helperName: str(o['helperName']),
    trailer,
    aliveAt: num(o['aliveAt']),
    noWriterAt: num(o['noWriterAt']),
    kind: o['kind'] === 'monitor' ? 'monitor' : o['kind'] === 'workflow' ? 'workflow' : 'shell',
    timeoutMs: num(o['timeoutMs']),
    launchedAt: num(o['launchedAt']),
    procs: cleanProcs(o['procs']),
    workDir: str(o['workDir']),
    ...(num(o['probeFailedAt']) !== null ? { probeFailedAt: num(o['probeFailedAt']) } : {}),
    ...(o['limitFired'] === true ? { limitFired: true } : {}),
    ...(o['named'] === true ? { named: true } : {}),
    ...(o['outputEndAt'] === null || num(o['outputEndAt']) !== null ? { outputEndAt: num(o['outputEndAt']) } : {}),
    ...(typeof rec(o['timeLimit'])['limit'] === 'string' && (rec(o['timeLimit'])['limit'] as string).length > 0
      ? { timeLimit: { limit: rec(o['timeLimit'])['limit'] as string, endAt: num(rec(o['timeLimit'])['endAt']) } }
      : {}),
    ...(str(o['session']) ? { session: str(o['session'])! } : {}),
    ...(o['ownerGuess'] === true ? { ownerGuess: true } : {}),
    ...(o['agentKill'] === true ? { agentKill: true, ...(o['killOld'] === true ? { killOld: true } : {}) } : {}),
    ...(num(o['endSeenAt']) !== null ? { endSeenAt: num(o['endSeenAt']) as number } : {}),
    ...(num(rec(o['quit'])['at']) !== null ? { quit: { at: num(rec(o['quit'])['at']) as number, endedAt: num(rec(o['quit'])['endedAt']), code: num(rec(o['quit'])['code']) } } : {}),
    ...(o['watched'] === true ? { watched: true } : {}),
    ...(num(o['leadStop']) !== null ? { leadStop: num(o['leadStop']) as number } : {}),
    ...(num(o['closedAt']) !== null ? { closedAt: num(o['closedAt']) as number } : {}),
    ...(Array.isArray(o['jobs']) ? { jobs: o['jobs'].filter((x): x is string => typeof x === 'string' && x.length > 0) } : {}),
    ...(num(o['commandCut']) !== null && (num(o['commandCut']) as number) > 0 ? { commandCut: num(o['commandCut']) as number } : {}),
  }
}

/** At most this many processes are kept per task. */
const PROCS_MAX = 8

/** Process identities from anywhere off disk: an array of { pid, birth }, or "pid:birth,…" from a record. */
export function cleanProcs(v: unknown): ProcId[] {
  const raw: unknown[] = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',').map((x) => { const [p, b] = x.split(':'); return { pid: Number(p), birth: Number(b) } }) : []
  const out: ProcId[] = []
  for (const x of raw) {
    const o = rec(x)
    const pid = num(o['pid'])
    const birth = num(o['birth'])
    if (pid !== null && pid > 0 && Number.isInteger(pid) && birth !== null && birth > 0) out.push({ pid, birth })
  }
  return out.slice(0, PROCS_MAX)
}

export function bookFacts(book: ShellBook, children: ShellFacts['children']): ShellFacts {
  return {
    v: 3,
    shells: [...book.shells.values()],
    unplaced: [...book.unplaced.values()],
    pending: [...book.pending.entries()],
    ended: [...book.ended.entries()],
    children,
  }
}

export function isShellFacts(x: unknown): x is ShellFacts {
  const o = rec(x)
  return (o['v'] === 2 || o['v'] === 3) && Array.isArray(o['shells']) && Array.isArray(o['unplaced']) && Array.isArray(o['pending']) && Array.isArray(o['ended']) && typeof o['children'] === 'object' && o['children'] !== null
}

/** A book and its helper cursors back from facts. Anything malformed is dropped, never trusted. */
export function bookFromFacts(f: ShellFacts): { book: ShellBook; children: ShellFacts['children'] } {
  const book = newBook()
  for (const v of f.shells) {
    const s = cleanShell(v)
    if (s) book.shells.set(s.id, s)
  }
  for (const v of f.unplaced) {
    const s = cleanShell(v)
    if (s && TASK_ID.test(s.id)) book.unplaced.set(s.id, s)
  }
  for (const e of f.pending) {
    if (!Array.isArray(e) || typeof e[0] !== 'string') continue
    const p = rec(e[1])
    book.pending.set(e[0], { description: str(p['description']) ?? '', command: str(p['command']) ?? '', at: num(p['at']), ...(p['tool'] === 'Monitor' || p['tool'] === 'Workflow' ? { tool: p['tool'] } : {}), ...(num(p['answeredAt']) !== null ? { answeredAt: num(p['answeredAt']) } : {}), ...(p['kill'] === true ? { kill: true, helper: str(p['helper']), ...(str(p['task']) ? { task: str(p['task'])! } : {}) } : {}) })
    if (p['kill'] === true && num(p['answeredAt']) === null) book.kills.add(e[0])
  }
  for (const e of f.ended) if (Array.isArray(e) && typeof e[0] === 'string') book.ended.set(e[0], num(e[1]) ?? 0)
  const children: ShellFacts['children'] = {}
  for (const [file, c] of Object.entries(rec(f.children))) {
    const o = rec(c)
    const through = num(o['through'])
    if (through !== null && through >= 0) {
      const k = rec(o['fork'])
      const seen = num(k['seen'])
      const need = num(k['need'])
      const fork = seen !== null && need !== null && seen >= 0 && need >= 1 ? { seen, need, at: num(k['at']) } : null
      children[file] = { through, helper: str(o['helper']), ino: num(o['ino']), born: num(o['born']), head: str(o['head']), headLen: num(o['headLen']), ...(fork ? { fork } : {}) }
    }
  }
  return { book, children }
}

// --- quest records --------------------------------------------------------------

/** What this feature saves: the records, and the legacy fields an older build reads. */
export interface ShellsSaved {
  cleared: string[]
  seen: string[]
  running: Record<string, { file: string; shells: unknown[] }>
}

const QUEST_STATE: Record<ShellState, QuestState> = {
  running: 'working',
  done: 'done',
  stopped: 'stopped',
  failed: 'failed',
  'time-limit': 'time-limit',
  ended: 'ended-unknown',
  'lost-contact': 'lost-contact',
  'outcome-unknown': 'outcome-unknown',
}

/**
 * ONE SHELL AS A QUEST RECORD, with everything needed to put it back: its
 * launch, the notice and end mark it ended on, and the proofs of life and
 * death main collected. A shell's task id is its attempt (one launch, one id).
 */
export function shellQuestRecord(
  s: ShellRecord,
  j: ShellJudgement | null,
  where: { paneId: string | null; file: string | null; sessionId: string | null; ownerLabel: string | null; now: number },
  marks: { cleared: boolean; seen: boolean; detachedAt?: number | null },
): QuestRecord {
  const state = questStateOf(j)
  const n = s.notice
  const t = s.trailer
  return newRecord('shell', s.id, {
    attemptId: s.id,
    parentKey: s.helper,
    paneId: where.paneId,
    sessionId: where.sessionId,
    // First seen under a guessed binding, not proved since: its pane is only the candidate.
    ownerProof: s.ownerGuess ? 'heuristic' : 'transcript',
    ownerLabel: where.ownerLabel,
    title: s.description,
    state,
    startedAt: s.startedAt,
    lastObservedAt: s.aliveAt,
    process: s.procs[0] ?? null,
    endedAt: j?.endedAt ?? null,
    exitCode: j?.exitCode ?? null,
    cause: j ? reasonText(j.reason) : null,
    evidence: [{ source: 'transcript', fileId: where.file, offset: null, eventId: s.toolUseId || null, eventAt: s.startedAt }],
    seenAttempt: marks.seen ? s.id : null,
    clearedAttempt: marks.cleared ? s.id : null,
    detachedAt: marks.detachedAt ?? null,
    extra: {
      file: where.file,
      toolUseId: s.toolUseId,
      command: s.command.slice(0, RECORD_COMMAND_MAX),
      ...(s.command.length > RECORD_COMMAND_MAX || s.commandCut ? { commandCut: Math.max(0, s.command.length - RECORD_COMMAND_MAX) + (s.commandCut ?? 0) } : {}),
      outputFile: s.outputFile,
      helper: s.helper,
      helperName: s.helperName,
      aliveAt: s.aliveAt,
      noWriterAt: s.noWriterAt,
      noticeStatus: n?.status ?? null,
      noticeCode: n?.exitCode ?? null,
      noticeAt: n?.at ?? null,
      noticeOrphan: n?.orphan ?? null,
      noticeDiedAt: n?.diedAt ?? null,
      noticeFrom: n?.from ?? null,
      noticeDeliveredAt: n?.deliveredAt ?? null,
      ...shellReceiptExtra(s, j),
      trailerStatus: t?.status ?? null,
      trailerCode: t?.exitCode ?? null,
      trailerAt: t?.at ?? null,
      noticeToolUseId: n?.toolUseId ?? null,
      kind: s.kind,
      timeoutMs: s.timeoutMs,
      launchedAt: s.launchedAt,
      procs: s.procs.length ? s.procs.map((p) => `${p.pid}:${p.birth}`).join(',') : null,
      workDir: s.workDir,
      probeFailedAt: s.probeFailedAt ?? null,
      limitFired: s.limitFired === true ? true : null,
      named: s.named === true ? true : null,
      ...(s.outputEndAt !== undefined ? { outputEndAt: s.outputEndAt } : {}),
      ...(s.timeLimit ? { timeLimit: s.timeLimit.limit, timeLimitEndAt: s.timeLimit.endAt } : {}),
      ...(s.ownerGuess ? { ownerGuess: true } : {}),
      ...(s.agentKill ? { agentKill: true, ...(s.killOld ? {} : { killRule: KILL_RULE }) } : {}),
      endSeenAt: j ? endSeenOf(s, j) : null,
      ...(s.watched ? { watched: true } : {}),
      ...(s.leadStop !== undefined ? { leadStop: s.leadStop } : {}),
      ...(s.closedAt !== undefined ? { closedAt: s.closedAt } : {}),
      ...(s.jobs?.length ? { jobs: s.jobs.join(',') } : {}),
      ...(j?.reason?.kind === 'restart' && j.reason.by === 'harNES' ? { quitAt: j.reason.at } : {}),
    },
  })
}

/** A record back to the shell it was made from (a legacy `working` record carries only its launch). */
export function shellFromRecord(r: QuestRecord): ShellRecord | null {
  if (r.kind !== 'shell') return null
  const x = r.extra ?? {}
  const s = (k: string) => (typeof x[k] === 'string' ? (x[k] as string) : null)
  const n = (k: string) => (typeof x[k] === 'number' ? (x[k] as number) : null)
  return cleanShell({
    id: r.nativeId,
    toolUseId: s('toolUseId') ?? '',
    description: r.title ?? 'Background command',
    command: s('command') ?? '',
    startedAt: r.startedAt,
    outputFile: s('outputFile'),
    helper: s('helper') ?? r.parentKey,
    helperName: s('helperName'),
    aliveAt: n('aliveAt'),
    noWriterAt: n('noWriterAt'),
    notice: s('noticeStatus') ? { status: s('noticeStatus'), exitCode: n('noticeCode'), at: n('noticeAt'), orphan: x['noticeOrphan'] === true, ...(x['noticeDiedAt'] !== undefined && x['noticeDiedAt'] !== null ? { diedAt: n('noticeDiedAt') } : {}), from: s('noticeFrom'), toolUseId: s('noticeToolUseId'), deliveredAt: n('noticeDeliveredAt') } : null,
    trailer: s('trailerStatus') ? { status: s('trailerStatus'), exitCode: n('trailerCode'), at: n('trailerAt') } : null,
    kind: s('kind'),
    timeoutMs: n('timeoutMs'),
    launchedAt: n('launchedAt'),
    procs: s('procs') ?? (r.process ? [r.process] : []),
    workDir: s('workDir'),
    probeFailedAt: n('probeFailedAt'),
    limitFired: x['limitFired'] === true,
    named: x['named'] === true,
    ...(r.sessionId ? { session: r.sessionId } : {}),
    ...('outputEndAt' in x ? { outputEndAt: x['outputEndAt'] } : {}),
    ...(typeof x['timeLimit'] === 'string' ? { timeLimit: { limit: x['timeLimit'], endAt: x['timeLimitEndAt'] } } : {}),
    ...(x['ownerGuess'] === true ? { ownerGuess: true } : {}),
    // Only an exit a kill can explain; one an older rule gave is judged again.
    ...(x['agentKill'] === true && TERMINATED.has(n('noticeCode')) ? { agentKill: true, ...(x['killRule'] !== KILL_RULE ? { killOld: true } : {}) } : {}),
    // Saved ended before this was kept: as old as the record's own evidence, never as new as this launch.
    ...(typeof x['endSeenAt'] === 'number' ? { endSeenAt: x['endSeenAt'] } : r.state !== 'working' && r.endedAt === null ? { endSeenAt: n('noticeAt') ?? n('aliveAt') ?? r.startedAt ?? r.lastObservedAt } : {}),
    ...(typeof x['commandCut'] === 'number' ? { commandCut: x['commandCut'] } : {}),
    // Saved at work by a build that kept no mark of it: harNES had seen it so.
    ...(x['watched'] === true || (x['watched'] === undefined && r.state === 'working' && typeof x['aliveAt'] === 'number') ? { watched: true } : {}),
    ...(typeof x['leadStop'] === 'number' ? { leadStop: x['leadStop'] } : {}),
    ...(typeof x['closedAt'] === 'number' ? { closedAt: x['closedAt'] } : {}),
    ...(typeof x['jobs'] === 'string' ? { jobs: x['jobs'].split(',') } : {}),
    ...(r.state === 'stopped-on-quit' ? { quit: { at: n('quitAt') ?? r.endedAt, endedAt: r.endedAt, code: r.exitCode } } : {}),
  })
}

/**
 * THE SAVED SHELL STATE AS QUEST RECORDS: `{ cleared, seen, running }`, or a
 * bare array of cleared ids from before SEEN. A running entry becomes a
 * `working` record owned by its pane, its fields in `extra`. Idempotent.
 */
export function legacyShellRecords(state: unknown): QuestRecord[] {
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : [])
  const o = state && typeof state === 'object' && !Array.isArray(state) ? (state as Record<string, unknown>) : null
  const out = new Map<string, QuestRecord>()
  const at = (id: string): QuestRecord => {
    let r = out.get(id)
    if (!r) out.set(id, (r = newRecord('shell', id, { attemptId: id, ownerProof: 'legacy', state: 'ended-unknown', evidence: [{ source: 'legacy', fileId: null, offset: null, eventId: null, eventAt: null }] })))
    return r
  }
  // CLEARED FIRST, so their order (newest last, which the cap keeps) survives the round trip.
  for (const id of o ? ids(o['cleared']) : ids(state)) at(id).clearedAttempt = id
  for (const id of o ? ids(o['seen']) : []) at(id).seenAttempt = id
  const running = o && o['running'] && typeof o['running'] === 'object' && !Array.isArray(o['running']) ? (o['running'] as Record<string, unknown>) : {}
  for (const [paneId, v] of Object.entries(running)) {
    const k = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
    const file = typeof k['file'] === 'string' ? k['file'] : null
    if (!file || !Array.isArray(k['shells'])) continue
    for (const raw of k['shells']) {
      const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
      const id = typeof s['id'] === 'string' && s['id'] ? s['id'] : null
      if (!id) continue
      const r = at(id)
      Object.assign(r, {
        paneId,
        state: 'working',
        title: typeof s['description'] === 'string' ? s['description'] : null,
        startedAt: typeof s['startedAt'] === 'number' && Number.isFinite(s['startedAt']) ? s['startedAt'] : null,
        evidence: [{ source: 'legacy', fileId: file, offset: null, eventId: null, eventAt: null }],
        extra: {
          file,
          toolUseId: typeof s['toolUseId'] === 'string' ? s['toolUseId'] : '',
          command: typeof s['command'] === 'string' ? s['command'] : '',
          outputFile: typeof s['outputFile'] === 'string' ? s['outputFile'] : null,
        },
      })
    }
  }
  return [...out.values()]
}

/** Records back to the legacy state (what an older build reads). */
export function recordsToShells(records: readonly QuestRecord[]): ShellsSaved {
  const cleared: string[] = []
  const seen: string[] = []
  const running: ShellsSaved['running'] = {}
  for (const r of records) {
    if (r.kind !== 'shell') continue
    if (r.clearedAttempt !== null && r.clearedAttempt === r.attemptId) cleared.push(r.nativeId)
    if (r.seenAttempt !== null && r.seenAttempt === r.attemptId) seen.push(r.nativeId)
    const file = r.extra?.['file']
    if (r.state === 'working' && r.paneId && r.detachedAt === null && typeof file === 'string') {
      const list = (running[r.paneId] ??= { file, shells: [] })
      list.shells.push({
        id: r.nativeId,
        toolUseId: typeof r.extra?.['toolUseId'] === 'string' ? r.extra['toolUseId'] : '',
        description: r.title ?? '',
        command: typeof r.extra?.['command'] === 'string' ? r.extra['command'] : '',
        startedAt: r.startedAt,
        outputFile: typeof r.extra?.['outputFile'] === 'string' ? r.extra['outputFile'] : null,
      })
    }
  }
  return { cleared, seen, running }
}

/** The saved state, whichever shape it was saved in: records first, the legacy fields otherwise. */
export function savedShellRecords(state: unknown): QuestRecord[] {
  const o = state && typeof state === 'object' && !Array.isArray(state) ? (state as Record<string, unknown>) : null
  if (o && Array.isArray(o['records'])) return cleanRecords(o['records'])
  return legacyShellRecords(state)
}

/** A shell's state in the row's words. Stopped on purpose, a time limit and an unknown end carry no ✗. */
export function shellWord(s: ShellView | undefined): string {
  if (!s) return '✗ STOPPED'
  // Its agent's own stop; a bare `killed` notice names no cause.
  if (s.reason?.kind === 'killed') return s.reason.by === 'agent' ? 'STOPPED' : 'KILLED'
  switch (s.state) {
    case 'running':
      // No look this run has confirmed it: never RUNNING, never in the chip or the band.
      return isLive(s) || (s.detached && s.checkedAt === undefined) ? 'RUNNING' : 'UNCONFIRMED'
    case 'done':
      return 'DONE'
    case 'failed':
      return '✗ FAILED'
    case 'time-limit':
      return 'TIME LIMIT'
    case 'ended':
      return 'ENDED'
    case 'lost-contact':
      return 'LOST CONTACT'
    case 'outcome-unknown':
      return 'OUTCOME UNKNOWN'
    default:
      return '✗ STOPPED'
  }
}

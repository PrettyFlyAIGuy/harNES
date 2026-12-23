/**
 * CLAUDE CODE'S OWN WORD ON WHETHER IT IS WAITING FOR YOU.
 *
 * Every interactive Claude Code process keeps `<configDir>/sessions/<pid>.json`
 * with its `sessionId` and a `status`: `idle`, `busy` (a prompt in flight) or
 * `waiting`, and with `waiting` a `waitingFor`: "permission prompt", "input
 * needed" (AskUserQuestion) or "dialog open" (the /resume picker and the like).
 * Recorded on 2.1.331; see the status plan, section 1.
 *
 * WHY IT IS READ. The screen heuristic calls a pane HELP when a
 * caret and a decision phrase are both anywhere on screen - and a reply that
 * asked "Which do you want: ...?" earlier on, under Claude Code's own
 * "new task? /clear" hint, is both. That pane showed HELP while Claude Code's
 * own file said `idle`. The file is the agent saying it; the screen is harNES
 * guessing.
 *
 * Pure: the host reads the folder and the process table and hands both in.
 */

import type { SessionRecordSample } from './binding'

/** `idle`, `busy`, `waiting`, and since 2.1.35x `shell` (idle, a background command of its own still running); a later one may be new. */
export type ClaudeRunStatus = string
export const KNOWN_STATUSES: ReadonlySet<string> = new Set(['idle', 'busy', 'waiting', 'shell'])

export interface ClaudePidFile {
  pid: number
  sessionId: string
  status: ClaudeRunStatus
  /** Only with `waiting`. Kept as written: an unknown value is not guessed at. */
  waitingFor: string | null
}

/**
 * What the file says about HELP.
 *  - `help`: waiting on a permission prompt or an AskUserQuestion. HELP.
 *  - `quiet`: idle, busy, idle with a command running (`shell`), or a dialog open. Never HELP, whatever the screen says.
 *  - `unknown`: a shape not seen before. The caller keeps the screen's word.
 */
export type ClaudeHelpVerdict = 'help' | 'quiet' | 'unknown'

/** The waits that are a question for you. "dialog open" is the user's own picker. */
const HELP_WAITS: ReadonlySet<string> = new Set(['permission prompt', 'input needed'])
const QUIET_WAITS: ReadonlySet<string> = new Set(['dialog open'])

/** Parse one pid file. Null for anything partial, foreign or malformed. */
export function parseClaudePidFile(text: string): ClaudePidFile | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    // Caught mid-write, or not ours.
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.pid !== 'number' || !Number.isInteger(r.pid) || r.pid <= 0) return null
  if (typeof r.sessionId !== 'string' || r.sessionId.length === 0) return null
  // A STATUS NOT SEEN BEFORE COSTS THE WORD ON HELP (helpVerdict: unknown), never the session: dropped whole, a pane
  // after a /clear with a command running was not followed (such a record says `shell`).
  if (typeof r.status !== 'string' || r.status.length === 0) return null
  return {
    pid: r.pid,
    sessionId: r.sessionId,
    status: r.status,
    waitingFor: typeof r.waitingFor === 'string' ? r.waitingFor : null,
  }
}

/**
 * The same file as a SESSION RECORD: which process holds which session, where,
 * started when. What core/binding checks before a pane is bound to a session
 * it did not launch. Null for anything partial or foreign.
 */
export function parseSessionRecord(text: string): SessionRecordSample | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.pid !== 'number' || !Number.isInteger(r.pid) || r.pid <= 0) return null
  if (typeof r.sessionId !== 'string' || r.sessionId.length === 0) return null
  const s = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v : null)
  return { pid: r.pid, sessionId: r.sessionId, kind: s(r.kind), cwd: s(r.cwd), procStart: s(r.procStart) }
}

export function helpVerdict(file: ClaudePidFile | null): ClaudeHelpVerdict {
  if (!file) return 'unknown'
  // `shell` is idle with a command of its own running. Asking for something it writes `waiting` all the same (three
  // permission prompts seen with a command running).
  if (file.status === 'idle' || file.status === 'busy' || file.status === 'shell') return 'quiet'
  if (file.status !== 'waiting') return 'unknown'
  if (file.waitingFor !== null && HELP_WAITS.has(file.waitingFor)) return 'help'
  if (file.waitingFor !== null && QUIET_WAITS.has(file.waitingFor)) return 'quiet'
  return 'unknown'
}

/** A pid file with what it says it is, when it was read: `interactive`, or `bg` for a background job. */
type WithKind = ClaudePidFile & { record?: { kind: string | null } | null }

/** A background job's file: never the pane's agent, not even alone. One that states no kind may be the agent's. */
export const isJobFile = (f: WithKind): boolean => (f.record?.kind ?? 'interactive') !== 'interactive'

export interface PidFileChoice<T extends WithKind = WithKind> {
  /** Live pid files in the pane's config directory. Dead pids already removed. */
  files: readonly T[]
  /** Live processes whose file could not be read at this look (half written): the agent's may be among them. */
  unread?: readonly number[]
  /** The session ids this pane is known by: its own id, an adopted id. */
  sessionIds: readonly string[]
  /**
   * Whether a pid runs inside the pane's terminal. Null when the process table
   * could not be read, or the pane has no terminal.
   */
  inPane: ((pid: number) => boolean) | null
  /** Whether a process descends from another. Absent when the process table could not be read. */
  descends?: (pid: number, from: number) => boolean
}

/**
 * WHICH FILE IS THIS PANE'S. By session id first; when two processes hold the
 * same session, the one running inside the pane's terminal. With no session
 * match (a /clear moves the file to a new id), the file whose process runs
 * inside the pane's terminal. Anything ambiguous is null: the screen decides.
 *
 * WHAT THE AGENT STARTED RUNS INSIDE THE TERMINAL TOO: a background
 * job, a `claude -p`. Each keeps a file, so there were several, the choice was
 * null, and a terminal's new agent, or a pane after a /clear, was not followed:
 * its helpers and commands had no quest. The agent is the one all the others
 * descend from; when that one's file cannot be read just now, nobody answers for it.
 */
export function choosePidFile<T extends WithKind>(c: PidFileChoice<T>): T | null {
  const under = (pid: number, from: number): boolean => pid !== from && c.descends?.(pid, from) === true
  const agentOf = (inside: readonly T[]): T | null => {
    const top = inside.find((f) => inside.every((x) => x === f || under(x.pid, f.pid))) ?? null
    return top && c.unread?.some((pid) => c.inPane?.(pid) && under(top.pid, pid)) ? null : top
  }
  const files = c.files.filter((f) => !isJobFile(f))
  const known = new Set(c.sessionIds.filter((s) => s.length > 0))
  const bySession = files.filter((f) => known.has(f.sessionId))
  if (bySession.length === 1) return bySession[0]!
  if (!c.inPane) return null
  return agentOf((bySession.length > 1 ? bySession : files).filter((f) => c.inPane!(f.pid)))
}

/** Is `pid` the root or one of its descendants, given a pid -> parent map. */
export function isDescendant(pid: number, root: number, parents: ReadonlyMap<number, number>): boolean {
  let at: number | undefined = pid
  // Bounded: a malformed table with a cycle must not hang the tick.
  for (let hops = 0; at !== undefined && at > 0 && hops < 64; hops++) {
    if (at === root) return true
    at = parents.get(at)
  }
  return false
}

/** A status word harNES does not know, and the version that wrote it, for the log. Null when it knows it. */
export function unknownStatus(f: Pick<ClaudePidFile, 'status'>, text: string): { status: string; version: string } | null {
  if (KNOWN_STATUSES.has(f.status)) return null
  const v = (JSON.parse(text) as { version?: unknown }).version
  // One word, never a sentence: whatever stands there goes into the log.
  return { status: /^[\w-]{1,40}$/.test(f.status) ? f.status : '(not a word)', version: typeof v === 'string' && /^[\w.+-]{1,40}$/.test(v) ? v : 'unknown' }
}

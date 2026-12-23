/**
 * CLAUDE'S OWN BACKGROUND JOBS: the sessions Claude Code runs in the
 * background (`claude --bg`, a "bg" job), each with a folder in
 * `~/.claude/jobs/<id>/` and, while its process lives, a `kind: "bg"` file in
 * `~/.claude/sessions/<pid>.json`.
 *
 * harNES showed none of it. On 2026-12-10 a pane read IDLE for six hours while
 * a bg job it started worked (and ran Codex). So each one a pane starts is
 * listed in that pane's quest log, under CLAUDE JOBS, and counts as work
 * while it runs.
 *
 * Pure here: reading a job's state, and deciding which pane started it. Main
 * reads the files and the process table.
 */

import type { Mercenary } from '@shared/types'
import { QUIET_LINE } from '@core/questPlain'
import { awaiting, asMerc, hiredWord, needsLook, type HiredJob, type HiredState } from './core'

/** The camp's key, and the kind of its work list (core/subagents mercWork). */
export const CLAUDE_JOBS_KEY = 'hired-claude'

/** A job not working is listed for this long after it last changed. */
export const CLAUDE_JOB_RECENT_MS = 24 * 60 * 60_000
/**
 * A job whose state says working, with no live process of its own, is still
 * taken at its word while its state file changed this recently (its session
 * file can lag); after that it is LOST CONTACT, never DONE.
 */
export const CLAUDE_JOB_DIED_MS = 30 * 60_000

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const time = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? v : NaN
  return Number.isFinite(t) ? t : null
}

/** What one `~/.claude/jobs/<id>/state.json` says. */
export interface ClaudeJobState {
  /** The job's short id: its folder's name, and `jobId` in its session file. */
  id: string
  /** `working`, `done`, `blocked`, `stopped`, ... as Claude Code writes it. */
  phase: string
  /** Its state file says it waits for the owner, whatever `phase` says: `tempo: "blocked"`, or with no tempo, what it `needs`. */
  waits?: boolean
  name: string | null
  /** What it was asked. */
  intent: string | null
  /** What it asks, while it waits. Absent: nothing says. */
  ask?: string
  /** Do its fields say it rests: `working`, `tempo: "idle"` and nothing of its own running? Null: a field is missing or new to us, so nothing is said. */
  rests: boolean | null
  /** Interrupted then, and at rest since (restedAt): it waits for the owner's next message. */
  restedAt?: number
  /** Idle over two looks, and not known to wait: said on its row, never on record. */
  quiet?: true
  /** Its last word: the result when it has one, else its latest detail line. */
  answer: string | null
  /** What it is doing, or why it is blocked. */
  detail: string | null
  createdAt: number | null
  updatedAt: number | null
  /** When it last reached an end (done, blocked, stopped...), as Claude Code writes it. */
  lastTerminalAt?: number | null
  /** The pane id named by `--plugin-dir …/summon-link/<pane id>` among its launch flags, when harNES started its parent. */
  linkPane: string | null
  model: string | null
  sessionId: string | null
  /** Its own transcript, for the report's file. */
  transcript: string | null
  cwd: string | null
}

/**
 * The job's transcript from `linkScanPath`. Claude Code writes the session's
 * folder there (`…/<session id>`), not the
 * transcript beside it (`…/<session id>.jsonl`): read as a file, the folder
 * gave nothing, and every `codex exec` the job ran went unseen.
 */
export function transcriptOf(scanPath: string | null): string | null {
  if (!scanPath) return null
  const p = scanPath.replace(/\/+$/, '')
  return p.endsWith('.jsonl') ? p : `${p}.jsonl`
}

/** Read a job's state.json. Null when it is not one. */
export function readClaudeJob(id: string, text: string): ClaudeJobState | null {
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(text))
  } catch {
    return null
  }
  const phase = str(o['state'])
  if (!phase) return null
  const flags = Array.isArray(o['respawnFlags']) ? o['respawnFlags'].filter((x): x is string => typeof x === 'string') : []
  const flag = (name: string): string | null => {
    const i = flags.indexOf(name)
    return i >= 0 ? (flags[i + 1] ?? null) : null
  }
  const plugin = flags.filter((_, i) => flags[i - 1] === '--plugin-dir')
  const link = plugin.map((d) => /\/summon-link\/([^/]+)\/?$/.exec(d)?.[1] ?? null).find((x) => x !== null) ?? null
  const output = rec(o['output'])
  // The question itself, without the word Claude Code puts before it.
  const needs = str(o['needs'])?.replace(/^answer:\s*/i, '') ?? null
  // A QUESTION LEAVES `state: "working"` (2.1.354): the wait is in `tempo`, and what it asks in `needs`.
  const tempo = str(o['tempo'])
  const over = phase === 'done' || phase === 'failed' || phase === 'stopped'
  const waits = !over && (tempo !== null ? tempo === 'blocked' : needs !== null)
  return {
    id,
    phase,
    ...(waits ? { waits: true } : {}),
    ...((phase === 'blocked' || waits) && needs ? { ask: needs } : {}),
    rests: restsBy(o, phase, tempo),
    name: str(o['name']),
    intent: str(o['intent']),
    // Blocked, its question is its latest word; an older run's result is not.
    answer: (phase === 'blocked' || waits ? needs : null) ?? str(output['result']) ?? str(o['detail']),
    detail: needs ?? str(o['detail']),
    createdAt: time(o['createdAt']),
    updatedAt: time(o['updatedAt']) ?? time(o['lastTerminalAt']),
    lastTerminalAt: time(o['lastTerminalAt']) ?? time(o['firstTerminalAt']),
    linkPane: link,
    model: flag('--model'),
    sessionId: str(o['sessionId']),
    transcript: transcriptOf(str(o['linkScanPath'])),
    cwd: str(o['cwd']),
  }
}

const IN_FLIGHT = new Set(['tasks', 'queued', 'kinds', 'drainableMonitors'])
const TEMPOS = new Set(['active', 'blocked', 'idle'])
/**
 * DOES ITS STATE FILE SAY IT RESTS with nothing of its own running (S19)? Every
 * field must be there and known: a shape not seen before says nothing (null).
 * `inFlight` counts its commands, helpers and watches (2.1.355); `fan` names its
 * helpers, one not done having no `doneAt`.
 */
function restsBy(o: Record<string, unknown>, phase: string, tempo: string | null): boolean | null {
  if (phase !== 'working') return false
  if (tempo === null || !TEMPOS.has(tempo)) return null
  if (tempo !== 'idle') return false
  const f = o['inFlight']
  if (!f || typeof f !== 'object' || Array.isArray(f)) return null
  const n = f as Record<string, unknown>
  if (Object.keys(n).some((k) => !IN_FLIGHT.has(k))) return null
  if (typeof n['tasks'] !== 'number' || typeof n['queued'] !== 'number' || typeof n['drainableMonitors'] !== 'number' || !Array.isArray(n['kinds'])) return null
  if (n['tasks'] > 0 || n['queued'] > 0 || n['drainableMonitors'] > 0 || n['kinds'].length > 0) return false
  const fan = o['fan']
  if (fan != null && !Array.isArray(fan)) return null
  if (Array.isArray(fan) && fan.some((x) => typeof rec(x)['doneAt'] !== 'number')) return false
  return o['needs'] == null ? true : null
}

/** Tools that make a session go on by itself later. A timer is in no field of the job's state file. */
const WAKERS = new Set(['ScheduleWakeup', 'CronCreate', 'Monitor', 'RemoteTrigger', 'Workflow'])
const NAMES_WAKER = new RegExp(`"name"\\s*:\\s*"(?:${[...WAKERS].join('|')})"`)
/** Did this line call one? A list of the tools it may use names them too, and sets nothing. A line that cannot be read may have. */
function setsWaker(line: string): boolean {
  if (!NAMES_WAKER.test(line)) return false
  try {
    const o = rec(JSON.parse(line))
    const c = rec(o['message'])['content']
    return o['type'] === 'assistant' && Array.isArray(c) && c.some((b) => rec(b)['type'] === 'tool_use' && WAKERS.has(String(rec(b)['name'])))
  } catch {
    return true
  }
}

/**
 * WAS ITS LAST TURN INTERRUPTED, and has nothing come since (S19)? When, or null.
 * Only then does an idle `working` job wait for the owner: on real
 * jobs one that ended its turn by itself while `working` went on by
 * itself later, most of the time, up to hours after (a timer, a task, another agent). One that
 * ever set itself a timer or a watch may still go on: null.
 */
export function interruptedAt(transcript: string): number | null {
  const lines = transcript.split('\n')
  if (lines.some(setsWaker)) return null
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i]!.trim()) continue
    let o: Record<string, unknown>
    try {
      o = rec(JSON.parse(lines[i]!))
    } catch {
      return null
    }
    if (o['isSidechain'] === true) continue
    if (o['type'] === 'queue-operation' || o['type'] === 'assistant' || (o['type'] === 'system' && /fire|wake|schedul/i.test(String(o['subtype'])))) return null
    if (o['type'] !== 'user') continue
    const c = rec(o['message'])['content']
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => str(rec(b)['text']) ?? '').join('') : ''
    return text.startsWith('[Request interrupted by user') ? time(o['timestamp']) : null
  }
  return null
}

/** The job as it stands once it is known to rest since `at`: what it says is that, never the last thing it did. */
export const restedJob = (j: ClaudeJobState, at: number): ClaudeJobState => ({ ...j, restedAt: at, ask: 'Stopped. Waiting for your next message.' })

/** A `kind: "bg"` session file: the job's live process. */
export interface BgSession {
  pid: number
  jobId: string
  /** `busy` while it works a turn, `idle` between, `waiting` for an answer or a permission. */
  status: string | null
  /** What it waits for, in Claude Code's words, while `waiting`. */
  waitingFor?: string | null
  /** When its process started, as `ps -o lstart` prints it: tells a reused pid apart. */
  procStart?: string | null
  /** Its process's birth, as harNES's own look has it (epoch ms); set once it is matched. */
  birth?: number
}

/** Read `~/.claude/sessions/<pid>.json`. Null unless it is a bg job's. */
export function readBgSession(text: string): BgSession | null {
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(text))
  } catch {
    return null
  }
  if (o['kind'] !== 'bg' || typeof o['pid'] !== 'number') return null
  const jobId = str(o['jobId'])
  return jobId ? { pid: o['pid'] as number, jobId, status: str(o['status']), ...(str(o['waitingFor']) ? { waitingFor: str(o['waitingFor']) } : {}), procStart: str(o['procStart']) } : null
}

/** One row of the process table. */
export interface ProcRow {
  ppid: number
  command: string
  /** When it was born (epoch ms, to the second), when the table read it (main/liveness); absent or null otherwise. */
  birth?: number | null
}

/** `--spawned-by {"pid":123,...}` on Claude's daemon: the process that asked for it. */
export function spawnedBy(command: string): number | null {
  const m = /--spawned-by\s+(\{.*?\})(?:\s+--|\s*$)/.exec(command)
  if (!m) return null
  try {
    const pid = rec(JSON.parse(m[1]!))['pid']
    return typeof pid === 'number' ? pid : null
  } catch {
    const loose = /"pid"\s*:\s*(\d+)/.exec(m[1]!)
    return loose ? Number(loose[1]) : null
  }
}

/**
 * WHICH PANE A LIVE PROCESS BELONGS TO: walk up from it. A pane's own
 * process (its pty) or anything under it is that pane's; Claude's daemon,
 * which bg jobs run under, names who asked for it (`--spawned-by`), and the
 * walk goes on from there. Null when no pane is found.
 */
export function paneOfProcess(pid: number, table: ReadonlyMap<number, ProcRow>, panePids: ReadonlyMap<number, string>): string | null {
  let cur: number | null = pid
  for (let i = 0; i < 64 && cur !== null && cur > 1; i++) {
    const pane = panePids.get(cur)
    if (pane) return pane
    const row = table.get(cur)
    if (!row) return null
    const asked = spawnedBy(row.command)
    cur = asked ?? row.ppid
  }
  return null
}

/**
 * WHERE A CLAUDE JOB STANDS, in its own words, kept: `working`, `blocked`
 * (NEEDS INPUT: it waits on you), `done`, `failed`, `stopped`. A recorded
 * `stopped` is STOPPED, never DONE. `live` is its own process, matched by pid
 * and birth (a reused pid is not it): while that works a turn it is working.
 * Written as working with no live process: working while the file is fresh,
 * then LOST CONTACT if harNES saw it at work, OUTCOME UNKNOWN if it never did.
 * A word not known yet is OUTCOME UNKNOWN.
 */
export function claudeJobState(
  j: Pick<ClaudeJobState, 'phase' | 'updatedAt'> & Partial<Pick<ClaudeJobState, 'waits' | 'restedAt'>>,
  live: Pick<BgSession, 'status'> | null,
  now: number,
  seenAtWork = false,
): HiredState {
  // ANY OF ITS RECORDS SAYING IT WAITS IS ENOUGH: to be asked for nothing is better than a wait nobody sees.
  // Each is rewritten when it is answered. A state file that says it is over is believed over its own `tempo`.
  const over = j.phase === 'done' || j.phase === 'failed' || j.phase === 'stopped'
  if (j.restedAt !== undefined && !over) return 'needs-input'
  if (live?.status === 'waiting' || (j.waits && !over)) return 'needs-input'
  if (live?.status === 'busy') return 'working'
  switch (j.phase) {
    case 'working':
      if (live) return 'working'
      if (j.updatedAt !== null && now - j.updatedAt < CLAUDE_JOB_DIED_MS) return 'working'
      return seenAtWork ? 'lost-contact' : 'outcome-unknown'
    case 'blocked':
      return 'needs-input'
    case 'done':
      return 'done'
    case 'failed':
      return 'failed'
    case 'stopped':
      return 'stopped'
    default:
      return 'outcome-unknown'
  }
}

/**
 * THE TIME A CLAUDE JOB'S RECORD GIVES ITS END, by what it says. A recorded
 * end (done, failed, stopped) is at its `lastTerminalAt`. A job written as
 * working and gone (LOST CONTACT, OUTCOME UNKNOWN) has no end on record, only
 * its last write: `updatedAt`, never an earlier turn's `lastTerminalAt`, so
 * "no word from it since HH:MM" names its last word. Null while it
 * works or waits on you.
 */
export function claudeJobEndedAt(j: Pick<ClaudeJobState, 'updatedAt' | 'lastTerminalAt'>, state: HiredState): number | null {
  if (state === 'working' || state === 'needs-input') return null
  if (state === 'lost-contact' || state === 'outcome-unknown') return j.updatedAt ?? j.lastTerminalAt ?? null
  return j.lastTerminalAt ?? j.updatedAt
}

/** What a waiting job's row and its DETAILS say: what it asks, or that it does. */
export const claudeJobAsk = (j: Pick<ClaudeJobState, 'id' | 'ask'>): string => j.ask ?? `It's waiting for your answer. Run: claude attach ${j.id}`

/** A Claude job as a row of the hired list (HiredJob), owned by `paneId`. */
export function claudeJobRow(j: ClaudeJobState, paneId: string, state: HiredState): HiredJob {
  // WAITING, its line is what it asks, or that it does: never the last thing it did.
  const ask = state === 'needs-input' ? claudeJobAsk(j) : null
  return {
    id: `claude-job:${j.id}`,
    paneId,
    route: 'link',
    task: j.name ?? j.intent?.split('\n')[0]?.slice(0, 72) ?? 'Claude job',
    prompt: j.intent,
    state,
    startedAt: j.createdAt,
    finishedAt: state === 'working' ? null : claudeJobEndedAt(j, state),
    lastCommand: state === 'done' ? null : (ask ?? (state === 'working' && j.quiet ? QUIET_LINE : j.detail)),
    answer: (ask ?? j.answer)?.slice(0, 8000) ?? null,
    model: j.model,
    effort: null,
    provider: null,
    file: j.transcript ?? '',
    agent: 'claude',
    phase: j.phase,
    ...(j.restedAt !== undefined ? { rested: true } : {}),
  }
}

/** A Claude job is listed while it works or waits on you, and for a day after it last changed. */
export function claudeJobWorthListing(j: Pick<ClaudeJobState, 'updatedAt' | 'createdAt'>, state: HiredState, now: number): boolean {
  if (state === 'working' || state === 'needs-input') return true
  const at = j.updatedAt ?? j.createdAt
  return at !== null && now - at <= CLAUDE_JOB_RECENT_MS
}

/** A Claude job as the host's merc row reads it. */
export function claudeJobMerc(j: HiredJob): Mercenary {
  return asMerc(j, 'claude job')
}

/** A pane's Claude jobs as core/subagents mercWork takes them: the same list in main and in the camp. */
export function claudeJobWorkList(jobs: readonly HiredJob[]): { kind: string; name: string; mercs: Mercenary[]; stalled: (m: Mercenary) => boolean; open: (m: Mercenary) => boolean; word: (m: Mercenary) => string | null } {
  const words = new Map(jobs.map(j => [j.id, hiredWord(j)]))
  const look = new Set(jobs.filter(needsLook).map((j) => j.id))
  return { kind: CLAUDE_JOBS_KEY, name: 'CLAUDE JOBS', mercs: jobs.map(claudeJobMerc), stalled: (m) => look.has(m.agentId), open: awaiting(jobs), word: m => words.get(m.agentId) ?? null }
}

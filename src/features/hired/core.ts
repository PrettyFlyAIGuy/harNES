/**
 * MERCS HIRED FROM THE OTHER LLM: the `codex exec` jobs a pane's agent starts.
 *
 * The owner mostly asks Claude to run Codex rather than summoning, and harNES
 * showed none of it. Measured over three weeks: 577 launches; of the 92 that
 * never reported back to Claude, 71 had finished normally in Codex - they did
 * not die, nobody saw the result. So each job a pane starts is listed in the
 * quest log under that pane, in a camp of its own (CODEX MERCS), with its
 * state and, when it finishes, what it said.
 *
 * ACCURATE OR SAYS SO. A job is listed
 * under a pane only on proof that the pane started it; where two panes could
 * have, it goes under OWNER UNKNOWN; a job no board pane is tied to stays off
 * the board. It is DONE only on Codex's own word for its newest turn; a job
 * whose writer is gone with no end written is LOST CONTACT, and a run that
 * leaves no record is never DONE, only ENDED (its answer file written) or
 * OUTCOME UNKNOWN.
 *
 * Pure here: titles, launches, ownership, rows and records. The record reader
 * is rollout.ts.
 */

import type { Mercenary } from '@shared/types'
import {
  ORPHAN_DETACHED, ORPHAN_UNKNOWN, PANE_CLOSED_CAUSE, SESSION_ENDED_CAUSE, cleanRecords, isActive, isSeen, newRecord, questPlacement,
  type OwnerProof, type QuestRecord, type QuestState,
} from '@core/quests'
import { queueDelivery } from '@core/delivery'
import { absorbRollout, newRolloutFacts, type RolloutFacts } from './rollout'

export const HIRED_KEY = 'hired'

/** Ended work is listed this long after it ended; unresolved work stays until seen or cleared. */
export const RECENT_MS = 24 * 60 * 60_000

/**
 * Where a hired job stands, in core/quests words. `working` and `needs-input`
 * are its pane's work; `done` is Codex's or Claude's own word; `ended-unknown`
 * is a run that left its answer file and nothing else (ENDED); the rest owe
 * an answer.
 */
export type HiredState =
  | 'working'
  | 'needs-input'
  | 'done'
  | 'failed'
  | 'stopped'
  | 'lost-contact'
  | 'outcome-unknown'
  | 'ended-unknown'

/** What one Codex record says. */
export interface JobReading {
  id: string
  cwd: string
  startedAt: number | null
  /** `codex_exec` for a job an agent started; anything else is a person's own Codex. */
  originator: string | null
  /** What it was asked, as a short title. See jobTitle. */
  task: string | null
  /** What it was asked, as written, up to PROMPT_MAX. */
  prompt: string | null
  /** Its newest turn ended with Codex's own `task_complete`. */
  done: boolean
  /** Its newest turn was aborted (`turn_aborted`). */
  aborted: boolean
  /** Its newest turn is still open. */
  open: boolean
  /** The last command it ran, while it is working. */
  lastCommand: string | null
  /** Its answer: the newest turn's final message, once that turn is done. */
  answer: string | null
  model: string | null
  /** The effort its newest turn ran at (`turn_context.effort`), as recorded. */
  effort: string | null
  /**
   * Who serves the model (`model_provider` in the header): `openai` for
   * Codex's own, or a local or other provider the person configured.
   */
  provider: string | null
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** A title is at most this long. The row clamps it to two lines besides. */
export const TITLE_MAX = 72
/** How much of a prompt the window is sent. The record has the rest. */
export const PROMPT_MAX = 2000

const NAMED = /^(?:title|quest)\s*:\s*(.+)$/i
const ROLE = /^(?:you are|you're|you will be|act as|acting as)\s+/i
const DOING =
  /\b(?:reviewing|auditing|checking|evaluating|testing|editing|assessing|analy[sz]ing|inspecting|comparing|writing|fixing|verifying|investigating|researching|summari[sz]ing|debugging|critiquing|designing|rewriting|reading|judging|planning|implementing|building|drafting|refactoring|examining|proofreading|scoring|ranking)\b/gi
const ROLE_NOUN = /^(?:an?\s+|the\s+)?(?:[\w-]+\s+){0,4}?(reviewer|auditor|editor|critic|tester|judge)\s+(?:of|for)\s+(.+)$/i
const ROLE_VERB: Record<string, string> = { reviewer: 'Review', auditor: 'Audit', editor: 'Edit', critic: 'Critique', tester: 'Test', judge: 'Judge' }
const ACTION =
  /^(?:review|audit|check|find|read|compare|write|fix|verify|evaluate|assess|analy[sz]e|investigate|summari[sz]e|test|inspect|critique|identify|determine|list|rank|propose|draft|implement|look|give|explain|research|search|design|rewrite|edit|score|judge|confirm|examine|study|answer|decide|recommend|produce|create|build|run|watch|do|make|report|tell|debug|refactor|plan|proofread|update|add|remove|generate|suggest|describe|extract|convert|translate|measure|count|estimate|validate|trace|locate|diagnose|reproduce)\b/i

const upperFirst = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

/** Down to TITLE_MAX: at a clause boundary when there is one, else at a word. */
function clip(raw: string): string | null {
  const s = raw.replace(/\s+/g, ' ').replace(/^[#*\s]+|[*\s]+$/g, '').replace(/[.:;,]+$/, '')
  if (!s) return null
  if (s.length <= TITLE_MAX) return s
  const head = s.slice(0, TITLE_MAX)
  const clause = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(': '), head.lastIndexOf(' ('), head.lastIndexOf(' - '))
  if (clause >= 20) return head.slice(0, clause)
  const word = head.lastIndexOf(' ')
  return `${head.slice(0, word > 20 ? word : TITLE_MAX - 1)}…`
}

/**
 * A SHORT TITLE FOR A JOB THAT HAS NONE.
 *
 * A Codex job has no title, only its prompt, and the quest log used the
 * prompt's first paragraph: a wall of text per job, opening "You are an
 * independent reviewer…" on nearly all of them. In order:
 *
 *   1. A first line `Title: …`, which the launch rule asks the agent to write.
 *   2. The first sentence, when it says what to do.
 *   3. When the first sentence sets a role instead ("You are …"): the work
 *      named inside it ("You are reviewing X" is "Reviewing X"; "a reviewer of
 *      X" is "Review X"), else the first later sentence that opens with an
 *      instruction, else the role itself without "You are".
 *
 * The role sentence is never simply dropped: it is often the only place the
 * job is named. The whole prompt stays one click away, in the report.
 */
export function jobTitle(prompt: string | null): string | null {
  if (!prompt) return null
  const lines = prompt.split('\n').map((l) => l.trim()).filter(Boolean)
  const first = lines[0]
  if (!first) return null
  const named = NAMED.exec(first.replace(/^[#*\s]+/, ''))
  if (named) return clip(named[1]!)
  // A sentence can wrap over lines; it cannot run across a blank one.
  const sentences = prompt
    .slice(0, 2400)
    .split(/\n\s*\n/)
    .flatMap((para) => para.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+(?=[A-Z"'([])/))
    .map((s) => s.trim())
    .filter(Boolean)
  const lead = sentences[0] ?? first
  if (!ROLE.test(lead)) return clip(lead)
  const role = lead.replace(ROLE, '')
  for (const m of role.matchAll(DOING)) {
    const rest = role.slice(m.index)
    // "a writing assistant" names a role, not work: the work has an object.
    if (rest.split(/\s+/).length >= 4) return clip(upperFirst(rest))
  }
  const noun = ROLE_NOUN.exec(role)
  if (noun) return clip(`${ROLE_VERB[noun[1]!.toLowerCase()]} ${noun[2]}`)
  const act = sentences.slice(1, 10).find((s) => ACTION.test(s))
  if (act) return clip(act)
  return clip(upperFirst(role.replace(/^(?:an?|the)\s+/i, '')))
}

/** A record's facts as the window's reading. Null until its header is read. */
export function jobReading(f: RolloutFacts): JobReading | null {
  if (!f.id) return null
  const t = f.turn
  const done = t !== null && t.outcome === 'done'
  return {
    id: f.id,
    cwd: f.cwd,
    startedAt: f.startedAt,
    originator: f.originator,
    task: jobTitle(f.asked),
    prompt: f.asked ? f.asked.slice(0, PROMPT_MAX) : null,
    done,
    aborted: t !== null && t.outcome === 'aborted',
    open: t === null || t.outcome === 'open',
    lastCommand: f.lastCommand,
    answer: done ? (t!.answer ?? f.lastSaid) : null,
    model: f.model,
    effort: f.effort,
    provider: f.provider,
  }
}

/**
 * Read a whole Codex record (`~/.codex/sessions/…/rollout-*.jsonl`) at once.
 * Lines that do not parse, and kinds it does not know, are skipped: the format
 * has changed between Codex versions and will again. Main follows records a
 * line at a time instead (rollout.ts); this is the same fold.
 */
export function readJob(lines: readonly string[]): JobReading | null {
  const f = newRolloutFacts()
  for (const line of lines) absorbRollout(f, line)
  return jobReading(f)
}

export interface PaneRef {
  id: string
  /** The Claude session the pane is running, which names its scratch folders. */
  sessionId: string | null
  cwd: string
  lastPromptAt: number | null
  /**
   * The numbers naming the pane's scratchpad, `/tmp/claude-<uid>/s/<n>/`:
   * Claude Code's scratchpad is not under the session's own folder. Main
   * works out the session's number, and adds any the transcript states.
   */
  scratchIds?: readonly string[]
  /** "P3 HARNES": how OWNER UNKNOWN names it as a candidate. */
  label?: string
  /** When its session began: a job begun before it cannot be its. */
  since?: number | null
  /**
   * Folders that are only ever this pane's: its Claude background jobs' own
   * folders (`<config>/jobs/<id>/`) and their session scratch folders. A job
   * whose folder is inside one is the pane's, as exactly as its scratchpad.
   */
  ownDirs?: readonly string[]
  /** Its Claude jobs' session ids, whose scratch folders are the pane's too. */
  jobSessions?: readonly string[]
}

/**
 * How an owner was proved. `scratch` (the job ran in the pane's session
 * folder or scratchpad), `output` (an output the pane's launch wrote printed
 * the job's id), `launch` (the pane's own Bash call that ran `codex exec`),
 * `process` (its writer runs under the pane), `link` (a Claude job's harNES
 * link). Folder and prompt timing are not proof, and are no longer a route.
 */
export type Route = 'scratch' | 'output' | 'launch' | 'process' | 'link'

/** The core/quests word for each route. */
export const ROUTE_PROOF: Record<Route, OwnerProof> = {
  scratch: 'output',
  output: 'output',
  launch: 'launch-id',
  process: 'ancestry',
  link: 'link',
}

/** A Bash call in a transcript that ran `codex exec`. See absorbLaunch. */
export interface CodexLaunch {
  toolUseId: string
  /** When the call was written. */
  at: number
  /** The command, cut to COMMAND_KEEP: where it ran and what it writes are said near its start. */
  command: string
  /** The background task it became (its shell's id), once its result says so. */
  task: string | null
  /** Codex session ids its own result printed (`session id: …`): exact. */
  sessions?: string[]
  /** Where its background output goes (`backgroundOutputPath`), once its result says so. */
  outPath?: string | null
  /** The same as its result words it, where that field is not given (`Output is being written to: …`). */
  outFile?: string
  /** Who in the pane ran it: null for the pane's own session, else `helper:<agent>` or `claude-job:<id>`. */
  source?: string | null
  /** The folder the transcript ran in, which relative `cd`s start from (a Claude job's own). */
  base?: string | null
  /**
   * Run through a script the transcript wrote earlier with `codex exec` in it
   * (`./scripts/critique.sh 3`): the script's name as written. Its folder is
   * the command's at the call, not sure (the script may move).
   */
  script?: string
  /** How many `codex exec` it runs (a script's, or the command's own). */
  capacity?: number
  /** Sessions it resumes by id (`codex exec resume <id>`): a new turn of that job, exactly. */
  resumes?: string[]
  /** It runs `codex exec resume` naming no id it states (`"$SID"`, `--last`): a new turn of some job in its folder. */
  resumesUnnamed?: boolean
  /**
   * RUN IN THE FOREGROUND, ANSWERED: its call's result came back
   * with no background task, at this time. The job's outcome reached the
   * agent in that result (hired receipt).
   */
  answeredAt?: number | null
}

/** A script a transcript wrote that runs `codex exec`. */
export interface CodexScript {
  /** Its file name, as the call that runs it names its last part. */
  name: string
  /** How many `codex exec` it holds. */
  codex: number
}

/** The Bash calls a transcript has made that ran `codex exec`, oldest first. */
export interface LaunchBook {
  launches: CodexLaunch[]
  /** Scratchpad numbers the transcript states (`scratchpadDirectory` in its environment notes). */
  scratch: string[]
  /** Scripts it wrote that run `codex exec`, so a later call running one is a launch. */
  scripts?: CodexScript[]
  /**
   * THE BACKGROUND TASKS OF ITS LAUNCHES WHOSE END REACHED THIS TRANSCRIPT:
   * task id to the delivered row's time (a `task-notification`
   * user or system row with a final status, never its enqueue). The agent
   * that launched the job was handed its outcome then (jobReceipt).
   */
  delivered: Record<string, number>
  /** When a background task's end was first said, queued or delivered: task id to that row's time. */
  over?: Record<string, number>
}

/** At most this many delivered task ends are kept per transcript (LaunchBook.delivered). */
export const DELIVERED_MAX = 2000

/** The tasks a text of notices says are over. */
function finalNotices(text: string): Array<[id: string, status: string]> {
  const out: Array<[string, string]> = []
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const head = m[1]!.split(/<summary>|<result>|<note>/)[0]!
    const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(head)?.[1]
    const status = /<status>\s*([^<\s]+)\s*<\/status>/.exec(head)?.[1]
    if (id && status && ['completed', 'failed', 'killed', 'stopped'].includes(status)) out.push([id, status])
  }
  return out
}

/** The earliest time said for a task; the oldest go first past the bound (insertion order). */
function noteFirst(into: Record<string, number>, id: string, at: number): boolean {
  if (into[id] !== undefined && into[id]! <= at) return false
  into[id] = at
  const ids = Object.keys(into)
  for (const k of ids.slice(0, Math.max(0, ids.length - DELIVERED_MAX))) delete into[k]
  return true
}

export const newLaunchBook = (): LaunchBook => ({ launches: [], scratch: [], scripts: [], delivered: {}, over: {} })

/**
 * A COMMAND WITH ITS HEREDOC BODIES TAKEN OUT, and the files those bodies
 * were written to. A prompt or a script written with `cat > f <<'EOF'` can
 * say `codex exec` without running it: only what is left runs.
 */
export function stripHeredocs(command: string): { command: string; written: Array<{ file: string; body: string }> } {
  const written: Array<{ file: string; body: string }> = []
  let out = ''
  let rest = command
  const open = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1[^\n]*\n/
  for (let i = 0; i < 50; i++) {
    const m = open.exec(rest)
    if (!m) break
    const head = rest.slice(0, m.index + m[0].length)
    const after = rest.slice(m.index + m[0].length)
    const end = new RegExp(`(?:^|\\n)[\\t ]*${m[2]}[\\t ]*(?:\\n|$)`).exec(after)
    const body = end ? after.slice(0, end.index) : after
    // The file the body goes to: `cat > f <<EOF` or `cat <<EOF > f` on that line.
    const line = head.slice(head.lastIndexOf('\n', m.index) + 1)
    const target = /(?:^|[\s;&|(])(?:cat|tee)\b[^\n<>|]*?>{1,2}\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/.exec(line)?.[1] ?? /<<[^\n]*?>{1,2}\s*("[^"]+"|'[^']+'|[^\s;&|<>]+)/.exec(line)?.[1] ?? /(?:^|[\s;&|(])tee\s+(?:-a\s+)?("[^"]+"|'[^']+'|[^\s;&|<>]+)/.exec(line)?.[1]
    if (target) written.push({ file: unquote(target), body })
    out += head
    rest = end ? after.slice(end.index) : ''
  }
  return { command: out + rest, written }
}

const scriptName = (file: string): string => file.split('/').pop() ?? file

/** Scripts a set of written files makes: those with `codex exec` in them. */
function scriptsIn(written: ReadonlyArray<{ file: string; body: string }>): CodexScript[] {
  return written
    .filter((w) => CODEX_EXEC.test(stripHeredocs(w.body).command))
    .map((w) => ({ name: scriptName(w.file), codex: Math.max(1, stripHeredocs(w.body).command.match(CODEX_EXEC_ALL)?.length ?? 0) }))
}

/** Where a command runs one of these scripts: the index of the call, or -1. */
export function scriptCall(command: string, name: string): number {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`(?:^|[\\s;&|(\`'"])(?:(?:sh|bash|zsh)\\s+)?(?:[^\\s;&|()'"\`]*/)?${esc}(?=$|[\\s;&|)'"\`])`).exec(command)
  if (!m) return -1
  // Writing or reading it is not running it: `cat x.sh`, `chmod +x x.sh`, `> x.sh`.
  const before = command.slice(Math.max(0, m.index - 40), m.index + 1)
  if (/(?:\b(?:cat|chmod|less|head|tail|rm|mv|cp|vi|vim|nano|ls|grep|wc|open|echo)\s+(?:-\S+\s+)*$|>\s*$)/.test(before)) return -1
  return m.index
}
/** A launch's command is kept this long: enough for its folder, its options and its answer file. */
export const COMMAND_KEEP = 2000

/** `"scratchpadDirectory":"/private/tmp/claude-<uid>/s/<n>/scratchpad"` in an environment note. */
const SCRATCH_DIR = /"scratchpadDirectory"\s*:\s*"[^"]*\/s\/(\d+)\/scratchpad"/

/** `codex exec`, possibly with options between (`codex -m x exec`), as a command runs it. */
const CODEX_EXEC = /(?:^|[\s;&|(`'"/])codex(?:\s+-{1,2}[\w-]+(?:[=\s]+(?!exec\b)\S+)?)*\s+exec\b/
const CODEX_EXEC_ALL = new RegExp(CODEX_EXEC.source, 'g')
/** `codex exec … resume`: a resume, whatever it names. */
const RESUME_CALL = new RegExp(`${CODEX_EXEC.source}(?:\\s+-{1,2}[\\w-]+(?:[=\\s]+(?!resume\\b)\\S+)?)*\\s+resume\\b`)

/** How many jobs one launch can start: one per `codex exec` its command names. */
export function launchCapacity(command: string): number {
  return Math.max(1, command.match(CODEX_EXEC_ALL)?.length ?? 0)
}

/** A line that could hold a launch or its result. Most of a transcript is neither. */
export function mayLaunch(line: string): boolean {
  return (
    ((line.includes('"Bash"') || line.includes('"Write"')) && line.includes('codex')) ||
    line.includes('backgroundTaskId') ||
    line.includes('<task-notification>') ||
    line.includes('"scratchpadDirectory"') ||
    line.includes('session id:')
  )
}

/** A line that may run one of the scripts the book knows. */
export function mayRunScript(book: Pick<LaunchBook, 'scripts'>, line: string | Buffer): boolean {
  return Boolean(book.scripts?.length) && line.includes('"Bash"') && book.scripts!.some((sc) => line.includes(sc.name))
}

/**
 * The result of a launch that has none yet. An ordinary call's says nothing of Codex (its stderr sent away, `--json`),
 * so only its id names it: passed over, the job asked for the owner as one nobody was told of (2026-12-23).
 */
export function mayAnswer(book: Pick<LaunchBook, 'launches'>, line: string | Buffer): boolean {
  // Results only: one that never gets its own is looked for in every line of its chat from there on.
  return line.includes('"tool_result"') && book.launches.some((l) => !l.task && l.answeredAt == null && line.includes(l.toolUseId))
}

/** `session id: <uuid>` in printed output, which names the job exactly. */
export function sessionIdsIn(text: string): string[] {
  const out: string[] = []
  const re = /session id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) out.push(m[1]!.toLowerCase())
  return out
}

/**
 * Take in one transcript line: a Bash call that runs `codex exec`, or the
 * result that says which background task it became, where its output goes,
 * and which Codex session it printed. Returns true when it changed what is
 * known. `source` and `base` are stamped on each launch it adds.
 */
export function absorbLaunch(book: LaunchBook, line: string, source: string | null = null, base: string | null = null): boolean {
  if (!mayLaunch(line) && !mayRunScript(book, line) && !mayAnswer(book, line)) return false
  const scratch = line.includes('"scratchpadDirectory"') ? SCRATCH_DIR.exec(line)?.[1] : undefined
  if (scratch && !book.scratch.includes(scratch)) {
    book.scratch.push(scratch)
    return true
  }
  let o: Record<string, unknown>
  try {
    o = rec(JSON.parse(line))
  } catch {
    return false
  }
  const msg = rec(o['message'])
  const at = typeof o['timestamp'] === 'string' ? Date.parse(o['timestamp'] as string) : NaN
  let changed = false
  if (o['type'] === 'assistant' && Array.isArray(msg['content'])) {
    for (const b of msg['content']) {
      const block = rec(b)
      if (block['type'] !== 'tool_use' || typeof block['id'] !== 'string') continue
      const input = rec(block['input'])
      // A SCRIPT WRITTEN with the Write tool that runs `codex exec`.
      if (block['name'] === 'Write' && typeof input['file_path'] === 'string' && typeof input['content'] === 'string') {
        for (const sc of scriptsIn([{ file: input['file_path'] as string, body: input['content'] as string }])) changed = addScript(book, sc) || changed
        continue
      }
      if (block['name'] !== 'Bash') continue
      const raw = input['command']
      if (typeof raw !== 'string' || !Number.isFinite(at)) continue
      const { command, written } = stripHeredocs(raw)
      for (const sc of scriptsIn(written)) changed = addScript(book, sc) || changed
      // Read twice when a look reaches back over a part already read.
      if (book.launches.some((x) => x.toolUseId === block['id'])) continue
      let l: CodexLaunch | null = null
      if (CODEX_EXEC.test(command)) {
        l = { toolUseId: block['id'] as string, at, command: command.slice(0, COMMAND_KEEP), task: null }
        const n = launchCapacity(command)
        if (n > 1) {
          l.command = command.slice(0, COMMAND_KEEP * 4)
          l.capacity = n
        }
        const resumes = [...command.matchAll(/\bresume\s+(?:-{1,2}[\w-]+(?:[=\s]+\S+)?\s+)*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi)].map((m) => m[1]!.toLowerCase())
        if (resumes.length) l.resumes = [...new Set(resumes)]
        else if (RESUME_CALL.test(command)) l.resumesUnnamed = true
      } else {
        // RUNNING A SCRIPT it wrote earlier that runs `codex exec`.
        const sc = (book.scripts ?? []).find((x) => scriptCall(command, x.name) >= 0)
        if (sc) l = { toolUseId: block['id'] as string, at, command: command.slice(0, COMMAND_KEEP), task: null, script: sc.name, ...(sc.codex > 1 ? { capacity: sc.codex } : {}) }
      }
      if (!l) continue
      if (source) l.source = source
      if (base) l.base = base
      book.launches.push(l)
      changed = true
    }
  }
  // A LAUNCH'S BACKGROUND TASK ENDED AND ITS NOTICE WAS DELIVERED here.
  // Every task's, not only launches read so far: a first look reads a transcript's tail before
  // its older part, so the delivery can be read before the launch it belongs to. Bounded (DELIVERED_MAX).
  // Taken into a running turn, or handed to a helper, it has no user row: the queue's own word is the receipt (core/delivery).
  const enqueued = o['type'] === 'queue-operation' && o['operation'] === 'enqueue' && typeof o['content'] === 'string' && o['content'].trimStart().startsWith('<task-notification>')
  if (enqueued && Number.isFinite(at)) {
    for (const [id] of finalNotices(o['content'] as string)) changed = noteFirst((book.over ??= {}), id, at) || changed
    return changed
  }
  const queued = queueDelivery(o)
  if ((queued || ((o['type'] === 'user' || o['type'] === 'system') && rec(o['origin'])['kind'] === 'task-notification')) && Number.isFinite(at)) {
    const content = queued ? queued.content : msg['content'] ?? o['content']
    const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (rec(b)['type'] === 'text' && typeof rec(b)['text'] === 'string' ? (rec(b)['text'] as string) : '')).join('\n') : ''
    for (const [id] of finalNotices(text)) {
      changed = noteFirst((book.over ??= {}), id, at) || changed
      changed = noteFirst((book.delivered ??= {}), id, at) || changed
    }
    return changed
  }
  if (o['type'] === 'user' && Array.isArray(msg['content'])) {
    const result = rec(o['toolUseResult'])
    const task = typeof result['backgroundTaskId'] === 'string' ? (result['backgroundTaskId'] as string) : null
    const outPath = typeof result['backgroundOutputPath'] === 'string' ? (result['backgroundOutputPath'] as string) : null
    for (const b of msg['content']) {
      const block = rec(b)
      if (block['type'] !== 'tool_result') continue
      const l = book.launches.find((x) => x.toolUseId === block['tool_use_id'])
      if (!l) continue
      if (task && l.task !== task) {
        l.task = task
        changed = true
      }
      if (outPath && l.outPath !== outPath) {
        l.outPath = outPath
        changed = true
      }
      const said = task ? /Output is being written to: (\/.+?\.output)\b/.exec(typeof block['content'] === 'string' ? block['content'] : JSON.stringify(block['content'] ?? ''))?.[1] : undefined
      if (said && l.outFile !== said) {
        l.outFile = said
        changed = true
      }
      // RAN IN THE FOREGROUND: its answer came back in this result.
      if (!task && !l.task && Number.isFinite(at) && l.answeredAt == null) {
        l.answeredAt = at
        changed = true
      }
      // ITS OWN RESULT printed the session: `codex exec` says `session id:` in its header.
      const text = typeof block['content'] === 'string' ? block['content'] : JSON.stringify(block['content'] ?? '')
      for (const id of sessionIdsIn(`${text}\n${typeof result['stdout'] === 'string' ? result['stdout'] : ''}\n${typeof result['stderr'] === 'string' ? result['stderr'] : ''}`)) {
        if ((l.sessions ??= []).includes(id)) continue
        l.sessions.push(id)
        changed = true
      }
    }
  }
  return changed
}

function addScript(book: LaunchBook, sc: CodexScript): boolean {
  const list = (book.scripts ??= [])
  const i = list.findIndex((x) => x.name === sc.name)
  if (i >= 0 && list[i]!.codex === sc.codex) return false
  if (i >= 0) list[i] = sc
  else list.push(sc)
  return true
}

/** How many jobs a launch can start. */
export const capacityOf = (l: Pick<CodexLaunch, 'command' | 'capacity' | 'script'>): number => l.capacity ?? (l.script ? 1 : launchCapacity(l.command))

/** A checkpoint's facts are a launch book, or the reader starts over. */
export function isLaunchBook(x: unknown): x is LaunchBook {
  const o = rec(x)
  // `delivered`: a book from before kept no deliveries, and is read again.
  return Array.isArray(o['launches']) && Array.isArray(o['scratch']) && !!o['delivered'] && typeof o['delivered'] === 'object'
}

/** A path as compared: no trailing slash, and macOS's /private aliases folded. */
export function samePath(p: string): string {
  const t = p.length > 1 ? p.replace(/\/+$/, '') : p
  return t.replace(/^\/private\/(tmp|var|etc)(?=\/|$)/, '/$1')
}

/** `a` is `b` or inside it. */
export function within(a: string, b: string): boolean {
  const x = samePath(a)
  const y = samePath(b)
  return x === y || x.startsWith(y === '/' ? '/' : `${y}/`)
}

const unquote = (s: string): string => s.replace(/^(['"])(.*)\1$/, '$2')

/** A folder the command names through a variable or a substitution: not knowable from the text. */
const UNKNOWABLE = /[$`]/

function resolveDir(base: string, dir: string, home: string | null): string | null {
  const d = unquote(dir)
  if (UNKNOWABLE.test(d)) return null
  const full = d === '~' && home ? home : d.startsWith('~/') && home ? `${home}${d.slice(1)}` : d
  if (full.startsWith('/')) return normalize(full)
  return normalize(`${base.replace(/\/+$/, '')}/${full}`)
}

/** `a/./b/../c` as `a/c`. */
function normalize(p: string): string {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return `/${out.join('/')}`
}

/** The shell's own folder, as a command names it: `.`, `$PWD`, `${PWD}`. */
const HERE = /^(?:\.|\.\/|\$PWD|\$\{PWD\})$/

/**
 * WHERE A LAUNCH RAN ITS JOB, when the command says: the `cd`s before
 * `codex exec`, then its `-C`/`--cd`. `sure` is true when the folder rests
 * on an absolute path in the command itself. A relative one is resolved from
 * `paneCwd` but is not sure: Claude's shell keeps the folder of its earlier
 * calls, which the command alone cannot tell. Null when the command does not
 * say, or says it through a variable (`-C "$DIR"`).
 */
export function launchDirOf(command: string, paneCwd: string, home: string | null, script: string | null = null): { dir: string; sure: boolean } | null {
  const found = CODEX_EXEC.exec(command)
  const at = found ? found.index : script ? scriptCall(command, script) : -1
  if (at < 0) return null
  const exec = { index: at, 0: found ? found[0] : '' }
  const before = command.slice(0, exec.index + 1)
  const isAbs = (a: string): boolean => a.startsWith('/') || a === '~' || a.startsWith('~/')
  // VARIABLES SET IN THE COMMAND ITSELF (`R=/a/b; cd "$R"`): known, as their last value before `codex exec`.
  const env = new Map<string, string>(home ? [['HOME', home]] : [])
  const expand = (raw: string): string => raw.replace(/\$\{(\w+)\}|\$(\w+)/g, (m, a: string | undefined, b: string | undefined) => env.get((a ?? b)!) ?? m)
  for (const m of before.matchAll(/(?:^|[;&|(\n]\s*)(?:export\s+)?([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|)]*)/g)) {
    const raw = m[2]!
    const v = raw.startsWith("'") ? unquote(raw) : expand(unquote(raw))
    if (UNKNOWABLE.test(v)) env.delete(m[1]!)
    else env.set(m[1]!, v)
  }
  const arg0 = (raw: string): string => (raw.startsWith("'") ? unquote(raw) : expand(unquote(raw)))
  let dir: string | null = null
  let sure = false
  // A cd through a variable: nothing after it is knowable until an absolute one.
  let lost = false
  for (const m of before.matchAll(/(?:^|[;&|(\n]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|)]+)/g)) {
    const arg = HERE.test(unquote(m[1]!)) ? unquote(m[1]!) : arg0(m[1]!)
    if (HERE.test(arg)) continue
    if (UNKNOWABLE.test(arg)) {
      lost = true
      dir = null
      sure = false
      continue
    }
    if (isAbs(arg)) {
      dir = resolveDir(paneCwd, arg, home)
      sure = dir !== null
      lost = false
      continue
    }
    if (lost) continue
    dir = resolveDir(dir ?? paneCwd, arg, home)
  }
  // A script may move before it runs Codex: where it was called from is not sure.
  if (!found) return dir === null ? null : { dir, sure: false }
  const after = command.slice(exec.index + exec[0].length)
  const flag = /(?:^|\s)(?:-C|--cd)(?:\s+|=)("[^"]+"|'[^']+'|\S+)/.exec(after)
  if (flag) {
    const arg = HERE.test(unquote(flag[1]!)) ? unquote(flag[1]!) : arg0(flag[1]!)
    if (HERE.test(arg)) return dir === null ? null : { dir, sure }
    if (UNKNOWABLE.test(arg)) return null
    if (isAbs(arg)) {
      const d = resolveDir(paneCwd, arg, home)
      return d === null ? null : { dir: d, sure: true }
    }
    if (lost) return null
    const d = resolveDir(dir ?? paneCwd, arg, home)
    return d === null ? null : { dir: d, sure }
  }
  return dir === null ? null : { dir, sure }
}

/** Where a launch ran its job, sure or not (launchDirOf). */
export function launchDir(command: string, paneCwd: string, home: string | null): string | null {
  return launchDirOf(command, paneCwd, home)?.dir ?? null
}

/** How long before a job's first record its launch may have been written, and after. */
export const LAUNCH_BEFORE_MS = 30_000
export const LAUNCH_AFTER_MS = 5_000
/**
 * A launch that names the job's very folder may come this long before it,
 * when no launch at all fits the usual window: under heavy load Codex has taken 62 s and 98 s to
 * write its first record.
 */
export const LAUNCH_SLOW_MS = 5 * 60_000

/** A launch that may have started a job, and how well it fits: 0 its folder named, 1 the pane's own, 2 neither. */
export interface LaunchFit {
  paneId: string
  launch: CodexLaunch
  rank: 0 | 1 | 2
}

/**
 * THE BASH CALLS THAT MAY HAVE STARTED THIS JOB: a call that runs `codex exec`
 * within LAUNCH_BEFORE_MS before the job's first record (or a moment after,
 * for clocks), in the job's folder when the command names one. Best first.
 * `taken` holds launches already spent on other jobs (one launch, one job per
 * `codex exec` it names).
 */
export function launchFits(
  job: Pick<JobReading, 'cwd' | 'startedAt'>,
  panes: readonly PaneRef[],
  launches: ReadonlyMap<string, readonly CodexLaunch[]>,
  home: string | null,
  taken: ReadonlySet<string> = new Set(),
): LaunchFit[] {
  if (job.startedAt === null || !job.cwd) return []
  const start = job.startedAt
  const near: LaunchFit[] = []
  const slow: LaunchFit[] = []
  for (const p of panes) {
    for (const l of launches.get(p.id) ?? []) {
      if (l.at < start - LAUNCH_SLOW_MS || l.at > start + LAUNCH_AFTER_MS || taken.has(l.toolUseId)) continue
      if (l.at < start - LAUNCH_BEFORE_MS) {
        // Long before: only a launch that names this very folder, for sure.
        const where = launchDirOf(l.command, l.base ?? p.cwd, home, l.script ?? null)
        if (where?.sure && samePath(where.dir) === samePath(job.cwd)) slow.push({ paneId: p.id, launch: l, rank: 0 })
        continue
      }
      const base = l.base ?? p.cwd
      const where = launchDirOf(l.command, base, home, l.script ?? null)
      if (where !== null && samePath(where.dir) === samePath(job.cwd)) {
        near.push({ paneId: p.id, launch: l, rank: 0 })
        continue
      }
      // A folder the command states for sure, and it is another: not this job's launch.
      if (where !== null && where.sure) continue
      near.push({ paneId: p.id, launch: l, rank: base && within(job.cwd, base) ? 1 : 2 })
    }
  }
  if (near.length === 0) return slow.sort((a, b) => Math.abs(a.launch.at - start) - Math.abs(b.launch.at - start))
  return near.sort((a, b) => a.rank - b.rank || Math.abs(a.launch.at - start) - Math.abs(b.launch.at - start))
}

/**
 * THE BASH CALL THAT STARTED THIS JOB, when one pane's fits it best and no
 * other pane's fits as well. A call naming no folder fits a job outside the
 * pane's own folder only when it is the only launch in the window.
 */
export function matchLaunch(
  job: Pick<JobReading, 'cwd' | 'startedAt'>,
  panes: readonly PaneRef[],
  launches: ReadonlyMap<string, readonly CodexLaunch[]>,
  home: string | null,
  taken: ReadonlySet<string> = new Set(),
): { paneId: string; task: string | null; launch: CodexLaunch } | null {
  const fits = launchFits(job, panes, launches, home, taken)
  const best = fits[0]
  if (!best) return null
  if (best.rank === 2 && fits.length > 1) return null
  if (fits.some((f) => f.rank === best.rank && f.paneId !== best.paneId)) return null
  return { paneId: best.paneId, task: best.launch.task, launch: best.launch }
}

export interface Owner {
  paneId: string
  route: Route
  /** The background shell that runs it, when known: it is this job's, not a row of its own. */
  task?: string | null
  /** The launch it was credited to (its tool-use id): spent, so no other job takes it. */
  launch?: string | null
  /** Who in the pane launched it: `helper:<agent>` or `claude-job:<id>`; null for the pane's session. */
  parentKey?: string | null
}

/**
 * No proof: OWNER UNKNOWN, with who could have started it. Either more than
 * one board pane fits equally, or the only fit is a launch whose folder is
 * not known and is not the job's (timing alone). `rank`, when set, is the
 * strength of two proofs that named different panes for the same turn: only a
 * stronger proof settles it.
 */
export interface Ambiguous {
  ambiguous: true
  candidates: string[]
  rank?: number
  /**
   * How strong the evidence that found these candidates is (as a route's
   * rank: folder or output 3, launch 1), when it is evidence at all: new
   * evidence this strong naming another pane unsettles an owner proved as
   * strongly for the same turn. Not saved.
   */
  strength?: number
  /** A launch spent on the session all the same (its first turn's): no other job takes it. */
  launch?: string | null
}

export interface Proofs {
  /** Job id -> the pane whose task output printed it. */
  outputHits?: ReadonlyMap<string, string>
  /** Job id -> the task whose output printed it. */
  outputTasks?: ReadonlyMap<string, string>
  /** Pane id -> its `codex exec` launches (its own, its helpers', its Claude jobs'). */
  launches?: ReadonlyMap<string, readonly CodexLaunch[]>
  home?: string | null
  /** The pane whose process tree holds the job's writer (a live `codex exec` writing its record). */
  writerPane?: string | null
  /** Launches already credited to other jobs. */
  taken?: ReadonlySet<string>
  /**
   * EVERY OTHER CODEX JOB KNOWN (headers), oldest first, with whether it has
   * a proof of its own and the launch it spent: a launch that fits more jobs
   * without proof than it can have started proves none of them.
   */
  jobs?: ReadonlyArray<OtherJob>
}

/** Another Codex job, as the launch check weighs it. */
export interface OtherJob {
  id: string
  cwd: string
  startedAt: number
  /** It has a proof of its own other than a launch (folder, output, process, link): it does not compete for one. */
  proved: boolean
  /** The launch it is credited to, if any. */
  launch: string | null
}

/** The jobs in a time window, from a list sorted by start. */
function jobsBetween(jobs: ReadonlyArray<OtherJob>, from: number, to: number): OtherJob[] {
  let lo = 0
  let hi = jobs.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (jobs[mid]!.startedAt < from) lo = mid + 1
    else hi = mid
  }
  const out: OtherJob[] = []
  for (let i = lo; i < jobs.length && jobs[i]!.startedAt <= to; i++) out.push(jobs[i]!)
  return out
}

/**
 * A LAUNCH THAT CANNOT SAY WHICH JOB IT STARTED: the launches of the pane
 * that fit this job as well as the best one can start `capacity` jobs in
 * all; when more jobs with no proof of their own fit them as well (one
 * started outside the board in the same folder, say), timing and folder
 * cannot tell them apart, so none is proved.
 */
export function launchContested(
  job: Pick<JobReading, 'id' | 'cwd' | 'startedAt'>,
  best: LaunchFit,
  fits: readonly LaunchFit[],
  pane: PaneRef,
  home: string | null,
  jobs: ReadonlyArray<OtherJob>,
): boolean {
  const same = fits.filter((f) => f.paneId === best.paneId && f.rank === best.rank).map((f) => f.launch)
  const ids = new Set(same.map((l) => l.toolUseId))
  const id = job.id.toLowerCase()
  // What those launches can still start: their capacity, less what other jobs already spent of it.
  const spent = jobs.filter((j) => j.id !== id && j.launch !== null && ids.has(j.launch)).length
  const room = same.reduce((n, l) => n + capacityOf(l), 0) - spent
  const lo = Math.min(...same.map((l) => l.at)) - LAUNCH_AFTER_MS
  const hi = Math.max(...same.map((l) => l.at)) + (best.launch.at < (job.startedAt ?? 0) - LAUNCH_BEFORE_MS ? LAUNCH_SLOW_MS : LAUNCH_BEFORE_MS)
  const only = new Map([[pane.id, same]])
  let rivals = 0
  for (const j of jobsBetween(jobs, lo, hi)) {
    // One with a proof of its own, or already credited to a launch (one of these: in `spent`; another: spent there), does not compete.
    if (j.id === id || j.proved || j.launch !== null) continue
    const f = launchFits(j, [pane], only, home)[0]
    if (f && f.rank <= best.rank) rivals += 1
  }
  return rivals + 1 > room
}

const ownerOf = (paneId: string, route: Route, l: CodexLaunch | null, task: string | null): Owner => ({
  paneId,
  route,
  task: l?.task ?? task,
  launch: l?.toolUseId ?? null,
  parentKey: l?.source ?? null,
})

/**
 * WHICH PANE STARTED THIS JOB, proof only.
 *
 *  scratch  The job ran in a folder under the pane's own Claude session -
 *           `/tmp/claude-<uid>/<project>/<session id>/…` or its scratchpad
 *           `/tmp/claude-<uid>/s/<n>/`. Exact.
 *  output   A background task's output the pane wrote prints this job's
 *           `session id:`, or the pane's launch's own result does. Exact.
 *  process  Its writer, a live `codex exec`, runs under the pane.
 *  launch   The pane's transcript (or a helper's, or a Claude job's) has a
 *           Bash call running `codex exec`, just before the job began, in the
 *           job's folder - and no other pane's does as well.
 *
 * When launches in two panes fit equally: OWNER UNKNOWN, with both. Null when
 * no pane is tied to it: a job started outside the board stays off it, and a
 * folder alone proves nothing.
 */
export function attribute(
  job: Pick<JobReading, 'id' | 'cwd' | 'startedAt'>,
  panes: readonly PaneRef[],
  proofs: Proofs | ReadonlyMap<string, string> = {},
): Owner | Ambiguous | null {
  const pr: Proofs = proofs instanceof Map ? { outputHits: proofs } : (proofs as Proofs)
  const launches = pr.launches ?? new Map<string, CodexLaunch[]>()
  const home = pr.home ?? null
  const id = job.id.toLowerCase()
  const onBoard = (paneId: string | null | undefined): paneId is string => Boolean(paneId) && panes.some((p) => p.id === paneId)
  // The launch that names this job exactly, by what its result printed.
  const printed = (paneId: string): CodexLaunch | null => (launches.get(paneId) ?? []).find((l) => l.sessions?.includes(id)) ?? null
  // The shell that hosts it, for any route: the pane's own fitting launch.
  const hostOn = (paneId: string): CodexLaunch | null =>
    printed(paneId) ?? matchLaunch(job, panes.filter((p) => p.id === paneId), launches, home, pr.taken)?.launch ?? null
  const cwdHas = (seg: string): boolean => job.cwd.includes(`${seg}/`) || job.cwd.endsWith(seg)
  const scratchOf = panes.filter((p) =>
    (p.sessionId && cwdHas(`/${p.sessionId}`)) ||
    // Claude Code's scratchpad, `/tmp/claude-<uid>/s/<n>/scratchpad`, numbered per session.
    p.scratchIds?.some((n) => cwdHas(`/s/${n}`)) ||
    p.jobSessions?.some((s) => cwdHas(`/${s}`)) ||
    p.ownDirs?.some((d) => within(job.cwd, d)))
  // Two panes' folders both hold it (a transcript that stated another session's scratchpad): not proof.
  const scratchPanes = [...new Set(scratchOf.map((p) => p.id))]
  if (scratchPanes.length > 1) return { ambiguous: true, candidates: scratchPanes, strength: 3 }
  if (scratchPanes.length === 1) return ownerOf(scratchPanes[0]!, 'scratch', hostOn(scratchPanes[0]!), pr.outputTasks?.get(id) ?? null)
  const printedBy = panes.filter((p) => printed(p.id) !== null)
  if (printedBy.length > 1) return { ambiguous: true, candidates: printedBy.map((p) => p.id), strength: 3 }
  if (printedBy.length === 1) return ownerOf(printedBy[0]!.id, 'output', printed(printedBy[0]!.id), null)
  const hit = pr.outputHits?.get(id)
  if (onBoard(hit)) return ownerOf(hit, 'output', hostOn(hit), pr.outputTasks?.get(id) ?? null)
  if (onBoard(pr.writerPane)) return ownerOf(pr.writerPane, 'process', hostOn(pr.writerPane), null)
  // A pane whose session began after the job did cannot have started it.
  const able = panes.filter((p) => p.since == null || job.startedAt === null || p.since <= job.startedAt + LAUNCH_AFTER_MS)
  const fits = launchFits(job, able, launches, home, pr.taken)
  const best = fits[0]
  if (!best) return null
  // Timing alone (no folder stated, and the job is outside the launch's folder): never proof.
  if (best.rank === 2) return { ambiguous: true, candidates: [...new Set(fits.map((f) => f.paneId))] }
  const rivals = [...new Set(fits.filter((f) => f.rank === best.rank).map((f) => f.paneId))]
  if (rivals.length > 1) return { ambiguous: true, candidates: rivals, strength: 1 }
  // More jobs with no proof fit this pane's launches than they can have started: none is proved.
  const pane = able.find((p) => p.id === best.paneId)
  if (pane && pr.jobs && launchContested(job, best, fits, pane, home, pr.jobs)) return { ambiguous: true, candidates: [best.paneId], strength: 1 }
  return ownerOf(best.paneId, 'launch', best.launch, null)
}

export const isAmbiguous = (o: Owner | Ambiguous | null): o is Ambiguous => o !== null && 'ambiguous' in o

/** Another resumed job's current turn, as the unnamed-resume check weighs it (main: every followed record past its first turn). */
export interface OtherTurn {
  /** The job's id. */
  id: string
  cwd: string
  /** When its current turn began. */
  startedAt: number
  /** The pane whose process tree holds its writer now, if any. */
  writerPane?: string | null
}

/**
 * WHO RAN THIS TURN of a job resumed (its second turn or later): the pane
 * whose process tree holds its writer now, else the one whose Bash call
 * resumed it by id (`codex exec resume <id>`) just before the turn began,
 * else the one whose call ran `codex exec resume` naming no id it states
 * (`"$SID"`, `--last`) in the job's very folder from LAUNCH_BEFORE_MS before
 * to LAUNCH_AFTER_MS after the turn began (two panes: OWNER UNKNOWN). What
 * proved who started the session says nothing about who resumed it. Null
 * when nothing ties the turn to a pane.
 *
 * AN UNNAMED RESUME PROVES ONE TURN AT MOST: the calls that fit
 * this turn can resume as many jobs as they run `codex exec`; when more
 * turns in the same folder fit those calls (another job resumed at the same
 * moment, say), the calls cannot say which turn they began, and none is
 * proved: OWNER UNKNOWN, the pane named. A turn another call resumed by id,
 * or whose writer runs under another pane, does not compete.
 */
export function turnOwner(
  jobId: string,
  turnStartedAt: number | null,
  panes: readonly PaneRef[],
  launches: ReadonlyMap<string, readonly CodexLaunch[]>,
  writerPane: string | null,
  writerTask: string | null = null,
  job: { cwd: string | null; home: string | null } | null = null,
  turns: ReadonlyArray<OtherTurn> = [],
): Owner | Ambiguous | null {
  const id = jobId.toLowerCase()
  if (writerPane && panes.some((p) => p.id === writerPane)) return { paneId: writerPane, route: 'process', task: writerTask, launch: null, parentKey: null }
  if (turnStartedAt === null) return null
  const hits: Array<{ paneId: string; l: CodexLaunch }> = []
  for (const p of panes) {
    for (const l of launches.get(p.id) ?? []) {
      if (!l.resumes?.includes(id) || l.at < turnStartedAt - LAUNCH_SLOW_MS || l.at > turnStartedAt + LAUNCH_AFTER_MS) continue
      hits.push({ paneId: p.id, l })
    }
  }
  if (hits.length === 0 && job?.cwd) {
    // A resume that names no id, run in this job's folder just before the turn.
    const cwd = samePath(job.cwd)
    const inFolder = (p: PaneRef, l: CodexLaunch): boolean => {
      const where = launchDirOf(l.command, l.base ?? p.cwd, job.home, l.script ?? null)
      return Boolean(where && samePath(where.dir) === cwd)
    }
    for (const p of panes) {
      for (const l of launches.get(p.id) ?? []) {
        if (!l.resumesUnnamed || l.at < turnStartedAt - LAUNCH_BEFORE_MS || l.at > turnStartedAt + LAUNCH_AFTER_MS) continue
        if (inFolder(p, l)) hits.push({ paneId: p.id, l })
      }
    }
    const who = [...new Set(hits.map((h) => h.paneId))]
    if (who.length > 1) return { ambiguous: true, candidates: who, strength: 1 }
    if (who.length === 0) return null
    // MORE TURNS THAN THOSE CALLS CAN HAVE BEGUN: none of them is proved.
    const room = hits.reduce((n, h) => n + capacityOf(h.l), 0)
    // A call that named the other turn's job by id, at that turn's own time (the window that ties a named resume to a turn, above).
    // A named launch at some other time (an earlier turn, say) says nothing about this one.
    const resumedById = (other: string, at: number): boolean =>
      [...launches.values()].some((ls) => ls.some((l) => l.resumes?.includes(other) && l.at >= at - LAUNCH_SLOW_MS && l.at <= at + LAUNCH_AFTER_MS))
    let rivals = 0
    for (const o of turns) {
      const oid = o.id.toLowerCase()
      if (oid === id || samePath(o.cwd) !== cwd) continue
      if (o.writerPane && o.writerPane !== who[0]) continue
      if (!hits.some((h) => o.startedAt >= h.l.at - LAUNCH_AFTER_MS && o.startedAt <= h.l.at + LAUNCH_BEFORE_MS)) continue
      if (resumedById(oid, o.startedAt)) continue
      rivals += 1
    }
    if (rivals + 1 > room) return { ambiguous: true, candidates: who, strength: 1 }
    const best = hits.sort((a, b) => Math.abs(a.l.at - turnStartedAt) - Math.abs(b.l.at - turnStartedAt))[0]!
    return { paneId: best.paneId, route: 'launch', task: best.l.task, launch: null, parentKey: best.l.source ?? null }
  }
  const who = [...new Set(hits.map((h) => h.paneId))]
  if (who.length > 1) return { ambiguous: true, candidates: who }
  if (who.length === 0) return null
  const best = hits.sort((a, b) => Math.abs(a.l.at - turnStartedAt) - Math.abs(b.l.at - turnStartedAt))[0]!
  return { paneId: best.paneId, route: 'output', task: best.l.task, launch: null, parentKey: best.l.source ?? null }
}

/** One hired merc, as the window draws it. */
export interface HiredJob {
  id: string
  /** The pane it is listed under, or an orphan window's id (core/quests ORPHAN_*). */
  paneId: string
  route: Route | null
  /** A short title for it. See jobTitle. */
  task: string
  /** What it was asked, as written. */
  prompt: string | null
  state: HiredState
  startedAt: number | null
  finishedAt: number | null
  lastCommand: string | null
  answer: string | null
  model: string | null
  effort: string | null
  provider: string | null
  file: string
  /** Whose job: Codex's (the default) or a Claude background job's (see claudeJobs.ts). */
  agent?: 'codex' | 'claude'
  /** A Claude job's own word for where it stands (`blocked`, `stopped`...). */
  phase?: string
  /** Its record's key (core/quests questKey), for seen and CLEAR. */
  key?: string
  /** The owner has opened it: a LOST CONTACT looked at moves to HISTORY. */
  seen?: boolean
  /** A Claude job interrupted and at rest (S19): it waits for the owner, and unlike other waiting rows it can be dismissed. */
  rested?: boolean
  /** Since when nothing has been heard of it (LOST CONTACT), when known. */
  since?: number | null
  /** Why it ended, in short words, when the record says (`interrupted`). */
  cause?: string | null
  /** In an orphan window: whose it was, or who could have started it. */
  owner?: { state: 'detached' | 'unknown'; label: string | null } | null
  /** Its record's attempt (core/quests): what CLEAR and seen name. */
  attempt?: string | null
  /** Cut off by harNES's own quit, on a recorded teardown: when that quit was. */
  quitAt?: number | null
  /**
   * A SAVED ROW NOT READ AGAIN YET (its pane's history still being read):
   * what the records last said, and when that was checked (null: never).
   * Absent on a row read this run.
   */
  checkedAt?: number | null
  /** A Claude job shown at its own word: whether its process lives could not be checked. */
  unverified?: boolean
  /** Ended: did the agent that launched it get the outcome (jobReceipt)? Absent while at work. */
  receipt?: NonNullable<Mercenary['receipt']>
  /** No end on record: when harNES first saw it ended (core/quests settleFacts). */
  endSeenAt?: number | null
  /** The latest look that found it at work, for one whose end is not on record. */
  aliveAt?: number | null
  /** A resumed Codex job at work: when its current turn began (its quest log clock). Absent otherwise. */
  runStartedAt?: number | null
}

/**
 * A `codex exec --ephemeral` RUN, seen in the process table. It writes no
 * record, so nothing else ever shows it: it is listed while its process
 * lives. When it ends its `-o` file, if written, is its answer; nothing says
 * whether it succeeded.
 */
export interface EphemeralExec {
  /** `--output-last-message` / `-o`: where its answer lands. */
  outFile: string | null
  model: string | null
  effort: string | null
}

/** A process's command line, when it is a `codex exec --ephemeral`. Null otherwise. */
export function ephemeralExec(command: string): EphemeralExec | null {
  if (!CODEX_EXEC.test(command) || !/(?:^|\s)--ephemeral(?:\s|$)/.test(command)) return null
  const arg = (re: RegExp): string | null => re.exec(command)?.[1]?.replace(/^(['"])(.*)\1$/, '$2') ?? null
  return {
    outFile: arg(/(?:^|\s)(?:-o|--output-last-message)(?:\s+|=)("[^"]+"|'[^']+'|\S+)/),
    model: arg(/(?:^|\s)(?:-m|--model)(?:\s+|=)("[^"]+"|'[^']+'|\S+)/) ?? arg(/(?:^|\s)-c\s+model=("[^"]+"|'[^']+'|\S+)/),
    effort: arg(/(?:^|\s)-c\s+model_reasoning_effort=("[^"]+"|'[^']+'|\S+)/),
  }
}

/** A short title for an ephemeral run with no prompt to read: its answer file's name, when it has one. */
export function ephemeralTitle(e: Pick<EphemeralExec, 'outFile'>): string {
  const base = e.outFile?.split('/').pop()?.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim()
  return base ? `Codex job: ${base}` : 'Codex job'
}

/**
 * HOW AN EPHEMERAL RUN ENDED, as far as can be said: its process is gone. An
 * answer file written and not empty: ENDED, with the answer to read. Anything
 * else: OUTCOME UNKNOWN. Never DONE - a file, or a process going, is not
 * Codex saying it finished.
 */
export function ephemeralEnd(answer: string | null): HiredState {
  return answer && answer.trim() ? 'ended-unknown' : 'outcome-unknown'
}

/** An ephemeral run's identity: its process, by pid and the moment it was born. Never pid alone. */
export const ephemeralId = (pid: number, birth: number): string => `codex-ephemeral:${pid}:${birth}`

/**
 * THE PROVIDER, when it is not Codex's own. A row's mark stands for the tool
 * (Codex), and a job run through another provider (a local model, say) looked
 * exactly like one on OpenAI's. Null for the default: saying "openai" on every
 * row would be noise. The model itself is on every row now (core/runsOn).
 */
export function offDefaultModel(j: Pick<HiredJob, 'model' | 'provider'>): { provider: string; model: string | null } | null {
  if (!j.provider || j.provider.toLowerCase() === 'openai') return null
  return { provider: j.provider, model: j.model }
}

/** At work: it keeps its pane busy, and quitting would stop it. */
export const isWorking = (j: Pick<HiredJob, 'state'>): boolean => j.state === 'working'

/**
 * MAY CLEAR TAKE IT: the one rule for a job's row, the same one
 * main's CLEAR keeps (it never clears a record still isActive). A job awaiting
 * input is not finished: its row's state is `left`, so the host's own test
 * (not running) counted it in the hover while the click left it.
 */
export function clearableJob(j: Pick<HiredJob, 'state' | 'rested'>): boolean {
  if (j.rested) return true
  return !isActive({ state: j.state as QuestState })
}

/** The owner should look at it: listed under NEEDS ATTENTION until then. */
export function needsLook(j: Pick<HiredJob, 'state' | 'seen'>): boolean {
  return j.state === 'needs-input' || j.state === 'failed'
}

/**
 * DID THIS CALL SEND CODEX OFF, `codex exec … &`, or may it have (a script)? Its result then says only that it was started:
 * no word of the outcome unless it came after an end that is on record (a `wait`).
 */
export const sentOff = (l: Pick<CodexLaunch, 'command' | 'script'>): boolean => !!l.script || /(?<![&>|<])&(?![&>\d])/.test(l.command)

/** Codex stamps its own end a moment before or after the call that ran it returns. */
const RECEIPT_SLACK_MS = 2_000

/**
 * DID THE AGENT THAT LAUNCHED THE JOB GET ITS OUTCOME? Only a
 * record says so:
 *  - its launch's background task ended and that notice was DELIVERED to the
 *    launching transcript (LaunchBook.delivered): delivered, then;
 *  - its launch ran in the foreground and its result came back (answeredAt):
 *    delivered, then;
 *  - cut off by harNES quitting: nobody left to tell;
 *  - anything else that ended (a Claude job, an ephemeral run, a launch not
 *    found, a notice only queued): unconfirmed.
 * Undefined while it is still at work or awaiting input.
 */
export function jobReceipt(
  j: { state: string; task: string | null; launch: string | null; endedAt: number | null; aliveAt?: number | null; tasks?: readonly string[]; launches?: readonly string[] },
  delivered: (task: string) => number | null,
  answered: (launch: string) => number | null,
): NonNullable<Mercenary['receipt']> | undefined {
  if (isActive({ state: j.state as QuestState })) return undefined
  // The owner's own quit, on record: the quit warning named it.
  if (j.state === 'stopped-on-quit') return { state: 'delivered', at: j.endedAt }
  // AFTER THE JOB ENDED, OR IT IS ABOUT SOMETHING ELSE: a wrapper that let its job go on (`nohup … &`)
  // is reported done while the job works. An end harNES only saw afterwards (an ephemeral run's) is no earlier than
  // the last look that found it alive, so the notice must follow that.
  const from = j.aliveAt ?? j.endedAt
  const told = (at: number | null): at is number => at !== null && (from === null || at >= from - RECEIPT_SLACK_MS)
  const times = [
    ...new Set([...(j.task ? [j.task] : []), ...(j.tasks ?? [])]),
  ].map(delivered).concat([...new Set([...(j.launch ? [j.launch] : []), ...(j.launches ?? [])])].map(answered)).filter(told)
  if (times.length) return { state: 'delivered', at: Math.min(...times) }
  return { state: 'unconfirmed', at: null }
}

/** A job as the host's merc row reads it, and as mercWork counts it. */
export function asMerc(j: HiredJob, agentType = 'codex'): Mercenary {
  const ended = j.state !== 'working'
  const state: Mercenary['state'] = j.state === 'working' ? 'working' : j.state === 'done' || j.state === 'ended-unknown' ? 'paid' : 'left'
  return {
    agentId: j.id,
    label: j.task,
    agentType,
    model: j.model,
    effort: j.effort,
    // Named on the row only when it is not Codex's own; see offDefaultModel.
    provider: offDefaultModel(j)?.provider ?? null,
    state: j.owner ? 'left' : state,
    ...(j.owner && j.state === 'working' ? { running: true } : {}),
    ...(ended && j.endSeenAt != null ? { endSeenAt: j.endSeenAt } : {}),
    ...(ended && j.aliveAt != null ? { aliveAt: j.aliveAt } : {}),
    currentTool: null,
    tokens: 0,
    hasReport: ended,
    read: j.seen === true,
    finishedAt: ended ? j.finishedAt : null,
    // A RESUMED JOB'S CLOCK RUNS FROM ITS CURRENT TURN, not the session's first.
    startedAt: j.state === 'working' && j.runStartedAt != null ? j.runStartedAt : j.startedAt,
    ...(j.receipt ? { receipt: j.receipt } : {}),
    parentKey: null,
    attempt: j.attempt ?? null,
    // STOPPED, AS ITS RECORD PROVES IT: harNES's quit on a recorded
    // teardown; an end proved only by its session going away ("after" its
    // last write); otherwise its own record's stop (a rollout's abort, a
    // Claude job's `stopped`), a proved stop at the time it gives, drawn and
    // placed as a notice-proved stop is.
    ...(j.state === 'stopped'
      ? j.quitAt != null ? { stopped: { at: j.quitAt, by: 'harNES' as const } }
        : j.cause === SESSION_ENDED_CAUSE ? { stopped: { at: j.finishedAt ?? 0, by: 'session' as const } }
        : { outcome: { state: 'stopped' as const, at: j.finishedAt ?? null, ...(j.cause === PANE_CLOSED_CAUSE ? { closed: true as const } : {}) } }
      : {}),
    ...((j.state === 'lost-contact' || j.state === 'outcome-unknown')
      ? { uncertain: { state: j.state, since: j.since ?? null } }
      : {}),
    ...(j.owner ? { owner: j.owner } : {}),
    ...(j.checkedAt !== undefined ? { checkedAt: j.checkedAt } : {}),
  }
}

/** A row's own word, where the host's words do not say it. Null: the host's. */
export function hiredWord(j: Pick<HiredJob, 'state' | 'owner'>): string | null {
  if (j.state === 'needs-input') return 'NEEDS INPUT'
  if (j.state === 'failed') return '✗ FAILED'
  if (j.state === 'ended-unknown') return 'ENDED'
  return null
}

/** Rows waiting for the owner's answer: not running, and CLEAR may not take them (clearableJob). */
export const awaiting = (jobs: readonly HiredJob[]): ((m: Mercenary) => boolean) => {
  const ids = new Set(jobs.filter((j) => j.state === 'needs-input' || (j.state !== 'working' && !clearableJob(j))).map((j) => j.id))
  return (m) => ids.has(m.agentId)
}

/** A pane's jobs as core/subagents mercWork takes them: the same list in main and in the window's camp. */
export function hiredWorkList(jobs: readonly HiredJob[]): { kind: string; name: string; mercs: Mercenary[]; stalled: (m: Mercenary) => boolean; open: (m: Mercenary) => boolean; word: (m: Mercenary) => string | null } {
  const codex = jobs.filter(isCodexJob)
  const words = new Map(codex.map(j => [j.id, hiredWord(j)]))
  const look = new Set(codex.filter(needsLook).map((j) => j.id))
  return { kind: HIRED_KEY, name: 'CODEX', mercs: codex.map((j) => asMerc(j)), stalled: (m) => look.has(m.agentId), open: awaiting(codex), word: m => words.get(m.agentId) ?? null }
}

/** A Codex job, not a Claude background job (claudeJobs.ts), which rides in the same view. */
export const isCodexJob = (j: Pick<HiredJob, 'agent'>): boolean => j.agent !== 'claude'

/** What the window reads: each pane's hired jobs, newest first, and the orphan windows' under their ids. */
export type HiredView = Record<string, HiredJob[]>

/** How many Codex jobs a pane has had, and whether every record of its session has been read to say so. */
export interface HiredTotal {
  count: number
  /** True: N IN ALL. False: N RECORDED - the read of its whole history is not finished. */
  complete: boolean
}

/** What main sends the window. */
export interface HiredSnapshot {
  jobs: HiredView
  totals: Record<string, HiredTotal>
}

/** The jobs out of a snapshot, or out of an older plain view. */
export function snapshotJobs(raw: unknown): HiredView | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o['jobs'] && typeof o['jobs'] === 'object' && !Array.isArray(o['jobs'])) return o['jobs'] as HiredView
  return o as HiredView
}

export function snapshotTotals(raw: unknown): Record<string, HiredTotal> {
  if (!raw || typeof raw !== 'object') return {}
  const t = (raw as Record<string, unknown>)['totals']
  return t && typeof t === 'object' && !Array.isArray(t) ? (t as Record<string, HiredTotal>) : {}
}

/** The quit warning's words, or null when nothing would be lost. `panes` are pane labels ("P3 HARNES"). */
export function quitWarning(running: number, panes: readonly string[], unproven = 0, unprovenPanes: readonly string[] = []): string | null {
  const out: string[] = []
  if (running > 0) {
    const where = panes.length ? ` (${panes.join(', ')})` : ''
    out.push(`${running} Codex job${running === 1 ? ' is' : 's are'} still running${where}. Quitting stops ${running === 1 ? 'it' : 'them'}.`)
  }
  if (unproven > 0) {
    const where = unprovenPanes.length ? ` (${unprovenPanes.join(', ')})` : ''
    out.push(`${unproven}${running > 0 ? ' more' : ''} Codex job${unproven === 1 ? '' : 's'}${where} may still be running. harNES cannot check ${unproven === 1 ? 'it' : 'them'} yet.`)
  }
  return out.length ? out.join(' ') : null
}

// --- the count: CODEX N IN ALL --------------------------------------------------

/**
 * EVERY JOB A PANE HAS HAD, by owner generation (core/binding): the distinct
 * job ids proved to be its, kept with the layout so CLEAR, a restore and the
 * 24-hour list leave the count alone. `complete` says the read of that
 * generation's whole history was finished when it was counted.
 */
export type Tally = Record<string, { ids: string[]; complete: boolean }>

export const tallyKey = (paneId: string, generation: number): string => `${paneId}|${generation}`

/**
 * WHETHER AN ID MAY BE IN THE COUNT: a Codex job on record (its session id).
 * A `codex exec --ephemeral` run (`codex-ephemeral:<pid>:<birth>`) leaves no
 * record and a Claude job (`claude-job:`) is not a Codex job: rows only, never
 * in the lifetime tally (section 11, round 8).
 */
export const isTallyId = (id: string): boolean => id.length > 0 && !id.startsWith('codex-ephemeral:') && !id.startsWith('claude-job:')

/** Add ids to a generation's tally. Returns true when it grew or its completeness changed. */
export function addToTally(t: Tally, paneId: string, generation: number, ids: Iterable<string>, complete: boolean): boolean {
  const k = tallyKey(paneId, generation)
  const was = t[k] ?? { ids: [], complete: false }
  const set = new Set(was.ids)
  let changed = !t[k]
  for (const id of ids) {
    if (set.has(id) || !isTallyId(id)) continue
    set.add(id)
    changed = true
  }
  if (was.complete !== complete) changed = true
  t[k] = { ids: [...set], complete }
  return changed
}

/**
 * THE PANE'S TOTAL: the distinct ids over all its generations. IN ALL only
 * when every generation up to the current one was counted from a complete
 * read; RECORDED otherwise.
 */
export function paneTotal(t: Tally, paneId: string, generation: number): HiredTotal {
  const ids = new Set<string>()
  let complete = true
  for (let g = 0; g <= generation; g++) {
    const e = t[tallyKey(paneId, g)]
    if (!e) {
      complete = false
      continue
    }
    for (const id of e.ids) ids.add(id)
    if (!e.complete) complete = false
  }
  // Generations past the current one (a restore that went back): counted, not trusted.
  for (const [k, e] of Object.entries(t)) {
    const [p, g] = k.split('|')
    if (p !== paneId || Number(g) <= generation) continue
    for (const id of e.ids) ids.add(id)
  }
  return { count: ids.size, complete }
}

/** Take an id out of every generation of a pane's tally: it was credited there wrongly. Returns true when it was there. */
export function dropFromTally(t: Tally, paneId: string, id: string): boolean {
  let changed = false
  for (const [k, e] of Object.entries(t)) {
    if (!k.startsWith(`${paneId}|`) || !e.ids.includes(id)) continue
    t[k] = { ...e, ids: e.ids.filter((x) => x !== id) }
    changed = true
  }
  return changed
}

export function cleanTally(raw: unknown): Tally {
  const out: Tally = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^.+\|\d+$/.test(k) || !v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    const ids = Array.isArray(o['ids']) ? o['ids'].filter((x): x is string => typeof x === 'string' && isTallyId(x)) : []
    out[k] = { ids: [...new Set(ids)], complete: o['complete'] === true }
  }
  return out
}

// --- quest records --------------------------------------------------------------

/**
 * THE SAVED SWEEPS AS QUEST RECORDS. Each `{ id: size }` was a CLEAR made at a
 * record size: that size is its attempt (`size:<n>`), so it hides that attempt
 * only and a job that wrote on reappears. `-1` (an ephemeral run or a Claude
 * job, which have no size) was swept for good: `swept`. Idempotent.
 */
export function legacyHiredRecords(saved: unknown): QuestRecord[] {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return []
  const out: QuestRecord[] = []
  for (const [id, size] of Object.entries(saved as Record<string, unknown>)) {
    if (typeof size !== 'number' || !Number.isFinite(size) || !id) continue
    const attempt = size >= 0 ? `size:${size}` : 'swept'
    out.push(newRecord('hired', id, {
      attemptId: attempt, clearedAttempt: attempt, ownerProof: 'legacy', state: 'ended-unknown',
      evidence: [{ source: 'legacy', fileId: null, offset: null, eventId: null, eventAt: null }],
    }))
  }
  return out
}

/** Records back to the sweep map an older build reads: a record cleared at a known size. */
export function recordsToHiredSweeps(records: readonly QuestRecord[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const r of records) {
    if (r.kind !== 'hired' || r.clearedAttempt === null || r.clearedAttempt !== r.attemptId) continue
    if (r.clearedAttempt === 'swept') out.set(r.nativeId, -1)
    else if (r.clearedAttempt.startsWith('size:')) {
      const n = Number(r.clearedAttempt.slice('size:'.length))
      if (Number.isFinite(n)) out.set(r.nativeId, n)
    } else {
      // Cleared on a turn: an older build hides it until it writes again, at its size then.
      const size = r.extra?.['size']
      out.set(r.nativeId, typeof size === 'number' ? size : -1)
    }
  }
  return out
}

/** The saved state, records first, the legacy map otherwise. */
export function savedHiredRecords(saved: unknown): QuestRecord[] {
  const o = saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, unknown>) : null
  if (o && Array.isArray(o['records'])) return cleanRecords(o['records'])
  return legacyHiredRecords(saved)
}

/**
 * A LEGACY SEEN OR CLEAR, bound to the attempt it was made on. `size:<n>` was
 * made when the record was n bytes: if it still is, that CLEAR covers the turn
 * read now. `swept` (no size) covers whatever ended attempt is met first. A
 * record that grew since is a new attempt, and reappears.
 */
export function bindLegacyToken(token: string | null, attempt: string, size: number | null, ended: boolean): string | null {
  if (token === null) return null
  if (token === `size:${size}` || (token === 'swept' && ended)) return attempt
  return token
}

/** Where a hired record's row goes: a pane, an orphan window, or nowhere. */
export function hiredBucket(r: QuestRecord, onBoard: (paneId: string) => boolean): string | null {
  const place = questPlacement(r)
  if (place === 'hidden') return null
  if (place === 'detached') return ORPHAN_DETACHED
  if (place === 'owner-unknown') return ORPHAN_UNKNOWN
  return r.paneId && onBoard(r.paneId) ? r.paneId : null
}

/** A record's state as a hired row's. Active states the hired camp does not use read as working. */
export function hiredStateOf(s: QuestState): HiredState {
  switch (s) {
    case 'starting':
    case 'idle':
    case 'working':
      return 'working'
    case 'needs-input':
    case 'done':
    case 'failed':
    case 'stopped':
    case 'lost-contact':
    case 'outcome-unknown':
    case 'ended-unknown':
      return s
    case 'killed':
      return 'failed'
    case 'stopped-on-quit':
      return 'stopped'
    case 'time-limit':
    case 'turn-limit':
      return 'ended-unknown'
  }
}

export { isSeen }

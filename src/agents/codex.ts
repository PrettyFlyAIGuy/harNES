/**
 * Codex (OpenAI) — https://github.com/openai/codex
 *
 * WHAT IT RECORDS, verified by reading thousands of rollout files
 * rather than by reading documentation:
 *
 *   ~/.codex/sessions/<yyyy>/<mm>/<dd>/rollout-<ts>-<uuid>.jsonl
 *
 *   session_meta   cwd, session_id, cli_version, model_provider
 *                  (context_window was a NUMBER here and is an OBJECT now; the
 *                   figure moved to task_started and token_count)
 *   event_msg      task_started / task_complete  -> turns
 *                  token_count.info.last_token_usage.total_tokens -> latest context estimate
 *   turn_context   model - restated per turn, and the ONLY place the real model
 *                  name appears; session_meta carries the provider
 *   response_item  messages and legacy delegation calls
 *   event_msg      recorded child activity and collaboration events
 *
 * IT DISCOVERS RATHER THAN ASSIGNS. Codex has no --session-id; it offers
 * `resume` and `fork`, which pick from a list. So the pane's record is found
 * afterwards: newest rollout whose session_meta.cwd matches and whose file is
 * newer than the pane. Two panes opened on one directory in the same second can
 * be confused, which is the honest cost of the agent not letting us name things.
 * So on the board that search is not used: `chats` below and core/chatOwner say
 * whose each chat is, by the lock its process holds.
 *
 * Parent rollouts record subagent activity. Children often share the same
 * working directory, so discovery must exclude their own rollouts.
 */

import { CodexActivity } from './codexActivity'
import type { AgentAdapter, AgentReading, ChatFinder, FileSystemPort, Inbox, InboxContext, LocateContext, RecordReader } from './types'
import type { PaneCaps } from '@shared/types'
import { codexAccess, type AccessReading } from '@core/startFlags'

export function sessionsRoot(fs: FileSystemPort): string {
  return fs.join(fs.codexHome?.() || fs.join(fs.home(), '.codex'), 'sessions')
}

/** Every rollout file under the date-nested tree, newest first. */
export function rollouts(fs: FileSystemPort, root?: string, limit = 400): string[] {
  const out: Array<{ p: string; t: number }> = []
  const walk = (dir: string, depth: number): void => {
    // The tree is year/month/day, so four levels is the whole of it. The guard
    // is against a symlink loop, not against depth being unknown.
    if (depth > 4) return
    for (const e of fs.list(dir)) {
      const full = fs.join(dir, e.name)
      if (e.isDir) walk(full, depth + 1)
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
        const t = fs.mtime(full)
        if (t !== null) out.push({ p: full, t })
      }
    }
  }
  walk(root ?? sessionsRoot(fs), 0)
  out.sort((a, b) => b.t - a.t)
  return out.slice(0, limit).map((x) => x.p)
}

/** Is this the record of a terminal's own chat, by its first line? Not an exec job's, an editor's, or one Codex keeps for itself. */
function isTerminalChat(head: string): boolean {
  const meta = head.split('\n', 1)[0]!.split('"base_instructions"', 1)[0]!
  if (/"source"\s*:\s*\{\s*"internal"|"thread_source"\s*:\s*"(guardian_review|memory_consolidation|tui_side_chat)"/.test(meta)) return false
  // A TERMINAL SERVED BY CODEX'S DAEMON says source "vscode", as an editor's
  // session does; its originator, "codex-tui", is what tells them apart
  // (most terminal sessions say so).
  const terminal = /"originator"\s*:\s*"codex-tui"/.test(meta)
  if (/"source"\s*:\s*"(exec|internal|mcp)"|"originator"\s*:\s*"(codex_exec|codex-exec)"/.test(meta)) return false
  return terminal || !/"source"\s*:\s*"vscode"/.test(meta)
}

/** The records of Codex terminals in this folder written to since then, newest first. */
function* terminalRecords(ctx: LocateContext, fs: FileSystemPort, since: number): Generator<{ file: string; head: string }> {
  const here = [ctx.cwd, ctx.realCwd ?? ctx.cwd].map((p) => p.normalize('NFC'))
  for (const file of rollouts(fs)) {
    const t = fs.mtime(file)
    if (t === null) continue
    // Anything written before the pane existed belongs to another session. The
    // list is newest-first, so the first one too old ends the search.
    if (t < since) break
    // 16KB, because session_meta alone is a median 7KB of embedded
    // instructions on real rollouts. The scan below tolerates a cut line, but
    // reading enough to parse it cleanly is still the cheaper path.
    const head = fs.head(file, 16_000)
    if (!head || isChildRollout(head) || !here.includes(rolloutCwd(head)?.normalize('NFC') ?? '')) continue
    if (!isTerminalChat(head)) continue
    yield { file, head }
  }
}

/**
 * The cwd a rollout was recorded in, without reading the whole file.
 *
 * THE LINE IS USUALLY TRUNCATED, and assuming otherwise is what broke this.
 * `session_meta` now embeds the agent's full base instructions, so on real
 * rollouts that first line runs to a median of 7KB and as much as 28KB - while
 * the caller reads a head of a few KB, because the whole point is not to read
 * megabyte files. JSON.parse then throws on every modern rollout, this returned
 * null, `locate` matched nothing, and every Codex pane sat with no title, no
 * context gauge and no turn count. Nothing errored; the pane was simply blank
 * forever, which is the hardest kind of failure to notice.
 *
 * So the parse is the FAST PATH, not the requirement. `cwd` sits about 220 bytes
 * into that line, long before any truncation, and scanning for it works on a
 * fragment - which also means this keeps working the next time the field grows.
 */
export function rolloutCwd(head: string): string | null {
  for (const line of head.split('\n')) {
    if (!line.includes('session_meta')) continue
    try {
      const d = JSON.parse(line) as { payload?: { cwd?: unknown } }
      const cwd = d.payload?.cwd
      if (typeof cwd === 'string') return cwd
    } catch {
      // Truncated, which is the ordinary case - fall through to the scan.
    }
    return cwdFromFragment(line)
  }
  return null
}

/**
 * The session's own id - the thread `codex queue --thread` addresses.
 *
 * Same file, same truncation problem as the cwd: `session_meta` is the first
 * line and it is routinely cut by a head read, so the parse is the fast path
 * and a field scan is the requirement. `id` is the FIRST key of the payload,
 * so it survives any truncation the cwd does.
 */
export function rolloutSessionId(head: string): string | null {
  for (const line of head.split('\n')) {
    if (!line.includes('session_meta')) continue
    try {
      const d = JSON.parse(line) as { payload?: { id?: unknown } }
      const id = d.payload?.id
      if (typeof id === 'string' && id) return id
    } catch {
      // Truncated - scan.
    }
    return fieldFromFragment(line, 'id')
  }
  return null
}

/**
 * The agent's last reply, from a rollout.
 *
 * Codex writes it twice: `task_complete` carries `last_agent_message`, and the
 * `response_item` before it carries the same text as `output_text` blocks. The
 * event is preferred - it is the agent's own statement of what its turn said -
 * and the item is the fallback for a file cut between the two.
 */
export function codexLastMessage(text: string): string | null {
  if (typeof text !== 'string' || !text) return null
  let fromItem: string | null = null
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (!line.includes('"assistant"') && !line.includes('task_complete')) continue
    let d: Record<string, unknown>
    try {
      d = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const p = (d['payload'] ?? {}) as Record<string, unknown>
    if (d['type'] === 'event_msg' && p['type'] === 'task_complete') {
      const m = p['last_agent_message']
      if (typeof m === 'string' && m.trim()) return m.trim()
      continue
    }
    if (fromItem === null && d['type'] === 'response_item' && p['type'] === 'message' && p['role'] === 'assistant') {
      const content = p['content']
      if (Array.isArray(content)) {
        const parts = content
          .filter((c): c is { type: string; text: string } =>
            Boolean(c) && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string')
          .map((c) => c.text.trim())
          .filter(Boolean)
        if (parts.length > 0) fromItem = parts.join('\n\n')
      }
    }
  }
  return fromItem
}

/**
 * Pull `"cwd":"…"` out of a JSON fragment.
 *
 * Deliberately narrow: it reads one field out of a line already known to be a
 * session_meta record, and only when parsing that line is impossible. Escapes
 * are unwound because a path may contain a quote or a backslash, and a path
 * decoded wrongly matches no pane at all.
 */
function cwdFromFragment(line: string): string | null {
  return fieldFromFragment(line, 'cwd')
}

function fieldFromFragment(line: string, field: string): string | null {
  const at = line.indexOf(`"${field}"`)
  if (at < 0) return null
  const open = line.indexOf('"', line.indexOf(':', at) + 1)
  if (open < 0) return null
  let out = ''
  for (let i = open + 1; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '\\') {
      const next = line[i + 1]
      if (next === undefined) return null // truncated mid-escape: no answer
      out += next === 'n' ? '\n' : next === 't' ? '\t' : next
      i += 1
      continue
    }
    if (ch === '"') return out.length > 0 ? out : null
    out += ch
  }
  // The value itself was cut off. A half path is worse than no path: it would
  // match the wrong pane rather than none.
  return null
}

/** The only records a reading is built from. Most of a long rollout is none of them. */
const READING_RECORD = /"(?:session_meta|turn_context|task_started|task_complete|turn_aborted|turn_started|turn_complete|token_count)"/

/**
 * What harNES can say about a session, built one rollout line at a time.
 *
 * Written to tolerate a file being appended to while it is read: every line is
 * parsed independently and a broken one is skipped, because a JSONL tail is
 * routinely half-written when a watcher fires.
 */
export function createRolloutReader(): RecordReader {
  let contextWindow: number | null = null
  let contextUsed: number | null = null
  let model: string | null = null
  let effort: string | null = null
  let provider: string | null = null
  const activity = new CodexActivity()
  let started = 0
  let completed = 0
  // The newest lifecycle event: task_started opens a turn, task_complete and
  // turn_aborted close it. Tracked as the LAST event rather than by comparing
  // counts, because an interrupted turn never completes and would leave every
  // later turn looking open.
  let stopReason: string | null = null
  let lastTurnId: string | null = null
  let access: AccessReading | null = null
  let accessAt: number | null = null

  const feed = (line: string): void => {
    if (!READING_RECORD.test(line) && !activity.matches(line)) return
    let d: Record<string, unknown>
    try {
      d = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }
    const p = (d['payload'] ?? {}) as Record<string, unknown>
    const kind = d['type']
    if (kind === 'event_msg' || kind === 'response_item') {
      const at = typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : NaN
      activity.feed(kind, p, Number.isFinite(at) ? at : null)
    }

    if (kind === 'session_meta') {
      const w = p['context_window']
      if (typeof w === 'number' && w > 0) contextWindow = w
      // The PROVIDER, kept only as a last resort. It is what this used to report
      // as the model, and it is not one: on a routed setup it reads
      // "claude-code-router" where the model is actually a Qwen build, so the
      // rail named the plumbing and derived the character's class from it.
      const prov = p['model_provider']
      if (typeof prov === 'string' && prov) provider = prov
    }
    // THE MODEL, from the turn that used it. Codex restates it per turn because
    // it can change mid-session, and the last one is the one running now.
    if (kind === 'turn_context') {
      // THE PERMISSION MODE this turn ran under, as Codex itself recorded it.
      // See core/startFlags: harNES reports it, it does not keep a flag list.
      const a = codexAccess(p)
      if (a) {
        access = a
        const at = typeof d.timestamp === 'string' ? Date.parse(d.timestamp) : NaN
        accessAt = Number.isFinite(at) ? at : null
      }
      const m = p['model']
      if (typeof m === 'string' && m) model = m
      // The effort travels with it, restated per turn for the same reason.
      const e = p['effort']
      if (typeof e === 'string' && e) effort = e
    }
    if (kind === 'event_msg') {
      const t = p['type']
      const turnId = typeof p['turn_id'] === 'string' && p['turn_id'] ? (p['turn_id'] as string) : null
      if (t === 'task_started' || t === 'turn_started') {
        started += 1
        stopReason = null
        lastTurnId = turnId
        // The window is restated per turn and can change with the model.
        const w = p['model_context_window']
        if (typeof w === 'number' && w > 0) contextWindow = w
      }
      if (t === 'task_complete' || t === 'turn_complete') {
        completed += 1
        stopReason = 'end_turn'
        lastTurnId = turnId ?? lastTurnId
      }
      if (t === 'turn_aborted') {
        stopReason = typeof p['reason'] === 'string' && p['reason'] ? (p['reason'] as string) : 'aborted'
        lastTurnId = turnId ?? lastTurnId
      }
      if (t === 'token_count') {
        const info = (p['info'] ?? {}) as Record<string, unknown>
        const total = (info['total_token_usage'] ?? {}) as Record<string, unknown>
        // Lifetime usage counts the same prompt on every request. Prefer
        // the most recent call, which can shrink after compaction. Older
        // records may only carry a total.
        const last = (info['last_token_usage'] as Record<string, unknown> | null)?.['total_tokens']
        const n = typeof last === 'number' && Number.isFinite(last) && last >= 0 ? last : total['total_tokens']
        if (typeof n === 'number' && Number.isFinite(n) && n >= 0) contextUsed = n
        // THE WINDOW TRAVELS WITH THE COUNT NOW. `session_meta.context_window`
        // used to be that number and is an OBJECT in current rollouts, so the
        // only place it survives as a number is here and on task_started. A
        // used-figure with no window would draw a gauge against a guess.
        const w = info['model_context_window']
        if (typeof w === 'number' && w > 0) contextWindow = w
      }
    }
  }

  const reading = (): AgentReading => {
    return {
      // A named model beats the provider; the provider beats nothing at all.
      model: model ?? provider,
      effort,
      contextUsed,
      contextWindow,
      // Reported by the agent, not estimated from the transcript.
      contextInferred: false,
      // Completed turns, falling back to started ones: a turn in progress has a
      // start and no completion, and counting it would make TASKS jump forward
      // and back as the turn lands.
      tasksCompleted: completed || Math.max(0, started - 1),
      mercs: activity.rows(),
      // Where the newest turn stands. Codex writes a turn's `commentary` while
      // it runs, so a relay that could not tell mid-turn from finished would
      // forward "I'll read the files first" as the report.
      stopReason,
      lastTurnId,
      access,
      ...(accessAt ? { accessAt } : {}),
    }
  }

  return { feed, reading }
}

/** PURE. Given a rollout's whole text, what harNES can say about the session. */
export function parseRollout(text: string): AgentReading {
  const reader = createRolloutReader()
  for (const line of text.split('\n')) reader.feed(line)
  return reader.reading()
}

/** Only inspect metadata before the large instructions field. A mention
 * of a child in instructions or later events cannot turn a parent into one. */
export function isChildRollout(head: string): boolean {
  const meta = head.split('\n', 1)[0]!.split('"base_instructions"', 1)[0]!
  return /"parent_thread_id"\s*:\s*"[^"]+"|"thread_source"\s*:\s*"subagent"|"source"\s*:\s*\{\s*"subagent"\s*:/.test(meta)
}

const HEAD_BYTES = 16_000
const pad = (n: number): string => String(n).padStart(2, '0')
/** A Codex id is a UUID of version 7: its first 48 bits are when it was made. */
const uuidTime = (id: string): number | null => {
  if (id[14] !== '7') return null
  const t = parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
  return Number.isFinite(t) ? t : null
}
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const RECORD_ID = new RegExp(`-(${UUID})\\.jsonl$`, 'i')
const LOCK_ID = new RegExp(`^(${UUID})\\.lock$`, 'i')
const timeIn = (text: string, field: string): number | null => {
  const t = Date.parse(fieldFromFragment(text, field) ?? '')
  return Number.isFinite(t) ? t : null
}

/**
 * CODEX'S CHATS AND THEIR LOCKS (seen in 0.179 and read in its source, 2026-12-22):
 * `thread-writer-locks/<chat id>.lock` is made when a chat begins or is opened
 * again and held open by the process that writes it, until the chat is let go.
 * The record comes later, with the first prompt.
 */
const chats: ChatFinder = {
  all: (fs) => rollouts(fs),
  dayDir: (fs, at) => {
    const d = new Date(at)
    return fs.join(sessionsRoot(fs), String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()))
  },
  isRecord: (name) => name.startsWith('rollout-') && name.endsWith('.jsonl'),
  idOf: (file) => {
    const id = RECORD_ID.exec(file)?.[1]?.toLowerCase()
    return id ? { id, beganAt: uuidTime(id) } : null
  },
  headBytes: HEAD_BYTES,
  head: (text) => {
    const first = text.split('\n', 1)[0]!
    const whole = first.length < text.length
    if (!whole && text.length < HEAD_BYTES / 2) return 'partial'
    if (!first.includes('session_meta') || isChildRollout(text) || !isTerminalChat(text)) return 'not-one'
    const cwd = rolloutCwd(text)
    if (cwd === null) return 'not-one'
    // The payload's `timestamp` is the chat's; the one before it, the line's.
    const at = first.indexOf('"payload"')
    return {
      id: rolloutSessionId(text)?.toLowerCase() ?? null,
      cwd,
      beganAt: at >= 0 ? timeIn(first.slice(at).split('"base_instructions"', 1)[0]!, 'timestamp') : null,
    }
  },
  lockDir: (fs) => fs.join(fs.codexHome?.() || fs.join(fs.home(), '.codex'), 'thread-writer-locks'),
  lockId: (name) => LOCK_ID.exec(name)?.[1]?.toLowerCase() ?? null,
  command: 'codex',
  server: /\sapp-server(\s|$)/,
}

export const CODEX: AgentAdapter = {
  id: 'codex',
  label: 'CODEX',
  identity: 'discover',
  hiresSubagents: true,
  // One path to a paste: it opens a paste that is a picture's path and nothing else. See core/attach.
  attachesPictures: true,
  // EMPTY ON PURPOSE. Codex publishes its own catalogue (`model/list`), and
  // main/models asks it every run - so the pickers show what the installed
  // Codex offers today. A list written here was `gpt-5-codex, gpt-5, o3` long
  // after Codex had moved on. With Codex unreachable, the pickers offer AUTO,
  // which passes no flag and is always right.
  models: [],

  launch: ({ model, effort, reopen }) => ({
    command: 'codex',
    // No session flag for a NEW one: see the header. An earlier one is opened by
    // the id in its record; without an id `resume` is an interactive list.
    // Checked on Codex 0.179.0: it goes on in the same record.
    // EFFORT AS A CONFIG OVERRIDE: Codex has no effort flag, and `-c` is its
    // documented way to override one key of config.toml for this run. The
    // value is a TOML string; core/models only lets plain tokens this far.
    args: [
      ...(reopen ? ['resume', reopen] : []),
      ...(model ? ['-m', model] : []),
      ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
    ],
  }),

  onlyConversation: (ctx: LocateContext, fs: FileSystemPort) => {
    const [first, second] = terminalRecords(ctx, fs, ctx.startedAt)
    return first && !second ? rolloutSessionId(first.head) : null
  },

  locate: (ctx: LocateContext, fs: FileSystemPort) => {
    // The minute of slack covers a rollout created just before the PTY.
    for (const { file } of terminalRecords(ctx, fs, ctx.startedAt - 60_000)) return file
    return null
  },

  chats,

  parse: parseRollout,
  reader: createRolloutReader,

  /**
   * `codex queue` goes through the shared app-server daemon, which the TUI
   * attaches to when one is running - see partyPrelaunch. The thread is the
   * rollout's own session id, read off the record harNES already located.
   */
  inbox: (ctx: InboxContext, text: string): Inbox | null => {
    const id = ctx.recordHead ? rolloutSessionId(ctx.recordHead) : null
    return id ? { kind: 'exec', command: 'codex', args: ['queue', '--thread', id, '--message', text] } : null
  },

  lastMessage: codexLastMessage,

  /** See core/startCommand. Checked against `codex --help`. */
  start: {
    binary: 'codex',
    name: 'Codex',
    owned: [
      { names: ['--cd', '-C'], value: true, why: 'harNES starts the pane in its own folder.' },
    ],
    sometimes: [
      { names: ['--model', '-m'], value: true, why: 'used unless the pane has a model of its own (DEFAULT MODEL).' },
      { names: ['--config', '-c'], value: true, valuePrefix: 'model_reasoning_effort', why: 'used unless a summon sets the effort.' },
      { names: ['--sandbox', '-s'], value: true, why: 'used unless a summon\'s reviewer is read-only.' },
    ],
    unsafe: [
      { names: ['--yolo', '--full-auto', '--approve-for-me'], value: false, why: 'a read-only reviewer keeps its sandbox.' },
      { names: ['--ask-for-approval', '-a'], value: true, values: ['never'], why: 'a read-only reviewer asks before it acts.' },
      { names: ['--config', '-c'], value: true, valuePrefix: 'sandbox_', why: 'a read-only reviewer keeps its sandbox.' },
      { names: ['--config', '-c'], value: true, valuePrefix: 'approval', why: 'a read-only reviewer asks before it acts.' },
    ],
    // `--version` LAST: Codex parses every word, refuses one it does not know,
    // and only then prints its version. Placed first it answers before reading yours.
    probe: { before: [], after: ['--version'] },
  },

  readOnlyWords: { label: 'READ-ONLY QA', detail: 'It runs in Codex\u2019s read-only sandbox.' },

  /** `-s read-only` is Codex's own sandbox for exactly that. */
  capabilityArgs: (caps: PaneCaps): string[] => (caps.readOnly ? ['-s', 'read-only'] : []),

  /**
   * START THE DAEMON FIRST. The TUI discovers a running local app-server and
   * attaches to it, and only embeds its own when none answers - and an embedded
   * server is one nothing outside the pane can queue a message into.
   */
  capabilityPrelaunch: (caps: PaneCaps) =>
    caps.acceptInbound ? { command: 'codex', args: ['app-server', 'daemon', 'start'] } : null,
}

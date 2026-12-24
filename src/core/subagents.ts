/**
 * Mercenaries - the subagents of a session.
 *
 * Everything here is pure: it takes filenames, file contents and transcript text,
 * and returns rail rows. All file I/O and watching lives in main/.
 *
 * Shapes were taken from 95 real meta.json files and real parent transcripts, not
 * from the docs - the plan predicted two meta schemas and there are at least six.
 */

import { GAP, NBSP } from './gap'
import type { MercState, Mercenary } from '@shared/types'
import type { BandMode, QuestMode } from './settings'
import { stoppedWithSession, teardownCovers, type Teardown } from './quests'
import { queueDelivery } from './delivery'
import { needsYouSince, questView, type QuestAsks } from './questView'

/** How many merc rows a session's band shows before collapsing to "+n more". */
export const BAND_CAP = 4

/**
 * The stable join key between a subagent's files and the parent transcript.
 *
 * Filenames come in two shapes - `agent-a70ccf093bf40e686.jsonl` and
 * `agent-anotion-vole-7ccf1ab0a93a6258.jsonl` - while the parent transcript names
 * the agent as `a70ccf093bf40e686`. The one part that is identical on both sides is
 * the trailing hex run, so that is what we key on.
 */
export function agentKey(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null
  // Strip the extension so the hex run really is at the end of the token.
  const bare = input.replace(/\.meta\.json$/i, '').replace(/\.jsonl$/i, '').trim()
  // Anchor at the END. Scanning forwards is wrong: an id like `a70ccf093bf40e686`
  // is hex all the way through, so a greedy match starts at index 0 and loses the
  // final character - which then fails to join against the parent transcript.
  const m = bare.match(/([0-9a-f]{16})$/i)
  return m ? m[1]!.toLowerCase() : null
}

export interface AgentFile {
  /** The id as it appears on disk, e.g. `anotion-vole-7ccf1ab0a93a6258`. */
  agentId: string
  /** The join key (trailing hex). */
  key: string
  /** The name baked into the filename, when there is one. */
  fileName: string | null
  kind: 'transcript' | 'meta'
}

/**
 * Pull the identity out of a `agent-*.jsonl` / `agent-*.meta.json` filename.
 * Returns null for anything else in the directory.
 */
export function parseAgentFilename(filename: string): AgentFile | null {
  if (typeof filename !== 'string') return null
  const meta = filename.match(/^agent-(.+)\.meta\.json$/)
  const transcript = filename.match(/^agent-(.+)\.jsonl$/)
  const m = meta ?? transcript
  if (!m) return null
  const agentId = m[1]!
  const key = agentKey(agentId)
  if (!key) return null
  // Everything before the trailing hex, minus the leading `a` marker, is the name.
  const beforeHex = agentId.slice(0, agentId.toLowerCase().lastIndexOf(key))
  const name = beforeHex.replace(/^a/, '').replace(/-$/, '')
  return {
    agentId,
    key,
    fileName: name.length > 0 ? name : null,
    kind: meta ? 'meta' : 'transcript',
  }
}

/** The union of every meta.json variant seen in the wild. Only agentType/description are reliable. */
export interface MercMeta {
  agentType: string | null
  description: string | null
  name: string | null
  model: string | null
  spawnDepth: number | null
  /** `in_process_teammate` for teammates; absent for plain Agent-tool spawns. */
  taskKind: string | null
  /** Claude's own teammate colour, when it assigned one - free UI. */
  color: string | null
  teamName: string | null
  parentAgentId: string | null
  isFork: boolean
  /**
   * Claude Code's own word that this merc is done: `"finished": true` in its
   * meta.json. Present on most newer records and
   * the strongest completion signal there is. Absent is not "running".
   */
  finished: boolean
  /** The call that launched it (`toolUseId`), as Claude Code wrote it: its first attempt's name. */
  toolUseId?: string | null
}

/**
 * Parse a meta.json defensively.
 *
 * Never throws and never returns null: a merc with an unreadable meta should still
 * appear in the rail (we know it exists - the file is there), just with less to say.
 */
export function parseMeta(raw: unknown): MercMeta {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const str = (k: string): string | null => (typeof d[k] === 'string' && d[k] ? (d[k] as string) : null)
  return {
    agentType: str('agentType'),
    description: str('description'),
    name: str('name'),
    model: str('model'),
    spawnDepth: typeof d['spawnDepth'] === 'number' ? (d['spawnDepth'] as number) : null,
    taskKind: str('taskKind'),
    color: str('color'),
    teamName: str('teamName'),
    parentAgentId: str('parentAgentId'),
    isFork: d['isFork'] === true,
    finished: d['finished'] === true,
    toolUseId: str('toolUseId'),
  }
}

/** Parse meta.json text without letting bad JSON take the rail down. */
export function parseMetaText(text: string): MercMeta {
  try {
    return parseMeta(JSON.parse(text))
  } catch {
    return parseMeta(null)
  }
}

export function isTeammate(meta: MercMeta): boolean {
  return meta.taskKind === 'in_process_teammate'
}

/**
 * The rail label.
 *
 * `description` is the human sentence Claude wrote for the task and is present in
 * every schema variant, so it leads; `name` is the fallback for the rare meta that
 * has one and no description; the filename name is the last resort.
 */
export function labelFor(meta: MercMeta, file?: AgentFile | null): string {
  const raw = meta.description ?? meta.name ?? file?.fileName ?? file?.agentId ?? 'agent'
  return raw.trim() || 'agent'
}

/**
 * WHAT THE PARENT TRANSCRIPT SAYS ABOUT ITS HELPERS, read as typed records.
 *
 * A helper's end is written into the parent transcript as a notification
 * envelope: `<task-notification>` with a `<task-id>`, the `<tool-use-id>` of the
 * call that started this attempt (the Agent call, or the SendMessage that
 * resumed it), and a `<status>`: completed, failed, killed or stopped. The
 * status IS the outcome, so it is kept, never flattened to DONE (a helper that failed on a usage
 * limit once read DONE for it).
 *
 * WHOLE ENVELOPES ONLY. One notification is written up to four times: queued
 * (`queue-operation` enqueue), delivered (a user or system row whose
 * `origin.kind` is `task-notification`), re-shown as an attachment, and taken
 * off the queue (`remove`). Only the first two are accepted, and only when the
 * row's whole content is the envelope: a task id quoted inside a report, a
 * tool result or a request blob says nothing. The enqueue and its delivery are
 * one event: they carry the same envelope, so the envelope's own text is the
 * event's identity, and the producer's time (the enqueue time, which the
 * delivery repeats as `sentAtMs`) is when it happened. The delivery's own
 * timestamp is not: a failure can be delivered hours after it happened.
 */

/** A helper attempt's literal end, as its notice said it. */
export type NoticeStatus = 'completed' | 'failed' | 'killed' | 'stopped'

const NOTICE_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'killed', 'stopped'])

export interface HelperNotice {
  /** The agent key (agentKey of the task id). */
  key: string
  /** The call that started this attempt; null when the notice names none (a helper that woke on its own). */
  toolUseId: string | null
  status: NoticeStatus
  /** The producer's time, epoch ms: the enqueue, `sentAtMs`, or the result row. Null when the record gives none. */
  at: number | null
  /** The event's identity: one notice queued and delivered is one event. */
  event: string
  outputFile: string | null
  /** `receipt`: only the delivery of a notice already read (core/delivery). Folded onto that event, never kept as one. */
  via: 'enqueue' | 'delivery' | 'result' | 'receipt'
  /**
   * A COMPLETED NOTICE THAT IS NOT AN END: Claude Code says the helper
   * "stopped with background work of its own still running", that it may
   * resume when that work reports, and that the same task id notifies again
   * if it does. Absent or false for
   * every other notice. The helper is at work, waiting on its own work.
   */
  interim?: boolean
  /**
   * "DIDN'T FINISH BEFORE THE PREVIOUS SESSION ENDED": a stopped
   * notice Claude Code writes when the NEXT session starts, for a helper with
   * no completion record. It proves the helper did not outlive its session,
   * not when it stopped: its time is the new session's start. Absent or
   * false for every other notice.
   */
  orphan?: boolean
  /**
   * WHEN IT REACHED THE PARENT: the row that delivered it (a
   * `task-notification` user or system row, by that row's own time, not the
   * producer's `sentAtMs`), or the foreground result row. Null or absent: read
   * only as queued, so nothing proves the parent has it. Kept when the same
   * event is read again in another form (foldParentRecords).
   */
  deliveredAt?: number | null
}

/** Claude Code's words for a helper cut off by its session ending, read from the summary. */
const ORPHANED_HELPER = /didn.t finish before the previous session ended/i

/** A helper the parent started: its Agent call came back launched (`async_launched`, `teammate_spawned`). */
export interface HelperLaunch {
  key: string
  agentId: string
  toolUseId: string | null
  at: number | null
  title: string | null
  teammate: boolean
  /** A teammate's name, which its team events are addressed from. */
  name: string | null
  /** The description its Agent call gave: what a TaskStop on a teammate names it by. */
  asked?: string
}

/** A teammate's own word to the lead, from the parent transcript: it went idle, or it agreed to shut down. */
export interface TeamEvent {
  name: string
  kind: 'idle' | 'shutdown'
  at: number | null
  event: string
}

/**
 * A SendMessage call in the parent: the lead continuing a helper it launched
 * earlier. Claude Code names this call's id as the `<tool-use-id>` of the
 * notice that ends the continued attempt (every such notice read does), so it is how a notice naming another call than the
 * launch is linked to the helper. `to` is the helper's id or its name.
 */
export interface HelperSend {
  toolUseId: string
  to: string
  at: number | null
}

/** One parent line, read. */
export interface ParentLineRecords {
  notices: HelperNotice[]
  launch: HelperLaunch | null
  team: TeamEvent[]
  sends?: HelperSend[]
  /** Agent calls, with the description each gave. */
  asked?: Array<{ toolUseId: string; description: string }>
  /** A teammate the lead stopped with TaskStop. */
  stop?: TeammateStop
}

/**
 * TASKSTOP ON A TEAMMATE: Claude Code sends no notice for one, only
 * the call's own result, and names it by the description it was started with
 * (`command`), under a task id no other record holds. The CALL names it by its
 * name (stoppedMate).
 */
export interface TeammateStop {
  description: string
  /** The TaskStop call this answers, and the inner task id the answer gives. */
  call: string | null
  task: string | null
  at: number | null
  event: string
}

const NO_RECORDS: ParentLineRecords = { notices: [], launch: null, team: [] }

/** A string hash for an event's identity. Not cryptographic: it only tells two envelopes apart. */
export function eventHash(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193)
    h2 = Math.imul(h2 ^ c, 0x5bd1e995)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

/**
 * A HELPER ITS AGENT WAITED FOR DIED OF AN API ERROR: the Agent
 * call's own result says so in these words, as an error, and names no helper
 * (every real one read did). The call it answers is the one the helper's meta.json
 * names, so its notice is kept under that call (callKey) until the helper is read.
 */
export const DIED_WAITED_FOR = 'Agent terminated early due to an API error'
export const callKey = (toolUseId: string): string => `call:${toolUseId}`

/** Is this parent line worth parsing at all? A cheap test before JSON.parse. */
export function isParentRecordLine(line: string): boolean {
  return line.includes('<task-notification>') || line.includes('idle_notification') || line.includes('shutdown_')
    || (line.includes('"toolUseResult"') && line.includes('"agentId"')) || line.includes('"SendMessage"')
    || line.includes(DIED_WAITED_FOR) || line.includes('"inlineHandback"') || line.includes('in_process_teammate') || (line.includes('"tool_use"') && (line.includes('"Agent"') || line.includes('"TaskStop"')))
}

/** Where a SendMessage is addressed, as a ParentFacts.sends key: the helper's key for an id, else `name:<name>`. */
export function sendTarget(to: string): string {
  return agentKey(to) ?? `name:${to}`
}

/** Past this many SendMessage call ids per helper, the oldest superseded ones go first (boundSendLog); a current attempt's are all kept. */
export const SENDS_PER_HELPER_MAX = 200

const timeOf = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v !== 'string') return null
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : null
}

const tag = (text: string, name: string): string | null => {
  const m = text.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`))
  return m && m[1] ? m[1] : null
}

/**
 * The notices in one envelope text, which must BE envelopes: it starts with
 * `<task-notification>`, and each block's identity fields are read from its
 * head, before any summary or result, so text quoted inside those cannot
 * pose as a field.
 */
export function noticesInEnvelope(content: string, at: number | null, via: HelperNotice['via'], deliveredAt: number | null = null): HelperNotice[] {
  if (typeof content !== 'string' || !content.trimStart().startsWith('<task-notification>')) return []
  const out: HelperNotice[] = []
  const re = /<task-notification>([\s\S]*?)<\/task-notification>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    const block = m[1]!
    const cut = block.search(/<summary>|<result>|<note>/)
    const head = cut >= 0 ? block.slice(0, cut) : block
    const taskId = tag(head, 'task-id')
    const status = tag(head, 'status')
    const key = agentKey(taskId)
    if (!key || !status || !NOTICE_STATUSES.has(status)) continue
    const interim = status === 'completed' && isInterimNotice(block)
    const orphan = status === 'stopped' && ORPHANED_HELPER.test(tag(block, 'summary') ?? '')
    out.push({
      key,
      toolUseId: tag(head, 'tool-use-id'),
      status: status as NoticeStatus,
      at,
      event: eventHash(block),
      outputFile: tag(head, 'output-file'),
      via,
      ...(interim ? { interim: true } : {}),
      ...(orphan ? { orphan: true } : {}),
      ...(via === 'delivery' || via === 'receipt' ? { deliveredAt: deliveredAt ?? at } : {}),
    })
  }
  return out
}

/**
 * Claude Code's own words for a completed notice whose helper is still waiting
 * on background work it started. Read only from the envelope's summary and
 * note, before its `<result>`: the helper's answer could quote anything.
 */
export function isInterimNotice(block: string): boolean {
  const cut = block.indexOf('<result>')
  const before = cut >= 0 ? block.slice(0, cut) : block
  const note = tag(before, 'note') ?? ''
  const summary = tag(before, 'summary') ?? ''
  return /background work of its own still running/i.test(note) || /is waiting on its own background work/i.test(summary)
}

/**
 * A teammate's own messages in one delivered row: `<teammate-message
 * teammate_id="X">` blocks whose body is a protocol JSON object `from` X. A
 * message that only quotes one (inside another teammate's text) does not
 * parse as one, and a shutdown REQUEST is not a shutdown: only the teammate
 * agreeing to it is.
 */
export function teamEventsIn(content: string, rowAt: number | null): TeamEvent[] {
  if (typeof content !== 'string' || !content.includes('<teammate-message')) return []
  // A DELIVERY IS CLAUDE CODE'S OWN SHAPE, and nothing else: one or more
  // <teammate-message> blocks alone, or after its header "Another Claude
  // session sent a message:" and before its note "This came from another
  // Claude session...". An
  // envelope inside the owner's own prose, or followed by it, is quoted text.
  if (!isTeamDelivery(content)) return []
  const out: TeamEvent[] = []
  const re = /<teammate-message\s+teammate_id="([^"]+)"[^>]*>\s*(\{[\s\S]*?\})\s*<\/teammate-message>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(content)) !== null) {
    const name = m[1]!
    let body: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(m[2]!)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue
      body = parsed as Record<string, unknown>
    } catch {
      continue
    }
    const from = typeof body['from'] === 'string' ? body['from'] : null
    if (from !== null && from !== name) continue
    const type = body['type']
    let kind: TeamEvent['kind'] | null = null
    if (type === 'idle_notification' && from === name) kind = 'idle'
    else if (type === 'shutdown_approved' || (type === 'shutdown_response' && body['approve'] === true)) kind = 'shutdown'
    if (!kind) continue
    out.push({ name, kind, at: timeOf(body['timestamp']) ?? rowAt, event: eventHash(m[0]) })
  }
  return out
}

const TEAM_HEADER = 'Another Claude session sent a message:'
const TEAM_NOTE = 'This came from another Claude session'

/** Is this row's text a delivery of teammate envelopes, in the shape Claude Code writes it? */
export function isTeamDelivery(content: string): boolean {
  let rest = content.trimStart()
  if (rest.startsWith(TEAM_HEADER)) rest = rest.slice(TEAM_HEADER.length)
  const blocks = /^\s*(?:<teammate-message\s[^>]*>[\s\S]*?<\/teammate-message>\s*)+/.exec(rest)
  if (!blocks) return false
  const after = rest.slice(blocks[0].length).trim()
  return after === '' || after.startsWith(TEAM_NOTE)
}

/** The text of a row's message when it is plain text (a string, or text blocks only). */
function plainText(message: unknown): string | null {
  if (!message || typeof message !== 'object') return null
  const content = (message as Record<string, unknown>)['content']
  if (typeof content === 'string') return content
  if (!Array.isArray(content) || content.length === 0) return null
  const parts: string[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object' || (b as Record<string, unknown>)['type'] !== 'text') return null
    const t = (b as Record<string, unknown>)['text']
    if (typeof t === 'string') parts.push(t)
  }
  return parts.join('\n')
}

/**
 * Everything one parent line says about helpers. Accepted:
 *  - a `queue-operation` enqueue whose content is a notification envelope;
 *  - a user or system row with `origin.kind: "task-notification"` whose
 *    content is one (time: `sentAtMs`, the enqueue's, else the row's);
 *  - an Agent call's result: `async_launched` or `teammate_spawned` (a launch),
 *    or a finished status (a helper that ran in the foreground);
 *  - a teammate's idle or shutdown message, delivered as a user row.
 *  - a queue `remove` that delivered its notice (core/delivery): a receipt only.
 * Never any other queue `remove`, an attachment, a request blob or a tool result's text.
 */
export function parentRecords(line: string): ParentLineRecords {
  if (typeof line !== 'string' || !isParentRecordLine(line)) return NO_RECORDS
  let e: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(line)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return NO_RECORDS
    e = parsed as Record<string, unknown>
  } catch {
    return NO_RECORDS
  }
  const type = e['type']
  const rowAt = timeOf(e['timestamp'])
  if (type === 'queue-operation') {
    // Taken off the queue into the parent's own turn: a receipt for the notice queued before it (core/delivery).
    const got = queueDelivery(e)
    if (got) return { notices: noticesInEnvelope(got.content, got.at, 'receipt', got.at), launch: null, team: [] }
    if (e['operation'] !== 'enqueue' || typeof e['content'] !== 'string') return NO_RECORDS
    return { notices: noticesInEnvelope(e['content'], rowAt, 'enqueue'), launch: null, team: [] }
  }
  if (type === 'assistant') {
    const asked = agentCallsIn(e)
    const sent = sendsIn(e, rowAt)
    return asked.length ? { ...sent, asked } : sent
  }
  if (type !== 'user' && type !== 'system') return NO_RECORDS
  const origin = e['origin']
  const originKind = origin && typeof origin === 'object' ? (origin as Record<string, unknown>)['kind'] : null
  const text = plainText(e['message']) ?? (type === 'system' && typeof e['content'] === 'string' ? (e['content'] as string) : null)
  if (originKind === 'task-notification') {
    if (text === null) return NO_RECORDS
    return { notices: noticesInEnvelope(text, timeOf(e['sentAtMs']) ?? rowAt, 'delivery', rowAt), launch: null, team: [] }
  }
  if (type !== 'user') return NO_RECORDS
  const died = diedWaitedFor(e) ?? inlineReport(e)
  if (died) return { notices: [died], launch: null, team: [] }
  const result = e['toolUseResult']
  if (result && typeof result === 'object' && !Array.isArray(result)) {
    const r = result as Record<string, unknown>
    if (r['task_type'] === 'in_process_teammate' && typeof r['command'] === 'string' && typeof r['message'] === 'string' && r['message'].startsWith('Successfully stopped task')) {
      return { notices: [], launch: null, team: [], stop: { description: r['command'], call: resultCall(e), task: typeof r['task_id'] === 'string' ? r['task_id'] : null, at: rowAt, event: `taskstop:${typeof r['task_id'] === 'string' ? r['task_id'] : eventHash(line)}` } }
    }
    const agentId = typeof r['agentId'] === 'string' ? r['agentId'] : null
    const key = agentKey(agentId)
    if (!agentId || !key) return NO_RECORDS
    const content = (e['message'] as Record<string, unknown> | undefined)?.['content']
    const toolUseId = Array.isArray(content)
      ? ((content.find((b) => b && typeof b === 'object' && typeof (b as Record<string, unknown>)['tool_use_id'] === 'string') as Record<string, unknown> | undefined)?.['tool_use_id'] as string | undefined) ?? null
      : null
    const status = r['status']
    if (status === 'async_launched' || status === 'teammate_spawned') {
      const teammate = status === 'teammate_spawned'
      const name = typeof r['name'] === 'string' ? r['name'] : null
      const title = typeof r['description'] === 'string' && r['description'] ? (r['description'] as string) : name
      return { notices: [], launch: { key, agentId, toolUseId, at: rowAt, title, teammate, name }, team: [] }
    }
    const done = foregroundResult(e)
    return done ? { notices: [done], launch: null, team: [] } : NO_RECORDS
  }
  // A teammate's message comes as a plain row, or as one from a peer: nothing else is its envelope.
  if (text === null || (originKind && originKind !== 'peer')) return NO_RECORDS
  // DELIVERED BY CLAUDE CODE, NOT TYPED. A real delivery with no origin carries
  // neither `permissionMode` nor `promptSource` (none read did); every prompt a person sends carries both. A verbatim envelope
  // pasted as a prompt is the person's text, never the teammate's word.
  if (!originKind && ('permissionMode' in e || 'promptSource' in e)) return NO_RECORDS
  return { notices: [], launch: null, team: teamEventsIn(text, rowAt) }
}

/**
 * A HELPER RUN IN THE FOREGROUND CAME BACK: the finished result of the Agent
 * call that started it, in the transcript of whoever made the call (the pane's
 * own, or another helper's: AgentFacts.returned). Its end and its delivery at
 * once. Null for any other row, a launch among them.
 */
export function foregroundResult(e: Record<string, unknown>): HelperNotice | null {
  if (e['type'] !== 'user') return null
  const died = diedWaitedFor(e) ?? inlineReport(e)
  if (died) return died
  const r = e['toolUseResult']
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null
  const { agentId, status } = r as Record<string, unknown>
  const key = typeof agentId === 'string' ? agentKey(agentId) : null
  if (!key || typeof status !== 'string' || !NOTICE_STATUSES.has(status)) return null
  const content = (e['message'] as Record<string, unknown> | undefined)?.['content']
  const block = Array.isArray(content) ? content.find((b) => b && typeof b === 'object' && typeof (b as Record<string, unknown>)['tool_use_id'] === 'string') : undefined
  const toolUseId = block ? ((block as Record<string, unknown>)['tool_use_id'] as string) : null
  const at = timeOf(e['timestamp'])
  return { key, toolUseId, status: status as NoticeStatus, at, event: `result:${toolUseId ?? eventHash(JSON.stringify(e))}`, outputFile: null, via: 'result', deliveredAt: at }
}

/** The answer DIED_WAITED_FOR describes: a failure, and its delivery at once. Null for any other row. */
function diedWaitedFor(e: Record<string, unknown>): HelperNotice | null {
  const content = (e['message'] as Record<string, unknown> | undefined)?.['content']
  if (!Array.isArray(content)) return null
  for (const x of content) {
    const b = (x ?? {}) as Record<string, unknown>
    if (b['type'] !== 'tool_result' || b['is_error'] !== true || typeof b['tool_use_id'] !== 'string') continue
    const said = typeof b['content'] === 'string' ? b['content'] : plainText(b)
    if (!said?.startsWith(DIED_WAITED_FOR)) continue
    const at = timeOf(e['timestamp'])
    return { key: callKey(b['tool_use_id']), toolUseId: b['tool_use_id'], status: 'failed', at, event: `result:${b['tool_use_id']}`, outputFile: null, via: 'result', deliveredAt: at }
  }
  return null
}

/**
 * A HELPER CONTINUED WITH A SENDMESSAGE THAT WAITED FOR IT (2026-12-23): its report is
 * inside that call's answer (`inlineHandback`), which names the helper (`pin.id`); no notice follows. Its end, and its
 * delivery at once. Read by nobody, such a helper asked for the owner though its agent had the report.
 */
function inlineReport(e: Record<string, unknown>): HelperNotice | null {
  const r = e['toolUseResult'] as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || r['success'] !== true || !r['inlineHandback'] || typeof r['inlineHandback'] !== 'object') return null
  const id = (r['pin'] as Record<string, unknown> | undefined)?.['id']
  const key = typeof id === 'string' ? agentKey(id) : null
  const call = resultCall(e)
  if (!key || !call) return null
  const at = timeOf(e['timestamp'])
  return { key, toolUseId: call, status: 'completed', at, event: `result:${call}`, outputFile: null, via: 'result', deliveredAt: at }
}

/** The Agent calls in one assistant row, by the description each gave, and the TaskStop calls, by whom each names. */
function agentCallsIn(e: Record<string, unknown>): Array<{ toolUseId: string; description: string }> {
  const content = (e['message'] as Record<string, unknown> | undefined)?.['content']
  if (!Array.isArray(content)) return []
  return content.flatMap((b) => {
    const x = (b ?? {}) as Record<string, unknown>
    const said = ((x['input'] ?? {}) as Record<string, unknown>)[x['name'] === 'TaskStop' ? 'task_id' : 'description']
    return x['type'] === 'tool_use' && (x['name'] === 'Agent' || x['name'] === 'TaskStop') && typeof x['id'] === 'string' && typeof said === 'string' && said ? [{ toolUseId: x['id'], description: said }] : []
  })
}

/** The call a result row answers. */
function resultCall(e: Record<string, unknown>): string | null {
  const content = (e['message'] as Record<string, unknown> | undefined)?.['content']
  const b = Array.isArray(content) ? content.find((x) => typeof (x as Record<string, unknown> | null)?.['tool_use_id'] === 'string') as Record<string, unknown> | undefined : undefined
  return (b?.['tool_use_id'] as string | undefined) ?? null
}

/**
 * WHICH TEAMMATE A TASKSTOP MEANT. The call names it, by name (or one whose launch is
 * not on record): the newest launch of that name before the stop. A name harNES knows no launch of: nobody. With no
 * call to go by, its description, when only one teammate has it. Never a guess between two: AT WORK too long is
 * better than STOPPED while it works.
 */
function stoppedMate(facts: ParentFacts, stop: TeammateStop): HelperLaunch | undefined {
  const before = Object.values(facts.launches)
    .filter((l) => l.teammate && !(l.at !== null && stop.at !== null && l.at > stop.at))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  const said = stop.call ? facts.asked?.[stop.call] : undefined
  // The result's own id is Claude Code's inner one, which no launch carries: it names nobody.
  if (said !== undefined && said !== stop.task) return before.find((l) => l.name !== null && (said === l.name || said.startsWith(`${l.name}@`)) || said === l.agentId)
  const fits = before.filter((l) => l.asked === stop.description || l.title === stop.description)
  return fits.every((l) => l.name === fits[0]!.name) ? fits[0] : undefined
}

/** The SendMessage calls in one assistant row (HelperSend). */
function sendsIn(e: Record<string, unknown>, rowAt: number | null): ParentLineRecords {
  const content = (e['message'] as Record<string, unknown> | undefined)?.['content']
  if (!Array.isArray(content)) return NO_RECORDS
  const sends: HelperSend[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const block = b as Record<string, unknown>
    if (block['type'] !== 'tool_use' || block['name'] !== 'SendMessage' || typeof block['id'] !== 'string') continue
    const input = block['input'] as Record<string, unknown> | undefined
    const to = typeof input?.['to'] === 'string' ? input['to'] : typeof input?.['recipient'] === 'string' ? input['recipient'] : null
    if (to) sends.push({ toolUseId: block['id'], to: to as string, at: rowAt })
  }
  return sends.length ? { notices: [], launch: null, team: [], sends } : NO_RECORDS
}

/**
 * WHAT A WHOLE PARENT TRANSCRIPT HAS SAID, kept as it is read: the newest
 * notice per helper by the producer's time, the launch of each, and each
 * teammate's newest idle and shutdown. Plain data, so a checkpoint keeps it.
 *
 * NEWEST BY PRODUCER TIME, NOT BY ARRIVAL. A notice delivered late keeps its
 * own time, so it cannot overwrite a newer one; the same event read twice
 * (queued, then delivered) changes nothing. A notice with no time never
 * displaces one that has a time.
 */
export interface ParentFacts {
  notices: Record<string, HelperNotice>
  /**
   * EVERY HELPER'S NOTICES PER CALL: the newest for each call it
   * names (toolUseId, '' for none). The one slot per helper in `notices` let a
   * later-timed notice for an old call displace the current attempt's before
   * attribution could reject it; the verdict chooses among these after binding
   * (helperVerdict, noticeCandidates). Absent in facts from before.
   */
  noticesByCall?: Record<string, Record<string, HelperNotice>>
  launches: Record<string, HelperLaunch>
  team: Record<string, { idle: TeamEvent | null; shutdown: TeamEvent | null }>
  /** SendMessage call ids per target (sendTarget), oldest first: the calls that continued a helper. */
  sends?: Record<string, string[]>
  /**
   * The same calls WITH THEIR TIMES, per target: a send belongs to
   * the attempt that was current when it was made, so one made to an earlier
   * launch of the id or name never links a later launch's notice.
   */
  sendLog?: Record<string, Array<{ id: string; at: number | null }>>
  /**
   * EVERY LAUNCH UNDER A NAME, in the order read: a later launch
   * reusing a teammate's name ends the earlier one's binding to that name.
   */
  nameLaunches?: Record<string, Array<{ key: string; at: number | null }>>
  /**
   * A teammate's newest idle and shutdown PER LAUNCH (helper key), each
   * name-only event given to the launch of that name current when it was
   * written (two helpers can share one name).
   */
  teamByLaunch?: Record<string, { idle: TeamEvent | null; shutdown: TeamEvent | null }>
  /** Agent calls not answered yet, by id: their descriptions. */
  asked?: Record<string, string>
  /**
   * EVERY TIME A HELPER WAS STOPPED on its lead's side, by helper key (2026-12-23), the latest STOPS_MAX. A stopped helper
   * can be woken again, and its record then says only that it works: what it had running went with the stop all the same.
   */
  stops?: Record<string, number[]>
}

const STOPS_MAX = 20
function noteStop(facts: ParentFacts, key: string, at: number | null): boolean {
  if (at === null || facts.stops?.[key]?.includes(at)) return false
  const stops = (facts.stops ??= {})
  stops[key] = [...(stops[key] ?? []), at].sort((a, b) => a - b).slice(-STOPS_MAX)
  return true
}

/** When each helper of this session was stopped, as far as its parent's transcript says; the newest stop also from facts saved before `stops`. */
export function helperStops(facts: ParentFacts): Map<string, number[]> {
  const out = new Map(Object.entries(facts.stops ?? {}).map(([k, v]) => [k, [...v]]))
  for (const [k, t] of Object.entries(facts.teamByLaunch ?? {})) {
    const at = t.shutdown?.at
    if (typeof at === 'number' && !out.get(k)?.includes(at)) out.set(k, [...(out.get(k) ?? []), at])
  }
  return out
}

export function emptyParentFacts(): ParentFacts {
  return { notices: {}, launches: {}, team: {}, sends: {}, sendLog: {}, nameLaunches: {}, teamByLaunch: {}, noticesByCall: {} }
}

/** At most this many unanswered Agent and TaskStop calls are kept. */
const ASKED_CALLS_MAX = 200
/** At most this many calls' notices are kept per helper. */
const NOTICE_CALLS_MAX = 20

/** A helper's notices, one per call it names, and the slot's: what helperVerdict chooses from. */
export function noticeCandidates(facts: ParentFacts, key: string): HelperNotice[] {
  const out = Object.values(facts.noticesByCall?.[key] ?? {})
  const slot = facts.notices[key]
  if (slot && !out.some((n) => n.event === slot.event)) out.push(slot)
  return out
}

/**
 * THE WINDOW A NAME POINTS AT THIS HELPER: from its launch to the next launch
 * of another helper under the same name (null: open). Unknown when the name
 * has launches but none of them is this helper's.
 */
export function nameWindow(facts: ParentFacts, key: string, name: string): { from: number | null; to: number | null; others: boolean } | null {
  const all = facts.nameLaunches?.[name] ?? []
  const others = all.some((l) => l.key !== key)
  const mine = all.filter((l) => l.key === key)
  if (all.length === 0) return { from: facts.launches[key]?.at ?? null, to: null, others: false }
  if (mine.length === 0) return null
  const from = facts.launches[key]?.at ?? mine[mine.length - 1]!.at
  const i = all.lastIndexOf(mine[mine.length - 1]!)
  const next = all.slice(i + 1).find((l) => l.key !== key)
  return { from, to: next ? next.at ?? Number.NEGATIVE_INFINITY : null, others }
}

/**
 * The calls a notice may name and still be about this helper: its newest
 * launch, and the SendMessage calls addressed to it by id or by name WHILE
 * THAT LAUNCH WAS CURRENT: a send to an earlier launch of the id, or
 * to the name before this launch or after a later launch took the name, is
 * another attempt's.
 */
export function linkedCalls(facts: ParentFacts, key: string, name: string | null): string[] {
  const out: string[] = []
  const launch = facts.launches[key]
  if (launch?.toolUseId) out.push(launch.toolUseId)
  if (!facts.sendLog) {
    // Facts from before sends kept their times: as they were.
    for (const t of [key, ...(name ? [`name:${name}`] : [])]) out.push(...(facts.sends?.[t] ?? []))
    return out
  }
  const lo = launch?.at ?? null
  for (const s of facts.sendLog[key] ?? []) {
    if (lo === null || (s.at !== null && s.at >= lo)) out.push(s.id)
  }
  if (name) {
    const w = nameWindow(facts, key, name)
    if (w) {
      for (const s of facts.sendLog[`name:${name}`] ?? []) {
        if (s.at === null) {
          if (!w.others) out.push(s.id)
          continue
        }
        if ((w.from === null || s.at >= w.from) && (w.to === null || s.at < w.to)) out.push(s.id)
      }
    }
  }
  return out
}

/**
 * A teammate's newest idle and shutdown that are THIS launch's: the ones given
 * to it by name when they were read (teamByLaunch). A name with no recorded
 * launch keeps the name-wide slot; a name whose launches are all others' gives
 * this helper nothing.
 */
export function teamFor(facts: ParentFacts, key: string, name: string | null): { idle: TeamEvent | null; shutdown: TeamEvent | null } | undefined {
  if (!name) return undefined
  if (!facts.teamByLaunch || !facts.nameLaunches) return facts.team[name]
  const launches = facts.nameLaunches[name] ?? []
  if (launches.length === 0) return facts.team[name]
  if (!launches.some((l) => l.key === key)) return { idle: null, shutdown: null }
  return facts.teamByLaunch[key] ?? { idle: null, shutdown: null }
}

/** The launch of `name` a name-only event timed `at` belongs to: the newest launched at or before it; untimed, the newest read. */
function launchOfName(facts: ParentFacts, name: string, at: number | null): string | null {
  const all = facts.nameLaunches?.[name] ?? []
  if (all.length === 0) return null
  if (at === null) return all[all.length - 1]!.key
  let best: { key: string; at: number | null } | null = null
  for (const l of all) if (l.at === null || l.at <= at) best = l
  return best?.key ?? null
}

/** Past this many launches per name, the superseded ones at its head are let go. */
const NAME_LAUNCHES_MAX = 50

/** Is this launch of a helper superseded: has the same helper been launched again since? */
function launchSuperseded(facts: ParentFacts, l: { key: string; at: number | null }): boolean {
  const cur = facts.launches[l.key]
  return !!cur && cur.at !== null && l.at !== null && cur.at > l.at
}

/**
 * A NAME'S LAUNCHES, BOUNDED ONLY BY WHAT IS SUPERSEDED: 50 later
 * launches of a name dropped an earlier helper's own launch, and with it the
 * window its sends by name and its idle and shutdown were read in, though that
 * helper may still be at work. Only a leading run of launches whose helper was
 * launched again since is let go: a later entry ends an earlier one's window,
 * so nothing after a kept one is ever dropped.
 */
function boundNameLaunches(facts: ParentFacts, list: Array<{ key: string; at: number | null }>): Array<{ key: string; at: number | null }> {
  let drop = 0
  while (list.length - drop > NAME_LAUNCHES_MAX && drop < list.length && launchSuperseded(facts, list[drop]!)) drop += 1
  return drop ? list.slice(drop) : list
}

/**
 * IS THIS SEND STILL SOMEONE'S CURRENT ATTEMPT? A send to an id is that
 * helper's while its newest launch is no newer than it; a send to a name is
 * the newest launch of that name at or before it, while that helper has not
 * been launched again since (linkedCalls' own rule). A send with no time, or
 * to a name no launch is known for, cannot be placed and is kept.
 */
function sendCurrent(facts: ParentFacts, target: string, s: { id: string; at: number | null }): boolean {
  if (s.at === null) return true
  if (!target.startsWith('name:')) {
    const lo = facts.launches[target]?.at ?? null
    return lo === null || s.at >= lo
  }
  const name = target.slice(5)
  const all = facts.nameLaunches?.[name] ?? []
  if (all.length === 0) return true
  const owner = launchOfName(facts, name, s.at)
  if (owner === null) return false
  const lo = facts.launches[owner]?.at ?? null
  return lo === null || s.at >= lo
}

/**
 * A TARGET'S SENDS, BOUNDED ONLY BY WHAT IS SUPERSEDED: 200 later
 * sends to a target dropped an earlier one's id from linkedCalls, and a
 * delayed notice naming it was refused though the helper never woke again.
 * Every send of a current attempt is kept; past the bound, the oldest
 * superseded ones go first.
 */
function boundSendLog(facts: ParentFacts, target: string, log: Array<{ id: string; at: number | null }>): Array<{ id: string; at: number | null }> {
  let over = log.length - SENDS_PER_HELPER_MAX
  if (over <= 0) return log
  return log.filter((x) => {
    if (over <= 0 || sendCurrent(facts, target, x)) return true
    over -= 1
    return false
  })
}

const newer = (a: number | null, b: number | null): boolean => (a === null ? false : b === null ? true : a > b)

/**
 * ONE NOTICE READ AGAIN (queued, then delivered): its producer time is the
 * earlier, and its delivery is kept: the fold used to keep only
 * the first form, so a delivered notice read after its enqueue lost the proof
 * that it reached the parent. Returns `was` itself when nothing changes.
 */
function sameEvent(was: HelperNotice, n: HelperNotice): HelperNotice {
  let out = was
  if (n.at !== null && (was.at === null || n.at < was.at)) out = { ...out, at: n.at }
  const d = n.deliveredAt ?? null
  if (d !== null && (out.deliveredAt == null || d < out.deliveredAt)) out = { ...out, deliveredAt: d }
  return out
}

/** Fold one line's records into the facts. Returns whether anything changed. */
export function foldParentRecords(facts: ParentFacts, rec: ParentLineRecords): boolean {
  let changed = false
  // PER CALL FIRST: newest by producer time for each call, never displaced by another call's.
  if (facts.noticesByCall) {
    for (const n of rec.notices) {
      const calls = (facts.noticesByCall[n.key] ??= {})
      const call = n.toolUseId ?? ''
      const was = calls[call]
      if (was && was.event === n.event) {
        const merged = sameEvent(was, n)
        if (merged !== was) {
          calls[call] = merged
          changed = true
        }
        continue
      }
      // A receipt for a notice not kept here (a newer one took its place): it proves nothing about the newer one.
      if (n.via === 'receipt') continue
      if (!was || newer(n.at, was.at) || (n.at === was.at && n.at !== null)) {
        // Deleted and set again: the newest call goes last, and the oldest are the ones dropped at the cap.
        delete calls[call]
        calls[call] = was && !n.outputFile && was.outputFile ? { ...n, outputFile: was.outputFile } : n
        // THE CURRENT ATTEMPT'S ARE NEVER DROPPED: 20 later notices
        // for other calls evicted the one the verdict needed. Its calls (the
        // newest launch and the sends to it since, linkedCalls) and the
        // no-call slot are kept until a newer launch supersedes them; the
        // rest are bounded, oldest first.
        const launch = facts.launches[n.key]
        const current = new Set(['', ...linkedCalls(facts, n.key, launch?.name ?? null)])
        const rest = Object.keys(calls).filter((k) => !current.has(k))
        for (const k of rest.slice(0, Math.max(0, rest.length - NOTICE_CALLS_MAX))) delete calls[k]
        changed = true
      }
    }
  }
  for (const n of rec.notices) if ((n.status === 'killed' || n.status === 'stopped') && !n.orphan && noteStop(facts, n.key, n.at)) changed = true
  for (const n of rec.notices) {
    const was = facts.notices[n.key]
    if (was && was.event === n.event) {
      // The same event again: its producer time is the earlier one, its first form the queue,
      // and its delivery the first one read (sameEvent).
      const merged = sameEvent(was, n)
      if (merged !== was) {
        facts.notices[n.key] = merged
        changed = true
      }
      continue
    }
    if (n.via === 'receipt') continue
    if (!was || newer(n.at, was.at) || (n.at === was.at && n.at !== null)) {
      facts.notices[n.key] = was && !n.outputFile && was.outputFile ? { ...n, outputFile: was.outputFile } : n
      changed = true
    }
  }
  for (const a of rec.asked ?? []) {
    const asked = (facts.asked ??= {})
    asked[a.toolUseId] = a.description
    for (const k of Object.keys(asked).slice(0, -ASKED_CALLS_MAX)) delete asked[k]
  }
  if (rec.launch?.toolUseId) {
    const said = facts.asked?.[rec.launch.toolUseId]
    if (said !== undefined) {
      rec = { ...rec, launch: { ...rec.launch, asked: said } }
      delete facts.asked![rec.launch!.toolUseId!]
    }
  }
  if (rec.stop) {
    const stop = rec.stop
    const mine = stoppedMate(facts, stop)
    if (stop.call) delete facts.asked?.[stop.call]
    if (mine) {
      if (noteStop(facts, mine.key, stop.at)) changed = true
      const slots = (facts.teamByLaunch ??= {})
      const slot = slots[mine.key] ?? { idle: null, shutdown: null }
      if (slot.shutdown?.event !== stop.event) {
        slots[mine.key] = { ...slot, shutdown: { name: mine.name ?? '', kind: 'shutdown', at: stop.at, event: stop.event } }
        changed = true
      }
    }
  }
  // THE NEWEST LAUNCH of a helper id: a relaunch's notice is told from the old one's by it (noticeBelongs).
  const had = rec.launch ? facts.launches[rec.launch.key] : undefined
  if (rec.launch && (!had || (had.toolUseId !== rec.launch.toolUseId && newer(rec.launch.at, had.at)))) {
    facts.launches[rec.launch.key] = rec.launch
    changed = true
  }
  // EVERY LAUNCH UNDER ITS NAME, the old ones too: a later one ends the earlier one's binding.
  if (rec.launch?.name && facts.nameLaunches) {
    const list = facts.nameLaunches[rec.launch.name] ?? []
    const l = rec.launch
    if (!list.some((x) => x.key === l.key && x.at === l.at)) {
      facts.nameLaunches[l.name!] = boundNameLaunches(facts, [...list, { key: l.key, at: l.at }])
      changed = true
    }
  }
  for (const s of rec.sends ?? []) {
    const target = sendTarget(s.to)
    const sends = (facts.sends ??= {})
    const list = sends[target] ?? []
    if (list.includes(s.toolUseId)) continue
    if (facts.sendLog) {
      // The ids kept are the timed log's (boundSendLog): a current attempt's are never dropped.
      const log = boundSendLog(facts, target, [...(facts.sendLog[target] ?? []), { id: s.toolUseId, at: s.at }])
      facts.sendLog[target] = log
      sends[target] = log.map((x) => x.id)
    } else {
      sends[target] = [...list, s.toolUseId].slice(-SENDS_PER_HELPER_MAX)
    }
    changed = true
  }
  const fold = (slots: Record<string, { idle: TeamEvent | null; shutdown: TeamEvent | null }>, k: string, t: TeamEvent): boolean => {
    const slot = slots[k] ?? { idle: null, shutdown: null }
    const was = slot[t.kind]
    if (!was || (was.event !== t.event && (newer(t.at, was.at) || t.at === was.at))) {
      slots[k] = { ...slot, [t.kind]: t }
      return true
    }
    return false
  }
  for (const t of rec.team) {
    if (fold(facts.team, t.name, t)) changed = true
    const owner = facts.teamByLaunch ? launchOfName(facts, t.name, t.at) : null
    if (owner && fold(facts.teamByLaunch!, owner, t)) changed = true
    if (owner && t.kind === 'shutdown' && noteStop(facts, owner, t.at)) changed = true
  }
  return changed
}

function isNotice(x: unknown): x is HelperNotice {
  if (!x || typeof x !== 'object') return false
  const n = x as Record<string, unknown>
  return typeof n['key'] === 'string' && typeof n['status'] === 'string' && NOTICE_STATUSES.has(n['status'] as string)
    && typeof n['event'] === 'string' && (n['at'] === null || typeof n['at'] === 'number')
    && (n['toolUseId'] === null || typeof n['toolUseId'] === 'string')
    && (n['interim'] === undefined || typeof n['interim'] === 'boolean')
    && (n['orphan'] === undefined || typeof n['orphan'] === 'boolean')
    && (n['deliveredAt'] === undefined || n['deliveredAt'] === null || typeof n['deliveredAt'] === 'number')
}

function isLaunch(x: unknown): x is HelperLaunch {
  if (!x || typeof x !== 'object') return false
  const l = x as Record<string, unknown>
  return typeof l['key'] === 'string' && typeof l['agentId'] === 'string' && typeof l['teammate'] === 'boolean'
}

function isTeamEvent(x: unknown): x is TeamEvent | null {
  if (x === null) return true
  if (!x || typeof x !== 'object') return false
  const t = x as Record<string, unknown>
  return typeof t['name'] === 'string' && (t['kind'] === 'idle' || t['kind'] === 'shutdown') && typeof t['event'] === 'string'
}

/** Is this, read back from a checkpoint, a ParentFacts? Anything else reads as none. */
export function isParentFacts(x: unknown): x is ParentFacts {
  if (!x || typeof x !== 'object') return false
  const f = x as Record<string, unknown>
  const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
  if (!obj(f['notices']) || !obj(f['launches']) || !obj(f['team'])) return false
  if (f['sends'] !== undefined && (!obj(f['sends']) || !Object.values(f['sends']).every((l) => Array.isArray(l) && l.every((x) => typeof x === 'string')))) return false
  const timed = (x: unknown) => !!x && typeof x === 'object' && (((x as Record<string, unknown>)['at'] ?? null) === null || typeof (x as Record<string, unknown>)['at'] === 'number')
  if (f['sendLog'] !== undefined && (!obj(f['sendLog']) || !Object.values(f['sendLog']).every((l) => Array.isArray(l) && l.every((x) => timed(x) && typeof (x as Record<string, unknown>)['id'] === 'string')))) return false
  if (f['nameLaunches'] !== undefined && (!obj(f['nameLaunches']) || !Object.values(f['nameLaunches']).every((l) => Array.isArray(l) && l.every((x) => timed(x) && typeof (x as Record<string, unknown>)['key'] === 'string')))) return false
  if (f['asked'] !== undefined && (!obj(f['asked']) || !Object.values(f['asked']).every((x) => typeof x === 'string'))) return false
  if (f['stops'] !== undefined && (!obj(f['stops']) || !Object.values(f['stops']).every((l) => Array.isArray(l) && l.every((x) => typeof x === 'number')))) return false
  if (f['noticesByCall'] !== undefined && (!obj(f['noticesByCall']) || !Object.values(f['noticesByCall']).every((c) => obj(c) && Object.values(c).every(isNotice)))) return false
  if (f['teamByLaunch'] !== undefined && (!obj(f['teamByLaunch']) || !Object.values(f['teamByLaunch']).every((s) => obj(s) && isTeamEvent(s['idle'] ?? null) && isTeamEvent(s['shutdown'] ?? null)))) return false
  return Object.values(f['notices']).every(isNotice)
    && Object.values(f['launches']).every(isLaunch)
    && Object.values(f['team']).every((s) => obj(s) && isTeamEvent(s['idle'] ?? null) && isTeamEvent(s['shutdown'] ?? null))
}

/**
 * Stop reasons that mean the agent has come to rest, as opposed to `tool_use`,
 * which means it is mid-turn and still working.
 */
const TERMINAL_STOP_REASONS = new Set(['end_turn', 'stop_sequence', 'max_tokens'])

export function isTerminalStopReason(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && TERMINAL_STOP_REASONS.has(reason)
}

export interface MercSignals {
  /** meta.json exists - the merc has been loaded. */
  hasMeta: boolean
  /** The agent jsonl has produced at least one entry. */
  hasOutput: boolean
  /**
   * A task-notification for this agent appeared in the parent transcript, and
   * the agent has not been resumed since (see `belongsToAttempt` - the caller
   * applies it). The watcher now reads helpers through helperVerdict.
   *
   * Authoritative, but ONLY plain Agent-tool spawns and forks ever emit one.
   * Verified across 95 real agents: 43/51 spawns+forks announced, 0/44 teammates.
   */
  announcedDone: boolean
  /**
   * The agent's own newest assistant entry came to rest (`end_turn` rather than
   * `tool_use`). This is the completion signal for in-process TEAMMATES, which
   * never announce themselves in the parent transcript.
   */
  atRest: boolean
  /** The user has opened the report. It dims the row; it no longer ends it. */
  reportSeen: boolean
  /** meta.json says `"finished": true`. See MercMeta.finished. */
  metaFinished?: boolean
  /** The newest entry is a handback call. See AgentActivity.handedBack. */
  handedBack?: boolean
  /**
   * It was cut off mid-turn: the process running it went away. See helperVerdict.
   * Every finished signal above outranks it.
   */
  stopped?: { at: number; by: 'harNES' | 'session' } | null
}

/**
 * The four lifecycle states.
 *
 * Completion has two independent sources because the two species of subagent
 * finish differently (see `announcedDone` / `atRest`). Either one counts; relying
 * on the notification alone stranded every teammate in `working` forever.
 *
 * Note completion outranks `hasOutput`: a finished agent still has a transcript,
 * so "is it still writing" can never be the completion signal.
 */
export function mercStateFrom(sig: MercSignals): MercState {
  // `left` now means GONE: its record no longer exists. Reading a report used
  // to send a merc here, which read as the merc walking out because you
  // clicked on it.
  if (!sig.hasMeta) return 'left'
  const finished = sig.metaFinished === true || sig.handedBack === true || sig.announcedDone || sig.atRest
  if (finished) return 'paid'
  // Cut off: neither at work (nothing runs it) nor DONE (it never finished).
  if (sig.stopped) return 'left'
  if (sig.hasOutput) return 'working'
  return 'joined'
}

export interface AgentActivity {
  /** Name of the tool the agent is running right now, if any. */
  currentTool: string | null
  /** Cumulative tokens for the agent, for the `48K` on the row. */
  tokens: number
  /** `stop_reason` of the newest assistant entry. */
  stopReason: string | null
  /** True when that newest entry is terminal - the merc has come to rest. */
  atRest: boolean
  /**
   * The newest entry in the file is an assistant text block with no stop_reason
   * and no tool call. Ambiguous on its own: the model is either about to emit a
   * tool_use (seconds) or the turn ended and the `end_turn` never landed in the
   * file. Nothing in the record can tell them apart, and silence is not
   * evidence: only a notice, a teammate's idle message or the end of its
   * process settles it (helperVerdict).
   */
  trailingText: boolean
  /**
   * The newest entry hands the merc's answer back to whoever hired it - a call
   * to `SubagentHandback`. About half the mercs on a real board end
   * this way, as a TOOL CALL. A successful handback ends the attempt.
   */
  handedBack: boolean
  /**
   * The model that ANSWERED its newest turn (`message.model`), and the effort
   * that turn ran at (the entry's top-level `effort`). The meta only says what
   * was ASKED for - `opus`, or `inherit` - which is not what the owner wants
   * to know when the question is "is everything running on Opus?".
   */
  model?: string | null
  effort?: string | null
  /**
   * A new assignment - a wake (see isWake): the first prompt, a coordinator's
   * or lead's message, a peer's message, a background event that wakes it -
   * is newer than the agent's newest assistant entry. It has been handed more
   * to do and has not answered yet, so whatever that older entry said about
   * being finished (an `end_turn`, a handback) belongs to the previous run.
   */
  prompted?: boolean
  /**
   * When the agent last did anything of its own, as epoch ms: its newest
   * assistant entry or wake. Tool results and attachments do not count - a
   * handback's result is written after the parent's notice. When the slice
   * holds neither (one long tool result can fill a tail), the newest entry of
   * any kind.
   */
  lastWorkAt?: number | null
  /**
   * The newest entry is the model's thinking and nothing else: no text, no
   * tool call, no stop reason. Mid-answer, always - a turn never ends on a
   * thought.
   */
  trailingThinking?: boolean
  /** The newest wake: its entry uuid and time. */
  wakeId?: string | null
  /**
   * A LATER ATTEMPT'S NAME: absent when the record is on its first attempt
   * (named by its launch row, firstWakeId); the uuid of the newest delivery
   * after it; null when that delivery carries no uuid (the attempt is then not
   * known, never guessed).
   */
  laterWakeId?: string | null
  /** The first delivery's uuid (a fork's launch row): the first attempt's name. */
  firstWakeId?: string | null
  /** When that first delivery was written: a fork's launch row, never a copied row's older time. */
  firstWakeAt?: number | null
  wakeAt?: number | null
  /** How many wakes the read covered, and whether it covered the record from its first line. */
  wakes?: number
  fromStart?: boolean
  /** The newest assistant entry's time. */
  lastAssistantAt?: number | null
  /** The newest assistant entry is an API error Claude Code wrote itself (a usage limit, an overload). */
  apiError?: boolean
}

/** The tool a merc calls to hand its answer back. */
export const HANDBACK_TOOL = 'SubagentHandback'

/**
 * WHAT A MERC SAID WHEN IT FINISHED - the report.
 *
 * The message it handed back, when it handed one back; otherwise the last
 * text it wrote. Newest wins. Null when the entries hold neither (the caller
 * reads the record's tail, so a merc whose last words are further back than
 * that is reported as having none, which the card says plainly).
 */
export function finalMessage(entries: unknown[]): string | null {
  if (!Array.isArray(entries)) return null
  let handback: string | null = null
  let text: string | null = null
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue
    const entry = e as Record<string, unknown>
    if (entry['type'] !== 'assistant') continue
    const msg = entry['message']
    if (!msg || typeof msg !== 'object') continue
    const content = (msg as Record<string, unknown>)['content']
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      if (b['type'] === 'tool_use' && b['name'] === HANDBACK_TOOL) {
        const input = b['input']
        const m = input && typeof input === 'object' ? (input as Record<string, unknown>)['message'] : null
        if (typeof m === 'string' && m.trim()) handback = m.trim()
      } else if (b['type'] === 'text' && typeof b['text'] === 'string' && b['text'].trim()) {
        text = b['text'].trim()
      }
    }
  }
  return handback ?? text
}

/**
 * IS THIS USER ENTRY A WAKE: something that sets the helper to work?
 *
 * The first prompt and a teammate's `<teammate-message>` are plain rows. A
 * resume lands as a coordinator's message, a peer's as a peer message, and a
 * background event that wakes it as a task notification: each carries an
 * `origin`. Not wakes: an image's companion row, and the harness's own
 * reminders (`isMeta` with no origin, or a `<system-reminder>`), which ride
 * inside a turn already running. Read off real child rows.
 */
export function isWake(entry: Record<string, unknown>): boolean {
  if (entry['type'] !== 'user') return false
  // A FORKED HELPER'S LAUNCH: its record opens with a
  // `fork-context-ref`, then the fork call, then ONE row holding the call's
  // result and the launch prompt (`<fork-boilerplate>`), as every fork seen so far does.
  if (isForkLaunch(entry)) return true
  const text = plainText(entry['message'])
  if (text === null) return false
  if (entry['turnCompanion'] === true) return false
  const t = text.trimStart()
  if (t.startsWith('[Image')) return false
  // NOT A DELIVERY: Claude Code's own interrupt marker ("[Request
  // interrupted by user]", "... for tool use]") and a compaction summary are
  // written into a turn; nobody handed the helper anything. Counted as wakes,
  // they started an attempt.
  if (t.startsWith('[Request interrupted by user')) return false
  if (entry['isCompactSummary'] === true) return false
  const origin = entry['origin']
  if (origin && typeof origin === 'object' && typeof (origin as Record<string, unknown>)['kind'] === 'string') return true
  if (entry['isMeta'] === true) return false
  return !t.startsWith('<system-reminder>')
}

/** A forked helper's launch row: the fork call's result and a text part that opens with `<fork-boilerplate>`. */
function isForkLaunch(entry: Record<string, unknown>): boolean {
  const msg = entry['message']
  const content = msg && typeof msg === 'object' ? (msg as Record<string, unknown>)['content'] : null
  if (!Array.isArray(content)) return false
  return content.some((b) => !!b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'text'
    && typeof (b as Record<string, unknown>)['text'] === 'string' && ((b as Record<string, unknown>)['text'] as string).trimStart().startsWith('<fork-boilerplate>'))
}

/**
 * WHAT A HELPER'S OWN RECORD HAS SAID, reduced as it is read. Plain data, so
 * it is kept in a checkpoint beside the read's position: what the record said
 * before an oversized line (one image result is over a megabyte) is never lost
 * to a tail that the line fills, and a restart picks up where it was.
 */
export interface AgentFacts {
  v: 4
  /**
   * TOKENS, ONCE PER ASSISTANT MESSAGE: input_tokens plus
   * output_tokens of each message id's last row. Claude Code writes one row
   * per content block and repeats the message's usage on each (100 rows for
   * 52 messages on one real record: 109,846 summed per row, 54,729 per
   * message); a streamed message's earlier rows carry a partial output count,
   * its last row the final one (103 of 8,783 repeated messages sampled).
   */
  tokens: number
  /**
   * The newest message id and what was counted for it: its rows are
   * consecutive (0 exceptions in 25,015 sampled rows), so a row of the same
   * message read after a checkpoint replaces that count instead of adding to it.
   */
  lastMsg: { id: string; tokens: number } | null
  model: string | null
  effort: string | null
  /** The newest assistant entry; `toolId` is its tool call's id, so the call's result can be joined to it. */
  last: { at: number | null; stop: string | null; tool: string | null; toolId: string | null; thought: boolean; spoke: boolean; apiError: boolean } | null
  /**
   * THE RESULT OF A HANDBACK CALL, joined to the call by its tool-use id: the
   * call alone is not a handback, its `success: true` on a later line is. Null until the newest
   * entry's
   * handback has a result; reset by the next assistant entry.
   */
  handback: { ok: boolean; at: number | null } | null
  /** Anything at all was written after it (a tool result, a wake): a trailing text is not trailing. */
  afterLast: boolean
  /** The newest wake, and whether it came after the newest assistant entry. */
  wake: { at: number | null; uuid: string | null } | null
  /**
   * THE ATTEMPT'S IDENTITY, A FUNCTION OF THE WHOLE RECORD: the
   * record's first delivery (its launch prompt), and the newest delivery
   * after it (a fork's launch row resets both: rows before it are copied
   * context). Every attempt is named by its starting row's uuid.
   * Folded from line 1
   * always: a read that starts at the tail scans the part before it for
   * deliveries first (main/watcher recoverChild).
   */
  firstWake: { at: number | null; uuid: string | null } | null
  laterWake: { at: number | null; uuid: string | null } | null
  prompted: boolean
  wakes: number
  lastEntryAt: number | null
  /** The read began at the record's first line. */
  fromStart: boolean
  /**
   * HELPERS THIS HELPER RAN IN THE FOREGROUND, and how each came back,
   * the newest per helper. Only this record holds the result: read
   * from the parent alone, finished ones stood as "outcome not on
   * record" though the helper that sent them had their answers.
   */
  returned?: Record<string, HelperNotice>
}

/** At most this many foreground results are kept per helper, the newest. */
const RETURNED_MAX = 200
/** One foreground result onto the facts. A new map each time: facts are shared with what was saved. */
export function noteReturned(f: AgentFacts, n: HelperNotice): void {
  const was = f.returned?.[n.key]
  if (was && !(n.at !== null && (was.at === null || n.at >= was.at))) return
  const { [n.key]: _old, ...rest } = f.returned ?? {}
  void _old
  const next = { ...rest, [n.key]: n }
  for (const k of Object.keys(next).slice(0, Math.max(0, Object.keys(next).length - RETURNED_MAX))) delete next[k]
  f.returned = next
}

export function emptyAgentFacts(fromStart: boolean): AgentFacts {
  return { v: 4, tokens: 0, lastMsg: null, model: null, effort: null, last: null, handback: null, afterLast: false, wake: null, firstWake: null, laterWake: null, prompted: false, wakes: 0, lastEntryAt: null, fromStart }
}

/** Is this, read back from a checkpoint, an AgentFacts? */
export function isAgentFacts(x: unknown): x is AgentFacts {
  if (!x || typeof x !== 'object') return false
  const f = x as Record<string, unknown>
  return f['v'] === 4 && typeof f['tokens'] === 'number' && (f['lastMsg'] === null || typeof f['lastMsg'] === 'object') && (f['handback'] === null || typeof f['handback'] === 'object') && typeof f['prompted'] === 'boolean' && typeof f['wakes'] === 'number'
    && typeof f['fromStart'] === 'boolean' && typeof f['afterLast'] === 'boolean'
    && (f['last'] === null || typeof f['last'] === 'object') && (f['wake'] === null || typeof f['wake'] === 'object')
    && (f['firstWake'] === null || typeof f['firstWake'] === 'object') && (f['laterWake'] === null || typeof f['laterWake'] === 'object')
}

/** One delivery, onto the facts: the newest wake, its count, and the attempt it starts (see AgentFacts.firstWake). */
function noteWake(f: AgentFacts, entry: Record<string, unknown>, at: number | null): void {
  const w = { at, uuid: typeof entry['uuid'] === 'string' ? (entry['uuid'] as string) : null }
  // A FORK'S LAUNCH ROW STARTS ITS RECORD'S OWN WORK: everything
  // before it is the parent's transcript copied in (some forks copy it inline, with no
  // fork-context-ref), so no row before it was delivered to this helper.
  if (isForkLaunch(entry)) {
    f.wakes = 1
    f.wake = w
    f.firstWake = w
    f.laterWake = null
    return
  }
  f.wakes += 1
  f.wake = w
  if (f.firstWake === null) f.firstWake = w
  else f.laterWake = w
}

/**
 * THE DELIVERIES ALONE, folded from a record's first line up to where a tail
 * read begins: what the attempt's identity needs from the part
 * not read in full. Nothing else is touched: whether it was prompted, its
 * last answer and its tokens are the tail's to say.
 */
export function foldDeliveries(prev: AgentFacts, entries: unknown[]): AgentFacts {
  const f: AgentFacts = { ...prev }
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue
    const entry = e as Record<string, unknown>
    if (isWake(entry)) noteWake(f, entry, timeOf(entry['timestamp']))
  }
  return f
}

/** Fold entries, oldest first, onto what was known. Never throws; returns new facts. */
export function foldAgentEntries(prev: AgentFacts | null, entries: unknown[]): AgentFacts {
  const f: AgentFacts = prev ? { ...prev } : emptyAgentFacts(true)
  if (!Array.isArray(entries)) return f
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue
    const entry = e as Record<string, unknown>
    // A FORK'S OWN ROWS START AT ITS LAUNCH ROW: everything before
    // its last `<fork-boilerplate>` row is the parent's transcript copied in,
    // none of the fork's work. Whatever those rows set (tokens, the newest
    // answer and its stop, the model, the newest entry's time, the
    // deliveries) is dropped, and the fold starts again from this row.
    if (entry['type'] === 'user' && isForkLaunch(entry)) Object.assign(f, emptyAgentFacts(f.fromStart))
    // Anything newer than the assistant's last text - a tool result, a new
    // assignment - means it is not stranded, it has been handed more to do.
    if (f.last) f.afterLast = true
    const at = timeOf(entry['timestamp'])
    if (at !== null) f.lastEntryAt = f.lastEntryAt === null ? at : Math.max(f.lastEntryAt, at)
    if (entry['type'] === 'user') {
      const back = foregroundResult(entry)
      if (back) noteReturned(f, back)
      const joined = f.last?.tool === HANDBACK_TOOL && f.last.toolId ? handbackResult(entry, f.last.toolId) : null
      if (joined !== null) f.handback = { ok: joined, at }
      if (isWake(entry)) {
        f.prompted = true
        noteWake(f, entry, at)
      }
      continue
    }
    if (entry['type'] !== 'assistant') continue
    const message = entry['message']
    if (!message || typeof message !== 'object') continue
    const msg = message as Record<string, unknown>
    f.prompted = false
    f.afterLast = false
    f.handback = null

    // A synthetic turn (an error Claude Code wrote itself) names no real
    // model, so it must not overwrite the one that last answered.
    const said = msg['model']
    if (typeof said === 'string' && said && said !== '<synthetic>') f.model = said
    if (typeof entry['effort'] === 'string' && entry['effort']) f.effort = entry['effort'] as string

    const usage = msg['usage']
    if (usage && typeof usage === 'object') {
      const u = usage as Record<string, unknown>
      const n = (typeof u['output_tokens'] === 'number' ? (u['output_tokens'] as number) : 0) + (typeof u['input_tokens'] === 'number' ? (u['input_tokens'] as number) : 0)
      const id = typeof msg['id'] === 'string' && msg['id'] ? (msg['id'] as string) : null
      // ONCE PER MESSAGE: a later row of the same message replaces its count (the last row's usage is the final one).
      if (id !== null && f.lastMsg?.id === id) f.tokens += n - f.lastMsg.tokens
      else f.tokens += n
      f.lastMsg = id !== null ? { id, tokens: n } : null
    }

    let tool: string | null = null
    let toolId: string | null = null
    let thought = false
    let spoke = false
    const content = msg['content']
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!block || typeof block !== 'object') continue
        const type = (block as Record<string, unknown>)['type']
        if (type === 'tool_use') {
          const name = (block as Record<string, unknown>)['name']
          const id = (block as Record<string, unknown>)['id']
          if (typeof name === 'string') {
            tool = name
            toolId = typeof id === 'string' ? id : null
          }
        } else if (type === 'thinking' || type === 'redacted_thinking') thought = true
        else spoke = true
      }
    }
    f.last = {
      at,
      stop: typeof msg['stop_reason'] === 'string' ? (msg['stop_reason'] as string) : null,
      tool,
      toolId,
      thought,
      spoke,
      apiError: entry['isApiErrorMessage'] === true,
    }
  }
  return f
}

/**
 * DID THIS USER ENTRY CARRY THE RESULT OF CALL `toolId`, and did it succeed?
 * Null when it carries no result for that call. A result marked `is_error`, or
 * whose `toolUseResult.success` is false, is a failed handback: not an end.
 */
export function handbackResult(entry: Record<string, unknown>, toolId: string): boolean | null {
  const msg = entry['message']
  const content = msg && typeof msg === 'object' ? (msg as Record<string, unknown>)['content'] : null
  if (!Array.isArray(content)) return null
  const block = content.find((b) => b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'tool_result'
    && (b as Record<string, unknown>)['tool_use_id'] === toolId) as Record<string, unknown> | undefined
  if (!block) return null
  if (block['is_error'] === true) return false
  const r = entry['toolUseResult']
  if (r && typeof r === 'object' && !Array.isArray(r) && (r as Record<string, unknown>)['success'] === false) return false
  if (typeof r === 'string' && /^error/i.test(r)) return false
  return true
}

/** The row's view of the facts. */
export function activityFromFacts(f: AgentFacts): AgentActivity {
  const last = f.last
  const prompted = f.prompted
  const stopReason = last?.stop ?? null
  const trailing = !!last && !f.afterLast && last.tool === null && last.stop === null
  const work = [last?.at ?? null, f.wake?.at ?? null].filter((x): x is number => x !== null)
  return {
    // A new assignment since the newest assistant entry: the tool that entry
    // called, and its end_turn or handback, are the previous run's.
    currentTool: prompted ? null : (last?.tool ?? null),
    tokens: f.tokens,
    stopReason,
    // A merc with no assistant output at all has not come to rest - it has not started.
    atRest: !prompted && !!last && isTerminalStopReason(stopReason),
    trailingText: !prompted && trailing,
    // THE CALL'S SUCCESSFUL RESULT, never the call alone.
    handedBack: !prompted && last?.tool === HANDBACK_TOOL && f.handback?.ok === true,
    model: f.model,
    effort: f.effort,
    prompted,
    lastWorkAt: work.length ? Math.max(...work) : f.lastEntryAt,
    trailingThinking: !prompted && trailing && !!last?.thought && !last.spoke,
    wakeId: f.wake?.uuid ?? null,
    ...(f.laterWake ? { laterWakeId: f.laterWake.uuid } : {}),
    firstWakeId: f.firstWake?.uuid ?? null,
    firstWakeAt: f.firstWake?.at ?? null,
    wakeAt: f.wake?.at ?? null,
    wakes: f.wakes,
    fromStart: f.fromStart,
    lastAssistantAt: last?.at ?? null,
    apiError: !prompted && last?.apiError === true,
  }
}

/**
 * Read the live one-liner off an agent's own transcript.
 *
 * Only the newest assistant entry matters - the row shows what the merc is doing
 * NOW, not a history.
 */
export function activityFromAgentEntries(entries: unknown[]): AgentActivity {
  return activityFromFacts(foldAgentEntries(null, entries))
}

/**
 * Was it in the middle of something when its record stopped? A tool call
 * with no result, an assignment with no answer, or a thought with nothing
 * after it. A trailing text block is not counted: it can be a final report
 * whose `end_turn` never landed.
 */
export function midTurn(a: Pick<AgentActivity, 'currentTool' | 'prompted' | 'trailingThinking' | 'handedBack'>): boolean {
  if (a.handedBack) return false
  return Boolean(a.currentTool) || a.prompted === true || a.trailingThinking === true
}

/**
 * How long after a recorded quit began its kill can still land: the helper's
 * last write is often the `Exit code 137` of the tool the quit killed, written
 * as the process went. Not a silence clock: it only
 * widens a recorded teardown to cover writes the teardown itself caused.
 */
export const TEARDOWN_GRACE_MS = 15_000

/**
 * The recorded quit (core/quests Teardown) that covers a helper whose record
 * stopped at `lastWriteMs`: that harNES was running when it was last written,
 * and the write was no later than the quit (with its kill). Null: no recorded
 * quit covers it, and nothing may say harNES stopped it.
 */
export function coveringTeardown(
  teardowns: readonly Teardown[],
  lastWriteMs: number | null,
  /** What else the teardown must say: that it found this attempt at work (core/quests teardownCovers). */
  covers?: (t: Teardown) => boolean,
): Teardown | null {
  if (lastWriteMs === null || !Number.isFinite(lastWriteMs)) return null
  for (const t of teardowns) {
    if (t.appStartedAt <= lastWriteMs && lastWriteMs <= t.at + TEARDOWN_GRACE_MS && (!covers || covers(t))) return t
  }
  return null
}

/** What harNES can prove about one helper attempt. */
export type HelperVerdictState =
  | 'starting'
  | 'working'
  | 'waiting'
  | 'idle'
  | 'done'
  | 'failed'
  | 'killed'
  | 'stopped'
  | 'stopped-on-quit'
  | 'session-ended'
  | 'turn-limit'
  | 'ended-unknown'

export interface HelperVerdict {
  state: HelperVerdictState
  /** When it ended or came to rest, by its producer's clock; null when not known. */
  at: number | null
  /** This attempt's identity: `uuid:` of the delivery row that started it (never a launch call); null when not known. */
  attempt: string | null
  /** What proved it. */
  by: 'notice' | 'handback' | 'turn' | 'team' | 'meta' | 'process' | 'none'
  /** The notice that ended it, when one did. */
  notice: HelperNotice | null
  /**
   * NOT CONFIRMED: its own record says at work, but nothing proves
   * the process that runs it is still there (an unknown host). Drawn held,
   * with when it was last seen at work, and in no busy count.
   */
  unconfirmed?: true
  /**
   * NO END TIME ON RECORD: it ended, but no record says
   * when - the orphan notice ("didn't finish before the previous session
   * ended", written when the next session started), or its host found gone.
   * `at` is its last activity, which it ended after; no time is saved or
   * shown as its end.
   */
  noEnd?: true
  /**
   * A TEAMMATE THAT WAS RESTING WHEN ITS PROCESS WENT: when its
   * idle word reached its lead. Its last assignment was finished and said so.
   */
  restedAt?: number | null
}

export interface HelperEvidence {
  teammate: boolean
  /** The session it belongs to: a quit that stopped that session stopped it. */
  sessionId?: string | null
  /** It has answered at least once (its record, or an earlier read of it). */
  hasOutput: boolean
  /** Its own record, reduced; null when there is no record to read. */
  activity: AgentActivity | null
  /** The newest notice for it (ParentFacts). */
  notice: HelperNotice | null
  /**
   * EVERY NOTICE FOR IT, one per call (noticeCandidates): when
   * given, the verdict takes the newest of those that belong to the attempt
   * on screen (noticeBelongs), not the one slot `notice`.
   */
  notices?: readonly HelperNotice[]
  /** A teammate's newest idle and shutdown messages. */
  idle?: TeamEvent | null
  shutdown?: TeamEvent | null
  /** meta.json `"finished": true`, and when the meta was written. */
  metaFinished: boolean
  metaWrittenMs: number | null
  /** Its record's last write. */
  lastWriteMs: number | null
  /** When the pane's agent process started: null when not known, +Infinity when none runs. */
  agentSince: number | null
  /** The launch, for the attempt of a helper whose own record holds no wake yet. */
  launchToolUseId?: string | null
  /** The launching call as the helper's meta.json names it (`toolUseId`): the first attempt's name when the parent's call is not read (a helper launched by a helper). */
  metaToolUseId?: string | null
  /** When the newest launch came back (the producer's time), to tell an older notice from this launch's. */
  launchAt?: number | null
  /**
   * The calls a notice may name and still be this helper's (linkedCalls): the
   * launch and the SendMessage calls addressed to it. A notice naming any other
   * call is another attempt's, whenever it was written. Absent: the launch only.
   */
  linkedToolUseIds?: readonly string[]
  /**
   * Its record key (core/quests questKey). STOPPED ON QUIT needs a recorded
   * teardown that lists this key and attempt as at work; without a key, no
   * teardown covers it.
   */
  recordKey?: string | null
}

/**
 * DOES THIS NOTICE BELONG TO THE ATTEMPT ON SCREEN NOW? Its time against the
 * helper's own record (belongsToAttempt), and against the newest launch: a
 * notice naming another call that is older than this launch is the previous
 * launch's, and can never close this one. With no record of its own to read,
 * a notice belongs only when it names this launch's call or came after it.
 */
export function noticeBelongs(
  n: Pick<HelperNotice, 'at' | 'toolUseId'>,
  a: AgentActivity | null,
  launch: { toolUseId: string | null; at: number | null } | null,
  linked: readonly string[] = [],
): boolean {
  if (launch) {
    const same = n.toolUseId !== null && launch.toolUseId !== null && n.toolUseId === launch.toolUseId
    // LINKED TO THIS HELPER OR NOT AT ALL: a notice naming a call that is
    // neither its launch nor a SendMessage to it is about another attempt,
    // however late it was written (a later notice bearing
    // another id must not close the launch).
    const other = n.toolUseId !== null && launch.toolUseId !== null && n.toolUseId !== launch.toolUseId && !linked.includes(n.toolUseId)
    if (other) return false
    if (!a) return same || (n.at !== null && launch.at !== null && n.at >= launch.at) || (launch.toolUseId === null && launch.at === null)
  }
  return belongsToAttempt(n.at, a)
}

/**
 * DOES EVIDENCE TIMED `at` BELONG TO THE ATTEMPT THE RECORD IS ON NOW?
 *
 * By the producer's clock, with no grace: the record and the notice are written
 * by one process, so a wake even a millisecond after the notice is a new
 * attempt (K1 swallowed one inside two seconds). It must be no older than the
 * newest wake AND the newest answer: a notice is written after the answer it
 * reports. A record with no time on its newest wake cannot be placed: unless it
 * is the record's only attempt, read from its first line, nothing ends it.
 */
export function belongsToAttempt(at: number | null, a: AgentActivity | null): boolean {
  if (!a) return true
  const wakes = a.wakes ?? 0
  const only = wakes <= 1 && a.fromStart === true
  if (at === null) return only || wakes === 0 && a.lastAssistantAt == null
  if (a.lastAssistantAt != null && at < a.lastAssistantAt) return false
  if (wakes === 0) return true
  if (a.wakeAt == null) return only
  return at >= a.wakeAt
}

/** How long after a stop the stopped run's last line may still be written: 35 s at most on real records. */
const TAIL_MS = 60_000

/**
 * A TEAMMATE STOPPED IN THE MIDDLE OF A REPLY: Claude Code writes the
 * reply's last line after the stop (0.9 to 35 s on real records), and by
 * belongsToAttempt alone the stop was an earlier run's: AT WORK until its agent was
 * started again. A new run begins with a delivery, never with just a later line: all
 * 15 real teammates that went on after a stop began with one, and none of the 3 that
 * only finished their line had any. So with its newest delivery known and older than
 * the stop, the stop is this run's.
 *
 * ONLY FOR A LAST LINE, never for one that works on: within TAIL_MS of the stop. A
 * delivery is sometimes written with a time minutes too old (6 of 4,119), and then
 * the run it started must not read STOPPED. Whom it meant: stoppedMate.
 */
function stopStands(t: TeamEvent, a: AgentActivity | null): boolean {
  if (belongsToAttempt(t.at, a)) return true
  return t.event.startsWith('taskstop:') && t.at !== null && typeof a?.wakeAt === 'number' && t.at >= a.wakeAt && (a.lastAssistantAt ?? 0) - t.at <= TAIL_MS
}

const ENDS: Record<NoticeStatus, HelperVerdictState> = { completed: 'done', failed: 'failed', killed: 'killed', stopped: 'stopped' }

/**
 * WHAT HARNES CAN PROVE ABOUT A HELPER, and nothing more.
 *
 * An end needs a record that says so, read literally:
 *  - a notice for this attempt: DONE, FAILED, KILLED or STOPPED, as it says;
 *  - a successful handback: DONE;
 *  - a teammate's `end_turn`, or its idle message: IDLE, never DONE (it is
 *    waiting for its next job); its agreeing to shut down: STOPPED;
 *  - `max_tokens`: TURN LIMIT;
 *  - Claude Code's `finished` flag, or an `end_turn`, with no word of success:
 *    ENDED, outcome unknown.
 * A new wake reopens at once. With none of those, a record that stops mid-turn
 * under a process that is gone was stopped: by harNES quitting only when a
 * recorded quit covers it, otherwise its session ended. Anything else is AT
 * WORK, however long it has been quiet: silence is not an end (P24 m5d sat in
 * a Bash call from 08:03 to 15:06 while the machine slept, then worked on).
 */
export function helperVerdict(e: HelperEvidence, teardowns: readonly Teardown[] = []): HelperVerdict {
  const a = e.activity
  // THE ATTEMPT: a later delivery names it by its uuid (none: not
  // known); otherwise it is the first, named by the call that launched it.
  const later = a?.laterWakeId !== undefined
  const attempt = later && a?.laterWakeId ? `uuid:${a.laterWakeId}` : null
  // THE NAME IS THE HELPER'S OWN RECORD'S ALONE: the uuid of the
  // delivery row that started the attempt, the first attempt included (its
  // launch row: the first delivery, or a fork's `<fork-boilerplate>` row).
  // Never the parent's launch call (read later than the record on a paged
  // first read, where a helper changed name mid-read), never the meta
  // (rewritten after the record exists), never a notice. No
  // delivery read yet: no name, so no CLEAR or RESULT.
  const name = later ? attempt : a?.firstWakeId ? `uuid:${a.firstWakeId}` : null
  // ITS ROUND 10 NAME (a quit recorded then): the first attempt by its launch call.
  const launchId = e.launchToolUseId ?? e.metaToolUseId ?? null
  const formerly = !later && launchId ? `tool:${launchId}` : null
  const verdict = (state: HelperVerdictState, at: number | null, by: HelperVerdict['by'], notice: HelperNotice | null = null): HelperVerdict =>
    ({ state, at, attempt: name, by, notice })
  const prompted = a?.prompted === true

  const launch = e.launchToolUseId !== undefined || e.launchAt !== undefined
    ? { toolUseId: e.launchToolUseId ?? null, at: e.launchAt ?? null }
    : null
  // CHOSEN AFTER BINDING: of every notice for it, the newest that belongs to this attempt.
  let n: HelperNotice | null = null
  for (const c of e.notices ?? (e.notice ? [e.notice] : [])) {
    if (!noticeBelongs(c, a, launch, e.linkedToolUseIds ?? [])) continue
    if (!n || newer(c.at, n.at) || c.at === n.at) n = c
  }
  const since = typeof e.agentSince === 'number' && !Number.isNaN(e.agentSince) ? e.agentSince : null
  const last = e.lastWriteMs
  const gone = last !== null && since !== null && last < since
  // THE QUIT THAT STOPPED IT: one that lists this attempt as at work, or else the one that stopped its session (it
  // began too shortly before for harNES to have read it).
  const quitOf = (): Teardown | null =>
    coveringTeardown(teardowns, last, (t) => !!e.recordKey && (teardownCovers(t, e.recordKey, name) || (formerly !== null && teardownCovers(t, e.recordKey, formerly))))
    ?? teardowns.find((t) => stoppedWithSession(t, { sessionId: e.sessionId, startedAt: e.launchAt ?? last, seenAt: last }) !== null) ?? null

  // COMPLETED, BUT WAITING ON ITS OWN BACKGROUND WORK: not an end. At work
  // until a later notice for it, or a wake, settles it - WHILE THE PROCESS
  // THAT COULD WAKE IT EXISTS. Its background work runs in the
  // pane's agent process; once that process started after the helper's last
  // write (restarted, or none running), nothing can wake it, and the notice
  // is set aside: the helper is what its own record proves (a handback DONE,
  // a turn ended with no word of success ENDED, cut off mid-turn its session
  // ended). Helpers on a real board read AT WORK for days on it.
  // The meta's `"finished": true` does not separate the two: Claude Code
  // writes it at the very end of the turn that posts the interim notice.
  //
  // ONLY A PROVED HOST KEEPS IT AT WORK: a live process born before
  // the helper's last write. With the host's birth unknown (a terminal's
  // agent harNES did not start), nothing proves it can still wake: it is held,
  // not confirmed, never AT WORK and never busy. No process at all (+Infinity)
  // is a proved end, as is one born after its last write.
  if (n && n.interim && n.status === 'completed') {
    if (!gone && since !== Number.POSITIVE_INFINITY) {
      const proved = since !== null && last !== null && last >= since
      return proved ? verdict('waiting', n.at, 'notice', n) : { ...verdict('waiting', n.at, 'notice', n), unconfirmed: true }
    }
    n = null
  }
  if (n && n.orphan && n.status === 'stopped') {
    // AN EARLIER KILL OR FAILURE KEEPS ITS PROVEN TIME: the orphan notice only
    // says the helper did not outlive its session.
    let died: HelperNotice | null = null
    for (const c of e.notices ?? (e.notice ? [e.notice] : [])) {
      if (c === n || c.orphan || (c.status !== 'killed' && c.status !== 'failed') || !noticeBelongs(c, a, launch, e.linkedToolUseIds ?? [])) continue
      if (!died || newer(c.at, died.at)) died = c
    }
    if (died) return verdict(ENDS[died.status], died.at, 'notice', died)
    // Written when the next session started, its time is not the end: the
    // helper ended after its last write. A recorded quit covering it says harNES.
    const quit = quitOf()
    if (quit) return verdict('stopped-on-quit', quit.at, 'notice', n)
    return { ...verdict('session-ended', last, 'notice', n), noEnd: true }
  }
  if (n) return verdict(ENDS[n.status], n.at, 'notice', n)
  if (a && !prompted && a.handedBack) return verdict('done', a.lastAssistantAt ?? null, 'handback')

  // A TEAMMATE'S WORD IS ABOUT THIS LAUNCH only when written after it: an idle
  // or shutdown from an earlier teammate of the same name says nothing of a relaunch.
  const afterLaunch = (t: TeamEvent | null | undefined): t is TeamEvent =>
    !!t && (launch === null || launch.at === null || (t.at !== null && t.at >= launch.at))
  if (e.teammate) {
    const down = afterLaunch(e.shutdown) && stopStands(e.shutdown, a) ? e.shutdown : null
    if (down) return verdict('stopped', down.at, 'team')
    if (a && !prompted && a.stopReason === 'max_tokens') return verdict('turn-limit', a.lastAssistantAt ?? null, 'turn')
    const idle = afterLaunch(e.idle) && belongsToAttempt(e.idle.at, a) && !prompted ? e.idle : null
    // ONLY `end_turn` IS A TEAMMATE AT REST: a `stop_sequence` is not its idle.
    if ((a && a.atRest && a.stopReason === 'end_turn') || idle) {
      // Its team is gone with the process: it is not waiting for anything any
      // more. WHEN IT ENDED IS NOT ON RECORD: its last answer and its
      // idle word are its last activity, not its end.
      if (gone) return { ...verdict('ended-unknown', lastSeen(a?.lastAssistantAt ?? null, idle?.at ?? null), 'process'), noEnd: true, ...(idle ? { restedAt: idle.at } : {}) }
      return verdict('idle', idle?.at ?? a?.lastAssistantAt ?? null, idle ? 'team' : 'turn')
    }
  } else if (a && a.atRest) {
    return verdict(a.stopReason === 'max_tokens' ? 'turn-limit' : 'ended-unknown', a.lastAssistantAt ?? null, 'turn')
  }

  if (e.metaFinished) {
    const work = a?.lastWorkAt ?? null
    if (e.metaWrittenMs === null || work === null || e.metaWrittenMs >= work) return verdict('ended-unknown', e.metaWrittenMs, 'meta')
  }

  if (gone) {
    // A QUIT THAT NAMES IT stopped it, whatever its record broke off in.
    const quit = quitOf()
    if (quit) return verdict('stopped-on-quit', quit.at, 'process')
    // Its session ended some time after its last write: no end time on record.
    if (a && (midTurn(a) || prompted) || !a) return { ...verdict('session-ended', last, 'process'), noEnd: true }
    return { ...verdict('ended-unknown', last, 'process'), noEnd: true }
  }
  return verdict(e.hasOutput ? 'working' : 'starting', null, 'none')
}

/** HH:MM in the viewer's own time. */
function clockOf(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/**
 * What happened to a cut-off merc, in the shells' words. harNES only when a
 * recorded quit covers it, at that quit's time; otherwise its session ended,
 * some time after the record's last write, which is all the record says.
 */
export function stoppedText(s: NonNullable<Mercenary['stopped']>): string {
  return s.by === 'harNES' ? `stopped when harNES quit at ${clockOf(s.at)}` : `its session ended after ${clockOf(s.at)}`
}

/** What an ended or resting helper says under its word. */
export function outcomeText(o: NonNullable<Mercenary['outcome']>): string {
  const when = o.at !== null ? ` at ${clockOf(o.at)}` : ''
  switch (o.state) {
    case 'idle': return o.at !== null ? `idle since ${clockOf(o.at)}` : 'idle, waiting for work'
    case 'waiting': return 'waiting on its background work'
    case 'failed': return `failed${when}`
    case 'killed': return `killed${when}`
    case 'stopped': return `stopped${when}`
    case 'turn-limit': return `hit its turn limit${when}`
    case 'ended-unknown': return o.after != null ? `ended after ${clockOf(o.after)}, outcome not on record` : 'ended, outcome not on record'
  }
}

/**
 * The quit warning's words for the panes' own helpers. `running` counts those
 * at work, `panes` names where (P3, P7); `unread` names panes whose helpers
 * are not confirmed yet (not read in full, or a host not proved), so they are
 * not counted as none.
 */
export function helpersQuitWarning(running: number, panes: readonly string[], unread: readonly string[] = []): string | null {
  const out: string[] = []
  if (running > 0) {
    const where = panes.length ? ` (${panes.join(', ')})` : ''
    out.push(`${running} helper${running === 1 ? ' is' : 's are'} still working${where}. Quitting stops ${running === 1 ? 'it' : 'them'}.`)
  }
  // NOT CONFIRMED, not "not read": a pane lands here unread, or read with a host not proved.
  if (unread.length) out.push(`Helpers in ${unread.join(', ')} are not confirmed yet and may still be working.`)
  return out.length ? out.join(' ') : null
}

export interface BuildMercInput {
  file: AgentFile
  meta: MercMeta
  signals: MercSignals
  activity?: AgentActivity
  /** The record's last write, which is when a finished merc finished. */
  lastWriteMs?: number | null
}

/** Assemble one rail row. */
export function buildMerc(input: BuildMercInput): Mercenary {
  const state = mercStateFrom(input.signals)
  const stopped = state === 'left' && input.signals.hasMeta ? (input.signals.stopped ?? null) : null
  return {
    agentId: input.file.agentId,
    label: labelFor(input.meta, input.file),
    agentType: input.meta.agentType,
    // What answered, once anything has; until then, what it was asked to run on.
    model: input.activity?.model ?? input.meta.model,
    effort: input.activity?.effort ?? null,
    state,
    currentTool: state === 'working' ? (input.activity?.currentTool ?? null) : null,
    tokens: input.activity?.tokens ?? 0,
    // A cut-off merc has a record to read too: what it was doing when it stopped.
    hasReport: state === 'paid' || stopped !== null,
    read: input.signals.reportSeen,
    finishedAt: stopped ? stopped.at : state === 'paid' && Number.isFinite(input.lastWriteMs) ? (input.lastWriteMs as number) : null,
    parentKey: input.meta.parentAgentId ? agentKey(input.meta.parentAgentId) : null,
    ...(stopped ? { stopped } : {}),
  }
}

export interface HelperMercInput {
  agentId: string
  label: string
  meta: MercMeta
  verdict: HelperVerdict
  activity: AgentActivity | null
  /** The record's last write. */
  lastWriteMs: number | null
  /** Its result was opened, on this attempt. */
  read: boolean
  startedAt?: number | null
}

/** The later of two times, either possibly unknown. */
function lastSeen(a: number | null, b: number | null): number | null {
  if (a === null) return b
  if (b === null) return a
  return Math.max(a, b)
}

/**
 * DID THE PARENT GET THIS HELPER'S OUTCOME? Only a record says so:
 *  - a notice for this attempt read as DELIVERED (its user or system row), or
 *    the foreground Agent call's result: delivered, at that row's time;
 *  - a teammate's agreeing to shut down, which is a message its lead's own
 *    transcript holds: delivered, at its time;
 *  - a teammate resting when its process went, whose idle word its lead's
 *    transcript holds: delivered, at that word;
 *  - cut off by harNES quitting or its session ending: no parent left to tell;
 *  - anything else that ended (a notice read only as queued, a successful
 *    SubagentHandback, which proves the send and not that the parent read it,
 *    a turn or meta with no word of success): unconfirmed.
 * Undefined while it is at work.
 */
export function helperReceipt(v: HelperVerdict): Mercenary['receipt'] | undefined {
  switch (v.state) {
    case 'starting': case 'working': case 'waiting': case 'idle':
      return undefined
    // STOPPED BY A QUIT ON RECORD (the owner's rule): the quit warning named it, so nobody is owed word of it.
    case 'stopped-on-quit':
      return { state: 'delivered', at: v.at }
    // Its session ended some other way (a crash, a closed terminal): nobody left to tell, and nobody was warned.
    case 'session-ended':
      return { state: 'none', at: null }
  }
  if (v.by === 'notice' && v.notice?.deliveredAt != null) return { state: 'delivered', at: v.notice.deliveredAt }
  if (v.by === 'team' && v.state === 'stopped') return { state: 'delivered', at: v.at }
  // Resting when its process went, and its lead had its idle word: nothing was left to tell.
  if (v.restedAt != null) return { state: 'delivered', at: v.restedAt }
  // Its agent process is gone (ended once its host restarted): nobody to tell.
  if (v.by === 'process') return { state: 'none', at: null }
  return { state: 'unconfirmed', at: null }
}

/** One helper's row, from what harNES can prove about it (helperVerdict). */
export function helperMerc(i: HelperMercInput): Mercenary {
  const v = i.verdict
  const receipt = helperReceipt(v)
  const base = {
    agentId: i.agentId,
    label: i.label,
    agentType: i.meta.agentType,
    model: i.activity?.model ?? i.meta.model,
    effort: i.activity?.effort ?? null,
    tokens: i.activity?.tokens ?? 0,
    read: i.read,
    parentKey: i.meta.parentAgentId ? agentKey(i.meta.parentAgentId) : null,
    ...(i.startedAt != null ? { startedAt: i.startedAt } : {}),
    ...(receipt ? { receipt } : {}),
  }
  // AN END TIME ONLY WHERE A RECORD PROVES ONE: never the last write in its place.
  const ended = v.noEnd ? null : v.at
  // No end on record: what it ended after (its last activity), said as that.
  const outcomeOf = (state: NonNullable<Mercenary['outcome']>['state']) => (v.noEnd ? { state, at: null, after: v.at } : { state, at: v.at })
  switch (v.state) {
    case 'starting':
      return { ...base, state: 'joined', currentTool: null, hasReport: false, finishedAt: null }
    case 'working':
      return { ...base, state: 'working', currentTool: i.activity?.currentTool ?? null, hasReport: false, finishedAt: null }
    case 'idle':
      // Resting since then (not an end): the time it went idle, else its last write.
      return { ...base, state: 'working', currentTool: null, hasReport: true, finishedAt: v.at ?? i.lastWriteMs, outcome: { state: 'idle', at: v.at } }
    case 'waiting':
      // AT WORK and busy: its background work is still running. Its interim answer can be read.
      // Its host not proved: held, with when it was last seen at work, and not busy.
      return {
        ...base, state: 'working', currentTool: null, hasReport: true, finishedAt: null, outcome: { state: 'waiting', at: v.at },
        ...(v.unconfirmed ? { checkedAt: lastSeen(v.at, i.lastWriteMs), unconfirmed: true } : {}),
      }
    case 'done':
      return { ...base, state: 'paid', currentTool: null, hasReport: true, finishedAt: ended }
    case 'turn-limit':
    case 'ended-unknown':
      return { ...base, state: 'paid', currentTool: null, hasReport: true, finishedAt: ended, outcome: outcomeOf(v.state) }
    case 'failed':
    case 'killed':
    case 'stopped':
      return { ...base, state: 'left', currentTool: null, hasReport: true, finishedAt: ended, outcome: outcomeOf(v.state) }
    case 'stopped-on-quit':
      return { ...base, state: 'left', currentTool: null, hasReport: true, finishedAt: v.at, stopped: { at: v.at ?? 0, by: 'harNES' } }
    case 'session-ended':
      // No time on record (the orphan notice alone, its helper never wrote): stopped, no time.
      if (v.at === null) return { ...base, state: 'left', currentTool: null, hasReport: true, finishedAt: null, outcome: { state: 'stopped', at: null } }
      return { ...base, state: 'left', currentTool: null, hasReport: true, finishedAt: v.noEnd ? null : v.at, stopped: { at: v.at, by: 'session' } }
  }
}

/**
 * Order for the rail: live work first, then the ones awaiting collection, then ghosts.
 * Within a group the arrival order is preserved so rows do not jump around.
 */
const STATE_RANK: Record<MercState, number> = { working: 0, joined: 1, paid: 2, left: 3 }

export function sortMercs(mercs: Mercenary[]): Mercenary[] {
  // Finished ones NEWEST FIRST: the one that just reported back is the one you
  // are looking for, and on a pane with a hundred finished quests arrival order
  // put it at the bottom. Running ones keep arrival order, so rows that are
  // still changing do not also move.
  return [...mercs].sort(
    (a, b) =>
      STATE_RANK[a.state] - STATE_RANK[b.state] ||
      (a.state === 'paid' ? (b.finishedAt ?? 0) - (a.finishedAt ?? 0) : 0),
  )
}

export interface Band {
  rows: Mercenary[]
  /** How many RUNNING rows were withheld; renders as "+n more". */
  overflow: number
  /** Of those, how many are held, not confirmed at work (isHeldMerc): then the line does not say "running". */
  overflowHeld?: number
  /** Finished mercenaries, collapsed to one line. Zero when there are none. */
  done: number
  /** What those finished ones cost, summed, so the line says something. */
  doneTokens: number
  /** The band is drawn for this card at all (not NONE, and focused, ALL or opened). */
  open: boolean
}

/**
 * A token count, short enough to sit on a rail row.
 *
 * The same K the quest card already prints, with an M above a thousand of
 * them - a summary line covering fifty finished subagents reaches seven
 * figures on a long session, and "1400K" is a number nobody reads as a
 * quantity.
 */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 TOK'
  if (n >= 1_000_000) {
    const m = n / 1_000_000
    return `${m >= 10 ? Math.round(m) : Math.round(m * 10) / 10}M TOK`
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K TOK`
  return `${Math.round(n)} TOK`
}

/** Still going: hired and not yet reported back. A teammate resting between jobs (IDLE) is not: it is at work's side, not busy. */
export function isRunning(merc: Pick<Mercenary, 'state' | 'outcome'>): boolean {
  return (merc.state === 'joined' || merc.state === 'working') && merc.outcome?.state !== 'idle'
}

/** A teammate between jobs: listed under IDLE, neither busy, out nor DONE. */
export function isIdle(merc: Pick<Mercenary, 'state' | 'outcome'>): boolean {
  return merc.state === 'working' && merc.outcome?.state === 'idle'
}

/**
 * A HELPER ROW THAT MOVES ON ONCE IT HAS BEEN ON SCREEN: cut off by a quit or
 * its session ending, or lost contact with. The shells' rule (seenMatters): a
 * real failure (FAILED, KILLED, a notice's STOPPED) stays in NEEDS ATTENTION
 * until its result is opened.
 */
export function seenOnSight(m: Pick<Mercenary, 'state' | 'stopped' | 'uncertain' | 'read'>): boolean {
  return m.state === 'left' && m.read !== true && (!!m.stopped || m.uncertain?.state === 'lost-contact')
}

/** Not settled: running, or resting between jobs. CLEAR leaves these alone. */
export function isActiveMerc(merc: Pick<Mercenary, 'state'>): boolean {
  return merc.state === 'joined' || merc.state === 'working'
}

const FAILED_ENDS: ReadonlySet<string> = new Set(['failed', 'killed', 'stopped'])

/** It ended without finishing: failed, killed, stopped, or cut off when its process went. Seen or not. */
export function endedBadly(merc: Pick<Mercenary, 'state' | 'stopped' | 'outcome'>): boolean {
  return merc.state === 'left' && (Boolean(merc.stopped) || FAILED_ENDS.has(merc.outcome?.state ?? ''))
}

/**
 * Ended without finishing and not looked at yet: NEEDS ATTENTION. Once its
 * result is opened, on this attempt, it is history, as a stopped shell is.
 */
export function isStopped(merc: Pick<Mercenary, 'state' | 'stopped' | 'outcome' | 'read'>): boolean {
  return endedBadly(merc) && merc.read !== true
}

/**
 * CUT OFF AT ITS TURN LIMIT, NOT YET LOOKED AT: NEEDS ATTENTION, never DONE
 * (mercTally does not count it done, so DONE must not draw it). Once its
 * result is opened it is history.
 */
export function isTurnLimit(merc: Pick<Mercenary, 'state' | 'outcome' | 'read'>): boolean {
  return merc.state === 'paid' && merc.outcome?.state === 'turn-limit' && merc.read !== true
}

/**
 * SEEN AT WORK, NOW UNREADABLE, NOT YET LOOKED AT (core/quests LOST CONTACT):
 * NEEDS ATTENTION. Once its result is opened it is history.
 */
export function isLostContact(merc: Pick<Mercenary, 'state' | 'uncertain' | 'read'>): boolean {
  return merc.state === 'left' && merc.uncertain?.state === 'lost-contact' && merc.read !== true
}

/**
 * HOW IT ENDED IS NOT KNOWN, or it is not news: OUTCOME UNKNOWN, ENDED with no
 * word of success, and a LOST CONTACT or a failure already looked at. Listed
 * under HISTORY, never counted as DONE.
 */
export function isHistory(merc: Pick<Mercenary, 'state' | 'uncertain' | 'read' | 'stopped' | 'outcome'>): boolean {
  // Cut off at its turn limit: not done. NEEDS ATTENTION until its result is opened (isTurnLimit), then history.
  if (merc.state === 'paid') return merc.outcome?.state === 'ended-unknown' || (merc.outcome?.state === 'turn-limit' && merc.read === true)
  if (merc.state !== 'left') return false
  if (merc.uncertain) return !isLostContact(merc)
  return endedBadly(merc) && merc.read === true
}

/** What the log's AT WORK lists of a pane's own: running or resting, and cut off or lost (its NEEDS ATTENTION). */
export function isRunningOrStopped(merc: Mercenary): boolean {
  return isRunning(merc) || isIdle(merc) || isStopped(merc) || isLostContact(merc)
}

/**
 * The scale guard: only the focused session unrolls its band, and even
 * then it caps - the rail must never grow past the party.
 */
export function railBand(
  mercs: Mercenary[],
  opts: { focused: boolean; cap?: number; expanded?: boolean; mode?: BandMode },
): Band {
  const sorted = sortMercs(mercs)
  const mode = opts.mode ?? 'active'
  // NONE MEANS NONE, including the session you are looking at. The focus rule
  // used to sit below the control, so a column set to NONE still left the
  // focused band open - a switch that visibly fails to do the one thing it says,
  // which is worse than no switch.
  const empty = { rows: [] as Mercenary[], overflow: 0, done: 0, doneTokens: 0, open: false }
  if (mode === 'none') return empty
  // CONFIRMED RUNNERS FIRST: a held row (isHeldMerc) is listed, in
  // its held words, but never spends the cap ahead of one proved at work.
  const runningAll = sorted.filter(isRunning)
  const running = [...runningAll.filter((m) => !isHeldMerc(m)), ...runningAll.filter(isHeldMerc)]
  // Gone ones (their record deleted) are not history anyone can open.
  const finished = sorted.filter((m) => m.state === 'paid' && !isHistory(m))
  const doneTokens = sumTokens(finished)
  // ONE CARD ASKED FOR IN FULL LIFTS BOTH GUARDS - the cap and the focus rule.
  // Checked first on purpose: it is the only gesture in this control that names
  // a single session, and it must beat whatever the column is set to.
  //
  // IN FULL MEANS EVERY RUNNING ONE, NEVER THE HISTORY. It used to unroll the
  // finished ones too: thirty-three rows on a real pane, a hundred and thirty
  // on another, with the only way back to a short band at the very bottom.
  // The finished ones are the quest log's to list; here they stay one line,
  // and that line opens the log.
  if (opts.expanded) return { rows: running, overflow: 0, done: finished.length, doneTokens, open: true }
  // ALL IS ABOUT WHICH SESSIONS, NOT HOW MANY ROWS.
  //
  // It used to mean both, and on a real board that made it useless: five
  // sessions with sixty-three subagents between them drew a rail eleven screens
  // deep, every row the same size, with no way to see a second project without
  // scrolling past the first one's entire history. A list that long is not more
  // information, it is the same information in a form nobody can scan.
  //
  // So ALL widens the column to every session and the cap still holds each band
  // to a readable height, exactly as it does for the focused one - and a card
  // you want in full is one click away, which is the gesture that already
  // existed for the overflow the focused card produced.
  if (mode !== 'all' && !opts.focused) return empty
  const cap = opts.cap ?? BAND_CAP
  // THE BAND IS WHAT IS HAPPENING; THE FINISHED ONES ARE A FOOTNOTE.
  //
  // Capping a list sorted by state spends the cap on whatever sorts first, and
  // on a session that has hired sixty subagents and finished fifty-eight of
  // them that is fifty-eight rows of history hiding the two that are running.
  // The count is the thing that grows without bound and the running set is the
  // thing you are actually watching, so they are not the same kind of row and
  // must not compete for the same space.
  //
  // So every runner gets a row, up to the cap, and everything finished
  // collapses to one line carrying its count and what it cost. The list is now
  // as long as what is HAPPENING rather than as long as what has happened,
  // which is the only version of this that survives a long session.
  return {
    rows: running.slice(0, cap),
    overflow: Math.max(0, running.length - cap),
    // Said only when some are held, so a band with none reads as it always did.
    ...(running.slice(cap).some(isHeldMerc) ? { overflowHeld: running.slice(cap).filter(isHeldMerc).length } : {}),
    done: finished.length,
    doneTokens,
    open: true,
  }
}

/** A merc whose record still exists. `left` is now only "gone". */
export function isLive(merc: Mercenary): boolean {
  return merc.state !== 'left'
}

/** The per-session chip count (`⚔n`) shown on unfocused cards. */
/**
 * THE MERC COUNT AS THE CARD PRINTS IT: up to four digits, which is what fits
 * above the character, and 9K+ past that.
 */
export function mercCountLabel(n: number): string {
  return n > 9999 ? '9K+' : String(Math.max(0, Math.trunc(n)))
}

export function liveMercCount(mercs: Mercenary[]): number {
  return mercs.filter(isLive).length
}

/**
 * How many of a session's mercs are still going. The chip's colour, where its
 * number is the live count: a `3` alone cannot say whether three are working
 * or three are waiting to be collected, and that is the one thing a glance at
 * an unfocused card needs to answer.
 */
export function runningMercCount(mercs: Mercenary[]): number {
  return mercs.filter(isBusy).length
}

/**
 * CONFIRMED AT WORK IN THIS RUN: running, and neither held from
 * its saved record or a provisional first read (`checkedAt`) nor held as not
 * confirmed (`unconfirmed`, its host not proved). The one test every busy
 * count asks (mercWork: the card, the HUD, the party, the eject guard, the
 * keep-alive; the quit warning): a held row keeps its word and its section,
 * and the pane title's OUT (the AT WORK rows) still counts it.
 */
/**
 * HELD, NOT CONFIRMED: a row the records show at work that this run
 * has not confirmed (a saved row not read again yet, or one held because its
 * host could not be confirmed). It never looks live anywhere: no running
 * square, no tool or "thinking", the held wording and the dim style.
 */
export function isHeldMerc(m: Pick<Mercenary, 'checkedAt' | 'unconfirmed'>): boolean {
  return m.checkedAt !== undefined || m.unconfirmed === true
}

export function isConfirmedAtWork(m: Pick<Mercenary, 'state' | 'outcome' | 'checkedAt' | 'unconfirmed'>): boolean {
  return isRunning(m) && m.checkedAt === undefined && m.unconfirmed !== true
}
const isBusy = isConfirmedAtWork

/**
 * The HUD's MERCS number as main knows it: the sessions' own subagents at work.
 * The window adds what features know (Codex jobs) by summing each pane's
 * mercTally, so the tile is the sum of every card's counter. See mercTally.
 *
 * It once counted every merc not yet "left", which was every finished merc
 * whose report nobody opened - 318 on a board with four at work. A tile on
 * the HUD answers "what is happening", so it counts what is happening.
 */
export function globalMercCount(sessions: { mercs: Mercenary[]; work?: Pick<MercWork, 'out'> | undefined }[]): number {
  if (!Array.isArray(sessions)) return 0
  // What main counted (mercWork over the pane's own mercs and every feature's
  // list); a pane it has not counted (a demo pane), its own mercs by the same rule.
  return sessions.reduce((n, s) => n + (s.work ? s.work.out : mercWork([{ kind: 'own', mercs: s.mercs ?? [] }]).out), 0)
}

/** One list of a pane's mercs, as mercTally and the quest log take it. */
export interface MercList {
  /** Its pane: whether its card says WORKING, and when its uncollected endings first needed the owner (core/questView). */
  pane?: { working: boolean; asks?: QuestAsks | undefined }
  /** The pane's own (OWN), or a camp's feature key. */
  kind: string
  /** CLAUDE, CODEX: what the done tooltip calls them. */
  name?: string
  mercs: Mercenary[]
  /** It stopped without finishing: NEEDS ATTENTION, neither at work nor done. */
  stalled?: (m: Mercenary) => boolean
  /** Feature-specific status shown in the journal and its search results. */
  word?: (m: Mercenary) => string | null
  /** False for a camp of commands (background shells): not mercs, never counted. */
  counts?: boolean
  /**
   * For a camp of commands: whether a running one keeps its pane at work. A
   * command serving a port (a dev server) does not: it can run for days and
   * the pane is not waiting on it. Absent, every running command does.
   */
  holds?: (m: Mercenary) => boolean
  /** It runs on when its pane closes (Claude's own background jobs): EJECT does not warn of it. */
  outlives?: boolean
  /**
   * WAITING ON THE OWNER'S ANSWER: a row its camp draws ended
   * that is not finished (a job awaiting input). NEEDS YOU whatever its age
   * (core/questView). Absent: none is.
   */
  open?: (m: Mercenary) => boolean
}

/**
 * WHAT A PANE STILL HAS RUNNING, from the same lists as every count on the
 * board. The part of mercTally that needs no journal, so main can
 * run it on every status tick.
 *
 *  - `out`: mercs at work, Claude and Codex. The card's counter, the quest
 *    panel's OUT, the pane's share of the top bar's MERCS.
 *  - `commands`: background shells still running that keep the pane at work
 *    (not serving a port; a shell hosting a Codex job is that job's, and is
 *    not in its list at all). Never a merc.
 *  - `busy`: both. A pane whose own turn ended is still WORKING while this is
 *    above zero (core/cardStatus paneStatus), and the eject guard and the
 *    keep-alive ask the same number.
 *  - `byKind`: `busy` per list kind, for the run log.
 */
export interface MercWork {
  out: number
  commands: number
  busy: number
  byKind: Record<string, number>
}

export const NO_WORK: MercWork = { out: 0, commands: 0, busy: 0, byKind: {} }

export function mercWork(lists: readonly MercList[]): MercWork {
  let out = 0
  let commands = 0
  const byKind: Record<string, number> = {}
  for (const l of lists) {
    const n = l.counts === false
      ? l.mercs.filter((m) => isBusy(m) && (l.holds ? l.holds(m) : true)).length
      : runningMercCount(l.mercs)
    if (l.counts === false) commands += n
    else out += n
    if (n > 0) byKind[l.kind] = (byKind[l.kind] ?? 0) + n
  }
  return { out, commands, busy: out + commands, byKind }
}

/** What a pane's mercs come to: what is busy (MercWork), and the quest log's sections, row for row. */
export interface MercTally extends MercWork, JournalCounts {
  /** BUSY MERCS, helpers included, Claude and Codex: the card's counter and the pane's share of the HUD's MERCS. */
  out: number
  /** The DONE section's rows, commands and helpers folded under a row included. The band's done line and the title's DONE. */
  done: number
  /** DONE by list name, in list order, with what each kind's done ones cost. */
  doneBy: Array<{ name: string; n: number; tokens: number; hidden?: true }>
  /** What the done ones cost, as their records say. Codex jobs and commands report none. 0 when any helper's count is hidden (tokensHidden). */
  doneTokens: number
}

/**
 * ONE COUNT RULE, for every place that shows one.
 *
 * Two kinds of number, never mixed under one word:
 *  - BUSY (`out`, MercWork): mercs running now, helpers included, Claude and
 *    Codex. The card's counter and the HUD's MERCS ("mercs at work right
 *    now"). A teammate resting (IDLE) and a command are not mercs at work.
 *  - SECTION COUNTS (JournalCounts): the rows the quest log draws in each
 *    section of the pane's journal, every list included, commands too. The
 *    pane's title says the AT WORK section's rows as OUT and the DONE
 *    section's as DONE, so a title can never disagree with the list under it;
 *    the band's done line reads the same DONE.
 */
export function mercTally(lists: readonly MercList[], now: number = Date.now()): MercTally {
  const work = mercWork(lists)
  const journal = questJournal(lists)
  // NEEDS YOU AND AT WORK ARE THE ALWAYS-ACTIVE LOG'S (core/questView): the rows it draws under each, one rule for every count.
  const view = questView(lists, now)
  const counts = { ...journalCounts(journal), atWork: view.atWork.length, attention: view.needsYou.length }
  const nameOf = new Map(lists.map((l) => [l.kind, l.name ?? l.kind]))
  const by = new Map<string, { name: string; n: number; tokens: number; hidden?: true }>()
  for (const l of lists) {
    const name = nameOf.get(l.kind)!
    if (!by.has(name)) by.set(name, { name, n: 0, tokens: 0 })
  }
  let doneTokens = 0
  let hidden = false
  for (const e of journal.done) {
    const b = by.get(nameOf.get(e.kind)!)!
    for (const m of [e.merc, ...e.children]) {
      const tok = Number.isFinite(m.tokens) && m.tokens > 0 ? m.tokens : 0
      b.n += 1
      b.tokens += tok
      doneTokens += tok
      if (m.tokensHidden) { b.hidden = true; hidden = true }
    }
  }
  // NO TOTAL FROM PART OF ONE: a kind with a hidden count shows none, and so does the sum.
  for (const b of by.values()) if (b.hidden) b.tokens = 0
  return { ...work, ...counts, doneBy: [...by.values()].filter((x) => x.n > 0), doneTokens: hidden ? 0 : doneTokens }
}

/**
 * SINCE WHEN A PANE'S QUESTS HAVE NEEDED YOU: the oldest end among the rows
 * the quest log draws under NEEDS YOU (core/questView needsYouSince, the same
 * rows mercTally counts `attention` from). Null when none needs you, or none
 * says when. The party list's NEEDS YOU counts its WAITING clock from this.
 */
export function attentionSince(lists: readonly MercList[], now: number = Date.now()): number | null {
  return needsYouSince(lists, now)
}

const mercsWord = (n: number) => `${n} merc${n === 1 ? '' : 's'}`

/** The card counter's and the quest panel title's tooltip: "5 mercs at work · 8 done". */
export function tallyTitle(t: Pick<MercTally, 'out' | 'done'>): string {
  if (t.out > 0 && t.done > 0) return `${mercsWord(t.out)} at work${GAP}${t.done}${NBSP}done`
  if (t.out > 0) return `${mercsWord(t.out)} at work`
  return `${mercsWord(t.done)} done`
}

/** The band's done line tooltip: "8 done: 5 Claude, 3 Codex. 57K tokens is the Claude ones." */
export function doneLineTitle(t: MercTally): string {
  const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase()
  const head = t.doneBy.length > 1 ? `${t.done} done: ${t.doneBy.map((b) => `${b.n} ${cap(b.name)}`).join(', ')}.` : `${t.done} done.`
  // THE TOKEN FIGURE COVERS ONLY THE KINDS THAT REPORT TOKENS. A Codex job's
  // record gives harNES none, so beside Codex jobs the line says whose it is.
  const silent = t.doneBy.filter((b) => b.tokens === 0 && !b.hidden)
  const tok =
    t.doneTokens > 0 && !t.doneBy.some((b) => b.hidden)
      ? ` ${formatTokens(t.doneTokens).replace(' TOK', ' tokens')}${
          silent.length > 0
            ? ` is the ${t.doneBy.filter((b) => b.tokens > 0).map((b) => cap(b.name)).join(' and ')} ones; the ${silent.map((b) => cap(b.name)).join(' and ')} ones report none.`
            : '.'
        }`
      : ''
  return `${head}${tok}`
}

/** One heading in the quest log, and the quests under it. */
export interface QuestGroup {
  sessionId: string
  slot: number
  title: string
  mercs: Mercenary[]
  /** The console currently on stage, so the log can mark where you are. */
  active: boolean
}

/**
 * What the quest log lists, grouped.
 *
 * ACTIVE lists the quests still RUNNING, and a quest leaves the moment it
 * reports back - so the log is always the answer to "what is this agent doing
 * right now". ALL lists every quest, finished ones included. The two modes are
 * about state only; which console they look at is the selection's to say.
 *
 * THE LOG FOLLOWS THE PARTY YOU SELECTED. With a console on stage, only its
 * quests are listed: the whole board's forty quests under one heading after
 * another made you hunt for the console you were looking at, which the rail on
 * the left had already chosen for you. With nothing on stage there is no one to
 * follow, so the board's quests are listed, grouped in party order.
 *
 * Sessions with nothing to list are dropped rather than shown empty: a heading
 * over nothing is a row of type that reports the absence of information, and
 * eleven of them would bury the sessions that do have some.
 */
export function questGroups(
  sessions: Array<{ id: string; slot: number; title: string; mercs: Mercenary[] }>,
  activeId: string | null,
  mode: QuestMode,
): QuestGroup[] {
  const followed = activeId !== null && sessions.some((s) => s.id === activeId)
  return sessions
    .filter((s) => !followed || s.id === activeId)
    .map((s) => ({
      sessionId: s.id,
      slot: s.slot,
      title: s.title,
      // A cut-off merc is NEEDS ATTENTION, which AT WORK lists too.
      mercs: sortMercs(mode === 'all' ? s.mercs : s.mercs.filter(isRunningOrStopped)),
      active: s.id === activeId,
    }))
    .filter((g) => g.mercs.length > 0)
}

/**
 * ONE SET OF WORDS FOR A MERC, on every surface that names its state.
 *
 * The party said JOINED THE PARTY, done and left the party; the quest log said
 * HIRED…, ✓ DONE and ✓ DONE again for a merc the party called gone. Two rails
 * describing one merc two ways is two things to learn, and "left the party"
 * turned out to mean "you opened its report", which nobody could have guessed.
 */
export function mercWord(m: Pick<Mercenary, 'state' | 'stopped' | 'uncertain' | 'owner' | 'outcome'>): string {
  // WHOSE IT IS goes first: a row in the board's DETACHED or OWNER UNKNOWN
  // window says that, whatever it was doing when its pane went.
  if (m.owner?.state === 'detached') return 'DETACHED'
  if (m.owner?.state === 'unknown') return 'OWNER UNKNOWN'
  if (m.state === 'left' && m.uncertain?.state === 'lost-contact') return 'LOST CONTACT'
  if (m.state === 'left' && m.uncertain?.state === 'outcome-unknown') return 'OUTCOME UNKNOWN'
  if (m.state === 'left' && m.stopped) return 'STOPPED'
  // HOW IT ENDED, as its record said it: never flattened to DONE.
  if (m.outcome) return OUTCOME_WORD[m.outcome.state]
  switch (m.state) {
    case 'joined':
      return 'STARTING'
    case 'working':
      // No ▶: an arrow means you can click it. The row draws the card's status square before it.
      return 'WORKING'
    case 'paid':
      return '✓ DONE'
    case 'left':
      return 'GONE'
  }
}

const OUTCOME_WORD: Record<NonNullable<Mercenary['outcome']>['state'], string> = {
  idle: 'IDLE',
  waiting: 'WAITING',
  failed: 'FAILED',
  killed: 'KILLED',
  stopped: 'STOPPED',
  'turn-limit': 'TURN LIMIT',
  'ended-unknown': 'ENDED',
}

/** One merc in the quest log, with the ones it hired folded under it. */
export interface QuestNode {
  merc: Mercenary
  children: Mercenary[]
}

/**
 * HIRED BY A MERC, LISTED UNDER IT.
 *
 * A merc can hire mercs, and a single parent can hire dozens, once
 * all listed flat beside it. Each one whose parent is in the
 * same list goes under that parent; any whose parent is not (swept, or never
 * seen) stays at the top level, so nothing is lost to a fold. Order within
 * both levels is the order given.
 */
export function questTree(mercs: Mercenary[]): QuestNode[] {
  // BY SESSION AND KEY: helper ids recur across sessions, and a pane lists its
  // older sessions' helpers too. A parent is looked for in its own session.
  const id = (m: Pick<Mercenary, 'session'>, key: string | null) => (key ? `${m.session ?? ''}|${key}` : null)
  const byKey = new Map<string, Mercenary>()
  for (const m of mercs) {
    const k = id(m, agentKey(m.agentId))
    if (k) byKey.set(k, m)
  }
  // Up to the top-level ancestor, so a merc hired by a hired merc is not
  // folded under a row that is itself folded away. Guarded against a loop.
  const rootOf = (m: Mercenary): string | null => {
    const own = id(m, agentKey(m.agentId))
    let key = own
    let parent = id(m, m.parentKey ?? null)
    const seen = new Set<string>()
    while (parent && parent !== key && byKey.has(parent) && !seen.has(parent)) {
      seen.add(parent)
      key = parent
      parent = id(m, byKey.get(parent)!.parentKey ?? null)
    }
    return key === own ? null : key
  }
  const children = new Map<string, Mercenary[]>()
  const top: Mercenary[] = []
  for (const m of mercs) {
    const parent = rootOf(m)
    if (parent) {
      const list = children.get(parent) ?? []
      list.push(m)
      children.set(parent, list)
    } else top.push(m)
  }
  return top.map((m) => ({ merc: m, children: children.get(id(m, agentKey(m.agentId)) ?? '') ?? [] }))
}

/**
 * How many finished quests ALL lists before folding the rest into one line.
 * Five: the log is for what is running and what just came back, and at ten a
 * pane's history pushed its own running work off the screen.
 */
export const QUEST_DONE_SHOWN = 5

/** One row of a pane's journal: a quest, whose list it came from, and its helpers. */
export interface QuestEntry {
  /** The list it came from: the pane's own mercs, or a camp's key. */
  kind: string
  merc: Mercenary
  children: Mercenary[]
}

/** A pane's quests by what they ask of you. */
export interface QuestJournal {
  active: QuestEntry[]
  /**
   * TEAMMATES BETWEEN JOBS (IDLE): not busy, not out, not done. Their own
   * section, between AT WORK and NEEDS ATTENTION; a teammate handed more to do
   * is WORKING again and back under AT WORK on the next read.
   */
  idle: QuestEntry[]
  stalled: QuestEntry[]
  done: QuestEntry[]
  /** Ended with no record of how (core/quests): HISTORY, never counted as DONE. */
  history: QuestEntry[]
}

/**
 * ONE JOURNAL PER PANE, NOT ONE LIST PER KIND OF MERC.
 *
 * The pane's own mercs and each camp's used to be separate lists, each with
 * its running rows first. So a running Codex job sat under sixty finished
 * Claude ones, and the only thing telling the two kinds apart was a small grey
 * header that had scrolled away. The lists are merged and sorted by what they
 * ask of you: what is running, what stopped without finishing, then what
 * finished, newest first. Which kind a row is rides on the row (its mark).
 * The middle part is NEEDS ATTENTION on screen: stalled jobs, and commands
 * that stopped or failed, each row keeping its own word for what happened.
 *
 * A finished merc with a helper still running is ACTIVE: the work it started
 * is not over, and folding it into history would hide the running helper.
 */
/**
 * WHAT PUTS A ROW UNDER NEEDS ATTENTION, whatever camp it is in: cut off, lost,
 * stopped at its turn limit (it did not finish, as a failure did not), or a
 * whose-is-it row (DETACHED, OWNER UNKNOWN), which owes an answer too and is
 * never DONE. QuestRail draws the row's word in the section's colour by it.
 */
export function owesALook(m: Mercenary): boolean {
  return isStopped(m) || isLostContact(m) || isTurnLimit(m) || Boolean(m.owner)
}

export function questJournal(
  lists: ReadonlyArray<{ kind: string; mercs: Mercenary[]; stalled?: (m: Mercenary) => boolean }>,
): QuestJournal {
  const out: QuestJournal = { active: [], idle: [], stalled: [], done: [], history: [] }
  const attention = owesALook
  for (const list of lists) {
    for (const node of questTree(list.mercs)) {
      const entry: QuestEntry = { kind: list.kind, merc: node.merc, children: node.children }
      // AT WORK is what is running, or has something running under it. A
      // teammate resting between jobs (IDLE) is not over, and not at work.
      if (isRunning(node.merc) || node.children.some(isRunning)) out.active.push(entry)
      else if (isIdle(node.merc) || node.children.some(isIdle)) out.idle.push(entry)
      else if (list.stalled?.(node.merc) || attention(node.merc) || node.children.some(attention)) out.stalled.push(entry)
      else if (isHistory(node.merc)) out.history.push(entry)
      else out.done.push(entry)
    }
  }
  // Newest first across kinds; a row with no finish time keeps its place after
  // the ones that have one. Array.sort is stable, so ties keep the order given.
  const newest = (a: QuestEntry, b: QuestEntry) => (b.merc.finishedAt ?? -Infinity) - (a.merc.finishedAt ?? -Infinity)
  out.stalled.sort(newest)
  out.done.sort(newest)
  out.history.sort(newest)
  return out
}

/**
 * ONE KIND AT A TIME, from the pane's legend. A pane with sixty Claude quests
 * and nine Codex jobs buried the nine; clicking CODEX in the legend shows only
 * those. `only` is a kind's key, or null for every kind. Rows of a kind that is
 * not counted (`counted` false: a camp of commands, such as background shells)
 * always stay: they are not a kind of merc, so no merc filter hides them.
 */
export function journalOfKind(journal: QuestJournal, only: string | null, counted: (kind: string) => boolean): QuestJournal {
  if (only === null) return journal
  const keep = (e: QuestEntry) => e.kind === only || !counted(e.kind)
  return { active: journal.active.filter(keep), idle: journal.idle.filter(keep), stalled: journal.stalled.filter(keep), done: journal.done.filter(keep), history: journal.history.filter(keep) }
}

/**
 * A SUMMED TOKEN FIGURE: shown only when every merc in it has a
 * whole-record count. One whose count is hidden (read from its tail, or drawn
 * from a saved record: `tokensHidden`) would make any sum an undercount shown
 * as a total, so the sum is none (0, drawn as nothing).
 */
export function sumTokens(mercs: readonly Mercenary[]): number {
  let n = 0
  for (const m of mercs) {
    if (m.tokensHidden) return 0
    if (Number.isFinite(m.tokens) && m.tokens > 0) n += m.tokens
  }
  return n
}

/** Rows in some journal entries: each entry's row and every helper folded under it. */
export function journalRows(entries: readonly QuestEntry[]): number {
  return entries.reduce((n, e) => n + 1 + e.children.length, 0)
}

/**
 * EVERY SECTION'S NUMBER IS THE ROWS DRAWN UNDER IT (what it prevents:
 * "3 OUT 74 DONE" over a list reading DONE 76, and AT WORK 3 over four rows).
 * A row is an entry or a helper folded under it; a command (a background
 * shell) or a Codex job drawn in a section is one of its rows like any other.
 * The pane's title reads `atWork` as OUT and `done` as DONE.
 */
export interface JournalCounts {
  /** In mercTally: the always-active log's AT WORK rows (core/questView). */
  atWork: number
  idle: number
  /** In mercTally: the always-active log's NEEDS YOU rows (core/questView), the number every "needs you" says. */
  attention: number
  done: number
  history: number
}

export function journalCounts(j: QuestJournal): JournalCounts {
  return { atWork: journalRows(j.active), idle: journalRows(j.idle), attention: journalRows(j.stalled), done: journalRows(j.done), history: journalRows(j.history) }
}

/** The fold under a quest that hired helpers: how many, and how many are still at it. */
export function helpersWord(kids: readonly Mercenary[]): string {
  const n = kids.length
  const working = kids.filter(isRunning).length
  const head = `${n} HELPER${n === 1 ? '' : 'S'}`
  return working > 0 ? `${head}${GAP}${working}${NBSP}WORKING` : head
}

/** How much of what a merc was asked REPORT carries. The record has the rest. */
export const ASKED_MAX = 2000

/**
 * THE ROWS THAT START A HELPER'S ATTEMPTS, from its deliveries in
 * record order (rows `isWake` keeps): a fork's launch row and every delivery
 * after it, or every delivery when there is none. Rows before a fork's launch
 * are copied context, as the attempt names (noteWake) take them.
 */
export function attemptStarts<R extends { entry: Record<string, unknown> }>(deliveries: readonly R[]): R[] {
  let from = 0
  deliveries.forEach((d, i) => { if (isForkLaunch(d.entry)) from = i })
  return deliveries.slice(from)
}

/**
 * WHAT AN ATTEMPT WAS ASKED: the text of the delivery row that
 * starts it, the same row that names it. For a fork's launch row, the
 * directive the parent gave: the part after `</fork-boilerplate>`.
 */
export function requestText(entry: Record<string, unknown>, max = ASKED_MAX): string | null {
  const msg = entry['message']
  if (!msg || typeof msg !== 'object') return null
  const content = (msg as Record<string, unknown>)['content']
  let text: string | null = null
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    const parts = content
      .map((b) => (b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'text' ? (b as Record<string, unknown>)['text'] : null))
      .filter((t): t is string => typeof t === 'string')
      .map((t) => {
        const close = t.indexOf('</fork-boilerplate>')
        return t.trimStart().startsWith('<fork-boilerplate>') ? (close >= 0 ? t.slice(close + '</fork-boilerplate>'.length) : '') : t
      })
    if (parts.length) text = parts.join('\n')
  }
  return text && text.trim() ? text.trim().slice(0, max) : null
}

/**
 * HOW MUCH OF A REQUEST RESULT CARRIES: the whole of it, folded to
 * a short preview until WHOLE PROMPT; past this (a pasted transcript) it is
 * cut, and the panel says by how much. Real requests run past 7,000 characters, and many were
 * over the old
 * 2,000 cap, which WHOLE PROMPT expanded as if whole.
 */
export const ASKED_WHOLE_MAX = 100_000

/**
 * WHAT A MERC WAS ASKED: the first thing said to it in its record. The row
 * shows a short title; this is the request behind it, for the opened report.
 */
export function firstRequest(entries: unknown[]): string | null {
  if (!Array.isArray(entries)) return null
  for (const e of entries) {
    if (!e || typeof e !== 'object') continue
    const entry = e as Record<string, unknown>
    if (entry['type'] !== 'user') continue
    const msg = entry['message']
    if (!msg || typeof msg !== 'object') continue
    const content = (msg as Record<string, unknown>)['content']
    let text: string | null = null
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      const parts = content
        .map((b) => (b && typeof b === 'object' && (b as Record<string, unknown>)['type'] === 'text' ? (b as Record<string, unknown>)['text'] : null))
        .filter((t): t is string => typeof t === 'string')
      if (parts.length) text = parts.join('\n')
    }
    if (text && text.trim()) return text.trim().slice(0, ASKED_MAX)
  }
  return null
}

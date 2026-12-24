/**
 * The transcript watcher service: main owns all file watching.
 *
 * Watches, per session:
 *   <projects>/<slug>/<sessionId>.jsonl          - the parent transcript
 *   <projects>/<slug>/<sessionId>/subagents/     - the mercenaries
 *
 * Gotchas encoded here, all from the plan and from reading real sessions:
 *   - `subagents/` is created LAZILY, so we watch a level up and re-arm.
 *   - Old agent files persist forever; the rail is scoped to the current session.
 *   - Parent transcripts reach tens of MB, so reads are tail reads.
 *   - The AI title lives at the TOP, so it needs a separate, cached head read.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { newestTurn, type NewestTurn } from '@core/turnFailure'
import type { Deciding } from './deciding'
import {
  dropPartialFirstLine,
  parseJsonl,
  latestAssistant,
  lastWakeAt,
  writesFiveMinuteCache,
  usesPromptCache,
  latestCompactBoundary,
  titleFromEntries,
  completedTurns,
  lastHumanPromptAt,
  TAIL_BYTES,
  HEAD_BYTES,
} from '@core/transcript'
import {
  agentKey,
  seenOnSight,
  parseAgentFilename,
  parseMetaText,
  parentRecords,
  foldParentRecords,
  emptyParentFacts,
  emptyAgentFacts,
  foldAgentEntries,
  DIED_WAITED_FOR,
  callKey,
  foregroundResult,
  helperStops,
  type HelperNotice,
  noteReturned,
  foldDeliveries,
  activityFromFacts,
  helperVerdict,
  linkedCalls,
  noticeCandidates,
  teamFor,
  helperMerc,
  isTeammate,
  labelFor,
  sortMercs,
  isActiveMerc,
  isParentRecordLine,
  type AgentFile,
  type AgentFacts,
  type AgentActivity,
  type HelperVerdict,
  type ParentFacts,
} from '@core/subagents'
import { ContextTracker, isWindowEvidence } from '@core/context'
import { claudeAccess, type AccessReading } from '@core/startFlags'
import { isUserProject } from '@core/worldmap'
import { log } from './log'
import { logCorrection } from './liveness'
import { loadChildFacts, loadNoticeIndex, saveChildFacts, saveNoticeIndex } from './noticeIndex'
import { QuestStore, type LegacyMercState } from './quests'
import { IndexBuilder, PrintTaker, reportDir, reportReaderFor, type ReportReader, type ReportRead, type HelperRun } from './reportIndex'
import { diskFiles, printOf, printVia, readLinesFrom, type SourceFiles, type SourceStat, type WatcherFiles } from './recordFile'
import { LEGACY_SEEN, helperId, isActive, isCleared, newRecord, pickNames, questKey, recordMerc, type OwnerProof, type QuestRecord, type QuestState } from '@core/quests'
import type { LastSession } from './lastRead'
import { isToken } from '@core/questFacts'
import { Retry } from '@core/retry'
import { QUEST_FRESH_MS } from '@core/questView'
import type { Mercenary } from '@shared/types'

/**
 * Where a pane's transcripts land.
 *
 * DELIBERATELY blind to an inherited CLAUDE_CONFIG_DIR. core/env.ts strips that
 * variable from every pane harNES spawns - "panes get the dir harNES chose, or the
 * real default; never whatever launched harNES" - so honouring it here pointed the
 * rail at one tree while its own panes wrote to another. Launch harNES from a shell
 * that exports it (some tools set one for good) and the party silently came up
 * empty: no transcripts found, no titles, no context, and a saved layout that could
 * not be restored because none of its sessions appeared to exist.
 *
 * A pane running under a harNES auth profile is the one case where the tree moves,
 * and that is passed in explicitly rather than read from the environment.
 */
export function projectsRoot(): string {
  return path.join(os.homedir(), '.claude', 'projects')
}

/**
 * The projects tree for a pane: its profile's own when it runs on a named
 * account (CLAUDE_CONFIG_DIR is that profile, so Claude writes there), the
 * default otherwise. Every place that builds a transcript path from a live pane
 * goes through this - it was missing from all of them, and every account pane
 * was watched at a file that never exists.
 */
export function projectsRootFor(configDir: string | null): string {
  return configDir ? path.join(configDir, 'projects') : projectsRoot()
}

/**
 * How much of a merc's transcript head is read when its tail holds no
 * assistant entry, to learn whether it has answered at all. See readMercs.
 */
const HAS_OUTPUT_HEAD_BYTES = 256 * 1024

/** Read the last `bytes` of a file without pulling the whole thing into memory. */
export async function readTail(file: string, bytes = TAIL_BYTES): Promise<string> {
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(file, 'r')
    const { size } = await handle.stat()
    const start = Math.max(0, size - bytes)
    const length = size - start
    if (length <= 0) return ''
    const buf = Buffer.alloc(length)
    await handle.read(buf, 0, length, start)
    const text = buf.toString('utf8')
    // Only a read that began past byte 0 can start mid-object.
    return start > 0 ? dropPartialFirstLine(text) : text
  } catch (err) {
    // '' is indistinguishable from an empty transcript, and that ambiguity is
    // what makes a permissions problem look like a pane with nothing to say.
    // ENOENT is ordinary (the file appears a moment after the pane starts);
    // anything else means the file is there and we cannot read it.
    const code = (err as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') log.once('warn', `readtail:${file}`, 'transcript-read-failed', { file, err })
    return ''
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * A TAIL READ THAT SAYS WHAT HAPPENED: readTail's '' is the same for
 * an empty file, a missing one and one that could not be read, and a panel
 * that says "nothing printed" must know which. `omitted` is the bytes of the
 * file before the text handed over (the part not read, and a cut first line).
 */
export type TailRead =
  | { ok: true; text: string; size: number; omitted: number }
  | { ok: false; why: 'not-found' | 'unreadable' }

export async function readTailStatus(file: string, bytes = TAIL_BYTES): Promise<TailRead> {
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(file, 'r')
    const { size } = await handle.stat()
    const start = Math.max(0, size - bytes)
    const length = size - start
    if (length <= 0) return { ok: true, text: '', size, omitted: 0 }
    const buf = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buf, 0, length, start)
    const raw = buf.toString('utf8', 0, bytesRead)
    const text = start > 0 ? dropPartialFirstLine(raw) : raw
    return { ok: true, text, size: start + bytesRead, omitted: start + Buffer.byteLength(raw) - Buffer.byteLength(text) }
  } catch (err) {
    return { ok: false, why: (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'not-found' : 'unreadable' }
  } finally {
    await handle?.close().catch(() => {})
  }
}

export async function readHead(file: string, bytes = HEAD_BYTES): Promise<string> {
  let handle: fsp.FileHandle | null = null
  try {
    handle = await fsp.open(file, 'r')
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await handle.read(buf, 0, bytes, 0)
    return buf.toString('utf8', 0, bytesRead)
  } catch {
    return ''
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Every line of a transcript from `start` that may carry a helper record
 * (core/subagents isParentRecordLine), handed over as found.
 *
 * THE TAIL FORGETS. A merc's notice is written once, into the parent
 * transcript, and the tail read only reaches the last 256KB - so on a long
 * session (one real transcript is 845MB) every notice older than the tail was
 * lost, and a burst of more than the tail between two reads buried the newest.
 * This streams from a complete-line cursor, keeps only the lines that matter,
 * and never holds more than one chunk of the rest in memory. Returns how far it
 * got, just past the last whole line, or null if it could not finish. A line
 * still being written is left for the next read.
 */
export async function scanTaskNotices(
  file: string,
  visit: (line: string) => void,
  start = 0,
  opts: { slot?: boolean; keep?: (line: string) => boolean } = {},
): Promise<number | null> {
  return (await scanRecords(file, visit, start, opts))?.end ?? null
}

/**
 * scanTaskNotices, saying which file it read (the descriptor's identity and
 * size) and reading at most `limit` bytes: a page. A cold 845 MB transcript is
 * read a page per reading pass, so it never holds a pass, a fresh read for the
 * quit warning, or the live tails of other panes up.
 */
export async function scanRecords(
  file: string,
  visit: (line: string) => void,
  start = 0,
  opts: { slot?: boolean; keep?: (line: string) => boolean; limit?: number; files?: SourceFiles } = {},
): Promise<{ end: number; id: { dev: number; ino: number; print?: string | null; printAt?: number }; size: number } | null> {
  const keep = opts.keep ?? isParentRecordLine
  // ONE AT A TIME BETWEEN PANES. A restored board starts all of these at once, each
  // reading a whole transcript, and they hold the reading pass up until they finish.
  const release = opts.slot === false ? null : await noticeScanSlot()
  try {
    // Handed over as found, so nothing is held but the line in hand.
    const { end, id, size } = await (opts.files?.linesFrom ?? readLinesFrom)(file, start, (line) => {
      if (keep(line)) visit(line)
    }, opts.limit !== undefined ? { limit: opts.limit } : {})
    return { end, id, size }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code
    if (code !== 'ENOENT') log.once('warn', `scan:${file}`, 'transcript-scan-failed', { file, err: String(err) })
    return null
  } finally {
    release?.()
  }
}

/** One JSONL line as an object, or null. */
function parseLine(line: string): Record<string, unknown> | null {
  if (!line) return null
  try {
    const v: unknown = JSON.parse(line)
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** How far back a helper's record is read, cold, to find its newest answer. */
export const RECOVER_MAX_BYTES = 64 * 1024 * 1024
/** At most this much of a parent transcript is read in one pass: a page. A field, so a test can make pages small. */
export const PAGING = { parentBytes: 32 * 1024 * 1024 }
/** At most this often a moving checkpoint is saved; a first or large read saves at once. */
const INDEX_SAVE_MS = 30_000

/** One helper's record as last read: how far, its file, and what it said. */
interface ChildState {
  through: number
  dev: number
  ino: number
  facts: AgentFacts
  sawAssistant: boolean
  /**
   * ITS TOKEN COUNT COVERS THE WHOLE RECORD: read from the first
   * line on. A cold read from the tail folds only the tail's usage, a part
   * passed off as the total, so no figure is published for it (`tokens` 0, the rail draws none).
   */
  tokensWhole: boolean
  savedAt: number
  /** printBefore at `through`, as the forward read took it (recordFile LinesRead.id); absent after a cold read. */
  print?: string | null
}

/** One helper as last decided, and every input that decision was made from. */
interface MercEntry {
  print: string
  stamp: string
  merc: Mercenary
  /** Its attempt's name; null while no delivery was read. Never the file stamp. */
  attempt: string | null
  verdict: HelperVerdict
  hasOutput: boolean
  /**
   * Read without its own files (the folder could not be listed, or its record
   * could not be read): the verdict rests on the parent alone, and its attempt
   * may be the launch's where the record would name its wake. Never settles a
   * saved record (settleRecords); the record is held instead.
   */
  weak?: boolean
  /** Its record's last write: saved, so an end found later says what it ended after. */
  lastWriteMs?: number | null
  /**
   * WHAT AN OLDER SAVED MARK MAY NAME THIS ATTEMPT BY: its launch
   * call (`tool:<id>`, the parent's or the meta's). Now the first
   * attempt is named by its launch row's uuid; a seen or CLEAR saved under
   * the call still finds it, and is carried over to the uuid.
   */
  formerly?: string[]
  /** It is a teammate (its description file, its launch or its record says so). */
  teammate?: boolean
  /** Its row's title is a name something gave it, not its own id. */
  named: boolean
  /** Its newest sign of work, by its own clock (workedAt). */
  aliveAt: number | null
}

/** A cold read redone this many times when its file is rewritten under it (recoverChild). */
const RECOVER_TRIES = 3
/** How much of a tail's end is read again to check it is still there (sameTail). */
const TAIL_CHECK_BYTES = 4096

/** Are the bytes just before `at` still what the tail read got (from `start`)? */
async function sameTail(handle: fsp.FileHandle, got: Buffer, start: number, at: number): Promise<boolean> {
  const from = Math.max(start, at - TAIL_CHECK_BYTES)
  const buf = Buffer.alloc(at - from)
  const { bytesRead } = await handle.read(buf, 0, buf.length, from)
  return bytesRead === buf.length && buf.equals(got.subarray(from - start, at - start))
}

/** What RESULT and TASK are given (shared/ipc MercReport). */
export type { ReportRead }
/** The delivery scan before a tail read (deliveriesBefore): its range size; the lines it decodes are main/reportIndex IndexBuilder.wants'. */
const DELIVERY_CHUNK = 8 * 1024 * 1024

const MAX_NOTICE_SCANS = 2
let noticeScans = 0
const noticeWaiting: Array<() => void> = []

function noticeScanSlot(): Promise<() => void> {
  const release = (): void => {
    noticeScans -= 1
    noticeWaiting.shift()?.()
  }
  return new Promise((resolve) => {
    const start = (): void => {
      noticeScans += 1
      resolve(release)
    }
    if (noticeScans < MAX_NOTICE_SCANS) start()
    else noticeWaiting.push(start)
  })
}

export interface SessionReading {
  title: string | null
  model: string | null
  /** The newest turn's effort, as recorded. Null or absent for a record that does not say. */
  effort?: string | null
  stopReason: string | null
  /** The newest assistant entry's uuid; null for agents whose records have none. */
  lastTurnId: string | null
  tasksCompleted: number
  /** When the human last wrote, read off the transcript; see lastHumanPromptAt. */
  lastHumanAt: number | null
  /**
   * When the agent last made a request (its newest entry's time), and whether
   * that request wrote its cache on the five-minute lifetime. What a pane's
   * prompt cache has left is read from these. See the keep-alive feature.
   */
  lastRequestAt?: number | null
  fiveMinuteCache?: boolean
  /** That request read or wrote a prompt cache. False for an endpoint that has none. */
  promptCache?: boolean
  /** When the agent was last woken by anything but a keep-alive. See lastWakeAt. */
  lastWakeAt?: number | null
  /** The newest turn, and how it died if it did (core/turnFailure). Null or absent: the record does not say. */
  turn?: NewestTurn | null
  mercs: Mercenary[]
  contextUsed: number | null
  contextWindow: number
  contextInferred: boolean
  /** More than the default window was used and nothing measured the window (core/context windowUnknown). */
  contextWindowUnknown?: boolean
  /** The permission mode the session recorded, newest first; null before it has. See core/startFlags. */
  access?: AccessReading | null
  /** When the record said so; null when it has no time for it (Claude: see `turn`). */
  accessAt?: number | null
}

/** A subagent file written this recently is looked at every pass. */
export const MERC_ACTIVE_MS = 60_000
/** Any other is looked at this often, in case a watch event was lost. */
export const MERC_RECONCILE_MS = 30_000

/** Who a watcher's helpers belong to: the pane, its binding generation, and how that was proved. */
export interface HelperOwner {
  paneId: string | null
  generation: number | null
  proof: OwnerProof
  /** "P3 HARNES", kept on each record for DETACHED. */
  label: string | null
  /** The account's config dir; null for the default login. */
  profile: string | null
}

const NO_OWNER: HelperOwner = { paneId: null, generation: null, proof: null, label: null, profile: null }

/** The read list and cleared stamps of a v1 file, cleaned; empty for anything else. */
function keptLegacy(d: LegacyMercState | null): { read: string[]; cleared: Record<string, string> } {
  const read = Array.isArray(d?.read) ? (d!.read as unknown[]).filter((k): k is string => typeof k === 'string' && k !== '') : []
  const cleared: Record<string, string> = {}
  const c = d?.cleared
  if (c && typeof c === 'object' && !Array.isArray(c)) for (const [k, v] of Object.entries(c as Record<string, unknown>)) if (k && typeof v === 'string' && v) cleared[k] = v
  return { read, cleared }
}

/** A helper's provisional attempt: the legacy file stamp it finished at. */
export const stampAttempt = (stamp: string): string => `stamp:${stamp}`
/** The file stamp a finished helper with no attempt was saved at; null for any other record. */
export function savedStamp(r: QuestRecord): string | null {
  const v = r.extra?.['clearStamp']
  return r.kind === 'helper' && r.attemptId === null && !isActive(r) && typeof v === 'string' ? v : null
}
/** A row drawn from its saved record: with its saved stamp when it has no attempt, so CLEAR can name it. */
export function savedRow(r: QuestRecord): Mercenary {
  const stamp = savedStamp(r)
  return stamp !== null ? { ...recordMerc(r), clearStamp: stamp } : recordMerc(r)
}

/**
 * A READ HELPER AS ITS RECORD HOLDS IT (core/questFacts): the record decides
 * how it stands, who was told and what it is called; the reading adds only
 * what no record keeps (its tool, tokens, model). Where the two agree the
 * reading's own row is drawn, with the record's receipt.
 */
export function settledRow(m: Mercenary, r: QuestRecord | undefined): Mercenary {
  if (!r || isToken(r)) return m
  const row = savedRow(r)
  const known: Partial<Mercenary> = { label: r.title ?? m.label, ...(r.startedAt !== null ? { startedAt: r.startedAt } : {}), ...(row.receipt ? { receipt: row.receipt } : {}), ...(row.endSeenAt !== undefined ? { endSeenAt: row.endSeenAt } : {}) }
  if (helperState(m) === r.state && (isActive(r) || (m.finishedAt ?? null) === r.endedAt)) {
    // Nothing to add: the very row, so an unchanged helper draws nothing again.
    return JSON.stringify({ ...m, ...known }) === JSON.stringify(m) ? m : { ...m, ...known }
  }
  return { ...row, ...known, agentType: row.agentType ?? m.agentType, model: m.model ?? row.model, ...(m.effort !== undefined ? { effort: m.effort } : {}), tokens: m.tokens, tokensHidden: m.tokensHidden === true, read: m.read || row.read }
}

/** Its newest sign of work by its own clock: what it wrote, a wake, its launch, or the word that it waits or rests. Never a file time. */
function workedAt(v: HelperVerdict, a: AgentActivity | null, launchAt: number | null): number | null {
  const at = [a?.lastWorkAt, a?.lastAssistantAt, a?.wakeAt, v.state === 'waiting' || v.state === 'idle' ? v.at : null, launchAt].filter((x): x is number => typeof x === 'number' && Number.isFinite(x))
  return at.length ? Math.max(...at) : null
}

const agentKeyOf = (m: Mercenary): string | null => agentKey(m.agentId)

/** A helper row's state as a record state. Its word stays the row's own; this is for the records. */
export function helperState(m: Mercenary): QuestState {
  if (m.uncertain) return m.uncertain.state
  if (m.stopped) return m.stopped.by === 'harNES' ? 'stopped-on-quit' : 'stopped'
  // Waiting on its own background work is at work.
  if (m.outcome?.state === 'waiting') return 'working'
  if (m.outcome) return m.outcome.state
  switch (m.state) {
    case 'joined': return 'starting'
    case 'working': return 'working'
    case 'paid': return 'done'
    case 'left': return 'ended-unknown'
  }
}

/** The record's short words for how an attempt ended. */
function causeOf(v: HelperVerdict): string | null {
  switch (v.state) {
    case 'stopped-on-quit': return 'harNES quit'
    case 'session-ended': return 'its session ended'
    case 'failed': case 'killed': case 'stopped': return v.by === 'team' ? 'shut down by its team' : `notice: ${v.state}`
    case 'turn-limit': return 'max_tokens'
    case 'ended-unknown': return v.by === 'process' ? 'its process ended' : 'no word of success'
    default: return null
  }
}

export class SessionWatcher {
  private readonly context = new ContextTracker()
  private watchers: fs.FSWatcher[] = []
  private headTitle: string | null = null
  private headRead = false
  /** The mode from the top of the file, for a transcript whose tail no longer restates it. */
  private headAccess: AccessReading | null = null
  /**
   * WHAT YOU READ AND WHAT YOU SWEPT, and every helper this session has run,
   * as quest records (core/quests). The board's shared store when main hands
   * one in; a store of its own otherwise.
   *
   * A CLEARED MERC IS HIDDEN, NOT FORGOTTEN. The files stay where they are -
   * this is a log the user is done reading, not a record we are entitled to
   * delete - so the record is what we filter by, and the attempt it was
   * cleared at is how a quest gets back in: an agent is resumable, and one
   * that writes again after being cleared is new work, not the history you swept.
   */
  readonly quests: QuestStore
  private owner: HelperOwner = NO_OWNER
  /** The file stamp each helper was last read at, for its attempt. */
  private stamps = new Map<string, string>()
  /** The last read of the subagents folder covered all of it. */
  private complete = false
  private disposed = false
  /** Last reading and the disk state it was built from; see read(). */
  private last: { print: string; reading: SessionReading } | null = null
  /** When a read that failed is asked again. */
  private readonly retry = new Retry()
  /** Set by anything that changes the mercs without touching disk. */
  private dirty = false
  /** What each subagent file looked like when last statted. See statMercs. */
  private mercStats = new Map<string, { size: number; mtimeMs: number; checkedAt: number; exists: boolean }>()
  /** Files the folder watch has named since. */
  private dirtyMercs = new Set<string>()
  /** The watch fired without naming a file. */
  private allMercsDirty = false
  /** The last figure from this pane's own statusline. See read(). */
  private statusline: { used: number; size: number } | null = null
  /** Each helper as last decided, keyed by agent key, with the inputs it was decided from. */
  private mercCache = new Map<string, MercEntry>()
  /** The last read's helpers shown but not confirmed by a record (settleRecords): see shownUnconfirmed. */
  private shownHeld: { fresh: QuestRecord[]; held: string[] } = { fresh: [], held: [] }
  /**
   * WHAT THE PARENT TRANSCRIPT HAS SAID ABOUT ITS HELPERS (core/subagents
   * ParentFacts): typed notices, launches, teammates' idle and shutdown
   * messages. Followed from a complete-line cursor; see followParent.
   */
  private parent: ParentFacts = emptyParentFacts()
  /**
   * How far the parent was read, from which file, and printBefore at
   * `through` as read (null: not taken yet), with the mtime it was last
   * checked at: a write that keeps the size is checked against it.
   */
  private parentCursor: { through: number; dev: number; ino: number; print?: string | null; mtimeMs?: number } | null = null
  private parentLoaded = false
  private parentComplete = false
  /** The parent could not be read at the last look: not merely not read to its end yet. */
  private parentFailed = false
  private parentSavedAt = 0
  /** Moves whenever a teammate's idle or shutdown message is read: every teammate row re-decides. */
  private teamVersion = 0
  /** Each helper's own record as last read (core/subagents AgentFacts). */
  private children = new Map<string, ChildState>()
  /** Every helper record read in full on the last read. */
  private childrenOk = true
  /** The legacy v1 file was imported for this session. */
  private legacyLoaded = false
  /** The kept window evidence was read for this session. */
  private windowLoaded = false
  /**
   * When the pane's agent process started: a merc whose record ends mid-turn
   * before then was run by a process that is gone (core/subagents helperVerdict).
   * Null when unknown, +Infinity when none runs. Told by main; see setAgentRun.
   */
  private agentSince: number | null = null
  /** When this harNES started. Kept for main's interface; a stop is blamed on harNES only by a recorded quit. */
  private appStartedAt = Date.now() - process.uptime() * 1000

  constructor(
    readonly sessionId: string,
    readonly projectSlug: string,
    private readonly onChange: () => void,
    private readonly root: string = projectsRoot(),
    /** Where finished scans are kept between runs. Without one, every run scans. */
    private readonly noticeIndexDir: string | null = null,
    /** The board's quest records. Without one, this watcher keeps its own. */
    quests?: QuestStore,
    /**
     * HOW THE TRANSCRIPTS ARE REACHED (recordFile WatcherFiles): the disk by
     * default. A replay hands in a view frozen at a recorded moment, so the
     * parent, every helper's record, their sidecars and the checkpoints'
     * prints are read as they stood then. harNES's own small files (the v1
     * merc state, window evidence) stay on its own disk.
     */
    private readonly files: WatcherFiles = diskFiles,
  ) {
    this.quests = quests ?? new QuestStore()
  }

  /** The seam to hand on (checkpoints, scans): none for the disk, which keeps its one-descriptor reads. */
  private get seam(): WatcherFiles | undefined {
    return this.files === diskFiles ? undefined : this.files
  }

  /** The last `bytes` of a file through the seam, as readTail. */
  private async tailOf(file: string, bytes = TAIL_BYTES): Promise<string> {
    if (!this.seam) return readTail(file, bytes)
    try {
      const st = await this.files.stat(file)
      if (!st) return ''
      const start = Math.max(0, st.size - bytes)
      const r = await this.files.readRange(file, start, st.size)
      if (!r) return ''
      const text = r.bytes.toString('utf8')
      return start > 0 ? dropPartialFirstLine(text) : text
    } catch {
      return ''
    }
  }

  /** The first `bytes` of a file through the seam, as readHead. */
  private async headOf(file: string, bytes = HEAD_BYTES): Promise<string> {
    if (!this.seam) return readHead(file, bytes)
    try {
      return (await this.files.readRange(file, 0, bytes))?.bytes.toString('utf8') ?? ''
    } catch {
      return ''
    }
  }

  /** Whose helpers these are now. A change re-reads them so every record carries it. */
  setOwner(owner: HelperOwner): void {
    const o = this.owner
    // WHOSE THIS SESSION WAS LAST READ AS, kept by the board: a
    // feature asks it after this watcher is gone (sessionReadUnderGuess).
    this.quests.noteSessionOwner(this.sessionId, owner.profile, owner.paneId === null)
    if (o.paneId === owner.paneId && o.generation === owner.generation && o.proof === owner.proof && o.label === owner.label && o.profile === owner.profile) return
    this.owner = owner
    this.dirty = true
  }

  /**
   * NO PROVEN OWNER for this watcher's helpers: its pane's binding was a guess
   * when it was set (main/panes bindingIsGuess), or no owner was set yet. A
   * retired watcher keeps the owner it had while it was the pane's, so this is
   * how a feature tells a guessed older session from a proved one.
   */
  get ownerUnproven(): boolean {
    return this.owner.paneId === null
  }

  /** All it takes to read this session once more after this watcher is gone (main/lastRead). */
  get lastSession(): LastSession {
    return { sessionId: this.sessionId, slug: this.projectSlug, root: this.root, owner: this.owner, noticeDir: this.noticeIndexDir, files: this.files }
  }

  get projectDir(): string {
    return path.join(this.root, this.projectSlug)
  }

  get transcriptPath(): string {
    return path.join(this.projectDir, `${this.sessionId}.jsonl`)
  }

  get subagentsDir(): string {
    return path.join(this.projectDir, this.sessionId, 'subagents')
  }

  /**
   * WHAT RUNS THIS PANE'S AGENT NOW: when its process started (null: not
   * known; +Infinity: none runs). A change re-judges every merc.
   */
  /** The pane has an agent, and nobody can say when it started (setAgentRun null): not the same as not having been told yet. */
  private sinceUnknown = false

  setAgentRun(since: number | null, appStartedAt?: number): void {
    const app = appStartedAt ?? this.appStartedAt
    if (since === null && !this.sinceUnknown) this.dirty = true
    this.sinceUnknown = since === null
    if (since === this.agentSince && app === this.appStartedAt) return
    this.agentSince = since
    this.appStartedAt = app
    this.dirty = true
    // A WAKE OR A NEW PROCESS: a read begun before it judged a process that is not this one.
    this.requestFresh()
  }

  /** The account (config dir) this session's helpers run under; null: the default login. */
  get profile(): string | null {
    return this.owner.profile
  }

  /** The projects folder this session's transcript is read from. */
  get projectsDir(): string {
    return this.root
  }

  /** The record key of one of this session's helpers. */
  private keyOf(agentKey: string): string {
    return questKey({ kind: 'helper', profile: this.owner.profile, sessionId: this.sessionId, nativeId: helperId(agentKey) })
  }

  /** Mark a merc's report as read, for the attempt it is on: the row dims, and stays. Saved. */
  markReportSeen(agentKey: string, shown?: string | null): void {
    agentKey = helperId(agentKey)
    const rec = this.quests.get(this.keyOf(agentKey))
    const stamp = this.stamps.get(agentKey)
    // A ROW READ WITH NO ATTEMPT KNOWN names none: never its file stamp.
    const read = this.mercCache.get(agentKey)
    const attempt = read ? read.attempt : rec?.attemptId ?? (stamp !== undefined ? stampAttempt(stamp) : null)
    // ONLY THE ATTEMPT THAT WAS SHOWN: one that woke since the row
    // was drawn is a newer attempt nobody has read.
    if (shown !== undefined && shown !== attempt) return
    if (!this.quests.markSeen(this.keyOf(agentKey), attempt)) return
    this.dirty = true
    this.saveMercState()
    this.changed()
  }

  /**
   * WHAT YOU READ AND WHAT YOU SWEPT, KEPT ACROSS A RESTART.
   *
   * Both lived in memory, so every quest you had cleared was back in the log
   * after harNES restarted, and every report you had read was unread again.
   * One small file per session, beside the notice index; without a place to
   * keep it (tests), nothing is kept, exactly as before.
   */
  private get mercStateFile(): string | null {
    return this.noticeIndexDir ? path.join(path.dirname(this.noticeIndexDir), 'mercs', `${this.sessionId}.json`) : null
  }

  /**
   * The v1 file, imported into the records ONCE per session. After that the records are the truth and the file is only kept
   * up to date for an older build.
   */
  private async loadMercState(): Promise<void> {
    const file = this.mercStateFile
    if (!file) return
    let text: string
    try {
      text = await fsp.readFile(file, 'utf8')
    } catch (err) {
      // NO FILE: nothing to import, for good. ANY OTHER FAILURE may pass: not
      // marked imported, so a later read tries again.
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') { if (!this.disposed) this.quests.importLegacy(this.sessionId, null, this.owner.profile) }
      else {
        this.legacyLoaded = false
        log.once('warn', `merc-state-read:${file}`, 'merc-state-read-failed', { err: String(err) })
      }
      return
    }
    let d: LegacyMercState | null = null
    try {
      d = JSON.parse(text) as LegacyMercState
    } catch {
      // Read whole and not JSON: written whole by rename, so it never will be. Nothing to import.
    }
    this.legacyKept = keptLegacy(d)
    if (this.disposed) return
    this.quests.importLegacy(this.sessionId, d && (Array.isArray(d.read) || (d.cleared && typeof d.cleared === 'object')) ? d : null, this.owner.profile)
  }

  /**
   * What the v1 file said when it was imported. Written back with whatever the
   * records add, never less: until quests.json has landed, this file may be
   * the only copy of an acknowledgement (first launch: a CLEAR or a seen made
   * before the first save, then a quit or a crash, must not erase the
   * imported ones).
   */
  private legacyKept: { read: string[]; cleared: Record<string, string> } = { read: [], cleared: {} }

  private saveMercState(): void {
    const file = this.mercStateFile
    if (!file || this.disposed) return
    const read: string[] = [...this.legacyKept.read]
    const cleared: Record<string, string> = { ...this.legacyKept.cleared }
    for (const r of this.quests.sessionRecords(this.sessionId, this.owner.profile)) {
      if (r.kind !== 'helper') continue
      if (r.seenAttempt !== null && !read.includes(r.nativeId)) read.push(r.nativeId)
      if (r.clearedAttempt?.startsWith('stamp:')) cleared[r.nativeId] = r.clearedAttempt.slice('stamp:'.length)
    }
    const body = JSON.stringify({ v: 1, read, cleared })
    const temp = `${file}.${process.pid}.tmp`
    void fsp
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fsp.writeFile(temp, body))
      .then(() => fsp.rename(temp, file))
      .catch((err) => log.once('warn', `merc-state:${file}`, 'merc-state-save-failed', { err: String(err) }))
  }

  /**
   * A finished merc's report: what it was asked and what it said, for the
   * attempt the row shows. Never the record itself handed to the OS - that is
   * a multi-megabyte JSON log no application opens, which is what REPORT used
   * to do. `file` is for SHOW RECORD, which reveals it in Finder.
   *
   * EXACT ROWS, NO WINDOW: the attempt's delivery row and its
   * newest text or handback are read by the byte ranges the record's index
   * holds (main/reportIndex), wherever they are; a latest text can sit 10 MB before the end,
   * past any tail window. An index not
   * built yet says so (`status: 'pending'`) and is built off the click; an
   * attempt not found or a row that cannot be read says so (`'not-found'`).
   * "Nothing written" (text null, no status) is said only when the attempt's
   * whole span is indexed and holds no text.
   */
  async readReport(agentKey: string, attempt?: string | null): Promise<ReportRead> {
    const { file, unreadable } = await this.findReport(agentKey)
    // NO RECORD HERE: not "nothing written", it could not be found;
    // a folder that could not be listed is a record that could not be read.
    if (!file) return { text: null, file: null, status: unreadable ? 'unavailable' : 'not-found' }
    return this.reports.read(file, attempt)
  }

  /** Every run of a helper its record holds (main/reportIndex runs). Null: not known now. */
  async helperRuns(agentKey: string): Promise<HelperRun[] | null> {
    const { file } = await this.findReport(agentKey)
    return file ? this.reports.runs(file) : null
  }

  /** This session's report reader, shared by every watcher made for it (main/reportIndex reportReaderFor). */
  private get reports(): ReportReader {
    return reportReaderFor(this.files, this.subagentsDir, { dir: reportDir(this.childDir), slot: noticeScanSlot, slotBytes: 4 * TAIL_BYTES, ...(this.seam ? { seam: this.seam } : {}) })
  }

  /** The helper's record file, if this session holds one (SHOW RECORD; which watcher holds a row). Reads nothing in it. */
  async reportFile(agentKey: string): Promise<string | null> {
    return (await this.findReport(agentKey)).file
  }

  /** The helper's record file; `unreadable` when the folder is there but could not be listed. */
  private async findReport(agentKey: string): Promise<{ file: string | null; unreadable: boolean }> {
    agentKey = helperId(agentKey)
    let name: string | null = null
    try {
      for (const f of await this.files.readdir(this.subagentsDir)) {
        const parsed = parseAgentFilename(f)
        if (parsed && parsed.key === agentKey && parsed.kind === 'transcript') name = f
      }
    } catch (err) {
      return { file: null, unreadable: (err as NodeJS.ErrnoException)?.code !== 'ENOENT' }
    }
    return { file: name ? path.join(this.subagentsDir, name) : null, unreadable: false }
  }

  /** Build or extend a record's index off the click (the shared reader's). */
  buildReport(file: string): Promise<void> {
    return this.reports.build(file)
  }

  /**
   * KEPT CURRENT AS THE RECORD IS FOLLOWED: after each read of a
   * helper's record its index is extended to the same point, off the click;
   * one never built is built (the cold scan builds most: deliveriesBefore).
   */
  private keepReport(file: string): void {
    void this.reports.build(file)
  }

  /**
   * Sweep every FINISHED quest out of this session's log. Running ones stay -
   * the whole point of the log is what is happening, and a control that could
   * hide that would be a control that loses work.
   *
   * Returns how many rows it removed, so the caller can say so.
   */
  /**
   * CLEAR, BY THE ROWS THE LOG SHOWED: each pick names a helper and the attempt
   * its row was drawn on. Only a finished row still on that attempt is swept:
   * one that woke since, or is at work, stays. Returns how many went.
   */
  /**
   * THE STAMPS RE-READ AT THE CLICK: a pick made by a file stamp
   * (a helper with no attempt) goes on only while its files still stat as the
   * row was drawn; one written since is dropped here, whatever the watcher's
   * last read cached. Picks of other sessions pass untouched.
   */
  async checkStamps<P extends { id: string; attempt: string | null; session?: string | null; profile?: string | null; stamp?: string }>(picks: readonly P[]): Promise<P[]> {
    const out: P[] = []
    for (const p of picks) {
      if (p.attempt !== null || p.stamp === undefined || !pickNames(p, this.sessionId, this.owner.profile)) {
        out.push(p)
        continue
      }
      const key = agentKey(p.id) ?? p.id
      const live = await this.liveStamp(key)
      // ITS FILES GONE, DRAWN FROM ITS SAVED RECORD ALONE: nothing to stat; the
      // record's saved stamp is checked against the pick instead (clearPicked).
      if (live === p.stamp || (live === '-|-' && !this.mercCache.has(key))) out.push(p)
    }
    return out
  }

  /** A helper's file stamp as its files stat now (the read's `meta|transcript` form); null when the folder cannot be read. */
  private async liveStamp(key: string): Promise<string | null> {
    const k = helperId(key)
    let names: string[]
    try {
      names = await this.files.readdir(this.subagentsDir)
    } catch {
      return null
    }
    const one = async (kind: 'meta' | 'transcript'): Promise<string> => {
      const name = names.find((f) => {
        const parsed = parseAgentFilename(f)
        return !!parsed && parsed.key === k && parsed.kind === kind
      })
      if (!name) return '-'
      const st = await this.files.stat(path.join(this.subagentsDir, name)).catch(() => null)
      return `${st?.size ?? 0}:${st?.mtimeMs ?? 0}`
    }
    return `${await one('meta')}|${await one('transcript')}`
  }

  clearPicked(picks: ReadonlyArray<{ id: string; attempt: string | null; session?: string | null; profile?: string | null; stamp?: string }>): number {
    let n = 0
    for (const p of picks) {
      // Another session's (or account's) helper with the same id: not this watcher's.
      if (!pickNames(p, this.sessionId, this.owner.profile)) continue
      const key = agentKey(p.id) ?? p.id
      const entry = this.mercCache.get(key)
      if (entry) {
          if (isActiveMerc(entry.merc)) continue
        // NO ATTEMPT KNOWN: only by the file stamp it was drawn at,
        // while its files still match it; a CLEAR token, never an attempt.
        if (entry.attempt === null) {
          if (p.attempt === null && p.stamp !== undefined && p.stamp === entry.stamp && this.quests.clear(this.keyOf(key), stampAttempt(entry.stamp))) n += 1
          continue
        }
        if (entry.attempt !== p.attempt) continue
        if (this.quests.clear(this.keyOf(key), entry.attempt)) n += 1
        continue
      }
      const r = this.quests.get(this.keyOf(key))
      if (!r || r.sessionId !== this.sessionId || isActive(r) || (r.attemptId ?? null) !== p.attempt) continue
      // A FINISHED ROW DRAWN FROM ITS SAVED RECORD ALONE, BY ITS STAMP:
      // the stamp it was last read at, saved with it, must be the pick's.
      if (r.attemptId === null && p.stamp !== undefined) {
        if (savedStamp(r) === p.stamp && this.quests.clear(questKey(r), stampAttempt(p.stamp))) n += 1
        continue
      }
      if (this.quests.clear(questKey(r), r.attemptId)) n += 1
    }
    if (n > 0) {
      this.dirty = true
      this.saveMercState()
      this.changed()
    }
    return n
  }

  /**
   * SEEN, BY THE ROWS THE LOG LISTED long enough while following this pane:
   * the same rule as the shells' (a stop on quit, a session that ended, a lost
   * one moves on; a real failure waits for its result to be opened). Only on
   * the attempt the row was drawn on. Returns how many were marked.
   */
  markListedSeen(picks: ReadonlyArray<{ id: string; attempt: string | null; session?: string | null; profile?: string | null }>): number {
    let n = 0
    for (const p of picks) {
      if (!pickNames(p, this.sessionId, this.owner.profile)) continue
      const key = agentKey(p.id) ?? p.id
      const entry = this.mercCache.get(key)
      const merc = entry?.merc ?? null
      const rec = this.quests.get(this.keyOf(key))
      const attempt = entry ? entry.attempt : rec?.attemptId ?? null
      if (attempt === null || attempt !== p.attempt) continue
      const row = merc ?? (rec ? recordMerc(rec) : null)
      if (!row || !seenOnSight(row)) continue
      if (this.quests.markSeen(this.keyOf(key), attempt)) n += 1
    }
    if (n > 0) {
      this.dirty = true
      this.saveMercState()
      this.changed()
    }
    return n
  }

  clearFinished(): number {
    let n = 0
    for (const [key, entry] of this.mercCache) {
      // At work, or resting between jobs (IDLE): not finished, so not swept.
      if (isActiveMerc(entry.merc)) continue
      // NO ATTEMPT KNOWN: swept by its file stamp, a CLEAR token
      // only (QuestStore.clear never names an attempt by it), so it comes back
      // when its record is written again.
      if (this.quests.clear(this.keyOf(key), entry.attempt ?? stampAttempt(entry.stamp))) n += 1
    }
    // Rows only the record still holds (LOST CONTACT, stopped on quit): swept too.
    for (const r of this.quests.sessionRecords(this.sessionId, this.owner.profile)) {
      if (r.kind !== 'helper' || this.mercCache.has(r.nativeId) || isActive(r)) continue
      if (this.quests.clear(questKey(r), null)) n += 1
    }
    if (n > 0) {
      this.dirty = true
      this.saveMercState()
      this.changed()
    }
    return n
  }

  start(): void {
    this.watchDir(this.projectDir)
    // subagents/ appears lazily; watching its parent lets us notice it being created.
    this.watchDir(path.join(this.projectDir, this.sessionId))
    this.watchDir(this.subagentsDir)
  }

  private watchDir(dir: string): void {
    if (this.disposed) return
    try {
      if (!fs.existsSync(dir)) return
      const w = fs.watch(dir, { persistent: false }, (_event, filename) => {
        if (this.disposed) return
        if (dir === this.subagentsDir) {
          if (filename) this.dirtyMercs.add(String(filename))
          else this.allMercsDirty = true
        }
        // Re-arm: a directory that did not exist at start may exist now.
        if (!this.watchingSubagents && fs.existsSync(this.subagentsDir)) {
          this.watchDir(this.subagentsDir)
        }
        // NOT A PUSH. Nothing new is known yet: readings refresh on the reading tick,
        // which pushes when one has moved. Pushing here resent the old reading to the
        // window, once for every write to any session in this folder.
      })
      w.on('error', () => {})
      this.watchers.push(w)
      if (dir === this.subagentsDir) this.watchingSubagents = true
    } catch (err) {
      // A directory we cannot watch is one we poll on the next read instead -
      // slower and quieter, so worth knowing it happened.
      log.once('warn', `watchdir:${dir}`, 'watch-dir-failed', { dir, err })
    }
  }

  private watchingSubagents = false

  /**
   * Polled every second per pane. Stats are cheap; parsing a 256KB tail plus
   * every merc file is not, so nothing is re-read unless its size/mtime moved.
   */
  async read(): Promise<SessionReading> {
    // ONE READ AT A TIME. Callers share the read in flight, unless it began
    // before a fresh one was asked for (requestFresh: the quit warning, a
    // STANDBY wake): then it is waited out and a new one is taken.
    while (this.inflight && this.inflightSeq < this.freshFrom) await this.inflight.catch(() => {})
    if (this.inflight) return this.inflight
    const seq = ++this.readSeq
    this.inflightSeq = seq
    this.inflight = this.readNow()
      .then((r) => {
        // A WHOLE READ: only then may anyone call this pane's helpers read.
        if (this.helperCoverage() === 'complete') {
          this.okSeq = Math.max(this.okSeq, seq)
          this.retry.ok('')
        // SOMETHING COULD NOT BE READ (not just more pages to go): asked again though nothing on disk moves meanwhile.
        // Only a read that TRIED counts: one that handed back the last reading, its pause not over, would push the next try away for good.
        } else if (this.tried && !this.dirty) this.retry.fail('', Date.now())
        return r
      })
      .finally(() => {
        this.inflight = null
      })
    return this.inflight
  }

  /** The read under way, or the last one, went to the files. */
  private tried = false
  private inflight: Promise<SessionReading> | null = null
  /** Reads begun, the one in flight, the newest that finished whole, and the first a caller may share. */
  private readSeq = 0
  private inflightSeq = 0
  private okSeq = 0
  private freshFrom = 0

  /**
   * ASK FOR A READING TAKEN FROM NOW ON. Returns a ticket: readSince(ticket)
   * is true only once a read that BEGAN after this call has finished, and
   * covered the whole session (helperCoverage complete). A read in flight
   * from before is not shared with anyone after this.
   */
  requestFresh(): number {
    this.freshFrom = this.readSeq + 1
    return this.freshFrom
  }

  readSince(ticket: number): boolean {
    return this.okSeq >= ticket
  }

  /** The conversation was already on disk when this first looked. Null before that look. */
  private pastFound: boolean | null = null

  /**
   * IS THERE A PAST TO READ? A new pane's conversation has no file yet, or only
   * one made after its first look: whatever is in it, harNES was there.
   */
  hasPast(): boolean {
    return this.pastFound === true
  }

  private async readNow(): Promise<SessionReading> {
    this.tried = false
    const [tStat, mercStats] = await Promise.all([
      this.files.stat(this.transcriptPath).catch(() => null),
      this.statMercs(),
    ])
    this.pastFound ??= tStat !== null
    // What a helper's verdict also depends on: the recorded quits.
    const print = `${tStat?.size ?? 0}:${tStat?.mtimeMs ?? 0}:${tStat?.ino ?? 0}|${mercStats.print}|${this.quests.teardowns().map((t) => `${t.at}/${t.gone?.length ?? 0}/${t.unverified?.length ?? 0}/${t.looking === true}`).join(',')}`
    const owed = this.last !== null && this.helperCoverage() !== 'complete' && this.retry.due('', Date.now())
    if (this.last && !this.dirty && !owed && this.last.print === print) {
      // The files have not moved, so only the context figure can have. A figure that
      // arrived from the screen or the statusline never costs a re-parse of the tail.
      const context = this.contextFields()
      const was = this.last.reading
      if (context.contextUsed === was.contextUsed && context.contextWindow === was.contextWindow
        && context.contextInferred === was.contextInferred && context.contextWindowUnknown === was.contextWindowUnknown) return was
      this.last = { print, reading: { ...was, ...context } }
      return this.last.reading
    }
    this.tried = true
    this.dirty = false

    const tailText = await this.tailOf(this.transcriptPath)
    const entries = parseJsonl(tailText)

    // The title lives at the top of a possibly-huge file: read the head once.
    if (!this.headRead) {
      this.headRead = true
      this.headTitle = titleFromEntries(parseJsonl(await this.headOf(this.transcriptPath)))
    }
    // A title refined later in the session will show up in the tail too.
    const tailTitle = titleFromEntries(entries)
    // THE PERMISSION MODE: Claude writes a `permission-mode` line at the top and
    // restates it as the session goes, so the tail usually has the current one.
    // A long quiet stretch can push it out; the top of the file still has it.
    let access = claudeAccess(tailText.split('\n'))
    if (!access && (tStat?.size ?? 0) > TAIL_BYTES) {
      this.headAccess ??= claudeAccess((await this.headOf(this.transcriptPath)).split('\n'))
      access = this.headAccess
    }

    if (!this.windowLoaded) {
      this.windowLoaded = true
      await this.loadWindowEvidence()
    }
    const assistant = latestAssistant(entries)
    // AN ENTRY CLAUDE CODE WROTE ITSELF (an API error) counts zero tokens: what the last real answer held still stands.
    const answered = assistant.model === '<synthetic>' ? latestAssistant(entries.filter((e) => (e['message'] as { model?: unknown } | undefined)?.model !== '<synthetic>')) : assistant
    if (assistant.model) this.context.observeModel(assistant.model)
    const boundary = latestCompactBoundary(entries)
    if (boundary) this.context.observeCompactBoundary(boundary)
    if (answered.usage) this.context.observeUsage(answered.usage)
    // The tail restates old usage on every parse. The statusline outranks it, so the
    // figure must not fall back to the transcript's for a tick each time a file moves.
    if (this.statusline) this.context.observeStatusline(this.statusline.used, this.statusline.size)
    this.saveWindowEvidence()

    if (!this.legacyLoaded) {
      this.legacyLoaded = true
      await this.loadMercState()
    }
    // EVERY HELPER RECORD IN THE PARENT, from where the last read stopped: a
    // finish notice is never left to a tail that may not reach it.
    await this.followParent(tStat)
    const mercs = await this.readMercs(mercStats.files)

    const reading: SessionReading = {
      title: tailTitle ?? this.headTitle,
      model: assistant.model,
      effort: assistant.effort,
      stopReason: assistant.stopReason,
      lastTurnId: assistant.uuid,
      tasksCompleted: completedTurns(entries),
      lastHumanAt: lastHumanPromptAt(entries),
      lastRequestAt: assistant.at,
      fiveMinuteCache: writesFiveMinuteCache(assistant.usage),
      promptCache: usesPromptCache(assistant.usage),
      lastWakeAt: lastWakeAt(entries),
      // A tail with no word of the conversation in it changes nothing.
      turn: newestTurn(entries) ?? this.last?.reading.turn ?? null,
      mercs,
      access,
      ...this.contextFields(),
    }
    this.last = { print, reading }
    return reading
  }

  private contextFields(): Pick<SessionReading, 'contextUsed' | 'contextWindow' | 'contextInferred' | 'contextWindowUnknown'> {
    return {
      contextUsed: this.context.snapshot()?.used ?? null,
      contextWindow: this.context.contextWindow,
      contextInferred: !this.context.isWindowKnown,
      ...(this.context.windowUnknown ? { contextWindowUnknown: true } : {}),
    }
  }

  /** Where this session's window evidence is kept between runs (core/context WindowEvidence). */
  private get windowFile(): string | null {
    return this.noticeIndexDir ? path.join(path.dirname(this.noticeIndexDir), 'context', `${this.sessionId}.json`) : null
  }

  private windowSaved = ''

  private async loadWindowEvidence(): Promise<void> {
    const file = this.windowFile
    if (!file) return
    try {
      const raw: unknown = JSON.parse(await fsp.readFile(file, 'utf8'))
      if (isWindowEvidence(raw)) {
        this.context.seed(raw)
        this.windowSaved = JSON.stringify(this.context.evidence())
      }
    } catch {
      // None kept yet.
    }
  }

  private saveWindowEvidence(): void {
    const file = this.windowFile
    if (!file) return
    const body = JSON.stringify(this.context.evidence())
    if (body === this.windowSaved) return
    this.windowSaved = body
    const temp = `${file}.${process.pid}.tmp`
    void fsp
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fsp.writeFile(temp, body))
      .then(() => fsp.rename(temp, file))
      .catch((err) => log.once('warn', `window-evidence:${file}`, 'window-evidence-save-failed', { err: String(err) }))
  }

  /** Every file under subagents/ with its size and mtime, in one parallel pass. */
  private async statMercs(): Promise<{ print: string; files: Map<string, string> }> {
    const files = new Map<string, string>()
    let names: string[]
    try {
      names = await this.files.readdir(this.subagentsDir)
      this.complete = true
    } catch (err) {
      // Not created yet - this session has loaded nobody. That is a whole read;
      // a folder that is there and cannot be read is not.
      this.complete = (err as NodeJS.ErrnoException)?.code === 'ENOENT'
      return { print: this.complete ? '' : '?', files }
    }
    // ONLY WHAT MIGHT HAVE MOVED. This runs every second per pane, and a session
    // keeps every subagent it ever hired, so statting them all cost more each day.
    // New files, recently written ones and ones the folder watch named are looked at
    // now; the rest are reconciled now and then, in case a watch event was lost.
    const now = Date.now()
    const known = this.mercStats
    for (const n of [...known.keys()]) if (!names.includes(n)) known.delete(n)
    const due = names.filter((n) => {
      const k = known.get(n)
      return !k || this.dirtyMercs.has(n) || this.allMercsDirty
        || now - k.mtimeMs < MERC_ACTIVE_MS || now - k.checkedAt >= MERC_RECONCILE_MS || now < k.checkedAt
    })
    this.dirtyMercs.clear()
    this.allMercsDirty = false
    await Promise.all(due.map(async (n) => {
      const st = await this.files.stat(path.join(this.subagentsDir, n)).catch(() => null)
      known.set(n, { size: st?.size ?? 0, mtimeMs: st?.mtimeMs ?? 0, checkedAt: now, exists: st !== null })
    }))
    const stats = names.map((n) => known.get(n)!)
    names.forEach((n, i) => files.set(n, `${stats[i]!.size}:${stats[i]!.mtimeMs}`))
    // NO CLOCK IN THE PRINT. Silence is not an end (core/subagents
    // helperVerdict): a row only changes when a byte, a notice or the pane's
    // process does.
    return { print: [...files].map(([n, v]) => `${n}=${v}`).join(','), files }
  }

  /** Exact context from harNES's own per-pane statusline. Outranks inference. */
  observeStatusline(usedPercentage: number, windowSize: number): void {
    this.statusline = { used: usedPercentage, size: windowSize }
    this.context.observeStatusline(usedPercentage, windowSize)
  }

  /**
   * The figure the agent printed on its own status line, for every pane that
   * has no harNES statusline - which is every pane not running under an auth
   * profile. See core/context contextPercentFromScreen.
   */
  observeScreenPercent(pct: number): void {
    this.context.observeScreenPercent(pct)
  }

  /**
   * THE PARENT TRANSCRIPT, FOLLOWED FROM A COMPLETE-LINE CURSOR.
   *
   * Every helper record the parent holds (core/subagents parentRecords) is read
   * once: a first scan from the saved checkpoint (or the top), then each read
   * from where the last one stopped, however much was written between. A burst
   * or a compaction of more than the 256 KiB tail used to bury a finish notice
   * the tail never reached. A file that is replaced or cut short starts over.
   */
  private async followParent(tStat: SourceStat | null): Promise<void> {
    const file = this.transcriptPath
    if (!tStat) {
      // No transcript yet: nothing to have missed. One that cannot be read is not a whole read.
      this.parentComplete = !(await this.files.exists(file).catch(() => true))
      this.parentFailed = !this.parentComplete
      return
    }
    const dir = this.noticeIndexDir
    if (!this.parentLoaded) {
      this.parentLoaded = true
      const saved = dir ? await loadNoticeIndex(dir, file, this.seam) : null
      if (saved) {
        this.parent = saved.facts
        // Facts saved before notices were kept per call: from here on they are.
        this.parent.noticesByCall ??= {}
        this.parentCursor = { through: saved.through, dev: saved.id?.dev ?? tStat.dev, ino: saved.id?.ino ?? tStat.ino }
      }
    }
    let c = this.parentCursor
    // REWRITTEN IN PLACE: same file, at least as long, but the bytes before the
    // cursor are not the ones read. Checked whenever the file was written since
    // the last check, so a rewrite that keeps the size is caught too.
    let rewritten = false
    if (c && c.dev === tStat.dev && c.ino === tStat.ino && tStat.size >= c.through && c.mtimeMs !== tStat.mtimeMs) {
      const now = await printVia(this.files, file, c.through)
      if (!now) {
        this.parentComplete = false
        this.parentFailed = true
        return
      }
      if (c.print != null && now.print !== c.print) rewritten = true
      else this.parentCursor = c = { ...c, print: now.print, mtimeMs: tStat.mtimeMs }
    }
    if (c && (rewritten || c.dev !== tStat.dev || c.ino !== tStat.ino || tStat.size < c.through)) {
      log.info('helper-parent-reindex', { session: this.sessionId, was: c.through, size: tStat.size })
      this.parent = emptyParentFacts()
      this.teamVersion += 1
      this.parentCursor = null
      this.dirty = true
      c = null
    }
    const from = c?.through ?? 0
    if (tStat.size <= from) {
      this.parentCursor = c ?? { through: from, dev: tStat.dev, ino: tStat.ino, print: null, mtimeMs: tStat.mtimeMs }
      this.parentComplete = true
      return
    }
    const big = tStat.size - from > TAIL_BYTES
    const visit = (line: string): void => {
      const rec = parentRecords(line)
      // A team event or a SendMessage moves every helper's print (teamVersion): either can change a verdict.
      if (foldParentRecords(this.parent, rec) && (rec.team.length || rec.stop || rec.sends?.length)) this.teamVersion += 1
    }
    // A PAGE AT A TIME when there is much to read; a live tail in one go.
    let limit = big ? PAGING.parentBytes : undefined
    let read = await scanRecords(file, visit, from, { slot: big, files: this.seam, ...(limit !== undefined ? { limit } : {}) })
    // One line longer than a page: read it whole rather than never.
    if (read && read.end === from && limit !== undefined && read.size > from + limit) {
      limit = undefined
      read = await scanRecords(file, visit, from, { slot: true, files: this.seam })
    }
    if (read === null) {
      this.parentComplete = false
      this.parentFailed = true
      return
    }
    if (read.id.dev !== tStat.dev || read.id.ino !== tStat.ino || (c !== null && read.size < from)) {
      // REPLACED BETWEEN THE LOOK AND THE READ: what was folded is another file's. Start over.
      log.info('helper-parent-reindex', { session: this.sessionId, was: from, size: read.size })
      this.parent = emptyParentFacts()
      this.teamVersion += 1
      this.parentCursor = null
      this.parentComplete = false
      this.dirty = true
      return
    }
    const end = read.end
    // The print of the bytes folded, as the read took them; a seam that does not give one is checked next pass.
    const readPrint = read.id.printAt === end ? read.id.print ?? null : null
    this.parentCursor = { through: end, dev: read.id.dev, ino: read.id.ino, print: readPrint, mtimeMs: readPrint !== null ? tStat.mtimeMs : -1 }
    // MORE PAGES TO GO: not a whole read yet, and the next pass carries on even if nothing moves.
    const more = limit !== undefined && from + limit < read.size
    this.parentComplete = !more
    this.parentFailed = false
    if (more) this.dirty = true
    const now = Date.now()
    if (dir && end > from && (big || now - this.parentSavedAt >= INDEX_SAVE_MS)) {
      this.parentSavedAt = now
      await saveNoticeIndex(dir, file, { through: end, facts: this.parent }, read.id, this.seam)
        .catch((err) => log.once('warn', `notice-index:${file}`, 'notice-index-save-failed', { err: String(err) }))
    }
  }

  /** Where one helper's facts are kept between runs: beside the notice index. */
  private get childDir(): string | null {
    return this.noticeIndexDir ? path.join(path.dirname(this.noticeIndexDir), 'helpers') : null
  }

  /**
   * ONE HELPER'S OWN RECORD, REDUCED (core/subagents AgentFacts), read from
   * where it was last read. Cold (no reading in memory, no checkpoint) it is
   * read back from the end until its newest answer is found, however large the
   * lines after it: one image result is over a megabyte, and a tail full of
   * them left a helper at STARTING after a restore (B3). Null if it cannot be read.
   */
  private async childFacts(key: string, file: string): Promise<ChildState | null> {
    let st: SourceStat | null
    try {
      st = await this.files.stat(file)
    } catch {
      return null
    }
    if (!st) return null
    let c = this.children.get(key)
    if (c && (c.dev !== st.dev || c.ino !== st.ino || st.size < c.through)) c = undefined
    const dir = this.childDir
    if (!c && dir) {
      const saved = await loadChildFacts(dir, file, this.seam)
      // A CHECKPOINT SAVED BEFORE ROUND 12 does not say whether its count is whole: read again.
      if (saved && typeof saved.facts.tokensWhole === 'boolean' && saved.id.dev === st.dev && saved.id.ino === st.ino && st.size >= saved.through) {
        c = { through: saved.through, dev: saved.id.dev, ino: saved.id.ino, facts: saved.facts.facts, sawAssistant: saved.facts.sawAssistant, tokensWhole: saved.facts.tokensWhole, savedAt: Date.now() }
      }
    }
    try {
      if (!c) {
        c = await this.recoverChild(file, st)
        if (dir) {
          await saveChildFacts(dir, file, c.through, { facts: c.facts, sawAssistant: c.sawAssistant, tokensWhole: c.tokensWhole }, { dev: c.dev, ino: c.ino, ...(c.print !== undefined ? { print: c.print, printAt: c.through } : {}) }, this.seam)
            .catch((err) => log.once('warn', `helper-facts:${file}`, 'helper-facts-save-failed', { err: String(err) }))
        }
      } else if (st.size > c.through) {
        const from = c.through
        let facts = c.facts
        const release = st.size - from > 4 * TAIL_BYTES ? await noticeScanSlot() : null
        try {
          const read = await this.files.linesFrom(file, from, (line) => {
            const e = parseLine(line)
            if (e) facts = foldAgentEntries(facts, [e])
          })
          // ANOTHER FILE UNDER THE SAME NAME since the look: its lines are not this record's. Read it afresh next pass.
          if (read.id.dev !== c.dev || read.id.ino !== c.ino || read.size < from) {
            this.children.delete(key)
            return null
          }
          c = { ...c, through: read.end, facts, sawAssistant: c.sawAssistant || facts.last !== null, print: read.id.printAt === read.end ? read.id.print ?? null : undefined }
        } finally {
          release?.()
        }
        const now = Date.now()
        if (dir && c.through > from && now - c.savedAt >= INDEX_SAVE_MS) {
          c.savedAt = now
          await saveChildFacts(dir, file, c.through, { facts: c.facts, sawAssistant: c.sawAssistant, tokensWhole: c.tokensWhole }, { dev: c.dev, ino: c.ino, ...(c.print !== undefined ? { print: c.print, printAt: c.through } : {}) }, this.seam)
            .catch((err) => log.once('warn', `helper-facts:${file}`, 'helper-facts-save-failed', { err: String(err) }))
        }
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') log.once('warn', `helper-read:${file}`, 'helper-read-failed', { file, err: String(err) })
      return null
    }
    this.children.set(key, c)
    return c
  }

  /**
   * THE DELIVERIES BEFORE A TAIL READ: every line from the
   * record's first up to `end` (where the tail's first whole line starts)
   * is looked at for a delivery, nothing else, so the attempt's identity is
   * the whole record's whatever part was read in full (core/subagents
   * AgentFacts.firstWake). Lines that cannot be one are skipped unparsed.
   * The bytes must be this file's (the identity the tail was read through);
   * another file under the name since is an error, tried again later.
   */
  private async deliveriesBefore(file: string, end: number, id: { dev: number; ino: number }, head: Buffer): Promise<AgentFacts | null> {
    const facts = emptyAgentFacts(true)
    if (end <= 0) return facts
    const entries: Record<string, unknown>[] = []
    // THE SAME PASS INDEXES WHERE EACH ATTEMPT IS ASKED AND ANSWERED (main/reportIndex).
    const index = new IndexBuilder()
    // ITS PRINT FROM THE BYTES THIS PASS READ, never taken after.
    const taker = PrintTaker.fresh()
    let carryAt = 0
    const release = end > 4 * TAIL_BYTES ? await noticeScanSlot() : null
    try {
      // BY RANGE, LOOKED AT AS BYTES: a line is decoded only if it can be a
      // delivery (a user row that carries no tool result) or an answer (an
      // assistant row with text or a handback call); tool results are nearly
      // all of a large record's bytes.
      let pos = 0
      let carry: Buffer = Buffer.alloc(0)
      while (pos < end) {
        const r = await this.files.readRange(file, pos, Math.min(end, pos + DELIVERY_CHUNK))
        if (!r || r.bytes.length === 0) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
        if (r.stat.dev !== id.dev || r.stat.ino !== id.ino) throw Object.assign(new Error('replaced while read'), { code: 'ECHANGED' })
        // THE HEAD THE PRINT CERTIFIED: the scan's first bytes must
        // be those read for the print before it, or the file was rewritten
        // between the two, and the read is done again (recoverChild).
        if (pos === 0) {
          const n = Math.min(head.length, r.bytes.length)
          if (!r.bytes.subarray(0, n).equals(head.subarray(0, n))) return null
        }
        pos += r.bytes.length
        const chunk = carry.length ? Buffer.concat([carry, r.bytes]) : r.bytes
        let at = 0
        for (;;) {
          const nl = chunk.indexOf(0x0a, at)
          if (nl < 0) break
          const line = chunk.subarray(at, nl)
          const lineAt = carryAt + at
          at = nl + 1
          // A HELPER IT RAN CAME BACK (core/subagents AgentFacts.returned): a tool result, which nothing else here wants.
          if (line.includes('"tool_use_id"') && ((line.includes('"toolUseResult"') && line.includes('"agentId"')) || line.includes(DIED_WAITED_FOR) || line.includes('"inlineHandback"'))) {
            const e = parseLine(line.toString('utf8'))
            const back = e ? foregroundResult(e as Record<string, unknown>) : null
            if (back) noteReturned(facts, back)
          }
          if (!IndexBuilder.wants(line)) continue
          const e = parseLine(line.toString('utf8'))
          if (!e) continue
          index.take(line, lineAt, e)
          if (e['type'] === 'user') entries.push(e)
        }
        taker.push(chunk.subarray(0, at))
        carry = Buffer.from(chunk.subarray(at))
        carryAt += at
      }
    } finally {
      release?.()
    }
    if (carryAt > 0) this.reports.seed(file, { index: index.index, through: carryAt, dev: id.dev, ino: id.ino, print: taker.print() })
    return foldDeliveries(facts, entries)
  }

  /** Read a record back from its end until its newest answer, its first line, or RECOVER_MAX_BYTES. */
  private async recoverChild(file: string, _st: SourceStat): Promise<ChildState> {
    // REWRITTEN IN PLACE WHILE READ: the read-time print is taken
    // before the scan of what precedes the tail and checked after it; on a
    // change the whole read is done again, a bounded number of times. Past
    // that it is an error: the helper is read from its parent alone (weak),
    // its attempt not known, no CLEAR or RESULT offered.
    for (let i = 0; i < RECOVER_TRIES; i++) {
      const c = this.seam ? await this.recoverChildVia(this.seam, file) : await this.recoverChildOnce(file)
      if (c) return c
    }
    throw Object.assign(new Error('rewritten while read'), { code: 'ECHANGED' })
  }

  /** One cold read (recoverChild); null when the file changed under it. */
  private async recoverChildOnce(file: string): Promise<ChildState | null> {
    let window = TAIL_BYTES
    let handle: fsp.FileHandle | null = null
    try {
      handle = await fsp.open(file, 'r')
      // THE DESCRIPTOR'S OWN SIZE AND IDENTITY: the facts are this file's, whatever the path names later.
      const st = await handle.stat()
      const size = st.size
      for (;;) {
        const start = Math.max(0, size - window)
        const buf = Buffer.alloc(size - start)
        const { bytesRead } = await handle.read(buf, 0, buf.length, start)
        const got = buf.subarray(0, bytesRead)
        const lastNl = got.lastIndexOf(0x0a)
        const firstNl = start > 0 ? got.indexOf(0x0a) : -1
        const from = start > 0 ? firstNl + 1 : 0
        const through = lastNl >= 0 ? start + lastNl + 1 : start
        const entries = from > 0 && firstNl < 0
          ? []
          : got.subarray(from, Math.max(from, lastNl + 1)).toString('utf8').split('\n').map(parseLine).filter((e): e is Record<string, unknown> => e !== null)
        const answered = entries.some((e) => e['type'] === 'assistant')
        if (answered || start === 0 || window >= RECOVER_MAX_BYTES) {
          const at = start === 0 && lastNl < 0 ? 0 : through
          // THE READ-TIME PRINT, from the descriptor the facts were read
          // through, BEFORE the scan, with the tail's own last
          // bytes checked against it: a rewrite after the tail read is seen.
          const print = at > 0 ? await printOf(handle, at) : null
          if (at > 0 && !(await sameTail(handle, got, start, at))) return null
          const headBuf = Buffer.alloc(Math.min(at, TAIL_CHECK_BYTES))
          const headRead = (await handle.read(headBuf, 0, headBuf.length, 0)).bytesRead
          const before = await this.deliveriesBefore(file, start + from, st, headBuf.subarray(0, headRead))
          if (!before) return null
          const facts = foldAgentEntries(before, entries)
          let sawAssistant = facts.last !== null
          if (!sawAssistant && start > 0) {
            // Nothing said in what was read back: has it ever answered? Its first answer is near the top.
            const head = await readHead(file, HAS_OUTPUT_HEAD_BYTES)
            sawAssistant = parseJsonl(head.slice(0, Math.max(0, head.lastIndexOf('\n')))).some((e) => e.type === 'assistant')
          }
          // Validated before it is published: the same print after the scan.
          if (at > 0 && (await printOf(handle, at)) !== print) return null
          return { through: at, dev: st.dev, ino: st.ino, facts, sawAssistant, tokensWhole: start === 0, savedAt: Date.now(), print }
        }
        window *= 4
      }
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  /**
   * recoverChild through a seam: the same read back from the end, by range
   * reads that must all come from one file (the first read's identity and
   * size); another file under the name since is an error, tried again later.
   */
  private async recoverChildVia(files: WatcherFiles, file: string): Promise<ChildState | null> {
    let window = TAIL_BYTES
    const first = await files.stat(file)
    if (!first) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
    const size = first.size
    for (;;) {
      const start = Math.max(0, size - window)
      const r = await files.readRange(file, start, size)
      if (!r) throw Object.assign(new Error('not there'), { code: 'ENOENT' })
      if (r.stat.dev !== first.dev || r.stat.ino !== first.ino) throw Object.assign(new Error('replaced while read'), { code: 'ECHANGED' })
      const got = r.bytes
      const lastNl = got.lastIndexOf(0x0a)
      const firstNl = start > 0 ? got.indexOf(0x0a) : -1
      const from = start > 0 ? firstNl + 1 : 0
      const through = lastNl >= 0 ? start + lastNl + 1 : start
      const entries = from > 0 && firstNl < 0
        ? []
        : got.subarray(from, Math.max(from, lastNl + 1)).toString('utf8').split('\n').map(parseLine).filter((e): e is Record<string, unknown> => e !== null)
      const answered = entries.some((e) => e['type'] === 'assistant')
      if (answered || start === 0 || window >= RECOVER_MAX_BYTES) {
        const at = start === 0 && lastNl < 0 ? 0 : through
        // The print before the scan, checked after it, as recoverChildOnce.
        const p = at > 0 ? await printVia(files, file, at) : null
        const print = p && p.stat.dev === first.dev && p.stat.ino === first.ino ? p.print : null
        if (at > 0) {
          const again = await files.readRange(file, Math.max(start, at - TAIL_CHECK_BYTES), at)
          if (!again || again.stat.dev !== first.dev || again.stat.ino !== first.ino || !again.bytes.equals(got.subarray(Math.max(start, at - TAIL_CHECK_BYTES) - start, at - start))) return null
        }
        const headR = at > 0 ? await files.readRange(file, 0, Math.min(at, TAIL_CHECK_BYTES)) : null
        if (headR && (headR.stat.dev !== first.dev || headR.stat.ino !== first.ino)) return null
        const before = await this.deliveriesBefore(file, start + from, first, headR?.bytes ?? Buffer.alloc(0))
        if (!before) return null
        const facts = foldAgentEntries(before, entries)
        let sawAssistant = facts.last !== null
        if (!sawAssistant && start > 0) {
          const head = await this.headOf(file, HAS_OUTPUT_HEAD_BYTES)
          sawAssistant = parseJsonl(head.slice(0, Math.max(0, head.lastIndexOf('\n')))).some((e) => e.type === 'assistant')
        }
        if (at > 0) {
          const q = await printVia(files, file, at)
          if (!q || q.stat.dev !== first.dev || q.stat.ino !== first.ino || q.print !== print) return null
        }
        return { through: at, dev: first.dev, ino: first.ino, facts, sawAssistant, tokensWhole: start === 0, savedAt: Date.now(), print }
      }
      window *= 4
    }
  }

  /** Foreground results other helpers' records hold, by the helper that came back (AgentFacts.returned). */
  private returned = new Map<string, HelperNotice>()

  /** The call that launched each helper, by its meta.json: an answer that names only the call is that helper's (DIED_WAITED_FOR). */
  private callOf = new Map<string, string>()

  /** Every notice about one helper: the parent's (core/subagents noticeCandidates), and the result another helper got from it. */
  private noticesOf(key: string): HelperNotice[] {
    const call = this.callOf.get(key)
    const out: HelperNotice[] = []
    for (const k of call ? [key, callKey(call)] : [key]) {
      const back = this.returned.get(k)
      for (const n of [...noticeCandidates(this.parent, k), ...(back ? [back] : [])]) if (!out.some((x) => x.event === n.event)) out.push(n)
    }
    return out
  }

  private async readMercs(stats: Map<string, string>): Promise<Mercenary[]> {
    // Pair each agent's meta with its transcript under one key.
    const byKey = new Map<string, { meta?: AgentFile; transcript?: AgentFile }>()
    for (const f of stats.keys()) {
      const parsed = parseAgentFilename(f)
      if (!parsed) continue
      const slot = byKey.get(parsed.key) ?? {}
      if (parsed.kind === 'meta') slot.meta = parsed
      else slot.transcript = parsed
      byKey.set(parsed.key, slot)
    }
    // A HELPER THE PARENT LAUNCHED IS ONE, files or not: its record appears a
    // moment after the launch, and a sidecar that never does must not hide it.
    for (const key of Object.keys(this.parent.launches)) if (!byKey.has(key)) byKey.set(key, {})

    // NOTHING TO READ, but records of this session may still be owed an answer.
    if (byKey.size === 0) {
      this.childrenOk = true
      return this.quests.sessionRecords(this.sessionId, this.owner.profile).length ? sortMercs(this.settleRecords([])) : []
    }

    const teardowns = this.quests.teardowns()
    const teardownPrint = teardowns.map((t) => `${t.at}/${t.gone?.length ?? 0}/${t.unverified?.length ?? 0}/${t.looking === true}`).join(',')
    let childrenOk = true
    const readOne = async (key: string, slot: { meta?: AgentFile; transcript?: AgentFile }): Promise<MercEntry | null> => {
      const launch = this.parent.launches[key] ?? null
      const notice = this.parent.notices[key] ?? null
      const metaName = slot.meta ? `agent-${slot.meta.agentId}.meta.json` : null
      const transcriptName = slot.transcript ? `agent-${slot.transcript.agentId}.jsonl` : null
      // NO FILES AT ALL: a launch is shown while its process can still be
      // starting it, or once a notice says how it ended. Older than that, its
      // files are gone and nothing about it can be proved: no row, not DONE.
      if (!metaName && !transcriptName && !notice) {
        const since = this.agentSince
        if (!launch || launch.at === null || since === null || !Number.isFinite(since) || launch.at < since) return null
      }
      const metaStat = metaName ? stats.get(metaName) ?? null : null
      const transcriptStat = transcriptName ? stats.get(transcriptName) ?? null : null
      // The legacy file stamp: what a package-1 seen or CLEAR was bound to.
      const stamp = `${metaStat ?? '-'}|${transcriptStat ?? '-'}`
      this.stamps.set(key, stamp)
      const rec = this.quests.get(this.keyOf(key))
      const parsedFile = slot.meta ?? slot.transcript ?? (launch ? parseAgentFilename(`agent-${launch.agentId}.jsonl`) : null)
      if (!parsedFile) return null
      // WHEN ITS HOST STARTED IS NOT KNOWN (typed in, no session record to say): one harNES has never seen at work,
      // its last sign of life more than a day old, was over before this agent. A new line of its own says otherwise.
      const lastSign = Number(transcriptStat?.split(':')[1] ?? NaN)
      const since = this.agentSince ?? (this.sinceUnknown && rec?.extra?.['sawWork'] !== true && Number.isFinite(lastSign) && Date.now() - lastSign > QUEST_FRESH_MS ? Number.POSITIVE_INFINITY : null)
      const cached = this.mercCache.get(key)
      // THE CALLS THIS HELPER'S NOTICES MAY NAME (core/subagents linkedCalls),
      // by its id and by the name it was launched or written under.
      const metaNameGuess = launch?.name ?? null
      const linked = linkedCalls(this.parent, key, metaNameGuess)
      // Every input of the verdict, and nothing else: no clock. Silence changes nothing.
      // The launch by its call and time, so a relaunch alone is a new print.
      const print = [
        metaStat ?? '-',
        transcriptStat ?? '-',
        // Its delivery too: a notice read queued and then delivered is a new receipt.
        this.noticesOf(key).map((n) => `${n.event}@${n.at ?? ''}~${n.deliveredAt ?? ''}`).join(','),
        `t${this.teamVersion}`,
        launch ? `L${launch.toolUseId ?? ''}@${launch.at ?? ''}` : '',
        linked.join(','),
        `${since}`,
        teardownPrint,
        rec?.seenAttempt ?? '',
        rec?.clearedAttempt ?? '',
      ].join('|')
      if (cached && cached.print === print) return cached

      // A FAILED READ IS NOT AN EMPTY FILE: the row then stands on its record, and is asked again on the next look.
      let metaFailed = false
      const metaText = metaName ? await this.files.readText(path.join(this.subagentsDir, metaName)).catch(() => { metaFailed = true; return '' }) : ''
      if (metaFailed) childrenOk = false
      const meta = parseMetaText(metaText)
      if (meta.toolUseId) this.callOf.set(key, meta.toolUseId)
      const child = transcriptName ? await this.childFacts(key, path.join(this.subagentsDir, transcriptName)) : null
      if (transcriptName && !child) childrenOk = false
      if (transcriptName && !child) this.unreadKeys.add(key)
      else this.unreadKeys.delete(key)
      // RESULT's index follows the record off the click (keepReport).
      if (child && transcriptName) this.keepReport(path.join(this.subagentsDir, transcriptName))
      // A COUNT FROM THE TAIL ONLY IS NO TOTAL: none is published.
      const activity = child ? { ...activityFromFacts(child.facts), ...(child.tokensWhole ? {} : { tokens: 0 }) } : null
      const teammate = isTeammate(meta) || launch?.teammate === true || rec?.extra?.['teammate'] === true
      const name = meta.name ?? launch?.name ?? parsedFile.fileName
      // THIS LAUNCH'S word by name, never an earlier or later helper's of the same name (core/subagents teamFor).
      const teamNow = teamFor(this.parent, key, name)
      const linkedNow = name && name !== metaNameGuess ? linkedCalls(this.parent, key, name) : linked
      const mtimeMs = Number(transcriptStat?.split(':')[1] ?? NaN)
      const lastWriteMs = Number.isFinite(mtimeMs) ? mtimeMs : null
      const metaWritten = Number(metaStat?.split(':')[1] ?? NaN)
      const verdict = helperVerdict({
        teammate,
        hasOutput: child?.sawAssistant === true || cached?.hasOutput === true,
        activity,
        notice,
        // Every notice per call: the verdict chooses after binding.
        notices: this.noticesOf(key),
        idle: teamNow?.idle ?? null,
        shutdown: teamNow?.shutdown ?? null,
        metaFinished: meta.finished,
        metaWrittenMs: Number.isFinite(metaWritten) ? metaWritten : null,
        lastWriteMs,
        agentSince: since,
        launchToolUseId: launch?.toolUseId ?? null,
        metaToolUseId: meta.toolUseId ?? null,
        launchAt: launch ? launch.at : null,
        linkedToolUseIds: linkedNow,
        recordKey: this.keyOf(key),
        sessionId: this.sessionId,
      }, teardowns)
      // NO DELIVERY READ, NO NAME: null, live and saved alike. The
      // file stamp is a migration key for package-1 marks (`legacy` below),
      // never an attempt's name: a row drawn from the record must not offer
      // CLEAR or RESULT on it.
      const attempt = transcriptName !== null && !child ? null : verdict.attempt
      // THE LIVENESS LOG (main/liveness): a helper at work last read, now
      // settled by its process (its parent started after its last write), is
      // a correction. The verdict itself is the watcher's, as it was; helpers
      // have no silence deadline and no process kill.
      if (cached && verdict.by === 'process' && verdict.state !== cached.verdict.state
        && (cached.verdict.state === 'starting' || cached.verdict.state === 'working' || cached.verdict.state === 'waiting' || cached.verdict.state === 'idle')) {
        logCorrection({
          at: Date.now(), pane: this.owner.paneId, quest: parsedFile.agentId, attempt, kind: 'merc',
          from: cached.verdict.state, evidence: 'process-restarted', samples: 1, to: verdict.state,
        })
      }
      const legacy = stampAttempt(stamp)
      // ITS FIRST ATTEMPT'S FORMER NAME: the launch prompt's uuid.
      // ITS FIRST ATTEMPT'S ROUND 10 NAME: its launch call, by the parent's or the meta's id.
      // An alias only, for marks saved then: never a name.
      const formerly = activity && activity.laterWakeId === undefined && activity.firstWakeId
        ? [...new Set([launch?.toolUseId, meta.toolUseId].filter((x): x is string => typeof x === 'string' && x.length > 0))].map((id) => `tool:${id}`)
        : []
      const seen = rec?.seenAttempt != null && (rec.seenAttempt === attempt || rec.seenAttempt === legacy || formerly.includes(rec.seenAttempt) || rec.seenAttempt === LEGACY_SEEN)
      const label = meta.description ?? meta.name ?? launch?.title ?? labelFor(meta, parsedFile)
      // A tail that happens to hold no turn must not take back the model an earlier read learned.
      const activityShown = activity ? { ...activity, model: activity.model ?? cached?.merc.model ?? null, effort: activity.effort ?? cached?.merc.effort ?? null } : null
      const merc: Mercenary = {
        ...helperMerc({
          agentId: parsedFile.agentId,
          label,
          meta,
          verdict,
          activity: activityShown,
          lastWriteMs,
          read: seen,
          // ITS START: its launch call, else its own launch row (a fork's parent may
          // hold no launch line); never a copied row's time, which is the parent's.
          // THE CURRENT ASSIGNMENT'S START: a helper woken again (a later delivery) runs the
          // quest log's clock from that wake, not from its first launch.
          startedAt: activity && activity.laterWakeId !== undefined && activity.wakeAt != null ? activity.wakeAt : launch?.at ?? activity?.firstWakeAt ?? null,
        }),
        attempt,
        session: this.sessionId,
        profile: this.owner.profile,
        // A COUNT THAT IS NOT THE WHOLE RECORD'S is hidden, and so is any sum with it.
        ...(!child || !child.tokensWhole ? { tokensHidden: true } : {}),
        // NO ATTEMPT, FINISHED: CLEAR goes by the file stamp.
        ...(attempt === null ? { clearStamp: stamp } : {}),
      }
      const weak = (!this.complete && !metaName && !transcriptName) || (transcriptName !== null && !child) || metaFailed
      // ITS OWN RECORD COULD NOT BE READ (an error, or rewritten under every try), or
      // NO DELIVERY READ YET: its attempt is not known, so none is drawn (no CLEAR, no RESULT); `attempt` is null.
      const entry: MercEntry = { print, stamp, merc, attempt, verdict, hasOutput: child?.sawAssistant === true || cached?.hasOutput === true, lastWriteMs, ...(weak ? { weak } : {}), ...(formerly.length ? { formerly } : {}), ...(teammate ? { teammate } : {}), named: (meta.description ?? meta.name ?? launch?.title ?? null) !== null, aliveAt: workedAt(verdict, activity, launch?.at ?? null) }
      // What a failed look gave is not kept: the same files are read again.
      if (metaFailed || (transcriptName !== null && !child)) this.mercCache.delete(key)
      else this.mercCache.set(key, entry)
      return entry
    }

    const out = await Promise.all([...byKey].map(([k, slot]) => readOne(k, slot)))
    // WHAT ONE HELPER'S RECORD SAYS OF ANOTHER: a helper that ran one in the foreground holds its
    // result. Known only once every record is read, so those it is news for are settled again, in this same pass.
    const back = new Map<string, HelperNotice>()
    for (const c of this.children.values()) {
      for (const n of Object.values(c.facts.returned ?? {})) {
        const was = back.get(n.key)
        if (!was || (n.at ?? 0) > (was.at ?? 0)) back.set(n.key, n)
      }
    }
    const byCall = new Map([...this.callOf].map(([k, call]) => [callKey(call), k]))
    const news = [...back].filter(([k, n]) => this.returned.get(k)?.event !== n.event).map(([k]) => byCall.get(k) ?? k).filter((k) => byKey.has(k))
    this.returned = back
    if (news.length) {
      const at = new Map([...byKey.keys()].map((k, i) => [k, i]))
      for (const k of news) out[at.get(k)!] = await readOne(k, byKey.get(k)!)
    }
    this.childrenOk = childrenOk
    // Drop cache entries for mercs whose files are gone.
    for (const k of this.mercCache.keys()) if (!byKey.has(k)) this.mercCache.delete(k)
    for (const k of this.stamps.keys()) if (!byKey.has(k)) this.stamps.delete(k)
    for (const k of this.children.keys()) if (!byKey.has(k)) this.children.delete(k)
    for (const k of this.callOf.keys()) if (!byKey.has(k)) this.callOf.delete(k)
    return sortMercs(this.settleRecords(out.filter((e): e is MercEntry => e !== null)))
  }

  /**
   * THE RECORDS, BROUGHT UP TO WHAT WAS JUST READ (core/quests reconcileSource).
   * Every helper read is observed, cleared ones included; a record the read no
   * longer finds is held while the read was partial, and once it was whole is
   * LOST CONTACT, stopped by a recorded quit, or let go. Returns the rows to
   * show: those read and not cleared, then those only a record still holds.
   */
  private settleRecords(entries: MercEntry[]): Mercenary[] {
    this.quests.noteHelperStops(this.sessionId, this.owner.profile, helperStops(this.parent))
    const now = Date.now()
    const o = this.owner
    const observed: QuestRecord[] = []
    const have = (key: string) => this.quests.get(this.keyOf(key))
    const hidden = new Set<string>()
    const heldBack = new Set<string>()
    // PROVISIONAL WHILE THE PARENT IS NOT READ TO ITS END: a verdict
    // from an early page can be overturned by a notice, an idle or a send the
    // read has not reached yet. Such a helper is drawn as last recorded, held
    // and saying when that was checked; one with no record yet is drawn as
    // read so far, marked checked now. Neither is written to the records
    // until the parent read has passed the end. The pane's counts say RECORDED
    // meanwhile (its helper coverage is not complete).
    const provisional = !this.parentComplete
    /** The record a read helper is written as (and, for a provisional one, would be). */
    const recordOf = (e: MercEntry, key: string, cleared: string | null, seen: string | null): QuestRecord => {
      const v = e.verdict
      const evidence: QuestRecord['evidence'] = [{ source: 'subagent', fileId: `agent-${key}`, offset: null, eventId: null, eventAt: null }]
      if (v.notice) evidence.push({ source: 'notice', fileId: null, offset: null, eventId: v.notice.event, eventAt: v.notice.at })
      const m = e.merc
      return newRecord('helper', key, {
        profile: o.profile,
        attemptId: e.attempt,
        parentKey: m.parentKey ?? null,
        paneId: o.paneId,
        sessionId: this.sessionId,
        generation: o.generation,
        // NO PANE, NO OWNER: a helper read with no proved pane is
        // written OWNER UNKNOWN ('ambiguous'), the one shape the board lists
        // ownerless records by once no watcher reads them. It was written
        // null, so a guessed session's helpers vanished with its watcher.
        ownerProof: o.paneId ? (o.proof ?? 'transcript') : 'ambiguous',
        ownerLabel: o.label,
        // The file's own id is no title: null, so one read before stands.
        title: e.named || !have(key)?.title ? m.label : null,
        state: helperState(m),
        startedAt: m.startedAt ?? null,
        lastObservedAt: now,
        endedAt: isActiveMerc(m) ? null : (m.finishedAt ?? null),
        cause: causeOf(v),
        evidence,
        ...(cleared ? { clearedAttempt: cleared } : {}),
        ...(seen ? { seenAttempt: seen } : {}),
        // NO END TIME ON RECORD: what it ended after (its last write) and the notice it ages from; the end stays unknown.
        // THE STAMP A FINISHED HELPER WITH NO ATTEMPT WAS READ AT, so a row restored from this record can still be cleared by it.
        extra: { agentId: m.agentId, slug: this.projectSlug, ...(e.attempt === null && !isActiveMerc(m) ? { clearStamp: e.stamp } : {}), ...(m.agentType ? { agentType: m.agentType } : {}), ...(v.noEnd && v.at !== null ? { endedAfter: v.at } : {}), ...(v.noEnd && v.notice?.at != null ? { agesFrom: v.notice.at } : {}), ...(typeof e.lastWriteMs === 'number' ? { lastWrite: e.lastWriteMs } : {}), ...(e.aliveAt !== null ? { aliveAt: e.aliveAt } : {}), ...(e.teammate ? { teammate: true } : {}), ...(m.receipt ? { receipt: m.receipt.state, receiptAt: m.receipt.at } : {}) },
      })
    }
    /** Shown, not stored: provisional helpers at work, as they were drawn, held. */
    const fresh: QuestRecord[] = []
    const provisionalHeld = new Set<string>()
    const provisionalNew = new Set<string>()
    for (const e of entries) {
      const key = agentKeyOf(e.merc)
      if (!key) continue
      const have = this.quests.get(this.keyOf(key))
      // A RECORD THAT HOLDS AN OBSERVATION. An imported seen or CLEAR token
      // (legacy, nothing behind it) is not one: it is never drawn as a held
      // row (see `held` below), so a helper withheld for it would be in no
      // list and no count until the parent is read to its end. Such
      // a helper is
      // drawn as read, its seen mark applied (`read` on the row, set from the
      // record) and a CLEAR on its attempt honoured.
      const real = have && !(have.ownerProof === 'legacy' && have.state === 'ended-unknown') ? have : null
      // A READ ERROR IS NOT AN OBSERVATION: a helper read from the parent alone
      // because its files could not be, with a saved record, keeps the record
      // (its attempt, seen and CLEAR) and is drawn from it, held.
      if (e.weak && real) {
        heldBack.add(key)
        continue
      }
      // ITS PARENT CANNOT BE READ, for as long as that lasts: a helper seen at work in its own record is written all
      // the same, or nothing would say it had been. What the parent says of it later is better evidence (questFacts).
      const alone = this.parentFailed && !have && isActiveMerc(e.merc) && !e.weak && e.attempt !== null
      if (provisional && !alone) {
        if (real) {
          heldBack.add(key)
          provisionalHeld.add(key)
        } else {
          const c = have?.clearedAttempt ?? null
          if (c !== null && (c === stampAttempt(e.stamp) || c === e.attempt || (e.formerly ?? []).includes(c))) hidden.add(key)
          provisionalNew.add(key)
          if (!hidden.has(key) && isActiveMerc(e.merc)) {
            const r = recordOf(e, key, null, null)
            fresh.push({ ...r, extra: { ...(r.extra ?? {}), held: true } })
          }
        }
        continue
      }
      const legacy = stampAttempt(e.stamp)
      // A package-1 seen or CLEAR was made on the file stamp: it holds for the
      // attempt that stamp belonged to, and is carried over to its new name.
      // So is one saved under the first attempt's former name: carried over to the launch call.
      const former = (x: string | null | undefined) => x != null && (x === legacy || (e.formerly ?? []).includes(x))
      const cleared = former(have?.clearedAttempt) ? e.attempt : null
      const seen = former(have?.seenAttempt) ? e.attempt : null
      if (e.attempt !== null ? (cleared ?? have?.clearedAttempt) === e.attempt : have?.clearedAttempt === legacy) hidden.add(key)
      // SWEPT BY A STAMP ITS RECORD HAS MOVED ON FROM: written since, so back.
      else if (e.attempt === null && (have?.clearedAttempt?.startsWith('stamp:') || have?.clearedAttempt?.startsWith('cleared:')) && !this.disposed) this.quests.dropStampClear(this.keyOf(key))
      observed.push(recordOf(e, key, cleared, seen))
    }
    const whole = this.complete && this.parentComplete && this.childrenOk
    // CLOSED WHILE THIS READ WAS IN FLIGHT: its pane has left the
    // board and its helpers were detached. Nothing more goes into the store,
    // checked here, after every await of the read.
    const shown = this.disposed ? this.quests.sessionRecords(this.sessionId, this.owner.profile) : this.quests.settle(this.sessionId, observed, whole, this.owner.profile)
    // By the record as it now stands: a mark alone (kept by QuestStore.drop, or imported from an early build) is on it only once
    // it was settled. Until then its attempt decides (`hidden`): one on an earlier run hides nothing of this one.
    const swept = (key: string): boolean => { const r = have(key); return !!r && !(r.ownerProof === 'legacy' && r.state === 'ended-unknown') && isCleared(r) }
    const rows = entries.filter((e) => !hidden.has(agentKeyOf(e.merc) ?? '') && !swept(agentKeyOf(e.merc) ?? '') && !heldBack.has(agentKeyOf(e.merc) ?? ''))
      .map((e) => (provisionalNew.has(agentKeyOf(e.merc) ?? '') ? { ...e.merc, checkedAt: now } : settledRow(e.merc, have(agentKeyOf(e.merc) ?? ''))))
    const read = new Set(entries.map((e) => agentKeyOf(e.merc)).filter((k) => !heldBack.has(k ?? '')))
    const extra = shown.filter((r) => !read.has(r.nativeId) && !isCleared(r))
    // HELD, NOT HIDDEN: while the read is not whole, a saved record it has not
    // reached yet is drawn as the records last had it, saying when that was
    // checked. Imported seen and CLEAR tokens (legacy, nothing behind them) are not rows.
    const listed = new Set([...read, ...extra.map((r) => r.nativeId)])
    const held = whole
      ? []
      : this.quests.sessionRecords(this.sessionId, this.owner.profile).filter((r) => r.kind === 'helper' && !listed.has(r.nativeId) && !isCleared(r)
        && !(r.ownerProof === 'legacy' && r.state === 'ended-unknown'))
    // WHAT THE PANE SHOWS THAT THE RECORDS DO NOT SAY, for its removal:
    // helpers drawn at work from a read not yet whole, and records drawn held.
    this.shownHeld = {
      fresh,
      // Only those still at work by their record: a finished one drawn held is not maybe-working.
      held: [...extra.filter((r) => provisionalHeld.has(r.nativeId)), ...held].filter(isActive).map(questKey),
    }
    return [
      ...rows,
      ...extra.map((r) => (provisionalHeld.has(r.nativeId) ? { ...savedRow(r), checkedAt: r.lastObservedAt } : savedRow(r))),
      ...held.map((r) => ({ ...savedRow(r), checkedAt: r.lastObservedAt })),
    ]
  }

  /** The report a finished merc left, from its newest notice. */
  reportPathFor(key: string): string | null {
    return this.parent.notices[key]?.outputFile ?? null
  }

  /** How far the parent transcript is read, in bytes: a replay waits while this moves. */
  parentReadThrough(): number {
    return this.parentCursor?.through ?? 0
  }

  /**
   * HOW MUCH OF THIS SESSION'S HELPERS THE LAST READ COVERED: `cold` before
   * any read, `partial` when a folder, the parent or a helper's record could
   * not be read in full, `complete` otherwise. The quit warning never counts a
   * cold or partial pane as having nothing at work.
   */
  /** Records of helpers that could not be read at the last look. */
  private readonly unreadKeys = new Set<string>()

  /**
   * WHAT SAYS WHETHER THIS HELPER'S LAUNCHER WAS TOLD (main/deciding): this session's transcript, and with `agentId` the
   * helper's own record too. Another helper's that cannot be read decides nothing here.
   */
  deciding(agentId: string | null): Deciding | null {
    const at = `${this.parentReadThrough()}`
    const key = agentId === null ? null : agentKey(agentId)
    if (this.parentFailed || (key !== null && this.unreadKeys.has(key))) return { state: 'blocked', at }
    return this.last && this.parentComplete ? null : { state: 'reading', at }
  }

  helperCoverage(): 'cold' | 'partial' | 'complete' {
    if (!this.last) return 'cold'
    return this.complete && this.parentComplete && this.childrenOk ? 'complete' : 'partial'
  }

  /**
   * WHAT THIS SESSION'S ROWS SHOW THAT NO RECORD CONFIRMS, asked
   * when its pane leaves the board: helpers drawn at work from a read not yet
   * whole and never stored (`fresh`, as drawn, marked held), and the keys of
   * stored records drawn held ("last checked"). Removal keeps both as they
   * were shown; nothing is upgraded to confirmed.
   */
  /** Tell the board, unless this watcher is closed: its pane is gone. */
  private changed(): void {
    if (!this.disposed) this.onChange()
  }

  shownUnconfirmed(): { fresh: QuestRecord[]; held: string[] } {
    return this.shownHeld
  }

  dispose(): void {
    this.disposed = true
    for (const w of this.watchers) {
      try {
        w.close()
      } catch {
        // Already closed.
      }
    }
    this.watchers = []
  }
}

/** Discover sessions on disk for the world map (M4.5). */
export interface DiscoverOptions {
  /** Skip sessions untouched for longer than this. */
  maxAgeMs?: number
  now?: number
  /** Ceiling on how many transcripts get a title read, newest first. */
  maxTitled?: number
  /** Keep temp/infra projects that are normally filtered out. */
  includeNonProjects?: boolean
}

export async function discoverSessions(
  root: string = projectsRoot(),
  opts: DiscoverOptions = {},
): Promise<{ sessionId: string; projectSlug: string; projectPath: string; title: string; mtimeMs: number }[]> {
  const candidates: { sessionId: string; slug: string; file: string; mtimeMs: number }[] = []
  let slugs: string[]
  try {
    slugs = await fsp.readdir(root)
  } catch {
    return []
  }

  for (const slug of slugs) {
    const dir = path.join(root, slug)
    let files: string[]
    try {
      const st = await fsp.stat(dir)
      if (!st.isDirectory()) continue
      files = await fsp.readdir(dir)
    } catch {
      continue
    }
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue
      const sessionId = f.slice(0, -'.jsonl'.length)
      void sessionId
      try {
        const st = await fsp.stat(path.join(dir, f))
        if (opts.maxAgeMs && opts.now && opts.now - st.mtimeMs > opts.maxAgeMs) continue
        candidates.push({ sessionId, slug, file: f, mtimeMs: st.mtimeMs })
      } catch {
        continue
      }
    }
  }

  // Real project paths come from the transcripts: the on-disk slug replaces every
  // non-alphanumeric run with a dash and cannot be decoded back into a path.
  const projects = await discoverProjects(root, { includeNonProjects: opts.includeNonProjects === true })
  const pathBySlug = new Map(projects.map((p) => [p.slug, p.path]))

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  const limit = opts.maxTitled ?? 120

  const out: { sessionId: string; projectSlug: string; projectPath: string; title: string; mtimeMs: number }[] = []
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!
    // A raw session id is a useless label, so read the real title - but only for the
    // newest N, since this runs across every project the user has ever opened.
    let title = ''
    if (i < limit) {
      title = titleFromEntries(parseJsonl(await readHead(path.join(root, c.slug, c.file), 32 * 1024))) ?? ''
    }
    out.push({
      sessionId: c.sessionId,
      projectSlug: c.slug,
      projectPath: pathBySlug.get(c.slug) ?? '',
      title: title || c.sessionId.slice(0, 8),
      mtimeMs: c.mtimeMs,
    })
  }
  return out
}

export interface DiscoveredProject {
  slug: string
  /** Real path, recovered from a transcript's `cwd` - the slug itself is lossy. */
  path: string
  sessionCount: number
  lastUsedMs: number
}

/** How many session files, newest first, are read for a project's path. */
const HEAD_TRIES = 5

/**
 * Projects Claude Code has seen, for the level-select picker (M4).
 *
 * The on-disk slug replaces every non-alphanumeric run with a dash, so it cannot be
 * decoded back into a path. The real cwd is read out of a transcript instead.
 */
export async function discoverProjects(
  root: string = projectsRoot(),
  opts: { includeNonProjects?: boolean } = {},
): Promise<DiscoveredProject[]> {
  const out: DiscoveredProject[] = []
  let slugs: string[]
  try {
    slugs = await fsp.readdir(root)
  } catch {
    return out
  }

  for (const slug of slugs) {
    const dir = path.join(root, slug)
    try {
      const st = await fsp.stat(dir)
      if (!st.isDirectory()) continue
      const files = (await fsp.readdir(dir)).filter((f) => f.endsWith('.jsonl'))
      if (files.length === 0) continue

      const dated: Array<{ file: string; mtime: number }> = []
      for (const f of files) {
        const fst = await fsp.stat(path.join(dir, f))
        dated.push({ file: f, mtime: fst.mtimeMs })
      }
      dated.sort((a, b) => b.mtime - a.mtime)
      const newest = dated[0]!

      // NEWEST FIRST, THEN THE NEXT. A session whose opening lines run past the
      // 32KB read carries no `cwd` there, and taking only the newest file meant
      // one such session dropped the whole project off the shelf. A few older
      // ones are tried before giving up; the bound keeps a folder of unreadable
      // files from costing a read per file.
      let cwd = ''
      for (const candidate of dated.slice(0, HEAD_TRIES)) {
        const head = await readHead(path.join(dir, candidate.file), 32 * 1024)
        for (const entry of parseJsonl(head)) {
          const c = entry['cwd']
          if (typeof c === 'string' && c) {
            cwd = c
            break
          }
        }
        if (cwd) break
      }
      if (!cwd) continue // Without a real path we cannot launch there.
      // Nor can we launch in a directory that has since been deleted.
      if (!fs.existsSync(cwd)) continue
      // Nor should we OFFER somewhere nobody starts work: OS temp roots and hidden
      // infrastructure dirs. One such dir can hold most of the sessions on a
      // machine and lead the picker.
      if (!opts.includeNonProjects && !isUserProject(cwd, os.homedir())) continue

      out.push({ slug, path: cwd, sessionCount: files.length, lastUsedMs: newest.mtime })
    } catch {
      continue
    }
  }

  return out.sort((a, b) => b.lastUsedMs - a.lastUsedMs)
}

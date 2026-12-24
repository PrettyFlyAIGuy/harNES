/**
 * Hired mercs in main: find the `codex exec` jobs panes start and Claude's
 * own background jobs, follow them, prove which pane each belongs to, and
 * keep a record of each (core/quests). See core.ts and rollout.ts.
 *
 * WHAT IS READ, AND HOW OFTEN (every SCAN_MS unless said):
 *  - Codex records in today's and yesterday's folders: where a new job
 *    appears. A record is read on from its checkpoint when it grows.
 *  - Known records wherever they are: those in saved records, and any a live
 *    `codex exec` holds open (a job resumed from an older folder).
 *  - The history: every date folder back to the oldest board session's start,
 *    walked once, headers read once ever (cached), a record read in full only
 *    when a board pane may own it. This is what makes CODEX N IN ALL true.
 *  - Each pane's transcripts, its helpers' and its Claude jobs', for the Bash
 *    calls that ran `codex exec`: the newest part first, then the rest back to
 *    the start, a budget a scan, each from its checkpoint.
 *  - The process table every PROC_MS: who writes which record (an open turn
 *    with no writer is LOST CONTACT), `codex exec --ephemeral` runs (which
 *    write no record), and Claude's background job processes.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  ORPHAN_DETACHED, ORPHAN_IDS, closedByOwner, detachPane, isActive, isCleared, recordPrint, isResolved, isSeen, isUnknown, newRecord, observe, paneLabel, questKey, retainRecords,
  cleanPicks, recordReceipt, recordedStopCause, settleFacts, settleUnobserved, goneAtQuit, owedEnding, stoppedWithSession, teardownStopped, type QuestPick, type QuestRecord, type QuestState, type Teardown, type TeardownAttempt,
} from '@core/quests'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { log } from '../../main/log'
import { bindingIsGuess, bindingOf } from '../../main/panes'
import { awaitsLook, helperStoppedAt } from '../../main/quests'
import { decidingAll, type Deciding } from '../../main/deciding'
import { psStartMs, startedThen } from '@core/procStart'
import { Retry } from '@core/retry'
import { seeRun, type SeenRun } from '@core/runsCommand'
import { addMiss, discontinuous, type LivenessSample, type Misses, type ProcSnapshot } from '@core/liveness'
import { goneBefore, logCorrection, pidExists, procSnapshots, type ProcSnapshots } from '../../main/liveness'
import { processBirths, ptyPid } from '../../main/pty'
import { projectsRoot } from '../../main/watcher'
import { realFolder } from '../../main/realFolder'
import { harnesHome, profilesRoot } from '../../main/profiles'
import {
  COMMAND_KEEP, HIRED_KEY, LAUNCH_AFTER_MS, LAUNCH_BEFORE_MS, LAUNCH_SLOW_MS, RECENT_MS, ROUTE_PROOF, absorbLaunch, addToTally, attribute, bindLegacyToken, cleanTally, dropFromTally, ephemeralEnd, ephemeralExec,
  ephemeralId, ephemeralTitle, hiredBucket, isTallyId, jobReceipt, hiredStateOf, hiredWorkList, isAmbiguous, isCodexJob, isLaunchBook, jobReading, capacityOf, mayAnswer, mayRunScript, newLaunchBook, sentOff,
  paneTotal, quitWarning, recordsToHiredSweeps, samePath, savedHiredRecords, sessionIdsIn, turnOwner, within,
  type Ambiguous, type CodexLaunch, type HiredJob, type HiredSnapshot, type HiredState, type HiredTotal, type HiredView, type JobReading, type LaunchBook, type Owner, type PaneRef, type Proofs,
  type OtherJob, type OtherTurn, type Route, type Tally,
} from './core'
import {
  absorbRollout, isRolloutFacts, newRolloutFacts, quitStop, rolloutAttempt, rolloutLineWanted, rolloutState, textAtLine, turnOpen,
  type ProcIdentity, type RolloutFacts, type WriterState,
} from './rollout'
import {
  CLAUDE_JOBS_KEY, claudeJobAsk, interruptedAt, restedJob, claudeJobEndedAt, claudeJobRow, claudeJobState, claudeJobWorkList, claudeJobWorthListing, paneOfProcess, readBgSession, readClaudeJob, spawnedBy,
  type BgSession, type ClaudeJobState, type ProcRow,
} from './claudeJobs'
import {
  PARTIAL, fileCheckpoints, fileHeadCache, firstTimeIn, readPackedHead, scanPacked, listDays, listRecent, openRollouts, printFrom, readHeadText, readRolloutHead, readSlice, scanLines, stdoutOf,
  type CheckpointStore, type FileIdentity, type HeadCache, type HeadVersion, type RolloutFile, type RolloutHead,
} from './files'
import { demoJobs, QUESTS_SCENE, questStateJobs } from './demo'
import { HIRED_CH, type HiredReport } from './ipc'
import { ASKED_WHOLE_MAX } from '@core/subagents'

export type { RolloutFile, RolloutHead } from './files'

const SCAN_MS = 5_000
/** How often the process table is read for writers, ephemeral runs and Claude jobs. */
const PROC_MS = 10_000
/**
 * The oldest shared process snapshot (main/liveness) a look accepts: young
 * enough that sharing it with the shells feature never slows discovery here.
 */
const PROC_FRESH_MS = 4_000
/** Two process looks further apart than this are not one run: misses since start again (sleep, a stalled loop). */
const PROC_RUN_GAP_MS = 5 * 60_000
/**
 * A Claude job written as working whose own process is not found is LOST
 * CONTACT only once two looks at least this far apart agree (core/liveness).
 */
/** A JOB AT REST (S19) is said to be so after two looks in a row, this long apart in all, that found it and its session idle. */
const REST_RULE = { need: 2, minGapMs: PROC_MS - 1_000, maxGapMs: PROC_RUN_GAP_MS }
const REST_MS = 30_000
const CLAUDE_MISS_RULE = { need: 2, minGapMs: PROC_MS - 1_000, maxGapMs: PROC_RUN_GAP_MS }
/** On first sight of a transcript with no checkpoint, how much of its end is read first. */
const TAIL_FIRST_BYTES = 4 * 1024 * 1024
/** How much of all transcripts' older parts is read per scan, back to their starts. */
const BACKFILL_BYTES = 32 * 1024 * 1024
/** How much Codex record is read per scan (a new job's whole record counts). */
const ROLLOUT_BYTES = 64 * 1024 * 1024
/** Headers read per scan on the history walk. */
const HEADS_PER_SCAN = 200
/** Looks at the process table, since a record last grew, that found no writer: then its writer is gone. */
const WRITER_MISSES = 2
/** Those looks: at least a scan apart on the liveness clock, the run unbroken by sleep, a jump or a long gap (core/liveness). */
const WRITER_MISS_RULE = { need: WRITER_MISSES, minGapMs: PROC_MS - 1_000, maxGapMs: PROC_RUN_GAP_MS }
/** The history walk reaches this far before the oldest board session began: Codex files by local date. */
const INDEX_SLACK_MS = 36 * 3_600_000
/** Resolved records kept with the layout (the count keeps its own tally). */
const RESOLVED_KEEP = 400
/** A quit signals its processes one after the other: what ended after the first may have been the quit's. */
const firstSignal = (q: Teardown): number => (q.processes ?? []).reduce((m, p) => Math.min(m, p.at ?? m), Infinity)

/** The owner has yet to look at it: listed and kept until then, however old its end. */
const looksOwed = (r: QuestRecord): boolean => awaitsLook(r.nativeId)
/**
 * Its pane is gone (core/quests detachPane). A CLAUDE JOB the owner is done with (dismissed, opened) or whose end went stale
 * keeps its record, marks and all: its state file stays in Claude's folder, the closed pane is still known by
 * name for its last read, and with no record the next look took the job for a new one that asks. It goes with that file.
 */
const leavePane = (all: readonly QuestRecord[], paneId: string, label: string | null, at: number): QuestRecord[] => {
  const left = detachPane(all, paneId, label, at, looksOwed)
  const kept = new Set(left.map(questKey))
  return [...left, ...all.filter((r) => r.nativeId.startsWith('claude-job:') && !kept.has(questKey(r))).map((r) => ({ ...r, detachedAt: at, ownerLabel: label ?? r.ownerLabel }))]
}
/**
 * Closing its pane stops it: never so for a CLAUDE JOB, which runs on under Claude Code's own daemon.
 * Its state file says working for half an hour after its process died, and that death was filed as the close's.
 * Neither a close nor a quit touches that daemon (main/ports), nor a Codex job that a Claude job runs.
 */
const goesWithPane = (r: QuestRecord): boolean => !r.nativeId.startsWith('claude-job:') && !r.parentKey?.startsWith('claude-job:')
/** How long after it began a job with no proof is still looked for in outputs. */
const PROOF_MS = 30 * 60_000
/** A checkpoint is written at most this often per source while it grows. */
const CHECKPOINT_MS = 15_000

const ROLLOUT_KIND = 'hired-rollout-1'
/** v3: launches note a resume naming no id (`resumesUnnamed`), so every transcript is read again once. */
// 4: the book keeps delivered task ends (LaunchBook.delivered), the Codex jobs' receipts.
// 5: ends delivered in the middle of a turn count too (core/delivery).
/** How far the look that missed an ephemeral run can trail its end, for one saved before its last sighting was kept. */
const PROCS_LOOK_SLACK_MS = 60_000
// 6: when each background task's end was first said, told to the agent or not (LaunchBook.over).
// 7: where a launch's output is written, from its result's own words (CodexLaunch.outFile).
const LAUNCH_KIND = 'hired-launches-7'

/** A process and its ancestors up to (not including) its pane's own process, nearest first. */
function ancestorsOf(pid: number, table: ReadonlyMap<number, ProcRow>, panePids: ReadonlyMap<number, string>): number[] {
  const out: number[] = []
  let cur: number | null = pid
  for (let i = 0; i < 64 && cur !== null && cur > 1 && !panePids.has(cur); i++) {
    out.push(cur)
    const row = table.get(cur)
    if (!row) break
    cur = row.ppid
  }
  return out
}

/**
 * The walk paneOfProcess (claudeJobs) takes from a process to its pane, as
 * evidence: every pid passed (Claude's daemon hops to who asked for it), and
 * the pane's own process it reached (null: none).
 */
function processChain(pid: number, table: ReadonlyMap<number, ProcRow>, panePids: ReadonlyMap<number, string>): { path: number[]; panePid: number | null } {
  const path: number[] = []
  let cur: number | null = pid
  for (let i = 0; i < 64 && cur !== null && cur > 1; i++) {
    if (panePids.has(cur)) return { path, panePid: cur }
    path.push(cur)
    const row = table.get(cur)
    if (!row) break
    cur = spawnedBy(row.command) ?? row.ppid
  }
  return { path, panePid: null }
}

/** `/…/tasks/<id>.output` as its task id. */
function taskOfOutput(file: string): string | null {
  return /\/tasks\/([A-Za-z0-9]+)\.output$/.exec(file)?.[1] ?? null
}

/** Claude Code's scratchpad number for a session: the first 8 bytes of its id's SHA-256, as a 12-digit decimal. */
export function scratchIdOf(sessionId: string): string {
  const n = crypto.createHash('sha256').update(sessionId).digest().readBigUInt64BE(0) % 1_000_000_000_000n
  return n.toString().padStart(12, '0')
}

export interface HiredDeps {
  now(): number
  /** The Codex records in the newest date folders (today's and yesterday's); null when a folder could not be listed. */
  records(now: number): Promise<RolloutFile[] | null>
  /** Every Codex record in the date folders from `since`'s day to `now`'s; null when they could not be listed. */
  index?(since: number, now: number): Promise<RolloutFile[] | null>
  /** A record's header; null when its whole first line is not one; PARTIAL when not readable yet (looked at again). */
  head(file: string): Promise<RolloutHead | null | typeof PARTIAL>
  /** A file's size and last write, and its identity when known; null when it is not there. */
  stat(file: string): Promise<{ size: number; mtimeMs: number; dev?: number; ino?: number } | null>
  /** Is a file definitely not there: true only for ENOENT, false when it is, null when it could not be checked. Absent: `stat` returning null. */
  missing?(file: string): Promise<boolean | null>
  /** A record Codex has compressed since (`<file>.zst`), its lines in order. `none`: there is no such copy. */
  scanPacked?(file: string, visit: (line: Buffer, offset: number) => void): Promise<{ mtimeMs: number } | 'none' | 'failed'>
  /** `len` bytes from `start`, or null when unreadable: checks a file is still the one read. */
  slice?(file: string, start: number, len: number): Promise<Buffer | null>
  /** Every whole line in [start, end) with its offset; returns the offset after the last. Throws when unreadable. `onId` is told the identity of the file read. */
  scan(file: string, start: number, end: number | null, visit: (line: Buffer, offset: number) => void, onId?: (id: FileIdentity) => void): Promise<number>
  /** The first time a transcript states: when its session began. */
  firstTime?(file: string): Promise<number | null>
  /** Where readers keep their place. None: in memory only. */
  checkpoints?: CheckpointStore | null
  /** Where record headers are kept once read. None: in memory only. */
  heads?: HeadCache | null
  /** Background task outputs a pane's session wrote since a time: the file and its head. */
  outputs(pane: PaneRef, since: number): Promise<Array<{ file: string; text: string }>>
  /** When a background command's output file was closed by its own end mark (`[exited with code 1]`): its last write. Null: no mark, or no file. */
  outputEnd?(file: string): Promise<number | null>
  /** The head of a file, as text ('' when it is not there). */
  readHead?(file: string, bytes: number): Promise<string>
  /** The whole lines within a file's last `bytes`; null when it cannot be read. */
  readEnd?(file: string, bytes: number): Promise<string | null>
  /** The home folder. */
  home: string | null
  reveal(file: string): void
  /** A transcript's helper transcripts (`<transcript>/subagents/agent-*.jsonl`); null when the folder is there and could not be listed. */
  subagents?(transcript: string): Promise<string[] | null>
  /** The process table, or null when it could not be read (or was partial). Its rows may carry births; `epoch` and `seq` say which read it was. */
  procs?(): Promise<ProcTable | null>
  /** The last whole process list on hand, however old: nothing is run for it. */
  lastProcs?(): ProcSnapshot | null
  /** A pane's own process. */
  panePid?(paneId: string): number | null
  /** Where each of these processes' stdout goes. */
  stdoutOf?(pids: readonly number[]): Promise<Map<number, string>>
  /** The Codex records each process holds open; null when that could not be listed. */
  openRollouts?(pids: readonly number[]): Promise<Map<number, string[]> | null>
  /** When each process was born (ms); null when that could not be read. */
  births?(pids: readonly number[]): Promise<Map<number, number> | null>
  /**
   * A DIRECT LOOK AT ONE PID, apart from the shared table: gone, alive (with
   * its birth, null when unreadable), or null when the look failed. What ends
   * a run on "its pid is not in the table": a partial table cannot.
   */
  lookPid?(pid: number): Promise<{ present: false } | { present: true; birth: number | null } | null>
  /** The host's liveness clock now (main/liveness): a look whose reads span a clock break is no look. */
  clock?(): LivenessSample
  /** The Claude profiles that may run background jobs: config dirs, null for the default login. */
  claudeRoots?(): Array<string | null>
  /** A profile's background jobs (`<root>/jobs/<id>/state.json`); null when the folder could not be listed. */
  /** `unread`: told each job whose state file is there and could not be read whole this look (being replaced, no file handle left): no answer about it. */
  claudeJobs?(root: string | null, unread?: (id: string) => void): Promise<ClaudeJobState[] | null>
  /** A profile's live bg session files (`<root>/sessions/<pid>.json`, kind bg); null when the folder could not be listed. */
  bgSessions?(root: string | null): Promise<BgSession[] | null>
  /** A small file's text, or null. */
  readText?(file: string): Promise<string | null>
  /** A Claude background job's own folder (`<root>/jobs/<id>`). */
  claudeJobDir?(root: string | null, id: string): string
  /** Smaller reads per scan, for a test that needs a read to take several. */
  limits?: { tailFirst?: number; backfill?: number; rollout?: number }
}

/** The process table as a look reads it: rows by pid, and when the look was taken (core/liveness). */
export type ProcTable = Map<number, ProcRow> & {
  /** The host's clock epoch when it was read (main/liveness): moves on sleep, wake or a clock jump. */
  epoch?: number
  /** When its read began, on the host's liveness clocks (main/liveness): a replay injects its own. Absent: the feature's clock stands in. */
  wall?: number
  mono?: number
  /** Which shared snapshot it is: the same one read twice is one look, not two. */
  seq?: number
}

/** The shared snapshot (main/liveness) as this feature's process table. */
export async function tableOf(snaps: ProcSnapshots, maxAgeMs = PROC_FRESH_MS): Promise<ProcTable | null> {
  const snap = await snaps.take(maxAgeMs)
  if (!snap) return null
  const t: ProcTable = new Map()
  for (const [pid, r] of snap.rows) t.set(pid, { ppid: r.ppid, command: r.command, birth: r.birth })
  t.epoch = snap.epoch
  t.seq = snap.seq
  t.wall = snap.wall
  t.mono = snap.mono
  return t
}

/** A folder's names: [] when it is not there, null when it could not be listed (that says nothing). */
async function listNames(dir: string): Promise<string[] | null> {
  try {
    return await fsp.readdir(dir)
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
}

/** The real disk and process table. `opts` points them elsewhere (tests, a replay). */
export function realDeps(
  reveal: (file: string) => void,
  opts: { codexRoot?: string; claudeHome?: string; cacheDir?: string | null; home?: string; profiles?: () => string[]; snapshots?: ProcSnapshots } = {},
): HiredDeps {
  const home = opts.home ?? os.homedir()
  const root = opts.codexRoot ?? path.join(home, '.codex', 'sessions')
  const claudeHome = opts.claudeHome ?? path.dirname(projectsRoot())
  const cacheDir = opts.cacheDir === undefined ? path.join(harnesHome(), 'cache', 'hired') : opts.cacheDir
  const rootOf = (r: string | null) => r ?? claudeHome
  /** state.json read again only when it changed. */
  const jobCache = new Map<string, { print: string; state: ClaudeJobState }>()
  return {
    now: () => Date.now(),
    records: (now) => listRecent(root, now),
    index: (since, now) => listDays(root, since, now),
    head: readRolloutHead,
    stat: async (file) => {
      const st = await fsp.stat(file).catch(() => null)
      return st ? { size: st.size, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino } : null
    },
    scanPacked,
    missing: async (file) => {
      try {
        await fsp.stat(file)
        return false
      } catch (err) {
        return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? true : null
      }
    },
    slice: readSlice,
    scan: scanLines,
    firstTime: firstTimeIn,
    checkpoints: cacheDir ? fileCheckpoints(path.join(cacheDir, 'cursors')) : null,
    heads: cacheDir ? fileHeadCache(path.join(cacheDir, 'heads.json')) : null,
    async outputEnd(file) {
      try {
        const st = await fsp.stat(file)
        const h = await fsp.open(file, 'r')
        try {
          const buf = Buffer.alloc(Math.min(st.size, 256))
          await h.read(buf, 0, buf.length, st.size - buf.length)
          return /(?:^|\n)\[exited with code -?\d+\]\s*$/.test(buf.toString('utf8')) ? st.mtimeMs : null
        } finally {
          await h.close()
        }
      } catch {
        return null
      }
    },
    async outputs(pane, since) {
      if (!pane.sessionId || typeof process.getuid !== 'function') return []
      const slug = realFolder(pane.cwd).replace(/[^A-Za-z0-9]/g, '-')
      const dir = path.join(`/private/tmp/claude-${process.getuid()}`, slug, pane.sessionId, 'tasks')
      const names = await fsp.readdir(dir).catch(() => [] as string[])
      const out: Array<{ file: string; text: string }> = []
      for (const n of names) {
        if (!n.endsWith('.output')) continue
        const f = path.join(dir, n)
        const st = await fsp.stat(f).catch(() => null)
        if (!st || st.mtimeMs < since) continue
        out.push({ file: f, text: await readHeadText(f, 8 * 1024) })
      }
      return out
    },
    readHead: readHeadText,
    async readEnd(file, bytes) {
      try {
        const h = await fsp.open(file, 'r')
        try {
          const { size } = await h.stat()
          const buf = Buffer.alloc(Math.min(size, bytes))
          await h.read(buf, 0, buf.length, size - buf.length)
          const text = buf.toString('utf8')
          return size > bytes ? text.slice(text.indexOf('\n') + 1) : text
        } finally {
          await h.close()
        }
      } catch {
        return null
      }
    },
    home,
    async subagents(transcript) {
      const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')
      // No folder: no helpers. A folder that could not be listed says nothing (not read, tried again).
      const names = await listNames(dir)
      return names === null ? null : names.filter((n) => n.endsWith('.jsonl')).map((n) => path.join(dir, n))
    },
    // THE SHARED SNAPSHOT (main/liveness): one `ps` with births, which the shells feature reads too.
    procs: () => tableOf(opts.snapshots ?? procSnapshots),
    lastProcs: () => (opts.snapshots ?? procSnapshots).latest(),
    clock: () => (opts.snapshots ?? procSnapshots).clock(),
    async lookPid(pid) {
      // Gone only when both say so: ps names no such pid, and signal 0 finds none.
      const births = await processBirths([pid])
      if (births === null) return null
      if (births.has(pid)) return { present: true, birth: births.get(pid) ?? null }
      const there = pidExists(pid)
      if (there === false) return { present: false }
      return there === true ? { present: true, birth: null } : null
    },
    panePid: (id) => ptyPid(id),
    stdoutOf,
    openRollouts,
    async births(pids) {
      const births = await processBirths([...pids])
      return births === null ? null : new Map([...births].filter((x): x is [number, number] => x[1] !== null))
    },
    claudeRoots: () => {
      const extra = opts.profiles?.() ?? []
      return [null, ...extra]
    },
    async claudeJobs(r, unread) {
      const dir = path.join(rootOf(r), 'jobs')
      const names = await listNames(dir)
      if (names === null) return null
      const out: ClaudeJobState[] = []
      for (const n of names) {
        const file = path.join(dir, n, 'state.json')
        const was = jobCache.get(file)
        let st: { mtimeMs: number; size: number; ino: number }
        try {
          st = await fsp.stat(file)
        } catch (err) {
          // Not there: no job. Anything else says nothing.
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unread?.(n)
          continue
        }
        const print = `${st.mtimeMs}:${st.size}:${st.ino}`
        if (was?.print === print) {
          out.push(was.state)
          continue
        }
        const j = readClaudeJob(n, await fsp.readFile(file, 'utf8').catch(() => ''))
        // CAUGHT HALF WRITTEN, or not to be opened: not kept as an answer, and read again on the next look.
        if (!j) {
          unread?.(n)
          continue
        }
        jobCache.set(file, { print, state: j })
        out.push(j)
      }
      return out
    },
    async bgSessions(r) {
      const dir = path.join(rootOf(r), 'sessions')
      const names = await listNames(dir)
      if (names === null) return null
      const out: BgSession[] = []
      for (const n of names) {
        if (!/^\d+\.json$/.test(n)) continue
        const s = readBgSession(await fsp.readFile(path.join(dir, n), 'utf8').catch(() => ''))
        if (s && `${s.pid}.json` === n) out.push(s)
      }
      return out
    },
    readText: async (file) => fsp.readFile(file, 'utf8').catch(() => null),
    claudeJobDir: (r, id) => path.join(rootOf(r), 'jobs', id),
    reveal,
  }
}

/** A board pane as this feature sees it. */
interface PaneNow extends PaneRef {
  generation: number
  label: string
  /** Its transcripts: the session it is bound to, then older ones still read. */
  transcripts: string[]
  /**
   * THE PARTS OF IT THAT ARE ONLY A GUESS (round 5, finding 4): a session the
   * pane's binding only guessed (main/panes bindingIsGuess), or a retired one
   * whose owner was never proved (SessionWatcher.ownerUnproven). Their
   * transcripts, folders and outputs are evidence, never proof: a job only
   * they explain is OWNER UNKNOWN, this pane named. Null: nothing guessed.
   */
  guess: { transcripts: string[]; sessions: string[] } | null
  /** The pane with the guessed parts left out: what proves ownership. */
  strict: PaneRef
}

/** One Codex record, followed. */
interface Track {
  file: string
  size: number
  mtimeMs: number
  through: number
  facts: RolloutFacts
  /** Its checkpoint has been looked for. */
  loaded: boolean
  /** Read to its end at least once this run: what it says can be published. */
  read: boolean
  savedAt: number
  /** Looks at the process table since it last grew that found no writer (counted by core/liveness addMiss). */
  misses: number
  missRun: Misses | null
  writer: { pid: number; birth: number | null } | null
  /** When the look that last found one was taken. */
  writerAt?: number
  /** harNES saw it at work, this run or (restored) the last. */
  atWork: boolean
  /** Its last read failed (it can be stat-ed but not read): its writer's absence is still counted, look by look. */
  readFailed: boolean
  /** The file read (device and inode), and the bytes just before `through`: a replaced file is read again from nothing. */
  ident: string | null
  print: string | null
}

/** One transcript, followed for `codex exec` launches. */
interface Follow {
  file: string
  source: string | null
  base: string | null
  through: number
  book: LaunchBook
  /** The older part still to read, [at, to). Null: read back to the start. */
  gap: { at: number; to: number } | null
  firstAt: number | null
  loaded: boolean
  started: boolean
  /** Read to its end at least once, and nothing older left. */
  complete: boolean
  savedAt: number
  dirty: boolean
  mtimeMs: number
  ident: string | null
  print: string | null
  /** This look could not read it (core/retry). */
  failed?: boolean
  /** The last try could not read it. */
  unreadable?: boolean
  /** There is no such file (any more): nothing left to read in it. */
  gone?: boolean
  /** Where the first look's tail began: read before the older part, so read again when the older part names a new script. */
  tailFrom: number
}

interface FollowFacts {
  book: LaunchBook
  gap: { at: number; to: number } | null
  firstAt: number | null
  tailFrom?: number
}
const isFollowFacts = (x: unknown): x is FollowFacts => {
  const o = (x ?? {}) as Record<string, unknown>
  return isLaunchBook(o['book']) && (o['gap'] === null || (typeof o['gap'] === 'object' && o['gap'] !== null))
}

/** A `codex exec --ephemeral` seen in the process table. */
interface Ephemeral {
  id: string
  pid: number
  birth: number
  paneId: string
  route: Route
  startedAt: number
  outFile: string | null
  model: string | null
  effort: string | null
  task: string | null
  /** Its process is gone (or is another): the run is over. */
  ended: boolean
  /** When it ended, when a look saw it go; null when it went while harNES was not looking (never its last sighting). */
  endedAt: number | null
  /** When a look found it gone: how long it stays listed. */
  goneAt: number | null
  /** The last look that found it alive. */
  seenAt: number | null
  answer: string | null
  /** HOW IT WAS TIED TO ITS PANE, for an independent check: its process's ancestors up to the pane's process (nearest first), and that process. Null: restored, not walked this run. */
  chain: number[] | null
  panePid: number | null
  /** Restored with no process identity (pid and birth): it cannot be checked, so its outcome is unknown, never a definite end. */
  unverified?: boolean
}

/** Claude's background job, as last read. */
interface ClaudeSeen {
  /** How its process was tied to its pane, when it was (route `process`). */
  chain?: { path: number[]; panePid: number | null } | null
  key: string
  root: string | null
  state: ClaudeJobState
  live: BgSession | null
  /** Its session files this look, live or not: what a direct look checks before it is called gone. */
  sessions: BgSession[]
}

/**
 * THE EVIDENCE BEHIND A ROW KNOWN ONLY BY ITS PROCESS (an ephemeral Codex
 * run, a Claude job tied by its process or its state's link), for a check
 * that wants to verify it apart from this code: the record's key, the
 * process (pid and birth), and how it was tied to its pane.
 *  - `ancestry`: `chain` is every pid walked from the process up to the
 *    pane's own process `panePid` (Claude's daemon hops to who asked for it,
 *    `--spawned-by`); `scratch` is the same walk, its answer file in the
 *    pane's scratchpad as well.
 *  - `link`: the job's state names the pane (`--plugin-dir …/summon-link/<pane>`).
 *  - `saved`: restored from the last run, not walked again this run.
 */
export interface ProcessRowEvidence {
  key: string
  paneId: string | null
  pid: number | null
  birth: number | null
  tie: 'ancestry' | 'scratch' | 'link' | 'saved'
  chain: number[] | null
  panePid: number | null
  /** Its process could not be checked (a Claude job shown at its own word). */
  unverified: boolean
}

/** The feature, with a scan that can be awaited (tests and replays), and the evidence behind its process-only rows. */
export type HiredHandle = FeatureHandle & { scanNow(): Promise<void>; processEvidence(): ProcessRowEvidence[]; progress(): string }

/** Could this start, as Claude Code wrote it, be this birth? Its own `ps` text in the zone of then, or a full time. */
const bornThen = (text: string, birth: number): boolean => (psStartMs(text) !== null ? startedThen(text, birth) : Math.abs(Date.parse(text) - birth) < 1_000)

const CLAUDE_OVER = new Set(['done', 'failed', 'stopped'])
/** What its state file said when the record was last made from it: `<phase>:<updatedAt>`. */
const claudeWritten = (j: ClaudeJobState): string => `${j.phase}:${j.updatedAt ?? 0}`
const writtenOn = (j: ClaudeJobState, r: QuestRecord): string | null => {
  const id = r.evidence.filter((e) => e.source === 'claude-job').at(-1)?.eventId
  return id?.startsWith(`${j.id}:`) ? id.slice(j.id.length + 1) : null
}
/**
 * THE RUN A CLAUDE JOB IS ON, by one name from its start to its end. Its state
 * file names none, and is written again every few seconds: named by that, a job
 * at work was a new run with each write, and its open row was
 * left behind. So a run is named as it is first seen and keeps that name, while
 * it works, asks, is answered, rests and ends. What the owner did to it is bound
 * to the name, so the file has to say it went to work again before it is a new one:
 *  - it was over, and has been written since, going on or over at another time.
 *    (A finished job asked again often goes from `done` to `done`, with nothing between.)
 *  - it rested, waiting for the owner's next message, and goes on.
 *  - it was lost, it has been written since, and that says it is over, or the owner had dealt with the loss.
 * A name on record from an older version stands until then.
 */
const claudeRun = (j: ClaudeJobState, prev: QuestRecord | undefined, live: BgSession | null): string => {
  const over = CLAUDE_OVER.has(j.phase)
  const end = j.lastTerminalAt ?? j.updatedAt ?? j.createdAt ?? 0
  const fresh = j.restedAt !== undefined ? `rest:${j.restedAt}` : over ? `${j.phase}:${end}` : `run:${(j.lastTerminalAt == null ? j.createdAt : null) ?? j.updatedAt ?? 0}`
  if (!prev?.attemptId) return fresh
  const again = over ? fresh : `run:${j.updatedAt ?? 0}`
  const was = writtenOn(j, prev)
  const written = was !== null && was !== claudeWritten(j)
  const rested = prev.extra?.['restedAt'] ?? prev.extra?.['restedLast']
  if (typeof rested === 'number') {
    if (j.restedAt !== undefined) return j.restedAt === rested ? prev.attemptId : fresh
    if (written) return again
    // Told by its process or its transcript before its file: named by the rest it left, since its last write is still
    // the old run's. One that was lost and is back, idle, has not gone on: the looks that find it at rest are to come.
    const goesOn = live !== null && (prev.extra?.['restedAt'] !== undefined || live.status === 'busy' || live.status === 'waiting')
    return goesOn ? `run:${rested}+` : prev.attemptId
  }
  if (!written) return j.restedAt !== undefined && !isActive(prev) ? fresh : prev.attemptId
  if (CLAUDE_OVER.has(was.split(':')[0]!)) return over && prev.endedAt === claudeJobEndedAt(j, 'done') ? prev.attemptId : j.restedAt !== undefined ? fresh : again
  // Found over, a lost one ends anew: the look its loss had (main/askBook, by this name) was not at this end.
  return !isActive(prev) && (over || isSeen(prev) || isCleared(prev)) ? again : prev.attemptId
}

/** What a job off the record had: the launch it was credited to, and whether it had a proof of its own. */
interface Credit {
  launch: string | null
  proved: boolean
}
/** A job started this long before harNES last saved may still be in no record of its. */
const LAST_RUN_SLACK_MS = 60 * 60_000
/** At most this many are kept, the newest. */
const CREDITS_MAX = 3_000

export function startHired(host: MainHost, deps: HiredDeps): HiredHandle {
  let startedAt = deps.now()
  const records = new Map<string, QuestRecord>()
  let tally: Tally = {}
  const tracks = new Map<string, Track>()
  /** Codex job id -> its record file. */
  const fileOf = new Map<string, string>()
  const follows = new Map<string, Follow>()
  const heads = new Map<string, RolloutHead | null>()
  /** The version of the file each header was read from (null: kept by an older build). */
  const headVer = new Map<string, HeadVersion | null>()
  let headsDirty = false
  let headsLoaded = false
  let headsSavedAt = 0
  /** Every record file the history walk found, and from which day it covers. */
  const indexed = new Map<string, RolloutFile>()
  let indexedFrom: number | null = null
  const ephemeral = new Map<string, Ephemeral>()
  const claude = new Map<string, ClaudeSeen>()
  /** Each record file's writer at the last look, by path as compared. */
  let writers = new Map<string, { pid: number; birth: number | null }>()
  /** The last look at the process table could say who writes what. */
  let writersKnown = false
  let procsAt = -Infinity
  let procsDone = false
  /** When the last process look that worked was taken: a break since resets every run of misses. */
  let lastProcSample: LivenessSample | null = null
  /** The shared snapshot the last counted look read: the same one again counts no new miss. */
  let lastProcSeq: number | null = null
  /** Claude jobs written as working whose own process was not found, by record key (core/liveness). */
  const claudeMisses = new Map<string, Misses>()
  /** Each Claude job's run of looks that found it at rest, since this interruption. */
  const rests = new Map<string, { at: number; misses: Misses }>()
  /** Each Claude job's run of looks that found it idle, whatever its transcript says: for its row's line alone (QUIET_LINE). */
  const quiets = new Map<string, { of: number | null; misses: Misses }>()
  const isQuiet = (c: ClaudeSeen, sample: LivenessSample): boolean => {
    const own = `claude-job:${c.state.id}`
    if (c.state.rests !== true || c.live?.status !== 'idle' || [...records.values()].some((r) => r.parentKey === own && isActive(r))) {
      quiets.delete(c.key)
      return false
    }
    const run = quiets.get(c.key)
    const m = addMiss(run?.of === c.state.updatedAt ? run.misses : null, sample, REST_RULE)
    quiets.set(c.key, { of: c.state.updatedAt, misses: m.misses })
    return m.confirmed && m.misses.last.mono - m.misses.first.mono >= REST_MS
  }
  /** When each job's transcript says it was interrupted (claudeJobs interruptedAt), by its print: read again only when it changed. */
  const interrupts = new Map<string, { print: string; at: number | null }>()
  const interruptOf = async (file: string | null): Promise<number | null | undefined> => {
    if (!file || !deps.readText) return undefined
    const st = await deps.stat(file)
    if (!st) return undefined
    const print = `${st.size}:${st.mtimeMs}`
    const was = interrupts.get(file)
    if (was?.print === print) return was.at
    // Its last word first: a transcript can be hundreds of megabytes, and is read whole only for one that was interrupted.
    const end = deps.readEnd ? await deps.readEnd(file, 256 * 1024) : ''
    if (end === null) return undefined
    const text = end !== '' && interruptedAt(end) === null ? '' : await deps.readText(file)
    if (text === null) return undefined
    const at = interruptedAt(text)
    interrupts.set(file, { print, at })
    return at
  }
  /**
   * SINCE WHEN DOES THIS JOB REST, waiting for the owner's next message (S19)? Null: it does not, or not for sure yet.
   * What cannot be read leaves it as it was said before, and never makes it so.
   */
  const restOf = async (c: ClaudeSeen, prev: QuestRecord | undefined, sample: LivenessSample, now: number): Promise<number | null> => {
    const before = typeof prev?.extra?.['restedAt'] === 'number' && isActive(prev) ? prev.extra['restedAt'] : null
    const session = c.live?.status === 'idle' ? true : c.live?.status === 'busy' || c.live?.status === 'waiting' ? false : null
    if (c.state.rests === false || session === false) {
      rests.delete(c.key)
      return null
    }
    // No live process of its own: as before while its files are fresh; past that, the rule for a job whose process is gone decides.
    if (session === null && c.live === null && before !== null && claudeJobState(c.state, null, now, true) !== 'working') return null
    if (c.state.rests === null || session === null) return before
    // Something it started that harNES knows of itself: a Codex job, whatever its own fields say.
    const own = `claude-job:${c.state.id}`
    const at = [...records.values()].some((r) => r.parentKey === own && isActive(r)) ? null : await interruptOf(c.state.transcript)
    if (at === undefined) return before
    if (at === null) {
      rests.delete(c.key)
      return null
    }
    if (before === at) return at
    const run = rests.get(c.key)
    const m = addMiss(run?.at === at ? run.misses : null, sample, REST_RULE)
    rests.set(c.key, { at, misses: m.misses })
    return m.confirmed && m.misses.last.mono - m.misses.first.mono >= REST_MS ? at : null
  }
  /** Restored records not yet read again this run: held, not shown. */
  const held = new Set<string>()
  let restored = false
  /** Panes whose Codex history the last scan had read in full. */
  let readPanes = new Set<string>()
  /** What the last scan still had to read, in words. */
  let progress = 'no scan yet'
  let orphansSettled = false
  /** Records first shown, so a restore's baseline is not news. */
  let firstScanDone = false
  /** Output files probed for `session id:` lines, by path. */
  const probed = new Map<string, string[]>()
  /** History headers already judged against the launches known then. */
  const judged = new Map<string, string>()
  /** Each record file's writer's pane, at the last look at the process table. */
  let writerPanes = new Map<string, string>()
  /** Each record file's writer's hosting background shell (its task id), at the last look. */
  let writerTasks = new Map<string, string>()
  /** Resumed jobs whose session another pane started (job id -> that pane): counted there too. */
  const startedBy = new Map<string, string>()
  /** Records shown at work before their first full read (a verified writer under a pane), by file. */
  const provisional = new Set<string>()
  /** A process's stdout as a task id (`<tasks>/<id>.output`), or null; by pid and the birth it had then (a reused pid is asked again). */
  const hostCache = new Map<number, { birth: number | null; task: string | null }>()

  let scannedAt = 0
  let busy = false
  let demo = false
  let stated: HiredView | null = null
  let statedTotals: Record<string, HiredTotal> = {}
  let memo: { at: number; snap: HiredSnapshot | null } | null = null
  const VIEW_MS = 250

  /** ENDED AND LET GO WITH THEIR PANE, as they were: the quest database is told of them from here (questRecords). */
  const letGo = new Map<string, QuestRecord>()
  const LET_GO_MAX = 2_000
  /**
   * WHAT EACH JOB THAT LEFT HAD SPENT (core/questFacts, whose it is): the launch
   * it was credited to and whether it had a proof of its own. A job off the
   * record still spent its launch; counted as a rival for it, its going took
   * another pane's job from it. Saved.
   */
  const credits = new Map<string, Credit>()
  const creditOf = (r: QuestRecord): Credit => ({ launch: typeof r.extra?.['launch'] === 'string' ? r.extra['launch'] : null, proved: isProof(r.ownerProof) && r.extra?.['route'] !== 'launch' })

  /** EVERY WRITE OF A RECORD, and every record that leaves, goes through these two. */
  const write = (r: QuestRecord): void => {
    const was = records.get(questKey(r))
    records.set(questKey(r), r)
    // A row shown before its record is read has only a made-up attempt so far.
    if (!restoring && !(r.extra?.['provisional'] === true && isActive(r)) && (!was || recordPrint(was) !== recordPrint(r))) host.onQuestRecord?.(r, isCleared(r) && !(was && isCleared(was)) ? 'cleared' : 'changed')
  }
  let restoring = false
  const release = (k: string): void => {
    const r = records.get(k)
    if (!r) return
    records.delete(k)
    if (r.extra?.['agent'] === 'codex') credits.set(r.nativeId, creditOf(r))
    while (credits.size > CREDITS_MAX) credits.delete(credits.keys().next().value as string)
    if (!isActive(r)) letGo.set(k, r)
    host.onQuestRecord?.(r, 'released')
    while (letGo.size > LET_GO_MAX) letGo.delete(letGo.keys().next().value as string)
  }
  /** The whole list as it should now stand. */
  const replaceAll = (next: readonly QuestRecord[]): void => {
    const keep = new Set(next.map(questKey))
    for (const k of [...records.keys()]) if (!keep.has(k)) release(k)
    for (const r of next) if (records.get(questKey(r)) !== r) write(r)
  }

  /**
   * THE LAST READ OF WHAT A PANE LEFT BEHIND (main/lastRead says why): a pane
   * that closed, and a session its pane moved on from (/clear), stay in the
   * reads until one whole scan that began after. A Codex job launched just
   * before is then still tied to its pane.
   */
  const retry = new Retry()
  /** When the last run of harNES last saved: jobs started from a little before then may be in no record of its. */
  let lastRan: number | null = null
  const gonePanes = new Map<string, { pane: PaneNow; at: number; label: string; by: 'owner' | 'itself'; scans: number; /** The scan running, or last run, when it closed. */ during: number; /** Its jobs that were gone before the close. */ dead: ReadonlySet<string>; /** Claude's jobs were listed since. */ claude?: boolean }>()
  /** Scans begun: one that began before a pane closed is no read after it. */
  let scanNo = 0
  const leftSessions = new Map<string, { paneId: string; at: number; guessed: boolean; scans: number }>()
  /** Sessions left that are known. */
  const leftSeen = new WeakSet<object>()
  /** Each pane as the last scan had it. */
  let lastPanes = new Map<string, PaneNow>()
  /** Whole scans it takes: the second finds the record of a job whose launch the first one read. */
  /** What the process lists showed of each background launch of this run (core/runsCommand seeRun): of a job too young for its writer to have been seen, all there is. */
  const launchRuns = new Map<string, SeenRun>()
  let launchSeq: number | null = null
  const watchLaunches = (): void => {
    const list = deps.lastProcs?.() ?? null
    if (!list || list.seq === launchSeq) return
    launchSeq = list.seq
    const now = new Set<string>()
    for (const f of follows.values()) {
      for (const l of f.book.launches) {
        // Cut short, its words cannot be compared; over, by its notice or its answer, it needs no list.
        if (!l.task || l.at < startedAt || l.command.length >= COMMAND_KEEP || f.book.over?.[l.task] !== undefined || l.answeredAt != null) continue
        now.add(l.toolUseId)
        const run = seeRun(launchRuns.get(l.toolUseId) ?? null, list.rows, list.wall, { command: l.command, at: l.at })
        if (run) launchRuns.set(l.toolUseId, run)
      }
    }
    for (const id of [...launchRuns.keys()]) if (!now.has(id)) launchRuns.delete(id)
  }
  const launchGone = (id: unknown): boolean => {
    const run = typeof id === 'string' ? launchRuns.get(id) : undefined
    return !!run && goneBefore(deps.lastProcs?.() ?? null, run.procs, run.at)
  }

  const LAST_SCANS = 2
  const LAST_READ_MS = 10 * 60_000

  host.on?.('pane-ejected', (e) => {
    const { paneId, label } = e
    const now = e.at ?? deps.now()
    const by = e.by ?? 'itself'
    // NOT REACHED BY THE EJECT: its process is known, and was not among those it signalled. It goes on.
    const signalled = e.stopped ? new Set(e.stopped) : null
    const outlives = (r: QuestRecord): boolean => signalled !== null && !!r.process && !signalled.has(r.process.pid)
    const was = lastPanes.get(paneId)
    // Gone already by the last process list: the close did not stop it, and it asks (main/liveness goneBefore).
    const list = deps.lastProcs?.() ?? null
    const deadAtClose = (r: QuestRecord): boolean => r.extra?.['agent'] === 'codex' && (r.process ? goneBefore(list, [r.process], typeof r.extra['aliveAt'] === 'number' ? r.extra['aliveAt'] : null) : launchGone(r.extra['launch']))
    const dead = new Set([...records.values()].filter((r) => r.paneId === paneId && deadAtClose(r)).map(questKey))
    const transcripts = [...new Set([...(was?.transcripts ?? []), ...(e.sessions ?? []).map((s) => s.transcript)])]
    {
      const guessedNow = (e.sessions ?? []).filter((s) => s.owner === 'guessed').map((s) => s.transcript)
      const idOf = (file: string) => file.split('/').pop()!.replace(/\.jsonl$/, '')
      const guess = was?.guess ?? (guessedNow.length ? { transcripts: guessedNow, sessions: guessedNow.map(idOf) } : null)
      const base: PaneRef = was ?? { id: paneId, sessionId: transcripts[0] ? idOf(transcripts[0]) : null, cwd: realFolder(e.cwd ?? ''), lastPromptAt: null, scratchIds: transcripts.map((t) => scratchIdOf(idOf(t))), since: null, jobSessions: [], ownDirs: [] }
      const strict: PaneRef = was?.strict ?? (guess ? { ...base, sessionId: null, scratchIds: [] } : base)
      gonePanes.set(paneId, { pane: { ...base, transcripts, generation: was?.generation ?? 0, label, guess, strict }, at: now, label, by, scans: 0, during: scanNo, dead })
    }
    if (by === 'owner') for (const r of [...records.values()]) if (r.paneId === paneId && r.detachedAt === null && goesWithPane(r) && !deadAtClose(r) && !outlives(r)) write(closedByOwner(r, now, startedAt))
    if (signalled) for (const r of records.values()) if (r.paneId === paneId && r.process && signalled.has(r.process.pid)) e.over?.(r.nativeId.startsWith('claude-job:') ? CLAUDE_JOBS_KEY : HIRED_KEY, r.nativeId)
    // What this pane's transcripts prove, before they are let go with it.
    keepReceipts()
    replaceAll(leavePane([...records.values()], paneId, label, now))
    for (const k of Object.keys(tally)) if (k.startsWith(`${paneId}|`)) delete tally[k]
    memo = null
  })

  /** THE CLOCK WAS SET BACK: every pause here is over, and what was noted at a time still to come was noted now (shells noteClock). */
  let lastNow = -Infinity
  const noteClock = (now: number): void => {
    if (now < lastNow - 1_000) {
      log.info('hired-clock-back', { ms: lastNow - now })
      startedAt = Math.min(startedAt, now)
      scannedAt = 0
      procsAt = headsSavedAt = -Infinity
      memo = null
      if (lastRan !== null) lastRan = Math.min(lastRan, now)
      for (const x of [...follows.values(), ...tracks.values()]) x.savedAt = Math.min(x.savedAt, now)
      for (const x of [...gonePanes.values(), ...leftSessions.values()]) x.at = Math.min(x.at, now)
    }
    lastNow = now
  }

  const onBoard = (paneId: string): boolean => {
    const p = host.panes.get(paneId)
    return Boolean(p && !p.demo)
  }

  const panesOnBoard = (): PaneNow[] =>
    [...host.panes.values()]
      .filter((p) => (p.kind !== 'shell' || Boolean(p.running)) && !p.demo)
      .map((p) => {
        const sessionId = p.watcher?.sessionId ?? null
        const main = p.watcher?.transcriptPath ?? null
        const followed = [...new Set([main, ...(p.retired ?? []).map((w) => w.transcriptPath)].filter((x): x is string => Boolean(x)))]
        const left = [...leftSessions].filter(([file, l]) => l.paneId === p.id && !followed.includes(file))
        const transcripts = [...followed, ...left.map(([file]) => file)]
        // ITS CLAUDE JOBS: their folders, sessions and transcripts are the pane's too.
        const jobs = [...claude.values()].filter((c) => records.get(c.key)?.paneId === p.id && !records.get(c.key)?.detachedAt && records.get(c.key)?.ownerProof !== 'ambiguous')
        const retiredSessions = (p.retired ?? []).map((w) => w.sessionId).filter((x): x is string => Boolean(x) && x !== sessionId)
        const jobSessions = [...new Set([...retiredSessions, ...jobs.map((c) => c.state.sessionId).filter((x): x is string => Boolean(x))])]
        const jobTranscripts = jobs.map((c) => c.state.transcript).filter((x): x is string => Boolean(x))
        const stated = [...transcripts, ...jobTranscripts].flatMap((t) => follows.get(t)?.book.scratch ?? [])
        const scratchIds = [...new Set([...(sessionId ? [scratchIdOf(sessionId)] : []), ...jobSessions.map(scratchIdOf), ...stated])]
        const ownDirs = deps.claudeJobDir ? jobs.map((c) => deps.claudeJobDir!(c.root, c.state.id)) : []
        const since = main ? (follows.get(main)?.firstAt ?? null) : null
        const name = p.cwd.split('/').filter(Boolean).pop() ?? p.id
        // ONLY GUESSED: the current session (re-read every scan: a proof may arrive), and retired ones never proved.
        const guessedTranscripts = new Set<string>()
        const guessedSessions = new Set<string>()
        if (bindingIsGuess(p) && main) {
          guessedTranscripts.add(main)
          if (sessionId) guessedSessions.add(sessionId)
        }
        for (const w of p.retired ?? []) {
          if ((w as { ownerUnproven?: boolean }).ownerUnproven !== true) continue
          if (w.transcriptPath) guessedTranscripts.add(w.transcriptPath)
          if (w.sessionId) guessedSessions.add(w.sessionId)
        }
        for (const [file, l] of left) if (l.guessed) guessedTranscripts.add(file)
        const guess = guessedTranscripts.size || guessedSessions.size ? { transcripts: [...guessedTranscripts], sessions: [...guessedSessions] } : null
        const ref: PaneRef = { id: p.id, sessionId, cwd: realFolder(p.cwd), lastPromptAt: p.lastPromptAt, scratchIds, since, jobSessions, ownDirs }
        let strict: PaneRef = ref
        if (guess) {
          const provenTranscripts = [...transcripts.filter((t) => !guessedTranscripts.has(t)), ...jobTranscripts]
          const provenSessions = jobSessions.filter((x) => !guessedSessions.has(x))
          const provenSession = sessionId && !guessedSessions.has(sessionId) ? sessionId : null
          strict = {
            ...ref,
            sessionId: provenSession,
            jobSessions: provenSessions,
            scratchIds: [...new Set([...(provenSession ? [scratchIdOf(provenSession)] : []), ...provenSessions.map(scratchIdOf), ...provenTranscripts.flatMap((t) => follows.get(t)?.book.scratch ?? [])])],
          }
        }
        return { ...ref, transcripts, generation: bindingOf(p).generation, label: paneLabel(p.slot, name, p.label), guess, strict }
      })

  /** The board's panes, and those that closed and are still being read to their end. */
  const panesNow = (): PaneNow[] => [...panesOnBoard(), ...[...gonePanes.values()].filter((g) => !host.panes.has(g.pane.id)).map((g) => g.pane)]

  // --- the file read is still the file there ----------------------------------

  const PRINT_BYTES = 4096
  const identOf = (st: { dev?: number; ino?: number }): string | null => (st.ino !== undefined ? `${st.dev ?? 0}:${st.ino}` : null)
  /** The file's print at `through` now (main/recordFile printBefore's hash): what a later look compares with the read's own. */
  const printAt = async (file: string, through: number): Promise<string | null> => {
    if (!deps.slice || through <= 0) return null
    const n = Math.min(PRINT_BYTES, through)
    const head = await deps.slice(file, 0, n)
    const tail = await deps.slice(file, through - n, n)
    return head && tail ? printFrom(head, tail, through) : null
  }
  /**
   * THE PRINT THE READ ITSELF TOOK at `through` (files.ts scanLines), from the
   * bytes its facts were reduced from: never what the file holds by the time
   * the read is over (a rewrite on the same inode in between). A read that
   * reports no print (a test's or a replay's scan) falls back to a look now.
   */
  const readPrint = async (ids: readonly FileIdentity[], file: string, through: number, kept: { through: number; print: string | null } | null = null): Promise<string | null> => {
    const id = [...ids].reverse().find((x) => x.printAt === through && x.print !== undefined)
    if (id) return id.print ?? null
    // Nothing read up to `through` this time: the print an earlier read took there still stands.
    if (kept && kept.through === through && kept.print !== null) return kept.print
    return printAt(file, through)
  }
  /**
   * THE FILE THERE IS NOT THE ONE READ: cut shorter than what was read, a
   * different file at the path (device and inode), or the bytes before the
   * cursor changed (rewritten in place). Then what was read from it no
   * longer holds, and it is read again from nothing.
   */
  const replacedSince = async (
    x: { through: number; ident: string | null; print: string | null; mtimeMs: number },
    file: string,
    st: { size: number; mtimeMs: number; dev?: number; ino?: number },
  ): Promise<boolean> => {
    if (st.size < x.through) return true
    const id = identOf(st)
    if (x.ident !== null && id !== null && id !== x.ident) return true
    // Same file, unchanged since the last look: nothing to check.
    if (st.mtimeMs === x.mtimeMs && st.size === x.through) return false
    if (x.print !== null && x.through > 0) {
      const now = await printAt(file, x.through)
      if (now !== null && now !== x.print) return true
    }
    return false
  }

  // --- transcripts: launches --------------------------------------------------

  const followFor = (file: string, source: string | null, base: string | null): Follow => {
    let f = follows.get(file)
    if (!f) {
      f = {
        file, source, base, through: 0, book: newLaunchBook(), gap: null, firstAt: null, loaded: false, started: false, complete: false, savedAt: 0, dirty: false,
        mtimeMs: 0, ident: null, print: null, tailFrom: 0,
      }
      follows.set(file, f)
    }
    return f
  }

  /** Read what a transcript gained, and some of what it held before the first look. Returns bytes read. */
  const stepFollow = async (f: Follow, budget: number, now: number): Promise<number> => {
    if (!f.loaded) {
      f.loaded = true
      const cp = await deps.checkpoints?.load(f.file, LAUNCH_KIND, isFollowFacts)
      if (cp) {
        f.through = cp.through
        f.book = cp.facts.book
        f.gap = cp.facts.gap
        f.firstAt = cp.facts.firstAt
        f.tailFrom = cp.facts.tailFrom ?? 0
        f.started = true
      }
    }
    const st = await deps.stat(f.file)
    f.gone = !st
    if (!st) {
      f.complete = false
      return 0
    }
    if (await replacedSince(f, f.file, st)) {
      // Replaced, cut short or rewritten: read again from nothing.
      log.once('info', `hired-follow-replaced:${f.file}:${identOf(st)}:${st.size}`, 'hired-follow-replaced', { file: f.file })
      f.through = 0
      f.book = newLaunchBook()
      f.gap = null
      f.started = false
      f.complete = false
      f.print = null
      f.tailFrom = 0
      f.dirty = true
    }
    f.ident = identOf(st)
    f.mtimeMs = st.mtimeMs
    const kept = { through: f.through, print: f.print }
    let read = 0
    // Every read must be of the file just looked at: another at the path means start over next look.
    const ids: FileIdentity[] = []
    let otherFile = false
    const onId = (id: FileIdentity) => {
      if (f.ident !== null && `${id.dev}:${id.ino}` !== f.ident) otherFile = true
      ids.push(id)
    }
    const absorb = (buf: Buffer) => {
      if (buf.includes('codex') || buf.includes('backgroundTaskId') || buf.includes('scratchpadDirectory') || buf.includes('session id:') || buf.includes('<task-notification>') || mayRunScript(f.book, buf) || mayAnswer(f.book, buf)) {
        if (absorbLaunch(f.book, buf.toString('utf8'), f.source, f.base)) f.dirty = true
      }
    }
    try {
      if (!f.started) {
        f.started = true
        f.firstAt = (await deps.firstTime?.(f.file)) ?? null
        const tail = Math.max(0, st.size - (deps.limits?.tailFirst ?? TAIL_FIRST_BYTES))
        let to = tail
        let first = tail > 0
        f.through = await deps.scan(f.file, tail, null, (buf, off) => {
          // The line the cut began in is read whole by the look back.
          if (first) {
            first = false
            to = off + buf.length + 1
            return
          }
          absorb(buf)
        }, onId)
        if (tail > 0) to = Math.min(to, f.through)
        f.gap = tail > 0 ? { at: 0, to } : null
        f.tailFrom = tail > 0 ? to : 0
        read += st.size - tail
        f.dirty = true
      } else if (st.size > f.through) {
        const from = f.through
        f.through = await deps.scan(f.file, from, null, absorb, onId)
        read += f.through - from
      }
      if (f.gap && budget - read > 0) {
        const g = f.gap
        const end = Math.min(g.to, g.at + Math.max(1, budget - read))
        const scriptsBefore = f.book.scripts?.length ?? 0
        let next = await deps.scan(f.file, g.at, end, absorb, onId)
        // One line longer than the step: read it whole.
        if (next === g.at) next = await deps.scan(f.file, g.at, g.to, absorb, onId)
        read += next - g.at
        f.gap = next >= g.to ? null : { at: next, to: g.to }
        // The older part wrote a script that runs Codex: the newer part, read first, may run it.
        if ((f.book.scripts?.length ?? 0) > scriptsBefore && f.through > f.tailFrom) {
          await deps.scan(f.file, f.tailFrom, f.through, absorb, onId)
          read += f.through - f.tailFrom
        }
        f.book.launches.sort((a, b) => a.at - b.at)
        f.dirty = true
      }
    } catch (err) {
      log.once('warn', `hired-follow:${f.file}`, 'hired-follow-failed', { err: String(err) })
      f.failed = true
      // Not read: its launches may be incomplete, so its pane's history is not covered.
      f.complete = false
      return read
    }
    if (otherFile) {
      // Replaced while it was read: what was read is mixed. Start again from nothing next look.
      f.ident = '?'
      f.complete = false
      return read
    }
    f.print = await readPrint(ids, f.file, f.through, kept)
    f.complete = f.gap === null && f.through >= st.size
    if (f.dirty && deps.checkpoints && f.through > 0 && (f.complete || now - f.savedAt >= CHECKPOINT_MS)) {
      f.dirty = false
      f.savedAt = now
      // Bound to the read that reached `through` (its print), else to the file read.
      const readId = [...ids].reverse().find((x) => x.printAt === f.through) ?? ids[0] ?? null
      await deps.checkpoints.save(f.file, LAUNCH_KIND, f.through, { book: f.book, gap: f.gap, firstAt: f.firstAt, tailFrom: f.tailFrom } satisfies FollowFacts, readId)
    }
    return read
  }

  /**
   * Each pane's transcripts, as the files and whose launches they hold.
   * `unlisted`: a helper folder could not be listed, so the pane's sources
   * are not all known (its history is not read in full; listed again next scan).
   */
  const sourcesOf = async (p: PaneNow): Promise<{ list: Array<{ file: string; source: string | null; base: string | null; guess: boolean }>; unlisted: boolean }> => {
    const out: Array<{ file: string; source: string | null; base: string | null; guess: boolean }> = []
    let unlisted = false
    const guessed = new Set(p.guess?.transcripts ?? [])
    const add = async (file: string, source: string | null, base: string | null, helperSource: (agent: string) => string) => {
      // A guessed session's helpers are as guessed as it is.
      const guess = guessed.has(file)
      out.push({ file, source, base, guess })
      const subs = deps.subagents ? await deps.subagents(file) : []
      if (subs === null) {
        unlisted = true
        log.once('warn', `hired-subagents:${file}`, 'hired-subagents-unlisted', { file })
      }
      for (const sub of subs ?? []) {
        const agent = /agent-([^/]+)\.jsonl$/.exec(sub)?.[1] ?? sub
        out.push({ file: sub, source: helperSource(agent), base, guess })
      }
    }
    for (const t of p.transcripts) await add(t, null, null, (a) => `helper:${a}`)
    // ITS CLAUDE JOBS' TRANSCRIPTS, and their helpers': a Codex job they start is the pane's.
    for (const c of claude.values()) {
      const r = records.get(c.key)
      if (r?.paneId !== p.id || !c.state.transcript) continue
      await add(c.state.transcript, `claude-job:${c.state.id}`, c.state.cwd, () => `claude-job:${c.state.id}`)
    }
    return { list: out, unlisted }
  }

  /** Bytes taken so far from chats not read to their first line yet: how far the reader is for one that waits for its turn. */
  let backlogRead = 0
  /** The chats that say whether this job's agent was told: the one its launch stands in, and its owner's, where it may have been resumed. */
  const decidingChats = (r: QuestRecord): Follow[] => {
    const launch = r.extra?.['launch']
    const by = typeof launch === 'string' ? [...follows.values()].filter((f) => f.book.launches.some((l) => l.toolUseId === launch)) : []
    const helper = r.parentKey?.startsWith('helper:') ? r.parentKey.slice('helper:'.length) : null
    const owners = [...follows.values()].filter((f) => (helper ? f.source === `helper:${helper}` : f.source === null && r.sessionId !== null && path.basename(f.file, '.jsonl') === r.sessionId))
    return [...new Set([...by, ...owners])]
  }
  const undecided = (r: QuestRecord): boolean => !isActive(r) && r.extra?.['receipt'] !== 'delivered' && r.extra?.['agent'] !== 'claude'

  /**
   * Every pane's launches, by pane (`launches` all of them, `proven` only those
   * from transcripts that are not a guess); and which panes have read their
   * whole history. A pane with a guessed session is never read in full: what
   * only the guess explains is not counted as its.
   */
  const followAll = async (panes: readonly PaneNow[], now: number): Promise<{ launches: Map<string, CodexLaunch[]>; proven: Map<string, CodexLaunch[]>; covered: Set<string> }> => {
    const launches = new Map<string, CodexLaunch[]>()
    const proven = new Map<string, CodexLaunch[]>()
    const covered = new Set<string>()
    const wanted = new Set<string>()
    const page = deps.limits?.backfill ?? BACKFILL_BYTES
    let budget = page
    // A CRUMB OF THE PAGE IS NOT USED: less than one line, and stepFollow reads all that is left of that chat instead.
    const room = (): number => (budget < page / 8 ? 0 : budget)
    const step = async (f: Follow): Promise<void> => {
      const whole = f.complete
      const read = await stepFollow(f, room(), now).then((n) => { f.unreadable = false; return n }, (err) => {
        log.once('warn', `hired-follow:${f.file}`, 'hired-follow-failed', { err: String(err) })
        f.complete = false
        f.failed = true
        return 0
      })
      budget -= read
      if (!whole) backlogRead += read
      if (f.failed) f.unreadable = true
      if (f.failed) retry.fail(f.file, now)
      else retry.ok(f.file)
      f.failed = false
    }
    // THE CHATS THAT DECIDE SOMETHING FIRST (main/deciding): the rest of the page is for the others.
    for (const f of new Set([...records.values()].filter(undecided).flatMap(decidingChats))) if (!f.complete && retry.due(f.file, now)) await step(f)
    for (const p of panes) {
      const list: CodexLaunch[] = []
      const sure: CodexLaunch[] = []
      const { list: sources, unlisted } = await sourcesOf(p)
      let all = !unlisted && p.guess === null
      for (const s of sources) {
        wanted.add(s.file)
        const f = followFor(s.file, s.source, s.base)
        // One transcript that cannot be read is its own trouble: it is asked again, after a pause that grows.
        if (retry.due(s.file, now)) await step(f)
        if (!f.complete) all = false
        list.push(...f.book.launches)
        if (!s.guess) sure.push(...f.book.launches)
      }
      launches.set(p.id, list.sort((a, b) => a.at - b.at))
      proven.set(p.id, sure.sort((a, b) => a.at - b.at))
      if (all && p.transcripts.length > 0) covered.add(p.id)
    }
    for (const file of [...follows.keys()]) if (!wanted.has(file)) follows.delete(file)
    return { launches, proven, covered }
  }

  // --- Codex records ------------------------------------------------------------

  const track = (file: string, size = 0, mtimeMs = 0): Track => {
    let t = tracks.get(file)
    if (!t) {
      t = { file, size, mtimeMs, through: 0, facts: newRolloutFacts(), loaded: false, read: false, savedAt: 0, misses: 0, missRun: null, writer: null, atWork: false, readFailed: false, ident: null, print: null }
      tracks.set(file, t)
    }
    return t
  }

  /** Read on in a record from where it was left. Returns bytes read. */
  const readTrack = async (t: Track, budget: number, now: number): Promise<number> => {
    if (!t.loaded) {
      t.loaded = true
      const cp = await deps.checkpoints?.load(t.file, ROLLOUT_KIND, isRolloutFacts)
      if (cp) {
        t.through = cp.through
        t.facts = cp.facts
      }
    }
    const st = await deps.stat(t.file)
    if (!st) {
      // GONE, NOT SLOW: Codex compresses its older records (`rollout-….jsonl.zst`) and the
      // `.jsonl` is no more. A record that is not there has nothing left to read; waiting for it kept every
      // pane's Codex history "still being read" for good. A failed look is not a proof of that.
      if (!deps.missing || (await deps.missing(t.file)) !== true) return 0
      // ITS COMPRESSED COPY SAYS HOW IT ENDED, when that is still owed: a job harNES last knew at work, or one
      // started since harNES last ran. Read whole, once.
      const r = records.get(keyOfFile(t) ?? '')
      if (!t.read && deps.scanPacked && (r ? isActive(r) || isUnknown(r) : (heads.get(t.file)?.startedAt ?? 0) >= (lastRan ?? 0) - LAST_RUN_SLACK_MS)) {
        const f = newRolloutFacts()
        const got = await deps.scanPacked(t.file, (buf, off) => {
          if (rolloutLineWanted(buf.subarray(0, 200).toString('latin1'))) absorbRollout(f, buf.toString('utf8'), off)
        })
        // Could not be read: asked again (core/retry), and nothing is said of it meanwhile.
        if (got === 'failed') {
          t.readFailed = true
          return 0
        }
        t.readFailed = false
        if (got !== 'none') {
          t.facts = f
          t.mtimeMs = got.mtimeMs
          if (f.id) fileOf.set(f.id, t.file)
        }
      }
      t.read = true
      return 0
    }
    if (await replacedSince(t, t.file, st)) {
      // Replaced, cut short or rewritten: what it said no longer holds; read it again from nothing.
      log.once('info', `hired-read-replaced:${t.file}:${identOf(st)}:${st.size}`, 'hired-read-replaced', { file: t.file })
      if (t.facts.id && fileOf.get(t.facts.id) === t.file) fileOf.delete(t.facts.id)
      t.through = 0
      t.facts = newRolloutFacts()
      t.read = false
      t.print = null
    }
    t.ident = identOf(st)
    if (st.size !== t.size) {
      t.misses = 0
      t.missRun = null
    }
    t.size = st.size
    t.mtimeMs = st.mtimeMs
    if (st.size === t.through) {
      t.read = true
      return 0
    }
    // PAGED, a first read too: a scan whose budget is spent reads nothing more, and a record
    // not read to its end is not published and leaves its panes' history not read in full.
    if (budget <= 0) {
      t.read = false
      return 0
    }
    const from = t.through
    // Folded into a copy, kept only when the whole page read succeeded: a read that fails half way adds nothing.
    const f: RolloutFacts = structuredClone(t.facts)
    let readId: FileIdentity | null = null
    let through: number
    let end = st.size
    try {
      const visit = (buf: Buffer, off: number) => {
        if (!rolloutLineWanted(buf.subarray(0, 200).toString('latin1'))) return
        absorbRollout(f, buf.toString('utf8'), off)
      }
      const onId = (id: FileIdentity) => {
        readId = id
      }
      // One page; a line longer than it is read whole by a page grown until it fits.
      let page = Math.max(1, budget)
      end = Math.min(st.size, from + page)
      through = await deps.scan(t.file, from, end, visit, onId)
      while (through === from && end < st.size) {
        page *= 4
        end = Math.min(st.size, from + page)
        through = await deps.scan(t.file, from, end, visit, onId)
      }
    } catch (err) {
      log.once('warn', `hired-read:${t.file}`, 'hired-read-failed', { err: String(err) })
      t.readFailed = true
      return 0
    }
    t.readFailed = false
    const got = readId as FileIdentity | null
    if (got && t.ident !== null && `${got.dev}:${got.ino}` !== t.ident) {
      // Another file at the path by the time it was read: read it whole next look.
      t.ident = '?'
      return 0
    }
    t.through = through
    t.facts = f
    // Read to its end as it stood at this look (a last line still being written waits): what it says can be published.
    t.read = end >= st.size
    t.print = await readPrint(got ? [got] : [], t.file, t.through)
    if (f.id) fileOf.set(f.id, t.file)
    if (deps.checkpoints && t.through > 0 && (now - t.savedAt >= CHECKPOINT_MS || !turnOpen(f))) {
      t.savedAt = now
      await deps.checkpoints.save(t.file, ROLLOUT_KIND, t.through, f, got)
    }
    return t.through - from
  }

  /** The record a Codex file backs: by the id read from it, else by the saved record that names the file (one unreadable has no id read). */
  const keyOfFile = (t: Track): string | null => {
    const id = t.facts.id ?? heads.get(t.file)?.id ?? null
    if (id) return questKey({ kind: 'hired', profile: null, nativeId: id })
    for (const [k, r] of records) {
      const f = r.extra?.['file']
      if (r.extra?.['agent'] === 'codex' && typeof f === 'string' && samePath(f) === samePath(t.file)) return k
    }
    return null
  }

  const writerState = (t: Track): WriterState => {
    if (t.writer) return 'present'
    if (!writersKnown) return 'unknown'
    return t.misses >= WRITER_MISSES ? 'gone' : 'unknown'
  }

  // --- the process table ----------------------------------------------------------

  /** A process that runs `codex exec`, as its command line reads. */
  const CODEX_EXEC_LINE = /(?:^|[\s/])codex(?:\s+-{1,2}[\w-]+(?:[=\s]+(?!exec\b)\S+)?)*\s+exec\b/

  /**
   * BIRTHS, from the table when it carries them (the shared snapshot does),
   * else asked. Null only when some were wanted and none could be read.
   */
  const birthsOf = async (pids: readonly number[], table: ProcTable | null): Promise<Map<number, number> | null> => {
    const out = new Map<number, number>()
    const ask: number[] = []
    for (const pid of new Set(pids)) {
      const b = table?.get(pid)?.birth
      if (typeof b === 'number' && Number.isFinite(b)) out.set(pid, b)
      else ask.push(pid)
    }
    if (ask.length === 0) return out
    const got = deps.births ? await deps.births(ask) : null
    if (got === null) return out.size ? out : null
    for (const [pid, b] of got) out.set(pid, b)
    return out
  }

  /**
   * The moment a look stands for: when the table's read began, on the host's
   * liveness clocks (monotonic, so a small wall-clock jump cannot shorten the
   * time between two looks), within its clock epoch. A table that carries no
   * clock (a test's, a replay's) stands at this feature's own clock.
   */
  const sampleOf = (table: ProcTable | null, now: number): LivenessSample => ({ wall: table?.wall ?? now, mono: table?.mono ?? now, epoch: table?.epoch ?? 0 })

  const scanProcs = async (now: number, panes: readonly PaneNow[]): Promise<{ table: ProcTable | null; panePids: Map<number, string> }> => {
    const panePids = new Map<number, string>()
    for (const p of panes) {
      const pid = deps.panePid?.(p.id) ?? null
      if (pid !== null) panePids.set(pid, p.id)
    }
    const table = deps.procs ? await deps.procs() : null
    if (!table) {
      // A failed or partial look: no miss is counted on it.
      writersKnown = false
      return { table, panePids }
    }
    // A BROKEN RUN: misses counted before the Mac slept, the clock jumped, or
    // a long gap between looks do not carry on into this one.
    const sample = sampleOf(table, now)
    if (lastProcSample && discontinuous(lastProcSample, sample, PROC_RUN_GAP_MS)) {
      for (const t of tracks.values()) {
        t.misses = 0
        t.missRun = null
      }
      claudeMisses.clear()
    }
    lastProcSample = sample
    // The same shared snapshot read again (a replay, a fast tick) is not a new look.
    const repeat = table.seq !== undefined && table.seq === lastProcSeq
    lastProcSeq = table.seq ?? null
    const execs = [...table].filter(([, row]) => CODEX_EXEC_LINE.test(row.command)).map(([pid]) => pid)
    // Saved ephemeral runs still at work, and those known running: their births are checked too, wherever they now live.
    const knownPids: number[] = []
    for (const j of ephemeral.values()) if (!j.ended) knownPids.push(j.pid)
    for (const r of records.values()) {
      if (r.kind === 'hired' && r.nativeId.startsWith('codex-ephemeral:') && isActive(r) && !ephemeral.has(r.nativeId) && r.process) knownPids.push(r.process.pid)
    }
    const births = await birthsOf([...execs, ...knownPids.filter((pid) => table.has(pid))], table)
    // WHO WRITES WHICH RECORD.
    let open = deps.openRollouts ? await deps.openRollouts(execs) : null
    // The open-file listing spanned a sleep, wake or jump since the table was read: it is no look.
    // (Only a table stamped on the host's liveness clocks can be compared with them.)
    if (open !== null && deps.clock && table.mono !== undefined && discontinuous(sample, deps.clock())) open = null
    writersKnown = open !== null
    const next = new Map<string, { pid: number; birth: number | null }>()
    for (const [pid, files] of open ?? []) for (const f of files) next.set(samePath(f), { pid, birth: births?.get(pid) ?? null })
    // WHO WRITES WHAT COULD NOT BE LISTED (a Mac too loaded): a writer known before, still running by pid and birth, still is.
    if (open === null) for (const [f, w] of writers) if (w.birth !== null && table.has(w.pid) && Math.abs((births?.get(w.pid) ?? NaN) - w.birth) < 1_000) next.set(f, w)
    writers = next
    for (const [f] of next) {
      // A record written now, wherever its folder: follow it (a job resumed from an older day).
      const real = [...(open?.values() ?? [])].flat().find((x) => samePath(x) === f) ?? f
      if (!tracks.has(real) && ![...tracks.keys()].some((k) => samePath(k) === f)) track(real)
    }
    for (const t of tracks.values()) {
      const w = writers.get(samePath(t.file)) ?? null
      t.writer = w
      if (w) t.writerAt = now
      if (w) {
        t.misses = 0
        t.missRun = null
      } else if (writersKnown && (t.read || provisional.has(t.file) || t.readFailed) && !repeat) {
        // Counted once its evidence is in (a restored record is read again first), a scan apart on the liveness clock.
        // A row shown before its read, or a record that cannot be read, is aged by the looks alone: no read is waited for.
        t.missRun = addMiss(t.missRun, sample, WRITER_MISS_RULE).misses
        t.misses = t.missRun.count
      }
    }
    writerPanes = new Map()
    for (const [file, w] of writers) {
      const paneId = paneOfProcess(w.pid, table, panePids)
      if (paneId) writerPanes.set(file, paneId)
    }
    // THE SHELL THAT HOSTS EACH WRITER: a background Bash's shell writes its
    // output to `<tasks>/<task id>.output`, and the `codex exec` it runs is
    // its descendant, whatever its own output is redirected to.
    writerTasks = new Map()
    const hostWanted = [...writers].filter(([, w]) => w.birth !== null)
    if (hostWanted.length && deps.stdoutOf) {
      const chains = new Map<string, number[]>()
      for (const [file, w] of hostWanted) chains.set(file, ancestorsOf(w.pid, table, panePids))
      const birthNow = (pid: number): number | null => table.get(pid)?.birth ?? null
      // A pid whose birth is not the one it had when asked is another process: asked again.
      const ask = [...new Set([...chains.values()].flat())].filter((pid) => {
        const c = hostCache.get(pid)
        return !c || c.birth !== birthNow(pid) || c.birth === null
      })
      if (ask.length) {
        const outs = await deps.stdoutOf(ask)
        for (const pid of ask) hostCache.set(pid, { birth: birthNow(pid), task: taskOfOutput(outs.get(pid) ?? '') })
      }
      for (const [file, chain] of chains) {
        const task = chain.map((pid) => hostCache.get(pid)?.task ?? null).find((x) => x !== null) ?? null
        if (task) writerTasks.set(file, task)
      }
      // Pids gone from the table are forgotten: a reused pid is asked again.
      for (const pid of [...hostCache.keys()]) if (!table.has(pid)) hostCache.delete(pid)
    }
    // EPHEMERAL RUNS: they write no record. Known by pid AND birth, never pid
    // alone (a reused pid is not the run), and once known, followed by that
    // identity wherever the process now lives: a run re-parented to launchd,
    // or found again after harNES restarted, is still the pane's that owned it.
    /** The run known as (pid, birth), by the table alone: alive, unknown (its birth unread), or gone and why. */
    const identity = (pid: number, birth: number): 'alive' | 'unknown' | 'pid-gone' | 'birth-mismatch' => {
      if (!table.has(pid)) return 'pid-gone'
      const got = births?.get(pid)
      if (got === undefined) return 'unknown'
      return Math.abs(got - birth) < 1_000 ? 'alive' : 'birth-mismatch'
    }
    /**
     * THE TABLE SAYS ITS PID IS GONE: a direct look at that pid confirms it
     * (or finds it, with its birth: the table was partial). A changed birth
     * in the table is the tracked pid seen, so it stands on one look. A look
     * that cannot tell is unknown, never an end.
     */
    const confirmed = async (pid: number, birth: number): Promise<'alive' | 'unknown' | 'pid-gone' | 'birth-mismatch'> => {
      const was = pid > 0 ? identity(pid, birth) : 'unknown'
      if (was !== 'pid-gone') return was
      const look = deps.lookPid ? await deps.lookPid(pid) : null
      if (look === null) return 'unknown'
      if (!look.present) return 'pid-gone'
      log.once('info', 'hired-table-partial', 'hired-table-partial', {})
      if (look.birth === null) return 'unknown'
      return Math.abs(look.birth - birth) < 1_000 ? 'alive' : 'birth-mismatch'
    }
    const endEphemeral = async (j: Ephemeral, at: number | null, evidence: 'pid-gone' | 'birth-mismatch', from: string): Promise<void> => {
      // Gone. Its answer file, if written, is all there is: ENDED or OUTCOME UNKNOWN, never DONE.
      j.ended = true
      j.endedAt = at
      j.goneAt = now
      j.answer = j.outFile ? ((await deps.readText?.(j.outFile))?.trim() || null) : null
      logCorrection({ at: sample.wall, pane: j.paneId || null, quest: j.id, attempt: 'run', kind: 'codex', from, evidence, samples: 1, to: ephemeralEnd(j.answer) })
    }
    // Saved runs still at work: back first, with the pane that owned them, and checked by identity.
    for (const r of [...records.values()]) {
      if (r.kind !== 'hired' || !r.nativeId.startsWith('codex-ephemeral:') || ephemeral.has(r.nativeId)) continue
      // At work when saved, or kept unverified by an earlier run (it still ages out from its last sighting).
      if (!isActive(r) && r.extra?.['unverified'] !== true) continue
      const out = typeof r.extra?.['outFile'] === 'string' ? (r.extra['outFile'] as string) : null
      const route = r.extra?.['route']
      const j: Ephemeral = {
        id: r.nativeId, pid: r.process?.pid ?? 0, birth: r.process?.birth ?? 0, paneId: r.paneId ?? '',
        route: route === 'scratch' || route === 'process' ? route : 'process', startedAt: r.startedAt ?? now,
        outFile: out, model: (r.extra?.['model'] as string | null) ?? null, effort: (r.extra?.['effort'] as string | null) ?? null,
        task: (r.extra?.['task'] as string | null) ?? null, ended: false, endedAt: null, goneAt: null, seenAt: r.lastObservedAt, answer: null,
        chain: null, panePid: null,
      }
      ephemeral.set(r.nativeId, j)
      // NO PROCESS ON RECORD (no pid, or no birth): it can never be checked, so
      // nothing says it ended. Kept as unverified, outcome unknown since its
      // last sighting, never a definite end; it leaves the log RECENT_MS after
      // that sighting.
      if (!r.process || j.pid <= 0 || !(j.birth > 0)) {
        j.ended = true
        j.unverified = true
        j.endedAt = null
        j.goneAt = now
        log.once('info', `hired-ephemeral-unverified:${r.nativeId}`, 'hired-ephemeral-unverified', {})
        continue
      }
      const was = await confirmed(j.pid, j.birth)
      // Gone while harNES was not looking: it ended, when is not known (its last sighting is not its end).
      if (was === 'pid-gone' || was === 'birth-mismatch') await endEphemeral(j, null, was, r.state)
      else if (was === 'alive') j.seenAt = now
    }
    const fresh: Ephemeral[] = []
    for (const [pid, row] of table) {
      const e = ephemeralExec(row.command)
      // The outermost: `node codex exec` runs the native `codex exec` under it.
      if (!e || ephemeralExec(table.get(row.ppid)?.command ?? '')) continue
      const birth = births?.get(pid)
      if (birth === undefined) continue
      const id = ephemeralId(pid, birth)
      if (ephemeral.has(id)) continue
      // A NEW run is taken only under a board pane; a known one keeps its pane wherever it now lives.
      const paneId = paneOfProcess(pid, table, panePids)
      if (!paneId) continue
      const pane = panes.find((p) => p.id === paneId)
      const inScratch = Boolean(e.outFile && pane?.scratchIds?.some((n) => e.outFile!.includes(`/s/${n}/`)))
      const chain = processChain(pid, table, panePids)
      const job: Ephemeral = {
        id, pid, birth, paneId, route: inScratch ? 'scratch' : 'process', startedAt: birth, outFile: e.outFile, model: e.model, effort: e.effort,
        task: null, ended: false, endedAt: null, goneAt: null, seenAt: now, answer: null,
        chain: chain.path, panePid: chain.panePid,
      }
      ephemeral.set(id, job)
      fresh.push(job)
      log.info('hired-ephemeral', { id, pane: paneId })
    }
    if (fresh.length && deps.stdoutOf) {
      // Its own stdout, else the nearest ancestor's (the background shell that runs it).
      const chains = new Map(fresh.map((j) => [j.id, ancestorsOf(j.pid, table, panePids)]))
      const ask = [...new Set([...chains.values()].flat())]
      const out = await deps.stdoutOf(ask)
      for (const j of fresh) j.task = (chains.get(j.id) ?? []).map((pid) => taskOfOutput(out.get(pid) ?? '')).find((x) => x !== null) ?? null
    }
    for (const j of ephemeral.values()) {
      if (j.ended || j.pid <= 0) continue
      const was = await confirmed(j.pid, j.birth)
      // Its pid is there and its birth could not be read, or the look failed: unknown, not an end.
      if (was === 'alive') j.seenAt = now
      if (was === 'alive' || was === 'unknown') continue
      // Seen to go between two looks: ended by this look.
      await endEphemeral(j, now, was, 'working')
    }
    procsDone = true
    return { table, panePids }
  }

  /** CLAUDE'S BACKGROUND JOBS, every profile: state, live process (by pid and birth), and whose. */
  /** The label of the pane a job's own link names: one on the board, or one that closed and is still being read. Null: neither. */
  const linkOwner = (paneId: string): string | null => {
    const p = onBoard(paneId) ? host.panes.get(paneId) : undefined
    return p ? paneLabel(p.slot, p.cwd.split('/').filter(Boolean).pop() ?? p.id, p.label) : (gonePanes.get(paneId)?.label ?? null)
  }

  const scanClaude = async (now: number, table: ProcTable | null, panePids: Map<number, string>): Promise<void> => {
    if (!deps.claudeJobs) return
    const roots = deps.claudeRoots?.() ?? [null]
    const seen = new Set<string>()
    /** Profiles whose folders could not be read this look: their jobs are kept as they were, not settled. */
    const unread = new Set<string | null>()
    /** Jobs whose state file could not be read whole this look. */
    const torn = new Set<string>()
    /** Jobs whose liveness could not be told this look: their records are left as they were. */
    const unsure = new Set<string>()
    for (const root of roots) {
      const states = await deps.claudeJobs(root, (id) => {
        const key = questKey({ kind: 'hired', profile: root, nativeId: `claude-job:${id}` })
        // It stands as it was last read.
        seen.add(key)
        torn.add(key)
      })
      const sessions = deps.bgSessions ? await deps.bgSessions(root) : []
      if (states === null) {
        unread.add(root)
        for (const [k, c] of claude) if (c.root === root) seen.add(k)
        continue
      }
      const pids = (sessions ?? []).map((s) => s.pid).filter((pid) => !table || table.has(pid))
      const births = pids.length ? (table ? await birthsOf(pids, table) : deps.births ? await deps.births(pids) : null) : null
      // REJOINED BY JOB ID on every look, never by a pid kept from before: a
      // resumed job runs under a new pid, and an old pid may be someone else's.
      const live = new Map<string, BgSession>()
      const unknownLive = new Set<string>()
      for (const s of sessions ?? []) {
        if (table && !table.has(s.pid)) continue
        // A reused pid is not the job's: the birth its record states must be the process's.
        // No birth stated, or one that cannot be read: whether it lives is unknown, not no.
        if (!s.procStart || !Number.isFinite(Date.parse(s.procStart))) {
          unknownLive.add(s.jobId)
          continue
        }
        const got = births?.get(s.pid)
        // The birth could not be read: whether it lives is unknown, not yes.
        if (!births || got === undefined) {
          if (!births || !table || table.has(s.pid)) unknownLive.add(s.jobId)
          continue
        }
        if (!bornThen(s.procStart, got)) continue
        live.set(s.jobId, { ...s, birth: got })
      }
      // One session that proves the job alive outranks another that cannot say.
      for (const id of live.keys()) unknownLive.delete(id)
      for (const st of states) {
        const key = questKey({ kind: 'hired', profile: root, nativeId: `claude-job:${st.id}` })
        seen.add(key)
        // The session folder could not be listed, or a session's birth not read: liveness unknown.
        if (sessions === null || unknownLive.has(st.id)) unsure.add(key)
        const asks = live.get(st.id)
        // Waiting by its session file alone (a permission prompt): what for, in Claude Code's words. On a copy: the read is kept for the next look.
        const state = asks?.status === 'waiting' && asks.waitingFor && !st.waits && st.phase !== 'blocked' ? { ...st, ask: `waiting for: ${asks.waitingFor}` } : st
        claude.set(key, { key, root, state, live: live.get(st.id) ?? null, sessions: (sessions ?? []).filter((x) => x.jobId === st.id) })
      }
    }
    for (const k of [...claude.keys()]) if (!seen.has(k)) claude.delete(k)
    for (const k of [...claudeMisses.keys()]) if (!claude.has(k)) claudeMisses.delete(k)
    for (const k of [...rests.keys()]) if (!claude.has(k)) rests.delete(k)
    for (const k of [...quiets.keys()]) if (!claude.has(k)) quiets.delete(k)
    for (const f of [...interrupts.keys()]) if (![...claude.values()].some((c) => c.state.transcript === f)) interrupts.delete(f)
    // Whose: its harNES link, else (while it lives) the pane its daemon names.
    for (const c of claude.values()) {
      const prev = records.get(c.key)
      // Not read, or not known to live or not: what was last said stands.
      // ITS OWN RECORD, WRITTEN SINCE, IS A WORD OF ITS OWN: that it asks, or how it ended, needs no process to say so.
      const saysAnew = c.state.restedAt === undefined && (c.state.phase !== 'working' || c.state.waits === true) && !(prev && writtenOn(c.state, prev) === claudeWritten(c.state))
      if (unread.has(c.root) || (unsure.has(c.key) && prev && !saysAnew)) {
        if (prev) held.delete(c.key)
        continue
      }
      // A NEW JOB WHOSE PROCESS COULD NOT BE CHECKED, its state naming a board
      // pane: shown at its own word, marked unverified, never left out.
      if (unsure.has(c.key) && !prev) {
        if (!c.state.linkPane || !linkOwner(c.state.linkPane)) continue
        const pane = host.panes.get(c.state.linkPane)
        const said = claudeJobState(c.state, { status: null }, now, false)
        put(newRecord('hired', `claude-job:${c.state.id}`, {
          profile: c.root,
          attemptId: claudeRun(c.state, undefined, null),
          paneId: c.state.linkPane, sessionId: c.state.sessionId, generation: pane ? bindingOf(pane).generation : null, ownerProof: ROUTE_PROOF.link,
          ownerLabel: linkOwner(c.state.linkPane),
          title: c.state.name ?? c.state.intent?.split('\n')[0]?.slice(0, 72) ?? null,
          state: said, startedAt: c.state.createdAt, lastObservedAt: now,
          endedAt: claudeJobEndedAt(c.state, said),
          cause: said === 'stopped' ? recordedStopCause(null) : null,
          evidence: [{ source: 'claude-job', fileId: c.state.id, offset: null, eventId: `${c.state.id}:${c.state.phase}:${c.state.updatedAt ?? 0}`, eventAt: c.state.updatedAt }],
          extra: { agent: 'claude', route: 'link', phase: c.state.phase, file: c.state.transcript, model: c.state.model, aliveAt: c.state.updatedAt, unverified: true },
        }))
        log.info('claude-job', { id: c.state.id, pane: c.state.linkPane, via: 'link', unverified: true })
        continue
      }
      let paneId: string | null = null
      let route: Route | null = null
      if (c.state.linkPane && linkOwner(c.state.linkPane)) {
        paneId = c.state.linkPane
        route = 'link'
      } else if (prev?.paneId && prev.ownerProof && prev.ownerProof !== 'ambiguous') {
        paneId = prev.paneId
        route = (prev.extra?.['route'] as Route | undefined) ?? 'link'
      } else if (c.live && table) {
        paneId = paneOfProcess(c.live.pid, table, panePids)
        route = paneId ? 'process' : null
      }
      // The walk that ties it, again on every look while it lives (evidence for an outside check).
      if (route === 'process' && c.live && table) c.chain = processChain(c.live.pid, table, panePids)
      // STARTED SINCE HARNES LAST RAN, by a pane nobody knows any more: listed under CLOSED PANES, not left out.
      const orphan = !paneId && !prev && c.state.linkPane !== null && (c.state.createdAt ?? 0) >= (lastRan ?? startedAt) - LAST_RUN_SLACK_MS
      if (orphan) {
        paneId = c.state.linkPane
        route = 'link'
      }
      if (!paneId || !route) {
        if (!prev) continue
      }
      const pane = paneId ? host.panes.get(paneId) : undefined
      // INTERRUPTED, AND AT REST SINCE: nobody but the owner can make it go on.
      const rest = c.state.restedAt === undefined ? await restOf(c, prev, sampleOf(table, now), now) : c.state.restedAt
      if (rest !== null) c.state = restedJob(c.state, rest)
      else if (c.live && isQuiet(c, sampleOf(table, now))) c.state = { ...c.state, quiet: true }
      const state = claudeJobState(c.state, c.live, now, prev ? isActive(prev) || prev.extra?.['sawWork'] === true : false)
      // WRITTEN AS WORKING, NO PROCESS OF ITS OWN, past the grace: a correction
      // only once two looks a scan apart agree, the run unbroken by sleep or a
      // clock jump. A look that could not read the table counts for nothing.
      if (prev && isActive(prev) && !c.live && c.state.phase === 'working' && (state === 'lost-contact' || state === 'outcome-unknown')) {
        if (deps.procs && !table) {
          held.delete(c.key)
          continue
        }
        const sample = sampleOf(table, now)
        const m = addMiss(claudeMisses.get(c.key), sample, CLAUDE_MISS_RULE)
        claudeMisses.set(c.key, m.misses)
        if (!m.confirmed) {
          held.delete(c.key)
          continue
        }
        // A session file still names a process for it: a direct look at that pid must find it gone
        // (or another process) before the table's word is taken; a look that cannot tell decides nothing.
        let alive = false
        let unsureLook = false
        for (const sess of c.sessions) {
          const look = deps.lookPid ? await deps.lookPid(sess.pid) : null
          if (look === null || (look.present && (look.birth === null || !sess.procStart))) unsureLook = true
          else if (look.present && bornThen(sess.procStart!, look.birth!)) alive = true
        }
        if (alive || unsureLook) {
          held.delete(c.key)
          continue
        }
        claudeMisses.delete(c.key)
        logCorrection({
          at: sample.wall, pane: prev.paneId, quest: `claude-job:${c.state.id}`, attempt: prev.attemptId, kind: 'claude-job',
          from: prev.state, evidence: 'no-live-process', samples: m.misses.count, to: state,
        })
      } else claudeMisses.delete(c.key)
      const quest: QuestState = state
      const run = claudeRun(c.state, prev, c.live)
      const same = prev?.attemptId === run
      // The rest it left is remembered while it is that run: its process back, it is the same rest, dismissed or not.
      const restedLast = same && c.state.restedAt === undefined ? (prev.extra?.['restedAt'] ?? prev.extra?.['restedLast']) : undefined
      const r = newRecord('hired', `claude-job:${c.state.id}`, {
        profile: c.root,
        attemptId: run,
        paneId: prev?.detachedAt ? prev.paneId : (paneId ?? prev?.paneId ?? null),
        sessionId: c.state.sessionId,
        generation: pane ? bindingOf(pane).generation : (prev?.generation ?? null),
        ownerProof: route ? ROUTE_PROOF[route] : (prev?.ownerProof ?? null),
        ownerLabel: paneId ? linkOwner(paneId) : null,
        title: c.state.name ?? c.state.intent?.split('\n')[0]?.slice(0, 72) ?? null,
        state: quest,
        startedAt: c.state.createdAt,
        lastObservedAt: now,
        endedAt: claudeJobEndedAt(c.state, state),
        // Its own state file says stopped: a proved stop, at the time it gives.
        cause: state === 'stopped' ? recordedStopCause(null) : null,
        process: c.live ? { pid: c.live.pid, birth: c.live.birth ?? 0 } : null,
        evidence: [{ source: 'claude-job', fileId: c.state.id, offset: null, eventId: `${c.state.id}:${c.state.phase}:${c.state.updatedAt ?? 0}`, eventAt: c.state.updatedAt }],
        detachedAt: prev?.detachedAt ?? (orphan ? now : null),
        extra: { agent: 'claude', route: route ?? null, waitingFor: c.live?.waitingFor ?? null, ...(c.state.restedAt !== undefined ? { restedAt: c.state.restedAt } : {}), ...(typeof restedLast === 'number' ? { restedLast } : {}), phase: c.state.phase, file: c.state.transcript, model: c.state.model, aliveAt: c.live ? now : Math.max(c.state.updatedAt ?? 0, same && typeof prev.extra?.['aliveAt'] === 'number' ? prev.extra['aliveAt'] : 0) || null },
      })
      if (!prev?.paneId && paneId) log.info('claude-job', { id: c.state.id, pane: paneId, via: route })
      put(r)
      held.delete(c.key)
    }
    // Saved jobs whose folders are gone: settled. A profile not read this look says nothing.
    for (const r of [...records.values()]) {
      if (!r.nativeId.startsWith('claude-job:') || claude.has(questKey(r)) || torn.has(questKey(r)) || unread.has(r.profile)) continue
      // Kept only so that its file is not read as a new job (leavePane): the file is gone, and so may it.
      if (r.detachedAt !== null && !isActive(r) && (isCleared(r) || isSeen(r))) {
        held.delete(questKey(r))
        release(questKey(r))
        continue
      }
      const s = settleUnobserved(r, [])
      held.delete(questKey(r))
      if (s) write(settleFacts(r, s, now))
      else release(questKey(r))
    }
  }

  // --- records ---------------------------------------------------------------------

  /** Merge one observation into the store, keeping what the owner did to the attempt it was done to. */
  const put = (next: QuestRecord, size: number | null = null): void => {
    const k = questKey(next)
    const prev = records.get(k)
    // A DETACHED job is taken back only by a pane on the board.
    let merged = observe(prev, next, onBoard, deps.now())
    // A legacy seen or CLEAR binds to the attempt it was made on, if that is still the one.
    const ended = !isActive(merged)
    const cleared = bindLegacyToken(merged.clearedAttempt, merged.attemptId ?? '', size, ended)
    const seen = bindLegacyToken(merged.seenAttempt, merged.attemptId ?? '', size, ended)
    if (cleared !== merged.clearedAttempt || seen !== merged.seenAttempt) merged = { ...merged, clearedAttempt: cleared, seenAttempt: seen }
    write(merged)
  }

  const ROUTE_RANK: Record<Route, number> = { scratch: 3, output: 3, link: 3, process: 2, launch: 1 }
  const isProof = (p: QuestRecord['ownerProof']): boolean => p !== null && p !== 'ambiguous' && p !== 'heuristic' && p !== 'legacy'

  /** The owner a record already proved (persisted with it), or its OWNER UNKNOWN. */
  const keptOf = (prev: QuestRecord | undefined): Owner | Ambiguous | null => {
    if (!prev) return null
    if (prev.ownerProof === 'ambiguous') {
      const c = prev.extra?.['candidates']
      const rank = prev.extra?.['conflictRank']
      return {
        ambiguous: true,
        candidates: typeof c === 'string' && c ? c.split(',') : [],
        ...(typeof rank === 'number' ? { rank } : {}),
      }
    }
    if (!prev.paneId || !isProof(prev.ownerProof)) return null
    return {
      paneId: prev.paneId,
      route: (prev.extra?.['route'] as Route | undefined) ?? 'launch',
      task: (prev.extra?.['task'] as string | null | undefined) ?? null,
      launch: (prev.extra?.['launch'] as string | null | undefined) ?? null,
      parentKey: prev.parentKey,
    }
  }

  /**
   * WHO OWNS THIS RECORD NOW, per turn. A proof once found is kept for the
   * turn it was found on (it is persisted with the record). For the same
   * turn, a stronger proof naming another pane replaces it, and an equally
   * strong one is a conflict: OWNER UNKNOWN, with both, until a stronger proof
   * settles it; evidence as strong that names other panes without settling
   * on one (two folders, rival launches) unsettles it the same way. A new
   * turn (a `codex exec resume`) is a new run: the pane proved to run it owns
   * it from then, and with no such proof it is OWNER UNKNOWN, the earlier
   * owner named as a candidate; it never carries over. OWNER UNKNOWN from
   * timing alone gives way to any proof. A detached record stays as it was.
   */
  const ownerNow = (prev: QuestRecord | undefined, found: Owner | Ambiguous | null, attempt: string, newTurn = false): Owner | Ambiguous | null => {
    const kept = keptOf(prev)
    if (prev?.detachedAt) return kept
    if (newTurn && prev) {
      if (found && !isAmbiguous(found)) return found
      const cands = new Set<string>(found && isAmbiguous(found) ? found.candidates : [])
      if (kept && !isAmbiguous(kept)) cands.add(kept.paneId)
      else if (kept) for (const c of kept.candidates) cands.add(c)
      if (cands.size === 0) return null
      return { ambiguous: true, candidates: [...cands], launch: found && isAmbiguous(found) ? (found.launch ?? null) : null }
    }
    if (!kept) return found
    if (isAmbiguous(kept)) {
      if (kept.rank !== undefined && prev?.attemptId === attempt) {
        if (found && !isAmbiguous(found) && ROUTE_RANK[found.route] > kept.rank) return found
        return kept
      }
      return found ?? kept
    }
    if (!found) return kept
    if (isAmbiguous(found)) {
      // Evidence at least as strong as the kept proof that no longer settles on it (another pane, or a
      // launch that fits more jobs than it can have started): OWNER UNKNOWN, until a proof settles it again.
      if (found.strength !== undefined && found.strength >= ROUTE_RANK[kept.route]) {
        return { ambiguous: true, candidates: [...new Set([kept.paneId, ...found.candidates])] }
      }
      return kept
    }
    if (found.paneId === kept.paneId) {
      return { ...kept, ...found, route: ROUTE_RANK[found.route] >= ROUTE_RANK[kept.route] ? found.route : kept.route, task: found.task ?? kept.task, launch: kept.launch ?? found.launch ?? null }
    }
    if (prev && prev.attemptId !== attempt) return found
    if (ROUTE_RANK[found.route] > ROUTE_RANK[kept.route]) return found
    if (ROUTE_RANK[found.route] === ROUTE_RANK[kept.route]) return { ambiguous: true, candidates: [kept.paneId, found.paneId], rank: ROUTE_RANK[found.route] }
    return kept
  }

  /** When each launch's output says it exited, by its launch: read once, after a quit, when nothing else said how the job ended. */
  const outputEnds = new Map<string, number | null>()
  const noteOutputEnd = async (t: Track, owner: Owner | Ambiguous, closed: boolean): Promise<void> => {
    if (isAmbiguous(owner) || !owner.launch || outputEnds.has(owner.launch) || t.writer || !deps.outputEnd || (!closed && !(host.teardowns?.() ?? []).length)) return
    if (t.facts.turn && t.facts.turn.outcome !== 'open') return
    for (const f of follows.values()) {
      const l = f.book.launches.find((x) => x.toolUseId === owner.launch)
      if (!l) continue
      const file = l.outPath ?? l.outFile
      // Only of a job a quit could be taken for: an earlier one has its end.
      if (file && (closed || (host.teardowns?.() ?? []).some((q) => l.at <= q.at))) outputEnds.set(l.toolUseId, await deps.outputEnd(file))
      return
    }
  }

  const codexRecord = (t: Track, owner: Owner | Ambiguous, panes: readonly PaneNow[], now: number, prev: QuestRecord | undefined): QuestRecord | null => {
    const f = t.facts
    const r = jobReading(f)
    if (!r) return null
    const writer = writerState(t)
    // The last time a writer was proved to hold it, or it wrote: the run that saw it alive.
    const prevAlive = typeof prev?.extra?.['aliveAt'] === 'number' ? (prev.extra['aliveAt'] as number) : null
    // By the look that found its writer, never by this scan's own time: the notice of its end can come between the two.
    const aliveAt = writer === 'present' ? Math.max(t.writerAt ?? now, prevAlive ?? -Infinity, f.lastEventAt ?? -Infinity) : Math.max(prevAlive ?? -Infinity, f.lastEventAt ?? -Infinity)
    // SEEN AT WORK, ITS SILENCE COUNTS FROM THE LAST PROOF OF IT, and from this start of harNES: one look
    // that could not say who writes it, at a job quiet for an hour, is no word on it either way.
    if (prev?.attemptId === rolloutAttempt(f) && prev.extra?.['sawWork'] === true) t.atWork = true
    const read = rolloutState(f, writer, t.atWork ? Math.max(t.mtimeMs, prevAlive ?? 0, startedAt) : t.mtimeMs, now, t.atWork)
    if (read === 'working') t.atWork = true
    // BEGUN SO SHORTLY BEFORE A QUIT that its writer was never seen: its launching session was stopped, and it with that (core/quests stoppedWithSession).
    const from = isAmbiguous(owner) || !owner.launch ? null : [...follows].find(([, x]) => x.book.launches.some((l) => l.toolUseId === owner.launch)) ?? null
    const by = !from ? null : path.basename(from[0], '.jsonl')
    // ITS LAUNCHER'S SHELL ENDED BEFORE THE SIGNAL, says its notice, or the end mark in its output: whatever ended it, the quit did not.
    const told = !from || isAmbiguous(owner) ? undefined : from[1].book.over?.[owner.task ?? from[1].book.launches.find((l) => l.toolUseId === owner.launch)?.task ?? '']
    const marked = isAmbiguous(owner) || !owner.launch ? undefined : outputEnds.get(owner.launch)
    const over = told === undefined && marked == null ? null : Math.min(told ?? Infinity, marked ?? Infinity)
    const stoppedNew = (read === 'lost-contact' || read === 'outcome-unknown') && !(prev?.attemptId === rolloutAttempt(f) && prev.process) && !t.writer
      ? (host.teardowns?.() ?? []).find((q) => { const sent = stoppedWithSession(q, { sessionId: by, startedAt: f.turn?.startedAt ?? r.startedAt, seenAt: f.lastEventAt ?? r.startedAt, names: [isAmbiguous(owner) ? null : owner.launch] }); return sent !== null && !(over !== null && over < firstSignal(q)) }) ?? null : null
    // CUT OFF BY HARNES'S OWN QUIT, on a recorded teardown only: STOPPED at that time.
    // Only for a turn known by its own id, which the teardown must name exactly.
    const quit = f.turn?.id ? quitStop(read, prev, rolloutAttempt(f), prevAlive, host.teardowns?.() ?? [], (prev?.process ?? null) as ProcIdentity | null, prev ? questKey(prev) : null) ?? stoppedNew : stoppedNew
    const state: QuestState = quit ? 'stopped-on-quit' : read
    const amb = isAmbiguous(owner)
    const pane = amb ? undefined : panes.find((p) => p.id === owner.paneId)
    const labels = amb ? owner.candidates.map((id) => panes.find((p) => p.id === id)?.label ?? id) : []
    const ambLabel = labels.length ? labels.join(' or ') : (prev?.ownerLabel ?? null)
    const turn = f.turn
    const attempt = rolloutAttempt(f)
    // The generation (and session) the owner had when this turn was proved its: a /clear later does not move it.
    const sameTurn = Boolean(prev && !amb && prev.paneId === owner.paneId && prev.attemptId === attempt && prev.generation !== null)
    return newRecord('hired', r.id, {
      attemptId: attempt,
      parentKey: amb ? null : (owner.parentKey ?? null),
      paneId: prev?.detachedAt ? prev.paneId : amb ? null : owner.paneId,
      sessionId: sameTurn ? (prev!.sessionId ?? pane?.sessionId ?? null) : (pane?.sessionId ?? prev?.sessionId ?? null),
      generation: sameTurn ? prev!.generation : (pane?.generation ?? prev?.generation ?? null),
      ownerProof: amb ? 'ambiguous' : ROUTE_PROOF[owner.route],
      ownerLabel: amb ? ambLabel : (pane?.label ?? prev?.ownerLabel ?? null),
      title: r.task ?? null,
      state,
      startedAt: r.startedAt,
      lastObservedAt: now,
      endedAt: quit ? quit.at : state === 'working' ? null : state === 'lost-contact' || state === 'outcome-unknown' ? (f.lastEventAt ?? t.mtimeMs) : (turn?.endedAt ?? t.mtimeMs),
      cause: quit ? 'harNES quit' : state === 'stopped' ? recordedStopCause(turn?.reason) : state === 'lost-contact' ? 'its writer is gone with no end written' : null,
      // The writer last proved to hold it, kept for its turn while none is seen: what a teardown must have signalled.
      process: t.writer && t.writer.birth !== null ? { pid: t.writer.pid, birth: t.writer.birth } : prev?.attemptId === attempt ? (prev?.process ?? null) : null,
      evidence: [{ source: 'rollout', fileId: t.file, offset: t.through, eventId: turn?.id ? `${turn.id}:${turn.outcome}` : null, eventAt: f.lastEventAt }],
      detachedAt: prev?.detachedAt ?? null,
      extra: {
        agent: 'codex', file: t.file, size: t.size, route: amb ? null : owner.route, task: amb ? null : (owner.task ?? null),
        launch: owner.launch ?? null, model: r.model, effort: r.effort, provider: r.provider,
        aliveAt: Number.isFinite(aliveAt) ? aliveAt : null,
        // A RESUMED JOB: its clock runs from its current turn.
        ...(over !== null && Number.isFinite(over) ? { overAt: over } : {}),
        runStartedAt: f.turns > 1 && typeof f.turn?.startedAt === 'number' ? f.turn.startedAt : null,
        candidates: amb ? owner.candidates.join(',') || null : null,
        conflictRank: amb ? (owner.rank ?? null) : null,
      },
    })
  }

  const ephemeralRecord = (e: Ephemeral, now: number): QuestRecord => {
    const prev = records.get(questKey({ kind: 'hired', profile: null, nativeId: e.id }))
    const pane = host.panes.get(e.paneId)
    const read: HiredState = e.unverified ? 'outcome-unknown' : !e.ended ? 'working' : ephemeralEnd(e.answer)
    // ITS OWN PROCESS WAS SIGNALLED BY A RECORDED QUIT, so it ran until then: with no answer written, the quit stopped it.
    const quit = read === 'outcome-unknown' && !e.unverified ? (host.teardowns?.() ?? []).find((t) => teardownStopped(t, { pid: e.pid, birth: e.birth })) : undefined
    const state: QuestState = quit ? 'stopped-on-quit' : read
    return newRecord('hired', e.id, {
      attemptId: 'run',
      paneId: prev?.detachedAt ? prev.paneId : e.paneId,
      sessionId: pane?.watcher?.sessionId ?? prev?.sessionId ?? null,
      generation: pane ? bindingOf(pane).generation : (prev?.generation ?? null),
      ownerProof: ROUTE_PROOF[e.route],
      ownerLabel: pane ? paneLabel(pane.slot, pane.cwd.split('/').filter(Boolean).pop() ?? pane.id, pane.label) : null,
      title: ephemeralTitle(e),
      state,
      startedAt: e.startedAt,
      // The last look that found it alive; its end only when a look saw it go (null: not known).
      lastObservedAt: e.ended ? (e.endedAt ?? e.seenAt ?? prev?.lastObservedAt ?? null) : now,
      endedAt: quit ? quit.at : e.endedAt,
      cause: quit ? 'harNES quit' : e.unverified ? 'its process was never known, so it could not be checked'
        : !e.ended ? null : e.answer ? 'its answer file was written' : 'its process is gone; nothing says how it ended',
      process: e.unverified ? (prev?.process ?? null) : { pid: e.pid, birth: e.birth },
      evidence: e.unverified ? [] : [{ source: 'process', fileId: null, offset: null, eventId: `${e.id}:${!e.ended ? 'run' : 'end'}`, eventAt: e.ended ? e.endedAt : e.startedAt }],
      detachedAt: prev?.detachedAt ?? null,
      extra: { agent: 'codex', route: e.route, outFile: e.outFile, task: e.task, model: e.model, effort: e.effort, aliveAt: e.seenAt, ...(e.unverified ? { unverified: true } : {}) },
    })
  }

  // --- the scan ----------------------------------------------------------------------

  /** A header whose first line stayed unfinished this long, with the file unchanged, is not a record (at that version). */
  const PARTIAL_GIVE_UP_MS = 10 * 60_000

  const forgetHead = (file: string): void => {
    heads.delete(file)
    headVer.delete(file)
    judged.delete(file)
    headsDirty = true
  }

  /**
   * A KEPT HEADER STILL HOLDS for the file the listing shows: the same file
   * (identity), not cut shorter; and "not a record" only for the very version
   * it was judged on (size and last write), so a header written since is
   * read. One kept by an older build takes the listing's version.
   */
  const headHolds = (f: RolloutFile): boolean => {
    if (!heads.has(f.file)) return false
    const h = heads.get(f.file) ?? null
    const ver = headVer.get(f.file) ?? null
    const id = f.ino !== undefined ? `${f.dev ?? 0}:${f.ino}` : null
    if (ver === null) {
      if (h === null) {
        forgetHead(f.file)
        return false
      }
      headVer.set(f.file, { size: f.size, mtimeMs: f.mtimeMs, id })
      headsDirty = true
      return true
    }
    const other = ver.id !== null && id !== null && ver.id !== id
    const stale = h === null ? f.size !== ver.size || f.mtimeMs !== ver.mtimeMs : f.size < ver.size
    if (other || stale) {
      log.once('info', `hired-head-stale:${f.file}:${id}:${f.size}`, 'hired-head-stale', { file: f.file })
      forgetHead(f.file)
      return false
    }
    return true
  }

  /**
   * READ A RECORD'S HEADER, kept once known with the version of the file it
   * was read from: a record, or (its whole first line read) not one. A header
   * not readable yet is not kept, so a first look while Codex is still
   * writing it cannot hide the job; it is tried again. One left unfinished
   * and unchanged for PARTIAL_GIVE_UP_MS is kept as not a record for that
   * version only. Returns false while it is not known.
   */
  const headOf = async (f: RolloutFile, now: number): Promise<boolean> => {
    // The version first: a file that changes while its header is read is read again.
    if (f.packed) {
      const h = await readPackedHead(f.file)
      if (h === PARTIAL) return false
      heads.set(f.file, h)
      headVer.set(f.file, { size: f.size, mtimeMs: f.mtimeMs, id: identOf(f) })
      headsDirty = true
      return true
    }
    const st = await deps.stat(f.file)
    if (!st) return false
    const ver: HeadVersion = { size: st.size, mtimeMs: st.mtimeMs, id: identOf(st) }
    // The listing an older walk made is brought up to this look, so the header is checked against what was read.
    if (indexed.has(f.file)) indexed.set(f.file, { ...f, size: st.size, mtimeMs: st.mtimeMs, ...(st.ino !== undefined ? { dev: st.dev ?? 0, ino: st.ino } : {}) })
    const h = await deps.head(f.file)
    if (h === PARTIAL) {
      if (now - st.mtimeMs < PARTIAL_GIVE_UP_MS) return false
      heads.set(f.file, null)
    } else heads.set(f.file, h)
    headVer.set(f.file, ver)
    headsDirty = true
    return true
  }

  const scan = async (): Promise<void> => {
    const now = deps.now()
    noteClock(now)
    const thisScan = ++scanNo
    // A SESSION ITS PANE MOVED ON FROM since the last scan (main/panes leftSession): read to its end first.
    for (const p of host.panes.values()) {
      for (const l of p.left ?? []) if (!leftSeen.has(l) && leftSeen.add(l) && !leftSessions.has(l.transcript)) leftSessions.set(l.transcript, { paneId: p.id, at: now, guessed: l.guessed, scans: 0 })
    }
    const panes = panesNow()
    if (!headsLoaded) {
      headsLoaded = true
      for (const [f, e] of Object.entries((await deps.heads?.load()) ?? {})) {
        heads.set(f, e.head)
        headVer.set(f, e.ver)
      }
    }
    // NEW RECORDS appear in the newest folders. A folder not listed this look: not covered.
    const recent = await deps.records(now)
    const recentRead = recent !== null
    if (!recentRead) log.once('warn', `hired-recent:${Math.floor(now / 3_600_000)}`, 'hired-recent-unlisted', {})
    for (const r of recent ?? []) {
      if (!headHolds(r)) await headOf(r, now)
      indexed.set(r.file, r)
      const h = heads.get(r.file)
      if (h && h.originator === 'codex_exec') track(r.file, 0, r.mtimeMs)
    }

    // The process table: writers, ephemeral runs, Claude jobs.
    let claudeLooked = false
    if (now - procsAt >= PROC_MS) {
      procsAt = now
      const { table, panePids } = await scanProcs(now, panes)
      await scanClaude(now, table, panePids)
      claudeLooked = true
    }

    // LAUNCHES: every pane's transcripts, newest first, then back to their starts.
    const { launches, proven: provenLaunches, covered } = await followAll(panes, now)
    const panesWithSince = panesNow()
    watchLaunches()
    const strictPanes = panesWithSince.map((p) => p.strict)
    const anyGuess = panesWithSince.some((p) => p.guess !== null)

    // THE HISTORY WALK: back to the oldest board session's start, once.
    // And to when harNES last ran, whatever panes there are: a job may have started, or ended, while it was closed.
    const oldest = Math.min(lastRan ?? Infinity, ...panesWithSince.map((p) => p.since ?? Infinity))
    if (deps.index && Number.isFinite(oldest) && (indexedFrom === null || oldest - INDEX_SLACK_MS < indexedFrom)) {
      const since = oldest - INDEX_SLACK_MS
      const files = await deps.index(since, now)
      if (files) {
        for (const f of files) indexed.set(f.file, f)
        indexedFrom = since
      }
    }
    let headBudget = HEADS_PER_SCAN
    let headsPending = 0
    for (const f of indexed.values()) {
      if (headHolds(f)) continue
      if (headBudget-- <= 0) {
        headsPending += 1
        continue
      }
      // Not readable yet: looked at again next scan, and the history is not read in full meanwhile.
      if (!(await headOf(f, now))) headsPending += 1
    }
    if (headsDirty && deps.heads && (headsPending === 0 || now - headsSavedAt > 30_000)) {
      headsDirty = false
      headsSavedAt = now
      await deps.heads.save(Object.fromEntries([...heads].map(([f, head]) => [f, { head, ver: headVer.get(f) ?? null }])))
    }

    // OUTPUTS that printed a job's id: the pane's own task outputs, and its launches'.
    const outputHits = new Map<string, string>()
    const outputTasks = new Map<string, string>()
    /** Those found only through a guessed session (its task outputs, its transcripts' launches): evidence, not proof. */
    const guessHits = new Map<string, string>()
    const unproven = [...tracks.values()].filter((t) => {
      const id = t.facts.id
      const r = id ? records.get(questKey({ kind: 'hired', profile: null, nativeId: id })) : undefined
      if (r && isProof(r.ownerProof)) return false
      // A guess about a job long over is not worth a read every few seconds.
      return turnOpen(t.facts) || (t.facts.startedAt !== null && now - t.facts.startedAt < PROOF_MS)
    })
    if (unproven.length > 0) {
      const since = Math.min(...unproven.map((t) => t.facts.startedAt ?? now)) - 60_000
      for (const p of panesWithSince) {
        // The task outputs of a session the pane only guessed are the guess's.
        const sessionGuessed = Boolean(p.sessionId && p.guess?.sessions.includes(p.sessionId))
        for (const o of await deps.outputs(p, since)) {
          const task = /\/([^/]+)\.output$/.exec(o.file)?.[1] ?? null
          for (const id of sessionIdsIn(o.text)) {
            ;(sessionGuessed ? guessHits : outputHits).set(id, p.id)
            if (task) outputTasks.set(id, task)
          }
        }
        const sure = new Set((provenLaunches.get(p.id) ?? []).map((l) => l.toolUseId))
        for (const l of launches.get(p.id) ?? []) {
          if (!l.outPath || l.at < since || !deps.readHead) continue
          let ids = probed.get(l.outPath)
          if (!ids || ids.length === 0) {
            ids = sessionIdsIn(await deps.readHead(l.outPath, 8 * 1024))
            probed.set(l.outPath, ids)
          }
          for (const id of ids) {
            ;(sure.has(l.toolUseId) ? outputHits : guessHits).set(id, p.id)
            if (l.task) outputTasks.set(id, l.task)
          }
        }
      }
    }
    const allHits = new Map([...guessHits, ...outputHits])
    /**
     * THE VERDICT ON PROOF ALONE, checked against all the evidence (round 5,
     * finding 4): when what only a guessed session shows changes it (it names
     * a pane the proof does not, or proves what the proof cannot), nobody's
     * proof settles it: OWNER UNKNOWN, every pane either names, as strong as
     * the guessed evidence (so it unsettles an owner kept on weaker proof).
     */
    const bound = (strict: Owner | Ambiguous | null, loose: Owner | Ambiguous | null): Owner | Ambiguous | null => {
      if (loose === null) return strict
      const namesOf = (o: Owner | Ambiguous | null): string[] => (o === null ? [] : isAmbiguous(o) ? o.candidates : [o.paneId])
      if (strict !== null && !isAmbiguous(strict) && !isAmbiguous(loose) && strict.paneId === loose.paneId) return strict
      if (strict !== null && isAmbiguous(strict) && isAmbiguous(loose) && [...new Set(loose.candidates)].every((c) => strict.candidates.includes(c))) return strict
      const strength = isAmbiguous(loose) ? loose.strength : ROUTE_RANK[loose.route]
      return { ambiguous: true, candidates: [...new Set([...namesOf(strict), ...namesOf(loose)])], ...(strength !== undefined ? { strength } : {}), launch: null }
    }
    const attributeBound = (job: Pick<JobReading, 'id' | 'cwd' | 'startedAt'>, pr: Omit<Proofs, 'launches' | 'outputHits'>): Owner | Ambiguous | null => {
      const strict = attribute(job, strictPanes, { ...pr, outputHits, launches: provenLaunches })
      if (!anyGuess && guessHits.size === 0) return strict
      return bound(strict, attribute(job, panesWithSince, { ...pr, outputHits: allHits, launches }))
    }

    // CANDIDATES from the history: a header some board pane may own is followed in full.
    const taken = new Set<string>()
    for (const r of records.values()) {
      const l = r.extra?.['launch']
      if (typeof l === 'string') taken.add(l)
    }
    for (const c of credits.values()) if (c.launch) taken.add(c.launch)
    // EVERY CODEX JOB KNOWN, for the launch check: whether it has a proof of its own, and the launch it spent.
    const otherJobs: OtherJob[] = []
    for (const h of heads.values()) {
      if (!h || h.originator !== 'codex_exec' || h.startedAt === null) continue
      const r = records.get(questKey({ kind: 'hired', profile: null, nativeId: h.id }))
      const spent = r ? creditOf(r) : credits.get(h.id)
      otherJobs.push({ id: h.id, cwd: h.cwd, startedAt: h.startedAt, proved: spent?.proved === true, launch: spent?.launch ?? null })
    }
    otherJobs.sort((a, b) => a.startedAt - b.startedAt)
    const otherById = new Map(otherJobs.map((j) => [j.id, j]))
    const times = [...launches.values()].flat().map((l) => l.at).sort((a, b) => a - b)
    const launchPrinted = new Set([...launches.values()].flat().flatMap((l) => l.sessions ?? []))
    const stamp = `${times.length}|${allHits.size}|${anyGuess ? panesWithSince.map((p) => p.guess?.transcripts.length ?? 0).join(',') : ''}|${launchPrinted.size}|${panesWithSince.map((p) => `${p.id}:${p.scratchIds?.join(',')}:${p.ownDirs?.length ?? 0}`).join(';')}`
    const nearLaunch = (t: number): boolean => {
      let lo = 0
      let hi = times.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (times[mid]! < t - LAUNCH_SLOW_MS) lo = mid + 1
        else hi = mid
      }
      return lo < times.length && times[lo]! <= t + LAUNCH_AFTER_MS
    }
    for (const [file, h] of heads) {
      if (!h || h.originator !== 'codex_exec' || tracks.has(file) || judged.get(file) === stamp) continue
      judged.set(file, stamp)
      if (h.startedAt === null || (Number.isFinite(oldest) && h.startedAt < oldest - LAUNCH_BEFORE_MS)) continue
      const maybe = nearLaunch(h.startedAt) || allHits.has(h.id) || h.cwd.includes('/s/') || launchPrinted.has(h.id)
        || panesWithSince.some((p) => (p.sessionId && h.cwd.includes(`/${p.sessionId}`)) || p.jobSessions?.some((x) => h.cwd.includes(`/${x}`)) || p.ownDirs?.some((d) => within(h.cwd, d)))
      if (!maybe) continue
      const found = attributeBound(h, { outputTasks, home: deps.home, taken, jobs: otherJobs })
      if (found) track(file, indexed.get(file)?.size ?? 0, indexed.get(file)?.mtimeMs ?? 0)
    }

    // READ every followed record that grew.
    let budget = deps.limits?.rollout ?? ROLLOUT_BYTES
    for (const t of tracks.values()) {
      if (!retry.due(t.file, now)) continue
      budget -= await readTrack(t, budget, now).catch((err) => {
        log.once('warn', `hired-read:${t.file}`, 'hired-read-failed', { err: String(err) })
        t.readFailed = true
        return 0
      })
      if (t.readFailed) retry.fail(t.file, now)
      else retry.ok(t.file)
    }

    // WHO OWNS EACH, and its record.
    const ordered = [...tracks.values()].filter((t) => t.read && t.facts.id).sort((a, b) => (a.facts.startedAt ?? 0) - (b.facts.startedAt ?? 0))
    // EVERY RESUMED TURN KNOWN, for the unnamed-resume check: one such call proves one turn at most.
    const resumedTurns: OtherTurn[] = []
    for (const t of tracks.values()) {
      const f = t.facts
      if (!f.id || f.originator !== 'codex_exec' || f.turns <= 1 || !f.cwd || typeof f.turn?.startedAt !== 'number') continue
      resumedTurns.push({ id: f.id, cwd: f.cwd, startedAt: f.turn.startedAt, writerPane: writerPanes.get(samePath(t.file)) ?? null })
    }
    for (const t of ordered) {
      const f = t.facts
      if (f.originator !== 'codex_exec') continue
      const id = f.id!
      const k = questKey({ kind: 'hired', profile: null, nativeId: id })
      const prev = records.get(k)
      if (prev?.extra?.['launch'] && typeof prev.extra['launch'] === 'string') taken.delete(prev.extra['launch'])
      // The background shell its writer runs under, by process ancestry: that shell is this job's.
      const hostTask = writerTasks.get(samePath(t.file)) ?? null
      // A resumed job: this turn's own evidence first (its writer, or the call that resumed it by id).
      const resumed = f.turns > 1
      const turnOf = (ps: readonly PaneRef[], ls: ReadonlyMap<string, readonly CodexLaunch[]>) =>
        turnOwner(id, f.turn?.startedAt ?? null, ps, ls, writerPanes.get(samePath(t.file)) ?? null, hostTask, { cwd: f.cwd, home: deps.home }, resumedTurns)
      const ofTurn = resumed ? (anyGuess ? bound(turnOf(strictPanes, provenLaunches), turnOf(panesWithSince, launches)) : turnOf(strictPanes, provenLaunches)) : null
      // Who started the session, which stays that pane's in its count even when another resumed it.
      const starter = attributeBound({ id, cwd: f.cwd, startedAt: f.startedAt }, {
        outputTasks, home: deps.home, taken, writerPane: ofTurn ? null : (writerPanes.get(samePath(t.file)) ?? null), jobs: otherJobs,
      })
      let found: Owner | Ambiguous | null = ofTurn ?? starter
      if (resumed && starter && !isAmbiguous(starter)) {
        // The session's own launch stays spent on it.
        // (Its turn unproved too: the launch that started it is still spent on it, not free for another job.)
        if (ofTurn && starter.launch) ofTurn.launch ??= starter.launch
        if (!ofTurn || isAmbiguous(ofTurn) || starter.paneId !== ofTurn.paneId) startedBy.set(id, starter.paneId)
        else startedBy.delete(id)
      } else startedBy.delete(id)
      if (resumed && !ofTurn) {
        // A TURN WITH NO PROOF OF ITS OWN: nobody's (OWNER UNKNOWN) until something ties it to a
        // pane; who started the session is named as a candidate, and its launch stays spent.
        const cands = starter ? (isAmbiguous(starter) ? starter.candidates : [starter.paneId]) : []
        found = cands.length ? { ambiguous: true, candidates: cands, launch: starter && !isAmbiguous(starter) ? (starter.launch ?? null) : null } : null
      }
      if (hostTask && found && !isAmbiguous(found) && !found.task && found.paneId === writerPanes.get(samePath(t.file))) found.task = hostTask
      const owner = ownerNow(prev, found, rolloutAttempt(f), resumed && prev?.attemptId !== rolloutAttempt(f))
      // A pane credited by mistake for this turn (a stronger proof, or a conflict): out of its count.
      // A row shown before the read (provisional) was credited for the turn the read now names.
      const wasProvisional = prev?.extra?.['provisional'] === true
      if (prev?.paneId && isProof(prev.ownerProof) && (prev.attemptId === rolloutAttempt(f) || wasProvisional) && !prev.detachedAt && owner && (isAmbiguous(owner) || owner.paneId !== prev.paneId)) {
        dropFromTally(tally, prev.paneId, id)
      }
      provisional.delete(t.file)
      if (owner && owner.launch) {
        // One launch per job it names: spent once its capacity is used.
        const l = [...launches.values()].flat().find((x) => x.toolUseId === owner.launch)
        const used = [...records.values()].filter((r) => r.extra?.['launch'] === owner.launch && r.nativeId !== id).length + [...credits].filter(([x, c]) => c.launch === owner.launch && x !== id && !records.has(questKey({ kind: 'hired', profile: null, nativeId: x }))).length + 1
        if (!l || used >= capacityOf(l)) taken.add(owner.launch)
      }
      // What this job now spends and how it is proved, for the jobs weighed after it in this scan.
      // One nobody on the board owns any more keeps what it had (credits).
      if (!owner) continue
      const other = otherById.get(id.toLowerCase())
      if (other) {
        other.launch = owner.launch ?? null
        other.proved = !isAmbiguous(owner) && owner.route !== 'launch'
      }
      const wasWorking = prev ? isActive(prev) : false
      // A ROW SHOWN BEFORE ITS READ was on a provisional attempt (`proc:<pid>:<birth>`); the read names that
      // run's turn. What was known of it, and what the owner did, is that turn's. Only the same run: a turn
      // begun after the row was last seen, or a writer that is another process, is newer and starts afresh.
      let had = prev
      if (prev && prev.extra?.['provisional'] === true && prev.attemptId?.startsWith('proc:')) {
        const began = f.turn?.startedAt ?? null
        const w = t.writer
        const otherWriter = Boolean(w && w.birth !== null && prev.process && (w.pid !== prev.process.pid || Math.abs(w.birth - prev.process.birth) >= 1_000))
        if (began !== null && prev.lastObservedAt !== null && began <= prev.lastObservedAt && !otherWriter) {
          const turn = rolloutAttempt(f)
          had = { ...prev, attemptId: turn, clearedAttempt: prev.clearedAttempt === prev.attemptId ? turn : prev.clearedAttempt, seenAttempt: prev.seenAttempt === prev.attemptId ? turn : prev.seenAttempt }
          write(had)
        }
      }
      await noteOutputEnd(t, owner, typeof had?.extra?.['closedAt'] === 'number')
      const next = codexRecord(t, owner, panesWithSince, now, had)
      if (!next) continue
      if (!prev?.paneId && next.paneId && !isAmbiguous(owner)) log.info('hired-job', { id, pane: next.paneId, route: next.extra?.['route'] ?? null, task: next.extra?.['task'] ?? null })
      else if (prev?.paneId && next.paneId && prev.paneId !== next.paneId) log.info('hired-owner-changed', { id, from: prev.paneId, to: next.paneId, fromRoute: prev.extra?.['route'] ?? null, route: next.extra?.['route'] ?? null })
      else if (isAmbiguous(owner) && prev?.ownerProof !== 'ambiguous') log.info('hired-owner-unknown', { id, candidates: owner.candidates })
      put(next, t.size)
      held.delete(k)
      // A CORRECTION BY THE LIVENESS CHECK: at work, now not, because no writer holds its record (two looks since it grew).
      const after = records.get(k)
      if (prev && after && isActive(prev) && !isActive(after) && after.state !== 'done' && after.state !== 'stopped' && writerState(t) === 'gone') {
        logCorrection({ at: lastProcSample?.wall ?? now, pane: after.paneId, quest: id, attempt: after.attemptId, kind: 'codex', from: prev.state, evidence: 'no-writer', samples: t.misses, to: after.state })
      }
      // A job seen at work that has now finished, said on the board (main/events `job-done`).
      if (firstScanDone && wasWorking && next.state === 'done' && next.paneId && !next.detachedAt) host.emit?.('job-done', { paneId: next.paneId, jobId: id })
    }

    // A RECORD NOT READ TO ITS END YET, ITS WRITER VERIFIED (pid and birth) under a board pane:
    // shown at work now, not after its full read (a resumed 100 MB record takes several scans).
    // The rest is filled in when the read completes; a writer gone first (two looks) leaves it LOST CONTACT.
    for (const t of tracks.values()) {
      if (t.read) continue
      const w = t.writer
      const paneId = writerPanes.get(samePath(t.file)) ?? null
      const fileKey = t.file
      if (!w || w.birth === null || !paneId || !onBoard(paneId)) {
        // Shown before the read (restored so too), or restored at work and its record unreadable,
        // and its writer has been gone two looks since: nothing more is known.
        if (w || t.misses < WRITER_MISSES) continue
        const k = keyOfFile(t)
        const prev = k ? records.get(k) : undefined
        const shownEarly = provisional.has(fileKey)
        if (!shownEarly && !(t.readFailed && k && held.has(k))) continue
        provisional.delete(fileKey)
        if (!k || !prev || !isActive(prev) || (shownEarly && prev.extra?.['provisional'] !== true)) continue
        write(settleFacts(prev, { ...prev, state: 'lost-contact', cause: 'its writer is gone before its record was read', endedAt: null }, now))
        logCorrection({ at: lastProcSample?.wall ?? now, pane: prev.paneId, quest: prev.nativeId, attempt: prev.attemptId, kind: 'codex', from: prev.state, evidence: 'no-writer', samples: t.misses, to: 'lost-contact' })
        continue
      }
      // The last look could not say who writes what: what is shown stands until one can.
      if (!writersKnown) continue
      let head = heads.get(t.file) ?? null
      if (!t.facts.id && !head && (await headOf({ file: t.file, size: t.size, mtimeMs: t.mtimeMs }, now))) head = heads.get(t.file) ?? null
      const id = t.facts.id ?? head?.id ?? null
      const originator = t.facts.id ? t.facts.originator : (head?.originator ?? null)
      if (!id || originator !== 'codex_exec') continue
      const k = questKey({ kind: 'hired', profile: null, nativeId: id })
      const prev = records.get(k)
      if (prev?.detachedAt) continue
      // A record already read that says it is at work stands; one restored and not read again, or ended, or shown provisionally, is brought up to now.
      if (prev && isActive(prev) && !held.has(k) && prev.extra?.['provisional'] !== true) continue
      const pane = panesWithSince.find((p) => p.id === paneId)
      const keep = prev && (isActive(prev) || prev.extra?.['provisional'] === true) && prev.attemptId
      put(newRecord('hired', id, {
        attemptId: keep ? prev.attemptId : `proc:${w.pid}:${w.birth}`,
        paneId,
        sessionId: pane?.sessionId ?? null,
        generation: pane?.generation ?? null,
        ownerProof: ROUTE_PROOF.process,
        ownerLabel: pane?.label ?? null,
        // Its first prompt once the read has reached it; until then the row says it is reading.
        title: jobReading(t.facts)?.task ?? null,
        state: 'working',
        startedAt: t.facts.startedAt ?? head?.startedAt ?? null,
        lastObservedAt: now,
        endedAt: null,
        process: { pid: w.pid, birth: w.birth },
        evidence: [{ source: 'process', fileId: t.file, offset: null, eventId: null, eventAt: null }],
        extra: {
          agent: 'codex', file: t.file, size: t.size, route: 'process', task: writerTasks.get(samePath(t.file)) ?? null,
          launch: null, model: t.facts.model, effort: t.facts.effort, provider: t.facts.provider, aliveAt: now, provisional: true,
          candidates: null, conflictRank: null,
        },
      }))
      held.delete(k)
      provisional.add(fileKey)
      if (!prev?.paneId) log.info('hired-job', { id, pane: paneId, route: 'process', provisional: true })
    }

    // Ephemeral runs, once the process table has been read.
    if (procsDone) {
      for (const [id, e] of [...ephemeral]) {
        const k = questKey({ kind: 'hired', profile: null, nativeId: e.id })
        // UNVERIFIED (no process identity on record): out of the log RECENT_MS after its last sighting.
        if (e.unverified && now - (e.seenAt ?? e.startedAt) > RECENT_MS && !awaitsLook(id)) {
          ephemeral.delete(id)
          release(k)
          held.delete(k)
          continue
        }
        if (!e.paneId) continue
        put(ephemeralRecord(e, now))
        held.delete(k)
      }
      for (const [id, e] of ephemeral) if (e.ended && !e.unverified && now - (e.goneAt ?? now) > RECENT_MS && !awaitsLook(id)) ephemeral.delete(id)
    }

    // Saved Codex records whose files are gone: settled (LOST CONTACT for one at work, kept if unknown).
    for (const k of [...held]) {
      const r = records.get(k)
      if (!r) {
        held.delete(k)
        continue
      }
      const file = typeof r.extra?.['file'] === 'string' ? (r.extra['file'] as string) : null
      if (r.nativeId.startsWith('claude-job:') || r.nativeId.startsWith('codex-ephemeral:')) continue
      // ONLY A DEFINITE "NOT THERE" SETTLES IT: any other stat error
      // (EACCES, EIO, EBUSY) keeps it held as saved, looked at again next scan.
      if (file && (deps.missing ? (await deps.missing(file)) !== true : (await deps.stat(file)) !== null)) continue
      const s = settleUnobserved(r, [])
      held.delete(k)
      if (s) write(settleFacts(r, s, now))
      else release(k)
    }

    // PANES THAT DID NOT COME BACK: their outstanding work is DETACHED, once the board has settled.
    if (!orphansSettled && (host.settled?.() ?? true)) {
      orphansSettled = true
      if (restored) {
        let list = [...records.values()]
        for (const paneId of new Set(list.map((r) => r.paneId).filter((x): x is string => Boolean(x)))) {
          if (onBoard(paneId)) continue
          const label = list.find((r) => r.paneId === paneId && r.ownerLabel)?.ownerLabel ?? null
          list = leavePane(list, paneId, label, now)
          for (const k of Object.keys(tally)) if (k.startsWith(`${paneId}|`)) delete tally[k]
        }
        replaceAll(list)
      }
    }

    keepReceipts()

    // WHAT THE LAST READ OF A CLOSED PANE FOUND leaves with it, as its removal would have had it leave.
    for (const [id, g] of gonePanes) {
      if (host.panes.has(id)) {
        gonePanes.delete(id)
        continue
      }
      if ([...records.values()].some((r) => r.paneId === id && r.detachedAt === null)) {
        if (g.by === 'owner') for (const r of [...records.values()]) if (r.paneId === id && r.detachedAt === null && goesWithPane(r) && (r.startedAt ?? 0) <= g.at && Number(r.extra?.['aliveAt'] ?? 0) >= startedAt && !g.dead.has(questKey(r))) write(settleFacts(r, { ...r, extra: { ...(r.extra ?? {}), closedAt: g.at } }, now))
        replaceAll(leavePane([...records.values()], id, g.label, g.at))
      }
      // Read from when it had not closed yet: not the last read of it.
      if (thisScan <= g.during) continue
      if (claudeLooked) g.claude = true
      const whole = headsPending === 0 && (g.claude === true || !deps.claudeJobs) && g.pane.transcripts.every((f) => follows.get(f)?.complete === true)
      // Never on time alone before Claude's jobs have been listed once: one it started last names it, and nothing else does.
      if (whole && ++g.scans >= LAST_SCANS || (now - g.at > LAST_READ_MS && (g.claude === true || !deps.claudeJobs))) gonePanes.delete(id)
    }
    /** A job this session launched is still at work, or its end is fresh and nobody is known to have been told: its notice may be written here yet. */
    const owes = (file: string): boolean => {
      const ids = new Set((follows.get(file)?.book.launches ?? []).map((l) => l.toolUseId))
      return [...records.values()].some((r) => ids.has(String(r.extra?.['launch'])) && (isActive(r) || (r.extra?.['receipt'] !== 'delivered' && now - (r.endedAt ?? now) < LAST_READ_MS)))
    }
    for (const [file, l] of leftSessions) if (host.panes.has(l.paneId) && owes(file)) l.at = now
    for (const [file, l] of leftSessions) if ((follows.get(file)?.complete === true && l.at !== now && ++l.scans >= LAST_SCANS) || now - l.at > LAST_READ_MS || !host.panes.has(l.paneId)) leftSessions.delete(file)
    lastPanes = new Map(panesOnBoard().map((p) => [p.id, p]))

    // THE COUNT: every proven Codex job of each pane, by generation.
    const historyRead = recentRead && indexedFrom !== null && headsPending === 0 && [...tracks.values()].every((t) => t.read)
    // ONLY A JOB ON RECORD, READ: an ephemeral run (no record), a row
    // shown before its read ("reading", provisional) and a saved row not read
    // again yet (held) are rows, never in the lifetime tally. Each is counted
    // once its record is read and proves the pane.
    const countable = (r: QuestRecord): boolean =>
      isProof(r.ownerProof) && r.extra?.['agent'] === 'codex' && isTallyId(r.nativeId) && r.extra?.['provisional'] !== true && !held.has(questKey(r))
    for (const p of panesWithSince) {
      if (gonePanes.has(p.id) || !host.panes.has(p.id)) continue
      const ids = [...records.values()]
        .filter((r) => r.paneId === p.id && countable(r) && (r.generation ?? p.generation) === p.generation)
        .map((r) => r.nativeId)
      // Sessions it started that another pane resumed: still its.
      for (const [id, paneId] of startedBy) if (paneId === p.id && !ids.includes(id)) ids.push(id)
      const complete = historyRead && covered.has(p.id) && p.since != null && indexedFrom !== null && indexedFrom <= p.since - INDEX_SLACK_MS + 1
      addToTally(tally, p.id, p.generation, ids, complete)
      // Older generations keep their own completeness.
      for (const r of records.values()) {
        if (r.paneId !== p.id || !countable(r) || r.generation === null || r.generation === p.generation) continue
        addToTally(tally, p.id, r.generation, [r.nativeId], tally[`${p.id}|${r.generation}`]?.complete ?? false)
      }
    }

    // HOW FAR THE HISTORY READ IS, for a replay: what is still unread, and how much is read.
    const unread = [...tracks.values()].filter((t) => !t.read)
    progress = `${recentRead ? '' : 'newest folders not listed; '}${indexedFrom === null ? 'index not built; ' : ''}${headsPending ? `${headsPending} headers pending; ` : ''}${unread.length ? `${unread.length} records unread (${unread.filter((t) => t.readFailed).length} failed), ` : ''}${[...tracks.values()].reduce((n, t) => n + t.through, 0)} bytes read, ${covered.size} panes covered`
    // READ IN FULL, per pane: every launch transcript of it and every known record.
    readPanes = new Set(historyRead ? [...covered] : [])
    firstScanDone = true
    memo = null
    host.push()
  }

  // --- the view ------------------------------------------------------------------------

  const ownerName = (r: QuestRecord): string => r.ownerLabel ?? r.paneId ?? ''

  /**
   * THE RECEIPTS' EVIDENCE, from every followed transcript's book:
   * when each background task's end was delivered, and when each foreground
   * launch was answered. Rebuilt per snapshot (snapshotNow).
   */
  let deliveredIdx = new Map<string, number>()
  let answeredIdx = new Map<string, number>()
  /** The launches whose result may say only that Codex was started (core sentOff). */
  let sentOffIds = new Set<string>()
  const indexReceipts = () => {
    deliveredIdx = new Map()
    answeredIdx = new Map()
    sentOffIds = new Set()
    launchesOf = new Map()
    for (const f of follows.values()) {
      for (const [task, at] of Object.entries(f.book.delivered ?? {})) {
        const was = deliveredIdx.get(task)
        if (was === undefined || at < was) deliveredIdx.set(task, at)
      }
      for (const l of f.book.launches) {
        if (typeof l.answeredAt === 'number') answeredIdx.set(l.toolUseId, l.answeredAt)
        if (sentOff(l)) sentOffIds.add(l.toolUseId)
        for (const id of new Set([...(l.sessions ?? []), ...(l.resumes ?? [])])) launchesOf.set(id, [...(launchesOf.get(id) ?? []), l])
      }
    }
  }
  /** The launches that resumed or printed a session, by its id: a resumed job's outcome goes to whoever resumed it. */
  let launchesOf = new Map<string, CodexLaunch[]>()
  const receiptOfRecord = (r: QuestRecord): HiredJob['receipt'] => {
    if (isActive(r)) return undefined
    // LEARNED ONCE, KEPT (core/quests settleFacts): the transcript that proved it may be let go.
    const kept = recordReceipt(r)
    if (kept.state === 'delivered') return kept
    if (r.extra?.['agent'] === 'claude') return { state: 'unconfirmed', at: null }
    // THE HELPER THAT RAN IT WAS STOPPED BY ITS LEAD, and it with it: its launcher's side did it, and knows.
    const pane = r.paneId ? host.panes.get(r.paneId) : undefined
    const over = r.endedAt ?? (typeof r.extra?.['aliveAt'] === 'number' ? r.extra['aliveAt'] : null)
    const by = r.parentKey?.startsWith('helper:') && r.sessionId ? helperStoppedAt(r.sessionId, r.parentKey.slice('helper:'.length), pane ? (pane.configDir ?? null) : undefined, over) : null
    if (by !== null && over !== null && r.state !== 'done' && r.state !== 'failed' && (r.startedAt ?? 0) <= by && over >= by - 1_000 && over <= by + 15_000) return { state: 'delivered', at: by }
    const mine = launchesOf.get(r.nativeId) ?? []
    const alive = r.extra?.['aliveAt']
    return jobReceipt(
      {
        state: r.state, task: (r.extra?.['task'] as string | null | undefined) ?? null, launch: (r.extra?.['launch'] as string | null | undefined) ?? null, endedAt: r.endedAt,
        // An ephemeral run's end is only the look that missed it: its outcome can have come back since the last that found it.
        // One lost has no end on record, only its file's last write: its last proof of work is what a notice must follow.
        ...(isUnknown(r) && typeof alive === 'number' ? { aliveAt: alive } : {}),
        ...(r.nativeId.startsWith('codex-ephemeral:') ? { aliveAt: typeof alive === 'number' ? alive : r.endedAt !== null ? r.endedAt - PROCS_LOOK_SLACK_MS : null } : {}),
        tasks: mine.map((l) => l.task).filter((t): t is string => t !== null), launches: mine.map((l) => l.toolUseId),
      },
      (task) => deliveredIdx.get(task) ?? null,
      (launch) => {
        const back = answeredIdx.get(launch) ?? null
        return back !== null && sentOffIds.has(launch) && (isUnknown(r) || r.endedAt === null || back < r.endedAt) ? null : back
      },
    )
  }
  /** Every receipt proved so far, onto its record, while the transcripts that prove it are still followed. */
  const keepReceipts = (): void => {
    indexReceipts()
    for (const r of records.values()) {
      if (isActive(r) || r.extra?.['receipt'] === 'delivered') continue
      const got = receiptOfRecord(r)
      if (got?.state === 'delivered') write({ ...r, extra: { ...(r.extra ?? {}), receipt: 'delivered', receiptAt: got.at } })
    }
  }

  /** A job by what its record says of it: at rest until a look says otherwise, though the look that read its file could not tell. */
  const asSaid = (j: ClaudeJobState, r: QuestRecord): ClaudeJobState =>
    j.restedAt === undefined && r.state === 'needs-input' && typeof r.extra?.['restedAt'] === 'number' ? restedJob(j, r.extra['restedAt']) : j

  const rowOf = (r: QuestRecord, bucket: string): HiredJob | null => {
    const orphan = ORPHAN_IDS.includes(bucket)
    const owner = orphan ? { state: bucket === ORPHAN_DETACHED ? ('detached' as const) : ('unknown' as const), label: r.ownerLabel, ...(bucket === ORPHAN_DETACHED ? { at: r.detachedAt, aliveAt: typeof r.extra?.['aliveAt'] === 'number' ? (r.extra['aliveAt'] as number) : null } : {}) } : null
    const base = {
      key: questKey(r),
      paneId: bucket,
      route: (r.extra?.['route'] as Route | null | undefined) ?? null,
      state: hiredStateOf(r.state),
      startedAt: r.startedAt,
      finishedAt: isActive(r) ? null : (r.endedAt ?? r.lastObservedAt),
      seen: isSeen(r),
      since: r.state === 'lost-contact' ? (r.endedAt ?? r.lastObservedAt) : null,
      cause: r.cause,
      owner,
      attempt: r.attemptId,
      ...(r.state === 'stopped-on-quit' ? { quitAt: r.endedAt } : {}),
      ...((rc) => (rc ? { receipt: rc } : {}))(receiptOfRecord(r)),
      ...(!isActive(r) && r.endedAt === null && typeof r.extra?.['endSeenAt'] === 'number' ? { endSeenAt: r.extra['endSeenAt'] as number } : {}),
      ...(isUnknown(r) && typeof r.extra?.['aliveAt'] === 'number' ? { aliveAt: r.extra['aliveAt'] as number } : {}),
    }
    if (r.extra?.['agent'] === 'claude') {
      const c = claude.get(questKey(r))
      if (c) {
        const row = claudeJobRow(asSaid(c.state, r), bucket, base.state)
        return { ...row, ...base, route: base.route ?? row.route, ...(r.extra?.['unverified'] === true ? { unverified: true } : {}) }
      }
      // ITS FOLDER IS GONE OR NOT READ: the saved record is all there is, and it is still shown.
      const phase = r.extra?.['phase']
      return {
        ...base,
        id: r.nativeId,
        task: r.title ?? 'Claude job',
        prompt: null,
        lastCommand: null,
        answer: null,
        model: (r.extra?.['model'] as string | null) ?? null,
        effort: null,
        provider: null,
        file: (r.extra?.['file'] as string | null) ?? '',
        agent: 'claude' as const,
        ...(typeof phase === 'string' ? { phase } : {}),
      }
    }
    if (r.nativeId.startsWith('codex-ephemeral:')) {
      const e = ephemeral.get(r.nativeId)
      return {
        ...base,
        // Its end only when a look saw it go: one that went while harNES was not looking has no time.
        finishedAt: isActive(r) ? null : r.endedAt,
        id: r.nativeId,
        task: r.title ?? 'Codex job',
        prompt: null,
        lastCommand: null,
        answer: e?.answer ?? null,
        model: (r.extra?.['model'] as string | null) ?? null,
        effort: (r.extra?.['effort'] as string | null) ?? null,
        provider: null,
        file: (r.extra?.['outFile'] as string | null) ?? '',
      }
    }
    const t = tracks.get((r.extra?.['file'] as string | undefined) ?? fileOf.get(r.nativeId) ?? '')
    const reading = t ? jobReading(t.facts) : null
    return {
      ...base,
      id: r.nativeId,
      task: r.title ?? reading?.task ?? (r.extra?.['provisional'] === true ? 'reading' : 'Codex job'),
      prompt: reading?.prompt ?? null,
      lastCommand: base.state === 'done' ? null : (reading?.lastCommand ?? null),
      // Not read to its end yet (provisional): an answer read so far is an earlier turn's, not this run's.
      answer: reading?.answer && r.extra?.['provisional'] !== true ? reading.answer.slice(0, 8000) : null,
      model: reading?.model ?? (r.extra?.['model'] as string | null) ?? null,
      effort: reading?.effort ?? (r.extra?.['effort'] as string | null) ?? null,
      provider: reading?.provider ?? (r.extra?.['provider'] as string | null) ?? null,
      file: (r.extra?.['file'] as string | null) ?? '',
      ...(typeof r.extra?.['runStartedAt'] === 'number' ? { runStartedAt: r.extra['runStartedAt'] } : {}),
    }
  }

  // --- RESULT: the whole texts, read when asked ------------------------------

  /** One line of a file at a byte offset, read whole (a page grown until it holds it). Null: no line starts there. */
  const lineAt = async (file: string, at: number): Promise<string | null> => {
    let page = 64 * 1024
    for (;;) {
      let got: string | null = null
      await deps.scan(file, at, at + page, (buf, off) => {
        if (off === at && got === null) got = buf.toString('utf8')
      })
      if (got !== null) return got
      const st = await deps.stat(file)
      if (!st || at + page >= st.size) return null
      page *= 4
    }
  }

  type TurnTexts = { asked: string | null; answer: string | null; outcome: 'open' | 'done' | 'aborted' }

  /** A turn's request and answer, read whole by the offsets its facts hold. Null: the facts cannot say (older facts, or the lines moved). */
  const textsByOffset = async (file: string, f: RolloutFacts): Promise<TurnTexts | null> => {
    const t = f.turn
    // AN OLDER RECORD that never says task_started: one turn, open until its complete; its request is the first.
    if (!t) {
      if (f.turns !== 0) return null
      const asked = f.askedAt === null ? null : textAtLine((await lineAt(file, f.askedAt)) ?? '', 'asked', null)
      return f.askedAt !== null && asked === null ? null : { asked, answer: null, outcome: 'open' }
    }
    // Facts saved before offsets were kept: nothing to read by.
    if (t.askedAt === undefined || (t.outcome === 'done' && t.answer && t.answerAt == null)) return null
    const askedAt = t.askedAt ?? (f.turns <= 1 ? f.askedAt : null)
    let asked: string | null = null
    if (askedAt !== null) {
      asked = textAtLine((await lineAt(file, askedAt)) ?? '', 'asked', t.id)
      if (asked === null) return null
    }
    let answer: string | null = null
    if (t.outcome === 'done' && t.answerAt != null) {
      answer = textAtLine((await lineAt(file, t.answerAt)) ?? '', 'answer', t.id)
      if (answer === null) return null
    }
    return { asked, answer, outcome: t.outcome }
  }

  /**
   * THE TURN A ROW SHOWS, read from its record: by the offsets of the facts in
   * hand when they are that turn's, else by reading the record through for it
   * (`attempt` null: its newest turn). 'not-found': the record is gone, or
   * holds no such turn; 'unavailable': it is there and could not be read.
   */
  const turnTexts = async (file: string, attempt: string | null): Promise<TurnTexts | 'not-found' | 'unavailable'> => {
    /** A read failed: gone (a definite "not there") or there and unreadable. */
    const failed = async (): Promise<'not-found' | 'unavailable'> => ((deps.missing ? await deps.missing(file) : (await deps.stat(file)) === null) === true ? 'not-found' : 'unavailable')
    try {
      const t = tracks.get(file)
      if (t && !t.readFailed && t.facts.id && (attempt === null ? t.read : rolloutAttempt(t.facts) === attempt)) {
        const got = await textsByOffset(file, t.facts)
        if (got) return got
      }
      const st = await deps.stat(file)
      if (!st) return await failed()
      const g = newRolloutFacts()
      let hit: RolloutFacts | null = null
      await deps.scan(file, 0, st.size, (buf, off) => {
        if (!rolloutLineWanted(buf.subarray(0, 200).toString('latin1'))) return
        absorbRollout(g, buf.toString('utf8'), off)
        if (g.id && (attempt === null || rolloutAttempt(g) === attempt)) hit = { ...g, turn: g.turn ? { ...g.turn } : null }
      })
      if (!hit) return 'not-found'
      return (await textsByOffset(file, hit)) ?? 'unavailable'
    } catch {
      return await failed().catch(() => 'unavailable' as const)
    }
  }

  /** A request as RESULT carries it: whole up to the helpers' cap, and how much past it, said. */
  const askedOf = (text: string | null): Pick<HiredReport, 'asked' | 'askedCut'> =>
    text && text.length > ASKED_WHOLE_MAX ? { asked: text.slice(0, ASKED_WHOLE_MAX), askedCut: text.length - ASKED_WHOLE_MAX } : { asked: text }

  /**
   * WHAT RESULT SHOWS FOR A ROW: its request and answer whole, of the
   * very job and attempt the row was drawn at. A text is never cut silently: a
   * request past ASKED_WHOLE_MAX says how much more the record holds; an answer
   * is not cut. Not that attempt any more, or no record to read: `not-found`,
   * never an empty or older text. "Nothing" only from a turn read whole.
   */
  const reportFor = async (key: string, attempt: string | null): Promise<HiredReport> => {
    const missing: HiredReport = { text: null, file: null, asked: null, status: 'not-found' }
    if (demo) {
      const j = Object.values(stated ?? {}).flat().find((x) => x.key === key)
      return j ? { text: j.answer, file: j.file || null, ...askedOf(j.prompt) } : missing
    }
    const r = records.get(key)
    if (!r) return missing
    if (attempt !== r.attemptId) return { ...missing, file: (r.extra?.['file'] as string | null) ?? null }
    if (r.extra?.['agent'] === 'claude') {
      const c = claude.get(key)
      const file = (r.extra?.['file'] as string | null) ?? null
      if (!c) {
        // Not in hand: its state file gone (its folder removed) or there and not read.
        const id = r.nativeId.replace(/^claude-job:/, '')
        const state = deps.claudeJobDir ? path.join(deps.claudeJobDir(r.profile ?? null, id), 'state.json') : null
        const gone = state === null || (deps.missing ? await deps.missing(state) : (await deps.stat(state)) === null) === true
        return { ...missing, file, status: gone ? 'not-found' : 'unavailable' }
      }
      // Its state file has moved on since the row was drawn: a newer run's words are not this one's.
      const st = asSaid(c.state, r)
      if (claudeRun(st, r, c.live) !== r.attemptId) return { ...missing, file }
      const said = hiredStateOf(r.state)
      return {
        text: said === 'needs-input' ? claudeJobAsk(st) : c.state.answer, file: c.state.transcript ?? file, ...askedOf(c.state.intent),
        ...(c.state.intent ? {} : { askedNone: 'No request in its job record.' }),
        ...(c.state.answer ? {} : { none: said === 'working' || said === 'needs-input' ? 'Still at work: no result in its job record yet.' : 'Its job record holds no result.' }),
      }
    }
    if (r.nativeId.startsWith('codex-ephemeral:')) {
      const e = ephemeral.get(r.nativeId)
      const file = (r.extra?.['outFile'] as string | null) ?? null
      // Its answer file, read whole when it ended; from a saved row there is none in hand.
      if (!e) return { ...missing, file }
      return {
        text: e.answer, file, asked: null, askedNone: 'It leaves no record, so its request was not kept.',
        ...(e.answer ? {} : { none: e.ended ? 'It wrote no answer file.' : 'Still at work: no answer file yet.' }),
      }
    }
    const file = (r.extra?.['file'] as string | undefined) || fileOf.get(r.nativeId) || null
    if (!file) return missing
    // A row shown before its read stands for the run writing the record now: its newest turn.
    const got = await turnTexts(file, r.attemptId?.startsWith('turn:') ? r.attemptId : null)
    if (got === 'not-found' || got === 'unavailable') return { ...missing, file, status: got }
    return {
      text: got.answer, file, ...askedOf(got.asked),
      ...(got.asked ? {} : { askedNone: got.outcome === 'open' ? 'Its request is not in the record yet.' : 'No request in the record for this turn.' }),
      ...(got.answer ? {} : {
        none: got.outcome === 'open' ? 'Still at work: no final message yet.'
          : got.outcome === 'aborted' ? 'Stopped before a final message.'
            : 'Its turn ended with no final message in the record.',
      }),
    }
  }

  /** A row is listed while unresolved, and for RECENT_MS after it ended. */
  const listed = (r: QuestRecord, now: number): boolean => {
    if (!isResolved(r)) return true
    if (looksOwed(r) && owedEnding(r, now, looksOwed) && receiptOfRecord(r)?.state !== 'delivered') return true
    if (r.extra?.['agent'] === 'claude') {
      const c = claude.get(questKey(r))
      if (c) return claudeJobWorthListing(c.state, hiredStateOf(r.state), now)
    }
    const at = r.endedAt ?? r.lastObservedAt ?? 0
    return now - at <= RECENT_MS
  }

  const snapshotNow = (): HiredSnapshot | null => {
    if (demo) return stated ? { jobs: stated, totals: statedTotals } : null
    const now = deps.now()
    if (memo && now - memo.at >= 0 && now - memo.at < VIEW_MS) return memo.snap
    const jobs: HiredView = {}
    indexReceipts()
    for (const r of records.values()) {
      const bucket = hiredBucket(r, onBoard)
      if (bucket === null || !listed(r, now)) continue
      const row = rowOf(r, bucket)
      if (!row) continue
      // A SAVED ROW NOT READ AGAIN YET: shown as the records last said, with when that was checked.
      if (held.has(questKey(r))) row.checkedAt = r.lastObservedAt
      ;(jobs[bucket] ??= []).push(row)
    }
    for (const list of Object.values(jobs)) list.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
    const totals: Record<string, HiredTotal> = {}
    for (const p of host.panes.values()) {
      if (p.demo) continue
      const t = paneTotal(tally, p.id, bindingOf(p).generation)
      // A PANE WITH CODEX ROWS ALWAYS STATES ITS TOTAL, incomplete
      // while its history is read: the legend says IN ALL only on a complete
      // one. Its rows may be runs that are not jobs (ephemeral): never counted.
      if (t.count > 0 || (jobs[p.id] ?? []).some(isCodexJob)) totals[p.id] = t
    }
    const snap = { jobs, totals }
    memo = { at: now, snap }
    return snap
  }

  const view = (): HiredView => snapshotNow()?.jobs ?? {}

  // What quitting stops: Codex jobs under board panes, ephemeral ones included. A
  // Claude job runs under Claude's own daemon, which harNES leaves alone (main/ports), and outlives it, with any Codex job it runs.
  const running = (): HiredJob[] =>
    Object.entries(view())
      .filter(([id]) => !ORPHAN_IDS.includes(id))
      .flatMap(([, list]) => list)
      .filter((j) => j.state === 'working' && isCodexJob(j) && j.checkedAt === undefined && !outlives(j))
  const outlives = (j: HiredJob): boolean => { const r = records.get(j.key ?? ''); return !!r && !goesWithPane(r) }

  /** CLEAR by the rows the log showed: each ended job on the attempt its row was drawn at. */
  const clearPicked = (ids: ReadonlySet<string>, picks: readonly QuestPick[]): void => {
    for (const p of picks) {
      if (!ids.has(p.pane)) continue
      for (const r of records.values()) {
        // At work it is not cleared; one at rest, waiting for the owner, is (S19).
        if (r.nativeId !== p.id || (isActive(r) && typeof r.extra?.['restedAt'] !== 'number') || hiredBucket(r, onBoard) !== p.pane) continue
        if ((r.attemptId ?? null) !== p.attempt) continue
        write({ ...r, clearedAttempt: r.attemptId ?? 'swept', attemptId: r.attemptId ?? 'swept' })
      }
    }
  }

  const processEvidence = (): ProcessRowEvidence[] => {
    const out: ProcessRowEvidence[] = []
    for (const e of ephemeral.values()) {
      const key = questKey({ kind: 'hired', profile: null, nativeId: e.id })
      if (!records.has(key)) continue
      out.push({
        key, paneId: e.paneId || null, pid: e.pid || null, birth: e.birth || null,
        tie: e.chain === null ? 'saved' : e.route === 'scratch' ? 'scratch' : 'ancestry', chain: e.chain, panePid: e.panePid, unverified: e.unverified === true,
      })
    }
    for (const c of claude.values()) {
      const r = records.get(c.key)
      if (!r) continue
      const route = r.extra?.['route']
      const tie: ProcessRowEvidence['tie'] = route === 'link' ? 'link' : route === 'process' && c.chain ? 'ancestry' : 'saved'
      out.push({
        key: c.key, paneId: r.paneId, pid: c.live?.pid ?? null, birth: c.live?.birth ?? null,
        tie, chain: tie === 'ancestry' ? (c.chain?.path ?? null) : null, panePid: tie === 'ancestry' ? (c.chain?.panePid ?? null) : null,
        unverified: r.extra?.['unverified'] === true,
      })
    }
    return out
  }

  return {
    processEvidence,
    scanNow: async () => {
      while (busy) await new Promise((r) => setTimeout(r, 5))
      busy = true
      try {
        await scan()
      } finally {
        busy = false
      }
    },
    snapshot: snapshotNow,
    demo: (now) => {
      demo = true
      if (process.env['HARNES_DEMO_SCENE'] === QUESTS_SCENE) {
        const q = questStateJobs(now)
        stated = q.jobs
        statedTotals = q.totals
      } else stated = demoJobs(now)
    },
    tick: () => {
      const now = deps.now()
      if (now < scannedAt) noteClock(now)
      if (busy || demo || now - scannedAt < SCAN_MS) return
      scannedAt = now
      busy = true
      // Not awaited: the host waits on a tick, and a scan touches the disk.
      void scan()
        .catch((err) => log.once('warn', 'hired-scan', 'hired-scan-failed', { err: String(err) }))
        .finally(() => {
          busy = false
        })
    },
    // For the quest database: past the RESOLVED_KEEP cut as well.
    // With its receipt, which is worked out from the launches and is in no record.
    questRecords: () => (demo ? [] : [...[...letGo].filter(([k]) => !records.has(k)).map(([, r]) => r), ...[...records.values()].filter((r) => !isActive(r)).map((r) => {
      const got = receiptOfRecord(r)
      return got ? { ...r, extra: { ...(r.extra ?? {}), receipt: got.state, receiptAt: got.at } } : r
    })]),
    questTexts: async (r) => {
      if (r.kind !== 'hired') return null
      const got = await reportFor(questKey(r), r.attemptId)
      if (got.status) return null
      return { prompt: got.asked ?? null, ...(got.askedCut ? { promptCut: got.askedCut } : {}), result: got.text }
    },
    // The records, the count, and still the legacy `{ id: size }` map an older build reads.
    persist: () => {
      const keep = retainRecords([...records.values()], RESOLVED_KEEP, undefined, looksOwed)
      // One cut from the saved list keeps what it spent.
      const kept = new Set(keep.map(questKey))
      const spent = new Map(credits)
      for (const [k, r] of records) if (!kept.has(k) && r.extra?.['agent'] === 'codex') spent.set(r.nativeId, creditOf(r))
      return { ...Object.fromEntries(recordsToHiredSweeps(keep)), records: keep, tally, at: deps.now(), credits: [...spent].slice(-CREDITS_MAX).map(([id, c]) => ({ id, ...c })) }
    },
    // CLEAR AND SEEN BEFORE THE BOARD SETTLES, into the saved layout:
    // a saved job takes this run's marks when it is on the same attempt; a job
    // on another attempt, or not saved at all, goes in as the row was drawn.
    // Every other record, and the count, stays exactly as saved.
    ownerMarks: (saved) => {
      const was = new Map(savedHiredRecords(saved).map((r) => [questKey(r), r]))
      const add: QuestRecord[] = []
      for (const [k, r] of records) {
        if (r.clearedAttempt === null && r.seenAttempt === null) continue
        const s = was.get(k)
        if (s && s.clearedAttempt === r.clearedAttempt && s.seenAttempt === r.seenAttempt) continue
        add.push(s && s.attemptId === r.attemptId ? { ...s, clearedAttempt: r.clearedAttempt ?? s.clearedAttempt, seenAttempt: r.seenAttempt ?? s.seenAttempt } : r)
      }
      if (add.length === 0) return null
      for (const r of add) was.set(questKey(r), r)
      const o = saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {}
      return { data: { ...o, records: [...was.values()] }, print: add.map((r) => `${questKey(r)}|${r.attemptId}|${r.clearedAttempt}|${r.seenAttempt}`).join(',') }
    },
    restore: (saved) => {
      restored = true
      restoring = true
      for (const r of savedHiredRecords(saved)) {
        const k = questKey(r)
        const first = records.get(k)
        if (first) {
          // A CLAUDE JOB LOOKED AT BEFORE THE SAVED BOARD CAME BACK was named without it: it takes the name it would have had,
          // and what the owner did to its row meanwhile goes with it.
          const c = claude.get(k)
          if (r.extra?.['agent'] !== 'claude' || !c) continue
          // One saved at rest, with nothing written since and its process idle, rests still: one look alone cannot say so.
          const quiet = writtenOn(c.state, r) === claudeWritten(c.state) && c.live?.status !== 'busy' && c.live?.status !== 'waiting'
          const run = claudeRun(quiet ? asSaid(c.state, r) : c.state, r, c.live)
          const named = { ...first, attemptId: run, clearedAttempt: isCleared(first) ? run : null, seenAttempt: isSeen(first) ? run : null }
          if (run !== r.attemptId) write(named)
          // The saved run, and the looks have more to say of it than was saved: its file was written since, or they found it at
          // rest, or the owner put a mark on what they showed, which was never a job at work. Taken in as any look is, or the
          // next one would take its going to work again for the same run, and the mark with it. (What is left out is one look's
          // word alone that its process is gone.)
          else if (writtenOn(c.state, r) !== claudeWritten(c.state) || typeof first.extra?.['restedAt'] === 'number' || isCleared(first) || isSeen(first)) write(observe(r, named, onBoard, deps.now()))
          else {
            write(r)
            held.add(k)
          }
          continue
        }
        write(r)
        // Held until read again; a known file is followed straight away, whatever its folder.
        if (r.attemptId !== 'swept' && !r.attemptId?.startsWith('size:')) held.add(k)
        const file = r.extra?.['file']
        if (typeof file === 'string' && r.extra?.['agent'] === 'codex') {
          const t = track(file)
          if (isActive(r)) t.atWork = true
          // SHOWN BEFORE ITS READ last run: still so, its writer's absence counted look by look whether or not the read succeeds.
          if (isActive(r) && r.extra?.['provisional'] === true) provisional.add(file)
        }
      }
      const o = saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, unknown>) : {}
      restoring = false
      lastRan = typeof o['at'] === 'number' && Number.isFinite(o['at']) ? o['at'] : savedHiredRecords(saved).reduce<number | null>((n, r) => (r.lastObservedAt !== null && (n === null || r.lastObservedAt > n) ? r.lastObservedAt : n), null)
      tally = { ...cleanTally(o['tally']), ...tally }
      for (const x of Array.isArray(o['credits']) ? o['credits'] : []) {
        const c = (x ?? {}) as Record<string, unknown>
        if (typeof c['id'] === 'string' && !credits.has(c['id'])) credits.set(c['id'], { launch: typeof c['launch'] === 'string' ? c['launch'] : null, proved: c['proved'] === true })
      }
    },
    // EVERY JOB IT LISTS, cleared ones too: a job swept from this camp must not
    // come back as a background shell. A job no board pane is tied to is not
    // listed, so it is not claimed, and shows wherever else it can.
    //
    // AND THE SHELL THAT RUNS ONE, by its launch task id, during the run and
    // after it: a `codex exec` in a background shell is one workload, listed
    // and counted once, as the job, with the job's state. The shell keeps its
    // own record (its exit code stays there); it is only not listed twice.
    // HARNES IS QUITTING: every Codex job whose writer was proved to hold its
    // record on the last look, by record key and turn. Only these (and only
    // when the quit signalled that writer) may later read "stopped when
    // harNES quit". Claude background jobs are not the app's to stop.
    atTeardown: () => {
      // Launches already gone by the last process list: not this quit's, whichever job they turn out to have run.
      const out: TeardownAttempt[] = [...launchRuns.keys()].filter(launchGone).map(goneAtQuit)
      for (const t of tracks.values()) {
        // THE EXACT TURN: a turn known only by its count is not named, so it can never read as stopped by the quit.
        if (!t.writer || !t.facts.id || !t.facts.turn?.id) continue
        const r = records.get(questKey({ kind: 'hired', profile: null, nativeId: t.facts.id }))
        if (r && r.state === 'working' && r.process && r.attemptId === rolloutAttempt(t.facts)) out.push({ key: questKey(r), attempt: r.attemptId })
      }
      return out
    },
    claims: (id) => {
      const want = id.toLowerCase()
      for (const r of records.values()) {
        const placed = (r.paneId && onBoard(r.paneId)) || r.detachedAt !== null || r.ownerProof === 'ambiguous'
        if (!placed || r.extra?.['agent'] === 'claude') continue
        if (r.nativeId.toLowerCase() === want) return true
        const task = r.extra?.['task']
        if (typeof task === 'string' && task.toLowerCase() === want) return true
      }
      for (const e of ephemeral.values()) if (onBoard(e.paneId) && e.task?.toLowerCase() === want) return true
      return false
    },
    // THE WORK IT CLAIMS HAS ENDED with evidence (not working, not unknown): a
    // wrapper shell still running after it is its own row again (shells).
    claimEnded: (id) => {
      const want = id.toLowerCase()
      let found = false
      for (const r of records.values()) {
        const placed = (r.paneId && onBoard(r.paneId)) || r.detachedAt !== null || r.ownerProof === 'ambiguous'
        if (!placed || r.extra?.['agent'] === 'claude') continue
        const task = r.extra?.['task']
        if (r.nativeId.toLowerCase() !== want && !(typeof task === 'string' && task.toLowerCase() === want)) continue
        if (isActive(r) || isUnknown(r)) return false
        found = true
      }
      for (const e of ephemeral.values()) {
        if (!onBoard(e.paneId) || e.task?.toLowerCase() !== want) continue
        if (!e.ended) return false
        found = true
      }
      return found
    },
    // Its first full read of this pane's Codex history is still going.
    reading: (paneId) => !demo && !readPanes.has(paneId),
    deciding: (id) => {
      const r = demo ? undefined : [...records.values()].find((x) => x.nativeId === id)
      // Of a Claude job nothing says that its agent was told: there is nothing to wait for.
      if (!r || r.extra?.['agent'] === 'claude' || r.extra?.['receipt'] === 'delivered') return null
      const waiting: Deciding = { state: 'reading', at: `before it ${backlogRead}` }
      const lead = r.parentKey?.startsWith('helper:') ? r.sessionId : null
      if (!firstScanDone) return { files: waiting, lead }
      return {
        files: decidingAll(decidingChats(r).map((f): Deciding | null => {
          const at = `${f.through} ${f.gap?.at ?? ''}`
          return f.unreadable ? { state: 'blocked', at } : f.complete || f.gone ? null : f.started ? { state: 'reading', at } : waiting
        })),
        lead,
      }
    },
    progress: () => progress,
    // The pane's jobs as mercWork counts them: the same list its window camp draws. DETACHED and OWNER UNKNOWN too: they ask for the owner by the same rule (main/askBook).
    workLists: (paneId) => {
      if (demo) return []
      const list = view()[paneId] ?? []
      const claudeList = list.filter((j) => !isCodexJob(j))
      return [...(list.length > claudeList.length ? [hiredWorkList(list)] : []), ...(claudeList.length ? [claudeJobWorkList(claudeList)] : [])]
    },
    quitReasons: () => {
      if (demo) return []
      const list = running()
      const names = [...new Set(list.map((j) => {
        const r = records.get(j.key ?? '')
        return r ? ownerName(r) : j.paneId
      }))]
      // MAY STILL BE RUNNING: a Codex job last known at work that harNES cannot
      // check now (its pane's history not read yet, or the process table could
      // not be read). Named as such, never left out.
      const listed = new Set(list.map((j) => j.key))
      const unproven = [...records.values()].filter((r) =>
        r.state === 'working' && r.extra?.['agent'] !== 'claude' && r.paneId !== null && onBoard(r.paneId) && r.detachedAt === null && goesWithPane(r)
        && !listed.has(questKey(r)) && (held.has(questKey(r)) || !writersKnown))
      const maybe = [...new Set(unproven.map(ownerName))]
      const said = quitWarning(list.length, names, unproven.length, maybe)
      return said ? [said] : []
    },
    ipc: (ipc) => {
      ipc.handle(HIRED_CH.hiredClear, (_e, paneIds: unknown, picks?: unknown) => {
        // ONLY THE ROWS THE LOG DREW: a CLEAR without them would sweep
        // attempts that ended after the draw, which the owner never saw. Refused.
        if (!Array.isArray(picks)) return false
        const ids = new Set(Array.isArray(paneIds) ? paneIds.filter((x): x is string => typeof x === 'string') : [])
        clearPicked(ids, cleanPicks(picks.map((p) => ({ ...(p as object), camp: HIRED_KEY }))))
        memo = null
        host.push()
        return true
      })
      ipc.handle(HIRED_CH.hiredSeen, (_e, keys: unknown, attempts?: unknown) => {
        const list = Array.isArray(keys) ? keys : []
        // THE ATTEMPT SHOWN: with attempts, only that attempt is marked; a
        // newer turn of the same job that arrived after the draw stays unseen.
        const shown = Array.isArray(attempts) ? attempts : null
        list.forEach((k, i) => {
          const r = typeof k === 'string' ? records.get(k) : undefined
          if (!r || !r.attemptId || isActive(r)) return
          if (shown && shown[i] !== r.attemptId) return
          write({ ...r, seenAttempt: r.attemptId })
        })
        memo = null
        host.push()
      })
      ipc.handle(HIRED_CH.hiredReport, async (_e, key: unknown, attempt: unknown) =>
        typeof key === 'string' ? reportFor(key, typeof attempt === 'string' ? attempt : null) : { text: null, file: null, asked: null, status: 'not-found' as const })
      ipc.handle(HIRED_CH.hiredReveal, (_e, id: unknown) => {
        for (const r of records.values()) {
          if (r.nativeId !== id) continue
          const file = (r.extra?.['file'] as string | undefined) ?? (r.extra?.['outFile'] as string | undefined)
          if (file) deps.reveal(file)
        }
      })
    },
  }
}

export const hiredMain: MainFeature = {
  key: HIRED_KEY,
  start: (host) =>
    startHired(
      host,
      realDeps((file) => host.reveal?.(file), {
        // Every Claude profile: the panes' own config dirs and every harNES profile.
        profiles: () => {
          const dirs = new Set<string>()
          for (const p of host.panes.values()) if (p.configDir) dirs.add(p.configDir)
          try {
            for (const n of fs.readdirSync(profilesRoot())) dirs.add(path.join(profilesRoot(), n))
          } catch {
            // No profiles.
          }
          return [...dirs]
        },
      }),
    ),
}


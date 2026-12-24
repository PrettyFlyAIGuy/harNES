/**
 * Background shells in main: follow each pane's transcript, and every helper
 * transcript beside it, for the commands sent to the background, and say which
 * are running and how the others ended. See core.ts for the rules.
 *
 * WHOLE TRANSCRIPTS, A PAGE AT A TIME. Every transcript is read from its start
 * (no first-look cut), at most PAGE_BYTES a tick across all panes still being
 * read, and each session's reading position and what it reduced to are kept
 * in a checkpoint (main/checkpoint), so a restart goes on from there. Until a
 * session's first read is complete, its pane lists only what was saved.
 *
 * PROOF OF LIFE, NOT OF SILENCE. The only other disk work is one stat per
 * unresolved shell's output (for "last output", and its end mark when it
 * changed), and one `lsof` over the output files of shells whose last proof of
 * life is getting old, at most every LIVE_CHECK_MS: a process holding the file
 * to write, wherever it now lives (a command reparented by a restart still
 * counts), proves it alive. A reader proves nothing, and a failed look is no
 * miss and no proof: it is tried again soon, in batches so one failure costs
 * only its own files, and only a long run of failed looks over a quiet shell
 * leaves it with no proof either way (see failedProbe). A monitor holds no
 * file: its own process, a child of the pane's agent born as it was
 * launched, is looked for in the shared process snapshot (main/liveness).
 *
 * A FILE REPLACED OR CUT SHORT is not the file that was read. Each transcript
 * (the pane's and every helper's) is told apart by its inode, birth and the
 * hash of its head; when one changes, the session is read again from its
 * start and what the old bytes said is dropped (what it showed stays on
 * screen until the new read is whole).
 */

import { CLOSE_GRACE_MS } from '@core/questFacts'
import { DELIVERED_LINGER_MS } from '@core/questView'
import { Retry } from '@core/retry'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { goneAtQuit, type QuestChange, recordPrint, isActive, ORPHAN_DETACHED, ORPHAN_UNKNOWN, cleanPicks, isCleared, isSeen, paneLabel, type QuestRecord } from '@core/quests'
import { fallbackTitle } from '@core/transcript'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { checkpointFile, loadCheckpoint, saveCheckpoint } from '../../main/checkpoint'
import { log } from '../../main/log'
import { harnesHome } from '../../main/profiles'
import { bindingIsGuess } from '../../main/panes'
import { awaitsLook, helperStoppedAt, sessionReadUnderGuess } from '../../main/quests'
import { decidingAll, type Deciding } from '../../main/deciding'
import { seeRun, type SeenRun } from '@core/runsCommand'
import { addMiss, type LivenessSample, type Misses, type ProcSnapshot } from '@core/liveness'
import { boundedListing } from '../../main/listing'
import { goneBefore, logCorrection, procSnapshots, type ProcSnapshots } from '../../main/liveness'
import { procHealth } from '../../main/procHealth'
import { printOf, readLinesFrom } from '../../main/recordFile'
import { readHead, readTail, readTailStatus, type TailRead } from '../../main/watcher'
import {
  CLAIM_HEAD_BYTES, CLAIM_LOOK_BYTES, CLAIM_LOOK_MS, COMMAND_MAX, END_TAIL_BYTES, OUTPUT_TAIL_BYTES, RECENT_MS, SHELLS_KEY, SHELL_FACTS,
  absorb, absorbOutputEnd, forkLaunchAt, bookFacts, isLive, listedFrom, runsCommand, foregroundOutput, bookFromFacts, claimIdsIn, cleanOutput, forget, hasEndMark, hasIdentity, isResolvedState, isShellFacts, judge, learn, listShells, settleLeadStop, unlooked, newBook,
  quitWarning, workflowWarning, recoverShell, savedShellRecords, seenMatters, settleOldKill, settleTimeLimit, shellFromRecord, shellIdOfOutput, shellKey, shellQuestRecord, shellWorkList, viewOf, noteEndSeen, owedShell,
  type ProcId, type ShellBook, type ShellContext, type ShellFacts, type ShellRecord, type ShellView, type ShellsView,
} from './core'
import { demoShells, questStateShells } from './demo'
import { firedLast, LIMIT_LATE_MS, outerTimeLimitOf } from './limit'
import { SHELLS_CH, type ShellDetail } from './ipc'

const SCAN_MS = 3_000
/** How much of the transcripts still being read is read in one tick, across all panes. */
export const PAGE_BYTES = 32 * 1024 * 1024
/** A running shell whose output has not grown for this long may be found to have no writer. */
export const QUIET_MS = 2 * 60_000
/** At most one look for writers per this long, unless an end mark is waiting on one. */
export const LIVE_CHECK_MS = 60_000
/** An end mark waiting on its writer check is looked at this soon. */
const URGENT_CHECK_MS = 5_000
/** How often a session's helper folder is listed for new helper transcripts. */
const CHILD_LIST_MS = 10_000
/** A helper transcript quiet this long is looked at only every IDLE_STAT_MS. */
const CHILD_IDLE_MS = 10 * 60_000
const IDLE_STAT_MS = 60_000
/** A shell lost or of unknown outcome has its output looked at this often. */
const SETTLED_STAT_MS = 60_000
/** A command whose process is not known, silent this long, is looked up now and not at the next minute (hushed). */
const HUSH_MS = 5_000
/** Checkpoints are written at most this often per session. */
const SAVE_MS = 30_000
/** A failed look in the task folder is tried again this soon. */
const RECOVER_RETRY_MS = 10_000
/** A monitor's process missing at two looks this far apart is gone (one look can race its launch). */
export const MONITOR_GONE_MS = 30_000
/**
 * TWO MISSES BEFORE A CORRECTION (core/liveness). A quiet shell with no
 * writer is first only unconfirmed (nothing on screen changes); a second look
 * at least UNCONFIRMED_MS later that still finds none makes it LOST CONTACT.
 * Looks further apart than RUN_GAP_MS (the Mac slept, the loop stalled) start
 * the count again, as does a clock jump, sleep or wake, or a restart.
 */
export const UNCONFIRMED_MS = 60_000
const RUN_GAP_MS = 10 * 60_000
const SHELL_MISS_RULE = { need: 2, minGapMs: UNCONFIRMED_MS, maxGapMs: RUN_GAP_MS }
const MONITOR_MISS_RULE = { need: 2, minGapMs: MONITOR_GONE_MS, maxGapMs: RUN_GAP_MS }
/** Output files asked of one `lsof`: a failed one costs only these. */
export const WRITER_BATCH = 40
/** A failed look for writers is tried again this soon. */
const RETRY_CHECK_MS = 15_000
/** Failed looks in a row, over at least this long, after which a quiet shell has no proof either way. */
export const PROBE_FAILS_MAX = 5
export const PROBE_FAIL_SPAN_MS = 5 * 60_000
/** The oldest shared process snapshot (main/liveness) a look accepts: hired's, every few seconds, mostly serves. */
const PROC_FRESH_MS = 10_000
/** An unresolved shell that is not running (LOST CONTACT, OUTCOME UNKNOWN, in doubt) has its writer looked for again this often. */
export const SETTLED_PROBE_MS = 5 * 60_000
/** How much of an output's end is read for its `timeout -v` line (limit.ts firedLast). */
const LIMIT_TAIL_BYTES = 4 * 1024
/** How much of each transcript's end a live shell found while its session is still being read is checked against (discoverLive). */
export const DISCOVER_TAIL_BYTES = 1024 * 1024
/** A launch looked for by time (windowLines): this long before an output file's birth to this long after it. */
export const LAUNCH_BEFORE_MS = 30_000
export const LAUNCH_AFTER_MS = 60_000
/** The size of each page read for that window, and of each probe of the search. */
export const WINDOW_BYTES = 512 * 1024
/** The most read for one window: past it without reaching the window's end, no answer (looked for again). */
export const WINDOW_MAX_BYTES = 8 * 1024 * 1024
/** Lookups stopped at the cap remembered per session. */
const LAUNCH_CONT_MAX = 64
const PROBE_BYTES = 64 * 1024

/** How much of a transcript's head tells it from a replacement. */
const HEAD_SIG_BYTES = 512

/** A path as compared: macOS's /private/tmp folded to /tmp. */
const samePath = (p: string): string => p.replace(/^\/private\/(tmp|var)(?=\/)/, '/$1')
/** Cleared ids kept in the legacy field. */
const CLEARED_MAX = 500

export interface ShellsDeps {
  /** The file is proved not to be there (not merely unreadable). Absent: never proved. */
  gone?(file: string): Promise<boolean>
  now(): number
  /** When this harNES started. */
  appStartedAt: number
  /** A file's size, or null when it is not there. */
  size(file: string): Promise<number | null>
  /** Size and last write together, when the host can (one stat); inode and birth when it has them. */
  stat?(file: string): Promise<FileStat | null>
  /**
   * Hand over every whole line from `start`, stopping after the line that
   * passes `maxBytes` read; returns the offset after the last line handed over.
   */
  linesFrom(file: string, start: number, visit: (line: string) => void, maxBytes?: number): Promise<number>
  mtime(file: string): Promise<number | null>
  tail(file: string, bytes: number): Promise<string>
  /** A tail read that says whether the file was there and read. Absent: size and tail stand in. */
  tailRead?(file: string, bytes: number): Promise<TailRead>
  /** The first `bytes` of a file, or '' when it is not there. */
  head(file: string, bytes: number): Promise<string>
  /** The task folder of the session a transcript belongs to: where its shells write. */
  tasksDir?(transcript: string): string | null
  /**
   * A folder's files with their last write and birth, or [] when it is not
   * there. Links are left out. NULL WHEN THE LISTING FAILED (any error but
   * "not there"): not read, so nothing is concluded and it is tried again.
   */
  files?(dir: string): Promise<Array<{ name: string; file: string; mtimeMs: number; bornMs: number }> | null>
  /** The helper transcripts of a session (its `subagents` folder), as paths; null when the listing failed. */
  children?(transcript: string): Promise<string[] | null>
  /**
   * Which of these files some process holds open TO WRITE, as paths compared
   * with /private folded. A reader does not count. Null when the look failed.
   * `pids`, when the look gives them: which processes hold each.
   */
  writers?(files: readonly string[]): Promise<WriterSet | null>
  /**
   * Every process: its parent and its birth (epoch ms, `ps -o lstart`, to the
   * second). Null when the look failed. A monitor is found by it, and a
   * writer's identity (pid and birth) is verified by it for a teardown.
   */
  procs?(maxAgeMs?: number): Promise<ProcTable | null>
  /** The last whole process list on hand, however old: nothing is run for it. */
  lastProcs?(): ProcSnapshot | null
  /**
   * The host's clock epoch (main/liveness): it moves when the Mac sleeps or
   * wakes, or when wall and monotonic time disagree (a jump). Time between
   * looks is this feature's own `now()`, trusted only within one epoch.
   * Absent: one epoch.
   */
  epoch?(): number
  /**
   * A MONOTONIC CLOCK (ms): the spacing between two looks, and how long a run
   * of failed looks lasted, is measured on it, so a wall clock nudged by less
   * than the host's jump threshold cannot shorten it. Real: performance.now.
   * A replay that drives `now` drives this too. Absent: `now`.
   */
  mono?(): number
  /** The checkpoint kept for a session's transcript, if it still describes it. */
  loadFacts?(transcript: string): Promise<{ through: number; facts: ShellFacts } | null>
  /** `readId`: the file the facts were read from (checkpoint saveCheckpoint), so a replacement since is not certified. */
  saveFacts?(transcript: string, through: number, facts: ShellFacts, readId?: ReadId | null): Promise<void>
  /**
   * The lines of a transcript written from `from` to `to` (windowLines), all
   * read through one descriptor of the file it was when opened; null when
   * that cannot be told. Absent: launches are found only by the read.
   */
  launchWindow?(file: string, from: number, to: number, opts?: LaunchOpts): Promise<string[] | null>
  /** The identity of the descriptor this path was last read through, and the read-time print at `printAt`, when the host knows them. */
  readIdOf?(file: string): ReadId | null
  reveal(file: string): void
  /** How much a tick reads of sessions still being read; PAGE_BYTES unless a test says. */
  pageBytes?: number
}

const LSOF = '/usr/sbin/lsof'
/** How long a look may take: 12.6 s for one file was measured on a Mac at a load of 500. */
const LOOK_MS = 45_000

/** A read's file identity and its read-time print (recordFile LinesRead.id). */
export interface ReadId {
  dev: number
  ino: number
  print?: string | null
  printAt?: number
}

/** A process table: parent, birth (epoch ms, to the second; null when unreadable) and command line when known. */
export type ProcTable = Map<number, { ppid: number; birth: number | null; command?: string | null }>

export interface FileStat {
  size: number
  mtimeMs: number
  ino?: number | null
  birthtimeMs?: number | null
}

/** Files held to write; `pids` names the holders of each when the look could tell. */
export type WriterSet = Set<string> & { pids?: Map<string, number[]> }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** `ps -o lstart` in the C locale ("Fri Dec 11 10:52:06 2026"), local time, as epoch ms; null when unreadable. */
export function lstartMs(text: string): number | null {
  const m = /^\s*\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(text)
  if (!m) return null
  const mon = MONTHS.indexOf(m[1]!)
  if (mon < 0) return null
  const t = new Date(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime()
  return Number.isFinite(t) ? t : null
}

/** `ps -axo pid=,ppid=,lstart=` lines as a table. */
export function procTableIn(lines: readonly string[]): Map<number, { ppid: number; birth: number }> {
  const out = new Map<number, { ppid: number; birth: number }>()
  for (const l of lines) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(l)
    const birth = m ? lstartMs(m[3]!) : null
    if (m && birth !== null) out.set(Number(m[1]), { ppid: Number(m[2]), birth })
  }
  return out
}

/** One read of `len` bytes at `pos` of a file (fewer at its end). */
export type RangeRead = (pos: number, len: number) => Promise<Buffer>

/** A line's own top-level `timestamp` (parsed, never a quoted one inside it), or null. */
const lineTime = (line: string): number | null => {
  if (!line.includes('"timestamp"')) return null
  try {
    const v = (JSON.parse(line) as { timestamp?: unknown }).timestamp
    const t = typeof v === 'string' ? Date.parse(v) : NaN
    return Number.isFinite(t) ? t : null
  } catch {
    return null
  }
}

/** How far one probe of the search reads for a whole line with a time (transcript lines can be long). */
const PROBE_MAX = 4 * 1024 * 1024

/**
 * THE LINES OF A TRANSCRIPT WRITTEN FROM `from` TO `to`, found by time
 * without reading its history: lines are appended in time order,
 * so a binary search by byte offset on their timestamps (seek, skip to the
 * next newline, read one line's time; a line with none is stepped over)
 * finds where `from` falls, and pages from there are read to the window's end
 * (at most WINDOW_MAX_BYTES).
 * NULL, never a guess, when it cannot be told: a read fails, no timestamp is
 * found near a probe, or the window's timestamps go backwards (a line out of
 * order). A line with no timestamp of its own is left out of the window.
 */
/**
 * How a window read may end early, or go on from an earlier one.
 *  `proves`: a line that settles the question by itself (a launch result
 *    carrying the file's own task id). Once one is read, the cap no longer
 *    throws the read away: what was read is returned.
 *  `resumeAt`: a line start where an earlier read stopped at the cap: read on
 *    from there instead of searching again.
 *  `cont`: set to the line start where this read stopped at the cap with
 *    nothing proved, so the next look reads on from there, with the calls
 *    (tool_use lines) read before it; `at` null otherwise.
 */
export interface WindowOpts {
  proves?: (line: string) => boolean
  resumeAt?: number | null
  /** `resumeAt` lies inside an oversized line: skipped to that line's end, unparsed. */
  resumeMid?: boolean
  cont?: { at: number | null; calls?: string[]; mid?: boolean }
}

/**
 * A LINE THIS LONG IS NEVER WHAT A LAUNCH LOOKUP LOOKS FOR: a launch
 * result or its call is small. A line still unfinished past this many bytes
 * is stepped over to its end without being parsed (its time read from its
 * first bytes when they hold one: topTimePrefix), so one line longer than the
 * cap cannot stop the lookup from moving forward.
 */
const OVERSIZE_BYTES = 1024 * 1024
/** How far one probe of the search may read through oversized lines before giving up (null). */
const PROBE_SKIP_MAX = 4 * WINDOW_MAX_BYTES

/**
 * An unfinished line's own top-level `timestamp` from its first bytes, or
 * null: only when every key before it is a plain scalar (so the `timestamp`
 * found is the line's own, never one quoted inside a message).
 */
function topTimePrefix(head: Buffer): number | null {
  const m = /^\{(?:"[A-Za-z_]+":(?:"[^"\\]*"|true|false|null|-?\d+(?:\.\d+)?),)*"timestamp":"([^"\\]+)"/.exec(head.subarray(0, 4096).toString('utf8'))
  const t = m ? Date.parse(m[1]!) : NaN
  return Number.isFinite(t) ? t : null
}

/** How many calls read before the cap are handed to the next look (WindowOpts.cont). */
const CALLS_KEPT = 512

export async function windowLines(read: RangeRead, size: number, from: number, to: number, opts: WindowOpts = {}): Promise<string[] | null> {
  if (opts.cont) Object.assign(opts.cont, { at: null, calls: [], mid: false })
  /**
   * The first line starting after `pos` (or at 0) that carries a time: its
   * start and time; 'end' when the file ends first (no line after `pos` has a
   * time, so none there is in any window); null when the probe gives up (a
   * read failed, or its budget ran out inside timeless or oversized lines).
   */
  const probe = async (pos: number): Promise<{ start: number; at: number } | 'end' | null> => {
    let at = pos
    let carry: Buffer = Buffer.alloc(0)
    let skip = pos > 0
    let start = pos
    // Bytes read inside lines stepped over unparsed (the one a probe lands in, and oversized ones):
    // not counted against PROBE_MAX, which bounds the reading of whole lines.
    let skipped = 0
    while (at < size && at - pos - skipped < PROBE_MAX && skipped < PROBE_SKIP_MAX) {
      const chunk = await read(at, PROBE_BYTES)
      if (chunk.length === 0) return null
      at += chunk.length
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk
      let i = 0
      for (;;) {
        const nl = buf.indexOf(0x0a, i)
        if (nl < 0) break
        if (skip) skip = false
        else {
          const t = lineTime(buf.subarray(i, nl).toString('utf8'))
          if (t !== null) return { start, at: t }
        }
        start += nl + 1 - i
        i = nl + 1
      }
      carry = buf.subarray(i)
      if (skip) {
        // Still inside the line the probe landed in: nothing of it is needed.
        skipped += carry.length
        start += carry.length
        carry = Buffer.alloc(0)
      } else if (carry.length > OVERSIZE_BYTES) {
        // An oversized line: its time from its first bytes if they hold one, else stepped over.
        const t = topTimePrefix(carry)
        if (t !== null) return { start, at: t }
        skipped += carry.length
        start += carry.length
        carry = Buffer.alloc(0)
        skip = true
      }
    }
    return at >= size ? 'end' : null
  }
  try {
    const resume = typeof opts.resumeAt === 'number' && opts.resumeAt > 0 && opts.resumeAt < size ? opts.resumeAt : null
    let lo = resume ?? 0
    let hi = resume ?? size
    // lo: a line start known to be before `from` (or 0); hi: a point past which every line is at or after it.
    while (hi - lo > PROBE_BYTES) {
      const mid = Math.floor((lo + hi) / 2)
      const p = await probe(mid)
      // A PROBE THAT GAVE UP (more timeless or oversized bytes past
      // `mid` than its budget): the search stops at what it knows, and the
      // resumable read below goes on from `lo` (a line start before `from`),
      // leaving a continuation at its cap, so each look moves forward.
      if (p === null) break
      // Nothing after `mid` carries a time: the window, if any, is before it.
      if (p === 'end' || p.at >= from) hi = mid
      else lo = p.start
    }
    // PAGED TO THE WINDOW'S END: pages of WINDOW_BYTES from `lo`,
    // through the same reader, until a line is dated past `to` or the file
    // ends. A busy transcript can put megabytes between the window's start
    // and the launch. WINDOW_MAX_BYTES read without passing `to` (and before
    // the file's end): no answer (null, looked for again), never "not there".
    const out: string[] = []
    let last = -Infinity
    let pos = lo
    let carry: Buffer = Buffer.alloc(0)
    // A continuation starts on a line start of its own (where the last read stopped).
    let first = lo > 0 && resume === null
    // Inside an oversized line, read to its end without keeping it.
    let skipping = resume !== null && opts.resumeMid === true
    let proved = false
    while (pos < size) {
      if (pos - lo >= WINDOW_MAX_BYTES) {
        // THE CAP: a proof already read stands; otherwise no answer yet, and the next look reads on from here.
        if (proved) return out
        // (Not while still looking for the first line start: that offset is mid-line.)
        if (opts.cont && !first) {
          // INSIDE AN OVERSIZED LINE: the next look goes on from the byte reached, not that line's start
          // (which would read the same bytes again on every look and never move on).
          opts.cont.at = skipping ? pos : pos - carry.length
          opts.cont.mid = skipping
          // The calls read so far: a launch result read on the next look joins its call by them.
          opts.cont.calls = out.filter((l) => l.includes('"tool_use"')).slice(-CALLS_KEPT)
        }
        return null
      }
      const chunk = await read(pos, Math.min(WINDOW_BYTES, size - pos))
      if (chunk.length === 0) return null
      pos += chunk.length
      let fresh = chunk
      if (skipping) {
        // Its end: read on from the line after it (nothing is carried while skipping).
        const nl = chunk.indexOf(0x0a)
        if (nl < 0) continue
        skipping = false
        fresh = chunk.subarray(nl + 1)
      }
      const buf = carry.length ? Buffer.concat([carry, fresh]) : fresh
      let i = 0
      if (first) {
        // `lo` is a line start found by the search unless it is mid-line; a mid-line start is skipped to the next line.
        if (buf[0] !== 0x7b) {
          const nl = buf.indexOf(0x0a)
          if (nl < 0) {
            carry = buf
            // Mid-line in an oversized one: skipped to its end, so a cap here still leaves a continuation.
            if (carry.length > OVERSIZE_BYTES) {
              first = false
              skipping = true
              carry = Buffer.alloc(0)
            }
            continue
          }
          i = nl + 1
        }
        first = false
      }
      for (;;) {
        const nl = buf.indexOf(0x0a, i)
        if (nl < 0) break
        const line = buf.subarray(i, nl).toString('utf8')
        i = nl + 1
        const at = lineTime(line)
        if (at !== null) {
          // OUT OF ORDER near the window: the search cannot be trusted.
          if (at < last - 1_000) return null
          last = Math.max(last, at)
          if (at > to) return out
          if (at < from) continue
          out.push(line)
          if (!proved && opts.proves?.(line)) proved = true
        }
        // A line with no time of its own is not placed in the window: left out (its launch is then not found, and looked for again).
      }
      carry = buf.subarray(i)
      if (!first && carry.length > OVERSIZE_BYTES) {
        // AN OVERSIZED LINE: never the launch; its time, when its first bytes hold one, still places it.
        const at = topTimePrefix(carry)
        if (at !== null) {
          if (at < last - 1_000) return null
          last = Math.max(last, at)
          if (at > to) return out
        }
        skipping = true
        carry = Buffer.alloc(0)
      }
    }
    return out
  } catch {
    return null
  }
}

/** Where a launch lookup stopped at the cap, and in which file (its identity and size then), with the calls read before it. */
export interface LaunchCont {
  at: number
  calls: string[]
  dev: number | null
  ino: number | null
  size: number
  /** `at` lies inside a line too long to be the launch: the next look skips to that line's end. */
  mid?: boolean
}

/** What the lookup for one output file passes each look: see WindowOpts. */
export interface LaunchOpts {
  proves?: (line: string) => boolean
  /** Where the last look at this file stopped at the cap: used only while the file is the same one (identity, and no shorter). */
  resume?: LaunchCont | null
  /** Set to where this look stopped at the cap, or null. */
  next?: { cont: LaunchCont | null }
}

/**
 * THE LAUNCH WINDOW OF ONE TRANSCRIPT, going on from an earlier look stopped
 * at the cap while the file is the same one. The calls that look
 * read come first, so a launch result read now joins its call.
 */
export async function launchLines(read: RangeRead, size: number, ident: { dev: number | null; ino: number | null }, from: number, to: number, opts: LaunchOpts = {}): Promise<string[] | null> {
  const r = opts.resume ?? null
  const same = r !== null && r.dev === ident.dev && r.ino === ident.ino && size >= r.size
  const cont: { at: number | null; calls?: string[]; mid?: boolean } = { at: null }
  const lines = await windowLines(read, size, from, to, { proves: opts.proves, resumeAt: same ? r.at : null, resumeMid: same && r.mid === true, cont })
  if (opts.next) opts.next.cont = cont.at !== null ? { at: cont.at, calls: [...(same ? r.calls : []), ...(cont.calls ?? [])].slice(-CALLS_KEPT), dev: ident.dev, ino: ident.ino, size, ...(cont.mid ? { mid: true } : {}) } : null
  return lines && same ? [...r.calls, ...lines] : lines
}

/** A short hash of a transcript's head. */
const sig = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 20)

/**
 * The files of these some process holds to write. `-F pan`: each open file is
 * a pid, an access mode (r, w, u) and a name; only w and u count.
 */
export function writersIn(lines: readonly string[]): WriterSet {
  const out: WriterSet = new Set<string>()
  const pids = new Map<string, number[]>()
  let mode = ''
  let pid = 0
  for (const l of lines) {
    if (l.startsWith('p')) {
      pid = Number(l.slice(1)) || 0
      mode = ''
    } else if (l.startsWith('f')) mode = ''
    else if (l.startsWith('a')) mode = l.slice(1)
    else if (l.startsWith('n') && (mode.includes('w') || mode.includes('u'))) {
      const file = samePath(l.slice(1))
      out.add(file)
      if (pid > 0) {
        const list = pids.get(file) ?? []
        if (!list.includes(pid)) list.push(pid)
        pids.set(file, list)
      }
    }
  }
  out.pids = pids
  return out
}

/**
 * The file each path last read really was: device and inode of the
 * descriptor, and THE READ-TIME PRINT (recordFile printBefore at `printAt`,
 * from the bytes that read handed over). A checkpoint is bound to it
 * (checkpoint saveCheckpoint), and none is saved without one.
 */
const lastRead = new Map<string, { dev: number; ino: number; print?: string | null; printAt?: number }>()

/** recordFile's PRINT_BYTES: the print is a hash of the first and the last this many bytes before the offset. */
const PRINT_BYTES = 4096

/** recordFile printFrom: the print at `offset` from the file's first bytes and the bytes just before it. */
function printFrom(head: Buffer, tail: Buffer, offset: number): string | null {
  const length = Math.min(offset, PRINT_BYTES)
  if (head.length < length || tail.length < length) return null
  return createHash('sha1').update(head.subarray(0, length)).update(tail.subarray(tail.length - length)).digest('hex')
}

/** Whole lines from `start`, stopping once `maxBytes` have been handed over. */
async function linesBounded(file: string, start: number, visit: (line: string) => void, maxBytes?: number): Promise<number> {
  if (maxBytes === undefined || !Number.isFinite(maxBytes)) {
    const r = await readLinesFrom(file, start, visit)
    lastRead.set(file, r.id)
    return r.end
  }
  let end = start
  let pending: Buffer[] = []
  lastRead.delete(file)
  const handle = await fsp.open(file, 'r')
  try {
    const st = await handle.stat()
    // THE PRINT OF WHAT THIS READ REDUCES (as recordFile
    // readLinesFrom): the bytes before `start` from this descriptor, then the
    // bytes handed over, never what the file holds when the checkpoint is saved.
    const len = Math.min(start, PRINT_BYTES)
    let head = Buffer.alloc(len)
    let tail = Buffer.alloc(len)
    let ok = true
    try {
      ok = (await handle.read(head, 0, len, 0)).bytesRead === len && (await handle.read(tail, 0, len, start - len)).bytesRead === len
    } catch {
      ok = false
    }
    // One line longer than the page is still handed over whole: the read goes on to its newline.
    const stream = handle.createReadStream({ start, highWaterMark: 256 * 1024, autoClose: false })
    try {
      for await (const raw of stream) {
        const chunk = raw as Buffer
        const newline = chunk.lastIndexOf(0x0a)
        if (newline < 0) {
          pending.push(chunk)
          continue
        }
        const consumed = Buffer.concat([...pending, chunk.subarray(0, newline + 1)])
        const whole = consumed.subarray(0, consumed.length - 1)
        end += consumed.length
        if (head.length < PRINT_BYTES) head = Buffer.concat([head, consumed.subarray(0, PRINT_BYTES - head.length)])
        tail = Buffer.concat([tail, consumed.subarray(Math.max(0, consumed.length - PRINT_BYTES))])
        if (tail.length > PRINT_BYTES) tail = tail.subarray(tail.length - PRINT_BYTES)
        pending = newline + 1 < chunk.length ? [chunk.subarray(newline + 1)] : []
        for (const line of whole.toString('utf8').split('\n')) visit(line)
        if (end - start >= maxBytes) break
      }
    } finally {
      stream.destroy()
    }
    lastRead.set(file, { dev: st.dev, ino: st.ino, print: ok ? printFrom(head, tail, end) : null, printAt: end })
  } finally {
    await handle.close().catch(() => {})
  }
  return end
}

/**
 * The shared snapshot (main/liveness) as this feature's process table. A row
 * whose birth could not be read is KEPT, birth null: the pid is there, its
 * identity unproven (never taken as gone, never bound).
 */
export function shellTableOf(snap: ProcSnapshot | null): ProcTable | null {
  if (!snap) return null
  const out: ProcTable = new Map()
  for (const [pid, r] of snap.rows) out.set(pid, { ppid: r.ppid, birth: r.birth, command: r.command })
  return out
}

/** A listing's entries, [] when the folder is not there, null when it could not be read. */
async function listDir(dir: string): Promise<string[] | null> {
  try {
    return await fsp.readdir(dir)
  } catch (err) {
    const code = (err as { code?: unknown }).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? [] : null
  }
}

export function realDeps(reveal: (file: string) => void, cacheDir = path.join(harnesHome(), 'cache', 'shells'), snapshots: ProcSnapshots = procSnapshots, look: { cmd: string; limitMs: number } = { cmd: LSOF, limitMs: LOOK_MS }): ShellsDeps {
  /** A look that ran out of time: none other is started for as long again, so one scan never waits for several. */
  let downUntil = -Infinity
  /**
   * A CONTROL FOR EVERY LOOK FOR WRITERS: a file harNES itself holds open to
   * write, asked in the same `lsof`. A look that does not find harNES holding
   * it could not see writers (no permission, a partial listing, a broken
   * tool) and is a failed look, never "nothing holds it".
   *
   * VERIFIED IN EVERY LOOK: the control must exist, be the file
   * harNES holds open (same device and inode as its descriptor), right before
   * the `lsof`. One that could not be made, or was removed or replaced, is
   * made again; until that works every look is a failed look (null), never a
   * listing without its control.
   */
  let control: { fd: number; path: string } | null = null
  const controlFile = (): string | null => {
    const file = path.join(cacheDir, 'writer-control')
    if (control) {
      try {
        const held = fs.fstatSync(control.fd)
        const now = fs.statSync(file)
        if (held.dev === now.dev && held.ino === now.ino) return control.path
      } catch {
        // Gone or unreadable: made again below.
      }
      try {
        fs.closeSync(control.fd)
      } catch {
        // Already closed.
      }
      control = null
    }
    try {
      fs.mkdirSync(cacheDir, { recursive: true })
      const fd = fs.openSync(file, 'a')
      control = { fd, path: samePath(fs.realpathSync(file)) }
      return control.path
    } catch {
      return null
    }
  }
  return {
    now: () => Date.now(),
    mono: () => performance.now(),
    appStartedAt: Date.now() - process.uptime() * 1000,
    size: async (file) => (await fsp.stat(file).catch(() => null))?.size ?? null,
    stat: async (file) => {
      const st = await fsp.stat(file).catch(() => null)
      return st ? { size: st.size, mtimeMs: st.mtimeMs, ino: st.ino, birthtimeMs: st.birthtimeMs } : null
    },
    gone: async (file) => fsp.stat(file).then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT' || err.code === 'ENOTDIR'),
    linesFrom: linesBounded,
    mtime: async (file) => (await fsp.stat(file).catch(() => null))?.mtimeMs ?? null,
    tail: (file, bytes) => readTail(file, bytes),
    tailRead: (file, bytes) => readTailStatus(file, bytes),
    head: (file, bytes) => readHead(file, bytes),
    // ~/.claude/projects/<project>/<session>.jsonl writes to /private/tmp/claude-<uid>/<project>/<session>/tasks.
    tasksDir: (transcript) => {
      if (typeof process.getuid !== 'function') return null
      const session = path.basename(transcript, '.jsonl')
      const project = path.basename(path.dirname(transcript))
      return path.join(`/private/tmp/claude-${process.getuid()}`, project, session, 'tasks')
    },
    files: async (dir) => {
      const names = await listDir(dir)
      if (names === null) return null
      const out: Array<{ name: string; file: string; mtimeMs: number; bornMs: number }> = []
      for (const name of names) {
        const file = path.join(dir, name)
        const st = await fsp.lstat(file).catch(() => null)
        if (st?.isFile()) out.push({ name, file, mtimeMs: st.mtimeMs, bornMs: st.birthtimeMs })
      }
      return out
    },
    // <session>.jsonl's helpers write <session>/subagents/agent-<id>.jsonl.
    children: async (transcript) => {
      const dir = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')
      const names = await listDir(dir)
      if (names === null) return null
      return names.filter((n) => n.startsWith('agent-') && n.endsWith('.jsonl')).map((n) => path.join(dir, n))
    },
    writers: async (files) => {
      if (files.length === 0) return new Set()
      // Named files: lsof must stat them, so no -b. One call for every shell being looked at.
      // NO CONTROL, NO LOOK: a listing that cannot show harNES's own writer cannot show any.
      const ctl = controlFile()
      if (ctl === null) return null
      const began = performance.now()
      if (began < downUntil) return null
      const lines = await boundedListing(look.cmd, ['-w', '-nP', '-Fpan', '--', ctl, ...files], {
        kind: 'writers', limitMs: look.limitMs, maxBytes: 8 * 1024 * 1024, told: (ok) => procHealth.note('files:writers', ok, performance.now() - began),
      })
      if (lines === null && performance.now() - began >= look.limitMs * 0.9) downUntil = performance.now() + look.limitMs
      if (lines === null) return null
      const set = writersIn(lines)
      if (!(set.pids?.get(ctl) ?? []).includes(process.pid)) return null
      set.delete(ctl)
      set.pids?.delete(ctl)
      return set
    },
    // THE SHARED SNAPSHOT (main/liveness): the `ps` the hired feature takes, read again rather than run twice.
    procs: async (maxAgeMs = PROC_FRESH_MS) => shellTableOf(await snapshots.take(Math.min(PROC_FRESH_MS, maxAgeMs))),
    lastProcs: () => snapshots.latest(),
    epoch: () => snapshots.clock().epoch,
    // THE CHECKPOINT'S OWN PRINT, as the read-time print of what it holds:
    // kept only when the transcript, through one descriptor of the
    // file the checkpoint was verified against, still gives exactly the print
    // the checkpoint was stored with. Anything else leaves no print, so the
    // next save waits for a read of its own rather than certifying.
    loadFacts: async (transcript) => {
      const c = await loadCheckpoint(cacheDir, transcript, SHELL_FACTS, isShellFacts)
      if (!c) return null
      let handle: fsp.FileHandle | null = null
      try {
        handle = await fsp.open(transcript, 'r')
        const st = await handle.stat()
        const stored = (JSON.parse(await fsp.readFile(checkpointFile(cacheDir, transcript), 'utf8')) as { print?: unknown; through?: unknown })
        const print = await printOf(handle, c.through)
        if (st.dev === c.id.dev && st.ino === c.id.ino && print !== null && stored.print === print && stored.through === c.through) {
          lastRead.set(transcript, { dev: st.dev, ino: st.ino, print, printAt: c.through })
        }
      } catch {
        // No print: the facts stand; the next save waits for a read of its own.
      } finally {
        await handle?.close().catch(() => {})
      }
      return c
    },
    // NO READ-TIME PRINT FOR THE OFFSET SAVED, NO SAVE: device and
    // inode alone would certify a file rewritten on the same inode.
    saveFacts: async (transcript, through, facts, readId) => {
      if (!readId || typeof readId.print !== 'string' || readId.printAt !== through) return
      await saveCheckpoint(cacheDir, transcript, SHELL_FACTS, through, facts, readId)
    },
    readIdOf: (file) => lastRead.get(file) ?? null,
    // ONE DESCRIPTOR for the whole search and its window, its identity checked
    // again at the end: a file replaced or cut short meanwhile gives no answer.
    launchWindow: async (file, from, to, opts) => {
      let handle: fsp.FileHandle | null = null
      try {
        handle = await fsp.open(file, 'r')
        const st = await handle.stat()
        const h = handle
        const read: RangeRead = async (pos, len) => {
          const buf = Buffer.alloc(Math.max(0, Math.min(len, st.size - pos)))
          const { bytesRead } = await h.read(buf, 0, buf.length, pos)
          return buf.subarray(0, bytesRead)
        }
        const lines = await launchLines(read, st.size, { dev: st.dev, ino: st.ino }, from, to, opts)
        const after = await fsp.stat(file).catch(() => null)
        if (!after || after.ino !== st.ino || after.dev !== st.dev || after.size < st.size) {
          if (opts?.next) opts.next.cont = null
          return null
        }
        return lines
      } catch {
        return null
      } finally {
        await handle?.close().catch(() => {})
      }
    },
    reveal,
  }
}

/** Where one transcript (the pane's or a helper's) has been read to. */
interface Cursor {
  file: string
  helper: string | null
  helperName: string | null
  offset: number
  size: number
  mtimeMs: number
  statAt: number
  /** Read to its end at least once. */
  done: boolean
  /** The last try to read it failed. */
  failed?: boolean
  /** What tells this file from a replacement: inode and birth (from stat), and its head's hash. */
  ino: number | null
  born: number | null
  head: string | null
  headLen: number | null
  /** Put back from a checkpoint: its head is checked once before reading on. */
  verify: boolean
  /**
   * A FORK'S RECORD, from its meta (`isFork`) or from a launch row
   * met in it: null while not known, false for a helper that is no fork. An
   * inline fork's record begins with its parent's transcript copied in; its
   * own rows start at its last `<fork-boilerplate>` row. Rows before it are
   * the parent's and count for nothing here (no launch, end, notice, status):
   * until that row has landed the file gives no shell at all, so no BY HELPER
   * claim is made that could move.
   */
  fork: boolean | null
  /** Launch rows passed, how many must be passed before a row is its own, and the time of the one that started them. */
  forkSeen: number
  forkNeed: number
  forkAt: number | null
}

/** One session: its transcript, its helpers' transcripts, and the shells they tell of. */
interface Track {
  paneId: string
  file: string
  book: ShellBook
  parent: Cursor
  children: Map<string, Cursor>
  childrenAt: number
  /** The checkpoint has been looked for. */
  loaded: boolean
  /** Every transcript of it has been read to its end once: what it says may be shown. */
  complete: boolean
  /** Put back from saved records: shown while the session is still being read. */
  seeded: Set<string>
  /** Looked in the task folder for shells held open that no line names, with a look that worked. */
  recovered: boolean
  /** When that look was last tried. */
  recoverAt: number
  /** Its helper folder has been listed by a look that worked: until then the session is not whole. */
  listed: boolean
  /** The last try to list it failed. */
  unlisted?: boolean
  /** When the task folder was last looked in for live shells while the session is still being read (discoverLive). */
  liveAt: number
  /** What the session said before one of its files was replaced: shown until the new read is whole. */
  shadow: ShellBook | null
  /** The shadow's transcript facts are this session's own (carryOver). */
  shadowSaid: boolean
  /**
   * UNCLASSIFIED WRITER EVIDENCE: output files of this session some
   * process was found holding to write, with no launch or producer identity
   * for their id yet, and when. Never a row by itself: a foreground Bash call
   * writes one too. Kept while the read goes on; a launch read
   * later names the task and it is looked at as any other.
   */
  unclassified: Map<string, number>
  /** Launch lookups stopped at the cap, by output id and transcript: where the next look reads on from. */
  launchCont: Map<string, LaunchCont>
  dirty: boolean
  savedAt: number
  /**
   * ITS PANE WAS CLOSED: read on to its end and looked at like any
   * other, its outstanding shells listed in DETACHED with whose they were.
   * Only what the whole read proves outstanding is listed (while it is still
   * read, only what was shown when the pane closed, held); a shell whose end
   * is on record leaves. Dropped once nothing in it is outstanding.
   */
  ejected?: { label: string | null; at: number; guessed?: boolean; /** The owner closed it: the shells it knew of then. */ known?: Set<string> } | null
  /** When the agent of its pane last died on its own (Pane.diedAt), kept once the pane is opened again. */
  died?: number
  /** When its pane moved on to another session (a /clear, a resume): it is let go only after a whole read begun since. */
  leftAt?: number
  /**
   * When a pass of the read last reached the end of every file of it (round
   * 12): a closed pane's reader is let go only after such a pass that began
   * at or after the close, so a launch written just before the close is read.
   */
  wholeAt?: number
}

const cursor = (file: string, helper: string | null = null): Cursor => ({
  file, helper, helperName: null, offset: 0, size: 0, mtimeMs: 0, statAt: -Infinity, done: false, ino: null, born: null, head: null, headLen: null, verify: false,
  fork: helper === null ? false : null, forkSeen: 0, forkNeed: 1, forkAt: null,
})

/** The helper id a helper transcript's name gives: `agent-<id>.jsonl`. */
const helperOf = (file: string): string => path.basename(file, '.jsonl').replace(/^agent-/, '')

/** The handle, with what a replay needs: an awaitable scan, and whether every read is whole. */
export type ShellsHandle = FeatureHandle & {
  /** Run one scan now (after any in flight) and wait for it. */
  scanNow(): Promise<void>
  /** Every session (of this pane, or of every pane) read whole, nothing saved still unread, and the task folders looked in. */
  complete(paneId?: string): boolean
}

/** At most this many finished shells are held for the quest database, which has them a second later. */
const FINISHED_MAX = 2_000

export function startShells(host: MainHost, deps: ShellsDeps): ShellsHandle {
  /** By transcript file. */
  const tracks = new Map<string, Track>()
  const lastOutput = new Map<string, number>()
  /**
   * WHEN IT LAST PRINTED, as the panel's LAST OUTPUT says: an
   * output file's last write only while it holds something. An empty file's
   * time is when it was made, and nothing was printed then.
   */
  const printedAt = new Map<string, number>()
  /** When each settled shell's output was last looked at. */
  const statAt = new Map<string, number>()
  /** The output's mtime when its end mark was last looked for, per shell. */
  const endLookedAt = new Map<string, number>()
  /** Swept out of the log with CLEAR. */
  const cleared = new Set<string>()
  /** Shells whose output was read for the wrapper's `timeout -v` line. */
  const limitLooked = new Set<string>()
  /** Each TIME LIMIT proved this run or saved (core settleTimeLimit), by shell id: outlives a re-read of its session. */
  const limitProofs = new Map<string, { limit: string; endAt: number | null }>()
  /** Seen in the log (see core seenMatters). */
  const seen = new Set<string>()
  /** Each seen shell's last proof of life when it was seen (or first looked at after a restore): a newer one is a revival. */
  const seenAlive = new Map<string, number | null>()
  /**
   * SESSIONS WHOSE READ WAS NOT WHOLE AT THE LAST QUIT, by file:
   * whose pane they were read for, its label, and when that pane was closed
   * (null: still open). Read again on this launch whether or not anything
   * was shown from them: a closed pane's goes on as a closed pane's.
   */
  const pendingReaders = new Map<string, { paneId: string; label: string | null; at: number | null; guessed?: boolean }>()
  /**
   * LET GO OF THIS RUN, by id, as they were at their end: a clean finish, one a
   * day past its end, one the owner cleared from DETACHED. This feature forgets
   * them, so the quest database is told of them from here (questRecords).
   */
  const finished = new Map<string, QuestRecord>()
  const letGo = (s: ShellRecord, file: string | null, at: { paneId: string | null; label: string | null; detachedAt: number | null }, now: number): void => {
    if (!hasIdentity(s)) return
    const j = judge(s, ctxOf(at.paneId !== null ? (host.panes.get(at.paneId)?.startedAt ?? null) : null, now))
    const r = shellQuestRecord(s, j,
      { paneId: at.paneId, file, sessionId: file ? path.basename(file, '.jsonl') : null, ownerLabel: at.label, now },
      { cleared: cleared.has(s.id), seen: seen.has(s.id), detachedAt: at.detachedAt })
    const got = s.notice?.deliveredAt ?? null
    finished.set(s.id, j !== null ? r : { ...r, endedAt: s.notice?.at ?? s.trailer?.at ?? null, ...(got !== null ? { extra: { ...(r.extra ?? {}), receipt: 'delivered', receiptAt: got } } : {}) })
    if (finished.size > FINISHED_MAX) finished.delete(finished.keys().next().value as string)
    const told = finished.get(s.id)!
    tell(told, isCleared(told) ? 'cleared' : 'released')
  }
  const whereOf = (t: Track) => (t.ejected ? { paneId: null, label: t.ejected.label, detachedAt: t.ejected.at } : { paneId: t.paneId, label: labelOf(t.paneId), detachedAt: null })
  /** Sessions left that are known. */
  const leftSeen = new WeakSet<object>()
  /** Sessions whose last read failed. */
  const retry = new Retry()
  /** Saved records not yet put back, by transcript file. */
  const saved = new Map<string, { paneId: string; records: QuestRecord[] }>()
  /** Shells put back from the saved board this run (see held). */
  const restoredIds = new Set<string>()
  /** Shells of panes that were closed: the board's DETACHED window, until CLEAR. */
  const detached = new Map<string, { shell: ShellRecord; label: string | null; at: number; file: string | null }>()
  let writersAt = -Infinity
  let monitorsAt = -Infinity
  /** When this run of harNES began, by the clock as it is now (noteClock). */
  let runSince = deps.appStartedAt
  /** When each unresolved shell's writer was last looked for (a settled one is looked at again every SETTLED_PROBE_MS). */
  const probedAt = new Map<string, number>()
  /** Shells a look found quiet with no writer, not yet confirmed by a second (core/liveness). */
  const shellMisses = new Map<string, Misses>()
  /** Now, as a liveness sample: the feature's wall time, its monotonic clock, and the host's epoch. */
  const clock = (): LivenessSample => {
    const now = deps.now()
    return { wall: now, mono: deps.mono?.() ?? now, epoch: deps.epoch?.() ?? 0 }
  }
  /** A liveness correction: the shell's state as judged before and after, logged only when it moved. */
  const corrected = (s: ShellRecord, t: Track, before: string | null, evidence: 'no-writer' | 'pid-gone' | 'birth-mismatch' | 'probes-failed', samples: number, at: number): void => {
    const pane = host.panes.get(t.paneId)
    const after = judge(s, ctxOf(pane?.startedAt ?? null))?.state ?? null
    if (before && after && before !== after) logCorrection({ at, pane: t.paneId, quest: s.id, attempt: s.toolUseId || s.id, kind: 'shell', from: before, evidence, samples, to: after })
  }
  let scannedAt = 0
  let busy = false
  let demo = false
  let stated: ReturnType<typeof demoShells> | null = null
  let shown = ''

  const teardowns = () => host.teardowns?.() ?? []
  const ctxOf = (paneStartedAt: number | null, now = deps.now()): ShellContext => ({ now, paneStartedAt, appStartedAt: deps.appStartedAt, teardowns: teardowns(), awaits: awaitsLook })
  const labelOf = (paneId: string): string | null => {
    const p = host.panes.get(paneId)
    return p ? paneLabel(p.slot, fallbackTitle(p.cwd), p.label) : null
  }
  const statOf = async (file: string): Promise<FileStat | null> => {
    if (deps.stat) return deps.stat(file)
    const size = await deps.size(file)
    return size === null ? null : { size, mtimeMs: (await deps.mtime(file)) ?? 0 }
  }
  /**
   * ONE JOB, ONE ROW: a shell whose output names work another feature lists
   * (a Codex job), or that another feature claims by the shell's own id, is
   * that feature's while that work runs. Once every job it hosts has ended
   * (the claiming feature says so) and the shell itself is still proven
   * alive, the wrapper runs on by itself and is its own running row again.
   */
  const claimedAway = (s: ShellView): boolean => {
    const ids = [s.id, ...(findShell(s.id)?.jobs ?? [])].filter((id) => host.claimed?.(id))
    if (ids.length === 0) return false
    if (s.state === 'running' && s.alive === true && ids.every((id) => host.claimEnded?.(id) === true)) return false
    return true
  }
  /** The book a session's rows come from: while it is read again after a replacement, what it said before. */
  const shownBook = (t: Track): ShellBook => (!t.complete && t.shadow ? t.shadow : t.book)

  /**
   * A CLOSED PANE'S SESSION, AS DETACHED ROWS: each shell the
   * records leave outstanding (not cleared). While the read is not whole,
   * only the rows shown when the pane closed (saved or found live), held
   * (last checked): what was read so far may yet end further on.
   */
  const ejectedRows = (t: Track, now: number): Array<[ShellView, ShellRecord]> => {
    if (!t.ejected) return []
    const book = shownBook(t)
    const ctx = ctxOf(null, now)
    const out: Array<[ShellView, ShellRecord]> = []
    for (const s of book.shells.values()) {
      if (cleared.has(s.id)) continue
      if (!t.complete && !t.shadow && !t.seeded.has(s.id)) continue
      const j = judge(s, ctx)
      noteEndSeen(s, j, now, printedAt.get(s.id) ?? null)
      // Ended, but nobody was told: it still needs the owner (owedShell).
      // Stopped by the close itself, it owes nothing: said for a moment, as anything just ended is, then gone.
      const justClosed = j?.reason?.kind === 'closed' && now - t.ejected.at < DELIVERED_LINGER_MS
      if (!j || (isResolvedState(j.state) && !justClosed && !owedShell(s, j, seen.has(s.id), now, awaitsLook))) continue
      const v = viewOf(s, ORPHAN_DETACHED, ctx, { seen })
      if (v) out.push([{ ...held(v, s, t), alive: false, serving: false, detached: { label: t.ejected.label, at: t.ejected.at, aliveAt: s.aliveAt ?? null } }, s])
    }
    return out
  }

  const view = (): ShellsView => {
    const now = deps.now()
    const out: ShellsView = {}
    const add = (paneId: string, list: ShellView[]) => {
      // ONE JOB, ONE ROW: a shell whose output names work another feature
      // lists (a Codex job), or that another feature claims by the shell's
      // own id, is that feature's: left out of every row, chip and count here.
      const kept = list.filter((s) => !claimedAway(s))
      if (kept.length) out[paneId] = [...(out[paneId] ?? []), ...kept]
    }
    /** A guessed binding now, or a shell first seen under one whose binding is not proved since: OWNER UNKNOWN. */
    const split = (list: ShellView[], paneId: string, g: boolean | null, rec: (id: string) => ShellRecord | undefined): void => {
      const unknown = list.filter((v) => g === true || (g !== false && rec(v.id)?.ownerGuess === true))
      if (unknown.length) add(ORPHAN_UNKNOWN, unowned(unknown, paneId))
      const owned = unknown.length ? list.filter((v) => !unknown.includes(v)) : list
      if (owned.length) add(paneId, owned)
    }
    for (const t of tracks.values()) {
      const pane = host.panes.get(t.paneId)
      if (!pane || t.ejected) continue
      // A port the pane serves, held by a process writing to a shell's output: that shell is a service.
      const serving = new Set((pane.ports ?? []).map((p) => p.task).filter((x): x is string => typeof x === 'string'))
      const book = shownBook(t)
      const g = guessState(t.paneId, t.file)
      markGuess(g, [t.book, t.shadow], t)
      for (const s of book.shells.values()) noteEndSeen(s, judge(s, ctxOf(pane.startedAt, now)), now, printedAt.get(s.id) ?? null)
      const list = listShells(book, t.paneId, ctxOf(pane.startedAt, now), { lastOutputAt: printedAt, cleared, serving, seen, only: t.complete || t.shadow ? null : t.seeded }).map((v) => held(v, book.shells.get(v.id), t))
      split(list, t.paneId, g, (id) => book.shells.get(id))
    }
    // Saved, its session not opened yet: shown as saved.
    for (const [file, k] of saved) {
      const pane = host.panes.get(k.paneId)
      if (!pane) continue
      const ctx = ctxOf(pane.startedAt, now)
      const recs = new Map(k.records.map(shellFromRecord).filter((s): s is ShellRecord => s !== null).map((s) => [s.id, s]))
      const list = [...recs.values()].flatMap((s) => {
        const v = viewOf(s, k.paneId, ctx, { cleared, seen, lastOutputAt: printedAt })
        return v ? [held(v, s, null)] : []
      })
      split(list, k.paneId, guessState(k.paneId, file), (id) => recs.get(id))
    }
    const orphans: ShellView[] = []
    // A CLOSED PANE'S SHELLS: under its label when it was theirs by proof; a guessed session's,
    // or one first seen under a guess, in OWNER UNKNOWN naming it as the candidate, never as proved.
    const ownerless: ShellView[] = []
    const place = (v: ShellView, s: ShellRecord, guessed: boolean, label: string | null) => {
      if (!guessed && !s.ownerGuess) return orphans.push(v)
      const { detached: _d, ...rest } = v
      return ownerless.push({ ...rest, paneId: ORPHAN_UNKNOWN, ownerUnknown: { label } })
    }
    for (const t of tracks.values()) if (t.ejected) for (const [v, s] of ejectedRows(t, now)) place(v, s, t.ejected.guessed === true, t.ejected.label)
    for (const d of detached.values()) {
      if (cleared.has(d.shell.id)) continue
      const v = viewOf(d.shell, ORPHAN_DETACHED, ctxOf(null, now), { seen })
      if (v) place({ ...v, alive: false, serving: false, detached: { label: d.label, at: d.at, aliveAt: d.shell.aliveAt ?? null } }, d.shell, false, d.label)
    }
    if (ownerless.length) add(ORPHAN_UNKNOWN, ownerless)
    if (orphans.length) add(ORPHAN_DETACHED, orphans)
    for (const list of Object.values(out)) list.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))
    return out
  }

  /**
   * IS THIS TRANSCRIPT ONLY A GUESS FOR THIS PANE? Its current
   * one by the pane's binding (main/panes bindingIsGuess), read every time;
   * an older one by its retired watcher (ownerUnproven). An older one with no
   * watcher left keeps the pane it was read for.
   */
  const guessState = (paneId: string, file: string): boolean | null => {
    const p = host.panes.get(paneId)
    if (p?.demo) return false
    if (p?.watcher?.transcriptPath === file) return bindingIsGuess(p)
    const r = p?.retired?.find((w) => w.transcriptPath === file)
    if (r) return r.ownerUnproven
    // NO WATCHER LEFT FOR IT: the last owner a watcher was given for
    // this session, kept by the board (main/quests). Null: nothing known.
    return sessionReadUnderGuess(path.basename(file, '.jsonl'), p?.configDir ?? null)
  }
  /**
   * FIRST SEEN UNDER A GUESS, KEPT: while its transcript is read
   * under a guessed binding every shell it tells of is marked (and saved so);
   * the mark goes only once that binding is proved.
   */
  const markGuess = (g: boolean | null, books: ReadonlyArray<ShellBook | null>, t: Track): void => {
    if (g === null) return
    for (const b of books) {
      if (!b) continue
      for (const s of b.shells.values()) {
        if (g && !s.ownerGuess) s.ownerGuess = true
        else if (!g && s.ownerGuess) delete s.ownerGuess
        else continue
        t.dirty = true
      }
    }
  }
  /** Rows of a guessed transcript: OWNER UNKNOWN, naming the candidate pane, counted for none. */
  const unowned = (list: ShellView[], paneId: string): ShellView[] => list.map((v) => ({ ...v, paneId: ORPHAN_UNKNOWN, serving: false, ownerUnknown: { label: labelOf(paneId) } }))

  /**
   * HELD AS LAST RECORDED: a shell put back from the saved board
   * that nothing this run has spoken for yet: no look since this harNES
   * started (no proof of life, no look that found it unheld, no failed look),
   * and its session not read whole (or read whole, but its RUNNING resting
   * only on a proof of life from before the restart). It shows the state the
   * record gives, with when it was last checked, and is never proved alive:
   * it keeps no pane at work and a quit names it under "may still be running".
   */
  const held = (v: ShellView, s: ShellRecord | undefined, t: Track | null): ShellView => {
    if (!s) return v
    const marks = [s.aliveAt, s.noWriterAt, s.probeFailedAt ?? null].filter((x): x is number => typeof x === 'number')
    const checkedAt = marks.length ? Math.max(...marks) : null
    // RUNNING, UNCONFIRMED: no proof of life this run that is
    // fresh (judge's `alive`) and made by this harNES (a checkpoint or a
    // saved record carries the last run's). Restored or read, it is held:
    // never RUNNING, never in a live count, "may still be running" at quit.
    if (v.state === 'running' && !(v.alive === true && s.aliveAt !== null && s.aliveAt >= runSince)) return { ...v, alive: false, checkedAt }
    if (!restoredIds.has(s.id)) return v
    if (marks.some((x) => x >= runSince)) return v
    if (t && t.complete && !t.shadow) return v
    return { ...v, alive: false, checkedAt }
  }

  /** Rows of panes, and of OWNER UNKNOWN (a quit stops those as well): never the DETACHED window's. */
  const panesView = (): ShellView[] => Object.entries(view()).filter(([id]) => id !== ORPHAN_DETACHED).flatMap(([, l]) => l)

  /** Put saved records back in a session's book. A shell the book already knows keeps its own account, gaining any newer proof. */
  const seed = (t: Track, records: readonly QuestRecord[]) => {
    for (const r of records) {
      const s = shellFromRecord(r)
      if (!s || t.book.ended.has(s.id)) continue
      const known = t.book.shells.get(s.id)
      if (known) {
        learn(known, s, true)
      } else {
        const early = t.book.unplaced.get(s.id)
        t.book.unplaced.delete(s.id)
        if (early?.notice && !s.notice) s.notice = early.notice
        t.book.shells.set(s.id, s)
      }
      t.seeded.add(s.id)
    }
  }

  const newTrack = (file: string, paneId: string): Track => ({
    paneId, file, book: newBook(), parent: cursor(file), children: new Map(), childrenAt: -Infinity,
    loaded: false, complete: false, seeded: new Set(), recovered: false, recoverAt: -Infinity, listed: !deps.children, liveAt: -Infinity, shadow: null, shadowSaid: true, unclassified: new Map(), launchCont: new Map(), dirty: false, savedAt: -Infinity,
  })

  /** Proved alive by this run of harNES: not only a saved word, which a crash may have ended. */
  /** What the process lists showed of each command whose own process no look has found yet (core/runsCommand seeRun). */
  const young = new Map<string, SeenRun>()
  let youngSeq: number | null = null
  const watchYoung = (): void => {
    const list = deps.lastProcs?.() ?? null
    if (!list || list.seq === youngSeq) return
    youngSeq = list.seq
    const now = new Set<string>()
    for (const t of tracks.values()) {
      if (t.ejected) continue
      for (const s of t.book.shells.values()) {
        if (s.kind !== 'shell' || s.procs.length > 0 || s.notice || s.commandCut || s.startedAt === null || s.startedAt < runSince) continue
        now.add(s.id)
        const run = seeRun(young.get(s.id) ?? null, list.rows, list.wall, { command: s.command, at: s.startedAt })
        if (run) young.set(s.id, run)
      }
    }
    for (const id of [...young.keys()]) if (!now.has(id)) young.delete(id)
  }
  /** The processes the lists showed of a command no look has verified. */
  const seenProcs = (id: string): ProcId[] => (young.get(id)?.procs ?? []).map(({ pid, birth }) => ({ pid, birth })).slice(0, 8)
  /** When a look that worked last found nobody writing to a command's output, by id. */
  const unheldAt = new Map<string, number>()
  /**
   * NO PROCESS EVER KNOWN FOR IT: one that prints is alive by its output, so nobody looked who writes. Gone only if
   * a look since its last sign of life found no writer. Silence alone never says so: a server that has started is silent too.
   */
  const unheld = (s: ShellRecord): boolean => s.kind === 'shell' && (unheldAt.get(s.id) ?? -Infinity) > (s.aliveAt ?? s.startedAt ?? Infinity)
  /** Its process unknown, and it has gone silent: that look is due at once. One that finds a writer makes its process known, so it is the only one; one that fails is followed by the next a minute on. */
  const hushed = (s: ShellRecord, now: number): boolean =>
    s.kind === 'shell' && s.procs.length === 0 && !young.has(s.id) && !unheld(s) && s.aliveAt !== null && now - s.aliveAt >= HUSH_MS && now - (probedAt.get(s.id) ?? -Infinity) >= LIVE_CHECK_MS
  /** Was it gone by the last whole process list on hand, one begun after it was last seen at work? No list: no. Its process never known: by who writes to its output (unheld). */
  const goneAlready = (id: string, known?: ShellRecord): boolean => {
    const s = known ?? findShell(id)
    const list = deps.lastProcs?.() ?? null
    if (!s) return false
    if (s.procs.length > 0) return goneBefore(list, s.procs, s.aliveAt)
    const run = young.get(s.id)
    return run ? goneBefore(list, run.procs, run.at) : unheld(s)
  }

  const seenThisRun = (at: unknown): boolean => typeof at === 'number' && at >= runSince

  /**
   * THE CLOCK WAS SET BACK. Every pause here is measured on it, so
   * without this nothing was read again until it caught up, for hours. Pauses are
   * over, and what harNES noted at a time still to come it noted now.
   */
  let lastNow = -Infinity
  const noteClock = (now: number): void => {
    if (now < lastNow - 1_000) {
      log.info('shells-clock-back', { ms: lastNow - now })
      runSince = Math.min(runSince, now)
      scannedAt = writersAt = monitorsAt = -Infinity
      statAt.clear()
      probedAt.clear()
      const was = (at: number): number => Math.min(at, now)
      for (const t of tracks.values()) {
        t.childrenAt = t.recoverAt = t.liveAt = t.savedAt = -Infinity
        if (t.wholeAt !== undefined) t.wholeAt = was(t.wholeAt)
        if (t.leftAt !== undefined) t.leftAt = was(t.leftAt)
        if (t.ejected) t.ejected.at = was(t.ejected.at)
        for (const c of [t.parent, ...t.children.values()]) c.statAt = -Infinity
        for (const s of t.book.shells.values()) {
          if (s.aliveAt !== null) s.aliveAt = was(s.aliveAt)
          if (s.noWriterAt !== null) s.noWriterAt = was(s.noWriterAt)
        }
      }
    }
    lastNow = now
  }

  /** Read whole by a pass begun at or after `at`, its helper folder listed since: nothing written before then is unread. */
  const wholeSince = (t: Track, at: number): boolean => t.complete && (t.wholeAt ?? -Infinity) >= at && (!deps.children || t.childrenAt >= at)
  /** The same for a pane that closed, which can happen in the middle of a scan: only a pass begun after that moment. */
  const wholeAfter = (t: Track, at: number): boolean => wholeSince(t, at) && t.wholeAt! > at && (!deps.children || t.childrenAt > at)

  /** Something in it still owes an answer or is still listed. */
  const outstanding = (t: Track): boolean => {
    const pane = host.panes.get(t.paneId)
    const ctx = ctxOf(pane?.startedAt ?? null)
    for (const s of t.book.shells.values()) if (viewOf(s, t.paneId, ctx, { cleared })) return true
    return false
  }

  /**
   * ONE OF ITS FILES IS NOT THE FILE THAT WAS READ (replaced, or cut short):
   * read the whole session again from its start. What was known is carried
   * over once the new read is whole (carryOver). Until then its rows are the
   * ones it showed before.
   */
  const rebuild = (t: Track, why: string, file: string) => {
    log.info('shells-reread', { pane: t.paneId, why, child: file !== t.file })
    if (t.complete && !t.shadow) {
      t.shadow = t.book
      t.shadowSaid = true
    }
    if (why === 'fork') t.shadowSaid = false
    const old = t.book
    // Read again from the new bytes: each exit 124's output is looked at again too.
    for (const id of old.shells.keys()) limitLooked.delete(id)
    t.book = newBook()
    for (const [id, at] of old.ended) t.book.ended.set(id, at)
    // Put back from saved records, not from the file: kept as seeds.
    for (const id of t.seeded) {
      const s = old.shells.get(id)
      if (s) t.book.shells.set(id, s)
    }
    for (const c of [t.parent, ...t.children.values()]) {
      // A FORK READ AGAIN passes its launch rows again; a file replaced may have fewer, so it starts from one.
      Object.assign(c, { offset: 0, done: false, ino: null, born: null, head: null, headLen: null, verify: false, forkSeen: 0, forkAt: null })
      if (why !== 'fork') c.forkNeed = 1
    }
    t.complete = false
    t.recovered = false
    t.unclassified.clear()
    t.launchCont.clear()
    t.dirty = true
  }

  /**
   * What the book it showed knew, carried into the new one: what harNES itself
   * saw, and what the transcript had said of it. A file replaced by a shorter
   * one says less, not otherwise, so a command only the old one told of stays
   * too. Not after a fork was found (`shadowSaid` false): that read had
   * credited its parent's rows to it.
   */
  const carryOver = (t: Track) => {
    const old = t.shadow
    t.shadow = null
    if (!old) return
    for (const o of old.shells.values()) {
      const s = t.book.shells.get(o.id)
      if (s) learn(s, o, t.shadowSaid)
      else if (t.shadowSaid && hasIdentity(o) && !t.book.ended.has(o.id)) t.book.shells.set(o.id, o)
    }
  }

  /**
   * A HELPER'S META, read once: its name, and whether it is a fork
   * (`isFork`, or `agentType: fork`). A helper whose meta does not say so is
   * still watched for a fork's launch row (fork stays null).
   */
  const readMeta = async (c: Cursor): Promise<void> => {
    if (!c.helper || c.helperName !== null) return
    try {
      const meta = JSON.parse(await deps.head(c.file.replace(/\.jsonl$/, '.meta.json'), 4096)) as Record<string, unknown> | null
      c.helperName = String(meta?.['description'] ?? '') || ''
      if (meta?.['isFork'] === true || meta?.['agentType'] === 'fork') c.fork = true
    } catch {
      c.helperName = ''
    }
  }

  /**
   * A LINE OF A FORK'S OWN, FOR A LOOK THAT READS PART OF A FILE
   * (the ends read for a live output's launch, a launch looked for by time):
   * copied rows keep the parent's times, all before the fork's launch row, so
   * only a line timed at or after it counts (before the read has met that row,
   * the file's birth, which comes after it). With neither known, none counts.
   */
  const ownLine = (c: Cursor, line: string, bornMs: number | null | undefined): boolean => {
    if (c.fork === false || c.fork === null) return true
    const from = c.forkAt ?? (bornMs != null && Number.isFinite(bornMs) && bornMs > 0 ? bornMs : null)
    if (from === null) return false
    const at = lineTime(line)
    return at !== null && at >= from
  }

  /** Is this still the file the cursor was reading? Its size, inode, birth and head say. */
  const sameFile = async (c: Cursor, st: FileStat): Promise<boolean> => {
    if (st.size < c.offset) return false
    if (c.ino !== null && st.ino != null && c.ino !== st.ino) return false
    if (c.born !== null && st.birthtimeMs != null && Math.abs(c.born - st.birthtimeMs) > 1) return false
    // The head is read again only when there is reason: put back from a checkpoint, or written to with no growth.
    if (c.head !== null && c.headLen !== null && (c.verify || (st.size === c.offset && st.mtimeMs !== c.mtimeMs))) {
      if (st.size < c.headLen || sig(await deps.head(c.file, c.headLen)) !== c.head) return false
    }
    return true
  }

  /** Note what tells this file apart, once read past its head (or to its end, if shorter). */
  const markFile = async (c: Cursor, st: FileStat) => {
    if (st.ino != null) c.ino = st.ino
    if (st.birthtimeMs != null) c.born = st.birthtimeMs
    if (c.offset > 0 && (c.headLen === null || (c.headLen < HEAD_SIG_BYTES && c.offset > c.headLen))) {
      c.headLen = Math.min(HEAD_SIG_BYTES, c.offset)
      c.head = sig(await deps.head(c.file, c.headLen))
    }
  }

  /** Read what one session gained, its helpers first (their launches come before the parent's notices). Returns the bytes read. */
  /** Bytes taken so far from sessions not read whole yet: how far the reader is for a file that waits for its turn. */
  let backlogRead = 0
  /** Commands kept from before with no word yet that their agent was told, in a session not read whole. */
  const undecidedIn = (t: Track): ShellRecord[] =>
    t.complete ? [] : [...t.seeded].map((id) => t.book.shells.get(id)).filter((s): s is ShellRecord => !!s && s.notice?.deliveredAt == null && s.leadStop === undefined)
  /** `firstOnly`: just what decides something (undecidedIn), and the session's own chat. */
  const readTrack = async (t: Track, budget: number, now: number, firstOnly = false): Promise<number> => {
    if (!t.loaded) {
      t.loaded = true
      let c = await deps.loadFacts?.(t.file).catch(() => null)
      // A CHECKPOINT FROM BEFORE FORK CURSORS (format 2): a fork read
      // into by it took in its parent's copied rows, a shell of the parent's among them, and
      // nothing tells
      // which shells came from them. Such a session is read again from its start.
      if (c && c.facts.v !== 3) {
        for (const [file, k] of Object.entries(c.facts.children ?? {})) {
          const probe = cursor(file, (k as { helper?: string | null }).helper ?? helperOf(file))
          if (typeof (k as { through?: unknown }).through === 'number' && (k as { through: number }).through > 0 && (await readMeta(probe), probe.fork === true)) {
            log.info('shells-reread', { pane: t.paneId, why: 'fork-checkpoint', child: true })
            c = null
            break
          }
        }
      }
      if (c) {
        const { book, children } = bookFromFacts(c.facts)
        t.book = book
        t.parent.offset = c.through
        for (const [file, k] of Object.entries(children)) {
          const cur = cursor(file, k.helper ?? helperOf(file))
          // Each helper transcript is checked as its own file: the checkpoint's identity is the parent's alone.
          Object.assign(cur, { offset: k.through, ino: k.ino ?? null, born: k.born ?? null, head: k.head ?? null, headLen: k.headLen ?? null, verify: true })
          if (k.fork) Object.assign(cur, { fork: true, forkSeen: k.fork.seen, forkNeed: k.fork.need, forkAt: k.fork.at })
          t.children.set(file, cur)
        }
      }
      const k = saved.get(t.file)
      if (k) {
        seed(t, k.records)
        saved.delete(t.file)
        // Rows put back from the saved board as DETACHED: now the session's own reader's.
        for (const r of k.records) detached.delete(r.nativeId)
      }
    }
    if (deps.children && now - t.childrenAt >= CHILD_LIST_MS) {
      const list = await deps.children(t.file).catch(() => null)
      // A FAILED LISTING is not an empty folder: nothing is concluded, and it is tried again next tick.
      t.unlisted = list === null
      if (list !== null) {
        t.childrenAt = now
        t.listed = true
        for (const file of list) {
          if (t.children.has(file)) continue
          t.children.set(file, cursor(file, helperOf(file)))
        }
      }
    }
    let used = 0
    let all = true
    // WHAT DECIDES FIRST (2026-12-23): the helpers whose commands wait for a word that somebody was told, then the
    // session's own chat, then the rest. A chat of 1 GB with 300 helper files of 5 GB was read helpers first: nothing of
    // it could be saved until its own chat had begun (saveFacts below), so each start began again at zero.
    const deciding = new Set(undecidedIn(t).map((s) => s.helper))
    const [first, rest] = [[], []] as [Cursor[], Cursor[]]
    for (const c of t.children.values()) (deciding.has(c.helper) ? first : rest).push(c)
    let failure: unknown = null
    if (firstOnly && rest.length) all = false
    for (const c of t.complete ? [...t.children.values(), t.parent] : [...first, t.parent, ...(firstOnly ? [] : rest)]) try {
      // A helper long quiet is looked at less often; its folder listing still finds new ones.
      if (!t.ejected && t.leftAt === undefined && c !== t.parent && c.done && c.offset >= c.size && now - c.mtimeMs > CHILD_IDLE_MS && now - c.statAt < IDLE_STAT_MS) continue
      const st = await statOf(c.file)
      c.statAt = now
      if (!st) {
        // Not there: nothing to read (a session not written yet, or a file since removed).
        c.done = true
        continue
      }
      if (c.offset > 0 && !(await sameFile(c, st))) {
        rebuild(t, st.size < c.offset ? 'shorter' : 'replaced', c.file)
        // Read again from the next tick, within the shared page.
        return used
      }
      c.verify = false
      c.mtimeMs = st.mtimeMs
      c.size = st.size
      if (c.offset >= st.size) {
        c.done = true
        await markFile(c, st)
        continue
      }
      await readMeta(c)
      const limit = t.complete ? Infinity : budget - used
      if (limit <= 0) {
        all = false
        continue
      }
      const start = c.offset
      let again = false
      let before = start > 0
      c.offset = await deps.linesFrom(c.file, start, (line) => {
        if (again) return
        const earlier = before
        before = true
        // A FORK'S COPIED ROWS: read past, counted for nothing, until its launch row.
        if (c.fork !== false) {
          const launch = forkLaunchAt(line)
          if (launch !== undefined) {
            c.forkSeen += 1
            // Met in a helper whose meta did not say fork, after rows already taken in: read again knowing it.
            if (c.fork === null && earlier) again = true
            c.fork = true
            if (c.forkSeen === c.forkNeed) c.forkAt = launch
            else if (c.forkSeen > c.forkNeed) {
              // A LATER LAUNCH ROW: its own rows start there, so what was taken in from it is the parent's.
              c.forkNeed = c.forkSeen
              again = true
            }
            if (again || c.forkSeen < c.forkNeed) return
          } else if (c.fork === true && c.forkSeen < c.forkNeed) return
        }
        if (absorb(t.book, line, { helper: c.helper, helperName: c.helperName || null, now })) t.dirty = true
      }, Number.isFinite(limit) ? limit : undefined)
      if (again) {
        rebuild(t, 'fork', c.file)
        return used
      }
      const read = c.offset - start
      used += read
      if (c.offset > start) t.dirty = true
      await markFile(c, st)
      // At the end, or the rest is a line still being written.
      if (c.offset >= st.size || read < limit) c.done = true
      else all = false
      c.failed = false
    } catch (err) {
      // One file that cannot be read holds back nothing but itself; the session is asked again after a pause (scan).
      c.failed = true
      all = false
      failure ??= err
    }
    if (!t.complete) backlogRead += used
    if (failure) throw failure
    if (all && !t.complete && t.listed && [...t.children.values(), t.parent].every((c) => c.done)) {
      t.complete = true
      carryOver(t)
      log.info('shells-read', { pane: t.paneId, shells: t.book.shells.size })
    }
    if (all && t.complete && [...t.children.values(), t.parent].every((c) => c.done)) t.wholeAt = now
    return used
  }

  /** Its lead stopped the helper that ran it, and it with it (core settleLeadStop). */
  const passOnStop = (t: Track, s: ShellRecord, ctx: ShellContext): void => {
    if (!s.helper || s.leadStop !== undefined) return
    const pane = host.panes.get(t.paneId)
    const j = judge(s, ctx)
    if (settleLeadStop(s, j, helperStoppedAt(path.basename(t.file, '.jsonl'), s.helper, pane ? (pane.configDir ?? null) : undefined, j?.endedAt ?? s.aliveAt))) t.dirty = true
  }

  const scan = async (): Promise<void> => {
    const now = deps.now()
    noteClock(now)
    // THE SESSIONS TO FOLLOW: each pane's current transcript; a saved one of a pane on the board;
    // an older one of a pane still holding something listed or unresolved.
    const want = new Map<string, string>()
    for (const pane of host.panes.values()) {
      const file = pane.demo ? null : (pane.watcher?.transcriptPath ?? null)
      if (file) want.set(file, pane.id)
    }
    for (const [file, k] of saved) if (host.panes.has(k.paneId) && !want.has(file)) want.set(file, k.paneId)
    for (const [file, r] of pendingReaders) if (host.panes.has(r.paneId) && !want.has(file)) want.set(file, r.paneId)
    // A session a pane moved on from before any scan had opened it (main/panes leftSession): opened now, read to its end.
    for (const pane of host.panes.values()) {
      for (const l of pane.demo ? [] : (pane.left ?? [])) {
        if (leftSeen.has(l)) continue
        leftSeen.add(l)
        if (want.has(l.transcript) || tracks.has(l.transcript)) continue
        tracks.set(l.transcript, { ...newTrack(l.transcript, pane.id), leftAt: now })
      }
    }
    for (const [file, t] of tracks) {
      // A pane watches it again: its own once more.
      if (want.has(file)) {
        t.ejected = null
        delete t.leftAt
        continue
      }
      // A CLOSED PANE'S SESSION: kept, read on and looked at, while its read is not whole or it lists anything.
      if (t.ejected) {
        // Its owner guessed: every shell it tells of is marked so (OWNER UNKNOWN, saved so).
        if (t.ejected.guessed) markGuess(true, [t.book, t.shadow], t)
        // LET GO ONLY AFTER A WHOLE PASS BEGUN AT OR AFTER THE CLOSE: its helper folder listed since,
        // and every file read to its end as it was then, with nothing outstanding.
        if (!wholeAfter(t, t.ejected.at) || ejectedRows(t, now).length > 0) continue
        // WHAT ENDED AS ITS PANE CLOSED, and its agent knows: nothing to draw, and still an ending. Told as every other
        // one let go (letGo), or the quest database kept it "working".
        for (const s of shownBook(t).shells.values()) letGo(s, t.file, whereOf(t), now)
        tracks.delete(file)
        continue
      }
      // THE SAME LAST READ FOR A SESSION ITS PANE MOVED ON FROM (/clear): a command started just before is in no read yet.
      t.leftAt ??= now
      if (host.panes.has(t.paneId) && (outstanding(t) || !wholeSince(t, t.leftAt))) want.set(file, t.paneId)
      else {
        for (const s of shownBook(t).shells.values()) letGo(s, t.file, whereOf(t), now)
        tracks.delete(file)
      }
    }
    for (const [file, paneId] of want) {
      const t = tracks.get(file)
      if (t) t.paneId = paneId
      else tracks.set(file, newTrack(file, paneId))
    }
    // READ, BOUNDED: sessions already read take what they gained; the rest share one page.
    let budget = deps.pageBytes ?? PAGE_BYTES
    // The smallest left to read first: most panes are whole after a tick or two.
    const left = (t: Track) => (t.complete ? -1 : Math.max(0, t.parent.size - t.parent.offset))
    const read = async (t: Track, firstOnly = false): Promise<void> => {
      // One session that cannot be read is that session's: the others are read, and it is asked again, after a pause that grows.
      if (!retry.due(t.file, now)) return
      let failed = false
      budget -= await readTrack(t, Math.max(0, budget), now, firstOnly).catch((err) => {
        failed = true
        log.once('warn', `shells-read:${t.file}`, 'shells-read-failed', { pane: t.paneId, err: String(err) })
        return 0
      })
      if (failed) retry.fail(t.file, now)
      else retry.ok(t.file)
    }
    const order = [...tracks.values()].sort((a, b) => left(a) - left(b))
    // Of every session what decides something, before the rest of any: quests stand undecided until then. One not opened yet may hold some.
    for (const t of order) if (!t.loaded ? saved.has(t.file) : undecidedIn(t).length > 0) await read(t, true)
    for (const t of order) await read(t)
    // PANES THAT DID NOT COME BACK: once the board has settled, their saved
    // sessions are read as a closed pane's (DETACHED is what the
    // whole read proves outstanding, not what was saved). Its saved records
    // are put back when the read starts (readTrack), shown held until then.
    if (host.settled?.() ?? true) {
      // A session whose read was not whole at the last quit, its pane gone: read on as a closed pane's.
      for (const [file, r] of pendingReaders) {
        if (host.panes.has(r.paneId) || tracks.has(file) || saved.has(file)) continue
        tracks.set(file, { ...newTrack(file, r.paneId), ejected: { label: r.label, at: r.at ?? now, ...(r.guessed ? { guessed: true } : {}) } })
      }
      for (const [file, k] of saved) {
        if (host.panes.has(k.paneId) || tracks.has(file)) continue
        const at = k.records.map((r) => r.detachedAt).filter((x): x is number => typeof x === 'number')
        const p = pendingReaders.get(file)
        tracks.set(file, { ...newTrack(file, k.paneId), ejected: { label: p?.label ?? k.records.find((r) => r.ownerLabel)?.ownerLabel ?? null, at: at.length ? Math.min(...at) : (p?.at ?? now), ...(p?.guessed ? { guessed: true } : {}) } })
      }
      for (const file of [...pendingReaders.keys()]) if (tracks.has(file)) pendingReaders.delete(file)
    }
    for (const t of tracks.values()) {
      const pane = host.panes.get(t.paneId)
      const ctx = ctxOf(pane?.startedAt ?? null, now)
      if (!t.complete) {
        // Those kept from before need not wait for the rest of the session: its lead's word is in the pane's own reader.
        for (const id of t.seeded) { const s = t.book.shells.get(id); if (s) passOnStop(t, s, ctx) }
        continue
      }
      // Its output file, when the launch did not say: Claude Code's own place for it.
      const dir = deps.tasksDir?.(t.file) ?? null
      for (const s of t.book.shells.values()) s.session ??= path.basename(t.file, '.jsonl')
      for (const s of t.book.shells.values()) if (!s.outputFile && dir) s.outputFile = path.join(dir, `${s.id}.output`)
      // Finished cleanly is forgotten; so is an ended one a day past its proven end.
      for (const s of [...t.book.shells.values()]) {
        if (settleOldKill(t.book, s)) t.dirty = true
        passOnStop(t, s, ctx)
        // First met after the owner closed its pane, started before: at work then, as far as anything says.
        if (t.ejected?.known && !t.ejected.known.has(s.id)) {
          t.ejected.known.add(s.id)
          if (s.closedAt === undefined && s.startedAt !== null && s.startedAt <= t.ejected.at && (seenThisRun(s.startedAt) || seenThisRun(s.aliveAt))) s.closedAt = t.ejected.at
        }
        const j = judge(s, ctx)
        const from = j ? listedFrom(j) : null
        if (j === null) {
          // ITS LAUNCHER NOT TOLD YET: known a while longer, so its delivery is read when it comes. Drawn nowhere meanwhile.
          const at = s.notice?.at ?? s.trailer?.at ?? null
          const waits = s.notice?.deliveredAt == null && at !== null && now - at <= RECENT_MS
          if (!waits || !finished.has(s.id)) letGo(s, t.file, whereOf(t), now)
          if (waits) continue
          forget(t.book, s.id, s.notice?.at ?? s.trailer?.at ?? null)
        }
        else if (from !== null && now - from > RECENT_MS && (cleared.has(s.id) || !unlooked(s, j, seen.has(s.id), ctx))) {
          letGo(s, t.file, whereOf(t), now)
          forget(t.book, s.id, from)
        }
        else continue
        t.dirty = true
      }
      // PUT BACK FROM AN OUTPUT FILE ALONE (an older build, or a checkpoint of
      // one), with no launch or producer identity in the whole read: a writer is
      // not a background task. Let go, with no
      // tombstone: a launch read later (a helper listed late) still names it.
      for (const s of [...t.book.shells.values()]) {
        if (hasIdentity(s)) continue
        t.book.shells.delete(s.id)
        t.seeded.delete(s.id)
        log.info('shells-unnamed-dropped', { id: s.id, pane: t.paneId })
        t.dirty = true
      }
      // Until a look in the task folder has worked: a failed look (lsof) is tried again.
      if (!t.recovered && now - t.recoverAt >= RECOVER_RETRY_MS) {
        t.recoverAt = now
        t.recovered = await recoverFromOutputs(t, now)
      }
    }
    // STILL BEING READ: a shell some process holds open to write, its launch known, is shown at once (discoverLive).
    for (const t of tracks.values()) if (!t.complete && t.loaded && now - t.liveAt >= RECOVER_RETRY_MS) await discoverLive(t, now)
    for (const t of tracks.values()) for (const id of [...t.unclassified.keys()]) if (t.book.shells.has(id) || t.book.ended.has(id)) t.unclassified.delete(id)
    for (const t of tracks.values()) for (const k of [...t.launchCont.keys()]) { const id = k.slice(0, k.indexOf('\n')); if (t.book.shells.has(id) || t.book.ended.has(id)) t.launchCont.delete(k) }
    // THE WRAPPER'S OWN WORD that its limit fired (limit.ts), read once for an exit 124 under an outer `timeout`.
    // AND, for a notice's 124, WHEN THE OUTPUT FILE WAS LAST WRITTEN (its end mark): the end the limit is tested
    // against while the file is there (core exited); null once it is gone.
    for (const t of tracks.values()) {
      for (const s of t.book.shells.values()) {
        // PROVED ONCE, KEPT: a re-read's fresh record takes the proof made before.
        const proved = limitProofs.get(s.id)
        if (proved && !s.timeLimit && s.kind === 'shell') {
          s.timeLimit = proved
          t.dirty = true
        }
        if (!s.outputFile || limitLooked.has(s.id) || s.kind !== 'shell') continue
        const code = s.notice?.status === 'failed' ? s.notice.exitCode : s.trailer?.status === 'failed' ? s.trailer.exitCode : null
        if (code !== 124 || !outerTimeLimitOf(s.command)) continue
        const st = await statOf(s.outputFile)
        const tail = st ? await deps.tail(s.outputFile, LIMIT_TAIL_BYTES) : ''
        const after = st ? await statOf(s.outputFile) : null
        if (!s.limitFired && firedLast(tail, outerTimeLimitOf(s.command))) {
          s.limitFired = true
          t.dirty = true
        }
        if (s.notice?.status === 'failed' && s.outputEndAt === undefined) {
          if (!st) s.outputEndAt = null
          // Its end mark written, and not written since the stat: that write is the end.
          else if (hasEndMark(tail) && after && after.mtimeMs === st.mtimeMs) s.outputEndAt = st.mtimeMs
          // No end mark a minute past the notice: none is coming; the notice's time stands.
          else if (s.notice.at !== null && now - s.notice.at > LIMIT_LATE_MS) s.outputEndAt = null
          // Still being finished: looked at again next scan.
          else continue
          t.dirty = true
        }
        limitLooked.add(s.id)
      }
      // THE PROOF, SAVED WITH THE RECORD the first time the evidence makes it (core settleTimeLimit).
      for (const s of t.book.shells.values()) {
        if (settleTimeLimit(s)) t.dirty = true
        if (s.timeLimit) limitProofs.set(s.id, s.timeLimit)
      }
    }
    for (const id of [...limitProofs.keys()]) if (!findShell(id)) limitProofs.delete(id)
    for (const id of [...limitLooked]) if (!findShell(id)) limitLooked.delete(id)
    // What each listed shell's output says it is, read from its head once.
    for (const t of tracks.values()) {
      for (const s of t.book.shells.values()) {
        if (s.jobs || !s.outputFile) continue
        const head = await deps.head(s.outputFile, CLAIM_HEAD_BYTES)
        const ids = claimIdsIn(head)
        const ended = s.notice !== null
        const old = s.startedAt !== null && now - s.startedAt > CLAIM_LOOK_MS
        if (ids.length > 0 || ended || old || Buffer.byteLength(head) >= CLAIM_LOOK_BYTES) {
          s.jobs = ids
          t.dirty = true
        }
      }
    }
    await lookAtOutputs(now)
    table = null
    tableAt = null
    watchYoung()
    await checkGone(now)
    await checkWriters(now)
    await checkMonitors(now)
    await checkWorkflowDirs(now)
    // SEEN WAS FOR A LOSS: proved alive since it was seen, a later loss is news again, not the one seen.
    for (const t of tracks.values()) {
      for (const s of t.book.shells.values()) {
        if (!seen.has(s.id)) continue
        if (!seenAlive.has(s.id)) seenAlive.set(s.id, s.aliveAt)
        const was = seenAlive.get(s.id) ?? null
        if (s.aliveAt === null || (was !== null && s.aliveAt <= was)) continue
        const j = judge(s, ctxOf(host.panes.get(t.paneId)?.startedAt ?? null, now))
        if (j?.state !== 'running' || !j.alive) continue
        seen.delete(s.id)
        seenAlive.delete(s.id)
        t.dirty = true
      }
    }
    for (const id of [...endLookedAt.keys()]) if (!findShell(id)) endLookedAt.delete(id)
    for (const id of [...seenAlive.keys()]) if (!seen.has(id) || !findShell(id)) seenAlive.delete(id)
    for (const id of [...statAt.keys()]) if (!findShell(id)) statAt.delete(id)
    tellRecords()
    for (const t of tracks.values()) {
      if (!t.dirty || !deps.saveFacts || now - t.savedAt < SAVE_MS || t.parent.offset <= 0) continue
      // NO READ-TIME PRINT OF THE PARENT AT ITS OFFSET, NO SAVE: kept dirty for a later read's.
      const readId = deps.readIdOf ? deps.readIdOf(t.file) : null
      if (deps.readIdOf && (!readId || typeof readId.print !== 'string' || readId.printAt !== t.parent.offset)) continue
      // OF A COMMAND THAT ENDED THIS KEEPS ONLY THE ID, so that it is not told twice: never saved before the quest database has
      // it, or a crash in between lost it for good. Kept dirty, and tried again at the next scan.
      if (host.questsKept && !demo && !host.questsKept()) continue
      t.dirty = false
      t.savedAt = now
      const children: ShellFacts['children'] = {}
      for (const c of t.children.values()) children[c.file] = { through: c.offset, helper: c.helper, ino: c.ino, born: c.born, head: c.head, headLen: c.headLen, ...(c.fork ? { fork: { seen: c.forkSeen, need: c.forkNeed, at: c.forkAt } } : {}) }
      await deps.saveFacts(t.file, t.parent.offset, bookFacts(t.book, children), readId).catch((err) => log.once('warn', 'shells-checkpoint', 'shells-checkpoint-failed', { err: String(err) }))
    }
    const next = JSON.stringify(view())
    if (next !== shown) {
      shown = next
      host.push()
    }
  }

  /** The shells of read sessions with no proven end: the ones whose output and writers are watched. */
  const unresolved = (now: number): Array<{ s: ShellRecord; t: Track; running: boolean }> => {
    const out: Array<{ s: ShellRecord; t: Track; running: boolean }> = []
    for (const t of tracks.values()) {
      const pane = host.panes.get(t.paneId)
      const ctx = ctxOf(pane?.startedAt ?? null, now)
      for (const s of t.book.shells.values()) {
        // STILL BEING READ: only what it shows (saved, or found live) is looked at, so it is proven or doubted, not shown on trust.
        if (!t.complete && (t.shadow || !t.seeded.has(s.id))) continue
        if (s.notice) continue
        const j = judge(s, ctx)
        if (j && !isResolvedState(j.state)) out.push({ s, t, running: j.state === 'running' })
        // An end mark still waiting on its writer check counts too.
        else if (j && s.trailer && !(s.noWriterAt !== null && s.noWriterAt >= (s.trailer.at ?? 0))) out.push({ s, t, running: false })
      }
    }
    return out
  }

  /**
   * ITS OUTPUT, LOOKED AT: a write while watched is a proof of life; a write
   * a moment ago, first seen, too. The end mark is read once each time the
   * file changes, and kept beside the transcript's account (core judge).
   */
  const lookAtOutputs = async (now: number): Promise<void> => {
    for (const { s, t, running } of unresolved(now)) {
      // A workflow's own folder is looked at instead (checkWorkflowDirs); its output file carries no end mark.
      if (!s.outputFile || s.kind === 'workflow') continue
      if (!running && now - (statAt.get(s.id) ?? -Infinity) < SETTLED_STAT_MS && !s.trailer) continue
      statAt.set(s.id, now)
      const st = deps.stat ? await deps.stat(s.outputFile).catch(() => null) : null
      const at = st ? st.mtimeMs : await deps.mtime(s.outputFile)
      if (at === null) continue
      if (!st || st.size > 0) printedAt.set(s.id, at)
      else printedAt.delete(s.id)
      const prev = lastOutput.get(s.id)
      if ((prev !== undefined && at > prev) || (prev === undefined && now - at <= QUIET_MS)) {
        // Output grew: any miss counted so far is void.
        shellMisses.delete(s.id)
        if (s.aliveAt === null || at > s.aliveAt) {
          s.aliveAt = at
          s.watched = true
          t.dirty = true
        }
      }
      lastOutput.set(s.id, at)
      if (endLookedAt.get(s.id) !== at) {
        endLookedAt.set(s.id, at)
        if (absorbOutputEnd(s, await deps.tail(s.outputFile, END_TAIL_BYTES), at)) t.dirty = true
      }
    }
  }

  /** Consecutive failed looks for a shell's writer, and when the first was (core/liveness sample). */
  const probeFails = new Map<string, { count: number; first: LivenessSample }>()
  /**
   * A LOOK THAT FAILED proves nothing either way, however many there are:
   * on a Mac so loaded that listing open files takes longer than
   * a look may, every one fails, and a command that runs on was called LOST
   * CONTACT for it. It stays as it was, UNCONFIRMED once its last proof of life
   * is old, and is looked at again. After PROBE_FAILS_MAX in a row, spanning
   * PROBE_FAIL_SPAN_MS, that is noted (`probeFailedAt`: when it was last tried).
   */
  const failedProbe = (s: ShellRecord, t: Track, now: number, c: LivenessSample): void => {
    const prev = probeFails.get(s.id)
    const f = prev && prev.first.epoch === c.epoch ? { count: prev.count + 1, first: prev.first } : { count: 1, first: c }
    probeFails.set(s.id, f)
    const quiet = now - (lastOutput.get(s.id) ?? s.aliveAt ?? s.startedAt ?? 0) >= QUIET_MS
    if (f.count < PROBE_FAILS_MAX || c.mono - f.first.mono < PROBE_FAIL_SPAN_MS || !(quiet || s.trailer)) return
    probeFails.delete(s.id)
    // Already in doubt since its last proof of life: nothing new.
    if (s.probeFailedAt != null && !(s.aliveAt !== null && s.aliveAt > s.probeFailedAt)) return
    const before = judge(s, ctxOf(host.panes.get(t.paneId)?.startedAt ?? null, now))?.state ?? null
    log.info('shells-probes-failed', { id: s.id, pane: t.paneId, n: f.count })
    s.probeFailedAt = now
    t.dirty = true
    corrected(s, t, before, 'probes-failed', f.count, c.wall)
  }

  /** Commands of a closed pane whose processes a list did not hold: the list's time, and how many lists agree. */
  const goneLooks = new Map<string, { wall: number; n: number }>()
  /** Those whose known processes are all gone, by as many lists as it takes: one look at who writes to them is left (checkWriters). */
  const allGone = new Map<string, number>()
  /** When the agent that ran it was gone: its pane closed, or kept on the board with its agent dead (Pane.diedAt). Null: neither. */
  const wentAt = (t: Track): number | null => t.ejected?.at ?? host.panes.get(t.paneId)?.diedAt ?? t.died ?? null
  /** At work when that happened, and nothing has shown it at work since a close had time to stop it. */
  const withPane = (s: ShellRecord, t: Track): boolean => {
    const at = wentAt(t)
    // Not one the agent opened again has started since.
    return at !== null && (s.startedAt ?? 0) <= at && (s.aliveAt ?? s.startedAt ?? 0) <= at + CLOSE_GRACE_MS
  }
  /**
   * ITS PANE IS GONE, OR ITS AGENT: DID IT GO TOO? A command that was at work and says nothing
   * more read RUNNING for three minutes (silence, then two looks at who writes),
   * dead since the first second. The processes a look had verified as it, by pid
   * and birth, are asked for in a whole process list begun after the pane went.
   * One still there lives on. All of them gone (by one list when the owner closed
   * the pane, which explains it; by two that agree when nobody did), somebody
   * harNES does not know may still write to it: a server that started itself
   * again, or let go of the shell that ran it. So a look at who writes has the
   * last word (checkWriters), and without its answer nothing is ended. No list,
   * or no process known: nothing is said here.
   */
  const checkGone = async (now: number): Promise<void> => {
    for (const t of tracks.values()) t.died = host.panes.get(t.paneId)?.diedAt ?? t.died
    if (!deps.procs) return
    const list = unresolved(now).filter(({ s, t, running }) => {
      if (!running || !withPane(s, t)) return false
      if (s.procs.length === 0) s.procs = seenProcs(s.id)
      return s.procs.length > 0
    })
    for (const m of [goneLooks, allGone]) for (const id of [...m.keys()]) if (!unresolved(now).some(({ s, t, running }) => s.id === id && running && withPane(s, t))) m.delete(id)
    if (list.length === 0) return
    const before = clock()
    // A list of its own for each of these few looks: the shared one may be from before the pane went, or the one just read.
    const rows = await deps.procs(Math.min(SCAN_MS - 500, Math.max(0, now - Math.max(...list.map(({ t }) => wentAt(t)!))))).catch(() => null)
    if (!rows || clock().epoch !== before.epoch) return
    const wall = deps.lastProcs?.()?.wall ?? before.wall
    for (const { s, t } of list) {
      const at = wentAt(t)!
      if (wall <= at) continue
      if (!s.procs.every((p) => procGone(rows, p))) {
        goneLooks.delete(s.id)
        allGone.delete(s.id)
        // Past the time a close takes: it lives on.
        if (now > at + CLOSE_GRACE_MS) {
          s.aliveAt = now
          s.watched = true
          t.dirty = true
        }
        continue
      }
      const was = goneLooks.get(s.id)
      const n = was ? was.n + (was.wall === wall ? 0 : 1) : 1
      goneLooks.set(s.id, { wall, n })
      if (n < (s.closedAt !== undefined ? 1 : 2)) continue
      // A watcher or a workflow writes to no file of its own: its process was all there is.
      if (s.kind === 'shell' && s.outputFile && deps.writers) {
        allGone.set(s.id, n)
        continue
      }
      goneLooks.delete(s.id)
      shellMisses.delete(s.id)
      const state = judge(s, ctxOf(host.panes.get(t.paneId)?.startedAt ?? null, now))?.state ?? null
      log.info('shells-gone-with-pane', { id: s.id, pane: t.paneId, lists: n })
      s.noWriterAt = now
      t.dirty = true
      if (s.closedAt === undefined) corrected(s, t, state, 'pid-gone', n, wall)
    }
  }

  /** Its end mark is written and no look that worked has found it unheld since. */
  const markWaiting = (s: ShellRecord): boolean => !!s.trailer && !(s.noWriterAt !== null && s.noWriterAt >= (s.trailer.at ?? 0))

  /**
   * WHO HOLDS IT TO WRITE. A shell whose last proof of life is a minute old,
   * or whose end mark is waiting, is looked up by its output file; so is
   * every other unresolved one (LOST CONTACT, OUTCOME UNKNOWN, in doubt) every
   * SETTLED_PROBE_MS, so none drops out of the looks. A writer anywhere proves
   * it alive. NONE counts only from a look that worked AT THIS FILE: its own
   * batch's `lsof` succeeded (with its control, realDeps), the file was there
   * before and after it, and the look did not span a sleep, wake or clock
   * jump. A missing file is not looked at by name (a process may hold it
   * deleted): only its own verified processes all gone stand for it. Anything
   * else is a failed look and records nothing. Without an end mark, two looks
   * UNCONFIRMED_MS apart (monotonic) must agree (core/liveness). For a command
   * run over ssh the writer is the local client: it proves the connection,
   * never that the remote work goes on or has ended.
   */
  const checkWriters = async (now: number): Promise<void> => {
    if (!deps.writers) return
    // A monitor holds no file of its own while it runs (Claude Code reads its pipe): see checkMonitors.
    const list = unresolved(now).filter(({ s }) => s.outputFile && s.kind === 'shell')
    // Its pane or its agent is gone, and so is every process known of it (checkGone), or none is known: a server that prints
    // is alive by its output, and nobody ever looked at who writes. Who writes to it now has the last word.
    const closing = (s: ShellRecord, t: Track, running: boolean): boolean => running && withPane(s, t) && (allGone.has(s.id) || s.procs.length === 0)
    const urgent = list.some(({ s, t, running }) => markWaiting(s) || closing(s, t, running) || (running && hushed(s, now)))
    const due = list.filter(({ s, t, running }) => markWaiting(s) || closing(s, t, running) || (running && hushed(s, now))
      || (running && (s.aliveAt === null || now - s.aliveAt >= LIVE_CHECK_MS))
      || (!running && now - (probedAt.get(s.id) ?? -Infinity) >= SETTLED_PROBE_MS))
    if (due.length === 0) return
    if (now - writersAt < (urgent ? URGENT_CHECK_MS : LIVE_CHECK_MS)) return
    writersAt = now
    for (const { s } of due) probedAt.set(s.id, now)
    const sizes = await Promise.all(due.map(({ s }) => deps.size(s.outputFile!)))
    // IN BATCHES: on a busy machine one slow or failed `lsof` over every
    // file left them all unlooked-at, for good. Now a failed
    // batch costs only its own files, and is tried again soon.
    const present = due.map((_, i) => i).filter((i) => sizes[i] !== null)
    const looked = new Map<number, WriterSet | null>()
    /** When each batch's look was acquired: the sample its misses are stamped with. */
    const acquired = new Map<number, LivenessSample>()
    let anyFailed = false
    for (let k = 0; k < present.length; k += WRITER_BATCH) {
      const idx = present.slice(k, k + WRITER_BATCH)
      const before = clock()
      let r = await deps.writers(idx.map((i) => due[i]!.s.outputFile!)).catch(() => null)
      // A look that spans a sleep, wake or clock jump is no look.
      if (r && clock().epoch !== before.epoch) r = null
      for (const i of idx) {
        looked.set(i, r)
        acquired.set(i, before)
      }
      if (!r) anyFailed = true
    }
    // WHO holds each, verified by birth: the processes a teardown must have signalled to have stopped it.
    const anyPids = [...looked.values()].some((r) => r?.pids && r.pids.size > 0)
    const anyGoneFile = due.some(({ s }, i) => sizes[i] === null && s.procs.length > 0)
    const holders = anyPids || anyGoneFile ? await procTable() : null
    for (let i = 0; i < due.length; i++) {
      const { s, t } = due[i]!
      const file = s.outputFile!
      const sample = acquired.get(i) ?? tableAt ?? clock()
      let held: WriterSet | null
      if (sizes[i] === null) {
        // NOT THERE: no look by name can say. Every process verified as it, gone (pid absent, or another birth): that is no writer.
        held = s.procs.length > 0 && holders && s.procs.every((p) => procGone(holders, p)) ? new Set<string>() : null
        // NOR ANY PROCESS EVER VERIFIED AS IT: nothing is left that any look could find, now or later (its output
        // went when the Mac restarted). That is not a look that failed: how it stands cannot be known, and it says so.
        if (s.procs.length === 0 && deps.gone && (await deps.gone(file))) held = new Set<string>()
      } else {
        held = looked.get(i) ?? null
        // Gone since the look: that look did not see this file.
        if (held && !held.has(samePath(file)) && (await deps.size(file)) === null) held = null
      }
      if (!held) {
        failedProbe(s, t, now, sample)
        anyFailed = true
        continue
      }
      probeFails.delete(s.id)
      if (sizes[i] !== null && held.has(samePath(file))) {
        shellMisses.delete(s.id)
        goneLooks.delete(s.id)
        s.aliveAt = now
        s.watched = true
        t.dirty = true
        const pids = held.pids?.get(samePath(file)) ?? []
        if (holders && pids.length) {
          const procs: ProcId[] = pids.map((pid) => ({ pid, birth: holders.get(pid)?.birth ?? 0 })).filter((p) => p.birth > 0).slice(0, 8)
          if (procs.length) s.procs = procs
        }
        continue
      }
      if (sizes[i] !== null) unheldAt.set(s.id, sample.wall)
      // ALREADY FOUND DEAD, and not seen alive since: its first proof of death stands (it dates the end).
      const dead = s.noWriterAt !== null && !(s.aliveAt !== null && s.aliveAt > s.noWriterAt)
      const quiet = now - (lastOutput.get(s.id) ?? s.aliveAt ?? s.startedAt ?? 0) >= QUIET_MS
      // ITS END MARK, with no writer: explicit evidence, taken at once.
      if (s.trailer) {
        shellMisses.delete(s.id)
        if (dead && s.noWriterAt! >= (s.trailer.at ?? 0)) continue
        if (s.noWriterAt === null) log.info('shells-no-writer', { id: s.id, pane: t.paneId })
        s.noWriterAt = now
        t.dirty = true
        continue
      }
      if (dead) {
        shellMisses.delete(s.id)
        continue
      }
      // THE OWNER'S CLOSE EXPLAINS IT, as harNES's own quit does below: one good look, begun after it, is enough.
      if (closing(s, t, due[i]!.running) && sample.wall > wentAt(t)!) {
        shellMisses.delete(s.id)
        // Nothing but this look says so, and nobody closed its pane: a second one, a few seconds on, has to agree.
        if (s.closedAt === undefined && !allGone.has(s.id)) {
          const was = goneLooks.get(s.id)
          goneLooks.set(s.id, { wall: sample.wall, n: (was?.n ?? 0) + 1 })
          if (!was) continue
        }
        const byList = allGone.has(s.id)
        const n = allGone.get(s.id) ?? goneLooks.get(s.id)?.n ?? 0
        goneLooks.delete(s.id)
        const state = judge(s, ctxOf(host.panes.get(t.paneId)?.startedAt ?? null, now))?.state ?? null
        log.info('shells-gone-with-pane', { id: s.id, pane: t.paneId, lists: n })
        allGone.delete(s.id)
        s.noWriterAt = now
        t.dirty = true
        if (s.closedAt === undefined) corrected(s, t, state, byList ? 'pid-gone' : 'no-writer', n, sample.wall)
        continue
      }
      if (!quiet && sizes[i] !== null) {
        shellMisses.delete(s.id)
        continue
      }
      // HARNES'S OWN RECORDED QUIT covers it (core quitWithin): harNES's own
      // word that it stopped this, as explicit as a TaskStop, taken at once.
      const ctx = ctxOf(host.panes.get(t.paneId)?.startedAt ?? null, now)
      const byQuit = judge({ ...s, noWriterAt: now }, ctx)?.reason
      if (byQuit?.kind === 'restart' && byQuit.by === 'harNES') {
        shellMisses.delete(s.id)
        if (s.noWriterAt === null) log.info('shells-no-writer', { id: s.id, pane: t.paneId })
        s.noWriterAt = now
        t.dirty = true
        continue
      }
      // QUIET, NO WRITER: the first such look only marks it unconfirmed; a
      // second at least UNCONFIRMED_MS later makes it LOST CONTACT (or
      // OUTCOME UNKNOWN). A failed look returned above and counted nothing.
      // Stamped when the look was acquired, not when its answer came back.
      const m = addMiss(shellMisses.get(s.id), sample, SHELL_MISS_RULE)
      shellMisses.set(s.id, m.misses)
      if (!m.confirmed) {
        if (m.counted && m.misses.count === 1) log.info('shells-unconfirmed', { id: s.id, pane: t.paneId })
        continue
      }
      shellMisses.delete(s.id)
      const before = judge(s, ctx)?.state ?? null
      if (s.noWriterAt === null) log.info('shells-no-writer', { id: s.id, pane: t.paneId })
      s.noWriterAt = now
      t.dirty = true
      corrected(s, t, before, 'no-writer', m.misses.count, sample.wall)
    }
    if (anyFailed) writersAt = now - LIVE_CHECK_MS + RETRY_CHECK_MS
    for (const id of [...shellMisses.keys()]) if (!findShell(id)) shellMisses.delete(id)
    for (const id of [...probeFails.keys()]) if (!findShell(id)) probeFails.delete(id)
    for (const id of [...unheldAt.keys()]) if (!findShell(id)) unheldAt.delete(id)
    for (const id of [...probedAt.keys()]) if (!findShell(id)) probedAt.delete(id)
  }

  /**
   * A LIVE SHELL WHILE ITS SESSION IS STILL BEING READ: an output file in the
   * session's task folder that some process holds open to write, with no end
   * mark, is shown at once as RUNNING (a writer is its proof of life), not
   * after the whole session is read, BUT ONLY WITH ITS IDENTITY: its
   * launch result (read already, or found in each transcript's last
   * DISCOVER_TAIL_BYTES) or its producer naming it (core recoverShell). A
   * writer alone is unclassified evidence and no row: Claude Code writes an
   * output file for every foreground Bash call too. Such a
   * task shows once the read reaches its launch. A failed listing or look
   * concludes nothing and is tried again.
   */
  const discoverLive = async (t: Track, now: number): Promise<void> => {
    const dir = deps.tasksDir?.(t.file)
    if (!dir || !deps.files || !deps.writers) return
    // A failed listing or look is tried again RECOVER_RETRY_MS on; one that worked, LIVE_CHECK_MS on.
    t.liveAt = now
    const worked = now + LIVE_CHECK_MS - RECOVER_RETRY_MS
    const listing = await deps.files(dir).catch(() => null)
    if (listing === null) return
    const candidates: Array<{ id: string; file: string; bornMs: number }> = []
    for (const f of listing) {
      const id = shellIdOfOutput(f.name)
      // Shown already, or ended: nothing to find. One the read has met but not shown (its end may lie further on) is a candidate too.
      if (!id || t.seeded.has(id) || t.book.ended.has(id) || t.book.shells.get(id)?.notice) continue
      if (hasEndMark(await deps.tail(f.file, END_TAIL_BYTES))) continue
      candidates.push({ id, file: f.file, bornMs: Number.isFinite(f.bornMs) && f.bornMs > 0 ? f.bornMs : f.mtimeMs })
    }
    if (candidates.length === 0) {
      t.liveAt = worked
      return
    }
    const before = clock()
    const held = await deps.writers(candidates.map((c) => c.file)).catch(() => null)
    if (!held || clock().epoch !== before.epoch) return
    t.liveAt = worked
    const live = candidates.filter((c) => held.has(samePath(c.file)))
    if (live.length === 0) return
    // THE ENDS OF ITS TRANSCRIPTS, read into a scratch book: the calls made around each file's birth.
    const scratch = newBook()
    const oldest = Math.min(...live.map((c) => c.bornMs))
    for (const c of [t.parent, ...t.children.values()]) {
      const st = await statOf(c.file)
      // Written last before the oldest file was born: it cannot hold the call that made it.
      if (!st || st.mtimeMs < oldest - 10_000) continue
      await readMeta(c)
      const text = await deps.tail(c.file, DISCOVER_TAIL_BYTES)
      for (const line of text.split('\n')) if (ownLine(c, line, st.birthtimeMs)) absorb(scratch, line, { helper: c.helper, helperName: c.helperName || null })
    }
    for (const c of live) {
      if (t.seeded.has(c.id) || t.book.ended.has(c.id)) continue
      const known = t.book.shells.get(c.id)
      if (known) {
        // Met by the read already, named: held now, so alive now.
        if (known.notice) continue
        // Known only from an output file (an older build's checkpoint): no identity, no row.
        if (!hasIdentity(known)) {
          unclassified(t, c.id, now)
          continue
        }
        known.aliveAt = now
        t.seeded.add(c.id)
        t.dirty = true
        log.info('shells-found-live', { id: c.id, pane: t.paneId, named: true })
        continue
      }
      // ITS LAUNCH, FOUND BY TIME: the transcripts written around its birth, searched without reading their history.
      const told = scratch.shells.get(c.id) ?? (await launchByTime(t, c.id, c.bornMs))
      // A foreground call made as it was born, and no launch naming it: that call's own output.
      if (!told && (foregroundOutput(scratch, c.bornMs) || foregroundOutput(t.book, c.bornMs))) {
        unclassified(t, c.id, now)
        continue
      }
      // An end its own producer already wrote: not shown as RUNNING on a writer alone.
      if (told?.notice) continue
      // NAMED BY ITS LAUNCH (read in the transcripts' ends) or by its producer (recoverShell), or not shown.
      if (told) t.book.shells.set(c.id, { ...told, outputFile: told.outputFile ?? c.file, aliveAt: now })
      else if (!recoverShell(t.book, c.id, c.file, c.bornMs, now)) {
        unclassified(t, c.id, now)
        continue
      }
      t.seeded.add(c.id)
      t.dirty = true
      log.info('shells-found-live', { id: c.id, pane: t.paneId, named: !!told })
    }
  }

  /**
   * THE LAUNCH OF THE TASK WRITING THIS OUTPUT, LOOKED FOR BY TIME: each of the
   * session's transcripts being written around the file's birth is searched
   * (deps.launchWindow) for the lines from LAUNCH_BEFORE_MS before it to
   * LAUNCH_AFTER_MS after, and those alone are read. Only a launch result
   * carrying THIS id as its background task id names it; a foreground call
   * there, a window that cannot be read, or nothing found leaves it writer
   * evidence, looked for again at the next look (nothing negative is kept).
   */
  const launchByTime = async (t: Track, id: string, bornMs: number): Promise<ShellRecord | null> => {
    if (!deps.launchWindow) return null
    // A LAUNCH RESULT CARRYING THIS ID is proof by itself: read at the cap, it is kept.
    const names = (line: string, c: Cursor, bornAt: number | null | undefined): boolean => {
      if (!line.includes(id) || !ownLine(c, line, bornAt)) return false
      const b = newBook()
      absorb(b, line, { helper: c.helper, helperName: c.helperName || null })
      const s = b.shells.get(id)
      return !!(s && s.toolUseId && s.kind === 'shell')
    }
    for (const c of [t.parent, ...t.children.values()]) {
      const st = await statOf(c.file)
      // Last written before the file was born, or born after its window: cannot hold its launch.
      if (!st || st.mtimeMs < bornMs - LAUNCH_BEFORE_MS || (st.birthtimeMs != null && st.birthtimeMs > bornMs + LAUNCH_AFTER_MS)) continue
      await readMeta(c)
      // GOING ON FROM WHERE THE LAST LOOK STOPPED AT THE CAP, never the same bytes again.
      const key = `${id}\n${c.file}`
      const next: { cont: LaunchCont | null } = { cont: null }
      const lines = await deps.launchWindow(c.file, bornMs - LAUNCH_BEFORE_MS, bornMs + LAUNCH_AFTER_MS, { proves: (l) => names(l, c, st.birthtimeMs), resume: t.launchCont.get(key) ?? null, next }).catch(() => null)
      if (next.cont) {
        t.launchCont.delete(key)
        t.launchCont.set(key, next.cont)
        if (t.launchCont.size > LAUNCH_CONT_MAX) t.launchCont.delete(t.launchCont.keys().next().value!)
      } else t.launchCont.delete(key)
      if (!lines) continue
      const book = newBook()
      for (const line of lines) if (ownLine(c, line, st.birthtimeMs)) absorb(book, line, { helper: c.helper, helperName: c.helperName || null })
      const s = book.shells.get(id)
      if (s && s.toolUseId && s.kind === 'shell') {
        for (const k of [...t.launchCont.keys()]) if (k.startsWith(`${id}\n`)) t.launchCont.delete(k)
        return s
      }
    }
    return null
  }

  /**
   * HELD OPEN, NO LAUNCH READ: an output file in the session's own task
   * folder that some process still holds to write, with no end mark, and no
   * launch read for it in the whole session. A row only when its producer
   * named the task (a notice, a stop, a status line: core recoverShell);
   * otherwise it is unclassified writer evidence, never a row (a helper's foreground call,
   * missed by the bounded search for
   * foreground calls, made a false LOST CONTACT row).
   */
  const recoverFromOutputs = async (t: Track, now: number): Promise<boolean> => {
    const dir = deps.tasksDir?.(t.file)
    if (!dir || !deps.files || !deps.writers) return true
    const listing = await deps.files(dir).catch(() => null)
    // The listing failed: not read, so nothing is concluded, and it is tried again.
    if (listing === null) return false
    const candidates: Array<{ id: string; file: string; bornMs: number }> = []
    for (const f of listing) {
      const id = shellIdOfOutput(f.name)
      if (!id || t.book.shells.has(id) || t.book.ended.has(id)) continue
      const born = Number.isFinite(f.bornMs) && f.bornMs > 0 ? f.bornMs : f.mtimeMs
      // A foreground Bash call's own output, held while it runs (or by a child it left): not a background shell.
      if (foregroundOutput(t.book, born)) continue
      if (hasEndMark(await deps.tail(f.file, END_TAIL_BYTES))) continue
      candidates.push({ id, file: f.file, bornMs: born })
    }
    if (candidates.length === 0) return true
    const before = clock()
    const held = await deps.writers(candidates.map((c) => c.file)).catch(() => null)
    // The look failed (or spanned a sleep or wake): nothing is concluded, and it is tried again.
    if (!held || clock().epoch !== before.epoch) return false
    for (const c of candidates) {
      if (!held.has(samePath(c.file))) continue
      if (recoverShell(t.book, c.id, c.file, c.bornMs, now)) {
        t.dirty = true
        log.info('shells-recovered', { id: c.id })
      } else unclassified(t, c.id, now)
    }
    return true
  }

  /** An output file held to write whose id nothing names yet: evidence of a writer, never a row (see Track.unclassified). */
  const unclassified = (t: Track, id: string, now: number): void => {
    if (!t.unclassified.has(id)) log.info('shells-writer-unclassified', { id, pane: t.paneId })
    t.unclassified.set(id, now)
  }

  /** The process table, read at most once per scan, and when that read was acquired. */
  let table: Promise<ProcTable | null> | null = null
  let tableAt: LivenessSample | null = null
  /** The table, or null when the look failed or spanned a sleep, wake or clock jump (no look). */
  const procTable = async (): Promise<ProcTable | null> => {
    if (!table) {
      tableAt = clock()
      table = deps.procs ? deps.procs().catch(() => null) : Promise.resolve(null)
    }
    const rows = await table
    if (rows && tableAt && clock().epoch !== tableAt.epoch) return null
    return rows
  }
  /** A process known by pid and birth is gone: its pid is not in the table, or is there born at another time (reused). Unreadable birth: not gone. */
  const procGone = (rows: ProcTable, p: ProcId): boolean => {
    const r = rows.get(p.pid)
    if (!r) return true
    return r.birth !== null && Math.abs(r.birth - p.birth) >= 1_000
  }
  /** Each monitor whose process a look found missing; gone only when missing again MONITOR_GONE_MS on, the run unbroken. */
  const monitorGone = new Map<string, Misses>()

  /** The pane's agent process, by Claude Code's own pid file (main/claudePidFiles). */
  const agentPid = (paneId: string): number | null => {
    const p = host.panes.get(paneId) as { claudePid?: { pid?: unknown } | null } | undefined
    const pid = p?.claudePid?.pid
    return typeof pid === 'number' && pid > 0 ? pid : null
  }

  /**
   * A MONITOR'S OWN PROCESS. Claude Code runs a Monitor's command as a child
   * of its own process and reads its pipe, so no file is held while it runs. It
   * is BOUND once to the one descendant of the pane's agent born between its
   * call and its result WHOSE COMMAND LINE CARRIES THE MONITOR'S WHOLE COMMAND,
   * CONTIGUOUS AND IN ORDER (core runsCommand): the birth window
   * alone, or its words found anywhere, could pick an unrelated process.
   * Then it is known by pid and birth, compared on every look. Found: alive.
   * Its pid there born at another time (reused): gone, on that one verified
   * look. Missing at two looks MONITOR_GONE_MS apart (monotonic): gone (core
   * judge: never TIME LIMIT on that, only on its expiry notice; OUTCOME
   * UNKNOWN near its deadline, LOST CONTACT before it). A pid whose birth cannot be read, two
   * candidates, a candidate whose command does not match, an agent that is not
   * the one that launched it, or a failed look: nothing is concluded.
   */
  const checkMonitors = async (now: number): Promise<void> => {
    if (!deps.procs) return
    const list = unresolved(now).filter(({ s, running }) => (s.kind === 'monitor' || s.kind === 'workflow') && running && (monitorGone.has(s.id) || s.aliveAt === null || now - s.aliveAt >= LIVE_CHECK_MS))
    for (const id of [...monitorGone.keys()]) if (!list.some(({ s }) => s.id === id)) monitorGone.delete(id)
    if (list.length === 0) return
    const pending = list.some(({ s }) => monitorGone.has(s.id) && clock().mono - monitorGone.get(s.id)!.first.mono >= MONITOR_GONE_MS)
    if (now - monitorsAt < (pending ? URGENT_CHECK_MS : LIVE_CHECK_MS)) return
    monitorsAt = now
    const procs = await procTable()
    if (!procs) return
    const sample = tableAt ?? clock()
    const taken = new Set<number>()
    for (const t of tracks.values()) for (const s of t.book.shells.values()) if (s.kind === 'monitor') for (const p of s.procs) taken.add(p.pid)
    for (const { s, t } of list) {
      let alive: boolean | null = null
      /** Its own process is there born at another time: gone on this one verified look. */
      let reused = false
      if (s.kind === 'workflow' && s.procs.length === 0) {
        // A WORKFLOW RUNS INSIDE THE AGENT THAT LAUNCHED IT: that process, born
        // before the call, is its process. An agent born after it (a resumed
        // session) is not the one that ran it: nothing is concluded from it.
        const agent = agentPid(t.paneId)
        const a = agent !== null ? procs.get(agent) : undefined
        if (agent !== null && a && a.birth !== null && s.startedAt !== null && a.birth <= s.startedAt + 1_000) {
          s.procs = [{ pid: agent, birth: a.birth }]
          alive = true
        }
      } else if (s.procs.length) {
        // PID AND BIRTH, every look: a pid reused since is not this process.
        const rows = s.procs.map((p) => ({ p, r: procs.get(p.pid) }))
        if (rows.some(({ p, r }) => r && r.birth !== null && Math.abs(r.birth - p.birth) < 1_000)) alive = true
        else if (rows.some(({ r }) => r && r.birth === null)) alive = null
        else {
          alive = false
          reused = rows.every(({ r }) => !!r)
        }
      } else if (s.startedAt !== null) {
        const agent = agentPid(t.paneId)
        const a = agent !== null ? procs.get(agent) : undefined
        // Only under the agent process that launched it (born before the call).
        if (agent !== null && a && a.birth !== null && a.birth <= s.startedAt + 1_000) {
          const from = Math.floor(s.startedAt / 1000) * 1000 - 1_000
          const to = (s.launchedAt ?? s.startedAt) + 1_000
          // ANY DESCENDANT of the agent (a wrapper may stand between), not only its own children.
          const under = (pid: number): boolean => {
            let p = procs.get(pid)?.ppid
            for (let depth = 0; p !== undefined && p > 1 && depth < 32; depth++) {
              if (p === agent) return true
              p = procs.get(p)?.ppid
            }
            return false
          }
          const children = [...procs].filter(([pid]) => pid !== agent && under(pid) && !taken.has(pid))
          // A child whose birth cannot be read might be it: nothing is concluded.
          const unreadable = children.some(([, r]) => r.birth === null)
          const inWindow = children.filter(([, r]) => r.birth !== null && r.birth >= from && r.birth <= to)
          const matched = inWindow.filter(([, r]) => runsCommand(r.command, s.command))
          // THE SHELL AND THE COMMAND IT RUNS: a simple command
          // matches both Claude Code's `zsh -c ... eval '<command>'` and the
          // process that shell started with the same arguments. One match that
          // is an ancestor of every other match is the monitor's own process;
          // two unrelated matches still conclude nothing.
          const above = (pid: number, of: number): boolean => {
            let p = procs.get(of)?.ppid
            for (let depth = 0; p !== undefined && p > 1 && depth < 32; depth++) {
              if (p === pid) return true
              p = procs.get(p)?.ppid
            }
            return false
          }
          const top = matched.filter(([pid]) => matched.every(([other]) => other === pid || above(pid, other)))
          const found = matched.length > 1 && top.length === 1 ? top : matched
          if (found.length === 1 && !unreadable) {
            const [pid, r] = found[0]!
            s.procs = [{ pid, birth: r.birth! }]
            taken.add(pid)
            alive = true
          } else if (inWindow.length === 0 && !unreadable) alive = false
        }
      }
      if (alive === true) {
        s.aliveAt = now
        s.watched = true
        monitorGone.delete(s.id)
        t.dirty = true
      } else if (alive === false) {
        const m = reused ? { misses: { count: 1, first: sample, last: sample }, confirmed: true } : addMiss(monitorGone.get(s.id), sample, MONITOR_MISS_RULE)
        monitorGone.set(s.id, m.misses)
        if (m.confirmed) {
          monitorGone.delete(s.id)
          const before = judge(s, ctxOf(host.panes.get(t.paneId)?.startedAt ?? null))?.state ?? null
          if (s.noWriterAt === null) log.info('shells-monitor-gone', { id: s.id, pane: t.paneId })
          s.noWriterAt = now
          t.dirty = true
          corrected(s, t, before, reused ? 'birth-mismatch' : 'pid-gone', m.misses.count, sample.wall)
        }
      }
    }
  }

  /** When each running workflow's folder was last listed. */
  const workDirAt = new Map<string, number>()
  /**
   * A WORKFLOW'S OWN FOLDER (its agents' records, `transcriptDir` of its
   * launch): a write there while watched, or a moment before it was first
   * looked at, is a proof of life, and its newest write is the row's LAST
   * OUTPUT. Silence there proves nothing (an agent can be inside one long
   * tool call); only its process gone ends a workflow without a notice.
   */
  const checkWorkflowDirs = async (now: number): Promise<void> => {
    if (!deps.files) return
    for (const { s, t, running } of unresolved(now)) {
      if (s.kind !== 'workflow' || !running || !s.workDir) continue
      if (now - (workDirAt.get(s.id) ?? -Infinity) < LIVE_CHECK_MS) continue
      workDirAt.set(s.id, now)
      const list = await deps.files(s.workDir).catch(() => null)
      // A failed listing: not read; tried again soon.
      if (list === null) {
        workDirAt.set(s.id, now - LIVE_CHECK_MS + RECOVER_RETRY_MS)
        continue
      }
      if (list.length === 0) continue
      const newest = Math.max(...list.map((f) => f.mtimeMs))
      const prev = lastOutput.get(s.id)
      if ((prev !== undefined && newest > prev) || (prev === undefined && now - newest <= QUIET_MS)) {
        monitorGone.delete(s.id)
        if (s.aliveAt === null || newest > s.aliveAt) {
          s.aliveAt = newest
          s.watched = true
          t.dirty = true
        }
      }
      lastOutput.set(s.id, newest)
      printedAt.set(s.id, newest)
    }
    for (const id of [...workDirAt.keys()]) if (!findShell(id)) workDirAt.delete(id)
  }

  /** An output's tail and what the read found: the host's status read, else size and tail (a test's files). */
  const readOutputTail = async (file: string): Promise<TailRead> => {
    if (deps.tailRead) return deps.tailRead(file, OUTPUT_TAIL_BYTES)
    const size = await deps.size(file).catch(() => null)
    if (size === null) return { ok: false, why: 'not-found' }
    const text = await deps.tail(file, OUTPUT_TAIL_BYTES)
    return { ok: true, text, size, omitted: Math.max(0, size - Buffer.byteLength(text)) }
  }

  const findShell = (id: string): ShellRecord | null => {
    for (const t of tracks.values()) {
      const s = t.book.shells.get(id) ?? t.shadow?.shells.get(id)
      if (s) return s
    }
    const d = detached.get(id)
    if (d) return d.shell
    for (const k of saved.values()) {
      const r = k.records.find((x) => x.nativeId === id)
      if (r) return shellFromRecord(r)
    }
    return null
  }

  /** A pane was closed: its shells still owed an answer go to DETACHED with whose they were; the rest go. */
  host.on?.('pane-ejected', (e) => {
    const { paneId, label } = e
    const now = e.at ?? deps.now()
    let n = 0
    // NOT REACHED BY THE EJECT: its process is known, and was not among those it signalled. Never "stopped when its pane was closed".
    const signalled = e.stopped ? new Set(e.stopped) : null
    const outlives = (s: ShellRecord): boolean => signalled !== null && s.procs.length > 0 && !s.procs.some((p) => signalled.has(p.pid))
    const owner = (e as { by?: unknown }).by === 'owner'
    const died = typeof e.died === 'number' ? e.died : null
    // EVERY SESSION THE PANE SHOWED OR HAD BOUND, with whether its owner was proved; absent from an older sender.
    const raw = (e as { sessions?: unknown }).sessions
    const sessions = new Map<string, boolean>()
    for (const x of Array.isArray(raw) ? raw : []) {
      const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
      if (o && typeof o['transcript'] === 'string' && path.isAbsolute(o['transcript'])) sessions.set(o['transcript'], o['owner'] === 'guessed')
    }
    /** Guessed: by the event's word, else by the pane's binding as it is now (before it goes). */
    const guessed = (file: string) => sessions.get(file) ?? guessState(paneId, file) === true
    // KEPT AND READ ON, never copied from a half-finished read:
    // a shell whose end is further on in the session would stay DETACHED with
    // nothing left to correct it. Each session keeps its reader
    // and its looks; its DETACHED rows are what the records prove (ejectedRows).
    for (const t of tracks.values()) {
      if (t.paneId !== paneId || t.ejected) continue
      t.ejected = { label, at: now, ...(guessed(t.file) ? { guessed: true } : {}), ...(owner ? { known: new Set(t.book.shells.keys()) } : {}) }
      // Its process, by what the lists showed of a command too young for a look: it is asked for next (checkGone).
      for (const s of t.book.shells.values()) if (s.procs.length === 0) s.procs = seenProcs(s.id)
      // Not one already gone by the last process list: the close did not stop it, and it asks.
      // Nor one that nothing has shown at work since its agent died: it went with that.
      if (owner) for (const s of shownBook(t).shells.values()) if ((died === null || (s.aliveAt ?? 0) > died + CLOSE_GRACE_MS) && seenThisRun(s.aliveAt) && !goneAlready(s.id, s) && !outlives(s) && judge(s, ctxOf(null, now))?.state === 'running') s.closedAt = now
      if (signalled) for (const s of t.book.shells.values()) if (s.procs.length > 0 && s.procs.every((p) => signalled.has(p.pid))) e.over?.(SHELLS_KEY, s.id)
      n += ejectedRows(t, now).length
    }
    // Saved, not opened yet: read as a closed pane's session, its saved rows shown held meanwhile.
    for (const [file, k] of saved) {
      if (k.paneId !== paneId || tracks.has(file)) continue
      // A pane not opened since the start had nothing running for the eject to stop.
      if (owner && signalled?.size !== 0) k.records = k.records.map((r) => (isActive(r) && seenThisRun(r.extra?.['aliveAt']) ? { ...r, extra: { ...(r.extra ?? {}), closedAt: now } } : r))
      for (const r of k.records) {
        const s = shellFromRecord(r)
        const j = s ? judge(s, ctxOf(null, now)) : null
        if (s && j && (!isResolvedState(j.state) || owedShell(s, j, isSeen(r), now, awaitsLook)) && !isCleared(r)) {
          detached.set(s.id, { shell: s, label, at: now, file })
          n += 1
        }
      }
      tracks.set(file, { ...newTrack(file, paneId), ejected: { label, at: now, ...(guessed(file) ? { guessed: true } : {}) } })
    }
    // A SESSION WITH NO READER YET (a pane closed during its first helper read): one opened now, read to its end.
    for (const file of sessions.keys()) {
      if (tracks.has(file)) continue
      tracks.set(file, { ...newTrack(file, paneId), ejected: { label, at: now, ...(guessed(file) ? { guessed: true } : {}), ...(owner ? { known: new Set<string>() } : {}) } })
    }
    if (n > 0) {
      log.info('shells-detached', { pane: paneId, n })
      tellRecords()
      shown = JSON.stringify(view())
      host.push()
    }
  })

  const saveState = () => {
    const now = deps.now()
    const records: QuestRecord[] = []
    const running: Record<string, { file: string; shells: unknown[] }> = {}
    const legacy = (paneId: string, file: string, s: ShellRecord) => {
      const list = (running[paneId] ??= { file, shells: [] })
      list.shells.push({ id: s.id, toolUseId: s.toolUseId, description: s.description, command: s.command.slice(0, COMMAND_MAX), startedAt: s.startedAt, outputFile: s.outputFile })
    }
    for (const t of tracks.values()) {
      // A closed pane's session: its DETACHED rows, as shown.
      if (t.ejected) {
        const e = t.ejected
        for (const [, s] of ejectedRows(t, now)) records.push(shellQuestRecord(s, judge(s, ctxOf(null, now)), { paneId: null, file: t.file, sessionId: path.basename(t.file, '.jsonl'), ownerLabel: e.label, now }, { cleared: false, seen: seen.has(s.id), detachedAt: e.at }))
        continue
      }
      const pane = host.panes.get(t.paneId)
      if (!pane) continue
      const ctx = ctxOf(pane.startedAt, now)
      const where = { paneId: t.paneId, file: t.file, sessionId: path.basename(t.file, '.jsonl'), ownerLabel: labelOf(t.paneId), now }
      for (const s of shownBook(t).shells.values()) {
        // STILL BEING READ: only what it shows is saved. A shell read so far may end further on (its
        // notice not reached yet); saved as at work it would come back RUNNING on trust. The
        // checkpoint (saveFacts) carries the partial read itself.
        if (!t.complete && !t.shadow && !t.seeded.has(s.id)) continue
        const j = judge(s, ctx)
        const from = j ? listedFrom(j) : null
        if (!j || (from !== null && now - from > RECENT_MS && (cleared.has(s.id) || !unlooked(s, j, seen.has(s.id), ctx)))) continue
        records.push(shellQuestRecord(s, j, where, { cleared: cleared.has(s.id), seen: seen.has(s.id) }))
        if (j.state === 'running' && running[t.paneId]?.file !== undefined && running[t.paneId]!.file !== t.file) continue
        if (j.state === 'running') legacy(t.paneId, t.file, s)
      }
    }
    // Saved ones not read back yet (a pane still parked) are kept as they were.
    for (const [file, k] of saved) {
      // A closed pane's, waiting for its reader: saved as DETACHED rows.
      const e = tracks.get(file)?.ejected ?? null
      for (const r of k.records) {
        if (e) {
          records.push(r.detachedAt !== null ? r : { ...r, paneId: null, ownerLabel: r.ownerLabel ?? e.label, detachedAt: e.at })
          continue
        }
        records.push(r)
        const s = r.state === 'working' ? shellFromRecord(r) : null
        if (s && (running[k.paneId]?.file ?? file) === file) legacy(k.paneId, file, s)
      }
    }
    for (const d of detached.values()) {
      // Kept above as its saved record until its session's reader takes it.
      if (d.file && saved.get(d.file)?.records.some((r) => r.nativeId === d.shell.id)) continue
      const j = judge(d.shell, ctxOf(null, now))
      records.push(shellQuestRecord(d.shell, j, { paneId: null, file: d.file, sessionId: d.file ? path.basename(d.file, '.jsonl') : null, ownerLabel: d.label, now }, { cleared: cleared.has(d.shell.id), seen: seen.has(d.shell.id), detachedAt: d.at }))
    }
    // EVERY READ NOT WHOLE, AND EVERY CLOSED PANE'S READER: reopened next launch whatever it showed.
    const readers: Array<{ file: string; paneId: string; label: string | null; at: number | null; guessed?: boolean }> = []
    for (const t of tracks.values()) if (t.ejected || !t.complete) readers.push({ file: t.file, paneId: t.paneId, label: t.ejected ? t.ejected.label : labelOf(t.paneId), at: t.ejected ? t.ejected.at : null, ...(t.ejected?.guessed ? { guessed: true } : {}) })
    for (const [file, r] of pendingReaders) if (!tracks.has(file)) readers.push({ file, ...r })
    return { cleared: [...cleared].slice(-CLEARED_MAX), seen: [...seen].slice(-CLEARED_MAX), running, records, readers }
  }
  const savedRecords = (): QuestRecord[] => saveState().records

  /**
   * EVERY CHANGED RECORD, TOLD (host onQuestRecord). A command's facts are on the
   * shell itself, written in many places; its record is made from them in one
   * (persist), so what changed is found there, once a scan and as each is let go.
   */
  const toldPrint = new Map<string, string>()
  const tell = (r: QuestRecord, why: QuestChange): void => {
    if (!host.onQuestRecord) return
    const print = `${why === 'changed' ? '' : why}${recordPrint(r)}`
    if (toldPrint.get(r.nativeId) === print) return
    toldPrint.set(r.nativeId, print)
    host.onQuestRecord(r, why)
  }
  const tellRecords = (): void => {
    if (!host.onQuestRecord || demo) return
    const now = savedRecords()
    for (const r of now) tell(r, isCleared(r) ? 'cleared' : 'changed')
    const kept = new Set([...now.map((r) => r.nativeId), ...finished.keys()])
    // A CLOSED PANE'S SESSION, STILL FOLLOWED FOR ANOTHER ROW, lists only what is owed (ejectedRows). One it stops listing
    // (dismissed, opened, its agent told after all) has its last word said here, once: nothing else would say it.
    for (const t of tracks.values()) {
      if (!t.ejected) continue
      for (const s of t.book.shells.values()) {
        if (!toldPrint.has(s.id) || kept.has(s.id)) continue
        letGo(s, t.file, whereOf(t), deps.now())
        kept.add(s.id)
      }
    }
    for (const id of [...toldPrint.keys()]) if (!kept.has(id)) toldPrint.delete(id)
  }

  const runScan = async (): Promise<void> => {
    busy = true
    try {
      await scan()
    } finally {
      busy = false
    }
  }

  return {
    // FOR A REPLAY: one scan now, after any in
    // flight, awaited; and whether every read is whole, so a replay need not
    // wait out stable rounds.
    scanNow: async () => {
      while (busy) await new Promise((r) => setTimeout(r, 5))
      scannedAt = deps.now()
      await runScan()
    },
    complete: (paneId) => {
      if (demo) return true
      for (const t of tracks.values()) if ((paneId === undefined || t.paneId === paneId) && (!t.complete || !t.recovered)) return false
      for (const k of saved.values()) if ((paneId === undefined || k.paneId === paneId) && k.records.length > 0) return false
      return true
    },
    // HARNES IS QUITTING: every shell and monitor proven at work now, so the
    // recorded teardown can later say this quit stopped it (core quitCovers).
    atTeardown: () => {
      if (demo) return []
      // One already gone by the last process list is named as that, and not as stopped by this quit.
      // Also one no longer proven at work, still shown as running: unnamed, it would go with its session (core withSession).
      return panesView().filter((s) => s.state === 'running').flatMap((s) => (goneAlready(s.id) ? [goneAtQuit(shellKey(s.id))] : isLive(s) ? [{ key: shellKey(s.id), attempt: s.id }] : []))
    },
    snapshot: () => (demo ? (stated?.view ?? null) : view()),
    demo: (now) => {
      demo = true
      // The quest-state board (main/demoQuests) states two more.
      stated = process.env['HARNES_DEMO_SCENE'] === 'quests' ? questStateShells(now) : demoShells(now)
    },
    tick: () => {
      const now = deps.now()
      if (now < scannedAt) noteClock(now)
      if (busy || demo || now - scannedAt < SCAN_MS) return
      scannedAt = now
      // Not awaited: the host waits on a tick, and a page of reading takes a moment.
      void runScan().catch((err) => log.once('warn', 'shells-scan', 'shells-scan-failed', { err: String(err) }))
    },
    // RECORDS, under this feature's key: every shell still owed an answer, every
    // one still listed, every detached one. And the legacy fields an older
    // build reads: { cleared, seen, running per pane with its transcript }.
    persist: saveState,
    questRecords: () => [...finished.values()],
    // The end of what it printed: Claude Code's own file, which goes when the Mac restarts.
    questTexts: async (r) => {
      const file = r.kind === 'shell' ? r.extra?.['outputFile'] : null
      if (typeof file !== 'string') return null
      const got = await readOutputTail(file)
      if (!got.ok || !got.text.trim()) return null
      return { prompt: null, result: got.text, resultBytes: Buffer.byteLength(got.text) + got.omitted }
    },
    // CLEAR AND SEEN BEFORE THE BOARD SETTLES, into the saved layout:
    // the ids this run cleared or saw join the saved lists, and a saved record
    // of one (a detached shell is restored from its record) carries the mark.
    // Nothing else changes.
    ownerMarks: (state) => {
      const o = state && typeof state === 'object' && !Array.isArray(state) ? (state as Record<string, unknown>) : null
      const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      const records = savedShellRecords(state)
      const hadC = new Set([...(o ? ids(o['cleared']) : ids(state)), ...records.filter(isCleared).map((r) => r.nativeId)])
      const hadS = new Set([...(o ? ids(o['seen']) : []), ...records.filter(isSeen).map((r) => r.nativeId)])
      const newC = [...cleared].filter((id) => !hadC.has(id))
      const newS = [...seen].filter((id) => !hadS.has(id))
      if (newC.length === 0 && newS.length === 0) return null
      const c = new Set(newC)
      const sn = new Set(newS)
      const marked = records.map((r) => {
        const a = r.attemptId ?? r.nativeId
        if (!c.has(r.nativeId) && !sn.has(r.nativeId)) return r
        return { ...r, attemptId: a, ...(c.has(r.nativeId) ? { clearedAttempt: a } : {}), ...(sn.has(r.nativeId) ? { seenAttempt: a } : {}) }
      })
      return {
        data: { ...(o ?? {}), cleared: [...(o ? ids(o['cleared']) : ids(state)), ...newC].slice(-CLEARED_MAX), seen: [...(o ? ids(o['seen']) : []), ...newS].slice(-CLEARED_MAX), records: marked },
        print: `c:${newC.join(',')}|s:${newS.join(',')}`,
      }
    },
    restore: (state) => {
      const o = state && typeof state === 'object' && !Array.isArray(state) ? (state as Record<string, unknown>) : null
      const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
      for (const id of o ? ids(o['cleared']) : ids(state)) cleared.add(id)
      for (const id of o ? ids(o['seen']) : []) seen.add(id)
      for (const x of o && Array.isArray(o['readers']) ? o['readers'] : []) {
        const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
        if (!r || typeof r['file'] !== 'string' || typeof r['paneId'] !== 'string') continue
        pendingReaders.set(r['file'], { paneId: r['paneId'], label: typeof r['label'] === 'string' ? r['label'] : null, at: typeof r['at'] === 'number' ? r['at'] : null, ...(r['guessed'] === true ? { guessed: true } : {}) })
      }
      for (const r of savedShellRecords(state)) {
        if (isCleared(r)) cleared.add(r.nativeId)
        if (isSeen(r)) seen.add(r.nativeId)
        if (r.detachedAt !== null) {
          const s = shellFromRecord(r)
          const file = r.extra?.['file']
          if (s && !isCleared(r)) detached.set(s.id, { shell: s, label: r.ownerLabel, at: r.detachedAt, file: typeof file === 'string' ? file : null })
          // ITS SESSION READ AGAIN as a closed pane's: what the records prove replaces the saved row.
          if (s && !isCleared(r) && typeof file === 'string') {
            const k = saved.get(file) ?? { paneId: `${ORPHAN_DETACHED}:${file}`, records: [] }
            k.records.push(r)
            saved.set(file, k)
          }
          continue
        }
        const file = r.extra?.['file']
        if (!r.paneId || typeof file !== 'string') continue
        restoredIds.add(r.nativeId)
        const t = tracks.get(file)
        if (t && t.loaded) {
          seed(t, [r])
          continue
        }
        const k = saved.get(file) ?? { paneId: r.paneId, records: [] }
        k.records.push(r)
        saved.set(file, k)
      }
    },
    // Its first full read of this pane's transcripts is still going (or a saved
    // session of it has not been opened yet).
    reading: (paneId) => {
      if (demo) return false
      for (const t of tracks.values()) if (t.paneId === paneId && !t.complete) return true
      for (const k of saved.values()) if (k.paneId === paneId && k.records.length > 0) return true
      return false
    },
    // Its launcher's own chat: the helper's that ran it, and the session's, where a word to a helper stands as well.
    deciding: (id) => {
      if (demo) return null
      const waiting: Deciding = { state: 'reading', at: `before it ${backlogRead}` }
      for (const t of tracks.values()) {
        const s = t.book.shells.get(id) ?? t.shadow?.shells.get(id)
        if (!s) continue
        const lead = s.helper ? path.basename(t.file, '.jsonl') : null
        if (t.complete) return { files: null, lead }
        const of = (c: Cursor | undefined): Deciding | null =>
          !c ? (t.listed ? null : t.unlisted ? { state: 'blocked', at: '' } : waiting)
            : c.failed ? { state: 'blocked', at: `${c.offset}` }
              : c.done && c.offset >= c.size ? null
                : c.offset > 0 ? { state: 'reading', at: `${c.offset}` } : waiting
        const its = s.helper ? [...t.children.values()].find((c) => c.helper === s.helper) : null
        return { files: decidingAll([its === null ? null : of(its), of(t.parent)]), lead }
      }
      for (const k of saved.values()) if (k.records.some((r) => r.nativeId === id)) return { files: waiting, lead: null }
      return null
    },
    // After claims, like every list here: a Codex job counted by its own feature
    // is not counted twice. The same list the window's camp draws.
    workLists: (paneId) => {
      if (demo) return []
      const list = view()[paneId] ?? []
      return list.length ? [shellWorkList(list)] : []
    },
    // SHELLS WITH A PROOF OF LIFE: a quit stops those. One the transcript calls
    // running but nothing proves alive is not counted with them.
    // AND THE ONES IT CANNOT PROVE EITHER WAY (no look yet, a failed look, a
    // session not read yet): named as "may still be running", never left out.
    quitReasons: () => {
      if (demo) return []
      const out: string[] = []
      const running = panesView().filter((s) => s.state === 'running')
      const names = (l: ShellView[]) => [...new Set(l.map((s) => (s.ownerUnknown ? `owner unknown${s.ownerUnknown.label ? `, maybe ${s.ownerUnknown.label}` : ''}` : (labelOf(s.paneId) ?? s.paneId))))]
      // Commands and monitors in one sentence; workflows in their own, in their own words.
      for (const [all, words] of [[running.filter((s) => s.kind !== 'workflow'), quitWarning], [running.filter((s) => s.kind === 'workflow'), workflowWarning]] as const) {
        const list = all.filter(isLive)
        const maybe = all.filter((s) => !isLive(s))
        const said = words(list.length, names(list), maybe.length, names(maybe))
        if (said) out.push(said)
      }
      return out
    },
    ipc: (ipc) => {
      ipc.handle(SHELLS_CH.shellsClear, (_e, paneIds: unknown, rawPicks?: unknown) => {
        const ids = new Set(Array.isArray(paneIds) ? paneIds.filter((x): x is string => typeof x === 'string') : [])
        // THE ROWS THE LOG SHOWED, when it names them: nothing a filter hid.
        const picks = rawPicks === undefined ? null : cleanPicks((Array.isArray(rawPicks) ? rawPicks : []).map((p) => ({ ...(p as object), camp: SHELLS_KEY })))
        for (const [paneId, list] of Object.entries(view())) {
          if (!ids.has(paneId)) continue
          const want = picks ? new Set(picks.filter((p) => p.pane === paneId && p.attempt === p.id).map((p) => p.id)) : null
          // A detached row owes nothing once cleared, running or not.
          for (const s of list) {
            if (want && !want.has(s.id)) continue
            if (s.state !== 'running' || paneId === ORPHAN_DETACHED) cleared.add(s.id)
          }
        }
        if (ids.has(ORPHAN_DETACHED)) {
          for (const [id, d] of [...detached]) {
            if (!cleared.has(id)) continue
            letGo(d.shell, d.file, { paneId: null, label: d.label, detachedAt: d.at }, deps.now())
            detached.delete(id)
          }
        }
        tellRecords()
        shown = JSON.stringify(view())
        host.push()
      })
      // THE LOG LISTED THESE while their pane was the one it followed: a
      // restart's stop, or a lost one, moves on. A real failure does not.
      ipc.handle(SHELLS_CH.shellsSeen, (_e, shellIds: unknown) => {
        if (demo) return
        const ids = new Set(Array.isArray(shellIds) ? shellIds.filter((x): x is string => typeof x === 'string') : [])
        let changed = false
        for (const list of Object.values(view())) {
          for (const s of list) {
            if (!ids.has(s.id) || !seenMatters(s) || seen.has(s.id)) continue
            seen.add(s.id)
            seenAlive.set(s.id, findShell(s.id)?.aliveAt ?? null)
            changed = true
          }
        }
        if (!changed) return
        tellRecords()
        shown = JSON.stringify(view())
        host.push()
      })
      ipc.handle(SHELLS_CH.shellsDetail, async (_e, id: unknown): Promise<ShellDetail | null> => {
        if (demo) return typeof id === 'string' ? (stated?.details[id] ?? null) : null
        const s = typeof id === 'string' ? findShell(id) : null
        if (!s) return null
        // A TEXT IS A CLAIM: "nothing printed" only from a read of a
        // file that is there; a missing or unreadable one says so (a launch can name an output
        // file that was never written).
        // Running as its row says it is (the panel's own row).
        const running = Object.values(view()).some((list) => list.some((x) => x.id === s.id && x.state === 'running'))
        const commandCut = Math.max(0, s.command.length - COMMAND_MAX) + (s.commandCut ?? 0)
        const base = { command: s.command.slice(0, COMMAND_MAX), ...(commandCut > 0 ? { commandCut } : {}), file: s.outputFile, running }
        if (!s.outputFile) return { ...base, output: null, read: 'no-file' }
        const r = await readOutputTail(s.outputFile)
        if (!r.ok) return { ...base, output: null, read: r.why }
        const output = cleanOutput(r.text)
        if (!output) return { ...base, output: null, read: r.size === 0 ? 'empty' : 'blank', size: r.size, omitted: 0 }
        return { ...base, output, read: 'ok', size: r.size, omitted: r.omitted }
      })
      ipc.handle(SHELLS_CH.shellsReveal, (_e, id: unknown) => {
        const file = typeof id === 'string' ? findShell(id)?.outputFile : null
        if (file) deps.reveal(file)
      })
    },
  }
}

export const shellsMain: MainFeature = {
  key: SHELLS_KEY,
  start: (host) => startShells(host, realDeps((file) => host.reveal?.(file))),
}

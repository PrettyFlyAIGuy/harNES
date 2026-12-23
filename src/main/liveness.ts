/**
 * THE SHARED PROCESS SNAPSHOT for the quest liveness check (core/liveness).
 *
 * One `ps` for every feature that needs the process table: pid, parent, group,
 * user, processor time, birth and command, timestamped on the wall and the monotonic clock. A
 * reader asks with the oldest snapshot it will accept; a snapshot that young
 * is handed back as it is, and a read already under way is joined, never
 * doubled. There is no timer of its own: readers ask from their existing
 * ticks (hired every few seconds, shells far less often, so shells mostly
 * reads what hired just took).
 *
 * A read that failed, or that may be partial, is null: it says nothing, and
 * nobody counts a miss on it. Partial means: `ps` did not exit cleanly or its
 * output was cut (no final newline); harNES itself or its parent is missing;
 * a child of harNES the last snapshot listed, still alive by a direct look,
 * is missing; or it lists under half the rows of the last whole snapshot
 * when the read before it did not agree (two reads in a row that agree are
 * believed: the machine really is quieter).
 *
 * A snapshot is stamped when its read began, on the clocks given (a replay
 * injects its own). A read during which the clock epoch moved (sleep, wake,
 * a jump) is thrown away: what it saw belongs to no one moment.
 *
 * The clock epoch moves when the Mac sleeps or wakes (main/index tells it),
 * and when wall and monotonic time disagree between two looks at the clock
 * (a jump): every run of misses then starts again.
 *
 * Each feature's use of this lives in that feature's folder; removing one
 * leaves this as it is.
 */

import { execFile } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { CLOCK_SKEW_MS, QUEST_LIVENESS_EVENT, correctionFields, discontinuous, type LivenessCorrection, type LivenessSample, type ProcEntry, type ProcSnapshot } from '@core/liveness'
import { PS_UTC, psStartMs } from '@core/procStart'
import { log } from './log'
import { procHealth } from './procHealth'

const PS = '/bin/ps'
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * ANOTHER PROGRAM'S start text (Claude Code's `procStart`), read in the zone the
 * Mac is in now; null when unreadable. Only to show or as a last resort: to ask
 * whether it names a process use core/procStart startedThen. harNES's own `ps`
 * is read as UTC (psStartMs).
 */
export function lstartToMs(text: string): number | null {
  const m = /^\s*\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(\d{4})\s*$/.exec(text)
  if (!m) return null
  const mon = MONTHS.indexOf(m[1]!)
  if (mon < 0) return null
  const t = new Date(Number(m[6]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])).getTime()
  return Number.isFinite(t) ? t : null
}

/** The columns of the shared listing. A reader that needs one more adds it here rather than running its own `ps`. */
const COLUMNS = 'pid=,ppid=,pgid=,uid=,time=,lstart=,command='
/** Nobody blocks on this read, and on an overloaded Mac it takes seconds. */
const PS_TIMEOUT_MS = 20_000

/** Processor time as `ps -o time` prints it, "61:15.36" (minutes, seconds), as ms. */
const cpuTimeMs = (t: string): number => Math.round(t.split(':').reduce((n, p) => n * 60 + Number(p), 0) * 1000)

/**
 * The listing's lines (COLUMNS, printed under PS_UTC) as a table; the older
 * `pid=,ppid=,lstart=,command=` still reads, without the columns it lacks. A
 * line whose birth cannot be read keeps its row, birth null.
 */
export function snapshotRowsIn(lines: readonly string[]): Map<number, ProcEntry> {
  const out = new Map<number, ProcEntry>()
  for (const l of lines) {
    const full = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+(?::\d+)*:\d+\.\d+)\s+(.*)$/.exec(l)
    if (full) {
      // A start that does not read stays in front of the command, as it does in the older shape.
      const rest = /^(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.*))?$/.exec(full[6]!)
      out.set(Number(full[1]), {
        ppid: Number(full[2]), birth: rest ? psStartMs(rest[1]!) : null, command: (rest ? rest[2] ?? '' : full[6]!).trim(),
        pgid: Number(full[3]), uid: Number(full[4]), cpuMs: cpuTimeMs(full[5]!),
      })
      continue
    }
    const m = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.*))?$/.exec(l)
    if (m) {
      out.set(Number(m[1]), { ppid: Number(m[2]), birth: psStartMs(m[3]!), command: (m[4] ?? '').trim() })
      continue
    }
    const loose = /^\s*(\d+)\s+(\d+)(?:\s+(.*))?$/.exec(l)
    if (loose) out.set(Number(loose[1]), { ppid: Number(loose[2]), birth: null, command: (loose[3] ?? '').trim() })
  }
  return out
}

export interface SnapshotDeps {
  /** The listing's lines, or null when it failed. */
  run(): Promise<string[] | null>
  wall(): number
  mono(): number
  /** harNES's own pid: a listing without it (or without its parent) is partial. Null: not checked. */
  selfPid: number | null
  /** A direct look at one pid: true alive, false gone, null could not tell. None: children are not checked. */
  exists?(pid: number): boolean | null
  /** Told of each read whether it gave a whole list. One thrown away for the clock's sake is not told. */
  told?(ok: boolean): void
}

/** A whole snapshot lists at least this share of the last whole one's rows, unless the read before it agreed. */
const MIN_ROW_SHARE = 0.5
/** Two reads "agree" on their size within this share. */
const AGREE_SHARE = 0.1

export interface ProcSnapshots {
  /** A snapshot no older than `maxAgeMs` (monotonic), taking one if need be; null when the read failed or was partial. */
  take(maxAgeMs: number): Promise<ProcSnapshot | null>
  /** The newest whole snapshot, however old. */
  latest(): ProcSnapshot | null
  /** Now, as a liveness sample; notices a clock jump since the last look. */
  clock(): LivenessSample
  /** The Mac slept or woke: every run of misses starts again. */
  discontinuity(reason: string): void
  /** Listings run (tests). */
  readonly reads: number
}

export function createProcSnapshots(deps: SnapshotDeps): ProcSnapshots {
  let epoch = 0
  let seq = 0
  let reads = 0
  let last: ProcSnapshot | null = null
  let inflight: Promise<ProcSnapshot | null> | null = null
  let lastClock: { wall: number; mono: number } | null = null

  const clock = (): LivenessSample => {
    const wall = deps.wall()
    const mono = deps.mono()
    if (lastClock) {
      const dm = mono - lastClock.mono
      const dw = wall - lastClock.wall
      if (!(dm >= 0) || Math.abs(dw - dm) > CLOCK_SKEW_MS) {
        epoch += 1
        log.info('liveness-clock-break', { why: 'skew', epoch })
      }
    }
    lastClock = { wall, mono }
    return { wall, mono, epoch }
  }

  /** Rows in the read before this one, whole or not: a smaller table two reads in a row is believed. */
  let prevSize: number | null = null

  /** Why a table may be partial, or null when it looks whole. */
  const partial = (rows: Map<number, ProcEntry>): string | null => {
    if (rows.size === 0) return 'empty'
    if (deps.selfPid !== null) {
      const self = rows.get(deps.selfPid)
      if (!self) return 'no-self'
      if (self.ppid > 1 && !rows.has(self.ppid)) return 'no-parent'
      // HARNES'S OWN CHILDREN the last whole snapshot listed: one still alive by a direct look must be here.
      if (last && deps.exists) {
        for (const [pid, r] of last.rows) {
          if (r.ppid !== deps.selfPid || rows.has(pid)) continue
          if (deps.exists(pid) === true) return 'no-child'
        }
      }
    }
    const agrees = prevSize !== null && Math.abs(rows.size - prevSize) <= prevSize * AGREE_SHARE
    if (last && rows.size < last.rows.size * MIN_ROW_SHARE && !agrees) return 'shrunk'
    return null
  }

  const read = async (): Promise<ProcSnapshot | null> => {
    reads += 1
    // STAMPED WHEN THE READ BEGAN, and checked again when it ended: a read spanning a sleep, wake or jump is no sample.
    const began = clock()
    const lines = await deps.run().catch(() => null)
    const ended = clock()
    if (lines === null) {
      deps.told?.(false)
      return null
    }
    if (began.epoch !== ended.epoch || discontinuous(began, ended)) {
      log.info('liveness-snapshot-dropped', { why: 'clock' })
      return null
    }
    const rows = snapshotRowsIn(lines)
    const why = partial(rows)
    prevSize = rows.size
    if (why) {
      log.once('info', `liveness-snapshot-partial:${why}`, 'liveness-snapshot-partial', { why })
      deps.told?.(false)
      return null
    }
    deps.told?.(true)
    seq += 1
    last = { ...began, seq, rows }
    return last
  }

  return {
    take(maxAgeMs) {
      const now = clock()
      if (last && last.epoch === now.epoch && now.mono - last.mono <= maxAgeMs) return Promise.resolve(last)
      inflight ??= read().finally(() => {
        inflight = null
      })
      return inflight
    },
    latest: () => last,
    clock,
    discontinuity(reason) {
      epoch += 1
      lastClock = null
      log.info('liveness-clock-break', { why: reason === 'suspend' || reason === 'resume' ? reason : 'other', epoch })
    },
    get reads() {
      return reads
    },
  }
}

/**
 * The listing, or null: anything but a clean exit with whole output is no
 * listing (an exit code, a signal, a timeout, an overflowing buffer, output
 * cut before its last newline).
 */
export function cleanListing(err: unknown, stdout: string | null | undefined): string[] | null {
  if (err) return null
  const text = stdout ?? ''
  if (text.length === 0 || !text.endsWith('\n')) return null
  return text.split('\n').filter((l) => l.trim().length > 0)
}

function runPs(): Promise<string[] | null> {
  return new Promise((resolve) => {
    try {
      execFile(PS, ['-axww', '-o', COLUMNS], { timeout: PS_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...PS_UTC } }, (err, stdout) => resolve(cleanListing(err, stdout)))
    } catch {
      resolve(null)
    }
  })
}

/** A direct look at one pid (signal 0 sends nothing): true alive, false gone, null could not tell. */
export function pidExists(pid: number): boolean | null {
  if (!Number.isInteger(pid) || pid <= 1) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    if (code === 'EPERM') return true
    return null
  }
}

/**
 * WAS IT GONE BEFORE NOW, says the last whole list on hand: one begun after `seenAt` (its last proof of work) with none of
 * its processes in it, by pid and birth. For the moment a pane is closed: signals and event come in one step, so that list
 * is from before them, and what it no longer has the close did not stop. False: it was there, or nothing says.
 */
export function goneBefore(snap: ProcSnapshot | null, procs: ReadonlyArray<{ pid: number; birth: number }>, seenAt: number | null): boolean {
  if (!snap || procs.length === 0 || snap.wall <= (seenAt ?? -Infinity)) return false
  return procs.every((p) => { const r = snap.rows.get(p.pid); return !r || (r.birth !== null && Math.abs(r.birth - p.birth) >= 1_000) })
}

/** The app's one snapshot source. */
export const procSnapshots: ProcSnapshots = createProcSnapshots({
  run: runPs,
  wall: () => Date.now(),
  mono: () => performance.now(),
  selfPid: process.pid,
  exists: pidExists,
  told: (ok) => procHealth.note('shared', ok),
})

/**
 * ONE LINE PER CORRECTION the liveness check made: an attempt's state moved
 * because what the machine shows disagreed with it. Only the fields
 * core/liveness correctionFields lets through are written.
 */
export function logCorrection(c: LivenessCorrection): void {
  const fields = correctionFields(c)
  if (fields) log.info(QUEST_LIVENESS_EVENT, fields)
}

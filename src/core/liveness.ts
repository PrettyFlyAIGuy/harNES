/**
 * THE QUEST LIVENESS CHECK, the parts that need no machine: how a miss is
 * counted, when a run of misses is broken, and what a correction says in the
 * log.
 *
 * Every quest marked as running is checked against what the machine shows on
 * the readings each feature already takes (main/liveness keeps one shared
 * process snapshot). Each kind keeps its own verdict: explicit terminal
 * evidence (a finish notice, a successful TaskStop, an end mark, a rollout's
 * `task_complete`, a matched handback) ends a quest at once, as before, and
 * never passes through here. Absence (no writer, no process) only ever leads
 * to LOST CONTACT or OUTCOME UNKNOWN, and only after the misses the kind
 * requires, counted here:
 *  - a probe that failed, was partial or lacked permission is not a miss
 *    (nor proof of life; a kind may bound how long failed probes alone can
 *    keep a quest RUNNING, as shells do);
 *  - a miss too soon after the last one does not count again;
 *  - a run of misses is broken by sleep and wake, a clock jump, a long gap
 *    between samples, or a restart (counts live in memory only).
 * Time between samples is measured on a monotonic clock; the wall clock is
 * read beside it only to notice when the two disagree.
 *
 * A KNOWN LIMIT, left alone: for work run over ssh, the local process proves
 * only the local connection. A live `ssh` cannot prove the remote work goes
 * on, and a gone one cannot prove it ended; this check reads neither as more.
 */

/** One reading's moment: wall time, monotonic time, and the host's clock epoch (bumped on sleep, wake or a jump). */
export interface LivenessSample {
  wall: number
  mono: number
  epoch: number
}

/** One process as the shared snapshot lists it. `birth`: epoch ms (to the second), null when unreadable. */
export interface ProcEntry {
  ppid: number
  birth: number | null
  command: string
  /** Its process group, its user, and the processor time it has used so far, ms. Absent from a listing without those columns. */
  pgid?: number
  uid?: number
  cpuMs?: number
}

/** The shared process snapshot: whole, timestamped, one per read (main/liveness). */
export interface ProcSnapshot extends LivenessSample {
  /** Counts snapshots taken this run: two readers holding the same `seq` read the same `ps`. */
  seq: number
  rows: Map<number, ProcEntry>
}

/** Wall and monotonic time disagreeing by more than this between two samples: the clock jumped or the Mac slept. */
export const CLOCK_SKEW_MS = 15_000

/**
 * The run of samples from `a` to `b` is broken: another clock epoch, time
 * running backwards, wall and monotonic time disagreeing, or (with `maxGapMs`)
 * longer between them than any steady reading leaves.
 */
export function discontinuous(a: LivenessSample, b: LivenessSample, maxGapMs?: number): boolean {
  if (a.epoch !== b.epoch) return true
  const dm = b.mono - a.mono
  const dw = b.wall - a.wall
  if (!(dm >= 0)) return true
  if (Math.abs(dw - dm) > CLOCK_SKEW_MS) return true
  return maxGapMs !== undefined && dm > maxGapMs
}

/** Consecutive misses of one quest. */
export interface Misses {
  count: number
  first: LivenessSample
  last: LivenessSample
}

/** How a kind counts misses: how many confirm, how far apart they must be, and the longest gap that still continues a run. */
export interface MissRule {
  need: number
  minGapMs: number
  maxGapMs?: number
}

/**
 * ONE VALID MISS, counted. A first miss (or the first after a break) starts
 * a run at one; a miss at least `minGapMs` after the last counted one adds to
 * it; a sooner one changes nothing. `confirmed` once the run reaches `need`.
 */
export function addMiss(prev: Misses | null | undefined, s: LivenessSample, rule: MissRule): { misses: Misses; confirmed: boolean; counted: boolean } {
  if (!prev || discontinuous(prev.last, s, rule.maxGapMs)) {
    const misses = { count: 1, first: s, last: s }
    return { misses, confirmed: rule.need <= 1, counted: true }
  }
  if (s.mono - prev.last.mono < rule.minGapMs) return { misses: prev, confirmed: prev.count >= rule.need, counted: false }
  const misses = { count: prev.count + 1, first: prev.first, last: s }
  return { misses, confirmed: misses.count >= rule.need, counted: true }
}

// --- the log ------------------------------------------------------------------------

/** The run-log message a liveness correction is written under. */
export const QUEST_LIVENESS_EVENT = 'quest-liveness-correction'

export type LivenessKind = 'shell' | 'codex' | 'claude-job' | 'merc'

/**
 * What the check saw, as a code. It explains the correction without claiming
 * a cause: `no-writer` says nothing held the output, not why.
 *  - no-writer: nothing holds the output (shell) or the record (Codex) to write;
 *  - pid-gone: the process known by pid and birth is not in the table;
 *  - birth-mismatch: its pid is there, born at another time (reused);
 *  - no-live-process: a Claude job's state says working, with no live process of its own;
 *  - process-restarted: a helper's parent process started after its last write;
 *  - probes-failed: every look for a writer failed, too many times over too long.
 */
export type LivenessEvidence = 'no-writer' | 'pid-gone' | 'birth-mismatch' | 'no-live-process' | 'process-restarted' | 'probes-failed'

const KINDS: ReadonlySet<string> = new Set<LivenessKind>(['shell', 'codex', 'claude-job', 'merc'])
const EVIDENCE: ReadonlySet<string> = new Set<LivenessEvidence>(['no-writer', 'pid-gone', 'birth-mismatch', 'no-live-process', 'process-restarted', 'probes-failed'])
/** A state is a short word ("working", "lost-contact"); anything else is not written. */
const STATE = /^[a-z][a-z-]{0,31}$/
/** An id written as it is: a token with no path, space or separator in it. Anything else is hashed. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/

/** FNV-1a, 64 bits, as hex: an id that cannot be written as it is, made opaque but still comparable across lines. */
function fnv64(text: string): string {
  let h = 0xcbf29ce484222325n
  for (const ch of text) {
    h ^= BigInt(ch.codePointAt(0)!)
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn
  }
  return h.toString(16).padStart(16, '0')
}

/** An id fit for the log: a plain token as it is, anything that could carry a path or text hashed. */
export function opaqueId(id: string | null | undefined): string | null {
  if (id === null || id === undefined || id === '') return null
  if (PLAIN_ID.test(id) && !id.includes('..')) return id
  return `h:${fnv64(id)}`
}

export interface LivenessCorrection {
  /** When the deciding sample was taken (wall, epoch ms). */
  at: number
  pane: string | null
  quest: string
  attempt: string | null
  kind: LivenessKind
  from: string
  evidence: LivenessEvidence
  /** Valid misses behind it. */
  samples: number
  to: string
}

/**
 * THE LOG LINE'S FIELDS, and nothing else: ids made opaque, every other value
 * from a closed set or a number. No command line, prompt, output, path,
 * title, ssh destination or environment value can reach it, whatever a
 * caller hands in. Null when the correction is not one (nothing moved).
 */
export function correctionFields(c: LivenessCorrection): Record<string, string | number | null> | null {
  if (!KINDS.has(c.kind) || !EVIDENCE.has(c.evidence)) return null
  if (!STATE.test(c.from) || !STATE.test(c.to) || c.from === c.to) return null
  const quest = opaqueId(c.quest)
  if (!quest) return null
  return {
    time: Number.isFinite(c.at) ? new Date(c.at).toISOString() : null,
    pane: opaqueId(c.pane),
    quest,
    attempt: opaqueId(c.attempt),
    kind: c.kind,
    from: c.from,
    evidence: c.evidence,
    samples: Number.isFinite(c.samples) ? Math.max(0, Math.floor(c.samples)) : 0,
    to: c.to,
  }
}

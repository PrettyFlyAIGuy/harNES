/**
 * Logging rules. The file sink lives in main/log.ts; everything here is pure, so
 * the parts that decide WHAT gets written can be tested without a filesystem.
 *
 * Three constraints shaped this, all of them taken from the code as it stands:
 *
 *  1. **A GUI launch has no stderr.** Every console.error in harNES is invisible
 *     the moment the app is launched from /Applications rather than a terminal -
 *     which is how it is meant to be launched. Logs have to reach a file or they
 *     do not exist.
 *
 *  2. **Some paths are far too hot to log per event.** Main drains every pane's
 *     PTY on a 16ms interval and node-pty's onData fires per read; a build
 *     scrolling output would write thousands of lines a second. Those paths
 *     COUNT (see `Counters`) and one line per second carries the totals.
 *
 *  3. **Some paths repeat their failures forever.** The transcript poll runs at
 *     1Hz per pane, so one unreadable file is 3,600 identical lines an hour.
 *     `RepeatSuppressor` emits the first, swallows the rest, and reports how many
 *     it swallowed - the count is the diagnosis, the repetition is noise.
 *
 * The format is JSONL: one object per line, greppable now and parseable later.
 */

export type Level = 'error' | 'warn' | 'info' | 'debug'

/** Lower is more severe. A configured level admits everything at or below it. */
export const LEVEL_RANK: Record<Level, number> = { error: 0, warn: 1, info: 2, debug: 3 }

export const LEVELS = Object.keys(LEVEL_RANK) as Level[]

export const DEFAULT_LEVEL: Level = 'info'

export function levelFrom(value: string | null | undefined, fallback: Level = DEFAULT_LEVEL): Level {
  const v = (value ?? '').trim().toLowerCase()
  return (LEVELS as string[]).includes(v) ? (v as Level) : fallback
}

/** Cheap enough to call on every log site, which is the point - see `formatRecord`. */
export function shouldLog(configured: Level, at: Level): boolean {
  return LEVEL_RANK[at] <= LEVEL_RANK[configured]
}

export type Source = 'main' | 'renderer'

export interface LogRecord {
  /** Epoch ms. */
  t: number
  lvl: Level
  src: Source
  /** Short, stable, lower-case-with-dashes. The thing you grep for. */
  msg: string
  ctx?: Record<string, unknown>
  /** How many identical records were suppressed before this one. */
  n?: number
}

const MAX_VALUE_CHARS = 400

/**
 * Render one record as a JSONL line.
 *
 * NEVER THROWS. A logger that can throw turns a diagnostic into an outage, and
 * ctx comes from call sites that may hand over an Error, a circular object, or a
 * value nobody considered. Anything unserialisable degrades to a string.
 */
export function formatRecord(record: LogRecord): string {
  const out: Record<string, unknown> = {
    t: new Date(record.t).toISOString(),
    lvl: record.lvl,
    src: record.src,
    msg: record.msg,
  }
  if (record.n && record.n > 0) out['n'] = record.n
  if (record.ctx) {
    const ctx: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(record.ctx)) {
      ctx[key] = safeValue(value)
    }
    out['ctx'] = ctx
  }
  try {
    return JSON.stringify(out)
  } catch {
    // Last resort: a line that says the log line itself failed, rather than none.
    return JSON.stringify({ t: out['t'], lvl: 'error', src: record.src, msg: 'log-format-failed' })
  }
}

/**
 * Flatten one ctx value.
 *
 * Errors keep their message and code - `err.code` is what separates "the file is
 * gone" from "we are not allowed to read it", which is exactly the distinction a
 * silent catch throws away. Long strings are truncated: a transcript excerpt in a
 * log line helps, a 256KB one fills the disk.
 */
function safeValue(value: unknown): unknown {
  if (value === null || value === undefined) return null
  if (value instanceof Error) {
    const e = value as Error & { code?: unknown }
    const out: Record<string, unknown> = { err: value.message }
    if (e.code !== undefined) out['code'] = String(e.code)
    return out
  }
  const type = typeof value
  if (type === 'number' || type === 'boolean') return value
  if (type === 'string') {
    const s = value as string
    return s.length > MAX_VALUE_CHARS ? `${s.slice(0, MAX_VALUE_CHARS)}…+${s.length - MAX_VALUE_CHARS}` : s
  }
  if (type === 'bigint') return String(value)
  if (Array.isArray(value)) return value.slice(0, 20).map(safeValue)
  if (type === 'object') {
    try {
      const s = JSON.stringify(value)
      if (s === undefined) return String(value)
      return s.length > MAX_VALUE_CHARS ? `${s.slice(0, MAX_VALUE_CHARS)}…` : JSON.parse(s)
    } catch {
      return '[unserialisable]'
    }
  }
  return String(value)
}

export const DEFAULT_SUPPRESS_MS = 60_000

/**
 * Collapse a repeating record into one line plus a count.
 *
 * The poll loops in harNES fail the same way every tick when they fail at all -
 * an unreadable transcript, a directory that cannot be watched. Writing that
 * 3,600 times an hour buries everything else and is no more informative than
 * writing it once with "and 3,599 more".
 */
export class RepeatSuppressor {
  private readonly seen = new Map<string, { until: number; held: number }>()

  constructor(private readonly windowMs: number = DEFAULT_SUPPRESS_MS) {}

  /**
   * Decide whether `key` may be written now.
   *
   * `repeated` is how many were held back since the last emission, so the line
   * that does get written carries the frequency with it.
   */
  accept(key: string, now: number): { emit: boolean; repeated: number } {
    const entry = this.seen.get(key)
    if (!entry || now >= entry.until) {
      const repeated = entry ? entry.held : 0
      this.seen.set(key, { until: now + this.windowMs, held: 0 })
      return { emit: true, repeated }
    }
    entry.held += 1
    return { emit: false, repeated: entry.held }
  }

  /** Records held back and not yet reported, for a final flush at shutdown. */
  outstanding(): Array<{ key: string; repeated: number }> {
    const out: Array<{ key: string; repeated: number }> = []
    for (const [key, entry] of this.seen) {
      if (entry.held > 0) out.push({ key, repeated: entry.held })
    }
    return out
  }

  reset(): void {
    this.seen.clear()
  }
}

/**
 * Totals for paths that must not log per event.
 *
 * `add` is an integer increment on a Map - the cheapest thing that still answers
 * "how much came through". The 16ms drain loop and node-pty's onData callback use
 * this; one line a second carries what a line per event would have buried.
 */
export class Counters {
  private readonly values = new Map<string, number>()

  add(name: string, n = 1): void {
    if (!Number.isFinite(n) || n === 0) return
    this.values.set(name, (this.values.get(name) ?? 0) + n)
  }

  /** Read and zero. Returns null when nothing happened, so silence writes nothing. */
  flush(): Record<string, number> | null {
    if (this.values.size === 0) return null
    const out: Record<string, number> = {}
    for (const [key, value] of this.values) {
      if (value !== 0) out[key] = value
    }
    this.values.clear()
    return Object.keys(out).length > 0 ? out : null
  }

  peek(name: string): number {
    return this.values.get(name) ?? 0
  }
}

/**
 * A bounded ring of the most recent lines.
 *
 * The file sink batches its writes, so a hard crash can lose the last half-second
 * - which is precisely the half-second that explains the crash. The crash handler
 * dumps this instead.
 */
export class RingBuffer {
  private readonly items: string[] = []
  private next = 0

  constructor(private readonly capacity: number = 500) {}

  push(line: string): void {
    if (this.items.length < this.capacity) {
      this.items.push(line)
      return
    }
    this.items[this.next] = line
    this.next = (this.next + 1) % this.capacity
  }

  /** Oldest first. */
  toArray(): string[] {
    if (this.items.length < this.capacity) return [...this.items]
    return [...this.items.slice(this.next), ...this.items.slice(0, this.next)]
  }

  get size(): number {
    return this.items.length
  }
}

/** Name for one run's log file. Sorts chronologically as plain text. */
export function logFileName(now: number): string {
  const iso = new Date(now).toISOString().replace(/[:.]/g, '-').replace('Z', '')
  return `run-${iso}.jsonl`
}

/**
 * Keep the newest `keep` files, return the rest for deletion.
 *
 * Logs are for the session you are debugging and a few before it; an unbounded
 * directory of them is a slow disk leak on a tool you leave running.
 */
export function pruneLogFiles(names: string[], keep = 10): string[] {
  const runs = names.filter((n) => /^run-.*\.jsonl$/.test(n)).sort()
  return runs.length <= keep ? [] : runs.slice(0, runs.length - keep)
}

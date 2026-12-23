/**
 * The log sink. Rules live in core/log.ts; this owns the file and the timers.
 *
 * Design, and why each part is the way it is:
 *
 *  - **Writes are batched and asynchronous.** A log line must never cost a
 *    syscall on the path that produced it. Lines accumulate and one appendFile
 *    carries the batch, so the 16ms drain loop pays a push onto an array.
 *  - **The final write is synchronous.** harNES bypasses Electron's graceful
 *    quit (`app.exit`), so an async flush started on the way out never lands -
 *    the same trap the layout save had.
 *  - **A ring of recent lines survives a crash.** The batch can lose the last
 *    half-second, which is exactly the half-second that explains the crash, so
 *    the crash handler dumps the ring instead of the batch.
 *  - **The console is mirrored only when something is attached to it.** A GUI
 *    launch has no stderr; paying to format for it would be pure waste.
 *  - **The file is capped.** A tool you leave running all day must not be able
 *    to fill a disk with its own diagnostics.
 */

import { steadyNow } from '@core/steadyClock'
import fs from 'node:fs'
import path from 'node:path'
import { harnesHome } from './profiles'
import {
  Counters,
  RepeatSuppressor,
  RingBuffer,
  formatRecord,
  levelFrom,
  logFileName,
  pruneLogFiles,
  shouldLog,
  type Level,
  type LogRecord,
  type Source,
} from '@core/log'

const FLUSH_MS = 500
const COUNTER_MS = 1_000
const MAX_BYTES = 8 * 1024 * 1024
const KEEP_RUNS = 10

export function logsDir(): string {
  return path.join(harnesHome(), 'logs')
}

class Sink {
  level: Level = levelFrom(process.env['HARNES_LOG'])
  file: string | null = null

  private batch: string[] = []
  private readonly ring = new RingBuffer(500)
  private readonly suppressor = new RepeatSuppressor()
  private readonly counters = new Counters()
  private bytes = 0
  private capped = false
  private flushTimer: ReturnType<typeof setInterval> | null = null
  private counterTimer: ReturnType<typeof setInterval> | null = null
  // A TTY means `npx electron .` from a terminal: mirror there so the dev loop
  // does not have to tail a file. A packaged GUI launch has none and pays nothing.
  private readonly mirror = Boolean(process.stderr.isTTY)

  start(): void {
    if (this.file) return
    const dir = logsDir()
    try {
      fs.mkdirSync(dir, { recursive: true })
      this.file = path.join(dir, logFileName(Date.now()))
      for (const stale of pruneLogFiles(fs.readdirSync(dir), KEEP_RUNS)) {
        try {
          fs.unlinkSync(path.join(dir, stale))
        } catch {
          // A log we cannot delete is not worth a word; the cap still holds.
        }
      }
    } catch {
      this.file = null // No log file: the app still runs, the console still mirrors.
    }

    this.flushTimer = setInterval(() => this.flush(), FLUSH_MS)
    this.counterTimer = setInterval(() => this.emitCounters(), COUNTER_MS)
    this.flushTimer.unref?.()
    this.counterTimer.unref?.()
  }

  write(level: Level, source: Source, msg: string, ctx?: Record<string, unknown>, repeated?: number): void {
    if (!shouldLog(this.level, level)) return
    const record: LogRecord = { t: Date.now(), lvl: level, src: source, msg }
    if (ctx) record.ctx = ctx
    if (repeated) record.n = repeated
    const line = formatRecord(record)
    this.ring.push(line)
    this.batch.push(line)
    if (this.mirror) {
      // Deliberately terse on a terminal - the file keeps the full record.
      process.stderr.write(`[harNES] ${level} ${msg}${ctx ? ' ' + JSON.stringify(ctx) : ''}\n`)
    }
    // A burst big enough to matter is flushed early rather than held for the timer.
    if (this.batch.length >= 256) this.flush()
  }

  /**
   * Write once per window for a repeating condition.
   *
   * `key` is what identifies "the same failure": usually the message plus the
   * thing it happened to, never the timestamp.
   */
  once(level: Level, key: string, msg: string, ctx?: Record<string, unknown>): void {
    if (!shouldLog(this.level, level)) return
    const { emit, repeated } = this.suppressor.accept(key, steadyNow())
    if (emit) this.write(level, 'main', msg, ctx, repeated)
  }

  count(name: string, n = 1): void {
    this.counters.add(name, n)
  }

  private emitCounters(): void {
    const totals = this.counters.flush()
    if (!totals) return
    this.write('debug', 'main', 'throughput', totals)
  }

  private text(): string {
    if (this.batch.length === 0) return ''
    const out = this.batch.join('\n') + '\n'
    this.batch = []
    return out
  }

  flush(): void {
    const text = this.text()
    if (!text || !this.file || this.capped) return
    if (this.bytes + text.length > MAX_BYTES) {
      this.capped = true
      try {
        fs.appendFileSync(this.file, formatRecord({
          t: Date.now(), lvl: 'warn', src: 'main', msg: 'log-capped',
          ctx: { bytes: this.bytes, limit: MAX_BYTES },
        }) + '\n')
      } catch {
        // Nothing further to try; the cap is doing its job either way.
      }
      return
    }
    this.bytes += text.length
    fs.appendFile(this.file, text, () => {
      // Errors here are deliberately ignored: a failed log write must never
      // become a second failure on top of whatever it was reporting.
    })
  }

  /** The last word before the process goes. Synchronous by necessity. */
  flushSync(reason: string): void {
    for (const { key, repeated } of this.suppressor.outstanding()) {
      this.write('info', 'main', 'suppressed-repeats', { key, repeated })
    }
    const totals = this.counters.flush()
    if (totals) this.write('debug', 'main', 'throughput', totals)
    this.write('info', 'main', 'shutdown', { reason })
    const text = this.text()
    if (!text || !this.file) return
    try {
      fs.appendFileSync(this.file, text)
    } catch {
      // Quitting is not the moment to care.
    }
  }

  /** Everything still in memory, newest run only. Used when the process is dying. */
  dumpRing(): void {
    if (!this.file) return
    try {
      fs.appendFileSync(this.file, this.ring.toArray().join('\n') + '\n')
    } catch {
      // Nothing left to do.
    }
  }
}

const sink = new Sink()

export const log = {
  get level(): Level {
    return sink.level
  },
  get file(): string | null {
    return sink.file
  },
  error: (msg: string, ctx?: Record<string, unknown>) => sink.write('error', 'main', msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => sink.write('warn', 'main', msg, ctx),
  info: (msg: string, ctx?: Record<string, unknown>) => sink.write('info', 'main', msg, ctx),
  debug: (msg: string, ctx?: Record<string, unknown>) => sink.write('debug', 'main', msg, ctx),
  /** For a condition that repeats every poll tick. See Sink.once. */
  once: (level: Level, key: string, msg: string, ctx?: Record<string, unknown>) =>
    sink.once(level, key, msg, ctx),
  /** For paths too hot to log: totals are emitted once a second. */
  count: (name: string, n = 1) => sink.count(name, n),
  /** A line that came from the renderer over IPC. */
  fromRenderer: (level: Level, msg: string, ctx?: Record<string, unknown>) =>
    sink.write(level, 'renderer', msg, ctx),
  flush: () => sink.flush(),
  flushSync: (reason: string) => sink.flushSync(reason),
}

/**
 * Open the log and arm the crash handlers.
 *
 * The handlers log and flush but do NOT exit. That matches the rest of harNES -
 * pty.ts swallows native-callback throws precisely because taking the app down
 * loses every running session - and an MVP being debugged is better off alive
 * with a record than dead with one.
 */
export function startLogging(context: Record<string, unknown> = {}): void {
  sink.start()
  log.info('boot', { level: sink.level, file: sink.file, ...context })

  process.on('uncaughtException', (err) => {
    log.error('uncaught-exception', { err })
    sink.dumpRing()
    sink.flush()
  })
  process.on('unhandledRejection', (reason) => {
    log.error('unhandled-rejection', { err: reason instanceof Error ? reason : String(reason) })
    sink.flush()
  })
}

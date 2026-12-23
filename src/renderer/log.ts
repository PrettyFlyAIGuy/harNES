/**
 * Renderer-side logging.
 *
 * The renderer has no filesystem, so every line is forwarded to main and written
 * there - one file for the whole app, in order, rather than two halves of a story
 * that have to be interleaved by hand afterwards.
 *
 * Two costs are avoided deliberately:
 *
 *  - **IPC per line.** Lines queue and go over in one batch on a timer. A
 *    repeated failure inside a render loop would otherwise be an IPC storm on
 *    the thread that has to stay responsive to typing.
 *  - **Formatting for lines nobody keeps.** The level gate runs before anything
 *    is built, and the same repeat suppressor main uses collapses a condition
 *    that recurs every frame.
 *
 * What belongs here is scarce by nature: crashes, and the handful of moments
 * that explain a UI that looks wrong. Terminal output and per-frame work do not.
 */

import { RepeatSuppressor, levelFrom, shouldLog, type Level } from '@core/log'

const FLUSH_MS = 500

type Entry = { lvl: Level; msg: string; ctx?: Record<string, unknown> }

let level: Level = 'info'
let queue: Entry[] = []
let timer: ReturnType<typeof setTimeout> | null = null
const suppressor = new RepeatSuppressor()

function flush(): void {
  timer = null
  if (queue.length === 0) return
  const batch = queue
  queue = []
  try {
    window.harnes.log(batch)
  } catch {
    // Main is gone or the bridge is not up. Dropping a log line is always
    // preferable to throwing inside whatever was being logged about.
  }
}

function push(lvl: Level, msg: string, ctx?: Record<string, unknown>): void {
  if (!shouldLog(level, lvl)) return
  queue.push(ctx ? { lvl, msg, ctx } : { lvl, msg })
  // A queue this long means something is looping; send it and let main's own
  // suppressor deal with the repetition.
  if (queue.length >= 128) {
    if (timer) clearTimeout(timer)
    flush()
    return
  }
  if (!timer) timer = setTimeout(flush, FLUSH_MS)
}

export const rlog = {
  error: (msg: string, ctx?: Record<string, unknown>) => push('error', msg, ctx),
  warn: (msg: string, ctx?: Record<string, unknown>) => push('warn', msg, ctx),
  info: (msg: string, ctx?: Record<string, unknown>) => push('info', msg, ctx),
  debug: (msg: string, ctx?: Record<string, unknown>) => push('debug', msg, ctx),
  /** For a condition that recurs every render or every tick. */
  once: (lvl: Level, key: string, msg: string, ctx?: Record<string, unknown>) => {
    if (!shouldLog(level, lvl)) return
    const { emit, repeated } = suppressor.accept(key, performance.now())
    if (emit) push(lvl, msg, repeated ? { ...ctx, repeated } : ctx)
  },
}

/**
 * Catch what the renderer would otherwise lose.
 *
 * A React render that throws, or a rejected promise nobody awaited, leaves a
 * blank pane and nothing else - there is no console to look at once the app is
 * installed. These two handlers are the difference between "it went white" and
 * a stack trace in the same file as everything else.
 */
export function installRendererLogging(configured?: string): void {
  level = levelFrom(configured, 'info')

  window.addEventListener('error', (event) => {
    rlog.error('renderer-error', {
      err: event.message,
      src: `${event.filename}:${event.lineno}:${event.colno}`,
      stack: event.error instanceof Error ? event.error.stack : undefined,
    })
    flush()
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    rlog.error('renderer-unhandled-rejection', {
      err: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    })
    flush()
  })

  // The tab going away is the last chance to send what is queued.
  window.addEventListener('pagehide', flush)
}

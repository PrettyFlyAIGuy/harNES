/// <reference path="./raw.d.ts" />
import { Worker } from 'node:worker_threads'
import fzstd from '../../../node_modules/fzstd/lib/index.js?raw'
import body from './zstdWorker.js?raw'

/**
 * CODEX'S COMPRESSED LOGS. About a week after a session was last used, Codex
 * turns its rollout-*.jsonl into rollout-*.jsonl.zst and keeps the file's date.
 *
 * Zstandard can only be read from the front and the search reads from the back,
 * so a worker thread decodes the whole file, keeps the records that hold chat
 * and hands them over newest first. The thread is started by the first
 * compressed log a search reaches and ends with the search: ending it is what
 * makes a cancelled search stop mid-file.
 *
 * It is built from text rather than from a file of its own, so there is nothing
 * extra to package or to find inside the asar. fzstd is JavaScript because
 * Electron 33's Node 20 has no zstd.
 */
export const LIMITS = {
  /** One read, one batch of records, and the longest first record. */
  CHUNK: 256 * 1024,
  /** Longest record searched, plain or compressed. */
  MAX_LINE: 2 * 1024 * 1024,
  /** Chat held from one log. */
  MAX_KEPT: 64 * 1024 * 1024,
  /** Decoder memory. Codex uses 2 MB. */
  MAX_WINDOW: 32 * 1024 * 1024,
  /** Decoded size of one log, in all and per compressed byte past the first 64 MB. */
  MAX_OUTPUT: 4 * 1024 ** 3,
  MAX_RATIO: 200,
}
const SOURCE = [
  ...Object.entries(LIMITS).map(([name, value]) => `const ${name} = ${value}`),
  `const { Decompress } = (() => { const exports = {}; ${fzstd}\n; return exports })()`,
  body,
].join('\n')

const POLL = 40
/** Polls without one more block decoded before the thread counts as stuck: 60 s awake. */
const STUCK = 1500

export type Head = { meta: Record<string, unknown> } | { start: string } | { error: true }
type Ask = { op: 'heads' | 'body' | 'older'; files?: string[] }

export function zstdReader(live: () => boolean) {
  let worker: Worker | undefined
  let beat = new Int32Array(new SharedArrayBuffer(4))

  function stop() {
    void worker?.terminate().catch(() => {})
    worker = undefined
  }

  /** Yields null while it waits, so the caller can report progress or leave.
   * Null at the end: cancelled, or the thread died or hung on this. */
  async function* ask<T>(message: Ask): AsyncGenerator<null, T | null> {
    if (!worker) {
      beat = new Int32Array(new SharedArrayBuffer(4))
      worker = new Worker(SOURCE, {
        eval: true,
        workerData: { beat: beat.buffer },
        resourceLimits: { maxOldGenerationSizeMb: 256 },
      })
      const made = worker
      made.unref()
      // Between questions too: an 'error' nobody hears would be thrown in the app.
      made.on('error', () => {})
      made.on('exit', () => {
        if (worker === made) worker = undefined
      })
    }
    const thread = worker
    let answer: { value: T | null } | undefined
    let wake = () => {}
    const settle = (value: T | null) => {
      answer ??= { value }
      wake()
    }
    const failed = () => settle(null)
    thread.on('message', settle).on('error', failed).on('exit', failed)
    try {
      thread.postMessage(message)
      let seen = -1
      for (let still = 0; !answer && still < STUCK; still++) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, POLL)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
          if (answer) wake()
        })
        if (!live()) return null
        if (answer) break
        const now = Atomics.load(beat, 0)
        if (now !== seen) still = 0
        seen = now
        yield null
      }
      if (!answer || answer.value === null) stop()
      return answer?.value ?? null
    } finally {
      thread.off('message', settle).off('error', failed).off('exit', failed)
    }
  }

  return {
    stop,
    heads: (files: string[]) => ask<Head[]>({ op: 'heads', files }),
    /** Records with chat in them, newest first. Throws for a log that cannot be
     * read whole, and does so before the first record. */
    async *records(file: string, state: { skipped: number }): AsyncGenerator<string | null, void> {
      const read = yield* ask<{ skipped: number } | { error: true }>({ op: 'body', files: [file] })
      if (!live()) return
      if (!read || 'error' in read) throw new Error('Unreadable log')
      state.skipped += read.skipped
      for (;;) {
        const batch = yield* ask<string[]>({ op: 'older' })
        if (!live()) return
        if (!batch) throw new Error('Unreadable log')
        if (!batch.length) return
        yield* batch
        yield null
      }
    },
  }
}

/**
 * The memory record. Rules live in core/memory.ts; this owns the timer and
 * the two things core cannot reach: `top`, and Electron's list of its own
 * processes.
 */

import { steadyNow } from '@core/steadyClock'
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { memoryRecord, parseTop, sampleMemory, shouldRecord, type SampleInput } from '@core/memory'
import { log } from './log'

/**
 * A minute between samples. One `top` costs about a quarter of a second of
 * CPU, and memory that matters grows over hours, not seconds.
 */
const SAMPLE_MS = 60_000

/** Start sampling. `panes` is read fresh on every sample. */
export function startMemoryLog(panes: () => SampleInput['panes']): void {
  let last: { at: number; totalMb: number } | null = null
  let busy = false

  const sample = async (): Promise<void> => {
    const text = await top()
    const table = text === null ? null : parseTop(text)
    if (!table || table.size === 0) {
      log.once('warn', 'memory-top', 'memory-sample-failed', { got: text === null ? 'no output' : 'no rows' })
      return
    }
    const s = sampleMemory(table, {
      mainPid: process.pid,
      appProcs: app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type })),
      panes: panes(),
    })
    const now = steadyNow()
    if (!shouldRecord(last, s.totalMb, now)) return
    last = { at: now, totalMb: s.totalMb }
    log.info('memory', memoryRecord(s))
  }

  // NEVER OVERLAPPING ITSELF, like every other timer that spawns a process: on
  // a machine short of memory - the one this is for - `top` is slow too.
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void sample().finally(() => {
      busy = false
    })
  }, SAMPLE_MS)
  timer.unref?.()
}

/** One `top` sample of every process, or null. Never throws. */
function top(): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    try {
      execFile(
        '/usr/bin/top',
        ['-l', '1', '-stats', 'pid,ppid,mem'],
        { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout) => resolve(err ? null : stdout),
      )
    } catch {
      resolve(null)
    }
  })
}

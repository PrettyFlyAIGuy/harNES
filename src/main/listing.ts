/**
 * ONE LISTING PROGRAM OF A KIND AT A TIME, AND NONE LEFT BEHIND.
 *
 * `lsof` can take minutes on a loaded Mac, and it forks a helper. A plain time
 * limit ends the program and not its helper, so every look that ran out left
 * one behind, asking the same busy kernel. Here the program runs in a process
 * group of its own and the whole group is killed at the limit; the answer
 * (null, a failed look) comes at the limit whatever the kill does; and while
 * one that would not die is still there, no other of its kind is started.
 */
import { spawn } from 'node:child_process'
import { listingLines } from '@core/foreground'
import { log } from './log'

/** The group's leader, by kind, until it is really gone. */
const running = new Map<string, number>()

export interface ListingLimit {
  /** What it is asked for: one of these at a time. */
  kind: string
  limitMs: number
  maxBytes?: number
  /** Told of each look whether it answered. */
  told?(ok: boolean): void
}

/** Its lines, or null when it failed, ran out of time, or one of its kind has yet to go (core/foreground listingLines). */
export function boundedListing(cmd: string, args: readonly string[], o: ListingLimit): Promise<string[] | null> {
  return new Promise((resolve) => {
    let answered = false
    const answer = (lines: string[] | null): void => {
      if (answered) return
      answered = true
      o.told?.(lines !== null)
      resolve(lines)
    }
    if (running.has(o.kind)) {
      log.once('warn', `listing-still-there:${o.kind}:${running.get(o.kind)}`, 'listing-still-there', { kind: o.kind, pid: running.get(o.kind) })
      return answer(null)
    }
    try {
      const child = spawn(cmd, [...args], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
      const pid = child.pid
      const chunks: Buffer[] = []
      let size = 0
      let cut = false
      const stop = (): void => {
        cut = true
        try {
          // The whole group: the helper it forked with it.
          if (pid !== undefined) process.kill(-pid, 'SIGKILL')
        } catch {
          // Gone already.
        }
        child.stdout.destroy()
        answer(null)
      }
      const timer = setTimeout(() => {
        log.info('listing-out-of-time', { kind: o.kind, ms: o.limitMs })
        stop()
      }, o.limitMs)
      if (pid !== undefined) running.set(o.kind, pid)
      child.stdout.on('data', (c: Buffer) => {
        size += c.length
        if (size > (o.maxBytes ?? 16 * 1024 * 1024)) stop()
        else chunks.push(c)
      })
      child.stdout.on('error', () => {})
      child.on('error', () => {
        clearTimeout(timer)
        running.delete(o.kind)
        answer(null)
      })
      child.on('exit', () => {
        clearTimeout(timer)
        if (running.get(o.kind) === pid) running.delete(o.kind)
      })
      child.on('close', (code, signal) => {
        if (cut) return answer(null)
        const err = code === 0 && signal === null ? null : Object.assign(new Error('listing'), { code: code ?? undefined, signal, killed: signal !== null })
        answer(listingLines(err as never, Buffer.concat(chunks).toString('utf8')))
      })
    } catch {
      answer(null)
    }
  })
}

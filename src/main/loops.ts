/**
 * THE TIMERS. Four speeds, because they do different kinds of work.
 *
 * The status tick reads memory and runs a regex; the reading tick opens files
 * and spawns `ps`. Running the first at the second's cadence is what made the
 * rail feel a beat behind the terminal.
 */

import { log } from './log'
import type { Pane } from './panes'

export const OUTPUT_TICK_MS = 16
export const STATUS_TICK_MS = 150
export const READING_TICK_MS = 1_000
/**
 * SLOWER than the reading tick: a listening socket changes a few times an hour,
 * and the two listings the port scan reads are machine-wide.
 */
export const PORT_TICK_MS = 4_000

/**
 * A pass that never overlaps itself. One reading pass is two `ps` and an `lsof`
 * plus file reads, and on a loaded machine that takes longer than the tick.
 * Without the guard a new pass started every second on top of the ones still
 * running, so the slower the machine got, the more processes we spawned.
 */
export function guarded(pass: () => Promise<void>): () => void {
  let busy = false
  return () => {
    if (busy) return
    busy = true
    void pass()
      .catch((err) => log.error('pass-failed', { err: String(err) }))
      .finally(() => { busy = false })
  }
}

/**
 * Drain PTY output to the renderer.
 *
 * A plain interval rather than requestAnimationFrame: RAF does not run in main, and
 * a timer keeps draining when the window is hidden - which is exactly the case that grew a 204GB
 * heap in an earlier tool.
 */
export function drainOutput(
  ids: Iterable<string>,
  drain: (id: string) => string,
  send: ((id: string, chunk: string) => void) | null,
): void {
  for (const id of ids) {
    const chunk = drain(id)
    if (chunk && send) {
      send(id, chunk)
      // COUNTED, never logged. This runs 62 times a second per pane; one line
      // per chunk would be thousands a second and would cost more than the
      // work it describes. The totals land once a second instead.
      log.count('out.chunks')
      log.count('out.bytes', chunk.length)
    }
  }
}

/**
 * What every pane is serving, or false with nothing changed. `null` from the
 * scan means no listing this time: every pane keeps what it had.
 */
export async function refreshPorts(
  panes: Iterable<Pane>,
  ptyPid: (id: string) => number | null,
  scan: (shells: Map<number, string>) => Promise<Map<string, Pane['ports']> | null>,
): Promise<boolean> {
  const list = [...panes]
  const shells = new Map<number, string>()
  for (const pane of list) {
    if (pane.demo) continue
    const pid = ptyPid(pane.id)
    if (pid !== null) shells.set(pid, pane.id)
  }
  const found = await scan(shells)
  if (found === null) return false
  let changed = false
  for (const pane of list) {
    const next = found.get(pane.id) ?? []
    if (JSON.stringify(next) !== JSON.stringify(pane.ports)) {
      pane.ports = next
      changed = true
    }
  }
  return changed
}

/**
 * STAY AWAKE. One blocker, held while core/awake says there is work and
 * released the moment there is not - re-asked on the status tick, so it follows
 * the board without anything having to remember to call it. Never wraps the
 * agent in `caffeinate`: see core/awake for why that would break Summons.
 */
export function createAwakeHold(deps: { start(): number; stop(id: number): void }) {
  let blocker: number | null = null
  return (want: boolean, mode: string): void => {
    if (want && blocker === null) {
      blocker = deps.start()
      log.info('awake-hold', { mode })
    } else if (!want && blocker !== null) {
      deps.stop(blocker)
      blocker = null
      log.info('awake-release', { mode })
    }
  }
}

export interface LoopTasks {
  output(): void
  status(): void
  awake(): void
  reading(): Promise<void>
  ports(): Promise<void>
}

export function startLoops(tasks: LoopTasks): void {
  setInterval(tasks.output, OUTPUT_TICK_MS)
  setInterval(tasks.status, STATUS_TICK_MS)
  setInterval(tasks.awake, STATUS_TICK_MS)
  setInterval(guarded(tasks.reading), READING_TICK_MS)
  setInterval(guarded(tasks.ports), PORT_TICK_MS)
}

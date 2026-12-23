/**
 * MEMORY, as macOS counts it, split by who is using it.
 *
 * The system's "out of application memory" window named harNES at almost 9 GB
 * after a day's run, and nothing harNES had written could say whether that was
 * harNES or the twenty-odd consoles it had started. That window charges an app
 * for every process it launched; Activity Monitor lists them separately. So the
 * one number the user was shown could not be traced to anything.
 *
 * This records the same number with its parts named: harNES's own processes,
 * and each pane's whole tree - the agent, its MCP servers, anything it ran.
 *
 * FOOTPRINT, NOT RSS. `top` reports a process's physical footprint, which is
 * what macOS itself charges - compressed pages included. RSS counts shared
 * library pages against every process that maps them, and measured on a live
 * Claude Code it read 347 MB against a footprint of 150 MB. Logging RSS would
 * have overstated every pane by double and still disagreed with the window it
 * was meant to explain.
 *
 * Pure: main runs `top` and asks Electron for its own processes.
 */

import { descendantsOf } from './ports'

export interface MemRow {
  ppid: number
  mb: number
}

const SCALE: Record<string, number> = { B: 1 / (1024 * 1024), K: 1 / 1024, M: 1, G: 1024 }

/**
 * One of top's MEM cells, in megabytes: "173M", "6M+", "980K-", "2.1G".
 * The trailing sign is top saying which way it moved since the last sample.
 */
export function parseMem(text: string): number | null {
  const m = /^(\d+(?:\.\d+)?)([BKMG])[+-]?$/.exec(text.trim())
  if (!m) return null
  return Number(m[1]) * SCALE[m[2]!]!
}

/**
 * `top -l 1 -stats pid,ppid,mem`, as a table.
 *
 * Everything above the column header is the machine summary and is skipped;
 * a row that does not parse is dropped rather than guessed at, because a
 * process counted at a wrong size is worse than one left out.
 */
export function parseTop(text: string): Map<number, MemRow> {
  const out = new Map<number, MemRow>()
  let rows = false
  for (const line of text.split('\n')) {
    if (!rows) {
      if (/^\s*PID\s+PPID\s+MEM\b/.test(line)) rows = true
      continue
    }
    const [pid, ppid, mem] = line.trim().split(/\s+/)
    if (!pid || !ppid || !/^\d+$/.test(pid) || !/^\d+$/.test(ppid)) continue
    const mb = parseMem(mem ?? '')
    if (mb === null) continue
    out.set(Number(pid), { ppid: Number(ppid), mb })
  }
  return out
}

/** A process and everything under it. Zero when the root is not in the table. */
export function treeMb(root: number, table: ReadonlyMap<number, MemRow>): { mb: number; procs: number } {
  if (!table.has(root)) return { mb: 0, procs: 0 }
  let mb = 0
  let procs = 0
  for (const pid of [root, ...descendantsOf(root, table)]) {
    const row = table.get(pid)
    if (!row) continue
    mb += row.mb
    procs += 1
  }
  return { mb, procs }
}

export type AppProcType = 'main' | 'renderer' | 'gpu' | 'other'

/** Electron's getAppMetrics() type names, folded to the four worth telling apart. */
export function appProcType(electronType: string): AppProcType {
  if (electronType === 'Browser') return 'main'
  if (electronType === 'Tab') return 'renderer'
  if (electronType === 'GPU') return 'gpu'
  return 'other'
}

export interface PaneMemory {
  id: string
  slot: number
  mb: number
  procs: number
}

export interface MemorySample {
  /** harNES's own processes, by kind. */
  app: Record<AppProcType, number>
  appMb: number
  /** Every pane with a process, largest first. */
  panes: PaneMemory[]
  panesMb: number
  /** Panes on the board with no process: on standby, or between spawns. */
  idlePanes: number
  /**
   * Everything under harNES's main process - what macOS charges to "harNES".
   * Falls back to the sum of the parts when main itself is missing from the
   * listing, so a short read can never record a smaller total than its parts.
   */
  totalMb: number
}

export interface SampleInput {
  mainPid: number
  appProcs: ReadonlyArray<{ pid: number; type: string }>
  panes: ReadonlyArray<{ id: string; slot: number; pid: number | null }>
}

export function sampleMemory(table: ReadonlyMap<number, MemRow>, input: SampleInput): MemorySample {
  const app: Record<AppProcType, number> = { main: 0, renderer: 0, gpu: 0, other: 0 }
  for (const proc of input.appProcs) {
    const row = table.get(proc.pid)
    if (row) app[appProcType(proc.type)] += row.mb
  }
  const appMb = app.main + app.renderer + app.gpu + app.other

  const panes: PaneMemory[] = []
  let idlePanes = 0
  for (const pane of input.panes) {
    if (pane.pid === null) {
      idlePanes += 1
      continue
    }
    const { mb, procs } = treeMb(pane.pid, table)
    panes.push({ id: pane.id, slot: pane.slot, mb, procs })
  }
  panes.sort((a, b) => b.mb - a.mb)
  const panesMb = panes.reduce((sum, p) => sum + p.mb, 0)

  const whole = treeMb(input.mainPid, table).mb
  return { app, appMb, panes, panesMb, idlePanes, totalMb: Math.max(whole, appMb + panesMb) }
}

/**
 * Sampled every minute, WRITTEN every five - or at once when the total moves
 * by half a gigabyte. The run log is capped at 8 MB and stops at the cap, so a
 * line a minute on a week-long run would eventually crowd out the lines that
 * explain anything else; a jump is written when it happens because a jump is
 * exactly what this exists to catch.
 */
export const RECORD_EVERY_MS = 5 * 60_000
export const RECORD_JUMP_MB = 512

export function shouldRecord(last: { at: number; totalMb: number } | null, totalMb: number, now: number): boolean {
  if (!last) return true
  return now - last.at >= RECORD_EVERY_MS || Math.abs(totalMb - last.totalMb) >= RECORD_JUMP_MB
}

/**
 * The log line. Panes as one short string each - "P3 1a2b3c4d 812M 6p" is
 * slot, pane id, megabytes, processes - because twenty-odd objects on every
 * line would cost more of the log cap than the numbers are worth.
 */
export function memoryRecord(sample: MemorySample): Record<string, unknown> {
  const mb = (n: number) => Math.round(n)
  return {
    totalMb: mb(sample.totalMb),
    appMb: mb(sample.appMb),
    panesMb: mb(sample.panesMb),
    app: { main: mb(sample.app.main), renderer: mb(sample.app.renderer), gpu: mb(sample.app.gpu), other: mb(sample.app.other) },
    running: sample.panes.length,
    idle: sample.idlePanes,
    panes: sample.panes.map((p) => `P${p.slot} ${p.id.slice(0, 8)} ${mb(p.mb)}M ${p.procs}p`),
  }
}

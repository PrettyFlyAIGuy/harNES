/**
 * WHOSE PROCESS IS THIS, AND MAY IT BE STOPPED? Pure: main reads the process
 * list; everything here works on what it returns.
 *
 * STOP IS OFFERED ONLY WHERE IT CANNOT HURT THE BOARD: a process a pane's agent
 * or shell started (at any depth), owned by you, that is neither harNES nor
 * anything harNES is running inside. A pane's agent or shell itself is never
 * stopped from here: that is EJECT's job, which knows what the pane is doing.
 *
 * AND ONLY WHAT WAS SHOWN: the pid, the start time and the name are all checked
 * again on a fresh list right before, so a pid used again is never signalled.
 *
 * What the tile says and how the list is made is in mac.ts.
 */

import { psStartMs } from '@core/procStart'

export const LOAD_KEY = 'load'

/** Is this row still the process that was shown? `ps` can be a second off itself about a start. */
export function sameProcess(row: Pick<PsRow, 'comm' | 'birth'>, name: string, birth: number): boolean {
  return baseName(row.comm) === name && row.birth !== null && Math.abs(row.birth - birth) <= 1_000
}

/** Who a process in the panel belongs to. */
export type ProcRole =
  /** A pane's agent process itself (claude, codex): never stopped from here. */
  | 'agent'
  /** A plain shell pane's shell itself: never stopped from here. */
  | 'shell'
  /** Something a pane's shell or agent started, at any depth: STOP is offered. */
  | 'child'
  /** harNES, or something harNES is running inside. */
  | 'self'
  /** Not from any pane. */
  | null

/** A process as STOP's own listing has it: `ps -axo pid=,ppid=,uid=,pcpu=,lstart=,comm=`, printed under PS_UTC. */
export interface PsRow {
  pid: number
  ppid: number
  uid: number
  cpu: number
  /** When it started, epoch ms: with the pid, who it is. Null when unreadable. */
  birth: number | null
  /** The executable's path, as ps gives it. */
  comm: string
}

/** That listing's lines. A line that does not parse is skipped. */
export function parsePs(lines: readonly string[]): PsRow[] {
  const out: PsRow[] = []
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+[\d:]{8}\s+\d{4})\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    const cpu = Number(m[4])
    if (!Number.isFinite(cpu)) continue
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), cpu, birth: psStartMs(m[5]!), comm: m[6]! })
  }
  return out
}

/** A pane as the panel attributes processes to it. */
export interface PaneProc {
  id: string
  /** Its PTY's own process: the agent, or a shell pane's shell. */
  pid: number
  kind: 'agent' | 'shell'
  /** The agent running in a shell pane (its adapter id), or null. */
  running?: string | null
}

const baseName = (path: string): string => path.split('/').pop() || path

/** The pane a process descends from, walking up its parents; and which part of it it is. */
export function ownerOf(
  pid: number,
  byPid: ReadonlyMap<number, Pick<PsRow, 'ppid' | 'comm'>>,
  panes: readonly PaneProc[],
): { paneId: string; role: Exclude<ProcRole, 'self' | null> } | null {
  const roots = new Map(panes.map((p) => [p.pid, p]))
  const own = roots.get(pid)
  if (own) return { paneId: own.id, role: own.kind === 'agent' ? 'agent' : 'shell' }
  // AN AGENT STARTED INSIDE A SHELL PANE is that pane's agent, not its child.
  // Its process is not always named for it (an npm install runs as `node`), so
  // while the pane is running one, every direct child of its shell is taken as
  // the agent: no STOP is offered on a guess.
  const row = byPid.get(pid)
  const parentPane = row ? roots.get(row.ppid) : undefined
  if (parentPane && parentPane.kind === 'shell' && parentPane.running) {
    return { paneId: parentPane.id, role: 'agent' }
  }
  let cur = row?.ppid
  const seen = new Set<number>([pid])
  while (cur !== undefined && cur > 1 && !seen.has(cur)) {
    seen.add(cur)
    const pane = roots.get(cur)
    if (pane) return { paneId: pane.id, role: 'child' }
    cur = byPid.get(cur)?.ppid
  }
  return null
}

/** Every process under `root`, deepest first, so a tree is stopped from its leaves. */
export function treeOf(root: number, rows: readonly Pick<PsRow, 'pid' | 'ppid'>[]): number[] {
  const kids = new Map<number, number[]>()
  for (const r of rows) {
    const list = kids.get(r.ppid) ?? []
    list.push(r.pid)
    kids.set(r.ppid, list)
  }
  const order: number[] = []
  const walk = (pid: number, seen: Set<number>) => {
    if (seen.has(pid)) return
    seen.add(pid)
    for (const k of kids.get(pid) ?? []) walk(k, seen)
    order.push(pid)
  }
  walk(root, new Set())
  return order
}

/** harNES itself, and everything it is running inside (when it runs from a pane). */
export function selfPids(self: number, byPid: ReadonlyMap<number, Pick<PsRow, 'ppid'>>): Set<number> {
  const out = new Set<number>()
  let cur: number | undefined = self
  while (cur !== undefined && cur > 1 && !out.has(cur)) {
    out.add(cur)
    cur = byPid.get(cur)?.ppid
  }
  return out
}

/** A command line, short: its program's name and as many arguments as fit. */
export function shortCommand(args: string, max = 48): string {
  const parts = args.trim().split(/\s+/)
  if (parts.length === 0 || !parts[0]) return ''
  // The program's name without its path; arguments that are paths keep only their file.
  const words = parts.map((w, i) => (i === 0 || (w.startsWith('/') && w.length > 24) ? baseName(w) : w))
  const line = words.join(' ')
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

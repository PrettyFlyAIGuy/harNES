/**
 * LEFTOVER BROWSERS AND MEDIA JOBS. Pure: main lists processes; this decides.
 *
 * Agents start headless browsers (Playwright, chrome-headless-shell), ffmpeg and
 * the like as tools, and when the tool crashes or the agent moves on they can
 * keep running, reparented to launchd, holding hundreds of files each. Once
 * reparented nothing says which pane started them. So while a pane's process
 * tree is visible, each such descendant is remembered by PID and start time,
 * with the pane that owns it and what started it.
 *
 * LEFTOVER, when it is still running and:
 *   - its pane has closed, or
 *   - it has been reparented to launchd (PID 1), or
 *   - what started it (the command the agent ran) ended more than
 *     OUTLIVE_MS ago.
 * Nothing is ever ended automatically. END checks every PID against its start
 * time on a fresh list first, so a reused PID is never signalled; nothing is
 * ever ended by name.
 */

import { shortCommand, type PaneProc } from './core'
import { topNames, type LeftoverGroup } from './files'

/** Outlived what started it by this long: a leftover. */
export const OUTLIVE_MS = 3 * 60_000
/** At most this many remembered at once; the oldest go first. */
export const TRACK_CAP = 2_000
/** END's SIGTERM, then SIGKILL to whatever still runs after this. */
export const END_GRACE_MS = 3_000

/**
 * THE PROGRAMS WATCHED, by executable name. Two only count when their
 * arguments say so: Google Chrome launched headless or for remote debugging
 * (an ordinary Chrome window is yours), and node running Playwright.
 */
export const LEFTOVER_PROGRAMS: ReadonlyArray<{ name: RegExp; args?: RegExp }> = [
  { name: /^chrome-headless-shell$/ },
  { name: /^Chromium( Helper.*)?$/ },
  { name: /^Google Chrome for Testing( Helper.*)?$/ },
  { name: /^Google Chrome( Helper.*)?$/, args: /--headless|--remote-debugging/ },
  { name: /^node$/, args: /playwright/i },
  { name: /^ffmpeg$/ },
  { name: /^safaridriver$/ },
  { name: /^whisper-cli$/ },
]

/** A process with its start time, as `ps -axo pid=,ppid=,uid=,lstart=,comm=` lists it (LC_ALL=C). */
export interface ProcStart {
  pid: number
  ppid: number
  uid: number
  /** `lstart`, whitespace collapsed: "Thu Dec 10 11:24:13 2026". With the PID, who it is. */
  start: string
  /** The executable's path. */
  comm: string
}

export const baseName = (p: string): string => p.split('/').pop() || p

/** `ps -axo pid=,ppid=,uid=,lstart=,comm=` lines. A line that does not parse is skipped. */
export function parsePsStart(lines: readonly string[]): ProcStart[] {
  const out: ProcStart[] = []
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{1,2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(line)
    if (!m) continue
    out.push({ pid: Number(m[1]), ppid: Number(m[2]), uid: Number(m[3]), start: m[4]!.replace(/\s+/g, ' '), comm: m[5]! })
  }
  return out
}

/** "Thu Dec 10 11:24:13 2026" as ms, or null. */
export function startMs(start: string): number | null {
  const ms = Date.parse(start.replace(/^\w{3} /, ''))
  return Number.isFinite(ms) ? ms : null
}

/** This name might be watched, and whether its arguments must be read to say. */
export function watchedName(name: string): 'yes' | 'args' | 'no' {
  const p = LEFTOVER_PROGRAMS.find((x) => x.name.test(name))
  return !p ? 'no' : p.args ? 'args' : 'yes'
}

/** Watched, given its arguments where the name alone does not say. */
export function isWatched(name: string, args: string | null): boolean {
  const p = LEFTOVER_PROGRAMS.find((x) => x.name.test(name))
  if (!p) return false
  return p.args ? args !== null && p.args.test(args) : true
}

/** What started a process, in a few words: the command the agent ran, short. */
export function starterWords(args: string): string {
  // Claude Code's Bash tool runs `zsh -c 'source ... && eval '\''cmd'\'' ...'`: the command is the eval.
  const ev = /\beval\s+'((?:[^']|'\\'')*)'/.exec(args)
  const cmd = ev ? ev[1]!.replace(/'\\''/g, "'") : args
  return shortCommand(cmd, 60)
}

export interface Tracked {
  pid: number
  start: string
  name: string
  paneId: string
  paneLabel: string
  /** The command below the pane's agent that this descends from (PID and start), or null. */
  starter: { pid: number; start: string } | null
  starterLabel: string | null
  firstSeen: number
  /** When its starter was first seen gone, while it ran on. */
  starterGoneAt: number | null
}

export const trackKey = (t: Pick<Tracked, 'pid' | 'start'>): string => `${t.pid}@${t.start}`

/** The processes a pane's agent is: its PTY's process, and in a shell pane running an agent, the shell's children too. */
function agentPids(panes: readonly PaneProc[], rows: readonly ProcStart[]): Map<number, string> {
  const out = new Map<number, string>()
  for (const p of panes) {
    out.set(p.pid, p.id)
    if (p.kind === 'shell' && p.running) for (const r of rows) if (r.ppid === p.pid) out.set(r.pid, p.id)
  }
  return out
}

export interface Found {
  pid: number
  name: string
  paneId: string
  /** The command it descends from, right below the agent; itself when it is that. */
  starter: number | null
  /** Its arguments must be read before it can be admitted. */
  needsArgs: boolean
}

/** The watched-looking processes under a pane, not yet remembered. */
export function findNew(rows: readonly ProcStart[], panes: readonly PaneProc[], tracked: ReadonlyMap<string, Tracked>): Found[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const agents = agentPids(panes, rows)
  const out: Found[] = []
  for (const r of rows) {
    if (agents.has(r.pid) || tracked.has(trackKey(r))) continue
    const name = baseName(r.comm)
    const w = watchedName(name)
    if (w === 'no') continue
    // Up the parents to the pane's agent; the one right below it started this.
    let cur = r
    const seen = new Set<number>()
    let paneId: string | null = null
    while (!seen.has(cur.pid)) {
      seen.add(cur.pid)
      const owner = agents.get(cur.ppid)
      if (owner) {
        paneId = owner
        break
      }
      const up = byPid.get(cur.ppid)
      if (!up || up.pid <= 1) break
      cur = up
    }
    if (paneId === null) continue
    out.push({ pid: r.pid, name, paneId, starter: cur.pid, needsArgs: w === 'args' })
  }
  return out
}

/** Remember what was found, now that the arguments it needed are known. */
export function admit(
  tracked: Map<string, Tracked>,
  found: readonly Found[],
  rows: readonly ProcStart[],
  args: ReadonlyMap<number, string>,
  now: number,
  labelOf: (paneId: string) => string,
): void {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  for (const f of found) {
    const row = byPid.get(f.pid)
    if (!row) continue
    if (!isWatched(f.name, f.needsArgs ? args.get(f.pid) ?? null : '')) continue
    const s = f.starter !== null ? byPid.get(f.starter) : undefined
    const sArgs = s ? args.get(s.pid) : undefined
    tracked.set(trackKey(row), {
      pid: row.pid,
      start: row.start,
      name: f.name,
      paneId: f.paneId,
      paneLabel: labelOf(f.paneId),
      starter: s ? { pid: s.pid, start: s.start } : null,
      starterLabel: s ? (sArgs ? starterWords(sArgs) : baseName(s.comm)) : null,
      firstSeen: now,
      starterGoneAt: null,
    })
  }
  if (tracked.size > TRACK_CAP) {
    const oldest = [...tracked.entries()].sort((a, b) => a[1].firstSeen - b[1].firstSeen)
    for (const [k] of oldest.slice(0, tracked.size - TRACK_CAP)) tracked.delete(k)
  }
}

/** Forget what has stopped; note when a starter is first seen gone; keep open panes' labels fresh. */
export function refresh(
  tracked: Map<string, Tracked>,
  rows: readonly ProcStart[],
  now: number,
  labelOf: (paneId: string) => string | null,
): void {
  const alive = new Set(rows.map((r) => trackKey(r)))
  for (const [k, t] of tracked) {
    if (!alive.has(k)) {
      tracked.delete(k)
      continue
    }
    if (t.starter && t.starterGoneAt === null && !alive.has(trackKey(t.starter))) t.starterGoneAt = now
    const label = labelOf(t.paneId)
    if (label) t.paneLabel = label
  }
}

export type LeftoverReason = 'pane-closed' | 'reparented' | 'outlived'

/** Why this one is a leftover, or null while it still has a reason to run. */
export function leftoverReason(
  t: Tracked,
  row: Pick<ProcStart, 'ppid'> | undefined,
  openPanes: ReadonlySet<string>,
  now: number,
): LeftoverReason | null {
  if (!row) return null
  if (!openPanes.has(t.paneId)) return 'pane-closed'
  if (row.ppid === 1) return 'reparented'
  if (t.starterGoneAt !== null && now - t.starterGoneAt >= OUTLIVE_MS) return 'outlived'
  return null
}

/** The leftovers, one group per pane, KEEP's dismissed ones left out; most first. */
export function groupLeftovers(
  tracked: ReadonlyMap<string, Tracked>,
  rows: readonly ProcStart[],
  openPanes: ReadonlySet<string>,
  kept: ReadonlySet<string>,
  fds: ReadonlyMap<number, number>,
  now: number,
): LeftoverGroup[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  const groups = new Map<string, { label: string; items: Array<{ t: Tracked; why: LeftoverReason }> }>()
  for (const [k, t] of tracked) {
    if (kept.has(k)) continue
    const row = byPid.get(t.pid)
    if (!row || row.start !== t.start) continue
    const why = leftoverReason(t, row, openPanes, now)
    if (!why) continue
    const g = groups.get(t.paneId) ?? { label: t.paneLabel, items: [] }
    g.items.push({ t, why })
    groups.set(t.paneId, g)
  }
  return [...groups.entries()]
    .map(([paneId, g]): LeftoverGroup => {
      const list = g.items
        .map(({ t }) => ({ pid: t.pid, name: t.name, started: startMs(t.start) ?? t.firstSeen, fds: fds.get(t.pid) ?? null }))
        .sort((a, b) => a.started - b.started)
      return {
        paneId,
        paneLabel: g.label,
        paneOpen: openPanes.has(paneId),
        count: list.length,
        byName: topNames(list.map((x) => x.name), 8),
        oldest: list[0]?.started ?? now,
        starters: topNames(g.items.map(({ t }) => t.starterLabel).filter((s): s is string => !!s), 3).map((x) => x.name),
        fds: list.reduce((n, x) => n + (x.fds ?? 0), 0),
        reasons: [...new Set(g.items.map((x) => x.why))],
        list,
      }
    })
    .sort((a, b) => b.count - a.count)
}

/**
 * THE PIDS THAT MAY BE SIGNALLED: each still running with the start time it
 * was recorded with, yours, and not harNES. Anything else is left alone.
 */
export function verifiedPids(
  targets: ReadonlyArray<Pick<Tracked, 'pid' | 'start'>>,
  rows: readonly ProcStart[],
  uid: number,
  self: ReadonlySet<number>,
): number[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]))
  return targets
    .filter((t) => {
      const r = byPid.get(t.pid)
      return !!r && t.pid > 1 && r.start === t.start && r.uid === uid && !self.has(t.pid)
    })
    .map((t) => t.pid)
}

/** Why they were flagged, as the quest log's row says it. */
export const REASON_SHORT: Record<LeftoverReason, string> = {
  'pane-closed': 'PANE CLOSED',
  reparented: 'PARENT CHANGED',
  outlived: 'COMMAND ENDED',
}

/** The same, in a sentence, for the row's details. */
export const REASON_LONG: Record<LeftoverReason, string> = {
  'pane-closed': 'The pane that started them has closed.',
  reparented: 'They were handed to launchd (PID 1): what started them has gone.',
  outlived: 'The command that started them ended more than 3 minutes ago.',
}

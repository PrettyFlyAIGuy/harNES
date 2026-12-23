/**
 * FILES in main: the system's open-file count every SAMPLE_MS (the MAC tile's
 * own sysctl, see kernel.ts; SAMPLE_FAST_MS from WARN up), and every SCAN_MS (SCAN_FAST_MS from WARN up) each
 * pane's processes and open files: one `ps`, one `lsof` over the panes' trees,
 * harNES and the remembered leftovers, and `ps -o args` only for processes seen
 * for the first time whose name alone does not say whether they are watched.
 * Nothing here overlaps itself, and none of it runs on the reading pass's time.
 *
 * See files.ts for the thresholds and leftovers.ts for what a leftover is.
 */

import { execFile } from 'node:child_process'
import path from 'node:path'
import { steadyNow } from '@core/steadyClock'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { log } from '../../main/log'
import { harnesHome } from '../../main/profiles'
import { ptyPid } from '../../main/pty'
import { selfPids, treeOf, type PaneProc } from './core'
import {
  BANNERS_ARMED, FILES_KEY, LOG_MS, SAMPLE_FAST_MS, SAMPLE_MS, SCAN_FAST_MS, SCAN_MS, addSample, addTrend, bannerStep, bannerText, climbing, filesLevel,
  parseLsof, percent, riseOver, topNames, topPane,
  type BannerState, type FilesLevel, type FilesView, type LeftoverGroup, type PaneCounts, type PaneSample, type TrendPoint,
} from './files'
import { demoFiles } from './demo'
import { appendCapped, logLine } from './files-log'
import { FILES_CH, type EndResult } from './ipc'
import { kernel } from './kernel'
import {
  END_GRACE_MS, admit, baseName, findNew, groupLeftovers, leftoverReason, parsePsStart, refresh, trackKey, verifiedPids,
  type ProcStart, type Tracked,
} from './leftovers'

/** Slow is not wrong: on an overloaded Mac a listing takes seconds, and that is when it matters. */
const PS_MS = 20_000
/** At most this many remembered leftovers and dismissals are saved with the board. */
const SAVE_MAX = 500

export interface FilesDeps {
  now(): number
  /** core/steadyClock, for "is it time again": a Mac's clock set back must not stop the count or its warnings. */
  steady(): number
  /** The system's open files and its limit, no older than this; null when it could not be read. */
  count(maxAgeMs: number): Promise<{ open: number; max: number } | null>
  /** `ps -axo pid=,ppid=,uid=,lstart=,comm=` lines (LC_ALL=C), or null. */
  table(): Promise<string[] | null>
  /** `ps -o pid=,args= -p ...` lines, or null. */
  args(pids: number[]): Promise<string[] | null>
  /** `lsof -F f` lines for these pids, or null. */
  lsof(pids: number[]): Promise<string[] | null>
  panes(): PaneProc[]
  /** "P8 HARNES" for an open pane, null for one that is gone. */
  labelOf(paneId: string): string | null
  uid(): number
  self(): number
  kill(pid: number, signal: NodeJS.Signals): void
  wait(ms: number): Promise<void>
  /** A line for ~/.harnes/files.log. */
  writeLog(line: string): void
  /** Ms of wall time, for the cost of a scan. */
  clock(): number
}

function run(cmd: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) =>
        // lsof exits 1 when one of the pids has gone; what it printed is still right.
        resolve(err && !stdout ? null : stdout))
    } catch {
      resolve(null)
    }
  })
}
const lines = (s: string | null): string[] | null => (s === null ? null : s.split('\n'))

function paneLabel(host: MainHost, id: string): string | null {
  const p = host.panes.get(id)
  if (!p) return null
  const name = (p.label || path.basename(p.cwd) || '').toUpperCase()
  return `P${p.slot}${name ? ` ${name}` : ''}`
}

function realDeps(host: MainHost): FilesDeps {
  const logFile = path.join(harnesHome(), 'files.log')
  return {
    now: () => Date.now(),
    steady: steadyNow,
    count: async (maxAgeMs) => (await kernel.take(maxAgeMs))?.files ?? null,
    table: async () => lines(await run('/bin/ps', ['-axo', 'pid=,ppid=,uid=,lstart=,comm='], PS_MS)),
    args: async (pids) => (pids.length ? lines(await run('/bin/ps', ['-o', 'pid=,args=', '-p', pids.join(',')], PS_MS)) : []),
    // -b/-w: never block on a stuck mount, and keep its warnings out. -n -P: no name lookups.
    lsof: async (pids) => (pids.length ? lines(await run('/usr/sbin/lsof', ['-n', '-P', '-b', '-w', '-F', 'f', '-p', pids.join(',')], 15_000)) : []),
    panes: () =>
      [...host.panes.values()].flatMap((p) => {
        const pid = p.demo ? null : ptyPid(p.id)
        return pid ? [{ id: p.id, pid, kind: p.kind, running: p.running }] : []
      }),
    labelOf: (id) => paneLabel(host, id),
    uid: () => (typeof process.getuid === 'function' ? process.getuid() : -1),
    self: () => process.pid,
    kill: (pid, signal) => process.kill(pid, signal),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    writeLog: (line) => appendCapped(logFile, line),
    clock: () => performance.now(),
  }
}

/** pid → its arguments, from `ps -o pid=,args=` lines. */
function argsByPid(ls: readonly string[]): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of ls) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (m) out.set(Number(m[1]), m[2]!)
  }
  return out
}

interface Saved {
  tracked?: Tracked[]
  kept?: string[]
}

export function startFiles(host: MainHost, depsIn?: FilesDeps): FeatureHandle {
  const deps = depsIn ?? realDeps(host)
  let open = 0
  let max = 0
  let level: FilesLevel = 'normal'
  let sampledAt = 0
  let trend: TrendPoint[] = []
  let banners: BannerState = BANNERS_ARMED
  let sampling = false

  let panes: Record<string, PaneCounts> = {}
  const history = new Map<string, PaneSample[]>()
  let self: FilesView['self'] = null
  let paneFds = 0
  let scannedAt = 0
  let scanMs: number | null = null
  let scanning = false
  let loggedAt = 0

  const tracked = new Map<string, Tracked>()
  const kept = new Set<string>()
  let rows: ProcStart[] = []
  let leftovers: LeftoverGroup[] = []

  let demo: FilesView | null = null
  const every = (): number => (level === 'normal' ? SAMPLE_MS : SAMPLE_FAST_MS)

  const view = (): FilesView => {
    if (demo) return demo
    const pct = percent(open, max)
    const selfFds = self?.fds ?? 0
    return {
      open, max, pct, level, sampledAt,
      rise1h: riseOver(trend, deps.now(), 60 * 60_000),
      panes, self,
      rest: scannedAt > 0 && max > 0 ? Math.max(0, open - paneFds - selfFds) : null,
      scannedAt: scannedAt || null,
      scanMs,
      leftovers,
    }
  }

  const topLabel = (): string | null => {
    const top = topPane(panes)
    return top ? deps.labelOf(top.id) : null
  }

  const sample = (): void => {
    if (sampling) return
    sampling = true
    sampledAt = deps.steady()
    // A little under the interval, so a tick that lands early does not wait another.
    void deps.count(every() - 5_000).then((r) => {
      sampling = false
      if (!r) return
      const now = deps.now()
      const wasPct = Math.round(percent(open, max))
      const wasLevel = level
      open = r.open
      max = r.max
      const pct = percent(open, max)
      level = filesLevel(pct)
      trend = addTrend(trend, open, now)
      if (level !== wasLevel) log.info('files-level', { level, open, max, pct: Math.round(pct) })
      const step = bannerStep(banners, pct)
      banners = step.next
      if (step.fire !== null) {
        const pane = topLabel()
        log.warn('files-banner', { at: step.fire, open, max, pane })
        host.banner?.(bannerText(step.fire, open, max, pane))
      }
      // Going up a level counts the panes again soon, at the faster rate.
      if (level !== 'normal' && wasLevel === 'normal') scannedAt = Math.min(scannedAt, deps.steady() - SCAN_FAST_MS)
      if (level !== wasLevel || Math.round(pct) !== wasPct) host.push()
    })
  }

  const scan = (): void => {
    if (scanning) return
    scanning = true
    scannedAt = deps.steady()
    void (async () => {
      const t0 = deps.clock()
      try {
        const table = await deps.table()
        if (!table) return
        rows = parsePsStart(table)
        const now = deps.now()
        const paneList = deps.panes()
        const byPid = new Map(rows.map((r) => [r.pid, r]))

        // Each pane's tree, and harNES's own: its tree less the panes'.
        const trees = new Map(paneList.map((p) => [p.id, treeOf(p.pid, rows)]))
        const inPanes = new Set([...trees.values()].flat())
        const selfTree = treeOf(deps.self(), rows).filter((p) => !inPanes.has(p))

        // Leftovers: forget what stopped, remember what is new.
        refresh(tracked, rows, now, deps.labelOf)
        const found = findNew(rows, paneList, tracked)
        const want = [...new Set(found.flatMap((f) => [...(f.needsArgs ? [f.pid] : []), ...(f.starter !== null ? [f.starter] : [])]))]
        const args = want.length ? argsByPid((await deps.args(want)) ?? []) : new Map<number, string>()
        admit(tracked, found, rows, args, now, (id) => deps.labelOf(id) ?? id)
        for (const k of kept) if (!tracked.has(k)) kept.delete(k)

        // One lsof for everything counted.
        const pids = [...new Set([...inPanes, ...selfTree, ...[...tracked.values()].map((t) => t.pid)])]
        const lsofOut = await deps.lsof(pids)
        const fds = lsofOut ? parseLsof(lsofOut) : null
        const sum = (list: number[]): number | null => (fds ? list.reduce((n, p) => n + (fds.get(p) ?? 0), 0) : null)

        const next: Record<string, PaneCounts> = {}
        paneFds = 0
        for (const p of paneList) {
          const tree = trees.get(p.id) ?? []
          const s: PaneSample = { procs: tree.length, fds: sum(tree) }
          const h = addSample(history.get(p.id) ?? [], s)
          history.set(p.id, h)
          paneFds += s.fds ?? 0
          next[p.id] = {
            ...s,
            climbing: climbing(h),
            top: topNames(tree.map((pid) => baseName(byPid.get(pid)?.comm ?? '')).filter(Boolean)),
          }
          if (next[p.id]!.climbing && !panes[p.id]?.climbing) {
            log.warn('files-climbing', { pane: p.id, why: next[p.id]!.climbing, procs: s.procs, fds: s.fds, top: next[p.id]!.top })
          }
        }
        for (const id of history.keys()) if (!next[id]) history.delete(id)
        panes = next
        self = { procs: selfTree.length, fds: sum(selfTree) }

        const openPanes = new Set(paneList.map((p) => p.id))
        const wasLeft = leftovers.reduce((n, g) => n + g.count, 0)
        leftovers = groupLeftovers(tracked, rows, openPanes, kept, fds ?? new Map(), now)
        const nowLeft = leftovers.reduce((n, g) => n + g.count, 0)
        if (nowLeft > wasLeft) {
          log.warn('files-leftovers', { groups: leftovers.map((g) => ({ pane: g.paneId, count: g.count, names: g.byName, why: g.reasons })) })
        }
        scanMs = Math.round(deps.clock() - t0)
        if (scanMs > 1_000) log.warn('files-scan-slow', { ms: scanMs, pids: pids.length })
        host.push()
      } finally {
        scanning = false
      }
    })()
  }

  const writeLog = (): void => {
    if (max <= 0) return
    loggedAt = deps.steady()
    const top = Object.entries(panes)
      .filter(([, p]) => p.fds !== null)
      .sort((a, b) => (b[1].fds ?? 0) - (a[1].fds ?? 0))
      .slice(0, 3)
      .map(([id, p]) => ({ pane: deps.labelOf(id)?.split(' ')[0] ?? id, fds: p.fds ?? 0, procs: p.procs }))
    deps.writeLog(logLine({ now: deps.now(), open, max, self: self?.fds ?? null, top }))
  }

  /** The leftovers END ALL may take for a pane, as they stand. */
  const targetsOf = (paneId: string): Tracked[] => {
    const byPid = new Map(rows.map((r) => [r.pid, r]))
    const openPanes = new Set(deps.panes().map((p) => p.id))
    const now = deps.now()
    return [...tracked.entries()]
      .filter(([k, t]) => t.paneId === paneId && !kept.has(k) && leftoverReason(t, byPid.get(t.pid), openPanes, now) !== null)
      .map(([, t]) => t)
  }

  /**
   * END ALL: each leftover checked on a fresh list (same PID, same start time,
   * yours, not harNES, not a pane's own process), SIGTERM; after the grace,
   * checked again, SIGKILL to what still runs. Never by name, never on its own.
   */
  const end = async (paneId: unknown): Promise<EndResult> => {
    if (typeof paneId !== 'string') return { ok: false, ended: 0, why: 'Nothing to end.' }
    if (demo) {
      log.info('files-end', { pane: paneId, demo: true })
      return { ok: true, ended: 0, why: 'Demo board: nothing was ended.' }
    }
    const targets = targetsOf(paneId)
    if (targets.length === 0) return { ok: false, ended: 0, why: 'Nothing left to end.' }
    const fresh = await deps.table()
    if (!fresh) return { ok: false, ended: 0, why: 'Could not read the process list.' }
    const freshRows = parsePsStart(fresh)
    const byPid = new Map(freshRows.map((r) => [r.pid, r]))
    const guard = new Set([...selfPids(deps.self(), byPid), ...deps.panes().map((p) => p.pid)])
    const uid = deps.uid()
    const first = verifiedPids(targets, freshRows, uid, guard)
    let termed = 0
    for (const pid of first) {
      try {
        deps.kill(pid, 'SIGTERM')
        termed++
      } catch {
        // Gone between the list and the signal.
      }
    }
    await deps.wait(END_GRACE_MS)
    const after = await deps.table()
    let killed = 0
    if (after) {
      const still = verifiedPids(targets.filter((t) => first.includes(t.pid)), parsePsStart(after), uid, guard)
      for (const pid of still) {
        try {
          deps.kill(pid, 'SIGKILL')
          killed++
        } catch {
          // Gone.
        }
      }
    }
    log.info('files-end', { pane: paneId, targets: targets.length, verified: first.length, termed, killed })
    for (const t of targets) if (first.includes(t.pid)) tracked.delete(trackKey(t))
    leftovers = leftovers.filter((g) => g.paneId !== paneId)
    scannedAt = 0
    host.push()
    if (first.length === 0) return { ok: false, ended: 0, why: 'They had already stopped.' }
    return { ok: true, ended: termed }
  }

  const keep = (paneId: unknown): void => {
    if (typeof paneId !== 'string') return
    const targets = targetsOf(paneId)
    for (const t of targets) kept.add(trackKey(t))
    log.info('files-keep', { pane: paneId, count: targets.length })
    leftovers = leftovers.filter((g) => g.paneId !== paneId)
    host.push()
  }

  return {
    snapshot: view,
    persist: (): Saved => ({
      tracked: [...tracked.values()].sort((a, b) => b.firstSeen - a.firstSeen).slice(0, SAVE_MAX),
      kept: [...kept].slice(-SAVE_MAX),
    }),
    loaded: (saved) => {
      const s = (saved ?? {}) as Saved
      for (const t of Array.isArray(s.tracked) ? s.tracked : []) {
        if (t && typeof t.pid === 'number' && typeof t.start === 'string' && typeof t.paneId === 'string') tracked.set(trackKey(t), t)
      }
      for (const k of Array.isArray(s.kept) ? s.kept : []) if (typeof k === 'string') kept.add(k)
    },
    demo: (now) => {
      demo = demoFiles(process.env['HARNES_DEMO_MAC'], now)
    },
    ipc: (ipc) => {
      ipc.handle(FILES_CH.filesEnd, (_e, paneId: unknown) => end(paneId))
      ipc.handle(FILES_CH.filesKeep, (_e, paneId: unknown) => keep(paneId))
    },
    tick: () => {
      if (demo) return
      const now = deps.steady()
      if (now - sampledAt >= every()) sample()
      if (now - scannedAt >= (level === 'normal' ? SCAN_MS : SCAN_FAST_MS)) scan()
      if (sampledAt > 0 && now - loggedAt >= LOG_MS) writeLog()
    },
  }
}

export const filesMain: MainFeature = {
  key: FILES_KEY,
  start: (host) => startFiles(host),
}


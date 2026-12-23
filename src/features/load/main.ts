/**
 * THE MAC TILE in main. What it costs:
 *  - the tile: the kernel's processor counters every CPU_SAMPLE_MS, which
 *    starts no process, and one `sysctl` a minute, shared with the open-file
 *    count (kernel.ts);
 *  - the panel, only while it is open: the process list the quest checks share
 *    (main/liveness) every LIST_MS, `top` once a minute for memory, the real
 *    names in the row you opened, and `tmutil` while a backup seems to run.
 * Nothing here overlaps itself, and a slow answer is waited for rather than
 * given up on: the panel matters most when the Mac is slowest.
 *
 * STOP sends SIGTERM to one process a pane started and to what it started in
 * turn, after checking again, on a fresh process list, that it is still that
 * process (pid, start time and name), still under that pane, yours, and not harNES. Every STOP is logged.
 */

import { execFile } from 'node:child_process'
import os from 'node:os'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { procSnapshots } from '../../main/liveness'
import { log } from '../../main/log'
import { ptyPid } from '../../main/pty'
import { PS_UTC } from '@core/procStart'
import { steadyNow } from '@core/steadyClock'
import { LOAD_KEY, ownerOf, parsePs, sameProcess, selfPids, shortCommand, treeOf, type PaneProc, type PsRow } from './core'
import { demoMac } from './demo'
import type { FilesLevel } from './files'
import { filesLevel, percent } from './files'
import { LOAD_CH, type StopResult } from './ipc'
import { kernel, type KernelReader } from './kernel'
import {
  BACKUP_FLOOR, CPU_SAMPLE_MS, CPU_WINDOW_MS, SHORT_WINDOW_MS, addCpu, cpuAt, cpuShareOver, macState, parseTopMem, shortBy, sightings, stepCpu, stepMem, usage,
  type CpuPoint, type CpuState, type LoadView, type MacPanel, type MemReading, type MemState, type ProcList, type Sighting, type SortBy,
} from './mac'

/** The memory and file readings behind the tile are asked for this often... */
export const KERNEL_MS = 60_000
/** A reading this old is taken again: just under the minute, so a tick that lands early does not wait another. */
const KERNEL_SLACK_MS = KERNEL_MS - 5_000
/** ...and this often while the panel is open. */
const KERNEL_OPEN_MS = 5_000
/** The panel's list is taken this often while it is open. */
export const LIST_MS = 3_000
/** The list covers about this much time, so its numbers can be read. */
export const LIST_WINDOW_MS = 12_000
/** The first list may be compared with one the board took up to this long ago. */
const BASELINE_MS = 120_000
/** Two lists closer than this say too little. */
const LIST_LEAST_MS = 1_200
/** Every process's memory, this often while the panel is open. */
export const MEM_MS = 60_000
/** A count from the last time the panel was open still stands for this long. */
const MEM_STALE_MS = 10 * 60_000
const BACKUP_MS = 15_000
/** The panel says it is open this often; past this without a word, sampling stops. */
const WATCH_MS = 6_000

export interface LoadDeps {
  /** The kernel's processor counters, all cores together. */
  cpu(): { busy: number; total: number }
  cores(): number
  /** The wall clock, for a time that is shown. */
  now(): number
  /** core/steadyClock, for "how long since": a Mac's clock set back must not stop anything. */
  steady(): number
  mono(): number
  kernel: KernelReader
  /** The shared process list, no older than this. */
  list(maxAgeMs: number): Promise<ProcList | null>
  /** The newest one anybody took, however old. */
  latest(): ProcList | null
  /** `top -l 1 -stats pid,mem` lines, or null. */
  top(): Promise<string[] | null>
  /** STOP's own fresh look (core.ts parsePs), or null. */
  table(): Promise<string[] | null>
  /** `ps -o pid=,comm= -p ...` lines for these pids, or null. */
  comms(pids: number[]): Promise<string[] | null>
  /** `ps -o pid=,args= -p ...` lines for these pids, or null. */
  args(pids: number[]): Promise<string[] | null>
  /** `tmutil status`, or null. */
  backup(): Promise<string | null>
  /** The panes' own processes. */
  panes(): PaneProc[]
  uid(): number
  self(): number
  kill(pid: number, signal: NodeJS.Signals): void
  openActivityMonitor(): void
  openBackupSettings(): void
}

/** Never throws. The limits are long on purpose: see the head of this file. */
function run(cmd: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...PS_UTC } }, (err, stdout) => resolve(err ? null : stdout))
    } catch {
      resolve(null)
    }
  })
}
const PS_MS = 20_000
const lines = (s: string | null): string[] | null => (s === null ? null : s.split('\n'))

function realDeps(host: MainHost): LoadDeps {
  return {
    cpu: () => {
      let busy = 0
      let total = 0
      for (const { times: t } of os.cpus()) {
        const b = t.user + t.nice + t.sys + t.irq
        busy += b
        total += b + t.idle
      }
      return { busy, total }
    },
    cores: () => os.cpus().length,
    now: () => Date.now(),
    steady: steadyNow,
    mono: () => performance.now(),
    kernel,
    list: (maxAgeMs) => procSnapshots.take(maxAgeMs),
    latest: () => procSnapshots.latest(),
    top: async () => lines(await run('/usr/bin/top', ['-l', '1', '-stats', 'pid,mem'], 120_000)),
    table: async () => lines(await run('/bin/ps', ['-axo', 'pid=,ppid=,uid=,pcpu=,lstart=,comm='], PS_MS)),
    comms: async (pids) => (pids.length ? lines(await run('/bin/ps', ['-o', 'pid=,comm=', '-p', pids.join(',')], PS_MS)) : []),
    args: async (pids) => (pids.length ? lines(await run('/bin/ps', ['-ww', '-o', 'pid=,args=', '-p', pids.join(',')], PS_MS)) : []),
    backup: () => run('/usr/bin/tmutil', ['status'], PS_MS),
    panes: () =>
      [...host.panes.values()].flatMap((p) => {
        const pid = p.demo ? null : ptyPid(p.id)
        return pid ? [{ id: p.id, pid, kind: p.kind, running: p.running }] : []
      }),
    uid: () => (typeof process.getuid === 'function' ? process.getuid() : -1),
    self: () => process.pid,
    kill: (pid, signal) => process.kill(pid, signal),
    openActivityMonitor: () => {
      execFile('/usr/bin/open', ['/System/Applications/Utilities/Activity Monitor.app'], () => {})
    },
    openBackupSettings: () => {
      execFile('/usr/bin/open', ['x-apple.systempreferences:com.apple.Time-Machine-Settings.extension'], () => {})
    },
  }
}

/** pid → the rest of its line, from `ps -o pid=,X=` output. */
function byPidLines(ls: readonly string[]): Map<number, string> {
  const out = new Map<number, string>()
  for (const line of ls) {
    const m = /^\s*(\d+)\s+(.*?)\s*$/.exec(line)
    if (m) out.set(Number(m[1]), m[2]!)
  }
  return out
}

const isSort = (x: unknown): x is SortBy => x === 'cpu' || x === 'mem' || x === 'files'

export function startLoad(host: MainHost, depsIn?: LoadDeps): FeatureHandle {
  const deps = depsIn ?? realDeps(host)
  const cores = Math.max(1, deps.cores())

  let ring: CpuPoint[] = []
  let cpuAtMs = -Infinity
  let cpu: CpuState | null = null
  /** When it became overloaded, by the wall clock, to be shown. */
  let overAt: number | null = null
  let kernelAt = -Infinity
  let mem: MemReading | null = null
  let memState: MemState | null = null
  let memStepAt: number | null = null
  let files: FilesLevel = 'normal'
  let word = ''

  // The panel: open until watchUntil, and what it is showing.
  let watchUntil = 0
  let openKey: string | null = null
  let sort: SortBy = 'cpu'
  let lists: ProcList[] = []
  let caught: Sighting[] = []
  let listing = false
  let listedAt = -Infinity
  let panel: MacPanel | null = null
  let memByPid: Map<number, number> | null = null
  let memCountedAt = -Infinity
  let memAskedAt = -Infinity
  let counting = false
  let backingUp = false
  let backupAt = -Infinity
  let asking = false
  /** Real names and command lines, by pid and birth, so a reused pid never answers for the last one. */
  const known = new Map<string, { name: string; command: string }>()
  let naming = false

  let demo: ReturnType<typeof demoMac> | null = null

  const watching = (): boolean => deps.steady() < watchUntil

  const readCpu = (): CpuPoint => {
    const p = { t: deps.mono(), ...deps.cpu() }
    ring = addCpu(ring, p)
    return p
  }

  const view = (): LoadView => {
    if (demo) return demo.view(watching(), sort, openKey)
    const level = cpu?.level ?? 'ok'
    const m = memState?.level ?? 'ok'
    return {
      state: macState(level, m, files),
      cpuLevel: level,
      memLevel: m,
      overSince: overAt,
      cores,
      mem,
      panel: watching() ? panel : null,
    }
  }

  const readKernel = (maxAge: number): void => {
    kernelAt = deps.mono()
    void deps.kernel.take(maxAge).then((r) => {
      if (!r) return
      if (r.mem) {
        mem = r.mem
        // While the panel is open the readings come fast: a warning still has to last a minute, critical counts at once.
        if (memStepAt === null || deps.mono() - memStepAt >= KERNEL_SLACK_MS || r.mem.pressure >= 4) {
          memStepAt = deps.mono()
          memState = stepMem(memState, r.mem.pressure)
        }
      }
      if (r.files) files = filesLevel(percent(r.files.open, r.files.max))
      settle()
    })
  }

  /** Tells the window when the tile's word moved, or while somebody is looking at the panel. */
  const settle = (): void => {
    const v = view().state
    const next = `${v.word}/${v.tone}`
    if (next !== word) {
      log.info('mac-state', { word: v.word, tone: v.tone, was: word || null, share: Math.round((cpuShareOver(ring, CPU_WINDOW_MS) ?? 0) * 100), pressure: mem?.pressure ?? null })
      word = next
      host.push()
    } else if (watching()) host.push()
  }

  const keyOf = (pid: number, l: ProcList): string => `${pid}@${l.rows.get(pid)?.birth ?? '?'}`

  const build = (): void => {
    const to = lists[lists.length - 1]
    if (!to) return
    // The oldest list inside the window, or the one before it.
    const from = [...lists].slice(0, -1).filter((l) => to.mono - l.mono >= LIST_LEAST_MS)
    const base = from.find((l) => to.mono - l.mono <= LIST_WINDOW_MS) ?? from[from.length - 1]
    if (!base) return
    const a = cpuAt(ring, base.mono)
    const b = cpuAt(ring, to.mono)
    if (!a || !b || b.total <= a.total) return
    const names = new Map<number, { name: string; command: string }>()
    for (const pid of to.rows.keys()) {
      const k = known.get(keyOf(pid, to))
      if (k) names.set(pid, k)
    }
    const u = usage({ from: base, to, cpu: { busy: b.busy - a.busy, total: b.total - a.total }, mem: memByPid, panes: deps.panes(), self: deps.self(), uid: deps.uid(), sort, known: names })
    panel = { ...u, backingUp, short: shortBy(caught) }
  }

  /** The opened row's real names, once each: STOP is offered by them and checked against them. */
  const nameOpened = async (): Promise<void> => {
    const to = lists[lists.length - 1]
    const row = panel?.rows.find((r) => r.key === openKey)
    if (!to || !row || row.kind !== 'pane' || naming) return
    const pids = row.top.map((p) => p.pid).filter((p) => !known.has(keyOf(p, to)))
    if (pids.length === 0) return
    naming = true
    try {
      const [c, a] = await Promise.all([deps.comms(pids), deps.args(pids)])
      if (!c) return
      const comm = byPidLines(c)
      const args = byPidLines(a ?? [])
      if (known.size > 500) known.clear()
      for (const pid of pids) {
        const path = comm.get(pid)
        if (!path) continue
        const name = path.split('/').pop() || path
        known.set(keyOf(pid, to), { name, command: shortCommand(args.get(pid) ?? '') || name })
      }
      build()
      if (watching()) host.push()
    } finally {
      naming = false
    }
  }

  const takeList = (): void => {
    if (listing) return
    listing = true
    listedAt = deps.mono()
    void (async () => {
      try {
        const l = await deps.list(LIST_LEAST_MS)
        // The counters must reach past the list's own moment.
        readCpu()
        if (!l || !watching() || lists[lists.length - 1] === l) return
        const before = lists[lists.length - 1]
        // Only lists taken close together tell a short program from one that simply ended.
        if (before && l.mono - before.mono <= 3 * LIST_MS) caught.push(...sightings(before, l, deps.panes(), deps.self()))
        caught = caught.filter((c) => l.mono - c.t <= SHORT_WINDOW_MS)
        lists = [...lists.filter((x) => l.mono - x.mono <= BASELINE_MS), l].slice(-8)
        build()
        host.push()
        await nameOpened()
      } finally {
        listing = false
      }
    })()
  }

  const countMem = (): void => {
    if (counting) return
    counting = true
    memAskedAt = deps.mono()
    void deps.top().then((ls) => {
      counting = false
      const m = ls ? parseTopMem(ls) : null
      if (!m) return log.once('warn', 'mac-top-failed', 'mac-top-failed', {})
      memByPid = m
      memCountedAt = deps.mono()
      build()
      if (watching()) host.push()
    })
  }

  /** Asked only while the list shows a backup at work: the word is tmutil's, never a guess from the processor. */
  const askBackup = (): void => {
    if (asking) return
    asking = true
    backupAt = deps.mono()
    void deps.backup().then((out) => {
      asking = false
      backingUp = out !== null && /\bRunning = 1;/.test(out)
      if (panel) panel = { ...panel, backingUp }
      if (watching()) host.push()
    })
  }

  const stop = async (pid: unknown, name: unknown, birth: unknown): Promise<StopResult> => {
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 1 || typeof name !== 'string' || typeof birth !== 'number') {
      return { ok: false, why: 'Nothing to stop.' }
    }
    if (demo) {
      log.info('load-stop', { pid, name, demo: true })
      return { ok: true, why: 'Demo board: nothing was stopped.' }
    }
    const table = await deps.table()
    if (!table) return { ok: false, why: 'Could not read the process list.' }
    const rows = parsePs(table)
    const byPid = new Map(rows.map((r) => [r.pid, r]))
    const row = byPid.get(pid)
    if (!row || !sameProcess(row, name, birth)) return { ok: false, why: 'It has already stopped.' }
    const panes = deps.panes()
    const owner = ownerOf(pid, byPid, panes)
    const self = selfPids(deps.self(), byPid)
    const uid = deps.uid()
    if (!owner || owner.role !== 'child') return { ok: false, why: 'Not something a pane started.' }
    if (row.uid !== uid) return { ok: false, why: 'Not yours to stop.' }
    if (self.has(pid)) return { ok: false, why: 'That is harNES.' }
    // What it started, at any depth, leaves first; never a pane's own process,
    // harNES, or anything that is not yours.
    const roots = new Set(panes.map((p) => p.pid))
    const tree = treeOf(pid, rows).filter((p) => !roots.has(p) && !self.has(p) && (byPid.get(p) as PsRow | undefined)?.uid === uid)
    let sent = 0
    for (const p of tree) {
      try {
        deps.kill(p, 'SIGTERM')
        sent++
      } catch {
        // Gone between the list and the signal: nothing to do.
      }
    }
    log.info('load-stop', { pid, name, pane: owner.paneId, cpu: Math.round(row.cpu), signalled: sent, tree: tree.length })
    listedAt = -Infinity
    host.push()
    return sent > 0 ? { ok: true } : { ok: false, why: 'It has already stopped.' }
  }

  return {
    snapshot: view,
    demo: () => {
      demo = demoMac(process.env['HARNES_DEMO_MAC'])
    },
    ipc: (ipc) => {
      ipc.handle(LOAD_CH.loadWatch, (_e, on: unknown, key: unknown, by: unknown) => {
        const was = watching()
        watchUntil = on === true ? deps.steady() + WATCH_MS : 0
        const nextKey = typeof key === 'string' ? key : null
        const nextSort = isSort(by) ? by : 'cpu'
        const moved = nextKey !== openKey || nextSort !== sort
        openKey = nextKey
        sort = nextSort
        if (demo) return host.push()
        if (on === true && !was) {
          panel = null
          caught = []
          backingUp = false
          backupAt = -Infinity
          // A list the board already took is a start: the first answer then comes with the next one.
          const base = deps.latest()
          lists = base && deps.mono() - base.mono <= BASELINE_MS ? [base] : []
          if (deps.mono() - memCountedAt > MEM_STALE_MS) memByPid = null
          readCpu()
          takeList()
          readKernel(KERNEL_OPEN_MS - 1_000)
        } else if (on === true && moved) {
          build()
          void nameOpened()
        }
        if (was !== watching() || moved) host.push()
      })
      ipc.handle(LOAD_CH.loadStop, (_e, pid: unknown, name: unknown, birth: unknown) => stop(pid, name, birth))
      ipc.handle(LOAD_CH.loadActivityMonitor, () => {
        log.info('load-activity-monitor', {})
        deps.openActivityMonitor()
      })
      ipc.handle(LOAD_CH.loadBackupSettings, () => {
        log.info('load-backup-settings', {})
        deps.openBackupSettings()
      })
    },
    tick: () => {
      if (demo) return
      const m = deps.mono()
      if (m - cpuAtMs >= CPU_SAMPLE_MS) {
        cpuAtMs = m
        readCpu()
        const was = cpu?.level
        cpu = stepCpu(cpu, cpuShareOver(ring, CPU_WINDOW_MS), deps.steady())
        if (cpu?.level !== was) overAt = cpu?.level === 'over' ? deps.now() : null
        settle()
      }
      const open = watching()
      if (m - kernelAt >= (open ? KERNEL_OPEN_MS : KERNEL_MS)) readKernel(open ? KERNEL_OPEN_MS - 1_000 : KERNEL_SLACK_MS)
      if (!open) return
      // Until there are two lists to compare, the second is taken as soon as it can say something.
      if (m - listedAt >= (panel ? LIST_MS : LIST_LEAST_MS)) takeList()
      if (m - memAskedAt >= MEM_MS) countMem()
      const b = panel?.rows.find((r) => r.kind === 'backup')
      if (b && b.cpu >= BACKUP_FLOOR && m - backupAt >= BACKUP_MS) askBackup()
    },
  }
}

export const loadMain: MainFeature = {
  key: LOAD_KEY,
  start: (host) => startLoad(host),
}

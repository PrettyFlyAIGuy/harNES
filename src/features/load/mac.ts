/**
 * IS YOUR MAC ALL RIGHT, AND IF NOT, WHAT IS CAUSING IT? The one question the
 * MAC tile and its panel answer. Pure: main measures, this decides.
 *
 * IT REPLACED TWO TILES. LOAD said "40×", the load average over the
 * cores, which nobody could read as good or bad; FILE LIMIT kept a place on the
 * bar to say "4%", nothing wrong. Now one tile says it in words: OK, BUSY,
 * OVERLOADED, LOW MEMORY or FILES FILLING UP.
 *
 * WHAT DECIDES IT, each measured, never guessed:
 *  - PROCESSOR: the share of all cores in use, averaged over a minute, from the
 *    kernel's own counters (os.cpus, no process started). BUSY from 85%, until
 *    it is under 70%. OVERLOADED from 95%, once that has lasted three
 *    minutes, until it is under 85%.
 *  - MEMORY: macOS's own pressure level (normal, warning, critical), not the
 *    share used: a healthy Mac fills its memory on purpose.
 *  - OPEN FILES: the share of the system's limit, files.ts's 50% and 75%.
 *
 * IT DOES NOT FLICKER. Besides the two lines each state has, a change must
 * last: 30 seconds to say BUSY, three minutes to say OVERLOADED, one minute to
 * calm down. A build that fills the processor for a minute is a busy minute.
 *
 * WHY THE SHARE, AND NO NUMBER FOR HOW SLOW THINGS ARE (all measured
 * 2026-12-21). The load average stood at 520 on ten cores while a timed job
 * took ten times as long as it should, and at 170 while one took no longer at
 * all. Timing a small calculation often enough to trust cost over a percent of
 * a core; cheaply enough, it was wrong by up to three times either way. The
 * share tracked the same job: about 1.2 times as long at 74%, twice at 90%,
 * three to four times at 97% and up. So the tile goes by that, and says "slow",
 * not how slow.
 */

import type { FilesLevel } from './files'
import { selfPids, type PaneProc, type ProcRole } from './core'

/** A process list as main/liveness takes it, with the two columns this reads: whose it is, and the processor time it has used. */
export interface ProcList {
  wall: number
  mono: number
  rows: Map<number, { ppid: number; birth: number | null; command: string; uid?: number; cpuMs?: number }>
}

// --- the processor over time ---------------------------------------------------

/** The kernel's counters are read this often (no process is started). */
export const CPU_SAMPLE_MS = 5_000
/** The tile judges the processor over this long. */
export const CPU_WINDOW_MS = 60_000
/** Readings kept: enough to line up with a process list two minutes old. */
export const CPU_KEEP_MS = 150_000
/** Less than this between the first reading and the last says nothing yet. */
export const CPU_LEAST_MS = 9_000

/** The processor's counters at one moment: ms of core time, all cores together. */
export interface CpuPoint {
  /** Monotonic ms. */
  t: number
  busy: number
  total: number
}

/** The readings with this one added. A gap (sleep) or counters that ran backwards start again. */
export function addCpu(ring: readonly CpuPoint[], p: CpuPoint): CpuPoint[] {
  const last = ring[ring.length - 1]
  if (last && (p.t - last.t > 6 * CPU_SAMPLE_MS || p.total < last.total || p.busy < last.busy)) return [p]
  if (last && p.t <= last.t) return [...ring]
  return [...ring.filter((x) => p.t - x.t <= CPU_KEEP_MS), p]
}

/** The counters at a moment between two readings; null outside what is kept. */
export function cpuAt(ring: readonly CpuPoint[], t: number): CpuPoint | null {
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (!first || !last || t < first.t || t > last.t) return null
  let i = ring.length - 1
  while (i > 0 && ring[i - 1]!.t >= t) i--
  const b = ring[i]!
  const a = ring[i - 1]
  if (!a || b.t === t) return b
  const f = (t - a.t) / (b.t - a.t)
  return { t, busy: a.busy + (b.busy - a.busy) * f, total: a.total + (b.total - a.total) * f }
}

/** The share of the processor in use over the last `ms`, 0 to 1; null with too little to go on. */
export function cpuShareOver(ring: readonly CpuPoint[], ms: number, least = CPU_LEAST_MS): number | null {
  const last = ring[ring.length - 1]
  if (!last) return null
  const from = ring.find((p) => last.t - p.t <= ms)
  if (!from || last.t - from.t < least || last.total <= from.total) return null
  return Math.min(1, Math.max(0, (last.busy - from.busy) / (last.total - from.total)))
}

// --- the tile's word -------------------------------------------------------------

export const BUSY_ENTER = 0.85
export const BUSY_LEAVE = 0.7
export const OVER_ENTER = 0.95
export const OVER_LEAVE = 0.85
export const BUSY_HOLD_MS = 30_000
export const OVER_HOLD_MS = 180_000
export const CALM_HOLD_MS = 60_000

export type CpuLevel = 'ok' | 'busy' | 'over'
const RANK: Record<CpuLevel, number> = { ok: 0, busy: 1, over: 2 }

export interface CpuState {
  level: CpuLevel
  /** When this level began, ms. */
  since: number
  /** A change that has not lasted long enough yet. */
  pending: { up: boolean; since: number } | null
}

/** What the reading alone says, given where the state stands (each state has a line to enter and a lower one to leave). */
export function cpuWants(level: CpuLevel, share: number): CpuLevel {
  if (share >= (level === 'over' ? OVER_LEAVE : OVER_ENTER)) return 'over'
  if (share >= (level === 'ok' ? BUSY_ENTER : BUSY_LEAVE)) return 'busy'
  return 'ok'
}

/** The state after a reading. A change must last: see the head of this file. */
export function stepCpu(s: CpuState | null, share: number | null, now: number): CpuState | null {
  if (share === null) return s
  s ??= { level: 'ok', since: now, pending: null }
  const want = cpuWants(s.level, share)
  if (want === s.level) return s.pending ? { ...s, pending: null } : s
  const up = RANK[want] > RANK[s.level]
  const since = s.pending?.up === up ? s.pending.since : now
  const held = now - since
  if (!up) return held >= CALM_HOLD_MS ? { level: want, since: now, pending: null } : { ...s, pending: { up, since } }
  if (want === 'over' && held >= OVER_HOLD_MS) return { level: 'over', since: now, pending: null }
  // On the way to OVERLOADED it is BUSY first, and the three minutes keep counting.
  if (s.level === 'ok' && held >= BUSY_HOLD_MS) return { level: 'busy', since: now, pending: want === 'over' ? { up, since } : null }
  return { ...s, pending: { up, since } }
}

/** macOS's memory pressure: 1 normal, 2 warning, 4 critical (kern.memorystatus_vm_pressure_level). */
export type MemLevel = 'ok' | 'warn' | 'over'

export interface MemState {
  level: MemLevel
  /** The last reading's own level: a warning counts from the second in a row, critical at once. */
  last: MemLevel
}

export function memLevelOf(pressure: number): MemLevel {
  return pressure >= 4 ? 'over' : pressure >= 2 ? 'warn' : 'ok'
}

export function stepMem(s: MemState | null, pressure: number): MemState {
  const now = memLevelOf(pressure)
  if (now === 'over' || s === null) return { level: now === 'warn' && s === null ? 'ok' : now, last: now }
  return { level: now === s.last ? now : s.level, last: now }
}

/** The tile's five words. `files` and `memory` come first when they are the worse news: a full file table freezes every app. */
export type MacWord = 'ok' | 'busy' | 'over' | 'memory' | 'files'
export type Tone = 'ok' | 'warn' | 'bad'

export interface MacState {
  word: MacWord
  tone: Tone
}

export function macState(cpu: CpuLevel, mem: MemLevel, files: FilesLevel): MacState {
  if (files === 'over') return { word: 'files', tone: 'bad' }
  if (mem === 'over') return { word: 'memory', tone: 'bad' }
  if (cpu === 'over') return { word: 'over', tone: 'bad' }
  if (files === 'warn') return { word: 'files', tone: 'warn' }
  if (mem === 'warn') return { word: 'memory', tone: 'warn' }
  if (cpu === 'busy') return { word: 'busy', tone: 'warn' }
  return { word: 'ok', tone: 'ok' }
}

export const TILE_WORDS: Record<MacWord, string> = {
  ok: 'OK',
  busy: 'BUSY',
  over: 'OVERLOADED',
  memory: 'LOW MEMORY',
  files: 'FILES FILLING UP',
}

/** The panel's first line, and the tile's tooltip. */
export const STATE_SENTENCES: Record<MacWord, string> = {
  ok: 'Your Mac has room to spare.',
  busy: 'Your Mac is working hard. Agents may be a little slow.',
  over: 'Your Mac has more work than it can keep up with, so everything is slow.',
  memory: 'Memory is running short. Apps may slow down or close.',
  files: 'Too many files are open. If the limit is reached, apps freeze.',
}

// --- the gauges --------------------------------------------------------------------

export type GaugeWord = 'FINE' | 'HIGH' | 'FULL'
export const WORD_TONE: Record<GaugeWord, Tone> = { FINE: 'ok', HIGH: 'warn', FULL: 'bad' }

/** The processor now. FULL only once the tile agrees it is overloaded: a full ten seconds is HIGH. */
export function cpuWord(share: number, level: CpuLevel): GaugeWord {
  if (share >= OVER_ENTER && level === 'over') return 'FULL'
  return share >= BUSY_ENTER ? 'HIGH' : 'FINE'
}
export const memWord = (l: MemLevel): GaugeWord => (l === 'over' ? 'FULL' : l === 'warn' ? 'HIGH' : 'FINE')
/** FULL is said only when it all but is: at 79% the word is HIGH, and its colour is already the alarm's. */
export const filesWord = (l: FilesLevel, pct: number): GaugeWord => (l === 'normal' ? 'FINE' : pct >= 95 ? 'FULL' : 'HIGH')
export const filesTone = (l: FilesLevel): Tone => (l === 'over' ? 'bad' : l === 'warn' ? 'warn' : 'ok')

export interface MemReading {
  /** Bytes in use, as Activity Monitor's "Memory Used" counts them: apps, wired and compressed. */
  used: number
  /** Bytes installed. */
  total: number
  pressure: number
}

/** The numbers asked of one `sysctl`, in this order: the open files and the memory together. */
export const KERNEL_KEYS = [
  'kern.num_files', 'kern.maxfiles', 'kern.memorystatus_vm_pressure_level', 'hw.memsize', 'hw.pagesize',
  'vm.page_pageable_internal_count', 'vm.page_purgeable_count', 'vm.page_wired_count', 'vm.compressor_bytes_used',
] as const

/**
 * `sysctl kern.num_files ...` lines, "key: value". Named, not by position: a key
 * this macOS does not have is left out of the output, and must not shift the rest.
 */
export function parseKernel(out: string): { files: { open: number; max: number } | null; mem: MemReading | null } {
  const v = new Map<string, number>()
  for (const line of out.split('\n')) {
    const m = /^([\w.]+):\s*(\d+)\s*$/.exec(line)
    if (m) v.set(m[1]!, Number(m[2]))
  }
  const [open, max, pressure, total, page, internal, purgeable, wired, compressed] = KERNEL_KEYS.map((k) => v.get(k))
  const files = open !== undefined && max !== undefined && max > 0 ? { open, max } : null
  const mem =
    pressure !== undefined && total && page && internal !== undefined && wired !== undefined && compressed !== undefined
      ? { used: Math.min(total, Math.max(0, internal - (purgeable ?? 0) + wired) * page + compressed), total, pressure }
      : null
  return { files, mem }
}

// --- who is using it -----------------------------------------------------------------

export type OwnerKind = 'pane' | 'self' | 'app' | 'program' | 'backup' | 'macos' | 'more' | 'untraced'

/** One program in an opened row. */
export interface ProgRow {
  pid: number
  /** When it started, epoch ms: STOP checks it again with the pid. */
  birth: number | null
  /** The program, as its file is named. */
  name: string
  /** Its command line, short; the name until it has been asked for. */
  command: string
  /** Share of the whole Mac's processor, percent. */
  cpu: number
  /** Bytes, or null when not counted yet. */
  mem: number | null
  role: ProcRole
  /** STOP is offered. Only once its real name has been read: main checks it again by that name. */
  stoppable: boolean
}

export interface UsageRow {
  key: string
  kind: OwnerKind
  paneId: string | null
  /** An app's or program's own name; the renderer names panes and the fixed rows. */
  name: string
  /** Share of the whole Mac's processor, percent, whole; the column adds up to the gauge. */
  cpu: number
  /** Something, but under half a percent. */
  trace: boolean
  mem: number | null
  procs: number
  /** Its largest programs, or for `more` the rows folded into it. */
  top: ProgRow[]
}

/** The executable in a command line. Paths may hold spaces, so an app's is cut at its first argument (" -" or " /"), anything else at the first space. */
export function programOf(command: string): string {
  const c = command.trim()
  if (/^\/[^\n]*?\.app\//.test(c)) return c.split(/ (?=-|\/)/)[0]!
  return c.split(/\s/)[0] ?? ''
}

const baseName = (p: string): string => p.split('/').pop() || p

/** The outermost app a path is inside: `/Applications/Google Chrome.app/...` is Google Chrome. macOS's own agents that happen to be apps are not. */
export function appOf(path: string): string | null {
  if (path.startsWith('/System/') && !path.startsWith('/System/Applications/')) return null
  return /^\/(?:[^/]+\/)*?([^/]+)\.app\//.exec(path)?.[1] ?? null
}

const BACKUP = /^(backupd(-helper)?|mds|mds_stores|mdworker(_shared)?|mdwrite|mdsync|mdbulkimport|Spotlight|corespotlightd|spotlightknowledged)$/
const SYSTEM_PATH = /^\/(System|usr\/libexec|usr\/sbin|sbin|Library\/Apple)\//
const TOOL_PATH = /^\/(usr\/bin|bin)\//

interface Owner {
  kind: OwnerKind
  key: string
  name: string
  paneId: string | null
  role: ProcRole
}

/**
 * WHOSE EACH PROCESS IS. A pane's comes first, at any depth: a browser an agent
 * opened is that pane's, not Chrome's. Then harNES's own, then the app it is
 * part of or was started by, then Time Machine and Spotlight, then macOS, and
 * last a program that belongs to none of them, under its own name.
 */
export function ownersOf(rows: ProcList['rows'], panes: readonly PaneProc[], self: number): Map<number, Owner> {
  const roots = new Map(panes.map((p) => [p.pid, p]))
  const out = new Map<number, Owner>()
  const alone = (command: string, uid: number | undefined): Owner => {
    const path = programOf(command)
    const name = baseName(path).replace(/^-/, '').replace(/^\((.*)\)$/, '$1') || 'unknown'
    const app = appOf(path)
    if (BACKUP.test(name)) return { kind: 'backup', key: 'backup', name: 'Time Machine and Spotlight', paneId: null, role: null }
    if (app) return { kind: 'app', key: `app:${app}`, name: app, paneId: null, role: null }
    // A tool in /usr/bin that you run is not macOS at work; the same tool run by the system is.
    if (SYSTEM_PATH.test(path) || (TOOL_PATH.test(path) && (uid ?? 0) < 500)) return { kind: 'macos', key: 'macos', name: 'The rest of macOS', paneId: null, role: null }
    return { kind: 'program', key: `prog:${name}`, name, paneId: null, role: null }
  }
  const of = (pid: number, seen: Set<number>): Owner | null => {
    const known = out.get(pid)
    if (known) return known
    const r = rows.get(pid)
    if (!r || seen.has(pid)) return null
    seen.add(pid)
    const root = roots.get(pid)
    let o: Owner
    if (root) o = { kind: 'pane', key: `pane:${root.id}`, name: '', paneId: root.id, role: root.kind === 'agent' ? 'agent' : 'shell' }
    else if (pid === self) o = { kind: 'self', key: 'self', name: 'harNES itself', paneId: null, role: 'self' }
    else {
      const up = r.ppid > 1 ? of(r.ppid, seen) : null
      const parentPane = roots.get(r.ppid)
      if (up?.kind === 'pane') {
        // An agent started inside a shell pane is that pane's agent. See core.ownerOf.
        o = { ...up, role: parentPane?.kind === 'shell' && parentPane.running ? 'agent' : 'child' }
      } else if (up?.kind === 'self') o = up
      else {
        const mine = alone(r.command, r.uid)
        o = mine.kind !== 'app' && up?.kind === 'app' ? up : mine
      }
    }
    out.set(pid, o)
    return o
  }
  for (const pid of rows.keys()) of(pid, new Set())
  return out
}

/** Whole numbers that add up to `total` and stay as close as they can to `xs`. */
export function wholeShares(xs: readonly number[], total: number): number[] {
  const out = xs.map(Math.floor)
  let left = Math.round(total) - out.reduce((a, b) => a + b, 0)
  const order = xs.map((x, i) => ({ i, f: x - Math.floor(x) })).sort((a, b) => b.f - a.f)
  for (const { i } of order) {
    if (left <= 0) break
    out[i]! += 1
    left--
  }
  return out
}

export interface UsageInput {
  from: ProcList
  to: ProcList
  /** What the whole Mac did between the two, from the kernel's counters. */
  cpu: { busy: number; total: number }
  /** Bytes by process, as Activity Monitor counts them; null until counted. */
  mem: ReadonlyMap<number, number> | null
  panes: readonly PaneProc[]
  self: number
  uid: number
  sort: SortBy
  /** Rows shown before the rest are folded. */
  limit?: number
  /** Real names and command lines read so far, by pid. */
  known?: ReadonlyMap<number, { name: string; command: string }>
}

export type SortBy = 'cpu' | 'mem' | 'files'
export const ROW_LIMIT = 8
export const TOP_LIMIT = 4

/**
 * THE LIST. Processor time comes from the difference between two process lists,
 * so it is what was used between them, not ps's own decaying average.
 *
 * WHAT NO LIST SHOWS IS ITS OWN ROW. A program that starts and ends between two
 * lists is in neither, and macOS does not list its own kernel. The kernel's
 * counters include both, so the difference is known exactly, and only whose it
 * was is not. It is shown as `untraced`, never spread over the others.
 */
export function usage(i: UsageInput): { share: number; rows: UsageRow[] } {
  const total = Math.max(1, i.cpu.total)
  const owners = ownersOf(i.to.rows, i.panes, i.self)
  const guard = selfPids(i.self, i.to.rows)
  const groups = new Map<string, { o: Owner; ms: number; mem: number; procs: ProgRow[] }>()
  let listed = 0
  for (const [pid, r] of i.to.rows) {
    const o = owners.get(pid)
    if (!o) continue
    const was = i.from.rows.get(pid)
    const same = was !== undefined && was.birth === r.birth
    // New since the first list: all its time. Older but missing from it: its time says nothing about this stretch.
    const fresh = r.birth !== null && r.birth >= i.from.wall - 2_000
    const ms = r.cpuMs === undefined ? 0 : same ? Math.max(0, r.cpuMs - (was.cpuMs ?? r.cpuMs)) : fresh ? r.cpuMs : 0
    listed += ms
    const g = groups.get(o.key) ?? { o, ms: 0, mem: 0, procs: [] }
    const mem = i.mem?.get(pid) ?? null
    const known = i.known?.get(pid)
    g.ms += ms
    g.mem += mem ?? 0
    g.procs.push({
      pid,
      birth: r.birth,
      name: known?.name ?? (baseName(programOf(r.command)) || 'unknown'),
      command: known?.command ?? '',
      cpu: ms,
      mem,
      role: o.role,
      stoppable: known !== undefined && r.birth !== null && o.role === 'child' && r.uid === i.uid && !guard.has(pid),
    })
    groups.set(o.key, g)
  }
  // The two are read moments apart, so the list can come out a little over: it is then cut to fit.
  const fit = listed > i.cpu.busy && listed > 0 ? i.cpu.busy / listed : 1
  const pct = (ms: number): number => (ms * fit * 100) / total
  const share = Math.min(1, i.cpu.busy / total)
  const bySize = (a: { cpu: number; mem: number | null }, b: { cpu: number; mem: number | null }): number =>
    i.sort === 'mem' ? (b.mem ?? 0) - (a.mem ?? 0) || b.cpu - a.cpu : b.cpu - a.cpu || (b.mem ?? 0) - (a.mem ?? 0)

  const all = [...groups.values()]
    .map((g) => ({ g, cpu: pct(g.ms), mem: i.mem ? g.mem : null }))
    .sort(bySize)
  const limit = i.limit ?? ROW_LIMIT
  // One row too many is shown rather than folded: "+1 MORE" saves nothing.
  const cut = all.length > limit + 1 ? limit : all.length
  const shown = all.slice(0, cut)
  const rest = all.slice(cut)
  const sum = (xs: typeof all, f: (x: (typeof all)[number]) => number): number => xs.reduce((n, x) => n + f(x), 0)
  const untraced = Math.max(0, share * 100 - pct(listed))

  const exact = [...shown.map((x) => x.cpu), ...(rest.length ? [sum(rest, (x) => x.cpu)] : []), untraced]
  const whole = wholeShares(exact, share * 100)
  const rows: UsageRow[] = shown.map((x, n) => ({
    key: x.g.o.key,
    kind: x.g.o.kind,
    paneId: x.g.o.paneId,
    name: x.g.o.name,
    cpu: whole[n]!,
    trace: whole[n] === 0 && x.cpu > 0.05,
    mem: x.mem,
    procs: x.g.procs.length,
    top: x.g.procs.map((p) => ({ ...p, cpu: pct(p.cpu) })).sort(bySize).slice(0, TOP_LIMIT),
  }))
  if (rest.length) {
    rows.push(moreRow(rest.map((x) => ({ name: x.g.o.name, paneId: x.g.o.paneId, cpu: x.cpu, mem: x.mem, procs: x.g.procs.length })), whole[shown.length]!, rest.length))
  }
  rows.push({ key: 'untraced', kind: 'untraced', paneId: null, name: '', cpu: whole[whole.length - 1]!, trace: false, mem: null, procs: 0, top: [] })
  return { share, rows }
}

// --- programs too short for the list -------------------------------------------------

/** One caught in the act: in one list, gone by the next. */
export interface Sighting {
  /** When, monotonic ms. */
  t: number
  key: string
  kind: OwnerKind
  paneId: string | null
  name: string
}

/** Who started most of them, when that is clear. */
export interface ShortBy {
  /** Caught in all, and by the one that started most of them. */
  seen: number
  count: number
  kind: OwnerKind
  paneId: string | null
  name: string
}

/** Older than this at a sighting, it was no short program. */
export const SHORT_MS = 3_000
/** Sightings are counted over this long. */
export const SHORT_WINDOW_MS = 30_000
/** Fewer than this, or less than half from one place, names nobody. */
export const SHORT_LEAST = 8

/**
 * THE SHORT PROGRAMS A LIST HAPPENED TO CATCH: just born in it, and gone from
 * the next. Each list is a random moment, so who started the ones caught says
 * who starts them, though not how much each used. harNES's own are left out:
 * the `ps` that made the list is always one.
 */
export function sightings(a: ProcList, b: ProcList, panes: readonly PaneProc[], self: number): Sighting[] {
  const gone = [...a.rows].filter(([pid, r]) => r.birth !== null && r.birth >= a.wall - SHORT_MS && b.rows.get(pid)?.birth !== r.birth)
  if (gone.length === 0) return []
  const owners = ownersOf(a.rows, panes, self)
  return gone.flatMap(([pid]) => {
    const o = owners.get(pid)
    return !o || o.kind === 'self' ? [] : [{ t: a.mono, key: o.key, kind: o.kind, paneId: o.paneId, name: o.name }]
  })
}

export function shortBy(seen: readonly Sighting[]): ShortBy | null {
  if (seen.length < SHORT_LEAST) return null
  const by = new Map<string, { s: Sighting; n: number }>()
  for (const s of seen) by.set(s.key, { s, n: (by.get(s.key)?.n ?? 0) + 1 })
  const top = [...by.values()].sort((x, y) => y.n - x.n)[0]!
  if (top.n * 2 < seen.length) return null
  return { seen: seen.length, count: top.n, kind: top.s.kind, paneId: top.s.paneId, name: top.s.name }
}

/** Several rows as one, "4 more", with the largest of them inside. */
function moreRow(of: ReadonlyArray<{ name: string; paneId: string | null; cpu: number; mem: number | null; procs: number }>, cpu: number, count: number): UsageRow {
  return {
    key: 'more', kind: 'more', paneId: null, name: String(count), cpu, trace: false,
    mem: of.some((x) => x.mem !== null) ? of.reduce((n, x) => n + (x.mem ?? 0), 0) : null,
    procs: of.reduce((n, x) => n + x.procs, 0),
    top: of.slice(0, TOP_LIMIT + 2).map((x) => ({ pid: 0, birth: null, name: x.name, command: x.paneId ?? '', cpu: x.cpu, mem: x.mem, role: null, stoppable: false })),
  }
}

/**
 * THE LIST CUT TO `limit` ROWS, for a window too low to show it all: the smallest
 * go into "n more" and their shares with them, so it still adds up. The row that
 * is open stays, and so does `untraced`.
 */
export function foldRows(rows: readonly UsageRow[], limit: number, openKey: string | null): UsageRow[] {
  const last = rows.filter((r) => r.kind === 'untraced')
  const more = rows.find((r) => r.kind === 'more')
  const named = rows.filter((r) => r.kind !== 'untraced' && r.kind !== 'more')
  if (named.length <= limit) return [...rows]
  const kept = named.filter((r, i) => i < limit || r.key === openKey)
  const cut = named.filter((r) => !kept.includes(r))
  if (cut.length === 0) return [...rows]
  const m = moreRow(cut, cut.reduce((n, r) => n + r.cpu, 0) + (more?.cpu ?? 0), cut.length + Number(more?.name ?? 0))
  if (more) {
    m.mem = m.mem === null && more.mem === null ? null : (m.mem ?? 0) + (more.mem ?? 0)
    m.procs += more.procs
    m.top = [...m.top, ...more.top].slice(0, TOP_LIMIT + 2)
  }
  return [...kept, m, ...last]
}

/** `top -l 1 -stats pid,mem` rows: each process's memory, as Activity Monitor's Memory column counts it. Null when it holds none. */
export function parseTopMem(lines: readonly string[]): Map<number, number> | null {
  const unit: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }
  const out = new Map<number, number>()
  for (const l of lines) {
    const m = /^\s*(\d+)[*+-]?\s+(\d+(?:\.\d+)?)([BKMGT])[+-]?\s*$/.exec(l)
    if (m) out.set(Number(m[1]), Number(m[2]) * unit[m[3]!]!)
  }
  return out.size > 0 ? out : null
}

/** "13 GB", "2.8 GB", "834 MB". */
export function formatMem(bytes: number): string {
  const gb = bytes / 1024 ** 3
  if (gb >= 9.95) return `${Math.round(gb)} GB`
  if (gb >= 0.995) return `${gb.toFixed(1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** What the row for the programs no list shows is called: with who starts most of them, if that fits its column whole. */
export function quickLabel(starter: string): string {
  const s = `Quick programs, mostly ${starter}`
  return s.length <= 28 ? s : 'Programs too quick to name'
}

export function formatShare(row: Pick<UsageRow, 'cpu' | 'trace'>): string {
  return row.trace ? '<1%' : `${row.cpu}%`
}

// --- what can I do -------------------------------------------------------------------

export const SUGGEST_MAX = 3
/** Time Machine is worth naming from this share of the processor. */
export const BACKUP_FLOOR = 3
/** An idle pane is worth naming after this long... */
export const IDLE_MS = 30 * 60_000
/** ...with this much of the processor or memory still held. */
export const IDLE_CPU = 3
export const IDLE_MEM = 2 * 1024 ** 3
/** One pane, or one app, using this much of the processor is worth naming. */
export const HEAVY_CPU = 25
/** Short programs are worth naming from this share of the processor. */
export const SHORT_CPU = 10
/** An app holding this share of the memory is worth naming while memory is short. */
export const HEAVY_MEM = 0.15

export interface Suggestion {
  id: string
  text: string
  /** What is left to say once its row is open. */
  openText?: string
  action: { kind: 'pane'; paneId: string; label: string } | { kind: 'row'; key: string; label: string } | { kind: 'backup'; label: string } | null
}

export interface PaneInfo {
  id: string
  /** "P7 MOONSTONE". */
  label: string
  /** Since when it has been idle, ms; null while it works or needs you, or when not known. */
  idleSince: number | null
}

const hoursWords = (ms: number): string => {
  const m = Math.floor(ms / 60_000)
  if (m < 90) return `${m} minutes`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`
}

/**
 * AT MOST THREE, only when something is wrong, and only what is true now.
 * Nothing useful to say is an empty list, never filler.
 */
export function suggest(i: {
  state: MacState
  rows: readonly UsageRow[]
  panes: readonly PaneInfo[]
  /** `tmutil status` says a backup is running now. */
  backingUp: boolean
  /** Browsers and media jobs that outlived what started them. See leftovers.ts. */
  leftovers: ReadonlyArray<{ paneId: string; paneLabel: string; paneOpen: boolean; count: number }>
  memTotal: number | null
  /** Who starts most of the programs too short to list, when that is clear. */
  short?: ShortBy | null
  /** Open files by pane, while files are the trouble. */
  files: Readonly<Record<string, { fds: number | null }>>
  now: number
}): Suggestion[] {
  if (i.state.word === 'ok') return []
  /** What following it could give back, in percent of what is short; the most useful come first. */
  const found: Array<Suggestion & { worth: number }> = []
  const said = new Set<string>()
  const pane = new Map(i.panes.map((p) => [p.id, p]))
  const slot = (label: string): string => label.split(' ')[0] ?? label
  const { word } = i.state

  for (const g of i.leftovers) {
    if (said.has(g.paneId)) continue
    said.add(g.paneId)
    const what = `${slot(g.paneLabel)} left ${g.count} ${g.count === 1 ? 'process' : 'processes'} running after the job ended.`
    found.push(
      g.paneOpen
        ? { worth: 200, id: `left:${g.paneId}`, text: `${what} End them in its quest log.`, action: { kind: 'pane', paneId: g.paneId, label: `GO TO ${slot(g.paneLabel)}` } }
        : { worth: 200, id: `left:${g.paneId}`, text: `${what} End them at the top of the quest log.`, action: null },
    )
  }
  if (word === 'files') {
    const top = Object.entries(i.files).filter(([, f]) => (f.fds ?? 0) > 0).sort((a, b) => (b[1].fds ?? 0) - (a[1].fds ?? 0))[0]
    const p = top ? pane.get(top[0]) : undefined
    if (top && p && !said.has(p.id)) {
      said.add(p.id)
      found.push({ worth: 100, id: `files:${p.id}`, text: `${p.label} holds ${Math.round(top[1].fds!).toLocaleString('en-US')} open files, the most of any pane.`, action: { kind: 'pane', paneId: p.id, label: `GO TO ${slot(p.label)}` } })
    }
  }
  // An idle pane is named for what is short now: the processor while it is busy, memory while that is.
  for (const r of i.rows) {
    const p = r.paneId ? pane.get(r.paneId) : undefined
    if (!p || said.has(p.id) || p.idleSince === null || i.now - p.idleSince < IDLE_MS || word === 'files') continue
    const holds = word === 'memory' ? (r.mem ?? 0) >= IDLE_MEM : r.cpu >= IDLE_CPU
    if (!holds) continue
    said.add(p.id)
    found.push({
      worth: word === 'memory' ? ((r.mem ?? 0) * 100) / (i.memTotal ?? Infinity) : r.cpu,
      id: `idle:${p.id}`,
      text: `${p.label} has been idle for ${hoursWords(i.now - p.idleSince)} but still ${word === 'memory' ? `holds ${formatMem(r.mem!)} of memory` : `runs ${r.procs} ${r.procs === 1 ? 'process' : 'processes'}`}.`,
      action: { kind: 'pane', paneId: p.id, label: `GO TO ${slot(p.label)}` },
    })
  }
  if (word === 'busy' || word === 'over') {
    for (const r of i.rows) {
      if (r.cpu < HEAVY_CPU || (r.kind !== 'pane' && r.kind !== 'app')) continue
      const p = r.paneId ? pane.get(r.paneId) : undefined
      if (p && !said.has(p.id)) {
        said.add(p.id)
        found.push({ worth: r.cpu, id: `heavy:${p.id}`, text: `${p.label} uses ${r.cpu}% of the processor. See which program it is.`, openText: `${p.label} uses ${r.cpu}% of the processor.`, action: { kind: 'row', key: r.key, label: 'SHOW' } })
      } else if (r.kind === 'app') {
        found.push({ worth: r.cpu, id: `heavy:${r.key}`, text: `${r.name} uses ${r.cpu}% of the processor. Quit it if you can spare it.`, action: null })
      }
    }
    const untraced = i.rows.find((r) => r.kind === 'untraced')?.cpu ?? 0
    const starter = i.short?.paneId ? pane.get(i.short.paneId) : undefined
    if (i.short && starter && untraced >= SHORT_CPU && !said.has(starter.id)) {
      said.add(starter.id)
      found.push({
        worth: (untraced * i.short.count) / i.short.seen,
        id: `short:${starter.id}`,
        text: `${starter.label} keeps starting short programs. Together such programs take up to ${untraced}% of the processor.`,
        action: { kind: 'pane', paneId: starter.id, label: `GO TO ${slot(starter.label)}` },
      })
    }
    const b = i.rows.find((r) => r.kind === 'backup')
    if (i.backingUp && b && b.cpu >= BACKUP_FLOOR) {
      found.push({ worth: b.cpu, id: 'backup', text: 'Time Machine is backing up. To stop it for now, click its menu bar icon, then Skip This Backup.', action: { kind: 'backup', label: 'SETTINGS' } })
    }
  }
  if (word === 'memory' && i.memTotal) {
    const r = [...i.rows].filter((x) => x.kind === 'app' && (x.mem ?? 0) >= HEAVY_MEM * i.memTotal!).sort((a, b) => (b.mem ?? 0) - (a.mem ?? 0))[0]
    if (r) found.push({ worth: (r.mem! * 100) / i.memTotal, id: `mem:${r.key}`, text: `${r.name} holds ${formatMem(r.mem!)} of memory, the most of any app. Quit it, or close some of its windows.`, action: null })
  }
  return found.sort((a, b) => b.worth - a.worth).slice(0, SUGGEST_MAX).map(({ worth: _worth, ...s }) => s)
}

// --- what the window reads -------------------------------------------------------------

export interface MacPanel {
  /** The processor's share over the same stretch the rows cover, 0 to 1. */
  share: number
  rows: UsageRow[]
  backingUp: boolean
  short: ShortBy | null
}

export interface LoadView {
  state: MacState
  cpuLevel: CpuLevel
  memLevel: MemLevel
  /** When it became overloaded, ms, while it is. */
  overSince: number | null
  cores: number
  mem: MemReading | null
  /** Only while the panel is open; null until the first list. */
  panel: MacPanel | null
}

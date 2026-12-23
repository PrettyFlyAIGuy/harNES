import { describe, expect, it } from 'vitest'
import type { PaneProc } from '../core'
import {
  BUSY_HOLD_MS, CALM_HOLD_MS, OVER_HOLD_MS, addCpu, appOf, cpuAt, cpuShareOver, cpuWord, filesWord, foldRows, formatMem, macState, ownersOf, parseKernel,
  parseTopMem, programOf, quickLabel, shortBy, sightings, stepCpu, stepMem, suggest, usage, wholeShares,
  type CpuPoint, type CpuState, type ProcList, type UsageInput, type UsageRow,
} from '../mac'

const S = 1_000

describe('the processor over time', () => {
  const ring = (shares: number[]): CpuPoint[] => {
    let busy = 0
    let total = 0
    return shares.reduce<CpuPoint[]>((r, s, i) => {
      busy += s * 50_000
      total += 50_000
      return addCpu(r, { t: i * 5 * S, busy, total })
    }, [])
  }
  it('says nothing until it has seen enough', () => {
    expect(cpuShareOver([], 60 * S)).toBeNull()
    expect(cpuShareOver(ring([1, 1]), 60 * S)).toBeNull()
    expect(cpuShareOver(ring([1, 1, 1]), 60 * S)).toBe(1)
  })
  it('averages the last minute only', () => {
    expect(cpuShareOver(ring([...Array(12).fill(1), ...Array(13).fill(0.5)]), 60 * S)).toBeCloseTo(0.5)
  })
  it('starts again after a sleep, or when the counters go back', () => {
    const r = ring([1, 1, 1])
    expect(addCpu(r, { t: 500 * S, busy: 1e9, total: 1e9 })).toHaveLength(1)
    expect(addCpu(r, { t: 15 * S, busy: 1, total: 1 })).toHaveLength(1)
  })
  it('reads the counters between two readings, and not outside them', () => {
    const r = ring([0, 1])
    expect(cpuAt(r, 2.5 * S)).toMatchObject({ busy: 25_000, total: 75_000 })
    expect(cpuAt(r, 9 * S)).toBeNull()
    expect(cpuAt([], 0)).toBeNull()
  })
})

describe('the word on the tile', () => {
  const run = (from: CpuState | null, share: number, seconds: number, start = 0): CpuState => {
    let s = from
    for (let t = 0; t <= seconds; t += 5) s = stepCpu(s, share, start + t * S)
    return s!
  }
  const ok = run(null, 0.2, 0)

  it('says BUSY from 85%, once it has lasted 30 seconds', () => {
    expect(run(ok, 0.84, 600).level).toBe('ok')
    expect(run(ok, 0.85, BUSY_HOLD_MS / S - 5).level).toBe('ok')
    expect(run(ok, 0.85, BUSY_HOLD_MS / S).level).toBe('busy')
  })
  it('says OVERLOADED from 95%, once it has lasted three minutes, and BUSY until then', () => {
    expect(run(ok, 0.94, 900).level).toBe('busy')
    expect(run(ok, 0.95, OVER_HOLD_MS / S - 5).level).toBe('busy')
    expect(run(ok, 0.95, OVER_HOLD_MS / S).level).toBe('over')
  })
  it('does not flicker at a line: each state has a lower one to leave by, and a minute to do it in', () => {
    const busy = run(ok, 0.9, 60)
    expect(run(busy, 0.71, 900, 100 * S).level).toBe('busy')
    expect(run(busy, 0.6, CALM_HOLD_MS / S - 5, 100 * S).level).toBe('busy')
    expect(run(busy, 0.6, CALM_HOLD_MS / S, 100 * S).level).toBe('ok')
    const over = run(ok, 1, 200)
    expect(run(over, 0.86, 900, 300 * S).level).toBe('over')
    expect(run(over, 0.84, 60, 300 * S).level).toBe('busy')
  })
  it('a share bouncing across the line every reading changes nothing', () => {
    let s = ok
    for (let i = 0; i < 200; i++) s = stepCpu(s, i % 2 ? 0.99 : 0.5, i * 5 * S)!
    expect(s.level).toBe('ok')
    expect(stepCpu(null, null, 0)).toBeNull()
  })
  it('memory: a warning counts from the second in a row, critical at once', () => {
    let m = stepMem(null, 1)
    m = stepMem(m, 2)
    expect(m.level).toBe('ok')
    expect(stepMem(m, 1).level).toBe('ok')
    m = stepMem(m, 2)
    expect(m.level).toBe('warn')
    expect(stepMem(m, 1).level).toBe('warn')
    expect(stepMem(stepMem(m, 1), 1).level).toBe('ok')
    expect(stepMem(null, 4).level).toBe('over')
  })
  it('says the worst news, and files before memory before the processor', () => {
    expect(macState('ok', 'ok', 'normal')).toEqual({ word: 'ok', tone: 'ok' })
    expect(macState('busy', 'ok', 'warn')).toEqual({ word: 'files', tone: 'warn' })
    expect(macState('over', 'warn', 'warn')).toEqual({ word: 'over', tone: 'bad' })
    expect(macState('over', 'over', 'normal')).toEqual({ word: 'memory', tone: 'bad' })
    expect(macState('over', 'over', 'over')).toEqual({ word: 'files', tone: 'bad' })
  })
  it('the gauges say FULL only when it is', () => {
    expect(cpuWord(1, 'busy')).toBe('HIGH')
    expect(cpuWord(1, 'over')).toBe('FULL')
    expect(cpuWord(0.4, 'over')).toBe('FINE')
    expect(filesWord('over', 79)).toBe('HIGH')
    expect(filesWord('over', 96)).toBe('FULL')
  })
})

describe('the kernel’s numbers', () => {
  const OUT = [
    'kern.num_files: 19135', 'kern.maxfiles: 491520', 'kern.memorystatus_vm_pressure_level: 1', 'hw.memsize: 68719476736', 'hw.pagesize: 16384',
    'vm.page_pageable_internal_count: 1345632', 'vm.page_purgeable_count: 2043', 'vm.page_wired_count: 560855', 'vm.compressor_bytes_used: 22474326016',
  ]
  it('counts memory as Activity Monitor does: apps, wired and compressed', () => {
    const r = parseKernel(OUT.join('\n'))
    expect(r.files).toEqual({ open: 19135, max: 491520 })
    expect(formatMem(r.mem!.used)).toBe('50 GB')
    expect(r.mem).toMatchObject({ total: 68719476736, pressure: 1 })
  })
  it('a key this macOS lacks loses its own reading and no other', () => {
    const r = parseKernel(OUT.filter((l) => !l.startsWith('vm.compressor')).join('\n'))
    expect(r.mem).toBeNull()
    expect(r.files).not.toBeNull()
    expect(parseKernel('garbage')).toEqual({ files: null, mem: null })
  })
  it('reads top’s memory column', () => {
    const m = parseTopMem(['PhysMem: 60G used', 'PID    MEM', '99791  68M', '12*  2656K+', '7 1.5G', 'x'])!
    expect([...m]).toEqual([[99791, 68 * 1024 ** 2], [12, 2656 * 1024], [7, 1.5 * 1024 ** 3]])
    expect(parseTopMem(['nothing'])).toBeNull()
  })
})

const T0 = 1_000_000_000
type P = [pid: number, ppid: number, uid: number, cpuMs: number, command: string, birth?: number]
const list = (at: number, ps: P[]): ProcList => ({
  wall: T0 + at, mono: at,
  rows: new Map(ps.map(([pid, ppid, uid, cpuMs, command, birth]) => [pid, { ppid, uid, cpuMs, command, birth: birth ?? 5 }])),
})
const CHROME = '/Applications/Google Chrome.app/Contents'
const BOARD: P[] = [
  [1, 0, 0, 0, '/sbin/launchd'],
  [100, 1, 501, 0, '/Applications/harNES.app/Contents/MacOS/harNES'],
  [101, 100, 501, 0, '/Applications/harNES.app/Contents/Frameworks/harNES Helper (Renderer).app/Contents/MacOS/harNES Helper (Renderer) --type=renderer'],
  [200, 100, 501, 0, 'claude --model opus'],
  [201, 200, 501, 0, '/bin/zsh -c build'],
  [202, 201, 501, 0, `${CHROME}/MacOS/Google Chrome --headless`],
  [203, 200, 0, 0, '/usr/sbin/rootthing'],
  [300, 1, 501, 0, `${CHROME}/MacOS/Google Chrome`],
  [301, 300, 501, 0, `${CHROME}/Frameworks/X.framework/Helpers/Google Chrome Helper (GPU).app/Contents/MacOS/Google Chrome Helper (GPU) --type=gpu`],
  [400, 1, 0, 0, '/System/Library/CoreServices/backupd.bundle/Contents/Resources/backupd'],
  [401, 1, 501, 0, '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder'],
  [402, 1, 501, 0, '/System/Applications/Mail.app/Contents/MacOS/Mail'],
  [500, 1, 501, 0, '/opt/homebrew/bin/ollama serve'],
]
const PANES: PaneProc[] = [{ id: 'a', pid: 200, kind: 'agent' }]

describe('whose each process is', () => {
  it('finds the program in a command line, spaces and all', () => {
    expect(programOf(`${CHROME}/MacOS/Google Chrome --headless /x`)).toBe(`${CHROME}/MacOS/Google Chrome`)
    expect(programOf('/opt/homebrew/bin/node server.js')).toBe('/opt/homebrew/bin/node')
    expect(appOf(`${CHROME}/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper`)).toBe('Google Chrome')
    expect(appOf('/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder')).toBeNull()
    expect(appOf('/usr/bin/ssh')).toBeNull()
  })
  it('a pane’s first, at any depth, then harNES, apps, backups, macOS, and last a program by name', () => {
    const o = ownersOf(list(0, BOARD).rows, PANES, 100)
    expect([...o].map(([pid, x]) => [pid, x.key])).toEqual([
      [1, 'macos'], [100, 'self'], [101, 'self'], [200, 'pane:a'], [201, 'pane:a'], [202, 'pane:a'], [203, 'pane:a'],
      [300, 'app:Google Chrome'], [301, 'app:Google Chrome'], [400, 'backup'], [401, 'macos'], [402, 'app:Mail'], [500, 'prog:ollama'],
    ])
    expect(o.get(200)!.role).toBe('agent')
    expect(o.get(201)!.role).toBe('child')
  })
  it('survives a parent loop', () => {
    expect(ownersOf(list(0, [[7, 8, 501, 0, 'a'], [8, 7, 501, 0, 'b']]).rows, [], 100).size).toBe(2)
  })
})

describe('the list', () => {
  const used = (by: Record<number, number>): P[] => BOARD.map((p) => [p[0], p[1], p[2], by[p[0]] ?? 0, p[4]] as P)
  const input = (by: Record<number, number>, over: Partial<UsageInput> = {}): UsageInput => ({
    from: list(0, BOARD), to: list(10 * S, used(by)), cpu: { busy: 100 * S, total: 100 * S }, mem: null, panes: PANES, self: 100, uid: 501, sort: 'cpu', ...over,
  })
  const sum = (rows: UsageRow[]): number => rows.reduce((n, r) => n + r.cpu, 0)
  const row = (rows: UsageRow[], key: string): UsageRow => rows.find((r) => r.key === key)!

  it('adds up to the whole, with what no list shows as its own row', () => {
    const u = usage(input({ 201: 20 * S, 202: 21 * S, 300: 10 * S, 400: 4 * S }))
    expect(u.share).toBe(1)
    expect(row(u.rows, 'pane:a').cpu).toBe(41)
    expect(u.rows[u.rows.length - 1]).toMatchObject({ kind: 'untraced', cpu: 45 })
    expect(sum(u.rows)).toBe(100)
    expect(u.rows[0]!.key).toBe('pane:a')
  })
  it('is of the whole Mac, idle cores included', () => {
    const u = usage(input({ 300: 10 * S }, { cpu: { busy: 20 * S, total: 100 * S } }))
    expect(u.share).toBeCloseTo(0.2)
    expect(sum(u.rows)).toBe(20)
  })
  it('never lets the list say more than the kernel counted', () => {
    const u = usage(input({ 201: 70 * S, 300: 50 * S }))
    expect(sum(u.rows)).toBe(100)
    expect(row(u.rows, 'untraced').cpu).toBe(0)
  })
  it('counts all of a new process, and nothing of an old one the first list missed', () => {
    const more: P[] = [...BOARD, [600, 200, 501, 5 * S, 'fresh', T0 + 3 * S], [601, 200, 501, 900 * S, 'old', 5]]
    expect(row(usage(input({}, { to: list(10 * S, more) })).rows, 'pane:a').cpu).toBe(5)
  })
  it('a pid used again by another program does not inherit its time', () => {
    const from = list(0, [...BOARD, [600, 200, 501, 800 * S, 'first', 5]])
    const to = list(10 * S, [...BOARD, [600, 200, 501, 2 * S, 'second', T0 + 4 * S]])
    expect(row(usage(input({}, { from, to })).rows, 'pane:a').cpu).toBe(2)
  })
  it('offers STOP only on what a pane started, yours, and only once its real name is known', () => {
    const by = { 200: 1, 201: 2, 202: 3, 203: 4 }
    expect(row(usage(input(by)).rows, 'pane:a').top.some((p) => p.stoppable)).toBe(false)
    const known = new Map([200, 201, 202, 203, 300].map((p) => [p, { name: `n${p}`, command: 'c' }]))
    const rows = usage(input(by, { known })).rows
    expect(row(rows, 'pane:a').top.filter((p) => p.stoppable).map((p) => p.pid).sort()).toEqual([201, 202])
    expect(row(rows, 'app:Google Chrome').top.some((p) => p.stoppable)).toBe(false)
  })
  it('folds the small ones, and their shares are kept', () => {
    const u = usage(input({ 201: 20 * S, 300: 10 * S, 400: 5 * S, 401: 4 * S, 402: 3 * S, 500: 2 * S }, { limit: 2 }))
    const more = row(u.rows, 'more')
    expect(more).toMatchObject({ kind: 'more', name: '5', cpu: 14 })
    expect(sum(u.rows)).toBe(100)
  })
  it('orders by memory when asked, and shows none before it is counted', () => {
    const mem = new Map([[300, 9e9], [301, 1e9], [201, 2e9]])
    const u = usage(input({ 201: 50 * S }, { mem, sort: 'mem' }))
    expect(u.rows[0]).toMatchObject({ key: 'app:Google Chrome', mem: 1e10 })
    expect(usage(input({})).rows.every((r) => r.mem === null)).toBe(true)
  })
  it('a low window folds more of them, keeps the open one, and still adds up', () => {
    const u = usage(input({ 201: 20 * S, 300: 10 * S, 400: 5 * S, 401: 4 * S, 402: 3 * S, 500: 2 * S }, { limit: 5 }))
    const f = foldRows(u.rows, 2, 'app:Mail')
    expect(f.map((x) => x.key)).toEqual(['pane:a', 'app:Google Chrome', 'app:Mail', 'more', 'untraced'])
    expect(sum(f)).toBe(100)
    expect(Number(row(f, 'more').name)).toBe(u.rows.filter((x) => x.kind !== 'untraced' && x.kind !== 'more').length + Number(u.rows.find((x) => x.kind === 'more')?.name ?? 0) - 3)
    expect(foldRows(u.rows, 20, null)).toEqual(u.rows)
  })
  it('whole numbers add up', () => {
    expect(wholeShares([33.4, 33.4, 33.2], 100)).toEqual([34, 33, 33])
    expect(wholeShares([0.2, 0.2], 0.4)).toEqual([0, 0])
  })
})

describe('programs too short to list', () => {
  const young = (pid: number, ppid: number, at: number): P => [pid, ppid, 501, 5, '/usr/bin/grep x', T0 + at]
  it('counts the ones just born in one list and gone from the next, by who started them, never harNES’s own', () => {
    const a = list(10 * S, [...BOARD, young(900, 201, 9 * S), young(901, 201, 10 * S), young(902, 100, 10 * S), young(903, 201, 2 * S), young(904, 300, 9 * S)])
    const b = list(13 * S, [...BOARD, young(904, 300, 9 * S), young(901, 1, 12 * S)])
    expect(sightings(a, b, PANES, 100).map((s) => s.key)).toEqual(['pane:a', 'pane:a'])
  })
  it('says who in the row only where it fits', () => {
    expect(quickLabel('P12')).toBe('Quick programs, mostly P12')
    expect(quickLabel('Google Chrome')).toBe('Programs too quick to name')
  })
  it('names somebody only on enough of them, and half or more', () => {
    const s = (key: string, n: number) => Array.from({ length: n }, () => ({ t: 0, key, kind: 'pane' as const, paneId: key, name: '' }))
    expect(shortBy(s('a', 7))).toBeNull()
    expect(shortBy([...s('a', 5), ...s('b', 4), ...s('c', 4)])).toBeNull()
    expect(shortBy([...s('b', 4), ...s('a', 5)])).toMatchObject({ paneId: 'a', seen: 9, count: 5 })
  })
})

describe('what you can do', () => {
  const H = 3_600_000
  const r = (o: Partial<UsageRow>): UsageRow => ({ key: 'k', kind: 'app', paneId: null, name: 'X', cpu: 0, trace: false, mem: 0, procs: 1, top: [], ...o })
  const base = {
    state: { word: 'over', tone: 'bad' } as const, rows: [] as UsageRow[], panes: [{ id: 'a', label: 'P7 MOONSTONE', idleSince: 0 }], backingUp: false,
    leftovers: [], memTotal: 32 * 1024 ** 3, files: {}, now: 3 * H,
  }
  const idle = r({ key: 'pane:a', kind: 'pane', paneId: 'a', cpu: 5, procs: 31 })

  it('says nothing while all is well, or when nothing would help', () => {
    expect(suggest({ ...base, state: { word: 'ok', tone: 'ok' }, rows: [idle] })).toEqual([])
    expect(suggest({ ...base, rows: [r({ cpu: 10 })] })).toEqual([])
  })
  it('names an idle pane still at work, and a way to it', () => {
    expect(suggest({ ...base, rows: [idle] })).toEqual([
      { id: 'idle:a', text: 'P7 MOONSTONE has been idle for 3 hours but still runs 31 processes.', action: { kind: 'pane', paneId: 'a', label: 'GO TO P7' } },
    ])
    expect(suggest({ ...base, now: 60_000, rows: [idle] })).toEqual([])
    expect(suggest({ ...base, rows: [{ ...idle, cpu: 1 }] })).toEqual([])
  })
  it('names Time Machine only when macOS says a backup is running and it uses something', () => {
    const b = r({ key: 'backup', kind: 'backup', cpu: 8 })
    expect(suggest({ ...base, rows: [b] })).toEqual([])
    expect(suggest({ ...base, rows: [b], backingUp: true }).map((s) => s.id)).toEqual(['backup'])
    expect(suggest({ ...base, rows: [{ ...b, cpu: 1 }], backingUp: true })).toEqual([])
  })
  it('names the pane that starts the short programs, once they add up', () => {
    const short = { seen: 20, count: 15, kind: 'pane' as const, paneId: 'a', name: '' }
    const u = (cpu: number) => [r({ key: 'untraced', kind: 'untraced', cpu })]
    expect(suggest({ ...base, rows: u(22), short }).map((s) => s.id)).toEqual(['short:a'])
    expect(suggest({ ...base, rows: u(5), short })).toEqual([])
    expect(suggest({ ...base, rows: u(22), short: { ...short, kind: 'app', paneId: null, name: 'Terminal' } })).toEqual([])
  })
  it('gives at most three, the most useful first', () => {
    const rows = [r({ key: 'app:C', name: 'C', cpu: 30 }), idle, r({ key: 'backup', kind: 'backup', cpu: 8 })]
    const leftovers = [{ paneId: 'z', paneLabel: 'P9 OLD', paneOpen: false, count: 4 }]
    expect(suggest({ ...base, rows, leftovers, backingUp: true }).map((s) => s.id)).toEqual(['left:z', 'heavy:app:C', 'backup'])
  })
  it('speaks of memory while memory is short', () => {
    const rows = [r({ key: 'app:C', name: 'Google Chrome', mem: 13 * 1024 ** 3 }), { ...idle, cpu: 0, mem: 3 * 1024 ** 3 }]
    expect(suggest({ ...base, state: { word: 'memory', tone: 'warn' }, rows }).map((s) => s.id)).toEqual(['mem:app:C', 'idle:a'])
  })
})

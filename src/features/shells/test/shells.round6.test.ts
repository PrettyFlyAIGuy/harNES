/**
 * Round 6 of the quest accuracy work, the shells part:
 *  1. a Monitor's process matched at argument boundaries, never as a
 *     substring (`sleep 10` is not `sleep 100`); the shell Claude Code gave
 *     the whole command and the process it started with the same arguments
 *     bind to the shell;
 *  2. the time-located launch lookup paged to the window's end (a busy
 *     transcript puts megabytes between the window's start and the launch),
 *     capped, the cap "not found yet", never "not there";
 *  3. a shell put back from the saved board shows as last recorded, with
 *     when it was last checked, until a look or the read speaks for it; never
 *     proved alive on the saved record alone;
 *  4. two legacy running shells (the shape scrubbed
 *     from ~/.harnes/layout.json) after an upgrade launch.
 *
 * Fixtures are synthetic or scrubbed (placeholders for all text).
 */

import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { checkedText } from '@core/quests'
import { asMerc, runsCommand, simpleArgs, type ShellsView, type ShellView } from '../core'
import { startShells, windowLines, WINDOW_MAX_BYTES, type ShellsDeps, type WriterSet } from '../main'
import type { MainHost } from '../../../main/host'

const L = (o: unknown) => JSON.stringify(o)
const H = 60 * 60_000
const T0 = Date.parse('2026-12-11T10:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const fixture = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'))

const tasksOf = (transcript: string) => `/private/tmp/claude-501/${path.basename(path.dirname(transcript))}/${path.basename(transcript, '.jsonl')}/tasks`
const outOf = (transcript: string, id: string) => `${tasksOf(transcript)}/${id}.output`

const bashUse = (toolId: string, at: number, command: string, description: string) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description, run_in_background: true } }] } })
const bgResult = (toolId: string, id: string, at: number, file: string) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${file}.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: file },
  })
const enqueue = (id: string, toolId: string, status: string, summary: string, at: number) =>
  L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${toolId}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>` })
const monitorUse = (toolId: string, at: number, command: string) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Monitor', input: { command, description: 'Watch' } }] } })
const monitorResult = (toolId: string, id: string, at: number, timeoutMs: number) =>
  L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: 'Monitor started' }] }, toolUseResult: { taskId: id, timeoutMs, persistent: false } })
const filler = (at: number, bytes = 1000) => L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'x'.repeat(bytes) } })

type Procs = Map<number, { ppid: number; birth: number | null; command?: string | null }>
interface PaneSpec { id: string; slot: number; file: string; agentPid?: number }

interface Opts {
  now: number
  panes: PaneSpec[]
  transcripts: Record<string, string[]>
  outputs?: Record<string, { text: string; mtime: number; born?: number }>
  held?: string[]
  pageBytes?: number
  restore?: unknown
  procs?: Procs | null
  /** When this harNES started; an hour before `now` unless a test says. */
  appStartedAt?: number
}

function harness(o: Opts) {
  let now = o.now
  let mono = 1_000_000
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const borns = new Map<string, number>()
  for (const [f, lines] of Object.entries(o.transcripts)) {
    files.set(f, lines.join('\n') + '\n')
    mtimes.set(f, o.now)
  }
  for (const [f, x] of Object.entries(o.outputs ?? {})) {
    files.set(f, x.text)
    mtimes.set(f, x.mtime)
    if (x.born !== undefined) borns.set(f, x.born)
  }
  const state = { held: new Set((o.held ?? []).map((f) => f.replace(/^\/private/, ''))), writersFail: false, procs: o.procs ?? null }
  const bytes = (f: string) => Buffer.byteLength(files.get(f) ?? '')
  const deps: ShellsDeps = {
    now: () => now,
    mono: () => mono,
    epoch: () => 0,
    appStartedAt: o.appStartedAt ?? o.now - H,
    size: async (f) => (files.has(f) ? bytes(f) : null),
    linesFrom: async (f, start, visit, maxBytes) => {
      const buf = Buffer.from(files.get(f) ?? '')
      let end = start
      while (end < buf.length) {
        const nl = buf.indexOf(0x0a, end)
        if (nl < 0) break
        visit(buf.subarray(end, nl).toString('utf8'))
        end = nl + 1
        if (maxBytes !== undefined && end - start >= maxBytes) break
      }
      return end
    },
    mtime: async (f) => (files.has(f) ? (mtimes.get(f) ?? now - H) : null),
    tail: async (f, n) => {
      const text = files.get(f) ?? ''
      if (Buffer.byteLength(text) <= n) return text
      const cut = Buffer.from(text).subarray(-n).toString('utf8')
      return cut.slice(cut.indexOf('\n') + 1)
    },
    head: async (f, n) => (files.get(f) ?? '').slice(0, n),
    tasksDir: tasksOf,
    files: async (dir) => [...files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => ({ name: f.slice(dir.length + 1), file: f, mtimeMs: mtimes.get(f) ?? now, bornMs: borns.get(f) ?? (mtimes.get(f) ?? now) - H })),
    children: async () => [],
    writers: async (list) => {
      if (state.writersFail) return null
      const held = list.map((f) => f.replace(/^\/private/, '')).filter((f) => state.held.has(f))
      return Object.assign(new Set(held), { pids: new Map<string, number[]>() }) as WriterSet
    },
    procs: async () => state.procs,
    loadFacts: async () => null,
    saveFacts: async () => {},
    reveal: vi.fn(),
    pageBytes: o.pageBytes ?? 1024 * 1024,
    launchWindow: async (f, from, to) => {
      const buf = Buffer.from(files.get(f) ?? '')
      return windowLines(async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)), buf.length, from, to)
    },
  }
  const panes = new Map<string, unknown>(o.panes.map((p) => [p.id, { id: p.id, slot: p.slot, label: null, kind: 'agent', cwd: `/p/site-${p.slot}`, startedAt: o.now - 2 * H, watcher: { transcriptPath: p.file }, ports: [], claudePid: p.agentPid ? { pid: p.agentPid } : null }]))
  const host = { panes, push: vi.fn(), settled: () => true, teardowns: () => [], on: () => () => {} } as unknown as MainHost
  const f = startShells(host, deps)
  if (o.restore !== undefined) f.restore!(o.restore)
  return {
    f, state, files,
    later: (ms: number) => { now += ms; mono += ms },
    scan: async () => { await f.scanNow(); now += 3_000; mono += 3_000 },
    view: (pane: string): ShellView[] => ((f.snapshot!() as ShellsView)[pane] ?? []),
    readAll: async (pane: string) => { for (let i = 0; i < 400 && f.reading!(pane); i++) await f.scanNow() },
  }
}

// --- 1. a Monitor's process, at argument boundaries ---------------------------------------------

describe('1. runsCommand: the command at argument boundaries, never a substring', () => {
  const evalForm = (cmd: string) => `/bin/zsh -c source /s.sh 2>/dev/null || true && eval '${cmd.replace(/'/g, "'\\''")}' < /dev/null && pwd -P >| /tmp/claude-x-cwd`

  it('sleep 10 is not sleep 100, in the shell\'s eval form or as a process\'s own arguments', () => {
    expect(runsCommand(evalForm('sleep 100'), 'sleep 10')).toBe(false)
    expect(runsCommand('sleep 100', 'sleep 10')).toBe(false)
    expect(runsCommand(evalForm('sleep 10'), 'sleep 10')).toBe(true)
    expect(runsCommand('sleep 10', 'sleep 10')).toBe(true)
    // The other way round as well: a longer command is not found in a shorter one.
    expect(runsCommand('sleep 10', 'sleep 100')).toBe(false)
  })
  it('tail -f a.log is not tail -f a.log.1', () => {
    expect(runsCommand(evalForm('tail -f a.log.1'), 'tail -f a.log')).toBe(false)
    expect(runsCommand('/usr/bin/tail -f a.log.1', 'tail -f a.log')).toBe(false)
    expect(runsCommand('tail -f a.log.1', 'tail -f a.log')).toBe(false)
    expect(runsCommand(evalForm('tail -f a.log'), 'tail -f a.log')).toBe(true)
    expect(runsCommand('tail -f a.log', 'tail -f a.log')).toBe(true)
  })
  it('a quoted argument with spaces: whole in the eval form, as its words in a process\'s arguments', () => {
    const cmd = `grep -r 'hello world' /tmp/src`
    expect(simpleArgs(cmd)).toEqual(['grep', '-r', 'hello world', '/tmp/src'])
    expect(runsCommand(evalForm(cmd), cmd)).toBe(true)
    expect(runsCommand('grep -r hello world /tmp/src', cmd)).toBe(true)
    expect(runsCommand('grep -r hello worlds /tmp/src', cmd)).toBe(false)
    expect(runsCommand(evalForm(`grep -r 'hello world' /tmp/src2`), cmd)).toBe(false)
    // A command that ends where another quoted word begins in the eval: not it.
    expect(runsCommand(evalForm(`${cmd}'x'`), cmd)).toBe(false)
  })
  it('the other quoting Claude Code writes (\'"\'"\'), seen on this machine', () => {
    const cmd = `ssh server 'sleep 30; tail -3 a.log'`
    const proc = `/bin/zsh -c eval 'ssh server '"'"'sleep 30; tail -3 a.log'"'"'' < /dev/null && pwd -P >| /tmp/claude-x-cwd`
    expect(runsCommand(proc, cmd)).toBe(true)
    expect(runsCommand(proc, `ssh server 'sleep 3'`)).toBe(false)
  })
  it('a command the shell would build its own arguments for (operators, expansions, globs) is only ever its shell', () => {
    for (const c of ['tail -f a.log | grep x', 'echo $HOME', 'ls *.log', 'FOO=1 sleep 10', 'sleep 1; sleep 2', 'cat < a', 'echo "a $b"']) expect(simpleArgs(c)).toBeNull()
    expect(runsCommand('tail -f a.log | grep x', 'tail -f a.log | grep x')).toBe(false)
    expect(simpleArgs(`timeout 12h python3 -m http.server 8765 --bind 0.0.0.0`)).toEqual(['timeout', '12h', 'python3', '-m', 'http.server', '8765', '--bind', '0.0.0.0'])
  })

  it('a simple command: Claude Code\'s shell and the process it started both carry it; bound to the shell, never the unrelated sleep 100', async () => {
    const file = '/projects/-p-site/sess-mon6.jsonl'
    const t0 = Date.parse('2026-12-11T19:30:00Z')
    const cmd = 'sleep 10'
    const lines = [monitorUse('toolu_m6', t0, cmd), monitorResult('toolu_m6', 'bmon00006', t0 + 900, 300_000)]
    // As ps showed a real one (zsh -c ... eval '<command>', and the child it started with the same arguments), 2026-12-11.
    const procs: Procs = new Map([
      [3341, { ppid: 1, birth: t0 - H, command: 'claude' }],
      [40727, { ppid: 3341, birth: t0, command: `/bin/zsh -c source /s.sh 2>/dev/null || true && eval 'sleep 100' < /dev/null && pwd -P >| /tmp/claude-a-cwd` }],
      [40728, { ppid: 40727, birth: t0, command: 'sleep 100' }],
      [40800, { ppid: 3341, birth: t0, command: `/bin/zsh -c source /s.sh 2>/dev/null || true && eval '${cmd}' < /dev/null && pwd -P >| /tmp/claude-b-cwd` }],
      [40801, { ppid: 40800, birth: t0, command: cmd }],
    ])
    const h = harness({ now: t0 + 61_000, panes: [{ id: 'a', slot: 1, file, agentPid: 3341 }], transcripts: { [file]: lines }, procs })
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ id: 'bmon00006', state: 'running', alive: true, kind: 'monitor' })
    const s = (h.f.persist!() as { records: Array<{ nativeId: string; process: { pid: number } | null }> }).records.find((r) => r.nativeId === 'bmon00006')
    expect(s?.process?.pid).toBe(40800)
  })
  it('only the unrelated sleep 100 is there: nothing is bound', async () => {
    const file = '/projects/-p-site/sess-mon7.jsonl'
    const t0 = Date.parse('2026-12-11T19:30:00Z')
    const lines = [monitorUse('toolu_m7', t0, 'sleep 10'), monitorResult('toolu_m7', 'bmon00007', t0 + 900, 300_000)]
    const procs: Procs = new Map([
      [3341, { ppid: 1, birth: t0 - H, command: 'claude' }],
      [40727, { ppid: 3341, birth: t0, command: `/bin/zsh -c eval 'sleep 100' < /dev/null` }],
      [40728, { ppid: 40727, birth: t0, command: 'sleep 100' }],
    ])
    const h = harness({ now: t0 + 61_000, panes: [{ id: 'a', slot: 1, file, agentPid: 3341 }], transcripts: { [file]: lines }, procs })
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ id: 'bmon00007', kind: 'monitor' })
    const s = (h.f.persist!() as { records: Array<{ nativeId: string; process: { pid: number } | null }> }).records.find((r) => r.nativeId === 'bmon00007')
    expect(s?.process ?? null).toBeNull()
  })
})

// --- 2. the launch lookup, paged to the window's end -------------------------------------------

describe('2. a launch looked for by time: paged to the end of its window', () => {
  const file = '/projects/-p-busy/sess-busy.jsonl'
  const t0 = Date.parse('2026-12-10T00:00:00Z')
  const launchAt = t0 + 6 * H
  const out = outOf(file, 'bbusy0001')
  const born = launchAt + 121
  /** Sparse history, then BETWEEN THE WINDOW'S START AND THE LAUNCH `busyBytes` of other lines, dated in order, then the launch, then more history. */
  const build = (busyBytes: number) => {
    const lines: string[] = []
    for (let at = t0; at < born - 30_000 - 1_000; at += 3_000) lines.push(filler(at, 200))
    const n = Math.ceil(busyBytes / 2_100)
    const from = born - 29_000
    for (let i = 0; i < n; i++) lines.push(filler(from + Math.floor((i * 28_000) / n), 2_000))
    lines.push(bashUse('toolu_busy', launchAt, 'python3 -m http.server 8802', 'Serve the busy mocks'), bgResult('toolu_busy', 'bbusy0001', launchAt + 120, out))
    for (let at = launchAt + 1_000; at < t0 + 12 * H; at += 3_000) lines.push(filler(at, 200))
    return lines
  }

  it('3 MiB of other lines between the window\'s start and the launch result: the row on the first look', async () => {
    const lines = build(3 * 1024 * 1024)
    const h = harness({ now: t0 + 12 * H + 60_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, pageBytes: 64 * 1024, held: [out], outputs: { [out]: { text: 'serving\n', mtime: t0 + 12 * H, born } } })
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bbusy0001', state: 'running', alive: true, description: 'Serve the busy mocks' })])
  })
  it('windowLines: pages read through to the launch, and stop once a line is dated past the window', async () => {
    const buf = Buffer.from(build(3 * 1024 * 1024).join('\n') + '\n')
    let bytes = 0
    const got = await windowLines(async (pos, len) => { const b = buf.subarray(pos, Math.min(buf.length, pos + len)); bytes += b.length; return b }, buf.length, born - 30_000, born + 60_000)
    expect(got!.some((l) => l.includes('bbusy0001'))).toBe(true)
    expect(bytes).toBeLessThan(5 * 1024 * 1024)
  })
  it('the cap reached before the window\'s end: no answer (null, looked for again), never an empty window', async () => {
    const buf = Buffer.from(build(WINDOW_MAX_BYTES + 1024 * 1024).join('\n') + '\n')
    expect(await windowLines(async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)), buf.length, born - 30_000, born + 60_000)).toBeNull()
  })
})

// --- 3. a saved shell, held as last recorded ----------------------------------------------------

describe('3. a shell put back from the saved board: as last recorded until a look or the read speaks for it', () => {
  const file = '/projects/-p-site/sess-held.jsonl'
  const t0 = Date.parse('2026-12-11T12:00:00Z')
  const out = outOf(file, 'bheld0001')
  const outF = outOf(file, 'bheld0002')
  const lines = (n: number) => {
    const l = [bashUse('toolu_h1', t0, 'npx serve', 'Serve the site'), bgResult('toolu_h1', 'bheld0001', t0 + 500, out)]
    l.push(bashUse('toolu_h2', t0 + 1_000, 'npm test', 'Run the tests'), bgResult('toolu_h2', 'bheld0002', t0 + 1_500, outF))
    l.push(enqueue('bheld0002', 'toolu_h2', 'failed', 'Background command "Run the tests" failed with exit code 1', t0 + 60_000))
    for (let i = 0; i < n; i++) l.push(filler(t0 + 61_000 + i * 100, 2_000))
    return l
  }

  /** The board as the last run saved it, a quit 30 s ago: the server proved alive moments before it. */
  const savedBoard = async () => {
    const quitAt = t0 + 10 * 60_000
    const first = harness({ now: quitAt - 10_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines(50) }, held: [out], outputs: { [out]: { text: 'up\n', mtime: quitAt - 10_000, born: t0 + 500 }, [outF]: { text: 'x\n', mtime: t0 + 60_000, born: t0 + 1_500 } } })
    await first.readAll('a')
    await first.scan()
    expect(first.view('a').find((s) => s.id === 'bheld0001')).toMatchObject({ state: 'running', alive: true })
    return { saved: first.f.persist!(), quitAt }
  }

  it('a quick restart: not RUNNING-proved on the saved proof of life alone; held with when it was checked; the quit says "may still be running"', async () => {
    const { saved, quitAt } = await savedBoard()
    const startAt = quitAt + 20_000
    // A long transcript, so the first read takes many ticks; looks for writers fail for now.
    const h = harness({ now: startAt + 10_000, appStartedAt: startAt, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines(3000) }, pageBytes: 16 * 1024, held: [out], restore: saved, outputs: { [out]: { text: 'up\n', mtime: quitAt - 10_000, born: t0 + 500 }, [outF]: { text: 'x\n', mtime: t0 + 60_000, born: t0 + 1_500 } } })
    h.state.writersFail = true
    // Before any scan (its session not opened yet), and while its session is read.
    for (let i = 0; i < 2; i++) {
      const row = h.view('a').find((s) => s.id === 'bheld0001')!
      expect(row).toMatchObject({ state: 'running', alive: false })
      expect(row.checkedAt).toBe(quitAt - 10_000 - 0)
      expect(asMerc(row).checkedAt).toBe(row.checkedAt)
      expect(checkedText(row.checkedAt!, startAt + 10_000)).toMatch(/^last checked at \d\d:\d\d, not read yet$/)
      // The failed one is shown as recorded, also held.
      expect(h.view('a').find((s) => s.id === 'bheld0002')).toMatchObject({ state: 'failed', exitCode: 1, alive: false })
      expect(h.view('a').find((s) => s.id === 'bheld0002')!.checkedAt).toBeDefined()
      const said = h.f.quitReasons!().join(' ')
      expect(said).toMatch(/may still be running/)
      expect(said).not.toMatch(/still running \(/)
      await h.scan()
      expect(h.f.reading!('a')).toBe(true)
    }
    // A look that works: proved alive again, no longer held.
    h.state.writersFail = false
    h.later(61_000)
    await h.scan()
    const row = h.view('a').find((s) => s.id === 'bheld0001')!
    expect(row).toMatchObject({ state: 'running', alive: true })
    expect(row.checkedAt).toBeUndefined()
    expect(h.f.quitReasons!().join(' ')).toMatch(/1 background command is still running/)
    // The read made whole: the failure is the read's own, no longer held.
    await h.readAll('a')
    expect(h.view('a').find((s) => s.id === 'bheld0002')!.checkedAt).toBeUndefined()
  })
})

// --- 4. two legacy running shells ---------------------------------------

/**
 * A SAVED BOARD FROM BEFORE RECORDS: `features.shells` in the legacy shape, with one running
 * shell under each of two panes, the legacy-layout fixture's `b00000014` (pane-1) and
 * `b00000015` (pane-2).
 */
interface LegacyShell { id: string; toolUseId: string; description: string; command: string; startedAtOffsetMs: number; outputFile: string }
interface Legacy { cleared: string[]; seen: string[]; running: Record<string, { file: string; shells: LegacyShell[] }> }
const legacy = fixture('legacy-layout/shells.json') as Legacy
const REAL = [
  { pane: 'pane-1', slot: 1, id: 'b00000014' },
  { pane: 'pane-2', slot: 24, id: 'b00000015' },
]

describe('4. legacy running shells after an upgrade launch: confirmed, or held, never dropped, never proved without proof', () => {
  const base = T0
  const now = base + 5 * H
  const shells = REAL.map((r) => ({ ...r, file: legacy.running[r.pane]!.file, s: legacy.running[r.pane]!.shells.find((x) => x.id === r.id)! }))
  const state = () => {
    const running: Record<string, { file: string; shells: unknown[] }> = {}
    for (const x of shells) running[x.pane] = { file: x.file, shells: [{ id: x.s.id, toolUseId: x.s.toolUseId, description: x.s.description, command: x.s.command, startedAt: base + x.s.startedAtOffsetMs, outputFile: x.s.outputFile }] }
    return { cleared: legacy.cleared, seen: legacy.seen, running }
  }
  /** `quiet`: their outputs last written two hours ago (a dev server that logs nothing): no fresh write to prove them alive. */
  const world = (quiet = false) => {
    const transcripts: Record<string, string[]> = {}
    const outputs: Record<string, { text: string; mtime: number; born?: number }> = {}
    for (const x of shells) {
      const at = base + x.s.startedAtOffsetMs
      const l = [bashUse(x.s.toolUseId, at, x.s.command, x.s.description), bgResult(x.s.toolUseId, x.s.id, at + 500, x.s.outputFile)]
      for (let i = 0; i < 400; i++) l.push(filler(at + 1_000 + i * 1_000, 2_000))
      transcripts[x.file] = l
      outputs[x.s.outputFile] = { text: 'placeholder\n', mtime: quiet ? now - 2 * H : now - 5_000, born: at + 500 }
    }
    return { transcripts, outputs, held: shells.map((x) => x.s.outputFile) }
  }
  const panes = shells.map((x) => ({ id: x.pane, slot: x.slot, file: x.file }))

  it('both still running: each proved by a look on the first scan, with its launch record, while its session is still read', async () => {
    const h = harness({ now, panes, ...world(), pageBytes: 16 * 1024, restore: state() })
    await h.scan()
    for (const x of shells) {
      expect(h.f.reading!(x.pane)).toBe(true)
      const rows = h.view(x.pane)
      expect(rows.map((s) => s.id)).toEqual([x.id])
      expect(rows[0]).toMatchObject({ state: 'running', alive: true, description: x.s.description, startedAt: base + x.s.startedAtOffsetMs })
      expect(rows[0]!.checkedAt).toBeUndefined()
    }
    expect(h.f.quitReasons!().join(' ')).toMatch(/2 background commands are still running/)
    // The read made whole: the same two rows, from their launch records.
    for (const x of shells) await h.readAll(x.pane)
    for (const x of shells) expect(h.view(x.pane)).toEqual([expect.objectContaining({ id: x.id, state: 'running', alive: true })])
  })
  it('no look possible yet: both listed as saved, held, under "may still be running"; neither dropped nor proved', async () => {
    const h = harness({ now, panes, ...world(true), pageBytes: 16 * 1024, restore: state() })
    h.state.writersFail = true
    for (let i = 0; i < 3; i++) {
      for (const x of shells) {
        const rows = h.view(x.pane)
        expect(rows.map((s) => s.id)).toEqual([x.id])
        expect(rows[0]).toMatchObject({ state: 'running', alive: false, checkedAt: null })
      }
      const said = h.f.quitReasons!().join(' ')
      expect(said).toMatch(/^2 background commands \(.*\) may still be running/)
      await h.scan()
    }
  })
})

/**
 * Round 4 of the quest accuracy work, the shells part:
 *  - liveness clocks: spacing between looks on a monotonic clock, each look
 *    stamped when it was acquired, a look across a sleep, wake or clock jump
 *    no look at all;
 *  - a failed listing (helper folder, task folder) is "not read", retried,
 *    never an empty folder;
 *  - a shell some process holds open to write shows at once while its
 *    session is still being read, and a foreground call at work does not;
 *  - saved shells shown while their session is read are looked at, not
 *    shown on trust;
 *  - first launch: a cold start from the legacy saved shape (scrubbed from a
 *    real ~/.harnes/layout.json) and a first read stopped half way and
 *    started again end where an uninterrupted read ends, losing no CLEAR or
 *    seen mark and no unresolved shell.
 *
 * Fixtures are synthetic or scrubbed, in the shapes Claude Code and older
 * harNES builds write.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { realDeps, startShells, UNCONFIRMED_MS, type ShellsDeps, type WriterSet } from '../main'
import { lsofHolding } from './lsofStandIn'
import { isResolvedState, runsCommand, type ShellFacts, type ShellsView, type ShellView } from '../core'
import type { MainHost } from '../../../main/host'

const L = (o: unknown) => JSON.stringify(o)
const H = 60 * 60_000
const T0 = Date.parse('2026-12-11T10:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const fixture = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'))

const tasksOf = (transcript: string) => `/private/tmp/claude-501/${path.basename(path.dirname(transcript))}/${path.basename(transcript, '.jsonl')}/tasks`
const outOf = (transcript: string, id: string) => `${tasksOf(transcript)}/${id}.output`

const bashUse = (toolId: string, at: number, command: string, description: string, background = true) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description, ...(background ? { run_in_background: true } : {}) } }] } })
const bgResult = (toolId: string, id: string, at: number, file: string) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${file}.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: file },
  })
const enqueue = (id: string, toolId: string, status: string, summary: string, at: number) =>
  L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${toolId}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>` })
const filler = (at: number, bytes = 1000) => L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'x'.repeat(bytes) } })

interface PaneSpec { id: string; slot: number; file: string }

interface Opts {
  now: number
  panes: PaneSpec[]
  transcripts: Record<string, string[]>
  /** Output files by path: text, last write, birth. */
  outputs?: Record<string, { text: string; mtime: number; born?: number }>
  /** Output paths some process holds to write. */
  held?: string[]
  pageBytes?: number
  facts?: Map<string, { through: number; facts: ShellFacts }>
  restore?: unknown
  /** Helper transcripts by parent transcript. */
  children?: Record<string, string[]>
}

function harness(o: Opts) {
  let now = o.now
  let mono = 1_000_000
  let epoch = 0
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const borns = new Map<string, number>()
  // A transcript was last written as the harness starts (its newest line).
  for (const [f, lines] of Object.entries(o.transcripts)) {
    files.set(f, lines.join('\n') + '\n')
    mtimes.set(f, o.now)
  }
  for (const [f, x] of Object.entries(o.outputs ?? {})) {
    files.set(f, x.text)
    mtimes.set(f, x.mtime)
    if (x.born !== undefined) borns.set(f, x.born)
  }
  const state = {
    held: new Set((o.held ?? []).map((f) => f.replace(/^\/private/, ''))),
    writersFail: false,
    filesFail: false,
    childrenFail: false,
    /** Called inside every look for writers (a sleep can fall in the middle of one). */
    duringLook: null as null | (() => void),
  }
  const facts = o.facts ?? new Map<string, { through: number; facts: ShellFacts }>()
  const bytes = (f: string) => Buffer.byteLength(files.get(f) ?? '')
  const writers = vi.fn(async (list: readonly string[]): Promise<WriterSet | null> => {
    state.duringLook?.()
    if (state.writersFail) return null
    const held = list.map((f) => f.replace(/^\/private/, '')).filter((f) => state.held.has(f))
    return Object.assign(new Set(held), { pids: new Map<string, number[]>() })
  })
  const deps: ShellsDeps = {
    now: () => now,
    mono: () => mono,
    epoch: () => epoch,
    appStartedAt: o.now - H,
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
    // As watcher readTail: a read that began past byte 0 drops its partial first line.
    tail: async (f, n) => {
      const text = files.get(f) ?? ''
      if (Buffer.byteLength(text) <= n) return text
      const cut = Buffer.from(text).subarray(-n).toString('utf8')
      return cut.slice(cut.indexOf('\n') + 1)
    },
    head: async (f, n) => (files.get(f) ?? '').slice(0, n),
    tasksDir: tasksOf,
    files: async (dir) => {
      if (state.filesFail) return null
      return [...files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => ({ name: f.slice(dir.length + 1), file: f, mtimeMs: mtimes.get(f) ?? now, bornMs: borns.get(f) ?? (mtimes.get(f) ?? now) - H }))
    },
    children: async (t) => (state.childrenFail ? null : (o.children?.[t] ?? [])),
    writers,
    loadFacts: async (t) => facts.get(t) ?? null,
    saveFacts: async (t, through, f) => { facts.set(t, { through, facts: JSON.parse(JSON.stringify(f)) }) },
    reveal: vi.fn(),
    pageBytes: o.pageBytes ?? 64 * 1024,
  }
  const panes = new Map<string, unknown>(o.panes.map((p) => [p.id, { id: p.id, slot: p.slot, label: null, kind: 'agent', cwd: `/p/site-${p.slot}`, startedAt: o.now - 2 * H, watcher: { transcriptPath: p.file }, ports: [] }]))
  const host = { panes, push: vi.fn(), settled: () => true, teardowns: () => [], on: () => () => {} } as unknown as MainHost
  const f = startShells(host, deps)
  if (o.restore !== undefined) f.restore!(o.restore)
  return {
    f, state, files, mtimes, facts, writers,
    now: () => now,
    /** Time passes on both clocks. */
    later: (ms: number) => { now += ms; mono += ms },
    /** The wall clock moved by `wall`, the monotonic one by `steady` (a nudge under the host's jump threshold). */
    skew: (wall: number, steady: number) => { now += wall; mono += steady },
    sleep: () => { epoch += 1 },
    scan: () => f.scanNow(),
    view: (pane: string): ShellView[] => ((f.snapshot!() as ShellsView)[pane] ?? []),
    all: () => f.snapshot!() as ShellsView,
  }
}

// --- liveness clocks ---------------------------------------------------------------------

describe('liveness clocks: monotonic spacing, stamped at acquisition', () => {
  const file = '/projects/-p-site/sess-a.jsonl'
  const lines = [bashUse('toolu_q', T0, 'placeholder', 'Placeholder'), bgResult('toolu_q', 'bquiet001', T0, outOf(file, 'bquiet001'))]
  const setup = () => harness({ now: T0 + H, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, outputs: { [outOf(file, 'bquiet001')]: { text: 'x\n', mtime: T0 } } })

  it('a wall clock nudged forward (under the jump threshold) cannot shorten the spacing between the two looks', async () => {
    const h = setup()
    await h.scan()
    expect(h.view('a')[0]!.state).toBe('running')
    // The wall says a minute and a second; only 50 s really passed (wall time as the gap would confirm here).
    h.skew(UNCONFIRMED_MS + 1_000, 50_000)
    await h.scan()
    expect(h.view('a')[0]!.state).toBe('running')
    h.later(61_000)
    await h.scan()
    expect(h.view('a')[0]!.state).toBe('outcome-unknown')
  })
  it('a look whose acquisition spans a sleep or wake is no look: no miss, no proof, tried again', async () => {
    const h = setup()
    h.state.duringLook = () => h.sleep()
    await h.scan()
    h.later(61_000)
    await h.scan()
    h.later(61_000)
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ state: 'running', alive: false })
    h.state.duringLook = null
    h.later(61_000)
    await h.scan()
    expect(h.view('a')[0]!.state).toBe('running')
    h.later(61_000)
    await h.scan()
    expect(h.view('a')[0]!.state).toBe('outcome-unknown')
  })
})

// --- failed listings ---------------------------------------------------------------------

describe('a failed listing is "not read", retried, never an empty folder', () => {
  const file = '/projects/-p-site/sess-b.jsonl'
  const child = '/projects/-p-site/sess-b/subagents/agent-a1234567890abcdef.jsonl'

  it('the helper folder: until a listing works the session is not whole, and its helper\'s shell is found once it does', async () => {
    const h = harness({
      now: T0 + 60_000,
      panes: [{ id: 'a', slot: 2, file }],
      transcripts: { [file]: [filler(T0 - H, 100)], [child]: [bashUse('toolu_h', T0, 'npx serve', 'Serve it'), bgResult('toolu_h', 'bchild001', T0, outOf(file, 'bchild001'))] },
      children: { [file]: [child] },
      held: [outOf(file, 'bchild001')],
      outputs: { [outOf(file, 'bchild001')]: { text: 'up\n', mtime: T0 + 50_000 } },
    })
    h.state.childrenFail = true
    await h.scan()
    expect(h.f.complete('a')).toBe(false)
    expect(h.f.reading!('a')).toBe(true)
    h.state.childrenFail = false
    h.later(3_000)
    await h.scan()
    await h.scan()
    expect(h.f.complete('a')).toBe(true)
    expect(h.view('a').map((s) => s.id)).toEqual(['bchild001'])
  })
  it('the task folder: a failed listing leaves the look for held outputs undone, and it is tried again', async () => {
    const h = harness({
      now: T0 + 60_000,
      panes: [{ id: 'a', slot: 2, file }],
      // Named by Claude Code's own task status line (round 5: a writer alone is no row).
      transcripts: { [file]: [filler(T0 - H, 100), L({ type: 'attachment', timestamp: iso(T0 - H), attachment: { type: 'task_status', taskType: 'local_bash', taskId: 'bheld0001', description: 'Serve' } })] },
      held: [outOf(file, 'bheld0001')],
      outputs: { [outOf(file, 'bheld0001')]: { text: 'up\n', mtime: T0 + 50_000 } },
    })
    h.state.filesFail = true
    await h.scan()
    expect(h.view('a')).toEqual([])
    expect(h.f.complete('a')).toBe(false)
    h.state.filesFail = false
    h.later(10_000)
    await h.scan()
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bheld0001', state: 'running', alive: true })])
    expect(h.f.complete('a')).toBe(true)
  })
})

// --- a live shell while its session is still being read ------------------------------------

describe('a shell held open to write shows at once while its session is still being read', () => {
  const file = '/projects/-p-site/sess-c.jsonl'
  const many = (n: number, from: number) => Array.from({ length: n }, (_, i) => filler(from + i * 1000))

  it('launched near the end: shown RUNNING at once, named from the transcript\'s end', async () => {
    const out = outOf(file, 'blive0001')
    const h = harness({
      now: T0 + 2 * H,
      pageBytes: 4096,
      panes: [{ id: 'a', slot: 3, file }],
      transcripts: { [file]: [...many(200, T0), bashUse('toolu_l', T0 + 2 * H - 60_000, 'npm run dev', 'Serve the site'), bgResult('toolu_l', 'blive0001', T0 + 2 * H - 59_000, out)] },
      held: [out],
      outputs: { [out]: { text: 'ready\n', mtime: T0 + 2 * H - 10_000, born: T0 + 2 * H - 59_000 } },
    })
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'blive0001', state: 'running', alive: true, description: 'Serve the site' })])
    expect(h.f.quitReasons!()).toEqual(['1 background command is still running (P3 SITE-3). Quitting stops it.'])
  })
  it('launched long ago (out of the transcript\'s end): shown at once, its launch details filled in when the read reaches them', async () => {
    const out = outOf(file, 'bold00001')
    const h = harness({
      now: T0 + 2 * H,
      pageBytes: 64 * 1024,
      panes: [{ id: 'a', slot: 3, file }],
      transcripts: { [file]: [bashUse('toolu_o', T0, 'python3 -m http.server', 'Serve the mocks'), bgResult('toolu_o', 'bold00001', T0 + 1000, out), ...many(2000, T0 + 2000)] },
      held: [out],
      outputs: { [out]: { text: 'up\n', mtime: T0 + H, born: T0 + 1000 } },
    })
    await h.scan()
    // The first page of reading reached its launch already? Not with two megabytes in front of the page: shown, unnamed.
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bold00001', state: 'running', alive: true })])
    for (let i = 0; i < 60 && h.f.reading!('a'); i++) {
      h.later(3_000)
      await h.scan()
    }
    expect(h.f.reading!('a')).toBe(false)
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bold00001', state: 'running', description: 'Serve the mocks' })])
  })
  it('a foreground Bash call at work holds its own output: never shown as a background shell', async () => {
    const out = outOf(file, 'bfore0001')
    const h = harness({
      now: T0 + 2 * H,
      pageBytes: 4096,
      panes: [{ id: 'a', slot: 3, file }],
      transcripts: { [file]: [...many(200, T0), bashUse('toolu_f', T0 + 2 * H - 30_000, 'npm test', 'Run the tests', false)] },
      held: [out],
      outputs: { [out]: { text: 'running\n', mtime: T0 + 2 * H - 1_000, born: T0 + 2 * H - 29_000 } },
    })
    await h.scan()
    expect(h.view('a')).toEqual([])
    for (let i = 0; i < 60 && h.f.reading!('a'); i++) {
      h.later(3_000)
      await h.scan()
    }
    expect(h.view('a')).toEqual([])
  })
  it('a failed listing or look while reading concludes nothing, and is tried again', async () => {
    const out = outOf(file, 'blive0002')
    const h = harness({
      now: T0 + 2 * H,
      pageBytes: 4096,
      panes: [{ id: 'a', slot: 3, file }],
      transcripts: { [file]: [...many(400, T0), bashUse('toolu_l', T0 + 2 * H - 60_000, 'npm run dev', 'Serve the site'), bgResult('toolu_l', 'blive0002', T0 + 2 * H - 59_000, out)] },
      held: [out],
      outputs: { [out]: { text: 'ready\n', mtime: T0 + 2 * H - 10_000, born: T0 + 2 * H - 59_000 } },
    })
    h.state.writersFail = true
    await h.scan()
    expect(h.view('a')).toEqual([])
    h.state.writersFail = false
    h.later(10_000)
    await h.scan()
    expect(h.view('a').map((s) => s.id)).toEqual(['blive0002'])
  })
})

// --- first launch -------------------------------------------------------------------------

/**
 * THE LEGACY SAVED SHAPE, scrubbed from a real ~/.harnes/layout.json
 * (`features.shells` as an older build wrote it: cleared, seen, and running
 * shells per pane with their transcript; no records). Ids, panes, paths and
 * text are placeholders; lengths and the shape are the real file's.
 */
interface LegacyShell { id: string; toolUseId: string; description: string; command: string; startedAtOffsetMs: number; outputFile: string }
interface Legacy { cleared: string[]; seen: string[]; running: Record<string, { file: string; shells: LegacyShell[] }> }
const legacy = fixture('legacy-layout/shells.json') as Legacy

/** The saved state as the old build wrote it (startedAt absolute again). */
function legacyState(base: number): unknown {
  const running: Record<string, { file: string; shells: unknown[] }> = {}
  for (const [pane, v] of Object.entries(legacy.running)) {
    running[pane] = { file: v.file, shells: v.shells.map((s) => ({ id: s.id, toolUseId: s.toolUseId, description: s.description, command: s.command, startedAt: base + s.startedAtOffsetMs, outputFile: s.outputFile })) }
  }
  return { cleared: legacy.cleared, seen: legacy.seen, running }
}

/**
 * The world those saved shells live in, at first launch of the new build:
 * pane-1's shell still at work (its output held); pane-2's first one quiet
 * with nothing holding it and no word of its end, its second finished
 * cleanly (notice), its third failed (exit 1). Each transcript is long, so
 * the first read takes many ticks.
 */
function firstLaunch(base: number) {
  const panes: PaneSpec[] = Object.entries(legacy.running).map(([id, v], i) => ({ id, slot: i + 1, file: v.file }))
  const transcripts: Record<string, string[]> = {}
  const outputs: Record<string, { text: string; mtime: number; born?: number }> = {}
  const held: string[] = []
  for (const [pane, v] of Object.entries(legacy.running)) {
    const lines: string[] = []
    for (const [k, s] of v.shells.entries()) {
      const at = base + s.startedAtOffsetMs
      lines.push(bashUse(s.toolUseId, at, s.command, s.description), bgResult(s.toolUseId, s.id, at + 500, s.outputFile))
      for (let i = 0; i < 60; i++) lines.push(filler(at + 1000 + i * 1000, 2000))
      const kind = pane === 'pane-1' ? 'held' : (['quiet', 'completed', 'failed'] as const)[k]
      if (kind === 'completed') lines.push(enqueue(s.id, s.toolUseId, 'completed', `Background command "${s.description}" completed (exit code 0)`, at + 120_000))
      if (kind === 'failed') lines.push(enqueue(s.id, s.toolUseId, 'failed', `Background command "${s.description}" failed with exit code 1`, at + 120_000))
      outputs[s.outputFile] = { text: 'placeholder\n', mtime: kind === 'held' ? base + 5 * H - 5_000 : at + 60_000, born: at + 500 }
      if (kind === 'held') held.push(s.outputFile)
    }
    transcripts[v.file] = lines
  }
  return { panes, transcripts, outputs, held }
}

/** What a board shows of the shells, comparable across runs. */
const board = (all: ShellsView) => Object.fromEntries(Object.entries(all).map(([pane, list]) => [pane, list.map((s) => ({ id: s.id, state: s.state, alive: s.alive, description: s.description, exitCode: s.exitCode ?? null })).sort((a, b) => a.id.localeCompare(b.id))]))

/** While a first read is going: nothing DONE or ended on screen, and a RUNNING row is proven alive unless harNES could not look. */
function checkReading(h: ReturnType<typeof harness>, panes: PaneSpec[]): void {
  for (const p of panes) {
    if (!h.f.reading!(p.id)) continue
    for (const s of h.view(p.id)) {
      expect(isResolvedState(s.state), `${s.id} ${s.state} while reading`).toBe(false)
    }
  }
}

describe('first launch: the legacy saved shape, read cold', () => {
  const base = T0
  const now = base + 5 * H

  it('every legacy running shell is listed while its session is read, looked at (not shown on trust), and ends on its own evidence', async () => {
    const w = firstLaunch(base)
    const h = harness({ now, pageBytes: 16 * 1024, ...w, restore: legacyState(base) })
    await h.scan()
    // Not lost: all four are rows at once, under their own panes.
    expect(h.view('pane-1').map((s) => s.id)).toEqual(['b00000014'])
    expect(h.view('pane-2').map((s) => s.id).sort()).toEqual(['b00000015', 'b00000016', 'b00000017'])
    // Looked at: the held one is proven alive while its session is still being read.
    expect(h.f.reading!('pane-1')).toBe(true)
    expect(h.view('pane-1')[0]).toMatchObject({ state: 'running', alive: true })
    checkReading(h, w.panes)
    for (let i = 0; i < 80 && (h.f.reading!('pane-1') || h.f.reading!('pane-2')); i++) {
      h.later(3_000)
      await h.scan()
      checkReading(h, w.panes)
    }
    h.later(61_000)
    await h.scan()
    h.later(61_000)
    await h.scan()
    expect(board(h.all())).toEqual({
      'pane-1': [{ id: 'b00000014', state: 'running', alive: true, description: '[text:33]', exitCode: null }],
      'pane-2': [
        { id: 'b00000015', state: 'outcome-unknown', alive: false, description: '[text:47]', exitCode: null },
        { id: 'b00000017', state: 'failed', alive: false, description: '[text:33]', exitCode: 1 },
      ],
    })
    // Every CLEAR and seen mark the old build saved is kept.
    const saved = h.f.persist!() as { cleared: string[]; seen: string[] }
    expect(saved.cleared).toEqual(expect.arrayContaining(legacy.cleared))
    expect(saved.seen).toEqual(expect.arrayContaining(legacy.seen))
  })
})

describe('first launch: a first read stopped half way and started again', () => {
  const base = T0
  const now = base + 5 * H

  async function run(stopAfter: number | null) {
    const w = firstLaunch(base)
    const facts = new Map<string, { through: number; facts: ShellFacts }>()
    let h = harness({ now, pageBytes: 16 * 1024, ...w, facts, restore: legacyState(base) })
    let ticks = 0
    const step = async () => {
      await h.scan()
      checkReading(h, w.panes)
      // Long enough between ticks for a checkpoint to be written (one per 30 s per session).
      h.later(31_000)
      ticks += 1
    }
    if (stopAfter !== null) {
      for (let i = 0; i < stopAfter; i++) await step()
      expect(h.f.reading!('pane-1') || h.f.reading!('pane-2')).toBe(true)
      // QUIT MID-READ: what the board saves, and the checkpoints on disk, are all the next launch has.
      const saved = JSON.parse(JSON.stringify(h.f.persist!()))
      const at = h.now()
      h = harness({ now: at, pageBytes: 16 * 1024, ...w, facts, restore: saved })
    }
    for (let i = 0; i < 80 && (h.f.reading!('pane-1') || h.f.reading!('pane-2')); i++) await step()
    for (let i = 0; i < 4; i++) await step()
    return { h, ticks }
  }

  it('ends exactly where an uninterrupted read ends: same rows, same states, every mark kept, nothing unproven shown on the way', async () => {
    const whole = await run(null)
    const cut = await run(2)
    expect(board(cut.h.all())).toEqual(board(whole.h.all()))
    const a = whole.h.f.persist!() as { cleared: string[]; seen: string[]; records: Array<{ nativeId: string; state: string }> }
    const b = cut.h.f.persist!() as { cleared: string[]; seen: string[]; records: Array<{ nativeId: string; state: string }> }
    expect(new Set(b.cleared)).toEqual(new Set(a.cleared))
    expect(new Set(b.seen)).toEqual(new Set(a.seen))
    expect(b.cleared).toEqual(expect.arrayContaining(legacy.cleared))
    expect(b.seen).toEqual(expect.arrayContaining(legacy.seen))
    expect(b.records.map((r) => [r.nativeId, r.state]).sort()).toEqual(a.records.map((r) => [r.nativeId, r.state]).sort())
  })
  it('the board saved mid-read keeps every legacy shell and no shell the read had only half seen', async () => {
    const w = firstLaunch(base)
    const h = harness({ now, pageBytes: 16 * 1024, ...w, restore: legacyState(base) })
    await h.scan()
    h.later(31_000)
    await h.scan()
    expect(h.f.reading!('pane-2')).toBe(true)
    const saved = h.f.persist!() as { records: Array<{ nativeId: string }>; running: Record<string, { shells: Array<{ id: string }> }> }
    const ids = saved.records.map((r) => r.nativeId)
    for (const v of Object.values(legacy.running)) for (const s of v.shells) expect(ids).toContain(s.id)
  })
})

// --- the writer look's control, on this machine -------------------------------------------

describe('realDeps: every look for writers carries a control harNES holds to write', () => {
  it('a file held open to write is found, one not held is not, and the look itself is not null', { timeout: 60_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shells-ctl-'))
    try {
      const held = path.join(dir, 'held.output')
      const idle = path.join(dir, 'idle.output')
      fs.writeFileSync(idle, 'x')
      const fd = fs.openSync(held, 'a')
      // A stand-in for `lsof`; the real one is asked once, in shells.lsofHangs.test.ts.
      const deps = realDeps(() => {}, path.join(dir, 'cache'), undefined, { cmd: lsofHolding(dir, [fs.realpathSync(held)]), limitMs: 60_000 })
      try {
        const r = await deps.writers!([fs.realpathSync(held), fs.realpathSync(idle)])
        if (r === null) throw new Error('the look failed')
        const fold = (f: string) => fs.realpathSync(f).replace(/^\/private\/(tmp|var)(?=\/)/, '/$1')
        expect(r.has(fold(held))).toBe(true)
        expect(r.has(fold(idle))).toBe(false)
        // The control itself is never reported as a shell's writer.
        expect([...r].some((f) => f.includes('writer-control'))).toBe(false)
      } finally {
        fs.closeSync(fd)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('runsCommand: a process runs a monitor\'s command only when its own words are in its command line', () => {
  it('matches the eval form Claude Code runs, not another command; quoted words are skipped, an empty command never matches', () => {
    const cmd = 'tail -f /tmp/placeholder.log | grep --line-buffered ERROR'
    expect(runsCommand(`/bin/zsh -c source /x.sh 2>/dev/null || true && eval '${cmd}' < /dev/null`, cmd)).toBe(true)
    expect(runsCommand("/bin/zsh -c eval 'npm run build' < /dev/null", cmd)).toBe(false)
    expect(runsCommand(null, cmd)).toBe(false)
    expect(runsCommand('/bin/zsh -c eval', '')).toBe(false)
    expect(runsCommand("/bin/zsh -c eval 'echo '\\''hi'\\'' && sleep 300'", "echo 'hi' && sleep 300")).toBe(true)
  })
})

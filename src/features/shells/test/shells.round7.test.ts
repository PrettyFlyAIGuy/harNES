/**
 * Round 7 of the quest accuracy work, the shells part:
 *  1. a running shell no look this run has confirmed (legacy entries before their first look, or
 *     a checkpoint's proof of life from
 *     before the restart) never reads RUNNING and is in no live count: it
 *     reads UNCONFIRMED with when it was last seen running, and a quit names
 *     it under "may still be running";
 *  2. a Monitor binds a process only when the process's own argument list IS
 *     the command (executable first, the rest whole and in order to the end),
 *     or the shell Claude Code gave the whole command: never `tail -f sleep
 *     10` for `sleep 10`;
 *  3. ends: TIME LIMIT needs the output file's final write or the wrapper's
 *     own line, never the notice's time; once proved it is saved with the
 *     record and outlives the file; a bare killed notice from
 *     before the pane started is KILLED, cause not on record;
 *  4. the time-located launch lookup keeps a proven launch read at the cap,
 *     and goes on from where a capped look stopped;
 *  5. a shell first seen under a guessed binding stays OWNER UNKNOWN until
 *     that binding is proved, whatever becomes of the watcher.
 *
 * Fixtures are synthetic or scrubbed (placeholders for all text).
 */

import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { ORPHAN_UNKNOWN, type QuestRecord } from '@core/quests'
import { mercWork } from '@core/subagents'
import { QuestStore, setBoardQuests } from '../../../main/quests'
import { atTime } from '@core/questPlain'
import { absorb, bookFacts, clockOf, commandTitle, isLive, judge, newBook, reasonText, runsCommand, shellFromRecord, shellQuestRecord, viewOf, type ShellsView, type ShellView } from '../core'
import { launchLines, startShells, windowLines, WINDOW_MAX_BYTES, type LaunchCont, type ShellsDeps, type WriterSet } from '../main'
import { shellsRenderer } from '../renderer'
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
interface PaneSpec { id: string; slot: number; file: string; agentPid?: number; binding?: { proof: string } }

interface Opts {
  now: number
  panes: PaneSpec[]
  transcripts: Record<string, string[]>
  outputs?: Record<string, { text: string; mtime: number; born?: number }>
  held?: string[]
  pageBytes?: number
  restore?: unknown
  procs?: Procs | null
  appStartedAt?: number
  loadFacts?: ShellsDeps['loadFacts']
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
  const state = { held: new Set((o.held ?? []).map((f) => f.replace(/^\/private/, ''))), writersFail: false, procs: o.procs ?? null, windowBytes: [] as number[], ino: new Map<string, number>() }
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
    loadFacts: o.loadFacts ?? (async () => null),
    saveFacts: async () => {},
    reveal: vi.fn(),
    pageBytes: o.pageBytes ?? 1024 * 1024,
    // As realDeps: one descriptor's bytes, its identity (dev, ino) handed on for a continuation.
    launchWindow: async (f, from, to, opts) => {
      const buf = Buffer.from(files.get(f) ?? '')
      let n = 0
      const got = await launchLines(async (pos, len) => { const b = buf.subarray(pos, Math.min(buf.length, pos + len)); n += b.length; return b }, buf.length, { dev: 1, ino: state.ino.get(f) ?? 1 }, from, to, opts)
      state.windowBytes.push(n)
      return got
    },
  }
  const panes = new Map<string, Record<string, unknown>>(o.panes.map((p) => [p.id, {
    id: p.id, slot: p.slot, label: null, kind: 'agent', cwd: `/p/site-${p.slot}`, startedAt: o.now - 2 * H, watcher: { transcriptPath: p.file }, ports: [], claudePid: p.agentPid ? { pid: p.agentPid } : null, configDir: null,
    ...(p.binding ? { binding: { sessionId: path.basename(p.file, '.jsonl'), generation: 0, since: null, ...p.binding } } : {}),
  }]))
  const host = { panes, push: vi.fn(), settled: () => true, teardowns: () => [], on: () => () => {} } as unknown as MainHost
  const f = startShells(host, deps)
  if (o.restore !== undefined) f.restore!(o.restore)
  return {
    f, state, files, mtimes, panes,
    later: (ms: number) => { now += ms; mono += ms },
    scan: async () => { await f.scanNow(); now += 3_000; mono += 3_000 },
    snap: () => f.snapshot!() as ShellsView,
    view: (pane: string): ShellView[] => ((f.snapshot!() as ShellsView)[pane] ?? []),
    readAll: async (pane: string) => { for (let i = 0; i < 400 && f.reading!(pane); i++) await f.scanNow() },
  }
}

/** A band line's class, whether it draws the running square, and its age text. */
function bandText(band: unknown): Array<{ cls: string; square: boolean; age: string }> | null {
  if (!Array.isArray(band)) return null
  const text = (n: unknown): string => (n == null || typeof n === 'boolean' ? '' : typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(text).join('') : text((n as { props?: { children?: unknown } }).props?.children))
  const find = (n: unknown, f: (p: Record<string, unknown>) => boolean): boolean => {
    if (!n || typeof n !== 'object') return false
    if (Array.isArray(n)) return n.some((c) => find(c, f))
    const p = (n as { props?: Record<string, unknown> }).props ?? {}
    return f(p) || find(p['children'], f)
  }
  return band.map((el: { props: { className: string; children: unknown[] } }) => ({
    cls: el.props.className,
    square: find(el, (p) => p['className'] === 'run-sq'),
    age: text((el.props.children as unknown[]).find((c) => (c as { props?: { className?: string } })?.props?.className === 'sub camp-band-age')).trim(),
  }))
}

/** What the window draws for a pane's shells: each row's word and peek, the card's chip, the band. */
function drawn(view: ShellsView, pane: string) {
  const ui = shellsRenderer.useFeature({ snap: { features: { shells: view } } } as never)
  const [camp] = pane === ORPHAN_UNKNOWN ? ui.questOrphanCamps!(pane) : ui.questCamps!(pane)
  return {
    words: camp ? camp.mercs.map((m) => camp.word!(m)) : [],
    peeks: camp ? camp.mercs.map((m) => camp.peek!(m)) : [],
    whys: camp ? camp.mercs.map((m) => camp.utility!.why!(m)) : [],
    chip: ui.cardChip!(pane),
    band: ui.bandLines!(pane, () => {}),
  }
}

afterEach(() => setBoardQuests(null))

// --- 1. running, unconfirmed ---------------------------------------------------------------------

interface LegacyShell { id: string; toolUseId: string; description: string; command: string; startedAtOffsetMs: number; outputFile: string }
interface Legacy { cleared: string[]; seen: string[]; running: Record<string, { file: string; shells: LegacyShell[] }> }
const legacy = fixture('legacy-layout/shells.json') as Legacy

describe('1. a running shell no look this run has confirmed: UNCONFIRMED, in no live count', () => {
  const REAL = [
    { pane: 'pane-1', slot: 1, id: 'b00000014' },
    { pane: 'pane-2', slot: 24, id: 'b00000015' },
  ]
  const base = T0
  const now = base + 5 * H
  const shells = REAL.map((r) => ({ ...r, file: legacy.running[r.pane]!.file, s: legacy.running[r.pane]!.shells.find((x) => x.id === r.id)! }))
  const state = () => {
    const running: Record<string, { file: string; shells: unknown[] }> = {}
    for (const x of shells) running[x.pane] = { file: x.file, shells: [{ id: x.s.id, toolUseId: x.s.toolUseId, description: x.s.description, command: x.s.command, startedAt: base + x.s.startedAtOffsetMs, outputFile: x.s.outputFile }] }
    return { cleared: legacy.cleared, seen: legacy.seen, running }
  }
  const world = () => {
    const transcripts: Record<string, string[]> = {}
    const outputs: Record<string, { text: string; mtime: number; born?: number }> = {}
    for (const x of shells) {
      const at = base + x.s.startedAtOffsetMs
      const l = [bashUse(x.s.toolUseId, at, x.s.command, x.s.description), bgResult(x.s.toolUseId, x.s.id, at + 500, x.s.outputFile)]
      for (let i = 0; i < 400; i++) l.push(filler(at + 1_000 + i * 1_000, 2_000))
      transcripts[x.file] = l
      outputs[x.s.outputFile] = { text: 'placeholder\n', mtime: now - 2 * H, born: at + 500 }
    }
    return { transcripts, outputs, held: shells.map((x) => x.s.outputFile) }
  }
  const panes = shells.map((x) => ({ id: x.pane, slot: x.slot, file: x.file }))

  it('legacy shells before their first look: UNCONFIRMED (never RUNNING), "not checked yet", no chip, no band, nothing at work, "may still be running"', async () => {
    const h = harness({ now, panes, ...world(), pageBytes: 16 * 1024, restore: state() })
    h.state.writersFail = true
    for (let i = 0; i < 2; i++) {
      const snap = h.snap()
      for (const x of shells) {
        expect(h.view(x.pane)).toEqual([expect.objectContaining({ id: x.id, state: 'running', alive: false, checkedAt: null })])
        expect(isLive(h.view(x.pane)[0]!)).toBe(false)
        const d = drawn(snap, x.pane)
        expect(d.words).toEqual(['UNCONFIRMED'])
        expect(d.peeks).toEqual(['not checked yet'])
        expect(d.chip).toBeNull()
        // In the band only as held: dim, no running square, no running time.
        expect(bandText(d.band)).toEqual([{ cls: 'merc held camp-band shell-band', square: false, age: 'not confirmed' }])
        expect(mercWork(h.f.workLists!(x.pane) as never)).toMatchObject({ commands: 0, busy: 0 })
      }
      const said = h.f.quitReasons!().join(' ')
      expect(said).toMatch(/^2 background commands \(.*\) may still be running/)
      expect(said).not.toMatch(/still running \(/)
      expect(h.f.atTeardown!()).toEqual([])
      await h.scan()
    }
    // A look that works: RUNNING, in the chip and the band, at work.
    h.state.writersFail = false
    h.later(61_000)
    await h.scan()
    for (const x of shells) {
      const d = drawn(h.snap(), x.pane)
      expect(d.words).toEqual(['RUNNING'])
      expect(d.chip).not.toBeNull()
      expect(mercWork(h.f.workLists!(x.pane) as never)).toMatchObject({ commands: 1 })
    }
    expect(h.f.quitReasons!().join(' ')).toMatch(/^2 background commands are still running/)
  })

  it('a checkpoint\'s proof of life from before this harNES started is not this run\'s: held until a look confirms it', async () => {
    const file = '/projects/-p-site/sess-ck.jsonl'
    const out = outOf(file, 'bckpt0001')
    const startAt = T0 + 2 * H
    const lines = [bashUse('toolu_ck', T0, 'npx serve', 'Serve the site'), bgResult('toolu_ck', 'bckpt0001', T0 + 500, out)]
    const book = newBook()
    for (const l of lines) absorb(book, l)
    // Proved alive by the last run a minute before it quit; this run started 20 s ago.
    const lastProof = startAt - 60_000
    book.shells.get('bckpt0001')!.aliveAt = lastProof
    const size = Buffer.byteLength(lines.join('\n') + '\n')
    const h = harness({
      now: startAt + 20_000, appStartedAt: startAt, panes: [{ id: 'a', slot: 3, file }], transcripts: { [file]: lines }, held: [out], outputs: { [out]: { text: 'up\n', mtime: lastProof, born: T0 + 500 } },
      loadFacts: async () => ({ through: size, facts: bookFacts(book, {}) }),
    })
    h.state.writersFail = true
    await h.scan()
    const row = h.view('a')[0]!
    expect(row).toMatchObject({ id: 'bckpt0001', state: 'running', alive: false, checkedAt: lastProof })
    const d = drawn(h.snap(), 'a')
    expect(d.words).toEqual(['UNCONFIRMED'])
    expect(d.peeks).toEqual([`last seen running ${atTime(lastProof, Date.now())}, not confirmed since`])
    expect(d.chip).toBeNull()
    expect(h.f.quitReasons!().join(' ')).toMatch(/may still be running/)
    expect(h.f.atTeardown!()).toEqual([])
    h.state.writersFail = false
    h.later(61_000)
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ state: 'running', alive: true })
    expect(h.view('a')[0]!.checkedAt).toBeUndefined()
    expect(drawn(h.snap(), 'a').words).toEqual(['RUNNING'])
  })
})

// --- 2. a Monitor's process: executable and arguments ---------------------------------------------

describe('2. a Monitor binds a process only when its own argument list is the command', () => {
  it('tail -f sleep 10, echo sleep 10 and sleep 10 20 are not sleep 10; sleep 10 and /bin/sleep 10 are', () => {
    expect(runsCommand('tail -f sleep 10', 'sleep 10')).toBe(false)
    expect(runsCommand('/usr/bin/tail -f sleep 10', 'sleep 10')).toBe(false)
    expect(runsCommand('tail -f /tmp/sleep 10', 'sleep 10')).toBe(false)
    expect(runsCommand('echo sleep 10', 'sleep 10')).toBe(false)
    expect(runsCommand('sleep 10 20', 'sleep 10')).toBe(false)
    expect(runsCommand('sleep 10', 'sleep 10')).toBe(true)
    expect(runsCommand('/bin/sleep 10', 'sleep 10')).toBe(true)
    // Named by path: that path.
    expect(runsCommand('/usr/bin/tail -f a.log', '/usr/bin/tail -f a.log')).toBe(true)
    expect(runsCommand('/opt/tail -f a.log', '/usr/bin/tail -f a.log')).toBe(false)
    // The shell Claude Code gave the whole command still binds.
    expect(runsCommand(`/bin/zsh -c source /s.sh 2>/dev/null || true && eval 'sleep 10' < /dev/null && pwd -P >| /tmp/claude-b-cwd`, 'sleep 10')).toBe(true)
    // ...and its eval of another command does not.
    expect(runsCommand(`/bin/zsh -c eval 'tail -f sleep 10' < /dev/null`, 'sleep 10')).toBe(false)
  })

  it('a same-window descendant `tail -f sleep 10` is not bound to a Monitor for `sleep 10`', async () => {
    const file = '/projects/-p-site/sess-mon8.jsonl'
    const t0 = Date.parse('2026-12-11T19:30:00Z')
    const lines = [monitorUse('toolu_m8', t0, 'sleep 10'), monitorResult('toolu_m8', 'bmon00008', t0 + 900, 300_000)]
    const procs: Procs = new Map([
      [3341, { ppid: 1, birth: t0 - H, command: 'claude' }],
      [40727, { ppid: 3341, birth: t0, command: `/bin/zsh -c eval 'tail -f sleep 10' < /dev/null` }],
      [40728, { ppid: 40727, birth: t0, command: 'tail -f sleep 10' }],
    ])
    const h = harness({ now: t0 + 61_000, panes: [{ id: 'a', slot: 1, file, agentPid: 3341 }], transcripts: { [file]: lines }, procs })
    await h.readAll('a')
    await h.scan()
    const s = (h.f.persist!() as { records: Array<{ nativeId: string; process: { pid: number } | null }> }).records.find((r) => r.nativeId === 'bmon00008')
    expect(s?.process ?? null).toBeNull()
  })
})

// --- 3. ends ---------------------------------------------------------------------------------------

describe('3a. TIME LIMIT: the output file\'s final write, kept with the record once proved', () => {
  const file = '/projects/-p-qdc/sess-p24.jsonl'
  const call = Date.parse('2026-12-11T07:27:11.402Z')
  const result = Date.parse('2026-12-11T07:27:11.412Z')
  const noticeAt = Date.parse('2026-12-11T15:27:11.566Z')
  const finalWrite = Date.parse('2026-12-11T15:27:11.580Z')
  const out = outOf(file, 'b2n7dzfip')
  const lines = (cmd: string, fill = 0) => {
    const l = [bashUse('toolu_p24', call, cmd, 'Serve the mocks'), bgResult('toolu_p24', 'b2n7dzfip', result, out)]
    for (let i = 0; i < fill; i++) l.push(filler(result + 1_000 + i * 1_000, 500))
    l.push(enqueue('b2n7dzfip', 'toolu_p24', 'failed', 'Background command "Serve the mocks" failed with exit code 124', noticeAt))
    return l
  }
  const CMD = 'cd placeholder && timeout 8h python3 -m http.server 8765 --bind 0.0.0.0'
  const withFile = { [out]: { text: 'GET / 200\n\n[exited with code 124]\n', mtime: finalWrite } }

  it('TIME LIMIT now, and after Claude Code removes its output file and harNES restarts (read from the saved record)', async () => {
    const h = harness({ now: finalWrite + H, panes: [{ id: 'a', slot: 24, file }], transcripts: { [file]: lines(CMD) }, outputs: withFile })
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', endedAt: finalWrite, exitCode: 124 })
    const saved = h.f.persist!() as { records: QuestRecord[] }
    expect(saved.records.find((r) => r.nativeId === 'b2n7dzfip')!.extra).toMatchObject({ timeLimit: 'timeout 8h', timeLimitEndAt: finalWrite })
    // Restarted; the output file is gone.
    const h2 = harness({ now: finalWrite + 2 * H, panes: [{ id: 'a', slot: 24, file }], transcripts: { [file]: lines(CMD) }, restore: saved })
    expect(h2.view('a')[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', endedAt: finalWrite })
    await h2.readAll('a')
    await h2.scan()
    expect(h2.view('a')[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', endedAt: finalWrite, reason: { kind: 'time-limit', limit: 'timeout 8h', code: 124 } })
  })

  it('TIME LIMIT after its output file is removed and its session is read again from the start in the same run', async () => {
    const h = harness({ now: finalWrite + H, panes: [{ id: 'a', slot: 24, file }], transcripts: { [file]: lines(CMD, 40) }, outputs: withFile })
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ state: 'time-limit', endedAt: finalWrite })
    // The file gone, and the transcript cut short (replaced): read again from its start.
    h.files.delete(out)
    h.files.set(file, lines(CMD).join('\n') + '\n')
    h.later(5_000)
    for (let i = 0; i < 5; i++) await h.scan()
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', endedAt: finalWrite, exitCode: 124 })
  })

  it('a saved command cut short (past the record\'s 2,000 characters) loses its `timeout`: the saved proof still says TIME LIMIT', async () => {
    const long = `cd /placeholder/${'d'.repeat(2_100)} && timeout 8h python3 -m http.server 8765`
    const h = harness({ now: finalWrite + H, panes: [{ id: 'a', slot: 24, file }], transcripts: { [file]: lines(long) }, outputs: withFile })
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ state: 'time-limit' })
    const saved = h.f.persist!() as { records: QuestRecord[] }
    expect((saved.records.find((r) => r.nativeId === 'b2n7dzfip')!.extra!['command'] as string).includes('timeout')).toBe(false)
    const h2 = harness({ now: finalWrite + 2 * H, panes: [{ id: 'a', slot: 24, file }], transcripts: { [file]: lines(long) }, restore: saved })
    await h2.readAll('a')
    await h2.scan()
    expect(h2.view('a')[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', endedAt: finalWrite })
  })

  it('the file gone with no proof saved: a late notice reaching the deadline is FAILED, exit 124', async () => {
    const h = harness({ now: finalWrite + H, panes: [{ id: 'a', slot: 24, file }], transcripts: { [file]: lines(CMD) } })
    await h.readAll('a')
    await h.scan()
    expect(h.view('a')[0]).toMatchObject({ id: 'b2n7dzfip', state: 'failed', exitCode: 124, reason: { kind: 'exit', code: 124 } })
  })
})

describe('3b. a bare killed notice written before the pane started: KILLED, no cause given', () => {
  it('not "the session restarted" on its time alone', async () => {
    const file = '/projects/-p-site/sess-kill.jsonl'
    const out = outOf(file, 'bkill0001')
    const t0 = T0
    const lines = [bashUse('toolu_k', t0, 'npx serve', 'Serve'), bgResult('toolu_k', 'bkill0001', t0 + 500, out), enqueue('bkill0001', 'toolu_k', 'killed', 'Background command "Serve" was stopped', t0 + H)]
    // The pane's process started two hours before `now`: a minute after the notice.
    const h = harness({ now: t0 + 3 * H + 60_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines } })
    await h.readAll('a')
    await h.scan()
    const row = h.view('a')[0]!
    expect(row).toMatchObject({ id: 'bkill0001', state: 'stopped', endedAt: t0 + H, reason: { kind: 'killed', by: null } })
    expect(reasonText(row.reason)).toBeNull()
    const d = drawn(h.snap(), 'a')
    expect(d.words).toEqual(['KILLED'])
    expect(d.whys).toEqual([null])
    const rec = (h.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === 'bkill0001')!
    expect(rec).toMatchObject({ state: 'killed', cause: null })
  })
})

// --- 4. the launch lookup at its cap ------------------------------------------------------------

describe('4. the launch lookup: a proof read at the cap is kept; a capped look is gone on from', () => {
  const file = '/projects/-p-busy/sess-busy7.jsonl'
  const t0 = Date.parse('2026-12-10T00:00:00Z')
  const born = t0 + 6 * H
  const out = outOf(file, 'bbusy0007')
  const sparse = (from: number, to: number) => { const l: string[] = []; for (let at = from; at < to; at += 3_000) l.push(filler(at, 200)); return l }
  const busy = (from: number, to: number, bytes: number) => { const n = Math.ceil(bytes / 2_100); const l: string[] = []; for (let i = 0; i < n; i++) l.push(filler(from + Math.floor((i * (to - from)) / n), 2_000)); return l }

  /** The launch near the window's start, then more than the cap of other lines before the window's end. */
  const provedEarly = () => [
    ...sparse(t0, born - 31_000),
    bashUse('toolu_b7', born - 200, 'python3 -m http.server 8807', 'Serve the busy mocks'),
    bgResult('toolu_b7', 'bbusy0007', born - 100, out),
    ...busy(born, born + 59_000, WINDOW_MAX_BYTES + 1024 * 1024),
    ...sparse(born + 61_000, t0 + 12 * H),
  ]
  /** Its call early in the window, more than the cap of other lines, then its launch result, still in the window. */
  const resultLate = () => [
    ...sparse(t0, born - 31_000),
    bashUse('toolu_b7', born - 29_500, 'python3 -m http.server 8807', 'Serve the busy mocks'),
    ...busy(born - 29_000, born + 29_000, WINDOW_MAX_BYTES + 512 * 1024),
    bgResult('toolu_b7', 'bbusy0007', born + 30_000, out),
    ...sparse(born + 61_000, t0 + 12 * H),
  ]
  const read = (buf: Buffer) => async (pos: number, len: number) => buf.subarray(pos, Math.min(buf.length, pos + len))

  it('windowLines: a launch result for this id read before the cap is returned, not thrown away', async () => {
    const buf = Buffer.from(provedEarly().join('\n') + '\n')
    expect(await windowLines(read(buf), buf.length, born - 30_000, born + 60_000)).toBeNull()
    const got = await windowLines(read(buf), buf.length, born - 30_000, born + 60_000, { proves: (l) => l.includes('"backgroundTaskId":"bbusy0007"') })
    expect(got!.some((l) => l.includes('"backgroundTaskId":"bbusy0007"'))).toBe(true)
  })

  it('the row on the first look while the session is still read', async () => {
    const h = harness({ now: t0 + 12 * H + 60_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: provedEarly() }, pageBytes: 16 * 1024, held: [out], outputs: { [out]: { text: 'serving\n', mtime: t0 + 12 * H, born } } })
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bbusy0007', state: 'running', alive: true, description: 'Serve the busy mocks' })])
  })

  it('launchLines: stopped at the cap, the next look reads on from there (not the same bytes again); a replaced file starts over', async () => {
    const buf = Buffer.from(resultLate().join('\n') + '\n')
    let bytes = 0
    const counted = async (pos: number, len: number) => { const b = buf.subarray(pos, Math.min(buf.length, pos + len)); bytes += b.length; return b }
    const next: { cont: LaunchCont | null } = { cont: null }
    expect(await launchLines(counted, buf.length, { dev: 1, ino: 7 }, born - 30_000, born + 60_000, { next })).toBeNull()
    expect(next.cont).toMatchObject({ dev: 1, ino: 7, size: buf.length })
    expect(next.cont!.calls.some((l) => l.includes('toolu_b7'))).toBe(true)
    const cont = next.cont!
    bytes = 0
    const got = await launchLines(counted, buf.length, { dev: 1, ino: 7 }, born - 30_000, born + 60_000, { resume: cont, next })
    expect(bytes).toBeLessThan(2 * 1024 * 1024)
    expect(next.cont).toBeNull()
    const b = newBook()
    for (const l of got!) absorb(b, l)
    expect(b.shells.get('bbusy0007')).toMatchObject({ toolUseId: 'toolu_b7', description: 'Serve the busy mocks' })
    // Another file under the same name (a new inode): the continuation is not used.
    expect(await launchLines(counted, buf.length, { dev: 1, ino: 8 }, born - 30_000, born + 60_000, { resume: cont })).toBeNull()
  })

  it('through the feature: no row on the capped look, the row on the next, named by the call read before the cap', async () => {
    const h = harness({ now: t0 + 12 * H + 60_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: resultLate() }, pageBytes: 16 * 1024, held: [out], outputs: { [out]: { text: 'serving\n', mtime: t0 + 12 * H, born } } })
    await h.scan()
    expect(h.view('a')).toEqual([])
    h.later(61_000)
    h.state.windowBytes.length = 0
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bbusy0007', state: 'running', alive: true, description: 'Serve the busy mocks' })])
    expect(Math.max(...h.state.windowBytes)).toBeLessThan(2 * 1024 * 1024)
  })
})

// --- 5. a guessed session's shells, after its watcher goes ---------------------------------------

describe('5. a shell first seen under a guessed binding stays OWNER UNKNOWN until that binding is proved', () => {
  const file = '/projects/-p-site/sess-guess7.jsonl'
  const next = '/projects/-p-site/sess-next7.jsonl'
  const t0 = T0
  const out = outOf(file, 'bguess007')
  const lines = [bashUse('toolu_g7', t0, 'npx serve', 'Serve'), bgResult('toolu_g7', 'bguess007', t0 + 100, out)]
  const world = () => ({ now: t0 + 60_000, panes: [{ id: 'a', slot: 8, file, binding: { proof: 'heuristic' } }], transcripts: { [file]: lines, [next]: [filler(t0 + 1_000)] }, held: [out], outputs: { [out]: { text: 'up\n', mtime: t0 + 50_000 } } })
  /** The pane moves to another session (proved); the guessed one's watcher is retired, then let go. */
  const rebind = (h: ReturnType<typeof harness>, retiredUnproven: boolean | null) => {
    const p = h.panes.get('a')!
    p['watcher'] = { transcriptPath: next }
    p['binding'] = { sessionId: 'sess-next7', generation: 1, since: null, proof: 'launched' }
    p['retired'] = retiredUnproven === null ? [] : [{ transcriptPath: file, ownerUnproven: retiredUnproven }]
  }

  it('the retired watcher let go: still OWNER UNKNOWN naming the candidate, never under the pane; saved so', async () => {
    const h = harness(world())
    await h.readAll('a')
    await h.scan()
    expect(h.view(ORPHAN_UNKNOWN).map((s) => s.id)).toEqual(['bguess007'])
    rebind(h, true)
    await h.scan()
    expect(h.view(ORPHAN_UNKNOWN).map((s) => s.id)).toEqual(['bguess007'])
    rebind(h, null)
    await h.scan()
    expect(h.view('a')).toEqual([])
    expect(h.view(ORPHAN_UNKNOWN)).toEqual([expect.objectContaining({ id: 'bguess007', ownerUnknown: { label: expect.stringMatching(/^P8/) } })])
    expect(h.f.workLists!('a')).toEqual([])
    const rec = (h.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === 'bguess007')!
    expect(rec).toMatchObject({ ownerProof: 'heuristic', extra: expect.objectContaining({ ownerGuess: true }) })
    // Restarted with no watcher on that session: still OWNER UNKNOWN from the saved record.
    const h2 = harness({ ...world(), panes: [{ id: 'a', slot: 8, file: next }], restore: h.f.persist!() })
    expect(h2.view('a').map((s) => s.id)).toEqual([])
    expect(h2.view(ORPHAN_UNKNOWN).map((s) => s.id)).toEqual(['bguess007'])
  })

  it('proved later (the board\'s owner mark for that session says proved): back under the pane', async () => {
    const store = new QuestStore()
    setBoardQuests(store)
    const h = harness(world())
    await h.readAll('a')
    await h.scan()
    rebind(h, null)
    await h.scan()
    expect(h.view(ORPHAN_UNKNOWN).map((s) => s.id)).toEqual(['bguess007'])
    store.noteSessionOwner('sess-guess7', null, false)
    await h.scan()
    expect(h.view(ORPHAN_UNKNOWN)).toEqual([])
    expect(h.view('a').map((s) => s.id)).toEqual(['bguess007'])
  })
})

// --- 6. a title cut from a command is marked as cut ----------------------------------------------

describe('6. a title taken from a command: never cut with nothing to show it', () => {
  const fx = fixture('p24-moved-to-background/b909fbo01.json') as { command: string; helper: string[]; parent: string[] }

  it('a helper\'s foreground call moved to the background, no description: its command, cut at the title\'s length and marked', () => {
    for (const order of [[...fx.helper, ...fx.parent], [...fx.parent, ...fx.helper]]) {
      const b = newBook()
      for (const l of order) absorb(b, l, fx.helper.includes(l) ? { helper: 'am5d' } : {})
      const t = b.shells.get('b909fbo01')!.description
      expect(t.endsWith('…')).toBe(true)
      expect(t.length).toBeLessThanOrEqual(120)
      expect(fx.command.startsWith(t.slice(0, -1))).toBe(true)
    }
  })

  it('known only from its notice: the whole command from the summary (quotes and escapes included), cut and marked the same way', () => {
    const b = newBook()
    for (const l of fx.parent) absorb(b, l)
    const s = b.unplaced.get('b909fbo01')!
    expect(s.description.endsWith('…')).toBe(true)
    expect(fx.command.startsWith(s.description.slice(0, -1))).toBe(true)
    // Not stopped at the command's own first quote.
    expect(s.description.length).toBeGreaterThan(`timeout 600 bash -c 'until grep -q `.length + 5)
  })

  it('a multi-line command: its first line, marked; a short single line stays whole', () => {
    expect(commandTitle('cd a; sed -i x b\npython3 - <<E\nE')).toBe('cd a; sed -i x b…')
    expect(commandTitle('npm test')).toBe('npm test')
    expect(commandTitle('x'.repeat(120))).toBe('x'.repeat(120))
    expect(commandTitle('x'.repeat(121))).toBe(`${'x'.repeat(119)}…`)
  })
})

// --- Round 8 ------------------------------------------------

describe('R8.1 a Monitor binds Claude Code\'s own wrapper only, never a process that mentions it', () => {
  const tailOf = (cmd: string) => `${cmd} < /dev/null && pwd -P >| /tmp/claude-36e5-cwd`
  const pre = `/bin/zsh -c source /s.sh 2>/dev/null || true && \\builtin setopt NO_EXTENDED_GLOB 2>/dev/null || true && { \\builtin unalias -- 'which'; } >/dev/null 2>&1 || true`

  it('the real wrapper shapes bind (both quoting forms, -c alone or with -l, bash and sh)', () => {
    expect(runsCommand(tailOf(`${pre} && eval 'sleep 10'`), 'sleep 10')).toBe(true)
    expect(runsCommand(`/bin/zsh -c eval 'sleep 10'`, 'sleep 10')).toBe(true)
    expect(runsCommand(tailOf(`${pre} && eval 'ssh server '\\''sleep 3'\\'''`), `ssh server 'sleep 3'`)).toBe(true)
    expect(runsCommand(tailOf(`${pre} && eval 'ssh server '"'"'sleep 3'"'"''`), `ssh server 'sleep 3'`)).toBe(true)
    expect(runsCommand(tailOf(`/bin/bash -c -l source /s.sh && eval 'sleep 10'`), 'sleep 10')).toBe(true)
    expect(runsCommand(tailOf(`/bin/sh -lc source /s.sh && eval 'sleep 10'`), 'sleep 10')).toBe(true)
  })

  it('tail -f "eval \'sleep 10\'", echo, grep, and a shell evaluating another command do not bind sleep 10', () => {
    expect(runsCommand(`tail -f eval 'sleep 10'`, 'sleep 10')).toBe(false)
    expect(runsCommand(`/usr/bin/tail -f eval 'sleep 10' < /dev/null`, 'sleep 10')).toBe(false)
    expect(runsCommand(`echo eval 'sleep 10'`, 'sleep 10')).toBe(false)
    expect(runsCommand(`grep -r eval 'sleep 10' .`, 'sleep 10')).toBe(false)
    expect(runsCommand(tailOf(`${pre} && eval 'sleep 100'`), 'sleep 10')).toBe(false)
    // A shell given a command that only mentions it: not at the place Claude Code puts it.
    expect(runsCommand(`zsh -c echo eval 'sleep 10'`, 'sleep 10')).toBe(false)
    expect(runsCommand(`zsh -c grep -r "eval 'sleep 10'" .`, 'sleep 10')).toBe(false)
    expect(runsCommand(`zsh -c x && eval 'sleep 10' | tee log`, 'sleep 10')).toBe(false)
    // No command option, or not a shell.
    expect(runsCommand(`/bin/zsh -x source /s.sh && eval 'sleep 10'`, 'sleep 10')).toBe(false)
    expect(runsCommand(`/usr/bin/python3 -c x && eval 'sleep 10'`, 'sleep 10')).toBe(false)
    expect(runsCommand(`/opt/my zsh -c eval 'sleep 10'`, 'sleep 10')).toBe(false)
    // Cut short inside Claude Code's own tail: the boundaries cannot be told, no match.
    expect(runsCommand(`${pre} && eval 'sleep 10' < /dev/nu`, 'sleep 10')).toBe(false)
  })

  it('a same-window `tail -f "eval \'sleep 10\'"` alone under the agent is not bound to a Monitor for `sleep 10`', async () => {
    const file = '/projects/-p-site/sess-mon9.jsonl'
    const t0 = Date.parse('2026-12-11T21:30:00Z')
    const lines = [monitorUse('toolu_m9', t0, 'sleep 10'), monitorResult('toolu_m9', 'bmon00009', t0 + 900, 300_000)]
    const procs: Procs = new Map([
      [3341, { ppid: 1, birth: t0 - H, command: 'claude' }],
      [40727, { ppid: 3341, birth: t0, command: `/bin/zsh -c ${'source /s.sh 2>/dev/null || true'} && eval 'tail -f "eval '\\''sleep 10'\\''"' < /dev/null && pwd -P >| /tmp/claude-x-cwd` }],
      [40728, { ppid: 40727, birth: t0, command: `tail -f eval 'sleep 10'` }],
    ])
    const h = harness({ now: t0 + 61_000, panes: [{ id: 'a', slot: 1, file, agentPid: 3341 }], transcripts: { [file]: lines }, procs })
    await h.readAll('a')
    await h.scan()
    const s = (h.f.persist!() as { records: Array<{ nativeId: string; process: { pid: number } | null }> }).records.find((r) => r.nativeId === 'bmon00009')
    expect(s?.process ?? null).toBeNull()
  })
})

describe('R8.2 a `timeout -v` line counts only when it is the outer wrapper\'s, written once its limit fell due', () => {
  const file = '/projects/-p-chk/sess-chk8.jsonl'
  const call = Date.parse('2026-12-11T20:00:00.000Z')
  const out = outOf(file, 'bchk00008')
  const run = async (cmd: string, result: number, text: string, finalWrite: number, noticeAt = finalWrite + 100) => {
    const lines = [bashUse('toolu_c8', call, cmd, 'Check'), bgResult('toolu_c8', 'bchk00008', result, out), enqueue('bchk00008', 'toolu_c8', 'failed', 'Background command "Check" failed with exit code 124', noticeAt)]
    const h = harness({ now: noticeAt + 10 * 60_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, outputs: { [out]: { text, mtime: finalWrite } } })
    await h.readAll('a')
    await h.scan()
    return h.view('a')[0]
  }

  it('`timeout 1h ./check` whose own inner `timeout -v 1` fires after a second: FAILED, exit 124, not TIME LIMIT 1h', async () => {
    const text = 'checking\ntimeout: sending signal TERM to command ‘sleep’\n\n[exited with code 124]\n'
    expect(await run('timeout 1h ./check', call + 10, text, call + 1_200)).toMatchObject({ state: 'failed', exitCode: 124, reason: { kind: 'exit', code: 124 } })
    // Even naming the outer command, a line written before its limit fell due is not its own.
    const named = 'timeout: sending signal TERM to command ‘./check’\n[exited with code 124]\n'
    expect(await run('timeout 1h ./check', call + 10, named, call + 1_200)).toMatchObject({ state: 'failed', exitCode: 124 })
  })

  it('an outer `timeout -v 5s sleep 60` whose own line is the last write, at the limit: TIME LIMIT', async () => {
    const text = 'timeout: sending signal TERM to command \u2018sleep\u2019\n[exited with code 124]\n'
    expect(await run('timeout -v 5s sleep 60', call + 10, text, call + 5_020)).toMatchObject({ state: 'time-limit', exitCode: 124, reason: { kind: 'time-limit', limit: 'timeout 5s', code: 124 } })
    // The C locale's quotes, and TERM then KILL after `-k`.
    expect(await run('timeout -v -k 1s 5s sleep 60', call + 10, "timeout: sending signal TERM to command 'sleep'\ntimeout: sending signal KILL to command 'sleep'\n[exited with code 124]\n", call + 6_020)).toMatchObject({ state: 'time-limit' })
    // Its command ignored TERM for five minutes (no -k): the end is past the final-write rule's late bound, but the
    // wrapper's own line, the last thing written, says it fired.
    expect(await run('timeout -v 5s sleep 60', call + 10, text, call + 5_000 + 5 * 60_000)).toMatchObject({ state: 'time-limit' })
    // Output written after the line: that line's time is not known, and the final write is past the late bound: FAILED.
    expect(await run('timeout -v 5s sleep 60', call + 10, 'timeout: sending signal TERM to command \u2018sleep\u2019\nbye\n[exited with code 124]\n', call + 5_000 + 5 * 60_000)).toMatchObject({ state: 'failed', exitCode: 124 })
    // A wrapper line naming another command before the outer one's: not all its own.
    expect(await run('timeout -v 5s sleep 60', call + 10, 'timeout: sending signal TERM to command \u2018x\u2019\ntimeout: sending signal TERM to command \u2018sleep\u2019\n[exited with code 124]\n', call + 5_000 + 5 * 60_000)).toMatchObject({ state: 'failed' })
  })

})

describe('R8.3 the launch lookup moves forward through a line longer than its cap', () => {
  const file = '/projects/-p-big/sess-big8.jsonl'
  const t0 = Date.parse('2026-12-10T00:00:00Z')
  const born = t0 + 6 * H
  const out = outOf(file, 'bbig00008')
  const sparse = (from: number, to: number) => { const l: string[] = []; for (let at = from; at < to; at += 3_000) l.push(filler(at, 200)); return l }
  // A 9 MiB line (its timestamp after its message, as Claude Code writes them), then the launch.
  const huge = (at: number) => L({ type: 'user', message: { role: 'user', content: 'x'.repeat(9 * 1024 * 1024) }, timestamp: iso(at) })
  const lines = () => [
    ...sparse(t0, born - 20_000),
    huge(born - 15_000),
    bashUse('toolu_g8', born - 10_000, 'python3 -m http.server 8808', 'Serve the big mocks'),
    bgResult('toolu_g8', 'bbig00008', born - 9_900, out),
    ...sparse(born + 61_000, t0 + 7 * H),
  ]
  const read = (buf: Buffer) => async (pos: number, len: number) => buf.subarray(pos, Math.min(buf.length, pos + len))

  it('launchLines: each capped look resumes past where the last stopped, and a later look finds the launch', async () => {
    const buf = Buffer.from(lines().join('\n') + '\n')
    const next: { cont: LaunchCont | null } = { cont: null }
    let resume: LaunchCont | null = null
    const starts: number[] = []
    let got: string[] | null = null
    for (let i = 0; i < 4 && got === null; i++) {
      got = await launchLines(read(buf), buf.length, { dev: 1, ino: 9 }, born - 30_000, born + 60_000, { resume, next })
      if (got === null) {
        expect(next.cont).not.toBeNull()
        starts.push(next.cont!.at)
        resume = next.cont
      }
    }
    // Strictly forward on every look.
    for (let i = 1; i < starts.length; i++) expect(starts[i]!).toBeGreaterThan(starts[i - 1]!)
    expect(got).not.toBeNull()
    const b = newBook()
    for (const l of got!) absorb(b, l)
    expect(b.shells.get('bbig00008')).toMatchObject({ toolUseId: 'toolu_g8', description: 'Serve the big mocks' })
  })

  it('windowLines: a probe landing inside the oversized line still finds the window', async () => {
    const buf = Buffer.from([...lines(), ...sparse(t0 + 7 * H, t0 + 30 * H)].join('\n') + '\n')
    const next: { cont: LaunchCont | null } = { cont: null }
    let resume: LaunchCont | null = null
    let got: string[] | null = null
    for (let i = 0; i < 4 && got === null; i++) {
      got = await launchLines(read(buf), buf.length, { dev: 1, ino: 9 }, born - 30_000, born + 60_000, { resume, next })
      resume = next.cont
      if (got === null && resume === null) break
    }
    expect(got?.some((l) => l.includes('"backgroundTaskId":"bbig00008"'))).toBe(true)
  })

  it('through the feature: the live shell has its row within a few looks', async () => {
    const h = harness({ now: t0 + 7 * H + 60_000, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines() }, pageBytes: 16 * 1024, held: [out], outputs: { [out]: { text: 'serving\n', mtime: t0 + 7 * H, born } } })
    for (let i = 0; i < 4 && h.view('a').length === 0; i++) {
      await h.scan()
      h.later(61_000)
    }
    expect(h.view('a')).toEqual([expect.objectContaining({ id: 'bbig00008', state: 'running', description: 'Serve the big mocks' })])
  })
})

describe('R8.4 the hover on a row\'s time says what that time is', () => {
  const at = Date.parse('2026-12-11T20:06:00Z')
  const w = (t: number) => new Date(t).toLocaleString()
  const base: ShellView = { id: 'b1', paneId: 'a', description: 'Serve', state: 'stopped', startedAt: at - H, endedAt: at, lastOutputAt: null, reason: null, serving: false }
  const hover = (v: Partial<ShellView>): string | undefined => {
    const ui = shellsRenderer.useFeature({ snap: { features: { shells: { a: [{ ...base, ...v }] } } } } as never)
    const [camp] = ui.questCamps!('a')
    return camp!.timeTitle?.(camp!.mercs[0]!)
  }
  it('a proved end: its word and its time', () => {
    expect(hover({ state: 'failed', reason: { kind: 'exit', code: 1 }, exitCode: 1 })).toBe(`Failed ${w(at)}`)
    expect(hover({ reason: { kind: 'killed', by: null } })).toBe(`Killed ${w(at)}`)
    expect(hover({ reason: { kind: 'killed', by: 'agent' } })).toBe(`Stopped by its agent ${w(at)}`)
    expect(hover({ reason: { kind: 'stopped' } })).toBe(`Stopped ${w(at)}`)
    expect(hover({ state: 'time-limit', reason: { kind: 'time-limit', limit: 'timeout 8h', code: 124 } })).toBe(`Ran to its limit ${w(at)}`)
    expect(hover({ state: 'done', kind: 'workflow' })).toBe(`Done ${w(at)}`)
    expect(hover({ state: 'ended', reason: { kind: 'detached' } })).toBe(`Exited ${w(at)}; exit code unknown`)
    expect(hover({ reason: { kind: 'restart', by: 'harNES', at } })).toBe(`Stopped when harNES restarted, ${w(at)}`)
    expect(hover({ reason: { kind: 'restart', by: 'session', at } })).toBe(`Stopped when its session ended, ${w(at)}`)
  })
  it('no proved end: what is known, labelled; nothing claims an end', () => {
    expect(hover({ state: 'running', endedAt: null, alive: false, checkedAt: at })).toBe(`Last seen running ${w(at)}, not confirmed since`)
    expect(hover({ state: 'lost-contact', endedAt: null, reason: { kind: 'lost', since: at } })).toBe(`No word since ${w(at)}`)
    expect(hover({ endedAt: null, reason: { kind: 'restart', by: 'session', at: null, after: at } })).toBe(`Last seen alive ${w(at)}; its session ended after`)
    expect(hover({ state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' } })).toBe('How it ended is not on record')
    for (const t of [hover({ state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' } })!, hover({ state: 'lost-contact', endedAt: null, reason: { kind: 'lost', since: at } })!]) {
      expect(t).not.toMatch(/^(Ended|Failed|Killed|Stopped|Done|Exited|Last seen \d)/)
      expect(t).not.toContain('·')
    }
  })
  it('the same words for a row drawn from its saved record', () => {
    const b = newBook()
    for (const l of [bashUse('toolu_h', at - H, 'npx serve', 'Serve'), bgResult('toolu_h', 'bhov00001', at - H + 100, '/tmp/x/bhov00001.output'), enqueue('bhov00001', 'toolu_h', 'failed', 'Background command "Serve" failed with exit code 1', at)]) absorb(b, l)
    const c = { now: at + 60_000, paneStartedAt: at - 2 * H, appStartedAt: at - 2 * H }
    const s = b.shells.get('bhov00001')!
    const live = viewOf(s, 'a', c)!
    const rec = shellQuestRecord(s, judge(s, c), { paneId: 'a', file: '/p/s.jsonl', sessionId: 's', ownerLabel: null, now: c.now }, { cleared: false, seen: false })
    const back = viewOf(shellFromRecord(JSON.parse(JSON.stringify(rec)))!, 'a', { ...c, now: at + H, paneStartedAt: at + H - 1_000 })!
    expect(hover(live)).toBe(`Failed ${w(at)}`)
    expect(hover({ ...back, checkedAt: at + 30 * 60_000 })).toBe(hover(live))
  })
})

describe('R9 the launch lookup moves forward past more oversized data than one probe may step over', () => {
  const MiB = 1024 * 1024
  const t0 = Date.parse('2026-12-10T00:00:00Z')
  const born = t0 + 6 * H
  /** A file made of parts, read by range without ever being whole in memory (nothing written to disk). */
  type Part = { len: number; at: (off: number, n: number) => Buffer }
  const fixed = (text: string): Part => { const b = Buffer.from(text); return { len: b.length, at: (o, n) => b.subarray(o, o + n) } }
  /** `count` lines of exactly `w` bytes, dated from `from` every `step` ms. */
  const sparseLines = (from: number, step: number, count: number, w = 200): Part => {
    const line = (k: number) => { const head = `{"type":"user","timestamp":"${iso(from + k * step)}","message":{"role":"user","content":"`; return Buffer.from(head + 'x'.repeat(w - head.length - 4) + '"}}\n') }
    return { len: w * count, at: (o, n) => { const out: Buffer[] = []; for (let k = Math.floor(o / w); k * w < o + n && k < count; k++) { const l = line(k); out.push(l.subarray(Math.max(0, o - k * w), Math.min(w, o + n - k * w))) } return Buffer.concat(out) } }
  }
  /** One line of `len` bytes, its timestamp after its message (as Claude Code writes them). */
  const oversized = (len: number, at: number): Part => {
    const head = Buffer.from('{"type":"user","message":{"role":"user","content":"')
    const tail = Buffer.from(`"},"timestamp":"${iso(at)}"}\n`)
    const mid = len - head.length - tail.length
    const byte = (i: number) => (i < head.length ? head[i]! : i < head.length + mid ? 0x78 : tail[i - head.length - mid]!)
    return { len, at: (o, n) => { const e = Math.min(len, o + n); const b = Buffer.alloc(Math.max(0, e - o)); for (let i = o; i < e; i++) if (i < head.length || i >= head.length + mid) b[i - o] = byte(i); else b[i - o] = 0x78; return b } }
  }
  const file = (parts: Part[]) => {
    const starts: number[] = []
    let size = 0
    for (const p of parts) { starts.push(size); size += p.len }
    const read = async (pos: number, len: number) => {
      const out: Buffer[] = []
      for (let i = 0; i < parts.length; i++) {
        const s = starts[i]!, p = parts[i]!
        if (s + p.len <= pos || s >= pos + len) continue
        const o = Math.max(0, pos - s)
        out.push(p.at(o, Math.min(p.len - o, pos + len - s - o)))
      }
      return Buffer.concat(out)
    }
    return { size, read }
  }
  const out = '/private/tmp/claude-501/-p-huge/sess-huge9/tasks/bhuge0009.output'
  // 1 MiB of ordinary lines, then 72 MiB of 9 MiB lines, then the launch, then 200 MiB of ordinary lines.
  const world = () => file([
    sparseLines(t0, 3_000, 5_000),
    ...Array.from({ length: 8 }, (_, i) => oversized(9 * MiB, born - 60_000 + i)),
    fixed(bashUse('toolu_h9', born - 10_000, 'python3 -m http.server 8809', 'Serve the huge mocks') + '\n'),
    fixed(bgResult('toolu_h9', 'bhuge0009', born - 9_900, out) + '\n'),
    sparseLines(born + 61_000, 3_000, 1_000_000),
  ])

  it('each look stops with a continuation further on than the last, and a bounded number of looks finds the launch', async () => {
    const { size, read } = world()
    const next: { cont: LaunchCont | null } = { cont: null }
    let resume: LaunchCont | null = null
    const starts: number[] = []
    let got: string[] | null = null
    for (let i = 0; i < 15 && got === null; i++) {
      got = await launchLines(read, size, { dev: 1, ino: 19 }, born - 30_000, born + 60_000, { resume, next })
      if (got === null) {
        expect(next.cont).not.toBeNull()
        starts.push(next.cont!.at)
        resume = next.cont
      }
    }
    for (let i = 1; i < starts.length; i++) expect(starts[i]!).toBeGreaterThan(starts[i - 1]!)
    expect(got).not.toBeNull()
    const b = newBook()
    for (const l of got!) absorb(b, l)
    expect(b.shells.get('bhuge0009')).toMatchObject({ toolUseId: 'toolu_h9', description: 'Serve the huge mocks' })
  }, 60_000)

  it('a search whose probe meets only timeless lines to the file\'s end looks before it, not "no answer"', async () => {
    // The launch, then ordinary lines, then a long tail of lines with no time of their own.
    const tail: Part = { len: 64 * 30_000, at: (o, n) => { const l = Buffer.from('{"type":"summary","summary":"' + 'y'.repeat(64 - 33) + '"}\n'); const b: Buffer[] = []; for (let k = Math.floor(o / 64); k * 64 < o + n && k < 30_000; k++) b.push(l.subarray(Math.max(0, o - k * 64), Math.min(64, o + n - k * 64))); return Buffer.concat(b) } }
    const { size, read } = file([
      sparseLines(t0, 3_000, 5_000),
      fixed(bashUse('toolu_h9', born - 10_000, 'python3 -m http.server 8809', 'Serve the huge mocks') + '\n'),
      fixed(bgResult('toolu_h9', 'bhuge0009', born - 9_900, out) + '\n'),
      sparseLines(born + 61_000, 3_000, 200),
      tail,
    ])
    const got = await windowLines(read, size, born - 30_000, born + 60_000)
    expect(got?.some((l) => l.includes('"backgroundTaskId":"bhuge0009"'))).toBe(true)
  })
})

describe('R9.2 CLEAR is saved at once against the row shown, survives a quit mid-read, and never touches another shell', () => {
  const file = '/projects/-p-clr/sess-clr9.jsonl'
  const t0 = Date.parse('2026-12-11T18:00:00Z')
  const outA = outOf(file, 'bclr00001')
  const outB = outOf(file, 'bclr00002')
  const lines = [
    bashUse('toolu_c1', t0, 'npm test', 'Run the tests'), bgResult('toolu_c1', 'bclr00001', t0 + 100, outA),
    bashUse('toolu_c2', t0 + 1_000, 'npx serve', 'Serve'), bgResult('toolu_c2', 'bclr00002', t0 + 1_100, outB),
    enqueue('bclr00001', 'toolu_c1', 'failed', 'Background command "Run the tests" failed with exit code 1', t0 + 60_000),
    // A long session after them: the next launch reads it page by page.
    ...Array.from({ length: 400 }, (_, i) => filler(t0 + 120_000 + i * 1_000, 2_000)),
  ]
  const handlers = (h: ReturnType<typeof harness>) => {
    const m = new Map<string, (...a: unknown[]) => unknown>()
    h.f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => m.set(ch, fn) } as never)
    return m
  }
  const savedBoard = async () => {
    const h0 = harness({ now: t0 + H, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, held: [outB], outputs: { [outB]: { text: 'up\n', mtime: t0 + H } } })
    await h0.readAll('a')
    await h0.scan()
    return h0.f.persist!()
  }

  it('CLEAR on a row drawn from its saved record while the session is still read: kept through a quit and relaunch, and after the read', async () => {
    const board = await savedBoard()
    const h1 = harness({ now: t0 + 2 * H, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, pageBytes: 8 * 1024, restore: board })
    await h1.scan()
    expect(h1.f.reading!('a')).toBe(true)
    expect(h1.view('a').map((s) => [s.id, s.state])).toContainEqual(['bclr00001', 'failed'])
    handlers(h1).get('harnes:shellsClear')!({}, ['a'], [{ pane: 'a', id: 'bclr00001', attempt: 'bclr00001' }])
    expect(h1.view('a').map((s) => s.id)).not.toContain('bclr00001')
    // Quit now, mid-read: what is saved carries it.
    const quitBoard = JSON.parse(JSON.stringify(h1.f.persist!())) as { cleared: string[] }
    expect(quitBoard.cleared).toContain('bclr00001')
    const h2 = harness({ now: t0 + 3 * H, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, pageBytes: 8 * 1024, restore: quitBoard })
    await h2.scan()
    expect(h2.view('a').map((s) => s.id)).not.toContain('bclr00001')
    await h2.readAll('a')
    await h2.scan()
    expect(h2.view('a').map((s) => s.id)).not.toContain('bclr00001')
  })

  it('never on a running or UNCONFIRMED row, nor on a pick naming another attempt', async () => {
    const board = await savedBoard()
    const h1 = harness({ now: t0 + 2 * H, panes: [{ id: 'a', slot: 1, file }], transcripts: { [file]: lines }, pageBytes: 8 * 1024, restore: board })
    await h1.scan()
    const b = h1.view('a').find((s) => s.id === 'bclr00002')!
    expect(b.state).toBe('running')
    expect(isLive(b)).toBe(false)
    const ipc = handlers(h1)
    ipc.get('harnes:shellsClear')!({}, ['a'], [{ pane: 'a', id: 'bclr00002', attempt: 'bclr00002' }])
    ipc.get('harnes:shellsClear')!({}, ['a'], [{ pane: 'a', id: 'bclr00001', attempt: 'bother000' }])
    expect((h1.f.persist!() as { cleared: string[] }).cleared).toEqual([])
    expect(h1.view('a').map((s) => s.id).sort()).toEqual(['bclr00001', 'bclr00002'])
  })
})

describe('R10 the band never draws a held shell live', () => {
  const at = Date.now() - 20 * 60_000
  const row = (id: string, startedAt: number, held: boolean): ShellView => ({ id, paneId: 'a', description: `Task ${id}`, state: 'running', startedAt, endedAt: null, lastOutputAt: null, reason: null, serving: false, alive: !held, ...(held ? { checkedAt: at } : {}) })
  const band = (list: ShellView[]) => shellsRenderer.useFeature({ snap: { features: { shells: { a: list } } } } as never).bandLines!('a', () => {})
  it('a held shell: dim, no running square, no running time, the log\'s held words in its title', () => {
    const b = band([row('h1', at, true)]) as Array<{ props: { title: string } }>
    expect(bandText(b)).toEqual([{ cls: 'merc held camp-band shell-band', square: false, age: 'not confirmed' }])
    expect(b[0]!.props.title).toContain(`last seen running ${atTime(at, Date.now())}, not confirmed since`)
  })
  it('confirmed ones fill the band first; a held one never stands for them', () => {
    expect(bandText(band([row('h1', at - 60_000, true), row('c1', at, false)]))!.map((x) => x.cls)).toEqual(['merc working camp-band shell-band', 'merc held camp-band shell-band'])
    const three = bandText(band([row('h1', at - 60_000, true), row('c1', at, false), row('c2', at + 1_000, false)]))!
    expect(three).toHaveLength(1)
    expect(three[0]).toMatchObject({ cls: 'merc working camp-band shell-band', square: true })
    expect(three[0]!.age).toMatch(/\+2$/)
  })
})

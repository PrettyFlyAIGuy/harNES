/**
 * Quest-log accuracy, the shells: ones
 * launched by helpers, ends that need proof, harNES's quit only when recorded,
 * a command's own time limit, whole-transcript reading with checkpoints, and
 * restore.
 *
 * Replay fixtures are the shapes of real cases, trimmed and scrubbed:
 * every description, command and path is a placeholder; ids, line kinds,
 * field names and the times between events are kept.
 */

import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN, type QuestRecord, type Teardown } from '@core/quests'
import { mercWork } from '@core/subagents'
import { absorb, judge, needsAttention, newBook, quitWarning, reasonText, shellKey, shellQuestRecord, type ShellFacts, type ShellsView } from '../core'
import { endedAtLimit, timeLimitOf } from '../limit'
import { PAGE_BYTES, startShells, writersIn, type ShellsDeps } from '../main'
import type { MainHost } from '../../../main/host'

/** A recorded quit's processes with their delivery time (round 5: core quitAt compares the end with it): at the quit itself unless the test says. */
const delivered = <Q extends { at: number; processes?: Array<{ pid: number; birth: number; at?: number }> }>(q: Q): Q => ({ ...q, ...(q.processes ? { processes: q.processes.map((p) => ({ at: q.at, ...p })) } : {}) })
const judgeD = (s: Parameters<typeof judge>[0], c: Parameters<typeof judge>[1]) => judge(s, { ...c, ...(c.teardowns ? { teardowns: c.teardowns.map(delivered) } : {}) })

const L = (o: unknown) => JSON.stringify(o)
const iso = (t: number) => new Date(t).toISOString()
const H = 60 * 60_000

const PROJECT = '/projects/-p-site'
const SESSION = 'sess-0001'
const TRANSCRIPT = `${PROJECT}/${SESSION}.jsonl`
const SUBAGENTS = `${PROJECT}/${SESSION}/subagents`
const DIR = `/private/tmp/claude-501/-p-site/${SESSION}/tasks`
const out = (id: string) => `${DIR}/${id}.output`

// --- the line shapes ----------------------------------------------------------

const bashUse = (toolId: string, at: number, command: string, description: string, input: Record<string, unknown> = { run_in_background: true }, agentId?: string) =>
  L({
    ...(agentId ? { isSidechain: true, agentId } : {}),
    type: 'assistant',
    timestamp: iso(at),
    message: { role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description, ...input }, caller: { type: 'direct' } }] },
  })
/** One shape: the path only in the result's text, no backgroundOutputPath. */
const bgResult = (toolId: string, id: string, at: number, opts: { agentId?: string; path?: boolean; text?: boolean; moved?: boolean } = {}) =>
  L({
    ...(opts.agentId ? { isSidechain: true, agentId: opts.agentId } : {}),
    type: 'user',
    timestamp: iso(at),
    message: {
      role: 'user',
      content: [{
        tool_use_id: toolId,
        type: 'tool_result',
        content: opts.text === false
          ? 'Command running in background.'
          : opts.moved
            ? `placeholder output\nCommand did not complete within its 600s timeout and was moved to the background (ID: ${id}). Output is being written to: ${out(id)}. You will be notified when it completes.`
            : `Command running in background with ID: ${id}. Output is being written to: ${out(id)}. You will be notified when it completes.`,
        is_error: false,
      }],
    },
    toolUseResult: {
      stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: id,
      ...(opts.path ? { backgroundOutputPath: out(id) } : {}),
      ...(opts.moved ? { timedOutAfterMs: 600000 } : {}),
    },
  })
const enqueue = (id: string, toolId: string, status: string, summary: string, at: number) =>
  L({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: iso(at),
    sessionId: SESSION,
    content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${toolId}</tool-use-id>\n<output-file>${out(id)}</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`,
  })
const removeOp = (id: string, toolId: string, status: string, summary: string, at: number) =>
  L({ ...JSON.parse(enqueue(id, toolId, status, summary, at)), operation: 'remove', reason: 'absorbed_mid_turn' })
/** The helper's own copy of the notice: an attachment, not read. */
const childQueued = (id: string, agentId: string, at: number) =>
  L({ isSidechain: true, agentId, type: 'attachment', timestamp: iso(at), attachment: { type: 'queued_command', prompt: `<task-notification>\n<task-id>${id}</task-id>\n<status>failed</status>\n<summary>placeholder</summary>\n</task-notification>` } })
/** The one-shell orphan notice names the shell's own launch (`toolId`). */
const orphanOne = (id: string, at: number, toolId: string) =>
  enqueue(id, toolId, 'stopped', `Background shell command didn't finish before the previous session ended`, at)
/** A shell's writer as the harness's `lsof` names it, and its birth in the harness's process table. */
const PROC_BIRTH = Date.parse('2026-12-01T00:00:00Z')
const pidOf = (id: string) => 7000 + [...id].reduce((n, c) => n + c.charCodeAt(0), 0)
/** What a recorded quit lists when it began (core/quests Teardown): the exact attempts at work, and the processes it signalled. */
const covers = (...ids: string[]) => ({ covered: ids.map((id) => ({ key: shellKey(id), attempt: id })), processes: ids.map((id) => ({ pid: pidOf(id), birth: PROC_BIRTH })) })
const filler = (at: number, bytes = 200) => L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'x'.repeat(bytes) } })

// --- a main harness over fake files -------------------------------------------

interface Harness {
  f: ReturnType<typeof startShells>
  panes: Map<string, unknown>
  files: Map<string, string>
  mtimes: Map<string, number>
  writers: Set<string>
  reads: Array<{ file: string; start: number; maxBytes?: number }>
  facts: Map<string, { through: number; facts: ShellFacts }>
  now: () => number
  later(ms: number): void
  tick(): Promise<void>
  view(pane?: string): ShellsView[string]
  all(): ShellsView
  busy(): number
}

function harness(opts: {
  transcript?: string[]
  children?: Record<string, { lines: string[]; description?: string; meta?: Record<string, unknown> | null }>
  outputs?: Record<string, { text: string; mtime: number }>
  writers?: string[]
  now: number
  paneStartedAt?: number | null
  teardowns?: Teardown[]
  restore?: unknown
  facts?: Map<string, { through: number; facts: ShellFacts }>
  writersFail?: boolean
  pageBytes?: number
  emit?: Map<string, (e: unknown) => void>
}): Harness {
  let now = opts.now
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  if (opts.transcript) files.set(TRANSCRIPT, opts.transcript.join('\n') + '\n')
  for (const [id, c] of Object.entries(opts.children ?? {})) {
    files.set(`${SUBAGENTS}/agent-${id}.jsonl`, c.lines.join('\n') + '\n')
    if (c.meta !== null) files.set(`${SUBAGENTS}/agent-${id}.meta.json`, JSON.stringify(c.meta ?? { agentType: 'coder', description: c.description ?? 'placeholder helper' }))
  }
  for (const [id, o] of Object.entries(opts.outputs ?? {})) {
    files.set(out(id), o.text)
    mtimes.set(out(id), o.mtime)
  }
  const writers = new Set((opts.writers ?? []).map((id) => out(id).replace(/^\/private/, '')))
  const reads: Harness['reads'] = []
  const facts = opts.facts ?? new Map()
  const bytes = (f: string) => Buffer.byteLength(files.get(f) ?? '')
  const deps: ShellsDeps = {
    now: () => now,
    appStartedAt: now - H,
    size: async (f) => (files.has(f) ? bytes(f) : null),
    linesFrom: async (f, start, visit, maxBytes) => {
      reads.push({ file: f, start, maxBytes })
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
    tail: async (f, n) => (files.get(f) ?? '').slice(-n),
    head: async (f, n) => (files.get(f) ?? '').slice(0, n),
    tasksDir: () => DIR,
    files: async () => [...files.keys()].filter((f) => f.startsWith(`${DIR}/`)).map((f) => ({ name: f.slice(DIR.length + 1), file: f, mtimeMs: mtimes.get(f) ?? now, bornMs: (mtimes.get(f) ?? now) - H })),
    children: async (t) => (t === TRANSCRIPT ? [...files.keys()].filter((f) => f.startsWith(`${SUBAGENTS}/`) && f.endsWith('.jsonl')) : []),
    writers: async (list) => {
      if (opts.writersFail) return null
      const held = list.map((f) => f.replace(/^\/private/, '')).filter((f) => writers.has(f))
      return Object.assign(new Set(held), { pids: new Map(held.map((f) => [f, [pidOf(f.replace(/^.*\//, '').replace(/\.output$/, ''))]])) })
    },
    // The writers' processes, each born at PROC_BIRTH: what verifies a holder for a teardown.
    procs: async () => new Map([...writers].map((f) => [pidOf(f.replace(/^.*\//, '').replace(/\.output$/, '')), { ppid: 1, birth: PROC_BIRTH }])),
    loadFacts: async (t) => facts.get(t) ?? null,
    saveFacts: async (t, through, f) => { facts.set(t, { through, facts: JSON.parse(JSON.stringify(f)) }) },
    reveal: vi.fn(),
    pageBytes: opts.pageBytes ?? 64 * 1024,
  }
  const listeners = opts.emit ?? new Map<string, (e: unknown) => void>()
  const panes = new Map<string, unknown>([
    ['a', { id: 'a', slot: 3, label: null, kind: 'agent', cwd: '/p/site', startedAt: opts.paneStartedAt === undefined ? now - H : opts.paneStartedAt, watcher: { transcriptPath: TRANSCRIPT }, ports: [] }],
  ])
  const host = {
    panes,
    push: vi.fn(),
    settled: () => true,
    teardowns: () => (opts.teardowns ?? []).map(delivered),
    on: (name: string, fn: (e: unknown) => void) => { listeners.set(name, fn); return () => {} },
  } as unknown as MainHost
  const f = startShells(host, deps)
  if (opts.restore !== undefined) f.restore!(opts.restore)
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)) }
  return {
    f, panes, files, mtimes, writers, reads, facts,
    now: () => now,
    later: (ms) => { now += ms },
    tick: async () => { f.tick!(); await settle(); now += 3_000 },
    view: (pane = 'a') => (f.snapshot!() as ShellsView)[pane] ?? [],
    all: () => f.snapshot!() as ShellsView,
    busy: () => mercWork(f.workLists!('a')).commands,
  }
}
const append = (h: Harness, file: string, ...lines: string[]) => h.files.set(file, (h.files.get(file) ?? '') + lines.join('\n') + '\n')

// --- A2: shells a helper started ----------------------------------------------

describe('A2: a shell a helper started has a row under its pane', () => {
  // A helper launched a shell; the parent's record reported exit 1 under a minute later, enqueue
  // then queue removal.
  const T = Date.parse('2026-12-01T15:39:39.167Z')
  const AID = 'addca8b4acd77670a'
  const child = [
    bashUse('toolu_01aD1x', T - 12, 'cd /placeholder && docker run placeholder < /dev/null', 'Start the placeholder dev server', { run_in_background: true }, AID),
    bgResult('toolu_01aD1x', 'b50onhw0h', T, { agentId: AID }),
    childQueued('b50onhw0h', AID, T + 46_625),
  ]
  const parentEnd = [
    enqueue('b50onhw0h', 'toolu_01aD1x', 'failed', 'Background command "Start the placeholder dev server" failed with exit code 1', T + 46_625),
    removeOp('b50onhw0h', 'toolu_01aD1x', 'failed', 'Background command "Start the placeholder dev server" failed with exit code 1', T + 48_639),
  ]

  it('running under the pane while the helper waits, by that helper', async () => {
    const h = harness({ now: T + 20_000, transcript: [filler(T - 60_000)], children: { [AID]: { lines: child.slice(0, 2), description: 'Placeholder helper task' } }, writers: ['b50onhw0h'], outputs: { b50onhw0h: { text: 'starting\n', mtime: T + 1000 } } })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b50onhw0h', state: 'running', alive: true, description: 'Start the placeholder dev server', helper: 'Placeholder helper task' })])
    expect(h.f.quitReasons!()).toEqual(['1 background command is still running (P3 SITE). Quitting stops it.'])
    expect(h.busy()).toBe(1)
  })
  it('the parent\'s notice ends it FAILED, exit 1, once; the removal and the helper\'s copy add nothing', async () => {
    const h = harness({ now: T + 60_000, transcript: [filler(T - 60_000), ...parentEnd], children: { [AID]: { lines: child } } })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b50onhw0h', state: 'failed', exitCode: 1, reason: { kind: 'exit', code: 1 }, endedAt: T + 46_625 })])
    expect(needsAttention(h.view()[0]!)).toBe(true)
  })
  it('the notice read before the helper\'s launch line still lands on it', () => {
    const b = newBook()
    for (const l of parentEnd) absorb(b, l)
    expect(b.shells.size).toBe(0)
    for (const l of child) absorb(b, l, { helper: AID })
    expect(b.shells.get('b50onhw0h')).toMatchObject({ helper: AID, notice: { status: 'failed', exitCode: 1 } })
  })

  // A helper ran a foreground watch with a 600 s timeout; when it expired the watch moved to the
  // background, with backgroundOutputPath and timedOutAfterMs; the parent reported it completed
  // 32 s later.
  const T8 = Date.parse('2026-12-09T23:22:41.132Z')
  const AID8 = 'arlab-engine-fba9fecd847ffdc5'
  const child8 = [
    bashUse('toolu_01dD4x', T8, 'last=$(placeholder); while placeholder; do sleep 90; done', 'Watch placeholder events', { timeout: 600000 }, AID8),
    bgResult('toolu_01dD4x', 'bl0kejixm', T8 + 600_850, { agentId: AID8, path: true, moved: true }),
  ]
  it('a foreground command moved to the background by a helper is a shell, started when the call was made', async () => {
    const h = harness({ now: T8 + 601_000, transcript: [filler(T8 - 1000)], children: { [AID8]: { lines: child8 } }, writers: ['bl0kejixm'], outputs: { bl0kejixm: { text: 'start 450\n', mtime: T8 + 600_000 } } })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bl0kejixm', state: 'running', startedAt: T8, description: 'Watch placeholder events' })])
    append(h, TRANSCRIPT, enqueue('bl0kejixm', 'toolu_01dD4x', 'completed', 'Background command "Watch placeholder events" completed (exit code 0)', T8 + 632_344))
    await h.tick()
    expect(h.view()).toEqual([])
  })
})

// --- ends need proof ------------------------------------------------------------

describe('ends need proof; a writer proves life', () => {
  // A shell launched to "watch up to 12 hours"; harNES restarted meanwhile (the pane's process
  // with it) while the watch, reparented, kept its output open; its completion was reported
  // hours later.
  const T = Date.parse('2026-12-10T22:38:37.121Z')
  const lines = [
    bashUse('toolu_01eD5x', T - 10, 'placeholder watch loop', 'Watch placeholder run up to 12 hours'),
    bgResult('toolu_01eD5x', 'bh0gtzbr9', T, { path: true }),
  ]
  const restartedAt = Date.parse('2026-12-11T07:31:00Z')
  const quit: Teardown = { at: restartedAt - 30_000, appStartedAt: T - 2 * H }
  const done = enqueue('bh0gtzbr9', 'toolu_01eD5x', 'completed', 'Background command "Watch placeholder run up to 12 hours" completed (exit code 0)', Date.parse('2026-12-11T10:39:23.818Z'))

  it('held open by its reparented writer: RUNNING, alive, after the pane restarted and harNES quit', async () => {
    const h = harness({ now: restartedAt + 10 * 60_000, paneStartedAt: restartedAt, teardowns: [quit], transcript: lines, writers: ['bh0gtzbr9'], outputs: { bh0gtzbr9: { text: 'waiting\n', mtime: T + 60_000 } } })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bh0gtzbr9', state: 'running', alive: true })])
    expect(h.f.quitReasons!()).toHaveLength(1)
  })
  it('after its notice: completed, gone from the log, even while still held', async () => {
    const h = harness({ now: Date.parse('2026-12-11T10:40:00Z'), paneStartedAt: restartedAt, teardowns: [quit], transcript: [...lines, done], writers: ['bh0gtzbr9'] })
    await h.tick()
    expect(h.view()).toEqual([])
  })
  it('a failed look for writers concludes nothing: RUNNING, not proven, not counted, and the quit says it may still run', async () => {
    const h = harness({ now: restartedAt + 10 * 60_000, paneStartedAt: restartedAt, transcript: lines, writersFail: true, outputs: { bh0gtzbr9: { text: 'waiting\n', mtime: T + 60_000 } } })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ state: 'running', alive: false })])
    expect(h.f.quitReasons!()).toEqual([quitWarning(0, [], 1, ['P3 SITE'])])
    expect(h.busy()).toBe(0)
  })
  it('the end mark ends it only once nothing holds the file to write; a writer seen later outranks it', async () => {
    const h = harness({ now: T + 2 * H, transcript: lines, writers: ['bh0gtzbr9'], outputs: { bh0gtzbr9: { text: 'done\n\n[exited with code 2]\n', mtime: T + H } } })
    await h.tick()
    // Held to write: still alive, whatever the last line says.
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
    h.writers.clear()
    h.later(10_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'failed', exitCode: 2, endedAt: T + H })
  })
  it('a reader is not a writer (lsof access modes)', () => {
    const lines = ['p100', 'f3', 'aw', `n${out('bw0000001')}`, 'p200', 'f4', 'ar', `n${out('br0000001')}`, 'p300', 'f1', 'au', 'n/tmp/x/bu0000001.output']
    expect([...writersIn(lines)]).toEqual([out('bw0000001').replace(/^\/private/, ''), '/tmp/x/bu0000001.output'])
  })
  it('nothing writes and nothing said how: OUTCOME UNKNOWN if harNES never saw it alive, LOST CONTACT if it did', async () => {
    const h = harness({ now: T + 3 * H, transcript: lines, outputs: { bh0gtzbr9: { text: 'waiting\n', mtime: T + 60_000 } } })
    await h.tick()
    // One look with no writer is only unconfirmed (core/liveness): nothing on screen moves yet.
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: false })
    h.later(61_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'outcome-unknown', reason: { kind: 'unknown' } })
    expect(needsAttention(h.view()[0]!)).toBe(false)
    const seenAlive = harness({ now: T + 30_000, transcript: lines, writers: ['bh0gtzbr9'], outputs: { bh0gtzbr9: { text: 'waiting\n', mtime: T + 20_000 } } })
    await seenAlive.tick()
    expect(seenAlive.view()[0]).toMatchObject({ state: 'running', alive: true })
    seenAlive.writers.clear()
    seenAlive.later(10 * 60_000)
    await seenAlive.tick()
    expect(seenAlive.view()[0]).toMatchObject({ state: 'running' })
    seenAlive.later(61_000)
    await seenAlive.tick()
    expect(seenAlive.view()[0]).toMatchObject({ state: 'lost-contact', reason: { kind: 'lost' } })
    expect(needsAttention(seenAlive.view()[0]!)).toBe(true)
    // It writes again: alive after all.
    seenAlive.later(61_000)
    seenAlive.mtimes.set(out('bh0gtzbr9'), seenAlive.now() - 1000)
    await seenAlive.tick()
    expect(seenAlive.view()[0]).toMatchObject({ state: 'running', alive: true })
  })
  it('a shell whose output path was never parsed is found at Claude Code\'s own place for it, and its end mark read', async () => {
    const h = harness({ now: T + 2 * H, transcript: [bashUse('toolu_9', T, 'placeholder', 'Placeholder job'), bgResult('toolu_9', 'bq3m99sjv', T, { text: false })], outputs: { bq3m99sjv: { text: 'x\n[exited with code 0]\n', mtime: T + H } } })
    await h.tick()
    await h.tick()
    // Ended cleanly by its end mark, with no writer: not listed.
    expect(h.view()).toEqual([])
  })
})

// --- A4: harNES's quit only when recorded ----------------------------------------

describe('A4: "harNES restarted" only when a recorded quit covers the end', () => {
  // A shell under `timeout 4h` was reported exit 143 three hours in: the agent stopped it and
  // started another two seconds later. harNES quit eight hours on.
  const T = Date.parse('2026-12-11T04:26:04.873Z')
  const end = Date.parse('2026-12-11T07:27:09.371Z')
  const quitAt = Date.parse('2026-12-11T15:31:00Z')
  const lines = [
    bashUse('toolu_01cD3x', T, 'cd /placeholder/mocks && timeout 4h python3 -m http.server 8765 --bind 0.0.0.0', 'Serve the placeholder mocks'),
    bgResult('toolu_01cD3x', 'bw5e11bu9', T + 13, { path: true }),
    enqueue('bw5e11bu9', 'toolu_01cD3x', 'failed', 'Background command "Serve the placeholder mocks" failed with exit code 143', end),
  ]
  it('FAILED, exit 143, though the pane restarted after harNES quit', async () => {
    const h = harness({ now: quitAt + 10 * 60_000, paneStartedAt: quitAt + 60_000, teardowns: [{ at: quitAt, appStartedAt: T - H }], transcript: lines })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bw5e11bu9', state: 'failed', exitCode: 143, reason: { kind: 'exit', code: 143 } })])
    expect(reasonText(h.view()[0]!.reason)).toBe('a stop signal ended it, exit 143; who sent it is not known')
  })
  it('with no recorded quit at all, closeness names no killer either', () => {
    const b = newBook()
    for (const l of lines) absorb(b, l)
    expect(judgeD(b.shells.get('bw5e11bu9')!, { now: quitAt, paneStartedAt: end + 1000, teardowns: [] })).toMatchObject({ state: 'failed', exitCode: 143 })
  })
  it('a 143 written in the moments after a recorded quit is that quit only with its exact attempt AND its verified process signalled', () => {
    const b = newBook()
    for (const l of lines) absorb(b, l)
    const s = b.shells.get('bw5e11bu9')!
    const attempt = { covered: [{ key: shellKey('bw5e11bu9'), attempt: 'bw5e11bu9' }] }
    const signalled = { processes: [{ pid: 4242, birth: T + 1000 }] }
    // The attempt named, its process never verified by harNES: an independent exit near a quit keeps its own code.
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [{ at: end - 5_000, appStartedAt: T - H, ...attempt, ...signalled }] })).toMatchObject({ state: 'failed', exitCode: 143 })
    s.procs = [{ pid: 4242, birth: T + 1000 }]
    // Its process signalled, but the quit never listed this attempt (or listed it loosely): not proven.
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [{ at: end - 5_000, appStartedAt: T - H, ...signalled }] })).toMatchObject({ state: 'failed', exitCode: 143 })
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [{ at: end - 5_000, appStartedAt: T - H, covered: [{ key: shellKey('bw5e11bu9'), attempt: 'stamp:1' }], ...signalled }] })).toMatchObject({ state: 'failed', exitCode: 143 })
    // Both: harNES's quit.
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [{ at: end - 5_000, appStartedAt: T - H, ...attempt, ...signalled }] })).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: end - 5_000 } })
    // Another process of that pid (a different birth) is not it.
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [{ at: end - 5_000, appStartedAt: T - H, ...attempt, processes: [{ pid: 4242, birth: T + 9000 }] }] })).toMatchObject({ state: 'failed', exitCode: 143 })
  })
  it('review #3: a 143 two seconds BEFORE the quit is not the quit\'s, even when the quit names it; a quit that names nothing proves nothing', () => {
    const b = newBook()
    for (const l of lines) absorb(b, l)
    const s = b.shells.get('bw5e11bu9')!
    s.procs = [{ pid: 4242, birth: T + 1000 }]
    const named = { at: end + 2_000, appStartedAt: T - H, ...covers('bw5e11bu9'), processes: [{ pid: 4242, birth: T + 1000 }] }
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [named] })).toMatchObject({ state: 'failed', exitCode: 143, reason: { kind: 'exit', code: 143 } })
    // A teardown from before the lists existed covers nothing.
    expect(judgeD(s, { now: end + H, paneStartedAt: end + 60_000, teardowns: [{ at: end - 5_000, appStartedAt: T - H }] })).toMatchObject({ state: 'failed', exitCode: 143 })
  })
})

// --- A7: a command's own time limit -----------------------------------------------

describe('A7: an outer timeout that fires is TIME LIMIT, outside NEEDS ATTENTION', () => {
  // A shell under `timeout 8h` was reported exit 124 eight hours later, to the second.
  const T = Date.parse('2026-12-11T07:27:11.402Z')
  const lines = [
    bashUse('toolu_01fD6x', T, 'cd /placeholder/mocks && timeout 8h python3 -m http.server 8765 --bind 0.0.0.0', 'Restart the placeholder mock server'),
    bgResult('toolu_01fD6x', 'b2n7dzfip', T + 10, { path: true }),
    enqueue('b2n7dzfip', 'toolu_01fD6x', 'failed', 'Background command "Restart the placeholder mock server" failed with exit code 124', Date.parse('2026-12-11T15:27:11.566Z')),
  ]
  // The records: call 07:27:11.402Z, result 07:27:11.412Z, so the limit fell due between
  // 15:27:11.402Z and 15:27:11.412Z; the producer's notice: failed, exit 124, at 15:27:11.566Z.
  const due = T + 10 + 8 * H
  const ending = (at: number, command = 'cd /placeholder/mocks && timeout 8h python3 -m http.server 8765 --bind 0.0.0.0') => {
    const b = newBook()
    for (const l of [bashUse('toolu_01fD6x', T, command, 'Restart the placeholder mock server'), bgResult('toolu_01fD6x', 'b2n7dzfip', T + 10, { path: true }), enqueue('b2n7dzfip', 'toolu_01fD6x', 'failed', 'failed with exit code 124', at)]) absorb(b, l)
    // The output file's final write (its end mark) as the end (round 7: a notice's time alone is never that end).
    const s = b.shells.get('b2n7dzfip')!
    s.outputEndAt = at
    return judgeD(s, { now: at + H, paneStartedAt: T - H })
  }
  it('as recorded, no `timeout -v` line: TIME LIMIT, the run reached its limit so the wrapper fired', async () => {
    // Its output as it was: the end mark written 15:27:11.580Z, 168 ms after the limit fell due.
    const h = harness({ now: Date.parse('2026-12-11T15:30:00Z'), transcript: lines, outputs: { b2n7dzfip: { text: 'Serving HTTP on 0.0.0.0 port 8765\n[exited with code 124]\n', mtime: Date.parse('2026-12-11T15:27:11.580Z') } } })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', exitCode: 124, reason: { kind: 'time-limit', limit: 'timeout 8h', code: 124 } })
    expect(ending(Date.parse('2026-12-11T15:27:11.566Z'))).toMatchObject({ state: 'time-limit' })
  })
  it('the same ending 3 s before the limit fell due: the command returned 124 itself, FAILED exit 124', () => {
    expect(ending(due - 3_000)).toMatchObject({ state: 'failed', exitCode: 124, reason: { kind: 'exit', code: 124 } })
  })
  it('ending 10 min after it fell due, with no -k grace: FAILED exit 124', () => {
    expect(ending(due + 10 * 60_000)).toMatchObject({ state: 'failed', exitCode: 124 })
    // A -k grace that long covers it.
    expect(ending(due + 10 * 60_000, 'cd /placeholder/mocks && timeout -k 15m 8h python3 -m http.server 8765')).toMatchObject({ state: 'time-limit' })
  })
  it('only `cd`, `export` or assignment steps may come before the wrapper, and nothing after it; anything else is FAILED exit 124', () => {
    // Instant steps first: the limit starts with the call.
    expect(ending(due + 100, 'timeout 8h x')).toMatchObject({ state: 'time-limit' })
    expect(ending(due + 100, 'cd a && export PORT=8765 && FOO=1 timeout 8h x')).toMatchObject({ state: 'time-limit' })
    // A step that takes time, or something after the wrapper: the limit's start or the code is not the wrapper's.
    expect(ending(due + 100, 'npm i && timeout 8h x')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, 'cd a && timeout 8h x | tee log')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, 'cd a && timeout 8h x; echo done')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, 'cd a && timeout 8h x && echo done')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, 'sleep 5; timeout 8h x')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, 'cd a || timeout 8h x')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, '(timeout 8h x)')).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, "bash -c 'timeout 8h python3 -m http.server 8765'")).toMatchObject({ state: 'failed', exitCode: 124 })
    expect(ending(due + 100, './serve.sh')).toMatchObject({ state: 'failed', exitCode: 124 })
  })
  it('with the wrapper\'s own `timeout -v` line: TIME LIMIT, not attention, and the raw 124 kept in the record', async () => {
    const h = harness({ now: Date.parse('2026-12-11T15:30:00Z'), transcript: lines, outputs: { b2n7dzfip: { text: 'Serving HTTP on 0.0.0.0 port 8765\ntimeout: sending signal TERM to command \u2018python3\u2019\n[exited with code 124]\n', mtime: Date.parse('2026-12-11T15:27:11.580Z') } } })
    await h.tick()
    const v = h.view()[0]!
    expect(v).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', exitCode: 124, reason: { kind: 'time-limit', limit: 'timeout 8h', code: 124 } })
    expect(needsAttention(v)).toBe(false)
    expect(reasonText(v.reason)).toBe('ran to its 8h limit, exit 124')
    const rec = ((h.f.persist!() as { records: QuestRecord[] }).records).find((r) => r.nativeId === 'b2n7dzfip')!
    expect(rec).toMatchObject({ state: 'time-limit', exitCode: 124, extra: expect.objectContaining({ noticeStatus: 'failed', noticeCode: 124 }) })
  })
  it('an early 124 is the command\'s own failure', () => {
    const b = newBook()
    for (const l of [...lines.slice(0, 2), enqueue('b2n7dzfip', 'toolu_01fD6x', 'failed', 'failed with exit code 124', T + 20 * 60_000)]) absorb(b, l)
    expect(judgeD(b.shells.get('b2n7dzfip')!, { now: T + H, paneStartedAt: T - H })).toMatchObject({ state: 'failed', exitCode: 124 })
  })
  it('reads the wrapper only where it decides the status', () => {
    expect(timeLimitOf('cd x && timeout 8h python3 -m http.server')).toMatchObject({ seconds: 28800, text: 'timeout 8h' })
    expect(timeLimitOf('timeout -k 10s --signal=INT 90m ./run.sh 2>&1')).toMatchObject({ seconds: 5400, killAfter: 10 })
    expect(timeLimitOf('FOO=1 timeout 30 ./run.sh > log.txt')).toMatchObject({ seconds: 30 })
    // Nested: the smallest limit fires.
    expect(timeLimitOf('timeout 1h timeout 5m ./run.sh')).toMatchObject({ seconds: 300, text: 'timeout 5m' })
    // Quoted: not a command here.
    expect(timeLimitOf('bash -c "timeout 5m ./run.sh"')).toBeNull()
    expect(timeLimitOf("echo 'timeout 8h' && ./run.sh")).toBeNull()
    // The final status comes from another command.
    expect(timeLimitOf('timeout 8h ./run.sh; echo done')).toBeNull()
    expect(timeLimitOf('timeout 8h ./run.sh | tee log')).toBeNull()
    expect(timeLimitOf('timeout 8h ./run.sh || true')).toBeNull()
    expect(timeLimitOf('(timeout 8h ./run.sh)')).toBeNull()
    expect(timeLimitOf('timeout 8h ./a && timeout 1h ./b')).toBeNull()
    expect(timeLimitOf('timeout --preserve-status 8h ./run.sh')).toBeNull()
    expect(timeLimitOf('timeout 8h ./run.sh &')).toBeNull()
    expect(timeLimitOf('timeout 0 ./run.sh')).toBeNull()
    // Followed by a link that runs only on success: a 124 is still the wrapper's.
    expect(timeLimitOf('timeout 8h ./run.sh && echo ok')).toMatchObject({ seconds: 28800 })
  })
  it('at the limit, give or take the start and the notice', () => {
    const lim = timeLimitOf('timeout 8h x')!
    const t0 = 1_000_000
    expect(endedAtLimit(lim, 124, t0, t0 + 8 * H + 164)).toBe(true)
    expect(endedAtLimit(lim, 124, t0, t0 + 8 * H - 60_000)).toBe(false)
    expect(endedAtLimit(lim, 124, t0, t0 + 9 * H)).toBe(false)
    expect(endedAtLimit(lim, 1, t0, t0 + 8 * H)).toBe(false)
  })
})

// --- A8: whole transcripts, paged, checkpointed -------------------------------------

describe('A8: no discovery cut; the reading is paged and kept', () => {
  const T = Date.parse('2026-12-10T12:00:00Z')
  const PAGE = 64 * 1024
  const big = Array.from({ length: Math.ceil((PAGE * 2.5) / 4100) }, (_, i) => filler(T + i, 4000))
  const lines = [bashUse('toolu_old', T - 1000, 'placeholder long job', 'An old long job'), bgResult('toolu_old', 'bold00001', T - 900, { path: true }), ...big]

  it('a launch at the very start of a long transcript is found; reads stay within a page a tick; nothing new is shown until the read is whole', async () => {
    const saved = { records: [] as QuestRecord[] }
    const h = harness({ now: T + 2 * H, transcript: lines, outputs: { bold00001: { text: 'going\n', mtime: T + 2 * H - 10_000 } }, restore: saved })
    await h.tick()
    expect(h.reads.every((r) => r.maxBytes === undefined || r.maxBytes <= PAGE)).toBe(true)
    expect(PAGE_BYTES).toBe(32 * 1024 * 1024)
    // Read in part, and nothing holds its output: what the part says is not shown yet.
    expect(h.view()).toEqual([])
    for (let i = 0; i < 4; i++) await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bold00001', state: 'running' })])
  })
  it('one some process holds open to write is shown at once, RUNNING, while the read goes on', async () => {
    const h = harness({ now: T + 2 * H, transcript: lines, writers: ['bold00001'], outputs: { bold00001: { text: 'going\n', mtime: T + 2 * H - 10_000 } }, restore: { records: [] } })
    await h.tick()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bold00001', state: 'running', alive: true, description: 'An old long job' })])
  })
  it('a restart goes on from the checkpoint and reads only what came after', async () => {
    const facts = new Map<string, { through: number; facts: ShellFacts }>()
    const first = harness({ now: T + 2 * H, transcript: lines.slice(0, 3), writers: ['bold00001'], facts })
    await first.tick()
    first.later(60_000)
    await first.tick()
    const through = Buffer.byteLength(lines.slice(0, 3).join('\n') + '\n')
    expect(facts.get(TRANSCRIPT)?.through).toBe(through)
    const again = harness({ now: T + 3 * H, transcript: [...lines.slice(0, 3), filler(T + 3 * H - 1)], writers: ['bold00001'], facts, outputs: { bold00001: { text: 'going\n', mtime: T + 3 * H - 5_000 } } })
    await again.tick()
    expect(again.reads.filter((r) => r.file === TRANSCRIPT).map((r) => r.start)).toEqual([through])
    expect(again.view()).toEqual([expect.objectContaining({ id: 'bold00001', state: 'running' })])
  })
  it('a resolved shell is listed a day from its proven end, then forgotten for good', async () => {
    const h = harness({ now: T + H, transcript: [...lines.slice(0, 2), enqueue('bold00001', 'toolu_old', 'failed', 'failed with exit code 3', T)] })
    await h.tick()
    expect(h.view()).toHaveLength(1)
    h.later(24 * H)
    await h.tick()
    expect(h.view()).toEqual([])
  })
})

// --- restore ----------------------------------------------------------------------

describe('restore across a quit', () => {
  const T = Date.parse('2026-12-10T20:00:00Z')
  const quitAt = T + 2 * H
  const lines = [bashUse('toolu_r', T, 'placeholder server', 'Serve placeholder'), bgResult('toolu_r', 'brest0001', T + 5, { path: true })]

  /** The board as the previous run saved it, with the shell proven alive a minute before the quit by its writer (pid and birth verified). */
  async function savedBefore(): Promise<unknown> {
    const before = harness({ now: quitAt - 60_000, transcript: lines, writers: ['brest0001'], outputs: { brest0001: { text: 'up\n', mtime: quitAt - 5 * 60_000 } } })
    await before.tick()
    expect(before.view()[0]).toMatchObject({ state: 'running', alive: true })
    return JSON.parse(JSON.stringify(before.f.persist!()))
  }

  it('saves records under its own key and the legacy fields beside them', async () => {
    const saved = (await savedBefore()) as { records: QuestRecord[]; running: Record<string, { file: string; shells: Array<{ id: string }> }> }
    expect(saved.records).toEqual([expect.objectContaining({ kind: 'shell', nativeId: 'brest0001', state: 'working', paneId: 'a', ownerLabel: 'P3 SITE' })])
    expect(saved.running['a']).toMatchObject({ file: TRANSCRIPT, shells: [expect.objectContaining({ id: 'brest0001' })] })
  })
  it('gone after a recorded quit that names it: "harNES restarted at HH:MM", and silent until looked at', async () => {
    const saved = await savedBefore()
    const h = harness({ now: quitAt + 5 * 60_000, paneStartedAt: quitAt + 60_000, teardowns: [{ at: quitAt, appStartedAt: T - H, ...covers('brest0001') }], transcript: lines, restore: saved, outputs: { brest0001: { text: 'up\n', mtime: quitAt - 70_000 } } })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: quitAt } })
  })
  it('gone with no recorded quit (a crash): LOST CONTACT, never harNES\'s quit', async () => {
    const saved = await savedBefore()
    const h = harness({ now: quitAt + 5 * 60_000, paneStartedAt: quitAt + 60_000, teardowns: [], transcript: lines, restore: saved, outputs: { brest0001: { text: 'up\n', mtime: quitAt - 70_000 } } })
    await h.tick()
    // A restart starts the count again: one look is not enough.
    expect(h.view()[0]).toMatchObject({ state: 'running' })
    h.later(61_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'lost-contact', reason: { kind: 'lost', since: quitAt - 60_000 } })
  })
  it('the resumed session\'s orphan notice after a recorded quit is that quit', async () => {
    const saved = await savedBefore()
    const h = harness({ now: quitAt + 5 * 60_000, paneStartedAt: quitAt + 60_000, teardowns: [{ at: quitAt, appStartedAt: T - H, ...covers('brest0001') }], transcript: [...lines, orphanOne('brest0001', quitAt + 90_000, 'toolu_r')], restore: saved })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: quitAt } })
  })
  it('still held after the restart: RUNNING', async () => {
    const saved = await savedBefore()
    const h = harness({ now: quitAt + 5 * 60_000, paneStartedAt: quitAt + 60_000, teardowns: [{ at: quitAt, appStartedAt: T - H }], transcript: lines, restore: saved, writers: ['brest0001'], outputs: { brest0001: { text: 'up\n', mtime: quitAt - 70_000 } } })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
  })
  it('a saved record whose launch line is gone keeps its command and description', async () => {
    const saved = await savedBefore()
    const h = harness({ now: quitAt + 5 * 60_000, transcript: [filler(T)], restore: saved, writers: ['brest0001'], outputs: { brest0001: { text: 'up\n', mtime: quitAt - 70_000 } } })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ id: 'brest0001', description: 'Serve placeholder', state: 'running' })
  })
  it('a closed pane\'s shells go to DETACHED with whose they were, until CLEAR', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 60_000, transcript: lines, writers: ['brest0001'], emit: listeners })
    await h.tick()
    listeners.get('pane-ejected')!({ paneId: 'a', label: 'P3 SITE' })
    expect(h.all()[ORPHAN_DETACHED]).toEqual([expect.objectContaining({ id: 'brest0001', detached: expect.objectContaining({ label: 'P3 SITE', at: expect.any(Number) }) })])
    const persisted = h.f.persist!() as { records: QuestRecord[] }
    expect(persisted.records[0]).toMatchObject({ detachedAt: expect.any(Number), ownerLabel: 'P3 SITE' })
  })
})

describe('the quit warning and keep-alives count only shells proven alive', () => {
  it('a running shell nobody has proven alive is listed but not counted, and named as may still be running', async () => {
    const T = Date.parse('2026-12-10T20:00:00Z')
    const h = harness({ now: T + H, transcript: [bashUse('toolu_q', T, 'placeholder', 'Placeholder'), bgResult('toolu_q', 'bquiet001', T, { path: true })], writersFail: true })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: false })
    expect(h.f.quitReasons!()).toEqual(['1 background command (P3 SITE) may still be running. harNES cannot check it yet.'])
    expect(h.busy()).toBe(0)
  })
})

describe('round 9: a seen mark is for the loss it was given on', () => {
  const T = Date.parse('2026-12-10T22:38:37.121Z')
  const lines = [bashUse('toolu_01eD5x', T - 10, 'placeholder watch loop', 'Watch placeholder run'), bgResult('toolu_01eD5x', 'bh0gtzbr9', T, { path: true })]
  it('seen while LOST CONTACT, then alive again, then lost again: news again', async () => {
    const h = harness({ now: T + 30_000, transcript: lines, writers: ['bh0gtzbr9'], outputs: { bh0gtzbr9: { text: 'waiting\n', mtime: T + 20_000 } } })
    const ipc = new Map<string, (...a: unknown[]) => unknown>()
    h.f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => ipc.set(ch, fn) } as never)
    await h.tick()
    h.writers.clear()
    h.later(10 * 60_000)
    await h.tick()
    h.later(61_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'lost-contact' })
    await ipc.get('harnes:shellsSeen')!({}, ['bh0gtzbr9'])
    expect(needsAttention(h.view()[0]!)).toBe(false)
    // Held to write again: alive.
    h.writers.add(out('bh0gtzbr9').replace(/^\/private/, ''))
    h.later(6 * 60_000)
    await h.tick()
    h.later(6 * 60_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
    // Lost again: not the loss first seen.
    h.writers.clear()
    h.later(10 * 60_000)
    await h.tick()
    h.later(61_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ state: 'lost-contact' })
    expect(needsAttention(h.view()[0]!)).toBe(true)
    expect((h.f.persist!() as { seen: string[] }).seen).toEqual([])
  })
})

describe('round 9: CLEAR before the board settles reaches the saved layout (ownerMarks)', () => {
  const T = Date.parse('2026-12-10T20:00:00Z')
  const lines = [bashUse('toolu_c', T, 'placeholder build', 'Build placeholder'), bgResult('toolu_c', 'bdone0001', T + 5, { path: true }), enqueue('bdone0001', 'toolu_c', 'failed', 'Background command "Build placeholder" failed with exit code 1', T + 60_000)]
  const ipcOf = (h: Harness) => {
    const ipc = new Map<string, (...a: unknown[]) => unknown>()
    h.f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => ipc.set(ch, fn) } as never)
    return ipc
  }
  const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))

  it('a finished shell cleared before the settle stays cleared after a quit and a second launch that quits too', async () => {
    const first = harness({ now: T + H, transcript: lines })
    await first.tick()
    expect(first.view().map((s) => s.id)).toEqual(['bdone0001'])
    const saved = json(first.f.persist!())
    const second = harness({ now: T + H, transcript: lines, restore: saved })
    await second.tick()
    await ipcOf(second).get('harnes:shellsClear')!({}, ['a'], [{ pane: 'a', id: 'bdone0001', attempt: 'bdone0001' }])
    expect(second.view()).toEqual([])
    const written = json(second.f.ownerMarks!(saved)!.data)
    // Without the mark the saved layout brings it back.
    const before = harness({ now: T + H, transcript: lines, restore: saved })
    await before.tick()
    expect(before.view().map((s) => s.id)).toEqual(['bdone0001'])
    const third = harness({ now: T + H, transcript: lines, restore: written })
    await third.tick()
    expect(third.view()).toEqual([])
    expect(third.f.ownerMarks!(written)).toBeNull()
  })

  it('a DETACHED shell cleared before the settle does not come back', async () => {
    const T2 = Date.parse('2026-12-10T20:00:00Z')
    const running = [bashUse('toolu_d', T2, 'placeholder server', 'Serve placeholder'), bgResult('toolu_d', 'bdet00001', T2 + 5, { path: true })]
    const listeners = new Map<string, (e: unknown) => void>()
    const first = harness({ now: T2 + 60_000, transcript: running, writers: ['bdet00001'], emit: listeners })
    await first.tick()
    listeners.get('pane-ejected')!({ paneId: 'a', label: 'P3 SITE' })
    const saved = json(first.f.persist!())
    const second = harness({ now: T2 + 60_000, restore: saved })
    expect(second.all()[ORPHAN_DETACHED]!.map((s) => s.id)).toEqual(['bdet00001'])
    await ipcOf(second).get('harnes:shellsClear')!({}, [ORPHAN_DETACHED], [{ pane: ORPHAN_DETACHED, id: 'bdet00001', attempt: 'bdet00001' }])
    expect(second.all()[ORPHAN_DETACHED]).toBeUndefined()
    const third = harness({ now: T2 + 60_000, restore: json(second.f.ownerMarks!(saved)!.data) })
    expect(third.all()[ORPHAN_DETACHED]).toBeUndefined()
  })
})

describe('round 10: a closed pane\'s DETACHED rows are what its records prove, not a half-finished read', { timeout: 30_000 }, () => {
  // Launched early in a helper's record; completed far down the parent's.
  const T = Date.parse('2026-12-11T09:00:00Z')
  const AID = 'a9helper0000000001'
  const child = [
    bashUse('toolu_p9', T, 'placeholder build watch', 'Watch the placeholder build', { run_in_background: true }, AID),
    bgResult('toolu_p9', 'bgm9fexg8', T + 200, { agentId: AID, path: true }),
  ]
  const long = Array.from({ length: 120 }, (_, i) => filler(T + 1_000 + i * 1_000, 2_000))
  const ended = enqueue('bgm9fexg8', 'toolu_p9', 'completed', 'Background command "Watch the placeholder build" completed (exit code 0)', T + 200_000)
  const close = (h: Harness, listeners: Map<string, (e: unknown) => void>) => {
    h.panes.delete('a')
    listeners.get('pane-ejected')!({ paneId: 'a', label: 'P9 BUILD' })
  }
  const run = async (h: Harness, n = 40) => { for (let i = 0; i < n; i++) await h.tick() }

  it('closed after the helper\'s file is read but before the parent\'s end line, it never stays in DETACHED', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 300_000, transcript: [...long, ended], children: { [AID]: { lines: child } }, pageBytes: 16 * 1024, emit: listeners })
    await h.tick()
    expect(h.f.reading!('a')).toBe(true)
    close(h, listeners)
    await run(h)
    expect(h.all()[ORPHAN_DETACHED]).toBeUndefined()
    const saved = h.f.persist!() as { records: QuestRecord[] }
    expect(saved.records.filter((r) => r.nativeId === 'bgm9fexg8' && r.detachedAt !== null)).toEqual([])
  })

  it('the same shell really still running: in DETACHED once the read is whole, and still looked at (its writer gone: LOST CONTACT)', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 300_000, transcript: long, children: { [AID]: { lines: child } }, pageBytes: 16 * 1024, writers: ['bgm9fexg8'], outputs: { bgm9fexg8: { text: 'building\n', mtime: T + 290_000 } }, emit: listeners })
    await h.tick()
    close(h, listeners)
    await run(h)
    expect(h.all()[ORPHAN_DETACHED]).toEqual([expect.objectContaining({ id: 'bgm9fexg8', state: 'running', detached: expect.objectContaining({ label: 'P9 BUILD', at: expect.any(Number) }) })])
    h.writers.clear()
    for (let i = 0; i < 6; i++) { h.later(6 * 60_000); await h.tick() }
    expect(h.all()[ORPHAN_DETACHED]).toEqual([expect.objectContaining({ id: 'bgm9fexg8', state: 'lost-contact' })])
  })

  it('a row shown from its saved record while the session is read does not vanish when the pane closes; the read then decides', async () => {
    const listeners0 = new Map<string, (e: unknown) => void>()
    const h0 = harness({ now: T + 100_000, transcript: long.slice(0, 20), children: { [AID]: { lines: child } }, writers: ['bgm9fexg8'], outputs: { bgm9fexg8: { text: 'building\n', mtime: T + 90_000 } }, emit: listeners0 })
    await run(h0, 5)
    const board = JSON.parse(JSON.stringify(h0.f.persist!()))
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 300_000, transcript: [...long, ended], children: { [AID]: { lines: child } }, pageBytes: 16 * 1024, restore: board, emit: listeners })
    await h.tick()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view().map((s) => s.id)).toContain('bgm9fexg8')
    close(h, listeners)
    expect(h.all()[ORPHAN_DETACHED]?.map((s) => s.id)).toEqual(['bgm9fexg8'])
    // Quit now, mid-read, and relaunch without that pane: shown at once from the saved board, then the read decides.
    const quitBoard = JSON.parse(JSON.stringify(h.f.persist!()))
    const h2 = harness({ now: T + 400_000, transcript: [...long, ended], children: { [AID]: { lines: child } }, pageBytes: 16 * 1024, restore: quitBoard })
    h2.panes.delete('a')
    expect(h2.all()[ORPHAN_DETACHED]?.map((s) => s.id)).toEqual(['bgm9fexg8'])
    await run(h2)
    expect(h2.all()[ORPHAN_DETACHED]).toBeUndefined()
    // Its end is further on in the session: once read, it leaves.
    await run(h)
    expect(h.all()[ORPHAN_DETACHED]).toBeUndefined()
  })
})

describe('round 11: a session whose read was not whole at a quit is read again, whatever it showed', { timeout: 30_000 }, () => {
  // The part-way replay has no row for the shell; the whole read finds it, OUTCOME UNKNOWN.
  const T = Date.parse('2026-12-11T12:00:00Z')
  const long = Array.from({ length: 120 }, (_, i) => filler(T + i * 1_000, 2_000))
  const launch = [bashUse('toolu_p7', T + 130_000, 'placeholder poll', 'Poll the placeholder queue'), bgResult('toolu_p7', 'bzy0xsq8g', T + 130_200, { path: true })]
  const lines = [...long, ...launch]
  const world = (o: Partial<Parameters<typeof harness>[0]> = {}) => harness({ now: T + 2 * H, transcript: lines, pageBytes: 16 * 1024, outputs: { bzy0xsq8g: { text: 'polling\n', mtime: T + 140_000 } }, ...o })
  const run = async (h: Harness, n = 40) => { for (let i = 0; i < n; i++) await h.tick() }
  const json = <V>(v: V): V => JSON.parse(JSON.stringify(v))

  it('a pane closed mid-read with nothing shown, then a quit: the next launch reads it on and lists bzy0xsq8g in DETACHED', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = world({ emit: listeners })
    await h.tick()
    expect(h.f.reading!('a')).toBe(true)
    h.panes.delete('a')
    listeners.get('pane-ejected')!({ paneId: 'a', label: 'P7 QUEUE' })
    expect(h.all()[ORPHAN_DETACHED]).toBeUndefined()
    const board = json(h.f.persist!())
    // Relaunch without that pane; a second quit before the reopened reader is done; a third launch.
    const h2 = world({ restore: board })
    h2.panes.delete('a')
    await h2.tick()
    const board2 = json(h2.f.persist!())
    const h3 = world({ restore: board2 })
    h3.panes.delete('a')
    await run(h3)
    expect(h3.all()[ORPHAN_DETACHED]).toEqual([expect.objectContaining({ id: 'bzy0xsq8g', state: 'outcome-unknown', detached: expect.objectContaining({ label: 'P7 QUEUE', at: expect.any(Number) }) })])
  })

  it('a pane still open mid-read at the quit, its pane not restored: read on as a closed pane\'s', async () => {
    const h = world()
    await h.tick()
    expect(h.f.reading!('a')).toBe(true)
    const board = json(h.f.persist!())
    const h2 = world({ restore: board })
    h2.panes.delete('a')
    await run(h2)
    expect(h2.all()[ORPHAN_DETACHED]?.map((s) => s.id)).toEqual(['bzy0xsq8g'])
  })

  it('the same pane restored: read again under it', async () => {
    const h = world()
    await h.tick()
    const h2 = world({ restore: json(h.f.persist!()) })
    await run(h2)
    expect(h2.view().map((s) => s.id)).toEqual(['bzy0xsq8g'])
    expect(h2.all()[ORPHAN_DETACHED]).toBeUndefined()
  })
})

describe('round 12: no session of a closed pane is lost, and a guessed one is never shown as proved', { timeout: 30_000 }, () => {
  const T = Date.parse('2026-12-11T12:00:00Z')
  const long = Array.from({ length: 60 }, (_, i) => filler(T + i * 1_000, 2_000))
  const launch = [bashUse('toolu_p7', T + 130_000, 'placeholder poll', 'Poll the placeholder queue'), bgResult('toolu_p7', 'bzy0xsq8g', T + 130_200, { path: true })]
  const outputs = { bzy0xsq8g: { text: 'polling\n', mtime: T + 140_000 } }
  const run = async (h: Harness, n = 40) => { for (let i = 0; i < n; i++) await h.tick() }
  const close = (h: Harness, listeners: Map<string, (e: unknown) => void>, sessions?: unknown) => {
    h.panes.delete('a')
    listeners.get('pane-ejected')!({ paneId: 'a', label: 'P7 QUEUE', ...(sessions ? { sessions } : {}) })
  }

  it('a pane closed before the shells feature had any reader for it: the session named in the close is read to its end; bzy0xsq8g in DETACHED', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 2 * H, transcript: [...long, ...launch], pageBytes: 16 * 1024, outputs, emit: listeners })
    close(h, listeners, [{ transcript: TRANSCRIPT, profile: null, owner: 'proved' }])
    await run(h)
    expect(h.all()[ORPHAN_DETACHED]).toEqual([expect.objectContaining({ id: 'bzy0xsq8g', state: 'outcome-unknown', detached: expect.objectContaining({ label: 'P7 QUEUE', at: expect.any(Number) }) })])
    // Saved at a quit and read again on the next launch.
    const board = JSON.parse(JSON.stringify(h.f.persist!()))
    const h2 = harness({ now: T + 3 * H, transcript: [...long, ...launch], pageBytes: 16 * 1024, outputs, restore: board })
    h2.panes.delete('a')
    await run(h2)
    expect(h2.all()[ORPHAN_DETACHED]?.map((s) => s.id)).toEqual(['bzy0xsq8g'])
  })

  it('a guessed session: its shells in OWNER UNKNOWN naming the closed pane, never DETACHED under it as proved, and saved so', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 2 * H, transcript: [...long, ...launch], pageBytes: 16 * 1024, outputs, emit: listeners })
    close(h, listeners, [{ transcript: TRANSCRIPT, profile: null, owner: 'guessed' }])
    await run(h)
    expect(h.all()[ORPHAN_DETACHED]).toBeUndefined()
    expect(h.all()[ORPHAN_UNKNOWN]).toEqual([expect.objectContaining({ id: 'bzy0xsq8g', ownerUnknown: { label: 'P7 QUEUE' } })])
    const board = JSON.parse(JSON.stringify(h.f.persist!())) as { records: QuestRecord[] }
    expect(board.records.find((r) => r.nativeId === 'bzy0xsq8g')).toMatchObject({ ownerProof: 'heuristic' })
    const h2 = harness({ now: T + 3 * H, transcript: [...long, ...launch], pageBytes: 16 * 1024, outputs, restore: board })
    h2.panes.delete('a')
    expect(h2.all()[ORPHAN_DETACHED]).toBeUndefined()
    await run(h2)
    expect(h2.all()[ORPHAN_DETACHED]).toBeUndefined()
    expect(h2.all()[ORPHAN_UNKNOWN]?.map((s) => s.id)).toEqual(['bzy0xsq8g'])
  })

  it('a command launched after the last whole scan, its pane closed at once: read before the reader is let go', async () => {
    const listeners = new Map<string, (e: unknown) => void>()
    const h = harness({ now: T + 2 * H, transcript: long, outputs, emit: listeners })
    await run(h, 5)
    expect(h.f.reading!('a')).toBe(false)
    append(h, TRANSCRIPT, ...launch)
    close(h, listeners)
    await run(h)
    expect(h.all()[ORPHAN_DETACHED]?.map((s) => s.id)).toEqual(['bzy0xsq8g'])
  })
})

describe('round 13: a fork\'s copied rows are its parent\'s, never its own', { timeout: 30_000 }, () => {
  // A teammate launched a shell. Its two forks (meta isFork) begin with the teammate's
  // transcript copied in: the launch again (same times, the fork's agentId), the fork call, and
  // the launch row (`<fork-boilerplate>`).
  const T = Date.parse('2026-11-23T20:04:38.781Z')
  const TEAM = 'apr-prep-3a654afbd6c39b20'
  const FORK = 'a58810161b80447df'
  const FORK_AT = Date.parse('2026-11-23T20:27:19.437Z')
  const prompt = (at: number, agentId: string) => L({ isSidechain: true, agentId, type: 'user', timestamp: iso(at), message: { role: 'user', content: '<teammate-message teammate_id="team-lead" summary="placeholder">placeholder task</teammate-message>' } })
  const launch = (agentId: string) => [
    bashUse('toolu_015Btd', T - 2_640, 'bash /placeholder/build-branch.sh', 'Build the placeholder series', { run_in_background: true }, agentId),
    bgResult('toolu_015Btd', 'b2ebnstox', T, { agentId }),
  ]
  const forkCall = (agentId: string) => L({ isSidechain: true, agentId, type: 'assistant', timestamp: iso(FORK_AT - 66), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_01bD2x', name: 'Agent', input: { subagent_type: 'fork', description: 'placeholder fork', prompt: 'placeholder' } }] } })
  const forkLaunch = (agentId: string, at = FORK_AT) => L({ isSidechain: true, agentId, type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01bD2x', content: [{ type: 'text', text: 'Fork started' }] }, { type: 'text', text: '<fork-boilerplate>\nYou are a worker fork. placeholder\n</fork-boilerplate>\nplaceholder directive' }] } })
  const forkMeta = { agentType: 'fork', isFork: true, description: 'Write placeholder notes' }
  const teamMeta = { agentType: 'pr-prep', description: 'Prepare placeholder PR' }
  const copied = [prompt(T - 600_000, FORK), ...launch(FORK)]

  it('credited to the teammate that launched it, not the fork read first', async () => {
    const h = harness({
      now: T + 30 * 60_000,
      transcript: [filler(T - H)],
      children: {
        // Listed first, as the real folder lists it.
        [FORK]: { lines: [...copied, forkCall(FORK), forkLaunch(FORK)], meta: forkMeta },
        [TEAM]: { lines: [prompt(T - 600_000, TEAM), ...launch(TEAM)], meta: teamMeta },
      },
      writers: ['b2ebnstox'],
      outputs: { b2ebnstox: { text: 'building\n', mtime: T + 29 * 60_000 } },
    })
    await h.tick()
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b2ebnstox', state: 'running', helper: 'Prepare placeholder PR' })])
  })

  it('a fork whose launch row has not landed gives no shell; from that row its own launches are its own', async () => {
    const h = harness({ now: T + 30 * 60_000, transcript: [filler(T - H)], children: { [FORK]: { lines: [...copied, forkCall(FORK)], meta: forkMeta } }, writers: ['b2ebnstox'], outputs: { b2ebnstox: { text: 'building\n', mtime: T + 29 * 60_000 } } })
    await h.tick()
    await h.tick()
    expect(h.view().filter((s) => s.helper === 'Write placeholder notes')).toEqual([])
    append(h, `${SUBAGENTS}/agent-${FORK}.jsonl`, forkLaunch(FORK), bashUse('toolu_own01', FORK_AT + 5_000, 'npm run placeholder', 'Run the placeholder check', { run_in_background: true }, FORK), bgResult('toolu_own01', 'bown00001', FORK_AT + 6_000, { agentId: FORK }))
    h.mtimes.set(`${SUBAGENTS}/agent-${FORK}.jsonl`, h.now())
    // A quiet helper is looked at again within a minute.
    h.later(60_000)
    h.writers.add(out('bown00001').replace(/^\/private/, ''))
    h.files.set(out('bown00001'), 'checking\n')
    h.mtimes.set(out('bown00001'), h.now())
    await h.tick()
    await h.tick()
    const rows = h.view()
    expect(rows.find((s) => s.id === 'bown00001')).toMatchObject({ helper: 'Write placeholder notes' })
    expect(rows.find((s) => s.id === 'b2ebnstox' && s.helper === 'Write placeholder notes')).toBeUndefined()
  })

  it('a reader stopped in the copied part goes on from its checkpoint knowing it has not reached the launch row', async () => {
    const pad = Array.from({ length: 10 }, (_, i) => filler(T - 500_000 + i, 600))
    const part = [prompt(T - 600_000, FORK), ...pad, ...launch(FORK)]
    const lines = [...part, ...pad, forkCall(FORK), forkLaunch(FORK)]
    // The first read ends inside the copied part (written so far), past the copied launch.
    const h = harness({ now: T + 30 * 60_000, transcript: [filler(T - H)], children: { [FORK]: { lines: part, meta: forkMeta } } })
    await h.tick()
    await h.tick()
    const saved = h.facts.get(TRANSCRIPT)
    expect(saved?.facts.v).toBe(3)
    expect(saved!.facts.shells).toEqual([])
    expect(saved!.facts.children[`${SUBAGENTS}/agent-${FORK}.jsonl`]).toMatchObject({ through: Buffer.byteLength(part.join('\n') + '\n'), fork: { seen: 0, need: 1 } })
    // A restart: a new reader from the checkpoint alone, the rest of the record written meanwhile.
    const h2 = harness({ now: h.now(), transcript: [filler(T - H)], children: { [FORK]: { lines, meta: forkMeta } }, facts: h.facts, writers: ['b2ebnstox'], outputs: { b2ebnstox: { text: 'building\n', mtime: h.now() - 60_000 } } })
    await h2.tick()
    await h2.tick()
    expect(h2.view().filter((r) => r.helper === 'Write placeholder notes')).toEqual([])
    expect(h2.facts.get(TRANSCRIPT)!.facts.children[`${SUBAGENTS}/agent-${FORK}.jsonl`]!.fork).toMatchObject({ seen: 1, need: 1, at: FORK_AT })
  })

  it('a checkpoint from before fork cursors that took in copied rows is read again from the start', async () => {
    const forkFile = `${SUBAGENTS}/agent-${FORK}.jsonl`
    const lines = [...copied, forkCall(FORK), forkLaunch(FORK)]
    const teamLines = [prompt(T - 600_000, TEAM), ...launch(TEAM)]
    // What the round 12 reader saved: the shell credited to the fork, both helpers read to their ends.
    const stale = { id: 'b2ebnstox', toolUseId: 'toolu_015Btd', description: 'Build the placeholder series', command: 'bash /placeholder/build-branch.sh', startedAt: T - 2_640, outputFile: out('b2ebnstox'), notice: null, helper: FORK, helperName: 'Write placeholder notes', trailer: null, aliveAt: null, noWriterAt: null, kind: 'shell', timeoutMs: null, launchedAt: T, procs: [], workDir: null }
    const transcript = [filler(T - H)]
    const facts = new Map([[TRANSCRIPT, { through: Buffer.byteLength(transcript.join('\n') + '\n'), facts: { v: 2, shells: [stale], unplaced: [], pending: [], ended: [], children: { [forkFile]: { through: Buffer.byteLength(lines.join('\n') + '\n'), helper: FORK }, [`${SUBAGENTS}/agent-${TEAM}.jsonl`]: { through: Buffer.byteLength(teamLines.join('\n') + '\n'), helper: TEAM } } } as unknown as ShellFacts }]])
    const h = harness({ now: T + 30 * 60_000, transcript, children: { [FORK]: { lines, meta: forkMeta }, [TEAM]: { lines: teamLines, meta: teamMeta } }, facts, writers: ['b2ebnstox'], outputs: { b2ebnstox: { text: 'building\n', mtime: T + 29 * 60_000 } } })
    await h.tick()
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b2ebnstox', helper: 'Prepare placeholder PR' })])
  })

  it('a saved record that credited the fork gives way to the launch read in the teammate\'s record', async () => {
    const stale = { id: 'b2ebnstox', toolUseId: 'toolu_015Btd', description: 'Build the placeholder series', command: 'bash /placeholder/build-branch.sh', startedAt: T - 2_640, outputFile: out('b2ebnstox'), notice: null, helper: FORK, helperName: 'Write placeholder notes', trailer: null, aliveAt: T + 25 * 60_000, noWriterAt: null, kind: 'shell' as const, timeoutMs: null, launchedAt: T, procs: [], workDir: null }
    const now = T + 30 * 60_000
    const rec = shellQuestRecord(stale, judge(stale, { now, paneStartedAt: now - H, appStartedAt: now - H }), { paneId: 'a', file: TRANSCRIPT, sessionId: SESSION, ownerLabel: null, now }, { cleared: false, seen: false })
    expect(rec.extra?.['helperName']).toBe('Write placeholder notes')
    const h = harness({
      now: T + 30 * 60_000,
      transcript: [filler(T - H)],
      children: {
        [FORK]: { lines: [...copied, forkCall(FORK), forkLaunch(FORK)], meta: forkMeta },
        [TEAM]: { lines: [prompt(T - 600_000, TEAM), ...launch(TEAM)], meta: teamMeta },
      },
      writers: ['b2ebnstox'],
      outputs: { b2ebnstox: { text: 'building\n', mtime: T + 29 * 60_000 } },
      restore: { cleared: [], seen: [], running: [], records: [rec] },
    })
    await h.tick()
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b2ebnstox', helper: 'Prepare placeholder PR' })])
  })

  it('a fork with no meta: met as a fork at its launch row, read again, its copied launch dropped', async () => {
    const h = harness({
      now: T + 30 * 60_000,
      transcript: [filler(T - H)],
      children: {
        [FORK]: { lines: [...copied, forkCall(FORK), forkLaunch(FORK)], meta: null },
        [TEAM]: { lines: [prompt(T - 600_000, TEAM), ...launch(TEAM)], meta: teamMeta },
      },
      writers: ['b2ebnstox'],
      outputs: { b2ebnstox: { text: 'building\n', mtime: T + 29 * 60_000 } },
    })
    for (let i = 0; i < 4; i++) await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b2ebnstox', helper: 'Prepare placeholder PR' })])
    // The helper id too, not the name alone: a nameless fork read first left its id under the teammate's name.
    const rec = (h.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === 'b2ebnstox')
    expect(rec?.extra?.['helper']).toBe(TEAM)
  })

  it('a live output\'s launch looked for in the ends of the records: a fork\'s copied launch names nobody', async () => {
    // The fork's launch row not landed, its copied part not read yet (page too small): the end of
    // its record, read for the live shell's launch, holds only the copy.
    const pad = Array.from({ length: 30 }, (_, i) => filler(T - 700_000 + i, 600))
    const h = harness({ now: T + 30 * 60_000, transcript: [filler(T - H)], children: { [FORK]: { lines: [...pad, ...copied, forkCall(FORK)], meta: forkMeta } }, writers: ['b2ebnstox'], outputs: { b2ebnstox: { text: 'building\n', mtime: T + 29 * 60_000 } }, pageBytes: 4 * 1024 })
    await h.tick()
    expect(h.view().filter((s) => s.helper === 'Write placeholder notes')).toEqual([])
  })
})

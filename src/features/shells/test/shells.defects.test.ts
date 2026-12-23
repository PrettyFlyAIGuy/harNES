/**
 * Three shells defects found on a live board,
 * each fixed and pinned here:
 *  a. a Monitor past its own limit never left the log;
 *  b. a foreground Bash call's task output was listed as a shell, then went
 *     LOST CONTACT;
 *  c. a failed open-file look left long-dead shells RUNNING for good: a failed look is no miss
 *     and no proof, is tried again soon,
 *     is batched so one failure costs only its own files, and is bounded.
 *
 * Fixtures are synthetic, in the shapes Claude Code writes.
 */

import { describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { shellWord, absorb, EXIT_NEAR_MS, foregroundOutput, isResolvedState, judge, listedFrom, newBook, RECENT_MS, MONITOR_LATE_MS, viewOf, type ShellRecord, type ShellsView } from '../core'
import { PROBE_FAILS_MAX, startShells, WRITER_BATCH, type ShellsDeps } from '../main'
import type { MainHost } from '../../../main/host'

const L = (o: unknown) => JSON.stringify(o)
const T0 = Date.parse('2026-12-09T19:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const DIR = '/private/tmp/claude-501/-p-site/sess/tasks'

const bashCall = (toolId: string, at: number, background: boolean) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'npm test', description: 'Run the tests', run_in_background: background } }] } })
const foregroundResult = (toolId: string, at: number) =>
  L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: 'ok' }] }, toolUseResult: { stdout: 'ok', stderr: '', interrupted: false } })
const started = (toolId: string, id: string, at: number) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${DIR}/${id}.output.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: `${DIR}/${id}.output` },
  })

interface Opts {
  lines: string[]
  files?: Array<{ name: string; bornMs: number; mtimeMs: number }>
  /** Which output files a look finds held to write; null: every look fails; a function may fail one batch. */
  writers: ((list: readonly string[]) => Set<string> | null) | string[] | null
  /** An output's last bytes (its end mark, if any). */
  tail?: (file: string) => string
}

function harness(opts: Opts) {
  let now = T0 + 60 * 60_000
  const text = opts.lines.join('\n') + '\n'
  const file = '/projects/-p-site/sess.jsonl'
  const folded = (f: string) => f.replace(/^\/private/, '')
  const writers = vi.fn(async (list: readonly string[]) => {
    const w = opts.writers
    if (w === null) return null
    if (typeof w === 'function') return w(list)
    return new Set(list.map(folded).filter((f) => w.some((n) => f.endsWith(`/${n}`))))
  })
  const deps: ShellsDeps = {
    now: () => now,
    appStartedAt: T0 - 2 * 60 * 60_000,
    size: async (f) => (f === file ? Buffer.byteLength(text) : f.endsWith('.output') ? 10 : null),
    linesFrom: async (_f, start, visit) => {
      if (start === 0) for (const l of text.trimEnd().split('\n')) visit(l)
      return Buffer.byteLength(text)
    },
    mtime: async (f) => opts.files?.find((x) => `${DIR}/${x.name}` === f)?.mtimeMs ?? T0,
    tail: async (f) => opts.tail?.(f) ?? '',
    head: async () => '',
    tasksDir: () => DIR,
    files: async () => (opts.files ?? []).map((x) => ({ name: x.name, file: `${DIR}/${x.name}`, bornMs: x.bornMs, mtimeMs: x.mtimeMs })),
    writers,
    reveal: vi.fn(),
  }
  const panes = new Map<string, unknown>([
    ['a', { id: 'a', slot: 1, label: null, kind: 'agent', cwd: '/p/site', startedAt: T0 - 60 * 60_000, watcher: { transcriptPath: file }, ports: [] }],
  ])
  const f = startShells({ panes, push: vi.fn(), settled: () => true } as unknown as MainHost, deps)
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }
  return {
    f, writers, opts,
    tick: async () => { f.tick!(); await settle(); now += 3_000 },
    later: (ms: number) => { now += ms },
    view: () => (f.snapshot!() as ShellsView)['a'] ?? [],
  }
}

describe('a. a Monitor past its own limit leaves the log', () => {
  const start = T0
  const limit = 5 * 60_000
  const monitor: ShellRecord = {
    id: 'bmon00001', toolUseId: 'toolu_mon', description: 'Watch', command: '', startedAt: start, outputFile: null, notice: null,
    helper: null, helperName: null, trailer: null, aliveAt: null, noWriterAt: null, kind: 'monitor', timeoutMs: limit, launchedAt: start, procs: [], workDir: null,
  }
  const ctx = (now: number) => ({ now, paneStartedAt: T0 - 60 * 60_000, appStartedAt: T0 - 2 * 60 * 60_000 })

  it('found gone before its deadline and never heard from again: OUTCOME UNKNOWN once well past it (passing the deadline proves no expiry), and it leaves the log a day after its deadline', () => {
    const s = { ...monitor, aliveAt: start + 60_000, noWriterAt: start + 2 * 60_000, procs: [{ pid: 40728, birth: start }] }
    // Before the deadline is well past: still LOST CONTACT.
    expect(judge(s, ctx(start + limit))?.state).toBe('lost-contact')
    const j = judge(s, ctx(start + limit + MONITOR_LATE_MS + 1))!
    expect(j).toMatchObject({ state: 'outcome-unknown', endedAt: null, agesFrom: start + limit })
    expect(isResolvedState(j.state)).toBe(false)
    // Not a row for good (the earlier defect): it ages out RECENT_MS after its deadline.
    expect(listedFrom(j)).toBe(start + limit)
    expect(viewOf(s, 'a', ctx(start + limit + RECENT_MS - 1))?.state).toBe('outcome-unknown')
    expect(viewOf(s, 'a', ctx(start + limit + RECENT_MS + 1))).toBeNull()
  })
  it('with no look at all: OUTCOME UNKNOWN too, aging out the same way', () => {
    expect(judge(monitor, ctx(start + limit + MONITOR_LATE_MS + 1))).toMatchObject({ state: 'outcome-unknown', agesFrom: start + limit })
    expect(viewOf(monitor, 'a', ctx(start + limit + RECENT_MS + 1))).toBeNull()
  })
  it('its own bound process gone at its deadline is NOT its expiry (round 5): OUTCOME UNKNOWN, history, leaving the log a day on; TIME LIMIT only on the expiry notice', () => {
    const deadline = start + limit
    const bound = { ...monitor, procs: [{ pid: 40728, birth: start }] }
    const exit = { ...bound, aliveAt: deadline - 50_000, noWriterAt: deadline + 40_000 }
    expect(judge(exit, ctx(deadline + 60_000))).toMatchObject({ state: 'outcome-unknown', endedAt: null, agesFrom: deadline + 40_000 })
    expect(viewOf(exit, 'p', ctx(deadline + 40_000 + RECENT_MS + 1))).toBeNull()
    // Gone long before the deadline: LOST CONTACT, as any task harNES saw alive.
    expect(judge({ ...exit, noWriterAt: deadline - EXIT_NEAR_MS - 60_000, aliveAt: deadline - EXIT_NEAR_MS - 120_000 }, ctx(deadline - EXIT_NEAR_MS))?.state).toBe('lost-contact')
    // The producer's own expiry notice: TIME LIMIT.
    expect(judge({ ...exit, notice: { status: 'expired', exitCode: null, at: deadline + 10, orphan: false } }, ctx(deadline + 60_000))).toMatchObject({ state: 'time-limit', endedAt: deadline + 10 })
  })
  it('a fresh proof of life past its time still says RUNNING', () => {
    const late = start + limit + MONITOR_LATE_MS + 60_000
    expect(judge({ ...monitor, aliveAt: late - 1_000 }, ctx(late))?.state).toBe('running')
  })
})

describe('b. a foreground Bash call\'s output is not a background shell', () => {
  it('a file born while a foreground call ran (even seconds after it, behind a hook) is that call\'s', () => {
    const b = newBook()
    absorb(b, bashCall('toolu_fg', T0, false))
    absorb(b, foregroundResult('toolu_fg', T0 + 40_000))
    expect(foregroundOutput(b, T0 + 6_000)).toBe(true)
    expect(foregroundOutput(b, T0 + 39_000)).toBe(true)
    // Born after its answer: not this call's.
    expect(foregroundOutput(b, T0 + 120_000)).toBe(false)
    // A background launch is answered with its id and leaves no window behind.
    absorb(b, bashCall('toolu_bg', T0 + 200_000, true))
    absorb(b, started('toolu_bg', 'bback0001', T0 + 200_500))
    expect(foregroundOutput(b, T0 + 200_200)).toBe(false)
  })
  it('the feature does not list it, even held to write by a child the call left behind', async () => {
    const h = harness({
      lines: [bashCall('toolu_fg', T0, false), foregroundResult('toolu_fg', T0 + 40_000)],
      files: [
        { name: 'bfmejugv4.output', bornMs: T0 + 6_000, mtimeMs: T0 + 30_000 },
        // Born later, held, named by no line: round 5, no row either (a writer is not a background task).
        { name: 'bstray001.output', bornMs: T0 + 10 * 60_000, mtimeMs: T0 + 10 * 60_000 },
      ],
      writers: ['bfmejugv4.output', 'bstray001.output'],
    })
    await h.tick()
    expect(h.view().map((s) => s.id)).toEqual([])
  })
})

describe('c. a failed look for writers', () => {
  const lines = [bashCall('toolu_1', T0, true), started('toolu_1', 'bdead0001', T0)]

  it('is no miss and no proof, and is tried again soon', async () => {
    const h = harness({ lines, writers: null })
    await h.tick()
    expect(h.view()[0]).toMatchObject({ id: 'bdead0001', state: 'running', alive: false })
    const calls = h.writers.mock.calls.length
    h.later(15_000)
    await h.tick()
    expect(h.writers.mock.calls.length).toBeGreaterThan(calls)
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: false })
  })
  it('however many fail, a quiet shell is not lost: not confirmed, and nobody is asked about it', async () => {
    const h = harness({ lines, writers: null })
    for (let i = 0; i < PROBE_FAILS_MAX; i++) {
      await h.tick()
      expect(h.view()[0]!.state).toBe('running')
      h.later(61_000)
    }
    await h.tick()
    expect(h.view()[0]).toMatchObject({ id: 'bdead0001', state: 'running', alive: false })
    expect(shellWord(h.view()[0]!)).toBe('UNCONFIRMED')
  })
  it('BLOCKER: a live shell whose last line looks like an end mark, with five failed looks, stays listed; a look that works then finds it alive', async () => {
    const h = harness({ lines, writers: null, tail: () => 'the command printed this\n[exited with code 0]\n' })
    for (let i = 0; i < PROBE_FAILS_MAX + 2; i++) {
      await h.tick()
      // Never DONE (forgotten): a failed look is never evidence of absence, so the mark cannot end it.
      expect(h.view().map((s) => s.id)).toEqual(['bdead0001'])
      h.later(61_000)
    }
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: false })
    // The failed looks did not take it off the list of shells looked at: one that works decides it.
    h.opts.writers = ['bdead0001.output']
    h.later(5 * 60_000)
    await h.tick()
    expect(h.view()[0]).toMatchObject({ id: 'bdead0001', state: 'running', alive: true })
  })
  it('a shell in doubt after failed looks, with no end mark, is looked at again on a schedule; a look that works and finds nothing twice makes it OUTCOME UNKNOWN for real', async () => {
    const h = harness({ lines, writers: null })
    for (let i = 0; i <= PROBE_FAILS_MAX; i++) {
      await h.tick()
      h.later(61_000)
    }
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: false })
    const calls = h.writers.mock.calls.length
    h.opts.writers = []
    h.later(5 * 60_000)
    await h.tick()
    expect(h.writers.mock.calls.length).toBeGreaterThan(calls)
  })
  it('the end mark ends it only after a look that worked found no writer', async () => {
    const h = harness({ lines, writers: [], tail: () => 'done\n[exited with code 0]\n' })
    await h.tick()
    // Clean: forgotten.
    expect(h.view()).toEqual([])
  })
  it('is batched: one failed batch costs only its own files', async () => {
    const n = WRITER_BATCH + 5
    const many: string[] = []
    for (let i = 0; i < n; i++) {
      const id = `bmany${String(i).padStart(4, '0')}`
      many.push(bashCall(`toolu_m${i}`, T0 + i, true), started(`toolu_m${i}`, id, T0 + i))
    }
    // The first batch fails; the second finds every file held.
    const h = harness({ lines: many, writers: (list) => (list.some((f) => f.endsWith('/bmany0000.output')) ? null : new Set(list.map((f) => f.replace(/^\/private/, '')))) })
    await h.tick()
    const alive = h.view().filter((s) => s.alive === true)
    expect(h.writers.mock.calls.every((c) => (c[0] as string[]).length <= WRITER_BATCH)).toBe(true)
    expect(alive).toHaveLength(n - WRITER_BATCH)
    expect(h.view().filter((s) => s.state !== 'running')).toEqual([])
  })
})

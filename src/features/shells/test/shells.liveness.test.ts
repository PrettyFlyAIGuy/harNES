/**
 * The quest liveness check, for background shells (core/liveness): a quiet
 * shell with no writer is first only unconfirmed, and LOST CONTACT (or
 * OUTCOME UNKNOWN) only once a second look at least a minute later agrees.
 * A failed look counts for nothing; sleep, a clock jump or a restart start
 * the count again. Each correction is one log line with no private field.
 *
 * Fixtures are synthetic, in the shapes Claude Code writes.
 */

import { afterEach, describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { realDeps, startShells, UNCONFIRMED_MS, type ShellsDeps } from '../main'
import { createProcSnapshots } from '../../../main/liveness'
import type { ShellsView } from '../core'
import type { MainHost } from '../../../main/host'
import { log } from '../../../main/log'
import { QUEST_LIVENESS_EVENT } from '@core/liveness'

const L = (o: unknown) => JSON.stringify(o)
const T0 = Date.parse('2026-12-09T19:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const DIR = '/private/tmp/claude-501/-p-secret-site/sess/tasks'
const SECRET_COMMAND = 'ssh deploy@secret-host.example "API_KEY=sk-placeholder ./run.sh"'
const SECRET_DESCRIPTION = 'Deploy the private thing'

const launch = (toolId: string, at: number) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: SECRET_COMMAND, description: SECRET_DESCRIPTION, run_in_background: true } }] } })
const started = (toolId: string, id: string, at: number) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${DIR}/${id}.output. You will be notified when it completes.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: `${DIR}/${id}.output` },
  })

function harness(opts: { writers?: boolean } = {}) {
  let now = T0 + 60 * 60_000
  let epoch = 0
  const text = [launch('toolu_1', T0), started('toolu_1', 'bquiet001', T0)].join('\n') + '\n'
  const file = '/projects/-p-secret-site/sess.jsonl'
  /** true: held to write; false: nothing holds it; null: the look fails. */
  let held: boolean | null = opts.writers ?? false
  const deps: ShellsDeps = {
    now: () => now,
    epoch: () => epoch,
    appStartedAt: T0 - 2 * 60 * 60_000,
    size: async (f) => (f === file ? Buffer.byteLength(text) : f.endsWith('.output') ? 10 : null),
    linesFrom: async (_f, start, visit) => {
      if (start === 0) for (const l of text.trimEnd().split('\n')) visit(l)
      return Buffer.byteLength(text)
    },
    // Quiet since long before: two minutes of quiet are behind every look here.
    mtime: async () => T0,
    tail: async () => '',
    head: async () => '',
    tasksDir: () => DIR,
    files: async () => [],
    writers: vi.fn(async (list: readonly string[]) => (held === null ? null : held ? new Set(list.map((f) => f.replace(/^\/private/, ''))) : new Set<string>())),
    reveal: vi.fn(),
  }
  const panes = new Map<string, unknown>([
    ['pane-a', { id: 'pane-a', slot: 1, label: 'My secret pane title', kind: 'agent', cwd: '/p/secret-site', startedAt: T0 - 60 * 60_000, watcher: { transcriptPath: file }, ports: [] }],
  ])
  const f = startShells({ panes, push: vi.fn(), settled: () => true } as unknown as MainHost, deps)
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }
  return {
    f,
    deps,
    setHeld: (v: boolean | null) => { held = v },
    tick: async () => { f.tick!(); await settle(); now += 3_000 },
    /** Time passes, on both clocks. */
    later: (ms: number) => { now += ms },
    /** The Mac slept: the host's epoch moved (main/liveness), and time passed. */
    slept: (ms: number) => { now += ms; epoch += 1 },
    /** The wall clock jumped: further than any steady run of looks leaves. */
    jumped: (ms: number) => { now += ms },
    state: () => ((f.snapshot!() as ShellsView)['pane-a'] ?? [])[0]?.state ?? null,
  }
}

const corrections = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => c[0] === QUEST_LIVENESS_EVENT).map((c) => c[1] as Record<string, unknown>)

describe('the shells liveness check: two misses before a correction', () => {
  afterEach(() => vi.restoreAllMocks())

  it('the first quiet look with no writer is only unconfirmed; a second a minute on makes it OUTCOME UNKNOWN', async () => {
    const h = harness()
    await h.tick()
    expect(h.state()).toBe('running')
    // Too soon: a second look under a minute later does not count.
    h.later(UNCONFIRMED_MS - 10_000)
    await h.tick()
    expect(h.state()).toBe('running')
    h.later(10_000)
    await h.tick()
    expect(h.state()).toBe('outcome-unknown')
  })

  it('a writer found between the two looks voids the first miss', async () => {
    const h = harness()
    await h.tick()
    h.setHeld(true)
    h.later(61_000)
    await h.tick()
    expect(h.state()).toBe('running')
    h.setHeld(false)
    h.later(61_000)
    await h.tick()
    expect(h.state()).toBe('running')
    h.later(61_000)
    await h.tick()
    expect(h.state()).toBe('lost-contact')
  })

  it('a failed look counts as no miss at all', async () => {
    const h = harness()
    await h.tick()
    h.setHeld(null)
    h.later(61_000)
    await h.tick()
    h.later(61_000)
    await h.tick()
    // Two failed looks after one miss: still one miss.
    expect(h.state()).toBe('running')
    h.setHeld(false)
    h.later(61_000)
    await h.tick()
    expect(h.state()).toBe('outcome-unknown')
  })

  it('sleep and wake start the count again', async () => {
    const h = harness()
    await h.tick()
    // A short sleep, inside the longest gap a run allows: only the epoch tells.
    h.slept(5 * 60_000)
    await h.tick()
    // The miss before the sleep does not carry over: this is the first again.
    expect(h.state()).toBe('running')
    h.later(61_000)
    await h.tick()
    expect(h.state()).toBe('outcome-unknown')
  })

  it('a wall clock jump starts the count again', async () => {
    const h = harness()
    await h.tick()
    h.later(61_000)
    h.jumped(60 * 60_000)
    await h.tick()
    expect(h.state()).toBe('running')
    h.later(61_000)
    await h.tick()
    expect(h.state()).toBe('outcome-unknown')
  })

  it('a restart of harNES starts the count again (misses are not saved)', async () => {
    const h = harness()
    await h.tick()
    const saved = JSON.parse(JSON.stringify(h.f.persist!()))
    const again = harness()
    again.f.restore!(saved)
    again.later(61_000)
    await again.tick()
    expect(again.state()).toBe('running')
    again.later(61_000)
    await again.tick()
    expect(again.state()).toBe('outcome-unknown')
  })

  it('logs one correction, with opaque ids and no private field', async () => {
    const spy = vi.spyOn(log, 'info')
    const h = harness()
    await h.tick()
    expect(corrections(spy)).toEqual([])
    h.later(61_000)
    await h.tick()
    h.later(61_000)
    await h.tick()
    const got = corrections(spy)
    expect(got).toHaveLength(1)
    expect(got[0]).toEqual({
      time: expect.any(String), pane: 'pane-a', quest: 'bquiet001', attempt: 'toolu_1', kind: 'shell',
      from: 'running', evidence: 'no-writer', samples: 2, to: 'outcome-unknown',
    })
    const text = JSON.stringify(got)
    for (const secret of ['secret', 'ssh', 'API_KEY', 'sk-placeholder', 'Deploy', '/tmp', '.output', 'My secret pane']) expect(text).not.toContain(secret)
  })
})

describe('the shells feature reads the host\'s shared process snapshot', () => {
  it('a snapshot another feature just took (hired, every few seconds) serves this feature too: one `ps` in a tick', async () => {
    const run = vi.fn(async () => ['  999     1 Fri Dec 11 09:00:00 2026 harNES', '  500   999 Fri Dec 11 10:52:06 2026 sleep 600'])
    let mono = 0
    const snaps = createProcSnapshots({ run, wall: () => 1_000_000 + mono, mono: () => mono, selfPid: 999 })
    const deps = realDeps(() => {}, '/nonexistent/shells-cache', snaps)
    // Another feature's look, in the same tick.
    const other = await snaps.take(4_000)
    mono += 2_000
    const mine = await deps.procs!()
    expect(run).toHaveBeenCalledTimes(1)
    expect(mine!.get(500)).toEqual({ ppid: 999, birth: other!.rows.get(500)!.birth, command: 'sleep 600' })
    expect(deps.epoch!()).toBe(other!.epoch)
  })
})

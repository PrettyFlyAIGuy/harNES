/** `lsof` TAKES MINUTES, OR NEVER ANSWERS: a command stays as last known, no ending is made up, new ones still appear, and no look is left behind. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { createEventBus } from '../../../main/events'
import type { MainHost } from '../../../main/host'
import { boundedListing } from '../../../main/listing'
import { log } from '../../../main/log'
import { realDeps, startShells } from '../main'
import { alive, lsofHanging, lsofHolding } from './lsofStandIn'

let dir: string
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lsof-hangs-'))) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })
const gone = (pids: number[]) => vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 10_000 })

describe('the listing', () => {
  it('that never answers: null at its limit, and it and the helper it forked are gone', async () => {
    const l = lsofHanging(dir)
    // Its limit is on a clock of ours: a busy Mac can take longer than any limit just to start the two.
    const nap = setTimeout
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let said: unknown = 'nothing yet'
      const look = boundedListing(l.cmd, [], { kind: 't1', limitMs: 1_000 }).then((r) => { said = r })
      while (l.pids().length < 2) await new Promise((r) => nap(r, 20))
      vi.advanceTimersByTime(999)
      await new Promise((r) => nap(r, 20))
      expect(said).toBe('nothing yet')
      vi.advanceTimersByTime(1)
      await look
      expect(said).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    await gone(l.pids())
  }, 60_000)
  it('one of a kind at a time: a second is refused at once, another kind is not', async () => {
    const l = lsofHanging(dir)
    const told: boolean[] = []
    const first = boundedListing(l.cmd, [], { kind: 't2', limitMs: 1_500 })
    expect(await boundedListing('/bin/echo', ['x'], { kind: 't2', limitMs: 30_000, told: (ok) => told.push(ok) })).toBeNull()
    expect(told).toEqual([false])
    expect(await boundedListing('/bin/echo', ['x'], { kind: 't3', limitMs: 30_000 })).toEqual(['x'])
    await first
    await gone(l.pids())
    expect(await vi.waitFor(async () => { const r = await boundedListing('/bin/echo', ['y'], { kind: 't2', limitMs: 30_000 }); expect(r).not.toBeNull(); return r }, { timeout: 10_000 })).toEqual(['y'])
  }, 60_000)
  it('nothing matched is an answer; a program that is not there, or fails, is none', async () => {
    expect(await boundedListing('/bin/sh', ['-c', 'exit 1'], { kind: 't4', limitMs: 30_000 })).toEqual([])
    expect(await boundedListing('/bin/sh', ['-c', 'echo x; exit 2'], { kind: 't4', limitMs: 30_000 })).toBeNull()
    expect(await boundedListing('/nonexistent/lsof', [], { kind: 't4', limitMs: 30_000 })).toBeNull()
  })
})

const T = Date.now() - 20 * 60_000
const L = (o: object) => `${JSON.stringify(o)}\n`
const launch = (id: string, at: number) =>
  L({ type: 'assistant', timestamp: new Date(at).toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name: 'Bash', input: { command: `./${id}.sh`, description: `Run ${id}`, run_in_background: true } }] } }) +
  L({ type: 'user', timestamp: new Date(at + 500).toISOString(), toolUseResult: { backgroundTaskId: id, backgroundOutputPath: path.join(dir, `${id}.output`) }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: `Command running in background with ID: ${id}.` }] } })

/** An output file last written at `at`, on the scene's own clock. */
const output = (id: string, text: string, at: number): string => {
  const f = path.join(dir, `${id}.output`)
  fs.writeFileSync(f, text)
  fs.utimesSync(f, at / 1000, at / 1000)
  return f
}

function board(look: { cmd: string; limitMs: number }) {
  let now = T + 5_000
  const transcript = path.join(dir, 'sess.jsonl')
  fs.writeFileSync(transcript, launch('bfern0001', T))
  output('bfern0001', 'starting\n', T + 1_000)
  const deps = { ...realDeps(() => {}, path.join(dir, 'cache'), undefined, look), now: () => now, tasksDir: () => null, procs: async () => new Map(), appStartedAt: T - 60_000 }
  const pane = { id: 'p1', slot: 1, kind: 'agent', cwd: '/w', label: null, startedAt: T - 60_000, watcher: { sessionId: 'sess', transcriptPath: transcript } }
  const f = startShells({ panes: new Map([['p1', pane]]), push: () => {}, settled: () => true, ...createEventBus(), work: () => ({ out: 0, commands: 0, busy: 0, byKind: {} }) } as unknown as MainHost, deps as never) as ReturnType<typeof startShells> & { scanNow(): Promise<void> }
  const rows = () => Object.values(f.snapshot!() as Record<string, Array<{ id: string; state: string }>> ?? {}).flat().map((s) => [s.id, s.state])
  return { f, transcript, rows, later: async (ms: number) => { now += ms; await f.scanNow() }, now: () => now }
}

describe('a background command while no look answers', () => {
  it.each([['30 seconds', 1], ['5 minutes', 5], ['a quarter of an hour, as if for ever', 15]] as const)('for %s: still running as far as is known, nothing filed; one started meanwhile appears', async (_n, minutes) => {
    const l = lsofHanging(dir)
    const tried = vi.spyOn(log, 'info')
    const b = board({ cmd: l.cmd, limitMs: 150 })
    await b.later(1_000)
    // As long as the app waits after one that ran out, so that each round looks again.
    const pause = () => new Promise((r) => setTimeout(r, 200))
    for (let i = 0; i < minutes; i++) { await b.later(61_000); await pause(); expect(b.rows()).toEqual([['bfern0001', 'running']]) }
    fs.appendFileSync(b.transcript, launch('bfern0002', b.now()))
    output('bfern0002', '', b.now())
    await b.later(4_000)
    expect(b.rows().map(([id, s]) => [id, s]).sort()).toEqual([['bfern0001', 'running'], ['bfern0002', 'running']])
    const saved = (b.f.persist!() as { records: QuestRecord[] }).records
    expect(saved.map((r) => [r.nativeId, r.state, r.endedAt])).toEqual([['bfern0001', 'working', null], ['bfern0002', 'working', null]])
    // It did look, and gave up at its limit.
    expect(tried.mock.calls.filter(([m]) => m === 'listing-out-of-time').length).toBeGreaterThan(minutes / 2)
    await gone(l.pids())
  }, 120_000)
  it('and once looks answer again, it is found', async () => {
    const l = lsofHanging(dir)
    const look = { cmd: l.cmd, limitMs: 150 }
    const b = board(look)
    await b.later(1_000); await b.later(61_000)
    const saw = () => { const r = (b.f.persist!() as { records: QuestRecord[] }).records[0]!; return [r.state, Number(r.extra!['aliveAt'])] as const }
    const [, before] = saw()
    await gone(l.pids())
    look.cmd = lsofHolding(dir, [path.join(dir, 'bfern0001.output'), path.join(dir, 'bfern0001.output').replace(/^\/private(?=\/)/, '')])
    look.limitMs = 60_000
    // The pause after one that ran out was as long as the limit was then.
    await new Promise((r) => setTimeout(r, 400))
    await b.later(61_000)
    const [state, after] = saw()
    expect(state).toBe('working')
    expect(before).toBeLessThan(T + 60_000)
    expect(after).toBe(b.now())
  }, 60_000)
})

/** THE MAC'S OWN `lsof`, once. On a busy Mac it does not answer in time: then this is skipped, and says so. */
it('the real program answers in the shape the stand-in has', async (t) => {
  const target = path.join(dir, 'real.output')
  const fd = fs.openSync(target, 'a')
  try {
    const r = await realDeps(() => {}, path.join(dir, 'cache'), undefined, { cmd: '/usr/sbin/lsof', limitMs: 20_000 }).writers!([target])
    if (r === null) {
      console.warn('SKIPPED: this Mac\'s lsof did not answer within 20 seconds.')
      return t.skip()
    }
    expect([...r].map((f) => f.replace(/^\/private(?=\/)/, ''))).toEqual([target.replace(/^\/private(?=\/)/, '')])
    expect([...r.pids!.values()]).toEqual([[process.pid]])
  } finally {
    fs.closeSync(fd)
  }
}, 60_000)

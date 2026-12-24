/** A pane closed on a command at work: what became of it is asked of the process list at the next look, not after minutes of silence. */
import { describe, expect, it, vi } from 'vitest'
import { savedQuestRecords } from '../../../main/questLog'
import type { MainHost } from '../../../main/host'
import { questStanding } from '@core/questView'
import { startShells, type ShellsDeps } from '../main'
import { asMerc, type ShellsView } from '../core'

const T0 = Date.parse('2026-12-21T16:00:00Z')
const FILE = '/t/-w/sess-1.jsonl', OUT = '/tasks/bfern0001.output'
const iso = (t: number) => new Date(t).toISOString()
const LINES = [
  { type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm run dev', description: 'Dev server', run_in_background: true } }] } },
  { type: 'user', timestamp: iso(T0 + 500), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `Command running in background with ID: bfern0001. Output is being written to: ${OUT}` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: 'bfern0001' } },
].map((x) => JSON.stringify(x)).join('\n') + '\n'

const BIRTH = T0
function world(o: { from?: number; saved?: unknown; paneHere?: boolean } = {}) {
  const w = { now: o.from ?? T0 + 30_000, server: true, pid: 900, ps: 'ok' as 'ok' | 'fails', lsof: 'ok' as 'ok' | 'fails', holds: true, prints: false, output: T0 + 1_000 }
  let last: { seq: number; wall: number; rows: Map<number, { ppid: number; command: string; birth: number | null }> } | null = null
  let seq = 0
  const deps = {
    now: () => w.now, mono: () => w.now, epoch: () => 0, appStartedAt: w.now - 60_000,
    size: async (f: string) => (f === FILE ? Buffer.byteLength(LINES) : f === OUT ? 12 : null),
    linesFrom: async (f: string, from: number, visit: (l: string) => void) => {
      const buf = Buffer.from(f === FILE ? LINES : '')
      let at = from
      for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async (f: string) => (f === FILE ? T0 : w.output), tail: async () => '', head: async () => '', tasksDir: () => '/tasks', files: async () => [], children: async () => [],
    writers: async () => {
      if (w.lsof === 'fails') return null
      return w.server && w.holds ? Object.assign(new Set([OUT]), { pids: new Map([[OUT, [w.pid]]]) }) : new Set<string>()
    },
    procs: async (maxAge = 10_000) => {
      if (w.ps === 'fails') return null
      if (!last || w.now - last.wall > maxAge || maxAge <= 0) last = { seq: ++seq, wall: w.now, rows: new Map([[1, { ppid: 0, command: 'launchd', birth: 0 }], ...(w.server ? [[w.pid, { ppid: 1, command: 'npm run dev', birth: BIRTH }] as const] : [])]) }
      return last.rows
    },
    lastProcs: () => last,
  } as unknown as ShellsDeps
  const panes = new Map(o.paneHere === false ? [] : [['p1', { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }]]) as unknown as Map<string, { diedAt?: number | null }>
  const heard: Array<(e: unknown) => void> = []
  const told: Array<[string, string]> = []
  const f = startShells({ panes, push: vi.fn(), settled: () => true, teardowns: () => [], onQuestRecord: (r: { state: string }, why: string) => void told.push([r.state, why]), on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') heard.push(fn); return () => {} } } as unknown as MainHost, deps)
  if (o.saved !== undefined) f.restore!(o.saved)
  const row = () => Object.values(f.snapshot!() as ShellsView).flat().map((v) => ({ state: v.state, stand: questStanding(asMerc(v), w.now), why: v.reason?.kind ?? null }))[0] ?? null
  return {
    w, f, row, told, list: () => deps.procs!(0),
    scan: async (n = 1) => { for (let i = 0; i < n; i++) { w.now += 3_000; if (w.prints && w.server) w.output = w.now - 500; await f.scanNow() } },
    close: (by: 'owner' | 'itself', more: object = {}) => { const died = panes.get('p1')?.diedAt; for (const fn of heard) fn({ paneId: 'p1', label: 'P1 W', by, sessions: [{ transcript: FILE, owner: 'proved' }], ...(died ? { died } : {}), ...more }); panes.delete('p1') },
    /** Its agent dies, its pane stays; or its agent is launched again. */
    dies: () => { panes.get('p1')!.diedAt = w.now }, opened: () => { panes.get('p1')!.diedAt = null },
    record: () => savedQuestRecords({ shells: f.persist!() })[0] ?? null,
  }
}
/** At work long enough for a look to have found its process. */
const running = async () => { const x = world(); await x.scan(40); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }); return x }

describe('the owner closes the pane', () => {
  it('its server goes with it: STOPPED within seconds, shown for a moment, and never asking', async () => {
    const x = await running()
    x.close('owner'); x.w.server = false
    await x.scan(2)
    expect(x.row()).toEqual({ state: 'stopped', stand: 'just-ended', why: 'closed' })
    for (let i = 0; i < 100; i++) { await x.scan(); expect(x.row()?.stand ?? 'gone').not.toBe('needs-you') }
    expect(x.row()).toBeNull()
    expect(x.told.at(-1)![0]).toBe('stopped')
  })
  it('lsof does not answer: nothing is guessed; STOPPED once it does, however late, and never asking', async () => {
    const x = await running()
    x.w.lsof = 'fails'
    x.close('owner'); x.w.server = false
    for (let i = 0; i < 40; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running' }) }
    x.w.lsof = 'ok'
    for (let i = 0; i < 10; i++) { await x.scan(); expect(x.row()?.stand ?? 'gone').not.toBe('needs-you') }
    expect(x.told.at(-1)![0]).toBe('stopped')
  })
  it.each([['owner', 0], ['owner', 1], ['itself', 0]] as const)('it lives on as another process (closed by: %s; %i looks later): RUNNING, and lost later, it asks', async (by, n) => {
    const x = await running()
    x.close(by)
    await x.scan(n)
    x.w.pid = 901
    for (let i = 0; i < 200; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }) }
    x.w.server = false
    await x.scan(120)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it('one that takes some seconds to go is waited for', async () => {
    const x = await running()
    x.close('owner')
    await x.scan(3)
    expect(x.row()).toMatchObject({ state: 'running' })
    x.w.server = false
    await x.scan(2)
    expect(x.row()).toMatchObject({ state: 'stopped', why: 'closed' })
  })
  it('one that lives on stays RUNNING, whatever it prints; and lost later, it asks', async () => {
    const x = await running()
    x.close('owner')
    for (let i = 0; i < 200; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }) }
    x.w.server = false
    await x.scan(120)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it('neither ps nor lsof answers: nothing is ended', async () => {
    const x = await running()
    x.w.lsof = 'fails'; x.w.ps = 'fails'
    x.close('owner'); x.w.server = false
    for (let i = 0; i < 100; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running' }) }
    x.w.ps = 'ok'; x.w.lsof = 'ok'
    for (let i = 0; i < 10; i++) { await x.scan(); expect(x.row()?.stand ?? 'gone').not.toBe('needs-you') }
    expect(x.told.at(-1)![0]).toBe('stopped')
  })
  it('it had died before the close, and a list said so: it asks', async () => {
    const x = await running()
    x.w.server = false
    // As the jobs feature takes one every few seconds.
    x.w.now += 1_000
    await x.list()
    x.close('owner')
    await x.scan(120)
    expect(x.row()).toMatchObject({ stand: 'needs-you' })
  })
  it('its process never found (closed right after it began): one good look at who writes is enough', async () => {
    const x = world({ from: T0 + 2_000 })
    x.w.output = T0 + 1_500
    await x.scan(1)
    x.close('owner'); x.w.server = false
    await x.scan(4)
    expect(x.row()).toMatchObject({ state: 'stopped', why: 'closed' })
  })
  it('harNES quit in the seconds after: at the next start it is STOPPED, and does not ask', async () => {
    const x = await running()
    x.close('owner'); x.w.server = false
    const saved = JSON.parse(JSON.stringify(x.f.persist!()))
    const y = world({ from: x.w.now + 60_000, saved, paneHere: false })
    y.w.server = false
    for (let i = 0; i < 100; i++) { await y.scan(); expect(y.row()?.stand ?? 'gone').not.toBe('needs-you') }
    expect(y.told.at(-1)![0]).toBe('stopped')
  })
})

describe('the eject says which processes it signalled', () => {
  it('its server among them: it leaves the close’s list, and is STOPPED by the close', async () => {
    const x = await running()
    const over: string[] = []
    x.close('owner', { stopped: [900], over: (k: string, id: string) => void over.push(`${k}|${id}`) }); x.w.server = false
    expect(over).toEqual(['shells|bfern0001'])
    await x.scan(2)
    expect(x.row()).toMatchObject({ why: 'closed' })
  })
  it('its server not reached, and gone seconds later: never said to be stopped by the close; it asks', async () => {
    const x = await running()
    const over: string[] = []
    x.close('owner', { stopped: [1234], over: (_k: string, id: string) => void over.push(id) }); x.w.server = false
    expect(over).toEqual([])
    await x.scan(30)
    expect(x.row()).toMatchObject({ stand: 'needs-you' })
    expect(x.row()!.why).not.toBe('closed')
  })
})

describe('its agent died by itself', () => {
  it('its server gone with it: found within seconds by two lists that agree, and it asks', async () => {
    const x = await running()
    x.close('itself'); x.w.server = false
    await x.scan(1)
    expect(x.row()).toMatchObject({ state: 'running' })
    await x.scan(5)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it('its server lives on: RUNNING', async () => {
    const x = await running()
    x.close('itself')
    for (let i = 0; i < 100; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }) }
  })
})

describe('its agent died, and its pane stays to be opened again', () => {
  it('its server gone with it: found within seconds by two lists that agree, in its own pane, and it asks', async () => {
    const x = await running()
    x.dies(); x.w.server = false
    await x.scan(1)
    expect(x.row()).toMatchObject({ state: 'running' })
    await x.scan(5)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
    expect(x.record()).toMatchObject({ paneId: 'p1', detachedAt: null })
    // Opened again, it says the same.
    x.opened()
    await x.scan(40)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it('its server lives on: RUNNING, there and once the pane is opened again', async () => {
    const x = await running()
    x.dies()
    for (let i = 0; i < 60; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }) }
    x.opened()
    for (let i = 0; i < 60; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }) }
  })
  it('neither ps nor lsof answers: nothing is ended', async () => {
    const x = await running()
    x.w.lsof = 'fails'; x.w.ps = 'fails'
    x.dies(); x.w.server = false
    for (let i = 0; i < 100; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running' }) }
  })
  it.each([[1], [40]])('the owner closes the pane %i looks later instead: the close is not what stopped it, and it asks', async (n) => {
    const x = await running()
    x.dies(); x.w.server = false
    await x.scan(n)
    x.close('owner')
    await x.scan(10)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it('a server that outlived its agent, and the owner closes the pane on it: STOPPED, and it does not ask', async () => {
    const x = await running()
    x.dies()
    await x.scan(40)
    x.close('owner'); x.w.server = false
    await x.scan(2)
    expect(x.row()).toEqual({ state: 'stopped', stand: 'just-ended', why: 'closed' })
  })
})

/**
 * IN THE APP: a server that prints as it runs is alive by its output, so no look was ever
 * needed at who writes to it, and its process is not known however long it ran.
 */
describe('a server that prints all the while, its process never looked up', () => {
  const printing = async () => { const x = world(); x.w.prints = true; await x.scan(60); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }); expect(x.record()!.process ?? null).toBeNull(); return x }
  it('its agent killed, its pane kept: found gone within seconds, and it asks', async () => {
    const x = await printing()
    x.dies(); x.w.server = false
    await x.scan(7)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it.each([[2], [4], [20]])('and the pane opened again %i seconds or so later: the same, never at work for a dead server', async (s) => {
    const x = await printing()
    x.dies(); x.w.server = false
    await x.scan(Math.ceil(s / 3))
    x.opened()
    await x.scan(7)
    expect(x.row()).toMatchObject({ state: 'lost-contact', stand: 'needs-you' })
  })
  it('it outlives its agent: RUNNING, printing or not, the pane opened again or not', async () => {
    for (const [prints, opens] of [[true, false], [false, false], [true, true], [false, true]] as const) {
      const x = await printing()
      x.dies(); x.w.prints = prints
      await x.scan(3)
      if (opens) x.opened()
      for (let i = 0; i < 80; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }) }
    }
  })
  it('lsof does not answer: nothing is ended', async () => {
    const x = await printing()
    x.w.lsof = 'fails'
    x.dies(); x.w.server = false
    for (let i = 0; i < 60; i++) { await x.scan(); expect(x.row()).toMatchObject({ state: 'running' }) }
  })
  it('its pane ejected: STOPPED within seconds, as in the app', async () => {
    const x = await printing()
    x.close('owner'); x.w.server = false
    await x.scan(3)
    expect(x.row()).toMatchObject({ state: 'stopped', why: 'closed' })
  })
})

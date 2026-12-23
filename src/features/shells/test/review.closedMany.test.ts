/** What is not among the known processes. The world of shells.closedGone.test.ts, with more than one process. */
/** (was) A pane closed on a command at work: what became of it is asked of the process list at the next look, not after minutes of silence. */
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
  const w = { now: o.from ?? T0 + 30_000, server: true, pids: [900] as number[], mark: '', ps: 'ok' as 'ok' | 'fails', lsof: 'ok' as 'ok' | 'fails', holds: true, output: T0 + 1_000 }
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
    mtime: async (f: string) => (f === FILE ? T0 : w.output), tail: async (f: string) => (f === OUT ? w.mark : ''), head: async () => '', tasksDir: () => '/tasks', files: async () => [], children: async () => [],
    writers: async () => {
      if (w.lsof === 'fails') return null
      return w.server && w.holds ? Object.assign(new Set([OUT]), { pids: new Map([[OUT, [...w.pids]]]) }) : new Set<string>()
    },
    procs: async (maxAge = 10_000) => {
      if (w.ps === 'fails') return null
      if (!last || w.now - last.wall > maxAge || maxAge <= 0) last = { seq: ++seq, wall: w.now, rows: new Map([[1, { ppid: 0, command: 'launchd', birth: 0 }], ...(w.server ? w.pids.map((p) => [p, { ppid: 1, command: 'npm run dev', birth: BIRTH }] as const) : [])]) }
      return last.rows
    },
    lastProcs: () => last,
  } as unknown as ShellsDeps
  const panes = new Map(o.paneHere === false ? [] : [['p1', { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }]])
  const heard: Array<(e: unknown) => void> = []
  const told: Array<[string, string]> = []
  const f = startShells({ panes, push: vi.fn(), settled: () => true, teardowns: () => [], onQuestRecord: (r: { state: string }, why: string) => void told.push([r.state, why]), on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') heard.push(fn); return () => {} } } as unknown as MainHost, deps)
  if (o.saved !== undefined) f.restore!(o.saved)
  const row = () => Object.values(f.snapshot!() as ShellsView).flat().map((v) => ({ state: v.state, stand: questStanding(asMerc(v), w.now), why: v.reason?.kind ?? null }))[0] ?? null
  return {
    w, f, row, told, list: () => deps.procs!(0),
    scan: async (n = 1) => { for (let i = 0; i < n; i++) { w.now += 3_000; await f.scanNow() } },
    close: (by: 'owner' | 'itself') => { for (const fn of heard) fn({ paneId: 'p1', label: 'P1 W', by, sessions: [{ transcript: FILE, owner: 'proved' }] }); panes.delete('p1') },
    record: () => savedQuestRecords({ shells: f.persist!() })[0] ?? null,
  }
}
/** At work long enough for a look to have found its process. */
const running = async (pids = [900]) => { const x = world(); x.w.pids = pids; await x.scan(40); expect(x.row()).toMatchObject({ state: 'running', stand: 'at-work' }); return x }


/** Prints nothing here: what each case comes to is in its expectations. */
const say = (_case: string, _x: unknown): void => {}
describe('the owner closes the pane, and one process lives on outside its tree', () => {
  it('one of twelve that held the output', async () => {
    const x = await running(Array.from({ length: 12 }, (_, i) => 900 + i))
    x.close('owner'); x.w.pids = [911]
    await x.scan(10); say('one of twelve lives on', x)
    expect(x.row()?.state).toBe('running')
  })
  it('one of eight that held the output', async () => {
    const x = await running(Array.from({ length: 8 }, (_, i) => 900 + i))
    x.close('owner'); x.w.pids = [907]
    await x.scan(10); say('one of eight lives on', x)
    expect(x.row()?.state).toBe('running')
  })
  it('one begun since the last look', async () => {
    const x = await running([900])
    x.w.pids = [900, 950]; await x.scan(1)
    x.close('owner'); x.w.pids = [950]
    await x.scan(10); say('one begun since the last look lives on', x)
    expect(x.row()?.state).toBe('running')
  })
})
describe('its agent died by itself, and one begun since the last look lives on', () => {
  it('it is found again', async () => {
    const x = await running([900])
    x.w.pids = [900, 950]; await x.scan(1)
    x.close('itself'); x.w.pids = [950]
    await x.scan(10); say('by itself, soon after', x)
    await x.scan(150); say('by itself, minutes later', x)
    expect(x.row()?.state).toBe('running')
  })
})
describe('it failed by itself just before the close, and its end mark is not read yet', () => {
  it.each([[1], [0]])('exit code %i: that is what is said, not that the close stopped it', async (code) => {
    const x = await running([900])
    x.w.now += 500; x.w.server = false; x.w.mark = `x\n[exited with code ${code}]\n`; x.w.output = x.w.now
    x.close('owner'); await x.scan(1); say(`exit ${code}, first scan`, x); await x.scan(30); say(`exit ${code}, later`, x)
    expect(x.row()?.why).not.toBe('closed'); if (code) expect(x.row()?.stand).toBe('needs-you')
  })
})

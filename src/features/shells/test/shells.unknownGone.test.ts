/**
 * DEAD BEFORE THE QUIT, OR BEFORE ITS PANE WAS CLOSED, AND ITS PROCESS NEVER KNOWN (random tester, seed 600006, 2026-12-22): a
 * command that prints is alive by its output, so nobody looked who writes; it died without an ending, and the quit was said to
 * have stopped it. Nobody was told.
 */
import { describe, expect, it, vi } from 'vitest'
import { sessionAtQuit, type Teardown } from '@core/quests'
import { questStanding } from '@core/questView'
import type { MainHost } from '../../../main/host'
import { startShells, type ShellsDeps } from '../main'
import { asMerc, type ShellsView } from '../core'

const T0 = Date.parse('2026-12-22T09:00:00Z')
const ID = 'bfern0001', S = '11111111-2222-4333-8444-555555555555', FILE = `/t/-w/${S}.jsonl`, OUT = `/tasks/${ID}.output`
const iso = (t: number) => new Date(t).toISOString()
const LINES = [
  { type: 'assistant', sessionId: S, timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm run dev', description: 'Dev server', run_in_background: true } }] } },
  { type: 'user', sessionId: S, timestamp: iso(T0 + 500), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `Command running in background with ID: ${ID}. Output is being written to: ${OUT}` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: ID } },
].map((x) => JSON.stringify(x)).join('\n') + '\n'
const AGENT = { pid: 500, birth: T0 - 60_000 }, PID = 900
/** As Claude Code runs it: the lists know the command by this line. Any other line is not recognised. */
const OWN = `/bin/zsh -c source /x/snapshot.sh 2>/dev/null || true && eval 'npm run dev' < /dev/null && pwd -P >| /tmp/claude-1a-cwd`

interface Truth { now: number; alive: boolean; every: number | null; output: number; known: boolean; lsof: 'ok' | 'fails'; listed: boolean; looks: number }
function run(w: Truth, o: { saved?: unknown; teardowns?: Teardown[]; pane?: boolean } = {}) {
  let last: { seq: number; wall: number; rows: Map<number, { ppid: number; command: string; birth: number | null }> } | null = null
  let seq = 0
  const list = () => (last = { seq: ++seq, wall: w.now, rows: new Map([[AGENT.pid, { ppid: 1, command: 'claude', birth: AGENT.birth }], ...(w.alive ? [[PID, { ppid: AGENT.pid, command: w.known ? OWN : 'node /x/server.js', birth: T0 }] as const] : [])]) })
  const deps = {
    now: () => w.now, mono: () => w.now, epoch: () => 0, appStartedAt: w.now - 1_000,
    size: async (f: string) => (f === FILE ? Buffer.byteLength(LINES) : f === OUT ? 12 : null),
    linesFrom: async (f: string, from: number, visit: (l: string) => void) => {
      const buf = Buffer.from(f === FILE ? LINES : '')
      let at = from
      for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async (f: string) => (f === FILE ? T0 : w.output), tail: async () => '', head: async () => '', tasksDir: () => '/tasks', files: async () => [], children: async () => [],
    writers: async () => (w.looks++, w.lsof === 'fails' ? null : w.alive ? Object.assign(new Set([OUT]), { pids: new Map([[OUT, [PID]]]) }) : new Set<string>()),
    procs: async (maxAge = 10_000) => (!last || w.now - last.wall > maxAge || maxAge <= 0 ? list() : last).rows,
    lastProcs: () => last,
  } as unknown as ShellsDeps
  const panes = new Map(o.pane === false ? [] : [['p1', { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: AGENT.birth, watcher: { sessionId: S, transcriptPath: FILE }, retired: [], ports: [] }]])
  const heard: Array<(e: unknown) => void> = []
  const f = startShells({ panes, push: vi.fn(), settled: () => true, teardowns: () => o.teardowns ?? [], on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') heard.push(fn); return () => {} } } as unknown as MainHost, deps)
  if (o.saved !== undefined) f.restore!(o.saved)
  const rows = () => Object.values(f.snapshot!() as ShellsView).flat().map((v) => ({ state: v.state, stand: questStanding(asMerc(v), w.now), why: v.reason?.kind ?? null }))
  return {
    f, rows,
    /** Time passes: it prints as often as it does, the jobs feature takes its lists, harNES looks. */
    pass: async (ms: number) => {
      for (const end = w.now + ms; w.now < end;) {
        w.now = Math.min(end, w.now + 3_000)
        if (w.alive && w.every !== null) w.output = Math.max(w.output, T0 + Math.floor((w.now - T0) / w.every) * w.every)
        if (w.listed) list()
        await f.scanNow()
      }
    },
    close: () => { for (const fn of heard) fn({ paneId: 'p1', label: 'P1 W', by: 'owner', sessions: [{ transcript: FILE, owner: 'proved' }] }); panes.delete('p1') },
  }
}
type Case = { every?: number | null; known?: boolean; lsof?: 'ok' | 'fails'; ran?: number; diedFor?: number | null; pauses?: number; /** Then the Mac sleeps this long, and is awake for 9 s. */ sleeps?: number }
/** It runs, and (if it does) dies `diedFor` ms before the owner acts. */
async function until(c: Case) {
  const w: Truth = { now: T0 + 1_000, alive: true, every: c.every === undefined ? 2_000 : c.every, output: T0 + 1_000, known: c.known ?? false, lsof: c.lsof ?? 'ok', listed: true, looks: 0 }
  const a = run(w)
  await a.pass(c.ran ?? 200_000)
  if (c.pauses) { w.every = null; await a.pass(c.pauses) }
  if (c.diedFor) { w.alive = false; await a.pass(c.diedFor) }
  if (c.sleeps) { w.now += c.sleeps; await a.pass(9_000) }
  return { w, a }
}
const outcome = async (x: ReturnType<typeof run>) => {
  let asked = 0, was = false
  let end: ReturnType<typeof x.rows>[number] | null = null
  for (let i = 0; i < 200; i++) {
    await x.pass(3_000)
    const r = x.rows()
    expect(r.length).toBeLessThan(2)
    const asks = r[0]?.stand === 'needs-you'
    if (asks && !was) asked++
    was = asks
    end = r[0] ?? end
  }
  return { state: end?.state, why: end?.why ?? null, asked }
}
const TOLD = { state: 'lost-contact', why: 'lost', asked: 1 }
const QUIT = { state: 'stopped', why: 'restart', asked: 0 }
const CLOSED = { state: 'stopped', why: 'closed', asked: 0 }

async function quits(c: Case) {
  const { w, a } = await until(c)
  const at = w.now
  const covered = [{ key: sessionAtQuit(S), attempt: S, proc: AGENT }, ...a.f.atTeardown!()]
  const sent = [{ ...AGENT, at: at + 100 }, ...(w.alive ? [{ pid: PID, birth: T0, at: at + 100 }] : [])]
  const saved = JSON.parse(JSON.stringify(a.f.persist!()))
  w.alive = false; w.now = at + 60_000; w.lsof = 'ok'
  return outcome(run(w, { saved, teardowns: [{ at, appStartedAt: T0, covered, processes: sent, gone: sent.map(({ pid, birth }) => ({ pid, birth })) }] }))
}
async function closes(c: Case) {
  const { w, a } = await until(c)
  a.close()
  w.alive = false; w.lsof = 'ok'
  return outcome(a)
}

describe.each([['harNES quits', quits, QUIT], ['its pane is closed', closes, CLOSED]] as const)('%s', (_n, act, stopped) => {
  describe('and the command had died by itself: told once, its outcome unknown', () => {
    it.each([12, 20, 25, 30, 60, 120, 180, 220])('%i s before, printing until then', async (s) => expect(await act({ diedFor: s * 1_000 })).toEqual(TOLD))
    it.each([12, 30, 130, 220])('%i s before, after one word at its start', async (s) => expect(await act({ every: null, ran: 6_000, diedFor: s * 1_000 })).toEqual(TOLD))
    it.each([60, 120, 180])('%i s before, its process recognised', async (s) => expect(await act({ known: true, diedFor: s * 1_000 })).toEqual(TOLD))
  })
  describe('and it was at work: that is what stopped it, and it does not ask', () => {
    it.each([
      ['printing, unrecognised', {}],
      ['printing, recognised', { known: true }],
      ['printing twice a minute, unrecognised', { every: 30_000, ran: 400_000 }],
      ['printing every 50 seconds, unrecognised', { every: 50_000, ran: 440_000 }],
      ['printing, no look ever worked', { lsof: 'fails' }],
      ['silent, unrecognised, a moment old', { every: null, ran: 6_000 }],
      ['silent, unrecognised, 45 s old', { every: null, ran: 45_000 }],
      ['silent, unrecognised, long at work', { every: null, ran: 600_000 }],
      ['silent, recognised', { every: null, known: true, ran: 600_000 }],
      ['printing, then silent for 20 s', { pauses: 20_000 }],
      ['printing, then silent for 80 s: a look has found its process', { pauses: 80_000 }],
      ['printing, then silent for 200 s', { pauses: 200_000 }],
    ] as Array<[string, Case]>)('%s', async (_c, c) => expect(await act(c)).toEqual(stopped))
  })
  // A server that has started: it printed for a while and is quiet. Its silence is no proof that it is gone.
  it.each([33, 39, 45, 54, 90, 300].flatMap((s) => (['ok', 'fails'] as const).map((lsof) => [s, lsof] as const)))('it printed for 15 s and is at work, quiet for %i s, unrecognised, looks at who writes: %s', async (s, lsof) =>
    expect(await act({ ran: 16_000, pauses: s * 1_000, lsof })).toEqual(stopped))
  // WHAT NO EVIDENCE TELLS APART goes to the quit or the close: without a look that worked, dead and quiet are the same.
  it.each([60, 120, 180, 220])('it died %i s before, and no look at who writes ever worked: not told apart from a quiet one', async (s) => expect(await act({ diedFor: s * 1_000, lsof: 'fails' })).toEqual(stopped))
  it('it died 3 s before, and no look came in between', async () => expect(await act({ diedFor: 3_000 })).toEqual(stopped))
})

describe('a slow scan is not its silence', () => {
  it('quit two minutes after the last look at its output: at work when last seen', async () => {
    const { w, a } = await until({})
    w.now += 120_000
    expect(a.f.atTeardown!()).toEqual([{ key: `shell||${ID}`, attempt: ID }])
  })
})

// Not proven at work for ALIVE_MS, it was left out of what the quit names, and went with its session.
describe('the Mac slept, and harNES quits seconds after it wakes', () => {
  it.each([[5, true], [5, false], [600, true], [600, false]])('dead before it slept %i minutes (recognised: %s): told once', async (min, known) =>
    expect(await quits({ known, diedFor: 6_000, sleeps: min * 60_000 })).toEqual(TOLD))
  it.each([[true, 2_000], [false, 2_000], [true, null], [false, null]] as const)('still at work (recognised: %s, prints every %s ms): the quit stopped it', async (known, every) =>
    expect(await quits({ known, every, sleeps: 600 * 60_000 })).toEqual(QUIT))
})

describe('what the early look costs', () => {
  const looks = async (c: Case, ms: number) => { const { w, a } = await until({ ran: 3_000, ...c }); const n = w.looks; await a.pass(ms); return w.looks - n }
  it.each([
    ['recognised, printing with pauses: none', { known: true, every: 12_000 }, 0],
    ['unrecognised, never a pause: none', { every: 2_000 }, 0],
    ['unrecognised, a pause every 12 s: one, for good', { every: 12_000 }, 1],
  ] as Array<[string, Case, number]>)('%s', async (_n, c, n) => expect(await looks(c, 600_000)).toBe(n))
  it('unrecognised, a pause every 12 s, and lsof always fails: one a minute at most', async () => expect(await looks({ every: 12_000, lsof: 'fails' }, 600_000)).toBeLessThanOrEqual(10))
})

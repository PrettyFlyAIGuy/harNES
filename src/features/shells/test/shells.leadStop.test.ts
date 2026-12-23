/** What a stopped helper had running goes with it (T5), and an end no record times is as old as the log says. */
import { describe, expect, it } from 'vitest'
import { questStanding } from '@core/questView'
import { asMerc, cleanShell, judge, noteEndSeen, settleLeadStop, viewOf, type ShellRecord, type ShellsView } from '../core'
import { startShells, type ShellsDeps } from '../main'
import type { MainHost } from '../../../main/host'

const NOW = Date.UTC(2026, 11, 21, 18)
const MIN = 60_000
const DAY = 86_400_000
const STOP = NOW - 60 * MIN
const ctx = { now: NOW, paneStartedAt: null }
const shell = (o: Partial<ShellRecord>): ShellRecord => ({ ...cleanShell({ id: 'bfern0001', toolUseId: 't1', description: 'Count ferns', command: './count.sh', startedAt: STOP - 30 * MIN, helper: 'a1' })!, ...o })
const notice = (status: string, at: number, exitCode: number | null = null) => ({ status, at, exitCode, orphan: false })
const stand = (s: ShellRecord) => { const v = viewOf(s, 'p1', ctx)!; return { state: v.state, receipt: v.receipt!.state, stand: questStanding(asMerc(v), NOW) } }
const stopped = { state: 'stopped', receipt: 'delivered', stand: 'filed' }

describe('its helper was stopped by the lead', () => {
  it.each([
    ['killed in the same second', { notice: notice('killed', STOP + 400) }],
    ['ended by the signal, exit 143', { notice: notice('failed', STOP + 900, 143) }],
    ['at work until then, and gone with no word', { aliveAt: STOP - 40_000, noWriterAt: STOP + 90_000, watched: true }],
  ] as Array<[string, Partial<ShellRecord>]>)('%s: it went with it, and nobody is asked', (_n, o) => {
    const s = shell(o)
    expect(settleLeadStop(s, judge(s, ctx), STOP)).toBe(true)
    expect(stand(s)).toEqual(stopped)
    // Saved with it.
    expect(stand(cleanShell(JSON.parse(JSON.stringify(s)))!)).toEqual(stopped)
  })
  it.each([
    ['failed by itself before', { notice: notice('failed', STOP - 5 * MIN, 1) }],
    ['killed long before', { notice: notice('killed', STOP - 5 * MIN) }],
    ['failed long after', { notice: notice('failed', STOP + 5 * MIN, 143) }],
    ['last seen at work long before', { aliveAt: STOP - 20 * MIN, noWriterAt: STOP - 10 * MIN, watched: true }],
    ['launched after', { startedAt: STOP + MIN, notice: notice('killed', STOP + MIN + 1) }],
  ] as Array<[string, Partial<ShellRecord>]>)('%s: its own ending stands', (_n, o) => {
    const s = shell(o)
    const before = stand(s)
    expect(settleLeadStop(s, judge(s, ctx), STOP)).toBe(false)
    expect(stand(s)).toEqual(before)
  })
  it('one that failed on its own at that moment is still a failure', () => {
    const s = shell({ notice: notice('failed', STOP + 200, 2) })
    settleLeadStop(s, judge(s, ctx), STOP)
    expect(stand(s).state).toBe('failed')
  })
  it('no stop on record: nothing is passed on', () => {
    const s = shell({ notice: notice('killed', STOP) })
    expect(settleLeadStop(s, judge(s, ctx), null)).toBe(false)
  })
})

describe('an end no record times', () => {
  const old = { startedAt: NOW - 20 * DAY, noWriterAt: NOW }
  const seen = (o: Partial<ShellRecord>, wroteAt: number | null = null) => { const s = shell({ ...old, ...o }); noteEndSeen(s, judge(s, ctx), NOW, wroteAt); return { at: s.endSeenAt, stand: stand(s).stand } }
  it('first found in a log, twenty days old: as old as its launch, or as its output\'s last write; never as new as the look', () => {
    expect(seen({})).toEqual({ at: NOW - 20 * DAY, stand: 'filed' })
    expect(seen({}, NOW - 19 * DAY)).toEqual({ at: NOW - 19 * DAY, stand: 'filed' })
    // Its last word an hour ago: that is news.
    expect(seen({}, NOW - 60 * MIN)).toEqual({ at: NOW - 60 * MIN, stand: 'needs-you' })
  })
  it('told lost by the next session\'s start: that start is not its end', () => {
    expect(seen({ notice: { ...notice('stopped', NOW - MIN), orphan: true } }).stand).toBe('filed')
  })
  it('one harNES itself saw at work, found gone now: news, from now', () => {
    expect(seen({ aliveAt: NOW - 3 * DAY, watched: true })).toEqual({ at: NOW, stand: 'needs-you' })
  })
})

describe('an old session read for the first time', () => {
  const FILE = '/t/-w/sess-old.jsonl'
  const T0 = NOW - 20 * DAY
  const L = (o: object) => JSON.stringify(o)
  // Launched twenty days ago; nothing says how it ended. The session itself was written to until an hour ago.
  const lines = [
    L({ type: 'assistant', timestamp: new Date(T0).toISOString(), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: './count.sh', description: 'Count ferns', run_in_background: true } }] } }),
    L({ type: 'user', timestamp: new Date(T0 + 500).toISOString(), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: { backgroundTaskId: 'bfern0001', backgroundOutputPath: '/tasks/bfern0001.output' } }),
    L({ type: 'user', timestamp: new Date(NOW - 60 * MIN).toISOString(), message: { role: 'user', content: 'and then' } }),
  ].join('\n') + '\n'
  const pane = (file: string | null) => ({ id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: NOW - MIN, watcher: file ? { sessionId: file.replace(/^.*\/|\.jsonl$/g, ''), transcriptPath: file } : null, retired: [], ports: [] })
  it.each([
    ['RESTORE: its pane is there from the start', (p: Map<string, unknown>): void => { p.set('p1', pane(FILE)) }, (): void => {}],
    ['a chat reopened from the shelf: its pane opens later', (): void => {}, (p: Map<string, unknown>): void => { p.set('p1', pane(FILE)) }],
    ['a pane that moves to it', (p: Map<string, unknown>): void => { p.set('p1', pane('/t/-w/sess-new.jsonl')) }, (p: Map<string, unknown>): void => { p.set('p1', pane(FILE)) }],
  ] as const)('%s: the old command is filed, not news', async (_n, first, then) => {
    let now = NOW
    const panes = new Map<string, unknown>()
    const deps = {
      now: () => now, mono: () => now, epoch: () => 0, appStartedAt: NOW - 2 * MIN,
      size: async (f: string) => (f === FILE ? Buffer.byteLength(lines) : null),
      linesFrom: async (f: string, at0: number, visit: (l: string) => void) => { if (f !== FILE) return at0; for (const l of Buffer.from(lines).subarray(at0).toString().split('\n')) if (l) visit(l); return Buffer.byteLength(lines) },
      mtime: async (f: string) => (f === FILE ? NOW - 60 * MIN : null), tail: async () => '', head: async () => '', tasksDir: () => '/tasks',
      files: async () => [], children: async () => [], writers: async () => new Set<string>(), procs: async () => new Map(), gone: async (f: string) => f !== FILE,
    } as unknown as ShellsDeps
    const f = startShells({ panes, push: () => {}, settled: () => true, teardowns: () => [], on: () => () => {} } as unknown as MainHost, deps)
    const scan = async (n: number) => { for (let i = 0; i < n; i++) { await f.scanNow(); now += 61_000 } }
    first(panes)
    await scan(2)
    then(panes)
    const stands = new Set<string>()
    for (let i = 0; i < 8; i++) { await scan(1); for (const v of Object.values(f.snapshot!() as ShellsView).flat()) if (v.state !== 'running') stands.add(questStanding(asMerc(v), now)) }
    expect([...stands]).toEqual(['filed'])
  })
})

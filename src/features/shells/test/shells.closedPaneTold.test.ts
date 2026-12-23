/** TWO COMMANDS OF ONE PANE FAIL AND ITS PANE GOES: what is done to one row is told, though the other keeps their session followed. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ORPHAN_DETACHED, isCleared, isSeen, type QuestRecord } from '@core/quests'
import { createEventBus } from '../../../main/events'
import type { MainHost } from '../../../main/host'
import { goneBefore } from '../../../main/liveness'
import { realDeps, startShells } from '../main'

let dir: string
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'closed-told-'))) })
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }) })
const T = Date.now() - 20 * 60_000
const L = (o: object) => `${JSON.stringify(o)}\n`
const at = (ms: number) => new Date(T + ms).toISOString()
const failed = (id: string, ms: number) =>
  L({ type: 'assistant', timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${id}`, name: 'Bash', input: { command: `./${id}.sh`, description: `Run ${id}`, run_in_background: true } }] } }) +
  L({ type: 'user', timestamp: at(ms + 500), toolUseResult: { backgroundTaskId: id, backgroundOutputPath: path.join(dir, `${id}.output`) }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: `Command running in background with ID: ${id}.` }] } }) +
  L({ type: 'queue-operation', operation: 'enqueue', timestamp: at(ms + 9_000), content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>t-${id}</tool-use-id>\n<status>failed</status>\n<summary>Background command "Run ${id}" failed with exit code 1</summary>\n</task-notification>` })

async function closedPane(dismissed?: string) {
  let now = T + 30_000
  const file = path.join(dir, 'sess.jsonl')
  fs.writeFileSync(file, failed('bfern0001', 0) + failed('bfern0002', 1_000))
  const told: Array<[string, string, boolean, boolean]> = []
  const events = createEventBus()
  const panes = new Map([['p1', { id: 'p1', slot: 1, kind: 'agent', cwd: '/w', label: null, startedAt: T - 60_000, watcher: { sessionId: 'sess', transcriptPath: file } }]])
  const deps = { ...realDeps(() => {}, path.join(dir, 'cache')), now: () => now, tasksDir: () => null, procs: async () => new Map(), writers: async () => new Set<string>(), appStartedAt: T - 60_000 }
  const host = { panes, push: () => {}, settled: () => true, ...events, work: () => ({ out: 0, commands: 0, busy: 0, byKind: {} }), onQuestRecord: (r: QuestRecord, why: string) => told.push([r.nativeId, why, isCleared(r), isSeen(r)]) }
  const f = startShells(host as unknown as MainHost, deps as never) as ReturnType<typeof startShells> & { scanNow(): Promise<void> }
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  f.ipc!({ handle: (k: string, h: (...a: unknown[]) => unknown) => handlers.set(k, h), on: () => {} } as never)
  const call = (name: RegExp, ...a: unknown[]) => [...handlers].find(([k]) => name.test(k))![1](null, ...a)
  const scan = async (n = 1) => { for (let i = 0; i < n; i++) { now += 4_000; await f.scanNow() } }
  await scan(3)
  if (dismissed) call(/shellsClear/, ['p1'], [{ pane: 'p1', id: dismissed, attempt: dismissed }])
  panes.delete('p1')
  events.emit('pane-ejected', { paneId: 'p1', label: 'P1 W', by: 'itself', sessions: [{ transcript: file, profile: null, owner: 'proved' }] } as never)
  await scan(3)
  const rows = () => ((f.snapshot!() as Record<string, Array<{ id: string }>>)[ORPHAN_DETACHED] ?? []).map((s) => s.id).sort()
  if (!dismissed) expect(rows()).toEqual(['bfern0001', 'bfern0002'])
  told.length = 0
  return { file, told, call, scan, rows }
}

describe('one row of two', () => {
  it('dismissed: told as cleared, once; the other stays', async () => {
    const b = await closedPane()
    b.call(/shellsClear/, [ORPHAN_DETACHED], [{ pane: ORPHAN_DETACHED, id: 'bfern0001', attempt: 'bfern0001' }])
    expect(b.rows()).toEqual(['bfern0002'])
    expect(b.told.filter(([id]) => id === 'bfern0001')).toEqual([['bfern0001', 'cleared', true, false]])
    await b.scan(4)
    expect(b.told.filter(([id]) => id === 'bfern0001')).toHaveLength(1)
    // The other after it: told as well.
    b.call(/shellsClear/, [ORPHAN_DETACHED], [{ pane: ORPHAN_DETACHED, id: 'bfern0002', attempt: 'bfern0002' }])
    expect(b.told.filter(([id]) => id === 'bfern0002').at(-1)).toEqual(['bfern0002', 'cleared', true, false])
  })
  it('its agent told after the close: that is told, once', async () => {
    const b = await closedPane()
    fs.appendFileSync(b.file, L({ type: 'user', timestamp: at(40_000), origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t-bfern0001</tool-use-id>\n<status>failed</status>\n<summary>Background command "Run bfern0001" failed with exit code 1</summary>\n</task-notification>' } }))
    await b.scan(5)
    expect(b.rows()).toEqual(['bfern0002'])
    expect(b.told.filter(([id, why]) => id === 'bfern0001' && why === 'released')).toHaveLength(1)
  })
})

it('dismissed under its pane, which then goes: its log is still there, and it stays away', async () => {
  const b = await closedPane('bfern0001')
  expect(b.rows()).toEqual(['bfern0002'])
  await b.scan(6)
  expect(b.rows()).toEqual(['bfern0002'])
})

describe('the owner closes a pane whose command had already died with no word', () => {
  const P = { pid: 900, birth: T }
  const snap = (wall: number, rows: Array<[number, number | null]>) => ({ wall, mono: 0, epoch: 0, seq: 1, rows: new Map(rows.map(([pid, birth]) => [pid, { ppid: 1, birth, command: 'x' }])) }) as never
  it.each([
    ['not in a list begun after it was last seen', snap(T + 60_000, [[1, T]]), [P], true],
    ['its pid is another process now', snap(T + 60_000, [[900, T + 50_000]]), [P], true],
    ['still there', snap(T + 60_000, [[900, T + 400]]), [P], false],
    ['there, its birth unread', snap(T + 60_000, [[900, null]]), [P], false],
    ['one of its two still there', snap(T + 60_000, [[901, T]]), [P, { pid: 901, birth: T }], false],
    ['the list is from before it was last seen', snap(T + 20_000, [[1, T]]), [P], false],
    ['no list on hand', null, [P], false],
    ['its process never known', snap(T + 60_000, [[1, T]]), [], false],
  ] as Array<[string, never, Array<{ pid: number; birth: number }>, boolean]>)('%s', (_n, s, procs, gone) => {
    expect(goneBefore(s, procs, T + 30_000)).toBe(gone)
  })

  it.each([['gone by the last list: it asks', true, 'lost-contact'], ['there in the last list: the close stopped it', false, 'stopped']] as const)('%s', async (_n, dead, says) => {
    let now = T + 5_000
    let running = true
    const file = path.join(dir, 'sess.jsonl'), out = path.join(dir, 'bfern0009.output')
    fs.writeFileSync(file, failed('bfern0009', 0).split('\n').slice(0, 2).join('\n') + '\n')
    fs.writeFileSync(out, 'x\n'); fs.utimesSync(out, T / 1000, T / 1000)
    const table = () => new Map(running ? [[900, { ppid: 1, birth: T, command: './bfern0009.sh' }]] : [[1, { ppid: 0, birth: T, command: 'launchd' }]])
    const writers = async () => { const w = new Set<string>(running ? [out.replace(/^\/private(?=\/(tmp|var)\/)/, '')] : []) as Set<string> & { pids?: Map<string, number[]> }; w.pids = new Map([...w].map((f) => [f, [900]])); return w }
    let last = null as never
    const events = createEventBus()
    const panes = new Map([['p1', { id: 'p1', slot: 1, kind: 'agent', cwd: '/w', label: null, startedAt: T - 60_000, watcher: { sessionId: 'sess', transcriptPath: file } }]])
    const deps = { ...realDeps(() => {}, path.join(dir, 'cache')), now: () => now, mono: () => now, tasksDir: () => null, procs: async () => table(), lastProcs: () => last, writers, appStartedAt: T - 60_000 }
    const f = startShells({ panes, push: () => {}, settled: () => true, ...events, work: () => ({ out: 0, commands: 0, busy: 0, byKind: {} }) } as unknown as MainHost, deps as never) as ReturnType<typeof startShells> & { scanNow(): Promise<void> }
    const rec = () => (f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === 'bfern0009')
    const later = async (ms: number) => { now += ms; await f.scanNow() }
    await later(1_000); await later(61_000)
    expect(String(rec()!.extra!['procs'])).toContain('900:')
    now += 40_000
    if (dead) running = false
    last = snap(now, [...table()].map(([pid, r]) => [pid, r.birth]))
    now += 5_000
    running = false
    panes.delete('p1')
    events.emit('pane-ejected', { paneId: 'p1', label: 'P1 W', by: 'owner', sessions: [{ transcript: file, profile: null, owner: 'proved' }] } as never)
    const said: Array<string | undefined> = []
    for (let i = 0; i < 12; i++) { await later(31_000); said.push(rec()?.state) }
    // Stopped by the owner's own close, it owes nothing and leaves the list.
    expect(said.at(-1)).toBe(says === 'stopped' ? undefined : says)
  })
})

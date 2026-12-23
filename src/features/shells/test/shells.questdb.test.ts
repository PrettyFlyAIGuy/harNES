/** A command that finished cleanly is forgotten by the log; the quest database still hears of it, once, with its end and what it printed. */
import { describe, expect, it, vi } from 'vitest'
import { savedQuestRecords } from '../../../main/questLog'
import type { MainHost } from '../../../main/host'
import { ORPHAN_DETACHED, newRecord, type QuestRecord } from '@core/quests'
import { SHELLS_CH } from '../ipc'
import { startShells, type ShellsDeps } from '../main'

const T0 = Date.parse('2026-12-21T16:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const L = (o: unknown) => JSON.stringify(o)
const FILE = '/t/-w/sess-1.jsonl'
const OUT = '/tasks/bfern0001.output'

function start(lines: string[], from = T0 + 120_000) {
  let now = from
  const text = () => lines.join('\n') + '\n'
  const deps = {
    now: () => now, mono: () => now, epoch: () => 0, appStartedAt: T0 - 1_000,
    size: async (f: string) => (f === FILE ? Buffer.byteLength(text()) : f === OUT ? 12 : null),
    linesFrom: async (f: string, from: number, visit: (l: string) => void) => {
      const buf = Buffer.from(f === FILE ? text() : '')
      let at = from
      for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async () => now, tail: async (f: string) => (f === OUT ? 'nine ferns\n' : ''), head: async () => '', tasksDir: () => '/tasks',
    files: async () => [], children: async () => [], writers: async () => new Set<string>(),
  } as unknown as ShellsDeps
  const pane = { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }
  const f = startShells({ panes: new Map([['p1', pane]]), push: vi.fn(), settled: () => true, teardowns: () => [] } as unknown as MainHost, deps)
  return { f, pass: (ms: number) => void (now += ms) }
}

const launch = [
  L({ type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'count ferns', description: 'Count ferns', run_in_background: true } }] } }),
  L({ type: 'user', timestamp: iso(T0 + 500), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `Command running in background with ID: bfern0001. Output is being written to: ${OUT}` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: 'bfern0001' } }),
]
const end = L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0 + 60_000), content: '<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>completed</status>\n<summary>Background command "Count ferns" completed (exit code 0)</summary>\n</task-notification>' })

describe('a command that finished cleanly', () => {
  it('reaches the quest database though nothing else keeps it', async () => {
    const { f, pass } = start([...launch, end])
    for (let i = 0; i < 4; i++) { await f.scanNow(); pass(3_000) }
    expect(savedQuestRecords({ shells: f.persist!() })).toEqual([])
    const [r] = f.questRecords!()
    expect(f.questRecords!()).toHaveLength(1)
    expect(r).toMatchObject({ kind: 'shell', nativeId: 'bfern0001', attemptId: 'bfern0001', state: 'done', startedAt: expect.any(Number), endedAt: T0 + 60_000, title: 'Count ferns', paneId: 'p1', sessionId: 'sess-1', extra: { command: 'count ferns' } })
    expect(await f.questTexts!(r as QuestRecord)).toMatchObject({ prompt: null, result: 'nine ferns\n' })
    // The very same object each time: a second look costs the database nothing.
    expect(f.questRecords!()[0]).toBe(r)
  })
})

describe('a command first read long after it failed', () => {
  it('is told as failed, though the log lets go of it in the same look', async () => {
    const failed = end.replace('<status>completed', '<status>failed').replace('completed (exit code 0)', 'failed with exit code 3')
    const { f, pass } = start([...launch, failed], T0 + 3 * 86_400_000)
    for (let i = 0; i < 4; i++) { await f.scanNow(); pass(3_000) }
    expect(savedQuestRecords({ shells: f.persist!() })).toEqual([])
    expect(f.questRecords!()).toEqual([expect.objectContaining({ nativeId: 'bfern0001', state: 'failed', exitCode: 3, endedAt: T0 + 60_000 })])
  })
})

describe('a command cleared from DETACHED', () => {
  it('is told as cleared, which nothing else remembers', async () => {
    const { f } = start([])
    const r = newRecord('shell', 'bfern0002', { attemptId: 'bfern0002', state: 'failed', endedAt: T0, title: 'Count ferns', detachedAt: T0 + 1, ownerLabel: 'P1 W', extra: { toolUseId: 't2', command: 'count ferns', launchedAt: T0 - 1, noticeStatus: 'failed', noticeCode: 1, noticeAt: T0, kind: 'shell' } })
    f.restore!({ cleared: [], seen: [], running: {}, records: [r] })
    const ipc = new Map<string, (...a: unknown[]) => unknown>()
    f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => ipc.set(ch, fn) } as never)
    ipc.get(SHELLS_CH.shellsClear)!(null, [ORPHAN_DETACHED])
    expect(f.questRecords!()).toEqual([expect.objectContaining({ nativeId: 'bfern0002', state: 'failed', clearedAttempt: 'bfern0002' })])
  })
})

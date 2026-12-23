/** What the commands feature lets go by size is told to the database first (test/questDb/questLog.keeps.test.ts). */
import { afterEach, expect, it, vi } from 'vitest'
import { SHELLS_KEY, legacyShellRecords } from '../core'
import { startShells, type ShellsDeps } from '../main'
import type { MainHost } from '../../../main/host'
import { createQuestLog, savedQuestRecords, type QuestLog, type QuestLogDeps } from '../../../main/questLog'
import { all, cleanUp, T0, tempHome } from '../../../../test/questDb/helpers'

afterEach(cleanUp)

const deps = (home: string, over: Partial<QuestLogDeps> = {}): QuestLogDeps => ({
  home, off: false, appStartedAt: T0, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
  helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: () => null,
  savedRecords: (k, v) => (k === SHELLS_KEY ? legacyShellRecords(v) : null), onStatus: () => {}, ...over,
})

it('5,000 commands that finished, found in one read: every one is saved, with its end', async () => {
  const N = 5_000
  const iso = (t: number) => new Date(t).toISOString()
  const id = (i: number) => `b${String(i).padStart(8, '0')}`
  const lines: string[] = []
  for (let i = 0; i < N; i++) {
    const at = T0 + i * 1_000
    lines.push(
      JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `count ${i}`, description: `Count ${i}`, run_in_background: true } }] } }),
      JSON.stringify({ type: 'user', timestamp: iso(at + 100), message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `Command running in background with ID: ${id(i)}. Output is being written to: /tasks/${id(i)}.output` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: id(i) } }),
      JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at + 500), content: `<task-notification>\n<task-id>${id(i)}</task-id>\n<tool-use-id>t${i}</tool-use-id>\n<status>completed</status>\n<summary>Background command "Count ${i}" completed (exit code 0)</summary>\n</task-notification>` }),
    )
  }
  const buf = Buffer.from(lines.join('\n') + '\n')
  const FILE = '/t/-w/sess-1.jsonl'
  let now = T0 + N * 1_000 + 60_000
  const shellDeps = {
    now: () => now, mono: () => now, epoch: () => 0, appStartedAt: T0 - 1_000,
    size: async (f: string) => (f === FILE ? buf.length : null),
    linesFrom: async (f: string, from: number, visit: (l: string) => void) => {
      let at = from
      if (f === FILE) for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async () => now, tail: async () => '', head: async () => '', tasksDir: () => '/tasks', files: async () => [], children: async () => [], writers: async () => new Set<string>(),
  } as unknown as ShellsDeps
  const home = tempHome()
  let q: QuestLog | null = null
  const pane = { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }
  const f = startShells({ panes: new Map([['p1', pane]]), push: vi.fn(), settled: () => true, teardowns: () => [], onQuestRecord: (r: never, why: never) => q?.record(r, why) } as unknown as MainHost, shellDeps)
  q = createQuestLog(deps(home, { now: () => now, featureRecords: () => [...savedQuestRecords({ shells: f.persist!() }), ...f.questRecords!()] }))
  for (let i = 0; i < 4; i++) { await f.scanNow(); q.tick(); now += 3_000 }
  for (let i = 0; i < 20 && !q.db.flush(); i++);
  // More than the feature itself goes on holding.
  expect(f.questRecords!().length).toBeLessThan(N)
  expect(all(home, "SELECT count(*) AS n FROM attempts WHERE kind = 'shell' AND state = 'done' AND ended_at IS NOT NULL")).toEqual([{ n: N }])
  q.save()
  q.close()
}, 120_000)

/** A command that failed on Friday with nobody looking (test/questDb/weekend.ts). */
import { afterEach, describe, it, vi } from 'vitest'
import { startShells, type ShellsDeps } from '../main'
import type { MainHost } from '../../../main/host'
import { setBoardQuests } from '../../../main/quests'
import { cleanUp } from '../../../../test/questDb/helpers'
import { FRIDAY, fridayToMonday, type World } from '../../../../test/questDb/weekend'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

afterEach(() => { setBoardQuests(null); cleanUp() })

function command(): World {
  const FILE = '/t/-w/sess-1.jsonl'
  const at = { now: FRIDAY }
  const iso = (ms: number) => new Date(FRIDAY + ms).toISOString()
  const buf = Buffer.from([
    { type: 'assistant', timestamp: iso(-60_000), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'count ferns', description: 'Count ferns', run_in_background: true } }] } },
    { type: 'user', timestamp: iso(-59_500), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: bfern0001. Output is being written to: /tasks/bfern0001.output' }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: 'bfern0001' } },
    { type: 'queue-operation', operation: 'enqueue', timestamp: iso(-30_000), content: '<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>failed</status>\n<summary>Background command "Count ferns" failed with exit code 3</summary>\n</task-notification>' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n')
  const panes = new Map<string, unknown>([['p1', { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: FRIDAY - 120_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }]])
  let ejected: Array<(e: unknown) => void> = []
  return {
    key: 'bfern0001', at,
    start: (record, saved) => {
      ejected = []
      const f = startShells({
        panes, push: () => {}, settled: () => true, teardowns: () => [], onQuestRecord: record,
        on: (name: string, fn: (e: unknown) => void) => { if (name === 'pane-ejected') ejected.push(fn); return () => {} },
      } as unknown as MainHost, {
        now: () => at.now, mono: () => at.now, epoch: () => 0, appStartedAt: at.now - 1_000,
        size: async (x: string) => (x === FILE ? buf.length : null),
        linesFrom: async (x: string, from: number, visit: (l: string) => void) => {
          let p = from
          if (x === FILE) for (let nl = buf.indexOf(10, p); nl >= 0; nl = buf.indexOf(10, p)) { visit(buf.subarray(p, nl).toString()); p = nl + 1 }
          return p
        },
        mtime: async () => FRIDAY, tail: async () => '', head: async () => '', tasksDir: () => '/tasks', files: async () => [], children: async () => [], writers: async () => new Set<string>(),
      } as unknown as ShellsDeps)
      if (saved !== undefined) f.restore!(saved)
      return { lists: () => f.workLists!('p1'), saved: () => f.persist!(), more: () => f.questRecords!(), scan: async () => { await f.scanNow() } }
    },
    closePane: () => { for (const fn of ejected) fn({ paneId: 'p1', label: 'P1 W', by: 'owner' }); panes.delete('p1') },
  }
}

describe('ended on Friday, looked at by nobody, its pane closed', () => {
  it.each([['a command that failed', command]] as const)('%s: on Monday it is still on the board and in the database, as it ended and unseen', (_name, make) => fridayToMonday(make, 'shells', 'shell', 'failed'))
})

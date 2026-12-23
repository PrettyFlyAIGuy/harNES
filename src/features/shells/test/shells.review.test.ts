/** REVIEW: background commands end to end (startShells), the kill rule, and what the database is told. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { savedQuestRecords } from '../../../main/questLog'
import { QuestDb } from '../../../main/questDb/store'
import type { MainHost } from '../../../main/host'
import { questStanding } from '@core/questView'
import { startShells, type ShellsDeps } from '../main'
import { asMerc, reasonText, runsKill, shellWord, type ShellsView } from '../core'

const T0 = Date.parse('2026-12-21T16:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const L = (o: unknown) => JSON.stringify(o)
const FILE = '/t/-w/sess-1.jsonl'
const OUT = '/tasks/bfern0001.output'

function start(lines: string[], from = T0 + 30_000) {
  let now = from
  const writers = new Set<string>()
  const text = () => lines.join('\n') + '\n'
  const deps = {
    now: () => now, mono: () => now, epoch: () => 0, appStartedAt: T0 - 1_000,
    size: async (f: string) => (f === FILE ? Buffer.byteLength(text()) : f === OUT ? 12 : null),
    linesFrom: async (f: string, at0: number, visit: (l: string) => void) => {
      const buf = Buffer.from(f === FILE ? text() : '')
      let at = at0
      for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async (f: string) => (f === FILE ? T0 : T0 + 1_000), tail: async () => '', head: async () => '', tasksDir: () => '/tasks',
    files: async () => [], children: async () => [], writers: async () => new Set(writers),
  } as unknown as ShellsDeps
  const pane = { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }
  const panes = new Map([['p1', pane]])
  const heard: Array<(e: unknown) => void> = []
  const f = startShells({ panes, push: vi.fn(), settled: () => true, teardowns: () => [], on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') heard.push(fn); return () => {} } } as unknown as MainHost, deps)
  return {
    f, lines, writers, pass: (ms: number) => void (now += ms), now: () => now,
    scan: async (n = 1) => { for (let i = 0; i < n; i++) { await f.scanNow(); now += 3_000 } },
    eject: () => { for (const fn of heard) fn({ paneId: 'p1', label: 'P1 W', sessions: [{ transcript: FILE, owner: 'proved' }] }); panes.delete('p1') },
    rows: () => Object.values(f.snapshot!() as ShellsView).flat().map((v) => ({ id: v.id, state: v.state, detached: !!v.detached, stand: questStanding(asMerc(v), now) })),
    told: (): Array<{ nativeId: string; state: string; exitCode: number | null }> => [...savedQuestRecords({ shells: f.persist!() }), ...f.questRecords!()].map((r) => ({ nativeId: r.nativeId, state: r.state, exitCode: r.exitCode })),
    records: () => [...savedQuestRecords({ shells: f.persist!() }), ...f.questRecords!()],
  }
}
const launch = (command = 'count ferns') => [
  L({ type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command, description: 'Count ferns', run_in_background: true } }] } }),
  L({ type: 'user', timestamp: iso(T0 + 500), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `Command running in background with ID: bfern0001. Output is being written to: ${OUT}` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: 'bfern0001' } }),
]
const ended = (code: number, at = T0 + 60_000) => L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>failed</status>\n<summary>Background command "Count ferns" failed with exit code ${code}</summary>\n</task-notification>` })
const delivered = (code: number, at: number) => L({ type: 'user', timestamp: iso(at), sentAtMs: T0 + 60_000, origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>failed</status>\n<summary>Background command "Count ferns" failed with exit code ${code}</summary>\n</task-notification>` } })
const stop = (at: number) => L({ type: 'user', timestamp: iso(at), message: { content: [{ type: 'tool_result', tool_use_id: 'ts1', content: 'ok' }] }, toolUseResult: { message: 'Successfully stopped task: bfern0001 (count ferns)', task_id: 'bfern0001', task_type: 'local_bash' } })
const call = (command: string, from: number, to: number) => [
  L({ type: 'assistant', timestamp: iso(from), message: { content: [{ type: 'tool_use', id: 'k1', name: 'Bash', input: { command, description: 'x' } }] } }),
  L({ type: 'user', timestamp: iso(to), message: { content: [{ type: 'tool_result', tool_use_id: 'k1', content: 'ok' }] }, toolUseResult: { stdout: 'ok', interrupted: false } }),
]

describe('a pane closed with a command it never collected', () => {
  it('a failure that needed you before still needs you after', async () => {
    const x = start([...launch(), ended(3)], T0 + 120_000)
    await x.scan(3)
    expect(x.rows()).toEqual([{ id: 'bfern0001', state: 'failed', detached: false, stand: 'needs-you' }])
    x.eject()
    await x.scan(3)
    expect(x.rows()).toEqual([{ id: 'bfern0001', state: 'failed', detached: true, stand: 'needs-you' }])
  })

  it('a command still running is drawn in DETACHED', async () => {
    const x = start(launch())
    x.writers.add(OUT)
    await x.scan(3)
    expect(x.rows()[0]).toMatchObject({ state: 'running', stand: 'at-work' })
    x.eject()
    await x.scan(3)
    expect(x.rows()).toEqual([expect.objectContaining({ id: 'bfern0001', state: 'running', detached: true, stand: 'at-work' })])
  })

  // The pane closes on a running command; the last lines its transcript gains say how it ended.
  it.each([
    ['nobody was told', () => [ended(143, T0 + 60_000)], 'failed'],
    ['its agent was told', () => [ended(143, T0 + 60_000), delivered(143, T0 + 61_000)], 'failed'],
    ['its agent stopped it', () => [stop(T0 + 60_000)], 'killed'],
  ] as Array<[string, () => string[], string]>)('a command that ended as its pane closed (%s) is told to the database', async (_n, last, state) => {
    const x = start(launch())
    x.writers.add(OUT)
    await x.scan(3)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'review-db-'))
    const db = new QuestDb({ file: path.join(dir, 'questdb', 'quests.db'), appStartedAt: T0 })
    try {
      const tell = () => { db.sync(x.records()); db.flush() }
      tell()
      expect(db.currentAttempts('shell').map((a) => a.record.state)).toEqual(['working'])
      x.pass(60_000)
      x.lines.push(...last())
      x.writers.clear()
      x.eject()
      for (let i = 0; i < 6; i++) { await x.scan(1); tell() }
      expect(db.currentAttempts('shell').map((a) => a.record.state)).toEqual([state])
    } finally {
      db.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('who ended it', () => {
  const read = async (code: number, command: string) => {
    // The call is asked before the end and answered after it.
    const [ask, answer] = call(command, T0 + 50_000, T0 + 70_000)
    const x = start([...launch('ssh box ./train.sh'), ask!, ended(code), answer!], T0 + 120_000)
    await x.scan(3)
    const v = Object.values(x.f.snapshot!() as ShellsView).flat()[0]!
    return { word: shellWord(v), why: reasonText(v.reason), stand: questStanding(asMerc(v), x.now()) }
  }
  it.each([
    ['ssh lost its connection', 255, 'kill $(cat other.pid); sleep 15'],
    ['it crashed (segfault)', 139, 'pkill -f vite; sleep 15'],
    ['the Mac ran out of memory', 137, 'pkill -f vite; sleep 15'],
    ['it aborted', 134, 'pkill -f vite; sleep 15'],
    ['a real SIGTERM from elsewhere, and only a commit message says kill', 143, 'git commit -m "kill the old flow" && npm test'],
  ])('%s while its agent was busy with something else: a failure', async (_n, code, command) => {
    expect(await read(code, command)).toEqual({ word: '✗ FAILED', why: code === 143 ? 'a stop signal ended it, exit 143; who sent it is not known' : `exit ${code}`, stand: 'needs-you' })
  })
  it('a word in quotes is not a kill', () => {
    for (const c of ['git commit -m "kill the old flow"', "grep 'kill ' notes.txt", 'echo "kill switch"']) expect(runsKill(c), c).toBe(false)
  })
})

describe('the 24 hours', () => {
  it('a command lost while harNES was closed for the weekend is shown once it is found lost', async () => {
    const before = start(launch())
    before.writers.add(OUT)
    await before.scan(3)
    const saved = JSON.parse(JSON.stringify(before.f.persist!()))
    // Monday: nothing holds its output any more and nothing says how it ended.
    const x = start(launch(), T0 + 62 * 3_600_000)
    x.f.restore!(saved)
    const stands = new Set<string>()
    for (let i = 0; i < 80; i++) { await x.scan(1); for (const r of x.rows()) if (r.state !== 'running') stands.add(`${r.state} ${r.stand}`) }
    expect([...stands]).toEqual(['lost-contact needs-you'])
  })
})

/**
 * KILLED BETWEEN TWO WRITES: how far a transcript was read is saved, and of a command that ended only
 * its id with it. Whatever moment harNES dies at, the next start has every command in the quest database, with its own end.
 * Killed is what was on disk then, and nothing else.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createQuestLog, savedQuestRecords, withQuests, type QuestLog } from '../../../main/questLog'
import type { MainHost } from '../../../main/host'
import type { QuestDbOptions } from '../../../main/questDb/store'
import { ORPHAN_DETACHED } from '@core/quests'
import { SHELLS_KEY, legacyShellRecords } from '../core'
import { SHELLS_CH } from '../ipc'
import { startShells, type ShellsDeps } from '../main'

const T0 = Date.parse('2026-12-21T16:00:00Z'), N = 30, FILE = '/t/-w/sess-1.jsonl'
const iso = (t: number) => new Date(t).toISOString()
const id = (i: number) => `b${String(i).padStart(8, '0')}`
const notice = (i: number) => `<task-notification>\n<task-id>${id(i)}</task-id>\n<tool-use-id>t${i}</tool-use-id>\n<status>completed</status>\n<summary>Background command "Count ${i}" completed (exit code 0)</summary>\n</task-notification>`
// Ended, and its agent told: nothing is owed any more, so the reader lets go of it.
const linesOf = (n: number, failed = -1) => Array.from({ length: n }, (_, i) => i === failed ? [
  { type: 'assistant', timestamp: iso(T0 + i * 1_000), message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `count ${i}`, description: `Count ${i}`, run_in_background: true } }] } },
  { type: 'user', timestamp: iso(T0 + i * 1_000 + 100), message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `Command running in background with ID: ${id(i)}. Output is being written to: /tasks/${id(i)}.output` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: id(i) } },
  { type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0 + i * 1_000 + 500), content: notice(i).replace('<status>completed', '<status>failed').replace('completed (exit code 0)', 'failed with exit code 3') },
] : [
  { type: 'assistant', timestamp: iso(T0 + i * 1_000), message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: `count ${i}`, description: `Count ${i}`, run_in_background: true } }] } },
  { type: 'user', timestamp: iso(T0 + i * 1_000 + 100), message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: `Command running in background with ID: ${id(i)}. Output is being written to: /tasks/${id(i)}.output` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: id(i) } },
  { type: 'queue-operation', operation: 'enqueue', timestamp: iso(T0 + i * 1_000 + 500), content: notice(i) },
  { type: 'user', timestamp: iso(T0 + i * 1_000 + 700), sentAtMs: T0 + i * 1_000 + 500, origin: { kind: 'task-notification' }, message: { role: 'user', content: notice(i) } },
]).flat().map((x) => JSON.stringify(x)).join('\n') + '\n'
let buf = Buffer.from(linesOf(N))
/** A quit that stopped the agent they ran in, a moment after. */
const AGENT = { pid: 50, birth: T0 - 2_000 }
const QUIT = [{ at: T0 + 20_000, appStartedAt: T0 - 3_000, covered: [{ key: 'session|sess-1', attempt: 'session', proc: AGENT }], processes: [{ ...AGENT, at: T0 + 20_000 }], gone: [AGENT] }]

const dirs: string[] = []
const temp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'killed-')); dirs.push(d); return d }
afterEach(() => { buf = Buffer.from(linesOf(N)); for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
type Disk = { home: string; places: Record<string, string> }
const copy = (d: Disk): Disk => { const home = temp(); fs.cpSync(d.home, home, { recursive: true }); return { home, places: { ...d.places } } }

/** One start of harNES on what is on this disk. `db`: ready at once, or got ready by a worker that is never done. */
function start(disk: Disk, now0: number, o: { db: 'ready' | 'never'; saved?: unknown; killed?: Disk[]; tick?: boolean; pane?: false }) {
  let now = now0
  let q: QuestLog | null = null
  const deps = {
    now: () => now, mono: () => now, epoch: () => 0, appStartedAt: now0 - 1_000,
    size: async (f: string) => (f === FILE ? buf.length : null),
    linesFrom: async (f: string, from: number, visit: (l: string) => void) => {
      let at = from
      if (f === FILE) for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async () => now, tail: async () => '', head: async () => '', tasksDir: () => '/tasks', files: async () => [], children: async () => [], writers: async () => new Set<string>(),
    loadFacts: async (f: string) => (disk.places[f] ? JSON.parse(disk.places[f]!) : null),
    saveFacts: async (f: string, through: number, facts: unknown) => { disk.places[f] = JSON.stringify({ through, facts }); o.killed?.push(copy(disk)) },
  } as unknown as ShellsDeps
  const pane = { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: now0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }
  const panes = new Map(o.pane === false ? [] : [['p1', pane]])
  const heard: Array<(e: unknown) => void> = []
  const f = startShells({
    panes, on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') heard.push(fn); return () => {} }, push: vi.fn(), settled: () => true, teardowns: () => QUIT,
    onQuestRecord: (r: never, why: never) => q?.record(r, why), questsKept: () => q?.keep() ?? false,
  } as unknown as MainHost, deps)
  if (o.saved) f.restore!(o.saved)
  const never = { prepare: () => new Promise<never>(() => {}), inspect: async () => null, stop: () => {} } satisfies NonNullable<QuestDbOptions['elsewhere']>
  q = createQuestLog({
    home: disk.home, off: false, now: () => now, appStartedAt: now0, appVersion: '1.0.0', saveWords: () => true, settled: () => true, onStatus: () => {},
    helpers: () => ({ records: [], whole: true }), teardowns: () => QUIT, folderOf: () => null, births: async () => new Map(),
    featureRecords: () => [...savedQuestRecords({ [SHELLS_KEY]: f.persist!() }), ...f.questRecords!()], savedRecords: (k, v) => (k === SHELLS_KEY ? legacyShellRecords(v) : null),
    ...(o.db === 'never' ? { elsewhere: never } : {}),
  })
  const log = q
  return {
    log,
    run: async (scans: number) => { for (let i = 0; i < scans; i++) { await f.scanNow(); if (o.tick !== false) { log.tick(); await log.closeStrays() } now += 3_000 } },
    close: () => { for (const fn of heard) fn({ paneId: 'p1', label: 'P1 W', by: 'owner', sessions: [{ transcript: FILE, owner: 'proved' }] }); panes.delete('p1') },
    clear: () => {
      const m = new Map<string, (...a: unknown[]) => unknown>()
      f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => m.set(ch, fn) } as never)
      m.get(SHELLS_CH.shellsClear)!(null, [ORPHAN_DETACHED])
    },
    /** As main/index saves the board (layoutInput). */
    board: () => JSON.parse(JSON.stringify(withQuests({ [SHELLS_KEY]: f.persist!() }, log.owing() ?? [], { [SHELLS_KEY]: 'shell' })[SHELLS_KEY])) as unknown,
    /** The system takes back the lock of a process that is gone. */
    die: () => (log.db as unknown as { owner: { close(): void } | null }).owner?.close(),
  }
}
const all = async (disk: Disk, saved?: unknown, pane?: false) => {
  const x = start(disk, T0 + 5_000_000, { db: 'ready', saved, ...(pane === false ? { pane } : {}) })
  await x.run(60)
  const got = x.log.db.records('shell').map((r) => [r.nativeId, r.state, r.endedAt]).sort()
  x.log.save(); x.log.close()
  return got
}
const every = (n: number) => Array.from({ length: n }, (_, i) => [id(i), 'done', T0 + i * 1_000 + 500])
const EVERY = every(N)
/** The board an older harNES saved: three of them still at work. */
const older = () => ({ cleared: [], seen: [], running: {}, records: [0, 1, 2].map((i) => ({
  v: 2, kind: 'shell', profile: null, nativeId: id(i), attemptId: id(i), parentKey: null, paneId: 'p1', sessionId: 'sess-1', generation: 0, ownerProof: 'transcript', ownerLabel: 'P1 W', title: `Count ${i}`, state: 'working',
  startedAt: T0 + i * 1_000, lastObservedAt: T0 + 15_000, endedAt: null, exitCode: null, cause: null, process: null, evidence: [], seenAttempt: null, clearedAttempt: null, detachedAt: null,
  extra: { file: FILE, toolUseId: `t${i}`, command: `count ${i}`, launchedAt: T0 + i * 1_000 + 100, kind: 'shell' },
})) })

describe('killed as the reading place lands', () => {
  it.each([['the database busy with something else for a while', 'ready', false], ['the database still being got ready', 'never', true], ['all as usual', 'ready', true]] as const)('%s: the next start has every command, done', async (_n, db, tick) => {
    const killed: Disk[] = []
    const x = start({ home: temp(), places: {} }, T0 + 1_000_000, { db, tick, killed })
    await x.run(24)
    x.die()
    expect(killed.length).toBeGreaterThan(0)
    // Only their ids are in it.
    expect(JSON.parse(killed[0]!.places[FILE]!)).toMatchObject({ facts: { shells: [], ended: { length: N } } })
    for (const disk of killed) expect(await all(disk)).toEqual(EVERY)
  })

  it('the first start after an update, three at work on the older board and a quit on record: done, not stopped by the quit', async () => {
    const home = temp()
    fs.writeFileSync(path.join(home, 'layout.json'), JSON.stringify({ v: 1, panes: [], stage: { active: null, pinned: [] }, features: { [SHELLS_KEY]: older() } }))
    const killed: Disk[] = []
    const x = start({ home, places: {} }, T0 + 1_000_000, { db: 'ready', saved: older(), tick: false, killed })
    await x.run(24)
    x.die()
    expect(killed.length).toBeGreaterThan(0)
    for (const disk of killed) expect(await all(disk, older())).toEqual(EVERY)
  })

  it('what it was told cannot be put on disk at all: the reading place is not saved either', async () => {
    const killed: Disk[] = []
    const x = start({ home: temp(), places: {} }, T0 + 1_000_000, { db: 'ready', killed })
    vi.spyOn(x.log.db, 'keep').mockReturnValue(false)
    await x.run(24)
    expect(killed).toEqual([])
    x.log.close()
  })
})

describe('killed as the board is saved, its pane closed before', () => {
  it.each([['ready'], ['never']] as const)('the session read to its end and let go (the database: %s): every command, done', async (db) => {
    const disk = { home: temp(), places: {} }
    const x = start(disk, T0 + 1_000_000, { db, tick: false })
    await x.run(4)
    x.close()
    // Past the minutes a closed pane's session is still followed.
    await x.run(90)
    const board = x.board()
    x.die()
    expect(await all(copy(disk), board, false)).toEqual(EVERY)
  })

  it('one that failed, dismissed by the owner: on record as it ended, and dismissed', async () => {
    buf = Buffer.from(linesOf(N, 7))
    const disk = { home: temp(), places: {} }
    const x = start(disk, T0 + 1_000_000, { db: 'ready', tick: false })
    await x.run(4)
    x.close()
    await x.run(4)
    x.clear()
    const board = x.board()
    x.die()
    const next = start(copy(disk), T0 + 5_000_000, { db: 'ready', saved: board, pane: false })
    await next.run(60)
    const got = next.log.db.records('shell')
    expect(got).toHaveLength(N)
    expect(got.filter((r) => r.nativeId === id(7)).map((r) => [r.state, r.exitCode, r.clearedAttempt !== null])).toEqual([['failed', 3, true]])
    next.log.close()
  })
})

it('more finished commands in one session than the reader keeps in hand: every one, killed as its reading place lands', async () => {
  const many = 2_600
  buf = Buffer.from(linesOf(many))
  const killed: Disk[] = []
  const x = start({ home: temp(), places: {} }, T0 + 5_000_000, { db: 'ready', tick: false, killed })
  await x.run(14)
  x.die()
  expect(killed.length).toBeGreaterThan(0)
  expect(await all(killed[0]!)).toEqual(every(many))
}, 60_000)

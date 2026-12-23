/** Claude jobs through the real feature AND the real quest database, across restarts of both. */
import { claudeProcStart } from '../../../../test/helpers/lstart'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { createQuestLog, savedQuestRecords, type QuestLog } from '../../../main/questLog'
import type { MainHost } from '../../../main/host'
import { HIRED_KEY, legacyHiredRecords } from '../core'
import { startHired } from '../main'
import { all } from '../../../../test/questDb/helpers'
import { Board } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const fixture = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures/perm-question', f), 'utf8')
const RECORDED = fixture('transcript.jsonl').trimEnd()
const KEY = 'claude-job:cj1'
const START = Date.UTC(2026, 11, 18, 18)

let q: QuestLog | null = null
/** The board, whose jobs feature tells the database as the app's does. */
class Told extends Board {
  override start(): void {
    super.start()
    const saved = this.saved
    const host = {
      panes: this.panes, push: () => {}, emit: () => {}, teardowns: () => this.teardowns, on: () => () => {},
      onQuestRecord: (r: never, why: never) => q?.record(r, why),
    } as unknown as MainHost
    this.f = startHired(host, this.deps)
    if (saved !== undefined) this.f.restore!(saved)
  }
}
let b: Told
afterEach(() => { q?.close(); q = null; b.dispose() })

const home = () => path.join(b.root, 'harnes')
const open = () => {
  q = createQuestLog({
    home: home(), off: false, now: () => b.now, appStartedAt: b.now, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
    helpers: () => ({ records: [], whole: true }), teardowns: () => [], folderOf: () => null, onStatus: () => {},
    featureRecords: () => [...savedQuestRecords({ hired: b.f.persist!() }), ...(b.f.questRecords?.() ?? [])],
    savedRecords: (k, v) => (k === HIRED_KEY ? legacyHiredRecords(v) : null),
  })
}
const restart = () => { q!.save(); q!.close(); q = null; b.restart(); open() }
const file = () => path.join(b.claude, 'projects', 'job.jsonl')
const at = (ms = 0) => new Date(START + ms).toISOString()
const put = (f: string, s: object) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)) }
const session = () => path.join(b.claude, 'sessions', '700.json')
const write = (tempo: string, status: string) => {
  put(path.join(b.claude, 'jobs', 'cj1', 'state.json'), { ...JSON.parse(fixture('state-after.json')), createdAt: at(), updatedAt: at(1_000), tempo, linkScanPath: file(), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'] })
  put(session(), { kind: 'bg', pid: 700, jobId: 'cj1', status, procStart: claudeProcStart(START) })
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), RECORDED + '\n')
}
const board = (tempo = 'idle', status = 'idle') => {
  b = new Told([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  b.now = START
  b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth: START }]
  write(tempo, status)
}
const looks = async (n: number, every = 10_000) => { for (let i = 0; i < n; i++) { b.now += every; await b.f.scanNow(); q?.tick() } }
const job = () => b.view()['p1']?.find((j) => j.id === KEY)
const inFeature = () => savedQuestRecords({ hired: b.f.persist!() }).find((r) => r.nativeId === KEY)!
const inDb = () => q!.db.standing('hired').find((s) => s.record.nativeId === KEY)!
const facts = (r: QuestRecord) => ({ attempt: r.attemptId, state: r.state, ended: r.endedAt, seen: r.seenAttempt, cleared: r.clearedAttempt, alive: r.extra?.['aliveAt'], endedAfter: r.extra?.['endedAfter'] })

it('told No, then DISMISSED: the database holds the dismissal, and still does after a restart', async () => {
  board()
  open()
  await looks(6)
  expect(job()?.state).toBe('needs-input')
  expect(inDb().record.clearedAttempt).toBeNull()
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => handlers.set(k, f), on: () => {} } as never)
  const attempt = job()!.attempt
  ;[...handlers].find(([k]) => /hiredClear/.test(k))![1](null, ['p1'], [{ pane: 'p1', id: KEY, attempt }])
  await looks(8)
  const before = inDb().record
  expect(before.attemptId).not.toBeNull()
  expect(facts(before)).toMatchObject({ cleared: before.attemptId })
  const events = () => all<{ type: string }>(home(), "SELECT type FROM events WHERE quest_key LIKE '%' || ? ORDER BY seq", KEY).map((e) => e.type)
  const was = events()
  restart()
  await looks(20)
  expect(job()).toBeUndefined()
  expect(facts(inDb().record)).toMatchObject({ cleared: before.attemptId, state: before.state })
  expect(events().filter((t) => t === 'receipt.cleared')).toEqual(was.filter((t) => t === 'receipt.cleared'))
  expect(events()).not.toContain('quest.resumed')
})

it('at work before the database existed, then gone without a word: on record as the board has it, dated by the last look that found it, and waiting for the owner', async () => {
  board('active', 'busy')
  await looks(6)
  // The version before: its layout is all there is.
  put(path.join(home(), 'layout.json'), { v: 1, panes: [], stage: { active: null, pinned: [] }, features: { hired: b.f.persist!() } })
  b.restart()
  open()
  await looks(3)
  expect(q!.db.attempts(inDb().attempt.questKey)).toHaveLength(1)
  const lastAlive = b.now
  fs.rmSync(session())
  b.procs = []
  b.now += 31 * 60_000
  await looks(8)
  expect(inFeature().state).toBe('lost-contact')
  expect(facts(inDb().record)).toEqual(facts(inFeature()))
  // How it ended is unknown, so when is known only from two sides: its last write, and the last look that found it
  // alive. The board goes by the later (main/askBook); the database has to have both.
  const x = inDb().record
  expect([x.endedAt, x.extra!['aliveAt']]).toEqual([START + 1_000, lastAlive])
  // A weekend and a restart later it still waits for a look.
  restart()
  b.now += 3 * 86_400_000
  await looks(20)
  expect(facts(inDb().record)).toMatchObject({ state: 'lost-contact', seen: null, cleared: null })
})

describe('a job that writes its state file as it works', () => {
  const wrote = (ms: number, o: object = {}) => put(path.join(b.claude, 'jobs', 'cj1', 'state.json'), { ...JSON.parse(fixture('state-after.json')), tempo: 'active', createdAt: at(), updatedAt: at(ms), detail: `step ${ms}`, linkScanPath: file(), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o })
  const ends = (ms: number) => wrote(ms, { state: 'done', tempo: 'idle', firstTerminalAt: at(ms), lastTerminalAt: at(ms) })
  it('is one attempt in the database for each time it went to work, not one for each write', async () => {
    board('active', 'busy')
    open()
    for (let i = 1; i <= 7; i++) { wrote(i * 9_000); await looks(1) }
    ends(70_000)
    put(session(), { kind: 'bg', pid: 700, jobId: 'cj1', status: 'idle', procStart: claudeProcStart(START) })
    await looks(2)
    const attempts = () => q!.db.attempts(inDb().attempt.questKey).map((a) => a.record.state)
    expect(attempts()).toEqual(['done'])
    wrote(200_000, { firstTerminalAt: at(70_000) })
    await looks(2)
    ends(230_000)
    await looks(2)
    expect(attempts()).toEqual(['done', 'done'])
  })

  it('with the attempts an older build left, one for each write, it is still one quest, counted once', async () => {
    board('active', 'busy')
    open()
    wrote(70_000)
    await looks(1)
    const now = inFeature()
    for (let i = 1; i <= 6; i++) q!.db.sync([{ ...now, attemptId: `working:${START + i * 9_000}` }])
    q!.db.sync([now])
    q!.db.flush()
    expect(q!.db.attempts(inDb().attempt.questKey).length).toBeGreaterThan(6)
    expect([q!.db.standing('hired').length, q!.db.records('hired').length, q!.db.stillOpen().length]).toEqual([1, 1, 1])
    ends(90_000)
    put(session(), { kind: 'bg', pid: 700, jobId: 'cj1', status: 'idle', procStart: claudeProcStart(START) })
    await looks(2)
    expect([q!.db.records('hired').map((r) => r.state), q!.db.stillOpen()]).toEqual([['done'], []])
  })
})

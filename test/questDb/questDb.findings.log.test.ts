/** The same promises, through createQuestLog, the way src/main/index.ts uses it. */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { createQuestLog, type QuestLogDeps } from '../../src/main/questLog'
import { all, cleanUp, clock, dbFile, ended, open, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)
const deps = (home: string, o: Partial<QuestLogDeps>): QuestLogDeps => ({
  home, off: false, appStartedAt: T0, appVersion: 't', saveWords: () => true, settled: () => false, helpers: () => ({ records: [], whole: false }),
  featureRecords: () => [], teardowns: () => [], folderOf: () => null, savedRecords: () => null, onStatus: () => {}, ...o,
})

describe('through the quest log', () => {
  it('L1 after a crash, a quest closed off and then found DONE does not keep the "not saved" cause', async () => {
    const home = tempHome(); const t = clock()
    const r = rec('shell', 'b1', { process: { pid: 4242, birth: T0 - 60_000 } })
    const before = open(home); before.sync([r]); before.close() // the run that crashed: its end never saved
    let board: QuestRecord[] = []
    const log = createQuestLog(deps(home, { now: t.now, births: async () => new Map(), featureRecords: () => board }))
    log.tick(); t.pass(61_000); await log.closeStrays(); log.tick()
    expect(log.db.records('shell')[0]!.state).toBe('outcome-unknown')
    board = [ended(r, 'done', T0)] // the reader finds the real end: done, no cause
    t.pass(1000); log.tick()
    const got = log.db.records('shell')[0]!; log.close()
    expect({ state: got.state, cause: got.cause }).toEqual({ state: 'done', cause: null })
  })

  it('L2 the database file deleted while harNES runs: a day of quests is not lost in silence', () => {
    const home = tempHome(); const t = clock()
    const said: string[] = []; const made: QuestRecord[] = []
    const log = createQuestLog(deps(home, { now: t.now, onStatus: (s) => said.push(s.state), featureRecords: () => made }))
    log.tick(); fs.rmSync(`${home}/questdb`, { recursive: true })
    for (let i = 0; i < 50; i++) { made.push(rec('shell', `s${i}`, { state: 'done', endedAt: T0 })); t.pass(1000); log.tick() }
    const state = log.db.status().state; log.close()
    const kept = fs.existsSync(dbFile(home)) ? all<{ n: number }>(home, 'SELECT count(*) n FROM attempts')[0]!.n : 0
    expect(kept === 50 || state === 'not-saving').toBe(true)
  })

  it('L3 a quest that just ended has its result fetched promptly, however many quiet ones are owed', async () => {
    const home = tempHome(); const now = Date.now()
    const quiet = Array.from({ length: 1_500 }, (_, i) => rec('shell', `q${i}`, { state: 'done', startedAt: now - 60_000, endedAt: now - 1000 }))
    const seed = open(home); seed.sync(quiet); seed.close()
    const asked: string[] = []
    const log = createQuestLog(deps(home, { texts: async (r) => { asked.push(r.nativeId); return r.nativeId === 'fresh' ? { prompt: null, result: 'kept' } : null } }))
    const real = Date.now; let shift = 0; Date.now = () => real() + shift
    try {
      shift += 1000; await log.fetchTexts()
      log.db.sync([rec('shell', 'fresh', { state: 'done', startedAt: now, endedAt: now })]); log.db.flush()
      while (!asked.includes('fresh') && asked.length < 5_000) { shift += 1000; await log.fetchTexts() }
    } finally { Date.now = real; log.close() }
    // One a second, so this is seconds waited.
    expect(asked.indexOf('fresh')).toBeLessThan(60)
  }, 60_000)

  it('L4 finished while the disk was full, then a quit: the owner was told, and nothing else is claimed', () => {
    const home = tempHome(); const t = clock(); const said: Array<string | null> = []
    const log = createQuestLog(deps(home, { now: t.now, onStatus: (s) => said.push(s.message), featureRecords: () => [rec('shell', 's', { state: 'done', endedAt: T0 })] }))
    const inner = (log.db as unknown as { db: { pragma(s: string, o?: object): unknown } }).db
    inner.pragma(`max_page_count = ${inner.pragma('page_count', { simple: true })}`)
    log.db.sync(Array.from({ length: 300 }, (_, i) => rec('shell', `p${i}`))); log.tick()
    log.close(); expect(said.at(-1)).toMatch(/disk is full/)
  })
})

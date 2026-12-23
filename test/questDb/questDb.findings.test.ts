/** Suspects from reading the code. Each states what the document or the brief promises; a failure is a finding. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { questKey, type QuestRecord } from '@core/quests'
import type { Db } from '../../src/main/questDb/engine'
import { createQuestLog, putBackHelpers } from '../../src/main/questLog'
import { QuestStore } from '../../src/main/quests'
import { all, cleanUp, clock, dbFile, ended, engine, open, raw, rec, T0, tempHome, types } from './helpers'

afterEach(cleanUp)
const inner = (db: unknown) => (db as { db: Db }).db
const count = (home: string, sql: string) => all<{ n: number }>(home, sql)[0]!.n

describe('file swapped under a running app', () => {
  it('S1 deleted while open: does not go on saying it saves', () => {
    const home = tempHome(); const t = clock()
    const db = open(home, { now: t.now })
    db.sync([rec('helper', 'a')]); db.flush()
    for (const s of ['', '-wal', '-shm']) fs.rmSync(dbFile(home) + s, { force: true })
    for (let i = 0; i < 100; i++) { t.pass(1000); db.sync([rec('helper', `b${i}`)]); db.flush() }
    const said = db.status().state
    db.close()
    const kept = fs.existsSync(dbFile(home)) ? count(home, 'SELECT count(*) n FROM attempts') : 0
    expect({ said, kept }).toEqual(kept >= 100 ? { said: 'saving', kept } : { said: 'not-saving', kept })
  })
  it('S2 replaced by another copy (rename) while open: same', () => {
    const home = tempHome(); const t = clock()
    const db = open(home, { now: t.now })
    db.sync([rec('helper', 'a')]); db.flush()
    inner(db).exec(`VACUUM INTO '${home}/copy.db'`)
    fs.renameSync(`${home}/copy.db`, dbFile(home))
    for (let i = 0; i < 100; i++) { t.pass(1000); db.sync([rec('helper', `b${i}`)]); db.flush() }
    const said = db.status().state
    db.close()
    let kept = -1; try { kept = count(home, 'SELECT count(*) n FROM attempts') } catch { /* unreadable */ }
    expect({ said, kept }).toEqual({ said: 'saving', kept: 101 })
  })
  it('S3 truncated to nothing while open: puts aside or says so, never throws', () => {
    const home = tempHome(); const t = clock()
    const db = open(home, { now: t.now })
    db.sync(Array.from({ length: 200 }, (_, i) => rec('helper', `a${i}`))); db.flush()
    inner(db).pragma('wal_checkpoint(TRUNCATE)')
    fs.truncateSync(dbFile(home), 0)
    const board = Array.from({ length: 200 }, (_, i) => rec('helper', `a${i}`, { state: 'done' }))
    for (let i = 0; i < 100; i++) { t.pass(1000); db.sync([...board, rec('helper', `b${i}`)]); db.flush() }
    const said = db.status().state
    db.close()
    let kept = -1; try { kept = count(home, 'SELECT count(*) n FROM attempts') } catch { /* unreadable */ }
    expect({ said, kept }).toEqual({ said: 'saving', kept: 300 })
  })
})

describe('one damaged row', () => {
  const damage = (home: string) => raw(home, (d) => {
    // One flipped byte inside one attempt's JSON: the page is still well formed.
    d.pragma('ignore_check_constraints = ON')
    d.exec("UPDATE attempts SET record = '}' || substr(record, 2) WHERE native_id = 'a3'")
  })
  it('S4 does not stop every other quest from being saved', () => {
    const home = tempHome(); const t = clock()
    let db = open(home, { now: t.now })
    db.sync(Array.from({ length: 10 }, (_, i) => rec('helper', `a${i}`))); db.close()
    damage(home)
    db = open(home, { now: t.now })
    for (let i = 0; i < 20; i++) { t.pass(61_000); db.sync([...Array.from({ length: 10 }, (_, j) => rec('helper', `a${j}`)), rec('helper', `new${i}`)]); db.flush() }
    const s = db.status(); db.close()
    expect({ state: s.state, n: count(home, "SELECT count(*) n FROM attempts WHERE native_id LIKE 'new%'") }).toEqual({ state: 'saving', n: 20 })
  })
  it('S5 does not stop the other helpers from being recovered', () => {
    const home = tempHome()
    const db = open(home); db.sync(Array.from({ length: 10 }, (_, i) => rec('helper', `a${i}`))); db.close()
    damage(home)
    const b = open(home); const got = b.records('helper', { board: true }).length; b.close()
    expect(got).toBeGreaterThanOrEqual(9)
  })
})

describe('what stands now', () => {
  it('S6 a cause that is gone from the board is gone from the database', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const r = rec('helper', 'a')
    db.sync([{ ...r, state: 'lost-contact', cause: 'its record can no longer be read' }]); db.flush(); t.pass(1000)
    const now = ended(r, 'done', T0); db.sync([now]); db.flush()
    expect(db.records('helper')[0]).toMatchObject({ state: 'done', cause: null })
    db.close()
  })
  it('S7 a free text key that turned short reads as it is now', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const r = rec('helper', 'a', { extra: { note: 'x'.repeat(300) } })
    db.sync([r]); db.flush(); t.pass(1000)
    db.sync([{ ...r, extra: { note: 'short' } }]); db.flush()
    expect(db.records('helper')[0]!.extra).toEqual({ note: 'short' }); db.close()
  })
  it('S8 two attempts between two ticks are both kept', () => {
    const home = tempHome(); const db = open(home)
    const r = rec('helper', 'a')
    db.sync([ended(r, 'done', T0)]); db.sync([{ ...r, attemptId: 'uuid:a-2' }]); db.flush()
    expect(db.attempts(questKey(r)).map((a) => a.attemptId)).toEqual([r.attemptId, 'uuid:a-2']); db.close()
  })
  it('S9 an attempt that ran while the disk was full is kept once there is room', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const pages = inner(db).pragma('page_count', { simple: true }) as number
    inner(db).pragma(`max_page_count = ${pages}`)
    const r = rec('helper', 'a')
    const pad = Array.from({ length: 300 }, (_, i) => rec('helper', `p${i}`))
    db.sync([...pad, r]); expect(db.flush()).toBe(false); t.pass(1000)
    db.sync([ended(r, 'failed', T0)]); t.pass(1000)
    db.sync([{ ...r, attemptId: 'uuid:a-2' }])
    inner(db).pragma('max_page_count = 1000000'); t.pass(60_000); expect(db.flush()).toBe(true)
    expect(db.attempts(questKey(r)).map((a) => a.attemptId)).toEqual([r.attemptId, 'uuid:a-2']); db.close()
  })
  it('S10 a reader that loses the attempt id for one look invents no attempt', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const r = rec('helper', 'a')
    for (const x of [r, { ...r, attemptId: null }, r]) { db.sync([x]); db.flush(); t.pass(1000) }
    expect(db.attempts(questKey(r))).toHaveLength(1); db.close()
  })
  it('S11 a time that is not a number is not a new event every second', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    for (let i = 0; i < 60; i++) { db.sync([rec('helper', 'a', { startedAt: NaN })]); db.flush(); t.pass(1000) }
    db.close(); expect(types(home).length).toBeLessThanOrEqual(2)
  })
  it('S12 one busy quest does not mute the same key for every other quest', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const a = rec('helper', 'a'); const b = rec('helper', 'b', { extra: { phase: 'one' } })
    db.sync([b]); db.flush()
    for (let i = 0; i < 25; i++) { t.pass(1000); db.sync([{ ...a, extra: { phase: `p${i}` } }]); db.flush() }
    t.pass(1000); db.sync([{ ...b, extra: { phase: 'two' } }]); db.flush()
    const got = db.records('helper').find((r) => r.nativeId === 'b')!.extra; db.close()
    expect(got).toEqual({ phase: 'two' })
  })
})

describe('the clock', () => {
  it('S13 set back a day during a short lock: saving goes on', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const other = engine()(dbFile(home)); other.exec('BEGIN IMMEDIATE')
    db.sync([rec('helper', 'a')]); expect(db.flush()).toBe(false)
    other.exec('ROLLBACK'); other.close()
    t.pass(-86_400_000)
    for (let i = 0; i < 600; i++) { t.pass(1000); db.flush() }
    const s = db.status(); const n = db.records('helper').length; db.close()
    expect({ state: s.state, n }).toEqual({ state: 'saving', n: 1 })
  })
})

describe('recovery', () => {
  it('S14 what comes back is what was on the board: states, causes, marks', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const store = new QuestStore({ file: null, now: t.now, dropped: (r, c) => db.sync([c && r.attemptId ? { ...r, clearedAttempt: r.attemptId } : r]) })
    const base = rec('helper', '00000000000000aa')
    const list: QuestRecord[] = [
      { ...rec('helper', '00000000000000a1') },
      ended(rec('helper', '00000000000000a2'), 'failed', T0, { cause: 'max_tokens' }),
      ended(rec('helper', '00000000000000a3'), 'failed', T0, { cause: 'max_tokens', clearedAttempt: 'uuid:00000000000000a3-1' }),
      ended(rec('helper', '00000000000000a4'), 'done', T0, { seenAttempt: 'uuid:00000000000000a4-1' }),
      { ...base, state: 'lost-contact', cause: 'its record can no longer be read' },
    ]
    store.settle('sess-1', list, false); db.sync(store.all(), { whole: 'helper' }); db.flush(); t.pass(2000)
    store.settle('sess-1', [{ ...ended(base, 'stopped', T0), cause: null }], false); db.sync(store.all(), { whole: 'helper' }); db.flush()
    db.close()
    const again = open(home, { now: t.now })
    const fresh = new QuestStore({ file: null, now: t.now })
    putBackHelpers(fresh, again.records('helper', { board: true }), again.teardowns()); again.close()
    const by = (s: QuestStore) => Object.fromEntries(s.all().map((r) => [r.nativeId, [r.state, r.cause, r.seenAttempt, r.clearedAttempt, r.endedAt, r.title]]).sort())
    expect(by(fresh)).toEqual(by(store))
  })
})

describe('words', () => {
  it('S15 more than 2,000 quests with nothing to fetch do not hide an older one that has', async () => {
    const home = tempHome(); const now = Date.now()
    const quiet = Array.from({ length: 2_000 }, (_, i) => rec('shell', `q${i}`, { state: 'done', startedAt: now - 60_000, endedAt: now - 1000 }))
    const old = rec('shell', 'old', { state: 'done', startedAt: now - 90_000_000, endedAt: now - 80_000_000 })
    const seed = open(home); seed.sync([old]); seed.flush(); seed.sync(quiet); seed.flush(); seed.close()
    const asked = new Set<string>()
    const log = createQuestLog({ home, off: false, appStartedAt: now, appVersion: 't', saveWords: () => true, settled: () => false, helpers: () => ({ records: [], whole: false }), featureRecords: () => [], teardowns: () => [], folderOf: () => null, savedRecords: () => null, onStatus: () => {}, texts: async (r) => { asked.add(r.nativeId); return r.nativeId === 'old' ? { prompt: null, result: 'kept' } : null } })
    const real = Date.now; let shift = 0; Date.now = () => real() + shift
    try { for (let i = 0; i < 4_100; i++) { shift += 1000; await log.fetchTexts() } } finally { Date.now = real; log.close() }
    expect({ asked: asked.size, old: asked.has('old') }).toEqual({ asked: 2_001, old: true })
  }, 120_000)
  it('S16 erased words stay erased on a later attempt too', () => {
    const home = tempHome(); const t = clock(); const db = open(home, { now: t.now })
    const r = rec('helper', 'a', { title: 'CANARYERASE' })
    db.sync([r]); db.flush(); db.erase({ key: questKey(r) }); t.pass(1000)
    db.sync([{ ...r, attemptId: 'uuid:a-2' }]); db.flush()
    const hits = db.search('CANARYERASE').length; db.close(); expect(hits).toBe(0)
  })
})

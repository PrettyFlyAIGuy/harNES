/** The parts that keep a promise when something goes wrong: the queue and its file, the file's identity, damage to one quest and to a page. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { questKey, type QuestRecord } from '@core/quests'
import type { Db, Engine } from '../../src/main/questDb/engine'
import type { QuestDb } from '../../src/main/questDb/store'
import { all, cleanUp, clock, dbFile, ended, engine, open, raw, rec, T0, tempHome, types } from './helpers'

afterEach(cleanUp)
const inner = (db: QuestDb) => (db as unknown as { db: Db }).db
const folder = (home: string) => fs.readdirSync(path.dirname(dbFile(home))).sort()
const waiting = (home: string) => path.join(path.dirname(dbFile(home)), 'waiting.jsonl')
const noEngine = (): Engine => { throw new Error('will not load') }
const names = (db: QuestDb) => db.records('helper').map((r) => r.nativeId).sort()
const sound = (home: string) => expect(all(home, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])

describe('what could not be written', () => {
  const a = rec('helper', 'a')

  it('and then harNES quit: the next run has all of it, in order, with its own times, though the board let it go', () => {
    const home = tempHome()
    const t = clock()
    const db = open(home, { now: t.now, engine: noEngine })
    db.sync([a], { whole: 'helper' })
    t.pass(1_000)
    db.sync([ended(a, 'failed', T0)])
    t.pass(1_000)
    db.sync([{ ...a, attemptId: 'uuid:a-2' }])
    db.close()
    expect(fs.statSync(waiting(home)).mode & 0o777).toBe(0o600)
    t.pass(86_400_000)
    const next = open(home, { now: t.now })
    expect(next.flush()).toBe(true)
    expect(next.attempts(questKey(a)).map((x) => [x.attemptId, x.record.state])).toEqual([['uuid:a-1', 'failed'], ['uuid:a-2', 'working']])
    next.close()
    expect(fs.existsSync(waiting(home))).toBe(false)
    expect(all(home, 'SELECT observed_at FROM events WHERE quest_key IS NOT NULL ORDER BY seq').map((r) => (r['observed_at'] as number) - T0)).toEqual([0, 1_000, 2_000, 2_000])
  })

  it('is taken in once, though the run that took it in died before removing the file', () => {
    const home = tempHome()
    const off = open(home, { engine: noEngine })
    for (const r of [a, { ...a, state: 'lost-contact' as const }, a, ended(a, 'done', T0)]) off.sync([r])
    off.close()
    const left = fs.readFileSync(waiting(home))
    const one = open(home)
    one.flush()
    one.close()
    const n = types(home).length
    fs.writeFileSync(waiting(home), left)
    const two = open(home)
    two.flush()
    expect(two.attempts(questKey(a))[0]!.record.state).toBe('done')
    two.close()
    expect(types(home)).toHaveLength(n)
    expect(fs.existsSync(waiting(home))).toBe(false)
  })

  it('goes on waiting over many runs without a database, and grows only by what is new', () => {
    const home = tempHome()
    for (let i = 0; i < 5; i++) {
      const off = open(home, { engine: noEngine })
      off.sync([a, rec('helper', `n${i}`)])
      off.flush()
      off.sync([a, rec('helper', `n${i}`)])
      off.close()
    }
    expect(fs.readFileSync(waiting(home), 'utf8').trim().split('\n')).toHaveLength(6)
    const db = open(home)
    db.flush()
    expect(names(db)).toEqual(['a', 'n0', 'n1', 'n2', 'n3', 'n4'])
    db.close()
  })

  it('cut short or damaged in its file: the rest goes in, the file is kept, and the owner is told', () => {
    const home = tempHome()
    const off = open(home, { engine: noEngine })
    off.sync(['a', 'b', 'c', 'd'].map((x) => rec('helper', x)))
    off.close()
    const lines = fs.readFileSync(waiting(home), 'utf8').split('\n')
    fs.writeFileSync(waiting(home), [lines[0], `${lines[1]!.slice(0, 40)}\u0000`, lines[2], lines[3]!.slice(0, 200)].join('\n'))
    const db = open(home)
    db.flush()
    expect(names(db)).toEqual(['a', 'c'])
    expect(db.status().message).toMatch(/could not be read\. They were kept as waiting\.unreadable/)
    db.close()
    expect(folder(home).filter((f) => f.startsWith('waiting'))).toEqual([expect.stringMatching(/^waiting\.unreadable/)])
  })

  it('holds no words with the setting off', () => {
    const home = tempHome()
    const off = open(home, { engine: noEngine, words: false })
    off.sync([rec('shell', 'x', { title: 'CANARY one', cause: 'CANARY', extra: { command: 'CANARY', note: 'said CANARY' } })])
    off.close()
    expect(fs.readFileSync(waiting(home), 'utf8')).not.toContain('CANARY')
  })

  it('because another program held the file until harNES quit', () => {
    const home = tempHome()
    const db = open(home)
    const other = engine()(dbFile(home))
    other.exec('BEGIN IMMEDIATE')
    db.sync([a])
    db.flush()
    db.sync([ended(a, 'failed', T0)])
    db.close()
    other.exec('ROLLBACK')
    other.close()
    const next = open(home)
    next.flush()
    expect(next.records('helper')[0]).toMatchObject({ state: 'failed' })
    next.close()
  }, 20_000)

  it('of a quest seen to end by an earlier run is not then called unknown', () => {
    const home = tempHome()
    const one = open(home)
    one.sync([a])
    one.close()
    const off = open(home, { engine: noEngine })
    off.sync([ended(a, 'done', T0)])
    off.close()
    const next = open(home)
    expect(next.flush()).toBe(true)
    expect(next.stillOpen()).toEqual([])
    next.close()
  })
})

describe('a long outage', () => {
  it('keeps every attempt, if not every step of each', () => {
    const home = tempHome()
    const db = open(home, { engine: noEngine })
    for (let i = 0; i < 21_000; i++) db.sync([rec('helper', `h${i % 30}`, { attemptId: `uuid:${i % 30}-${Math.floor(i / 3_000)}`, state: i % 2 ? 'working' : 'idle', endedAt: i })])
    db.close()
    const next = open(home)
    while (!next.flush());
    for (let k = 0; k < 30; k++) expect(next.attempts(`helper||sess-1|h${k}`)).toHaveLength(7)
    next.close()
  }, 60_000)
})

describe('the file under a running harNES', () => {
  const fill = (db: QuestDb, tag: string, n: number) => { db.sync(Array.from({ length: n }, (_, i) => rec('helper', `${tag}${String(i).padStart(3, '0')}`))); expect(db.flush()).toBe(true) }

  it.each([['moved into its place', false], ['copied over it', true]])("replaced by another Mac's good copy, %s: that copy is used, and nothing of it is spoiled", (_how, inPlace) => {
    const other = tempHome()
    const theirs = open(other)
    fill(theirs, 'theirs', 200)
    theirs.close()
    const home = tempHome()
    const db = open(home)
    fill(db, 'mine', 120)
    if (inPlace) fs.copyFileSync(dbFile(other), dbFile(home))
    else { fs.copyFileSync(dbFile(other), `${home}/in.db`); fs.renameSync(`${home}/in.db`, dbFile(home)) }
    db.sync([rec('helper', 'after')])
    expect(db.flush()).toBe(true)
    db.sync(Array.from({ length: 120 }, (_, i) => rec('helper', `mine${String(i).padStart(3, '0')}`)))
    expect(db.flush()).toBe(true)
    const got = names(db)
    expect(got.filter((x) => x.startsWith('theirs'))).toHaveLength(200)
    expect(got.filter((x) => x.startsWith('mine'))).toHaveLength(120)
    expect(got).toContain('after')
    db.close()
    sound(home)
    // What was beside it is kept, not read and not thrown away.
    expect(folder(home).some((f) => /leftover.*-wal$/.test(f))).toBe(true)
  })

  it("after a crash, a good copy put beside the old -wal is not spoiled by it", () => {
    const other = tempHome()
    const theirs = open(other)
    fill(theirs, 'theirs', 200)
    theirs.close()
    const home = tempHome()
    const db = open(home)
    fill(db, 'mine', 50)
    const wal = fs.readFileSync(`${dbFile(home)}-wal`)
    const again = tempHome()
    fs.mkdirSync(path.dirname(dbFile(again)))
    fs.copyFileSync(dbFile(other), dbFile(again))
    fs.writeFileSync(`${dbFile(again)}-wal`, wal)
    db.close()
    const next = open(again)
    expect(names(next)).toHaveLength(200)
    expect(next.status().message).toMatch(/did not belong to it/)
    next.close()
    sound(again)
    expect(folder(again).filter((f) => /leftover.*-wal$/.test(f)).map((f) => fs.readFileSync(path.join(path.dirname(dbFile(again)), f)).equals(wal))).toEqual([true])
  })

  it('folded by another program: nothing is lost and nothing is said', () => {
    const home = tempHome()
    const db = open(home)
    fill(db, 'a', 50)
    raw(home, (d) => void d.pragma('wal_checkpoint(TRUNCATE)'))
    fill(db, 'b', 50)
    expect(names(db)).toHaveLength(100)
    expect(db.status()).toMatchObject({ state: 'saving', message: null })
    db.close()
    expect(folder(home).filter((f) => /leftover|unreadable/.test(f))).toEqual([])
    sound(home)
  })

  it('deleted by the owner: what was in it does not come back, only the board', () => {
    const home = tempHome()
    const db = open(home)
    fill(db, 'gone', 20)
    db.sync([], { whole: 'helper' })
    db.flush()
    fs.rmSync(path.dirname(dbFile(home)), { recursive: true })
    db.sync([rec('helper', 'here')])
    expect(db.flush()).toBe(true)
    db.sync([rec('helper', 'here')])
    db.flush()
    expect(names(db)).toEqual(['here'])
    expect(db.status().message).toMatch(/was gone\. A new one was started with the quests on the board/)
    db.close()
  })
})

describe('damage', () => {
  const key = 'helper||sess-1|a3'
  const ten = Array.from({ length: 10 }, (_, i) => rec('helper', `a${i}`, { title: `Job ${i}` }))
  const flip = (home: string, sql: string) => raw(home, (d) => { d.pragma('ignore_check_constraints = ON'); d.exec('DROP TRIGGER events_no_update'); d.exec(sql); d.exec("CREATE TRIGGER events_no_update BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT, 'events are permanent'); END") })
  const made = () => { const home = tempHome(); const db = open(home); db.sync(ten); db.flush(); db.sync([ended(ten[3]!, 'failed', T0, { cause: 'exit 1' })]); db.close(); return home }

  it('to a quest where the JSON still reads: noticed, and put right from its events, words and all', () => {
    const home = made()
    flip(home, `UPDATE attempts SET record = replace(record, '"failed"', '"done__"'), state = 'done' WHERE quest_key = '${key}'`)
    const db = open(home)
    expect(db.records('helper').find((r) => r.nativeId === 'a3')).toMatchObject({ state: 'failed', cause: 'exit 1', title: 'Job 3' })
    expect(db.status().message).toBeNull()
    db.close()
  })

  it('to a quest whose attempts are gone altogether: worked out from its events', () => {
    const home = made()
    flip(home, `DELETE FROM attempts WHERE quest_key = '${key}'`)
    const db = open(home)
    db.sync([{ ...ended(ten[3]!, 'failed', T0, { cause: 'exit 1' }), seenAttempt: 'uuid:a3-1' }])
    expect(db.flush()).toBe(true)
    expect(db.attempts(key)).toHaveLength(1)
    expect(db.history(key).map((e) => e.type)).toEqual(['quest.found', 'quest.state', 'quest.repaired', 'receipt.seen'])
    db.close()
  })

  it('to a quest and its events both: named, kept as far as it reads, and everything goes on being saved', () => {
    const home = made()
    flip(home, `UPDATE events SET data = replace(data, 'working', 'worked!') WHERE quest_key = '${key}' AND type = 'quest.found'; UPDATE attempts SET record = '}' WHERE quest_key = '${key}'`)
    const db = open(home)
    db.sync([ended(ten[3]!, 'failed', T0, { cause: 'exit 1' }), rec('helper', 'new')])
    expect(db.flush()).toBe(true)
    expect(names(db)).toHaveLength(11)
    expect(db.records('helper').find((r) => r.nativeId === 'a3')).toMatchObject({ state: 'failed', cause: 'exit 1' })
    expect(db.status()).toMatchObject({ state: 'saving', message: expect.stringContaining('“Job 3”') })
    db.close()
  })

  it('to words only: that text is not shown as if it were right, and is saved again from the board', () => {
    const home = made()
    raw(home, (d) => { d.exec('DROP TRIGGER texts_only_erase'); d.exec("UPDATE texts SET body = 'Jub 3' WHERE body = 'Job 3'") })
    const db = open(home)
    expect(db.records('helper').find((r) => r.nativeId === 'a3')!.title).toBeNull()
    expect(db.status().message).toMatch(/one quest was damaged/)
    db.sync([ended(ten[3]!, 'failed', T0, { cause: 'exit 1' })])
    db.flush()
    expect(db.records('helper').find((r) => r.nativeId === 'a3')!.title).toBe('Job 3')
    db.close()
  })

  it('anywhere in the file, one byte at a time: never thrown, never wrong in silence, never another quest lost', () => {
    const home = tempHome()
    const db = open(home)
    const many = Array.from({ length: 60 }, (_, i) => rec('helper', `q${String(i).padStart(2, '0')}`, { title: `Job ${i}`, state: i % 3 ? 'done' : 'failed', endedAt: T0 + i }))
    db.sync(many)
    db.close()
    const good = fs.readFileSync(dbFile(home))
    const truth = new Map(many.map((r) => [r.nativeId, r.state]))
    let seed = 11
    const next = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const tally = { unharmed: 0, told: 0 }
    for (let i = 0; i < 150; i++) {
      const h = tempHome()
      fs.mkdirSync(path.dirname(dbFile(h)))
      const bytes = Buffer.from(good)
      const at = Math.floor(next() * bytes.length)
      bytes[at] = bytes[at]! ^ (1 << Math.floor(next() * 8))
      fs.writeFileSync(dbFile(h), bytes)
      const d = open(h)
      const board: QuestRecord[] = [...many, rec('helper', 'new')]
      for (let k = 0; k < 3; k++) { d.sync(board); d.flush() }
      const got = new Map(d.records('helper').map((r) => [r.nativeId, r.state]))
      const s = d.status()
      d.close()
      // With the board there to say it again, every quest is there and right.
      expect([at, s.state, s.problem, got.size]).toEqual([at, 'saving', null, 61])
      for (const [id, state] of truth) expect([at, id, got.get(id)]).toEqual([at, id, state])
      if (s.message) tally.told += 1
      else tally.unharmed += 1
      cleanOne(h)
    }
    expect(tally.unharmed + tally.told).toBe(150)
  }, 240_000)

  it('to one page of a long history, with nothing on the board: the rest of it is carried over', () => {
    const home = tempHome()
    const db = open(home)
    for (let i = 0; i < 40; i++) { db.sync(Array.from({ length: 25 }, (_, k) => rec('helper', `h${i}-${k}`))); db.flush() }
    db.close()
    const size = fs.statSync(dbFile(home)).size
    const fd = fs.openSync(dbFile(home), 'r+')
    fs.writeSync(fd, Buffer.alloc(4_096, 0x5a), 0, 4_096, Math.floor(size / 2 / 4_096) * 4_096)
    fs.closeSync(fd)
    const next = open(home)
    next.sync([rec('helper', 'new')])
    for (let i = 0; i < 3; i++) next.flush()
    expect(next.status().message).toMatch(/went into a new file/)
    const kept = next.records('helper').length
    expect(kept).toBeGreaterThan(900)
    next.close()
    sound(home)
  })
})
const cleanOne = (h: string) => fs.rmSync(h, { recursive: true, force: true })

describe('a key that moves on every look', () => {
  it('is quiet for that quest only, and its last value is written at the last look', () => {
    const home = tempHome()
    const db = open(home)
    const a = rec('helper', 'a')
    for (let i = 0; i <= 60; i++) { db.sync([{ ...a, extra: { beat: i } }]); db.flush() }
    db.sayAll()
    db.sync([{ ...a, extra: { beat: 60 } }])
    db.close()
    const next = open(home)
    expect(next.records('helper')[0]!.extra).toEqual({ beat: 60 })
    next.close()
    expect(types(home).length).toBeLessThan(25)
  })
})

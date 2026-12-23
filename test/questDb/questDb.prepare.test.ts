/** Getting the database ready (prepare.ts): stopped anywhere it is begun again, and until it is done what was there is still there. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db, Engine, Stmt } from '../../src/main/questDb/engine'
import { prepare, type Job, type Prepared } from '../../src/main/questDb/prepare'
import { QuestDb, type QuestDbStatus } from '../../src/main/questDb/store'
import { all, cleanUp, clock, dbFile, engine, ended, open, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)

const dir = (home: string) => path.dirname(dbFile(home))
const folder = (home: string) => fs.readdirSync(dir(home)).sort()
const asides = (home: string) => folder(home).filter((f) => /unreadable-.*\.db$/.test(f))
const many = (tag: string, n: number) => Array.from({ length: n }, (_, i) => rec('helper', `${tag}${i}`, { title: `Job ${i}` }))
const names = (db: QuestDb) => db.records('helper').map((r) => r.nativeId)
const tools = (e: Engine = engine()) => ({ engine: e, legacy: () => [] })
const job = (home: string, over: Partial<Job> = {}): Job => ({ file: dbFile(home), now: T0, run: 'r', words: true, last: null, damaged: false, ...over })

/** A database with one page gone from the middle. */
function damaged(n = 300): { home: string; bytes: Buffer } {
  const home = tempHome()
  const db = open(home)
  for (let i = 0; i < n; i += 50) { db.sync(many(`a${i}-`, 50)); db.flush() }
  db.close()
  const fd = fs.openSync(dbFile(home), 'r+')
  fs.writeSync(fd, Buffer.alloc(4_096, 0x5a), 0, 4_096, Math.floor(fs.fstatSync(fd).size / 2 / 4_096) * 4_096)
  fs.closeSync(fd)
  return { home, bytes: fs.readFileSync(dbFile(home)) }
}

describe('a repair', () => {
  it('stopped at any statement leaves the damaged file where it was, and the next start does all of it', () => {
    const { home, bytes } = damaged(100)
    const whole = tempHome()
    fs.mkdirSync(dir(whole))
    fs.writeFileSync(dbFile(whole), bytes)
    const count = { n: 0 }
    const dying = (at: number): Engine => (file, o) => {
      const step = <T,>(fn: () => T): T => { if (++count.n >= at) throw Object.assign(new Error('stopped here'), { code: 'SQLITE_IOERR' }); return fn() }
      const real = step(() => engine()(file, o))
      const wrap = (s: Stmt): Stmt => ({ run: (...a) => step(() => s.run(...a)), get: (...a) => step(() => s.get(...a)), all: (...a) => step(() => s.all(...a)), iterate: (...a) => s.iterate(...a) })
      return new Proxy(real, { get: (t, k) => k === 'prepare' ? (q: string) => wrap(t.prepare(q)) : k === 'exec' ? (q: string) => step(() => t.exec(q)) : ((v) => typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v)(Reflect.get(t, k, t) as unknown) }) as Db
    }
    prepare(job(whole), tools(dying(Infinity)))
    const total = count.n
    expect(total).toBeGreaterThan(300)
    for (let at = 1; at <= total; at += Math.max(1, Math.floor(total / 60))) {
      count.n = 0
      try { prepare(job(home), tools(dying(at))) } catch { /* stopped */ }
      if (asides(home).length) break // Past the rename: it was done.
      expect(fs.readFileSync(dbFile(home)).equals(bytes)).toBe(true)
    }
    const db = open(home)
    expect(names(db).length).toBeGreaterThan(60)
    expect(db.status().message).toMatch(/were damaged/)
    db.close()
    expect(asides(home)).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir(home), asides(home)[0]!)).equals(bytes)).toBe(true)
    expect(folder(home).filter((f) => f.startsWith('building') || f.startsWith('.look'))).toEqual([])
  }, 120_000)

  it('killed between giving the damaged file its other name and putting the new one in: begun again, with one copy kept', () => {
    const { home, bytes } = damaged()
    fs.linkSync(dbFile(home), path.join(dir(home), 'quests.unreadable-20261221T000000Z.db'))
    fs.writeFileSync(path.join(dir(home), 'building-999999.db'), 'half')
    const db = open(home)
    expect(names(db).length).toBeGreaterThan(200)
    db.close()
    expect(asides(home).map((f) => fs.readFileSync(path.join(dir(home), f)).equals(bytes))).toEqual([true])
    expect(folder(home).filter((f) => f.startsWith('building'))).toEqual([])
  })

  it('killed after that, before the old -wal was removed: the old -wal is not read into the new one', () => {
    const old = tempHome()
    const a = open(old)
    a.sync(many('old', 30))
    a.flush()
    const wal = fs.readFileSync(`${dbFile(old)}-wal`)
    a.close()
    const home = tempHome()
    const b = open(home)
    b.sync(many('new', 80))
    b.close()
    fs.writeFileSync(`${dbFile(home)}-wal`, wal)
    const db = open(home)
    expect(names(db).filter((x) => x.startsWith('new'))).toHaveLength(80)
    expect(names(db).filter((x) => x.startsWith('old'))).toEqual([])
    db.close()
  })
})

describe('done elsewhere', () => {
  /** Prepared when the test says so, as a worker would be. */
  const later = () => {
    let go: () => void = () => {}
    const gate = new Promise<void>((r) => { go = r })
    const stopped = { yes: false }
    return { go: async () => { go(); await new Promise((r) => setTimeout(r, 20)) }, stopped, elsewhere: {
      prepare: async (j: Job, repairing: () => void): Promise<Prepared> => { repairing(); await gate; return prepare(j, tools()) },
      inspect: async () => null, stop: () => void (stopped.yes = true) } }
  }

  it('the board goes on meanwhile: changes wait, it is said, and they go in after', async () => {
    const { home } = damaged()
    const w = later()
    const said: QuestDbStatus[] = []
    const db = new QuestDb({ file: dbFile(home), engine, elsewhere: w.elsewhere, slice: 12, onStatus: (s) => said.push(s) })
    const r = rec('helper', 'during')
    db.sync([r])
    expect(db.flush()).toBe(false)
    db.sync([ended(r, 'failed', T0)])
    db.sync([{ ...r, attemptId: 'uuid:during-2' }])
    expect(said.at(-1)?.message).toMatch(/Repairing the quest history/)
    await w.go()
    for (let i = 0; i < 50 && !db.flush(); i++);
    expect(db.attempts('helper||sess-1|during').map((a) => a.record.state)).toEqual(['failed', 'working'])
    expect(names(db).length).toBeGreaterThan(200)
    expect(db.status().message).toMatch(/were damaged/)
    db.close()
  })

  it('harNES quits in the middle: it is stopped, what waited is kept, and the next start has everything', () => {
    const { home, bytes } = damaged()
    const w = later()
    const db = new QuestDb({ file: dbFile(home), engine, elsewhere: w.elsewhere })
    db.sync([rec('helper', 'during')])
    db.close()
    expect(w.stopped.yes).toBe(true)
    expect(fs.readFileSync(dbFile(home)).equals(bytes)).toBe(true)
    const next = open(home)
    next.flush()
    expect(names(next)).toContain('during')
    expect(names(next).length).toBeGreaterThan(200)
    next.close()
  })
})

describe('a database that is not where harNES left it', () => {
  const filled = () => {
    const home = tempHome()
    const db = open(home)
    db.sync(many('first', 10))
    db.close()
    const early = fs.readFileSync(dbFile(home))
    return { home, early }
  }

  it('an older copy put back while harNES was closed: used, and said to be older', () => {
    const { home, early } = filled()
    const db = open(home)
    db.sync(many('second', 10))
    db.close()
    fs.writeFileSync(dbFile(home), early)
    const next = open(home)
    expect(next.status()).toMatchObject({ state: 'saving', message: expect.stringMatching(/older copy than the one harNES last saved: \d+ later changes/) })
    expect(names(next)).toHaveLength(10)
    next.close()
    expect(all<{ data: string }>(home, "SELECT data FROM events WHERE type = 'db.older'").map((e) => JSON.parse(e.data))).toEqual([{ at: expect.any(Number), had: expect.any(Number), behind: expect.any(Number) }])
    const after = open(home)
    expect(after.status().message).toBeNull()
    after.close()
  })

  it.each([['what came since is still beside it: nothing is lost, and nothing is said', false], ['what came since went with it: said, and the board goes into it', true]])('an older copy written over it while harNES runs, and %s', (_name, folded) => {
    const { home, early } = filled()
    const t = clock()
    const db = open(home, { now: t.now })
    db.sync(many('second', 100).slice(0, 60))
    db.flush()
    db.sync(many('second', 100).slice(60))
    db.flush()
    if (folded) {
      const inner = db as unknown as { walDirty: boolean; foldWal(): void }
      inner.walDirty = true
      inner.foldWal()
    }
    fs.writeFileSync(dbFile(home), early)
    db.sync([rec('helper', 'after')])
    db.flush()
    // Before the board says it all again: the last write is made again by itself, the one before it was in the file.
    expect(names(db)).toHaveLength(folded ? 51 : 111)
    if (folded) expect(db.status().message).toMatch(/older copy than the one harNES last saved/)
    else expect(db.status().message).toBeNull()
    db.sync(many('second', 100))
    expect(db.flush()).toBe(true)
    expect(names(db)).toHaveLength(111)
    db.close()
    expect(all(home, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
  })

  it('one set aside whose history is not in this one: the owner is told where it is; one that was taken in is not mentioned', () => {
    const { home } = damaged()
    open(home).close()
    const kept = asides(home)
    const quiet = open(home)
    expect(quiet.status().message).toBeNull()
    quiet.close()
    fs.renameSync(path.join(dir(home), kept[0]!), path.join(dir(home), 'quests.unreadable-20250101T000000Z.db'))
    const db = open(home)
    expect(db.status().message).toContain(path.join(dir(home), 'quests.unreadable-20250101T000000Z.db'))
    db.close()
  })
})

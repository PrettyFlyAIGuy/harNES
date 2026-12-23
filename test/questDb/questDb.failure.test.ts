import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db, Engine } from '../../src/main/questDb/engine'
import type { QuestDbStatus } from '../../src/main/questDb/store'
import { all, cleanUp, clock, dbFile, engine, open, raw, rec, tempHome, types } from './helpers'

afterEach(cleanUp)

const folder = (home: string) => fs.readdirSync(path.dirname(dbFile(home))).sort()
/** The app's own connection, to put it in a state a test needs. */
const inner = (db: unknown) => (db as { db: Db }).db

describe('a database that cannot be read', () => {
  it('is put aside whole and never written over, and a new one is filled from the older files', () => {
    const home = tempHome()
    fs.mkdirSync(path.dirname(dbFile(home)))
    const junk = Buffer.from('this was never a database, but somebody may want it back'.repeat(100))
    fs.writeFileSync(dbFile(home), junk)
    fs.writeFileSync(`${dbFile(home)}-wal`, 'its wal')
    const said: QuestDbStatus[] = []
    const db = open(home, { onStatus: (s) => said.push(s), legacy: () => [{ name: 'quests.json', state: 'read', records: [rec('helper', 'old')], left: 0 }] })
    const aside = folder(home).filter((f) => f.includes('unreadable'))
    expect(aside).toHaveLength(2)
    expect(fs.readFileSync(path.join(path.dirname(dbFile(home)), aside.find((f) => f.endsWith('.db'))!))).toEqual(junk)
    expect(db.status()).toMatchObject({ state: 'saving', message: expect.stringContaining('could not be read') })
    expect(said.at(-1)?.message).toContain(aside.find((f) => f.endsWith('.db')))
    expect(db.records('helper').map((r) => r.nativeId)).toEqual(['old'])
    db.close()
  })

  it('whose main file is empty while its -wal is not, loses neither', () => {
    const home = tempHome()
    fs.mkdirSync(path.dirname(dbFile(home)))
    fs.writeFileSync(dbFile(home), '')
    fs.writeFileSync(`${dbFile(home)}-wal`, 'the latest quests')
    const db = open(home)
    const wal = folder(home).find((f) => /unreadable.*-wal$/.test(f))!
    expect(fs.readFileSync(path.join(path.dirname(dbFile(home)), wal), 'utf8')).toBe('the latest quests')
    db.close()
  })

  it('found damaged while running, is put aside, and the board is saved to a new one', () => {
    const home = tempHome()
    const db = open(home)
    db.sync(Array.from({ length: 400 }, (_, i) => rec('helper', `a${i}`)))
    db.flush()
    inner(db).pragma('wal_checkpoint(TRUNCATE)')
    const size = fs.statSync(dbFile(home)).size
    const fd = fs.openSync(dbFile(home), 'r+')
    // Every page but the first few: whatever it reads next is damaged.
    fs.writeSync(fd, Buffer.alloc(size - 8_192, 0x5a), 0, size - 8_192, 8_192)
    fs.closeSync(fd)
    inner(db).pragma('cache_size = 0')
    inner(db).exec('PRAGMA shrink_memory')
    const board = Array.from({ length: 400 }, (_, i) => rec('helper', `a${i}`, { state: 'done' }))
    for (let i = 0; i < 3; i++) {
      db.sync(board)
      db.flush()
    }
    expect(folder(home).some((f) => f.includes('unreadable'))).toBe(true)
    expect(db.status().state).toBe('saving')
    expect(db.records('helper')).toHaveLength(400)
    db.close()
  })

  it('from a newer harNES is left exactly as it is, and harNES says so', () => {
    const home = tempHome()
    const first = open(home)
    first.sync([rec('helper', 'a')])
    first.close()
    raw(home, (d) => void d.exec("UPDATE meta SET value = '99' WHERE key = 'version'; PRAGMA user_version = 99"))
    const before = fs.readFileSync(dbFile(home))
    const db = open(home)
    db.sync([rec('helper', 'b')])
    expect(db.flush()).toBe(false)
    expect(db.status()).toMatchObject({ state: 'not-saving', problem: 'newer', message: 'Quests are not being saved: they were last saved by a newer version of harNES. New ones are kept in a waiting file and go in once it can be used.' })
    db.close()
    expect(fs.readFileSync(dbFile(home))).toEqual(before)
    expect(folder(home).filter((f) => f.includes('unreadable'))).toEqual([])
  })

  it("is not somebody else's: another program's database is put aside, not added to", () => {
    const home = tempHome()
    fs.mkdirSync(path.dirname(dbFile(home)))
    raw(home, (d) => void d.exec("CREATE TABLE notes(t); INSERT INTO notes VALUES ('mine')"))
    const db = open(home)
    db.close()
    const kept = folder(home).find((f) => /unreadable.*\.db$/.test(f))!
    const other = engine()(path.join(path.dirname(dbFile(home)), kept))
    expect(other.prepare('SELECT t FROM notes').get()).toEqual({ t: 'mine' })
    other.close()
  })

  it('that is a link to somewhere else is not followed', () => {
    const home = tempHome()
    fs.mkdirSync(path.dirname(dbFile(home)))
    const target = path.join(home, 'elsewhere')
    fs.writeFileSync(target, 'precious')
    fs.symlinkSync(target, dbFile(home))
    const db = open(home)
    expect(db.status()).toMatchObject({ state: 'not-saving', problem: 'unsafe' })
    db.close()
    expect(fs.readFileSync(target, 'utf8')).toBe('precious')
  })
})

describe('a database that cannot be written', () => {
  it('held by another program: the board waits briefly, nothing is lost, and it says so after ten seconds', () => {
    const home = tempHome()
    const t = clock()
    const db = open(home, { now: t.now })
    const other = engine()(dbFile(home))
    other.exec('BEGIN IMMEDIATE')
    db.sync([rec('helper', 'a')])
    const from = performance.now()
    expect(db.flush()).toBe(false)
    expect(performance.now() - from).toBeLessThan(1_000)
    expect(db.status().state).toBe('saving')
    t.pass(11_000)
    db.sync([rec('helper', 'b')])
    expect(db.flush()).toBe(false)
    expect(db.status()).toMatchObject({ state: 'not-saving', problem: 'locked' })
    other.exec('ROLLBACK')
    other.close()
    t.pass(60_000)
    expect(db.flush()).toBe(true)
    expect(db.status()).toMatchObject({ state: 'saving', message: null })
    db.close()
    expect(types(home)).toEqual(['quest.found', 'quest.found'])
  })

  it('on a full disk: says so, keeps working, and writes it all once there is room', () => {
    const home = tempHome()
    const t = clock()
    const said: QuestDbStatus[] = []
    const db = open(home, { now: t.now, onStatus: (s) => said.push(s) })
    const pages = inner(db).pragma('page_count', { simple: true }) as number
    inner(db).pragma(`max_page_count = ${pages + 3}`)
    const many = Array.from({ length: 300 }, (_, i) => rec('helper', `a${i}`, { seenAttempt: `uuid:a${i}-1` }))
    const key = 'helper||sess-1|a7'
    db.sync(many)
    db.words({ key, attempt: null, role: 'result', text: 'kept for later' })
    expect(db.flush()).toBe(false)
    expect(db.status()).toMatchObject({ state: 'not-saving', problem: 'disk-full', message: expect.stringContaining('Quests are not being saved: the disk is full.') })
    expect(said.at(-1)?.problem).toBe('disk-full')
    // Not tried again at once: a full disk must not stall every tick.
    expect(db.flush()).toBe(false)
    inner(db).pragma('max_page_count = 1000000')
    t.pass(60_000)
    expect(db.flush()).toBe(true)
    expect(said.at(-1)).toMatchObject({ state: 'saving', message: null })
    expect(db.records('helper')).toHaveLength(300)
    expect(db.search('later')).toHaveLength(1)
    db.close()
    expect(types(home).filter((x) => x === 'quest.found')).toHaveLength(300)
  })

  it('in a folder that cannot be written to: says so, and saves once it can', () => {
    const home = path.join(tempHome(), 'h')
    fs.mkdirSync(home)
    fs.chmodSync(home, 0o500)
    const t = clock()
    const db = open(home, { now: t.now })
    try {
      db.sync([rec('helper', 'a')])
      expect(db.flush()).toBe(false)
      expect(db.status()).toMatchObject({ state: 'not-saving', problem: 'read-only' })
    } finally {
      fs.chmodSync(home, 0o700)
    }
    t.pass(60_000)
    db.sync([rec('helper', 'a')])
    expect(db.flush()).toBe(true)
    db.close()
    expect(types(home)).toEqual(['quest.found'])
  })

  it('without the native module: harNES runs as before and says so', () => {
    const home = tempHome()
    const db = open(home, { engine: (): Engine => { throw new Error('dlopen failed') } })
    db.sync([rec('helper', 'a')])
    expect(db.flush()).toBe(false)
    expect(db.records('helper')).toEqual([])
    expect(db.erase('all').ok).toBe(false)
    expect(db.status()).toMatchObject({ state: 'not-saving', problem: 'engine', message: expect.stringContaining('Quests are not being saved: its database could not be loaded.') })
    db.close()
    expect(fs.existsSync(dbFile(home))).toBe(false)
  })

  it('wanted by a second harNES at the same time: that one waits and says so, and what it saw goes in once the first is gone', () => {
    const home = tempHome()
    const t = clock()
    const a = open(home, { now: t.now })
    const b = open(home, { now: t.now })
    const r = rec('helper', 'a')
    a.sync([r])
    expect(a.flush()).toBe(true)
    b.sync([{ ...r }, rec('helper', 'b')])
    expect(b.flush()).toBe(false)
    t.pass(61_000)
    b.flush()
    expect(b.status()).toMatchObject({ state: 'not-saving', problem: 'locked', message: expect.stringMatching(/another harNES/) })
    a.sync([{ ...r, state: 'done' }])
    expect(a.flush()).toBe(true)
    a.close()
    b.sync([{ ...r, state: 'done' }, rec('helper', 'b')])
    t.pass(61_000)
    expect(b.flush()).toBe(true)
    b.close()
    expect(all(home, 'SELECT native_id AS id, state FROM attempts ORDER BY 1')).toEqual([{ id: 'a', state: 'done' }, { id: 'b', state: 'working' }])
    expect(types(home).filter((x) => x === 'quest.found')).toHaveLength(2)
  })

  it('a second harNES that quits before the first: what it saw waits in the file, which the first does not remove', () => {
    const home = tempHome()
    const a = open(home)
    const b = open(home)
    b.sync([rec('helper', 'b')])
    b.close()
    a.sync([rec('helper', 'a')])
    a.flush()
    a.close()
    const next = open(home)
    next.flush()
    expect(next.records('helper').map((r) => r.nativeId).sort()).toEqual(['a', 'b'])
    next.close()
  })
})

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanRecord, questKey, type QuestRecord } from '@core/quests'
import { all, cleanUp, clock, dbFile, ended, engine, open, raw, rec, T0, tempHome, types } from './helpers'

afterEach(cleanUp)

const dump = (home: string) => all(home, 'SELECT * FROM attempts ORDER BY quest_key, attempt')
const count = (home: string, table = 'events') => all<{ n: number }>(home, `SELECT count(*) AS n FROM ${table}`)[0]!.n

describe('events are permanent', () => {
  it('refuses UPDATE, DELETE and INSERT OR REPLACE on the connection the app uses, and keeps the row', () => {
    const home = tempHome()
    const db = open(home)
    db.sync([rec('helper', 'a')])
    expect(db.flush()).toBe(true)
    const inner = (db as unknown as { db: { exec(s: string): void; prepare(s: string): { get(): { data: string; event_id: string } } } }).db
    const before = inner.prepare("SELECT * FROM events WHERE type = 'quest.found'").get()
    expect(() => inner.exec("UPDATE events SET data = '{}'")).toThrow(/permanent/)
    expect(() => inner.exec('DELETE FROM events')).toThrow(/permanent/)
    expect(() => inner.exec(`INSERT OR REPLACE INTO events(event_id, type, v, observed_at, run_id, origin, data) VALUES ('${before.event_id}', 'x', 1, 0, 'r', 'user', '{}')`)).toThrow(/permanent/)
    expect(inner.prepare("SELECT * FROM events WHERE type = 'quest.found'").get()).toEqual(before)
    db.close()
  })
})

describe('what is written', () => {
  it('logs a change once and a quiet tick not at all', () => {
    const home = tempHome()
    const t = clock()
    const db = open(home, { now: t.now })
    let r = rec('shell', 'b1', { extra: { file: '/t/s.jsonl', aliveAt: T0, command: 'make all' } })
    db.sync([r])
    db.flush()
    const n = count(home)
    for (let i = 1; i <= 30; i++) {
      t.pass(1_000)
      // The same shell, seen alive again: what a tick is, not news.
      r = { ...r, lastObservedAt: t.now(), extra: { ...r.extra!, aliveAt: t.now() } }
      db.sync([r])
      expect(db.flush()).toBe(true)
    }
    expect(count(home)).toBe(n)
    db.sync([ended(r, 'failed', t.now(), { exitCode: 2, cause: 'exit 2' })])
    db.flush()
    db.close()
    expect(types(home)).toEqual(['quest.found', 'quest.state'])
    const [row] = dump(home)
    expect(row).toMatchObject({ state: 'failed', exit_code: 2, ended_at: t.now() })
    // The heartbeat came along with the change.
    expect(JSON.parse(row!['record'] as string).extra.aliveAt).toBe(t.now())
  })

  it('keeps both times, and null when the source gave none', () => {
    const home = tempHome()
    const t = clock()
    const db = open(home, { now: t.now })
    const r = rec('helper', 'a')
    db.sync([r])
    db.flush()
    t.pass(5_000)
    db.sync([ended(r, 'stopped', T0 + 1_000, { endedAt: null })])
    db.flush()
    db.close()
    const rows = all(home, "SELECT type, occurred_at, observed_at FROM events WHERE quest_key IS NOT NULL ORDER BY seq")
    expect(rows).toEqual([
      { type: 'quest.found', occurred_at: T0 - 60_000, observed_at: T0 },
      { type: 'quest.state', occurred_at: null, observed_at: T0 + 5_000 },
    ])
  })

  it('stops hearing a value that moves on every look, though nobody listed it', () => {
    const home = tempHome()
    const db = open(home)
    for (let i = 0; i < 200; i++) {
      db.sync([rec('hired', 'j', { extra: { somethingNew: i } })])
      db.flush()
    }
    db.close()
    expect(count(home)).toBeLessThan(30)
  })
})

describe('the same thing twice', () => {
  it('adds nothing when a transcript is read again, in this run or the next', () => {
    const home = tempHome()
    const r = ended(rec('helper', 'a'), 'done', T0)
    const db = open(home)
    db.sync([r])
    db.flush()
    db.sync([structuredClone(r)])
    db.flush()
    db.close()
    const n = count(home)
    const again = open(home)
    again.sync([structuredClone(r)])
    again.flush()
    again.close()
    // Only that harNES started once more.
    expect(count(home)).toBe(n + 1)
  })

  it('gives the same facts the same ids in a database that has never seen them', () => {
    const ids = [0, 1].map(() => {
      const home = tempHome()
      const db = open(home)
      const r = rec('helper', 'a')
      db.sync([r])
      db.flush()
      db.sync([{ ...ended(r, 'done', T0), seenAttempt: r.attemptId }])
      db.flush()
      db.close()
      return all(home, 'SELECT event_id FROM events WHERE quest_key IS NOT NULL ORDER BY seq')
    })
    expect(ids[0]).toEqual(ids[1])
    expect(ids[0]).toHaveLength(3)
  })

  it('records a genuine repeat: lost, back, and lost again', () => {
    const home = tempHome()
    const db = open(home)
    const up = rec('helper', 'a')
    const lost: QuestRecord = { ...up, state: 'lost-contact' }
    for (const r of [up, lost, { ...up }, { ...lost }, { ...up }, { ...lost }]) {
      db.sync([r])
      db.flush()
    }
    db.close()
    expect(types(home)).toEqual(['quest.found', ...Array(5).fill('quest.state')])
    expect(dump(home)[0]).toMatchObject({ state: 'lost-contact' })
  })

  it('records the owner once per action, across restarts, and again when undone and done again', () => {
    const home = tempHome()
    const r = ended(rec('helper', 'a'), 'failed', T0)
    const run = (x: QuestRecord) => {
      const db = open(home)
      db.sync([x])
      db.flush()
      db.close()
    }
    const cleared = { ...r, clearedAttempt: r.attemptId }
    run(r)
    run({ ...r, seenAttempt: r.attemptId })
    run({ ...r, seenAttempt: r.attemptId })
    run(cleared)
    run(cleared)
    run(r)
    run(cleared)
    expect(all(home, "SELECT type, origin FROM events WHERE type LIKE 'receipt.%' AND origin = 'user' ORDER BY seq")).toEqual([
      { type: 'receipt.seen', origin: 'user' }, { type: 'receipt.cleared', origin: 'user' }, { type: 'receipt.cleared', origin: 'user' },
    ])
  })

  it('records a quit once, and what it later learned beside it', () => {
    const home = tempHome()
    const t = { at: T0, appStartedAt: T0 - 1_000, covered: [{ key: 'shell||b1', attempt: 'b1' }], intended: [{ pid: 5, birth: 1 }] }
    const db = open(home)
    db.quits([t])
    db.flush()
    db.quits([{ ...t, processes: [{ pid: 5, birth: 1, at: T0 }] }])
    db.flush()
    db.quits([{ ...t, processes: [{ pid: 5, birth: 1, at: T0 }], gone: [{ pid: 5, birth: 1 }] }])
    db.close()
    const again = open(home)
    again.quits([{ ...t, processes: [{ pid: 5, birth: 1, at: T0 }], gone: [{ pid: 5, birth: 1 }] }])
    again.flush()
    again.close()
    expect(all<{ type: string }>(home, "SELECT type FROM events WHERE type LIKE 'app.quit%' ORDER BY seq").map((r) => r.type)).toEqual(['app.quit', 'app.quit-signalled', 'app.quit-gone'])
  })
})

describe('attempts', () => {
  it('keeps the attempt before when a helper is hired again', () => {
    const home = tempHome()
    const db = open(home)
    const first = ended(rec('helper', 'a'), 'failed', T0)
    db.sync([first])
    db.flush()
    db.sync([rec('helper', 'a', { attemptId: 'uuid:a-2', title: 'Second go', startedAt: T0 + 5 })])
    db.flush()
    const [one, two] = db.attempts(questKey(first))
    expect(one).toMatchObject({ attemptId: 'uuid:a-1', current: false, supersededBy: 'uuid:a-2' })
    expect(one!.record.state).toBe('failed')
    expect(two).toMatchObject({ attemptId: 'uuid:a-2', current: true })
    expect(db.search('title').map((h) => h.attempt)).toEqual(['uuid:a-1'])
    db.close()
  })

  it('starts one with no id yet, and names it when the id arrives', () => {
    const home = tempHome()
    const db = open(home)
    const r = rec('helper', 'a', { attemptId: null })
    db.sync([r])
    db.flush()
    db.sync([{ ...r, attemptId: 'uuid:a-1' }])
    db.flush()
    expect(db.attempts(questKey(r))).toHaveLength(1)
    expect(db.attempts(questKey(r))[0]).toMatchObject({ attempt: '~1', attemptId: 'uuid:a-1', current: true })
    // Between runs again, then found to be the same one: no third attempt invented.
    db.sync([{ ...r, attemptId: null }])
    db.flush()
    db.sync([{ ...r, attemptId: 'uuid:a-1', state: 'done' }])
    db.flush()
    const now = db.attempts(questKey(r)).filter((a) => a.current)
    expect(now).toHaveLength(1)
    expect(now[0]).toMatchObject({ attemptId: 'uuid:a-1' })
    expect(now[0]!.record.state).toBe('done')
    db.close()
  })

  it('notes a quest leaving the board, keeps it, and takes it back', () => {
    const home = tempHome()
    const db = open(home)
    const a = rec('helper', 'a')
    const b = rec('helper', 'b')
    db.sync([a, b], { whole: 'helper' })
    db.flush()
    db.sync([a], { whole: 'helper' })
    db.flush()
    expect(db.records('helper', { board: true }).map((r) => r.nativeId)).toEqual(['a'])
    expect(db.records('helper').map((r) => r.nativeId).sort()).toEqual(['a', 'b'])
    db.sync([a, { ...b }], { whole: 'helper' })
    db.flush()
    expect(db.records('helper', { board: true })).toHaveLength(2)
    db.close()
    expect(types(home)).toEqual(['quest.found', 'quest.found', 'quest.released', 'quest.resumed'])
  })
})

/** A small seeded generator, so a failure can be run again. */
function rng(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

describe('current state', () => {
  it('is every record as last said, and the same again after a rebuild from the log', () => {
    const home = tempHome()
    const t = clock()
    const db = open(home, { now: t.now })
    const next = rng(7)
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!
    const live = new Map<string, QuestRecord>()
    for (let i = 0; i < 1_500; i++) {
      t.pass(1_000)
      const kind = pick(['helper', 'shell', 'hired'] as const)
      const id = `${kind[0]}${Math.floor(next() * 12)}`
      const key = questKey(rec(kind, id))
      const was = live.get(key) ?? rec(kind, id)
      const r: QuestRecord = {
        ...was,
        ...pick<Partial<QuestRecord>>([
          { state: pick(['working', 'idle', 'done', 'failed', 'lost-contact', 'outcome-unknown'] as const), endedAt: pick([null, t.now()]) },
          { attemptId: pick([null, `uuid:${id}-1`, `uuid:${id}-2`, `uuid:${id}-3`]) },
          { seenAttempt: pick([null, was.attemptId]), clearedAttempt: pick([null, was.attemptId, 'legacy']) },
          { paneId: pick([null, 'pane-1', 'pane-2']), detachedAt: pick([null, t.now()]), ownerLabel: pick(['P1 A', 'P2 B']) },
          { title: pick(['one', 'two', null]), cause: pick([null, 'exit 1', 'timeout']) },
          { extra: pick<QuestRecord['extra']>([null, { receipt: 'delivered', receiptAt: t.now() }, { aliveAt: t.now(), command: 'ls -la', model: 'm' }, { receipt: 'none', phase: 'x' }]) },
          { process: pick([null, { pid: 4, birth: T0 }]), lastObservedAt: t.now() },
        ]),
      }
      live.set(key, r)
      db.sync([r])
      if (next() < 0.7) expect(db.flush()).toBe(true)
      if (next() < 0.02) (db as unknown as { seen: Map<string, unknown> }).seen.clear()
    }
    db.flush()
    const got = new Map((['helper', 'shell', 'hired'] as const).flatMap((k) => db.records(k)).map((r) => [questKey(r), r]))
    expect(got.size).toBe(live.size)
    for (const [k, r] of live) {
      const g = got.get(k)!
      // The state, owner, marks and receipt are always exact. A look with no news is not written.
      if (r.attemptId !== null) expect(g.attemptId).toBe(r.attemptId)
      for (const f of ['state', 'endedAt', 'paneId', 'detachedAt', 'seenAttempt', 'clearedAttempt', 'ownerLabel'] as const) expect([k, f, g[f]]).toEqual([k, f, r[f]])
      expect([k, g.title, g.cause]).toEqual([k, r.title, r.cause])
      expect(g.extra?.['command']).toBe(r.extra?.['command'])
      expect(g.extra?.['receipt']).toBe(r.extra?.['receipt'])
      expect(cleanRecord(g)).not.toBeNull()
    }
    const before = dump(home)
    expect(before.length).toBeGreaterThan(40)
    raw(home, (d) => void d.exec('DELETE FROM attempts'))
    expect(dump(home)).toEqual([])
    db.rebuild()
    expect(dump(home)).toEqual(before)
    db.close()
  })
})

describe('words', () => {
  const key = questKey(rec('shell', 'b1'))
  const secret = 'zanzibarquokka'

  it('are kept out of the events and the attempts, cut to size, and found by search', () => {
    const home = tempHome()
    const db = open(home)
    const long = `${secret} ${'é'.repeat(20_000)}`
    db.sync([rec('shell', 'b1', { title: `Deploy ${secret}`, cause: `${secret} said no`, extra: { command: long, commandCut: 100, helperName: `for ${secret}`, note: `${secret}\nline two` } })])
    db.words({ key, attempt: 'b1', role: 'result', text: `all good, ${secret}` })
    db.words({ key: 'helper||s|nobody', attempt: null, role: 'prompt', text: 'waits for its quest' })
    db.flush()
    for (const t of ['events', 'attempts']) expect(JSON.stringify(all(home, `SELECT * FROM ${t}`))).not.toContain(secret)
    const cmd = all<{ body: string; full_bytes: number; truncated: number }>(home, "SELECT body, full_bytes, truncated FROM texts WHERE role = 'command'")[0]!
    expect(Buffer.byteLength(cmd.body)).toBeLessThanOrEqual(16_384)
    expect(cmd.body.endsWith('é')).toBe(true)
    expect(cmd).toMatchObject({ full_bytes: Buffer.byteLength(long) + 100, truncated: 1 })
    expect(new Set(db.search('zanzi').map((h) => h.role))).toEqual(new Set(['title', 'cause', 'command', 'result', 'x:helperName', 'x:note']))
    expect(db.search('waits')).toEqual([])
    // Put back together, it is the record it was, up to the cut.
    expect(db.records('shell')[0]).toMatchObject({ title: `Deploy ${secret}`, cause: `${secret} said no`, extra: { helperName: `for ${secret}` } })
    db.close()
  })

  it('add nothing when handed over again, now or after a restart', () => {
    const home = tempHome()
    const say = () => {
      const db = open(home)
      db.sync([rec('shell', 'b1')])
      for (let i = 0; i < 3; i++) {
        db.words({ key, attempt: 'b1', role: 'result', text: 'the answer' })
        db.flush()
      }
      db.close()
    }
    say()
    const n = count(home, 'texts')
    say()
    expect(count(home, 'texts')).toBe(n)
  })

  it('never put a result on another run of the same quest', () => {
    const home = tempHome()
    const db = open(home)
    db.sync([rec('helper', 'a')])
    db.words({ key: questKey(rec('helper', 'a')), attempt: 'uuid:a-9', role: 'result', text: 'not yours' })
    db.flush()
    expect(db.search('yours')).toEqual([])
    db.close()
  })

  it('are not saved with the setting off, and are from when it is turned on', () => {
    const home = tempHome()
    const db = open(home, { words: false })
    const r = rec('shell', 'b1', { title: secret, extra: { command: secret } })
    db.sync([r])
    db.words({ key, attempt: 'b1', role: 'result', text: secret })
    db.flush()
    expect(all(home, 'SELECT body, saved FROM texts')).toEqual(Array(3).fill({ body: null, saved: 0 }))
    expect(fs.readFileSync(dbFile(home)).includes(secret) || fs.readFileSync(`${dbFile(home)}-wal`).includes(secret)).toBe(false)
    db.setWords(true)
    db.sync([{ ...r }])
    db.flush()
    expect(db.search(secret).map((h) => h.role).sort()).toEqual(['command', 'title'])
    db.close()
  })

  it('leave no trace in the database files once erased, and are not saved again', () => {
    const home = tempHome()
    const db = open(home)
    const one = rec('shell', 'b1', { title: `Send ${secret}`, cause: secret, extra: { command: `curl ${secret} ${'pad '.repeat(3_000)}` } })
    const others = Array.from({ length: 60 }, (_, i) => rec('shell', `k${i}`, { extra: { command: `keep ${i} ${'word '.repeat(200)}` } }))
    db.sync([one, ...others])
    db.words({ key, attempt: 'b1', role: 'result', text: `${secret} and ${secret}2` })
    db.flush()
    const holds = () => ['', '-wal', '-shm'].some((s) => {
      const f = dbFile(home) + s
      return fs.existsSync(f) && fs.readFileSync(f).toString('latin1').toLowerCase().includes(secret)
    })
    expect(holds()).toBe(true)
    expect(db.erase({ key })).toEqual({ ok: true, fields: 4, walCleared: true })
    expect(db.search(secret)).toEqual([])
    expect(holds()).toBe(false)
    // Its reader still has the words and says them again.
    db.sync([{ ...one }])
    db.words({ key, attempt: 'b1', role: 'result', text: `${secret} later` })
    db.flush()
    db.rebuild()
    expect(holds()).toBe(false)
    expect(db.search('keep').length).toBeGreaterThan(40)
    expect(db.attempts(key)[0]!.record.state).toBe('working')
    raw(home, (d) => expect(() => d.exec("INSERT INTO texts_fts(texts_fts, rank) VALUES ('integrity-check', 1)")).not.toThrow())
    expect(db.erase('all').ok).toBe(true)
    expect(db.search('keep')).toEqual([])
    db.close()
  })
})

describe('files', () => {
  it('starts on a Mac that has never had harNES: no import, no warning, closed to others', () => {
    const home = path.join(tempHome(), '.harnes')
    const said: unknown[] = []
    const db = open(home, { onStatus: (s) => said.push(s), legacy: () => [{ name: 'quests.json', state: 'none', records: [], left: 0 }, { name: 'layout.json', state: 'none', records: [], left: 0 }] })
    expect(db.status()).toEqual({ state: 'saving', problem: null, message: null, since: null, setAside: null })
    expect(said.every((s) => (s as { message: unknown }).message === null)).toBe(true)
    expect(db.imports).toEqual([])
    db.sync([rec('helper', 'a')])
    db.flush()
    expect(fs.statSync(path.dirname(dbFile(home))).mode & 0o777).toBe(0o700)
    for (const s of ['', '-wal', '-shm']) expect(fs.statSync(dbFile(home) + s).mode & 0o777).toBe(0o600)
    db.close()
    expect(types(home)).toEqual(['quest.found'])
  })

  it('has none on a demo board', () => {
    const db = open(tempHome(), { file: null })
    db.sync([rec('helper', 'a')])
    expect(db.flush()).toBe(false)
    expect(db.status().state).toBe('off')
    db.close()
  })

  it('makes a backup that holds what is still in the -wal file', async () => {
    const home = tempHome()
    const db = open(home)
    db.sync([rec('helper', 'a')])
    db.flush()
    const other = tempHome()
    fs.mkdirSync(path.dirname(dbFile(other)), { mode: 0o755 })
    expect(await db.backup(dbFile(other))).toBe(true)
    // Not over a backup that is there, and the folder is left as it was.
    expect(await db.backup(dbFile(other))).toBe(false)
    expect(fs.statSync(path.dirname(dbFile(other))).mode & 0o777).toBe(0o755)
    expect(types(other)).toEqual(['quest.found'])
    expect(fs.statSync(dbFile(other)).mode & 0o777).toBe(0o600)
    db.close()
  })
})

describe('a run learned of before its quest is on record', () => {
  const run = (n: number, over = {}) => ({ ...rec('helper', 'a'), attemptId: `uuid:a-${n}`, state: 'ended-unknown' as const, startedAt: T0 + n * 1_000, endedAt: null, title: `Run ${n}`, ...over })
  it('is kept, off the board; the runs after it and the quest itself take their places when they come', () => {
    const home = tempHome()
    const db = open(home)
    db.earlier(run(1))
    db.earlier(run(2))
    db.flush()
    expect(db.standing('helper').map((s) => [s.attempt.attemptId, s.attempt.releasedAt !== null])).toEqual([['uuid:a-2', true]])
    db.sync([run(3, { state: 'working' })])
    db.earlier(run(2))
    db.flush()
    const key = 'helper||sess-1|a'
    expect(db.attempts(key).map((a) => [a.attemptId, a.record.state]).sort()).toEqual([['uuid:a-1', 'ended-unknown'], ['uuid:a-2', 'ended-unknown'], ['uuid:a-3', 'working']])
    expect(db.standing('helper').map((s) => [s.attempt.attemptId, s.attempt.releasedAt])).toEqual([['uuid:a-3', null]])
    const snap = all(home, 'SELECT * FROM attempts ORDER BY quest_key, attempt')
    db.rebuild()
    expect(all(home, 'SELECT * FROM attempts ORDER BY quest_key, attempt')).toEqual(snap)
    db.close()
  })

  it('and when the quest never comes, or harNES quits before it could be written, it is there all the same', () => {
    const home = tempHome()
    open(home).close()
    const other = engine()(dbFile(home))
    other.exec('BEGIN IMMEDIATE')
    const db = open(home)
    db.earlier(run(1))
    expect(db.flush()).toBe(false)
    db.close()
    other.exec('ROLLBACK')
    other.close()
    const next = open(home)
    next.flush()
    expect(next.attempts('helper||sess-1|a').map((a) => a.attemptId)).toEqual(['uuid:a-1'])
    next.close()
  })
})

describe('a note for the next run', () => {
  it('is not saved before everything queued ahead of it: a kill in between must not leave it saying more than is there', () => {
    const home = tempHome()
    const db = open(home, { slice: 0.001 })
    db.sync(Array.from({ length: 300 }, (_, i) => rec('helper', `n${i}`)))
    db.note('through', () => '300')
    const saved = () => [all<{ n: number }>(home, "SELECT count(*) AS n FROM attempts")[0]!.n, db.noted('through')]
    expect(db.flush()).toBe(false)
    const [some, early] = saved()
    expect(some).toBeGreaterThan(0)
    expect(some).toBeLessThan(300)
    expect(early).toBeNull()
    for (let i = 0; i < 100 && !db.flush(); i++) expect(saved()[1] === null || saved()[0] === 300).toBe(true)
    expect(saved()).toEqual([300, '300'])
    db.close()
  })
})

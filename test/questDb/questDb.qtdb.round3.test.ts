/** Round 3: an older copy put back, earlier runs learned of late, and two copies of harNES. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { questKey, type QuestRecord } from '@core/quests'
import type { QuestDb } from '../../src/main/questDb/store'
import { all, cleanUp, clock, dbFile, ended, engine, open, rec, T0, tempHome } from './helpers'
afterEach(cleanUp)
const run = (h: string, fn: (q: QuestDb) => void = () => {}, o = {}) => { const q = open(h, o); fn(q); q.flush(); const s = q.status(); q.close(); return s }
const older = (h: string) => all<{ data: string }>(h, "SELECT data FROM events WHERE type = 'db.older'").map((r) => JSON.parse(r.data) as { behind?: number })
const at = (h: string) => path.join(h, 'questdb-at.json')
const ids = (h: string) => all<{ id: string }>(h, 'SELECT DISTINCT native_id id FROM attempts ORDER BY 1').map((r) => r.id)
const wait = (h: string) => path.join(h, 'questdb', 'waiting.jsonl')
const noEngine = () => { throw new Error('dlopen failed') }
const old = (r: QuestRecord, n: number): QuestRecord => ({ ...r, attemptId: `uuid:${r.nativeId}-old${n}`, state: 'ended-unknown', startedAt: T0 - 1_000_000 * n, endedAt: null })
const list = (h: string) => all(h, 'SELECT attempt_id a, state s, current c FROM attempts ORDER BY started_at')

describe('an older copy put back', () => {
  it('J1 between runs: said once, with how many changes are missing, and marked in the history', () => {
    const h = tempHome(); run(h, (q) => q.sync([rec('shell', 'a')])); fs.copyFileSync(dbFile(h), `${h}/old.db`); for (let i = 0; i < 5; i++) run(h, (q) => q.sync([rec('shell', `b${i}`)]))
    fs.copyFileSync(`${h}/old.db`, dbFile(h)); const s = run(h); expect(s.message).not.toBeNull(); expect(older(h)).toHaveLength(1); expect(older(h)[0]!.behind).toBeGreaterThanOrEqual(5); console.log('OLDER', s.message, JSON.stringify(older(h)))
    const again = run(h); expect(older(h)).toHaveLength(1); void again
  })
  it('J2 the -wal still holds everything since: nothing lost, nothing said', () => {
    const h = tempHome(); run(h, (q) => q.sync([rec('shell', 'a')])); const q = open(h); fs.copyFileSync(dbFile(h), `${h}/old.db`); q.sync([rec('shell', 'b')]); q.flush()
    const h2 = tempHome(); fs.mkdirSync(`${h2}/questdb`, { mode: 0o700 }); fs.copyFileSync(`${h}/old.db`, dbFile(h2)); fs.copyFileSync(`${dbFile(h)}-wal`, `${dbFile(h2)}-wal`); if (fs.existsSync(at(h))) fs.copyFileSync(at(h), at(h2)); q.close()
    const s = run(h2); expect({ ids: ids(h2), m: s.message, older: older(h2).length }).toEqual({ ids: ['a', 'b'], m: null, older: 0 })
  })
  it.each([['missing', null], ['empty', ''], ['junk', '\u0000\u0001{{{'], ['another shape', '[1,2,3]'], ['absurd numbers', '{"id":"x","seq":1e308}']])('J3 the note of where it had got is %s: harNES starts, saves, and claims nothing false', (_n, body) => {
    const h = tempHome(); run(h, (q) => q.sync([rec('shell', 'a')])); if (body === null) fs.rmSync(at(h), { force: true }); else fs.writeFileSync(at(h), body)
    const s = run(h, (q) => q.sync([rec('shell', 'b')])); expect({ state: s.state, m: s.message, ids: ids(h), older: older(h).length }).toEqual({ state: 'saving', m: null, ids: ['a', 'b'], older: 0 })
  })
  it('J4 a crash at any point leaves a note that never calls the true database an older copy', () => {
    const h = tempHome(); const t = clock(); const q = open(h, { now: t.now })
    for (let i = 0; i < 30; i++) { t.pass(1000); q.sync([rec('shell', `c${i}`)]); q.flush(); if (i % 3) continue
      const x = tempHome(); fs.mkdirSync(`${x}/questdb`, { mode: 0o700 }); for (const s of ['', '-wal']) if (fs.existsSync(dbFile(h) + s)) fs.copyFileSync(dbFile(h) + s, dbFile(x) + s); if (fs.existsSync(at(h))) fs.copyFileSync(at(h), at(x))
      const s = run(x); expect([i, s.message, older(x).length, ids(x).length]).toEqual([i, null, 0, i + 1]) }
    q.close()
  })
  it('J5 the note holds no words', () => { const h = tempHome(); run(h, (q) => q.sync([rec('shell', 'a', { title: 'CANARYNOTE', extra: { command: 'CANARYNOTE' } })])); if (fs.existsSync(at(h))) { expect(fs.readFileSync(at(h), 'utf8')).not.toContain('CANARYNOTE'); expect(fs.statSync(at(h)).mode & 0o077).toBe(0) } })
})

describe('an earlier run learned of late', () => {
  const now = rec('helper', 'h')
  const want = [{ a: 'uuid:h-old2', s: 'ended-unknown', c: 0 }, { a: 'uuid:h-old1', s: 'ended-unknown', c: 0 }, { a: 'uuid:h-1', s: 'working', c: 1 }]
  it('J6 goes in beside the one it is on, once, however often it is said, and a rebuild agrees', () => {
    const h = tempHome(); run(h, (q) => { q.sync([now]); q.earlier(old(now, 1)); q.earlier(old(now, 2)); q.earlier(old(now, 1)) }); run(h, (q) => { q.earlier(old(now, 1)); q.earlier(old(now, 2)) }); expect(list(h)).toEqual(want)
    const n = all(h, 'SELECT * FROM attempts ORDER BY quest_key, attempt'); run(h, (q) => void q.rebuild()); expect(all(h, 'SELECT * FROM attempts ORDER BY quest_key, attempt')).toEqual(n)
  })
  it('J7 waits like anything else when there is no database', () => { const h = tempHome(); const q = open(h, { engine: noEngine }); q.sync([now]); q.earlier(old(now, 1)); q.earlier(old(now, 2)); q.flush(); q.close(); expect(fs.readFileSync(wait(h), 'utf8')).toContain('"older":true'); run(h); run(h); expect(list(h)).toEqual(want) })
  it('J8 said before the quest itself is known: not dropped', () => { const h = tempHome(); run(h, (q) => { q.earlier(old(now, 1)); q.flush(); q.sync([now]) }); expect(list(h)).toEqual(want.slice(1)) })
  it('J9 does not undo the end, the seen or the clear of the one it is on', () => { const h = tempHome(); const e = ended(now, 'failed', T0, { seenAttempt: now.attemptId, clearedAttempt: now.attemptId }); run(h, (q) => { q.sync([e]); q.earlier(old(now, 1)) }); const q = open(h); const r = q.records('helper').find((x) => questKey(x) === questKey(now))!; q.close(); expect(r).toMatchObject({ attemptId: now.attemptId, state: 'failed', seenAttempt: now.attemptId, clearedAttempt: now.attemptId }) })
  it('J10 with words off its words stay out', () => { const h = tempHome(); run(h, (q) => { q.sync([now]); q.earlier({ ...old(now, 1), title: 'CANARYOLD' }) }, { words: false }); for (const f of fs.readdirSync(`${h}/questdb`)) expect([f, fs.readFileSync(`${h}/questdb/${f}`).includes('CANARYOLD')]).toEqual([f, false]) })
})

describe('two copies of harNES', () => {
  it('J11 the second is told no, says so, and what it saw goes in once the first has quit', () => {
    const h = tempHome(); const t = clock(); const a = open(h, { now: t.now }); const b = open(h, { now: t.now }); a.sync([rec('shell', 'a')]); a.flush(); b.sync([rec('shell', 'b')]); expect(b.flush()).toBe(false); t.pass(61_000); b.flush(); expect(b.status().state).toBe('not-saving'); a.close(); t.pass(61_000); b.flush(); b.close(); run(h, undefined, { now: t.now }); expect(ids(h)).toEqual(['a', 'b'])
  })
  it('J12 the second quits first: its quests are in the waiting file and the next start takes them', () => { const h = tempHome(); const a = open(h); a.sync([rec('shell', 'a')]); a.flush(); const b = open(h); b.sync([rec('shell', 'b')]); b.flush(); b.close(); a.sync([rec('shell', 'a2')]); a.flush(); a.close(); run(h); expect(ids(h)).toEqual(['a', 'a2', 'b']) })
  it('J13 something else locked owner.db, or it is not a database: harNES still saves', () => { const h = tempHome(); run(h); fs.writeFileSync(`${h}/questdb/owner.db`, 'junk'.repeat(2000)); const s = run(h, (q) => q.sync([rec('shell', 'a')])); expect(s.state).toBe('saving'); expect(ids(h)).toEqual(['a']) })
  it('J14 a building file left by a killed repair is cleared away', () => { const h = tempHome(); run(h); fs.writeFileSync(`${h}/questdb/building-99999.db`, 'half'); run(h); expect(fs.readdirSync(`${h}/questdb`).filter((f) => f.startsWith('building'))).toEqual([]) })
  void engine
})

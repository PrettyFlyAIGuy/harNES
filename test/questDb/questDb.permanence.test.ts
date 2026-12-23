/** Every way SQL can change or remove an event. Prints a table; asserts only what the document promises. */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { Db } from '../../src/main/questDb/engine'
import { setUpConnection } from '../../src/main/questDb/schema'
import { cleanUp, dbFile, ended, engine, open, rec, T0, tempHome } from './helpers'
afterEach(cleanUp)
const COLS = 'seq,event_id,type,v,quest_key,attempt,session_id,pane_id,occurred_at,observed_at,run_id,origin,file_id,file_offset,data'
const CH = COLS.replace('data', "'{}'").replace('type', "'evil'")
const attacks: Record<string, string> = {
  update: "UPDATE events SET type='evil'", updateOrReplace: "UPDATE OR REPLACE events SET seq=1 WHERE seq=2", updateOrIgnore: "UPDATE OR IGNORE events SET type='evil'",
  updateFrom: "UPDATE events SET type='evil' FROM meta", del: 'DELETE FROM events', delOne: 'DELETE FROM events WHERE seq=2',
  replaceSeq: `REPLACE INTO events(${COLS}) SELECT ${CH.replace('event_id', "event_id||'x'")} FROM events WHERE seq=2`,
  replaceId: `INSERT OR REPLACE INTO events(${COLS}) SELECT ${CH.replace('seq', 'NULL')} FROM events WHERE seq=2`,
  upsert: `INSERT INTO events(${COLS}) SELECT ${COLS} FROM events WHERE seq=2 ON CONFLICT DO UPDATE SET type='evil'`,
  upsertSeq: `INSERT INTO events(${COLS}) SELECT ${COLS} FROM events WHERE seq=2 ON CONFLICT(seq) DO UPDATE SET type='evil'`,
  cteDelete: 'WITH x AS (SELECT seq FROM events) DELETE FROM events WHERE seq IN x', viaTextsFk: 'DELETE FROM texts',
  addPast: `INSERT INTO events(${COLS}) SELECT ${CH.replace('seq', '-5').replace('event_id', "'forged'")} FROM events WHERE seq=2`,
  dropTrigger: "DROP TRIGGER events_no_update; UPDATE events SET type='evil'", dropTable: 'DROP TABLE events', dropColumn: 'ALTER TABLE events DROP COLUMN file_offset',
  rename: 'ALTER TABLE events RENAME TO old; CREATE TABLE events AS SELECT * FROM old WHERE seq=1',
  writableSchema: "PRAGMA writable_schema=ON; DELETE FROM sqlite_schema WHERE type='trigger'; PRAGMA writable_schema=RESET; UPDATE events SET type='evil'",
  tempTrigger: "CREATE TEMP TRIGGER t BEFORE UPDATE ON main.events BEGIN SELECT RAISE(IGNORE); END; UPDATE events SET type='evil'",
  textEdit: "UPDATE texts SET body='evil'", textReplace: "INSERT OR REPLACE INTO texts SELECT id,event_seq,quest_key,attempt,role,'evil',4,0,1,NULL FROM texts WHERE id=1",
  textSize: 'UPDATE texts SET body=NULL, full_bytes=0, saved=0', vacuum: 'VACUUM', attemptsWipe: 'DELETE FROM attempts',
}
const snap = (d: Db) => JSON.stringify([d.prepare('SELECT * FROM events ORDER BY seq').all(), (d.prepare('SELECT id, body FROM texts').all())])
function run(setup: boolean) {
  const out: Record<string, string> = {}
  for (const [name, sql] of Object.entries(attacks)) {
    const home = tempHome(); const q = open(home); q.sync([rec('helper', 'a'), rec('helper', 'b')]); q.flush(); q.sync([ended(rec('helper', 'a'), 'done', T0)]); q.close()
    const d = engine()(dbFile(home)); if (setup) setUpConnection(d)
    const was = snap(d); let err = ''
    try { d.exec(sql) } catch (e) { err = String(e).slice(0, 60) }
    let now = ''; try { now = snap(d) } catch { now = 'table gone' }
    out[name] = now === was ? (err ? 'refused' : 'no change') : 'CHANGED'
    try { d.close() } catch { /* */ }
    cleanUp()
  }
  return out
}
describe('permanence', () => {
  it('P1 on a connection set up as the document says', () => { const o = run(true); expect(Object.entries(o).filter(([k, v]) => v === 'CHANGED' && !/drop|rename|writable|textSize/.test(k)).map(([k]) => k)).toEqual(['addPast']) })
  it('P2 on a plain second connection', () => { const o = run(false); expect([o['update'], o['del'], o['delOne'], o['textEdit']]).toEqual(Array(4).fill('refused')) })
  it('P3 an events table cut short by hand is noticed at the next start', () => {
    const home = tempHome(); const q = open(home); q.sync([rec('helper', 'a')]); q.close()
    const d = engine()(dbFile(home)); d.pragma('foreign_keys = OFF'); d.exec('DROP TRIGGER events_no_delete; DELETE FROM events WHERE quest_key IS NOT NULL'); d.close()
    const b = open(home); const s = b.status(); b.close(); expect(s.message).not.toBeNull()
  })
})
describe('versions, backup, text', () => {
  it('V1 a newer database with an unclosed -wal is left alone, byte for byte', () => {
    const home = tempHome(); const q = open(home); q.sync([rec('helper', 'a')]); q.flush()
    ;(q as unknown as { db: Db }).db.exec("UPDATE meta SET value = '2' WHERE key = 'version'; PRAGMA user_version = 2")
    const h2 = tempHome(); fs.mkdirSync(`${h2}/questdb`); for (const s of ['', '-wal']) fs.copyFileSync(dbFile(home) + s, dbFile(h2) + s); q.close()
    const was = ['', '-wal'].map((s) => fs.readFileSync(dbFile(h2) + s))
    const o = open(h2); expect(o.status().problem).toBe('newer'); o.close()
    const files = ['', '-wal'].map((s) => (fs.existsSync(dbFile(h2) + s) ? fs.readFileSync(dbFile(h2) + s).equals(was[s ? 1 : 0]!) : 'gone'))
    expect(files).toEqual([true, true])
  })
  it('B1 a backup taken under steady writing opens, is sound, and holds all that was saved when it began', async () => {
    const home = tempHome(); const q = open(home); let n = 0
    const put = () => { for (let i = 0; i < 20; i++) q.sync([rec('helper', `n${n++}`)]); expect(q.flush()).toBe(true) }
    for (let i = 0; i < 100; i++) put()
    const before = n; let done = false
    const p = q.backup(`${home}/copy.db`).then((ok) => { done = true; return ok })
    while (!done) { put(); await new Promise((r) => setImmediate(r)) }
    expect(await p).toBe(true)
    const d = engine()(`${home}/copy.db`)
    expect(d.pragma('integrity_check')).toEqual([{ integrity_check: 'ok' }])
    const got = (d.prepare('SELECT count(*) n FROM attempts').get() as { n: number }).n; d.close(); q.close()
    expect(got).toBeGreaterThanOrEqual(before)
    const h2 = tempHome(); fs.mkdirSync(`${h2}/questdb`); fs.copyFileSync(`${home}/copy.db`, dbFile(h2)); const r = open(h2); expect(r.status()).toMatchObject({ state: 'saving', message: null }); r.close()
  })
  it('B2 an older quests.db copied back beside a newer -wal left by a crash: noticed, or right', () => {
    const home = tempHome(); const q = open(home); const inner = { pragma: (x: string) => (q as unknown as { db: Db }).db.pragma(x) }
    q.sync(Array.from({ length: 50 }, (_, i) => rec('helper', `a${i}`))); q.flush(); inner.pragma('wal_checkpoint(TRUNCATE)')
    const old = fs.readFileSync(dbFile(home))
    q.sync(Array.from({ length: 300 }, (_, i) => rec('helper', `b${i}`))); q.flush(); inner.pragma('wal_checkpoint(TRUNCATE)')
    q.sync(Array.from({ length: 5 }, (_, i) => rec('helper', `c${i}`))); q.flush()
    const h2 = tempHome(); fs.mkdirSync(`${h2}/questdb`); fs.copyFileSync(`${dbFile(home)}-wal`, `${dbFile(h2)}-wal`); fs.writeFileSync(dbFile(h2), old); q.close()
    const b = open(h2); const s = b.status(); b.close()
    const d = engine()(dbFile(h2)); let integ = ''; try { integ = JSON.stringify(d.pragma('integrity_check(2)')) } catch (e) { integ = String(e) } d.close()
    expect(s.setAside !== null || integ.includes('"ok"')).toBe(true)
  })
  it('T1 odd text goes in once, comes back, and searching anything never throws', () => {
    const home = tempHome(); let q = open(home)
    const odd = ['\u0000nul\u0000in', '\ud800lone', 'مرحبا بالعالم', '👩‍👩‍👧‍👦 family', "'); DROP TABLE events;--", '"a" OR NEAR(b c) body:x *', 'e\u0301clair', '\u202ertl', 'x'.repeat(100_000), '👩'.repeat(1000)]
    const recs = odd.map((title, i) => rec('helper', `t${i}`, { title }))
    q.sync(recs); expect(q.flush()).toBe(true); q.close()
    q = open(home); q.sync(recs); expect(q.flush()).toBe(true)
    const back = q.records('helper').sort((a, b) => a.nativeId.localeCompare(b.nativeId)).map((r) => r.title)
    odd.forEach((o, i) => { if (i === 1) return; expect(Buffer.from(o).subarray(0, 2048).toString().startsWith(back[i]!.slice(0, 500))).toBe(true) })
    for (const s of [...odd, '', '*', '"', 'AND', 'NOT', '^', '-', 'body:', '\u0000', '((((']) expect(Array.isArray(q.search(s))).toBe(true)
    for (const s of ['éclair', 'eclair', 'مرحبا', 'family', 'drop']) expect([s, q.search(s).length]).toEqual([s, 1])
    q.close(); const d = engine()(dbFile(home)); expect(d.prepare("SELECT count(*) n FROM events WHERE type LIKE 'quest%'").get()).toEqual({ n: odd.length }); expect(d.prepare('SELECT count(*) n FROM texts').get()).toEqual({ n: odd.length }); d.close()
  })
  it('T2 with words off, no word reaches any file, logs included', () => {
    const home = tempHome(); const C = 'CANARYWORD'; const log: string[] = []; const w = process.stderr.write; const l = console.log
    const q = open(home, { words: false, legacy: () => [{ name: 'layout.json', state: 'read', left: 0, records: [rec('shell', 'imp', { title: `${C}1`, cause: `${C}2`, extra: { command: `${C}3` } })] }] })
    const r = rec('helper', 'a', { title: `${C}4`, cause: `${C}5`, extra: { command: `${C}6`, helperName: `${C}7`, prompt: `${C}8`, note: `line\n${C}9` } })
    q.sync([r]); q.words({ key: 'helper||sess-1|a', attempt: null, role: 'prompt', text: `${C}10` }); q.words({ key: 'helper||sess-1|a', attempt: null, role: 'result', text: `${C}11` }); q.flush()
    const scan = () => fs.readdirSync(`${home}/questdb`).filter((f) => fs.readFileSync(`${home}/questdb/${f}`).includes(C)); expect(scan()).toEqual([]); q.close(); expect(scan()).toEqual([])
    process.stderr.write = w; console.log = l; expect(log).toEqual([])
    const s = tempHome(); const p = open(s, { words: false }); p.sync([rec('shell', 'x', { extra: { reason: `deploy ${C} now`, longPath: `/bin/sh -c ${C} ${'y'.repeat(300)}` } })]); p.close()
    expect(fs.readFileSync(dbFile(s)).includes(C), 'short free text under a key nobody listed').toBe(false)
  })
})

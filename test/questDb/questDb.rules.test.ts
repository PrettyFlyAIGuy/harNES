/**
 * THE RULES AT THE TOP OF store.ts, played against random histories: changes,
 * quits, crashes, outages, damage, a copy put back, and a model beside it that
 * only remembers what was said. QDB_SEEDS=200 plays more of them.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { questKey, type QuestRecord } from '@core/quests'
import type { Db, Engine } from '../../src/main/questDb/engine'
import type { QuestDb } from '../../src/main/questDb/store'
import { all, cleanUp, clock, dbFile, engine, open, raw, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)

const STATES = ['working', 'idle', 'done', 'failed', 'lost-contact', 'outcome-unknown', 'stopped'] as const
const noEngine = (): Engine => { throw new Error('will not load') }

function play(seed: number, steps: number): void {
  let s = seed * 7919 + 13
  const next = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!
  const home = tempHome()
  const t = clock()
  /** What was last said of each quest, every attempt ever said, and what each attempt was last said to be. */
  const board = new Map<string, QuestRecord>()
  const attempts = new Map<string, QuestRecord>()
  const left = new Set<string>()
  const story: string[] = []
  let events: string[] = []
  let blocked: Db | null = null
  let runs = 0
  let db: QuestDb = open(home, { now: t.now })
  const must = (what: string, ok: boolean) => { if (!ok) throw new Error(`seed ${seed}: ${what}\n  ${story.slice(-25).join('\n  ')}`) }
  const say = (r: QuestRecord) => {
    const k = questKey(r)
    board.set(k, r)
    left.delete(k)
    attempts.set(`${k}|${r.attemptId}`, r)
    db.sync([r])
  }
  /** Everything said is there, as it was said, and follows from the events alone. */
  const check = () => {
    must('not all of it was saved', db.flush())
    const status = db.status()
    must(`not saving (${status.problem})`, status.state === 'saving')
    const kinds = ['helper', 'shell', 'hired'] as const
    const now = new Map(kinds.flatMap((k) => db.records(k)).map((r) => [questKey(r), r]))
    must(`rule 1: ${board.size} quests said, ${now.size} there`, now.size === board.size)
    for (const [k, r] of board) {
      const g = now.get(k)!
      for (const f of ['attemptId', 'state', 'endedAt', 'exitCode', 'title', 'cause', 'paneId', 'seenAttempt', 'clearedAttempt', 'detachedAt'] as const) must(`rule 3: ${k} ${f} is ${String(g[f])}, was said ${String(r[f])}`, g[f] === r[f])
      must(`rule 3: ${k} command`, g.extra?.['command'] === r.extra?.['command'])
    }
    for (const [id, r] of attempts) {
      const key = questKey(r)
      const a = db.attempts(key).find((x) => x.attemptId === r.attemptId)
      must(`rule 1: attempt ${id} is not there`, a !== undefined)
      must(`rule 1: attempt ${id} is ${a!.record.state}, was last said ${r.state}`, a!.record.state === r.state)
    }
    const log = all(home, 'SELECT seq, event_id, type, data FROM events ORDER BY seq').map((e) => JSON.stringify(e))
    must('rule 4: an event changed or went', events.every((e, i) => log[i] === e))
    events = log
    const table = () => JSON.stringify(all(home, 'SELECT * FROM attempts ORDER BY quest_key, attempt'))
    const before = table()
    db.rebuild()
    must('rule 3: worked out from its events it is different', table() === before)
    // Rule 2: all of it again, as a reader starting over would.
    db.sync([...board.values()].filter((r) => !left.has(questKey(r))).map((r) => structuredClone(r)))
    must('rule 2: could not be said again', db.flush())
    must('rule 2: saying it again added something', all(home, 'SELECT seq FROM events').length === log.length)
  }
  const reopen = (how: Partial<Parameters<typeof open>[1]> = {}) => {
    runs += 1
    // Not closed is crashed: the system lets go of its lock.
    ;(db as unknown as { owner: { close(): void } | null }).owner?.close()
    db = open(home, { now: t.now, ...how })
    // The board comes back from its own files and says what it shows; what has left it, it does not.
    db.sync([...board.values()].filter((r) => !left.has(questKey(r))))
  }
  try {
    for (let i = 0; i < steps; i++) {
      t.pass(Math.floor(next() * 1_500))
      const x = next()
      if (x < 0.62) {
        const kind = pick(['helper', 'shell', 'hired'] as const)
        const id = `${kind[0]}${Math.floor(next() * 7)}`
        const key = questKey(rec(kind, id))
        const was = board.get(key) ?? rec(kind, id, { attemptId: `uuid:${id}-0`, extra: { command: 'ls' } })
        const r: QuestRecord = { ...was, lastObservedAt: t.now(), ...pick<() => Partial<QuestRecord>>([
          () => { const state = pick(STATES); return { state, endedAt: state === 'working' || state === 'idle' ? null : t.now(), exitCode: pick([null, 0, 1]), cause: pick([null, 'exit 1', 'cut off']) } },
          () => ({ attemptId: `uuid:${id}-${Math.floor(next() * 4)}`, state: 'working', endedAt: null, exitCode: null, cause: null }),
          () => ({ seenAttempt: pick([null, was.attemptId]), clearedAttempt: pick([null, was.attemptId]) }),
          () => ({ title: pick(['one', 'two', 'three 🌿', null]), extra: pick<QuestRecord['extra']>([{ command: 'make' }, { command: 'ls' }, { command: 'ls', model: 'm' }]) }),
          () => ({ paneId: pick([null, 'pane-1', 'pane-2']), detachedAt: pick([null, t.now()]) }),
        ])() }
        story.push(`say ${key} ${r.attemptId} ${r.state}`)
        say(r)
      } else if (x < 0.80) {
        story.push('tick')
        db.flush()
      } else if (x < 0.85) {
        const k = pick([...board.keys()])
        if (k?.startsWith('helper')) {
          story.push(`leaves the board ${k}`)
          left.add(k)
          db.sync([...board.values()].filter((r) => r.kind === 'helper' && !left.has(questKey(r))), { whole: 'helper' })
        }
      } else if (x < 0.89) {
        story.push('quit and start')
        db.close()
        reopen()
      } else if (x < 0.92 && !blocked) {
        // CRASH: what was said and not yet written is gone with the run; the board says it again.
        story.push('tick, crash and start')
        const saved = db.flush()
        if (saved) reopen()
      } else if (x < 0.95) {
        if (blocked) {
          story.push('the file is let go')
          blocked.exec('ROLLBACK')
          blocked.close()
          blocked = null
          t.pass(61_000)
        } else {
          story.push('another program holds the file')
          blocked = engine()(dbFile(home))
          blocked.exec('BEGIN IMMEDIATE')
        }
      } else if (x < 0.97 && !blocked) {
        story.push('a run without a database')
        db.close()
        reopen({ engine: noEngine })
        if (next() < 0.6) {
          // An attempt that ends, is replaced, and harNES quits, all within one look.
          const r = rec('hired', `q${i}`, { attemptId: `uuid:q${i}-0`, extra: { command: 'ls' } })
          story.push(`says ${questKey(r)} twice and quits`)
          say({ ...r, state: 'failed', endedAt: t.now() })
          say({ ...r, attemptId: `uuid:q${i}-1` })
          db.close()
          reopen()
        }
      } else if (!blocked && runs % 2 === 0) {
        story.push('one row damaged')
        if (!db.flush()) continue
        raw(home, (d) => { d.pragma('ignore_check_constraints = ON'); d.exec("UPDATE attempts SET record = '}' WHERE rowid = (SELECT min(rowid) FROM attempts)") })
      }
      if (next() < 0.06 && !blocked) {
        if (!db.ready) { db.close(); reopen() }
        t.pass(61_000)
        story.push('check')
        check()
      }
    }
    if (blocked) { blocked.exec('ROLLBACK'); blocked.close(); blocked = null; t.pass(61_000) }
    db.close()
    reopen()
    check()
    db.close()
    must('the waiting file was left', !fs.existsSync(dbFile(home).replace('quests.db', 'waiting.jsonl')))
    must('SQLite finds fault', JSON.stringify(all(home, 'PRAGMA integrity_check')) === '[{"integrity_check":"ok"}]')
  } finally {
    blocked?.close()
    db.close()
  }
}

describe('the rules, whatever happens', () => {
  const seeds = Number(process.env['QDB_SEEDS'] ?? 25)
  it(`hold over ${seeds} random histories`, () => {
    for (let seed = Number(process.env['QDB_FROM'] ?? 1); seed < Number(process.env['QDB_FROM'] ?? 1) + seeds; seed++) {
      play(seed, 220)
      cleanUp()
    }
    expect(true).toBe(true)
  }, 1_800_000)
})
void T0

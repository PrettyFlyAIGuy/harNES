import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newRecord, type QuestKind, type QuestRecord } from '@core/quests'
import { loadEngine, type Db, type Engine } from '../../src/main/questDb/engine'
import { QuestDb, type QuestDbOptions } from '../../src/main/questDb/store'

export const engine = (): Engine => loadEngine()

export const T0 = Date.UTC(2026, 11, 21, 12, 0, 0)

const dirs: string[] = []
export function tempHome(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-questdb-'))
  dirs.push(d)
  return d
}
export function cleanUp(): void {
  for (const d of dirs.splice(0)) {
    try {
      fs.chmodSync(path.join(d, 'questdb'), 0o700)
    } catch {
      // Not every test makes one.
    }
    fs.rmSync(d, { recursive: true, force: true })
  }
}
export const dbFile = (home: string): string => path.join(home, 'questdb', 'quests.db')

/** A clock a test moves by hand. */
export function clock(at = T0): { now: () => number; pass(ms: number): void } {
  let t = at
  return { now: () => t, pass: (ms) => void (t += ms) }
}

export function open(home: string, opts: Partial<QuestDbOptions> = {}): QuestDb {
  return new QuestDb({ file: dbFile(home), engine, ...opts })
}

/** A second look at the file, as SQL. */
export function raw(home: string, fn: (db: Db) => void): void {
  const db = engine()(dbFile(home), { timeout: 2_000 })
  try {
    fn(db)
  } finally {
    db.close()
  }
}
export function all<T = Record<string, unknown>>(home: string, sql: string, ...params: unknown[]): T[] {
  let out: T[] = []
  raw(home, (db) => void (out = db.prepare(sql).all(...params) as T[]))
  return out
}
export const types = (home: string): string[] => all<{ type: string }>(home, "SELECT type FROM events WHERE type NOT LIKE 'app.%' AND type NOT LIKE 'import.%' ORDER BY seq").map((r) => r.type)

export function rec(kind: QuestKind, id: string, fields: Parameters<typeof newRecord>[2] = {}): QuestRecord {
  return newRecord(kind, id, {
    attemptId: kind === 'shell' ? id : `uuid:${id}-1`, sessionId: 'sess-1', paneId: 'pane-1', ownerProof: 'transcript', ownerLabel: 'P1 DEMO',
    title: `Title of ${id}`, startedAt: T0 - 60_000, lastObservedAt: T0,
    evidence: [{ source: 'transcript', fileId: '/t/sess-1.jsonl', offset: null, eventId: `launch-${id}`, eventAt: T0 - 60_000 }],
    ...fields,
  })
}
export const ended = (r: QuestRecord, state: QuestRecord['state'], at: number, over: Partial<QuestRecord> = {}): QuestRecord => ({
  ...r, state, endedAt: at, evidence: [...r.evidence, { source: 'notice', fileId: '/t/sess-1.jsonl', offset: null, eventId: `end-${r.nativeId}-${at}`, eventAt: at }], ...over,
})

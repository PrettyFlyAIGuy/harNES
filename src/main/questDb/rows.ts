/** The quest database's rows: how each is read, written and checked. */

import zlib from 'node:zlib'
import { ACTIVE_STATES, isCleared, isSeen, type QuestRecord } from '@core/quests'
import type { Db, Stmt } from './engine'
import type { Attempt, EventData, SavedEvent } from './facts'
import { wellFormed } from './words'

/** One quest's row is not what was written. The rest of the database is not in question. */
export class DamagedRow extends Error {
  readonly code = 'HARNES_DAMAGED_ROW'
}

const sumOf = (values: readonly unknown[]): number => zlib.crc32(JSON.stringify(values))
export const whole = (n: number | null): number | null => (n === null || !Number.isFinite(n) ? null : Math.round(n))

const ATTEMPT = [
  'quest_key', 'attempt', 'attempt_id', 'ordinal', 'current', 'kind', 'profile', 'native_id', 'parent_key', 'session_id', 'pane_id',
  'owner_label', 'owner_proof', 'project', 'agent', 'model', 'state', 'exit_code', 'started_at', 'ended_at', 'detached_at', 'last_observed_at',
  'receipt', 'receipt_at', 'seen', 'seen_at', 'cleared', 'cleared_at', 'released_at', 'superseded_by', 'words_erased_at', 'words', 'record', 'first_seq', 'last_seq',
] as const
const EVENT = [
  'event_id', 'type', 'v', 'quest_key', 'attempt', 'session_id', 'pane_id', 'occurred_at', 'observed_at', 'run_id', 'origin', 'file_id', 'file_offset', 'data',
] as const

export type AttemptRow = Record<(typeof ATTEMPT)[number] | 'sum', unknown>
export type EventRow = Record<(typeof EVENT)[number] | 'seq' | 'sum', unknown>
export interface TextRow { id: number; event_seq: number; quest_key: string; attempt: string; role: string; body: string | null; full_bytes: number; truncated: number; saved: number; erased_at: number | null; sum: number | null }

export function toAttempt(row: unknown): Attempt {
  const r = row as AttemptRow
  if (sumOf(ATTEMPT.map((c) => r[c])) !== r.sum) throw new DamagedRow(`attempt of ${String(r.quest_key)}`)
  return {
    questKey: r.quest_key as string, attempt: r.attempt as string, attemptId: r.attempt_id as string | null, ordinal: r.ordinal as number, current: r.current === 1,
    record: JSON.parse(r.record as string) as QuestRecord, project: r.project as string | null, seenAt: r.seen_at as number | null, clearedAt: r.cleared_at as number | null,
    releasedAt: r.released_at as number | null, supersededBy: r.superseded_by as string | null, wordsErasedAt: r.words_erased_at as number | null,
    words: JSON.parse(r.words as string) as Record<string, number>, firstSeq: r.first_seq as number, lastSeq: r.last_seq as number,
  }
}

export function fromAttempt(a: Attempt): unknown[] {
  const r = a.record
  const x = r.extra ?? {}
  const text = (k: string) => (typeof x[k] === 'string' ? (x[k] as string) : null)
  // Claude Code runs every helper and background command; a hired job says whose it is.
  const agent = text('agent') ?? (r.kind === 'hired' ? null : 'claude')
  const values = [
    a.questKey, a.attempt, a.attemptId, a.ordinal, a.current ? 1 : 0, r.kind, r.profile, r.nativeId, r.parentKey, r.sessionId, r.paneId,
    r.ownerLabel, r.ownerProof, a.project, agent, text('model'), r.state, whole(r.exitCode), whole(r.startedAt), whole(r.endedAt), whole(r.detachedAt), whole(r.lastObservedAt),
    text('receipt'), typeof x['receiptAt'] === 'number' ? whole(x['receiptAt'] as number) : null,
    isSeen(r) ? 1 : 0, whole(a.seenAt), isCleared(r) ? 1 : 0, whole(a.clearedAt),
    whole(a.releasedAt), a.supersededBy, whole(a.wordsErasedAt), JSON.stringify(a.words), JSON.stringify(r), a.firstSeq, a.lastSeq,
  ].map((v) => (typeof v === 'string' ? wellFormed(v) : v))
  return [...values, sumOf(values)]
}

export function eventValues(e: { id: string; type: string; v: number; questKey: string | null; attempt: string | null; sessionId: string | null; paneId: string | null; occurredAt: number | null; observedAt: number; run: string; origin: string; fileId: string | null; fileOffset: number | null; data: EventData }): unknown[] {
  const values = [e.id, e.type, e.v, e.questKey, e.attempt, e.sessionId, e.paneId, whole(e.occurredAt), whole(e.observedAt) ?? 0, e.run, e.origin, e.fileId, whole(e.fileOffset), JSON.stringify(e.data)]
    .map((v) => (typeof v === 'string' ? wellFormed(v) : v))
  return [...values, sumOf(values)]
}

export function toEvent(row: unknown): SavedEvent {
  const r = row as EventRow
  if (sumOf(EVENT.map((c) => r[c])) !== r.sum) throw new DamagedRow(`event ${String(r.seq)}`)
  return {
    seq: r.seq as number, type: r.type as string, questKey: r.quest_key as string | null, attempt: r.attempt as string | null,
    observedAt: r.observed_at as number, occurredAt: r.occurred_at as number | null, data: JSON.parse(r.data as string) as EventData,
  }
}

export const eventRowValues = (row: unknown): unknown[] => [...EVENT.map((c) => (row as EventRow)[c]), (row as EventRow).sum]

export const textSum = (role: string, body: string | null): number | null => (body === null ? null : sumOf([role, body]))
/** The words of a row, or null when they were erased, never saved, or are not what was written. */
export const textBody = (t: Pick<TextRow, 'role' | 'body' | 'sum'> | undefined): string | null =>
  t && t.body !== null && textSum(t.role, t.body) === t.sum ? t.body : null

const ACTIVE = ACTIVE_STATES.map((s) => `'${s}'`).join(', ')

export function statements(db: Db) {
  const p = (s: string): Stmt => db.prepare(s)
  const marks = (n: number) => Array(n).fill('?').join(',')
  return {
    addEvent: p(`INSERT INTO events(${EVENT.join(', ')}, sum) VALUES (${marks(EVENT.length + 1)})`),
    addText: p('INSERT INTO texts(event_seq, quest_key, attempt, role, body, full_bytes, truncated, saved, erased_at, sum) VALUES (?,?,?,?,?,?,?,?,?,?)'),
    hasEvent: p('SELECT seq FROM events WHERE event_id = ?'),
    anyEvent: p('SELECT 1 FROM events WHERE quest_key = ? LIMIT 1'),
    lastSeq: p('SELECT coalesce(max(seq), 0) AS s FROM events'),
    eventsOf: p('SELECT * FROM events WHERE quest_key = ? ORDER BY seq'),
    quitEvents: p("SELECT * FROM events WHERE type LIKE 'app.quit%' ORDER BY seq"),
    eventsFrom: p('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT 2000'),
    scrubFrom: p('SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?'),
    runsFrom: p("SELECT seq, quest_key, attempt, data LIKE '%\"older\":true%' AS older FROM events WHERE seq > ? AND type IN ('quest.found', 'quest.imported', 'quest.identified') AND quest_key LIKE 'helper|%' ORDER BY seq LIMIT ?"),
    lastOf: p('SELECT 1 FROM attempts WHERE quest_key = ? AND current = 1 AND last_seq = ?'),
    attempt: p('SELECT * FROM attempts WHERE quest_key = ? AND attempt = ?'),
    current: p('SELECT * FROM attempts WHERE quest_key = ? AND current = 1'),
    byRealId: p('SELECT * FROM attempts WHERE quest_key = ? AND attempt_id = ?'),
    attemptsOf: p('SELECT * FROM attempts WHERE quest_key = ? ORDER BY ordinal'),
    dropAttempts: p('DELETE FROM attempts WHERE quest_key = ?'),
    everyKey: p('SELECT DISTINCT quest_key FROM attempts'),
    count: p('SELECT count(*) AS n, max(words_erased_at) AS erased FROM attempts WHERE quest_key = ?'),
    boardKeys: p('SELECT quest_key FROM attempts WHERE kind = ? AND current = 1 AND released_at IS NULL'),
    currentKeys: p('SELECT quest_key FROM attempts WHERE kind = ? AND current = 1'),
    openKeys: p(`SELECT quest_key FROM attempts WHERE current = 1 AND state IN (${ACTIVE})`),
    putAttempt: p(`INSERT OR REPLACE INTO attempts(${ATTEMPT.join(', ')}, sum) VALUES (${marks(ATTEMPT.length + 1)})`),
    wanting: p(`SELECT * FROM attempts a
      WHERE last_seq > ? AND last_seq < ? AND state NOT IN (${ACTIVE}) AND attempt_id IS NOT NULL AND owner_proof IS NOT 'legacy' AND words_erased_at IS NULL
        AND coalesce(ended_at, started_at, last_observed_at) > ?
        AND NOT EXISTS (SELECT 1 FROM texts t WHERE t.quest_key = a.quest_key AND t.attempt = a.attempt AND t.role IN ('prompt', 'result'))
      ORDER BY last_seq DESC LIMIT ?`),
    text: p('SELECT * FROM texts WHERE event_seq = ? AND role = ?'),
    eraseTexts: p('UPDATE texts SET body = NULL, sum = NULL, erased_at = ? WHERE quest_key = ? AND body IS NOT NULL'),
    getMeta: p('SELECT value FROM meta WHERE key = ?'),
    setMeta: p('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)'),
    find: p(`SELECT t.quest_key AS questKey, t.attempt, t.role, t.event_seq AS seq, snippet(texts_fts, 0, '', '', '...', 16) AS snippet,
        a.state, a.project, a.started_at AS startedAt, a.ended_at AS endedAt
      FROM texts_fts JOIN texts t ON t.id = texts_fts.rowid JOIN attempts a ON a.quest_key = t.quest_key AND a.attempt = t.attempt
      WHERE texts_fts MATCH ? ORDER BY bm25(texts_fts), t.id DESC LIMIT ?`),
  }
}
export type Statements = ReturnType<typeof statements>

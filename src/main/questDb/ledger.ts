/** Writing the log: one event, its words, and what it does to its attempt. Used on the open database and on one being built (prepare.ts). */

import type { Teardown } from '@core/quests'
import type { Db } from './engine'
import { applyEvent, eventId, type AttemptTable, type Draft, type EventData, type EventType } from './facts'
import { eventValues, fromAttempt, textSum, toAttempt, toEvent, whole, type Statements } from './rows'
import { wellFormed, type Word } from './words'

/** An event about harNES itself, and not about a quest. */
export function appDraft(type: EventType, id: string, at: number | null, data: EventData, origin: Draft['origin'] = 'harnes'): Draft {
  return { type, v: 1, questKey: null, attempt: null, sessionId: null, paneId: null, occurredAt: at, origin, basis: id, fileId: null, fileOffset: null, data }
}

const code = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? '')
/** Not the file's trouble, nor the disk's: only this quest's. */
export const isOneQuests = (err: unknown): boolean => !code(err).startsWith('SQLITE_') || /^SQLITE_(CONSTRAINT|MISMATCH|TOOBIG|RANGE)/.test(code(err))

export class Ledger {
  readonly table: AttemptTable

  constructor(readonly db: Db, readonly sql: Statements, private readonly run: string, private readonly saveWords: () => boolean) {
    this.table = {
      get: (k, n) => {
        const row = sql.attempt.get(k, n)
        return row ? toAttempt(row) : null
      },
      count: (k) => (sql.count.get(k) as { n: number }).n,
      erasedAt: (k) => (sql.count.get(k) as { erased: number | null }).erased,
      put: (a) => void sql.putAttempt.run(...fromAttempt(a)),
    }
  }

  /**
   * An id already in the log is the same fact having happened AGAIN (the
   * attempt moved away from it and back, or no difference would have been
   * found): it is told apart by the event it follows.
   */
  insert(d: Draft, words: readonly Word[], at: number): void {
    const { sql, table } = this
    let id = wellFormed(eventId(d))
    if (sql.hasEvent.get(id)) {
      const last = d.questKey !== null && d.attempt !== null ? table.get(d.questKey, d.attempt)?.lastSeq : undefined
      id = `${id}|again:${last ?? (sql.lastSeq.get() as { s: number }).s}`
    }
    const data = words.length ? { ...d.data, said: words.map((w) => w.role) } : d.data
    const seq = Number(sql.addEvent.run(...eventValues({
      id, type: d.type, v: d.v, questKey: d.questKey, attempt: d.attempt, sessionId: d.sessionId, paneId: d.paneId, occurredAt: d.occurredAt, observedAt: at,
      run: this.run, origin: d.origin, fileId: d.fileId, fileOffset: d.fileOffset, data,
    })).lastInsertRowid)
    applyEvent({ seq, type: d.type, questKey: d.questKey, attempt: d.attempt, observedAt: whole(at) ?? 0, occurredAt: whole(d.occurredAt), data }, table)
    const keep = this.saveWords()
    for (const w of words) {
      const body = keep ? w.body : null
      sql.addText.run(seq, d.questKey, d.attempt, w.role, body, w.fullBytes, w.truncated ? 1 : 0, keep ? 1 : 0, null, textSum(w.role, body))
    }
  }

  /** Something that can only happen once: already there, it is left alone. */
  insertOnce(d: Draft, at: number): void {
    if (!this.sql.hasEvent.get(wellFormed(eventId(d)))) this.insert(d, [], at)
  }

  quit(t: Teardown, origin: Draft['origin'], at: number): void {
    const id = `${t.appStartedAt}:${t.at}`
    const say = (type: EventType, when: number | null, data: EventData) => this.insertOnce(appDraft(type, id, when, data, origin), at)
    say('app.quit', t.at, { appStartedAt: t.appStartedAt, covered: t.covered ?? null, intended: t.intended ?? null })
    if (t.processes) say('app.quit-signalled', t.at, { processes: t.processes })
    if (t.gone) say('app.quit-gone', null, { gone: t.gone, unverified: t.unverified ?? null })
  }

  /** Work every attempt out again from the events, passing over any that are damaged. Returns how many events there were. */
  replay(): number {
    this.db.exec('DELETE FROM attempts')
    let n = 0
    let from = 0
    for (;;) {
      const page = this.sql.eventsFrom.all(from) as Array<{ seq: number }>
      if (!page.length) return n
      for (const row of page) {
        n += 1
        try {
          applyEvent(toEvent(row), this.table)
        } catch (err) {
          if (!isOneQuests(err)) throw err
        }
      }
      from = page[page.length - 1]!.seq
    }
  }
}

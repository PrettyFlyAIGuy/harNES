/**
 * WHAT CAN STILL BE READ OF A DAMAGED DATABASE, copied event by event into the
 * new one: a bad page costs what was on it, not the history. The damaged file
 * is only looked at, through a copy.
 */

import type { Db, Engine } from './engine'
import { copyToLook } from './files'
import { eventRowValues, textBody, textSum, toEvent, type TextRow } from './rows'
import type { Statements } from './rows'

export interface Salvage {
  events: number
  /** Events known to have been there that could not be read. */
  lost: number
}

/** Give up after this many in a row are not there: past the end, or nothing left to find. */
const QUIET_RUN = 50_000

/** Inside the caller's transaction. Null: nothing in it can be read. */
export function salvage(engine: Engine, from: string, into: Statements): Salvage | null {
  for (const sides of [['', '-wal'], ['']] as const) {
    const copy = copyToLook(from, sides)
    let db: Db | null = null
    try {
      db = engine(copy.file, { timeout: 0 })
      const get = db.prepare('SELECT * FROM events WHERE seq = ?')
      const texts = db.prepare('SELECT * FROM texts WHERE event_seq = ?')
      let top: number | null = null
      for (const q of ['SELECT max(seq) AS n FROM events', "SELECT seq AS n FROM sqlite_sequence WHERE name = 'events'", 'SELECT max(last_seq) AS n FROM attempts']) {
        try {
          const n = (db.prepare(q).get() as { n: number | null } | undefined)?.n
          if (typeof n === 'number' && n > (top ?? 0)) top = n
        } catch {
          // Asked another way.
        }
      }
      const out: Salvage = { events: 0, lost: 0 }
      let quiet = 0
      for (let seq = 1; top === null ? quiet < QUIET_RUN : seq <= top; seq++) {
        let row: unknown
        try {
          row = get.get(seq)
          if (row !== undefined) toEvent(row)
        } catch {
          row = undefined
        }
        if (row === undefined) {
          quiet += 1
          if (top !== null) out.lost += 1
          continue
        }
        quiet = 0
        const values = eventRowValues(row)
        if (into.hasEvent.get(values[0])) continue
        const now = Number(into.addEvent.run(...values).lastInsertRowid)
        out.events += 1
        let said: TextRow[] = []
        try {
          said = texts.all(seq) as TextRow[]
        } catch {
          // Its words are gone; that it happened is not.
        }
        for (const t of said) {
          const body = textBody(t)
          into.addText.run(now, t.quest_key, t.attempt, t.role, body, t.full_bytes, t.truncated, t.saved, t.erased_at, textSum(t.role, body))
        }
      }
      if (out.events) return out
    } catch (err) {
      if (!String((err as { code?: unknown }).code ?? '').startsWith('SQLITE_') || /^SQLITE_(FULL|IOERR_WRITE)/.test(String((err as { code?: unknown }).code))) throw err
    } finally {
      try {
        db?.close()
      } catch {
        // It is a copy.
      }
      copy.done()
    }
  }
  return null
}

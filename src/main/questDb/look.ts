/**
 * IS THIS DATABASE SOUND, AND WHOSE -wal IS THAT? Asked of private copies, so
 * the files themselves are read by nothing until the answer is known.
 */

import type { Db, Engine } from './engine'
import { copyToLook, lstat } from './files'
import { whatIs, type FileKind } from './schema'

export interface Look {
  kind: FileKind
  /** Every page and index in order, and no event missing from the middle. */
  sound: boolean
  /** The database's own name, given when it was made. */
  id: string | null
  last: { seq: number; event: string } | null
  event(seq: number): string | null
}

/** Events that should be there and are not, beyond those already known to be. Null: it cannot be told. */
export function eventsMissing(db: Db): number | null {
  const { n, top } = db.prepare('SELECT count(*) AS n, coalesce(max(seq), 0) AS top FROM events').get() as { n: number; top: number }
  const counted = (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get() as { seq: number } | undefined)?.seq ?? 0
  const known = Number((db.prepare("SELECT value FROM meta WHERE key = 'gap'").get() as { value: string } | undefined)?.value ?? 0)
  return Number.isFinite(known) ? Math.max(counted, top) - n - known : null
}

/**
 * What is wrong with the file's own structure, or null. A value a rule refuses
 * (one row's damage) is left to its sum, which says whose it is.
 */
export function structureFault(db: Db): string | null {
  const said = (db.pragma('integrity_check(100)') as Array<{ integrity_check: string }>).map((r) => r.integrity_check)
  return said.find((x) => x !== 'ok' && !/^(CHECK constraint failed|NULL value in|NUMERIC value in|TEXT value in|non-)/.test(x)) ?? null
}

/** Look at a copy. Null: SQLite cannot make sense of it. */
function lookAt<T>(engine: Engine, from: string, sides: readonly string[], use: (l: Look) => T): T | null {
  const copy = copyToLook(from, sides)
  let db: Db | null = null
  try {
    db = engine(copy.file, { timeout: 0 })
    const kind = whatIs(db)
    if (kind !== 'ours') return use({ kind, sound: kind === 'empty', id: null, last: null, event: () => null })
    const sound = structureFault(db) === null && eventsMissing(db) === 0
    const id = (db.prepare("SELECT value FROM meta WHERE key = 'id'").get() as { value: string } | undefined)?.value ?? null
    const last = (db.prepare('SELECT seq, event_id AS event FROM events ORDER BY seq DESC LIMIT 1').get() as { seq: number; event: string } | undefined) ?? null
    const at = db.prepare('SELECT event_id AS event FROM events WHERE seq = ?')
    return use({ kind, sound, id, last, event: (seq) => (at.get(seq) as { event: string } | undefined)?.event ?? null })
  } catch (err) {
    if (/^SQLITE_(CORRUPT|NOTADB|ERROR|IOERR_SHORT_READ)/.test(String((err as { code?: unknown }).code ?? ''))) return null
    throw err
  } finally {
    try {
      db?.close()
    } catch {
      // It is a copy.
    }
    copy.done()
  }
}

export type LeftoverVerdict =
  /** Nothing left over, or it continues this database: open it as it is. */
  | 'open'
  /** It belongs to another file, or spoils this one: set it aside and open the database alone. */
  | 'without'
  /** Neither can be read. */
  | 'damaged'
  | 'newer'

/**
 * A -wal IS THERE BEFORE ANYTHING OPENED THE DATABASE: a crash left it, or the
 * file it belonged to has been replaced under it. SQLite would read it in
 * either way. It is used only if the two together are sound and hold
 * everything the database holds alone.
 */
export function judgeLeftover(engine: Engine, file: string): LeftoverVerdict {
  if ((lstat(`${file}-wal`)?.size ?? 0) === 0) return 'open'
  const alone = lookAt(engine, file, [''], (l) => ({ kind: l.kind, sound: l.sound, id: l.id, last: l.last }))
  if (alone?.kind === 'newer') return 'newer'
  return lookAt(engine, file, ['', '-wal'], (both): LeftoverVerdict => {
    if (both.kind === 'newer') return 'newer'
    // Killed while it was being made: nothing in it yet, and it is made again.
    if (both.kind === 'empty' && (!alone || alone.kind === 'empty')) return 'open'
    if (both.kind !== 'ours' || !both.sound) return alone?.sound && alone.kind === 'ours' ? 'without' : 'damaged'
    // Alone it is unfinished (made, or folded in, only partly): the -wal is the rest of it.
    if (!alone?.sound || alone.kind !== 'ours') return 'open'
    return alone.id === both.id && (alone.last === null || both.event(alone.last.seq) === alone.last.event) ? 'open' : 'without'
  }) ?? (alone?.sound && alone.kind === 'ours' ? 'without' : 'damaged')
}

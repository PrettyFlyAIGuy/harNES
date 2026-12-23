/**
 * ONE harNES AT A TIME. A store that opens the database looks at the files
 * beside it, and may move them; with another one writing, what it sees is half
 * of something. So whoever has the database holds a lock for as long as it
 * runs, on a small file of its own (`owner.db`, always empty). The system
 * drops the lock when the process ends, however it ends: it is never stale.
 *
 * Readers (sqlite3) do not ask for it.
 */

import path from 'node:path'
import type { Db, Engine } from './engine'
import { prepareFolder } from './files'

/** Take it. Throws SQLITE_BUSY while another store has it. Null: this drive cannot say, and the database itself will answer. */
export function takeOwner(engine: Engine, file: string): Db | null {
  prepareFolder(file)
  let db: Db | null = null
  try {
    db = engine(path.join(path.dirname(file), 'owner.db'), { timeout: 0 })
    db.exec('BEGIN EXCLUSIVE')
    return db
  } catch (err) {
    try {
      db?.close()
    } catch {
      // Never opened.
    }
    const code = String((err as { code?: unknown }).code ?? '')
    if (code.startsWith('SQLITE_BUSY') || code === 'HARNES_ENGINE') throw err
    return null
  }
}

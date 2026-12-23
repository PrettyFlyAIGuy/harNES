/**
 * EVERYTHING SLOW ABOUT HAVING A DATABASE, done before it is opened for use and
 * away from the board: making it, checking it, repairing it, taking in what
 * older versions saved. In the app this runs in a worker (questPrepare.ts).
 *
 * A NEW FILE IS NEVER SEEN HALF MADE. A new or repaired database is built
 * under another name, whole and checked, and takes its place with one rename.
 * Until then what was there is still there, so stopped at any point it is
 * simply begun again. This function touches the live file in no other way
 * than SQLite's own.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { questKey, type QuestRecord } from '@core/quests'
import type { Db, Engine } from './engine'
import { diffRecord, soundRecord } from './facts'
import { asideName, buildName, clearLeft, keepAs, looksReadable, lstat, prepareFolder, checkFile, setAsideLeftover, SIDES } from './files'
import { Ledger, appDraft } from './ledger'
import type { LegacySource } from './legacy'
import { eventsMissing, judgeLeftover, structureFault } from './look'
import { statements, toAttempt } from './rows'
import { salvage } from './salvage'
import { createSchema, setUpConnection, whatIs } from './schema'
import { splitWords } from './words'

export interface ImportCount {
  source: string
  records: number
  imported: number
  /** Already on record, so nothing to add. */
  known: number
  quits: number
}

/** Which database harNES last wrote to, and how far it had got. Kept outside it. */
export interface Mark {
  id: string
  seq: number
}

export interface Job {
  file: string
  now: number
  run: string
  words: boolean
  /** Where harNES last left it. */
  last: Mark | null
  /** SQLite has already found it damaged, whatever a check says. */
  damaged: boolean
}

export interface Tools {
  engine: Engine
  legacy: () => LegacySource[]
  project?: (r: QuestRecord) => string | null
  /** A repair has begun: it can take a while. */
  repairing?: () => void
}

export interface Prepared {
  /** What the owner should be told, by what it is about. */
  notices: Array<[string, string]>
  aside: string | null
  imports: ImportCount[]
  /** For the app's log. */
  log: Array<[string, Record<string, unknown>]>
}

const raise = (c: string, why: string): Error => Object.assign(new Error(why), { code: c })

export function prepare(job: Job, tools: Tools): Prepared {
  const { file } = job
  const out: Prepared = { notices: [], aside: null, imports: [], log: [] }
  prepareFolder(file)
  clearLeft(file)
  dropHalfKept(file)
  for (const side of SIDES) checkFile(file + side)
  const st = lstat(file)
  const wal = (lstat(`${file}-wal`)?.size ?? 0) > 0
  if (!st) {
    // Its -wal alone is no database, and must not be read into the next one.
    if (wal) setAsideLeftover(file, job.now)
    if (job.last) out.notices.push(['file', 'The quest database was gone. A new one was started with the quests on the board.'])
    build(job, tools, out, null)
    return out
  }
  if (st.size === 0 && !wal) {
    build(job, tools, out, null)
    return out
  }
  let bad = job.damaged
  if (!bad) {
    const verdict = looksReadable(file) ? judgeLeftover(tools.engine, file) : 'damaged'
    if (verdict === 'newer') throw raise('HARNES_NEWER', 'a newer harNES wrote it')
    if (verdict === 'without') {
      const kept = setAsideLeftover(file, job.now)
      out.log.push(['quest-db-leftover', { kept }])
      out.notices.push(['leftover', `Changes left beside the quest database did not belong to it. They were kept as ${path.basename(kept)}.`])
    }
    bad = verdict === 'damaged' || !settle(job, tools, out)
  }
  if (bad) build(job, tools, out, asideName(file, job.now))
  tellOfOthers(job, tools, out)
  return out
}

/** Read it through, and put on record what is new about it. False: it is damaged, and has not been written to. */
function settle(job: Job, tools: Tools, out: Prepared): boolean {
  let db: Db | null = null
  try {
    db = tools.engine(job.file, { timeout: 200 })
    setUpConnection(db)
    const kind = whatIs(db)
    if (kind === 'newer') throw raise('HARNES_NEWER', 'a newer harNES wrote it')
    if (kind !== 'ours' || structureFault(db)) return false
    const led = new Ledger(db, statements(db), job.run, () => job.words)
    const mark = markOf(led)
    if (job.last && mark.id !== job.last.id) {
      out.notices.push(['file', 'The quest database is not the one harNES last used. It is being used now, and the quests on the board go into it.'])
    } else if (job.last && mark.seq < job.last.seq) {
      out.notices.push(['file', `The quest database is an older copy than the one harNES last saved: ${job.last.seq - mark.seq} later changes are not in it. It is being used, and the quests on the board go into it.`])
    }
    const missing = eventsMissing(db)
    const behind = job.last && mark.id === job.last.id ? Math.max(0, job.last.seq - mark.seq) : 0
    if (missing === 0 && !behind && imported(led)) return true
    db.exec('BEGIN IMMEDIATE')
    // THE SEAM, in the history itself: what follows was not written after what is missing here.
    if (behind) led.insert(appDraft('db.older', `${mark.seq}:${job.last!.seq}:${job.now}`, null, { at: mark.seq, had: job.last!.seq, behind }), [], job.now)
    if (missing !== 0) {
      const known = Number((led.sql.getMeta.get('gap') as { value: string } | undefined)?.value ?? 0) || 0
      led.sql.setMeta.run('gap', String(known + (missing ?? 0)))
      led.insert(appDraft('db.gap', `${known}:${missing}`, null, { missing }), [], job.now)
      out.log.push(['quest-db-gap', { missing }])
      out.notices.push(['gap', 'Part of the saved quest history was changed by something other than harNES.'])
    }
    importInto(led, job, tools, out)
    db.exec('COMMIT')
    return true
  } catch (err) {
    if (/^SQLITE_(CORRUPT|NOTADB|ERROR|INTERNAL|FORMAT|SCHEMA)/.test(String((err as { code?: unknown }).code ?? ''))) return false
    throw err
  } finally {
    try {
      db?.close()
    } catch {
      // Damaged: what is there is dealt with next.
    }
  }
}

export function markOf(led: Pick<Ledger, 'sql'>): Mark {
  return { id: (led.sql.getMeta.get('id') as { value: string }).value, seq: (led.sql.lastSeq.get() as { s: number }).s }
}

/** Make a database: a new one, or a repaired one from the damaged one there, which is then kept as `aside`. */
function build(job: Job, tools: Tools, out: Prepared, aside: string | null): void {
  const { file } = job
  const temp = buildName(file)
  const clear = () => {
    for (const side of SIDES) fs.rmSync(temp + side, { force: true })
  }
  clear()
  if (aside) tools.repairing?.()
  let db: Db | null = null
  let told: string | null = null
  try {
    fs.closeSync(fs.openSync(temp, 'wx', 0o600))
    db = tools.engine(temp)
    setUpConnection(db)
    // Nobody reads it until it is done, and then it goes to the drive at once.
    db.pragma('journal_mode = MEMORY')
    db.pragma('synchronous = OFF')
    createSchema(db)
    const led = new Ledger(db, statements(db), job.run, () => job.words)
    db.exec('BEGIN')
    led.sql.setMeta.run('id', crypto.randomUUID())
    if (aside) {
      const got = salvage(tools.engine, file, led.sql)
      led.insert(appDraft('db.salvaged', path.basename(aside), null, { events: got?.events ?? 0, lost: got?.lost ?? null }), [], job.now)
      led.replay()
      out.log.push(['quest-db-repaired-file', { kept: aside, events: got?.events ?? 0, lost: got?.lost ?? null }])
      told = got
        ? `The saved quests were damaged. ${got.lost ? 'What could be read' : 'All of them'} went into a new file, and the damaged one was kept as ${path.basename(aside)}.`
        : `The saved quests could not be read. They were kept as ${path.basename(aside)} and a new file was started.`
    }
    importInto(led, job, tools, out)
    db.exec('COMMIT')
    const fault = structureFault(db)
    if (fault) throw raise('SQLITE_IOERR', `the new database is not sound: ${fault}`)
    db.pragma('journal_mode = WAL')
    db.close()
    const fd = fs.openSync(temp, 'r+')
    try {
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
  } catch (err) {
    try {
      if (db?.open) db.close()
    } catch {
      // It is thrown away below.
    }
    clear()
    throw err
  }
  if (aside) {
    // THE DAMAGED ONE UNDER ITS OTHER NAME FIRST, then the new one over it: at no point is there neither.
    for (const side of ['', '-wal']) if (lstat(file + side)) keepAs(file + side, aside + side)
    fs.renameSync(temp, file)
    for (const side of ['-wal', '-shm', '-journal']) fs.rmSync(file + side, { force: true })
    out.aside = aside
    if (told) out.notices.push(['aside', told])
    return
  }
  if (lstat(file)?.size === 0) fs.rmSync(file, { force: true })
  try {
    // Never over one that another harNES has put there meanwhile: that one is used.
    fs.linkSync(temp, file)
    clear()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST' || lstat(file)) clear()
    else fs.renameSync(temp, file)
  }
}

/** Kept under its other name by a repair that was stopped before the rename: still the live file, so not aside at all. */
function dropHalfKept(file: string): void {
  const st = lstat(file)
  if (!st || st.nlink === 1) return
  const dir = path.dirname(file)
  for (const name of fs.readdirSync(dir)) {
    if (!/\.unreadable-.*\.db$/.test(name)) continue
    const at = path.join(dir, name)
    if (lstat(at)?.ino === st.ino) for (const side of SIDES) fs.rmSync(at + side, { force: true })
  }
}

/** Databases set aside whose history was never taken into this one: the owner is told where they are. */
function tellOfOthers(job: Job, tools: Tools, out: Prepared): void {
  const dir = path.dirname(job.file)
  const names = fs.readdirSync(dir).filter((n) => /\.unreadable-.*\.db$/.test(n))
  if (!names.length) return
  const db = tools.engine(job.file, { timeout: 200 })
  try {
    const has = db.prepare("SELECT 1 FROM events WHERE type = 'db.salvaged' AND event_id LIKE '%' || ? || '%'")
    const left = names.filter((n) => !has.get(n))
    if (left.length) out.notices.push(['others', `${left.length === 1 ? 'An earlier quest database is' : `${left.length} earlier quest databases are`} not part of the history harNES shows: ${left.map((n) => path.join(dir, n)).join(', ')}.`])
  } finally {
    db.close()
  }
}

const SOURCES = ['quests.json', 'layout.json'] as const
const marked = (led: Ledger, name: string): boolean => led.sql.getMeta.get(`import:${name}`) !== undefined
const imported = (led: Ledger): boolean => SOURCES.every((s) => marked(led, s))

/**
 * WHAT OLDER VERSIONS SAVED, each source once, its mark in the same
 * transaction. A quest already on record is left as it is; what the old file
 * says of an earlier attempt goes in beside it.
 */
function importInto(led: Ledger, job: Job, tools: Tools, out: Prepared): void {
  if (imported(led)) return
  const { sql } = led
  for (const src of tools.legacy()) {
    if (src.state === 'unreadable' || marked(led, src.name)) continue
    const n: ImportCount = { source: src.name, records: src.records.length, imported: 0, known: 0, quits: 0 }
    for (const given of src.records) {
      const { bare, words } = splitWords(soundRecord(given))
      const key = questKey(bare)
      const row = sql.current.get(key)
      if (row) toAttempt(row)
      if (row && (bare.attemptId === null || sql.byRealId.get(key, bare.attemptId))) {
        n.known += 1
        continue
      }
      const project = tools.project?.(given) ?? (given.paneId ? src.folders?.[given.paneId] : undefined) ?? null
      const [d] = diffRecord(bare, key, { now: job.now, current: null, find: () => null, count: 0, project, imported: true })
      led.insert(row ? { ...d!, data: { ...d!.data, older: true } } : d!, words, job.now)
      n.imported += 1
    }
    for (const t of src.teardowns ?? []) {
      led.quit(t, 'import', job.now)
      n.quits += 1
    }
    if (src.records.length || n.quits) {
      led.insert(appDraft('import.done', src.name, null, { ...n }, 'import'), [], job.now)
      out.imports.push(n)
      out.log.push(['quest-db-imported', { ...n }])
    }
    sql.setMeta.run(`import:${src.name}`, JSON.stringify({ at: job.now, ...n }))
  }
}

/** The once-a-day look at a database in use, from a connection of its own. Null: sound. */
export function inspect(engine: Engine, file: string): string | null {
  const db = engine(file, { readonly: true, fileMustExist: true, timeout: 200 })
  try {
    return structureFault(db)
  } finally {
    db.close()
  }
}

/**
 * THE QUEST DATABASE (docs/QUEST-DB.md): every quest harNES has seen, for good.
 *
 * THE RULES. Whatever happens, these hold (test/questDb/questDb.rules.test.ts
 * plays random histories against them):
 *
 *  1. NOTHING SAID IS LOST. A change joins the queue as it is said and leaves it
 *     only when its transaction has landed. What cannot be written is kept in the
 *     waiting file, for this run or the next.
 *  2. NOTHING IS SAID TWICE. The same thing said again, read again or taken in
 *     again adds nothing. The same thing HAPPENING again is a new event.
 *  3. WHERE A QUEST STANDS FOLLOWS FROM ITS EVENTS, and from nothing else: its
 *     state, its marks and which words are its own. It is what was last said.
 *  4. EVENTS ARE NEVER CHANGED OR REMOVED. Words can be erased, and stay so.
 *  5. TROUBLE STAYS WHERE IT IS. One quest's damage stops no other quest.
 *  6. ONLY THE FILE THAT WAS OPENED IS WRITTEN, and nothing of the owner's is
 *     written over or thrown away.
 *  7. IF IT IS NOT SAVING, IT SAYS SO. And it never throws into the board, nor
 *     holds it up: what is slow is done elsewhere (prepare.ts).
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { cleanTeardowns, isActive, questKey, type QuestRecord, type Teardown } from '@core/quests'
import { log } from '../log'
import { loadEngine, type Db, type Engine } from './engine'
import { applyEvent, diffRecord, sameAttempt, sameNews, soundRecord, type Attempt, type Draft, type EventData, type EventType, type SavedEvent } from './facts'
import { identity, lstat, sameIdentity, type Identity } from './files'
import { Ledger, appDraft, isOneQuests } from './ledger'
import type { LegacySource } from './legacy'
import { markOf, prepare, type ImportCount, type Job, type Mark, type Prepared, type Tools } from './prepare'
import { takeOwner } from './owner'
import { statements, textBody, toAttempt, toEvent, type Statements, type TextRow } from './rows'
import { setUpConnection, whatIs } from './schema'
import { appendWaiting, keepReserve, readWaiting, removeWaiting, rewriteWaiting, spendReserve, waitingFile, type Entry } from './waiting'
import { inRecord, joinWords, makeWord, splitWords, wellFormed, type Word, type WordRole } from './words'

export type QuestDbProblem = 'engine' | 'newer' | 'unsafe' | 'read-only' | 'disk-full' | 'locked' | 'io'

export interface QuestDbStatus {
  /** `off`: there is none on purpose (the demo board). */
  state: 'saving' | 'not-saving' | 'off'
  problem: QuestDbProblem | null
  /** For the user, or null when there is nothing to say. */
  message: string | null
  /** Since when nothing has been saved. */
  since: number | null
  /** An unreadable database put aside this run. */
  setAside: string | null
}

/** Words a reader has and no record carries. */
export interface QuestWords {
  key: string
  /** The attempt they belong to; null: the one it is on now. */
  attempt: string | null
  role: 'prompt' | 'result'
  text: string
  /** Its size at the source, when the reader had already cut it. */
  fullBytes?: number
  truncated?: boolean
}

export interface SearchHit {
  questKey: string
  attempt: string
  role: string
  seq: number
  snippet: string
  state: string
  project: string | null
  startedAt: number | null
  endedAt: number | null
}

export interface EraseResult {
  /** False when nothing was erased: the database could not be used. */
  ok: boolean
  fields: number
  /** The write-ahead file was emptied too. False while another program is reading; tried again each tick. */
  walCleared: boolean
}

/** A quest as saved: its record with its words back in it, and the roles whose words are not held (erased, or never saved). */
export interface Standing {
  attempt: Attempt
  record: QuestRecord
  silent: string[]
}

/** An ended quest whose prompt and result have still to be fetched. */
export interface Wanted {
  key: string
  attempt: string
  record: QuestRecord
  seq: number
}

export interface QuestDbOptions {
  /** Null: no database (the demo board, a smoke run). */
  file: string | null
  appStartedAt?: number
  appVersion?: string
  now?: () => number
  /** Save the words of quests (the setting). */
  words?: boolean
  engine?: () => Engine
  /** What older versions saved, read when the database is new to it. */
  legacy?: () => LegacySource[]
  /** The project folder a record's pane is in. */
  project?: (r: QuestRecord) => string | null
  onStatus?: (s: QuestDbStatus) => void
  /**
   * WHERE THE SLOW WORK IS DONE (questPrepare: a worker). Absent, it is done here and
   * now, as the tests want it. `stop` leaves it unfinished, which is safe at any point.
   */
  elsewhere?: { prepare(job: Job, repairing: () => void): Promise<Prepared>; inspect(file: string): Promise<string | null>; stop(): void }
  /** The most time one flush may hold up the board, in ms. Absent: as long as it takes. */
  slice?: number
}

/** How long a write may wait on another program, in ms: it holds up the board. */
const BUSY_MS = 50
const BUSY_AT_QUIT_MS = 1_500
/** A lock shorter than this is ordinary and not worth telling anyone. */
const LOCK_GRACE_MS = 10_000
/**
 * DONE IN ONE TICK WHATEVER THE CLOCK SAYS: on a busy Mac most of a slice goes to
 * other programs, and a board that is only ever begun on keeps new changes waiting.
 */
const LEAST_LOOKED = 250
const LEAST_WRITTEN = 40

/** After a failed write or open: how long until the next try. */
const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000, 60_000]
/** Words for a quest not on record yet are kept this many deep. */
const LOOSE_MAX = 500
/** An `extra` key that alone changes one quest this many times is a heartbeat nobody listed: that quest's, until the last look. */
const MUTE_AFTER = 20
/** One write takes at most this many: a queue grown long while nothing could be written must not hold up the board. */
const BATCH = 2_000
/** Past this, only the last word on each attempt is kept waiting. No attempt is dropped. */
const QUEUE_MAX = 20_000
/** The write-ahead file is folded into the database once it is this big. */
const WAL_MAX = 4 << 20

/** How often the file's structure is checked while harNES runs. It always is at the start. */
const CHECK_EVERY_MS = 24 * 60 * 60_000
/** Changes said while the database is being got ready are put in the waiting file after this long. */
const READY_GRACE_MS = 10_000
/** What the next run is told of this one is written this often, when nothing else is. */
const NOTE_EVERY_MS = 30_000
/** Where it had got to is noted this often. */
const MARK_EVERY_MS = 60_000
/** Quests looked through at a time for words still to be fetched. */
const WANTING_SPAN = 2_000
/** Rows whose sums are checked in one quiet tick, about a millisecond's work. */
const SCRUB = 250
/** A file repaired this often in one run is not the trouble. */
const REPAIR_MAX = 3

const NONE: ReadonlySet<string> = new Set()

const code = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? '')
/** The file is damaged. Our own SQL never changes, so SQLite finding fault with IT means the tables are not what they were. */
const isCorrupt = (err: unknown): boolean => /^SQLITE_(CORRUPT|NOTADB|ERROR|INTERNAL|FORMAT|SCHEMA)/.test(code(err)) || code(err) === 'HARNES_FOREIGN'
function fullDisk(file: string): boolean {
  try {
    const st = fs.statfsSync(path.dirname(path.dirname(file)))
    return st.bavail * st.bsize < 1 << 20
  } catch {
    return false
  }
}

function problemOf(err: unknown, file?: string | null): QuestDbProblem {
  const c = code(err)
  if (c === 'HARNES_NEWER') return 'newer'
  if (c === 'HARNES_ENGINE') return 'engine'
  if (c === 'HARNES_UNSAFE') return 'unsafe'
  if (c.startsWith('SQLITE_FULL') || c === 'ENOSPC' || c === 'EDQUOT') return 'disk-full'
  if (c.startsWith('SQLITE_BUSY') || c.startsWith('SQLITE_LOCKED')) return 'locked'
  // APFS reports a full disk as a plain write error.
  if ((c.startsWith('SQLITE_IOERR') || c === 'EIO') && file && fullDisk(file)) return 'disk-full'
  if (c.startsWith('SQLITE_READONLY') || c.startsWith('SQLITE_PERM') || c.startsWith('SQLITE_CANTOPEN') || c === 'EACCES' || c === 'EPERM' || c === 'EROFS') return 'read-only'
  return 'io'
}

const WHY: Record<QuestDbProblem, string> = {
  engine: 'its database could not be loaded',
  newer: 'they were last saved by a newer version of harNES',
  unsafe: 'its folder or files are not yours alone',
  'read-only': 'its folder cannot be written to',
  'disk-full': 'the disk is full',
  locked: 'another program, or another harNES, is using the file',
  io: 'the file could not be written',
}

const raise = (c: string, why: string): Error => Object.assign(new Error(why), { code: c })
const print = (s: string): string => crypto.createHash('sha1').update(s).digest('base64')

/** A quest's current attempt as saved, and a fingerprint, in memory only, of each of its words. */
interface Seen {
  a: Attempt
  words: Map<string, string>
}

type Queued = Entry & { spilled?: boolean }

export class QuestDb {
  private db: Db | null = null
  private sql: Statements | null = null
  private led: Ledger | null = null
  /** Since when the database is being got ready, elsewhere. */
  private preparing: number | null = null
  /** Where the database had got to when last known, and when that was last noted outside it. */
  private mark: Mark | null = null
  private markedAt = -Infinity
  private checkedAt = 0
  private repairs = 0
  private engine: Engine | null = null
  /** The file as it was when last known to be ours: any other is not written to. */
  private opened: Identity | null = null
  /** Held from the first opening to the end: no other harNES uses this database meanwhile. */
  private owner: Db | null = null
  private readonly file: string | null
  private readonly now: () => number
  private readonly runId: string
  private readonly startedAt: number
  private wordsOn: boolean
  private closed = false

  private queue: Queued[] = []
  /** Kept in `meta`, for the next run: not history, and always the latest. Written with the next change, or after a while. */
  private notesFor = new Map<string, () => string>()
  private notedAt = -Infinity
  private notesSaid = new Map<string, string>()
  private n = 0
  /** What the last write held, until the file is next found to be the one it went to. */
  private recent: Queued[] = []
  /** By quest key, the record last said. */
  private said = new Map<string, QuestRecord>()
  /** By quest key, how it is saved. Filled as quests come up. */
  private seen = new Map<string, Seen>()
  /** Quests on the board as said, by kind. */
  private board = new Map<string, Set<string>>()
  /** Runs whose waiting entries have been taken in, and how far. */
  private took = new Map<string, number>()
  private spillFailed: unknown = null
  private hasSpilled = false
  /** Bytes of the waiting file this run has read or written. */
  private spilledBytes = 0

  /** Prompts and results, and the last handed over for each, as fingerprints. */
  private loose = new Map<string, QuestWords>()
  private handed = new Map<string, string>()
  private notes: Array<{ type: EventType; basis: string; at: number; data: EventData }> = []
  private quitList: readonly Teardown[] = []
  private quitsKnown = new Map<number, string>()
  private moves = new Map<string, number>()
  private muted = new Map<string, Set<string>>()
  private lastLook = false
  private dataVersion: unknown = null
  private walDirty = false

  private problem: QuestDbProblem | null = null
  private failingSince: number | null = null
  private tries = 0
  private nextTry = 0
  private lastFlush = -Infinity
  private asideAs: string | null = null
  /** What the owner should know though saving goes on, by what it is about. */
  private notices = new Map<string, string>()
  private stuck = new Map<string, Queued>()
  private told = ''
  readonly imports: ImportCount[] = []

  constructor(private readonly opts: QuestDbOptions) {
    this.file = opts.file
    this.now = opts.now ?? Date.now
    this.startedAt = opts.appStartedAt ?? this.now()
    this.runId = `${this.startedAt}-${crypto.randomBytes(3).toString('hex')}`
    this.wordsOn = opts.words !== false
    if (!this.file) return
    this.takeWaiting()
    this.mark = this.readMark()
    this.open()
  }

  // --- opening ------------------------------------------------------------------

  /** Get it ready, here or elsewhere, and open it. */
  private open(damaged = false): void {
    if (this.preparing !== null) return
    const file = this.file!
    const job: Job = { file, now: this.now(), run: this.runId, words: this.wordsOn, last: this.mark, damaged }
    this.checkedAt = job.now
    try {
      if (!this.engine) {
        try {
          this.engine = (this.opts.engine ?? loadEngine)()
        } catch (err) {
          throw raise('HARNES_ENGINE', String(err))
        }
      }
      this.owner ??= takeOwner(this.engine, file)
      const out = this.opts.elsewhere
      if (!out) {
        const tools: Tools = { engine: this.engine, legacy: this.opts.legacy ?? (() => []), ...(this.opts.project ? { project: this.opts.project } : {}) }
        this.attach(prepare(job, tools))
        return
      }
      this.preparing = job.now
      out.prepare(job, () => {
        this.notices.set('repair', 'Repairing the quest history. New quests are saved once it is done.')
        this.tell()
      }).then((done) => {
        this.preparing = null
        if (this.closed) return
        try {
          this.attach(done)
        } catch (err) {
          this.openFailed(err)
        }
      }, (err) => {
        this.preparing = null
        if (!this.closed) this.openFailed(err)
      })
    } catch (err) {
      this.openFailed(err)
    }
  }

  private openFailed(err: unknown): void {
    this.notices.delete('repair')
    // Half open is not open: all of it is done again next time.
    this.letGo()
    this.failed(err)
  }

  /** It is ready: open it for use. Quick, whatever its size. */
  private attach(done: Prepared): void {
    const file = this.file!
    this.notices.delete('repair')
    for (const [k, v] of done.notices) this.notices.set(k, v)
    // Taking in what an older harNES saved is what the first start is for: nothing to warn of.
    for (const [msg, ctx] of done.log) log[msg === 'quest-db-imported' ? 'info' : 'warn'](msg, ctx)
    if (done.aside) this.asideAs = done.aside
    this.imports.push(...done.imports)
    const db = this.engine!(file, { timeout: BUSY_MS, fileMustExist: true })
    this.db = db
    setUpConnection(db)
    if (whatIs(db) !== 'ours') throw raise('HARNES_FOREIGN', 'not a quest database')
    db.pragma('journal_mode = WAL')
    // Every commit is handed to the drive before it counts, so a crash of harNES or of the
    // Mac loses none. `thorough` adds what only a power cut can take back.
    db.pragma('synchronous = FULL')
    db.pragma('checkpoint_fullfsync = ON')
    // Folded in by `foldWal` alone, so a change to the main file is either ours or somebody else's.
    db.pragma('wal_autocheckpoint = 0')
    this.sql = statements(db)
    this.led = new Ledger(db, this.sql, this.runId, () => this.wordsOn)
    this.opened = identity(file)
    this.dataVersion = db.pragma('data_version', { simple: true })
    this.write(() => this.led!.insertOnce(appDraft('app.started', this.runId, this.startedAt, { version: this.opts.appVersion ?? null, words: this.wordsOn }), this.now()))
    this.skipTaken()
    keepReserve(file)
    this.good()
  }

  /** How far the sums have been checked, by event, and whether to the end. */
  private scrubbed = 0
  private scrubDone = false
  /** Quests with nothing left of them to work from: recorded as new. */
  private anew = new Set<string>()

  // WHERE IT HAD GOT TO, kept beside the board's own files and not with the
  // database, so an older copy put in its place is seen to be one.
  private markFile(): string {
    return path.join(path.dirname(path.dirname(this.file!)), 'questdb-at.json')
  }

  private readMark(): Mark | null {
    try {
      const o = JSON.parse(fs.readFileSync(this.markFile(), 'utf8')) as Mark
      return typeof o.id === 'string' && Number.isSafeInteger(o.seq) ? { id: o.id, seq: o.seq } : null
    } catch {
      return null
    }
  }

  private noteMark(now: boolean): void {
    if (!this.led) return
    try {
      this.mark = markOf(this.led)
      if (!now && Math.abs(this.now() - this.markedAt) < MARK_EVERY_MS) return
      this.markedAt = this.now()
      const temp = `${this.markFile()}.tmp`
      fs.writeFileSync(temp, JSON.stringify(this.mark), { mode: 0o600 })
      fs.renameSync(temp, this.markFile())
    } catch (err) {
      log.once('warn', 'quest-db-mark', 'quest-db-mark-failed', { err: String(err) })
    }
  }

  /** Remembered of the database, and to be asked of it again. */
  private forget(): void {
    this.seen.clear()
    this.anew.clear()
    this.aheadOf.clear()
    this.notesSaid.clear()
    this.scrubbed = 0
    this.scrubDone = false
    this.board.clear()
    this.quitsKnown.clear()
    this.dataVersion = null
  }

  /** The database is not the one it was: what was last said is said again, and what the last write held is written again. */
  private askAgain(): void {
    this.forget()
    // A note is about the file it was meant for.
    this.files += 1
    this.notesFor.clear()
    this.said.clear()
    this.handed.clear()
    this.queue = [...this.recent, ...this.queue]
    this.recent = []
  }

  /**
   * CLOSE WITHOUT WRITING. The last connection to close folds the -wal into
   * whatever file is there now. One held open beside it, read only, stops that.
   */
  private letGo(): void {
    const db = this.db
    this.db = null
    this.sql = null
    this.led = null
    this.opened = null
    this.forget()
    if (!db) return
    let guard: Db | null = null
    try {
      guard = this.engine!(this.file!, { readonly: true, fileMustExist: true, timeout: 0 })
      guard.prepare('SELECT count(*) FROM sqlite_schema').get()
    } catch {
      // Then there is nothing there for SQLite to spoil, or it cannot be read.
    }
    for (const d of [db, guard]) {
      try {
        d?.close()
      } catch {
        // Closing one that is broken.
      }
    }
  }

  /**
   * IS THIS STILL THE FILE THAT WAS OPENED? Moved, replaced, emptied or written
   * over, the open connection would go on without a word, into a file nobody
   * can find or on top of one the owner has just put back.
   */
  private checkFile(): void {
    const at = identity(this.file!)
    if (sameIdentity(at, this.opened)) {
      this.recent = []
      return
    }
    log.warn('quest-db-file-changed', { there: at !== null, same: at?.ino === this.opened?.ino })
    this.letGo()
    this.askAgain()
    // What is there now is looked at like any other, against where this one had got to.
    this.open()
  }

  private good(): void {
    this.problem = null
    this.failingSince = null
    this.tries = 0
    this.nextTry = 0
    this.tell()
  }

  private bad(problem: QuestDbProblem, err: unknown): void {
    const now = this.now()
    this.problem = problem
    this.failingSince ??= now
    this.nextTry = now + RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)]!
    this.tries += 1
    log.once('warn', `quest-db:${problem}`, 'quest-db-not-saving', { problem, err: String(err) })
    this.spill()
    this.tell()
  }

  private failed(err: unknown): void {
    if (!isCorrupt(err)) {
      this.forget()
      this.bad(problemOf(err, this.file), err)
      return
    }
    log.warn('quest-db-damaged', { err: String(err), code: code(err) })
    this.letGo()
    this.askAgain()
    if (++this.repairs > REPAIR_MAX) this.bad('io', err)
    else this.open(true)
  }

  /** Open, so what it answers is what it holds. `status` says nothing of a lock it expects to pass. */
  get ready(): boolean {
    return this.db !== null && !this.closed
  }

  status(): QuestDbStatus {
    if (!this.file) return { state: 'off', problem: null, message: null, since: null, setAside: null }
    const p = this.problem
    const quiet = p === 'locked' && this.now() - (this.failingSince ?? 0) < LOCK_GRACE_MS
    if (p && !quiet) {
      const then = this.spillFailed
        ? (p === 'engine' || p === 'newer' || p === 'unsafe' ? '' : ' harNES will keep trying.')
        : ' New ones are kept in a waiting file and go in once it can be used.'
      return { state: 'not-saving', problem: p, message: `Quests are not being saved: ${WHY[p]}.${then}`, since: this.failingSince, setAside: this.asideAs }
    }
    return { state: 'saving', problem: null, message: [...this.notices.values()].join(' ') || null, since: null, setAside: this.asideAs }
  }

  private tell(): void {
    const s = this.status()
    const said = `${s.state}|${s.problem}|${s.message}`
    if (said === this.told) return
    this.told = said
    try {
      this.opts.onStatus?.(s)
    } catch (err) {
      log.once('warn', 'quest-db-status', 'quest-db-status-failed', { err: String(err) })
    }
  }

  // --- what the host says ---------------------------------------------------------

  /**
   * HOW THESE QUESTS STAND NOW, or stood as they changed: each that says
   * something new joins the queue, in order. Cheap when nothing moved. `whole`:
   * these are every record of that kind, so one missing has left the board.
   * Never said of a list whose readers may still be reading.
   */
  sync(records: readonly QuestRecord[], opts: { whole?: QuestRecord['kind'] } = {}): void {
    if (!this.file || this.closed) return
    for (const given of records) {
      const r = soundRecord(given)
      const k = questKey(r)
      const was = this.said.get(k)
      if (was && (was === r || sameNews(was, r, this.mutedFor(k)))) continue
      this.said.set(k, r)
      this.board.get(r.kind)?.add(k)
      this.enqueue({ record: r })
    }
    if (!opts.whole || !this.db) return
    const board = this.onBoard(opts.whole)
    if (!board) return
    const here = new Set(records.map(questKey))
    for (const k of board) {
      if (here.has(k)) continue
      board.delete(k)
      this.said.delete(k)
      this.enqueue({ gone: k })
    }
  }

  /** Its store has let it go: this is how it stood, and it is on the board no more. */
  release(r: QuestRecord): void {
    this.sync([r])
    if (!this.file || this.closed) return
    const k = questKey(r)
    this.board.get(r.kind)?.delete(k)
    this.said.delete(k)
    this.enqueue({ gone: k })
  }

  /** This is the last look of the run: what a muted key says now is written after all. */
  sayAll(): void {
    this.lastLook = true
  }

  private mutedFor(key: string): ReadonlySet<string> {
    return this.lastLook ? NONE : this.muted.get(key) ?? NONE
  }

  /** A run of a quest that came before the one it is on, learned of only now. One already on record adds nothing. */
  earlier(record: QuestRecord): void {
    if (this.file && !this.closed) this.enqueue({ record: soundRecord(record), older: true })
  }

  private enqueue(e: { record: QuestRecord; older?: true } | { gone: string }): void {
    this.queue.push({ run: this.runId, n: ++this.n, at: this.now(), ...e })
    if (this.queue.length > QUEUE_MAX) this.shorten()
  }

  /** Too long to keep: only the last word on each attempt stays. */
  private shorten(): void {
    const later = new Map<string, string | null | undefined>()
    const keep: Queued[] = []
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const e = this.queue[i]!
      const k = e.gone ?? questKey(e.record!)
      const id = e.record ? e.record.attemptId : undefined
      if (e.older) {
        keep.push(e)
        continue
      }
      if (e.gone === undefined && later.has(k) && later.get(k) === id) continue
      later.set(k, id)
      keep.push(e)
    }
    this.queue = keep.reverse()
    log.once('warn', 'quest-db-queue', 'quest-db-queue-shortened', { left: this.queue.length })
    if (this.hasSpilled) this.respill()
  }

  private onBoard(kind: string): Set<string> | null {
    const had = this.board.get(kind)
    if (had) return had
    const keys = this.read<string[] | null>(null, (sql) => (sql.boardKeys.all(kind) as Array<{ quest_key: string }>).map((r) => r.quest_key))
    if (!keys) return null
    const set = new Set(keys)
    // And those said and still in the queue.
    for (const [k, r] of this.said) if (r.kind === kind) set.add(k)
    this.board.set(kind, set)
    return set
  }

  /** A prompt or a result. The same words again add nothing. */
  words(w: QuestWords): void {
    if (!this.file || this.closed || typeof w.text !== 'string' || w.text.length === 0) return
    const k = `${w.key}\u0000${w.attempt ?? ''}\u0000${w.role}`
    const said = print(w.text)
    if (this.handed.get(k) === said) return
    this.handed.set(k, said)
    this.loose.delete(k)
    this.loose.set(k, w)
    while (this.loose.size > LOOSE_MAX) {
      const oldest = this.loose.keys().next().value as string
      this.loose.delete(oldest)
      // Not saved, so its reader may say it again.
      this.handed.delete(oldest)
    }
  }

  /** Every recorded quit (core/quests Teardown). One already saved adds only what it has learned since. */
  quits(list: readonly Teardown[]): void {
    this.quitList = list
  }

  /** The setting changed. */
  setWords(on: boolean): void {
    if (on === this.wordsOn) return
    this.wordsOn = on
    const at = this.now()
    this.notes.push({ type: 'words.setting', basis: `at:${at}`, at, data: { on } })
    // Turned on: what is on the board now is looked at again, words and all.
    this.seen.clear()
    this.said.clear()
    this.handed.clear()
  }

  // --- the tick -------------------------------------------------------------------

  /** Write what is new. One transaction, or none. Returns whether everything said so far is saved. */
  flush(opts: { quitting?: boolean } = {}): boolean {
    if (!this.file || this.closed) return false
    const now = this.now()
    // THE CLOCK WAS SET BACK: a wait measured on the old one could last for days.
    if (now < this.lastFlush) {
      this.nextTry = Math.min(this.nextTry, now + RETRY_MS[Math.min(this.tries, RETRY_MS.length - 1)]!)
      if (this.failingSince !== null) this.failingSince = Math.min(this.failingSince, now)
    }
    this.lastFlush = now
    if (this.preparing !== null) {
      if (opts.quitting || now - this.preparing > READY_GRACE_MS) this.spill()
      this.tell()
      return false
    }
    if (this.problem && now < this.nextTry && !opts.quitting) {
      this.spill()
      this.tell()
      return false
    }
    if (!this.db) {
      if (this.problem === 'newer' || this.problem === 'engine') {
        this.spill()
        return false
      }
      this.open()
      if (!this.db) return false
    }
    try {
      if (opts.quitting) this.db.pragma(`busy_timeout = ${BUSY_AT_QUIT_MS}`)
      this.checkFile()
      if (!this.db) return false
      this.catchUp()
      const until = opts.quitting || !this.opts.slice ? Infinity : performance.now() + this.opts.slice
      this.dropIdle(until)
      while (this.work(opts.quitting === true)) {
        this.thorough(opts.quitting === true || this.ownerActed())
        this.write(() => this.writeAll(until))
        this.noteMark(false)
        if (!opts.quitting) break
      }
      this.tidyWaiting()
      if (!this.queue.length && !opts.quitting) this.scrub()
      this.foldWal()
      this.checkDaily()
      this.good()
      return this.queue.length === 0
    } catch (err) {
      this.failed(err)
      return false
    }
  }

  /**
   * macOS's fsync hands data to the drive, which may still hold it in its own
   * cache; F_FULLFSYNC waits for the drive itself, at about 8 ms a time. Worth it for
   * the owner's own action, which cannot be read again from anywhere, and at
   * quit; not for every tick of what a transcript also says.
   */
  private thorough(on: boolean): void {
    this.db!.pragma(`fullfsync = ${on ? 'ON' : 'OFF'}`)
  }

  private ownerActed(): boolean {
    if (this.notes.length > 0) return true
    return this.queue.some((e) => {
      const was = e.record && this.seen.get(questKey(e.record))?.a.record
      return !!was && (was.seenAttempt !== e.record!.seenAttempt || was.clearedAttempt !== e.record!.clearedAttempt)
    })
  }

  /** Is there a note worth a write of its own: now and then, and at quit, if it says anything new. */
  private noteDue(quitting: boolean): boolean {
    if (!this.notesFor.size || (!quitting && Math.abs(this.now() - this.notedAt) < NOTE_EVERY_MS)) return false
    if ([...this.notesFor].some(([k, v]) => v() !== this.notesSaid.get(k))) return true
    this.notedAt = this.now()
    return false
  }

  private work(quitting: boolean): boolean {
    return this.noteDue(quitting) || this.queue.length > 0 || this.notes.length > 0 || this.took.size > 0 || this.readyWords().length > 0
      || this.quitList.some((t) => this.quitsKnown.get(t.at) !== quitPrint(t))
  }

  /** ANOTHER PROGRAM WROTE SINCE the last look: what is remembered here may be out of date. */
  private catchUp(): void {
    const v = this.db!.pragma('data_version', { simple: true })
    if (v === this.dataVersion) return
    if (this.dataVersion !== null) {
      this.forget()
      this.said.clear()
    }
    this.dataVersion = v
  }

  /** What says nothing the database does not hold is done with here, so a quiet tick writes nothing at all. */
  private dropIdle(until: number): void {
    if (!this.queue.length) return
    const moved = new Set<string>()
    const keep: Queued[] = []
    for (const [i, e] of this.queue.entries()) {
      if (i >= BATCH || (i >= LEAST_LOOKED && performance.now() > until)) {
        keep.push(...this.queue.slice(i))
        break
      }
      const key = e.gone ?? questKey(e.record!)
      // After a change to the same quest it can only be judged against that change.
      if (moved.has(key) || this.saysNews(key, e)) {
        moved.add(key)
        keep.push(e)
      } else if (e.spilled) this.took.set(e.run, Math.max(this.took.get(e.run) ?? 0, e.n))
    }
    this.queue = keep
  }

  /**
   * SQLITE DOES NOT NOTICE A CHANGED BYTE INSIDE A VALUE. Every row's sum is
   * gone over once a run, a few hundred in each quiet tick: an attempt that is
   * off is worked out again, an event that is off is said to be.
   */
  private scrub(): void {
    if (this.scrubDone) return
    const page = this.sql!.scrubFrom.all(this.scrubbed, SCRUB) as Array<{ seq: number; quest_key: string | null }>
    for (const row of page) {
      try {
        toEvent(row)
      } catch {
        const title = row.quest_key ? this.said.get(row.quest_key)?.title : null
        log.warn('quest-db-damaged-event', { seq: row.seq })
        this.notices.set(`event:${row.quest_key ?? ''}`, `Part of the saved history of ${title ? `“${wellFormed(title).slice(0, 60)}”` : 'one quest'} was damaged. What could be read was kept.`)
      }
      if (row.quest_key === null || !this.sql!.lastOf.get(row.quest_key, row.seq)) continue
      // Once a quest, at its latest event.
      this.standingOf(this.sql!, row.quest_key)
    }
    if (page.length < SCRUB) this.scrubDone = true
    else this.scrubbed = page[page.length - 1]!.seq
  }

  private saysNews(key: string, e: Queued): boolean {
    try {
      if (e.gone !== undefined) return this.seenOf(key)?.a.releasedAt === null
      if (e.older) return !this.sql!.byRealId.get(key, e.record!.attemptId)
      const p = this.plan(key, e.record!, e.at)
      return p.drafts.length > 0 || p.fresh.length > 0 || p.withdrawn.length > 0
    } catch (err) {
      // Its row is damaged: seen to where it is written.
      if (isOneQuests(err)) return true
      throw err
    }
  }

  /** Run in one transaction. `landed` is called only once it has. */
  private write(fn: () => void): void {
    const db = this.db!
    db.exec('BEGIN IMMEDIATE')
    this.landed = null
    try {
      // Looked at again now that nobody else can write.
      this.catchUp()
      fn()
      db.exec('COMMIT')
    } catch (err) {
      this.landed = null
      // What was remembered on the way was never saved.
      this.seen.clear()
      if (db.inTransaction) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // Already undone by SQLite.
        }
      }
      throw err
    }
    const landed = this.landed as (() => void) | null
    this.landed = null
    landed?.()
  }

  private landed: (() => void) | null = null

  private writeAll(until: number): void {
    const batch: Queued[] = []
    const took = new Map(this.took)
    for (const e of this.queue) {
      if (batch.length >= BATCH || (batch.length >= LEAST_WRITTEN && performance.now() > until)) break
      batch.push(e)
      this.writeEntry(e)
      if (e.spilled) took.set(e.run, Math.max(took.get(e.run) ?? 0, e.n))
    }
    for (const [run, n] of took) this.sql!.setMeta.run(`took:${run}`, String(n))
    const quits = this.quitList.filter((t) => this.quitsKnown.get(t.at) !== quitPrint(t))
    for (const t of quits) this.led!.quit(t, 'harnes', this.now())
    for (const n of this.notes) this.led!.insertOnce(appDraft(n.type, n.basis, n.at, n.data, 'user'), this.now())
    const ready = this.readyWords()
    for (const w of ready) this.writeWords(w)
    // Not before everything queued is in: a note may say how far that went, and a kill in between would leave it wrong.
    const all = batch.length === this.queue.length
    const told = (all ? [...this.notesFor] : []).map(([k, v]) => [k, v()] as const).filter(([k, v]) => v !== this.notesSaid.get(k))
    for (const [k, v] of told) this.sql!.setMeta.run(k, v)
    // NOTHING LEAVES THE QUEUE UNTIL THE COMMIT: a throw before it leaves all of it to be written next time.
    this.landed = () => {
      this.queue = this.queue.slice(batch.length)
      this.recent = batch
      this.took.clear()
      this.notes = []
      if (all) {
        this.notedAt = this.now()
        this.notesFor.clear()
      }
      for (const [k, v] of told) this.notesSaid.set(k, v)
      for (const t of quits) this.quitsKnown.set(t.at, quitPrint(t))
      for (const w of ready) this.loose.delete(w.key)
    }
  }

  // --- one quest --------------------------------------------------------------------

  /**
   * ONE QUEST AT A TIME, each undone by itself if it fails: a damaged row is
   * worked out again from its events and the change tried once more, and if
   * even that fails the quest is named, held back, and the rest go on.
   */
  private writeEntry(e: Queued): void {
    const key = e.gone ?? questKey(e.record!)
    if (this.stuck.has(key)) {
      this.stuck.set(key, e)
      return
    }
    const db = this.db!
    const tryOne = (fn: () => void): unknown => {
      db.exec('SAVEPOINT quest')
      try {
        fn()
        db.exec('RELEASE quest')
        return null
      } catch (err) {
        if (!isOneQuests(err)) throw err
        db.exec('ROLLBACK TO quest')
        db.exec('RELEASE quest')
        this.seen.delete(key)
        return err ?? new Error('failed')
      }
    }
    const one = () => (e.gone !== undefined ? this.writeRelease(key, e.at) : e.older ? this.writeEarlier(key, e.record!, e.at) : (this.aheadOf.delete(key), this.writeRecord(key, e.record!, e.at)))
    const why = tryOne(one)
    if (!why) return
    const name = e.record?.title ? `“${wellFormed(e.record.title).slice(0, 60)}”` : 'one quest'
    const again = tryOne(() => {
      this.repair(key, name)
      one()
    })
    if (!again) {
      log.warn('quest-db-repaired', { key, why: String(why) })
      return
    }
    log.warn('quest-db-stuck', { key, why: String(again) })
    this.stuck.set(key, e)
    this.notices.set(`stuck:${key}`, `The saved record of ${name} is damaged and could not be put right. Every other quest is being saved.`)
  }

  /** Work a quest's attempts out again from its events, passing over any that are damaged themselves. */
  private repair(key: string, name: string): void {
    const sql = this.sql!
    sql.dropAttempts.run(key)
    let bad = 0
    let events = 0
    for (const row of sql.eventsOf.all(key)) {
      events += 1
      try {
        applyEvent(toEvent(row), this.led!.table)
      } catch (err) {
        if (!isOneQuests(err)) throw err
        bad += 1
      }
    }
    this.seen.delete(key)
    if (!events) return
    const row = sql.current.get(key)
    const a = row ? toAttempt(row) : null
    if (!a) this.anew.add(key)
    else this.led!.insert({ ...appDraft('quest.repaired', `after:${a.lastSeq}`, null, { skipped: bad }), questKey: key, attempt: a.attempt, sessionId: a.record.sessionId, paneId: a.record.paneId }, [], this.now())
    this.seen.delete(key)
    if (bad) this.notices.set(`bad:${key}`, `Part of the saved history of ${name} was damaged. What could be read was kept.`)
  }

  private seenOf(key: string): Seen | null {
    const had = this.seen.get(key)
    if (had) return had
    const row = this.sql!.current.get(key)
    if (!row) {
      // Events and no attempt: its row was lost, not never there.
      if (!this.anew.has(key) && this.sql!.anyEvent.get(key)) throw raise('HARNES_DAMAGED_ROW', `no attempt of ${key}`)
      return null
    }
    const a = toAttempt(row)
    const s: Seen = { a, words: this.printsOf(a) }
    this.seen.set(key, s)
    return s
  }

  /** Fingerprints of an attempt's words as they stand. */
  private printsOf(a: Attempt): Map<string, string> {
    const out = new Map<string, string>()
    for (const [role, seq] of Object.entries(a.words)) {
      const t = this.sql!.text.get(seq, role) as TextRow | undefined
      const body = textBody(t)
      if (body !== null) out.set(role, print(body))
      // Passed over with the setting off: still to be saved once it is on.
      else if (t?.saved === 0 && !this.wordsOn) out.set(role, '')
    }
    return out
  }

  /** What saying this record would add: events, words not saved yet, and words that no longer stand. */
  private plan(key: string, r: QuestRecord, at: number): { drafts: Draft[]; fresh: Word[]; withdrawn: string[]; target: string } {
    const sql = this.sql!
    const s = this.seenOf(key)
    const cur = s?.a ?? null
    const { bare, words } = splitWords(sameAttempt(cur, r))
    const drafts = diffRecord(bare, key, {
      now: at, current: cur, project: this.opts.project?.(r) ?? null, muted: this.mutedFor(key),
      find: (id) => {
        const row = sql.byRealId.get(key, id)
        return row ? toAttempt(row) : null
      },
      count: cur ? this.led!.table.count(key) : 0,
    })
    // The attempt it is on once those are in.
    let target = cur?.attempt ?? ''
    for (const d of drafts) {
      if (d.type === 'quest.found' || d.type === 'quest.resumed') target = d.attempt!
      else if (d.data.same !== undefined) target = d.data.same
    }
    // A NEW ATTEMPT SAYS ITS WORDS AGAIN, so each attempt can be read by itself.
    const on = cur?.attempt === target ? cur : cur ? this.led!.table.get(key, target) : null
    const had = on === cur && s ? s.words : on ? this.printsOf(on) : new Map<string, string>()
    const fresh = cur && cur.wordsErasedAt !== null ? [] : words.filter((w) => had.get(w.role) !== (this.wordsOn ? print(w.body) : ''))
    const withdrawn = Object.keys(on?.words ?? {}).filter((role) => inRecord(role) && !words.some((w) => w.role === role))
    return { drafts, fresh, withdrawn, target }
  }

  /** Quests of which only earlier runs are on record so far. */
  private aheadOf = new Set<string>()

  private writeRecord(key: string, r: QuestRecord, at: number): void {
    const { drafts, fresh, withdrawn, target } = this.plan(key, r, at)
    if (!drafts.length && !fresh.length && !withdrawn.length) return
    this.quieten(key, drafts)
    // On the event that brought them, or on one of their own.
    let carrier = drafts.findIndex((d) => d.attempt === target)
    if (carrier < 0 && (fresh.length || withdrawn.length)) {
      carrier = drafts.length
      drafts.push(this.wordsDraft(key, target, r, this.led!.table.get(key, target)?.lastSeq ?? 0, [...fresh.map((w) => w.role), ...withdrawn.map((x) => `-${x}`)]))
    }
    drafts.forEach((d, i) => this.led!.insert(i === carrier && withdrawn.length ? { ...d, data: { ...d.data, unsaid: withdrawn } } : d, i === carrier ? fresh : [], at))
    this.seen.delete(key)
    const a = this.led!.table.get(key, target)
    if (a) this.seen.set(key, { a, words: this.printsOf(a) })
  }

  private writeEarlier(key: string, r: QuestRecord, at: number): void {
    const cur = this.seenOf(key)?.a
    if (this.sql!.byRealId.get(key, r.attemptId)) return
    // THE QUEST ITSELF IS NOT HERE YET (the file was replaced in between): the run is written as
    // what it is, over and off the board, and what comes after it follows in its place.
    if (!cur || this.aheadOf.has(key)) {
      this.aheadOf.add(key)
      this.writeRecord(key, r, at)
      this.writeRelease(key, at)
      log.info('quest-db-run-first', { key })
      return
    }
    const { bare, words } = splitWords(r)
    const [d] = diffRecord(bare, key, { now: at, current: null, find: () => null, count: 0, project: cur.project })
    this.led!.insert({ ...d!, data: { ...d!.data, older: true, by: cur.attempt } }, cur.wordsErasedAt !== null ? [] : words, at)
  }

  private wordsDraft(key: string, attempt: string, r: { sessionId: string | null; paneId: string | null }, lastSeq: number, roles: string[]): Draft {
    return {
      type: 'words.saved', v: 1, questKey: key, attempt, sessionId: r.sessionId, paneId: r.paneId, occurredAt: null,
      origin: 'transcript', basis: `after:${lastSeq}:${roles.join(',')}`, fileId: null, fileOffset: null, data: {},
    }
  }

  /** A key nobody listed as a heartbeat that turns out to be one, for one quest, is heard again only at the last look. */
  private quieten(key: string, drafts: Draft[]): void {
    if (this.lastLook || drafts.length !== 1 || drafts[0]!.type !== 'quest.detail') return
    for (const k of Object.keys(drafts[0]!.data.x ?? {})) {
      const n = (this.moves.get(`${key}\u0000${k}`) ?? 0) + 1
      this.moves.set(`${key}\u0000${k}`, n)
      if (n !== MUTE_AFTER) continue
      const set = this.muted.get(key) ?? new Set<string>()
      set.add(k)
      this.muted.set(key, set)
      log.once('warn', `quest-db-muted:${k}`, 'quest-db-muted', { key: k, after: n })
    }
  }

  private writeRelease(key: string, at: number): void {
    const a = this.seenOf(key)?.a
    if (!a || a.releasedAt !== null) return
    this.led!.insert({
      type: 'quest.released', v: 1, questKey: key, attempt: a.attempt, sessionId: a.record.sessionId, paneId: a.record.paneId,
      occurredAt: null, origin: 'harnes', basis: `after:${a.lastSeq}`, fileId: null, fileOffset: null, data: {},
    }, [], at)
    this.seen.delete(key)
  }

  /** Prompts and results that can be written now. One whose quest is not on record yet waits. */
  private readyWords(): Array<{ key: string; attempt: Attempt; word: Word }> {
    const out: Array<{ key: string; attempt: Attempt; word: Word }> = []
    for (const [k, w] of [...this.loose]) {
      // Its own attempt or none: a result must never land on another run of the same helper.
      const row = w.attempt !== null ? this.sql!.byRealId.get(w.key, w.attempt) : this.sql!.current.get(w.key)
      if (!row) continue
      let attempt: Attempt
      try {
        attempt = toAttempt(row)
      } catch {
        // Damaged: put right when its record is next written, and these wait for that.
        continue
      }
      const word = makeWord(w.role, w.text, { ...(w.fullBytes !== undefined ? { fullBytes: w.fullBytes } : {}), ...(w.truncated ? { truncated: true } : {}) })
      const seq = attempt.words[w.role]
      const last = seq === undefined ? undefined : (this.sql!.text.get(seq, w.role) as TextRow | undefined)
      const saved = last !== undefined && (this.wordsOn ? textBody(last) === word.body : last.saved === 0 && last.full_bytes === word.fullBytes)
      if (saved || attempt.wordsErasedAt !== null) {
        this.loose.delete(k)
        continue
      }
      out.push({ key: k, attempt, word })
    }
    return out
  }

  private writeWords(w: { attempt: Attempt; word: Word }): void {
    const { questKey: key, attempt, record } = w.attempt
    this.led!.insert(this.wordsDraft(key, attempt, record, this.led!.table.get(key, attempt)!.lastSeq, [w.word.role]), [w.word], this.now())
    this.seen.delete(key)
  }

  // --- what waits when nothing can be written ---------------------------------------

  /** What an earlier run could not write goes first. */
  private takeWaiting(): void {
    const file = waitingFile(this.file!)
    try {
      const { entries, bad, bytes } = readWaiting(file)
      this.spilledBytes = bytes
      if (bad) {
        // Kept to be looked at; what could be read is carried on from here.
        const kept = `${file.replace(/\.jsonl$/, '')}.unreadable-${this.startedAt}.jsonl`
        fs.copyFileSync(file, kept)
        this.spilledBytes = rewriteWaiting(file, entries)
        log.warn('quest-db-waiting-damaged', { lines: bad, kept })
        this.notices.set('waiting', `Some quest changes that were waiting to be saved could not be read. They were kept as ${path.basename(kept)}.`)
      }
      if (!entries.length) {
        if (lstat(file)) removeWaiting(file, this.spilledBytes)
        return
      }
      this.queue = entries.map((e) => ({ ...e, spilled: true }))
      this.hasSpilled = true
      for (const e of entries) {
        if (e.older) continue
        if (e.record) this.said.set(questKey(e.record), e.record)
        else this.said.delete(e.gone!)
      }
      log.info('quest-db-waiting', { entries: entries.length })
    } catch (err) {
      this.spillFailed = err
      log.warn('quest-db-waiting-unreadable', { err: String(err) })
    }
  }

  /** Those already taken in, by a run that did not live to remove the file. */
  private skipTaken(): void {
    if (!this.hasSpilled) return
    const upTo = new Map<string, number>()
    this.queue = this.queue.filter((e) => {
      if (!e.spilled) return true
      if (!upTo.has(e.run)) upTo.set(e.run, Number((this.sql!.getMeta.get(`took:${e.run}`) as { value: string } | undefined)?.value ?? 0))
      return e.n > upTo.get(e.run)!
    })
    // What the board last said is asked of the database again, not of the file.
    this.said.clear()
  }

  private forFile(e: Queued): Entry {
    const { spilled: _s, ...entry } = e
    return this.wordsOn || !entry.record ? entry : { ...entry, record: splitWords(entry.record).bare }
  }

  /**
   * IS EVERYTHING SAID SO FAR ON DISK, here or in the waiting file? Put there now if not. Asked by whoever is about to
   * save that it is done with something (a reader's place, a board without it): saved first, a crash in between lost it
   * for good. False: it could not be, or nothing said is taken any more.
   */
  keep(): boolean {
    if (!this.file) return true
    if (this.closed) return false
    if (this.queue.some((e) => !e.spilled)) this.flush()
    // One held back, its record damaged, is on no disk until harNES quits.
    return this.spill() && this.stuck.size === 0
  }

  /** Put what is queued on disk, if it is not there already. */
  private spill(): boolean {
    const fresh = this.queue.filter((e) => !e.spilled)
    if (!fresh.length) return true
    try {
      this.spilledBytes += appendWaiting(waitingFile(this.file!), fresh.map((e) => this.forFile(e)))
      for (const e of fresh) e.spilled = true
      this.hasSpilled = true
      this.spillFailed = null
      return true
    } catch (err) {
      this.spillFailed = err
      log.once('warn', 'quest-db-spill', 'quest-db-spill-failed', { err: String(err) })
      return false
    }
  }

  private respill(): void {
    try {
      // Another harNES has lines of its own in it: added to, never written anew.
      if ((lstat(waitingFile(this.file!))?.size ?? 0) > this.spilledBytes) return void this.spill()
      this.spilledBytes = rewriteWaiting(waitingFile(this.file!), this.queue.map((e) => this.forFile(e)))
      for (const e of this.queue) e.spilled = true
      this.spillFailed = null
    } catch (err) {
      this.spillFailed = err
    }
  }

  /** All of it is in the database, and the database says so: the file has done its work. */
  private tidyWaiting(): void {
    if (!this.hasSpilled || this.took.size > 0 || this.queue.some((e) => e.spilled)) return
    try {
      // Left there if another harNES has added to it: what is ours in it is known to be taken in.
      if (!removeWaiting(waitingFile(this.file!), this.spilledBytes)) return
      this.spilledBytes = 0
      this.hasSpilled = false
      this.spillFailed = null
    } catch (err) {
      log.once('warn', 'quest-db-waiting-left', 'quest-db-waiting-left', { err: String(err) })
    }
  }

  // --- erasing --------------------------------------------------------------------------

  /**
   * ERASE THE WORDS of one quest, or of every quest. The events stay: that it
   * ran, when, and how it ended. Its words are not saved again, in this
   * attempt or a later one.
   */
  erase(what: { key: string } | 'all'): EraseResult {
    const none: EraseResult = { ok: false, fields: 0, walCleared: false }
    if (!this.db || this.closed) return none
    // What is waiting may hold them too.
    if (!this.flush()) return none
    try {
      let fields = 0
      this.write(() => {
        const keys = what === 'all' ? (this.sql!.everyKey.all() as Array<{ quest_key: string }>).map((r) => r.quest_key) : [what.key]
        for (const key of keys) {
          const at = this.now()
          const n = this.sql!.eraseTexts.run(at, key).changes
          fields += n
          for (const row of this.sql!.attemptsOf.all(key)) {
            const a = toAttempt(row)
            if (a.wordsErasedAt !== null && n === 0) continue
            this.led!.insert({
              type: 'words.erased', v: 1, questKey: key, attempt: a.attempt, sessionId: a.record.sessionId, paneId: a.record.paneId, occurredAt: at,
              origin: 'user', basis: `after:${a.lastSeq}`, fileId: null, fileOffset: null, data: { fields: n },
            }, [], at)
          }
        }
      })
      this.seen.clear()
      this.recent = []
      for (const [k, w] of [...this.loose]) if (what === 'all' || w.key === what.key) this.loose.delete(k)
      this.walDirty = true
      this.foldWal()
      return { ok: true, fields, walCleared: !this.walDirty }
    } catch (err) {
      this.failed(err)
      return none
    }
  }

  /** Once a day the structure is checked again, elsewhere, and the sums gone over again here. */
  private checkDaily(): void {
    const out = this.opts.elsewhere
    const now = this.now()
    if (!out || Math.abs(now - this.checkedAt) < CHECK_EVERY_MS) return
    this.checkedAt = now
    this.scrubbed = 0
    this.scrubDone = false
    out.inspect(this.file!).then((fault) => {
      if (fault && !this.closed && this.db) this.failed(raise('SQLITE_CORRUPT', fault))
    }, (err) => log.once('warn', 'quest-db-check', 'quest-db-check-failed', { err: String(err) }))
  }

  /** Fold the write-ahead file in and empty it: when it has grown, and after erasing, since it holds the pages as they were. */
  private foldWal(): void {
    if (!this.walDirty && (lstat(`${this.file!}-wal`)?.size ?? 0) < WAL_MAX) return
    const [r] = this.db!.pragma('wal_checkpoint(TRUNCATE)') as Array<{ busy: number }>
    if (r?.busy === 0) this.walDirty = false
    this.opened = identity(this.file!)
  }

  // --- reading ---------------------------------------------------------------------------

  private read<T>(empty: T, fn: (sql: Statements) => T): T {
    if (!this.db || !this.sql || this.closed) return empty
    try {
      return fn(this.sql)
    } catch (err) {
      if (isCorrupt(err) && code(err) !== 'SQLITE_ERROR') this.failed(err)
      else log.once('warn', 'quest-db-read', 'quest-db-read-failed', { err: String(err) })
      return empty
    }
  }

  /** One quest as it stands. A damaged row is put right first; null if it cannot be. */
  private standingOf(sql: Statements, key: string): Standing | null {
    const look = (): Standing | null => {
      // All of its attempts, not only the one it is on: any may be the damaged one.
      const all = sql.attemptsOf.all(key).map(toAttempt)
      const attempt = all.find((x) => x.current)
      if (!attempt) {
        if (sql.anyEvent.get(key)) throw raise('HARNES_DAMAGED_ROW', `no attempt of ${key}`)
        return null
      }
      const words = Object.entries(attempt.words).map(([role, seq]) => {
        const t = sql.text.get(seq, role) as TextRow | undefined
        const body = textBody(t)
        // There and not what was written: left out, and said to be, unless the board still has it to say again.
        if (body === null && (!t || (t.body !== null)) && !this.said.has(key)) this.notices.set(`bad:${key}`, 'Part of the saved history of one quest was damaged. What could be read was kept.')
        return { role, body }
      })
      return { attempt, record: joinWords(attempt.record, words), silent: words.filter((w) => w.body === null).map((w) => w.role) }
    }
    try {
      return look()
    } catch (err) {
      if (!isOneQuests(err)) throw err
      try {
        this.write(() => this.repair(key, 'one quest'))
        log.warn('quest-db-repaired', { key, why: String(err) })
        return look()
      } catch (again) {
        if (isCorrupt(again)) throw again
        log.warn('quest-db-unreadable-quest', { key, err: String(again) })
        return null
      }
    }
  }

  /** Every quest of a kind as it stands. `board`: only those still on it. */
  standing(kind: QuestRecord['kind'], opts: { board?: boolean } = {}): Standing[] {
    return this.read<Standing[]>([], (sql) =>
      ((opts.board ? sql.boardKeys : sql.currentKeys).all(kind) as Array<{ quest_key: string }>)
        .map((r) => this.standingOf(sql, r.quest_key)).filter((s): s is Standing => s !== null))
  }

  /** Where every quest of a kind stands, without its words. */
  currentAttempts(kind: QuestRecord['kind']): Attempt[] {
    return this.standing(kind).map((s) => s.attempt)
  }

  /** Quests as records again, words and all. */
  records(kind: QuestRecord['kind'], opts: { board?: boolean } = {}): QuestRecord[] {
    return this.standing(kind, opts).map((s) => s.record)
  }

  /** Goes up whenever another file is found in place, or this one is repaired: what was noted of it has to be asked again. */
  files = 0

  /** Something this run should tell the next: kept beside the history, by name, the latest only. */
  note(name: string, value: () => string): void {
    if (this.file && !this.closed) this.notesFor.set(`note:${name}`, value)
  }

  noted(name: string): string | null {
    return this.read<string | null>(null, (sql) => (sql.getMeta.get(`note:${name}`) as { value: string } | undefined)?.value ?? null)
  }

  /** Helpers' attempts in the order they came on record, after event `seq`. */
  /** Null: it could not be read, which is not that there are none. `last`: the newest event of all. */
  helperAttempts(seq: number, limit: number): { list: Array<{ seq: number; key: string; attempt: string; older: boolean }>; last: number } | null {
    return this.read<{ list: Array<{ seq: number; key: string; attempt: string; older: boolean }>; last: number } | null>(null, (sql) => ({
      last: (sql.lastSeq.get() as { s: number }).s,
      list: (sql.runsFrom.all(seq, limit) as Array<{ seq: number; quest_key: string; attempt: string; older: unknown }>).map((r) => ({ seq: r.seq, key: r.quest_key, attempt: r.attempt, older: Boolean(r.older) })),
    }))
  }

  /** What the database last heard was still at work. */
  stillOpen(): QuestRecord[] {
    return this.read<QuestRecord[]>([], (sql) =>
      (sql.openKeys.all() as Array<{ quest_key: string }>).map((r) => this.standingOf(sql, r.quest_key)?.record).filter((r): r is QuestRecord => r !== undefined && isActive(r)))
  }

  /**
   * ENDED, WITH NEITHER PROMPT NOR RESULT SAVED, newest first: what is still to
   * be fetched from its agent's own record, which will not be there for ever.
   * None with the setting off, and none whose words were erased. `after`,
   * `before`: by `seq`, to go on from an earlier answer.
   */
  wanting(opts: { since: number; after?: number; before?: number; limit?: number }): Wanted[] {
    if (!this.wordsOn) return []
    return this.read<Wanted[]>([], (sql) =>
      sql.wanting.all(opts.after ?? 0, opts.before ?? Number.MAX_SAFE_INTEGER, opts.since, opts.limit ?? 500).flatMap((row) => {
        try {
          const a = toAttempt(row)
          return [{ key: a.questKey, attempt: a.attempt, record: a.record, seq: a.lastSeq }]
        } catch {
          return []
        }
      }))
  }

  /** The same, further back a stretch at a time, so a long history is never read through at once. `next`: go on from there, or null at the end. */
  wantingBelow(before: number, since: number): { list: Wanted[]; next: number | null } {
    const top = Math.min(before, (this.read({ s: 0 }, (sql) => sql.lastSeq.get() as { s: number }).s) + 1)
    const from = Math.max(0, top - WANTING_SPAN)
    return { list: top > 1 ? this.wanting({ since, before: top, after: from, limit: WANTING_SPAN }) : [], next: from > 0 ? from + 1 : null }
  }

  /** Every attempt of a quest, oldest first. */
  attempts(key: string): Attempt[] {
    return this.read<Attempt[]>([], (sql) => {
      this.standingOf(sql, key)
      // One learned of late has a later place in the table than in time.
      return sql.attemptsOf.all(key).map(toAttempt).sort((a, b) => (a.record.startedAt ?? 0) - (b.record.startedAt ?? 0) || a.ordinal - b.ordinal)
    })
  }

  /** Every recorded quit, put back together from what was learned of it (core/quests Teardown). */
  teardowns(): Teardown[] {
    return this.read<Teardown[]>([], (sql) => {
      const byId = new Map<string, Record<string, unknown>>()
      for (const row of sql.quitEvents.all()) {
        try {
          const e = toEvent(row)
          const id = String((row as { event_id: string }).event_id).split('|')[3] ?? ''
          const said = Object.fromEntries(Object.entries(e.data as Record<string, unknown>).filter(([, v]) => v !== null))
          byId.set(id, { ...byId.get(id), ...said, ...(e.occurredAt !== null ? { at: e.occurredAt } : {}) })
        } catch {
          // A damaged one vouches for nothing.
        }
      }
      return cleanTeardowns([...byId.values()])
    })
  }

  /** What happened to a quest, in the order harNES learned it. Damaged events are left out. */
  history(key: string): SavedEvent[] {
    return this.read<SavedEvent[]>([], (sql) => sql.eventsOf.all(key).flatMap((row) => {
      try {
        return [toEvent(row)]
      } catch {
        return []
      }
    }))
  }

  /** Every word typed, matched from its start, in any field. */
  search(text: string, opts: { limit?: number } = {}): SearchHit[] {
    const terms = wellFormed(text).normalize('NFC').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean).slice(0, 16)
    if (!terms.length) return []
    return this.read<SearchHit[]>([], (sql) => sql.find.all(terms.map((t) => `"${t}"*`).join(' '), Math.max(1, Math.min(opts.limit ?? 50, 200))) as SearchHit[])
  }

  /**
   * A COPY THAT IS WHOLE, made by SQLite itself: recent writes are in the -wal
   * file, so copying the .db file alone can lose them. The board runs on meanwhile.
   */
  async backup(to: string): Promise<boolean> {
    if (!this.db || this.closed) return false
    try {
      // Never over a file that is there, and never touching the folder: it is the owner's.
      fs.closeSync(fs.openSync(to, 'wx', 0o600))
      await this.db.backup(to)
      return true
    } catch (err) {
      log.warn('quest-db-backup-failed', { err: String(err) })
      return false
    }
  }

  /** Throw the attempts table away and work it out again from the events. Returns how many there were. */
  rebuild(): number {
    if (!this.db) return 0
    let n = 0
    this.write(() => void (n = this.led!.replay()))
    this.seen.clear()
    return n
  }

  /** At quit: everything written, or kept waiting, then closed. Nothing after it lands. */
  close(): void {
    if (this.closed) return
    try {
      this.finish()
    } finally {
      try {
        this.owner?.close()
      } catch {
        // It goes with the process.
      }
      this.owner = null
    }
  }

  private finish(): void {
    if (this.file) {
      const saved = this.flush({ quitting: true })
      // A quest held back is tried again next time.
      for (const e of this.stuck.values()) this.queue.push({ ...e, run: this.runId, n: ++this.n, spilled: false })
      if ((!saved || this.stuck.size) && !this.spill() && spendReserve(this.file)) {
        // THE LAST MEGABYTE, kept for this.
        if (!this.flush({ quitting: true })) this.spill()
      }
      this.tell()
    }
    this.closed = true
    if (this.preparing !== null) this.opts.elsewhere?.stop()
    this.noteMark(true)
    if (!this.db || !sameIdentity(this.file ? identity(this.file) : null, this.opened)) {
      this.letGo()
      return
    }
    try {
      this.db.close()
    } catch {
      // Nothing more to do with it.
    }
    this.db = null
    this.sql = null
  }
}

/** What a recorded quit has learned so far. */
const quitPrint = (t: Teardown): string => `${t.processes ? 1 : 0}${t.gone ? 1 : 0}`

export type { Attempt, SavedEvent } from './facts'
export type { ImportCount } from './prepare'
export type { WordRole }

/**
 * THE HOST'S QUEST RECORDS: every helper (subagent) any pane's session has
 * run, as core/quests records, kept in `~/.harnes/quests.json`. Shells and
 * hired jobs keep theirs under their own feature keys.
 *
 * Watchers report what they read; this keeps it, holds what has not been read
 * again yet, and says which rows exist that no watcher produces any more: an
 * older binding of a pane (after /clear), a closed pane's outstanding work.
 *
 * Without a file (tests, a watcher built alone) it is a plain in-memory store.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import {
  LEGACY_SEEN,
  PANE_CLOSED_CAUSE,
  SESSION_ENDED_CAUSE,
  settleFacts,
  TEARDOWNS_MAX,
  addEvidence,
  TEARDOWN_LIST_MAX,
  cleanRecords,
  cleanTeardowns,
  sessionAtQuit,
  closedByOwner,
  cutOffWithPane,
  detachPane,
  helperId,
  isActive,
  isCleared,
  isHelperAttempt,
  isResolved,
  isUnknown,
  pickNames,
  questKey,
  recordMerc,
  recordPrint,
  reconcileSource,
  retainRecords,
  type QuestChange,
  type QuestRecord,
  type Teardown,
  type TeardownAttempt,
} from '@core/quests'
import type { Mercenary } from '@shared/types'
import type { MercList } from '@core/subagents'
import type { QuestAsk, QuestAsks } from '@core/questView'
import { QUEST_FRESH_MS } from '@core/questView'
import { AskBook, cleanAsks, type SavedAsk } from './askBook'
import type { Deciding } from './deciding'
import { log } from './log'

export const QUESTS_FILE_VERSION = 2
/** At most this often, when something worth saving moved. Shutdown writes at once. */
export const QUESTS_SAVE_MS = 2_000

export interface QuestStoreData {
  v: 2
  records: QuestRecord[]
  /** Legacy sources already imported, so an import is never repeated: `mercs:<profile>|<session>` (importMark). */
  imported: string[]
  teardowns: Teardown[]
  /**
   * WHOSE EACH SESSION WAS LAST READ AS: true when the last owner a
   * watcher was given for it was a guess. Optional: a file from before has none.
   */
  owners?: SessionOwnerMark[]
  /** When each uncollected ending first needed the owner (main/askBook). Optional: a file from before has none. */
  asks?: SavedAsk[]
  /** What ended before this is filed: a day before the first start that kept `asks` (AskBook before). */
  asksFrom?: number
  /** The sessions followed when it was saved (main/owedReads). Optional: a file from before has none. */
  followed?: FollowedSession[]
}

/**
 * A SESSION SOME PANE'S HELPERS ARE READ FROM (main/owedReads): on the list from the
 * first look at it until it has been read to its end after it was let go.
 */
export interface FollowedSession {
  sessionId: string
  profile: string | null
  slug: string
  paneId: string
  label: string
  cwd: string
  guessed: boolean
  /** Another agent's record (Codex), read by its adapter: the file itself. */
  file?: string
  agentId?: string
}

function cleanFollowed(v: unknown): FollowedSession[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((x) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : null)
    if (!s('sessionId') || !s('paneId')) return []
    return [{ sessionId: s('sessionId')!, profile: s('profile'), slug: s('slug') ?? '', paneId: s('paneId')!, label: s('label') ?? '', cwd: s('cwd') ?? '', guessed: o['guessed'] === true, ...(s('file') ? { file: s('file')! } : {}), ...(s('agentId') ? { agentId: s('agentId')! } : {}) }]
  })
}

/** One session's last owner mark (QuestStore.noteSessionOwner). */
export interface SessionOwnerMark {
  session: string
  profile: string | null
  guessed: boolean
}

/** At most this many session owner marks are kept; the least recently changed go first. */
export const OWNERS_MAX = 5000

/** The key the readers' set and the owner marks use: a session under one profile. */
export function readerKey(sessionId: string, profile: string | null | undefined): string {
  return `${profile ?? ''}|${sessionId}`
}

function cleanOwners(v: unknown): SessionOwnerMark[] {
  if (!Array.isArray(v)) return []
  const out: SessionOwnerMark[] = []
  for (const x of v) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) continue
    const o = x as Record<string, unknown>
    if (typeof o['session'] !== 'string' || !o['session'] || typeof o['guessed'] !== 'boolean') continue
    out.push({ session: o['session'], profile: typeof o['profile'] === 'string' && o['profile'] ? o['profile'] : null, guessed: o['guessed'] })
  }
  return out.slice(-OWNERS_MAX)
}

/**
 * A HELPER RECORD SAVED IN THE OLDER OWNERLESS SHAPE: a watcher on a
 * guessed binding wrote `paneId: null, ownerProof: null`, which no list took
 * once its watcher was gone. A helper with a session, no pane, no proof and
 * not detached was read with no owner: it is OWNER UNKNOWN.
 */
function recoverOwnerless(r: QuestRecord): QuestRecord {
  return r.kind === 'helper' && r.paneId === null && r.ownerProof === null && r.detachedAt === null && r.sessionId ? { ...r, ownerProof: 'ambiguous' } : r
}

/** The v1 per-session file a watcher kept before this: what was read, what was swept and at which stamp. */
export interface LegacyMercState {
  read?: unknown
  cleared?: unknown
}

/** At most this many import markers are kept; the oldest go first (a re-import is idempotent). */
export const IMPORTED_MAX = 5000

/**
 * THE MARK THAT A SESSION'S V1 FILE WAS IMPORTED, by profile and session.
 * An early build wrote `mercs:<session>` under default-login
 * keys whatever profile the session was; it is read as the HISTORICAL,
 * UNSCOPED mark `mercs:?|<session>` (migrateMark, historicalMark), never as
 * today's default-login mark `mercs:|<session>` (were the two one,
 * a default-login import would make a profile with the same session id skip
 * its own file).
 */
export function importMark(profile: string | null, sessionId: string): string {
  return `mercs:${profile ?? ''}|${sessionId}`
}

/** The mark an early build wrote, profile unknown. */
export function historicalMark(sessionId: string): string {
  return `mercs:?|${sessionId}`
}

/** An import marker as saved by any build, in today's form. */
export function migrateMark(mark: string): string {
  return mark.startsWith('mercs:') && !mark.includes('|') ? historicalMark(mark.slice('mercs:'.length)) : mark
}

export function parseQuestStore(text: string): QuestStoreData | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o['v'] !== QUESTS_FILE_VERSION) return null
  return {
    v: 2,
    records: cleanRecords(o['records']).map(recoverOwnerless),
    imported: Array.isArray(o['imported']) ? [...new Set(o['imported'].filter((x): x is string => typeof x === 'string').map(migrateMark))] : [],
    teardowns: cleanTeardowns(o['teardowns']),
    owners: cleanOwners(o['owners']),
    ...(Array.isArray(o['asks']) ? { asks: cleanAsks(o['asks']) } : {}),
    ...(typeof o['asksFrom'] === 'number' && Number.isFinite(o['asksFrom']) ? { asksFrom: o['asksFrom'] } : {}),
    followed: cleanFollowed(o['followed']),
  }
}

/**
 * The legacy v1 state of one session as records. `cleared` keeps its stamp,
 * which is the evidence it was made on: it hides only that attempt. `read` never
 * said which attempt, so it binds to the one met at the first reconcile.
 */
export function legacyHelperRecords(sessionId: string, state: LegacyMercState, profile: string | null = null): QuestRecord[] {
  const out = new Map<string, QuestRecord>()
  const at = (key: string): QuestRecord => {
    let r = out.get(key)
    if (!r) {
      r = {
        v: 2, kind: 'helper', profile, nativeId: key, attemptId: null, parentKey: null, paneId: null,
        sessionId, generation: null, ownerProof: 'legacy', ownerLabel: null, title: null, state: 'ended-unknown',
        startedAt: null, lastObservedAt: null, endedAt: null, exitCode: null, cause: null, process: null,
        evidence: [{ source: 'legacy', fileId: null, offset: null, eventId: null, eventAt: null }],
        seenAttempt: null, clearedAttempt: null, detachedAt: null, extra: null,
      }
      out.set(key, r)
    }
    return r
  }
  if (Array.isArray(state.read)) for (const k of state.read) if (typeof k === 'string' && k) at(k).seenAttempt = LEGACY_SEEN
  if (state.cleared && typeof state.cleared === 'object' && !Array.isArray(state.cleared)) {
    for (const [k, v] of Object.entries(state.cleared as Record<string, unknown>)) {
      if (typeof v === 'string' && v && k) at(k).clearedAttempt = `stamp:${v}`
    }
  }
  return [...out.values()]
}

/** A token record the owner's RESULT or CLEAR made before the helper was read (QuestStore ownerMark). */
export function isOwnerMark(r: QuestRecord): boolean {
  return r.kind === 'helper' && r.ownerProof === 'legacy' && r.state === 'ended-unknown' && r.extra?.['ownerMark'] === true
}

function newOwnerMark(nativeId: string, sessionId: string, profile: string | null): QuestRecord {
  return {
    v: 2, kind: 'helper', profile, nativeId, attemptId: null, parentKey: null, paneId: null,
    sessionId, generation: null, ownerProof: 'legacy', ownerLabel: null, title: null, state: 'ended-unknown',
    startedAt: null, lastObservedAt: null, endedAt: null, exitCode: null, cause: null, process: null,
    evidence: [], seenAttempt: null, clearedAttempt: null, detachedAt: null, extra: { ownerMark: true },
  }
}

export interface QuestStoreOptions {
  /** Where to keep it. Null: in memory only. */
  file?: string | null
  now?: () => number
  /**
   * A record is leaving the store, as it last stood: for the quest database,
   * which keeps it. `cleared`: the owner swept it (the DETACHED window).
   */
  dropped?: (r: QuestRecord, cleared: boolean) => void
  /**
   * EVERY CHANGE TO A RECORD, as it now stands (core/quests QuestChange): the one
   * place helpers change. Not for what a restore reads back. Must not throw.
   */
  onRecord?: (r: QuestRecord, why: QuestChange) => void
  /** Asked before the file is written: helpers let go that are on record nowhere else yet, which it has to go on holding. Null: none. */
  beforeSave?: () => readonly QuestRecord[] | null
  /** How the file is read (tests); readFileSync by default. */
  read?: (file: string) => string
}

/** The bySession index's key: a session under one profile. */
function sessionSlot(profile: string | null, sessionId: string): string {
  return `${profile ?? ''}\u0000${sessionId}`
}

export class QuestStore {
  private records = new Map<string, QuestRecord>()
  /** Record keys by (profile, session) (sessionSlot): one session id can recur under two profiles. */
  private bySession = new Map<string, Set<string>>()
  /**
   * THE FILE COULD NOT BE READ (not missing, not malformed: a read error).
   * Nothing is written over it until a later load succeeds; each save tries
   * the load again first and merges what it finds.
   */
  private loadFailed = false
  private imported = new Set<string>()
  /** Session owner marks by readerKey, oldest change first (noteSessionOwner). */
  private owners = new Map<string, SessionOwnerMark>()
  /** When each uncollected ending, of every kind, first needed the owner. */
  private asks = new AskBook()
  private teardownList: Teardown[] = []
  private followed = new Map<string, FollowedSession>()
  private dirty = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private saving: Promise<void> | null = null
  /** Bodies taken, and the newest one renamed into place (save, saveSync). */
  private generation = 0
  private landed = 0
  private closed = false
  private readonly file: string | null
  private readonly now: () => number
  /** When this run began: what was seen at work since is not only a saved word. */
  private startedAt: number

  constructor(opts: QuestStoreOptions = {}) {
    this.file = opts.file ?? null
    this.now = opts.now ?? Date.now
    this.startedAt = this.now()
    this.dropped = opts.dropped ?? (() => {})
    this.onRecord = opts.onRecord ?? (() => {})
    this.beforeSave = opts.beforeSave ?? (() => null)
    this.read = opts.read ?? ((f) => fs.readFileSync(f, 'utf8'))
    if (this.file) this.load(this.file)
  }

  private readonly read: (file: string) => string
  private readonly dropped: (r: QuestRecord, cleared: boolean) => void
  private readonly onRecord: (r: QuestRecord, why: QuestChange) => void
  private readonly beforeSave: () => readonly QuestRecord[] | null
  /** The file is being read back: that is no change. */
  private loading = false

  /** Did the file fail to load (a read error), so that nothing may be written yet? */
  get writesHeld(): boolean {
    return this.loadFailed
  }

  /** Try a failed load again; true when writing is allowed. */
  private retryLoad(): boolean {
    if (!this.loadFailed || !this.file) return true
    this.load(this.file)
    return !this.loadFailed
  }

  private load(file: string): void {
    let text: string
    try {
      text = this.read(file)
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.loadFailed = false
        this.asks = new AskBook(this.asks.saved(), this.now() - QUEST_FRESH_MS)
        return // None yet.
      }
      // THERE, BUT NOT READ: never start an empty store over it.
      if (!this.loadFailed) log.warn('quests-file-read-failed', { file, err: String(err) })
      this.loadFailed = true
      return
    }
    const wasHeld = this.loadFailed
    this.loading = true
    try {
      this.takeIn(file, text, wasHeld)
    } finally {
      this.loading = false
    }
  }

  private takeIn(file: string, text: string, wasHeld: boolean): void {
    this.loadFailed = false
    const data = parseQuestStore(text)
    if (!data) {
      // NEVER WRITTEN OVER. A file this build cannot read may be a newer build's,
      // or a hand edit gone wrong: it is put aside, and started afresh beside it.
      const aside = `${file}.bad-${this.now()}`
      try {
        fs.renameSync(file, aside)
      } catch {
        // Nothing to move.
      }
      log.warn('quests-file-unreadable', { file, aside })
      return
    }
    if (!wasHeld) {
      for (const r of data.records) this.put(r)
      for (const s of data.imported) this.imported.add(s)
      for (const m of data.owners ?? []) this.owners.set(readerKey(m.session, m.profile), m)
      this.asks = new AskBook(data.asks, data.asks ? (data.asksFrom ?? null) : this.now() - QUEST_FRESH_MS)
      for (const f of data.followed ?? []) this.followed.set(readerKey(f.sessionId, f.profile), f)
      this.teardownList = data.teardowns
      return
    }
    // LOADED LATE, after this run already read: what the file holds is merged
    // under what was read since. A key read since keeps today's record, with
    // the file's seen and CLEAR tokens where it has none; anything else comes
    // back as saved. Teardowns and import marks are the union.
    for (const r of data.records) {
      const have = this.records.get(questKey(r))
      this.put(have ? { ...have, seenAttempt: have.seenAttempt ?? r.seenAttempt, clearedAttempt: have.clearedAttempt ?? r.clearedAttempt } : r)
    }
    for (const s of data.imported) this.imported.add(s)
    // Marks made since this run started win over the file's.
    this.asks = new AskBook([...(data.asks ?? []), ...this.asks.saved(this.now())], data.asks ? (data.asksFrom ?? null) : this.now() - QUEST_FRESH_MS)
    for (const f of data.followed ?? []) if (!this.followed.has(readerKey(f.sessionId, f.profile))) this.followed.set(readerKey(f.sessionId, f.profile), f)
    for (const m of data.owners ?? []) if (!this.owners.has(readerKey(m.session, m.profile))) this.owners.set(readerKey(m.session, m.profile), m)
    while (this.owners.size > OWNERS_MAX) this.owners.delete(this.owners.keys().next().value as string)
    const ats = new Set(this.teardownList.map((t) => t.at))
    this.teardownList = [...data.teardowns.filter((t) => !ats.has(t.at)), ...this.teardownList].sort((a, b) => a.at - b.at).slice(-TEARDOWNS_MAX)
    this.touch()
  }

  // --- the records ------------------------------------------------------------

  get(key: string): QuestRecord | undefined {
    return this.records.get(key)
  }

  /** Every quest on record. Not the owner's marks (isOwnerMark): they are no quests, and told as such one would overwrite the ending it is about. */
  all(): QuestRecord[] {
    return [...this.records.values()].filter((r) => !isOwnerMark(r))
  }

  /** The owner's marks on helpers whose record is not here (ownerMark, drop). */
  marks(): QuestRecord[] {
    return [...this.records.values()].filter(isOwnerMark)
  }

  private put(r: QuestRecord): void {
    // A closed pane's helper is over with it (core/quests cutOffWithPane), whichever read or removal wrote it.
    r = cutOffWithPane(r, this.now())
    // EVERY WRITE COMES HERE: a file stamp is a CLEAR or seen token only,
    // never a helper's attempt, live or saved.
    if (r.kind === 'helper' && r.attemptId !== null && !isHelperAttempt(r.attemptId)) r = { ...r, attemptId: null }
    const k = questKey(r)
    const was = this.records.get(k)
    // One key, one session (questKey names it for a helper); a shell or job keeps its own.
    if (was?.sessionId && (was.sessionId !== r.sessionId || was.profile !== r.profile)) this.bySession.get(sessionSlot(was.profile, was.sessionId))?.delete(k)
    this.records.set(k, r)
    if (r.sessionId) {
      const slot = sessionSlot(r.profile, r.sessionId)
      let set = this.bySession.get(slot)
      if (!set) this.bySession.set(slot, (set = new Set()))
      set.add(k)
    }
    if (!was || recordPrint(was) !== recordPrint(r)) {
      this.touch()
      if (!this.loading && !isOwnerMark(r)) this.onRecord(r, 'changed')
    }
  }

  /**
   * A RECORD LEAVES. What the owner did to it does not: its session may
   * be read once more (its pane closed, the next start), and would find the helper
   * again as if nobody had cleared or opened it. The mark stays in its place, on that
   * attempt, until a whole read does not find the helper (`forget`).
   */
  private drop(key: string, cleared = false, forget = false): void {
    const r = this.records.get(key)
    if (!r) return
    this.records.delete(key)
    // Swept by the owner, and said so on the record, its attempt known or not.
    if (!isOwnerMark(r)) this.left(cleared ? { ...r, clearedAttempt: r.attemptId ?? `cleared:${this.now()}` } : r, cleared)
    if (r.sessionId) this.bySession.get(sessionSlot(r.profile, r.sessionId))?.delete(key)
    const clearedAttempt = cleared ? (r.attemptId ?? r.clearedAttempt) : r.clearedAttempt
    if (!forget && r.kind === 'helper' && r.sessionId && (clearedAttempt !== null || r.seenAttempt !== null)) {
      this.put({ ...newOwnerMark(r.nativeId, r.sessionId, r.profile), clearedAttempt, seenAttempt: r.seenAttempt })
    }
    this.touch()
  }

  private left(r: QuestRecord, cleared: boolean): void {
    this.dropped(r, cleared)
    this.onRecord(r, cleared ? 'cleared' : 'released')
  }

  /**
   * One session's records, UNDER ONE PROFILE: the same session id under two
   * accounts is two sources, and one's read must never settle the other's
   * rows. `profile` null: the default login.
   */
  sessionRecords(sessionId: string, profile: string | null = null): QuestRecord[] {
    return [...(this.bySession.get(sessionSlot(profile, sessionId)) ?? [])].map((k) => this.records.get(k)!).filter(Boolean)
  }

  /**
   * One read of one helper session. `observed` is every helper the read found,
   * cleared ones included; `complete` that the read covered the session.
   * Returns the records that may be shown for it, in observed order first.
   */
  settle(sessionId: string, observed: readonly QuestRecord[], complete: boolean, profile: string | null = null): QuestRecord[] {
    // AN OWNER'S MARK WITH NO OBSERVATION YET (ownerMark): its tokens are
    // carried onto the record when its helper is read (core/quests observe),
    // and hold only for the attempt they name. A whole read that does not find
    // the helper at all drops the mark: there is nothing it could apply to.
    const found = new Set(observed.map(questKey))
    const saved = this.sessionRecords(sessionId, profile).filter((r) => !(complete && isOwnerMark(r) && !found.has(questKey(r))))
    // FIRST MET BY THE LAST READ of a pane the owner closed: at work until then, as far as anything says.
    const known = new Set(saved.map(questKey))
    observed = observed.map((r) => {
      const gone = r.paneId ? this.gonePanes.get(r.paneId) : undefined
      const worked = r.extra?.['aliveAt']
      return gone?.by === 'owner' && !known.has(questKey(r)) && typeof worked === 'number' && worked >= this.startedAt ? { ...r, extra: { ...(r.extra ?? {}), closedAt: gone.at } } : r
    })
    const settled = reconcileSource(saved, observed, { complete, now: this.now(), teardowns: this.teardownList, live: (p) => !this.gonePanes.has(p) })
    // NAMING A PANE THAT LEFT: detached as its removal would have.
    let records = settled.records
    for (const [p, { label, at }] of this.gonePanes) if (records.some((r) => r.paneId === p && r.detachedAt === null)) records = detachPane(records, p, label, at, this.awaits)
    const left = new Set(records.map(questKey))
    const shown = settled.shown.filter((r) => left.has(questKey(r)))
    const keep = new Set(records.map(questKey))
    for (const k of [...(this.bySession.get(sessionSlot(profile, sessionId)) ?? [])]) {
      if (keep.has(k)) continue
      const r = this.records.get(k)
      // An owner's mark whose helper this whole read did not find has nothing left to apply to.
      this.drop(k, false, !!r && isOwnerMark(r) && complete && !found.has(k))
    }
    for (const r of records) this.put(r)
    // Read, and gone with its pane at once (nothing owed): on record all the same.
    for (const r of settled.records) if (!keep.has(questKey(r)) && !known.has(questKey(r))) this.left(r, false)
    return shown.map((r) => this.records.get(questKey(r)) ?? r)
  }

  /**
   * THE OWNER ACTED ON A ROW WHOSE RECORD DOES NOT EXIST YET: the
   * first read of a session draws its helpers before it writes them. The
   * action is kept at once, and saved, as a token record on the row's whole
   * key (profile, session, helper id) naming the attempt the row was drawn
   * on; it applies to that attempt when its record arrives, and never to
   * another. Shaped as the imported tokens are (ownerProof 'legacy',
   * 'ended-unknown'), which no list draws as a row. No attempt named: nothing
   * it could be kept to, refused.
   */
  private ownerMark(key: string, attempt: string | null, field: 'seenAttempt' | 'clearedAttempt'): boolean {
    if (attempt === null || attempt === LEGACY_SEEN) return false
    const m = /^helper\|([^|]*)\|([^|]+)\|(.+)$/.exec(key)
    if (!m) return false
    const [, profile, sessionId, raw] = m
    const nativeId = helperId(raw!)
    if (`helper|${profile}|${sessionId}|${nativeId}` !== key) return false
    this.put({ ...newOwnerMark(nativeId!, sessionId!, profile || null), [field]: attempt })
    this.acted()
    return true
  }

  /** The owner opened its result (or a LOST CONTACT row): seen, for this attempt. */
  markSeen(key: string, attempt: string | null): boolean {
    const r = this.records.get(key)
    if (!r) return this.ownerMark(key, attempt, 'seenAttempt')
    if (isOwnerMark(r)) {
      if (attempt === null || r.seenAttempt === attempt) return false
      this.put({ ...r, seenAttempt: attempt })
      this.acted()
      return true
    }
    const token = attempt ?? r.attemptId ?? LEGACY_SEEN
    if (r.seenAttempt === token) return false
    // A FILE STAMP IS A TOKEN, NEVER AN ATTEMPT'S NAME.
    this.put({ ...r, seenAttempt: token, attemptId: r.attemptId ?? (isHelperAttempt(token) || (r.kind !== 'helper' && token !== LEGACY_SEEN) ? token : null) })
    this.acted()
    return true
  }

  /** CLEAR swept it, for this attempt. A record with no attempt yet is given one. */
  clear(key: string, attempt: string | null): boolean {
    const r = this.records.get(key)
    if (!r) return this.ownerMark(key, attempt, 'clearedAttempt')
    if (isOwnerMark(r)) {
      if (attempt === null || r.clearedAttempt === attempt) return false
      this.put({ ...r, clearedAttempt: attempt })
      this.acted()
      return true
    }
    const token = attempt ?? r.attemptId ?? `cleared:${this.now()}`
    if (r.clearedAttempt === token && (r.attemptId === token || r.attemptId === null)) return false
    // A TOKEN (a stamp, a sweep) is never the attempt's name.
    if (r.attemptId === null && isCleared(r) && attempt === null) return false
    this.put({ ...r, attemptId: r.attemptId ?? (isHelperAttempt(token) || r.kind !== 'helper' ? token : null), clearedAttempt: token })
    this.acted()
    return true
  }

  /**
   * A CLEAR MADE ON A FILE STAMP (a helper with no attempt known)
   * whose record has been written since: it no longer holds. Only a stamp
   * token on a record with no attempt is dropped.
   */
  dropStampClear(key: string): void {
    const r = this.records.get(key)
    if (!r || r.attemptId !== null || !(r.clearedAttempt?.startsWith('stamp:') || r.clearedAttempt?.startsWith('cleared:'))) return
    this.put({ ...r, clearedAttempt: null })
  }

  /**
   * Import a session's v1 file, once per profile and session. `state` null:
   * there is no file (nothing to import, marked). A file that could not be
   * read is not passed here at all, so it is tried again next time.
   * Returns whether anything was taken.
   */
  importLegacy(sessionId: string, state: LegacyMercState | null, profile: string | null = null): boolean {
    const mark = importMark(profile, sessionId)
    if (this.imported.has(mark)) return false
    const historical = historicalMark(sessionId)
    // AN EARLY BUILD'S MARK, read by the default login: that import was made under its keys.
    if (profile === null && this.imported.has(historical)) {
      this.markImported(mark)
      return false
    }
    // IMPORTED BY AN EARLY BUILD under default-login keys, and the session is a
    // profile's: its legacy records move to the profile's keys, once; then the
    // profile's OWN file is imported as well.
    // Today's default-login mark says nothing about a profile: each profile
    // imports its own file.
    if (profile !== null && this.imported.has(historical)) {
      for (const r of this.sessionRecords(sessionId, null)) {
        if (r.kind !== 'helper' || r.profile !== null || r.ownerProof !== 'legacy') continue
        const moved = { ...r, profile }
        const have = this.records.get(questKey(moved))
        // THE TOKENS FIRST, THEN THE SOURCE GOES: a destination that already
        // has a record takes the legacy row's seen and CLEAR where it has
        // none, so a migration never loses an acknowledgement.
        this.put(have ? { ...have, seenAttempt: have.seenAttempt ?? moved.seenAttempt, clearedAttempt: have.clearedAttempt ?? moved.clearedAttempt } : moved)
        this.drop(questKey(r), false, true)
      }
    }
    this.markImported(mark)
    if (!state) return false
    let took = false
    for (const r of legacyHelperRecords(sessionId, state, profile)) {
      const k = questKey(r)
      const have = this.records.get(k)
      // OVER AN EXISTING RECORD, only what it does not say yet.
      if (have) {
        const next = { ...have, seenAttempt: have.seenAttempt ?? r.seenAttempt, clearedAttempt: have.clearedAttempt ?? r.clearedAttempt }
        if (recordPrint(next) !== recordPrint(have)) took = true
        this.put(next)
        continue
      }
      // A LEGACY RECORD WITH NOTHING BEHIND IT YET: no attempt. Its
      // CLEAR is the file stamp it was made at, a token: it holds while unread
      // (isCleared), and is carried to the attempt the first read names if
      // the record is still at that stamp (main/watcher settleRecords).
      this.put(r)
      took = true
    }
    return took
  }

  private markImported(mark: string): void {
    this.imported.delete(mark)
    this.imported.add(mark)
    // DISPOSABLE: a marker only saves a re-import, which changes nothing. The oldest go.
    while (this.imported.size > IMPORTED_MAX) this.imported.delete(this.imported.values().next().value as string)
    this.touch()
  }

  /** When each session's helpers were stopped, as its transcript says (core/subagents helperStops), by session and helper. In memory: read again with it. */
  private readonly leadStops = new Map<string, Map<string, number[]>>()
  noteHelperStops(sessionId: string, profile: string | null, stops: Map<string, number[]>): void {
    if (stops.size) this.leadStops.set(readerKey(sessionId, profile), stops)
  }

  /** `about`: of several stops, the one nearest to this time is meant (a helper can be stopped and woken again). */
  stoppedByLead(sessionId: string, nativeId: string, profile: string | null | undefined, about: number | null = null): number | null {
    const all: number[] = []
    for (const r of profile === undefined ? this.records.values() : this.sessionRecords(sessionId, profile)) {
      if (r.kind !== 'helper' || r.sessionId !== sessionId || r.nativeId !== nativeId) continue
      if ((r.state === 'killed' || (r.state === 'stopped' && r.cause !== SESSION_ENDED_CAUSE && r.cause !== PANE_CLOSED_CAUSE)) && r.endedAt !== null) all.push(r.endedAt)
    }
    for (const [k, by] of this.leadStops) if (profile === undefined ? k.endsWith(`|${sessionId}`) : k === readerKey(sessionId, profile)) all.push(...(by.get(nativeId) ?? []))
    if (about === null) return all[0] ?? null
    return all.length ? all.reduce((a, b) => (Math.abs(b - about) < Math.abs(a - about) ? b : a)) : null
  }

  // --- the sessions followed (main/owedReads) ----------------------------------

  /** A pane's helpers are read from this session. Saved at once when it is news: a crash in the next moment must find it. */
  follow(s: FollowedSession): void {
    const k = readerKey(s.sessionId, s.profile)
    const was = this.followed.get(k)
    if (was && JSON.stringify(was) === JSON.stringify(s)) return
    this.followed.set(k, s)
    this.touch()
    if (!was) this.acted()
  }

  follows(sessionId: string, profile: string | null): boolean {
    return this.followed.has(readerKey(sessionId, profile))
  }

  followedSessions(): FollowedSession[] {
    return [...this.followed.values()]
  }

  /** Read to its end, and nobody's now: off the list after `ms`, unless it is followed again by then. */
  unfollowLater(sessionId: string, profile: string | null, ms: number): void {
    const k = readerKey(sessionId, profile)
    const s = this.followed.get(k)
    if (!s) return
    const t = setTimeout(() => {
      if (this.closed || this.followed.get(k) !== s) return
      this.followed.delete(k)
      this.touch()
    }, ms)
    t.unref?.()
  }

  // --- whose each session was read as ----------------------------------------

  /**
   * A WATCHER WAS GIVEN AN OWNER for this session: `guessed` when no pane was
   * proved (the pane's binding a guess). Kept, and saved, so a feature can
   * still tell a guessed session from a proved one after its watcher is let
   * go, its pane demoted or closed, or harNES restarted.
   */
  noteSessionOwner(sessionId: string, profile: string | null, guessed: boolean): void {
    if (!sessionId) return
    const k = readerKey(sessionId, profile)
    if (this.owners.get(k)?.guessed === guessed) return
    this.owners.delete(k)
    this.owners.set(k, { session: sessionId, profile, guessed })
    while (this.owners.size > OWNERS_MAX) this.owners.delete(this.owners.keys().next().value as string)
    this.touch()
  }

  /** The last owner mark of a session: true guessed, false proved, null never given one. */
  sessionGuessed(sessionId: string, profile: string | null): boolean | null {
    return this.owners.get(readerKey(sessionId, profile))?.guessed ?? null
  }

  // --- rows no watcher produces ------------------------------------------------

  /**
   * A pane's helpers from sessions it is no longer bound to (a /clear, a
   * restore onto an older id): their last recorded state, owner kept.
   */
  frozenRows(paneId: string, liveSessions: ReadonlySet<string>): Mercenary[] {
    const out: Mercenary[] = []
    for (const r of this.records.values()) {
      if (r.kind !== 'helper' || r.paneId !== paneId || r.detachedAt !== null) continue
      if (!r.sessionId || liveSessions.has(r.sessionId) || isCleared(r)) continue
      if (r.ownerProof === 'legacy' && r.state === 'ended-unknown') continue
      // One still at work that no reader follows: held, not confirmed.
      out.push(recordMerc(r, true))
    }
    return out
  }

  /**
   * OWNERLESS RECORDS NO WATCHER READS: helpers read under a guess
   * (paneId null, proof ambiguous) whose session no watcher follows any more -
   * a retired guessed session let go, a pane demoted or closed. Listed in
   * OWNER UNKNOWN, naming the pane they were read under, until a session
   * record proves them or they are cleared. `read`: the sessions watchers
   * still refreshing read, as readerKey (main/reading readerSessions).
   */
  ownerlessRows(read: ReadonlySet<string>): Mercenary[] {
    const out: Mercenary[] = []
    // One still at work: held, not confirmed, never drawn as gone.
    for (const r of this.ownerless(read)) out.push(recordMerc(r, true))
    return out
  }

  /**
   * HELPERS HELD FOR WANT OF PROOF: every helper record still at
   * work, under a pane or OWNER UNKNOWN (not DETACHED), whose session no
   * watcher still refreshing reads (`read`, readerKey each). Their host is
   * re-checked from the session records (main/reading recheckHeld).
   */
  heldHelpers(read: ReadonlySet<string>): QuestRecord[] {
    return [...this.records.values()].filter((r) => r.kind === 'helper' && !!r.sessionId && r.detachedAt === null && isActive(r) && !isCleared(r)
      && !read.has(readerKey(r.sessionId, r.profile)) && !read.has(r.sessionId))
  }

  private ownerless(read: ReadonlySet<string>): QuestRecord[] {
    // A bare session id (as a check may pass) names that session under every profile.
    return [...this.records.values()].filter((r) => isOwnerlessHelper(r) && !read.has(readerKey(r.sessionId!, r.profile)) && !read.has(r.sessionId!) && !isCleared(r))
  }

  /**
   * CLEAR in OWNER UNKNOWN on records no watcher reads: the picks, each on the
   * attempt it was shown at, or (no picks) every one not at work.
   */
  clearOwnerless(read: ReadonlySet<string>, picks: ReadonlyArray<{ id: string; attempt: string | null; session?: string | null; profile?: string | null }> | null): number {
    let n = 0
    for (const r of this.ownerless(read)) {
      if (isActive(r)) continue
      if (picks && !picks.some((p) => helperId(p.id) === r.nativeId && p.attempt === (r.attemptId ?? null) && pickNames(p, r.sessionId, r.profile))) continue
      if (this.clear(questKey(r), r.attemptId)) n += 1
    }
    return n
  }

  /**
   * A PANE'S SESSIONS ENDED (its agent exited, the terminal demoted).
   * Only on proof: the caller names only sessions whose host
   * process is verified gone (main/reading hostGone); leaving the foreground
   * alone (Ctrl-Z, a guessed transcript) ends nothing. Every helper record of theirs still at work, the pane's own or read with
   * no owner, ends as a helper of an ended session reads: STOPPED, its session
   * ended. Called after a last read of those sessions, so a record that proves
   * an end already carries it and is left alone. `sessions`: readerKey each.
   */
  endSessions(paneId: string, sessions: ReadonlySet<string>, at: number = this.now()): number {
    let n = 0
    for (const r of [...this.records.values()]) {
      if (r.kind !== 'helper' || !r.sessionId || r.detachedAt !== null || !isActive(r)) continue
      if (r.paneId !== paneId && !isOwnerlessHelper(r)) continue
      if (!sessions.has(readerKey(r.sessionId, r.profile))) continue
      // NO END TIME FROM A LOOK: the look proves the session had
      // ended by `at`, not when. Ended after the helper's last write (its last
      // sighting at work, for a record saved before writes were kept); `at`
      // only places and ages the record.
      const after = typeof r.extra?.['lastWrite'] === 'number' ? (r.extra['lastWrite'] as number) : r.lastObservedAt
      this.put(settleFacts(r, addEvidence(
        { ...r, state: 'stopped', cause: SESSION_ENDED_CAUSE, endedAt: null, extra: { ...(r.extra ?? {}), ...(after !== null ? { endedAfter: after } : {}), agesFrom: at } },
        { source: 'process', fileId: null, offset: null, eventId: `session-ended:${at}`, eventAt: at },
      ), at))
      n += 1
    }
    return n
  }

  /** Clear a pane's frozen rows that will not change again. */
  clearFrozen(paneId: string, liveSessions: ReadonlySet<string>): number {
    let n = 0
    for (const r of [...this.records.values()]) {
      if (r.kind !== 'helper' || r.paneId !== paneId || r.detachedAt !== null) continue
      if (!r.sessionId || liveSessions.has(r.sessionId) || isCleared(r) || isActive(r)) continue
      if (this.clear(questKey(r), null)) n += 1
    }
    return n
  }

  /**
   * CLEAR BY PICKS on rows only the records hold (a pane's older sessions, or
   * the DETACHED window): each on the attempt it was shown at, never one at
   * work. `paneId` null: the DETACHED window, where clearing lets them go.
   */
  clearPicked(paneId: string | null, liveSessions: ReadonlySet<string>, picks: ReadonlyArray<{ id: string; attempt: string | null; session?: string | null; profile?: string | null }>): number {
    let n = 0
    for (const p of picks) {
      for (const [k, r] of [...this.records]) {
        if (r.kind !== 'helper' || r.nativeId !== helperId(p.id) || (r.attemptId ?? null) !== p.attempt || !pickNames(p, r.sessionId, r.profile)) continue
        if (paneId === null) {
          if (r.detachedAt === null) continue
          this.drop(k, true)
          this.acted()
          n += 1
          continue
        }
        if (r.paneId !== paneId || r.detachedAt !== null || !r.sessionId || liveSessions.has(r.sessionId) || isActive(r)) continue
        if (this.clear(k, r.attemptId)) n += 1
      }
    }
    return n
  }

  /** Seen by picks on a pane's frozen rows (seenOnSight's rule is the caller's). */
  seenPicked(paneId: string, liveSessions: ReadonlySet<string>, picks: ReadonlyArray<{ id: string; attempt: string | null; session?: string | null; profile?: string | null }>): number {
    let n = 0
    for (const p of picks) {
      for (const [k, r] of [...this.records]) {
        if (r.kind !== 'helper' || r.nativeId !== helperId(p.id) || r.paneId !== paneId || (r.attemptId ?? null) !== p.attempt || !pickNames(p, r.sessionId, r.profile)) continue
        if (!r.sessionId || liveSessions.has(r.sessionId) || r.detachedAt !== null) continue
        if (this.markSeen(k, r.attemptId)) n += 1
      }
    }
    return n
  }

  /** The board's DETACHED helpers, as rows. */
  detachedRows(): Mercenary[] {
    return [...this.records.values()].filter((r) => r.kind === 'helper' && r.detachedAt !== null).map((r) => recordMerc(r))
  }

  /** CLEAR in the DETACHED window: they are acknowledged and let go. */
  clearDetached(): number {
    let n = 0
    for (const [k, r] of [...this.records]) {
      if (r.kind !== 'helper' || r.detachedAt === null) continue
      this.drop(k, true)
      n += 1
    }
    if (n > 0) this.acted()
    return n
  }

  /**
   * PANES THAT LEFT THE BOARD this run, with the label they left
   * under. A read still in flight when its pane closed, or a later look at
   * its session (the host re-check), names a pane that no longer exists: what
   * it settles arrives DETACHED, as the removal left it, never owned by the
   * pane that left. Only `paneBack` (a live pane under that id) lifts it.
   */
  private gonePanes = new Map<string, { label: string | null; at: number; by: 'owner' | 'itself' }>()

  /** A live pane is on the board under this id again: its watcher's reads own its helpers. */
  paneBack(paneId: string): void {
    this.gonePanes.delete(paneId)
  }

  /** The pane closed: its outstanding helpers are DETACHED, its finished ones let go. */
  detachPane(paneId: string, label: string | null, shown: { fresh: readonly QuestRecord[]; held: readonly string[] } = { fresh: [], held: [] }, by: 'owner' | 'itself' = 'itself', at: number = this.now()): number {
    // The clock set back since: this run began before now.
    this.startedAt = Math.min(this.startedAt, this.now())
    this.gonePanes.set(paneId, { label, at, by })
    // WHAT THE PANE SHOWED, NOT ONLY WHAT WAS STORED: a helper drawn
    // at work from a read not yet whole was never written; it is taken in as
    // drawn, held. A stored record drawn held keeps that. Owner marks on its
    // key (a CLEAR or a look before it was stored) carry over.
    // A GUESSED PANE'S (no pane proved, OWNER UNKNOWN): taken in the same way,
    // ownerless, so it stays under OWNER UNKNOWN, held, once no watcher reads
    // its session.
    const ownerless = (r: QuestRecord) => r.paneId === null && r.ownerProof === 'ambiguous'
    for (const r of shown.fresh) {
      if (r.kind !== 'helper' || (r.paneId !== paneId && !ownerless(r)) || !isActive(r)) continue
      const k = questKey(r)
      const have = this.records.get(k)
      if (have && !isOwnerMark(have)) continue
      this.put({ ...r, seenAttempt: have?.seenAttempt ?? r.seenAttempt, clearedAttempt: have?.clearedAttempt ?? r.clearedAttempt })
    }
    for (const k of shown.held) {
      const r = this.records.get(k)
      if (r && (r.paneId === paneId || ownerless(r)) && isActive(r) && r.extra?.['held'] !== true) this.put({ ...r, extra: { ...(r.extra ?? {}), held: true } })
    }
    const before = this.all().filter((r) => r.kind === 'helper').map((r) => (by === 'owner' && r.paneId === paneId && r.detachedAt === null ? closedByOwner(r, at, this.startedAt) : r))
    const after = detachPane(before, paneId, label, at, this.awaits)
    const kept = new Set(after.map(questKey))
    let n = 0
    for (const r of before) if (!kept.has(questKey(r))) this.drop(questKey(r))
    for (const r of after) {
      const was = this.records.get(questKey(r))
      if (was && was.detachedAt === null && r.detachedAt !== null) n += 1
      this.put(r)
    }
    return n
  }

  /** Once a restore has settled: records whose pane did not come back are detached. */
  detachMissing(paneIds: ReadonlySet<string>): number {
    let n = 0
    const gone = new Set(this.all().filter((r) => r.kind === 'helper' && r.paneId && !paneIds.has(r.paneId) && r.detachedAt === null).map((r) => r.paneId!))
    for (const p of gone) n += this.detachPane(p, null)
    return n
  }

  /** Is there a LOST CONTACT or OUTCOME UNKNOWN record behind this key? */
  isUncertain(key: string): boolean {
    const r = this.records.get(key)
    return !!r && isUnknown(r)
  }

  teardowns(): readonly Teardown[] {
    return this.teardownList
  }

  /**
   * The helper attempts at work now, as a teardown lists them (core/quests
   * TeardownAttempt). `stopping`: does this quit signal the process that runs
   * this record's pane? An idle teammate is not at work, and a helper whose
   * pane's process is not being stopped is not stopped by the quit.
   */
  atWork(stopping: (r: Pick<QuestRecord, 'paneId'>) => boolean = () => true, procOf?: (r: Pick<QuestRecord, 'paneId'>) => { pid: number; birth: number } | null): TeardownAttempt[] {
    const out: TeardownAttempt[] = []
    for (const [key, r] of this.records) {
      if (r.kind !== 'helper' || !isActive(r) || r.state === 'idle' || r.detachedAt !== null || !stopping(r)) continue
      // THE PROCESS THE QUIT STOPS IT BY (its pane's), when asked for: without one the quit cannot vouch for it.
      const proc = procOf ? procOf(r) : undefined
      if (procOf && !proc) continue
      out.push({ key, attempt: r.attemptId, ...(proc ? { proc } : {}) })
    }
    // AND THE SESSIONS THEMSELVES: what one launched in its last moments is not on record yet (core/quests
    // stoppedWithSession). Not one only guessed to run here: this pane's process may not be its.
    if (procOf) for (const f of this.followed.values()) {
      const proc = f.guessed || !stopping(f) ? null : procOf(f)
      if (proc) out.push({ key: sessionAtQuit(f.sessionId), attempt: f.sessionId, proc })
    }
    return out
  }

  /**
   * AFTER THE SIGNAL: the processes of the teardown at `at` that a look found
   * gone. Only a process listed as signalled is kept. Written by the caller's
   * next saveSync; until then (a crash between the two) the teardown vouches
   * for no helper, which then keeps its own evidence.
   */
  /**
   * THE SIGNALS THAT WERE DELIVERED by the teardown at `at`: each process
   * whose signal call succeeded, with when. Only these are its `processes`.
   * Written by the caller's next saveSync, like noteTeardownGone.
   */
  noteTeardownDelivered(at: number, delivered: ReadonlyArray<{ pid: number; birth: number; at: number }>): void {
    const i = this.teardownList.findIndex((t) => t.at === at)
    if (i < 0) return
    this.teardownList = this.teardownList.map((x, j) => (j === i ? { ...x, processes: delivered.slice(0, TEARDOWN_LIST_MAX) } : x))
    this.dirty = true
  }

  noteTeardownGone(at: number, gone: ReadonlyArray<{ pid: number; birth: number }>, unverified: ReadonlyArray<{ pid: number; root: number }> = []): void {
    const i = this.teardownList.findIndex((t) => t.at === at)
    if (i < 0) return
    const t = this.teardownList[i]!
    const listed = gone.filter((g) => t.processes?.some((p) => p.pid === g.pid && Math.abs(p.birth - g.birth) < 1_000)).slice(0, TEARDOWN_LIST_MAX)
    const held = unverified.slice(0, TEARDOWN_LIST_MAX)
    this.teardownList = this.teardownList.map((x, j) => {
      if (j !== i) return x
      const { looking: _l, ...y } = x
      return { ...y, gone: listed, ...(held.length ? { unverified: held } : {}) }
    })
    // At a quit this runs after close(), and the caller writes at once.
    if (this.closed) this.dirty = true
    else this.touch()
  }

  /** A look is out, or (false) came to nothing: what the quit at `at` signalled then counts as stopped by it. */
  teardownLooking(at: number, looking: boolean): void {
    this.teardownList = this.teardownList.map((t) => {
      if (t.at !== at) return t
      const { looking: _l, ...x } = t
      return looking ? { ...x, looking } : x
    })
  }

  /**
   * harNES is stopping every pane's processes now: the recorded evidence for
   * STOPPED ON QUIT. `covered` is every attempt at work as the quit began
   * (helpers from atWork, and what features add); `processes` the processes
   * it is signalling, verified by pid and birth. Only those are covered.
   */
  noteTeardown(at: number, appStartedAt: number, always: boolean | { covered?: TeardownAttempt[]; processes?: Array<{ pid: number; birth: number; at?: number }>; intended?: Array<{ pid: number; birth: number }> } = false): void {
    const lists = typeof always === 'object' ? always : null
    // A list or `always`: features' work (background shells) is not in these records, and needs the quit too.
    if (!lists && !always && ![...this.records.values()].some(isActive)) return
    const t: Teardown = { at, appStartedAt }
    if (lists) {
      t.covered = (lists.covered ?? []).slice(0, TEARDOWN_LIST_MAX)
      // `processes` is delivered signals only; a caller that has not signalled yet passes `intended`.
      if (lists.processes) t.processes = lists.processes.slice(0, TEARDOWN_LIST_MAX)
      if (lists.intended) t.intended = lists.intended.slice(0, TEARDOWN_LIST_MAX)
    }
    this.teardownList = [...this.teardownList, t].slice(-TEARDOWNS_MAX)
    this.touch()
  }

  // --- saving -----------------------------------------------------------------

  data(owing: readonly QuestRecord[] | null = null): QuestStoreData {
    const kept = retainRecords([...this.records.values()], owing ? Infinity : undefined, undefined, this.awaits)
    for (const r of owing ?? []) if (r.kind === 'helper' && !this.records.has(questKey(r))) kept.push(r)
    return { v: 2, records: kept, imported: [...this.imported], teardowns: this.teardownList, owners: [...this.owners.values()], asks: this.asks.saved(this.now()), ...(this.asks.before !== null ? { asksFrom: this.asks.before } : {}), followed: [...this.followed.values()] }
  }

  /**
   * AN OWNER'S CLEAR OR SEEN: written now, not at the next interval,
   * so a crash in the next two seconds does not lose the click.
   */
  private acted(): void {
    if (!this.file || this.closed) return
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    void this.save()
  }

  /**
   * EVERY PANE'S LISTS AS PUBLISHED, with whether its card says WORKING, once a
   * tick: what ended uncollected starts asking for the owner when its pane
   * stops (main/askBook). Returns whether the board has something new to say.
   */
  noteAsks(panes: Iterable<{ id: string; lists: readonly MercList[]; working: boolean; agent?: boolean; deciding?: (kind: string, m: Mercenary) => Deciding | null }>, on: ReadonlySet<string> | null, run?: { startedAt: number; steady: number }): boolean {
    const now = this.now()
    if (run) this.asks.began(run.startedAt, now, run.steady)
    // The board still coming back (`on` null): what is missing is not gone.
    let changed = on ? this.asks.settle(on, now) : false
    for (const p of panes) if (this.asks.note(p.id, p.lists, p.working, now, p.agent, p.deciding)) changed = true
    if (on && this.asks.sweep(now)) changed = true
    if (changed) this.asksVersion += 1
    if (changed) this.touch()
    return changed
  }

  /** Those that ask because their chat cannot be read (main/deciding), by askKey. */
  unreadable(): string[] {
    return this.asks.unreadable()
  }

  /** The owner looked at these quests (core/questView askKey). Returns whether it changed anything. */
  lookedAt(keys: Iterable<string>): boolean {
    const changed = this.asks.looked(keys, this.now())
    if (changed) this.asksVersion += 1
    if (changed) this.touch()
    return changed
  }

  /** At work when last listed, or ended and the owner has yet to look (main/askBook). */
  private readonly awaits = (r: QuestRecord): boolean => this.asks.awaits(r.nativeId, r.kind === 'helper' ? r.sessionId : undefined)
  awaitsLook(id: string): boolean {
    return this.asks.awaits(id)
  }

  /** Goes up whenever a tick or a look changed what the asks say. */
  asksVersion = 0
  /** One of questAsks, without copying them all. */
  askOf(key: string): QuestAsk | undefined {
    return this.asks.said(key)
  }

  questAsks(): QuestAsks {
    return this.asks.view()
  }

  private touch(): void {
    this.dirty = true
    if (!this.file || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.save()
    }, QUESTS_SAVE_MS)
    this.timer.unref?.()
  }

  /**
   * Atomically, in the background. A save already running is waited for, then
   * repeated if dirty.
   *
   * ORDERED BY GENERATION. Each save takes a number when it takes its body;
   * the rename is done on the main thread (renameSync) and only if no later
   * body has landed since, so an older background save can never be renamed
   * over a newer one: the final write at shutdown included.
   */
  async save(): Promise<void> {
    if (!this.file || !this.dirty || this.closed) return
    if (!this.retryLoad()) {
      // Still not read: try again at the next interval, writing nothing.
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null
          void this.save()
        }, QUESTS_SAVE_MS)
        this.timer.unref?.()
      }
      return
    }
    if (this.saving) {
      await this.saving
      return this.save()
    }
    this.dirty = false
    const file = this.file
    const gen = ++this.generation
    const body = JSON.stringify(this.data(this.beforeSave()))
    const temp = `${file}.${process.pid}.${gen}.tmp`
    this.saving = fsp
      .mkdir(path.dirname(file), { recursive: true })
      .then(() => fsp.writeFile(temp, body))
      .then(() => {
        if (this.landed > gen || this.closed) {
          // A newer body is already in place: this one is stale.
          fs.rmSync(temp, { force: true })
          return
        }
        fs.renameSync(temp, file)
        this.landed = gen
      })
      .catch((err) => {
        this.dirty = true
        fs.rmSync(temp, { force: true })
        log.once('warn', `quests-save:${file}`, 'quests-save-failed', { err: String(err) })
      })
      .finally(() => {
        this.saving = null
      })
    await this.saving
  }

  /** Wait for any background save in flight. Then saveSync is the last write. */
  async drain(): Promise<void> {
    while (this.saving) await this.saving
  }

  /**
   * At shutdown: synchronously, so it lands before the process exits, and
   * last: no background save that began before it may rename over it.
   */
  saveSync(): void {
    if (!this.file) return
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    // A FILE NEVER READ IS NEVER REPLACED: what it holds outranks what this run could add.
    if (!this.retryLoad()) {
      log.warn('quests-save-held', { file: this.file })
      return
    }
    const gen = ++this.generation
    const owing = this.beforeSave()
    const temp = `${this.file}.${process.pid}.sync.tmp`
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(temp, JSON.stringify(this.data(owing)))
      fs.renameSync(temp, this.file)
      this.landed = gen
      this.dirty = false
    } catch (err) {
      log.warn('quests-save-failed', { err: String(err) })
    }
  }

  /** The final write is done: nothing in flight may land after it. */
  close(): void {
    this.closed = true
    this.dispose()
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

/**
 * SEND EACH SIGNAL AND KEEP ONLY THOSE DELIVERED: `send` returns whether the
 * call succeeded (false: already gone, ESRCH, or not ours). A pid with no
 * verified birth is sent but never listed: the teardown claims only what it
 * can name exactly. In the order given (deepest first is the caller's).
 */
export function deliverSignals(pids: readonly number[], births: ReadonlyMap<number, number>, send: (pid: number) => boolean, now: () => number = Date.now): Array<{ pid: number; birth: number; at: number }> {
  const out: Array<{ pid: number; birth: number; at: number }> = []
  for (const pid of pids) {
    const ok = send(pid)
    const birth = births.get(pid)
    if (ok && birth !== undefined) out.push({ pid, birth, at: now() })
  }
  return out
}

/** Resolved means nothing more is owed; exported for the watcher's clear rule. */
export { isResolved }

/**
 * AN OWNERLESS HELPER RECORD: read with no proved pane, not detached, with a
 * session to name. Listed in OWNER UNKNOWN by its watcher while one reads it,
 * from the record once none does.
 */
export function isOwnerlessHelper(r: QuestRecord): boolean {
  return r.kind === 'helper' && r.paneId === null && r.ownerProof === 'ambiguous' && r.detachedAt === null && !!r.sessionId
}

/** The board's quest store, registered by the reader (main/reading createReader). */
let boardQuests: QuestStore | null = null

/** Register (or, with null, unset) the board's quest store for sessionReadUnderGuess. */
export function setBoardQuests(store: QuestStore | null): void {
  boardQuests = store
}

/**
 * WHEN THE LEAD STOPPED THIS HELPER, on record (a TaskStop, a `killed` or `stopped`
 * notice, a shutdown it agreed to), or null. For features: what the helper had
 * running went with it. `profile` undefined: its pane is gone, so any account's.
 */
export function helperStoppedAt(sessionId: string, agentId: string, profile: string | null | undefined, about: number | null = null): number | null {
  return boardQuests ? boardQuests.stoppedByLead(sessionId, helperId(agentId), profile, about) : null
}

/** Has the owner yet to look at this command or job (main/askBook awaits)? For features: it stays listed until then. False with no board. */
export const awaitsLook = (id: string): boolean => boardQuests?.awaitsLook(id) ?? false

/**
 * WAS THIS SESSION LAST READ UNDER A GUESS? true: the last owner any
 * watcher was given for it was a guess; false: a proved binding; null: never
 * given an owner, or no board store registered. Survives the watcher being let
 * go, the pane demoted or closed, and a restart. For features (shells) whose
 * rows of an older session must stay OWNER UNKNOWN once its watcher is gone.
 */
export function sessionReadUnderGuess(sessionId: string, profile: string | null): boolean | null {
  return boardQuests ? boardQuests.sessionGuessed(sessionId, profile) : null
}

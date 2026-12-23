/**
 * WHAT CHANGED, AS EVENTS, and what the events add up to. Pure.
 *
 * `diffRecord` compares a quest record with the attempt last saved for it and
 * says what is new. `applyEvent` is the one place an event changes an attempt:
 * the live write and a rebuild from the log both go through it, so a rebuilt
 * table is the same table.
 *
 * NO WORDS IN HERE, only which were said and which withdrawn: records arrive
 * without them (words.ts splitWords). An attempt knows, for each role, the event
 * whose words stand now, so what is gone from the record is gone from the state.
 */

import crypto from 'node:crypto'
import { LEGACY_SEEN, isActive, isCleared, isSeen, isUnknown, recordReceipt, type QuestEvidence, type QuestRecord } from '@core/quests'

export type EventType =
  | 'app.started' | 'app.quit' | 'app.quit-signalled' | 'app.quit-gone' | 'import.done'
  | 'quest.imported' | 'quest.found' | 'quest.identified' | 'quest.superseded' | 'quest.resumed'
  | 'quest.state' | 'quest.owner' | 'quest.detached' | 'quest.reattached' | 'quest.detail' | 'quest.released'
  | 'receipt.delivered' | 'receipt.seen' | 'receipt.cleared' | 'receipt.mark'
  | 'words.saved' | 'words.erased' | 'words.setting'
  | 'quest.repaired' | 'db.salvaged' | 'db.gap' | 'db.older'

/** Who or what the event is known from. */
export type Origin = 'transcript' | 'codex-record' | 'process' | 'user' | 'harnes' | 'import'

type Extra = NonNullable<QuestRecord['extra']>
type Fields = Partial<Omit<QuestRecord, 'v' | 'kind' | 'nativeId' | 'title' | 'cause' | 'extra'>>

/** What an event says changed. `x`: extra keys set. `xd`: extra keys gone. */
export interface Patch {
  set?: Fields
  x?: Extra
  xd?: string[]
  project?: string | null
}

export interface EventData extends Patch {
  record?: QuestRecord
  /** The provisional attempt turned out to be one already on record. */
  same?: string
  by?: string
  id?: string
  /** Roles whose words this event brings, and roles that no longer have any. */
  said?: string[]
  unsaid?: string[]
  [more: string]: unknown
}

export interface Draft {
  type: EventType
  v: number
  questKey: string | null
  attempt: string | null
  sessionId: string | null
  paneId: string | null
  occurredAt: number | null
  origin: Origin
  /** What makes it this event and no other (eventId). */
  basis: string
  fileId: string | null
  fileOffset: number | null
  data: EventData
}

/** One attempt as the events so far leave it. */
export interface Attempt {
  questKey: string
  attempt: string
  attemptId: string | null
  ordinal: number
  current: boolean
  record: QuestRecord
  project: string | null
  seenAt: number | null
  clearedAt: number | null
  releasedAt: number | null
  supersededBy: string | null
  wordsErasedAt: number | null
  /** By role, the event (seq) whose words stand now. */
  words: Record<string, number>
  firstSeq: number
  lastSeq: number
}

/** The id an event is stored under. The same fact read twice gives the same id. */
export function eventId(d: Pick<Draft, 'type' | 'questKey' | 'attempt' | 'basis'>): string {
  return [d.type, d.questKey ?? '', d.attempt ?? '', d.basis].join('|')
}

const digest = (v: unknown): string => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16)

// --- what is news and what is only a later look ---------------------------------

/**
 * `extra` KEYS THAT MOVE WITH EVERY LOOK: when it was last seen alive, how big
 * its record is, which processes hold its output. Never an event by themselves;
 * their values ride along on the next real one.
 */
export const HEARTBEATS: ReadonlySet<string> = new Set(['aliveAt', 'size', 'lastWrite', 'noWriterAt', 'probeFailedAt', 'clearStamp', 'procs'])

/**
 * ENDED AT A TIME NOBODY WROTE DOWN, both before and now: the last sign of life
 * is what dates it (core/questFacts evidenceOfEnd), so there it is news.
 */
const DATES: ReadonlySet<string> = new Set(['aliveAt', 'lastWrite'])
const undated = (r: QuestRecord): boolean => !isActive(r) && (r.endedAt === null || isUnknown(r))
const beats = (k: string, was: QuestRecord, next: QuestRecord): boolean => HEARTBEATS.has(k) && !(DATES.has(k) && undated(was) && undated(next))

/**
 * SAID BY SOMETHING THAT HAD NOT SPOKEN BEFORE. The same source again with a newer
 * id (a job's state file, touched) is a later look; it rides on the next change.
 */
const newSource = (was: QuestRecord, next: QuestRecord): boolean =>
  next.evidence.some((e) => !was.evidence.some((w) => w.source === e.source))

const STATE_FIELDS = ['state', 'startedAt', 'endedAt', 'exitCode'] as const
const OWNER_FIELDS = ['paneId', 'sessionId', 'generation', 'ownerProof', 'ownerLabel', 'parentKey'] as const

/** The same process: `ps` gives a birth to the second. */
const sameProcess = (a: QuestRecord['process'], b: QuestRecord['process']): boolean =>
  a === b || (a !== null && b !== null && a.pid === b.pid && Math.abs(a.birth - b.birth) < 1_000)

/**
 * NOTHING NEW, told cheaply: every tick asks this of every quest on the board.
 * True only when `diffRecord` and the words would both find nothing.
 */
export function sameNews(was: QuestRecord, next: QuestRecord, muted: ReadonlySet<string>): boolean {
  for (const f of [...STATE_FIELDS, ...OWNER_FIELDS, 'attemptId', 'title', 'cause', 'detachedAt', 'seenAttempt', 'clearedAttempt'] as const) if (was[f] !== next[f]) return false
  if (!sameProcess(was.process, next.process)) return false
  const quiet = (k: string) => beats(k, was, next) || muted.has(k)
  const a = was.extra ?? {}
  const b = next.extra ?? {}
  for (const k in b) if (a[k] !== b[k] && !quiet(k)) return false
  for (const k in a) if (!(k in b) && !quiet(k)) return false
  return !newSource(was, next)
}

const originOf = (e: QuestEvidence | undefined): Origin => {
  switch (e?.source) {
    case 'rollout': return 'codex-record'
    case 'process': return 'process'
    case 'teardown': return 'harnes'
    case 'legacy': return 'import'
    default: return 'transcript'
  }
}

export interface DiffContext {
  now: number
  /** The quest's current attempt, or null when it is not on record. */
  current: Attempt | null
  /** Any other attempt of this quest, by its real id. */
  find(attemptId: string): Attempt | null
  /** Attempts on record for this quest. */
  count: number
  project: string | null
  imported?: boolean
  /** Extra keys found to change on every look this run (store). */
  muted?: ReadonlySet<string>
}

/** A record as it can be saved: a time that is not a number is a time nobody knows. */
export function soundRecord(r: QuestRecord): QuestRecord {
  const bad = (v: unknown) => typeof v === 'number' && !Number.isFinite(v)
  const x = r.extra
  const badExtra = x !== null && Object.values(x).some(bad)
  if (!badExtra && !['startedAt', 'lastObservedAt', 'endedAt', 'exitCode', 'detachedAt', 'generation'].some((f) => bad(r[f as keyof QuestRecord]))) return r
  const n = <T,>(v: T): T | null => (bad(v) ? null : v)
  return {
    ...r, startedAt: n(r.startedAt), lastObservedAt: n(r.lastObservedAt), endedAt: n(r.endedAt), exitCode: n(r.exitCode), detachedAt: n(r.detachedAt), generation: n(r.generation),
    extra: x && badExtra ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, n(v)])) : x,
  }
}

/**
 * A LOOK THAT LOST THE ATTEMPT'S ID is not another attempt. Only work begun
 * again after an end, its id not known yet, is one.
 */
export function sameAttempt(cur: Attempt | null, next: QuestRecord): QuestRecord {
  if (!cur || cur.attemptId === null || next.attemptId !== null) return next
  return isActive(next) && !isActive(cur.record) ? next : { ...next, attemptId: cur.attemptId }
}

/** The events that take what is saved to `next`. None when nothing worth saving moved. */
export function diffRecord(given: QuestRecord, questKey: string, ctx: DiffContext): Draft[] {
  const { current: cur, now } = ctx
  const next = sameAttempt(cur, given)
  const evidence = next.evidence[next.evidence.length - 1]
  const base = {
    v: 1, questKey, sessionId: next.sessionId, paneId: next.paneId, origin: originOf(evidence),
    fileId: evidence?.fileId ?? null, fileOffset: evidence?.offset ?? null,
  }
  const found = (attempt: string): Draft => ({
    ...base, type: ctx.imported ? 'quest.imported' : 'quest.found', attempt,
    // AN IMPORT KNOWS WHAT WAS SAVED, NOT WHEN ANY OF IT HAPPENED: the record's own times are in its data.
    occurredAt: ctx.imported ? null : next.startedAt,
    ...(ctx.imported ? { origin: 'import' as const } : {}),
    basis: 'first', data: { record: next, ...(ctx.project ? { project: ctx.project } : {}) },
  })

  if (!cur) return [found(next.attemptId ?? '~1')]
  if (next.attemptId === cur.attemptId) return changes(cur, next, base, ctx)

  if (cur.attemptId === null && next.attemptId !== null) {
    const known = ctx.find(next.attemptId)
    // A PROVISIONAL ATTEMPT GETS ITS NAME. One already on record under that name takes over instead.
    const named: Draft = {
      ...base, type: 'quest.identified', attempt: cur.attempt, occurredAt: null, basis: `is:${next.attemptId}`,
      data: known ? { id: next.attemptId, same: known.attempt } : { id: next.attemptId },
    }
    if (known) return [named, ...changes({ ...known, current: true }, next, base, ctx)]
    return [named, ...changes({ ...cur, attemptId: next.attemptId, record: { ...cur.record, attemptId: next.attemptId } }, next, base, ctx)]
  }

  const known = next.attemptId !== null ? ctx.find(next.attemptId) : null
  const to = known?.attempt ?? next.attemptId ?? `~${ctx.count + 1}`
  const over: Draft = { ...base, type: 'quest.superseded', attempt: cur.attempt, occurredAt: null, origin: 'harnes', basis: `by:${to}`, data: { by: to } }
  if (!known) return [over, found(to)]
  const back: Draft = { ...base, type: 'quest.resumed', attempt: known.attempt, occurredAt: null, basis: `after:${known.lastSeq}`, data: {} }
  return [over, back, ...changes({ ...known, current: true }, next, base, ctx)]
}

/** What moved within one attempt. */
function changes(
  cur: Attempt,
  next: QuestRecord,
  base: Pick<Draft, 'v' | 'questKey' | 'sessionId' | 'paneId' | 'origin' | 'fileId' | 'fileOffset'>,
  ctx: DiffContext,
): Draft[] {
  const was = cur.record
  const out: Draft[] = []
  const after = `after:${cur.lastSeq}`
  const add = (type: EventType, basis: string, occurredAt: number | null, data: EventData, over: Partial<Draft> = {}) =>
    out.push({ ...base, type, attempt: cur.attempt, basis, occurredAt, data, ...over })
  const pick = (fields: ReadonlyArray<keyof Fields>): Fields | null => {
    const set: Record<string, unknown> = {}
    for (const f of fields) if (was[f] !== next[f]) set[f] = next[f]
    return Object.keys(set).length ? (set as Fields) : null
  }

  // How it stands. Named by the evidence that proved it, when that has an id of its own.
  const state = pick(STATE_FIELDS)
  const process = sameProcess(was.process, next.process) ? null : { process: next.process }
  if (state || process) {
    const set = { ...(state ?? {}), ...(process ?? {}) }
    const proof = next.evidence[next.evidence.length - 1]
    const ended = !isActive(next) && (was.state !== next.state || was.endedAt !== next.endedAt)
    add('quest.state', `${proof?.eventId ? `ev:${proof.eventId}` : after}:${digest(set)}`, ended ? next.endedAt : null, { set })
  }

  const owner = pick(OWNER_FIELDS)
  const project = ctx.project !== null && ctx.project !== cur.project ? ctx.project : null
  if (owner || project) add('quest.owner', `${after}:${digest([owner, project])}`, null, { ...(owner ? { set: owner } : {}), ...(project ? { project } : {}) }, { origin: 'harnes' })

  if (was.detachedAt !== next.detachedAt) {
    const gone = next.detachedAt !== null
    add(gone ? 'quest.detached' : 'quest.reattached', gone ? `at:${next.detachedAt}` : after, next.detachedAt, { set: { detachedAt: next.detachedAt } }, { origin: 'harnes' })
  }

  // Did its launcher get the outcome (core/quests recordReceipt).
  const x = (k: string) => next.extra?.[k] ?? null
  const receiptMoved = (was.extra?.['receipt'] ?? null) !== x('receipt') || (was.extra?.['receiptAt'] ?? null) !== x('receiptAt')
  if (receiptMoved) {
    const r = recordReceipt(next)
    add(r.state === 'delivered' ? 'receipt.delivered' : 'receipt.mark', r.state === 'delivered' && r.at !== null ? `at:${r.at}` : `${after}:${r.state}`, r.state === 'delivered' ? r.at : null, extraPatch(was.extra, next.extra, (k) => k === 'receipt' || k === 'receiptAt'))
  }

  // THE OWNER'S OWN ACTIONS. A token made elsewhere and only now tied to its
  // attempt (an import, an older build) is `receipt.mark`, not a new action.
  for (const [field, type, holds] of [['seenAttempt', 'receipt.seen', isSeen], ['clearedAttempt', 'receipt.cleared', isCleared]] as const) {
    if (was[field] === next[field]) continue
    const old = was[field]
    const tied = old !== null && (old === LEGACY_SEEN || old === 'swept' || old.startsWith('size:') || old.startsWith('stamp:') || old.startsWith('cleared:'))
    const acted = holds(next) && !tied
    add(acted ? type : 'receipt.mark', acted ? `tok:${next[field]}` : `${after}:${field}:${next[field] ?? ''}`, acted ? ctx.now : null, { set: { [field]: next[field] } }, { origin: acted ? 'user' : 'harnes', fileId: null, fileOffset: null })
  }

  const quiet = (k: string) => beats(k, was, next) || ctx.muted?.has(k) === true
  const detail = extraPatch(was.extra, next.extra, (k) => !quiet(k) && k !== 'receipt' && k !== 'receiptAt')
  if (detail.x || detail.xd || (out.length === 0 && newSource(was, next))) add('quest.detail', `${after}:${digest(detail)}`, null, detail)

  // Back on the board after it had left.
  if (cur.releasedAt !== null && out.length === 0) add('quest.resumed', after, null, {})

  // THE REST RIDES ALONG on the first event, so the saved attempt is the whole record as it was then.
  const first = out[0]
  if (first) {
    const rest = extraPatch(was.extra, next.extra, quiet)
    if (rest.x) first.data.x = { ...rest.x, ...(first.data.x ?? {}) }
    if (rest.xd) first.data.xd = [...rest.xd, ...(first.data.xd ?? [])]
    const set: Fields = {}
    if (was.lastObservedAt !== next.lastObservedAt) set.lastObservedAt = next.lastObservedAt
    if (JSON.stringify(was.evidence) !== JSON.stringify(next.evidence)) set.evidence = next.evidence
    if (Object.keys(set).length) first.data.set = { ...set, ...(first.data.set ?? {}) }
  }
  return out
}

function extraPatch(was: QuestRecord['extra'], next: QuestRecord['extra'], about: (key: string) => boolean): Pick<Patch, 'x' | 'xd'> {
  const x: Extra = {}
  const xd: string[] = []
  for (const [k, v] of Object.entries(next ?? {})) if (about(k) && (!was || !(k in was) || was[k] !== v)) x[k] = v
  for (const k of Object.keys(was ?? {})) if (about(k) && !(next && k in next)) xd.push(k)
  return { ...(Object.keys(x).length ? { x } : {}), ...(xd.length ? { xd } : {}) }
}

// --- what the events add up to ---------------------------------------------------

export interface SavedEvent {
  seq: number
  type: string
  questKey: string | null
  attempt: string | null
  observedAt: number
  occurredAt: number | null
  data: EventData
}

/** Where attempts are read from and written to: the table, live and on a rebuild. */
export interface AttemptTable {
  get(questKey: string, attempt: string): Attempt | null
  count(questKey: string): number
  /** When this quest's words were erased, in any attempt. */
  erasedAt(questKey: string): number | null
  put(a: Attempt): void
}

/** One event's effect on the attempts. An event about no attempt has none. */
export function applyEvent(e: SavedEvent, table: AttemptTable): void {
  if (e.questKey === null || e.attempt === null) return
  if (e.type === 'quest.imported' || e.type === 'quest.found') {
    const record = e.data.record!
    table.put({
      questKey: e.questKey, attempt: e.attempt, attemptId: record.attemptId, ordinal: table.count(e.questKey) + 1,
      current: e.data['older'] !== true, record, project: e.data.project ?? null, seenAt: null, clearedAt: null, releasedAt: null,
      // ERASED MEANS THE QUEST: another run of it does not bring its words back.
      supersededBy: e.data.by ?? null, wordsErasedAt: table.erasedAt(e.questKey), words: stands({}, e), firstSeq: e.seq, lastSeq: e.seq,
    })
    return
  }
  const was = table.get(e.questKey, e.attempt)
  if (!was) return
  const a: Attempt = { ...was, lastSeq: e.seq, words: stands(was.words, e) }
  switch (e.type) {
    case 'quest.superseded':
      table.put({ ...a, current: false, supersededBy: e.data.by ?? null })
      return
    case 'quest.identified': {
      const same = e.data.same
      if (same === undefined) {
        table.put({ ...a, attemptId: e.data.id ?? null, record: { ...a.record, attemptId: e.data.id ?? null } })
        return
      }
      table.put({ ...a, current: false, supersededBy: same })
      const known = table.get(e.questKey, same)
      if (known) table.put({ ...known, current: true, supersededBy: null, lastSeq: e.seq })
      return
    }
    case 'quest.released':
      table.put({ ...a, releasedAt: e.observedAt })
      return
    case 'words.erased':
      table.put({ ...a, wordsErasedAt: e.observedAt })
      return
    case 'words.saved':
    case 'quest.repaired':
      table.put(a)
      return
  }
  // Everything else is a change to the record, and a sign it is on the board.
  if (e.type === 'quest.resumed') {
    a.current = true
    a.supersededBy = null
  }
  a.releasedAt = null
  a.record = patched(a.record, e.data)
  if (e.data.project) a.project = e.data.project
  if (e.type === 'receipt.seen') a.seenAt = e.occurredAt ?? e.observedAt
  if (e.type === 'receipt.cleared') a.clearedAt = e.occurredAt ?? e.observedAt
  table.put(a)
}

function stands(words: Record<string, number>, e: SavedEvent): Record<string, number> {
  if (!e.data.said && !e.data.unsaid) return words
  const out = { ...words }
  for (const role of e.data.unsaid ?? []) delete out[role]
  for (const role of e.data.said ?? []) out[role] = e.seq
  return out
}

function patched(r: QuestRecord, p: Patch): QuestRecord {
  let extra = r.extra
  if (p.x || p.xd) {
    const next: Extra = { ...(extra ?? {}), ...(p.x ?? {}) }
    for (const k of p.xd ?? []) delete next[k]
    extra = Object.keys(next).length ? next : null
  }
  return { ...r, ...(p.set ?? {}), extra }
}

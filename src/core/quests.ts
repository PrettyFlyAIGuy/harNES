/**
 * THE QUEST LOG'S RECORD: one observation record per piece of work, whatever
 * kind it is. The helper, shell and hired-job readers all build on this file's
 * surface, so a change here reaches all three.
 *
 * Pure. Readers observe; this file merges observations, keeps seen and CLEAR to
 * the attempt they were made on, settles a restored board against what can
 * still be read, and says where each record belongs on screen. Nothing here may
 * turn silence, a vanished file or a missing process into DONE.
 */

import type { Mercenary } from '@shared/types'
import { QUEST_FRESH_MS } from './questView'
import { atTime, sinceTime } from './questPlain'
import { PANE_CLOSED_CAUSE, SESSION_ENDED_CAUSE, evidenceOfEnd, isToken, settleFacts } from './questFacts'

export { PANE_CLOSED_CAUSE, SESSION_ENDED_CAUSE, settleFacts } from './questFacts'

export const QUEST_RECORD_VERSION = 2

export type QuestKind = 'helper' | 'shell' | 'hired'

export const ACTIVE_STATES = ['starting', 'working', 'idle', 'needs-input'] as const
export const ENDED_STATES = ['done', 'failed', 'killed', 'stopped', 'stopped-on-quit', 'time-limit', 'turn-limit', 'ended-unknown'] as const
export const UNKNOWN_STATES = ['lost-contact', 'outcome-unknown'] as const

export type QuestState =
  | (typeof ACTIVE_STATES)[number]
  | (typeof ENDED_STATES)[number]
  | (typeof UNKNOWN_STATES)[number]

export const QUEST_STATES: readonly QuestState[] = [...ACTIVE_STATES, ...ENDED_STATES, ...UNKNOWN_STATES]

/** How a record's pane was proved. cwd and prompt timing alone are never proof. */
export type OwnerProof =
  | 'launched'
  | 'session-record'
  | 'transcript'
  | 'link'
  | 'ancestry'
  | 'output'
  | 'launch-id'
  | 'heuristic'
  | 'legacy'
  | 'ambiguous'
  | null

const OWNER_PROOFS: ReadonlySet<string> = new Set([
  'launched', 'session-record', 'transcript', 'link', 'ancestry', 'output', 'launch-id', 'heuristic', 'legacy', 'ambiguous',
])

/** Why a store speaks of a record: it changed, it is let go (its last state), or the owner swept it. */
export type QuestChange = 'changed' | 'released' | 'cleared'

export interface QuestEvidence {
  /** What said it: `transcript`, `subagent`, `notice`, `output`, `process`, `teardown`, `legacy`... */
  source: string
  /** The file it was read from (a path, or a dev:ino), when it came from one. */
  fileId: string | null
  /** The byte offset of the line, when known. */
  offset: number | null
  /** The event's own identity (an entry uuid, a tool-use id), when it has one. */
  eventId: string | null
  /** When the producer says it happened. */
  eventAt: number | null
}

export interface QuestRecord {
  v: 2
  kind: QuestKind
  profile: string | null
  nativeId: string
  attemptId: string | null
  parentKey: string | null
  paneId: string | null
  sessionId: string | null
  generation: number | null
  ownerProof: OwnerProof
  /** "P3 HARNES": whose it was, kept for DETACHED. */
  ownerLabel: string | null
  title: string | null
  state: QuestState
  startedAt: number | null
  lastObservedAt: number | null
  endedAt: number | null
  exitCode: number | null
  cause: string | null
  process: { pid: number; birth: number } | null
  evidence: QuestEvidence[]
  seenAttempt: string | null
  clearedAttempt: string | null
  /** Its pane was ejected, or did not come back on restore. */
  detachedAt: number | null
  /** The kind's own fields, owned by its reader. Flat, so a hand edit cannot smuggle structure in. */
  extra: Record<string, string | number | boolean | null> | null
}

/**
 * A RECORDED HARNES TEARDOWN, and what it is evidence of.
 *
 * A quit near a record's last sighting does not prove the quit stopped it: a
 * helper whose last write was hours before the quit was not necessarily at
 * work when harNES went. So a teardown says exactly what it stopped:
 *  - `covered`: the attempts at work when the quit began, each by its record
 *    key (questKey) and attempt. Features add their own (FeatureHandle.atTeardown).
 *    And each session followed in a pane it stops (sessionAtQuit), with that
 *    pane's process: work of that session too new to be on record goes by it.
 *  - `processes`: the processes the quit signalled AND whose signal call
 *    succeeded, each verified by pid and birth (epoch ms, from
 *    `ps -o lstart`), with the time it was sent. `intended` is what it meant
 *    to signal, saved before any signal so a crash between the two leaves
 *    `processes` absent (it covers nothing) rather than claiming delivery.
 *  - `gone`: of those, the ones a look after the signal found gone,
 *    written by a second save once the quit has reaped its processes.
 * Only those may read "stopped when harNES quit at HH:MM". A teardown recorded
 * before these lists existed has neither, and covers nothing: what it might
 * have stopped keeps its own evidence, or reads LOST CONTACT.
 *
 * A HELPER is covered only by its exact attempt AND the process that runs it
 * (`proc`, its pane's agent) being signalled and then found gone: a helper is
 * not a process of its own, so that is the only proof the quit stopped it
 * rather than its own end coinciding with the quit.
 */
export interface Teardown {
  at: number
  appStartedAt: number
  covered?: TeardownAttempt[]
  /** The processes whose signal was DELIVERED (the call succeeded), with when. Not the ones meant: see `intended`. */
  processes?: Array<{ pid: number; birth: number; at?: number }>
  /** What the quit meant to signal, written before any signal: evidence of nothing on its own. */
  intended?: Array<{ pid: number; birth: number }>
  gone?: Array<{ pid: number; birth: number }>
  /**
   * Processes in a signalled tree that a look after the quit could neither find
   * gone nor name as alive (no birth to tell them by): their tree is NOT gone,
   * and nothing under it may take the quit as its end.
   */
  unverified?: Array<{ pid: number; root: number }>
  /** This run is looking whether what it signalled still runs (main/reading): not said either way until it has. */
  looking?: boolean
}

/** One attempt a teardown found at work. `attempt` null: the record had none yet. `proc`: the process the quit stops it by. */
export interface TeardownAttempt {
  key: string
  attempt: string | null
  proc?: { pid: number; birth: number }
}

/** At most this many attempts and processes are kept per teardown. */
export const TEARDOWN_LIST_MAX = 2000

export const EVIDENCE_MAX = 6
export const RESOLVED_MAX = 3000
export const TEARDOWNS_MAX = 20
/** A seen-token imported from a file that never said which attempt was seen. Bound at first reconcile. */
export const LEGACY_SEEN = 'legacy'

/** The pseudo pane ids a camp is asked for orphan rows with (QuestCamp via questCamps(id)). */
export { ORPHAN_DETACHED, ORPHAN_IDS, ORPHAN_UNKNOWN } from './orphanIds'

// --- construction and cleaning ----------------------------------------------

export function newRecord(kind: QuestKind, nativeId: string, fields: Partial<Omit<QuestRecord, 'v' | 'kind' | 'nativeId'>> = {}): QuestRecord {
  return {
    v: 2,
    kind,
    profile: null,
    nativeId,
    attemptId: null,
    parentKey: null,
    paneId: null,
    sessionId: null,
    generation: null,
    ownerProof: null,
    ownerLabel: null,
    title: null,
    state: 'working',
    startedAt: null,
    lastObservedAt: null,
    endedAt: null,
    exitCode: null,
    cause: null,
    process: null,
    evidence: [],
    seenAttempt: null,
    clearedAttempt: null,
    detachedAt: null,
    extra: null,
    ...fields,
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

function cleanEvidence(v: unknown): QuestEvidence | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const source = str(o['source'])
  if (!source) return null
  return { source, fileId: str(o['fileId']), offset: num(o['offset']), eventId: str(o['eventId']), eventAt: num(o['eventAt']) }
}

function cleanExtra(v: unknown): QuestRecord['extra'] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const out: Record<string, string | number | boolean | null> = {}
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (typeof x === 'string' || typeof x === 'boolean' || x === null || (typeof x === 'number' && Number.isFinite(x))) out[k] = x
  }
  return Object.keys(out).length ? out : null
}

/** One record off disk, parsed hostilely. Null for anything that is not one. */
export function cleanRecord(raw: unknown): QuestRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  if (o['v'] !== QUEST_RECORD_VERSION) return null
  const kind = o['kind']
  if (kind !== 'helper' && kind !== 'shell' && kind !== 'hired') return null
  const nativeId = str(o['nativeId'])
  if (!nativeId) return null
  const state = o['state']
  if (typeof state !== 'string' || !(QUEST_STATES as readonly string[]).includes(state)) return null
  const proof = o['ownerProof']
  const p = o['process'] as Record<string, unknown> | null | undefined
  const pid = p && typeof p === 'object' ? num(p['pid']) : null
  const birth = p && typeof p === 'object' ? num(p['birth']) : null
  return {
    v: 2,
    kind,
    profile: str(o['profile']),
    nativeId,
    // A FILE STAMP IS NEVER A HELPER'S ATTEMPT: one saved as such
    // by an earlier build reads as no attempt; its CLEAR stays a token (isCleared).
    attemptId: kind === 'helper' && !isHelperAttempt(str(o['attemptId'])) ? null : str(o['attemptId']),
    parentKey: str(o['parentKey']),
    paneId: str(o['paneId']),
    sessionId: str(o['sessionId']),
    generation: num(o['generation']),
    ownerProof: typeof proof === 'string' && OWNER_PROOFS.has(proof) ? (proof as OwnerProof) : null,
    ownerLabel: str(o['ownerLabel']),
    title: str(o['title']),
    state: state as QuestState,
    startedAt: num(o['startedAt']),
    lastObservedAt: num(o['lastObservedAt']),
    endedAt: num(o['endedAt']),
    exitCode: num(o['exitCode']),
    cause: str(o['cause']),
    process: pid !== null && birth !== null ? { pid, birth } : null,
    evidence: Array.isArray(o['evidence'])
      ? o['evidence'].map(cleanEvidence).filter((e): e is QuestEvidence => e !== null).slice(-EVIDENCE_MAX)
      : [],
    seenAttempt: str(o['seenAttempt']),
    clearedAttempt: str(o['clearedAttempt']),
    detachedAt: num(o['detachedAt']),
    extra: cleanExtra(o['extra']),
  }
}

/** A list of records, one per key: the later of two with the same key wins. */
export function cleanRecords(raw: unknown): QuestRecord[] {
  if (!Array.isArray(raw)) return []
  const byKey = new Map<string, QuestRecord>()
  for (const v of raw) {
    const r = cleanRecord(v)
    if (r) byKey.set(questKey(r), r)
  }
  return [...byKey.values()]
}

function cleanProc(v: unknown): { pid: number; birth: number } | null {
  if (!v || typeof v !== 'object') return null
  const p = v as Record<string, unknown>
  const pid = num(p['pid'])
  const birth = num(p['birth'])
  return pid !== null && birth !== null ? { pid, birth } : null
}

export function cleanTeardowns(raw: unknown): Teardown[] {
  if (!Array.isArray(raw)) return []
  const out: Teardown[] = []
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    const at = num(o['at'])
    const appStartedAt = num(o['appStartedAt'])
    if (at === null || appStartedAt === null || appStartedAt > at) continue
    const t: Teardown = { at, appStartedAt }
    if (Array.isArray(o['covered'])) {
      t.covered = o['covered']
        .map((c) => (c && typeof c === 'object' ? (c as Record<string, unknown>) : null))
        .filter((c): c is Record<string, unknown> => !!c && !!str(c['key']))
        .map((c) => {
          const proc = cleanProc(c['proc'])
          return { key: c['key'] as string, attempt: str(c['attempt']), ...(proc ? { proc } : {}) }
        })
        .slice(0, TEARDOWN_LIST_MAX)
    }
    for (const field of ['processes', 'intended', 'gone'] as const) {
      if (!Array.isArray(o[field])) continue
      t[field] = (o[field] as unknown[])
        .map((v) => {
          const p = cleanProc(v)
          const sent = field === 'processes' && v && typeof v === 'object' ? num((v as Record<string, unknown>)['at']) : null
          return p && sent !== null ? { ...p, at: sent } : p
        })
        .filter((p): p is { pid: number; birth: number } => p !== null)
        .slice(0, TEARDOWN_LIST_MAX)
    }
    if (Array.isArray(o['unverified'])) {
      t.unverified = (o['unverified'] as unknown[])
        .map((v) => (v && typeof v === 'object' ? { pid: num((v as Record<string, unknown>)['pid']), root: num((v as Record<string, unknown>)['root']) } : null))
        .filter((v): v is { pid: number; root: number } => !!v && v.pid !== null && v.root !== null)
        .slice(0, TEARDOWN_LIST_MAX)
    }
    out.push(t)
  }
  return out.sort((a, b) => a.at - b.at).slice(-TEARDOWNS_MAX)
}

// --- identity -----------------------------------------------------------------

/**
 * ONE ROW PER KEY. A helper is keyed by its profile, its PARENT SESSION and
 * its id: helper file names recur across sessions (seen on a real board), so a key without the
 * session let one
 * session's helper take over another's record. Shells and hired jobs keep
 * `kind|profile|id`: their ids are their own.
 */
/**
 * A HELPER'S ONE ID. Its files are named `agent-<id>` or with a
 * name before the id (`agent-aep-runner-<id>`), and a row shows the name it
 * was launched under; the records key it by the bare 16-hex id. Every place
 * an id from a row meets an id in the store goes through this. The same rule
 * as core/subagents agentKey (kept here so the store needs nothing else);
 * anything without that hex tail is its own id.
 */
export function helperId(id: string): string {
  const bare = id.replace(/\.meta\.json$/i, '').replace(/\.jsonl$/i, '').trim()
  const m = /([0-9a-f]{16})$/i.exec(bare)
  return m ? m[1]!.toLowerCase() : id
}

export function questKey(r: Pick<QuestRecord, 'kind' | 'profile' | 'nativeId'> & { sessionId?: string | null }): string {
  if (r.kind === 'helper') return `helper|${r.profile ?? ''}|${r.sessionId ?? ''}|${r.nativeId}`
  return `${r.kind}|${r.profile ?? ''}|${r.nativeId}`
}

/**
 * IS THIS A HELPER ATTEMPT'S NAME? Only a delivery row in the
 * helper's own record names one (`uuid:`), or the launch call older
 * saves named the first attempt by (`tool:`, an alias of it). A
 * file stamp, a loss, a quit or a sweep is a token, never an attempt.
 */
export function isHelperAttempt(a: string | null | undefined): a is string {
  return typeof a === 'string' && (a.startsWith('uuid:') || a.startsWith('tool:'))
}

/** Does this teardown list this attempt as at work when it began? Only those may say the quit stopped them. */
export function teardownCovers(t: Teardown, key: string, attempt: string | null): boolean {
  if (!t.covered) return false
  // THE EXACT ATTEMPT, KNOWN. A file stamp moves with every write, the quit's
  // own kill included, and no attempt names nothing: either matched any attempt
  // on the key, so an end of its own could take the quit as its cause.
  const known = (a: string | null): a is string => a !== null && !a.startsWith('stamp:')
  if (!known(attempt)) return false
  const helper = key.startsWith('helper|')
  return t.covered.some((c) => c.key === key && c.attempt === attempt
    && (c.proc ? teardownStopped(t, c.proc) : !helper))
}

/**
 * DID THIS QUIT STOP THIS PROCESS? It signalled it, and no look since
 * noted it, or a process of its tree it could not name, as still there. A quit that ran out of time before its look is a
 * quit all the same: the owner asked for it. Work that went on after says so itself.
 */
export function teardownStopped(t: Teardown, proc: { pid: number; birth: number }): boolean {
  return teardownSignalled(t, proc) && (teardownGone(t, proc) || t.looking !== true && !t.unverified?.some((u) => u.root === proc.pid || u.pid === proc.pid))
}

/** How long after a quit's signal its work may still write as it goes (a killed tool's `Exit code 137`). */
const QUIT_LAST_WRITE_MS = 15_000

/** The key under which a quit lists a session at work in a pane it stops (QuestStore.atWork): its attempt is the session, its process the pane's. */
export const sessionAtQuit = (sessionId: string): string => `session|${sessionId}`

/**
 * WHAT WAS GONE BEFORE THE QUIT, listed in `covered` by the quit itself, for only it has the process lists: a
 * quest seen at work in one whole list and missing, with all it started, from a later one (core/runsCommand seeRun,
 * main/liveness goneBefore). The quit did not stop it. `what`: its record key, or the launch that started it.
 */
export const goneAtQuit = (what: string): TeardownAttempt => ({ key: `gone|${what}`, attempt: null })
export const wasGoneAtQuit = (t: Teardown, what: string | null | undefined): boolean => !!what && !!t.covered?.some((c) => c.key === `gone|${what}`)

/**
 * WORK OF A SESSION THE QUIT STOPPED: when the signal reached the
 * session's process, or null. A finished quit takes everything its panes' agents
 * ran, however new, and whether or not harNES had read of it yet. It must have
 * begun before the quit, been seen at work under that very process, and not
 * after it went. For work with NO ENDING OF ITS OWN and no process of its own
 * on record: the caller sees to both. A quit that did not finish stopped nothing
 * for certain (teardownStopped), so that work asks, as after a crash.
 */
export function stoppedWithSession(t: Teardown, w: { sessionId: string | null | undefined; startedAt: number | null; seenAt: number | null; /** What the quit would name it by, had it been gone (goneAtQuit). */ names?: ReadonlyArray<string | null | undefined> }): number | null {
  if (!w.sessionId || !t.covered || w.names?.some((n) => wasGoneAtQuit(t, n))) return null
  const began = w.startedAt ?? w.seenAt
  const seen = w.seenAt ?? w.startedAt
  if (began === null || seen === null || began > t.at) return null
  const key = sessionAtQuit(w.sessionId)
  for (const c of t.covered) {
    if (c.key !== key || !c.proc || !teardownStopped(t, c.proc)) continue
    const proc = c.proc
    const sent = t.processes?.find((p) => p.pid === proc.pid && Math.abs(p.birth - proc.birth) < 1_000)?.at ?? t.at
    // A birth is known to the second.
    if (seen >= proc.birth - 1_000 && seen <= sent + QUIT_LAST_WRITE_MS) return sent
  }
  return null
}

/** The recorded quit that stopped a saved quest with its session (stoppedWithSession). Never a job that runs on without harNES, nor one whose own process is known: that is asked for itself. */
export function quitWithSession(r: QuestRecord, teardowns: readonly Teardown[]): Teardown | null {
  if (r.nativeId.startsWith('claude-job:') || r.process || r.extra?.['procs'] || r.detachedAt !== null) return null
  const alive = r.extra?.['aliveAt']
  const launch = typeof r.extra?.['launch'] === 'string' ? r.extra['launch'] : null
  return teardowns.find((t) => stoppedWithSession(t, { sessionId: r.sessionId, startedAt: r.startedAt, seenAt: typeof alive === 'number' ? alive : r.startedAt, names: [questKey(r), launch] }) !== null) ?? null
}

/** Was this process signalled by the teardown and found gone after it (pid and birth, to the second)? */
export function teardownGone(t: Teardown, proc: { pid: number; birth: number }): boolean {
  const same = (p: { pid: number; birth: number }) => p.pid === proc.pid && Math.abs(p.birth - proc.birth) < 1_000
  return !!t.processes?.some(same) && !!t.gone?.some(same)
}

/** Did this teardown signal this process (pid and birth, to the second)? */
export function teardownSignalled(t: Teardown, proc: { pid: number; birth: number } | null): boolean {
  if (!proc || !t.processes) return false
  return t.processes.some((p) => p.pid === proc.pid && Math.abs(p.birth - proc.birth) < 1_000)
}

export function evidenceKey(e: QuestEvidence): string {
  return e.eventId ? `id:${e.eventId}` : `${e.source}|${e.fileId ?? ''}|${e.offset ?? ''}`
}

/** Add one piece of evidence; a replay of the same event adds nothing. Newest last, capped. */
export function addEvidence(r: QuestRecord, e: QuestEvidence): QuestRecord {
  const k = evidenceKey(e)
  if (r.evidence.some((x) => evidenceKey(x) === k)) return r
  return { ...r, evidence: [...r.evidence, e].slice(-EVIDENCE_MAX) }
}

// --- state questions ----------------------------------------------------------

export function isActive(r: Pick<QuestRecord, 'state'>): boolean {
  return (ACTIVE_STATES as readonly string[]).includes(r.state)
}

export function isUnknown(r: Pick<QuestRecord, 'state'>): boolean {
  return (UNKNOWN_STATES as readonly string[]).includes(r.state)
}

/** Nothing more is owed: it ended with evidence, and is not detached or ownerless. */
export function isResolved(r: QuestRecord): boolean {
  return !isActive(r) && !isUnknown(r) && r.detachedAt === null && !(r.paneId === null && r.ownerProof === 'ambiguous')
}

export function isCleared(r: Pick<QuestRecord, 'attemptId' | 'clearedAttempt'>): boolean {
  // NO ATTEMPT KNOWN, SWEPT BY ITS FILE STAMP or by a sweep of
  // rows only its record holds (`cleared:`): cleared until its
  // record is read again (the reader then drops the token, QuestStore.dropStampClear).
  return r.clearedAttempt !== null && (r.clearedAttempt === r.attemptId || (r.attemptId === null && (r.clearedAttempt.startsWith('stamp:') || r.clearedAttempt.startsWith('cleared:'))))
}

export function isSeen(r: Pick<QuestRecord, 'attemptId' | 'seenAttempt'>): boolean {
  return r.seenAttempt !== null && r.seenAttempt === r.attemptId
}

/** Ended in a way the owner should look at, until seen. */
const ATTENTION_ENDS: ReadonlySet<QuestState> = new Set(['failed', 'killed', 'stopped', 'stopped-on-quit', 'lost-contact'])

export type QuestPlacement = 'active' | 'attention' | 'done' | 'history' | 'detached' | 'owner-unknown' | 'hidden'

/**
 * WHERE A RECORD BELONGS, the one rule. Ownership first (a detached or
 * ownerless record has no pane to sit under), then CLEAR, then state. A seen
 * LOST CONTACT moves to HISTORY; a seen failure stays DONE-side history too.
 */
export function questPlacement(r: QuestRecord): QuestPlacement {
  if (isCleared(r)) return 'hidden'
  if (r.detachedAt !== null) return 'detached'
  if (r.paneId === null && r.ownerProof === 'ambiguous') return 'owner-unknown'
  if (isActive(r)) return 'active'
  if (r.state === 'outcome-unknown') return 'history'
  if (ATTENTION_ENDS.has(r.state)) return isSeen(r) ? 'history' : 'attention'
  return 'done'
}

// --- merging ------------------------------------------------------------------

/**
 * One new observation of a record. What the record holds and what was read now
 * are settled by core/questFacts; what the owner did (seen, CLEAR) is kept as the tokens it was given, so it applies only while
 * the attempt is the same. Evidence is merged without repeats. A legacy seen
 * token is bound to the first attempt it meets.
 */
export function observe(prev: QuestRecord | null | undefined, next: QuestRecord, live?: (paneId: string) => boolean, now = Date.now()): QuestRecord {
  if (!prev) return settleFacts(null, next, now)
  let out: QuestRecord = {
    ...next,
    seenAttempt: next.seenAttempt ?? prev.seenAttempt,
    clearedAttempt: next.clearedAttempt ?? prev.clearedAttempt,
    title: next.title ?? prev.title,
    ownerLabel: next.ownerLabel ?? prev.ownerLabel,
    evidence: prev.evidence,
  }
  if (out.seenAttempt === LEGACY_SEEN && out.attemptId !== null) out = { ...out, seenAttempt: out.attemptId }
  // DETACHED STAYS DETACHED. An observation naming no pane, or a
  // pane that is not live (`live`; by default the pane that left, as a read
  // in flight when it closed does), never clears `detachedAt` or re-owns the
  // record: it keeps whose it was. Only a live pane's reader takes it back.
  const isLive = live ?? ((p: string) => p !== prev.paneId)
  if (prev.detachedAt !== null && (next.paneId === null || !isLive(next.paneId))) {
    out = { ...out, detachedAt: prev.detachedAt, paneId: prev.paneId, ownerProof: prev.ownerProof, ownerLabel: prev.ownerLabel, generation: prev.generation }
  }
  for (const e of next.evidence) out = addEvidence(out, e)
  return settleFacts(prev, out, now)
}

const numOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** What a record looks like for the purpose of "did anything worth saving change". */
export function recordPrint(r: QuestRecord): string {
  const { lastObservedAt: _skip, ...rest } = r
  return JSON.stringify(rest)
}

/**
 * THE RESTORE BASELINE, for one source (one helper session, one transcript).
 *
 * `observed` is everything the source's reader found; `complete` says the read
 * covered the whole source. Until it is complete, a saved record the reader has
 * not reached is held unchanged and unpublished. Once complete, a saved record
 * that is no longer there was active (lost contact, or stopped by a recorded
 * teardown), or ended (kept as it was: its files going changes nothing).
 *
 * Returns every record the source now holds, and which of them may be shown.
 */
export function reconcileSource(
  saved: readonly QuestRecord[],
  observed: readonly QuestRecord[],
  opts: { complete: boolean; now: number; teardowns?: readonly Teardown[]; live?: (paneId: string) => boolean },
): { records: QuestRecord[]; shown: QuestRecord[] } {
  const prev = new Map(saved.map((r) => [questKey(r), r]))
  const records: QuestRecord[] = []
  const shown: QuestRecord[] = []
  const seen = new Set<string>()
  for (const o of observed) {
    const k = questKey(o)
    seen.add(k)
    const merged = observe(prev.get(k), { ...o, lastObservedAt: o.lastObservedAt ?? opts.now }, opts.live, opts.now)
    records.push(merged)
    shown.push(merged)
  }
  for (const r of saved) {
    const k = questKey(r)
    if (seen.has(k)) continue
    if (!opts.complete) {
      records.push(r)
      continue
    }
    const gone = settleUnobserved(r, opts.teardowns ?? [])
    if (!gone) continue
    const settled = settleFacts(r, gone, opts.now)
    records.push(settled)
    shown.push(settled)
  }
  return { records, shown }
}

/** A saved record its source no longer holds, after a complete read: files gone are no reason to forget it. Null: an owner's token with nothing behind it. */
export function settleUnobserved(r: QuestRecord, teardowns: readonly Teardown[]): QuestRecord | null {
  if (!isActive(r)) return isToken(r) && r.detachedAt === null ? null : r
  const seenAt = r.lastObservedAt
  // ONLY A TEARDOWN THAT FOUND THIS ATTEMPT AT WORK: a quit after its last sighting is not proof.
  const key = questKey(r)
  const by = seenAt === null ? null : teardowns.find((t) => t.appStartedAt <= seenAt && seenAt <= t.at && teardownCovers(t, key, r.attemptId)) ?? quitWithSession(r, teardowns)
  if (by) {
    return addEvidence(
      { ...r, state: 'stopped-on-quit', endedAt: by.at, cause: 'harNES quit' },
      { source: 'teardown', fileId: null, offset: null, eventId: `teardown:${by.at}`, eventAt: by.at },
    )
  }
  // NO ATTEMPT INVENTED: one not known stays null. A CLEAR of the
  // row is kept as a token beside it (QuestStore.clear, `cleared:`), never as its name.
  return { ...r, state: 'lost-contact', cause: r.cause ?? 'its record can no longer be read' }
}

/**
 * AN ENDING NOBODY HAS COLLECTED: ended, its launcher not proved
 * to have the outcome (core/questView), not opened, and within QUEST_FRESH_MS
 * of `at`. Its pane closing must not drop it: it needs the owner in DETACHED.
 */
/** Whether the owner has yet to look at a quest that ended (main/askBook awaits). Unknown to core: whoever has the asks passes it. */
export type AwaitsLook = (r: QuestRecord) => boolean

export function owedEnding(r: QuestRecord, at: number, awaits: AwaitsLook = () => false): boolean {
  if (isActive(r) || isSeen(r) || isCleared(r) || recordReceipt(r).state === 'delivered') return false
  // NOTHING IS FILED UNSEEN: however old its end.
  if (awaits(r)) return true
  const end = r.endedAt ?? numOf(r.extra?.['endSeenAt']) ?? evidenceOfEnd(r) ?? r.lastObservedAt
  return end !== null && at - end < QUEST_FRESH_MS
}

/**
 * The pane is gone: its outstanding work is DETACHED with whose it was; its
 * finished work goes, except an ending nobody has collected (owedEnding).
 */
export function detachPane(records: readonly QuestRecord[], paneId: string, label: string | null, at: number, awaits?: AwaitsLook): QuestRecord[] {
  const out: QuestRecord[] = []
  for (const r of records) {
    if (r.paneId !== paneId || r.detachedAt !== null) {
      out.push(r)
      continue
    }
    if (isCleared(r) || (isResolved(r) && !owedEnding(r, at, awaits))) continue
    out.push({ ...r, detachedAt: at, ownerLabel: label ?? r.ownerLabel })
  }
  return out
}

/**
 * THE OWNER CLOSED ITS PANE while it was at work: marked, so an end nothing
 * else accounts for is that close (core/questFacts PANE_CLOSED_CAUSE). `since`:
 * when this harNES started. One no reader has seen at work since then is only a
 * saved word: a crash may have stopped it, and the close must not hide that.
 */
export function closedByOwner(r: QuestRecord, at: number, since: number): QuestRecord {
  return isActive(r) && r.state !== 'idle' && r.extra?.['held'] !== true && (r.lastObservedAt ?? -Infinity) >= since ? { ...r, extra: { ...(r.extra ?? {}), closedAt: at } } : r
}

/**
 * A HELPER WHOSE PANE IS GONE IS OVER. It is no process of its own:
 * it runs inside the pane's agent, and closing the pane ended that. Kept "at
 * work" it could never end, in the log or in the quest database. How far it got
 * is its last write; its end is not on record, so it needs the owner for a day
 * from the close, unless the owner closed the pane (closedByOwner). A teammate
 * that was resting had finished, and its lead knew.
 * (A command or a Codex job is a process, and may outlive its pane: not these.)
 */
export function cutOffWithPane(r: QuestRecord, at: number): QuestRecord {
  if (r.kind !== 'helper' || r.detachedAt === null || !isActive(r)) return r
  const { held, ...x } = r.extra ?? {}
  const last = numOf(x['lastWrite']) ?? r.lastObservedAt ?? r.startedAt
  return settleFacts(r, {
    // Never confirmed at work before the close (`held`): it may have finished earlier, unread, so how it ended is not known.
    ...r, ...(held === true ? { state: 'outcome-unknown' as const, cause: null } : { state: 'stopped' as const, cause: SESSION_ENDED_CAUSE }), endedAt: null,
    extra: { ...x, ...(last !== null ? { endedAfter: last } : {}), ...(r.state === 'idle' ? { receipt: 'delivered', receiptAt: last } : { receipt: 'none', receiptAt: null }) },
  }, at)
}

/** Every unresolved record, and the newest RESOLVED_MAX resolved ones. */
export function retainRecords(records: readonly QuestRecord[], max = RESOLVED_MAX, now = Date.now(), awaits: AwaitsLook = () => false): QuestRecord[] {
  const keep: QuestRecord[] = []
  const resolved: QuestRecord[] = []
  // A DETACHED ENDING (owedEnding) is kept like every detached
  // record: the view files it a day past its end, and nothing here deletes it.
  void now
  for (const r of records) (isResolved(r) && !(awaits(r) && owedEnding(r, now, awaits)) ? resolved : keep).push(r)
  if (resolved.length <= max) return [...keep, ...resolved]
  // No end time on record: placed by the notice that proved it ended (`agesFrom`), never its read time.
  const agesFrom = (r: QuestRecord) => (typeof r.extra?.['agesFrom'] === 'number' ? (r.extra['agesFrom'] as number) : null)
  const after = (r: QuestRecord) => (typeof r.extra?.['endedAfter'] === 'number' ? (r.extra['endedAfter'] as number) : null)
  const when = (r: QuestRecord) => r.endedAt ?? agesFrom(r) ?? after(r) ?? r.lastObservedAt ?? r.startedAt ?? 0
  return [...keep, ...resolved.sort((a, b) => when(b) - when(a)).slice(0, max)]
}

// --- onto the screen ----------------------------------------------------------

/** What a LOST CONTACT or OUTCOME UNKNOWN row says under its word. */
export function uncertainText(u: NonNullable<Mercenary['uncertain']>, now = Date.now()): string {
  if (u.state === 'lost-contact') return u.since !== null ? `no word from it since ${sinceTime(u.since, now)}` : 'no word from it since harNES last looked'
  return 'how it ended is not on record'
}

/** What a row held as not confirmed says under its word: when it was last seen at work. */
export function unconfirmedText(at: number | null, now = Date.now()): string {
  return at !== null ? `last seen at work ${atTime(at, now)}, not confirmed since` : 'not confirmed at work'
}

/** What a saved row says while its pane's history is still being read: when the records last checked it. */
export function checkedText(at: number | null, now = Date.now()): string {
  return at !== null ? `last checked ${atTime(at, now)}, not read yet` : 'saved, not read yet'
}

/** What a DETACHED or OWNER UNKNOWN row says under its word. */
export function ownerText(o: NonNullable<Mercenary['owner']>): string {
  if (o.state === 'detached') return o.label ? `was in ${o.label}, now closed` : 'its pane is closed'
  return o.label ? `could be ${o.label}, not proved` : 'no pane is proved to own it'
}

const HELPER_STATE: Record<QuestState, Mercenary['state']> = {
  starting: 'joined',
  working: 'working',
  idle: 'working',
  'needs-input': 'working',
  done: 'paid',
  failed: 'left',
  killed: 'left',
  stopped: 'left',
  'stopped-on-quit': 'left',
  'time-limit': 'paid',
  'turn-limit': 'paid',
  'ended-unknown': 'paid',
  'lost-contact': 'left',
  'outcome-unknown': 'left',
}


/**
 * A STOP THE JOB'S OWN RECORD PROVES, at the time it gives: a Codex
 * turn whose rollout records the abort, a Claude job whose state file says
 * `stopped`. Saved as this prefix and the record's own reason. Drawn as a
 * proved stop, "stopped at HH:MM", never as a session that ended.
 */
export const RECORDED_STOP_PREFIX = 'its record says stopped: '
export const recordedStopCause = (reason: string | null | undefined): string => `${RECORDED_STOP_PREFIX}${reason || 'stopped'}`
export const isRecordedStop = (cause: string | null | undefined): boolean => typeof cause === 'string' && cause.startsWith(RECORDED_STOP_PREFIX)

/** Record states a helper row carries as its `outcome` (core/subagents mercWord). */
const RECORD_OUTCOMES: ReadonlySet<QuestState> = new Set<QuestState>(['idle', 'failed', 'killed', 'stopped', 'turn-limit', 'ended-unknown'])

/**
 * A record as a quest-log row, for work no reader is producing a row for any
 * more (an older binding of its pane, a closed pane, a lost source). It carries
 * only what the record knows: no model, no tokens.
 */
export function recordMerc(r: QuestRecord, held = false): Mercenary {
  const placement = questPlacement(r)
  // HELD (`held`): a record still at work that no reader follows
  // any more and whose end nothing proves (its session's host not proved
  // gone) keeps its word, drawn as not confirmed since it was last observed.
  // OR KEPT HELD (extra.held): a helper its pane showed held or
  // provisional when the pane left the board stays so in DETACHED.
  const hold = (held || r.extra?.['held'] === true) && isActive(r)
  // WHAT THE RECORD PROVES, WHOEVER OWNS IT: a DETACHED or OWNER
  // UNKNOWN record that ended keeps its end (DONE stays DONE); only one still
  // at work, which no reader is following any more, is drawn as gone. It was
  // drawn gone whatever it proved, so a guessed session's DONE helper read
  // ENDED once its watcher was let go, closed or restarted.
  const unread = !hold && (placement === 'detached' || placement === 'owner-unknown') && isActive(r)
  const state: Mercenary['state'] = unread ? 'left' : HELPER_STATE[r.state]
  const ended = state === 'paid' || state === 'left'
  // ONE WORDING FOR ONE FACT: a helper whose session ended is
  // drawn as a live watcher draws it ("its session ended after HH:MM", the
  // last write), in the same section and moving on as it does, never as
  // "stopped at HH:MM". The record's cause says which kind of end it holds.
  const sessionEnded = r.state === 'stopped' && r.cause === SESSION_ENDED_CAUSE && !unread
  // NO END TIME ON RECORD (endedAfter): ended after its last write, at a time no record gives.
  const after = typeof r.extra?.['endedAfter'] === 'number' ? (r.extra['endedAfter'] as number) : null
  const noEnd = !isActive(r) && r.endedAt === null && after !== null
  const endAt = r.endedAt ?? after ?? r.lastObservedAt ?? null
  return {
    agentId: typeof r.extra?.['agentId'] === 'string' ? (r.extra['agentId'] as string) : r.nativeId,
    label: r.title ?? r.nativeId,
    agentType: (r.extra?.['agentType'] as string | undefined) ?? null,
    model: (r.extra?.['model'] as string | undefined) ?? null,
    state,
    currentTool: null,
    tokens: 0,
    // A saved record keeps no count: a helper drawn from it has its figure hidden, not none.
    ...(r.kind === 'helper' ? { tokensHidden: true } : {}),
    // `statusOnly`: its reader knows how it stands and keeps no text of it (a Codex pane's subagent).
    hasReport: r.kind === 'helper' && r.sessionId !== null && r.extra?.['statusOnly'] !== true,
    ...(r.extra?.['statusOnly'] === true ? { statusOnly: true } : {}),
    read: isSeen(r),
    // ITS END AS SAVED, never the time it was last looked at. A row
    // whose end is not known (LOST CONTACT, OUTCOME UNKNOWN) keeps its last sighting.
    finishedAt: ended && !noEnd ? (r.endedAt ?? (isUnknown(r) || unread ? r.lastObservedAt ?? null : null)) : null,
    startedAt: r.startedAt,
    parentKey: r.parentKey,
    // A FILE STAMP IS NOT A NAME: a record saved before with one as
    // its attempt draws none, so no CLEAR or RESULT is offered on it.
    attempt: r.attemptId?.startsWith('stamp:') ? null : r.attemptId,
    ...(r.kind === 'helper' && r.sessionId ? { session: r.sessionId } : {}),
    ...(r.kind === 'helper' ? { profile: r.profile } : {}),
    ...(r.state === 'stopped-on-quit' && !unread
      ? { stopped: { at: endAt ?? 0, by: 'harNES' as const } }
      : {}),
    ...(sessionEnded ? { stopped: { at: endAt ?? 0, by: 'session' as const } } : {}),
    // How it ended, as its record said: never shown as DONE or GONE.
    // AN EXACT TIME ONLY WHEN A RECORD PROVES IT: a notice, a team's
    // word, its own max_tokens turn. A record with no cause (saved before
    // causes were kept) says how it ended and no time.
    ...(RECORD_OUTCOMES.has(r.state) && !unread && !sessionEnded
      ? { outcome: noEnd
          ? { state: r.state as NonNullable<Mercenary['outcome']>['state'], at: null, after }
          : { state: r.state as NonNullable<Mercenary['outcome']>['state'], at: r.state === 'idle' ? r.lastObservedAt : r.cause !== null ? r.endedAt : null, ...(r.cause === PANE_CLOSED_CAUSE ? { closed: true as const } : {}) } }
      : {}),
    ...(isUnknown(r) && !unread
      ? { uncertain: { state: r.state as 'lost-contact' | 'outcome-unknown', since: r.lastObservedAt } }
      : {}),
    ...(placement === 'detached' ? { owner: { state: 'detached' as const, label: r.ownerLabel, at: r.detachedAt, aliveAt: numOf(r.extra?.['aliveAt']) } } : {}),
    ...(placement === 'owner-unknown' ? { owner: { state: 'unknown' as const, label: r.ownerLabel } } : {}),
    ...(hold ? { checkedAt: r.lastObservedAt, unconfirmed: true } : {}),
    // THE RECEIPT ITS READER SAVED (extra.receipt and receiptAt): whether its launcher got the outcome.
    ...(!isActive(r) ? { receipt: recordReceipt(r) } : {}),
    // No end on record: when harNES first saw it ended (settleFacts). Still going, in nobody's pane: it says so.
    ...(!isActive(r) && r.endedAt === null && numOf(r.extra?.['endSeenAt']) !== null ? { endSeenAt: r.extra!['endSeenAt'] as number } : {}),
    ...(unread ? { running: true } : {}),
  }
}

/**
 * A RECORD'S RECEIPT: what its reader saved in `extra.receipt`
 * (`delivered`, `unconfirmed`, `none`) and `extra.receiptAt`. A record saved
 * before receipts were kept says nothing, and reads as unconfirmed.
 */
export function recordReceipt(r: Pick<QuestRecord, 'extra'> & Partial<Pick<QuestRecord, 'state' | 'endedAt'>>): NonNullable<Mercenary['receipt']> {
  // The owner's own quit stopped it, on record, whatever an earlier build saved: settled then.
  if (r.state === 'stopped-on-quit') return { state: 'delivered', at: r.endedAt ?? null }
  const s = r.extra?.['receipt']
  const at = r.extra?.['receiptAt']
  const state = s === 'delivered' || s === 'none' ? s : 'unconfirmed'
  return { state, at: typeof at === 'number' && Number.isFinite(at) ? at : null }
}

/**
 * ONE ROW THE QUEST LOG SHOWED, as CLEAR or "seen" names it: the pane (or
 * board window) it was under, its list (`own`, or a camp's key), its id there,
 * and the attempt it was drawn on. A row that has moved to a newer attempt is
 * not the row that was clicked, and is left alone.
 */
/** The camp key of a pane's own helpers in a QuestPick. */
export const OWN_CAMP = '\u0000own'

export interface QuestPick {
  pane: string
  camp: string
  id: string
  attempt: string | null
  /**
   * A helper row's parent session and account: with the id, the record's whole
   * key (questKey). Helper ids recur across sessions, so a pick that names
   * them hits only that record. Absent: not known (any session matches).
   */
  session?: string | null
  profile?: string | null
  /** A helper row with no attempt: its record's file stamp when drawn, a CLEAR token only (Mercenary.clearStamp). */
  stamp?: string
}

/** Does this pick name this helper record (or a watcher's session and account)? */
export function pickNames(p: Pick<QuestPick, 'session' | 'profile'>, sessionId: string | null, profile: string | null): boolean {
  if (typeof p.session === 'string' && p.session !== sessionId) return false
  if (p.profile !== undefined && (p.profile ?? null) !== (profile ?? null)) return false
  return true
}

/** Picks as they arrive over IPC: anything not shaped like one is dropped. */
export function cleanPicks(raw: unknown): QuestPick[] {
  if (!Array.isArray(raw)) return []
  const out: QuestPick[] = []
  for (const x of raw) {
    if (!x || typeof x !== 'object') continue
    const o = x as Record<string, unknown>
    if (typeof o['pane'] !== 'string' || typeof o['camp'] !== 'string' || typeof o['id'] !== 'string') continue
    const attempt = typeof o['attempt'] === 'string' ? o['attempt'] : null
    out.push({
      pane: o['pane'], camp: o['camp'], id: o['id'], attempt,
      ...(typeof o['session'] === 'string' ? { session: o['session'] } : {}),
      ...(typeof o['profile'] === 'string' || o['profile'] === null ? { profile: o['profile'] as string | null } : {}),
      ...(typeof o['stamp'] === 'string' && attempt === null ? { stamp: o['stamp'] } : {}),
    })
  }
  return out
}

/** "P3 HARNES": the label a record keeps for its pane. */
export function paneLabel(slot: number, title: string, label?: string | null): string {
  return `P${slot} ${(label?.trim() || title).toUpperCase()}`
}

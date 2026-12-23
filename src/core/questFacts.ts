/**
 * ONCE A FACT IS ON THE RECORD FOR AN ATTEMPT, ONLY BETTER EVIDENCE CHANGES IT.
 * The one place that says what better evidence is, for helpers,
 * commands and background jobs alike. A reader says what it can read now;
 * settleFacts puts that beside what the record already holds. A file, a pane or
 * a process that went away is an absence, and an absence never wins.
 *
 *  FACT              BETTER EVIDENCE
 *  that it exists    none needed: a record leaves only by the owner's CLEAR,
 *                    with its closed pane when nothing is owed, or by age.
 *  at work or ended  an end beats "at work". "At work" beats an end only with a
 *                    proof of work (`extra.aliveAt`: a live writer, a line of its
 *                    own) dated after the end and every proof on record, never
 *                    by default: "not known" is not "at work".
 *  how it ended      the stronger account (endStrength): its own record or its
 *                    launcher's notice, then a harNES quit that names it, then
 *                    its process found gone, then LOST CONTACT, then OUTCOME
 *                    UNKNOWN. As strong: a different end said by a record, but
 *                    not the same end with less said of who ended it.
 *  when it ended     the first time given for that end. A new file time is not
 *                    a new end; a proof of work after it is.
 *  who ended it      goes with how it ended (`cause`, `exitCode`).
 *  its agent told    goes with the end it was judged against. For that end a
 *                    delivery stands for good, at the earliest one read. A
 *                    different end, or a later one, asks again.
 *  whose it is       a proof beats a guess and beats "not known". Another
 *                    pane's proof, or evidence that names another pane, beats
 *                    a proof.
 *  what it is        a title, type or model read beats none read, a
 *                    placeholder or its own id.
 *  when it began     the earliest start read for the attempt.
 *
 * A NEW ATTEMPT STARTS WITH NO FACTS: nothing here is carried across attempts.
 * An attempt that cannot be named now (null) is not a new one.
 */

import type { OwnerProof, QuestRecord, QuestState } from './quests'

type Extra = NonNullable<QuestRecord['extra']>

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const later = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b))
const earlier = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b))

const AT_WORK: ReadonlySet<QuestState> = new Set<QuestState>(['starting', 'working', 'idle', 'needs-input'])

/** The cause a helper record carries when its session ended under it: an end known only to be after its last write. */
export const SESSION_ENDED_CAUSE = 'its session ended'

/**
 * STOPPED BY THE OWNER CLOSING ITS PANE: it was at work then
 * (`extra.closedAt`), and nothing has said since that it went on or how it
 * ended. EJECT warned of it, so it does not ask for them.
 */
export const PANE_CLOSED_CAUSE = 'its pane was closed'
/** A stopped process may write as it goes. */
export const CLOSE_GRACE_MS = 15_000

/** How sure an account of an end is. 0: at work. */
export function endStrength(e: Pick<QuestRecord, 'state' | 'cause'>): number {
  if (AT_WORK.has(e.state)) return 0
  if (e.state === 'outcome-unknown') return 1
  if (e.state === 'lost-contact') return 2
  // Found gone, or at rest with no word of success: it ended, and nothing says how.
  if (e.state === 'ended-unknown' || (e.state === 'stopped' && e.cause === SESSION_ENDED_CAUSE)) return 3
  if (e.state === 'stopped-on-quit') return 4
  return 5
}

/** The exits a SIGTERM leaves, as Claude Code reports them (143: the program inside; 144: the shell around it): the only ones a kill explains. */
export const TERMINATED: ReadonlySet<number | null> = new Set([143, 144])

/** What one account says of an attempt's end. `aliveAt`: its latest positive proof of work. */
export interface EndAccount extends Pick<QuestRecord, 'state' | 'cause' | 'endedAt' | 'exitCode'> {
  aliveAt: number | null
  /** The latest time on record by which it had ended (its end, what it ended after, when it was first seen ended). */
  overAt?: number | null
}

/** Does the account on record stand against what was read now (same attempt)? */
export function endStands(prev: EndAccount, next: EndAccount): boolean {
  const was = endStrength(prev)
  const is = endStrength(next)
  if (was === 0) return false
  const worked = next.aliveAt !== null && next.aliveAt > (later(later(prev.aliveAt, prev.endedAt), prev.overAt ?? null) ?? -Infinity)
  if (is === 0) return !worked
  if (is < was) return !worked
  // WHO ENDED IT, ONCE KNOWN, is not undone by the same end told by its exit alone: the quit's list has aged out,
  // or the kill call is no longer read.
  const same = next.endedAt !== null && next.endedAt === prev.endedAt
  if (same && ((prev.state === 'stopped-on-quit' && next.state !== 'done') || (prev.state === 'killed' && next.state === 'failed' && (next.exitCode === null || TERMINATED.has(next.exitCode))))) return true
  if (is > was) return false
  // The same end again: its first time stands, unless it worked on after that, or had no time at all.
  return prev.state === next.state && !worked && !(prev.endedAt === null && next.endedAt !== null)
}

/** A row the owner's click or an old file left, with no reading behind it: it holds no facts. */
export const isToken = (r: Pick<QuestRecord, 'ownerProof' | 'state'>): boolean => r.ownerProof === 'legacy' && r.state === 'ended-unknown'

/** The same run of it: an attempt that cannot be named is not another one. */
export const sameAttempt = (a: Pick<QuestRecord, 'attemptId'>, b: Pick<QuestRecord, 'attemptId'>): boolean =>
  a.attemptId === b.attemptId || a.attemptId === null || b.attemptId === null

const PROVED: ReadonlySet<OwnerProof> = new Set<OwnerProof>(['launched', 'session-record', 'transcript', 'link', 'ancestry', 'output', 'launch-id'])
/** Is this pane proved to own it? */
export const ownerProved = (r: Pick<QuestRecord, 'ownerProof' | 'paneId'>): boolean => r.paneId !== null && PROVED.has(r.ownerProof)

/** Does the owner on record stand? A proof gives way to a proof, or to evidence naming a rival (`extra.candidates`). */
export function ownerStands(prev: QuestRecord, next: QuestRecord): boolean {
  const named = next.extra?.['candidates']
  const rival = typeof named === 'string' && named.split(',').some((id) => id !== '' && id !== prev.paneId)
  return ownerProved(prev) && !ownerProved(next) && !rival
}

/** What an account of an end is made of, beside the record's own fields. */
const END_EXTRA = ['endedAfter', 'agesFrom'] as const
/** Read once, kept: a later reading that does not say is not a reading that says otherwise. */
const LEARNED = ['agentType', 'teammate', 'model', 'effort', 'provider', 'runStartedAt', 'task', 'sawWork', 'closedAt', 'overAt'] as const
/** How its pane was proved: goes with the owner. */
const OWNER_EXTRA = ['route', 'launch'] as const
/** What a reader calls a quest whose name it has not read. */
const PLACEHOLDERS: ReadonlySet<string> = new Set(['Background command', 'Workflow', 'Monitor', 'Codex job', 'Claude job', 'reading'])
const nameless = (r: QuestRecord): boolean => r.title === null || r.title === r.nativeId || r.title === r.extra?.['agentId'] || PLACEHOLDERS.has(r.title)

const accountOf = (r: QuestRecord): EndAccount => ({
  state: r.state, cause: r.cause, endedAt: r.endedAt, exitCode: r.exitCode, aliveAt: num(r.extra?.['aliveAt']),
  overAt: later(num(r.extra?.['endedAfter']), num(r.extra?.['endSeenAt'])),
})

/** Did this delivery come after this end? One with no time covers only an end it was read with. */
const covers = (receiptAt: unknown, end: QuestRecord, x: Extra): boolean => {
  const at = num(receiptAt)
  const over = end.endedAt ?? num(x['endedAfter'])
  return at !== null && (over === null || at >= over - 1_000)
}

/**
 * The newest thing on record about an ending with no time of its own: its last
 * sign of work, its start. Never when somebody looked, nor when the next session
 * said so (`agesFrom`), unless nothing else is known.
 */
export function evidenceOfEnd(r: QuestRecord): number | null {
  const x = r.extra ?? {}
  return num(x['endedAfter']) ?? num(x['aliveAt']) ?? num(x['lastWrite']) ?? r.startedAt ?? num(x['agesFrom'])
}

function setExtra(x: Extra, key: string, from: Extra): void {
  if (from[key] === undefined) delete x[key]
  else x[key] = from[key]!
}

/** Is this end timed before the last sign of work on record? */
function olderEnd(prev: QuestRecord, read: QuestRecord): boolean {
  const worked = later(num(prev.extra?.['aliveAt']), num(prev.extra?.['lastWrite']))
  return read.endedAt !== null && worked !== null && read.endedAt < worked
}

/** What was just read, brought together with what the record already holds. */
export function settleFacts(before: QuestRecord | null | undefined, read: QuestRecord, now = Date.now()): QuestRecord {
  const known = before && !isToken(before) ? before : null
  const prev = known && sameAttempt(known, read) ? known : null
  let out = read
  const x: Extra = { ...(read.extra ?? {}) }
  /** The end on record is the one that stands. */
  let stands = false
  if (prev) {
    const was = prev.extra ?? {}
    stands = endStands(accountOf(prev), accountOf(read))
    // AN END FROM BEFORE ITS LATEST WORK, read while its run cannot be named (its own record away for a moment): a helper
    // stopped, then woken, whose parent's log still ends with the old stop. It is the earlier run's: what is on record stands.
    if (read.attemptId === null && prev.attemptId !== null && AT_WORK.has(prev.state) && !AT_WORK.has(read.state) && olderEnd(prev, read)) {
      return { ...prev, lastObservedAt: read.lastObservedAt ?? prev.lastObservedAt }
    }
    if (stands) {
      // The same end told with more of it (why, its exit code): that is taken up.
      const same = read.state === prev.state
      out = { ...out, state: prev.state, endedAt: prev.endedAt, exitCode: prev.exitCode ?? (same ? read.exitCode : null), cause: prev.cause ?? (same ? read.cause : null) }
      for (const k of END_EXTRA) setExtra(x, k, was)
    }
    out = { ...out, attemptId: read.attemptId ?? prev.attemptId, startedAt: earlier(prev.startedAt, read.startedAt), title: nameless(read) ? (prev.title ?? read.title) : read.title }
    if (ownerStands(prev, read)) {
      out = { ...out, paneId: prev.paneId, ownerProof: prev.ownerProof, ownerLabel: prev.ownerLabel, generation: prev.generation }
      if (was['candidates'] === undefined) delete x['candidates']
      else x['candidates'] = null
      for (const k of OWNER_EXTRA) setExtra(x, k, was)
    } else if (out.paneId === prev.paneId) for (const k of OWNER_EXTRA) if (x[k] == null && was[k] != null) x[k] = was[k]
    for (const k of LEARNED) if (x[k] == null && was[k] != null) x[k] = was[k]
    const alive = later(num(was['aliveAt']), num(x['aliveAt']))
    if (alive !== null) x['aliveAt'] = alive
  }
  const closed = num(x['closedAt'])
  // One whose record says it had come to its end before that was not stopped by it.
  const over = out.state === 'ended-unknown' && out.endedAt !== null && closed !== null && out.endedAt < closed
  // Its launcher was told before the close that it was over, and nothing saw it at work after that: its own end, not the close's.
  const told = num(x['overAt'])
  const ownEnd = closed !== null && told !== null && told < closed && (num(x['aliveAt']) ?? 0) <= told + 1_000
  if (closed !== null && !over && !ownEnd && endStrength(out) > 0 && endStrength(out) <= 3 && (num(x['aliveAt']) ?? 0) <= closed + CLOSE_GRACE_MS) {
    out = { ...out, state: 'stopped', cause: PANE_CLOSED_CAUSE, endedAt: closed, exitCode: null }
    for (const k of END_EXTRA) delete x[k]
    Object.assign(x, { receipt: 'delivered', receiptAt: closed })
  }
  if (AT_WORK.has(out.state)) {
    // Going on after all: nothing about an end holds.
    for (const k of ['endSeenAt', 'receipt', 'receiptAt', ...END_EXTRA]) delete x[k]
    // SEEN AT WORK, for good: it is what tells LOST CONTACT from OUTCOME UNKNOWN.
    if (num(x['aliveAt']) !== null) x['sawWork'] = true
  } else {
    const ended = prev && !AT_WORK.has(prev.state) ? (prev.extra ?? {}) : null
    // THE RECEIPT GOES WITH THE END IT WAS JUDGED AGAINST.
    const same = ended !== null && prev!.state === out.state
    const kept = ended?.['receipt'] === 'delivered' && (stands || (same && (ended['receiptAt'] == null ? out.endedAt === prev!.endedAt : covers(ended['receiptAt'], out, x))))
    const read1 = x['receipt'] === 'delivered' && (!stands || read.state === out.state || covers(x['receiptAt'], out, x))
    if (kept) {
      x['receiptAt'] = read1 ? earlier(num(ended!['receiptAt']), num(x['receiptAt'])) : (ended!['receiptAt'] ?? null)
      x['receipt'] = 'delivered'
    } else if (stands && !read1 && ended?.['receipt'] !== undefined) {
      x['receipt'] = ended['receipt']!
      x['receiptAt'] = ended['receiptAt'] ?? null
    }
    // SEEN TO END ONLY BY A RUN THAT KNEW IT AT WORK. One first met already ended is as old as its own
    // evidence says: opening a month-old session must not raise everything in it.
    if (out.endedAt === null) x['endSeenAt'] = num(ended?.['endSeenAt']) ?? (known && AT_WORK.has(known.state) ? now : evidenceOfEnd({ ...out, extra: x }) ?? now)
  }
  return { ...out, extra: Object.keys(x).length ? x : null }
}

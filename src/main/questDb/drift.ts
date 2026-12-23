/**
 * DO THE FILES AND THE DATABASE TELL THE SAME STORY? What has to hold on real
 * boards before a board may be brought back from the database instead. Pure.
 *
 *  - Every record in quests.json and the saved layout is in the database, on
 *    the same attempt, standing the same.
 *  - Every quest the database holds as on the board is in the files, wherever
 *    the files would still keep it. They let finished work go, so a finished
 *    one missing from them is what the database is for, not a fault.
 */

import { isActive, isCleared, isUnknown, questKey, type QuestRecord } from '@core/quests'
import { isOwnerMark } from '../quests'
import type { Standing } from './store'
import { evidenceOfEnd } from '@core/questFacts'
import { splitWords } from './words'

export interface Drift {
  key: string
  /** `missing`: not in the database. `attempt`: on another attempt. `differs`: `fields` say otherwise. `left-behind`: open in the database, gone from the files. */
  what: 'missing' | 'attempt' | 'differs' | 'left-behind'
  fields: string[]
}

export interface DriftCount {
  /** Records in the files, and how many the database explains. */
  files: number
  explained: number
  /** Quests the database holds as open, and how many the files hold too. */
  open: number
  matched: number
  /** Kept by the database alone: finished, and let go by the files. */
  onlyInDatabase: number
}

const FIELDS = ['state', 'startedAt', 'endedAt', 'exitCode', 'paneId', 'sessionId', 'ownerProof', 'ownerLabel', 'parentKey', 'detachedAt', 'seenAttempt', 'clearedAttempt'] as const

/** What the files say of one quest that the database does not, its words included unless they are not held there. */
function differs(file: QuestRecord, s: Standing): string[] {
  const saved = s.record
  // A look that lost the attempt's id names none; the database keeps the one it had.
  const out: string[] = FIELDS.filter((f) => file[f] !== saved[f])
  // NEVER TWO DATES FOR ONE END: where none is written down, both have to go by the same last sign of life.
  if (!isActive(file) && !isActive(saved) && evidenceOfEnd(file) !== evidenceOfEnd(saved)) out.push('end date')
  const here = splitWords(file).words
  const there = splitWords(saved).words
  for (const role of new Set([...here, ...there].map((w) => w.role))) {
    if (s.silent.includes(role) || s.attempt.wordsErasedAt !== null) continue
    if (here.find((w) => w.role === role)?.body !== there.find((w) => w.role === role)?.body) out.push(role)
  }
  // The database may know of a delivery the file's reader never wrote down; never the other way round.
  if (file.extra?.['receipt'] === 'delivered' && saved.extra?.['receipt'] !== 'delivered') out.push('receipt')
  return out
}

/** The files let an unknown outcome go a day after it was last heard of (shells and hired RECENT_MS). */
const UNKNOWN_KEPT_MS = 23 * 60 * 60_000

/** Would the files still hold it: owed something, in one way or another. */
function filesKeep(r: QuestRecord, now: number): boolean {
  if (isCleared(r)) return false
  if (r.state === 'outcome-unknown' && r.kind !== 'helper') return now - (r.endedAt ?? r.lastObservedAt ?? r.startedAt ?? 0) < UNKNOWN_KEPT_MS
  return isActive(r) || isUnknown(r) || r.detachedAt !== null
}

export function findDrift(files: readonly QuestRecord[], current: ReadonlyMap<string, Standing>, now: number): { drift: Drift[]; count: DriftCount } {
  const drift: Drift[] = []
  const inFiles = new Set<string>()
  for (const r of files) {
    const key = questKey(r)
    inFiles.add(key)
    const s = current.get(key)
    const a = s?.attempt
    if (!s || !a) drift.push({ key, what: 'missing', fields: [] })
    else if (isOwnerMark(r)) {
      // ALL THAT IS LEFT OF IT IN THE FILE is what the owner did: that is what has to be here too.
      const fields = (['seenAttempt', 'clearedAttempt'] as const).filter((f) => r[f] !== null && a.record[f] === null)
      if (fields.length) drift.push({ key, what: 'differs', fields })
    } else if (r.attemptId !== null && a.attemptId !== r.attemptId) drift.push({ key, what: 'attempt', fields: [] })
    else {
      const fields = differs(r, s)
      if (a.releasedAt !== null) fields.push('released')
      if (fields.length) drift.push({ key, what: 'differs', fields })
    }
  }
  const unexplained = drift.length
  let open = 0
  let matched = 0
  let only = 0
  for (const [key, { attempt: a }] of current) {
    const here = inFiles.has(key)
    if (a.releasedAt === null && filesKeep(a.record, now)) {
      open += 1
      if (here) matched += 1
      else drift.push({ key, what: 'left-behind', fields: [a.record.state] })
    } else if (!here) only += 1
  }
  return { drift, count: { files: files.length, explained: files.length - unexplained, open, matched, onlyInDatabase: only } }
}

/** Only what both looks found, unchanged: the files and the database are written seconds apart. */
export function stillThere(first: readonly Drift[], second: readonly Drift[]): Drift[] {
  const print = (d: Drift) => JSON.stringify(d)
  const had = new Set(first.map(print))
  return second.filter((d) => had.has(print(d)))
}

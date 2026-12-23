/**
 * LEFT OPEN BY A RUN THAT DID NOT GET TO SAVE THEIR END: harNES crashed in the
 * second after a quest finished, so the database still says it is at work and
 * nothing on the board remembers it. Closed on what can be shown, and no more:
 *
 *  - a recorded quit names it and stopped its process: harNES stopped it, then;
 *  - its process is gone: it ended, how is not known (`outcome-unknown`);
 *  - no process of it is on record: nothing says it ended (`lost-contact`);
 *  - its process is still there: it is at work, and is looked at again.
 *
 * A reader that finds the real end later says so, and that stands. Pure.
 */

import { addEvidence, questKey, quitWithSession, teardownCovers, teardownSignalled, type QuestRecord, type Teardown } from '@core/quests'

export interface Proc {
  pid: number
  /** When it started, epoch ms: a pid alone may since be somebody else's. */
  birth: number
}

/** Every process a record names: its own, and those that held its output (shells). */
export function processesOf(r: QuestRecord): Proc[] {
  const out: Proc[] = r.process ? [r.process] : []
  const held = r.extra?.['procs']
  for (const part of typeof held === 'string' ? held.split(',') : []) {
    const [pid, birth] = part.split(':').map(Number)
    if (Number.isInteger(pid) && Number.isFinite(birth) && !out.some((p) => p.pid === pid)) out.push({ pid: pid!, birth: birth! })
  }
  return out
}

/** The record as it can honestly be left, or null while a process of it is there. `births`: every pid asked about that is running, with its start. */
export function closeStray(r: QuestRecord, births: ReadonlyMap<number, number | null>, teardowns: readonly Teardown[] = []): QuestRecord | null {
  const procs = processesOf(r)
  // A start that could not be read does not prove the pid is another process's.
  const there = (p: Proc) => births.has(p.pid) && (births.get(p.pid) === null || Math.abs(births.get(p.pid)! - p.birth) < 1_500)
  if (procs.some(there)) return null
  // THE QUIT ON RECORD, for this very attempt (core/quests teardownCovers): a helper by its pane's process, anything else by its own.
  const quit = teardowns.find((t) => teardownCovers(t, questKey(r), r.attemptId) && (r.kind === 'helper' || procs.some((p) => teardownSignalled(t, p)))) ?? quitWithSession(r, teardowns)
  if (quit) {
    return addEvidence({ ...r, state: 'stopped-on-quit', endedAt: quit.at, cause: 'harNES quit' }, { source: 'teardown', fileId: null, offset: null, eventId: `teardown:${quit.at}`, eventAt: quit.at })
  }
  // By the last look that found it alive; when somebody merely looked says nothing of its end.
  const alive = r.extra?.['aliveAt']
  const last = typeof alive === 'number' ? alive : r.lastObservedAt
  const extra = { ...(r.extra ?? {}), ...(last !== null ? { endedAfter: last } : {}) }
  if (!procs.length) return { ...r, state: 'lost-contact', cause: 'harNES stopped before its end was saved, and nothing says how it stands', extra }
  return addEvidence(
    { ...r, state: 'outcome-unknown', endedAt: null, cause: 'harNES stopped before its end was saved; its process is gone', extra },
    { source: 'process', fileId: null, offset: null, eventId: `gone:${procs.map((p) => `${p.pid}:${p.birth}`).join(',')}`, eventAt: null },
  )
}

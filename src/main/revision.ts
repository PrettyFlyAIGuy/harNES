/**
 * THE QUEST REVISION: one reconciled picture of every pane's work, published
 * with the snapshot, that everything which counts or decides reads.
 *
 * The rows the window draws (each pane's own helpers and every feature's
 * camp), the heading counts, the HUD's MERCS, the card badges, the pane's
 * status, the keep-alive, the quit warning and what CLEAR may take used to be
 * computed at different moments from state that moved in between: a status
 * tick counted the lists at one instant, the snapshot sent the rows at
 * another, and the two could describe different sets. Now a revision is taken
 * once, synchronously, from the panes' readings and the features' lists and
 * snapshots together, and numbered. The snapshot carries that number and is
 * built from it; main's status tick, the keep-alive (MainHost.work) and the
 * quit warning read the same revision until the next one is published.
 *
 * Pure apart from the deps: no Electron, so it is tested directly.
 */

import { isHistory, isRunning, mercWork, NO_WORK, type MercList, type MercWork } from '@core/subagents'
import type { FeatureData } from '@core/slices'
import type { Mercenary } from '@shared/types'

export interface PaneRevision {
  /** The pane's own helpers first, then each feature's list: what mercWork counts. */
  lists: MercList[]
  work: MercWork
  /** Its first full read of history is still going (READING HISTORY). */
  reading: boolean
}

export interface QuestRevision {
  n: number
  at: number
  panes: ReadonlyMap<string, PaneRevision>
  /** The features' snapshots, taken in the same instant as the lists. */
  features: FeatureData
}

export interface RevisionDeps {
  /** The board's panes, with their own helpers off their latest reading. Demo panes are left out. */
  panes(): Iterable<{ id: string; mercs: readonly Mercenary[] }>
  /** Every feature's work lists for a pane. */
  lists(paneId: string): MercList[]
  /** Any reader's first full read of this pane's history is still going. */
  reading(paneId: string): boolean
  /** Every feature's snapshot. */
  features(): FeatureData
  /** The saved board has finished coming back: before then nothing is news. */
  settled(): boolean
  now(): number
}

export interface Revisions {
  /** Take a new revision from the state as it is now, and make it the current one. */
  publish(): QuestRevision
  /** The revision last published (one is taken if none has been yet). */
  current(): QuestRevision
  /** A pane's work in the current revision. */
  work(paneId: string): MercWork
  /**
   * NEWLY OBSERVED LIVE SUCCESSES for a pane since this was last asked: rows
   * seen at work in an earlier revision, and DONE in a later one, both taken
   * after the restore settled and with the pane's history read in full.
   * Nothing a restore or a history read finds is news. Asking takes them.
   */
  takeSuccesses(paneId: string): number
}

/** A row's identity within a pane: its list and its id. */
const rowKey = (kind: string, m: Pick<Mercenary, 'agentId'>): string => `${kind}/${m.agentId}`

/** It finished, and its record says it succeeded: DONE, not history, not a turn limit or an unknown end. */
export function isLiveSuccess(m: Mercenary): boolean {
  return m.state === 'paid' && !isHistory(m) && !m.outcome && !m.uncertain && !m.owner
}

export function createRevisions(deps: RevisionDeps): Revisions {
  let n = 0
  let last: QuestRevision | null = null
  /** Per pane: the rows at work in the last revision that counted as live (settled, read in full). */
  const running = new Map<string, Set<string>>()
  /** Per pane: successes observed and not yet taken. */
  const successes = new Map<string, number>()

  const publish = (): QuestRevision => {
    // The features' snapshots and their lists, in one synchronous pass: the
    // same in-memory state, so the rows sent and the counts made agree.
    const features = deps.features()
    const panes = new Map<string, PaneRevision>()
    const settled = deps.settled()
    const seen = new Set<string>()
    for (const p of deps.panes()) {
      seen.add(p.id)
      const lists: MercList[] = [{ kind: 'own', mercs: [...p.mercs] }, ...deps.lists(p.id)]
      const reading = deps.reading(p.id)
      panes.set(p.id, { lists, work: mercWork(lists), reading })
      // A BASELINE until the restore settles and the history is read: what is
      // running then is remembered, and what ended then is not news.
      const live = settled && !reading
      const before = running.get(p.id)
      const now = new Set<string>()
      let won = 0
      for (const l of lists) {
        if (l.counts === false) continue
        for (const m of l.mercs) {
          const k = rowKey(l.kind, m)
          if (isRunning(m)) now.add(k)
          else if (live && before?.has(k) && isLiveSuccess(m)) won += 1
        }
      }
      running.set(p.id, live ? now : new Set())
      if (won > 0) successes.set(p.id, (successes.get(p.id) ?? 0) + won)
    }
    for (const id of [...running.keys()]) if (!seen.has(id)) running.delete(id)
    for (const id of [...successes.keys()]) if (!seen.has(id)) successes.delete(id)
    last = { n: ++n, at: deps.now(), panes, features }
    return last
  }

  const current = (): QuestRevision => last ?? publish()

  return {
    publish,
    current,
    work: (paneId) => current().panes.get(paneId)?.work ?? NO_WORK,
    takeSuccesses(paneId) {
      const k = successes.get(paneId) ?? 0
      successes.delete(paneId)
      return k
    },
  }
}

/**
 * WHAT A PANE LEAVING THE BOARD DOES TO ITS WORK, by any way it
 * leaves (main/lifecycle removePane): its helpers still at work go to
 * DETACHED with whose they were, its finished ones go with it, and every
 * feature keeping records (shells, hired jobs) hears the same and does the
 * same. One function, so an /exit and an Eject cannot differ.
 */
import { paneLabel } from '@core/quests'
import fs from 'node:fs'
import path from 'node:path'
import { fallbackTitle } from '@core/transcript'
import { sessionSlug } from './realFolder'
import type { EventBus } from './events'
import { log } from './log'
import { bindingIsGuess, bindingOf, type Pane } from './panes'
import { readToEnd } from './lastRead'
import { lastAdapterReadOf, ownerOf } from './reading'
import { SessionWatcher, projectsRootFor } from './watcher'
import { QuestStore } from './quests'
import type { QuestRecord } from '@core/quests'

/** A watcher as removal asks it (SessionWatcher shownUnconfirmed, transcriptPath, profile, ownerUnproven). */
interface Shows {
  shownUnconfirmed?(): { fresh: QuestRecord[]; held: string[] }
  readonly transcriptPath?: string
  readonly profile?: string | null
  readonly ownerUnproven?: boolean
}

/** One session a leaving pane showed or had bound, as the `pane-ejected` event names it (main/host). */
export interface EjectedSession { transcript: string; profile: string | null; owner: 'proved' | 'guessed' }

/**
 * EVERY SESSION THE PANE WAS SHOWING OR HAD BOUND: its own
 * watcher's and each retired one it still followed, by transcript path. A
 * feature that had not read the pane yet (a close during the first read)
 * reads these to the end itself. Its own session is guessed when its binding
 * is a guess; a retired one by the owner it had while it was the pane's.
 */
type Leaving = Pick<Pane, 'id'> & Partial<Pick<Pane, 'kind' | 'adoptedId' | 'binding' | 'cwd' | 'configDir' | 'unstartedFresh' | 'diedAt'>> & { watcher?: Shows | null; retired?: ReadonlyArray<Shows> }

export function ejectedSessions(pane: Leaving, exists: (file: string) => boolean = fs.existsSync): EjectedSession[] {
  const out: EjectedSession[] = []
  const add = (w: Shows | null | undefined, guessed: boolean) => {
    if (!w || typeof w.transcriptPath !== 'string' || out.some((s) => s.transcript === w.transcriptPath)) return
    out.push({ transcript: w.transcriptPath, profile: w.profile ?? null, owner: guessed ? 'guessed' : 'proved' })
  }
  // A board pane by its binding (main/panes bindingIsGuess); a bare watcher by the owner it was given.
  add(pane.watcher, pane.kind !== undefined ? bindingIsGuess({ binding: pane.binding, id: pane.id, kind: pane.kind, adoptedId: pane.adoptedId ?? null }) : pane.watcher?.ownerUnproven === true)
  for (const w of pane.retired ?? []) add(w, w.ownerUnproven === true)
  // NO WATCHER YET: a restored pane closed before its watcher was
  // made (its launch still awaited), or kept parked after its creation failed.
  // The conversation its saved board names, if its transcript is on disk:
  // proved when harNES resumes it by id, guessed when it was saved as a guess
  // (no conversation of its own yet) or its binding is one.
  if (!pane.watcher && pane.kind === 'agent' && typeof pane.cwd === 'string') {
    const b = bindingOf({ binding: pane.binding, id: pane.id, kind: pane.kind, adoptedId: pane.adoptedId ?? null })
    if (b.sessionId) {
      const root = projectsRootFor(pane.configDir ?? null)
      const transcript = path.join(root, sessionSlug(root, pane.cwd, b.sessionId, exists), `${b.sessionId}.jsonl`)
      const guessed = (pane.unstartedFresh === true && !pane.adoptedId) || b.proof === 'heuristic'
      if (exists(transcript) && !out.some((s) => s.transcript === transcript)) out.push({ transcript, profile: pane.configDir ?? null, owner: guessed ? 'guessed' : 'proved' })
    }
  }
  return out
}

/**
 * A helper started just before the pane went is in no read yet: each session it
 * followed is read to its end (main/lastRead). What that finds arrives detached.
 */
async function lastReads(pane: Leaving & Pick<Pane, 'slot' | 'cwd' | 'label'>, quests: unknown): Promise<void> {
  // Another agent's pane (Codex) has no watcher: its adapter's record is read the same way.
  if (!pane.watcher && pane.kind !== undefined && quests instanceof QuestStore) await lastAdapterReadOf(pane as Pane, quests)
  for (const w of [pane.watcher, ...(pane.retired ?? [])]) {
    if (!(w instanceof SessionWatcher)) continue
    const s = w.lastSession
    // Closed before its first look gave it an owner: the pane's own.
    const owner = s.owner.proof === null && pane.kind !== undefined ? ownerOf(pane as Pane) : s.owner
    // One not read whole stays on the list of sessions followed: the next start reads it (main/owedReads).
    if (await readToEnd({ ...s, owner }, w.quests)) w.quests.unfollowLater(s.sessionId, owner.profile, 3 * 60_000)
    else log.info('last-read-partial', { pane: pane.id, session: s.sessionId })
  }
}

/** `by`: the owner closed it (EJECT, which says what is still at work), or it went by itself (its process ended). */
export function paneRemoved(pane: Leaving & Pick<Pane, 'slot' | 'cwd' | 'label'>, deps: { quests: Pick<QuestStore, 'detachPane'>; events: Pick<EventBus, 'emit'>; closed?: (label: string) => { at: number; over(kind: string, id: string): void; done(): void } }, by: 'owner' | 'itself' = 'itself', stopped: readonly number[] | null = null): void {
  const label = paneLabel(pane.slot, fallbackTitle(pane.cwd), pane.label)
  // Before anything is detached: a row of it finds the close it belongs to (core/closedPanes).
  const close = by === 'owner' ? deps.closed?.(label) : undefined
  // WHAT ITS ROWS SHOWED, not only what was stored: its own
  // session's and its earlier ones'. Read from the last reads; a disposed
  // watcher still answers.
  const fresh: QuestRecord[] = []
  const held: string[] = []
  for (const w of [pane.watcher, ...(pane.retired ?? [])]) {
    const s = w?.shownUnconfirmed?.()
    if (!s) continue
    fresh.push(...s.fresh)
    held.push(...s.held)
  }
  // ITS AGENT HAD DIED (Pane.diedAt): its helpers went with that, whoever closes the pane it left. They ask.
  const n = deps.quests.detachPane(pane.id, label, { fresh, held }, pane.diedAt ? 'itself' : by, close?.at)
  if (n > 0) log.info('quests-detached', { pane: pane.id, n })
  deps.events.emit('pane-ejected', { paneId: pane.id, label, sessions: ejectedSessions(pane), cwd: pane.cwd, by, ...(stopped ? { stopped } : {}), ...(close ? { at: close.at, over: close.over } : {}), ...(pane.diedAt ? { died: pane.diedAt } : {}) })
  close?.done()
  void lastReads(pane, deps.quests).catch((err) => log.warn('last-read-failed', { pane: pane.id, err: String(err) }))
}

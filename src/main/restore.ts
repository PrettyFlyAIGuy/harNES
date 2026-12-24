/**
 * Bring back the party from the saved layout.
 *
 * Sequential, not parallel: `slot` is the rail order and each pane's spawn also
 * resolves its account profile, so racing them shuffles the rail.
 *
 * A PANE THAT WAS OPEN COMES BACK, always: one whose conversation
 * is gone, or never began, in its own seat with its name, star, group and work,
 * to start a new one. They were dropped, silently, and the next save made it
 * final: most of a board where nobody had typed yet.
 */

import type { CutOff } from '@core/cutOff'
import { DEFAULT_AGENT_ID, getAdapter } from '../agents'
import { pruneLayout, reconcileCaps, type PersistedLayout, type PersistedPane } from '@core/layout'
import { compactSlots, dropCompanionPins, reconcile } from '@core/stage'
import type { PaneGroup } from '@core/groups'
import { codexChatSay, lostChatSay, restoresOnStandby, untoldChatSay } from '@core/standby'
import type { LayoutSlice } from '@core/slices'
import type { PaneCaps } from '@shared/types'
import type { Board } from './board'
import type { CreateOptions } from './lifecycle'
import { log } from './log'
import type { Pane } from './panes'
import type { Prefs } from './prefs'

/** What the features say about a saved pane. */
export interface RestoredMember {
  /** For a board saved before panes carried their own capabilities. */
  caps?: PaneCaps | undefined
  /** Part of a group, which never parks. */
  grouped: boolean
  /**
   * The capabilities this feature grants only to members of its groups. A pane
   * that is not a member on the restored board must not keep them (a pair that
   * ended while its caps were saved); every other capability is kept.
   */
  derived?: ReadonlyArray<keyof PaneCaps>
}

export interface RestoreDeps {
  panes: Map<string, Pane>
  board: Board
  prefs: Prefs
  slices: readonly LayoutSlice[]
  /**
   * Can its conversation be resumed: true, false (definitely gone: it starts a
   * new one), or 'unknown' (it could not be checked: parked, tried when opened).
   */
  isResumable(pane: PersistedPane): boolean | 'unknown'
  /** Which of them were cut off in the middle of a turn (main/cutOff). */
  cutOff?(layout: PersistedLayout): Promise<ReadonlyMap<string, CutOff>>
  createSession(cwd: string, account: string | null, opts: CreateOptions): Promise<string>
  /** A pane whose creation threw before it reached the board: put back, parked (lifecycle keepUnstarted). */
  keepUnstarted?(cwd: string, account: string | null, opts: CreateOptions): void
  /** What the features know about this saved pane. */
  member(layout: PersistedLayout, paneId: string): RestoredMember
  /** Every pane exists and the stage is back: features take up their saved state. */
  restored(layout: PersistedLayout): void
  /** Panes that belong together, as the features report them once restored. */
  groups?(): PaneGroup[]
  push(): void
  parked(): number
}

export interface Restore {
  /**
   * Saving is HELD until the restore attempt has finished.
   *
   * Without this the first snapshot push of a launch - which happens while the party
   * is still empty - writes an empty board straight over the saved one. A restore
   * that is merely slow, or that fails for a transient reason, would then destroy
   * the record of what you had. The layout on disk is only ever replaced once the
   * app knows what it managed to bring back.
   */
  settled(): boolean
  /** No pane is brought back: the features take up a saved board's work without them, and it can be saved from here on. */
  skip(layout?: PersistedLayout | null): void
  run(layout: PersistedLayout): Promise<void>
}

export function createRestore(deps: RestoreDeps): Restore {
  const { panes, board, prefs } = deps
  let settled = false

  return {
    settled: () => settled,
    skip(layout) {
      // The panes stay behind (RESTORE PARTY off); what the features saved does not: their work is DETACHED.
      if (layout) deps.restored(pruneLayout(layout, () => false, deps.slices))
      settled = true
    },

    async run(layout) {
      // ONLY A DEFINITE "GONE" STARTS A NEW CONVERSATION: a check
      // that could not say (a permission or disk error) parks the pane, so
      // opening it tries the old one again.
      const unsure = new Set<string>()
      const gone = new Set<string>()
      for (const p of layout.panes) {
        const r = deps.isResumable(p)
        // Nobody ever wrote in it: there is no old one to try, whatever could not be read.
        if (r === 'unknown' && (p.firstModel || p.lastPromptAt)) unsure.add(p.id)
        else if (r !== true) gone.add(p.id)
      }
      // Every pane stays; what names one that is not on the board is still cleaned.
      const usable = pruneLayout(layout, () => true, deps.slices)
      log.info('restore-begin', { saved: layout.panes.length, resumable: usable.panes.length - gone.size, fresh: gone.size })
      if (usable.panes.length === 0) {
        // NO PANE CAME BACK, AND THE FEATURES' SAVED WORK STILL DOES: without this their first save
        // wrote empty lists over DETACHED commands and jobs that needed the owner.
        deps.restored(usable)
        settled = true
        deps.push()
        return
      }
      /**
       * SEATS CLOSED UP, once, here.
       *
       * A saved board carries whatever its seats drifted to: gaps where panes were
       * closed, and - from the two assignment rules this used to have - the odd
       * duplicate, two cards claiming one number. Restore is the one moment the
       * whole order is known at once and nothing is mid-move, so it is where the
       * numbering is made honest again. Relative order is untouched; only the
       * numbers change, and only ever to 1..n.
       */
      const seated = compactSlots(usable.panes)
      // Read before any of them is started: a resumed agent may write in its chat.
      const cut = (await deps.cutOff?.(usable).catch(() => null)) ?? new Map<string, CutOff>()
      for (const p of seated) {
        const member = deps.member(usable, p.id)
        const { caps, grouped } = member
        // ITS OWN ID, and the conversation it resumes beside it: a
        // promoted terminal's saved session, verified, or none for a guess.
        // A board saved before round 7 has no resumeId: the id is both.
        const saved = p.resumeId === undefined ? p.id : p.resumeId
        // NEVER RESUMED ONCE IT IS GONE: Claude Code would open on an error.
        const was = { model: p.firstModel, prompted: p.lastPromptAt }
        const lost = gone.has(p.id) ? { id: saved ?? p.id, say: lostChatSay(was) } : null
        // A new chat, with nothing found gone: said too. No id: which one it had is not known.
        const fresh = getAdapter(p.agentId ?? DEFAULT_AGENT_ID).identity === 'discover' ? { id: p.id, say: codexChatSay(was) }
          : saved === null ? { id: '', say: untoldChatSay(was) } : null
        const note = lost ?? (fresh?.say ? fresh : null)
        const resumeId = lost ? null : saved
        const opts: CreateOptions = {
          resumeId, ...(resumeId !== p.id ? { paneId: p.id } : {}), ...(note ? { lostChat: note } : {}), slot: p.slot, railPinned: p.railPinned, archetype: p.archetype, randomClass: p.randomClass ?? null,
          firstModel: p.firstModel ?? null,
          label: p.label ?? null, lastPromptAt: p.lastPromptAt ?? null, lastActivityAt: p.lastActivityAt ?? null,
          ...(p.diedAt ? { diedAt: p.diedAt } : {}),
          ...(cut.has(p.id) && !note ? { cutOff: cut.get(p.id)! } : {}),
          agentId: p.agentId ?? DEFAULT_AGENT_ID, model: p.model ?? 'auto', effort: p.effort ?? null,
          // Launched the way it was: its own saved capabilities, or what the
          // features say for a board saved before those existed.
          // Reconciled against the restored membership: pair-derived caps go
          // with the pair, independently configured ones stay (core/layout reconcileCaps).
          caps: reconcileCaps(p.caps, member),
          ...(p.binding ? { binding: p.binding } : {}),
          // ON DEMAND parks it; the panes on the saved stage are started by the
          // push below, once the stage has been put back. See wakeVisible.
          // A guessed session, or one that could not be checked, always parks.
          standby: saved === null || unsure.has(p.id) || restoresOnStandby(prefs.get().settings.restoreMode, grouped),
        }
        try {
          await deps.createSession(p.cwd, p.account, opts)
        } catch (err) {
          log.error('restore-pane-failed', { pane: p.id, cwd: p.cwd, err })
          // NOT DROPPED: a pane that did not come back is kept on the board,
          // parked, so the next save still holds it and its features' state,
          // and nothing of it is DETACHED.
          if (!panes.has(p.id)) deps.keepUnstarted?.(p.cwd, p.account, opts)
        }
      }
      // Applied AFTER every pane exists: setting a stage against a half-built party
      // would reconcile the absent ones away.
      board.stage = reconcile(usable.stage, [...panes.keys()])
      deps.restored(usable)
      // HEALED, not restored as saved. A board saved while a summon PINNED its
      // partner kept that partner beside every pane you switched to. A duo now
      // decides its own place on stage (core/stage withCompanions), so a stored
      // pin of one of its members is dropped before the first push - and the
      // first save writes the stage without it.
      if (deps.groups) board.stage = dropCompanionPins(board.stage, deps.groups())
      settled = true
      log.info('restore-done', { panes: panes.size, active: board.stage.active, standby: deps.parked() })
      deps.push()
    },
  }
}

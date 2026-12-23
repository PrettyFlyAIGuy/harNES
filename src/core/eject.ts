/**
 * EJECT'S PRESSES - how many it takes to close a pane, and what the button says
 * between them.
 *
 * EJECT always takes two presses: the first ARMS it, the second closes. With
 * CONFIG ▸ CONFIRM BUSY EJECT on, a pane that is still working asks once more
 * after that, and says why - so a stray ⌘W⌘W cannot end a turn mid-thought.
 *
 * "Still working" is what the pane's card says (core/cardStatus paneStatus):
 * its agent is working, or work it started still runs - helpers, Codex jobs,
 * background shells. A shell serving a port does not count, for the same
 * reason it does not on the card: a server runs for days, and guarding every
 * pane that has one would make the guard a third press on every eject.
 *
 * Pure, so the presses can be tested without a renderer.
 */

import type { SessionStatus } from '@shared/types'
import { mercWork, type MercList, type MercWork } from './subagents'
import { workWords } from './cardStatus'

/** Where an eject stands for one pane. `guard` is the extra ask, with its reason. */
export type EjectArm =
  | { id: string; step: 'armed' }
  | { id: string; step: 'guard'; why: string }

/** How long each ask waits for the next press before it disarms. */
export const EJECT_ARM_MS = 3_000
export const EJECT_GUARD_MS = 5_000

/**
 * Why ejecting this pane deserves the extra ask, or null when it does not.
 * `agent` is its agent's own status (Session.agentStatus); `work` the pane's
 * tally, the same one its card counts (core/subagents mercWork).
 */
export function busyReason(agent: SessionStatus, work: Pick<MercWork, 'out' | 'commands'>): string | null {
  if (agent === 'working') return 'Its agent is still working'
  const words = workWords(work)
  return words ? `Its agent is idle; ${words} still working` : null
}

/** The work a close stops, of a pane's lists: not Claude's own background jobs, which run on (MercList outlives). */
export const ejectStops = (lists: readonly MercList[]): MercWork => mercWork(lists.filter((l) => !l.outlives))

/**
 * One press of EJECT on `active`. `busy` is the pane's busyReason, or null.
 * Returns where the eject now stands and whether this press closes the pane.
 */
export function ejectPress(
  arm: EjectArm | null,
  active: string,
  busy: string | null,
  guard: boolean,
): { arm: EjectArm | null; close: boolean } {
  // A press on another pane, or after the ask lapsed, starts over.
  if (!arm || arm.id !== active) return { arm: { id: active, step: 'armed' }, close: false }
  if (arm.step === 'armed' && guard && busy) {
    return { arm: { id: active, step: 'guard', why: busy }, close: false }
  }
  return { arm: null, close: true }
}

/** What the button says, and its tooltip, for the pane on stage. */
export function ejectLabel(arm: EjectArm | null, active: string | null): { text: string; title: string } {
  const base = 'Close this pane and stop what it started (⌘W, twice). Claude background jobs keep running'
  if (!arm || arm.id !== active) return { text: 'EJECT', title: base }
  if (arm.step === 'armed') return { text: 'EJECT? PRESS AGAIN', title: base }
  return {
    text: 'STILL WORKING - PRESS AGAIN',
    title: `${arm.why}. Ejecting stops it mid-turn. Press once more to close anyway (CONFIG ▸ CONFIRM BUSY EJECT).`,
  }
}

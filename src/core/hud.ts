/**
 * The HUD counter strip.
 *
 * The defining rule, decided 2026-08-26: EVERY COUNT IS GLOBAL. These numbers span
 * all live sessions and all their subagents, never the focused one. The rails are
 * the local view; the HUD is the whole board. That is why the strip is labelled
 * LIVE / ALL SESSIONS on screen - a count whose scope you have to guess is worse
 * than no count.
 */

import type { Hud, NeedsReason, Session, SessionStatus } from '@shared/types'
import { globalMercCount, type MercTally } from '@core/subagents'

export const EMPTY_HUD: Hud = { party: 0, mercs: 0, alert: 0 }

export interface HudInput {
  sessions: Session[]
  /**
   * The plain shells. They hold party seats, so PARTY counts them - a board
   * with eight consoles and three terminals holds eleven panes, and a counter
   * that said 8 was describing a different board from the one in the rail.
   *
   * They are counted and nothing more: a shell has no subagents, and it never
   * asks for you (see buildTerminals), so it cannot move MERCS or the alert.
   */
  terminals?: Array<{ id: string }>
}

/**
 * Compute the whole strip.
 *
 * TASKS IS GONE. It counted turns finished since launch, read off
 * the newest 256 KB of each transcript, so a long turn that scrolled out of the
 * tail was never counted and the number undercounted on every real board.
 * Nobody acted on it; the slot went to LOAD, which somebody does.
 */
export function computeHud(input: HudInput): Hud {
  const sessions = Array.isArray(input?.sessions) ? input.sessions : []
  const terminals = Array.isArray(input?.terminals) ? input.terminals : []
  return {
    party: sessions.length + terminals.length,
    mercs: globalMercCount(sessions),
    alert: sessions.filter((s) => s?.status === 'needs-you').length,
  }
}

/**
 * MERCS ON THE HUD IS THE SUM OF EVERY PANE'S AT WORK, from the same tally the
 * card's counter and the quest panel's OUT read (core/subagents mercTally), so
 * the three can never disagree. Main counts the panes' own subagents; this adds
 * what the window's features know (Codex jobs). A board with three Codex jobs
 * running and no subagents once said MERCS 0.
 */
export function hudWithTally(hud: Hud, sessions: ReadonlyArray<{ id: string }>, tally: (id: string) => Pick<MercTally, 'out'>): Hud {
  const mercs = sessions.reduce((n, s) => n + tally(s.id).out, 0)
  return mercs === hud.mercs ? hud : { ...hud, mercs }
}

/**
 * Two-digit zero padding, Mario-style. Counts past 99 are shown in full rather than
 * truncated - a wrong number is worse than a wide one.
 */
export function formatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '00'
  const v = Math.trunc(n)
  return v < 10 ? `0${v}` : String(v)
}

/**
 * How long this run of harNES has been up: "8m", "2h 14m", "1d 3h".
 *
 * COARSE, AND DELIBERATELY NOT A CLOCK. A seconds field in a status bar is
 * motion with no information in it - the number changes constantly and nothing
 * you would do about it changes with it. Minutes is the finest resolution that
 * still answers the question anyone actually asks of this, which is "have I
 * been at this longer than I think".
 *
 * It measures the APP, not a conversation - the thing that resets when you
 * quit. That is why the tile says UPTIME and not SESSION: a session is a
 * Claude conversation, and this outlives every one of them.
 */
export function formatUptime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '0m'
  const mins = Math.floor(ms / 60_000)
  const d = Math.floor(mins / 1_440)
  const h = Math.floor((mins % 1_440) / 60)
  const m = mins % 60
  if (d > 0) return `${d}d ${h}h`
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}

/**
 * Should this pane interrupt you, and what should it say?
 *
 * ONLY HELP AND FAILED here; DONE is a choice of its own (NOTIFY: ALSO WHEN
 * DONE, main/doneBanners) and never the default. The board shows a finished-but-unread turn
 * (YOUR TURN counts it, NEEDS YOU lists it), but it is not worth interrupting
 * yourself for: a notification that fired on every completed turn would be a
 * notification you learn to dismiss without reading, which costs you the two
 * that mattered.
 *
 * NOT WHILE YOU CAN SEE IT. A pane on the stage of a focused window is already
 * blinking at you in the rail; a second channel saying the same thing is noise.
 * This is the whole of the principle: the board surfaces everything, and only
 * the things you cannot currently see are allowed to reach past it.
 *
 * Transitions only, so a pane that sits blocked for ten minutes says it once.
 */
export function shouldAlert(input: {
  status: SessionStatus
  needsReason: NeedsReason | null
  /** What it was, so a pane already asking does not ask again every tick. */
  wasStatus: SessionStatus
  wasReason: NeedsReason | null
  /** On screen, in a window that has focus. */
  seen: boolean
}): boolean {
  if (input.seen) return false
  if (input.status !== 'needs-you') return false
  if (input.needsReason !== 'asked' && input.needsReason !== 'failed') return false
  return input.wasStatus !== input.status || input.wasReason !== input.needsReason
}

/** A banner for panes that finished: which one, or how many and which. */
export function doneText(panes: ReadonlyArray<{ slot: number; title: string }>): { title: string; body: string } {
  const names = [...panes].sort((a, b) => a.slot - b.slot).map((p) => `P${p.slot} ${p.title}`)
  return names.length === 1
    ? { title: names[0]!, body: 'Done. Its reply is waiting for you.' }
    : { title: `${names.length} panes are done`, body: names.join(', ') }
}

/** What the notification says. The pane's name leads, because that is where you have to go. */
export function alertText(session: {
  slot: number
  title: string
  needsReason: NeedsReason | null
  /** What its record says happened (core/turnFailure failureWords). */
  why?: string | null
}): { title: string; body: string } {
  return {
    title: `P${session.slot} ${session.title}`,
    body: session.needsReason === 'failed' ? (session.why ? `${session.why}.` : 'Something failed and it stopped.') : 'It is waiting on an answer.',
  }
}

/**
 * WHAT A PANE IS DOING: its agent's own turn, and everything that turn started.
 *
 * ONE RULE, IN MAIN. The card used to be the only place a helper
 * counted, and only against IDLE: main decided DONE from the agent's screen
 * alone, so a pane whose agent had ended its turn to wait on two teammates
 * read DONE (and rang, and let the Mac sleep) while they worked, and a click
 * turned it to WORKING. A pane whose agent waited on a background `codex exec`
 * read DONE, then IDLE after the click, with the job still running.
 *
 * So the status main stores (Pane.triaged), and everything that reads it - the
 * card, the stage, the HUD's alert count, the group roll-ups, sorting, the
 * notification, the DONE sound, the keep-awake hold - is this:
 *
 *   1. HELP and FAILED: the agent wants you. They outrank work; the running
 *      count stays on the card beside them.
 *   2. WORKING while the agent's own turn runs OR any work it started is still
 *      running: its subagents and teammates, its Codex jobs, its background
 *      shells (not one serving a port). See core/subagents mercWork.
 *   3. When the last of it stops: DONE if you were not looking at the time,
 *      else IDLE. The finish is stamped when the WHOLE pane stops, so a visit
 *      while a helper ran cannot use up the DONE its last helper earns.
 *
 * WORK_TAIL_MS bridges the moment between a helper finishing and the agent
 * picking the result up: a job ends, Claude reads the notice and works again,
 * and without the tail the gap would ring DONE once for the job and again for
 * the turn after it.
 */

import { GAP } from './gap'
import type { NeedsReason, SessionStatus } from '@shared/types'
import type { MercWork } from '@core/subagents'
import { statusShort, type StatusWord } from '@core/status'

/** How long a pane stays WORKING after its last helper stops, for the agent to pick the result up. */
export const WORK_TAIL_MS = 4_000

export interface PaneStatusInput {
  /** The agent's own status, from its screen (core/status computeStatus). */
  agent: { status: SessionStatus; needsReason: NeedsReason | null }
  /** Work the pane started that is still running. Only `busy` matters here. */
  work: Pick<MercWork, 'busy'>
  /** Whether the pane (agent or work) was at work on the last evaluation. */
  wasBusy: boolean
  /** When the pane last stopped working as a whole, or null. */
  finishedAt: number | null
  /** The last time its work was above zero, or null. */
  lastWorkAt: number | null
  seenAt: number | null
  now: number
}

export interface PaneStatusResult {
  status: SessionStatus
  needsReason: NeedsReason | null
  busy: boolean
  finishedAt: number | null
  lastWorkAt: number | null
}

/** THE PANE'S STATUS, the one rule above. Pure; main stores what it returns. */
export function paneStatus(i: PaneStatusInput): PaneStatusResult {
  const lastWorkAt = i.work.busy > 0 ? i.now : i.lastWorkAt
  const workHeld = i.work.busy > 0 || (lastWorkAt !== null && i.now - lastWorkAt < WORK_TAIL_MS)
  const busy = i.agent.status === 'working' || workHeld
  // The falling edge of the WHOLE pane, stamped on the tick it happens.
  const finishedAt = i.wasBusy && !busy ? i.now : i.finishedAt
  const base = { busy, finishedAt, lastWorkAt }
  if (i.agent.status === 'needs-you' && (i.agent.needsReason === 'asked' || i.agent.needsReason === 'failed')) {
    return { ...base, status: 'needs-you', needsReason: i.agent.needsReason }
  }
  if (busy) return { ...base, status: 'working', needsReason: null }
  const unseen = finishedAt !== null && (i.seenAt === null || finishedAt > i.seenAt)
  return unseen ? { ...base, status: 'needs-you', needsReason: 'done' } : { ...base, status: 'idle', needsReason: null }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/**
 * What is still running, in words: "2 mercs and 1 shell". Null for nothing.
 * Codex jobs are mercs; shells are commands.
 */
export function workWords(work: Pick<MercWork, 'out' | 'commands'>): string | null {
  const parts = [
    work.out > 0 ? plural(work.out, 'merc', 'mercs') : null,
    work.commands > 0 ? plural(work.commands, 'shell', 'shells') : null,
  ].filter(Boolean)
  return parts.length ? parts.join(' and ') : null
}

export interface CardStatus {
  status: SessionStatus
  /** Why the card says WORKING when its agent is not, for its tooltip. Null otherwise. */
  why: string | null
}

/**
 * THE CARD'S WORD: main's status, as it is. `agent` is the agent's own status
 * (Session.agentStatus); `work` the pane's tally. The only thing added here is
 * the tooltip for a pane whose turn ended while its work runs:
 * "Turn finished · 2 mercs and 1 shell still working".
 */
export function cardStatus(
  s: { status: SessionStatus; agentStatus?: SessionStatus | undefined },
  work: Pick<MercWork, 'out' | 'commands'>,
): CardStatus {
  if (s.status !== 'working' || s.agentStatus === undefined || s.agentStatus === 'working') return { status: s.status, why: null }
  const words = workWords(work)
  return { status: s.status, why: words ? `Turn finished.${GAP}${words} still working` : null }
}

/**
 * The status a console's CARD shows, as one word for counting: what a group
 * header rolls up, so a closed group says what its cards would. STANDBY counts
 * as idle.
 */
export function railStatus(s: { status: SessionStatus; standby?: boolean }): SessionStatus {
  return s.standby ? 'idle' : s.status
}

/** Every word a party card can print: a status word, or STANDBY. */
export type CardWord = StatusWord | 'STANDBY'

/** What a rail card's word is read from: a console, or a plain shell. */
export type CardWordInput =
  | { kind: 'agent'; status: SessionStatus; needsReason: NeedsReason | null; standby?: boolean | undefined }
  | { kind: 'shell'; status: SessionStatus }

/**
 * THE WORD A PARTY CARD PRINTS, for both kinds of card. The console card, the
 * shell card, FIND and the VIEW menu's rows and counts (core/railView) all read
 * it here, so what the menu counts is what the cards say.
 *
 *   console  STANDBY when restored and not started, else statusShort: HELP,
 *            FAILED, DONE, WORKING
 *            (main's word, so a pane whose helpers still run), IDLE.
 *   shell    WORKING or IDLE, nothing else: a shell has no reason to need you.
 */
export function cardWord(m: CardWordInput): CardWord {
  if (m.kind === 'shell') return m.status === 'working' ? 'WORKING' : 'IDLE'
  return m.standby ? 'STANDBY' : statusShort(m.status, m.needsReason)
}

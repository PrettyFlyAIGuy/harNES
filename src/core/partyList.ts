/**
 * THE PARTY LIST: one list, never two views of it.
 *
 * It replaced the NOW | ALL switch. NOW sorted the panes into bands (NEEDS YOU,
 * WORKING, NEW REPLIES, ON STAGE) and ALL kept your order; the owner had to
 * learn what ON STAGE meant and still scrolled to find what wanted them. Now:
 *
 *   NEEDS YOU   at the very top, longest wait first. Only while a
 *               pane is in it; a pane drawn here is not drawn again below.
 *   PARTY       everything else, exactly as you arranged it: favorites, groups,
 *               ungrouped, through the VIEW menu's sort and FIND's filter. A
 *               pane never moves because its status changed, except into and
 *               out of NEEDS YOU.
 *
 * FULL or COMPACT (Settings partyDensity) only changes how big each pane is
 * drawn, NEEDS YOU included (one card size in one list), never what is in the
 * list or its order.
 *
 * Pure: the rail draws what these return.
 */

import { cardWord, type CardWordInput } from '@core/cardStatus'
import { questsNeedYouLine } from '@core/questView'

/** Why a pane is in NEEDS YOU. */
export type NeedsWhy = 'help' | 'failed' | 'done' | 'helpers' | 'cut' | 'back'

/**
 * IS THIS PANE IN NEEDS YOU, AND WHY. In this order:
 *   HELP, FAILED   the card's own word: the agent wants you.
 *   DONE           a finished reply you have not looked at (main sets it when
 *                  the whole pane stops while you look elsewhere, and clears it
 *                  when you look: core/cardStatus paneStatus).
 *   helpers        one of its quests needs you: rows under the quest log's
 *                  NEEDS YOU (core/questView), the count every merc count shares
 *                  (core/subagents mercTally `attention`, from questJournal).
 *   cut            its agent was cut off in the middle of a turn when harNES
 *                  closed, and nobody has had it open since (core/cutOff).
 *   back           put away with LATER, come back and not opened since
 *                  (core/later), whatever its status says by now.
 * A plain shell never needs you: it has no reason to, and no helpers.
 */
export function needsYouWhy(m: CardWordInput, helpersNeedYou: number, back = false, cut = false): NeedsWhy | null {
  const word = cardWord(m)
  if (word === 'HELP') return 'help'
  if (word === 'FAILED') return 'failed'
  if (word === 'DONE') return 'done'
  if (m.kind === 'agent' && helpersNeedYou > 0) return 'helpers'
  if (cut) return 'cut'
  if (back) return 'back'
  return null
}

export type NeedsMember = CardWordInput & {
  id: string
  /** When main last changed the pane's status (Session.statusSince). */
  statusSince?: number | null
  /** Session.cutOff. */
  cutOff?: { at: number; news?: 'card' | 'line' }
}

export interface NeedsEntry<T> {
  pane: T
  why: NeedsWhy
  /** How many of its helpers need you (0 when none do). */
  helpers: number
  /** When it started needing you, or null if nothing says. For the order only: never drawn. */
  since: number | null
}

/**
 * WHEN IT STARTED NEEDING YOU. Its own word's reasons date from the status
 * change that set them (Session.statusSince, stamped in main where the status
 * changes); a helper's from the oldest helper row needing you
 * (core/subagents attentionSince), or the status change if no row says. A pane
 * with both reasons has waited since the older of the two.
 */
export function needsSince(why: NeedsWhy, statusSince: number | null | undefined, helperSince: number | null | undefined, helpers: number): number | null {
  const own = why === 'helpers' || why === 'back' || why === 'cut' ? null : statusSince ?? null
  const helper = helpers > 0 ? helperSince ?? (why === 'helpers' ? statusSince ?? null : null) : null
  const known = [own, helper].filter((t): t is number => t !== null)
  return known.length ? Math.min(...known) : null
}

/**
 * THE NEEDS YOU SECTION, longest wait first. A pane whose start is not known
 * goes after those whose start is, in the order it came in (the owner's order).
 */
export function needsYouList<T extends NeedsMember>(
  members: readonly T[],
  helpersOf: (id: string) => { count: number; since: number | null },
  back: (id: string) => boolean = () => false,
): NeedsEntry<T>[] {
  const out: NeedsEntry<T>[] = []
  for (const pane of members) {
    const h = pane.kind === 'agent' ? helpersOf(pane.id) : { count: 0, since: null }
    const why = needsYouWhy(pane, h.count, back(pane.id), pane.cutOff?.news === 'card')
    if (!why) continue
    out.push({ pane, why, helpers: h.count, since: why === 'cut' ? pane.cutOff!.at : needsSince(why, pane.statusSince, h.since, h.count) })
  }
  // Stable: ties and unknowns keep the order given.
  return out.sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity))
}

/**
 * NEXT: the pane NEXT opens. The longest-waiting one, unless the pane on the
 * stage is already in the section, then the one after it (round to the top).
 * So pressing again walks the section; a DONE you open leaves it (you looked),
 * and the next press takes the new longest wait. Null when nothing needs you.
 */
export function nextNeedsYou(order: readonly string[], activeId: string | null, onStage: string | null = null): string | null {
  if (order.length === 0) return null
  const at = activeId === null ? -1 : order.indexOf(activeId)
  const next = at < 0 ? 0 : (at + 1) % order.length
  // Leaving CLOSED PANES, which is no pane, the next can be the pane already on
  // the stage: opening it would change nothing, so that press goes one further.
  return order[onStage !== null && activeId !== onStage && order[next] === onStage ? (next + 1) % order.length : next] ?? null
}

/** NEXT's key, after ⌘ (or Ctrl): G, "go". App binds it; the rail's NEXT button and the booklet show it. */
export const NEXT_KEY = 'G'

/**
 * "3 QUESTS NEED YOU", "1 QUEST NEEDS YOU": the last line of a card in NEEDS
 * YOU for its quests, the rows the quest log draws under NEEDS YOU for that
 * pane (helpers, shells and jobs alike; core/questView). The rail draws the
 * "!" before it (a drawn mark).
 */
export function helpersLine(n: number): string {
  return questsNeedYouLine(n)
}

export { PARTY_DENSITIES, type PartyDensity } from '@core/settings'

/**
 * A DRAWN RAIL WITH THE PANES IN NEEDS YOU TAKEN OUT of their usual place
 * (core/stage railGroups' output). Section heads stay, so a group whose every
 * card was pulled up still shows its bar; the favorites' edge goes when no
 * favorite is left above it.
 */
export function withoutPulled<G extends { kind: string }>(drawn: readonly G[], pulled: ReadonlySet<string>): G[] {
  if (pulled.size === 0) return [...drawn]
  const out: G[] = []
  for (const g of drawn) {
    const any = g as unknown as { kind: string; items?: Array<{ id: string }>; pane?: { id: string } }
    if (any.kind === 'agents' && any.items) {
      const items = any.items.filter((m) => !pulled.has(m.id))
      if (items.length) out.push({ ...g, items } as G)
    } else if (any.kind === 'shell' && any.pane) {
      if (!pulled.has(any.pane.id)) out.push(g)
    } else if (any.kind === 'rule') {
      if (out.some((x) => x.kind === 'agents' || x.kind === 'shell')) out.push(g)
    } else out.push(g)
  }
  return out
}

/**
 * WHAT A GROUP BAR SAYS about the panes in it. `panes` counts every drawn
 * member, pulled ones included; a shut bar adds what it hides: how many are
 * WORKING and the helpers at work, both without the panes pulled into NEEDS YOU.
 */
export function groupSummary(
  ids: readonly string[],
  o: { pulled: (id: string) => boolean; working: (id: string) => boolean; atWork: (id: string) => number },
): { panes: number; working: number; helpers: number } {
  const hidden = ids.filter((id) => !o.pulled(id))
  return {
    panes: ids.length,
    working: hidden.filter(o.working).length,
    helpers: hidden.reduce((n, id) => n + Math.max(0, o.atWork(id)), 0),
  }
}

/** "1 PANE", "5 PANES". */
export function panesWord(n: number): string {
  return `${n} ${n === 1 ? 'PANE' : 'PANES'}`
}

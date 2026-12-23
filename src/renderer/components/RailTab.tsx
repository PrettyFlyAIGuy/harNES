/**
 * THE COLLAPSED RAIL TAB, one for each edge: PARTY on the left when the party
 * is hidden, QUEST LOG on the right when the quest log is. Mirror images on
 * one layout ("Option C · Live signal", chosen 2026-11-23).
 *
 * 26px wide, a square 2px frame, 152px tall, its top on the stage frame's top
 * (the column carries the stage's own spacer, so the two cannot drift). Inside,
 * top to bottom with 8px between: a drawn 6x10 caret pointing at where the
 * rail comes back from, the word read top to bottom, and a 16px slot at the
 * foot that is always held so the word never moves.
 *
 * THE SLOT says the one thing worth leaving the rail closed for: on PARTY, a
 * red square when any pane is HELP or FAILED (not WORKING, not DONE); on
 * QUEST LOG, how many mercs are at work board-wide (the top bar's MERCS), 9+ past nine, nothing at
 * zero. The tooltip and the accessible name say it exactly, with the shortcut.
 *
 * The old tabs set the whole button vertical with the caret as a text
 * character, so the caret turned with the word and the longer word started
 * lower: PARTY and QUEST LOG never lined up.
 */

import type { Session } from '@shared/types'

/** How many panes stopped and need you: HELP or FAILED, never DONE. */
export function panesNeedingYou(sessions: readonly Pick<Session, 'status' | 'needsReason'>[]): number {
  return sessions.filter((s) => s.status === 'needs-you' && (s.needsReason === 'asked' || s.needsReason === 'failed')).length
}

/** The mercs at work as the slot draws it: nothing at zero, 9+ past nine. */
export function mercSlot(running: number): string {
  if (!(running > 0)) return ''
  return running > 9 ? '9+' : String(Math.floor(running))
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The tab's words for its tooltip and its accessible name. */
export function railTabText(side: 'party' | 'quest', count: number): string {
  if (side === 'party') {
    const base = 'Show the party (⌘B)'
    return count > 0 ? `${base}: ${plural(count, 'pane needs your help', 'panes need your help')}` : base
  }
  const base = 'Show the quest log (⌘J)'
  return count > 0 ? `${base}: ${plural(count, 'merc at work', 'mercs at work')}` : base
}

/** The caret, 2px steps in the tab's ink. Points right; the quest log's is mirrored. */
function Caret() {
  return (
    <svg className="rail-tab-caret" width="6" height="10" viewBox="0 0 6 10" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M0 0H2V2H4V4H6V6H4V8H2V10H0Z" fill="currentColor" />
    </svg>
  )
}

/**
 * A RAIL HEAD WITH NOTHING IN IT, for a column that has no head of its own (the
 * stage, a folded rail's tab). It is the head's class with one control laid out
 * and hidden, so it is exactly as tall as the PARTY and QUEST LOG heads, and the
 * box under it lands on the line their first boxes share (DESIGN-SYSTEM §8.2).
 */
export function RailHeadSpacer() {
  return (
    <div className="rail-head rail-head-spacer" aria-hidden="true">
      <span className="rail-mode silk">&nbsp;</span>
    </div>
  )
}

export function RailTab({ side, count, onOpen }: {
  side: 'party' | 'quest'
  /** Panes that need your help (party) or mercs at work (quest). */
  count: number
  onOpen: () => void
}) {
  const text = railTabText(side, count)
  return (
    // THE COLUMN carries the stage's spacer (a hidden rail head), so the
    // tab's top sits on the stage frame's top whatever the head's type does.
    <div className={`rail-tab-col rail-tab-${side}`}>
      <RailHeadSpacer />
      <button
        type="button"
        className="rail-tab"
        onClick={onOpen}
        title={text}
        aria-label={text}
        aria-keyshortcuts={side === 'party' ? 'Meta+B' : 'Meta+J'}
      >
        <Caret />
        <span className="rail-tab-label">{side === 'party' ? 'PARTY' : 'QUEST LOG'}</span>
        <span className="rail-tab-slot" aria-hidden="true">
          {side === 'party'
            ? count > 0 ? <span className="rail-tab-alert" /> : null
            : mercSlot(count)}
        </span>
      </button>
    </div>
  )
}

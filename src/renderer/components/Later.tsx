/**
 * LATER on screen (core/later): the word on a red card, the line at the foot of
 * the party list, and the pane menu's item. It asks nothing and gives no time.
 */

/** On a card in NEEDS YOU, in the row of the small buttons. */
export function LaterBadge({ onLater }: { onLater: () => void }) {
  return (
    <span
      role="button"
      tabIndex={0}
      className="pcard-later silk"
      title="Put it away until tomorrow. It comes back sooner if something new needs you."
      onClick={(e) => { e.stopPropagation(); onLater() }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        onLater()
      }}
    >
      LATER
    </span>
  )
}

/** LATER 4 ▸: folded until it is pressed; open, ALL BACK is beside it. */
export function LaterHead({ count, open, onToggle, onAllBack }: { count: number; open: boolean; onToggle: () => void; onAllBack: () => void }) {
  return (
    <div className="party-head party-later silk">
      <button type="button" className="party-later-k silk" aria-expanded={open} onClick={onToggle}
        title={open ? 'Fold these away again' : 'What you put away until tomorrow'}>
        LATER <span className="party-head-n">{count}</span> <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      <span className="party-head-rule" aria-hidden="true" />
      {open ? (
        <button type="button" className="rail-mode silk party-next" onClick={onAllBack} title="Put them all back where they were">ALL BACK</button>
      ) : null}
    </div>
  )
}

/** In the ▾ menu of a pane that needs you. */
export function LaterItem({ onLater }: { onLater: () => void }) {
  return (
    <button type="button" className="stage-eject" onClick={onLater} title="Put this pane away until tomorrow. It comes back sooner if something new needs you.">
      <span>LATER</span>
    </button>
  )
}

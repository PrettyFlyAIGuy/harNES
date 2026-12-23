/**
 * A group's bar on the rail: open or close it, and its actions behind ⋯.
 *
 * A FILLED BAR, so a group reads as a heading and not as one more line of dim
 * type between cards. Open, it says the group's name and how many panes it
 * holds, smaller and dimmer ("5 PANES") so the number is never read as a
 * helper count. Shut, it adds what it hides: how many panes are WORKING and
 * how many mercs are at work, with the cards' own merc mark (core/partyList
 * groupSummary). Nothing hidden can need you: a pane that does is pulled up
 * into NEEDS YOU at the top of the list, and left out of this summary.
 * A long name is what gets cut, never the counts.
 *
 * RENAME AND DISBAND ARE NAMED. They were a double-click nobody could find and
 * a bare × that appeared on hover. DISBAND takes two presses, like eject: the
 * panes stay where they are, but the grouping is work you did.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { panesWord } from '@core/partyList'
import { MAX_NAME, type Collection } from '../core'

const CONFIRM_MS = 3_000

/** What a group carries while it is dragged. Its own type, so a card is never mistaken for one. */
const GROUP_DRAG = 'application/x-harnes-group'

export function GroupHeader({ collection, summary, mercMark, onToggle, onRename, onRemove, onMoveHere, editNow, onEditStarted }: {
  collection: Collection
  /** Panes drawn in it; WORKING and mercs at work among those it hides. See core/partyList groupSummary. */
  summary: { panes: number; working: number; helpers: number }
  /** The cards' merc mark, from the rail. */
  mercMark?: ReactNode
  onToggle: () => void
  onRename: (name: string) => void
  onRemove: () => void
  /** Another group was dropped on this one. */
  onMoveHere: (id: string) => void
  /** Open the name box now: the group was just made from the drop strip. */
  editNow?: boolean
  onEditStarted?: () => void
}) {
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    if (!editNow) return
    setEditing(true)
    onEditStarted?.()
  }, [editNow, onEditStarted])
  const [menu, setMenu] = useState(false)
  const [arming, setArming] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!arming) return
    const t = setTimeout(() => setArming(false), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [arming])
  // The menu closes on a press anywhere else, or Escape, and forgets an armed DISBAND.
  useEffect(() => {
    if (!menu) return
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', away)
    window.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc) }
  }, [menu])
  const close = () => { setMenu(false); setArming(false) }
  const open = !collection.collapsed
  const shut = !open

  return (
    <div
      ref={box}
      className={`rail-section silk${collection.collapsed ? ' closed' : ''}`}
      draggable={!editing}
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData(GROUP_DRAG, collection.id)
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(GROUP_DRAG)) e.preventDefault()
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(GROUP_DRAG)
        if (!id) return
        e.preventDefault()
        e.stopPropagation()
        onMoveHere(id)
      }}
    >
      {editing ? (
        <input
          className="cg-name-box silk"
          autoFocus
          maxLength={MAX_NAME}
          defaultValue={collection.name}
          aria-label="Rename this group"
          onBlur={(e) => { onRename(e.target.value); setEditing(false) }}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            // Committed here, not by the blur Enter used to cause: a window
            // without focus sends no blur, and the name was lost.
            if (e.key === 'Enter') { onRename(e.currentTarget.value); setEditing(false) }
            if (e.key === 'Escape') { e.preventDefault(); setEditing(false) }
          }}
        />
      ) : (
        <button
          type="button"
          className="cg-toggle silk"
          onClick={onToggle}
          aria-expanded={open}
          title={`${open ? 'Close' : 'Open'} this group`}
        >
          <span className="cg-arrow" aria-hidden="true">{open ? '▾' : '▸'}</span>
          <span className="cg-name">{collection.name}</span>
          <span className="cg-count">{panesWord(summary.panes)}</span>
        </button>
      )}
      {/* WHAT A SHUT GROUP HIDES: panes at work, then mercs at work. Nothing when all is quiet. */}
      {shut && summary.working > 0 ? (
        <span className="cg-roll cg-working" title={`${summary.working} working`}>{summary.working} WORKING</span>
      ) : null}
      {shut && summary.helpers > 0 ? (
        <span className="cg-roll cg-mercs" title={`${summary.helpers} ${summary.helpers === 1 ? 'merc' : 'mercs'} at work`}>
          {mercMark}
          {summary.helpers}
        </span>
      ) : null}
      <button
        type="button"
        className={`cg-more${menu ? ' on' : ''}`}
        aria-haspopup="menu"
        aria-expanded={menu}
        title="Group actions"
        onClick={() => (menu ? close() : setMenu(true))}
      >
        ⋯
      </button>
      {menu ? (
        <div className="cg-actions silk" role="menu">
          <button type="button" role="menuitem" onClick={() => { close(); setEditing(true) }}>RENAME</button>
          <button
            type="button"
            role="menuitem"
            className={arming ? 'confirm' : 'danger'}
            title="Disband this group. Its panes stay, and keep their stars."
            onClick={() => {
              if (!arming) return setArming(true)
              close()
              onRemove()
            }}
          >
            {arming ? 'CONFIRM DISBAND' : 'DISBAND'}
          </button>
        </div>
      ) : null}
    </div>
  )
}

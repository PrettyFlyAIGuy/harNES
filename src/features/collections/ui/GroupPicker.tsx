/** The control on a card: file this pane in a group, a new one, or none. */

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { MAX_NAME, type Collection } from '../core'

const WIDTH = 200

export function GroupPicker({ collections, current, onAssign, onCreate }: {
  collections: Collection[]
  current: string | null
  onAssign: (id: string | null) => void
  onCreate: (name: string) => void
}) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const close = () => setAt(null)
  const open = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    setAt({ x: Math.min(r.left, window.innerWidth - WIDTH - 8), y: r.bottom + 4 })
  }
  useEffect(() => {
    if (!at) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [at])

  return (
    <>
      <span
        role="button"
        // A TAB STOP, like the star beside it: the keyboard reaches it too.
        tabIndex={0}
        aria-haspopup="menu"
        aria-label="Put this pane in a group"
        className={`cg-pick ${current ? 'on' : ''}`}
        title="Put this pane in a group"
        // The card underneath is a button that takes the stage; filing it is not
        // a request to go and look at it.
        onClick={(e) => {
          e.stopPropagation()
          open(e.currentTarget)
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          e.stopPropagation()
          open(e.currentTarget)
        }}
      >
        ▤
      </span>
      {/* IN A PORTAL: the rail scrolls and clips, and a card is draggable. */}
      {at ? createPortal(
        <div className="cg-scrim" onClick={close}>
          <div className="cg-menu silk" style={{ left: at.x, top: at.y, width: WIDTH }} onClick={(e) => e.stopPropagation()}>
            {collections.map((c) => (
              <button type="button" key={c.id} className={`cg-item ${c.id === current ? 'on' : ''}`} onClick={() => { onAssign(c.id); close() }}>
                {c.name}
              </button>
            ))}
            <input
              className="cg-name-box silk"
              autoFocus
              maxLength={MAX_NAME}
              placeholder="NEW GROUP"
              title="ENTER makes the group. With no name it is GROUP 1, 2 and so on."
              onKeyDown={(e) => {
                if (e.key === 'Enter') { onCreate(e.currentTarget.value); close() }
              }}
            />
            {current ? <button type="button" className="cg-item" onClick={() => { onAssign(null); close() }}>NO GROUP</button> : null}
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  )
}

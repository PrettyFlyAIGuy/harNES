/**
 * THE ▾ PANE MENU: where a narrow pane's controls go when its title bar runs
 * out of room (core/ledgerFit, levels PANE_MENU and after). One menu per pane,
 * never two: a feature's own controls (SUMMON's A ▾) fold into it as well.
 *
 * DRAWN OVER THE BOARD, by portal, at the button. A pane's frame is notched
 * with a clip-path, and a list hanging inside a 120px pane would be cut off at
 * its edge - the very thing the menu exists to stop. Fixed to the window and
 * kept inside it instead.
 *
 * What goes in it is drawn by the caller: the same controls, wired to the same
 * handlers, so EJECT's two presses work here exactly as on the bar.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { listKeys } from './menuFrame'

export function PaneMenu({ children, label = 'More controls for this pane' }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      const t = e.target as Node
      if (btnRef.current?.contains(t) || listRef.current?.contains(t)) return
      setOpen(false)
    }
    // ESC closes it and hands the keyboard back to ▾.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      btnRef.current?.focus()
    }
    const close = () => setOpen(false)
    document.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', esc, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', away, true)
      window.removeEventListener('keydown', esc, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  // Under the button, right edges aligned, and never past either side of the window.
  useLayoutEffect(() => {
    if (!open || !btnRef.current || !listRef.current) return
    const b = btnRef.current.getBoundingClientRect()
    const w = listRef.current.getBoundingClientRect().width
    const left = Math.max(8, Math.min(b.right - w, window.innerWidth - w - 8))
    setPos((p) => (p && p.left === left && p.top === b.bottom + 6 ? p : { left, top: b.bottom + 6 }))
  })

  // THE KEYBOARD GOES WITH IT, to the first control, once it has its place.
  const placed = open && pos !== null
  useEffect(() => {
    if (!placed) return
    listRef.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [placed])

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`stage-eject pane-menu-btn ${open ? 'on' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        ▾
      </button>
      {open &&
        createPortal(
          <div
            ref={listRef}
            className="pane-menu-list"
            role="menu"
            onKeyDown={(e) => { listKeys(e, listRef.current) }}
            style={pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}
          >
            {children}
          </div>,
          document.body,
        )}
    </>
  )
}

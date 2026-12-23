/**
 * THE SELECTION BAR, above the dock while any cards are picked out: how many,
 * where they can go, and CLEAR. GROUP ▾ moves them into a group you have, into
 * a new one named in the bar, or out of their groups.
 */

import { useEffect, useRef, useState } from 'react'
import type { Collection } from '../core'
import { NewGroupForm } from './GroupsMenu'

export function SelectionBar({ count, collections, anyGrouped, onMove, onCreate, onUngroup, onClear }: {
  count: number
  collections: Collection[]
  /** Is any picked card in a group? UNGROUP is only offered then. */
  anyGrouped: boolean
  onMove: (id: string) => void
  onCreate: (name: string) => void
  onUngroup: () => void
  onClear: () => void
}) {
  const [menu, setMenu] = useState(false)
  const [naming, setNaming] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    pop.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [menu])
  useEffect(() => {
    if (naming) box.current?.querySelector<HTMLInputElement>('input')?.focus()
  }, [naming])

  if (naming) {
    return (
      <div className="cg-selbar cg-selbar-naming silk" ref={box} role="group" aria-label="Name the new group">
        <NewGroupForm
          onCreate={(name) => { setNaming(false); onCreate(name) }}
          onBack={() => { setNaming(false); requestAnimationFrame(() => toggle.current?.focus()) }}
        />
      </div>
    )
  }
  return (
    <div className="cg-selbar silk" ref={box} role="group" aria-label="Selected cards">
      <span className="cg-selcount">{count} SELECTED</span>
      <button
        ref={toggle}
        type="button"
        className="cg-fill"
        aria-haspopup="menu"
        aria-expanded={menu}
        onClick={() => setMenu((m) => !m)}
      >
        GROUP ▾
      </button>
      <button type="button" onClick={onClear} title="Clear the selection (esc)">CLEAR</button>
      {menu ? (
        <div
          ref={pop}
          className="cg-selpop silk"
          role="menu"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            setMenu(false)
            toggle.current?.focus()
          }}
        >
          {collections.map((c) => (
            <button type="button" role="menuitem" key={c.id} onClick={() => { setMenu(false); onMove(c.id) }}>
              → {c.name}
            </button>
          ))}
          <button type="button" role="menuitem" onClick={() => { setMenu(false); setNaming(true) }}>+ NEW GROUP…</button>
          <button type="button" role="menuitem" disabled={!anyGrouped} onClick={() => { setMenu(false); onUngroup() }}>UNGROUP</button>
        </div>
      ) : null}
    </div>
  )
}

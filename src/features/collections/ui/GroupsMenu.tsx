/**
 * GROUPS ▾, in the rail's head (a framed menu button: docs/DESIGN-SYSTEM.md §8.2): every way to manage groups, in one place.
 *
 * Grouping by folder used to live only in the offer banner, so dismissing the
 * banner took the one way to do it with it. It is always here now, with a
 * preview before it does anything. NEW GROUP takes whatever cards are picked
 * out, or starts empty. DISBAND ALL takes two presses, like DISBAND and eject:
 * the panes stay, but the grouping was work you did.
 */

import { useEffect, useRef, useState } from 'react'
import { listKeys } from '../../../renderer/components/menuFrame'
import { MAX_NAME, type FolderPlan } from '../core'

const CONFIRM_MS = 3_000

type View = 'main' | 'new' | 'folder'

export function GroupsMenu({ groupCount, selected, plan, onCreate, onGroupByFolder, onSetAllCollapsed, onDisbandAll }: {
  groupCount: number
  /** How many cards are picked out: a new group takes them. */
  selected: number
  plan: FolderPlan
  onCreate: (name: string) => void
  onGroupByFolder: () => void
  onSetAllCollapsed: (collapsed: boolean) => void
  onDisbandAll: () => void
}) {
  const [view, setView] = useState<View | null>(null)
  const [arming, setArming] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const open = view !== null
  const none = groupCount === 0

  useEffect(() => {
    if (!arming) return
    const t = setTimeout(() => setArming(false), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [arming])
  // Closes on a press anywhere else.
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) close(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  // THE KEYBOARD LANDS IN THE MENU: on its first item, or in the name box.
  useEffect(() => {
    if (!view) return
    const first = menu.current?.querySelector<HTMLElement>('input, button:not(:disabled)')
    first?.focus()
  }, [view])

  const close = (refocus: boolean) => {
    setView(null)
    setArming(false)
    if (refocus) button.current?.focus()
  }
  const n = plan.groups.length

  return (
    <span className="cg-hwrap" ref={box}>
      <button
        ref={button}
        type="button"
        className="rail-menu silk cg-hbtn"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Manage groups: new, by folder, collapse, disband"
        onClick={() => (open ? close(false) : setView('main'))}
      >
        GROUPS ▾
      </button>
      {view ? (
        <div
          ref={menu}
          className="cg-hmenu silk"
          role="menu"
          aria-label="Groups"
          onKeyDown={(e) => {
            // ↑ ↓ Home End move over the items, as in VIEW.
            if (listKeys(e, menu.current) || e.key !== 'Escape') return
            // The innermost step first: a sub-view goes back, the menu closes.
            e.preventDefault()
            e.stopPropagation()
            if (view === 'main') close(true)
            else setView('main')
          }}
        >
          {view === 'main' ? (
            <>
              <button type="button" role="menuitem" onClick={() => setView('new')}>+ NEW GROUP…</button>
              <button type="button" role="menuitem" onClick={() => setView('folder')}>GROUP BY FOLDER…</button>
              <button type="button" role="menuitem" disabled={none} onClick={() => { onSetAllCollapsed(true); close(true) }}>COLLAPSE ALL</button>
              <button type="button" role="menuitem" disabled={none} onClick={() => { onSetAllCollapsed(false); close(true) }}>EXPAND ALL</button>
              <button
                type="button"
                role="menuitem"
                disabled={none}
                className={arming ? 'confirm' : 'danger'}
                title="Disband every group. The panes stay, and keep their stars."
                onClick={() => {
                  if (!arming) return setArming(true)
                  onDisbandAll()
                  close(true)
                }}
              >
                {arming ? 'CONFIRM DISBAND ALL' : 'DISBAND ALL'}
              </button>
              {none ? null : <div className="cg-mnote">DISBAND ALL REMOVES THE GROUPS ONLY. EVERY PANE KEEPS RUNNING.</div>}
            </>
          ) : view === 'new' ? (
            <NewGroupForm
              note={selected > 0 ? `${selected} SELECTED CARD${selected === 1 ? '' : 'S'} GO IN.` : 'STARTS EMPTY. DRAG CARDS IN.'}
              onCreate={(name) => { onCreate(name); close(true) }}
              onBack={() => setView('main')}
            />
          ) : n > 0 ? (
            <>
              <div className="cg-mhead">GROUP BY FOLDER</div>
              {plan.groups.map((g) => (
                <div className="cg-mline" key={g.label}>
                  <span className="cg-offer-k">{g.label}</span>
                  <span className="cg-offer-n">, {g.paneIds.length} {g.paneIds.length === 1 ? 'pane' : 'panes'}</span>
                </div>
              ))}
              <div className="cg-mnote">{plan.stayLoose} STAY LOOSE</div>
              <div className="cg-mrow">
                <button type="button" className="cg-fill" onClick={() => { onGroupByFolder(); close(true) }}>
                  CREATE {n} GROUP{n === 1 ? '' : 'S'}
                </button>
                <button type="button" onClick={() => setView('main')}>BACK</button>
              </div>
            </>
          ) : (
            <>
              <div className="cg-mhead">NOTHING TO GROUP</div>
              <div className="cg-mnote">No folder holds two or more loose cards.</div>
              <div className="cg-mrow">
                <button type="button" onClick={() => setView('main')}>BACK</button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </span>
  )
}

/** A name box with CREATE and BACK: Enter creates, Escape goes back. No name means GROUP n. */
export function NewGroupForm({ note, onCreate, onBack }: { note?: string; onCreate: (name: string) => void; onBack: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      {note ? <div className="cg-mhead">NEW GROUP<span className="cg-mnote-in">{note}</span></div> : null}
      <input
        ref={input}
        className="cg-name-box cg-new-name silk"
        maxLength={MAX_NAME}
        placeholder="GROUP NAME"
        aria-label="Name for the new group"
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); onCreate(e.currentTarget.value) }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onBack() }
        }}
      />
      <div className="cg-mrow">
        <button type="button" className="cg-fill" onClick={() => onCreate(input.current?.value ?? '')}>CREATE</button>
        <button type="button" onClick={onBack}>{note ? 'BACK' : 'CANCEL'}</button>
      </div>
    </>
  )
}

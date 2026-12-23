/**
 * DISCARD CHANGES? - asked by any window about to close on something typed.
 * One rule for every way out (ESC, a press outside, its button, ⌘W): the window
 * calls `leave`, which closes at once when nothing was changed and asks when
 * something was. KEEP EDITING is selected, and is what every key but a
 * deliberate DISCARD comes to.
 *
 *   const { leave, ask } = useDiscard(changed, onClose)
 *   ... onKeyDown Escape: leave() ... {ask}
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'

/** What a try at leaving does. Leaving while it asks is going back: a second ESC never throws anything away. */
export function leaveStep(asking: boolean, changed: boolean): 'close' | 'ask' | 'keep' {
  if (asking) return 'keep'
  return changed ? 'ask' : 'close'
}

/** What a key does while it asks. Enter and Space press the selected button themselves. */
export function askKey(key: string): 'keep' | 'move' | 'press' | 'nothing' {
  if (key === 'Escape') return 'keep'
  if (key === 'Tab' || key.startsWith('Arrow')) return 'move'
  return key === 'Enter' || key === ' ' ? 'press' : 'nothing'
}

export function useDiscard(changed: boolean, close: () => void): { asking: boolean; leave: () => void; ask: ReactNode } {
  const [asking, setAsking] = useState(false)
  const from = useRef<HTMLElement | null>(null)
  const keep = () => {
    setAsking(false)
    // Back to the field, with what was typed still in it.
    setTimeout(() => from.current?.focus(), 0)
  }
  const leave = () => {
    const step = leaveStep(asking, changed)
    if (step === 'close') return close()
    if (step === 'keep') return keep()
    from.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setAsking(true)
  }
  return { asking, leave, ask: asking ? <DiscardAsk onKeep={keep} onDiscard={() => { setAsking(false); close() }} /> : null }
}

export function DiscardAsk({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const keepRef = useRef<HTMLButtonElement | null>(null)
  const dropRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    keepRef.current?.focus()
    // Asked by a press beside the window: the browser ends that press by taking the focus off again.
    const t = setTimeout(() => keepRef.current?.focus(), 0)
    return () => clearTimeout(t)
  }, [])
  return (
    <div
      className="discard"
      // Nothing under it is pressed through it, and a press beside it is not an answer.
      onMouseDown={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) e.preventDefault() }}
      onKeyDown={(e) => {
        e.stopPropagation()
        const does = askKey(e.key)
        if (does === 'press') return
        e.preventDefault()
        if (does === 'keep') onKeep()
        if (does === 'move') (document.activeElement === keepRef.current ? dropRef : keepRef).current?.focus()
      }}
    >
      <div className="discard-box" role="alertdialog" aria-label="Discard changes?">
        <span className="cfg-title silk">DISCARD CHANGES?</span>
        <div className="discard-acts">
          <button ref={keepRef} type="button" className="railbtn primary" onClick={onKeep}>KEEP EDITING</button>
          <button ref={dropRef} type="button" className="railbtn danger" onClick={onDiscard}>DISCARD</button>
        </div>
      </div>
    </div>
  )
}

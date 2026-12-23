/**
 * WHY A SPELL WAS NOT CAST, over the foot of the stage, for the bar and ⌘1 to 6
 * (the book says it in its own footer). With unsent text in the pane it asks:
 * the prompt can still go in, unsent. Anything else is said and goes by itself.
 */
import { useEffect, useRef } from 'react'

export interface CastNoteState { n: number; spellId: string; ask: boolean; say: string }

export const NOTE_MS = 6_000

export function CastNote({ note, onInsert, onClose }: { note: CastNoteState; onInsert: () => void; onClose: () => void }) {
  const first = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (note.ask) {
      first.current?.focus()
      return
    }
    const t = setTimeout(onClose, NOTE_MS)
    return () => clearTimeout(t)
    // Each refusal is a note of its own, timed from when it came.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note.n])
  return (
    <div
      className="cast-note"
      // A question is a surface of harNES's (renderer/keyboard): the pane hears no key while it is up, and has them back after.
      role={note.ask ? 'alertdialog' : 'status'}
      aria-label={note.say}
      onKeyDown={(e) => {
        // Its keys are its own: Return here must not reach the pane, nor ESC the agent.
        e.stopPropagation()
        // A key still held from before the question answers nothing.
        if (e.repeat) return e.preventDefault()
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          const all = [...e.currentTarget.querySelectorAll('button')]
          all[(all.indexOf(e.target as HTMLButtonElement) + 1) % all.length]?.focus()
        }
      }}
    >
      <span className="cast-note-say">{note.say}</span>
      {note.ask && (
        <>
          <button type="button" ref={first} className="railbtn primary" onClick={onInsert}>INSERT WITHOUT SENDING</button>
          <button type="button" className="railbtn" onClick={onClose}>CANCEL</button>
        </>
      )}
    </div>
  )
}

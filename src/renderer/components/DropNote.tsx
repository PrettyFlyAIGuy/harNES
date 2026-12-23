/**
 * WHAT BECAME OF A DROP: one line over the shortcuts at the foot of the window. Never
 * over a pane: in one, at its foot or its top, it covered the question it spoke of.
 * Only when there is something to say. A drop that just worked says so itself.
 *
 * One note for each pane, and it names the files; of several, one is shown at a
 * time (noteShown) and says how many there are. Files that WAIT for their pane
 * keep theirs until they are in, with a way to let go of them; any other goes by
 * itself. Its buttons are pressed with the mouse and give the keyboard back.
 */
import { useEffect, useRef, useState } from 'react'
import type { AttachNote } from '@shared/ipc'

const NOTE_MS = 8_000

export interface DropSay extends AttachNote { n: number; say: string }

function Note({ note, of, onAnswer, onGone }: { note: DropSay; of: number; onAnswer: (what: 'add' | 'cancel') => void; onGone: () => void }) {
  const gone = useRef(onGone)
  gone.current = onGone
  useEffect(() => {
    if (note.ask) return
    const t = setTimeout(() => gone.current(), NOTE_MS)
    return () => clearTimeout(t)
  }, [note.n, note.ask])
  return (
    <div className="drop-line" role="status">
      <span className="drop-line-say" title={note.say}>{note.say}</span>
      {of > 1 ? <span className="drop-line-n silk">1 OF {of}</span> : null}
      {note.ask ? (
        <span className="drop-note-acts">
          {note.ask === 'add' ? <button type="button" className="railbtn primary" onClick={() => onAnswer('add')}>ADD NOW</button> : null}
          <button type="button" className="railbtn" onClick={() => onAnswer('cancel')}>DON'T ADD</button>
        </span>
      ) : null}
    </div>
  )
}

/** Which one stands: what just went wrong first, since it goes by itself; then the pane on the stage's; then the oldest. */
export function noteShown(notes: readonly DropSay[], active: string | null): DropSay | null {
  return notes.filter((x) => !x.ask).at(-1) ?? notes.find((x) => x.pane === active) ?? notes[0] ?? null
}

export function DropNotes({ notes, active, onAnswer, onGone }: { notes: DropSay[]; active: string | null; onAnswer: (pane: string, what: 'add' | 'cancel') => void; onGone: (pane: string) => void }) {
  const x = noteShown(notes, active)
  return x && <Note key={x.pane} note={x} of={notes.length} onAnswer={(what) => onAnswer(x.pane, what)} onGone={() => onGone(x.pane)} />
}

/** The notes main sends, the newest of each pane. '' is a drop that had no pane. */
export function useDropNotes() {
  const [notes, setNotes] = useState<DropSay[]>([])
  const n = useRef(0)
  const drop = (pane: string) => setNotes((was) => was.filter((x) => x.pane !== pane))
  const put = ({ pane, say, ask }: AttachNote) => {
    if (say === null) return drop(pane)
    const next: DropSay = { pane, say, n: ++n.current, ...(ask ? { ask } : {}) }
    setNotes((was) => (was.some((x) => x.pane === pane) ? was.map((x) => (x.pane === pane ? next : x)) : [...was, next]))
  }
  useEffect(() => window.harnes.onAttachNote(put), [])
  return { notes, tell: (say: string) => put({ pane: '', say }), drop }
}

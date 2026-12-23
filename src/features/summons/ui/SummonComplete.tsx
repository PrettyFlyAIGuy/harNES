/**
 * SUMMON COMPLETE: the beat after the rite, on the pane that called.
 *
 * The owner summoned Codex, watched a second pane open, and then sat looking at
 * it: nothing said the summon had worked, what the new pane was for, or what to
 * do next (live test 2026-12-04, issue 7). The rite is the summoning; this is
 * the part of the scene where the game tells you who joined and hands control
 * back. One box, once per summon, over the top of the calling pane's terminal:
 *
 *   [mark] SUMMON COMPLETE                      ✕
 *          CODEX JOINED THE PARTY!
 *          Codex will review Claude's work independently. Write a TASK and a
 *          CHECK in the quest log, then START. ⌘L sends Claude's last reply
 *          to Codex.
 *          ▮▮▮▮▮▮▮▯▯▯  (the time it has left, drawn as cells)
 *
 * NEVER IN THE TERMINAL. It is drawn over the pane, not typed into it: writing
 * guidance into a terminal is writing into the agent's input.
 *
 * IT DOES NOT TAKE THE KEYBOARD. Nothing in it is focused on arrival, so the
 * keys stay with the terminal you were typing in. It goes by itself
 * after SUMMONED_MS, waits while the pointer is on it, and goes at once on ✕
 * or a click anywhere on it.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HarnessMark } from '../../../renderer/components/HarnessMark'
import { CmdKey } from '../../../renderer/components/CmdKey'
import { SUMMONED_MS, summonedWords } from '../core'
import type { Handoff } from '../watch'
import { sigilClass } from './Summon'

/** How many cells the countdown has. Ten reads at a glance and matches CTX's grain. */
const CELLS = 10
/** The fade at the end, inside SUMMONED_MS. */
const FADE_MS = 500

/** Cells still lit with `left` ms to go. Whole cells only, like every gauge here. */
export function cellsLeft(left: number, total = SUMMONED_MS, cells = CELLS): number {
  if (left <= 0) return 0
  return Math.max(0, Math.min(cells, Math.ceil((left / total) * cells)))
}

/** The line with ⌘ drawn rather than typed, as every chord in the app is. See CmdKey. */
function withCmd(line: string) {
  const parts = line.split('⌘')
  return parts.map((p, i) => (
    <span key={i}>
      {i > 0 ? <CmdKey /> : null}
      {p}
    </span>
  ))
}

export function SummonComplete({
  paneId, label, qaAgent, dev, qa, still = false, onDone, handoff,
}: {
  /** The pane that called the summon; the box sits over it. */
  paneId: string
  /** The duo's letter, for its colour. */
  label: string
  /** The summoned agent, for its mark. */
  qaAgent: string
  /** The agents' names as people say them: Claude, Codex. */
  dev: string
  qa: string
  /** ANIMATIONS off: it appears and goes without opening or fading. */
  handoff?: Handoff
  still?: boolean
  onDone: () => void
}) {
  const words = summonedWords(dev, qa)
  if (handoff) {
    const next = handoff.stage === 'prompt' ? 'Send your first prompt to ' + dev + '. '
      : handoff.stage === 'reply' ? 'Waiting for ' + dev + ' to finish. ' : ''
    words.line = next + (handoff.mode === 'review'
      ? qa + ' checks one reply. See the result in the Quest Log.'
      : qa + ' reviews completed replies. Edit the brief or stop watching in the Quest Log.')
  }
  const [left, setLeft] = useState(SUMMONED_MS)
  const hover = useRef(false)
  const done = useRef(onDone)
  done.current = onDone

  // A clock that only runs while the pointer is away. Read through refs, so a
  // board that re-renders every snapshot cannot restart it (see SummonRite).
  useEffect(() => {
    let last = performance.now()
    const id = setInterval(() => {
      const now = performance.now()
      const dt = now - last
      last = now
      if (hover.current) return
      setLeft((l) => {
        const next = l - dt
        if (next <= 0) {
          clearInterval(id)
          queueMicrotask(() => done.current())
        }
        return Math.max(0, next)
      })
    }, 100)
    return () => clearInterval(id)
  }, [])

  /**
   * OVER THE CALLING PANE. The overlay slot is the whole board; the box takes
   * the calling pane's cell (StageArea marks it `data-stage-pane`; the rail's cards use `data-pane`), centred near its
   * top, clear of the agent's input at the bottom. Re-measured each tick: the
   * partner joining the stage moves the pane.
   */
  const ref = useRef<HTMLDivElement | null>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const host = el?.offsetParent as HTMLElement | null
    const cell = host?.querySelector<HTMLElement>(`[data-stage-pane="${CSS.escape(paneId)}"]`) ?? host?.querySelector<HTMLElement>('.stage-col') ?? null
    if (!el || !host || !cell) return
    const h = host.getBoundingClientRect()
    const c = cell.getBoundingClientRect()
    const next = { left: c.left - h.left, top: c.top - h.top, width: c.width }
    setBox((b) => (b && b.left === next.left && b.top === next.top && b.width === next.width ? b : next))
  }, [left, paneId])

  const lit = cellsLeft(left)
  const fading = left <= FADE_MS

  return (
    <div
      ref={ref}
      className="sm-done-lane"
      style={box ? { left: box.left, top: box.top, width: box.width } : undefined}
    >
      <div
        className={`sm-done ${sigilClass(label)}${still ? ' still' : ''}${fading && !still ? ' fading' : ''}`}
        role="status"
        aria-live="polite"
        onMouseEnter={() => { hover.current = true }}
        onMouseLeave={() => { hover.current = false }}
        // Never takes focus: a press here must leave the keys in the terminal.
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => done.current()}
        title="Click to close"
      >
        <span className="sm-done-mark" aria-hidden="true"><HarnessMark agentId={qaAgent} size={28} /></span>
        <span className="sm-done-text">
          <span className="sm-done-title silk">{words.title}</span>
          <span className="sm-done-joined">{words.joined}</span>
          <span className="sm-done-line">{withCmd(words.line)}</span>
          <span className="sm-done-clock" aria-hidden="true">
            {Array.from({ length: CELLS }, (_, i) => <span key={i} className={i < lit ? 'on' : ''} />)}
          </span>
        </span>
        <button
          type="button"
          className="sm-done-x"
          aria-label="Close"
          tabIndex={-1}
          onClick={(e) => { e.stopPropagation(); done.current() }}
        >
          ✕
        </button>
      </div>
    </div>
  )
}

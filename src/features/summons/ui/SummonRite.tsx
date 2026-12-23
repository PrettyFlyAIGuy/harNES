/**
 * The summoning: the moment between asking for a second agent and getting one.
 *
 * WHY THIS EXISTS AT ALL. Calling a partner onto a task takes a second or two -
 * a process spawns, a transcript appears, a pane joins the stage - and without
 * anything in that gap the strongest verb in the app is a button that dims and
 * then, later, a second window. The gap is already there. This spends it.
 *
 * It is also the one place the metaphor cashes out. Everything else in harNES
 * borrows the era's LOOK; a summon in these games is a held, deliberate
 * interruption, and copying only the pixels while skipping the pause would be
 * taking the costume and leaving the performance.
 *
 * TWO BEATS, drawn straight over the stage:
 *
 *   1. THE SIGIL DRAWS. A ring of marks appears one at a time, anticlockwise,
 *      in the summon's own violet. Drawn as steps rather than a spin: this
 *      machine has no rotation, and a CSS transform would be the one smooth
 *      thing on a screen made of hard pixels.
 *   2. THE MARK LANDS, big, in the summoned agent's own colour, with its name
 *      under it. Then the rite ends and the pane is there.
 *
 * NO GROUND, NO FLASH. It used to cut the whole board to a dim
 * ground and then flash two frames of solid text colour between the beats.
 * On screen that was a light-grey flash of the whole window (the
 * flash beat painted the board in --hn-text), and then the ring sitting in an
 * opaque black box in the middle of the pane (the beat's class collided with
 * .rite-mark; see the render below). The ring, the mark and the name are
 * enough.
 *
 * A CEILING, NOT A SCHEDULE. The rite runs to its own length and then gets out
 * of the way, whether or not the console is ready - a flourish that can hold
 * the interface open on a slow spawn has stopped being a flourish. If the pane
 * arrives first it simply appears behind the last beat.
 *
 * OFF WITH ANIMATIONS OFF, and skipped entirely for reduced motion (see the
 * stylesheet): the summon still happens, it just happens quietly.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { HarnessMark } from '../../../renderer/components/HarnessMark'
import { getAdapter } from '../../../agents'

/** Frame boundaries, in ms from the start. The last one is the whole length. */
export const RITE = { sigil: 0, mark: 560, done: 1500 } as const

/** How many marks the ring has. Twelve reads as a circle and divides evenly. */
const RUNES = 12

/**
 * Which beat a rite is on at `t` milliseconds. Pure, so the sequence can be
 * asserted without rendering anything - the timings ARE the design here, and a
 * beat that silently moved would be invisible in a screenshot.
 */
export function beatAt(t: number): 'sigil' | 'mark' | 'done' {
  if (t >= RITE.done) return 'done'
  if (t >= RITE.mark) return 'mark'
  return 'sigil'
}

/** How many of the ring's marks are lit at `t`. Whole marks only, never a part. */
export function runesLit(t: number, runes = RUNES): number {
  if (t <= 0) return 0
  const filled = Math.floor((t / RITE.mark) * runes)
  return Math.max(0, Math.min(runes, filled))
}

export function SummonRite({ agentId, onDone }: { agentId: string; onDone: () => void }) {
  const [t, setT] = useState(0)
  /**
   * THE CLOCK STARTS ONCE. It was keyed on `onDone`, which the app passes as a
   * new function on every render - and the app renders on every snapshot,
   * several times a second on a busy board. Each one restarted the rite from
   * zero, so on a real board it never reached its end: the ring drew, reset
   * and drew again over a hidden board for as long as anything was happening.
   * A board of eight quiet panes renders rarely enough that it finished, which
   * is why it passed every test run. The latest callback is read through a ref
   * instead, so nothing the parent does can move the clock.
   */
  const done = useRef(onDone)
  done.current = onDone

  useEffect(() => {
    const started = performance.now()
    // A frame clock rather than a chain of timeouts: one source of truth for
    // "how far in are we", so every beat reads the same number and a dropped
    // frame cannot leave two of them disagreeing.
    const id = setInterval(() => {
      const now = performance.now() - started
      setT(now)
      if (now >= RITE.done) {
        clearInterval(id)
        done.current()
      }
    }, 40)
    return () => clearInterval(id)
  }, [])

  /**
   * OVER THE STAGE. The overlay slot is the whole board (.body, rails and
   * all); the rite belongs on the pane, so it takes the stage column's box
   * inside it. Read on every tick: the new pane joining the stage can move it.
   * Outside the app (a test) it keeps inset: 0.
   */
  const ref = useRef<HTMLDivElement | null>(null)
  const [box, setBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    const host = el?.offsetParent as HTMLElement | null
    const col = host?.querySelector<HTMLElement>('.stage-col') ?? null
    if (!el || !host || !col) return
    const h = host.getBoundingClientRect()
    const c = col.getBoundingClientRect()
    const next = { left: c.left - h.left, top: c.top - h.top, width: c.width, height: c.height }
    setBox((b) => (b && b.left === next.left && b.top === next.top && b.width === next.width && b.height === next.height ? b : next))
  }, [t])

  const beat = beatAt(t)
  const lit = runesLit(t)
  const adapter = getAdapter(agentId)

  return (
    <div
      ref={ref}
      // THE BEAT IS AN ATTRIBUTE, NOT A CLASS. It was `rite-${beat}`, and on
      // the mark beat that made the rite itself `.rite-mark` - the rule that
      // centres the agent's mark: left/top 50% and translate(-50%, -50%). The
      // whole rite, ground and all, shrank to half the board and sat in its
      // middle: the black box behind the ring in a screen recording.
      className="rite"
      data-beat={beat}
      style={box ? { left: box.left, top: box.top, width: box.width, height: box.height, right: 'auto', bottom: 'auto' } : undefined}
      aria-live="polite"
      aria-label={`Summoning ${adapter.label}`}
    >
      <div className="rite-ring">
        {Array.from({ length: RUNES }, (_, i) => {
          // Anticlockwise from the top, so the ring closes at the top - which is
          // where the eye already is, waiting for the thing being summoned.
          const angle = -90 - (360 / RUNES) * i
          const rad = (angle * Math.PI) / 180
          return (
            <span
              key={i}
              className={`rite-rune ${i < lit ? 'on' : ''}`}
              style={{
                left: `calc(50% + ${Math.round(Math.cos(rad) * 96)}px)`,
                top: `calc(50% + ${Math.round(Math.sin(rad) * 96)}px)`,
              }}
            />
          )
        })}
        {beat === 'mark' && (
          <div className="rite-mark">
            <HarnessMark agentId={agentId} size={76} />
          </div>
        )}
      </div>
      {beat === 'mark' && (
        <div className="rite-name silk">{adapter.label.toUpperCase()}</div>
      )}
    </div>
  )
}

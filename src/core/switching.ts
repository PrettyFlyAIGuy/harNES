/**
 * Switching panes: which ones are still starting, and how long a click takes
 * to reach the screen.
 *
 * Both exist because "I clicked a card and nothing happened for a second" has
 * two very different causes that look identical from the chair. A pane parked
 * on STANDBY has to start its agent when you open it - seconds, by design, and
 * longer on a busy machine - while a pane that is already running should be on
 * screen within a frame or two. The STARTING plate says which one you are
 * looking at; the timing line in the run log says which one it actually was.
 *
 * Pure: the renderer supplies the snapshots, the clock and the frames.
 */

interface PaneLike {
  id: string
  /** Parked: on the board, process not started. See core/standby. */
  standby?: boolean
}

/**
 * The panes that just began starting: woken from STANDBY, or newly on the
 * board, and running now.
 *
 * NOTHING ON THE FIRST SNAPSHOT. A renderer that has just loaded cannot tell a
 * pane that is starting from one that has been running for an hour and is
 * simply quiet, and a STARTING plate stuck over a live console - until it
 * happened to print - would be worse than no plate. Only a change this
 * renderer saw happen counts.
 */
export function newlyStarting(prev: readonly PaneLike[] | null, next: readonly PaneLike[]): string[] {
  if (!prev) return []
  const before = new Map(prev.map((p) => [p.id, p]))
  return next
    .filter((p) => !p.standby)
    .filter((p) => {
      const was = before.get(p.id)
      return !was || was.standby === true
    })
    .map((p) => p.id)
}

/** How long a STARTING plate may stand with no output, before it gives up. */
export const STARTING_MAX_MS = 45_000

/** One switch, from the click to the screen. A line in the run log. */
export interface SwitchTiming {
  pane: string
  /** `starting`: the pane was parked or new, so first output is the moment that counts. */
  kind: 'running' | 'starting'
  /** Click to the snapshot that names it active - the IPC round trip and main's work. */
  snapshotMs: number | null
  /** Click to the first frame painted after the stage was rebuilt for it. */
  paintMs: number | null
  /**
   * Click to the first TEXT on screen - not the first byte, which is usually
   * an invisible terminal setup sequence. Starting panes only.
   */
  firstTextMs: number | null
  /** False when the switch was abandoned: another click, or the time limit. */
  complete: boolean
}

/** A switch that has not finished in this long is reported as it stands. */
export const SWITCH_TIMEOUT_MS = 30_000

/**
 * The stopwatch. One switch at a time - a second click ends the first, which
 * is reported incomplete rather than dropped, because "clicked again before it
 * appeared" is exactly what a slow switch looks like.
 */
export class SwitchClock {
  private cur: {
    pane: string
    kind: SwitchTiming['kind']
    t0: number
    snapshot: number | null
    paint: number | null
    output: number | null
  } | null = null

  constructor(private readonly now: () => number) {}

  private report(complete: boolean): SwitchTiming | null {
    const c = this.cur
    if (!c) return null
    this.cur = null
    const ms = (t: number | null) => (t === null ? null : Math.round(t - c.t0))
    return {
      pane: c.pane,
      kind: c.kind,
      snapshotMs: ms(c.snapshot),
      paintMs: ms(c.paint),
      firstTextMs: ms(c.output),
      complete,
    }
  }

  /** A switch begins. Returns the one it cut short, if any. */
  click(pane: string, starting: boolean): SwitchTiming | null {
    const cut = this.report(false)
    this.cur = { pane, kind: starting ? 'starting' : 'running', t0: this.now(), snapshot: null, paint: null, output: null }
    return cut
  }

  /** A snapshot arrived naming this pane as the active one. */
  snapshot(activeId: string | null): void {
    if (this.cur && this.cur.snapshot === null && activeId === this.cur.pane) this.cur.snapshot = this.now()
  }

  /**
   * The first frame after the stage was rebuilt for it. Finishes a running
   * pane's switch; a starting pane waits for its first output as well.
   */
  painted(pane: string): SwitchTiming | null {
    const c = this.cur
    if (!c || c.pane !== pane || c.snapshot === null || c.paint !== null) return null
    c.paint = this.now()
    if (c.kind === 'running' || c.output !== null) return this.report(true)
    return null
  }

  /** Text appeared on the pane. Finishes a starting pane's switch once it has painted. */
  output(pane: string): SwitchTiming | null {
    const c = this.cur
    if (!c || c.pane !== pane || c.kind !== 'starting' || c.output !== null) return null
    c.output = this.now()
    return c.paint !== null ? this.report(true) : null
  }

  /** Give up on a switch that never finished. */
  expire(): SwitchTiming | null {
    if (this.cur && this.now() - this.cur.t0 >= SWITCH_TIMEOUT_MS) return this.report(false)
    return null
  }

  /** The pane being switched to, while a switch is in progress. */
  pending(): string | null {
    return this.cur?.pane ?? null
  }
}

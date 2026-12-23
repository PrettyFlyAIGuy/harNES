/**
 * OUTPUT FLOW CONTROL. A pane may print faster than the window can parse. The main
 * buffer is bounded, but what has already crossed to the window is not, so a stalled
 * window could queue without limit. Counting what was sent against what the window
 * says it has parsed gives the same answer a real terminal gives: when it falls behind,
 * the program printing waits. Nothing is dropped, because dropped terminal bytes corrupt
 * the screen.
 */

export const FLOW_HIGH = 2 * 1024 * 1024
export const FLOW_LOW = 512 * 1024
/** How much the window parses between saying so: often enough, but not per chunk. */
export const FLOW_ACK_EVERY = 128 * 1024

export type FlowChange = 'pause' | 'resume' | null

export class OutputFlow {
  private outstanding = 0
  private paused = false

  constructor(private readonly high = FLOW_HIGH, private readonly low = FLOW_LOW) {}

  sent(n: number): FlowChange {
    this.outstanding += n
    if (this.paused || this.outstanding < this.high) return null
    this.paused = true
    return 'pause'
  }

  acked(n: number): FlowChange {
    this.outstanding = Math.max(0, this.outstanding - n)
    if (!this.paused || this.outstanding > this.low) return null
    this.paused = false
    return 'resume'
  }

  /** The window is gone or starting over, so nothing it owed will ever be said. */
  reset(): FlowChange {
    const was = this.paused
    this.outstanding = 0
    this.paused = false
    return was ? 'resume' : null
  }
}

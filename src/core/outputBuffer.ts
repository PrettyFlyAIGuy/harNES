/**
 * PTY output coalescing.
 *
 * A PTY emits many small chunks; writing each one straight to xterm is what makes a
 * terminal crawl. We buffer, then drain once per frame.
 *
 * The cap is not an optimisation - it is a survival mechanism. An earlier tool once grew a 204GB
 * heap because its drain was scheduled with requestAnimationFrame alone,
 * and RAF stops firing in a hidden window while the PTY keeps producing. Two
 * defences, both required:
 *
 *   1. A hard byte cap with oldest-first eviction, so an undrained buffer is bounded
 *      no matter what.
 *   2. A setTimeout fallback alongside RAF in the scheduler (see main/pty.ts), so a
 *      hidden window still drains.
 */

/** Bytes to retain before evicting the oldest chunk. */
export const MAX_PENDING_BYTES = 256 * 1024

export class OutputBuffer {
  private chunks: string[] = []
  private bytes = 0
  private dropped = 0

  constructor(private readonly maxBytes: number = MAX_PENDING_BYTES) {}

  /** Queue a chunk, evicting the oldest until the buffer fits. */
  push(chunk: string): void {
    if (typeof chunk !== 'string' || chunk.length === 0) return
    this.chunks.push(chunk)
    this.bytes += chunk.length

    while (this.bytes > this.maxBytes && this.chunks.length > 0) {
      const evicted = this.chunks.shift()!
      this.bytes -= evicted.length
      this.dropped += evicted.length
    }
  }

  /**
   * Take everything pending as ONE string and reset.
   *
   * Callers must write the result in a single call - draining into a loop of writes
   * is the cost this class exists to avoid.
   */
  drain(): string {
    if (this.chunks.length === 0) return ''
    const out = this.chunks.join('')
    this.chunks = []
    this.bytes = 0
    return out
  }

  get pendingBytes(): number {
    return this.bytes
  }

  get isEmpty(): boolean {
    return this.chunks.length === 0
  }

  /** Bytes lost to eviction. Non-zero means the renderer fell behind; worth logging. */
  get droppedBytes(): number {
    return this.dropped
  }

  clear(): void {
    this.chunks = []
    this.bytes = 0
  }
}

/**
 * Is this PTY output an echo of what the user just typed?
 *
 * Status detection must ignore echo or typing into an idle pane makes it look busy.
 * We compare against recently sent input rather than guessing from content.
 */
export class EchoTracker {
  private pending: { text: string; at: number }[] = []

  constructor(private readonly windowMs = 200) {}

  /** Record keystrokes sent to the PTY. */
  onInput(text: string, now: number): void {
    if (typeof text !== 'string' || text.length === 0) return
    this.pending.push({ text, at: now })
  }

  /**
   * True when `chunk` looks like the echo of recent input.
   *
   * Deliberately conservative: only very recent, and only when the output actually
   * contains what was typed. Mistaking real output for echo would hide genuine work.
   */
  isEcho(chunk: string, now: number): boolean {
    this.expire(now)
    if (this.pending.length === 0) return false
    if (typeof chunk !== 'string' || chunk.length === 0) return false
    for (const p of this.pending) {
      if (p.text.length > 0 && chunk.includes(p.text)) return true
    }
    return false
  }

  private expire(now: number): void {
    this.pending = this.pending.filter((p) => now - p.at <= this.windowMs)
  }

  get pendingCount(): number {
    return this.pending.length
  }
}

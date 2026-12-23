/**
 * HOW WIDE A PANE'S PROCESS STARTS. Every process began at 120 columns and was
 * told the pane's own a moment later. A shell has drawn its first prompt by
 * then: zsh marks where the last line ended with a "%", spaces to the end of the
 * row and a way back over it, and in a narrower pane those spaces wrapped and
 * the "%" stayed, on a line of its own above the prompt.
 *
 * The window is the one that measures. What it last said is kept here:
 *  - A new pane takes the active one's place on the stage (core/stage), so it
 *    starts at that one's size, at once. The window draws its first output at the
 *    same size, by the same rule (renderer Stage ensureTerminal).
 *  - Where that is no answer, the first pane or a split that moves, the pane is
 *    put on the stage first and its own size waited for, START_WAIT_MS at most.
 */

export interface PaneSize { cols: number; rows: number }

/** The longest a start waits to be measured. Then it starts as it always did, and is told its size later. */
export const START_WAIT_MS = 250

export interface PaneSizes {
  /** The window measured this pane. */
  note(id: string, cols: number, rows: number): void
  forget(id: string): void
  of(id: string | null): PaneSize | null
  /** This pane's size, once the window says it; null when it has not within `ms`. */
  wait(id: string, ms?: number): Promise<PaneSize | null>
}

export function createPaneSizes(): PaneSizes {
  const known = new Map<string, PaneSize>()
  const waiting = new Map<string, Set<() => void>>()
  const of = (id: string | null): PaneSize | null => (id === null ? null : known.get(id) ?? null)
  return {
    of,
    note(id, cols, rows) {
      // As pty.resizePty: a pane not laid out yet has no size.
      if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return
      known.set(id, { cols: Math.trunc(cols), rows: Math.trunc(rows) })
      for (const tell of waiting.get(id) ?? []) tell()
    },
    forget: (id) => { known.delete(id) },
    wait(id, ms = START_WAIT_MS) {
      const now = of(id)
      if (now) return Promise.resolve(now)
      return new Promise((resolve) => {
        const all = waiting.get(id) ?? new Set()
        const done = (): void => {
          clearTimeout(timer)
          all.delete(done)
          if (all.size === 0) waiting.delete(id)
          resolve(of(id))
        }
        const timer = setTimeout(done, ms)
        waiting.set(id, all.add(done))
      })
    },
  }
}

/**
 * A PAGE THAT WAS LOADED AGAIN HAS EMPTY TERMINALS: the screens live in the page. It tells each pane the size
 * that pane had already, macOS passes on no unchanged size, and an idle agent draws nothing: its pane stayed black. So the
 * first time the new page measures such a pane, its agent is told one column less and, a moment later, its size, and draws
 * itself anew. Sizes only: no key and no text goes to anybody. Agents only: a shell, or a build running in one, cannot draw
 * again what it printed, and a shell told a new size may print its prompt twice.
 */

/** Between the two sizes: told both at once, a program sees only the second, which is the one it had. */
export const REDRAW_MS = 150

export interface Redraw {
  /** The page went or starts over: these panes had printed on it. At a normal start there are none. */
  pageGone(ids: Iterable<string>): void
  /** The page measured this pane. */
  resize(id: string, cols: number, rows: number): void
  forget(id: string): void
}

export function createRedraw(deps: { tell(id: string, cols: number, rows: number): void; /** An agent runs in it. */ lives(id: string): boolean }): Redraw {
  const owed = new Set<string>()
  const under = new Map<string, { cols: number; rows: number; timer: ReturnType<typeof setTimeout> }>()
  const forget = (id: string): void => {
    owed.delete(id)
    clearTimeout(under.get(id)?.timer)
    under.delete(id)
  }
  return {
    pageGone(ids) { for (const id of ids) owed.add(id) },
    forget,
    resize(id, cols, rows) {
      const now = under.get(id)
      // Measured again in between: that is the size it gets.
      if (now) return void Object.assign(now, { cols, rows })
      // Not laid out yet: no size, and still owed.
      if (!owed.has(id) || !(cols >= 2 && rows >= 1)) return deps.tell(id, cols, rows)
      owed.delete(id)
      if (!deps.lives(id)) return deps.tell(id, cols, rows)
      const timer = setTimeout(() => {
        const last = under.get(id)!
        under.delete(id)
        deps.tell(id, last.cols, last.rows)
      }, REDRAW_MS)
      under.set(id, { cols, rows, timer })
      deps.tell(id, Math.trunc(cols) - 1, rows)
    },
  }
}

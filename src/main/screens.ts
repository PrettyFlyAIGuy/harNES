/**
 * WHICH PANES' SCREENS MAIN CAN SEE RIGHT NOW.
 *
 * Only the window holds a rendered screen; main has the last picture it was
 * sent (pane.buffer). That picture goes stale without a word when the window
 * is gone, still loading, crashed or hung, and anything that types into a pane
 * reads it first: an old "empty prompt box" over a permission prompt would let
 * an Enter answer the prompt. So a screen counts as seen only once this window
 * has reported it, and only while it keeps up with what the pane prints.
 */

/** Output the window has not answered with a picture for this long: the picture is old. */
export const SCREEN_LAG_MS = 500

export interface Screens {
  /** Output is going to the window (or had none to go to). Answers its number, which goes with it. */
  printed(id: string, now: number): number
  /** The window reported this pane's screen. `upTo`: the number of the last output in the picture; absent, none was parsed since it loaded. */
  reported(id: string, upTo?: number): void
  /** The window went, crashed or is starting over: nothing it showed counts. */
  reset(): void
  forget(id: string): void
  live(id: string, now: number): boolean
  /** The picture is of all the pane has printed so far. */
  current(id: string): boolean
  /** How many times it has printed: goes up, never down. */
  prints(id: string): number
}

export function createScreens(): Screens {
  const seen = new Set<string>()
  /** The first output not yet followed by a report. */
  const owed = new Map<string, number>()
  const prints = new Map<string, number>()
  /** Reported while something was still on its way there: the picture is recent and not whole. */
  const behind = new Set<string>()
  return {
    printed(id, now) {
      prints.set(id, (prints.get(id) ?? 0) + 1)
      if (!owed.has(id)) owed.set(id, now)
      return prints.get(id)!
    },
    reported(id, upTo) {
      seen.add(id)
      owed.delete(id)
      if (upTo !== undefined && upTo !== (prints.get(id) ?? 0)) behind.add(id)
      else behind.delete(id)
    },
    reset() {
      seen.clear()
      behind.clear()
      owed.clear()
    },
    forget(id) {
      seen.delete(id)
      behind.delete(id)
      owed.delete(id)
      prints.delete(id)
    },
    prints: (id) => prints.get(id) ?? 0,
    current: (id) => seen.has(id) && !owed.has(id) && !behind.has(id),
    live: (id, now) => seen.has(id) && now - (owed.get(id) ?? now) <= SCREEN_LAG_MS,
  }
}

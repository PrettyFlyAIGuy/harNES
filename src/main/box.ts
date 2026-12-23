/**
 * WHOSE IS WHAT STANDS IN A PROMPT BOX? Claude Code writes a suggestion into an
 * idle one, and on the screen it is text like any other. It is nobody's when no
 * key and no paste, the owner's or harNES's, has gone into the pane since main
 * saw its box empty.
 *
 * SEEN EMPTY, not "a Return was sent": a Return may answer a question over a
 * half-written line, pick a file's name, or begin a new line. And only
 * SETTLE_MS after the last key, which may not have been drawn yet.
 */

import { composerState } from '@core/composer'

export const SETTLE_MS = 2_000

export interface Boxes {
  /** The window reported this screen. */
  shown(id: string, agentId: string, screen: string, wroteAt: number | null, now: number): void
  /** harNES pasted a line of its own there (true), or pressed its Return (false). */
  own(id: string, inBox: boolean, now: number): void
  /** Its own line was put there, and the box has not been seen empty since. */
  holdsOwn(id: string): boolean
  /** What is in it now, nobody put there. `wroteAt`: when a key or a paste last went in. */
  nobodys(id: string, wroteAt: number | null): boolean
  forget(id: string): void
}

export function createBoxes(): Boxes {
  /** When each was last seen empty. */
  const empty = new Map<string, number>()
  /** When harNES's own line went in and got no Return. */
  const mine = new Map<string, number>()
  return {
    shown(id, agentId, screen, wroteAt, now) {
      if (wroteAt !== null && now - wroteAt < SETTLE_MS) return
      if (composerState(agentId, screen) !== 'empty') return
      empty.set(id, now)
      mine.delete(id)
    },
    own(id, inBox, now) {
      if (inBox) mine.set(id, now)
      else mine.delete(id)
    },
    holdsOwn: (id) => mine.has(id),
    nobodys: (id, wroteAt) => empty.has(id) && (wroteAt === null || wroteAt < empty.get(id)!),
    forget: (id) => {
      empty.delete(id)
      mine.delete(id)
    },
  }
}

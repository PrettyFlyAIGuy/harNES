/**
 * WHERE A FILE GOES WHEN IT IS LET GO, decided from where the pointer is. The
 * hint asks the same thing the drop does, so what it names is what happens.
 *
 * Every spot in the window has an answer: the pane under the pointer, the pane
 * whose card is under it, otherwise the pane on the stage nearest to it. Letting
 * go a little early, over the party list or the top bar, used to be refused.
 */

export interface Box { left: number; top: number; right: number; bottom: number }

export type DropTarget =
  | { kind: 'pane'; id: string; via: 'pane' | 'card' | 'near' }
  /** Nothing on the stage: a folder dropped there is a project to open. */
  | { kind: 'folder' }
  /** A screen covers the board, so no pane can be aimed at. */
  | { kind: 'covered' }

export interface DropScene {
  /** One of harNES's screens or questions is up. */
  covered: boolean
  /** The pane on the stage under the pointer, and the pane whose card is. */
  stage: string | null
  card: string | null
  /** The panes on the stage, the active one first. */
  boxes: ReadonlyArray<{ id: string; box: Box }>
  /** The active pane. It takes the file where the stage has none to show: the stage has stopped (components/Part). */
  active: string | null
  /** Panes there are. A card of one that has closed is no target. */
  has(id: string): boolean
}

/** How far a point is from a box; 0 inside it. */
export function distance(x: number, y: number, b: Box): number {
  return Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom))
}

export function dropTarget(x: number, y: number, s: DropScene): DropTarget {
  if (s.covered) return { kind: 'covered' }
  if (s.stage && s.has(s.stage)) return { kind: 'pane', id: s.stage, via: 'pane' }
  if (s.card && s.has(s.card)) return { kind: 'pane', id: s.card, via: 'card' }
  let best: { id: string; far: number } | null = null
  for (const { id, box } of s.boxes) {
    const far = distance(x, y, box)
    if (s.has(id) && (!best || far < best.far)) best = { id, far }
  }
  const id = best?.id ?? (s.active && s.has(s.active) ? s.active : null)
  return id ? { kind: 'pane', id, via: 'near' } : { kind: 'folder' }
}

/**
 * What to answer the program the file comes from. It allows only some of these,
 * and answering another is a refusal: the file flies back. Never `move`, which
 * tells the other program it may delete its own copy.
 */
export function dropEffect(allowed: string): 'copy' | 'link' | 'none' {
  if (/^(all|uninitialized|copy)/i.test(allowed)) return 'copy'
  return /link/i.test(allowed) ? 'link' : 'none'
}

export const dropHint = (t: DropTarget, name: string, effect: 'copy' | 'link' | 'none' = 'copy'): string => {
  if (effect === 'none') return 'LET GO OF ⌘ TO DROP THIS'
  if (t.kind === 'covered') return 'CLOSE THIS SCREEN TO DROP A FILE'
  return t.kind === 'folder' ? 'DROP TO OPEN A PANE HERE' : `DROP INTO ${name}`
}

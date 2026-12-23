/**
 * WHAT DID NOT CHANGE KEEPS ITS OBJECT. A snapshot crosses from main as a fresh copy,
 * so everything in it is new by identity even when one pane moved. Handing the old
 * object back wherever nothing changed is what lets the window redraw only what did.
 */

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

function keepItems<T extends { id: string }>(prev: readonly T[], next: readonly T[]): T[] {
  const old = new Map(prev.map((p) => [p.id, p]))
  return next.map((n) => {
    const was = old.get(n.id)
    return was && same(was, n) ? was : n
  })
}

export function keepUnchanged<S extends {
  sessions: Array<{ id: string }>
  terminals: Array<{ id: string }>
  settings: unknown
}>(prev: S, next: S): S {
  return {
    ...next,
    sessions: keepItems(prev.sessions, next.sessions),
    terminals: keepItems(prev.terminals, next.terminals),
    settings: same(prev.settings, next.settings) ? prev.settings : next.settings,
  }
}

/** True the first time and whenever the text differs from the last. For not resending a board. */
export function createChangeGate(): { changed(text: string): boolean; reset(): void } {
  let last: string | null = null
  return {
    changed(text) {
      if (text === last) return false
      last = text
      return true
    },
    reset() { last = null },
  }
}

/** What a rail card's look depends on. Functions are left out: see SessionCard. */
export interface CardFacts {
  s: { id: string }
  activeId: string | null
  expandedBand: boolean
  lungingHere: string
  dragging: boolean
  editing: boolean
  settings: unknown
  now: number
  alwaysDraw: boolean
  featureStamp: string
  /** A feature's line for the card, which can change while the session does not. */
  topic?: string | null
  /** Picked out on the rail (several cards at once), by a feature. */
  selected?: boolean
  /** What it prints for being in NEEDS YOU (why, helpers), or ''. */
  look?: string
}

export function sameCard(a: CardFacts, b: CardFacts): boolean {
  if (a.alwaysDraw || b.alwaysDraw) return false
  // The focus only matters to the cards it arrives at or leaves.
  if ((a.activeId === a.s.id) !== (b.activeId === b.s.id)) return false
  return a.s === b.s && a.expandedBand === b.expandedBand && a.lungingHere === b.lungingHere
    && a.dragging === b.dragging && a.editing === b.editing
    && a.settings === b.settings && a.now === b.now && a.featureStamp === b.featureStamp
    && (a.topic ?? null) === (b.topic ?? null) && (a.selected ?? false) === (b.selected ?? false)
    && (a.look ?? '') === (b.look ?? '')
}

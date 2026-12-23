/**
 * THE TOOLTIP'S WORDS AND PLACE (renderer/components/Tips draws it). Pure.
 *
 * What a title attribute says becomes lines; a first line of one to three words
 * in capitals is a heading in the pixel face; a shortcut in it is a key, drawn
 * as keys are everywhere else.
 */

export type TipPart = string | { key: string }
export interface TipText {
  label: string | null
  /** The thing's own shortcut, given in brackets at a line's end: it stands apart, at the right of the first line. */
  key: string | null
  lines: TipPart[][]
}

/** ⇧⌘N, ⌃TAB, ⌘1-6, ⌘[ : modifiers and the key they go with. A lone key only counts in brackets: (P), (esc). */
const KEY = /\(((?:[⌃⌥⇧⌘]+(?:[A-Z]+|\d-\d|[^\s\w])|[⌃⌥⇧⌘]+\w|esc|space|enter|[A-Z]))\)|([⌃⌥⇧⌘]+(?:TAB\b|\d-\d|[^\s⌃⌥⇧⌘]))/gi

function parts(line: string): TipPart[] {
  const out: TipPart[] = []
  let at = 0
  for (const m of line.matchAll(KEY)) {
    if (m.index > at) out.push(line.slice(at, m.index))
    out.push({ key: (m[1] ?? m[2])!.toUpperCase() })
    at = m.index + m[0].length
  }
  if (at < line.length) out.push(line.slice(at))
  return out
}

/** `Config (⌘,)`: the words, then the key that does the same. */
const OWN_KEY = new RegExp(`\\s*(?:${KEY.source.split('|([⌃')[0]})[.]?$`, 'i')

export function tipText(raw: string): TipText {
  let key: string | null = null
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = key === null ? OWN_KEY.exec(l) : null
    if (!m || m.index === 0) return l
    key = m[1]!.toUpperCase()
    return l.slice(0, m.index)
  })
  const first = lines[0] ?? ''
  const heading = lines.length > 1 && first.split(/\s+/).length <= 3 && /[A-Z]/.test(first) && first === first.toUpperCase()
  return { label: heading ? first : null, key, lines: (heading ? lines.slice(1) : lines).map(parts) }
}

const bare = (s: string): string => s.replace(/[\s.…]+/g, ' ').trim().toLowerCase()
/** Says only what the thing itself shows. `cut`: its text is cut short, so the whole of it is news. */
export function onlyRepeats(tip: string, shown: string, cut: boolean): boolean {
  return !cut && bare(tip) !== '' && bare(tip) === bare(shown)
}

export interface Box { left: number; top: number; right: number; bottom: number }
/** The gap between a tooltip and what it explains, and the least it keeps from the window's edge (its 4px shadow included). */
export const TIP_GAP = 8
const EDGE = 8

/**
 * WHERE IT GOES: off the thing it explains and inside the window. Under it, or
 * over it; beside it when `beside` (a card is tall, and what is under one is
 * the next). The first side it fits on; if none, the one with the most room.
 */
export function placeTip(on: Box, size: { w: number; h: number }, win: { w: number; h: number }, beside = false): { left: number; top: number } {
  const clamp = (v: number, most: number) => Math.max(EDGE, Math.min(v, most - EDGE))
  const x = clamp(on.left, win.w - size.w)
  const y = clamp(on.top, win.h - size.h)
  const sides = {
    under: { room: win.h - on.bottom - TIP_GAP - EDGE - size.h, at: { left: x, top: on.bottom + TIP_GAP } },
    over: { room: on.top - TIP_GAP - EDGE - size.h, at: { left: x, top: on.top - TIP_GAP - size.h } },
    right: { room: win.w - on.right - TIP_GAP - EDGE - size.w, at: { left: on.right + TIP_GAP, top: y } },
    left: { room: on.left - TIP_GAP - EDGE - size.w, at: { left: on.left - TIP_GAP - size.w, top: y } },
  }
  const order = beside ? [sides.right, sides.left, sides.under, sides.over] : [sides.under, sides.over, sides.right, sides.left]
  const best = order.find((s) => s.room >= 0) ?? order.reduce((a, b) => (b.room > a.room ? b : a))
  return { left: clamp(best.at.left, win.w - size.w), top: clamp(best.at.top, win.h - size.h) }
}

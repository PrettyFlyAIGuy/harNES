/**
 * THE KEYS OF A harNES WINDOW, one rule for CONFIG and SPELLS.
 *
 * Each window drew its own keys and they drifted apart: CONFIG's rows said
 * "←→ CHANGE" and did nothing once a tab had been clicked (the keys only
 * counted while the dialog itself had focus), and SPELLS had no answer to the
 * arrows at all. So the rule is written once, like a console menu:
 *
 *   tab strip   ← → the previous / next tab (wrapping), Home End the first /
 *               last, ↓ into the rows.
 *   no row      (just opened, or after Esc) ← → switch tabs, ↑ ↓ into the rows.
 *   a row       ↑ ↓ the previous / next row, ← → change its value (as its
 *               ◂ ▸ do), Enter / Space activate it.
 *   [ ]         switch tabs from anywhere but a text field.
 *   Esc         leaves a row or the tab strip; with nothing focused, closes.
 *
 * A control that uses the arrows itself keeps them: a text field moves its
 * caret, a slider steps, a select picks. Esc still leaves it. A single-line
 * text field has no use for ↑ ↓, so they still move between rows. CONFIG's
 * open command field is the exception: it holds the window until it is saved
 * or cancelled, so it declines them.
 *
 * Pure: the window says where the focus is (focusKind reads the DOM element),
 * and this says what the key means there.
 */

export type MenuFocus = 'none' | 'tabs' | 'row' | 'text' | 'multiline' | 'slider' | 'select'

export type MenuAction =
  | { kind: 'tab'; by: 1 | -1 }
  | { kind: 'tabTo'; at: 'first' | 'last' }
  /** Into the rows from the tab strip or from nowhere: onto the remembered row. */
  | { kind: 'enter' }
  | { kind: 'move'; by: 1 | -1 }
  | { kind: 'change'; by: 1 | -1 }
  | { kind: 'activate' }
  /** Esc: out of a field to its row, out of a row or the strip to nowhere, from nowhere: close. */
  | { kind: 'back' }

export interface MenuKey {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
}

/** What a key means where the focus is. Null: not the menu's; let it through. */
export function menuKey(e: MenuKey, focus: MenuFocus, opts: { tabs: boolean } = { tabs: true }): MenuAction | null {
  if (e.metaKey || e.ctrlKey || e.altKey) return null
  const k = e.key
  if (k === 'Escape') return { kind: 'back' }
  const ownsArrows = focus === 'text' || focus === 'multiline' || focus === 'slider' || focus === 'select'
  if (ownsArrows) {
    // A single-line field has no up or down; a textarea, slider and select do.
    if (focus === 'text' && (k === 'ArrowUp' || k === 'ArrowDown')) return { kind: 'move', by: k === 'ArrowDown' ? 1 : -1 }
    // [ and ] are characters in a text field, and nothing to a slider or select.
    if ((focus === 'slider' || focus === 'select') && opts.tabs && (k === '[' || k === ']')) return { kind: 'tab', by: k === ']' ? 1 : -1 }
    return null
  }
  if (opts.tabs && (k === '[' || k === ']')) return { kind: 'tab', by: k === ']' ? 1 : -1 }
  const lr = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0
  const ud = k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : 0
  if (focus === 'tabs') {
    if (lr) return { kind: 'tab', by: lr as 1 | -1 }
    if (k === 'Home') return { kind: 'tabTo', at: 'first' }
    if (k === 'End') return { kind: 'tabTo', at: 'last' }
    if (ud === 1) return { kind: 'enter' }
    return null
  }
  if (focus === 'none') {
    if (lr && opts.tabs) return { kind: 'tab', by: lr as 1 | -1 }
    if (ud) return { kind: 'enter' }
    return null
  }
  // A row.
  if (ud) return { kind: 'move', by: ud as 1 | -1 }
  if (lr) return { kind: 'change', by: lr as 1 | -1 }
  if (k === 'Enter' || k === ' ') return { kind: 'activate' }
  return null
}

/** What kind of focus an element is, as menuKey takes it. */
export function focusKind(el: {
  tagName?: string
  getAttribute?(name: string): string | null
  closest?(sel: string): unknown
} | null | undefined): MenuFocus {
  if (!el || !el.tagName) return 'none'
  const tag = el.tagName.toUpperCase()
  const attr = (n: string) => el.getAttribute?.(n) ?? null
  if (tag === 'TEXTAREA') return 'multiline'
  if (tag === 'SELECT') return 'select'
  if (tag === 'INPUT') {
    const type = (attr('type') ?? 'text').toLowerCase()
    if (type === 'range') return 'slider'
    if (type === 'checkbox' || type === 'radio' || type === 'button' || type === 'submit') return 'row'
    return 'text'
  }
  if (attr('contenteditable') === 'true') return 'multiline'
  // A custom control that handles the arrows itself says so.
  if (attr('data-arrows') !== null) return 'slider'
  if (attr('role') === 'tab') return 'tabs'
  if (el.closest?.('[data-menu-row]')) return 'row'
  return 'none'
}

/** The next index in a wrapping list of `n`. */
export function wrap(at: number, by: number, n: number): number {
  if (n <= 0) return 0
  return (((at + by) % n) + n) % n
}

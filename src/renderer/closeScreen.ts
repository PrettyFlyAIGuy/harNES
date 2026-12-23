/**
 * ⌘W WITH A SCREEN OPEN CLOSES THAT SCREEN. It used to do nothing here and fall
 * through to the menu bar, which closed the window and emptied every terminal.
 */

export interface OpenScreens {
  worlds: boolean
  picker: boolean
  config: boolean
  book: boolean
  roster: boolean
  /** The cartridge plate: nothing to close, but the key must not reach the pane under it. */
  loading: boolean
}

export type CloseWhat = Exclude<keyof OpenScreens, 'loading'> | 'nothing'

/** The screen on top, 'nothing' while only the plate is up, or null when the board is clear. */
export function screenToClose(s: OpenScreens): CloseWhat | null {
  if (s.loading) return 'nothing'
  for (const k of ['worlds', 'picker', 'roster', 'config', 'book'] as const) if (s[k]) return k
  return null
}

export function isCloseKey(e: { key: string; metaKey: boolean; altKey: boolean; ctrlKey: boolean }): boolean {
  return e.metaKey && !e.altKey && !e.ctrlKey && e.key.toLowerCase() === 'w'
}

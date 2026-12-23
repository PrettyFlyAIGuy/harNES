/**
 * THE BOARD'S CHORDS, in one place: what each does (App runs it) and the list
 * CONFIG shows under KEYBOARD SHORTCUTS. A test presses every key in the list
 * and checks it does what the list says, and that no chord is missing from it.
 *
 * ⌘ ONLY, and ⌃TAB: this is a Mac app, and every other ⌃ key is the terminal's.
 * Each chord used to answer to ⌃ as well, so with no pane holding the keyboard
 * ⌃P starred the pane and ⌃B hid the party. Features add their own keys (⌘L, ⇧⌘F)
 * and their own lines (FeatureUi.keyHints).
 */

import { isOtherAgentKey } from './otherAgent'

export type BoardAction =
  | 'load' | 'load-here' | 'other-agent' | 'previous-pane' | 'next-pane' | 'move-up' | 'move-down'
  | 'favorite' | 'split' | 'eject' | 'map' | 'spells' | 'cast' | 'quest-log' | 'party' | 'find' | 'next-need'
  | 'terminal' | 'terminal-here' | 'config' | 'zoom-in' | 'zoom-out' | 'zoom-reset'

export interface BoardKeyEvent { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }

/** What a chord does on the board, or null. `slot` is CAST's, from 0. */
export function boardKey(e: BoardKeyEvent): { action: BoardAction; slot?: number } | null {
  if (e.key === 'Tab') return e.ctrlKey ? { action: e.shiftKey ? 'previous-pane' : 'next-pane' } : null
  if (!e.metaKey || e.ctrlKey) return null
  if (isOtherAgentKey(e)) return { action: 'other-agent' }
  if (/^[1-6]$/.test(e.key)) return { action: 'cast', slot: Number(e.key) - 1 }
  switch (e.key.toLowerCase()) {
    case '[': return { action: 'previous-pane' }
    case ']': return { action: 'next-pane' }
    case 'arrowup': return { action: 'move-up' }
    case 'arrowdown': return { action: 'move-down' }
    // Shift means HERE: this pane's folder.
    case 'n': return { action: e.shiftKey ? 'load-here' : 'load' }
    case 't': return { action: e.shiftKey ? 'terminal-here' : 'terminal' }
    case 'm': return { action: 'map' }
    case 'p': return { action: 'favorite' }
    case '\\': return { action: 'split' }
    case 'w': return { action: 'eject' }
    case 'k': return { action: 'spells' }
    case 'j': return { action: 'quest-log' }
    case 'b': return { action: 'party' }
    case 'f': return { action: 'find' }
    case 'g': return e.shiftKey ? null : { action: 'next-need' }
    case ',': return { action: 'config' }
    case '=': case '+': return { action: 'zoom-in' }
    case '-': return { action: 'zoom-out' }
    case '0': return { action: 'zoom-reset' }
  }
  return null
}

/** Chords that go on while they are held. Any other does its one thing a press: ⌘1 held casts once, ⌘T opens one terminal. */
const HELD: ReadonlySet<BoardAction> = new Set(['previous-pane', 'next-pane', 'move-up', 'move-down', 'zoom-in', 'zoom-out'])
export const goesOnHeld = (action: BoardAction): boolean => HELD.has(action)

export interface Shortcut {
  /** The keys as printed on a Mac keyboard, one chord per space. */
  keys: string
  label: string
  does: readonly BoardAction[]
}

/** KEYBOARD SHORTCUTS, in the order CONFIG prints them. */
export const SHORTCUTS: readonly Shortcut[] = [
  { keys: '⌘N', label: 'LOAD', does: ['load'] },
  { keys: '⇧⌘N', label: 'LOAD HERE', does: ['load-here'] },
  { keys: '⌥⌘N', label: 'OTHER AGENT', does: ['other-agent'] },
  { keys: '⌘[ ⌘] ⇧⌃TAB ⌃TAB', label: 'SWITCH PANE', does: ['previous-pane', 'next-pane'] },
  { keys: '⌘↑ ⌘↓', label: 'MOVE PANE', does: ['move-up', 'move-down'] },
  { keys: '⌘P', label: 'FAVORITE', does: ['favorite'] },
  { keys: '⌘\\', label: 'SPLIT', does: ['split'] },
  { keys: '⌘W', label: 'EJECT', does: ['eject'] },
  { keys: '⌘M', label: 'MAP', does: ['map'] },
  { keys: '⌘B', label: 'PARTY', does: ['party'] },
  { keys: '⌘J', label: 'QUEST LOG', does: ['quest-log'] },
  { keys: '⌘F', label: 'FIND', does: ['find'] },
  { keys: '⌘G', label: 'NEXT', does: ['next-need'] },
  { keys: '⌘K', label: 'SPELLS', does: ['spells'] },
  { keys: '⌘1-6', label: 'CAST', does: ['cast'] },
  { keys: '⌘T', label: 'TERMINAL', does: ['terminal'] },
  { keys: '⇧⌘T', label: 'TERMINAL HERE', does: ['terminal-here'] },
  { keys: '⌘+ ⌘−', label: 'ZOOM', does: ['zoom-in', 'zoom-out'] },
  { keys: '⌘0', label: 'ZOOM RESET', does: ['zoom-reset'] },
  { keys: '⌘,', label: 'CONFIG', does: ['config'] },
]

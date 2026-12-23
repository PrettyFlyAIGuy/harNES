/**
 * A HELD LETTER REPEATS, as in any terminal (j in vim). macOS shows its accent
 * menu for one instead, and a pane got the plain letter as well as the accent.
 *
 * Registered, not set: this is only what harNES falls back on. It is written
 * nowhere, holds for this app alone, and gives way to a value somebody has set:
 *   defaults write -app harNES ApplePressAndHoldEnabled -bool true
 * Accents are still typed with ⌥e then e, and the like.
 */
import { systemPreferences } from 'electron'

/** Before the first window: macOS looks when a key is first held. */
export function heldLettersRepeat(prefs: Pick<Electron.SystemPreferences, 'registerDefaults'> = systemPreferences): void {
  if (process.platform === 'darwin') prefs.registerDefaults({ ApplePressAndHoldEnabled: false })
}

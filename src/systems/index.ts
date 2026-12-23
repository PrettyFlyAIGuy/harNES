/**
 * The system registry.
 *
 * ONE PLACE TO ADD A THEME, and two ways to do it.
 *
 * IN CODE: write a module beside this one and list it below. That is the route
 * for a system that ships with harNES.
 *
 * WITHOUT CODE: drop a JSON file in ~/.harnes/systems/. `validateSystem` has
 * existed since the theme engine was written and was never called by anything -
 * a validator with no loader, which is to say a promise the app never kept.
 * Main loads that directory at boot and hands the results here, so a theme is a
 * file someone can write, share and delete without a build step, a fork, or
 * TypeScript.
 *
 * User systems are registered AFTER the built-ins and cannot replace them: a
 * broken download should not be able to take the flagship away, and a theme that
 * shadowed NES-01 would leave no way back to a known-good board.
 */

import type { System } from '@core/theme'
import { NES_SYSTEM } from './nes'
import { NES_LIGHT_SYSTEM } from './nesLight'
import { GB_SYSTEM } from './gb'

export {
  NES_SYSTEM,
  NES_LIGHT_SYSTEM,
  GB_SYSTEM,
}

const BUILT_IN: System[] = [
  NES_SYSTEM,
  NES_LIGHT_SYSTEM,
  GB_SYSTEM,
]

export const SYSTEMS: Record<string, System> = Object.fromEntries(
  BUILT_IN.map((s) => [s.id, s]),
)

export const DEFAULT_SYSTEM_ID = NES_SYSTEM.id

/**
 * Ids that used to name a system, and what they name now.
 *
 * A saved layout carries whatever it was written with, so renaming an id
 * without this silently drops anyone on that system back to the default - and
 * "my theme reset itself" is a bug with no visible cause.
 */
const RENAMED_SYSTEMS: Record<string, string> = {
  'dmg-01': 'gb-01',
  // The names shown until 2026-12-21, should anything have saved one for an id.
  'GAME BOY': 'gb-01',
  'NES DARK': 'nes-01',
  'NES LIGHT': 'nes-01l',
}
// RETIRED: smb-01, zl-01, dr-01, ff-01. Themes are kept to dark, light and
// handheld; those four renamed the party (worlds, heroes, patients, toads)
// without redrawing it, which read as a different app rather than a skin.
// A board saved on one simply comes back on the default below.

/** The id a saved value means now. An id still in use, a user's own theme included, is never re-read as an old name. */
export function currentSystemId(saved: string): string {
  return SYSTEMS[saved] ? saved : RENAMED_SYSTEMS[saved] ?? saved
}

export function getSystem(id: string | null | undefined): System {
  if (typeof id !== 'string') return NES_SYSTEM
  return SYSTEMS[currentSystemId(id)] ?? NES_SYSTEM
}

/**
 * Add systems loaded from disk. Called once at boot, before any window exists.
 *
 * Returns the ids that were actually taken, so the caller can log what a user's
 * theme directory produced - silently ignoring a file someone wrote is the
 * single most frustrating way for an extension point to fail.
 */
export function registerSystems(systems: System[]): string[] {
  const added: string[] = []
  for (const s of systems) {
    if (SYSTEMS[s.id]) continue // built-ins win; see the header
    SYSTEMS[s.id] = s
    added.push(s.id)
  }
  return added
}

export function systemIds(): string[] {
  return Object.keys(SYSTEMS)
}

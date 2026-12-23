/**
 * What you have chosen: settings, spells, theme, terminal face, and what each
 * project was last opened with.
 *
 * ONE OWNER. These were module variables reassigned from a dozen places in
 * index.ts, and the terminal face in particular lives in two fields that every
 * writer had to remember to keep together. Reads go through `get`, so nobody can
 * hold a stale copy; writes go through the verbs below.
 */

import { DEFAULT_SYSTEM_ID, currentSystemId } from '../systems'
import { DEFAULT_TERMINAL_FONT, type TerminalFontSetting } from '@core/theme'
import { recordShelf, rememberChoice, type PersistedLayout, type ProjectChoice, type ShelfRecord } from '@core/layout'
import { DEFAULT_SETTINGS, applySetting, changedSettings, restoreDefaults, type SettingContribution, type Settings } from '@core/settings'
import { DEFAULT_SPELLS, cleanSpells, type Spell } from '@core/spells'

export interface PrefsState {
  systemId: string
  terminalFont: TerminalFontSetting
  settings: Settings
  spells: Spell[]
  /**
   * What each project was last opened with. See layout.ProjectChoice: the
   * cartridge remembers, and CONFIG only decides for a project never opened.
   */
  projects: Record<string, ProjectChoice>
  /** Every folder loaded here. See layout.ShelfRecord: the shelf harNES keeps. */
  shelf: ShelfRecord
}

export interface Prefs {
  get(): Readonly<PrefsState>
  /** Take on what a saved layout held. */
  load(saved: PersistedLayout): void
  setSystem(id: string): void
  setSpells(list: unknown): void
  /** True when the value actually changed. */
  setSetting(key: string, value: unknown): boolean
  /** Back to defaults; returns the keys that moved. */
  resetSettings(): string[]
  rememberProject(cwd: string, choice: ProjectChoice): void
  /** Note a folder on the shelf. See layout.recordShelf. */
  recordShelf(cwd: string, o: { now?: number; load?: boolean; chosen?: boolean }): void
}

type Env = Record<string, string | undefined>

export function createPrefs(env: Env = process.env, contributions: readonly SettingContribution[] = []): Prefs {
  const state: PrefsState = {
    systemId: env['HARNES_SMOKE_CART'] || DEFAULT_SYSTEM_ID,
    terminalFont: env['HARNES_SMOKE_FONT'] === 'pixel' ? 'pixel' : 'mono',
    settings: DEFAULT_SETTINGS,
    spells: DEFAULT_SPELLS,
    projects: {},
    shelf: {},
  }

  return {
    get: () => state,

    load(saved) {
      if (!env['HARNES_SMOKE_CART']) state.systemId = currentSystemId(saved.systemId)
      // MIGRATION, not a fallback: a layout written before the face was a setting
      // carries it at the top level, and dropping it would silently reset a choice
      // somebody made. Whichever is non-default wins, settings first.
      state.settings = saved.settings
      if (!env['HARNES_SMOKE_FONT']) {
        state.terminalFont =
          saved.settings.terminalFace !== DEFAULT_TERMINAL_FONT ? saved.settings.terminalFace : saved.terminalFont
        state.settings = applySetting(saved.settings, 'terminalFace', state.terminalFont)
      }
      state.spells = saved.spells
      state.projects = saved.projects
      state.shelf = saved.shelf ?? {}
    },

    setSystem(id) { state.systemId = id },

    // Cleaned on the way in, exactly as it is on the way off disk: the renderer
    // is not a trusted author of things that get typed into a session.
    setSpells(list) { state.spells = cleanSpells(list) },

    setSetting(key, value) {
      const next = applySetting(state.settings, key, value, contributions)
      if (next === state.settings) return false
      state.settings = next
      // The face is also carried on the snapshot's own field, which is what the
      // renderer hands xterm. Setting it from CONFIG has to reach that too, or the
      // row would change and the terminal would not.
      if (key === 'terminalFace') state.terminalFont = state.settings.terminalFace
      return true
    },

    resetSettings() {
      const changed = changedSettings(state.settings, contributions)
      state.settings = restoreDefaults(state.settings, contributions)
      // The face rides on its own snapshot field as well as in settings; a reset
      // that moved the row and left the terminal alone would be the same bug the
      // setSetting verb above already guards against.
      state.terminalFont = state.settings.terminalFace
      return changed
    },

    rememberProject(cwd, choice) {
      state.projects = rememberChoice(state.projects, cwd, choice)
    },

    recordShelf(cwd, o) {
      state.shelf = recordShelf(state.shelf, cwd, o)
    },
  }
}

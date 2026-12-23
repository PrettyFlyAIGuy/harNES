/**
 * CONFIG's own rules: what a reset puts back, what it must never touch, and
 * the promise that every row explains itself.
 */

import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SETTINGS,
  SETTING_SPECS,
  changedSettings,
  resettableKeys,
  restoreDefaults,
  type Settings,
} from '@core/settings'


describe('restoring defaults', () => {
  it('restores every row CONFIG shows a value for', () => {
    for (const spec of SETTING_SPECS) {
      // A `screen` row opens something rather than holding a value, so there
      // is nothing on that line for a reset to put back - and SYSTEM holds its
      // value on the snapshot rather than in Settings, so there is nothing
      // here to put it back INTO.
      const resettable = spec.kind !== 'screen' && spec.key !== 'system'
      expect(resettableKeys().includes(spec.key as keyof Settings)).toBe(resettable)
    }
  })

  it('leaves alone the things you made rather than set', () => {
    // A control called RESTORE DEFAULTS that emptied your favorites would be
    // exactly the surprise this app is written to avoid.
    const mine: Settings = {
      ...DEFAULT_SETTINGS,
      showQuestRail: false,
      mercBandCap: 1,
      pinnedProjects: ['/work/one', '/work/two'],
      equipped: ['review', 'plan'],
      roster: ['mage', 'ninja'],
      familyRoster: { opus: ['cleric'] },
    }
    const back = restoreDefaults(mine)
    expect(back.showQuestRail).toBe(true)
    expect(back.mercBandCap).toBe(DEFAULT_SETTINGS.mercBandCap)
    expect(back.pinnedProjects).toEqual(['/work/one', '/work/two'])
    expect(back.equipped).toEqual(['review', 'plan'])
    expect(back.roster).toEqual(['mage', 'ninja'])
    expect(back.familyRoster).toEqual({ opus: ['cleric'] })
  })

  it('says which rows are off their default, and nothing when none are', () => {
    expect(changedSettings(DEFAULT_SETTINGS)).toEqual([])
    expect(changedSettings({ ...DEFAULT_SETTINGS, showQuestRail: false })).toEqual(['showQuestRail'])
    const two = changedSettings({ ...DEFAULT_SETTINGS, showQuestRail: false, mercBandCap: 1 })
    expect(two.sort()).toEqual(['mercBandCap', 'showQuestRail'])
  })

  it('does not count a favorite or a spell as a changed setting', () => {
    // They are not on the screen the count describes.
    expect(changedSettings({ ...DEFAULT_SETTINGS, pinnedProjects: ['/x'], equipped: ['review'] })).toEqual([])
  })

  it('is a no-op on a board already at its defaults', () => {
    expect(restoreDefaults(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS)
  })

  it('every row says what it does, in a sentence', () => {
    // The label is terse by design - GUARD BUSY PANES is not self-explanatory -
    // so the detail is what the row is actually explained by, and every row
    // must have one worth reading.
    for (const spec of SETTING_SPECS) {
      expect(spec.detail.trim().length).toBeGreaterThan(30)
      expect(spec.detail.trim().endsWith('.')).toBe(true)
    }
  })
})

describe('stayAwake', () => {
  it('defaults to WHILE WORKING and survives a round trip', async () => {
    const { DEFAULT_SETTINGS, cleanSettings, SETTING_SPECS } = await import('@core/settings')
    expect(DEFAULT_SETTINGS.stayAwake).toBe('working')
    expect(cleanSettings({ stayAwake: 'off' }).stayAwake).toBe('off')
    expect(cleanSettings({ stayAwake: 'nonsense' }).stayAwake).toBe('working')
    const spec = SETTING_SPECS.find((s) => s.key === 'stayAwake')
    expect(spec?.label).toBe('STAY AWAKE')
    expect(spec?.labels?.['working']).toBe('WHILE WORKING')
  })
})

describe('restoreMode', () => {
  it('defaults to ON DEMAND and survives a round trip', async () => {
    const { DEFAULT_SETTINGS, cleanSettings, SETTING_SPECS } = await import('@core/settings')
    expect(DEFAULT_SETTINGS.restoreMode).toBe('demand')
    expect(cleanSettings({ restoreMode: 'all' }).restoreMode).toBe('all')
    expect(cleanSettings({ restoreMode: 'nonsense' }).restoreMode).toBe('demand')
    const spec = SETTING_SPECS.find((s) => s.key === 'restoreMode')
    expect(spec?.label).toBe('RESTORE PARTY')
    expect(spec?.labels?.['demand']).toBe('ON DEMAND')
  })

  it('migrates the old boolean: OFF stays off, ON restores on demand', async () => {
    const { cleanSettings } = await import('@core/settings')
    expect(cleanSettings({ restoreOnLaunch: false }).restoreMode).toBe('off')
    expect(cleanSettings({ restoreOnLaunch: true }).restoreMode).toBe('demand')
    // A layout that already has the new key is not overridden by a stale old one.
    expect(cleanSettings({ restoreOnLaunch: false, restoreMode: 'all' }).restoreMode).toBe('all')
  })
})

describe('terminal history', () => {
  it('defaults to what it always was', async () => {
    const { DEFAULT_SETTINGS, DEFAULT_SCROLLBACK } = await import('@core/settings')
    expect(Number(DEFAULT_SETTINGS.scrollback)).toBe(DEFAULT_SCROLLBACK)
    expect(DEFAULT_SCROLLBACK).toBe(10_000)
  })
  it('takes a listed choice and nothing else', async () => {
    const { cleanSettings, DEFAULT_SETTINGS } = await import('@core/settings')
    expect(cleanSettings({ scrollback: '2000' }).scrollback).toBe('2000')
    expect(cleanSettings({ scrollback: '7' }).scrollback).toBe(DEFAULT_SETTINGS.scrollback)
    expect(cleanSettings({ scrollback: 2000 }).scrollback).toBe(DEFAULT_SETTINGS.scrollback)
  })
  it('is a row in CONFIG', async () => {
    const { SETTING_SPECS } = await import('@core/settings')
    expect(SETTING_SPECS.find((s) => s.key === 'scrollback')?.choices).toContain('10000')
  })
})

describe('help text that states a fact kept elsewhere', () => {
  it('counts the roster as many classes as there are', async () => {
    const { ALL_ARCHETYPES } = await import('@core/archetypes')
    const words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen']
    const detail = SETTING_SPECS.find((s) => s.key === 'roster')?.detail ?? ''
    expect(detail).toContain(`the ${words[ALL_ARCHETYPES.length]} classes`)
  })

  it('the quest log starts on AT WORK (active); a saved ALL is the owner’s and is kept', async () => {
    const { DEFAULT_SETTINGS, cleanSettings } = await import('@core/settings')
    expect(DEFAULT_SETTINGS.questMode).toBe('active')
    expect(cleanSettings({}).questMode).toBe('active')
    expect(cleanSettings({ questMode: 'none' }).questMode).toBe('active')
    expect(cleanSettings({ questMode: 'all' }).questMode).toBe('all')
  })
  // 2026-12-21: the quest log is always active, so QUEST SCOPE is not offered; a saved value still loads (above).
  it('offers no QUEST SCOPE setting: the quest log has one view', () => {
    expect(SETTING_SPECS.find((s) => s.key === 'questMode')).toBeUndefined()
    expect(SETTING_SPECS.some((s) => /QUEST SCOPE/.test(s.label))).toBe(false)
  })
})

describe('weapons', () => {
  it('defaults ON, persists OFF, and an old settings file keeps the armed party', async () => {
    const { DEFAULT_SETTINGS, cleanSettings, SETTING_SPECS, applySetting } = await import('@core/settings')
    expect(DEFAULT_SETTINGS.weapons).toBe(true)
    expect(cleanSettings({ weapons: false }).weapons).toBe(false)
    expect(cleanSettings({}).weapons).toBe(true)
    expect(cleanSettings({ weapons: 'no' }).weapons).toBe(true)
    const spec = SETTING_SPECS.find((s) => s.key === 'weapons')
    expect(spec).toMatchObject({ label: 'WEAPONS', kind: 'toggle' })
    expect(applySetting(DEFAULT_SETTINGS, 'weapons', false).weapons).toBe(false)
  })
})

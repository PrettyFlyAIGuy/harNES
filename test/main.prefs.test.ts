import { createPrefs } from '../src/main/prefs'
import { EMPTY_LAYOUT, type PersistedLayout } from '@core/layout'
import { DEFAULT_SETTINGS } from '@core/settings'
import { DEFAULT_SPELLS } from '@core/spells'
import { DEFAULT_SYSTEM_ID } from '../src/systems'

const saved = (over: Partial<PersistedLayout> = {}): PersistedLayout => ({
  ...EMPTY_LAYOUT, systemId: 'nes-saved', ...over,
})

describe('before anything is loaded', () => {
  it('is the defaults', () => {
    expect(createPrefs({}).get()).toMatchObject({
      systemId: DEFAULT_SYSTEM_ID, terminalFont: 'mono', settings: DEFAULT_SETTINGS, spells: DEFAULT_SPELLS, projects: {},
    })
  })
  it('the smoke hooks set the first paint', () => {
    expect(createPrefs({ HARNES_SMOKE_CART: 'x', HARNES_SMOKE_FONT: 'pixel' }).get()).toMatchObject({ systemId: 'x', terminalFont: 'pixel' })
    expect(createPrefs({ HARNES_SMOKE_FONT: 'nonsense' }).get().terminalFont).toBe('mono')
  })
})

describe('loading a saved board', () => {
  it('takes everything that was saved', () => {
    const p = createPrefs({})
    const settings = { ...DEFAULT_SETTINGS, mercBandCap: 3 }
    const projects = { '/a': { agentId: 'codex', model: 'm', worktree: true } }
    const shelf = { '/a': { lastUsedMs: 4, loads: 2 } }
    p.load(saved({ settings, projects, shelf, spells: [], terminalFont: 'mono' }))
    expect(p.get()).toMatchObject({ systemId: 'nes-saved', terminalFont: 'mono', settings, projects, shelf, spells: [] })
  })
  it('the shelf record is separate from launch choices and keeps adding', () => {
    const p = createPrefs({})
    p.recordShelf('/a', { now: 1, load: true })
    p.recordShelf('/a', { now: 2, load: true })
    p.recordShelf('/b', { chosen: true })
    expect(p.get().shelf).toEqual({ '/a': { lastUsedMs: 2, loads: 2 }, '/b': { lastUsedMs: 0, loads: 0, chosen: true } })
    expect(p.get().projects).toEqual({})
  })
  describe('the terminal face, from a file written before it was a setting', () => {
    const withFace = (terminalFace: string, terminalFont: string) =>
      saved({ settings: { ...DEFAULT_SETTINGS, terminalFace } as never, terminalFont: terminalFont as never })
    it('the old top-level choice is kept, in both places', () => {
      const p = createPrefs({})
      p.load(withFace('mono', 'pixel'))
      expect(p.get().terminalFont).toBe('pixel')
      expect(p.get().settings.terminalFace).toBe('pixel')
    })
    it('the setting wins when it was changed', () => {
      const p = createPrefs({})
      p.load(withFace('pixel', 'mono'))
      expect(p.get().terminalFont).toBe('pixel')
      expect(p.get().settings.terminalFace).toBe('pixel')
    })
    it('both at the default stays the default', () => {
      const p = createPrefs({})
      p.load(withFace('mono', 'mono'))
      expect(p.get().terminalFont).toBe('mono')
    })
    it('the rest of the saved settings survive', () => {
      const p = createPrefs({})
      p.load(saved({ settings: { ...DEFAULT_SETTINGS, mercBandCap: 3 }, terminalFont: 'pixel' }))
      expect(p.get().settings.mercBandCap).toBe(3)
    })
  })
  it('a smoke hook beats the file, so verification stays deterministic', () => {
    const p = createPrefs({ HARNES_SMOKE_CART: 'x', HARNES_SMOKE_FONT: 'pixel' })
    p.load(saved({ terminalFont: 'mono' }))
    expect(p.get()).toMatchObject({ systemId: 'x', terminalFont: 'pixel' })
  })
})

describe('the terminal face lives in two fields and they move together', () => {
  it('through CONFIG', () => {
    const p = createPrefs({})
    expect(p.setSetting('terminalFace', 'pixel')).toBe(true)
    expect(p.get().terminalFont).toBe('pixel')
    expect(p.get().settings.terminalFace).toBe('pixel')
  })
  it('through a reset', () => {
    const p = createPrefs({})
    p.setSetting('terminalFace', 'pixel')
    p.resetSettings()
    expect(p.get().terminalFont).toBe('mono')
    expect(p.get().settings.terminalFace).toBe('mono')
  })
  it('another setting leaves the face alone', () => {
    const p = createPrefs({ HARNES_SMOKE_FONT: 'pixel' })
    p.setSetting('terminalFontSize', 15)
    expect(p.get().terminalFont).toBe('pixel')
  })
})

describe('settings', () => {
  it('says when it refused, so nothing is pushed or logged', () => {
    const p = createPrefs({})
    const before = p.get().settings
    expect(p.setSetting('noSuchKey', 1)).toBe(false)
    expect(p.get().settings).toBe(before)
  })
  it('a reset reports what moved', () => {
    const p = createPrefs({})
    p.setSetting('terminalFontSize', 15)
    expect(p.resetSettings()).toContain('terminalFontSize')
    expect(p.get().settings.terminalFontSize).toBe(DEFAULT_SETTINGS.terminalFontSize)
  })
})

describe('the rest', () => {
  it('spells are cleaned on the way in', () => {
    const p = createPrefs({})
    p.setSpells('not a list')
    expect(Array.isArray(p.get().spells)).toBe(true)
    expect(p.get().spells.every((s) => typeof s.id === 'string')).toBe(true)
  })
  it('remembers a project without forgetting the others', () => {
    const p = createPrefs({})
    p.rememberProject('/a', { agentId: 'claude', model: 'auto', worktree: false })
    p.rememberProject('/b', { agentId: 'codex', model: 'auto', worktree: true })
    expect(Object.keys(p.get().projects).sort()).toEqual(['/a', '/b'])
  })
  it('sets the system', () => {
    const p = createPrefs({})
    p.setSystem('gb-01')
    expect(p.get().systemId).toBe('gb-01')
  })
})

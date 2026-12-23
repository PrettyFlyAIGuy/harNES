/**
 * Party Link rides in the layout and behind a setting. These pin the two
 * promises that make it removable: OFF is the default and looks like the
 * feature never existed, and a saved duo comes back only when its panes do.
 */

import { describe, it, expect } from 'vitest'
import { DEFAULT_SETTINGS, applySetting, cleanSettings, settingSpecs } from '@core/settings'
import { summonSettings, summonsOn } from '../core'
import { parseLayout, pruneLayout, serializeLayout, type LayoutInput, type PersistedPane } from '@core/layout'
import { DEFAULT_SPELLS } from '@core/spells'
import { SUMMONS_KEY, createSummon, summonGroups, summonsSlice, toView } from '../core'

const pane = (id: string, slot: number): PersistedPane => ({
  id, cwd: `/work/${id}`, account: null, slot, railPinned: false, archetype: null, agentId: null, model: null,
})

const input = (over: Partial<LayoutInput> = {}): LayoutInput => ({
  window: null, systemId: 'nes-01', terminalFont: 'mono',
  panes: [pane('a', 1), pane('b', 2), pane('c', 3)],
  projects: {}, stage: { active: 'a', pinned: [] },
  settings: DEFAULT_SETTINGS, spells: DEFAULT_SPELLS,
  ...over,
})

describe('the setting', () => {
  it('is on by default, keeps an explicit off, and coerces anything else to the default', () => {
    expect(summonsOn(DEFAULT_SETTINGS)).toBe(true)
    expect(summonsOn(cleanSettings({}))).toBe(true)
    expect(summonsOn(cleanSettings({ summons: 'yes' }))).toBe(true)
    expect(summonsOn(cleanSettings({ summons: 0 }))).toBe(true)
    expect(summonsOn(cleanSettings({ summons: false }))).toBe(false)
    expect(summonsOn(applySetting(DEFAULT_SETTINGS, 'summons', false, summonSettings))).toBe(false)
  })

  it('has a CONFIG row that says what OFF means', () => {
    const spec = settingSpecs(summonSettings).find((s) => s.key === 'summons')
    expect(spec?.kind).toBe('toggle')
    // Marked ALPHA on the row that turns it on, so nobody enables it unwarned.
    expect(spec?.label).toBe('SUMMONS (ALPHA)')
    expect(spec?.effect).toMatch(/^ALPHA/)
    // OFF stops new ones only: a pair at work keeps its STOP (menu review, 2026-12-21).
    expect(spec?.effect).toContain('OFF stops new summons. A pair already open keeps working, with STOP and UNLINK, until you end it.')
    expect(spec?.effect).not.toMatch(/hides/)
  })
})

describe('the layout', () => {
  const SLICES = [summonsSlice]
  const saved = (duos: unknown[]) => input({ features: { [SUMMONS_KEY]: duos } })

  it('saves a duo whose panes are on the board and reads it back', () => {
    const duo = toView(createSummon('x', 'A', 'a', 'b'))
    const layout = serializeLayout(saved([duo]), SLICES)
    expect(layout.features[SUMMONS_KEY]).toEqual([duo])
    const back = parseLayout(JSON.stringify(layout), SLICES)
    expect(back?.features[SUMMONS_KEY]).toEqual([duo])
  })

  it('drops a duo naming a pane the board does not have', () => {
    const stray = toView(createSummon('x', 'A', 'a', 'zz'))
    expect(serializeLayout(saved([stray]), SLICES).features[SUMMONS_KEY]).toEqual([])
    const text = JSON.stringify({ ...serializeLayout(input()), parties: [stray] })
    expect(parseLayout(text, SLICES)?.features[SUMMONS_KEY]).toEqual([])
  })

  it('reads a layout written before parties existed as having none', () => {
    expect(parseLayout(JSON.stringify(serializeLayout(input())), SLICES)?.features).toEqual({})
  })

  it('prunes a duo with a member whose conversation is gone', () => {
    const duo = toView(createSummon('x', 'A', 'a', 'b'))
    const layout = serializeLayout(saved([duo]), SLICES)
    const pruned = pruneLayout(layout, (p) => p.id !== 'b', SLICES)
    expect(pruned.panes.map((p) => p.id)).toEqual(['a', 'c'])
    expect(pruned.features[SUMMONS_KEY]).toEqual([])
    expect(pruneLayout(layout, () => true, SLICES).features[SUMMONS_KEY]).toEqual([duo])
  })
})

describe('Summons as groups', () => {
  const duo = toView(createSummon('x', 'A', 'dev', 'qa'))

  it('a duo is a group of its two members', () => {
    expect(summonGroups([duo])[0]).toMatchObject({ id: 'x', label: 'A', memberIds: ['dev', 'qa'] })
  })

  it('only the reviewer may share the implementer\'s folder', () => {
    expect(summonGroups([duo])[0]!.contestedExempt).toEqual(['qa'])
  })

  it('a duo between quests holds nothing awake', () => {
    expect(summonGroups([{ ...duo, phase: 'linked' }])[0]!.active).toBe(false)
    expect(summonGroups([{ ...duo, phase: 'approved' }])[0]!.active).toBe(false)
  })

  it('a quest under way is active, even with both members idle', () => {
    expect(summonGroups([{ ...duo, phase: 'checking' }])[0]!.active).toBe(true)
  })
})

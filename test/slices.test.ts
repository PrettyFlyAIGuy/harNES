import { cleanFeatureData, mergeFeatureData, readFeatureData, type LayoutSlice } from '@core/slices'
import { parseLayout, pruneLayout, serializeLayout, EMPTY_LAYOUT, type LayoutInput } from '@core/layout'

const ONLY_KNOWN: LayoutSlice = {
  key: 'known',
  clean: (raw, ids) => (Array.isArray(raw) ? raw.filter((id) => ids.has(id as string)) : []),
}

describe('readFeatureData', () => {
  it('reads what was saved', () => {
    expect(readFeatureData({ features: { a: [1] } })).toEqual({ a: [1] })
  })
  it('is empty for a file that has none', () => {
    expect(readFeatureData({})).toEqual({})
  })
  it.each([[null], ['text'], [[1, 2]], [7]])('survives a hand-edited value: %j', (features) => {
    expect(readFeatureData({ features })).toEqual({})
  })
  it('brings the old top-level parties into the new place', () => {
    expect(readFeatureData({ parties: [{ id: 'd' }] })).toEqual({ summons: [{ id: 'd' }] })
  })
  it('never lets the old key overwrite the new one', () => {
    expect(readFeatureData({ parties: ['old'], features: { summons: ['new'] } })).toEqual({ summons: ['new'] })
  })
})

describe('cleanFeatureData', () => {
  const ids = new Set(['p1'])

  it('hands an installed feature its own data to clean', () => {
    expect(cleanFeatureData({ known: ['p1', 'gone'] }, [ONLY_KNOWN], ids)).toEqual({ known: ['p1'] })
  })

  it('keeps data for a feature this build does not have, untouched', () => {
    const raw = { missing: { deep: ['anything', { at: 1 }], gone: 'p9' } }
    expect(cleanFeatureData(raw, [ONLY_KNOWN], ids)).toEqual(raw)
  })

  it('does not invent a key for a feature with nothing saved', () => {
    expect(cleanFeatureData({}, [ONLY_KNOWN], ids)).toEqual({})
  })

  it('does not change the object it was given', () => {
    const raw = { known: ['p1', 'gone'] }
    cleanFeatureData(raw, [ONLY_KNOWN], ids)
    expect(raw).toEqual({ known: ['p1', 'gone'] })
  })
})

describe('mergeFeatureData', () => {
  it('what is running now wins', () => {
    expect(mergeFeatureData({ a: 'saved' }, { a: 'live' })).toEqual({ a: 'live' })
  })
  it('what nothing is running for stays', () => {
    expect(mergeFeatureData({ a: 'saved' }, { b: 'live' })).toEqual({ a: 'saved', b: 'live' })
  })
})

describe('the layout file keeps feature data', () => {
  const pane = { id: 'p1', cwd: '/w', account: null, slot: 1 }
  const input = (features: Record<string, unknown>): LayoutInput => ({
    window: null, systemId: 'nes-01', terminalFont: 'mono', panes: [pane] as LayoutInput['panes'],
    projects: {}, stage: { active: null, pinned: [] },
    settings: EMPTY_LAYOUT.settings, spells: [], features,
  })

  it('round-trips data from a feature this build does not have', () => {
    const features = { absent: { anything: [1, { two: 2 }] } }
    const text = JSON.stringify(serializeLayout(input(features), [ONLY_KNOWN]))
    expect(parseLayout(text, [ONLY_KNOWN])?.features).toEqual(features)
  })

  it('saving twice is idempotent', () => {
    const once = serializeLayout(input({ absent: [1], known: ['p1', 'gone'] }), [ONLY_KNOWN])
    const twice = serializeLayout({ ...once, features: once.features } as LayoutInput, [ONLY_KNOWN])
    expect(twice).toEqual(once)
  })

  it('an installed feature is cleaned against the panes on the board', () => {
    expect(serializeLayout(input({ known: ['p1', 'gone'] }), [ONLY_KNOWN]).features).toEqual({ known: ['p1'] })
  })

  it('pruning a pane cleans an installed feature and leaves an absent one', () => {
    const layout = serializeLayout(input({ known: ['p1'], absent: ['p1'] }), [ONLY_KNOWN])
    const pruned = pruneLayout(layout, () => false, [ONLY_KNOWN])
    expect(pruned.features).toEqual({ known: [], absent: ['p1'] })
  })

  it('a file written before this existed loads with its duos moved over', () => {
    const { features: _f, ...old } = serializeLayout(input({}))
    const text = JSON.stringify({ ...old, parties: [{ id: 'kept' }] })
    expect(parseLayout(text)?.features).toEqual({ summons: [{ id: 'kept' }] })
  })

  it('the old key is not written back', () => {
    expect(serializeLayout(input({ summons: [] }))).not.toHaveProperty('parties')
  })
})

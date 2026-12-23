import { describe, it, expect } from 'vitest'
import { cardFoot } from '@core/stage'
import { mergeFeatureUis } from '../src/renderer/feature'

const base = { status: 'working', peek: 'Crunched for 18s', aiTitle: 'Rendering pipeline', lastPromptAt: 1 }

describe('cardFoot - what the bottom row says', () => {
  it('a card alone on its project keeps the live line while busy, the title while idle', () => {
    expect(cardFoot(base)).toEqual({ kind: 'live', text: 'Crunched for 18s' })
    expect(cardFoot({ ...base, status: 'idle' })).toEqual({ kind: 'about', text: 'Rendering pipeline' })
  })

  it('a shared card always names its topic, whatever the status', () => {
    for (const status of ['working', 'needs-you', 'done', 'idle']) {
      expect(cardFoot({ ...base, status, contested: true })).toEqual({ kind: 'about', text: 'Rendering pipeline' })
    }
  })

  it('a feature topic wins over the agent title', () => {
    expect(cardFoot({ ...base, contested: true }, 'Tile cache eviction')).toEqual({ kind: 'about', text: 'Tile cache eviction' })
  })

  it('a shared card never talked to says so; one with no title is blank', () => {
    expect(cardFoot({ ...base, status: 'idle', contested: true, aiTitle: null, lastPromptAt: null })).toEqual({ kind: 'about', text: 'Nothing asked yet' })
    expect(cardFoot({ ...base, status: 'idle', contested: true, aiTitle: null })).toEqual({ kind: 'blank' })
    // Busy with no title and no recorded prompt: its own line, never "nothing asked".
    expect(cardFoot({ ...base, contested: true, aiTitle: null, lastPromptAt: null })).toEqual({ kind: 'live', text: 'Crunched for 18s' })
  })

  it('a shared card you named goes back to the live line', () => {
    expect(cardFoot({ ...base, contested: true, label: 'render' })).toEqual({ kind: 'live', text: 'Crunched for 18s' })
  })
})

describe('paneTopic - the first feature with an answer wins', () => {
  it('merges', () => {
    const merged = mergeFeatureUis([
      { key: 'x', ui: { paneTopic: () => null } },
      { key: 'y', ui: { paneTopic: (id: string) => (id === 'p' ? 'Topic' : null) } },
    ])
    expect(merged.paneTopic('p')).toBe('Topic')
    expect(merged.paneTopic('q')).toBeNull()
    expect(mergeFeatureUis([]).paneTopic('p')).toBeNull()
  })
})

describe('cardChip and bandLines - every feature\'s piece, or nothing', () => {
  it('merges', () => {
    const show = () => {}
    const merged = mergeFeatureUis([
      { key: 'x', ui: { cardChip: () => null, bandLines: () => null } },
      { key: 'y', ui: { cardChip: (id: string) => (id === 'p' ? 'chip' : null), bandLines: (id: string, s: unknown) => (id === 'p' && s === show ? 'line' : null) } },
    ])
    expect(merged.cardChip('p')).toHaveLength(1)
    expect(merged.cardChip('q')).toBeUndefined()
    expect(merged.bandLines('p', show)).toHaveLength(1)
    expect(merged.bandLines('q', show)).toBeUndefined()
    expect(mergeFeatureUis([]).cardChip('p')).toBeUndefined()
  })
})

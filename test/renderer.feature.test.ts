import { isValidElement, type ReactElement } from 'react'
import { mergeFeatureUis, type RailGroup } from '../src/renderer/feature'

const keyed = (nodes: unknown) => (nodes as ReactElement[]).map((n) => n.key)
const g = (id: string) => ({ id, label: id, memberIds: [], active: false, contestedExempt: [], className: 'c', tag: 't' }) as RailGroup

describe('with no features, the board draws nothing extra', () => {
  const m = mergeFeatureUis([])
  it('every piece is empty', () => {
    expect(m.groups).toEqual([])
    expect(m.hudStats).toEqual([])
    expect(m.railRow('a')).toBeUndefined()
    expect(m.stageChip('a')).toBeUndefined()
    expect(m.stageActions).toBeUndefined()
    expect(m.questCards).toBeUndefined()
    expect(m.overlay).toBeUndefined()
    expect(m.searchTerm('a')).toBeNull()
    expect(() => m.onKey({} as KeyboardEvent)).not.toThrow()
    expect(m.keyHints).toEqual([])
  })
  it('a feature that draws nothing is the same', () => {
    const n = mergeFeatureUis([{ key: 'x', ui: { overlay: null, stageActions: null, railRow: () => null, stageChip: () => null, searchTerm: () => null } }])
    expect(n.overlay).toBeUndefined()
    expect(n.stageActions).toBeUndefined()
    expect(n.railRow('a')).toBeUndefined()
    expect(n.searchTerm('a')).toBeNull()
  })
})

describe('with several features', () => {
  const m = mergeFeatureUis([
    { key: 'a', ui: { groups: [g('g1')], hudStats: [{ key: 's1', label: 'S', value: 1 }], overlay: 'oa', searchTerm: () => 'one', railRow: (id) => `row-${id}`, stageChip: () => 'chip' } },
    { key: 'b', ui: { groups: [g('g2')], hudStats: [{ key: 's2', label: 'T', value: 2 }], overlay: 'ob', searchTerm: () => 'two', questCards: 'q', stageActions: 'act' } },
  ])
  it('pools the features\' shortcuts for CONFIG, in list order', () => {
    const k = mergeFeatureUis([
      { key: 'chats', ui: { keyHints: [['⇧⌘F', 'CHATS']] } },
      { key: 'quiet', ui: {} },
      { key: 'summons', ui: { keyHints: [['⌘L', 'SEND TO PARTNER']] } },
    ])
    expect(k.keyHints).toEqual([['⇧⌘F', 'CHATS'], ['⌘L', 'SEND TO PARTNER']])
  })
  it('pools groups and stats, in list order', () => {
    expect(m.groups.map((x) => x.id)).toEqual(['g1', 'g2'])
    expect(m.hudStats.map((x) => x.key)).toEqual(['s1', 's2'])
  })
  it('every piece is keyed by its feature, for React', () => {
    expect(keyed(m.overlay)).toEqual(['a', 'b'])
    expect((m.overlay as unknown[]).every(isValidElement)).toBe(true)
    expect(keyed(m.questCards)).toEqual(['b'])
    expect(keyed(m.stageActions)).toEqual(['b'])
    expect(keyed(m.stageChip('p'))).toEqual(['a'])
  })
  it('passes the pane through', () => {
    expect((m.railRow('p') as ReactElement<{ children: string }>[])[0]!.props.children).toBe('row-p')
  })
  it('search finds a pane by what either feature says', () => {
    expect(m.searchTerm('p')).toBe('one two')
  })
  it('a key reaches every feature', () => {
    const [x, y] = [vi.fn(), vi.fn()]
    mergeFeatureUis([{ key: 'a', ui: { onKey: x } }, { key: 'b', ui: { onKey: y } }]).onKey({} as KeyboardEvent)
    expect(x).toHaveBeenCalledTimes(1)
    expect(y).toHaveBeenCalledTimes(1)
  })
})

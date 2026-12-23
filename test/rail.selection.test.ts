/**
 * THE RAIL'S SIDE OF PICKING OUT SEVERAL CARDS: what it moves, where a drop of
 * several lands, empty sections, and what it draws for a selection a feature owns.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { dropTarget, dropTargetMany, emptySectionSlots } from '@core/groups'
import { moveInOrder, moveManyInOrder } from '@core/stage'
import { mergeFeatureUis } from '../src/renderer/feature'
import { PartyRail, withEmptySections } from '../src/renderer/components/PartyRail'
import type { Session } from '@shared/types'

describe('several cards dropped on one', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  it('with one card it is exactly moveInOrder', () => {
    for (const from of ids) for (const onto of ids) {
      if (from === onto) continue
      expect(moveManyInOrder(ids, [from], onto)).toEqual(moveInOrder(ids, from, ids.indexOf(onto)))
    }
  })
  it('they land together at that place, keeping their order', () => {
    expect(moveManyInOrder(ids, ['d', 'a'], 'c')).toEqual(['b', 'c', 'a', 'd', 'e'])
    expect(moveManyInOrder(ids, ['e', 'c'], 'a')).toEqual(['c', 'e', 'a', 'b', 'd'])
  })
  it('onto a carried card, or nothing to move, changes nothing', () => {
    expect(moveManyInOrder(ids, ['a', 'b'], 'b')).toBe(ids)
    expect(moveManyInOrder(ids, ['zz'], 'b')).toBe(ids)
  })
})

describe('where a drop of several lands', () => {
  const sections = [{ id: 'g1', memberIds: ['a', 'b'] }, { id: 'g2', memberIds: ['c'] }]
  const none = () => false
  it('with one card it is dropTarget', () => {
    for (const [from, onto] of [['a', 'c'], ['a', 'b'], ['d', 'a'], ['a', 'd']]) {
      expect(dropTargetMany(sections, [from!], onto!, none)).toEqual(dropTarget(sections, from!, onto!, none))
    }
  })
  it('the section of the card dropped on, when any carried card is not in it already', () => {
    expect(dropTargetMany(sections, ['a', 'c'], 'b', none)).toBe('g1')
    expect(dropTargetMany(sections, ['a', 'b'], 'd', none)).toBeNull()
    expect(dropTargetMany(sections, ['a', 'b'], 'a', none)).toBeUndefined()
  })
  it('favorites say nothing about a section and are not moved into one', () => {
    const pinned = (id: string) => id === 'd'
    expect(dropTargetMany(sections, ['a'], 'd', pinned)).toBeUndefined()
    expect(dropTargetMany(sections, ['d'], 'c', pinned)).toBeUndefined()
  })
})

describe('a section with no cards', () => {
  const sections = [
    { id: 'a', memberIds: ['p'] }, { id: 'e1', memberIds: [] }, { id: 'b', memberIds: ['q'] }, { id: 'e2', memberIds: [] },
  ]
  it('is placed before the next drawn section, or before UNGROUPED', () => {
    expect(emptySectionSlots(sections, ['a', 'b'])).toEqual([{ id: 'e1', before: 'b' }, { id: 'e2', before: null }])
  })
  it('gets its own block in the drawn rail', () => {
    const head = (id: string | null) => ({ kind: 'section', id })
    const blocks = withEmptySections([
      { kind: 'section', head: head('a'), items: [] }, { kind: 'section', head: head('b'), items: [] }, { kind: 'rest', head: head(null), items: [] },
    ], sections)
    expect(blocks.map((b) => (b.head ? `${b.head.id}${'empty' in b && b.empty ? '*' : ''}` : 'lead'))).toEqual(['a', 'e1*', 'b', 'e2*', 'null'])
  })
})

describe('the feature slots the selection uses', () => {
  it('the first selection and drop strip win; drops reach every feature with all the cards', () => {
    const got: unknown[] = []
    const sel = { has: () => true, click: () => true, carried: () => ['x'] }
    const ui = mergeFeatureUis([
      { key: 'a', ui: { onDropInto: (ids, s) => got.push([ids, s]) } },
      { key: 'b', ui: { railSelection: sel, railDropStrip: { label: 'L', onDrop: () => {} }, onDropInto: (ids, s) => got.push([ids, s]) } },
    ])
    expect(ui.railSelection).toBe(sel)
    expect(ui.railDropStrip?.label).toBe('L')
    ui.onDropInto(['p', 'q'], 'g')
    expect(got).toEqual([[['p', 'q'], 'g'], [['p', 'q'], 'g']])
  })
  it('with no feature, no selection and no strip', () => {
    const ui = mergeFeatureUis([])
    expect(ui.railSelection).toBeUndefined()
    expect(ui.railDropStrip).toBeUndefined()
    expect(ui.railHead).toBeUndefined()
    expect(ui.railFoot).toBeUndefined()
  })
})

describe('a picked card on the rail', () => {
  beforeAll(() => vi.stubGlobal('document', { hidden: false }))
  afterAll(() => vi.unstubAllGlobals())
  const session = (id: string): Session => ({
    id, slot: 1, title: id, aiTitle: null, cwd: `/p/${id}`, projectSlug: `-p-${id}`, model: 'claude-opus-5',
    status: 'idle', needsReason: null, context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null,
    lastPromptAt: null, configDir: null, agentId: 'claude', kind: 'agent', ports: [],
  }) as unknown as Session
  const noop = () => {}
  const draw = (extra: object) => renderToStaticMarkup(createElement(PartyRail, {
    sessions: [session('one'), session('two')], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: DEFAULT_SETTINGS, systemId: 'nes-01', ...extra,
  } as never))
  it('wears the picked frame and the tick; the others do not', () => {
    const html = draw({ selection: { has: (id: string) => id === 'two', click: () => false, carried: (id: string) => [id] } })
    expect(html.match(/class="pcard [^"]*picked/g)).toHaveLength(1)
    expect(html.match(/pcard-picked/g)).toHaveLength(1)
    expect(html).toMatch(/pcard-picked.*aria-pressed="true".*two/)
  })
  it('with no selection nothing is picked, and a feature’s head and foot are drawn where they go', () => {
    const html = draw({ railHead: createElement('b', null, 'HEADX'), railFoot: createElement('b', null, 'FOOTX') })
    expect(html).not.toContain('picked')
    expect(html).toMatch(/rail-head.*HEADX.*HIDE|rail-head.*HEADX/)
    expect(html).toMatch(/rail-foot"><b>FOOTX<\/b><\/div><div class="rail-dock"/)
  })
})

/**
 * MANAGING GROUPS: GROUPS ▾ (new, by folder, collapse, disband all), picking out
 * several cards, and moving them as one. Pure where it can be, and through the
 * main-process handlers where it cannot.
 */
import { describe, it, expect, vi } from 'vitest'
import {
  NO_SELECTION, applyPlan, assign, cleanState, clickSelection, createGroup, groupNamed, inOrder, keepLive, keepTogether,
  nextGroupName, planByFolder, prune, removeAll, setAllCollapsed, type CollectionsState, type CollectionsView,
} from '../core'
import { startCollections } from '../main'
import { COLLECTION_CH as CH } from '../ipc'
import type { MainHost } from '../../../main/host'
import { makePane } from '../../../../test/helpers/pane'

const state = (...groups: Array<[string, string[]]>): CollectionsState => ({
  suggestionDeclined: false,
  collections: groups.map(([id, paneIds]) => ({ id, name: id.toUpperCase(), collapsed: false, paneIds })),
})
const shape = (s: CollectionsState) => s.collections.map((c) => [c.id, c.paneIds])
const pane = (id: string, cwd: string) => ({ id, cwd })

describe('GROUP BY FOLDER', () => {
  const board = [
    pane('a1', '/h/fern/a1'), pane('a2', '/h/fern/a2'), pane('a3', '/h/fern/a3'),
    pane('b1', '/h/games/b1'), pane('b2', '/h/games/b2'),
    pane('c1', '/h/solo/c1'), pane('home', '/h/home'),
  ]
  it('groups loose cards only, and never touches a card already in a group', () => {
    const s = state(['mine', ['a1', 'b1']])
    const plan = planByFolder(s, board, '/h')
    expect(plan.groups.map((g) => [g.label, g.paneIds])).toEqual([['fern', ['a2', 'a3']]])
    // b2 is the only loose card left in games; c1 is alone; home is home.
    expect(plan.stayLoose).toBe(3)
    const after = applyPlan(s, plan, () => 'n1')
    expect(shape(after)).toEqual([['mine', ['a1', 'b1']], ['n1', ['a2', 'a3']]])
  })
  it('one folder is enough: the offer’s minimums do not apply when asked', () => {
    const plan = planByFolder(state(), [pane('x', '/h/w/x'), pane('y', '/h/w/y')], '/h')
    expect(plan.groups.map((g) => g.name)).toEqual(['w'])
    expect(plan.stayLoose).toBe(0)
  })
  it('a folder needs two loose cards; nothing qualifying is nothing to group', () => {
    const plan = planByFolder(state(), [pane('x', '/h/w/x'), pane('y', '/h/v/y'), pane('z', '/h/z')], '/h')
    expect(plan).toEqual({ groups: [], stayLoose: 3 })
  })
  it('a group already called that folder takes the cards', () => {
    const s: CollectionsState = { suggestionDeclined: false, collections: [{ id: 'g', name: 'fern', collapsed: true, paneIds: ['a1'] }] }
    const after = applyPlan(s, planByFolder(s, board, '/h'), () => 'n')
    expect(after.collections.find((c) => c.id === 'g')?.paneIds).toEqual(['a1', 'a2', 'a3'])
    expect(after.collections.map((c) => c.name)).toEqual(['fern', 'games'])
  })
})

describe('a group made empty on purpose', () => {
  it('is made fresh and stays, empty', () => {
    const s = createGroup(state(['a', ['p']]), 'n', 'Later', [])
    expect(s.collections[1]).toEqual({ id: 'n', name: 'Later', collapsed: false, paneIds: [], fresh: true })
    expect(prune(s, new Set(['p']))).toBe(s)
    expect(cleanState(s).collections.map((c) => c.id)).toEqual(['a', 'n'])
  })
  it('stops being fresh once a card joins, and goes when its last card leaves', () => {
    const s = assign(createGroup(state(), 'n', 'Later', []), ['p'], 'n')
    expect(s.collections[0]).toEqual({ id: 'n', name: 'Later', collapsed: false, paneIds: ['p'] })
    expect(assign(s, ['p'], null).collections).toEqual([])
  })
  it('a name in use, or none, makes nothing', () => {
    const s = state(['a', ['p']])
    expect(createGroup(s, 'n', 'a', [])).toBe(s)
    expect(createGroup(s, 'n', '  ', [])).toBe(s)
  })
  it('an empty group that is not fresh is not kept from a saved file', () => {
    expect(cleanState({ collections: [{ id: 'x', name: 'X', paneIds: [] }] }).collections).toEqual([])
  })
  it('with cards it is an ordinary new group', () => {
    expect(shape(createGroup(state(['a', ['p', 'q']]), 'n', 'New', ['q']))).toEqual([['a', ['p']], ['n', ['q']]])
  })
})

describe('names and the menu’s bulk actions', () => {
  it('GROUP n is the first number not taken', () => {
    expect(nextGroupName(state())).toBe('GROUP 1')
    const s: CollectionsState = { suggestionDeclined: false, collections: [{ id: 'a', name: 'GROUP 2', collapsed: false, paneIds: ['p'] }] }
    expect(nextGroupName(s)).toBe('GROUP 3')
    expect(groupNamed(s, 'group 2')).toBe('a')
    expect(groupNamed(s, 'nope')).toBeNull()
  })
  it('DISBAND ALL takes every group, empty ones too; the same record when there are none', () => {
    const s = createGroup(state(['a', ['p']]), 'n', 'Later', [])
    expect(removeAll(s).collections).toEqual([])
    const none = state()
    expect(removeAll(none)).toBe(none)
  })
  it('COLLAPSE ALL and EXPAND ALL', () => {
    const s = setAllCollapsed(state(['a', ['p']], ['b', ['q']]), true)
    expect(s.collections.map((c) => c.collapsed)).toEqual([true, true])
    expect(setAllCollapsed(s, true)).toBe(s)
    expect(setAllCollapsed(s, false).collections.map((c) => c.collapsed)).toEqual([false, false])
  })
  it('several cards into one group at once, in the order given', () => {
    expect(shape(assign(state(['a', ['p']], ['b', ['q', 'r']]), ['r', 'p'], 'a'))).toEqual([['a', ['r', 'p']], ['b', ['q']]])
  })
  it('a summoned pair still moves together after a multi-assign', () => {
    const s = assign(state(['a', ['p']]), ['x'], 'a')
    expect(shape(keepTogether(s, [['x', 'y']]))).toEqual([['a', ['p', 'x', 'y']]])
  })
})

describe('picking out cards', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  it('⌘ toggles one card and makes it the anchor', () => {
    let r = clickSelection(NO_SELECTION, 'b', { toggle: true, range: false }, order)
    expect(r).toEqual({ next: { ids: ['b'], anchor: 'b' }, handled: true })
    r = clickSelection(r.next, 'd', { toggle: true, range: false }, order)
    expect(r.next.ids).toEqual(['b', 'd'])
    r = clickSelection(r.next, 'b', { toggle: true, range: false }, order)
    expect(r.next).toEqual({ ids: ['d'], anchor: 'b' })
  })
  it('⇧ adds the range from the anchor, in the order shown, either direction', () => {
    expect(clickSelection({ ids: ['b'], anchor: 'b' }, 'd', { toggle: false, range: true }, order).next.ids).toEqual(['b', 'c', 'd'])
    expect(clickSelection({ ids: [], anchor: 'e' }, 'c', { toggle: false, range: true }, order).next.ids).toEqual(['c', 'd', 'e'])
  })
  it('a plain click clears, sets the anchor, and is the rail’s (the pane opens)', () => {
    expect(clickSelection({ ids: ['a', 'b'], anchor: 'a' }, 'c', { toggle: false, range: false }, order))
      .toEqual({ next: { ids: [], anchor: 'c' }, handled: false })
    // So a ⇧-click right after a plain one selects from that card.
    expect(clickSelection({ ids: [], anchor: 'c' }, 'e', { toggle: false, range: true }, order).next.ids).toEqual(['c', 'd', 'e'])
  })
  it('⇧ with no anchor on screen toggles the one card', () => {
    expect(clickSelection({ ids: [], anchor: 'gone' }, 'b', { toggle: false, range: true }, order).next.ids).toEqual(['b'])
  })
  it('cards that leave the board leave the selection', () => {
    const sel = { ids: ['a', 'b'], anchor: 'b' }
    expect(keepLive(sel, new Set(['a', 'b']))).toBe(sel)
    expect(keepLive(sel, new Set(['a']))).toEqual({ ids: ['a'], anchor: null })
  })
  it('a selection is put in rail order', () => {
    expect(inOrder(['d', 'a', 'zz', 'b'], order)).toEqual(['a', 'b', 'd', 'zz'])
  })
})

function harness(cwds: Record<string, string>, groups: string[][] = []) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const push = vi.fn()
  const panes = new Map(Object.entries(cwds).map(([id, cwd]) => [id, makePane({ id, cwd })]))
  const host = {
    panes, push,
    groups: () => groups.map((memberIds, i) => ({ id: `g${i}`, label: 'A', memberIds, active: false, contestedExempt: [] })),
  } as unknown as MainHost
  let n = 0
  const f = startCollections(host, '/h', () => `new${++n}`)
  f.ipc!({ handle: (c, fn) => handlers.set(c, fn), on: () => {} })
  const call = (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a)
  const view = () => f.snapshot!() as CollectionsView
  const shapeOf = () => view().collections.map((c) => [c.name, c.paneIds])
  return { call, push, view, shape: shapeOf }
}

describe('managing groups from the window', () => {
  const cwds = { p: '/h/w/p', q: '/h/w/q', r: '/h/v/r', s: '/h/v/s', t: '/h/t' }
  it('NEW GROUP with a selection takes it, answering the new group’s id', () => {
    const h = harness(cwds)
    expect(h.call(CH.collectionsCreateMany, 'Pair', ['q', 'p'])).toBe('new1')
    expect(h.shape()).toEqual([['Pair', ['q', 'p']]])
  })
  it('NEW GROUP with none starts empty; no name means GROUP n', () => {
    const h = harness(cwds)
    expect(h.call(CH.collectionsCreateMany, null, [])).toBe('new1')
    expect(h.view().collections[0]).toMatchObject({ name: 'GROUP 1', paneIds: [], fresh: true })
  })
  it('asked to group cards that have all gone, it makes nothing', () => {
    const h = harness(cwds)
    expect(h.call(CH.collectionsCreateMany, 'X', ['nope'])).toBeNull()
    expect(h.shape()).toEqual([])
  })
  it('moves several at once, a duo staying whole', () => {
    const h = harness(cwds, [['r', 's']])
    h.call(CH.collectionsCreateMany, 'A', ['p'])
    h.call(CH.collectionsAssignMany, ['q', 'r'], 'new1')
    expect(h.shape()).toEqual([['A', ['p', 'q', 'r', 's']]])
    h.call(CH.collectionsAssignMany, ['p', 's'], null)
    expect(h.shape()).toEqual([['A', ['q']]])
  })
  it('the snapshot carries what GROUP BY FOLDER would do, and doing it answers the offer', () => {
    const h = harness(cwds)
    h.call(CH.collectionsCreateMany, 'Mine', ['p'])
    expect(h.view().byFolder.groups.map((g) => [g.name, g.paneIds])).toEqual([['v', ['r', 's']]])
    expect(h.view().byFolder.stayLoose).toBe(2)
    h.call(CH.collectionsGroupByFolder)
    expect(h.shape()).toEqual([['Mine', ['p']], ['v', ['r', 's']]])
    expect(h.view().suggestionAccepted).toBe(true)
  })
  it('collapse all, expand all, disband all; the panes stay', () => {
    const h = harness(cwds)
    h.call(CH.collectionsCreateMany, 'A', ['p'])
    h.call(CH.collectionsCreateMany, 'B', [])
    h.call(CH.collectionsSetAllCollapsed, true)
    expect(h.view().collections.map((c) => c.collapsed)).toEqual([true, true])
    h.call(CH.collectionsSetAllCollapsed, false)
    expect(h.view().collections.map((c) => c.collapsed)).toEqual([false, false])
    h.call(CH.collectionsRemoveAll)
    expect(h.shape()).toEqual([])
  })
})

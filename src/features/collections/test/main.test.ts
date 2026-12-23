import { describe, it, expect, vi } from 'vitest'
import { startCollections } from '../main'
import type { CollectionsView } from '../core'
import { COLLECTION_CH as CH } from '../ipc'
import type { MainHost } from '../../../main/host'
import { makePane } from '../../../../test/helpers/pane'

function harness(ids: string[] = ['p', 'q', 'r'], groups: string[][] = []) {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const push = vi.fn()
  const panes = new Map(ids.map((id) => [id, makePane({ id, cwd: `/h/${id[0]}/${id}` })]))
  const host = {
    panes, push,
    groups: () => groups.map((memberIds, i) => ({ id: `g${i}`, label: 'A', memberIds, active: false, contestedExempt: [] })),
  } as unknown as MainHost
  let n = 0
  const f = startCollections(host, '/h', () => `new${++n}`)
  f.ipc!({ handle: (c, fn) => handlers.set(c, fn), on: () => {} })
  const call = (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a)
  const view = () => f.snapshot!() as CollectionsView
  const shape = () => view().collections.map((c) => [c.name, c.paneIds])
  return { f, call, push, view, shape, panes }
}

describe('filing from the window', () => {
  it('makes a group and tells the board', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    expect(h.shape()).toEqual([['Work', ['p']]])
    expect(h.push).toHaveBeenCalledTimes(1)
  })
  it('from a card with no name it is GROUP n, the same rule as the GROUPS menu', () => {
    const h = harness()
    h.call(CH.collectionsCreate, '  ', 'p')
    h.call(CH.collectionsCreateMany, null, ['q'])
    expect(h.shape().map((g) => g[0])).toEqual(['GROUP 1', 'GROUP 2'])
  })
  it('moves a pane in and out', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    h.call(CH.collectionsAssign, 'q', 'new1')
    expect(h.shape()).toEqual([['Work', ['p', 'q']]])
    h.call(CH.collectionsAssign, 'q', null)
    expect(h.shape()).toEqual([['Work', ['p']]])
  })
  it('a duo is filed together, never split', () => {
    const h = harness(['p', 'q', 'r'], [['p', 'q']])
    h.call(CH.collectionsCreate, 'Work', 'q')
    expect(h.shape()).toEqual([['Work', ['p', 'q']]])
  })
  it.each([[42], [null], ['nope']])('a pane that does not exist (%j) changes nothing', (bad) => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', bad)
    expect(h.shape()).toEqual([])
    expect(h.push).not.toHaveBeenCalled()
  })
  it('a group that does not exist changes nothing, and no push', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    h.push.mockClear()
    h.call(CH.collectionsAssign, 'q', 'nope')
    h.call(CH.collectionsAssign, 'q', 7)
    expect(h.shape()).toEqual([['Work', ['p']]])
    expect(h.push).not.toHaveBeenCalled()
  })
  it('renames, closes, disbands', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    h.call(CH.collectionsRename, 'new1', 'Play')
    h.call(CH.collectionsToggle, 'new1')
    expect(h.view().collections[0]).toMatchObject({ name: 'Play', collapsed: true })
    h.call(CH.collectionsRemove, 'new1')
    expect(h.shape()).toEqual([])
  })
})

describe('moving a group from the window', () => {
  it('reorders them, and says so once', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'One', 'p')
    h.call(CH.collectionsCreate, 'Two', 'q')
    h.push.mockClear()
    h.call(CH.collectionsMove, 'new2', 'new1')
    expect(h.shape().map((x) => x[0])).toEqual(['Two', 'One'])
    expect(h.push).toHaveBeenCalledTimes(1)
  })
  it('junk changes nothing', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'One', 'p')
    h.push.mockClear()
    h.call(CH.collectionsMove, 5, null)
    expect(h.push).not.toHaveBeenCalled()
  })
})

describe('a restart', () => {
  it('what is saved comes back, without what the window alone is told', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    const saved = JSON.parse(JSON.stringify(h.f.persist!()))
    expect(saved).not.toHaveProperty('suggestion')
    const again = harness()
    again.f.restore!(saved)
    expect(again.shape()).toEqual([['Work', ['p']]])
  })
  it('restoring pushes nothing itself, and reads junk as empty', () => {
    const h = harness()
    h.f.restore!('junk')
    expect(h.shape()).toEqual([])
    expect(h.push).not.toHaveBeenCalled()
  })
})

describe('a terminal running an agent', () => {
  it('a promoted terminal is saved under its own pane id, the id it comes back as (round 7)', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    Object.assign(h.panes.get('p')!, { kind: 'shell', running: 'claude', adoptedId: 'conversation' })
    expect(JSON.parse(JSON.stringify(h.f.persist!())).collections[0].paneIds).toEqual(['p'])
    expect(h.shape()).toEqual([['Work', ['p']]])
  })
  it('a plain terminal or an ordinary pane keeps its own id', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    expect(JSON.parse(JSON.stringify(h.f.persist!())).collections[0].paneIds).toEqual(['p'])
  })
})

describe('a board that does not come back', () => {
  const big = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1']
  it('a declined offer stays declined, with restoring off', () => {
    const h = harness(big)
    h.f.loaded!({ suggestionDeclined: true, collections: [] })
    expect(h.view().suggestion).toEqual([])
    expect(JSON.parse(JSON.stringify(h.f.persist!())).suggestionDeclined).toBe(true)
  })
  it('groups need their panes, so loading alone brings none back', () => {
    const h = harness()
    h.f.loaded!({ collections: [{ id: 'a', name: 'A', paneIds: ['p'] }] })
    expect(h.shape()).toEqual([])
  })
})

describe('the tick', () => {
  it('a closed pane leaves its group, and the board is told', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    h.call(CH.collectionsAssign, 'q', 'new1')
    h.push.mockClear()
    h.panes.delete('q')
    void h.f.tick!()
    expect(h.shape()).toEqual([['Work', ['p']]])
    expect(h.push).toHaveBeenCalledTimes(1)
  })
  it('a partner summoned later joins its group', () => {
    const groups: string[][] = []
    const h = harness(['p', 'q'], groups)
    h.call(CH.collectionsCreate, 'Work', 'p')
    groups.push(['p', 'q'])
    void h.f.tick!()
    expect(h.shape()).toEqual([['Work', ['p', 'q']]])
  })
  it('nothing moved, nothing pushed', () => {
    const h = harness()
    h.call(CH.collectionsCreate, 'Work', 'p')
    h.push.mockClear()
    void h.f.tick!()
    expect(h.push).not.toHaveBeenCalled()
  })
})

describe('the folder offer', () => {
  const big = ['a1', 'a2', 'a3', 'b1', 'b2', 'c1']
  it('is made on a board that gains from it', () => {
    expect(harness(big).view().suggestion.map((s) => s.name)).toEqual(['a', 'b'])
  })
  it('accepted, it makes the groups, and is not offered while any are left', () => {
    const h = harness(big)
    h.call(CH.collectionsAnswerSuggestion, true)
    expect(h.shape()).toEqual([['a', ['a1', 'a2', 'a3']], ['b', ['b1', 'b2']]])
    expect(h.view().suggestion).toEqual([])
    h.call(CH.collectionsRemove, 'new1')
    expect(h.view().suggestion).toEqual([])
  })
  it('accepted, it counts as handled: every group disbanded, it is not offered again', () => {
    const h = harness(big)
    h.call(CH.collectionsAnswerSuggestion, true)
    h.call(CH.collectionsRemove, 'new1')
    h.call(CH.collectionsRemove, 'new2')
    expect(h.shape()).toEqual([])
    expect(h.view().suggestion).toEqual([])
    expect(JSON.parse(JSON.stringify(h.f.persist!())).suggestionAccepted).toBe(true)
  })
  it('accepted and saved, it stays handled after a restart', () => {
    const h = harness(big)
    h.f.loaded!({ suggestionAccepted: true, collections: [] })
    expect(h.view().suggestion).toEqual([])
  })
  it('a board saved by the build that remembered YES under an older key is offered it', () => {
    const h = harness(big)
    h.f.loaded!({ suggestionSeen: true, collections: [] })
    expect(h.view().suggestion.map((s) => s.name)).toEqual(['a', 'b'])
  })
  it('declined after disbanding, it stays declined', () => {
    const h = harness(big)
    h.call(CH.collectionsAnswerSuggestion, true)
    h.call(CH.collectionsRemove, 'new1')
    h.call(CH.collectionsRemove, 'new2')
    h.call(CH.collectionsAnswerSuggestion, false)
    expect(h.view().suggestion).toEqual([])
  })
  it('declined, it changes nothing and is gone for good', () => {
    const h = harness(big)
    h.call(CH.collectionsAnswerSuggestion, false)
    expect(h.shape()).toEqual([])
    expect(h.view().suggestion).toEqual([])
    expect(JSON.parse(JSON.stringify(h.f.persist!())).suggestionDeclined).toBe(true)
  })
  it('anything but a plain yes is a no', () => {
    const h = harness(big)
    h.call(CH.collectionsAnswerSuggestion, 'yes')
    expect(h.shape()).toEqual([])
  })
  it('is not made once you have a group of your own', () => {
    const h = harness(big)
    h.call(CH.collectionsCreate, 'Mine', 'a1')
    expect(h.view().suggestion).toEqual([])
  })
  it('never for demo panes', () => {
    const h = harness(big)
    for (const p of h.panes.values()) p.demo = {} as never
    expect(h.view().suggestion).toEqual([])
  })
})

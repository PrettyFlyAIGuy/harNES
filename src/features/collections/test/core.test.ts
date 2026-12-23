import { describe, it, expect } from 'vitest'
import {
  EMPTY, MAX_NAME, assign, cleanName, cleanState, collectionsSlice, create, folderLabels, keepTogether, moveBefore, prune, remove, rename,
  suggestFromFolders, suggestionHandled, toggleCollapsed, type CollectionsState,
} from '../core'

const state = (...groups: Array<[string, string[]]>): CollectionsState => ({
  suggestionDeclined: false,
  collections: groups.map(([id, paneIds]) => ({ id, name: id.toUpperCase(), collapsed: false, paneIds })),
})
const shape = (s: CollectionsState) => s.collections.map((c) => [c.id, c.paneIds])

describe('a name', () => {
  it('is trimmed, single spaced and capped', () => {
    expect(cleanName('  a   b ')).toBe('a b')
    expect(cleanName('x'.repeat(99))).toHaveLength(MAX_NAME)
  })
  it.each([[null], [5], [''], ['   ']])('%j is no name', (raw) => expect(cleanName(raw)).toBe(''))
})

describe('a saved file, in any state a person left it', () => {
  it.each([[undefined], [null], ['x'], [[]], [{}], [{ collections: 'x' }]])('%j is an empty board', (raw) => {
    expect(cleanState(raw)).toEqual(EMPTY)
  })
  it('keeps what is good', () => {
    const c = { id: 'a', name: 'WORK', collapsed: true, paneIds: ['p'] }
    expect(cleanState({ collections: [c], suggestionDeclined: true })).toEqual({ collections: [c], suggestionDeclined: true, suggestionAccepted: false })
    expect(cleanState({ collections: [c], suggestionAccepted: true }).suggestionAccepted).toBe(true)
  })
  it('drops what has no id, no name or no panes', () => {
    expect(cleanState({ collections: [{ name: 'x', paneIds: ['p'] }, { id: 'a', paneIds: ['p'] }, { id: 'b', name: 'x', paneIds: [] }, null] }).collections).toEqual([])
  })
  it('a pane in two groups stays in the first, and a repeated id is dropped', () => {
    const s = cleanState({ collections: [{ id: 'a', name: 'A', paneIds: ['p', 'p', 5] }, { id: 'b', name: 'B', paneIds: ['p', 'q'] }, { id: 'b', name: 'C', paneIds: ['r'] }] })
    expect(shape(s)).toEqual([['a', ['p']], ['b', ['q']]])
  })
  it('collapsed only when plainly so', () => {
    expect(cleanState({ collections: [{ id: 'a', name: 'A', paneIds: ['p'], collapsed: 'yes' }] }).collections[0]!.collapsed).toBe(false)
  })
  it('the slice drops panes no longer on the board, and groups left empty', () => {
    const s = collectionsSlice.clean({ collections: [{ id: 'a', name: 'A', paneIds: ['p', 'gone'] }, { id: 'b', name: 'B', paneIds: ['gone'] }] }, new Set(['p'])) as CollectionsState
    expect(shape(s)).toEqual([['a', ['p']]])
  })
})

describe('filing panes', () => {
  it('one group per pane: joining one leaves the other', () => {
    expect(shape(assign(state(['a', ['p', 'x']], ['b', ['q']]), ['p'], 'b'))).toEqual([['a', ['x']], ['b', ['q', 'p']]])
  })
  it('none takes it out, and a group left empty goes', () => {
    expect(shape(assign(state(['a', ['p']], ['b', ['q']]), ['p'], null))).toEqual([['b', ['q']]])
  })
  it('a group does not jump in the list because a pane joined it', () => {
    expect(assign(state(['a', ['p']], ['b', ['q', 'r']], ['c', ['s']]), ['r'], 'a').collections.map((c) => c.id)).toEqual(['a', 'b', 'c'])
  })
  it('moving a group\'s only pane to itself keeps the group', () => {
    expect(shape(assign(state(['a', ['p']]), ['p'], 'a'))).toEqual([['a', ['p']]])
  })
  it('a group that does not exist changes nothing', () => {
    const s = state(['a', ['p']])
    expect(assign(s, ['p'], 'nope')).toBe(s)
  })
  it('never changes the input', () => {
    const s = state(['a', ['p']], ['b', ['q']])
    assign(s, ['p'], 'b')
    expect(shape(s)).toEqual([['a', ['p']], ['b', ['q']]])
  })
})

describe('making a group', () => {
  it('holds the panes it was made with, at the end of the list', () => {
    const s = create(state(['a', ['p', 'q']]), 'n', ' New ', ['p'])
    expect(shape(s)).toEqual([['a', ['q']], ['n', ['p']]])
    expect(s.collections[1]).toMatchObject({ name: 'New', collapsed: false })
  })
  it('a name in use means that group, whatever its case', () => {
    expect(shape(create(state(['a', ['p']]), 'n', 'a', ['q']))).toEqual([['a', ['p', 'q']]])
  })
  it('no name or no panes makes nothing', () => {
    const s = state(['a', ['p']])
    expect(create(s, 'n', '  ', ['q'])).toBe(s)
    expect(create(s, 'n', 'x', [])).toBe(s)
  })
})

describe('changing a group', () => {
  it('renames, unless blank or taken', () => {
    const s = state(['a', ['p']], ['b', ['q']])
    expect(rename(s, 'a', 'New').collections[0]!.name).toBe('New')
    expect(rename(s, 'a', ' ')).toBe(s)
    expect(rename(s, 'a', 'b')).toBe(s)
    expect(rename(s, 'a', 'a').collections[0]!.name).toBe('a')
  })
  it('disbanding leaves nothing of the group', () => {
    expect(shape(remove(state(['a', ['p']], ['b', ['q']]), 'a'))).toEqual([['b', ['q']]])
  })
  it('opens and closes', () => {
    const shut = toggleCollapsed(state(['a', ['p']], ['b', ['q']]), 'a')
    expect(shut.collections.map((c) => c.collapsed)).toEqual([true, false])
    expect(toggleCollapsed(shut, 'a').collections[0]!.collapsed).toBe(false)
  })
})

describe('moving a group', () => {
  const order = (s: CollectionsState) => s.collections.map((c) => c.id)
  const s = state(['a', ['p']], ['b', ['q']], ['c', ['r']])
  it('goes just before the one it is dropped on, either way', () => {
    expect(order(moveBefore(s, 'c', 'a'))).toEqual(['c', 'a', 'b'])
    expect(order(moveBefore(s, 'a', 'c'))).toEqual(['b', 'a', 'c'])
  })
  it('onto itself, or where it already is, changes nothing', () => {
    expect(moveBefore(s, 'a', 'a')).toBe(s)
    expect(moveBefore(s, 'a', 'b')).toBe(s)
  })
  it('a group that does not exist changes nothing', () => {
    expect(moveBefore(s, 'nope', 'a')).toBe(s)
    expect(moveBefore(s, 'a', 'nope')).toBe(s)
  })
})

describe('as the board changes', () => {
  it('a closed pane leaves, and an emptied group goes', () => {
    expect(shape(prune(state(['a', ['p', 'q']], ['b', ['r']]), new Set(['p'])))).toEqual([['a', ['p']]])
  })
  it('nothing gone hands back the same record, so nothing is pushed', () => {
    const s = state(['a', ['p']])
    expect(prune(s, new Set(['p', 'x']))).toBe(s)
  })
  it('a duo\'s partner joins its group, whichever arrived first', () => {
    expect(shape(keepTogether(state(['a', ['p']]), [['p', 'q']]))).toEqual([['a', ['p', 'q']]])
    expect(shape(keepTogether(state(['a', ['q']]), [['p', 'q']]))).toEqual([['a', ['p', 'q']]])
  })
  it('a duo split across groups settles in the first member\'s', () => {
    expect(shape(keepTogether(state(['a', ['p']], ['b', ['q', 'r']]), [['p', 'q']]))).toEqual([['a', ['p', 'q']], ['b', ['r']]])
  })
  it('nothing to do hands back the same record', () => {
    const s = state(['a', ['p', 'q']])
    expect(keepTogether(s, [['p', 'q'], ['x', 'y']])).toBe(s)
  })
})

describe('the folder suggestion', () => {
  const pane = (i: number, parent: string) => ({ id: `p${i}`, cwd: `${parent}/app${i}` })
  const board = [pane(1, '/h/projects-fern'), pane(2, '/h/projects-fern'), pane(3, '/h/projects-fern'), pane(4, '/h/games'), pane(5, '/h/games'), pane(6, '/h/art')]
  it('offers each folder holding two or more, under its real name, verbatim', () => {
    expect(suggestFromFolders(board, '/h')).toEqual([
      { name: 'projects-fern', label: 'projects-fern', paneIds: ['p1', 'p2', 'p3'] },
      { name: 'games', label: 'games', paneIds: ['p4', 'p5'] },
    ])
  })
  it('two folders with one name are told apart by the shortest run of parents', () => {
    const list = [...[1, 2].map((i) => pane(i, '/h/a/work')), ...[3, 4].map((i) => pane(i, '/h/b/work')), ...[5, 6].map((i) => pane(i, '/h/fern'))]
    expect(suggestFromFolders(list, '/h').map((g) => g.label)).toEqual(['a/work', 'b/work', 'fern'])
  })
  it('a small board is not offered anything', () => {
    expect(suggestFromFolders(board.slice(0, 5), '/h')).toEqual([])
  })
  it('a flat ~/code gains nothing, so nothing is offered', () => {
    expect(suggestFromFolders([1, 2, 3, 4, 5, 6].map((i) => pane(i, '/h/code')), '/h')).toEqual([])
  })
  it('home itself is not a name anyone chose', () => {
    const list = [...[1, 2].map((i) => pane(i, '/h')), ...[3, 4].map((i) => pane(i, '/h/a')), ...[5, 6].map((i) => pane(i, '/h/b'))]
    expect(suggestFromFolders(list, '/h').map((g) => g.name)).toEqual(['a', 'b'])
  })
  it('nor is a hidden folder', () => {
    const list = [...[1, 2].map((i) => pane(i, '/h/.wt')), ...[3, 4].map((i) => pane(i, '/h/a')), ...[5, 6].map((i) => pane(i, '/h/b'))]
    expect(suggestFromFolders(list, '/h').map((g) => g.name)).toEqual(['a', 'b'])
  })
  it('a trailing slash on a folder changes nothing', () => {
    expect(suggestFromFolders(board.map((p) => ({ ...p, cwd: `${p.cwd}/` })), '/h/')).toHaveLength(2)
  })
})

describe('a folder label', () => {
  it('is the folder name when it is the only one', () => {
    expect([...folderLabels(['/u/x/projects-a', '/u/x/fern']).values()]).toEqual(['projects-a', 'fern'])
  })
  it('grows parent by parent until it is unique', () => {
    expect([...folderLabels(['/u/a/c/work', '/u/b/c/work', '/u/d/work']).values()]).toEqual(['a/c/work', 'b/c/work', 'd/work'])
  })
  it('ignores a trailing slash', () => {
    expect(folderLabels(['/u/a/']).get('/u/a/')).toBe('a')
  })
})

describe('an answered offer', () => {
  it('is handled whether it was dismissed or taken', () => {
    expect(suggestionHandled(EMPTY)).toBe(false)
    expect(suggestionHandled({ ...EMPTY, suggestionDeclined: true })).toBe(true)
    expect(suggestionHandled({ ...EMPTY, suggestionAccepted: true })).toBe(true)
  })
})


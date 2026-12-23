import { createChangeGate, keepUnchanged, sameCard, type CardFacts } from '@core/reconcile'

const board = (over: object = {}) => ({
  sessions: [{ id: 'a', peek: 'x' }, { id: 'b', peek: 'y' }],
  terminals: [{ id: 't', status: 'idle' }],
  settings: { n: 1 },
  other: 1,
  ...over,
})
const fresh = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

describe('what did not change keeps its object', () => {
  it('a pane nothing happened to', () => {
    const prev = board()
    const next = fresh(prev)
    next.sessions[1]!.peek = 'moved'
    const kept = keepUnchanged(prev, next)
    expect(kept.sessions[0]).toBe(prev.sessions[0])
    expect(kept.sessions[1]).toBe(next.sessions[1])
    expect(kept.sessions[1]!.peek).toBe('moved')
    expect(kept.terminals[0]).toBe(prev.terminals[0])
  })
  it('settings likewise, unless they moved', () => {
    const prev = board()
    expect(keepUnchanged(prev, fresh(prev)).settings).toBe(prev.settings)
    const next = board({ settings: { n: 2 } })
    expect(keepUnchanged(prev, next).settings).toBe(next.settings)
  })
  it('a pane new to the board, and one gone from it', () => {
    const prev = board()
    const next = board({ sessions: [{ id: 'c', peek: 'z' }] })
    expect(keepUnchanged(prev, next).sessions.map((s) => s.id)).toEqual(['c'])
  })
  it('the order comes from the new board', () => {
    const prev = board()
    const next = fresh(prev)
    next.sessions.reverse()
    expect(keepUnchanged(prev, next).sessions.map((s) => s.id)).toEqual(['b', 'a'])
  })
  it('everything else is the new board\'s', () => {
    expect(keepUnchanged(board(), board({ other: 2 })).other).toBe(2)
  })
})

describe('whether a card redraws', () => {
  const facts = (over: Partial<CardFacts> = {}): CardFacts => ({
    s: S, activeId: 'x', expandedBand: false, lungingHere: '', dragging: false, editing: false,
    settings: SET, now: 1, alwaysDraw: false, featureStamp: '', ...over,
  })
  const S = { id: 'a' }, SET = {}
  it('not when nothing it shows moved', () => expect(sameCard(facts(), facts())).toBe(true))
  it('not when the focus moves between two other cards', () => {
    expect(sameCard(facts({ activeId: 'x' }), facts({ activeId: 'y' }))).toBe(true)
  })
  it('when the focus arrives or leaves', () => {
    expect(sameCard(facts({ activeId: 'x' }), facts({ activeId: 'a' }))).toBe(false)
    expect(sameCard(facts({ activeId: 'a' }), facts({ activeId: 'x' }))).toBe(false)
  })
  it.each<[string, Partial<CardFacts>]>([
    ['its session', { s: { id: 'a' } }],
    ['its band', { expandedBand: true }],
    ['a lunge', { lungingHere: 'a' }],
    ['a drag', { dragging: true }],
    ['a rename', { editing: true }],
    ['settings', { settings: {} }],
    ['the clock', { now: 2 }],
    ['what features report', { featureStamp: 'x' }],
  ])('when %s changes', (_n, over) => {
    expect(sameCard(facts(), facts(over))).toBe(false)
  })
  it('always, for a card that draws other cards\' details', () => {
    expect(sameCard(facts({ alwaysDraw: true }), facts({ alwaysDraw: true }))).toBe(false)
    expect(sameCard(facts({ alwaysDraw: true }), facts())).toBe(false)
  })
})

describe('not resending a board', () => {
  it('the first always goes, a repeat does not, a change does', () => {
    const g = createChangeGate()
    expect(g.changed('a')).toBe(true)
    expect(g.changed('a')).toBe(false)
    expect(g.changed('b')).toBe(true)
  })
  it('after a reset it goes again: a reloaded window has nothing', () => {
    const g = createChangeGate()
    g.changed('a')
    g.reset()
    expect(g.changed('a')).toBe(true)
  })
})

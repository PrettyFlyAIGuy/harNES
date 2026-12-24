/** SPLIT shows at the press what it did: nothing else on the stage moves until another card is clicked (2026-12-23). */
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { drawnOrder, HELD_ALONE, isHeld, reconcile, removeSession, setActive, type StageState, takesPlaceOf, togglePin, visiblePanes } from '../src/core/stage'

vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {} }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

const { StageArea } = await import('../src/renderer/components/StageArea')
const pane = (id: string, slot: number) => ({
  id, slot, title: id.toUpperCase(), kind: 'agent', status: 'idle', needsReason: null, ports: [], cwd: `/p/${id}`, agentId: 'claude',
  aiTitle: null, model: null, originalModel: null, launchModel: null, effort: null, mercs: [], context: null,
})
const draw = (stage: StageState): string => renderToStaticMarkup(h(StageArea as never, {
  sessions: [pane('a', 1), pane('b', 2)], terminals: [], stage, systemId: 'nes-01', terminalFont: 'mono', terminalFontSize: 13, onFocus() {}, onStart() {},
} as never))
const lit = (html: string): number => html.split('stage-split held').length - 1

describe('SPLIT', () => {
  const alone: StageState = { active: 'a', pinned: [] }
  it('one press: lit in the title, and a line says what comes next', () => {
    const held = togglePin(alone, 'a')
    expect(isHeld(alone)).toBe(false)
    expect(isHeld(held)).toBe(true)
    expect(lit(draw(alone))).toBe(0)
    expect(draw(alone)).not.toContain(HELD_ALONE[1])
    expect(lit(draw(held))).toBe(1)
    expect(draw(held)).toContain(HELD_ALONE[1])
  })
  it('a second press puts both out', () => {
    const html = draw(togglePin(togglePin(alone, 'a'), 'a'))
    expect(lit(html)).toBe(0)
    expect(html).not.toContain(HELD_ALONE[1])
  })
  it('another card clicked: it opens beside the held one, the line goes and the badge is on that one', () => {
    const two = setActive(togglePin(alone, 'a'), 'b')
    const html = draw(two)
    expect(two).toEqual({ active: 'b', pinned: ['a'] })
    expect(html).toContain('data-stage-pane="a"')
    expect(html).toContain('data-stage-pane="b"')
    expect(html).not.toContain(HELD_ALONE[1])
    expect(html).toContain('SPLIT')
    expect(lit(html)).toBe(0)
  })
  it('with two panes there, holding the second is lit without the line', () => {
    const html = draw(togglePin({ active: 'b', pinned: ['a'] }, 'b'))
    expect(lit(html)).toBe(1)
    expect(html).not.toContain(HELD_ALONE[1])
  })
  it('to and fro between two panes: both stay, the first held, the second not, and neither changes places', () => {
    const two = setActive(togglePin(alone, 'a'), 'b')
    const back = setActive(two, 'a')
    expect(back).toEqual({ active: 'a', pinned: ['a'], beside: ['b'] })
    expect(isHeld(back)).toBe(true)
    expect(drawnOrder(visiblePanes(two), visiblePanes(back))).toEqual(visiblePanes(two))
    expect(setActive(back, 'b')).toEqual(two)
    expect(draw(back)).not.toContain(HELD_ALONE[1])
  })
  it('the next card takes the place of the one not held, whichever of the two you were in', () => {
    const two = setActive(togglePin(alone, 'a'), 'b')
    for (const s of [two, setActive(two, 'a')]) {
      expect(takesPlaceOf(s, 'c')).toBe('b')
      expect(visiblePanes(setActive(s, 'c'))).toEqual(['c', 'a'])
    }
  })
  it('SPLIT again in the held one is the way back to one pane', () => {
    const back = setActive(setActive(togglePin(alone, 'a'), 'b'), 'a')
    expect(togglePin(back, 'a')).toEqual({ active: 'a', pinned: [] })
  })
  it('four panes: clicking through them loses none, and a fifth takes the place of the one not held', () => {
    let s: StageState = alone
    for (const [hold, next] of [['a', 'b'], ['b', 'c'], ['c', 'd']] as const) s = setActive(togglePin(s, hold), next)
    for (const id of ['a', 'c', 'b', 'd', 'a']) {
      s = setActive(s, id)
      expect([...visiblePanes(s)].sort()).toEqual(['a', 'b', 'c', 'd'])
    }
    expect(visiblePanes(setActive(s, 'e')).sort()).toEqual(['a', 'b', 'c', 'e'])
  })
  it('closed: the one beside takes the stage, and a closed one beside is gone', () => {
    const back: StageState = { active: 'a', pinned: ['a'], beside: ['b'] }
    expect(reconcile(back, ['b', 'c'])).toEqual({ active: 'b', pinned: [] })
    expect(removeSession(back, 'a', 'c')).toEqual({ active: 'b', pinned: [] })
    expect(visiblePanes(reconcile(back, ['a', 'c']))).toEqual(['a'])
  })
  it('of three, the active one goes to the wide place', () => {
    expect(drawnOrder(['c', 'a', 'b'], ['a', 'c', 'b'])).toEqual(['a', 'c', 'b'])
  })
})

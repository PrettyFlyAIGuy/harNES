/**
 * The summoning rite's timing.
 *
 * The beats ARE the design here - a rite that silently grew a beat, or that
 * lit its ring at the wrong rate, looks like a slightly different animation
 * rather than like a bug, and would never be caught in a screenshot. So the
 * sequence is pure and asserted.
 */

import { describe, it, expect } from 'vitest'
import { RITE, beatAt, runesLit } from '../ui/SummonRite'

describe('beatAt', () => {
  it('runs sigil, mark, done - in that order and no other', () => {
    expect(beatAt(0)).toBe('sigil')
    expect(beatAt(RITE.mark - 1)).toBe('sigil')
    expect(beatAt(RITE.mark)).toBe('mark')
    expect(beatAt(RITE.done - 1)).toBe('mark')
    expect(beatAt(RITE.done)).toBe('done')
  })

  it('has no flash beat: it flashed the whole window light grey (2026-12-03)', () => {
    expect(Object.keys(RITE)).not.toContain('flash')
    for (let t = 0; t <= RITE.done + 100; t += 10) expect(beatAt(t)).not.toBe('flash')
  })

  it('never goes back, however coarse the clock', () => {
    // A 40ms interval can skip; the sequence must still be monotonic.
    const rank = { sigil: 0, mark: 1, done: 2 }
    let last = -1
    for (let t = 0; t <= RITE.done + 200; t += 37) {
      const r = rank[beatAt(t)]
      expect(r).toBeGreaterThanOrEqual(last)
      last = r
    }
  })

  it('ends, and stays ended', () => {
    expect(beatAt(RITE.done + 5_000)).toBe('done')
  })

  it('is over fast enough to stay a flourish', () => {
    // A rite that can hold the interface open has stopped being a flourish.
    expect(RITE.done).toBeLessThanOrEqual(2000)
  })
})

describe('runesLit', () => {
  it('draws the ring across the first beat and no further', () => {
    expect(runesLit(0)).toBe(0)
    expect(runesLit(RITE.mark / 2)).toBe(6)
    expect(runesLit(RITE.mark)).toBe(12)
  })

  it('never lights a partial rune, and never exceeds the ring', () => {
    for (let t = -50; t <= RITE.done; t += 13) {
      const n = runesLit(t)
      expect(Number.isInteger(n)).toBe(true)
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThanOrEqual(12)
    }
  })

  it('only ever adds runes as time moves on', () => {
    let last = 0
    for (let t = 0; t <= RITE.mark; t += 11) {
      const n = runesLit(t)
      expect(n).toBeGreaterThanOrEqual(last)
      last = n
    }
  })
})

describe('the rite’s root element', () => {
  it('carries its beat as data-beat, never as a class a child rule could match', async () => {
    // It was class `rite-${beat}`. On the mark beat the root became `.rite-mark`,
    // the mark's centring rule (left/top 50%, translate -50%), and the whole rite
    // shrank to a half-board box in the middle of the board: the opaque black
    // square behind the Codex spinner in a screen recording.
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { SummonRite } = await import('../ui/SummonRite')
    const html = renderToStaticMarkup(createElement(SummonRite, { agentId: 'codex', onDone: () => {} }))
    expect(html).toMatch(/^<div class="rite" data-beat="sigil"/)
  })
})

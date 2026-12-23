/** Where a file goes when it is let go: every spot in the window has an answer (core/dropTarget). */
import { describe, expect, it } from 'vitest'
import { dropEffect, dropHint, dropTarget, type DropScene } from '@core/dropTarget'

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom })
const scene = (over: Partial<DropScene> = {}): DropScene => ({
  covered: false, stage: null, card: null, active: null, has: () => true,
  boxes: [{ id: 'a', box: box(300, 60, 700, 900) }, { id: 'b', box: box(710, 60, 1100, 900) }], ...over,
})

describe('dropTarget', () => {
  it('the pane under the pointer, then the card, then the nearest pane', () => {
    expect(dropTarget(800, 200, scene({ stage: 'b' }))).toEqual({ kind: 'pane', id: 'b', via: 'pane' })
    expect(dropTarget(100, 200, scene({ card: 'z' }))).toEqual({ kind: 'pane', id: 'z', via: 'card' })
    expect(dropTarget(100, 850, scene())).toMatchObject({ id: 'a', via: 'near' })
    expect(dropTarget(1300, 400, scene())).toMatchObject({ id: 'b', via: 'near' })
    expect(dropTarget(900, 10, scene())).toMatchObject({ id: 'b', via: 'near' })
  })
  it('between two panes as near as each other: the active one, which comes first', () => {
    expect(dropTarget(705, 400, scene())).toMatchObject({ id: 'a' })
  })
  it('the card of a pane that has closed is no target', () => {
    expect(dropTarget(100, 200, scene({ card: 'gone', has: (id) => id !== 'gone' }))).toMatchObject({ id: 'a', via: 'near' })
  })
  it('the stage has stopped and shows no pane: the active one takes it, and no new pane is opened', () => {
    expect(dropTarget(5, 5, scene({ boxes: [], active: 'b' }))).toEqual({ kind: 'pane', id: 'b', via: 'near' })
    expect(dropTarget(5, 5, scene({ boxes: [], active: 'b', has: () => false }))).toEqual({ kind: 'folder' })
  })
  it('nothing on the stage opens a folder; a screen over the board takes nothing', () => {
    expect(dropTarget(5, 5, scene({ boxes: [] }))).toEqual({ kind: 'folder' })
    expect(dropTarget(800, 200, scene({ stage: 'b', covered: true }))).toEqual({ kind: 'covered' })
  })
})

it('answers only what the other program allows, and never move', () => {
  for (const a of ['copy', 'copyLink', 'copyMove', 'all', 'uninitialized']) expect(dropEffect(a)).toBe('copy')
  expect(dropEffect('link')).toBe('link')
  expect(dropEffect('linkMove')).toBe('link')
  expect(dropEffect('move')).toBe('none')
  expect(dropEffect('none')).toBe('none')
})

it('the hint says which pane, or what stands in the way', () => {
  const to = { kind: 'pane', id: 'a', via: 'pane' } as const
  expect(dropHint(to, 'P3 EMBERLY')).toBe('DROP INTO P3 EMBERLY')
  expect(dropHint(to, 'P3 EMBERLY', 'none')).toContain('⌘')
  expect(dropHint({ kind: 'covered' }, '')).toBe('CLOSE THIS SCREEN TO DROP A FILE')
})

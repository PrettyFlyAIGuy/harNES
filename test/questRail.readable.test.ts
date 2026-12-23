/** WHAT COUNTS AS A ROW IN FRONT OF SOMEBODY: most of it, its title included, nothing over it. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readable } from '../src/renderer/components/QuestRail'

afterEach(() => vi.unstubAllGlobals())
/** A list 0..400 with its head to 60, one row at `top` and `height`, and what the page finds at a point. */
function at(top: number, height: number, over?: (y: number) => boolean) {
  const row = { getBoundingClientRect: () => ({ top, bottom: top + height, height, left: 0, width: 300 }), contains: (x: unknown) => x === row }
  const other = {}
  const list = {
    clientHeight: 400, getBoundingClientRect: () => ({ top: 0, bottom: 400 }), contains: () => true,
    querySelector: (q: string) => (q === '.rail-head' ? { getBoundingClientRect: () => ({ bottom: 60 }) } : row),
  }
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal('document', { elementFromPoint: (_x: number, y: number) => (over?.(y) ? other : y >= top && y < top + height ? row : other) })
  return readable(list as unknown as HTMLElement, [{ id: 'x' }]).length === 1
}

describe('readable', () => {
  it('the whole row, or most of it from its top', () => {
    expect(at(100, 120)).toBe(true)
    expect(at(320, 120)).toBe(true)
  })
  it('not a sliver, not one whose title is under the head or above the list', () => {
    expect(at(388, 120)).toBe(false)
    expect(at(350, 120)).toBe(false)
    expect(at(20, 120)).toBe(false)
    expect(at(-60, 120)).toBe(false)
  })
  it('not with something over either end, though it lies in the same list', () => {
    expect(at(100, 120, (y) => y < 130)).toBe(false)
    expect(at(100, 120, (y) => y > 190)).toBe(false)
  })
  it('a row taller than the list, when it fills it from its top', () => {
    expect(at(60, 900)).toBe(true)
    expect(at(200, 900)).toBe(false)
  })
})

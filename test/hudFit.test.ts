/** The top bar in a narrow window (core/hudFit): what goes, in order, so YOUR TURN is never cut off. */
import { readFileSync } from 'node:fs'
import { TURN_NARROW_PX, TURN_WIDE_PX, hudLevel } from '@core/hudFit'

// Measured on the demo board, 2026-12-21, with SUMMONS showing: brand 196, counts 408, UPTIME 97, WORKING 05.
const bar = { fixed: 604, uptime: 97, last: 127 }

describe('the top bar gives way in order', () => {
  it('everything, then UPTIME goes, then YOUR TURN narrows, then WORKING goes', () => {
    const at = (room: number) => hudLevel({ ...bar, room })
    expect(at(604 + 97 + 264 + 127)).toBe(0)
    expect(at(604 + 97 + 264 + 126)).toBe(1)
    expect(at(604 + 264 + 127)).toBe(1)
    expect(at(604 + 264 + 126)).toBe(2)
    expect(at(604 + 212 + 127)).toBe(2)
    expect(at(604 + 212 + 126)).toBe(3)
  })
  it('never goes back up as the window narrows, and YOUR TURN fits from the smallest window (840, 24 of it padding)', () => {
    let last = 0
    for (let room = 1500; room >= 816; room--) {
      const l = hudLevel({ ...bar, room })
      expect(l).toBeGreaterThanOrEqual(last)
      last = l
      expect(bar.fixed + (l < 1 ? bar.uptime : 0) + (l < 2 ? TURN_WIDE_PX : TURN_NARROW_PX)).toBeLessThanOrEqual(room)
    }
  })
  it('an empty last zone asks for no room', () => {
    expect(hudLevel({ ...bar, last: 0, room: 604 + 97 + 264 })).toBe(0)
  })
  it('the stylesheet draws the two widths it counts with', () => {
    const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8')
    expect(css).toMatch(new RegExp(`\\.zone\\.nowzone \\{[^}]*width: ${TURN_WIDE_PX}px`))
    expect(css).toMatch(new RegExp(`\\.hud\\.fit-2 [^{]*\\.nowzone[^{]*\\{[^}]*width: ${TURN_NARROW_PX}px`))
  })
})

/**
 * A PANE'S NUMBER stands on one line at any count, P129 too: the name beside it
 * gives way, never the number. Read from the stylesheet; how it looks at every
 * size was measured on the drawn page.
 */
import { readFileSync } from 'node:fs'

const css = readFileSync('src/renderer/styles.css', 'utf8')
const rule = (sel: string): string => css.split('\n').find((l) => l.startsWith(`${sel} {`)) ?? ''

describe('the number of a pane', () => {
  it('on a card neither wraps nor shrinks, and the name is what is cut', () => {
    expect(rule('.party-slot')).toContain('flex: none')
    expect(rule('.party-slot')).toContain('white-space: nowrap')
    expect(rule('.pcard-title')).toContain('text-overflow: ellipsis')
  })
  it('is as large as the name, in FULL and in COMPACT', () => {
    const size = (s: string): string | undefined => /font-size: (\d+px)/.exec(s)?.[1]
    expect(size(rule('.party-slot'))).toBe(size(rule('.pcard-name')))
    expect(size(rule('.pcard.compact .party-slot'))).toBe(size(rule('.pcard.compact .pcard-title')))
  })
  it('under YOUR TURN too', () => {
    expect(rule('.now-slot')).toContain('white-space: nowrap')
    expect(rule('.yourturn .now-slot')).toContain('flex: none')
  })
})

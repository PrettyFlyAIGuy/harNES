/**
 * THE GROUP CONTROL IN THE CARD'S CORNER. The rail's corner places it, left of
 * the star (see test/rail.cardCorner.test.ts); this sheet only draws its box.
 * It used to place itself too (top 2px, right 22px), and since this sheet loads
 * after the rail's, that won: the control sat 6px over the star and across the
 * card's top frame. It is also a tab stop now, like the star.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

const here = path.resolve(__dirname, '..')
const css = readFileSync(path.join(here, 'styles.css'), 'utf8')
const tsx = readFileSync(path.join(here, 'ui/GroupPicker.tsx'), 'utf8')
const rule = (sel: string) =>
  [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim() === sel).map((m) => m[2]!).join(';')

describe('the group control on a card', () => {
  it('is the star’s 18px box', () => {
    expect(rule('.rail .cg-pick')).toMatch(/width: 18px; height: 18px/)
  })
  it('never places itself or hides itself: the rail’s corner does both', () => {
    expect(css).not.toMatch(/\.cg-pick[^{]*\{[^}]*(position|\btop:|\bright:|\bleft:|opacity)/)
  })
  it('the keyboard reaches it and opens it', () => {
    expect(tsx).toMatch(/tabIndex=\{0\}/)
    expect(tsx).toMatch(/e\.key !== 'Enter' && e\.key !== ' '/)
  })
})

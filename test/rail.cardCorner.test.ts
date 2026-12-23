/**
 * THE CARD'S TOP-RIGHT CORNER: the group control and the star, side by side.
 *
 * Seen in a screenshot: the two boxes crossed each other and the card's top
 * frame. Each was placed by its own absolute coordinates, the picker's set in
 * two stylesheets (the collections feature's and the rail's), and the one that
 * loaded last (the feature's, top 2px / right 22px) won: 6px over the star and
 * across the frame. Now one flex row places both. Drawn to markup and read from
 * the stylesheet; the smokes measure the real layout, and the collections
 * feature's own test holds its control to the same box.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { DEFAULT_SETTINGS } from '@core/settings'
import { PartyRail } from '../src/renderer/components/PartyRail'
import type { Session } from '@shared/types'

const session = (over: Partial<Session> = {}): Session => ({
  id: 'p', slot: 3, title: 'harNES', aiTitle: null, cwd: '/p/harNES', projectSlug: '-p-harNES', model: 'claude-fable-5-2',
  status: 'idle', needsReason: null, context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null,
  lastPromptAt: Date.now() - 60_000, configDir: null, agentId: 'claude', kind: 'agent', ports: [], ...over,
}) as Session

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

function draw(s: Session, cardAction?: (id: string) => unknown) {
  const noop = () => {}
  return renderToStaticMarkup(createElement(PartyRail, {
    sessions: [s], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: DEFAULT_SETTINGS, systemId: 'ff1', cardAction,
  } as never))
}
/** A feature's control, as a feature hands it over (the collections group picker is one). */
const picker = () => createElement('span', { className: 'feature-ctl', role: 'button', tabIndex: 0 }, '▤')
/** The corner's children's classes, in order. */
const corner = (html: string) => {
  const m = /<span class="pcard-corner">(.*?)<\/span><button/.exec(html)
  return m ? [...m[1]!.matchAll(/class="([^"]+)"/g)].map((c) => c[1]) : null
}

const css = readFileSync('src/renderer/styles.css', 'utf8')
/** The declarations of every rule whose selector is exactly `sel`, in order. */
const rules = (text: string, sel: string) =>
  [...text.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim() === sel).map((m) => m[2]!)

describe('the card corner', () => {
  it('with both: the group control first, the star outermost, in one corner outside the card button', () => {
    expect(corner(draw(session(), picker))).toEqual(['feature-ctl', 'pcard-fav '])
  })
  it('star only, when no feature offers a control: no gap is left for one', () => {
    expect(corner(draw(session()))).toEqual(['pcard-fav '])
    expect(corner(draw(session(), () => null))).toEqual(['pcard-fav '])
  })
  it('a pinned card draws its star on, with or without the control', () => {
    expect(corner(draw(session({ railPinned: true }), picker))).toEqual(['feature-ctl', 'pcard-fav on'])
    expect(corner(draw(session({ railPinned: true })))).toEqual(['pcard-fav on'])
  })
  it('is one row, inside the 2px frame and 8px padding, centred on the 20px title row, 4px between boxes', () => {
    const decl = rules(css, '.rail .pcard-corner').join(';')
    expect(decl).toMatch(/position: absolute/)
    expect(decl).toMatch(/display: flex/)
    expect(decl).toMatch(/gap: 4px/)
    expect(decl).toMatch(/top: 11px; right: 10px/)
  })
  it('the star is an 18px box that does not place itself (the corner does)', () => {
    const star = rules(css, '.rail .pcard-fav').join(';')
    expect(star).toMatch(/width: 18px; height: 18px/)
    expect(star).not.toMatch(/position|\btop:|\bright:|\bleft:/)
  })
  it('the title gives way only while the boxes show: 22px for one, 44px for two; a pinned star always', () => {
    const one = /([^{}]+)\{\s*padding-right: 22px;\s*\}/.exec(css)![1]!
    expect(one).toMatch(/\.pcard-fav\.on/)
    expect(one).toMatch(/\.pcard:is\(:hover, :focus-visible\)/)
    const two = /([^{}]+)\{\s*padding-right: 44px;\s*\}/.exec(css)![1]!
    expect(two).toMatch(/:nth-child\(2\)/)
    // Hidden, nothing reserved: the name has the whole row.
    expect(rules(css, '.pcard > .pcard-top').at(-1)).toMatch(/padding-right: 0;/)
  })
  it('a hidden box takes no clicks; the focus ring stays inside the 4px gap', () => {
    expect(rules(css, '.rail .pcard-corner > *').join(';')).toMatch(/opacity: 0; pointer-events: none/)
    expect(rules(css, '.rail .pcard-corner > :focus-visible').join(';')).toMatch(/outline: 2px solid var\(--hn-accent\); outline-offset: 1px/)
  })
})

describe('the card corner on Handheld', () => {
  it('draws both boxes in the dark ink, as the card frames are; a pinned star is cut out in the ground', () => {
    expect(rules(css, ':root[data-system="gb-01"] .rail .pcard-fav.on').join(';')).toMatch(/color: var\(--hn-bg\)/)
    expect(rules(css, ':root[data-system="gb-01"] .rail .pcard-corner > :not(.on)').join(';')).toMatch(/border-color: var\(--hn-text\); color: var\(--hn-text\)/)
  })
})

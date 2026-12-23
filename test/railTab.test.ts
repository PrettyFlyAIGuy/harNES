/**
 * THE COLLAPSED RAIL TABS, PARTY and QUEST LOG: one layout, mirror images, a
 * caret above each word, and a slot at the foot with the one signal worth
 * reading through a closed rail. Drawn to markup and read from the stylesheet.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { RailTab, mercSlot, panesNeedingYou, railTabText } from '../src/renderer/components/RailTab'
import type { NeedsReason, Session } from '@shared/types'

const draw = (side: 'party' | 'quest', count: number) => renderToStaticMarkup(createElement(RailTab, { side, count, onOpen: () => {} }))
const css = readFileSync('src/renderer/styles.css', 'utf8')
const rule = (sel: string) =>
  [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim() === sel).map((m) => m[2]!).join(';')

describe('both tabs', () => {
  it('are the same button: same class, same children in the same order; only the column differs', () => {
    const shape = (html: string) => html.replace(/rail-tab-(party|quest)"/, 'rail-tab-X"').replace(/title="[^"]*"|aria-label="[^"]*"|aria-keyshortcuts="[^"]*"/g, '').replace(/>[^<]+</g, '><')
    expect(shape(draw('party', 0))).toBe(shape(draw('quest', 0)))
  })
  it('draw the caret above the word, and no ▸ or ◂ character', () => {
    for (const side of ['party', 'quest'] as const) {
      const html = draw(side, 0)
      expect(html).toMatch(/<button[^>]*class="rail-tab"[^>]*><svg class="rail-tab-caret"[^>]*>.*?<\/svg><span class="rail-tab-label">(PARTY|QUEST LOG)<\/span><span class="rail-tab-slot"/)
      expect(html).not.toMatch(/[▸◂]/)
    }
  })
  it('the quest log’s caret is the party’s, mirrored', () => {
    expect(rule('.rail-tab-quest .rail-tab-caret')).toMatch(/transform: scaleX\(-1\)/)
  })
  it('share the metrics: 26 x 152, 2px frame, 8px padding and gap, 13px/16px with 1px tracking', () => {
    const d = rule('.rail-tab')
    for (const m of [/width: 26px; height: 152px; padding: 8px 0/, /gap: 8px/, /border: 2px solid var\(--hn-ink-small\); border-radius: 0/, /font: 400 13px\/16px var\(--hn-font-label\); letter-spacing: 1px/, /writing-mode: horizontal-tb/]) expect(d).toMatch(m)
    expect(rule('.rail-tab-label')).toMatch(/writing-mode: vertical-rl; text-orientation: sideways; white-space: nowrap/)
    expect(rule('.rail-tab-caret')).toMatch(/width: 6px; height: 10px/)
    expect(rule('.rail-tab-slot')).toMatch(/flex: 0 0 16px/)
    expect(rule('.rail-tab:focus-visible')).toMatch(/outline: 2px solid var\(--hn-accent\); outline-offset: 2px/)
  })
  it('sit under the stage’s spacer, so their tops meet the stage frame', () => {
    expect(draw('party', 0)).toMatch(/^<div class="rail-tab-col rail-tab-party"><div class="rail-head rail-head-spacer" aria-hidden="true">/)
  })
  it('say the shortcut to assistive tech', () => {
    expect(draw('party', 0)).toContain('aria-keyshortcuts="Meta+B"')
    expect(draw('quest', 0)).toContain('aria-keyshortcuts="Meta+J"')
  })
})

describe('the PARTY signal', () => {
  const s = (status: Session['status'], needsReason: NeedsReason | null = null) => ({ status, needsReason })
  it('counts HELP and FAILED only', () => {
    expect(panesNeedingYou([s('needs-you', 'asked'), s('needs-you', 'failed'), s('needs-you', 'done'), s('working'), s('idle')])).toBe(2)
    expect(panesNeedingYou([s('needs-you', 'done'), s('working')])).toBe(0)
  })
  it('draws the red square only when there is one, and says how many', () => {
    expect(draw('party', 0)).not.toContain('rail-tab-alert')
    expect(draw('party', 0)).toContain('aria-label="Show the party (⌘B)"')
    expect(draw('party', 1)).toContain('<span class="rail-tab-alert">')
    expect(draw('party', 1)).toContain('aria-label="Show the party (⌘B): 1 pane needs your help"')
    expect(railTabText('party', 2)).toBe('Show the party (⌘B): 2 panes need your help')
  })
})

describe('the QUEST LOG signal', () => {
  it('0 is empty, 3 is 3, 12 is 9+', () => {
    expect(mercSlot(0)).toBe('')
    expect(mercSlot(3)).toBe('3')
    expect(mercSlot(9)).toBe('9')
    expect(mercSlot(12)).toBe('9+')
  })
  it('the slot holds the count, and the name says the exact number', () => {
    expect(draw('quest', 0)).toMatch(/<span class="rail-tab-slot" aria-hidden="true"><\/span>/)
    expect(draw('quest', 12)).toMatch(/<span class="rail-tab-slot" aria-hidden="true">9\+<\/span>/)
    expect(draw('quest', 12)).toContain('aria-label="Show the quest log (⌘J): 12 mercs at work"')
    expect(railTabText('quest', 1)).toBe('Show the quest log (⌘J): 1 merc at work')
  })
})

/**
 * ROUND 11.
 *
 * 4. The World Map acknowledged an unread helper: opaque
 *    over the rail, but the row kept its rectangle and the document stayed
 *    visible, so its dwell ran. Now nothing counts while the app says the
 *    rail is covered (QuestRail `covered`: the World Map, the picker, the
 *    cartridge plate, CONFIG, the roster, the spellbook, a feature's overlay),
 *    and each row is asked of the page too: the element at its middle must be
 *    the rail's. A covered row is dropped from the dwell, so it starts again.
 * 5. A party click on a helper while the legend shows another kind alone
 *    (under ALL, CODEX selected) found the row but left the filter, so
 *    there was no card to scroll to. The click lets the filter go.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { SEEN_DWELL_MS, SeenWatch, kindsForFocus, onScreen } from '../src/renderer/components/QuestRail'
import { OWN_CAMP } from '../src/core/quests'
import type { Mercenary } from '@shared/types'

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, width: 300 })
const rowEl = { getBoundingClientRect: () => rect(100, 40) }
const list = (contains: (x: unknown) => boolean) => ({
  clientHeight: 400,
  getBoundingClientRect: () => rect(0, 400),
  querySelector: (q: string) => (q === '.rail-head' ? { getBoundingClientRect: () => rect(0, 30) } : q.includes('"row"') ? rowEl : null),
  contains,
}) as unknown as HTMLElement
const rows = [{ id: 'row' }]

describe('the rail covered', () => {
  beforeAll(() => vi.stubGlobal('CSS', { escape: (s: string) => s }))
  afterAll(() => vi.unstubAllGlobals())

  it('the app says something covers it: no row is on screen', () => {
    vi.stubGlobal('document', { hidden: false })
    const el = list(() => true)
    expect(onScreen(el, rows).map((r) => r.id)).toEqual(['row'])
    expect(onScreen(el, rows, true)).toEqual([])
  })

  it('the World Map over it (an element that is not the rail\'s at the row\'s middle): not on screen; the row itself there: on screen', () => {
    const map = { className: 'map' }
    vi.stubGlobal('document', { hidden: false, elementFromPoint: () => map })
    expect(onScreen(list((x) => x === rowEl), rows)).toEqual([])
    vi.stubGlobal('document', { hidden: false, elementFromPoint: () => rowEl })
    expect(onScreen(list((x) => x === rowEl), rows).map((r) => r.id)).toEqual(['row'])
    vi.stubGlobal('document', { hidden: false, elementFromPoint: () => null })
    expect(onScreen(list(() => true), rows)).toEqual([])
  })

  it('covered before its 1.5 s, the helper is not seen on leaving; uncovered, its 1.5 s starts again', () => {
    const merc = { agentId: 'a47389725a9c14b83', state: 'left', stopped: { at: 1, by: 'session' }, attempt: 'tool:x' } as unknown as Mercenary
    const w = new SeenWatch()
    w.show('p23', [{ camp: OWN_CAMP, merc }], 0)
    // The map opens at 1 s: the feed is empty while it is up.
    w.show('p23', [], 1_000)
    w.show('p23', [], 5_000)
    // Back at 5 s: on screen again, a fresh clock.
    w.show('p23', [{ camp: OWN_CAMP, merc }], 5_000)
    expect(w.leave(5_000 + SEEN_DWELL_MS - 1).size).toBe(0)
  })
})

describe('a party click shows the row', () => {
  it('a legend filtered to another kind lets go; one on the row\'s kind, or none, is kept', () => {
    expect(kindsForFocus({ p9: 'hired' }, 'p9', 'own')).toEqual({})
    expect(kindsForFocus({ p9: 'hired', p3: 'hired' }, 'p9', 'own')).toEqual({ p3: 'hired' })
    const same = { p9: 'own' }
    expect(kindsForFocus(same, 'p9', 'own')).toBe(same)
    const none = {}
    expect(kindsForFocus(none, 'p9', 'own')).toBe(none)
  })
})

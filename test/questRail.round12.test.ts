/**
 * ROUND 12.
 *
 * 2. The group picker ("Put this pane in a group") opens its backdrop through
 *    its own state: nothing rerenders or resizes the rail, so the rail never
 *    looked again, and on the next look it kept a helper because 1.5 s had passed since first
 *    sight. Now the
 *    dwell proves continuous visibility: while a row dwells the rail checks
 *    it every SEEN_CHECK_MS (the element at its middle the rail's, the window
 *    visible and focused, nothing said to cover it); a failed check restarts
 *    the 1.5 s, and only time between consecutive passed checks counts.
 * 5. A pane's "77 done" with the legend on CODEX returned before letting the
 *    filter go, so the helpers it counts stayed hidden.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { SEEN_CHECK_MS, SEEN_DWELL_MS, SeenWatch, dwellChecks, kindsForAll, onScreen, questRowId } from '../src/renderer/components/QuestRail'
import { OWN_CAMP } from '../src/core/quests'
import type { Mercenary } from '@shared/types'

const rect = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, width: 300 })
const rowEl = { getBoundingClientRect: () => rect(100, 40) }
const picker = { className: 'group-picker-backdrop' }
const list = {
  clientHeight: 400,
  getBoundingClientRect: () => rect(0, 400),
  querySelector: (q: string) => (q === '.rail-head' ? { getBoundingClientRect: () => rect(0, 30) } : q.includes('a47389725a9c14b83') ? rowEl : null),
  contains: (x: unknown) => x === rowEl,
} as unknown as HTMLElement
const merc = { agentId: 'a47389725a9c14b83', state: 'left', stopped: { at: 1, by: 'session' }, attempt: 'uuid:x' } as unknown as Mercenary
const drawn = [{ camp: OWN_CAMP, merc, id: 'a47389725a9c14b83' }]

let top: unknown
let focused: boolean
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  top = rowEl
  focused = true
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal('document', { hidden: false, hasFocus: () => focused, elementFromPoint: () => top })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** The rail as it runs: a look on render, then the dwell's timer while the offered row waits to be seen. */
function rail(w: SeenWatch) {
  const feed = () => { w.show('p23', onScreen(list, drawn), Date.now()) }
  feed()
  return dwellChecks(feed, () => w.waiting([questRowId(OWN_CAMP, merc)]))
}

describe('the dwell proves continuous visibility', () => {
  it('the group picker opens over the row at 0.5 s and stays up; the rail is told nothing; leaving at 5 s marks nothing', () => {
    const w = new SeenWatch()
    const stop = rail(w)
    vi.advanceTimersByTime(500)
    // The picker's backdrop: only the hit test can tell.
    top = picker
    vi.advanceTimersByTime(4_500)
    expect(w.leave(Date.now()).size).toBe(0)
    stop()
  })

  it('uncovered again, the 1.5 s starts from the first passed check after it', () => {
    const w = new SeenWatch()
    const stop = rail(w)
    vi.advanceTimersByTime(500)
    top = picker
    vi.advanceTimersByTime(1_000)
    top = rowEl
    vi.advanceTimersByTime(SEEN_DWELL_MS - SEEN_CHECK_MS)
    expect(w.dwelling).toBe(true)
    vi.advanceTimersByTime(SEEN_CHECK_MS * 2)
    expect(w.dwelling).toBe(false)
    expect(w.leave(Date.now()).get(OWN_CAMP)?.map((m) => m.agentId)).toEqual(['a47389725a9c14b83'])
    stop()
  })

  it('left in view and unfocused-free, the row is seen after 1.5 s of checks, and the timer stops', () => {
    const w = new SeenWatch()
    rail(w)
    vi.advanceTimersByTime(SEEN_DWELL_MS + SEEN_CHECK_MS)
    expect(w.dwelling).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
    expect(w.leave(Date.now()).size).toBe(1)
  })

  it('the window losing focus fails the check like a cover', () => {
    const w = new SeenWatch()
    const stop = rail(w)
    vi.advanceTimersByTime(500)
    focused = false
    vi.advanceTimersByTime(4_500)
    expect(w.leave(Date.now()).size).toBe(0)
    stop()
  })

  it('no check after first sight: the moment of leaving vouches for nothing', () => {
    const w = new SeenWatch()
    w.show('p23', [{ camp: OWN_CAMP, merc }], 0)
    expect(w.leave(5_000).size).toBe(0)
  })

  it('two passed checks too far apart (a throttled timer) prove nothing between them', () => {
    const w = new SeenWatch()
    w.show('p23', [{ camp: OWN_CAMP, merc }], 0)
    w.show('p23', [{ camp: OWN_CAMP, merc }], 3_000)
    expect(w.leave(3_000).size).toBe(0)
  })
})

describe('the party\'s finished line shows every kind', () => {
  it('"77 done" with the legend on another kind lets the filter go; other panes keep theirs', () => {
    expect(kindsForAll({ p9: 'hired' }, 'p9')).toEqual({})
    expect(kindsForAll({ p9: 'hired', p3: 'shells' }, 'p9')).toEqual({ p3: 'shells' })
    const none = { p3: 'shells' }
    expect(kindsForAll(none, 'p9')).toBe(none)
  })
})

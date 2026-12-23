/**
 * WHAT THE OWNER HAS SEEN in the quest log, for a camp that asks (a shell a
 * restart stopped moves from NEEDS ATTENTION to DONE once seen). A row counts
 * when the log has listed it for SEEN_DWELL_MS while following its pane, and is
 * told when the log moves on, never while it is still on screen.
 */
import { SEEN_CHECK_MS, SEEN_DWELL_MS, SeenWatch } from '../src/renderer/components/QuestRail'
import type { Mercenary } from '@shared/types'

const m = (id: string) => ({ agentId: id }) as Mercenary
/** The rail's checks every SEEN_CHECK_MS while a row dwells: each passes with `rows` on screen. */
const checks = (w: SeenWatch, pane: string, rows: ReadonlyArray<{ camp: string; merc: Mercenary }>, from: number, to: number) => {
  for (let t = from + SEEN_CHECK_MS; t <= to; t += SEEN_CHECK_MS) w.show(pane, rows, t)
}
const ids = (seen: Map<string, Mercenary[]>) => Object.fromEntries([...seen].map(([k, v]) => [k, v.map((x) => x.agentId)]))

describe('SeenWatch', () => {
  it('reports rows listed long enough once the log follows another pane, by camp', () => {
    const w = new SeenWatch()
    expect(ids(w.show('p8', [{ camp: 'shells', merc: m('b1') }], 0))).toEqual({})
    checks(w, 'p8', [{ camp: 'shells', merc: m('b1') }], 0, SEEN_DWELL_MS)
    // Still on p8: nothing is reported while it is on screen.
    expect(ids(w.show('p8', [{ camp: 'shells', merc: m('b1') }, { camp: 'shells', merc: m('b2') }], SEEN_DWELL_MS + 10))).toEqual({})
    // Moving on: b1 was listed long enough, b2 (arrived late) was not.
    expect(ids(w.show('p9', [], SEEN_DWELL_MS + 20))).toEqual({ shells: ['b1'] })
    expect(w.following).toBe('p9')
  })
  it('paging past a pane is not seeing it', () => {
    const w = new SeenWatch()
    w.show('p8', [{ camp: 'shells', merc: m('b1') }], 0)
    expect(ids(w.show('p9', [], 200))).toEqual({})
    // Coming back starts the clock again.
    w.show('p8', [{ camp: 'shells', merc: m('b1') }], 300)
    checks(w, 'p8', [{ camp: 'shells', merc: m('b1') }], 300, 300 + SEEN_DWELL_MS)
    expect(ids(w.show(null, [], 300 + SEEN_DWELL_MS))).toEqual({ shells: ['b1'] })
  })
  it('the log closing counts as moving on; nothing is followed with no pane selected', () => {
    const w = new SeenWatch()
    w.show(null, [{ camp: 'shells', merc: m('b1') }], 0)
    expect(ids(w.leave(SEEN_DWELL_MS * 2))).toEqual({})
    w.show('p8', [{ camp: 'shells', merc: m('b1') }], 0)
    checks(w, 'p8', [{ camp: 'shells', merc: m('b1') }], 0, SEEN_DWELL_MS)
    expect(ids(w.leave(SEEN_DWELL_MS))).toEqual({ shells: ['b1'] })
    expect(w.following).toBeNull()
  })
})

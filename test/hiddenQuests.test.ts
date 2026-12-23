/** DISMISS and CLEAR can be taken back for ten seconds (renderer/hiddenQuests). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askKey, needsYouCount } from '@core/questView'
import type { QuestPick } from '@core/quests'
import type { Mercenary } from '@shared/types'
import { HiddenQuests, UNDO_MS } from '../src/renderer/hiddenQuests'

const merc = (id: string): Mercenary => ({ agentId: id, label: 'Count the ferns', agentType: null, model: null, state: 'left', currentTool: null, tokens: 0, hasReport: true, startedAt: 1, finishedAt: 2, parentKey: null, attempt: `uuid:${id}`, session: 's1', profile: null, receipt: { state: 'unconfirmed', at: null } })
const rows = ['a', 'b', 'c'].map(merc)
const pick = (m: Mercenary): QuestPick => ({ pane: 'p1', camp: '\u0000own', id: m.agentId, attempt: m.attempt ?? null, session: 's1', profile: null })
const asks = Object.fromEntries(rows.map((m) => [askKey('own', m), 5]))
const needs = (h: HiddenQuests) => needsYouCount([{ kind: 'own', mercs: rows, pane: { working: false, asks: h.over(asks) } }], 10)

describe('hidden quests', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const make = () => { const tell = vi.fn(); return { tell, h: new HiddenQuests(tell, () => {}) } }

  it('go from every count at once; UNDO brings back one press at a time, latest first, and main never hears of it', () => {
    const { h, tell } = make()
    h.hide(['p1'], [pick(rows[0]!)])
    h.hide(['p1'], [pick(rows[1]!), pick(rows[2]!)])
    // What UNDO would bring back, not all that is hidden.
    expect([h.count, needs(h)]).toEqual([2, 0])
    h.undo()
    expect([h.count, needs(h)]).toEqual([1, 2])
    h.undo()
    expect([h.count, needs(h)]).toEqual([0, 3])
    h.undo()
    vi.advanceTimersByTime(UNDO_MS * 5)
    expect(tell).not.toHaveBeenCalled()
  })
  it('each press has its own ten seconds: a later one does not hold back the first', () => {
    const { h, tell } = make()
    h.hide(['p1'], [pick(rows[0]!)])
    vi.advanceTimersByTime(6_000)
    h.hide(['p1'], [pick(rows[1]!)])
    vi.advanceTimersByTime(4_000)
    expect(tell.mock.calls).toEqual([[['p1'], [pick(rows[0]!)]]])
    expect([h.count, needs(h)]).toEqual([1, 1])
    // Only the second can still come back.
    h.undo()
    expect([h.count, needs(h)]).toEqual([0, 2])
  })
  it('ten seconds on main is told, once, and nothing flashes back while its lists catch up', () => {
    const { h, tell } = make()
    h.hide(['p1'], [pick(rows[0]!)])
    vi.advanceTimersByTime(UNDO_MS)
    expect(tell).toHaveBeenCalledTimes(1)
    expect(tell).toHaveBeenCalledWith(['p1'], [pick(rows[0]!)])
    expect([h.count, needs(h)]).toEqual([0, 2])
    h.undo()
    expect(needs(h)).toBe(2)
    // One main refused is drawn again: hidden for good would be a lie.
    vi.advanceTimersByTime(UNDO_MS)
    expect(needs(h)).toBe(3)
  })
  it('a closing window tells main at once', () => {
    const { h, tell } = make()
    h.hide(['p1'], [pick(rows[0]!)])
    h.settle()
    expect(tell).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(UNDO_MS)
    expect(tell).toHaveBeenCalledTimes(1)
  })
  it('a new attempt of a hidden quest is not hidden', () => {
    const { h } = make()
    h.hide(['p1'], [pick(rows[0]!)])
    const again = { ...rows[0]!, attempt: 'uuid:a2' }
    expect(needsYouCount([{ kind: 'own', mercs: [again], pane: { working: false, asks: h.over({ ...asks, [askKey('own', again)]: 6 }) } }], 10)).toBe(1)
  })
})

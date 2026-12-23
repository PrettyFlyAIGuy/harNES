/**
 * THE HOVER SAYS WHAT THE TIME IS. An ended row's hover gave
 * `finishedAt` as a bare date and time for every row, though for LOST CONTACT,
 * OUTCOME UNKNOWN, a session that ended and a held row that time is a last
 * write or a last look. It now labels the time, and states an end only when a
 * record proves it. A camp's own words (timeTitle) win.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, endTitle } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

const T = Date.parse('2026-12-11T19:40:00')
const when = new Date(T).toLocaleString()
const merc = (state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: 'a8f00000000000001', label: 'Placeholder', agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: true, finishedAt: T, startedAt: T - 60_000, parentKey: null, ...over,
})

describe('endTitle', () => {
  it.each([
    ['DONE', merc('paid'), `Ended ${when}`],
    ['a notice-proved stop', merc('left', { outcome: { state: 'stopped', at: T } }), `Stopped ${when}`],
    ['a failure with no proved time', merc('left', { outcome: { state: 'failed', at: null } }), `Failed; last write ${when}`],
    ['its session ended', merc('left', { stopped: { at: T, by: 'session' } }), `Last write ${when}; its session ended after`],
    ['stopped by harNES\'s quit', merc('left', { stopped: { at: T, by: 'harNES' } }), `Stopped when harNES quit, ${when}`],
    ['LOST CONTACT', merc('left', { uncertain: { state: 'lost-contact', since: T } }), `Last heard from ${when}; how it ended is not on record`],
    ['OUTCOME UNKNOWN', merc('left', { uncertain: { state: 'outcome-unknown', since: null } }), `Last write ${when}; how it ended is not on record`],
    ['held, not confirmed', merc('working', { finishedAt: null, checkedAt: T, unconfirmed: true }), `Last seen at work ${when}, not confirmed since`],
    ['held while history is read', merc('paid', { checkedAt: T }), `Last checked ${when}, not confirmed since`],
    ['a gone row with no end on record', merc('left'), `Last seen ${when}`],
  ])('%s', (_name, m, want) => {
    expect(endTitle(m)).toBe(want)
  })
  it('never a bare date', () => {
    for (const m of [merc('paid'), merc('left'), merc('left', { uncertain: { state: 'lost-contact', since: T } })]) expect(endTitle(m)).not.toBe(when)
  })
})

describe('the drawn hover', () => {
  const session = (mercs: Mercenary[]) => ({ id: 'p', slot: 3, title: 'harnes', agentId: 'claude', mercs }) as unknown as Session
  const draw = (mercs: Mercenary[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(QuestRail, {
    sessions: [session(mercs)], activeId: 'p', mode: 'all', onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, ...extra,
  } as never))
  it('a helper whose session ended: labelled, not a bare end time', () => {
    const html = draw([merc('left', { finishedAt: Date.now() - 3 * 3_600_000, stopped: { at: Date.now() - 3 * 3_600_000, by: 'session' } })])
    expect(html).toContain('title="Last write ')
    expect(html).toContain('its session ended after"')
  })
  it('a camp\'s own words win', () => {
    const camp: QuestCamp = { key: 'hired', title: 'CODEX', agentId: 'codex', mercs: [merc('paid', { agentId: 'job-1', finishedAt: Date.now() - 3 * 3_600_000 })], report: async () => null, timeTitle: () => 'Found ended earlier' }
    expect(draw([], { camps: () => [camp] })).toContain('title="Found ended earlier"')
  })
})

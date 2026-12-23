/**
 * Round 10: what the main process says about helpers, jobs and shells at
 * quit claims no more than the rows prove. The headline says work IS still
 * running only when a line counts confirmed work; a row held as not
 * confirmed (`unconfirmed`, no `checkedAt`) is in no count but its pane is
 * named as may still be working.
 */
import { helpersQuitWarning } from '@core/subagents'
import type { Mercenary } from '@shared/types'
import { helperQuitReasons, quitHeadline } from '../src/main/status'

const merc = (over: Partial<Mercenary>): Mercenary =>
  ({ agentId: '9cdbfe8e4354fb92', label: 'Placeholder', agentType: null, model: null, state: 'working', currentTool: null, tokens: 0, hasReport: true, read: false, finishedAt: null, startedAt: 1, parentKey: null, ...over }) as Mercenary

describe('the quit headline', () => {
  it('only "may still be" lines: the headline says may', () => {
    const lines = [helpersQuitWarning(0, [], ['P9'])!, '1 Codex job (P3) may still be running. harNES cannot check it yet.', '2 background commands (P3) may still be running. harNES cannot check them yet.']
    // The reproduction: this read "Work is still running" over rows nobody had proved alive.
    expect(quitHeadline(lines)).toBe('Work may still be running')
  })
  it('a confirmed count anywhere: the headline says is', () => {
    expect(quitHeadline([helpersQuitWarning(2, ['P1'])!])).toBe('Work is still running')
    expect(quitHeadline(['1 Codex job is still running (P3). Quitting stops it.', helpersQuitWarning(0, [], ['P9'])!])).toBe('Work is still running')
    expect(quitHeadline(['1 background command is still running (P3). Quitting stops it. 1 more background command may still be running. harNES cannot check it yet.'])).toBe('Work is still running')
  })
  it('no middle dots in any of it', () => {
    for (const t of [quitHeadline([]), quitHeadline(['x is still running']), helpersQuitWarning(2, ['P1'], ['P9'])!]) expect(t).not.toContain('·')
  })
})

describe('a helper held as not confirmed', () => {
  it('is in no count, and its pane is named as may still be working', () => {
    const reasons = helperQuitReasons([{ id: 'p9', slot: 9, lastReading: { mercs: [merc({ unconfirmed: true })] } }])
    expect(reasons).toEqual(['Helpers in P9 are not confirmed yet and may still be working.'])
    expect(quitHeadline(reasons)).toBe('Work may still be running')
  })
  it('a confirmed one is counted, and the count is its rows', () => {
    const reasons = helperQuitReasons([{ id: 'p1', slot: 1, lastReading: { mercs: [merc({}), merc({ agentId: 'a2', state: 'paid', finishedAt: 5 }), merc({ agentId: 'a3', checkedAt: 4 })] } }])
    expect(reasons).toEqual(['1 helper is still working (P1). Quitting stops it. Helpers in P1 are not confirmed yet and may still be working.'])
    expect(quitHeadline(reasons)).toBe('Work is still running')
  })
})

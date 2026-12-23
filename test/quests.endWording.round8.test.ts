/**
 * ONE WORDING FOR ONE FACT. A helper whose session ended was drawn
 * by a live watcher as STOPPED, "its session ended after HH:MM" (its last
 * write), but from its saved record as "stopped at HH:MM", an exact time no
 * record proved, in a section it never left until opened. Drawn from the
 * record it now reads, sits and moves on exactly as the live row does. An
 * exact time is said only when a record proves the end then (a notice, a
 * team's word, a quit); a record with no cause says no time.
 */
import { newRecord, recordMerc } from '@core/quests'
import { helperMerc, isStopped, mercWord, outcomeText, questJournal, seenOnSight, stoppedText, type HelperVerdict } from '@core/subagents'

const T = Date.parse('2026-12-11T20:15:00')
const rec = (over: object) => newRecord('helper', '8e00000000000001', { sessionId: 'S', paneId: 'p1', attemptId: 'tool:x', title: 'Placeholder', endedAt: T, lastObservedAt: T, extra: { agentId: 'a8e00000000000001' }, ...over })
const live = (v: Partial<HelperVerdict>) => ({
  ...helperMerc({ agentId: 'a8e00000000000001', label: 'Placeholder', meta: { agentType: null, model: null, description: null, name: null, parentAgentId: null, finished: false } as never, verdict: { at: T, attempt: 'tool:x', by: 'process', notice: null, ...v } as HelperVerdict, activity: null, lastWriteMs: T, read: false }),
  attempt: 'tool:x',
})
const sectionOf = (m: ReturnType<typeof recordMerc>) => Object.entries(questJournal([{ kind: 'own', mercs: [m] }])).find(([, rows]) => (rows as unknown[]).length > 0)?.[0]

describe('a helper whose session ended', () => {
  const fromRecord = recordMerc(rec({ state: 'stopped', cause: 'its session ended' }))
  const fromWatcher = live({ state: 'session-ended' })

  it('reads the same from its record as from a live watcher: "its session ended after", never "stopped at"', () => {
    expect(fromRecord.outcome).toBeUndefined()
    expect(fromRecord.stopped).toEqual({ at: T, by: 'session' })
    expect(mercWord(fromRecord)).toBe(mercWord(fromWatcher))
    expect(stoppedText(fromRecord.stopped!)).toBe(stoppedText(fromWatcher.stopped!))
    expect(stoppedText(fromRecord.stopped!)).toBe('its session ended after 20:15')
  })

  it('sits in the same section and moves on the same way', () => {
    expect(sectionOf(fromRecord)).toBe(sectionOf(fromWatcher))
    expect(isStopped(fromRecord)).toBe(isStopped(fromWatcher))
    expect(seenOnSight(fromRecord)).toBe(true)
    expect(seenOnSight(fromWatcher)).toBe(true)
    const seen = recordMerc(rec({ state: 'stopped', cause: 'its session ended', seenAttempt: 'tool:x' }))
    expect(sectionOf(seen)).toBe(sectionOf({ ...fromWatcher, read: true }))
  })
})

describe('an exact time only when a record proves it', () => {
  it('a notice that said stopped: "stopped at HH:MM", as live', () => {
    const m = recordMerc(rec({ state: 'stopped', cause: 'notice: stopped' }))
    expect(outcomeText(m.outcome!)).toBe('stopped at 20:15')
    expect(outcomeText(m.outcome!)).toBe(outcomeText(live({ state: 'stopped', by: 'notice' }).outcome!))
  })
  it('a record saved with no cause: how it ended, no time', () => {
    expect(outcomeText(recordMerc(rec({ state: 'stopped', cause: null })).outcome!)).toBe('stopped')
    expect(outcomeText(recordMerc(rec({ state: 'failed', cause: null })).outcome!)).toBe('failed')
  })
  it('stopped when harNES quit keeps its teardown time', () => {
    expect(stoppedText(recordMerc(rec({ state: 'stopped-on-quit', cause: 'harNES quit' })).stopped!)).toBe('stopped when harNES quit at 20:15')
  })
})

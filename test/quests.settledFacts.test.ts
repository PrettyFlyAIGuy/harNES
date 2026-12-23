/**
 * WHAT IS LEARNED ABOUT AN ENDING STAYS LEARNED (core/quests settleFacts,
 * 2026-12-21): its receipt and when harNES first saw it ended are kept on the
 * record for its attempt, through a source that goes away, a closed pane and a
 * restart, and only ever get more certain.
 */
import { describe, expect, it } from 'vitest'
import { cleanRecord, detachPane, newRecord, observe, reconcileSource, recordMerc, type QuestRecord } from '@core/quests'
import { questStanding } from '@core/questView'

const NOW = Date.UTC(2026, 11, 21, 12)
const HOUR = 3_600_000
const rec = (o: Partial<QuestRecord> = {}): QuestRecord => newRecord('helper', 'f000000000000001', { sessionId: 's1', paneId: 'p1', attemptId: 'uuid:1', state: 'done', startedAt: NOW - 3 * HOUR, endedAt: NOW - 2 * HOUR, cause: 'notice', ...o })
const told = (at: number) => ({ receipt: 'delivered', receiptAt: at })
const stand = (r: QuestRecord, now = NOW) => questStanding(recordMerc(r), now)

describe('a receipt', () => {
  it('is never taken back for its attempt, at the earliest delivery known', () => {
    const was = rec({ extra: told(NOW - HOUR) })
    for (const extra of [null, { receipt: 'unconfirmed', receiptAt: null }, { receipt: 'none', receiptAt: null }, told(NOW)]) {
      expect(observe(was, rec({ extra }), undefined, NOW).extra).toMatchObject(told(NOW - HOUR))
    }
    expect(observe(rec({ extra: { receipt: 'unconfirmed', receiptAt: null } }), was, undefined, NOW).extra).toMatchObject(told(NOW - HOUR))
  })
  it('says nothing of the next attempt, nor of work that goes on', () => {
    const was = rec({ extra: told(NOW - HOUR) })
    expect(observe(was, rec({ attemptId: 'uuid:2', extra: { receipt: 'unconfirmed', receiptAt: null } }), undefined, NOW).extra).toMatchObject({ receipt: 'unconfirmed' })
    // Going on after all: only with a proof of work newer than its end.
    expect(observe(was, rec({ state: 'working', endedAt: null, extra: { ...told(NOW), aliveAt: NOW } }), undefined, NOW)).toMatchObject({ state: 'working', endedAt: null, extra: { aliveAt: NOW } })
    expect(observe(was, rec({ state: 'working', endedAt: null, extra: { ...told(NOW), aliveAt: NOW } }), undefined, NOW).extra).toEqual({ aliveAt: NOW, sawWork: true })
    expect(observe(was, rec({ state: 'working', endedAt: null }), undefined, NOW)).toMatchObject({ state: 'done', extra: told(NOW - HOUR) })
  })
})

describe('an end no record times', () => {
  const atWork = rec({ state: 'working', endedAt: null, startedAt: NOW - 40 * HOUR })
  const gone = (o: Partial<QuestRecord> = {}) => rec({ state: 'stopped', endedAt: null, cause: null, startedAt: NOW - 40 * HOUR, extra: { endedAfter: NOW - 30 * HOUR }, ...o })
  it('needs you for a day from when harNES first saw it, not from its last word 30 hours ago', () => {
    const first = observe(atWork, gone(), undefined, NOW)
    expect(first.extra).toMatchObject({ endSeenAt: NOW, endedAfter: NOW - 30 * HOUR })
    expect(stand(first)).toBe('needs-you')
    const later = observe(first, gone(), undefined, NOW + 5 * HOUR)
    expect(later.extra).toMatchObject({ endSeenAt: NOW })
    expect(stand(later, NOW + 23 * HOUR)).toBe('needs-you')
    expect(stand(later, NOW + 25 * HOUR)).toBe('filed')
  })
  it('outlives a restart and a closed pane', () => {
    const first = observe(atWork, gone(), undefined, NOW)
    const [kept] = detachPane([cleanRecord(JSON.parse(JSON.stringify(first)))!], 'p1', 'P1 FERN', NOW + HOUR)
    expect(stand(kept!, NOW + 23 * HOUR)).toBe('needs-you')
  })
  it('first met already ended (an old session opened): as old as its own evidence, so nothing old is raised', () => {
    expect(stand(observe(null, gone(), undefined, NOW))).toBe('filed')
    expect(stand(observe(null, gone({ extra: { endedAfter: NOW - HOUR } }), undefined, NOW))).toBe('needs-you')
  })
  it('a source that is gone: LOST CONTACT, from now', () => {
    const { records } = reconcileSource([atWork], [], { complete: true, now: NOW })
    expect(records[0]).toMatchObject({ state: 'lost-contact', extra: { endSeenAt: NOW } })
    expect(stand(records[0]!)).toBe('needs-you')
  })
})

it('a helper still at work when its pane closed is never filed', () => {
  const [r] = detachPane([rec({ state: 'working', endedAt: null })], 'p1', 'P1 FERN', NOW)
  expect(stand(r!, NOW + 90 * HOUR)).toBe('at-work')
})

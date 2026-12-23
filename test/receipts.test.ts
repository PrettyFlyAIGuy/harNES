/**
 * RECEIPTS (2026-12-21, the always-active quest log). Whether a helper's
 * ending reached the agent that launched it decides where it stands: delivered
 * is not NEEDS YOU (a minute at the tail of AT WORK, then filed); unconfirmed
 * or no one left to tell needs you for a day. The evidence is the parent's own
 * transcript: a notice delivered into it (not only queued), a teammate's
 * agreed shutdown. Kept on the record (extra.receipt), so a restart or a
 * closed pane reads the same answer.
 */
import { describe, it, expect } from 'vitest'
import { emptyParentFacts, foldParentRecords, helperReceipt, parentRecords, type HelperVerdict } from '@core/subagents'
import { questStanding, DELIVERED_LINGER_MS, QUEST_FRESH_MS } from '@core/questView'
import { detachPane, newRecord, recordMerc } from '@core/quests'

const ID = 'ac173709894572e30'
const KEY = 'c173709894572e30'
const T0 = Date.parse('2026-12-08T02:44:15.503Z')
const iso = (ms: number) => new Date(ms).toISOString()
const envelope = (status: string) =>
  `<task-notification>\n<task-id>${ID}</task-id>\n<tool-use-id>toolu_A</tool-use-id>\n<status>${status}</status>\n<summary>Agent "x" ${status}</summary>\n</task-notification>`
const enqueue = (status: string, at = T0) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: envelope(status) })
const delivery = (status: string, rowAt: number, sentAt = T0) =>
  JSON.stringify({ type: 'user', timestamp: iso(rowAt), sentAtMs: sentAt, origin: { kind: 'task-notification' }, message: { role: 'user', content: envelope(status) } })
const verdict = (over: Partial<HelperVerdict>): HelperVerdict => ({ state: 'done', at: T0, attempt: 'uuid:1', by: 'notice', notice: null, ...over } as HelperVerdict)

describe('a helper notice: queued, then delivered, is one event with when it reached its agent', () => {
  it('queued alone: no delivery time (the agent has not been told yet)', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, parentRecords(enqueue('completed')))
    expect(f.notices[KEY]).toMatchObject({ status: 'completed', at: T0 })
    expect(f.notices[KEY]!.deliveredAt ?? null).toBeNull()
  })

  it('then delivered two hours later: the same event, delivered at the row\'s time', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, parentRecords(enqueue('completed')))
    expect(foldParentRecords(f, parentRecords(delivery('completed', T0 + 2 * 3600_000)))).toBe(true)
    expect(f.notices[KEY]).toMatchObject({ status: 'completed', at: T0, deliveredAt: T0 + 2 * 3600_000 })
    // The same delivery read again changes nothing; an earlier sighting of it keeps the earliest.
    expect(foldParentRecords(f, parentRecords(delivery('completed', T0 + 2 * 3600_000)))).toBe(false)
  })
})

describe('a notice taken off the queue into the running turn (core/delivery)', () => {
  const remove = (status: string, at: number, reason?: string) => JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: iso(at), content: envelope(status), ...(reason ? { reason } : {}) })
  it.each(['absorbed_mid_turn', 'delivered_to_agent'])('%s: the same event, delivered when it left the queue', (reason) => {
    const f = emptyParentFacts()
    foldParentRecords(f, parentRecords(enqueue('completed')))
    expect(foldParentRecords(f, parentRecords(remove('completed', T0 + 90_000, reason)))).toBe(true)
    expect(f.notices[KEY]).toMatchObject({ status: 'completed', at: T0, via: 'enqueue', deliveredAt: T0 + 90_000 })
  })
  it('any other removal is no receipt', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, parentRecords(enqueue('completed')))
    for (const r of [undefined, 'cleared']) expect(foldParentRecords(f, parentRecords(remove('completed', T0 + 90_000, r)))).toBe(false)
    expect(f.notices[KEY]!.deliveredAt).toBeUndefined()
  })
  it('an older notice delivered after a newer one was queued never takes its place, nor lends it a receipt', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, parentRecords(enqueue('completed')))
    foldParentRecords(f, parentRecords(enqueue('failed', T0 + 60_000)))
    foldParentRecords(f, parentRecords(remove('completed', T0 + 90_000, 'absorbed_mid_turn')))
    expect(f.notices[KEY]).toMatchObject({ status: 'failed', at: T0 + 60_000 })
    expect(f.notices[KEY]!.deliveredAt).toBeUndefined()
  })
  it('a receipt with no notice read before it makes no notice', () => {
    const f = emptyParentFacts()
    expect(foldParentRecords(f, parentRecords(remove('completed', T0, 'absorbed_mid_turn')))).toBe(false)
    expect(f.notices[KEY]).toBeUndefined()
  })
})

describe('helperReceipt: by what proved the ending', () => {
  it('live states have none', () => {
    for (const state of ['starting', 'working', 'waiting', 'idle'] as const) expect(helperReceipt(verdict({ state }))).toBeUndefined()
  })
  it('a delivered notice: delivered, at its delivery', () => {
    expect(helperReceipt(verdict({ notice: { key: KEY, status: 'completed', at: T0, deliveredAt: T0 + 5 } as never }))).toEqual({ state: 'delivered', at: T0 + 5 })
  })
  it('a queued notice only, a handback or a bare end of turn: unconfirmed', () => {
    expect(helperReceipt(verdict({ notice: { key: KEY, status: 'completed', at: T0 } as never }))).toEqual({ state: 'unconfirmed', at: null })
    expect(helperReceipt(verdict({ by: 'handback' }))).toEqual({ state: 'unconfirmed', at: null })
    expect(helperReceipt(verdict({ by: 'turn', state: 'ended-unknown' }))).toEqual({ state: 'unconfirmed', at: null })
  })
  it('a teammate resting when its process went: delivered, at its idle word; with no idle word read, nobody is known to know', () => {
    expect(helperReceipt(verdict({ by: 'process', state: 'ended-unknown', noEnd: true, restedAt: T0 + 7 }))).toEqual({ state: 'delivered', at: T0 + 7 })
    expect(helperReceipt(verdict({ by: 'process', state: 'ended-unknown', noEnd: true }))).toEqual({ state: 'none', at: null })
  })
  it('a teammate whose shutdown its lead agreed: delivered; settled at a recorded quit; a launcher gone (session ended, process gone): none', () => {
    expect(helperReceipt(verdict({ by: 'team', state: 'stopped', at: T0 + 9 }))).toEqual({ state: 'delivered', at: T0 + 9 })
    // The owner's own quit, on record: the warning named it, so it is settled then (the owner's rule, 2026-12-21).
    expect(helperReceipt(verdict({ state: 'stopped-on-quit', at: T0 }))).toEqual({ state: 'delivered', at: T0 })
    expect(helperReceipt(verdict({ state: 'session-ended' }))).toEqual({ state: 'none', at: null })
    expect(helperReceipt(verdict({ by: 'process', state: 'stopped' }))).toEqual({ state: 'none', at: null })
  })
})

describe('the record keeps the receipt, and the view reads it back', () => {
  const NOW = T0 + 10 * 60_000
  const rec = (extra: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    newRecord('helper', KEY, { sessionId: 's1', paneId: 'p1', state: 'done', endedAt: NOW - 5 * 60_000, attemptId: 'uuid:1', extra, ...over } as never)

  it('delivered: lingers a minute from its delivery, then is filed; unconfirmed or none: needs you a day', () => {
    const d = recordMerc(rec({ receipt: 'delivered', receiptAt: NOW - 30_000 }))
    expect(d.receipt).toEqual({ state: 'delivered', at: NOW - 30_000 })
    expect(questStanding(d, NOW)).toBe('just-ended')
    expect(questStanding(d, NOW - 30_000 + DELIVERED_LINGER_MS)).toBe('filed')
    const u = recordMerc(rec({ receipt: 'unconfirmed' }))
    expect(questStanding(u, NOW)).toBe('needs-you')
    expect(questStanding(u, NOW - 5 * 60_000 + QUEST_FRESH_MS)).toBe('filed')
    // A record saved before receipts were kept reads as unconfirmed.
    expect(recordMerc(rec({})).receipt).toEqual({ state: 'unconfirmed', at: null })
  })

  it('a closed pane keeps an uncollected ending a day (DETACHED); a delivered or day-old one goes, as finished work always did', () => {
    const owed = rec({ receipt: 'unconfirmed' })
    const told = rec({ receipt: 'delivered', receiptAt: NOW - 60_000 }, { nativeId: 'b' })
    const old = rec({ receipt: 'unconfirmed' }, { nativeId: 'c', endedAt: NOW - QUEST_FRESH_MS - 1 })
    const out = detachPane([owed, { ...told, nativeId: 'b', key: 'kb' }, { ...old, nativeId: 'c', key: 'kc' }] as never, 'p1', 'P1 FERN', NOW)
    const kept = (out as Array<{ nativeId: string; detachedAt: number | null }>).filter((r) => r.detachedAt !== null).map((r) => r.nativeId)
    expect(kept).toEqual([KEY])
  })
})

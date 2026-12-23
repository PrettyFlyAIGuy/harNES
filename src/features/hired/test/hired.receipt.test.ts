/**
 * A CODEX JOB'S RECEIPT. A job started with the Bash tool's
 * background option ends in a `<task-notification>` delivered into its
 * launcher's transcript: that row's time is when the agent got the result.
 * A foreground launch is answered by its own tool result. Without either the
 * ending is unconfirmed, NEEDS YOU for a day. absorbLaunch keeps the delivered
 * rows by task id, read in any order (a first look reads the tail first).
 */
import { describe, it, expect } from 'vitest'
import { absorbLaunch, jobReceipt, newLaunchBook } from '../core'

const iso = (ms: number) => new Date(ms).toISOString()
const T = Date.parse('2026-12-21T10:00:00Z')
const note = (task: string, status: string, at: number, kind = 'task-notification') => JSON.stringify({
  type: 'user', timestamp: iso(at), origin: { kind },
  message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command "codex exec" ${status}</summary>\n</task-notification>` },
})

describe('absorbLaunch keeps when a task\'s end was delivered', () => {
  it('a terminal status: kept by task id at the row\'s time, the earliest of two sightings', () => {
    const b = newLaunchBook()
    expect(absorbLaunch(b, note('bjob00001', 'completed', T + 60_000))).toBe(true)
    expect(b.delivered['bjob00001']).toBe(T + 60_000)
    expect(absorbLaunch(b, note('bjob00001', 'completed', T + 30_000))).toBe(true)
    expect(b.delivered['bjob00001']).toBe(T + 30_000)
    expect(absorbLaunch(b, note('bjob00001', 'completed', T + 90_000))).toBe(false)
  })
  it('taken off the queue into a running turn, or handed to a helper: kept at that time; any other removal is not', () => {
    const b = newLaunchBook()
    const removed = (task: string, reason?: string) => JSON.stringify({ type: 'queue-operation', operation: 'remove', timestamp: iso(T + 70_000), content: JSON.parse(note(task, 'completed', T)).message.content, ...(reason ? { reason } : {}) })
    expect(absorbLaunch(b, removed('bjob00004', 'absorbed_mid_turn'))).toBe(true)
    expect(absorbLaunch(b, removed('bjob00005', 'delivered_to_agent'))).toBe(true)
    expect(absorbLaunch(b, removed('bjob00006'))).toBe(false)
    expect(b.delivered).toEqual({ bjob00004: T + 70_000, bjob00005: T + 70_000 })
  })
  it('a running status, or a row that is not a delivered notice, is not a delivery', () => {
    const b = newLaunchBook()
    absorbLaunch(b, note('bjob00002', 'running', T))
    absorbLaunch(b, note('bjob00003', 'completed', T, 'human'))
    expect(b.delivered).toEqual({})
  })
})

describe('jobReceipt', () => {
  const none = () => null
  it('at work: none yet; stopped when harNES quit: settled at the quit, whose warning named it', () => {
    expect(jobReceipt({ state: 'working', task: 'b1', launch: 'l1', endedAt: null }, () => T, none)).toBeUndefined()
    expect(jobReceipt({ state: 'stopped-on-quit', task: 'b1', launch: 'l1', endedAt: T }, () => T, none)).toEqual({ state: 'delivered', at: T })
  })
  it('its background task\'s end delivered: delivered, at the delivery', () => {
    expect(jobReceipt({ state: 'done', task: 'b1', launch: 'l1', endedAt: T }, (t) => (t === 'b1' ? T + 5_000 : null), none)).toEqual({ state: 'delivered', at: T + 5_000 })
  })
  it('a foreground launch answered at its end: delivered; answered before it ended: about something else (2026-12-21)', () => {
    expect(jobReceipt({ state: 'done', task: null, launch: 'l1', endedAt: T }, none, () => T + 1_000)).toEqual({ state: 'delivered', at: T + 1_000 })
    expect(jobReceipt({ state: 'done', task: null, launch: 'l1', endedAt: T }, none, () => T - 1_000)).toEqual({ state: 'delivered', at: T - 1_000 })
    expect(jobReceipt({ state: 'done', task: null, launch: 'l1', endedAt: T }, none, () => T - 30_000)).toEqual({ state: 'unconfirmed', at: null })
    expect(jobReceipt({ state: 'done', task: null, launch: 'l1', endedAt: T }, none, () => T - 10 * 60_000)).toEqual({ state: 'unconfirmed', at: null })
  })
  it('no evidence: unconfirmed', () => {
    expect(jobReceipt({ state: 'outcome-unknown', task: 'b1', launch: 'l1', endedAt: T }, none, none)).toEqual({ state: 'unconfirmed', at: null })
  })
})

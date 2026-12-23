import { describe, it, expect } from 'vitest'
import { WORK_TAIL_MS, cardStatus, paneStatus, workWords, type PaneStatusInput } from '@core/cardStatus'

const idle = { status: 'idle', needsReason: null } as const
const base: PaneStatusInput = { agent: idle, work: { busy: 0 }, wasBusy: false, finishedAt: null, lastWorkAt: null, seenAt: 0, now: 1_000 }

describe('a pane’s status: its agent and the work it started (core/cardStatus paneStatus)', () => {
  it('an agent whose turn ended reads WORKING while its work runs, not DONE and not IDLE', () => {
    const r = paneStatus({ ...base, agent: { status: 'needs-you', needsReason: 'done' }, work: { busy: 2 }, wasBusy: true })
    expect(r).toMatchObject({ status: 'working', needsReason: null, busy: true })
    expect(paneStatus({ ...base, work: { busy: 1 } }).status).toBe('working')
  })

  it('HELP and FAILED outrank running work', () => {
    expect(paneStatus({ ...base, agent: { status: 'needs-you', needsReason: 'asked' }, work: { busy: 3 } })).toMatchObject({ status: 'needs-you', needsReason: 'asked' })
    expect(paneStatus({ ...base, agent: { status: 'needs-you', needsReason: 'failed' }, work: { busy: 1 } })).toMatchObject({ status: 'needs-you', needsReason: 'failed' })
  })

  it('stamps the finish when the last work stops, after the tail, and only then reads DONE', () => {
    let s = paneStatus({ ...base, work: { busy: 1 }, wasBusy: true, now: 10_000 })
    // Seen at 11s (a visit while it ran), work stops at 12s.
    s = paneStatus({ ...base, work: { busy: 0 }, wasBusy: s.busy, finishedAt: s.finishedAt, lastWorkAt: 12_000, seenAt: 11_000, now: 12_000 + WORK_TAIL_MS - 1 })
    expect(s.status).toBe('working')
    s = paneStatus({ ...base, work: { busy: 0 }, wasBusy: s.busy, finishedAt: s.finishedAt, lastWorkAt: s.lastWorkAt, seenAt: 11_000, now: 12_000 + WORK_TAIL_MS })
    expect(s).toMatchObject({ status: 'needs-you', needsReason: 'done', finishedAt: 12_000 + WORK_TAIL_MS })
  })

  it('looking at it when it stops is IDLE', () => {
    const now = 20_000
    const s = paneStatus({ ...base, wasBusy: true, lastWorkAt: 1, seenAt: now, now })
    expect(s.status).toBe('idle')
  })
})

describe('what a pane’s card says', () => {
  it('main’s word, with a tooltip when the turn ended but work runs', () => {
    expect(cardStatus({ status: 'working', agentStatus: 'needs-you' }, { out: 2, commands: 1 })).toEqual({
      status: 'working', why: 'Turn finished.\u20032 mercs and 1 shell still working',
    })
    expect(cardStatus({ status: 'working', agentStatus: 'working' }, { out: 2, commands: 1 }).why).toBeNull()
    expect(cardStatus({ status: 'needs-you' }, { out: 2, commands: 0 })).toEqual({ status: 'needs-you', why: null })
  })
  it('workWords', () => {
    expect(workWords({ out: 1, commands: 0 })).toBe('1 merc')
    expect(workWords({ out: 0, commands: 2 })).toBe('2 shells')
    expect(workWords({ out: 0, commands: 0 })).toBeNull()
  })
})

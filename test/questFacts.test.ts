/** ONLY BETTER EVIDENCE CHANGES A FACT ON RECORD (core/questFacts), the one rule for every kind of quest. */
import { describe, expect, it } from 'vitest'
import { newRecord, type QuestKind, type QuestRecord } from '@core/quests'
import { activityFromAgentEntries, helperVerdict } from '@core/subagents'
import { SESSION_ENDED_CAUSE, settleFacts } from '@core/questFacts'

const NOW = Date.UTC(2026, 11, 21, 12)
const HOUR = 3_600_000
const KINDS: QuestKind[] = ['helper', 'shell', 'hired']
const rec = (kind: QuestKind, o: Partial<QuestRecord> = {}) => newRecord(kind, 'f000000000000001', { sessionId: 's1', paneId: 'p1', ownerProof: 'transcript', attemptId: 'uuid:1', title: 'Count ferns', startedAt: NOW - 5 * HOUR, ...o })
const lost = { state: 'lost-contact', endedAt: NOW - HOUR, extra: { aliveAt: NOW - 2 * HOUR } } as const
/** Every way of ending, weakest first. */
const ENDS: Array<[string, Partial<QuestRecord>]> = [
  ['OUTCOME UNKNOWN', { state: 'outcome-unknown', endedAt: NOW - HOUR }],
  ['LOST CONTACT', { state: 'lost-contact', endedAt: NOW - HOUR }],
  ['its session ended', { state: 'stopped', cause: SESSION_ENDED_CAUSE, endedAt: null, extra: { endedAfter: NOW - HOUR } }],
  ['a harNES quit', { state: 'stopped-on-quit', cause: 'harNES quit', endedAt: NOW - HOUR }],
  ['its own record', { state: 'failed', cause: 'exit 1', exitCode: 1, endedAt: NOW - HOUR - 5 }],
]

describe.each(KINDS)('%s', (kind) => {
  const settle = (was: Partial<QuestRecord>, is: Partial<QuestRecord>) => settleFacts(rec(kind, was), rec(kind, is), NOW)

  it.each(ENDS.flatMap((a, i) => ENDS.slice(i + 1).map((b) => [a[0], b[0], a[1], b[1]] as const)))('%s gives way to %s, never the other way', (_a, _b, weak, strong) => {
    expect(settle(weak, strong).state).toBe(strong.state)
    expect(settle(strong, weak)).toMatchObject({ state: strong.state, endedAt: strong.endedAt, cause: strong.cause ?? null })
  })
  it('an end is not undone by a reading that merely assumes work', () => {
    for (const [, end] of ENDS) expect(settle(end, { state: 'working' }).state).toBe(end.state)
    expect(settle(lost, { state: 'working', extra: { aliveAt: NOW - 2 * HOUR } }).state).toBe('lost-contact')
  })
  it('a newer proof of work does undo it, and takes what was said of the end along', () => {
    const got = settle({ ...lost, extra: { ...lost.extra, receipt: 'delivered', receiptAt: 5, endedAfter: 5 } }, { state: 'working', extra: { aliveAt: NOW } })
    expect(got).toMatchObject({ state: 'working', endedAt: null })
    expect(got.extra).toEqual({ aliveAt: NOW, sawWork: true })
  })
  it('the same end read again keeps its first time; one after more work takes the new', () => {
    expect(settle(lost, { ...lost, endedAt: NOW }).endedAt).toBe(NOW - HOUR)
    expect(settle(lost, { ...lost, endedAt: NOW, extra: { aliveAt: NOW - 1 } }).endedAt).toBe(NOW)
  })
  it('a proved owner stands against a guess; a proof or a named rival changes it', () => {
    expect(settle({}, { paneId: null, ownerProof: 'ambiguous' })).toMatchObject({ paneId: 'p1', ownerProof: 'transcript' })
    expect(settle({}, { paneId: null, ownerProof: 'ambiguous', extra: { candidates: 'p1,p2' } }).paneId).toBeNull()
    expect(settle({}, { paneId: 'p2' }).paneId).toBe('p2')
  })
  it('a title, a type, a start and an attempt once read stay', () => {
    const got = settle({ extra: { agentType: 'coder' } }, { title: null, startedAt: NOW, attemptId: null, extra: null })
    expect(got).toMatchObject({ title: 'Count ferns', startedAt: NOW - 5 * HOUR, attemptId: 'uuid:1', extra: { agentType: 'coder' } })
  })
  it('a new attempt starts with no facts', () => {
    const got = settle({ ...lost, exitCode: 1, extra: { aliveAt: NOW, agentType: 'coder', receipt: 'delivered', receiptAt: 1 } }, { attemptId: 'uuid:2', title: null, startedAt: null, state: 'working', extra: null })
    expect(got).toMatchObject({ state: 'working', title: null, startedAt: null, exitCode: null, endedAt: null, extra: null })
  })
  it('a CLEAR or a look with no reading behind it holds no facts', () => {
    expect(settle({ ownerProof: 'legacy', state: 'ended-unknown' }, { state: 'working' }).state).toBe('working')
  })
})

it('first found in a log, its session\'s end told only when the next one started: as old as its last word, not as that start', () => {
  const r = settleFacts(null, rec('helper', { state: 'stopped', cause: SESSION_ENDED_CAUSE, startedAt: NOW - 480 * HOUR, extra: { endedAfter: NOW - 479 * HOUR, agesFrom: NOW } }), NOW)
  expect(r.extra!['endSeenAt']).toBe(NOW - 479 * HOUR)
})

it('a quit that names a helper stopped it, also one whose record broke off on a line of text', () => {
  const proc = { pid: 7, birth: 1_000 }
  const key = 'helper||s1|f000000000000001'
  const activity = activityFromAgentEntries([
    { type: 'user', uuid: '1', timestamp: new Date(NOW - 5_000).toISOString(), message: { role: 'user', content: 'Count.' } },
    { type: 'assistant', timestamp: new Date(NOW - 2_000).toISOString(), message: { id: 'm', stop_reason: null, content: [{ type: 'text', text: 'Counting' }] } },
  ])
  const quit = { at: NOW, appStartedAt: NOW - HOUR, covered: [{ key, attempt: 'uuid:1', proc }], processes: [proc] }
  const e = { teammate: false, hasOutput: true, activity, notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: NOW - 2_000, agentSince: NOW + HOUR, recordKey: key }
  expect(helperVerdict(e, [quit])).toMatchObject({ state: 'stopped-on-quit', at: NOW })
  expect(helperVerdict(e, []).state).toBe('ended-unknown')
})

/** A HELPER STOPPED, THEN WOKEN, ITS OWN RECORD AWAY FOR A MOMENT: only its parent's log speaks, and that still ends with the old stop. */
describe('an end from before the latest work on record', () => {
  const T1 = Date.UTC(2026, 11, 22, 9)
  const h = (o: object) => newRecord('helper', 'a1', { sessionId: 's', paneId: 'p1', startedAt: T1, ...o })
  const woken = settleFacts(null, h({ attemptId: 'uuid:w2', state: 'working', extra: { aliveAt: T1 + 60_000 } }), T1 + 61_000)
  const stop = (at: number | null, attemptId: string | null = null) => h({ attemptId, state: 'stopped', cause: 'x', endedAt: at, extra: { receipt: 'delivered', receiptAt: at } })
  it('is the earlier run\'s: it works on', () => {
    expect(settleFacts(woken, stop(T1 + 50_000), T1 + 70_000)).toMatchObject({ state: 'working', attemptId: 'uuid:w2', endedAt: null })
  })
  it.each([
    ['dated after its latest work', stop(T1 + 65_000)],
    ['of the run by name', stop(T1 + 50_000, 'uuid:w2')],
    ['with no time at all', stop(null)],
  ])('one %s ends it', (_n, read) => {
    expect(settleFacts(woken, read, T1 + 70_000).state).toBe('stopped')
  })
})

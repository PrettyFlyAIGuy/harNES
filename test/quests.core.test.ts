/**
 * The quest record (core/quests): identity, merging, the restore baseline, and
 * where each record goes on screen.
 */
import { describe, expect, it } from 'vitest'
import {
  EVIDENCE_MAX,
  LEGACY_SEEN,
  addEvidence,
  cleanRecord,
  cleanRecords,
  cleanTeardowns,
  detachPane,
  newRecord,
  observe,
  questKey,
  questPlacement,
  reconcileSource,
  recordMerc,
  retainRecords,
  type QuestRecord,
} from '@core/quests'
import { mercWord, questJournal, mercTally, isRunning } from '@core/subagents'

const helper = (id: string, over: Partial<QuestRecord> = {}) => newRecord('helper', id, { sessionId: 's1', paneId: 'p1', ...over })

describe('a record off disk is parsed hostilely', () => {
  it('keeps a whole record exactly', () => {
    const r = helper('k1', { title: 'Fix it', state: 'done', attemptId: 'uuid:1', process: { pid: 4, birth: 5 } })
    expect(cleanRecord(JSON.parse(JSON.stringify(r)))).toEqual(r)
  })
  it.each([
    [null], [[]], [{}], [{ ...helper('k'), v: 1 }], [{ ...helper('k'), kind: 'job' }], [{ ...helper('k'), nativeId: '' }], [{ ...helper('k'), state: 'finished' }],
  ])('%j is not a record', (raw) => {
    expect(cleanRecord(raw)).toBeNull()
  })
  it('drops junk fields to null and keeps only flat extras', () => {
    const r = cleanRecord({ ...helper('k'), startedAt: 'yesterday', ownerProof: 'vibes', extra: { a: 1, b: { deep: true }, c: 'x' }, evidence: [{ source: '' }, { source: 'notice', offset: 3 }] })
    expect(r).toMatchObject({ startedAt: null, ownerProof: null, extra: { a: 1, c: 'x' } })
    expect(r!.evidence).toEqual([{ source: 'notice', fileId: null, offset: 3, eventId: null, eventAt: null }])
  })
  it('one record per key, the later winning', () => {
    const list = cleanRecords([helper('k', { title: 'old' }), helper('k', { title: 'new' }), helper('j')])
    expect(list.map((r) => r.title)).toEqual(['new', null])
  })
  it('teardowns are sorted, sane and capped', () => {
    expect(cleanTeardowns([{ at: 5, appStartedAt: 1 }, { at: 1, appStartedAt: 9 }, { at: 3, appStartedAt: 2 }, 'x'])).toEqual([{ at: 3, appStartedAt: 2 }, { at: 5, appStartedAt: 1 }])
  })
})

describe('identity', () => {
  it('a key is kind, profile and native id; a helper\'s names its parent session too', () => {
    expect(questKey(helper('k'))).toBe(`helper||${helper('k').sessionId ?? ''}|k`)
    expect(questKey(helper('k', { profile: '/h/p' }))).not.toBe(questKey(helper('k')))
    expect(questKey(helper('k', { sessionId: 's-other' }))).not.toBe(questKey(helper('k', { sessionId: 's-one' })))
  })
  it('replaying the same event adds no evidence', () => {
    let r = helper('k')
    const e = { source: 'notice', fileId: '/t.jsonl', offset: 120, eventId: null, eventAt: 1 }
    r = addEvidence(addEvidence(r, e), e)
    expect(r.evidence).toHaveLength(1)
    r = addEvidence(r, { ...e, offset: null, eventId: 'uuid-1' })
    r = addEvidence(r, { ...e, offset: 999, eventId: 'uuid-1' })
    expect(r.evidence).toHaveLength(2)
  })
  it('evidence is capped, newest kept', () => {
    let r = helper('k')
    for (let i = 0; i < EVIDENCE_MAX + 3; i++) r = addEvidence(r, { source: 's', fileId: null, offset: i, eventId: null, eventAt: null })
    expect(r.evidence).toHaveLength(EVIDENCE_MAX)
    expect(r.evidence.at(-1)!.offset).toBe(EVIDENCE_MAX + 2)
  })
})

describe('seen and CLEAR keep to their attempt', () => {
  it('a cleared attempt is hidden; a new attempt is not', () => {
    const swept = observe(null, helper('k', { state: 'done', attemptId: 'a1', clearedAttempt: 'a1' }))
    expect(questPlacement(swept)).toBe('hidden')
    const again = observe(swept, helper('k', { state: 'done', attemptId: 'a2' }))
    expect(again.clearedAttempt).toBe('a1')
    expect(questPlacement(again)).toBe('done')
  })
  it('a legacy seen binds to the first attempt it meets, and only that one', () => {
    const imported = helper('k', { seenAttempt: LEGACY_SEEN, state: 'ended-unknown' })
    const first = observe(imported, helper('k', { state: 'failed', attemptId: 'a1' }))
    expect(first.seenAttempt).toBe('a1')
    expect(questPlacement(first)).toBe('history')
    const next = observe(first, helper('k', { state: 'failed', attemptId: 'a2' }))
    expect(questPlacement(next)).toBe('attention')
  })
})

describe('where a record goes', () => {
  it.each([
    ['working', 'active'], ['starting', 'active'], ['needs-input', 'active'],
    ['done', 'done'], ['time-limit', 'done'], ['ended-unknown', 'done'],
    ['failed', 'attention'], ['killed', 'attention'], ['stopped-on-quit', 'attention'], ['lost-contact', 'attention'],
    ['outcome-unknown', 'history'],
  ] as const)('%s goes to %s', (state, where) => {
    expect(questPlacement(helper('k', { state }))).toBe(where)
  })
  it('a seen LOST CONTACT is history', () => {
    expect(questPlacement(helper('k', { state: 'lost-contact', attemptId: 'x', seenAttempt: 'x' }))).toBe('history')
  })
  it('ownership comes first', () => {
    expect(questPlacement(helper('k', { detachedAt: 1 }))).toBe('detached')
    expect(questPlacement(helper('k', { paneId: null, ownerProof: 'ambiguous' }))).toBe('owner-unknown')
  })
})

describe('the restore baseline', () => {
  const now = 10_000
  it('a partial read holds every saved record it has not reached, and shows none of them', () => {
    const saved = [helper('a', { state: 'working', lastObservedAt: 100 }), helper('b', { state: 'done' })]
    const { records, shown } = reconcileSource(saved, [], { complete: false, now })
    expect(records).toEqual(saved)
    expect(shown).toEqual([])
  })
  it('a whole read: active and gone is LOST CONTACT, finished and unknown are kept as they were', () => {
    const saved = [helper('a', { state: 'working', lastObservedAt: 100 }), helper('b', { state: 'done' }), helper('c', { state: 'outcome-unknown' })]
    const { records, shown } = reconcileSource(saved, [], { complete: true, now })
    expect(records.map((r) => [r.nativeId, r.state])).toEqual([['a', 'lost-contact'], ['b', 'done'], ['c', 'outcome-unknown']])
    expect(shown).toHaveLength(3)
  })
  it('a recorded teardown covering it says it was stopped on quit, at the teardown', () => {
    const saved = [helper('a', { state: 'working', lastObservedAt: 500, attemptId: 'uuid:a-1' })]
    // It must have been listed at work by that teardown, by its exact
    // attempt and with its pane's process signalled and then found gone.
    const proc = { pid: 7, birth: 100 }
    const covered = [{ key: questKey(saved[0]!), attempt: saved[0]!.attemptId, proc }]
    const { records } = reconcileSource(saved, [], { complete: true, now, teardowns: [{ at: 600, appStartedAt: 400, covered, processes: [proc], gone: [proc] }] })
    expect(records[0]).toMatchObject({ state: 'stopped-on-quit', endedAt: 600, cause: 'harNES quit' })
    // Signalled, and no time left to look: the owner's quit all the same. A look that found it still there: not the cause.
    const late = reconcileSource(saved, [], { complete: true, now, teardowns: [{ at: 600, appStartedAt: 400, covered, processes: [proc] }] })
    expect(late.records[0]).toMatchObject({ state: 'stopped-on-quit', endedAt: 600 })
    const unverified = reconcileSource(saved, [], { complete: true, now, teardowns: [{ at: 600, appStartedAt: 400, covered, processes: [proc], unverified: [{ pid: 8, root: 7 }] }] })
    expect(unverified.records[0]!.state).toBe('lost-contact')
    const bare = reconcileSource(saved, [], { complete: true, now, teardowns: [{ at: 600, appStartedAt: 400 }] })
    expect(bare.records[0]!.state).toBe('lost-contact')
  })
  it('a teardown of another run does not cover it', () => {
    const saved = [helper('a', { state: 'working', lastObservedAt: 500 })]
    const { records } = reconcileSource(saved, [], { complete: true, now, teardowns: [{ at: 900, appStartedAt: 700 }] })
    expect(records[0]!.state).toBe('lost-contact')
  })
  it('what was read wins, keeping what the owner did', () => {
    const saved = [helper('a', { state: 'done', attemptId: 'x', seenAttempt: 'x' })]
    const { records } = reconcileSource(saved, [helper('a', { state: 'done', attemptId: 'x' })], { complete: true, now })
    expect(records[0]).toMatchObject({ seenAttempt: 'x', lastObservedAt: now })
  })
  it('never DONE from silence: nothing settles an unobserved active record to done', () => {
    for (const complete of [true, false]) {
      const { records } = reconcileSource([helper('a', { state: 'working', lastObservedAt: 1 })], [], { complete, now })
      expect(records[0]!.state).not.toBe('done')
    }
  })
})

describe('eject and retention', () => {
  it('detaches outstanding work with its label, lets finished work go, leaves other panes', () => {
    const out = detachPane([
      helper('a', { state: 'working' }), helper('b', { state: 'done' }), helper('c', { state: 'lost-contact' }), helper('d', { paneId: 'p2' }),
    ], 'p1', 'P1 HARNES', 77)
    expect(out.map((r) => [r.nativeId, r.detachedAt, r.ownerLabel])).toEqual([['a', 77, 'P1 HARNES'], ['c', 77, 'P1 HARNES'], ['d', null, null]])
  })
  it('keeps every unresolved record however many resolved ones there are', () => {
    const many = Array.from({ length: 20 }, (_, i) => helper(`r${i}`, { state: 'done', endedAt: i }))
    const open = [helper('w', { state: 'working' }), helper('l', { state: 'lost-contact' }), helper('d', { state: 'done', detachedAt: 1 })]
    const kept = retainRecords([...open, ...many], 5)
    expect(kept.map((r) => r.nativeId)).toEqual(['w', 'l', 'd', 'r19', 'r18', 'r17', 'r16', 'r15'])
  })
})

describe('a record as a row', () => {
  it('says what it is, and lands in the right part of the journal', () => {
    const lost = recordMerc(helper('a', { state: 'lost-contact', title: 'Build', lastObservedAt: 5, attemptId: 'x' }))
    const lostSeen = recordMerc(helper('b', { state: 'lost-contact', attemptId: 'y', seenAttempt: 'y' }))
    const unknown = recordMerc(helper('c', { state: 'outcome-unknown' }))
    const detached = recordMerc(helper('d', { state: 'working', detachedAt: 9, ownerLabel: 'P2 SITE' }))
    const done = recordMerc(helper('e', { state: 'done', endedAt: 3 }))
    expect([lost, unknown, detached, done].map(mercWord)).toEqual(['LOST CONTACT', 'OUTCOME UNKNOWN', 'DETACHED', '✓ DONE'])
    expect([lost, lostSeen, unknown, detached].some(isRunning)).toBe(false)
    const j = questJournal([{ kind: 'own', mercs: [lost, lostSeen, unknown, detached, done] }])
    expect(j.stalled.map((e) => e.merc.agentId)).toEqual(['a', 'd'])
    expect(j.history.map((e) => e.merc.agentId).sort()).toEqual(['b', 'c'])
    expect(j.done.map((e) => e.merc.agentId)).toEqual(['e'])
  })
  it('neither unknown state is counted at work or done', () => {
    const t = mercTally([{ kind: 'own', mercs: [recordMerc(helper('a', { state: 'lost-contact' })), recordMerc(helper('b', { state: 'outcome-unknown' }))] }])
    expect([t.out, t.done, t.busy]).toEqual([0, 0, 0])
  })
  it('keeps the agent id it was read under', () => {
    expect(recordMerc(helper('7ccf1ab0a93a6258', { extra: { agentId: 'anotion-vole-7ccf1ab0a93a6258' } })).agentId).toBe('anotion-vole-7ccf1ab0a93a6258')
  })
})

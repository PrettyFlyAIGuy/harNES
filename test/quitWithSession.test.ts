/** A FINISHED QUIT STOPS EVERYTHING ITS PANES RAN, however new: work begun too shortly before it to have been listed goes by its session. A crash, a failure of its own or a process that lived on do not. */
import { describe, expect, it } from 'vitest'
import { newRecord, quitWithSession, sessionAtQuit, settleUnobserved, stoppedWithSession, type Teardown } from '@core/quests'
import { helperVerdict, type HelperEvidence } from '@core/subagents'
import { QuestStore } from '../src/main/quests'

const T = Date.UTC(2026, 11, 21, 18)
const S = '11111111-2222-4333-8444-555555555555'
const proc = { pid: 500, birth: T - 3_600_000 }
const quit = (o: Partial<Teardown> = {}): Teardown => ({ at: T, appStartedAt: T - 7_200_000, covered: [{ key: sessionAtQuit(S), attempt: S, proc }], processes: [{ ...proc, at: T + 300 }], gone: [proc], ...o })
const { processes: _p, gone: _g, ...unfinished } = quit()
const young = { sessionId: S, startedAt: T - 2_000, seenAt: T - 1_000 }

describe('whose end is the quit', () => {
  it.each([
    ['begun two seconds before', {}, quit(), true],
    ['a last write as it was killed', { seenAt: T + 1_000 }, quit(), true],
    ['the quit ran out of time before its look, and nothing says it lives', {}, quit({ gone: undefined }), true],
    ['another session', { sessionId: 'other' }, quit(), false],
    ['no session known', { sessionId: null }, quit(), false],
    ['begun after it', { startedAt: T + 5_000, seenAt: T + 5_000 }, quit(), false],
    ['still at work after it', { seenAt: T + 60_000 }, quit(), false],
    ['last seen under an earlier process', { startedAt: T - 9_000_000, seenAt: T - 8_000_000 }, quit(), false],
    ['a crash in the middle: nothing says the signal went out', {}, unfinished, false],
    ['its process lived on', {}, quit({ gone: [], unverified: [{ pid: 500, root: 500 }] }), false],
    ['a quit from before sessions were listed', {}, quit({ covered: [] }), false],
  ] as Array<[string, object, Teardown, boolean]>)('%s', (_n, o, t, yes) => {
    expect(stoppedWithSession(t, { ...young, ...o }) !== null).toBe(yes)
  })
})

it('the store lists each session of a pane being stopped, never one only guessed or of another pane, and it survives a save', () => {
  const q = new QuestStore()
  const s = { profile: null, slug: 'x', label: 'P1', cwd: '/w', guessed: false }
  q.follow({ ...s, sessionId: S, paneId: 'p1' })
  q.follow({ ...s, sessionId: 'guess', paneId: 'p1', guessed: true })
  q.follow({ ...s, sessionId: 'closed', paneId: 'p2' })
  const covered = q.atWork((r) => r.paneId === 'p1', () => proc)
  expect(covered).toEqual([{ key: sessionAtQuit(S), attempt: S, proc }])
  q.noteTeardown(T, T - 7_200_000, { covered })
  expect(JSON.parse(JSON.stringify(q.data())).teardowns[0].covered).toEqual(covered)
  q.dispose()
})

describe('a helper read only after the restart', () => {
  const e = (o: Partial<HelperEvidence> = {}): HelperEvidence => ({ teammate: false, hasOutput: true, activity: null, notice: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: T - 1_000, agentSince: T + 30_000, launchAt: T - 2_000, sessionId: S, recordKey: 'helper||x', ...o } as HelperEvidence)
  it('the quit stopped it; after a crash its session ended, and it asks', () => {
    expect(helperVerdict(e(), [quit()])).toMatchObject({ state: 'stopped-on-quit', at: T })
    expect(helperVerdict(e(), [unfinished]).state).toBe('session-ended')
    expect(helperVerdict(e({ notice: { status: 'failed', at: T - 500 } as never }), [quit()]).state).toBe('failed')
  })
})

it('a saved quest whose record is gone: by its session, never a Claude job, which runs on without harNES', () => {
  const r = (id: string, o: object = {}) => newRecord('hired', id, { sessionId: S, state: 'working', startedAt: T - 2_000, lastObservedAt: T - 1_000, attemptId: 'turn:1', ...o })
  expect(settleUnobserved(r('c1'), [quit()])).toMatchObject({ state: 'stopped-on-quit', endedAt: T })
  expect(settleUnobserved(r('c1'), [unfinished])!.state).toBe('lost-contact')
  expect(quitWithSession(r('claude-job:c1'), [quit()])).toBeNull()
  expect(quitWithSession(r('c1', { process: { pid: 9, birth: T } }), [quit()])).toBeNull()
})

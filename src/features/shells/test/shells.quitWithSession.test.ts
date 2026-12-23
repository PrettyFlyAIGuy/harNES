/** A FINISHED QUIT STOPS EVERYTHING ITS PANES RAN (test/quitWithSession.test.ts), for a command. */
import { describe, expect, it } from 'vitest'
import { sessionAtQuit, type Teardown } from '@core/quests'
import { cleanShell, judge, shellFromRecord, shellQuestRecord, type ShellRecord } from '../core'

const T = Date.UTC(2026, 11, 21, 18)
const S = '11111111-2222-4333-8444-555555555555'
const proc = { pid: 500, birth: T - 3_600_000 }
const quit = (o: Partial<Teardown> = {}): Teardown => ({ at: T, appStartedAt: T - 7_200_000, covered: [{ key: sessionAtQuit(S), attempt: S, proc }], processes: [{ ...proc, at: T + 300 }], gone: [proc], ...o })
const { processes: _p, gone: _g, ...unfinished } = quit()

describe('a command', () => {
  const shell = (o: Partial<ShellRecord> = {}): ShellRecord => ({ ...cleanShell({ id: 'bfern0001', toolUseId: 't1', description: 'Count ferns', command: './count.sh', startedAt: T - 2_000, session: S })!, noWriterAt: T + 60_000, ...o })
  const ctx = (t: Teardown) => ({ now: T + 60_000, paneStartedAt: null, teardowns: [t] })
  const notice = (status: string, at: number, exitCode: number | null) => ({ status, at, exitCode, orphan: false })
  it.each([
    ['gone, its process never found', {}, quit(), 'stopped', 'restart'],
    ['ended by the signal', { notice: notice('failed', T + 900, 143) }, quit(), 'stopped', 'restart'],
    ['failed by itself just before', { notice: notice('failed', T - 500, 1) }, quit(), 'failed', 'exit'],
    ['after a crash', {}, unfinished, 'outcome-unknown', 'unknown'],
    ['its own process known, and not one the quit signalled', { procs: [{ pid: 900, birth: T - 2_000 }] }, quit(), 'outcome-unknown', 'unknown'],
  ] as Array<[string, Partial<ShellRecord>, Teardown, string, string]>)('%s', (_n, o, t, state, reason) => {
    expect(judge(shell(o), ctx(t))).toMatchObject({ state, reason: { kind: reason } })
  })
  it('its session is kept with its record', () => {
    const r = shellQuestRecord(shell(), judge(shell(), ctx(quit())), { paneId: 'p1', file: null, sessionId: S, ownerLabel: 'P1', now: T + 60_000 } as never, { cleared: false, seen: false, detachedAt: null } as never)
    expect(shellFromRecord(r)!.session).toBe(S)
  })
})

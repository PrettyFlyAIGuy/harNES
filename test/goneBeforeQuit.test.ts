/** WHAT WAS DEAD BEFORE THE QUIT is not the quit's, by the process lists from before it; whatever they cannot say changes nothing. */
import { describe, expect, it } from 'vitest'
import { cleanTeardowns, goneAtQuit, questKey, quitWithSession, newRecord, sessionAtQuit, stoppedWithSession, wasGoneAtQuit, type Teardown } from '@core/quests'
import { seeRun } from '@core/runsCommand'
import { goneBefore } from '../src/main/liveness'

const T = Date.UTC(2026, 11, 22, 10)
const wrap = (cmd: string) => `/bin/zsh -c source /x/snapshot.sh 2>/dev/null || true && eval '${cmd}' < /dev/null && pwd -P >| /tmp/claude-1a-cwd`
type Row = [pid: number, ppid: number, birth: number | null, command: string]
const rows = (...r: Row[]) => new Map(r.map(([pid, ppid, birth, command]) => [pid, { ppid, birth, command }]))
const launch = { command: './count.sh ferns', at: T }
const shell: Row = [60, 50, T + 1_000, wrap(launch.command)]
const child: Row = [61, 60, T + 1_000, '/bin/sh ./count.sh ferns']
const other: Row = [50, 1, T - 9e6, 'claude']

describe('a launch in the lists', () => {
  it('its own shell and all it started, kept as the lists go on', () => {
    const a = seeRun(null, rows(other, shell, child), T + 5_000, launch)!
    expect(a).toEqual({ procs: [{ pid: 60, birth: T + 1_000 }, { pid: 61, birth: T + 1_000 }], at: T + 5_000 })
    // Its shell gone, what it started still there: at work.
    const b = seeRun(a, rows(other, [61, 1, T + 1_000, '/bin/sh ./count.sh ferns']), T + 15_000, launch)!
    expect(b.at).toBe(T + 15_000)
    // All gone: last seen then.
    expect(seeRun(b, rows(other), T + 25_000, launch)!.at).toBe(T + 15_000)
  })
  it.each([
    ['another command', [60, 50, T + 1_000, wrap('./count.sh moss')]],
    ['the same words, born before the call', [60, 50, T - 60_000, wrap(launch.command)]],
    ['born long after it', [60, 50, T + 120_000, wrap(launch.command)]],
    ['one that only mentions it', [60, 50, T + 1_000, `tail -f ${launch.command}`]],
    ['its birth unread', [60, 50, null, wrap(launch.command)]],
  ] as Array<[string, Row]>)('%s: not it', (_n, r) => expect(seeRun(null, rows(other, r), T + 5_000, launch)).toBeNull())
})

describe('gone before', () => {
  const snap = (wall: number, r: Map<number, { ppid: number; birth: number | null; command: string }>) => ({ wall, mono: 0, epoch: 0, seq: 1, rows: r }) as never
  const run = seeRun(null, rows(other, shell, child), T + 5_000, launch)!
  it.each([
    ['missing from a later list', snap(T + 15_000, rows(other)), true],
    ['one of it still there', snap(T + 15_000, rows(other, child)), false],
    ['no later list: the same one', snap(T + 5_000, rows(other)), false],
    ['no list on hand (every look failed or was cut)', null, false],
  ] as Array<[string, never, boolean]>)('%s', (_n, s, gone) => expect(goneBefore(s, run.procs, run.at)).toBe(gone))
})

describe('the quit', () => {
  const S = 'sess', proc = { pid: 50, birth: T - 9e6 }
  const quit = (...more: object[]): Teardown => cleanTeardowns(JSON.parse(JSON.stringify([{ at: T + 60_000, appStartedAt: T - 9e6, covered: [{ key: sessionAtQuit(S), attempt: S, proc }, ...more], processes: [{ ...proc, at: T + 60_100 }], gone: [proc] }])))[0]!
  const key = questKey({ kind: 'shell', profile: null, nativeId: 'b1' })
  const w = { sessionId: S, startedAt: T, seenAt: T, names: [key, 'toolu_1'] }
  it('stopped what it does not name as gone, and nothing it does, by record or by launch; kept with the board', () => {
    expect(stoppedWithSession(quit(), w)).toBe(T + 60_100)
    for (const what of [key, 'toolu_1']) {
      const t = quit(goneAtQuit(what))
      expect(wasGoneAtQuit(t, what)).toBe(true)
      expect(stoppedWithSession(t, w)).toBeNull()
    }
    expect(stoppedWithSession(quit(goneAtQuit('toolu_2')), w)).toBe(T + 60_100)
  })
  it('a saved quest whose record is gone goes by the same', () => {
    const r = newRecord('hired', 'c1', { sessionId: S, state: 'working', startedAt: T, attemptId: 'turn:1', extra: { launch: 'toolu_1' } })
    expect(quitWithSession(r, [quit()])).not.toBeNull()
    expect(quitWithSession(r, [quit(goneAtQuit('toolu_1'))])).toBeNull()
  })
})

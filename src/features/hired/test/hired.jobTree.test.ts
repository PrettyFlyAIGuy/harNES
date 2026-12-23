/**
 * A CLAUDE JOB AS ON A REAL MAC: its daemon is a child of the agent that first
 * needed it, the job a child of the daemon. harNES leaves both alone (main/ports, test/claudeDaemon.test.ts), so a close or a quit
 * is not the job's end: it goes on, and ends as it ends.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { savedQuestRecords } from '../../../main/questLog'
import { sessionAtQuit } from '@core/quests'
import { busyReason, ejectStops } from '@core/eject'
import { questStanding } from '@core/questView'
import { mercWork } from '@core/subagents'
import { claudeProcStart } from '../../../../test/helpers/lstart'
import { asMerc, quitWarning } from '../core'
import { paneMercLists } from '../../../renderer/components/QuestRail'
import { hiredRenderer } from '../renderer'
import { Board, asked, bash, bashResult, meta, started } from './harness'

const boards: Board[] = []
afterEach(() => { for (const b of boards.splice(0)) b.dispose() })
const MIN = 60_000, CODEX = '01a2640a-c7ac-740c-96f0-397b4d76e271'

/** `under`: the pane process the daemon was started by. */
function world(under: number) {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }, { id: 'p2', slot: 2, cwd: '/w/other', sessionId: 's2', pid: 200 }])
  boards.push(b)
  const born = b.now, session = path.join(b.claude, 'sessions', '700.json'), transcript = path.join(b.claude, 'projects', '-w-site', 'sj1.jsonl')
  const put = (f: string, s: object) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)) }
  const at = (ms: number) => new Date(ms).toISOString()
  const state = (s: string, more: object = {}) => put(path.join(b.claude, 'jobs', 'cj1', 'state.json'), { state: s, tempo: s === 'working' ? 'active' : 'idle', name: 'Count the ferns', intent: 'Count the ferns', sessionId: 'sj1', cwd: '/w/site', createdAt: at(born), updatedAt: at(b.now), linkScanPath: transcript, respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...more })
  b.procs = [
    { pid: 100, ppid: 1, command: 'claude', birth: born - MIN }, { pid: 200, ppid: 1, command: 'claude', birth: born - MIN },
    { pid: 650, ppid: under, command: `claude daemon run --origin transient --spawned-by {"pid":${under}}`, birth: born }, { pid: 700, ppid: 650, command: 'claude --bg', birth: born },
  ]
  state('working')
  put(session, { kind: 'bg', pid: 700, jobId: 'cj1', status: 'busy', procStart: claudeProcStart(born) })
  const row = () => Object.values(b.view()).flat().find((v) => v.id === 'claude-job:cj1')
  return {
    b, transcript,
    look: () => { const r = savedQuestRecords({ hired: b.f.persist!() }).find((x) => x.nativeId === 'claude-job:cj1'), j = row(); return r && j ? { state: r.state, stand: questStanding(asMerc(j, 'claude job'), b.now), detached: r.detachedAt !== null } : null },
    /** A pane's own process goes; what is under the daemon goes to launchd with it, and lives. */
    without: (...pids: number[]) => { b.procs = b.procs!.filter((p) => !pids.includes(p.pid)).map((p) => (pids.includes(p.ppid) ? { ...p, ppid: 1 } : p)) },
    ends: (s: string) => { state(s, { lastTerminalAt: at(b.now) }); b.procs = b.procs!.filter((p) => p.pid !== 700); fs.rmSync(session, { force: true }) },
  }
}
type W = ReturnType<typeof world>
const minutes = async (x: W, n: number, each?: () => void) => { for (let i = 0; i < n; i++) { await x.b.scan(6); each?.() } }

describe.each([
  ['its own pane is closed', 100, 'p1', false, true],
  ['its own pane is closed, then harNES quits', 100, 'p1', true, true],
  ['another pane is closed, whose agent had started the daemon', 200, 'p2', false, false],
  ['harNES quits', 100, null, true, false],
] as const)('%s', (_n, under, closes, quits, detached) => {
  it.each(['done', 'failed'])('the job goes on, at work for an hour, never asking; then its true end: %s', async (end) => {
    const x = world(under)
    await minutes(x, 2)
    if (closes) { x.b.eject(closes, 'P SITE', 'owner'); x.without(under) }
    if (quits) {
      // The quit stops both agents, and says so; not the daemon.
      x.b.teardowns = [{ at: x.b.now, appStartedAt: x.b.now - 10 * MIN, covered: [{ key: sessionAtQuit('s1'), attempt: 's1', proc: { pid: 100, birth: 1 } }], processes: [{ pid: 100, birth: 1, at: x.b.now }], gone: [{ pid: 100, birth: 1 }] } as never]
      x.without(100, 200)
      x.b.now += 5 * MIN
      x.b.restart()
    }
    await minutes(x, 60, () => expect(x.look()).toEqual({ state: 'working', stand: 'at-work', detached }))
    x.ends(end)
    await minutes(x, 5)
    expect(x.look()).toMatchObject({ state: end, detached })
  })
})

describe('what is said beforehand', () => {
  /** A Codex job at work, started by the pane's own agent or by its Claude job. */
  const codex = async (by: 'agent' | 'job') => {
    const x = world(100), t = x.b.now - 30_000
    const lines = [bash('t1', t - 1_000, 'codex exec "Title: Sort the moss" < /dev/null'), bashResult('t1', t - 900, { task: 'bmoss0001' })]
    if (by === 'agent') x.b.say('p1', lines); else x.b.write(x.transcript, lines)
    const file = x.b.rollout(CODEX, t, [meta(CODEX, '/w/site', t), started('turn-1', t + 100), asked('Title: Sort the moss', 'turn-1', t + 200)])
    x.b.procs!.push({ pid: 800, ppid: by === 'agent' ? 100 : 700, command: 'codex exec', birth: t, holds: [file] })
    await x.b.scan(4)
    expect(Object.values(x.b.view()).flat().find((j) => j.id === CODEX)).toMatchObject({ state: 'working' })
    return x
  }
  it('the quit warning: a Claude job is not in it, nor the Codex job it runs; one of the agent itself is', async () => {
    expect((await codex('job')).b.f.quitReasons!()).toEqual([])
    expect((await codex('agent')).b.f.quitReasons!()).toEqual([quitWarning(1, ['P1 SITE'])])
  })
  it.each([['only its Claude job at work', 'job', null], ['a Codex job of its own too', 'agent', 'Its agent is idle; 1 merc still working']] as const)('EJECT asks once more only for what it stops: %s', async (_w, by, why) => {
    const x = by === 'agent' ? await codex('agent') : world(100)
    await x.b.scan(3)
    const camps = hiredRenderer.useFeature({ snap: { features: { hired: x.b.snap() } } } as never).questCamps!('p1')
    const lists = paneMercLists({ agentId: 'claude', mercs: [] }, camps)
    expect(busyReason('idle', ejectStops(lists))).toBe(why)
    // The card still counts it.
    expect(mercWork(lists).out).toBe(by === 'agent' ? 2 : 1)
  })
})

/** REVIEW: Codex jobs end to end (startHired on real files), placed by the one rule. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Board, aborted, asked, bash, bashResult, complete, meta, started, L } from './harness'
import { asMerc, clearableJob, type HiredJob } from '../core'
import { questStanding } from '@core/questView'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN } from '@core/quests'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const ID = '019f0000-0000-7000-8000-00000000aa01'
const iso = (t: number) => new Date(t).toISOString()
let b: Board
afterEach(() => b.dispose())
const stand = (j: HiredJob, now: number) => questStanding(asMerc(j), now, !clearableJob(j) && j.state !== 'working')
const where = () => Object.entries(b.view()).flatMap(([p, l]) => l.map((j) => ({ pane: p === ORPHAN_DETACHED ? 'DETACHED' : p === ORPHAN_UNKNOWN ? 'UNKNOWN' : p, state: j.state, receipt: j.receipt?.state, stand: stand(j, b.now) })))
const note = (task: string, status: string, at: number) => L({ type: 'user', timestamp: iso(at), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<status>${status}</status>\n<summary>Background command "codex exec" ${status}</summary>\n</task-notification>` } })

/** A background Codex job that finished three hours ago and whose result was delivered then. */
function deliveredJob(): Board {
  const board = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1' }])
  const at = board.now - 3 * 3_600_000
  board.say('p1', [bash('t1', at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at - 500, { task: 'bjob00001' })])
  const f = board.rollout(ID, at, [meta(ID, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), complete('turn-1', at + 9_000, 'Nine ferns.')])
  board.age(f, 3 * 3_600_000 - 9_000)
  board.say('p1', [note('bjob00001', 'completed', at + 10_000)])
  return board
}

describe('a job whose result its agent already has', () => {
  it('stays filed when its pane is closed', async () => {
    b = deliveredJob()
    await b.scan(3)
    expect(where()).toEqual([{ pane: 'p1', state: 'done', receipt: 'delivered', stand: 'filed' }])
    b.eject('p1', 'P1 SITE')
    await b.scan(2)
    expect(where().filter((x) => x.stand === 'needs-you')).toEqual([])
  })
  it('stays filed after /clear, harNES still running', async () => {
    b = deliveredJob()
    await b.scan(3)
    expect(where()[0]!.stand).toBe('filed')
    // /clear: the pane's session is a new one; the old one has nothing at work, so its watcher is let go (reading.ts olderRows).
    b.addPane({ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's2', generation: 1 })
    await b.scan(2)
    expect(where().filter((x) => x.stand === 'needs-you')).toEqual([])
  })
  it('stays filed after /clear and a restart', async () => {
    b = deliveredJob()
    await b.scan(3)
    expect(where()[0]!.stand).toBe('filed')
    // /clear: a new session; harNES restarts and follows only that one.
    b.addPane({ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's2', generation: 1 })
    b.restart()
    await b.scan(3)
    expect(where().filter((x) => x.stand === 'needs-you')).toEqual([])
  })
  it('is not raised while the restored board is still being read', async () => {
    b = deliveredJob()
    await b.scan(3)
    b.restart()
    // The first thing the window draws after a launch.
    expect(where().filter((x) => x.stand === 'needs-you')).toEqual([])
  })
})

describe('the wrapper ended, the job did not', () => {
  it('a job that failed half an hour after its shell was reported done needs you', async () => {
    b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1' }])
    const at = b.now - 40 * 60_000
    b.say('p1', [bash('t1', at - 1_000, 'nohup codex exec "Title: Count the ferns" < /dev/null > out.log 2>&1 &'), bashResult('t1', at - 500, { task: 'bjob00001' }), note('bjob00001', 'completed', at + 1_000)])
    const end = b.now - 60_000
    const f = b.rollout(ID, at, [meta(ID, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), aborted('turn-1', end)])
    b.age(f, 60_000)
    await b.scan(3)
    expect(where()).toEqual([{ pane: 'p1', state: 'stopped', receipt: 'unconfirmed', stand: 'needs-you' }])
  })
})

describe('a job continued in the foreground', () => {
  it('its answer came back in the call: delivered', async () => {
    b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1' }])
    const at = b.now - 40 * 60_000
    const two = b.now - 5 * 60_000
    b.say('p1', [bash('t1', at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null', false), bashResult('t1', at + 9_500, { printed: `session id: ${ID}\nNine ferns.` })])
    b.say('p1', [bash('t2', two - 1_000, `codex exec resume ${ID} "And the mosses?" < /dev/null`, false), bashResult('t2', two + 9_500, { printed: `session id: ${ID}\nTwo mosses.` })])
    const f = b.rollout(ID, at, [meta(ID, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), complete('turn-1', at + 9_000, 'Nine ferns.'),
      started('turn-2', two + 100), asked('And the mosses?', 'turn-2', two + 200), complete('turn-2', two + 9_000, 'Two mosses.')])
    b.age(f, 5 * 60_000 - 9_000)
    await b.scan(3)
    expect(where()).toEqual([{ pane: 'p1', state: 'done', receipt: 'delivered', stand: 'filed' }])
  })
})

describe('at work with no proved owner', () => {
  it('a running job two panes could have started is drawn under OWNER UNKNOWN', async () => {
    b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1' }, { id: 'p2', slot: 2, cwd: '/w/site', sessionId: 's2' }])
    const at = b.now - 60_000
    for (const p of ['p1', 'p2']) b.say(p, [bash(`t-${p}`, at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult(`t-${p}`, at - 500, { task: `bjob0000${p}` })])
    const f = b.rollout(ID, at, [meta(ID, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200)])
    b.procs = [{ pid: 900, ppid: 1, command: 'codex exec Title: Count the ferns', birth: at, holds: [f] }]
    await b.scan(3)
    expect(where()).toEqual([{ pane: 'UNKNOWN', state: 'working', receipt: undefined, stand: 'at-work' }])
  })
})

describe('a project opened through a symlink (what launch-fixes resolved for transcripts)', () => {
  it('its Codex job is still its pane\'s', async () => {
    const make = (cwd: (root: string) => string) => {
      const board = new Board([])
      const real = path.join(fs.realpathSync(board.root), 'real-site')
      fs.mkdirSync(real)
      fs.symlinkSync(real, path.join(board.root, 'link-site'))
      board.addPane({ id: 'p1', slot: 1, cwd: cwd(board.root), sessionId: 's1' })
      const at = board.now - 60_000
      board.say('p1', [bash('t1', at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at - 500, { task: 'bjob00001' })])
      // Claude Code and Codex both run in the resolved folder.
      board.rollout(ID, at, [meta(ID, real, at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), complete('turn-1', at + 9_000, 'Nine ferns.')])
      return board
    }
    b = make((r) => path.join(fs.realpathSync(r), 'real-site'))
    await b.scan(3)
    expect(where().map((x) => x.pane)).toEqual(['p1'])
    b.dispose()
    b = make((r) => path.join(r, 'link-site'))
    await b.scan(3)
    expect(where().map((x) => x.pane)).toEqual(['p1'])
  })
})

describe('rows as they are built, placed by the one rule', () => {
  const T0 = Date.parse('2026-12-21T10:00:00Z')
  const MIN = 60_000
  it('an ephemeral Codex run that went while harNES was closed says so', () => {
    const now = T0 + 20 * MIN
    // rowOf (hired/main): finishedAt is r.endedAt, null when no look saw it go.
    const j = { id: 'codex-ephemeral:1:2', paneId: 'p1', task: 'Codex job', state: 'outcome-unknown', startedAt: T0, finishedAt: null, since: null, receipt: { state: 'unconfirmed', at: null }, owner: null } as unknown as HiredJob
    expect(questStanding(asMerc(j), now)).toBe('needs-you')
  })
  it('a running Codex job, DETACHED or OWNER UNKNOWN', () => {
    const now = T0 + MIN
    const j = { id: 'j1', paneId: 'x', task: 'Count ferns', state: 'working', startedAt: T0, finishedAt: null, since: null } as unknown as HiredJob
    expect(questStanding(asMerc(j), now)).toBe('at-work')
    for (const state of ['detached', 'unknown'] as const) expect(questStanding(asMerc({ ...j, owner: { state, label: 'P1 W' } }), now), state).not.toBe('filed')
  })
})

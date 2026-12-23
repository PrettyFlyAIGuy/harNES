/**
 * The quest liveness check, for hired work (core/liveness): an ephemeral
 * Codex run is followed by pid AND birth wherever its process now lives (a
 * re-parent or a restart of harNES does not end it; a reused pid is not it),
 * a Claude job is rejoined by its job id on every look (a resume under a new
 * pid does not end it), a birth that cannot be read is uncertainty, not an
 * end, and every correction is one log line with no private field.
 *
 * Fixtures are synthetic, in the shapes Codex and Claude Code write.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { QUEST_LIVENESS_EVENT } from '@core/liveness'
import { log } from '../../../main/log'
import { createProcSnapshots } from '../../../main/liveness'
import { realDeps } from '../main'
import { Board, L, asked, bash, bashResult, meta, started } from './harness'

const boards: Board[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
  vi.restoreAllMocks()
})

const MIN = 60_000
const HOUR = 60 * MIN
const SITE = '/Users/me/projects/secret-site'
const S1 = '11111111-1111-4111-8111-111111111111'
const corrections = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => c[0] === QUEST_LIVENESS_EVENT).map((c) => c[1] as Record<string, unknown>)

describe('an ephemeral codex exec, followed by pid and birth', () => {
  const OUT = '/Users/me/secret/answer.md'
  const eph = (pid: number, ppid: number, birth: number) => ({
    pid, ppid, birth, command: `node /opt/homebrew/bin/codex exec --ephemeral -s read-only -o ${OUT} "Title: secret prompt"`,
  })

  it('survives being re-parented to launchd: still at work, still its pane’s', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    // Its shell went away; launchd took it in.
    b.procs = [eph(500, 1, birth)]
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[`codex-ephemeral:500:${birth}`, 'working']])
  })

  it('survives a restart of harNES while it runs, and ends (never DONE) once its process is gone, logged as pid-gone', async () => {
    const spy = vi.spyOn(log, 'info')
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    // harNES restarts; the pane's process is new, the run lives on under launchd.
    b.restart()
    ;(b.panes.get('p1') as { pid: number }).pid = 200
    b.procs = [eph(500, 1, birth)]
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    expect(corrections(spy)).toEqual([])
    b.procs = []
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
    const got = corrections(spy)
    expect(got).toEqual([{
      time: expect.any(String), pane: 'p1', quest: `codex-ephemeral:500:${birth}`, attempt: 'run', kind: 'codex',
      from: 'working', evidence: 'pid-gone', samples: 1, to: 'outcome-unknown',
    }])
    for (const secret of ['secret', 'answer.md', '/Users/me', 'Title']) expect(JSON.stringify(got)).not.toContain(secret)
  })

  it('a reused pid is not the run: another birth ends it (birth-mismatch), and never keeps it alive', async () => {
    const spy = vi.spyOn(log, 'info')
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    b.procs = [{ pid: 500, ppid: 1, birth: b.now, command: '/usr/bin/some-other-thing' }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
    expect(corrections(spy).map((c) => c['evidence'])).toEqual(['birth-mismatch'])
  })

  it('a reused pid after a restart does not bring a saved run back to life', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    b.restart()
    b.procs = [{ pid: 500, ppid: 1, birth: b.now, command: '/usr/bin/some-other-thing' }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
  })
})

describe('a Claude background job, rejoined by job id on every look', () => {
  const P = 'c11d2c18-a845-4adb-b642-30b78c9c0794'
  const CWD = '/Users/me/projects-fern/secret-birdhouse'
  const START_A = 'Fri Dec 11 16:14:38 2026'
  const START_B = 'Fri Dec 11 17:20:01 2026'
  const setup = () => {
    const b = board([{ id: P, slot: 23, cwd: CWD, sessionId: S1, pid: 100 }])
    const dir = path.join(b.claude, 'jobs', '7178d1da')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({
      state: 'working', detail: 'secret detail', intent: 'secret intent', name: 'Secret job',
      respawnFlags: ['--plugin-dir', `/Users/me/.harnes/summon-link/${P}`, '--model', 'opus'],
      sessionId: '7178d1da-2fde-43d9-8bfa-e8c351840c7f', cwd: CWD, createdAt: new Date(b.now - 3 * HOUR).toISOString(), updatedAt: new Date(b.now - 2 * HOUR).toISOString(),
    }))
    fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
    const session = (pid: number, procStart: string | null) =>
      fs.writeFileSync(path.join(b.claude, 'sessions', `${pid}.json`), L({ pid, kind: 'bg', jobId: '7178d1da', status: 'busy', ...(procStart ? { procStart } : {}) }))
    return { b, session }
  }

  it('resumed under a new pid, it stays at work; its old pid, now someone else’s, proves nothing', async () => {
    const spy = vi.spyOn(log, 'info')
    const { b, session } = setup()
    session(777, START_A)
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth: Date.parse(START_A) }]
    await b.scan()
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
    // Resumed: a new process and session file; the old pid reused by something else, its stale file left behind.
    session(888, START_B)
    b.procs = [
      { pid: 777, ppid: 1, command: '/usr/bin/other', birth: Date.parse(START_B) + 5_000 },
      { pid: 888, ppid: 1, command: 'claude --bg', birth: Date.parse(START_B) },
    ]
    await b.scan(3)
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
    expect(corrections(spy)).toEqual([])
  })

  it('a session that states no birth is uncertainty, never an end', async () => {
    const { b, session } = setup()
    session(777, START_A)
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth: Date.parse(START_A) }]
    await b.scan()
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
    session(777, null)
    await b.scan(3)
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
  })

  it('its process gone: LOST CONTACT only after two looks, logged once as no-live-process', async () => {
    const spy = vi.spyOn(log, 'info')
    const { b, session } = setup()
    session(777, START_A)
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth: Date.parse(START_A) }]
    await b.scan()
    b.procs = []
    await b.scan()
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
    // A failed look in between counts for nothing.
    b.procs = null
    await b.scan()
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
    b.procs = []
    await b.scan()
    expect(b.view()[P]![0]).toMatchObject({ state: 'lost-contact' })
    await b.scan()
    const got = corrections(spy)
    expect(got).toEqual([{
      time: expect.any(String), pane: P, quest: 'claude-job:7178d1da', attempt: expect.any(String), kind: 'claude-job',
      from: 'working', evidence: 'no-live-process', samples: 2, to: 'lost-contact',
    }])
    for (const secret of ['secret', 'Secret', '/Users/me', 'opus']) expect(JSON.stringify(got)).not.toContain(secret)
  })
})

describe('a Codex job’s writer, two looks since it grew', () => {
  const ID = '01a26000-0000-7000-8000-0000000000aa'
  it('LOST CONTACT once two looks find no writer, logged once as no-writer with the samples behind it', async () => {
    const spy = vi.spyOn(log, 'info')
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 5 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('turn-1', t + 1), asked('Title: Secret writer check', 'turn-1', t + 2)])
    b.say('p1', [bash('toolu_w', t - 1000, 'codex exec "Title: Secret writer check"'), bashResult('toolu_w', t - 500, { task: 'b0000w0ww' })])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec "Title: Secret writer check"', birth: b.now, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('working')
    b.procs = []
    await b.scan(2)
    expect(b.view()['p1']![0]!.state).toBe('lost-contact')
    await b.scan()
    const got = corrections(spy)
    expect(got).toEqual([{
      time: expect.any(String), pane: 'p1', quest: ID, attempt: expect.any(String), kind: 'codex',
      from: 'working', evidence: 'no-writer', samples: 2, to: 'lost-contact',
    }])
    for (const secret of ['Secret', 'secret-site', 'rollout-', '.jsonl']) expect(JSON.stringify(got)).not.toContain(secret)
  })
})

describe('the hired feature reads the host\'s shared process snapshot', () => {
  it('its look and another feature\'s in the same tick are one `ps`, births included', async () => {
    const run = vi.fn(async (): Promise<string[] | null> => ['  999     1 Fri Dec 11 09:00:00 2026 harNES', '  500   999 Fri Dec 11 10:52:06 2026 node codex exec --ephemeral -'])
    let mono = 0
    const snaps = createProcSnapshots({ run, wall: () => 1_000_000 + mono, mono: () => mono, selfPid: 999 })
    const deps = realDeps(() => {}, { codexRoot: '/nonexistent/codex', claudeHome: '/nonexistent/claude', cacheDir: null, home: '/nonexistent', snapshots: snaps })
    const [mine, other] = await Promise.all([deps.procs!(), snaps.take(10_000)])
    expect(run).toHaveBeenCalledTimes(1)
    expect(mine!.get(500)).toEqual({ ppid: 999, command: 'node codex exec --ephemeral -', birth: other!.rows.get(500)!.birth })
    expect({ epoch: mine!.epoch, seq: mine!.seq }).toEqual({ epoch: other!.epoch, seq: other!.seq })
    // A failed read is no table at all: no miss is counted on it.
    run.mockResolvedValueOnce(null)
    mono += 10_000
    expect(await deps.procs!()).toBeNull()
  })
})

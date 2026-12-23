/**
 * Round 4 of the quest accuracy work, for hired jobs: a pid left out of a
 * partial table is looked at directly before a run is ended; an end nobody
 * saw has no time; misses are spaced on the liveness clock; a reused pid is
 * asked again; a turn with no proof of its own is OWNER UNKNOWN; a launch
 * that fits more jobs than it can have started proves none; saved rows are
 * shown while held; a Claude job whose process cannot be checked is still
 * listed; headers are kept by file version; records are read in pages; the
 * quit is a cause only for the exact turn; and a first launch from the old
 * saved shapes loses nothing.
 *
 * Fixtures are synthetic, in the shapes Codex and Claude Code write. The
 * legacy map's shape (11 `{id: size}` tombstones) is the real saved one with
 * every id replaced by a placeholder.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { ORPHAN_UNKNOWN, type QuestRecord } from '@core/quests'
import { QUEST_LIVENESS_EVENT } from '@core/liveness'
import { log } from '../../../main/log'
import { hiredRenderer } from '../renderer'
import { cleanHeadCache } from '../files'
import type { ProcTable } from '../main'
import { Board, L, asked, bash, complete, meta, started, traffic } from './harness'

const boards: Board[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const MIN = 60_000
const HOUR = 60 * MIN
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
const ID = '01a26900-0000-7000-8000-000000000001'
const ID2 = '01a26900-0000-7000-8000-000000000002'
const corrections = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => c[0] === QUEST_LIVENESS_EVENT).map((c) => c[1] as Record<string, unknown>)
const records = (b: Board) => (b.f.persist!() as { records: QuestRecord[] }).records
const eph = (pid: number, ppid: number, birth: number) => ({
  pid, ppid, birth, command: 'node /opt/homebrew/bin/codex exec --ephemeral -s read-only -o /Users/me/secret/answer.md "Title: placeholder"',
})

/** A pane that launched a job now at work, its writer holding the record. */
function atWork(b: Board, opts: { turn?: string | null } = {}) {
  const t = b.now - 2 * MIN
  const turn = opts.turn === undefined ? 't1' : opts.turn
  const file = b.rollout(ID, t, [meta(ID, SITE, t), ...(turn ? [started(turn, t + 1), asked('Title: Placeholder job', turn, t + 2)] : [])])
  b.say('p1', [bash('toolu_w', t - 1000, `cd ${SITE} && codex exec "Title: Placeholder job"`)])
  b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
  return { file, t }
}

describe('finding 8: a pid missing from the table is looked at directly', () => {
  it('found by the direct look, with its birth: still at work; a look that cannot tell ends nothing; gone only when the look says so', async () => {
    const spy = vi.spyOn(log, 'info')
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    // A partial table leaves it out; looked at directly, it is there, born when it was.
    b.procs = []
    b.looks.set(500, { present: true, birth })
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    // The direct look fails: unknown, not an end.
    b.looks.set(500, null)
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    expect(corrections(spy)).toEqual([])
    // Gone by the direct look too: ended, by this look.
    b.looks.delete(500)
    const at = b.now
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.state, j.finishedAt])).toEqual([['outcome-unknown', at]])
    expect(corrections(spy).map((c) => c['evidence'])).toEqual(['pid-gone'])
  })

  it('a changed birth in the table is the tracked pid seen: one look ends it', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    b.procs = [{ pid: 500, ppid: 1, birth: birth + 60_000, command: '/usr/bin/other' }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
  })

  it('gone while harNES was not running: ended with no end time, never its last sighting', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.procs = [eph(500, 100, b.now - 30_000)]
    const seen = b.now
    await b.scan()
    b.restart()
    b.procs = []
    await b.scan()
    const [j] = b.view()['p1']!
    expect(j).toMatchObject({ state: 'outcome-unknown', finishedAt: null })
    const r = records(b).find((x) => x.nativeId.startsWith('codex-ephemeral:'))!
    expect([r.endedAt, r.lastObservedAt]).toEqual([null, seen])
  })

  it('a restored run the table leaves out but the direct look finds is not ended', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [eph(500, 100, birth)]
    await b.scan()
    b.restart()
    b.procs = []
    b.looks.set(500, { present: true, birth })
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
  })
})

describe('liveness clocks', () => {
  /** The table stamped on a liveness clock the test moves by hand, and the host's clock read from it. */
  const stamped = (b: Board, clock: { mono: number; epoch: number }) => {
    b.deps.clock = () => ({ wall: clock.mono, mono: clock.mono, epoch: clock.epoch })
    const real = b.deps.procs!
    b.deps.procs = async () => {
      const t = (await real()) as ProcTable | null
      if (t) Object.assign(t, { mono: clock.mono, wall: clock.mono, epoch: clock.epoch })
      return t
    }
  }

  it('two looks for a writer count only a scan apart on the liveness clock, however far the feature clock moved', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const clock = { mono: 1_000_000, epoch: 0 }
    stamped(b, clock)
    atWork(b)
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    b.procs = []
    // The feature clock moves 10 s a scan; the liveness clock 2 s (a small jump the epoch does not catch).
    for (let i = 0; i < 3; i++) {
      clock.mono += 2_000
      await b.scan()
    }
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    clock.mono += 10_000
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['lost-contact'])
  })

  it('an open-file listing that spans a clock break is no look: no miss counted on it', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const clock = { mono: 1_000_000, epoch: 0 }
    stamped(b, clock)
    // The host's clock, read after the listing: the Mac slept meanwhile.
    b.deps.clock = () => ({ wall: clock.mono, mono: clock.mono, epoch: clock.epoch + 1 })
    atWork(b)
    await b.scan()
    b.procs = []
    for (let i = 0; i < 3; i++) {
      clock.mono += 20_000
      await b.scan()
    }
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    // Once a listing holds, the run of misses counts from there.
    b.deps.clock = () => ({ wall: clock.mono, mono: clock.mono, epoch: clock.epoch })
    clock.mono += 20_000
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    clock.mono += 20_000
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['lost-contact'])
  })

  it('a pid whose birth changed is another process: the shell above a writer is asked again', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const real = b.deps.procs!
    b.deps.procs = async () => {
      const t = await real()
      if (t) for (const p of b.procs ?? []) t.set(p.pid, { ...t.get(p.pid)!, birth: p.birth })
      return t
    }
    const asked: number[][] = []
    const stdout = b.deps.stdoutOf!
    b.deps.stdoutOf = async (pids) => {
      asked.push([...pids])
      return stdout(pids)
    }
    const { file, t } = atWork(b)
    b.procs = [
      { pid: 250, ppid: 100, command: '/bin/zsh -c codex exec x', birth: t - 500, stdout: '/private/tmp/claude-501/-p/s1/tasks/baaaa0001.output' },
      { pid: 300, ppid: 250, command: 'codex exec x', birth: t, holds: [file] },
    ]
    await b.scan(2)
    expect(asked.filter((a) => a.includes(250)).length).toBe(1)
    // The pid comes back as another process, born later.
    b.procs[0] = { ...b.procs[0]!, birth: t + 5_000, stdout: '/private/tmp/claude-501/-p/s1/tasks/bbbbb0002.output' }
    await b.scan()
    expect(asked.filter((a) => a.includes(250)).length).toBe(2)
  })
})

describe('finding 4: a turn with no proof of its own is OWNER UNKNOWN', () => {
  it('a resumed turn nothing ties to a pane is nobody’s, naming the pane that started the session; that pane still counts it', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 30 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), asked('Title: Placeholder job', 't1', t + 2), complete('t1', t + 60_000, 'First answer.')])
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: Placeholder job"`)])
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.route])).toEqual([[ID, 'launch']])
    // Resumed later, by nothing harNES can see: no writer under a pane, no `resume <id>` call.
    b.append(file, [started('t2', b.now - 1000), complete('t2', b.now - 500, 'Second answer.')])
    await b.scan()
    expect(b.view()['p1'] ?? []).toEqual([])
    expect(b.view()[ORPHAN_UNKNOWN]!.map((j) => [j.id, j.owner])).toEqual([[ID, { state: 'unknown', label: 'P1 SITE' }]])
    expect(b.snap().totals['p1']).toMatchObject({ count: 1 })
  })

  it('evidence as strong as the kept proof naming another pane unsettles it: OWNER UNKNOWN, out of the first pane’s count', async () => {
    const b = board([
      { id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 },
      { id: 'p2', slot: 2, cwd: '/Users/me/projects/other', sessionId: S2, pid: 200 },
    ])
    const t = b.now - 10 * MIN
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'Done.')])
    b.say('p1', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: one"`)])
    await b.scan()
    expect(b.snap().totals['p1']).toMatchObject({ count: 1 })
    // p2's transcript, read further back, holds a launch in the same folder as near.
    b.say('p2', [bash('toolu_b', t - 1500, `cd ${SITE} && codex exec "Title: one"`)])
    await b.scan()
    expect(b.view()[ORPHAN_UNKNOWN]!.map((j) => j.id)).toEqual([ID])
    expect(b.snap().totals['p1']?.count ?? 0).toBe(0)
  })

  it('a launch that fits more jobs than it can have started proves none of them; one launch each proves both', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'One.')])
    // Another job in the same folder 3 s later, started outside the board.
    b.rollout(ID2, t + 3_000, [meta(ID2, SITE, t + 3_000), started('t1', t + 3_001), complete('t1', t + 6_000, 'Two.')])
    await b.scan(2)
    expect((b.view()[ORPHAN_UNKNOWN] ?? []).map((j) => j.id).sort()).toEqual([ID, ID2])
    expect(b.view()['p1'] ?? []).toEqual([])
    expect(b.snap().totals['p1']?.count ?? 0).toBe(0)

    const c = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const u = c.now - 10 * MIN
    c.say('p1', [bash('toolu_a', u - 1000, `cd ${SITE} && codex exec "Title: one"`), bash('toolu_b', u + 2_500, `cd ${SITE} && codex exec "Title: two"`)])
    c.rollout(ID, u, [meta(ID, SITE, u), started('t1', u + 1), complete('t1', u + 5_000, 'One.')])
    c.rollout(ID2, u + 3_000, [meta(ID2, SITE, u + 3_000), started('t1', u + 3_001), complete('t1', u + 6_000, 'Two.')])
    await c.scan(3)
    expect(c.view()['p1']!.map((j) => j.id).sort()).toEqual([ID, ID2])
    expect(c.view()[ORPHAN_UNKNOWN] ?? []).toEqual([])
    expect(c.snap().totals['p1']).toMatchObject({ count: 2 })
  })
})

describe('finding 6: rows harNES knows of are shown', () => {
  it('a new Claude job whose process cannot be checked, its state naming a board pane, is listed at its word, marked unverified', async () => {
    const P = 'c11d2c18-a845-4adb-b642-30b78c9c0794'
    const b = board([{ id: P, slot: 23, cwd: SITE, sessionId: S1, pid: 100 }])
    const dir = path.join(b.claude, 'jobs', '7178d1da')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'state.json'), L({
      state: 'working', name: 'Placeholder job', respawnFlags: ['--plugin-dir', `/Users/me/.harnes/summon-link/${P}`],
      createdAt: new Date(b.now - HOUR).toISOString(), updatedAt: new Date(b.now - 2 * MIN).toISOString(),
    }))
    fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
    // Its session file states no birth: whether its process lives cannot be told.
    fs.writeFileSync(path.join(b.claude, 'sessions', '777.json'), L({ pid: 777, kind: 'bg', jobId: '7178d1da', status: 'busy' }))
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth: b.now - HOUR }]
    await b.scan()
    const [j] = b.view()[P]!
    expect(j).toMatchObject({ id: 'claude-job:7178d1da', state: 'working', unverified: true })
    vi.stubGlobal('window', { harnes: { hiredSeen: vi.fn(async () => {}) } })
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const [camp] = ui.questCamps!(P)
    expect(camp!.peek!(camp!.mercs[0]!)).toBe('its process could not be checked')
    expect(b.f.processEvidence().map((e) => [e.key, e.tie, e.unverified])).toEqual([['hired||claude-job:7178d1da', 'link', true]])
  })

  it('a header still being written ten minutes on is "not a record" for that version only: written since, it is read', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 20 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    const whole = [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'Answer.')]
    const file = b.rollout(ID, t, [])
    fs.writeFileSync(file, whole[0]!.slice(0, 500))
    b.age(file, 15 * MIN)
    await b.scan()
    expect(b.view()['p1'] ?? []).toEqual([])
    fs.writeFileSync(file, whole.map((l) => `${l}\n`).join(''))
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'done']])
  })
})

describe('finding 10: headers are kept by file version, not by path', () => {
  it('an older build’s cached "not a record" is read again; a header kept for another file at the path is read again', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'Answer.')])
    fs.mkdirSync(b.cache, { recursive: true })
    fs.writeFileSync(path.join(b.cache, 'heads.json'), L({ v: 1, heads: { [file]: null } }))
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.id)).toEqual([ID])

    const c = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    c.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    const f2 = c.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'Answer.')])
    const st = fs.statSync(f2)
    fs.mkdirSync(c.cache, { recursive: true })
    // Kept for the file that stood at this path before (another inode): says it is not a Codex exec job.
    fs.writeFileSync(path.join(c.cache, 'heads.json'), L({ v: 2, heads: { [f2]: { head: { id: ID, cwd: SITE, startedAt: t, originator: 'codex_cli' }, ver: { size: 10, mtimeMs: 1, id: `${st.dev}:${st.ino + 1}` } } } }))
    await c.scan()
    expect(c.view()['p1']!.map((j) => j.id)).toEqual([ID])
    // The cache is written back with versions.
    const saved = cleanHeadCache(JSON.parse(fs.readFileSync(path.join(c.cache, 'heads.json'), 'utf8')))
    expect(saved[f2]).toMatchObject({ head: { id: ID, originator: 'codex_exec' }, ver: { size: st.size, id: `${st.dev}:${st.ino}` } })
  })
})

describe('finding 9: records are read in pages', () => {
  it('a record larger than the page is not published until read to its end, and the pane’s count says RECORDED meanwhile', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.deps.limits = { rollout: 4096 }
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), ...Array.from({ length: 6 }, (_, i) => traffic(3000, t + 10 + i)), complete('t1', t + 5_000, 'Answer.')])
    await b.scan()
    expect(b.view()['p1'] ?? []).toEqual([])
    expect(b.f.reading!('p1')).toBe(true)
    await b.scan(12)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'done']])
    expect(b.f.reading!('p1')).toBe(false)
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: true })
  })
})

describe('finding 3: the quit is a cause only for the exact turn', () => {
  it('a job whose turn is known only by its count is never named at teardown, so it can only read LOST CONTACT', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const { t } = atWork(b, { turn: null })
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    expect(b.f.atTeardown!()).toEqual([])
    // A teardown that lists its count-only attempt and signalled its writer.
    const key = `hired||${ID}`
    const attempt = records(b).find((r) => r.nativeId === ID)!.attemptId
    b.teardowns = [{ at: b.now, appStartedAt: b.now - HOUR, covered: [{ key, attempt }], processes: [{ pid: 300, birth: t }] } as never]
    b.restart()
    b.procs = []
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['lost-contact'])
  })

  it('a job at work on a named turn is listed at teardown by that turn', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    atWork(b)
    await b.scan()
    expect(b.f.atTeardown!()).toEqual([{ key: `hired||${ID}`, attempt: 'turn:t1' }])
  })
})

describe('the evidence behind process-only rows', () => {
  it('an ephemeral run: its pid, birth, and every pid walked up to its pane’s process', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const birth = b.now - 30_000
    b.procs = [{ pid: 400, ppid: 100, birth: birth - 1000, command: '/bin/zsh -c codex' }, eph(500, 400, birth)]
    await b.scan()
    expect(b.f.processEvidence()).toEqual([{
      key: `hired||codex-ephemeral:500:${birth}`, paneId: 'p1', pid: 500, birth, tie: 'ancestry', chain: [500, 400], panePid: 100, unverified: false,
    }])
  })
})

describe('first launch: the old saved shape, read cold and interrupted', () => {
  /** The real saved hired map's shape (11 tombstones, their sizes), every id a placeholder. */
  const LEGACY_SIZES = [189470, 265181, 382495, 461512, 718621, 802233, 913004, 1024117, 1288530, 1502886, 2210345]
  const legacyId = (i: number) => `00000000-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`

  it('keeps every CLEAR and every unresolved job, and says RECORDED until the history is read in full', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 3 * HOUR
    // The pane's transcript: long, so its first read takes several scans.
    b.say('p1', Array.from({ length: 40 }, (_, i) => L({ type: 'user', timestamp: new Date(t - HOUR + i).toISOString(), message: { role: 'user', content: 'x'.repeat(200) } })))
    b.say('p1', [
      bash('toolu_1', t - 1000, `cd ${SITE} && codex exec "Title: cleared"`),
      bash('toolu_2', t + 20 * MIN - 1000, `cd ${SITE} && codex exec "Title: grown"`),
      bash('toolu_3', b.now - 5 * MIN - 1000, `cd ${SITE} && codex exec "Title: at work"`),
    ])
    const big = (n: number, at: number) => Array.from({ length: n }, (_, i) => traffic(1500, at + 10 + i))
    // Swept by an older build at its current size: stays swept.
    const cleared = b.rollout(legacyId(1), t, [meta(legacyId(1), SITE, t), started('t1', t + 1), ...big(4, t), complete('t1', t + 60_000, 'One.')])
    // Swept at a smaller size, written since: a new turn, shown again.
    const grownAt = t + 20 * MIN
    const grown = b.rollout(legacyId(2), grownAt, [meta(legacyId(2), SITE, grownAt), started('t1', grownAt + 1), complete('t1', grownAt + 60_000, 'Two.')])
    const sweptGrown = fs.statSync(grown).size
    b.append(grown, [started('t2', grownAt + 2 * MIN), ...big(3, grownAt + 2 * MIN), complete('t2', grownAt + 3 * MIN, 'Two again.')])
    // Not in the map, at work now.
    const workAt = b.now - 5 * MIN
    const work = b.rollout(ID, workAt, [meta(ID, SITE, workAt), started('t1', workAt + 1), asked('Title: at work', 't1', workAt + 2)])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: workAt, holds: [work] }]
    const legacy: Record<string, number> = {}
    LEGACY_SIZES.forEach((size, i) => {
      legacy[legacyId(i + 1)] = size
    })
    legacy[legacyId(1)] = fs.statSync(cleared).size
    legacy[legacyId(2)] = sweptGrown
    b.saved = legacy
    const limits = { rollout: 4096, tailFirst: 2048, backfill: 2048 }
    b.start()
    b.deps.limits = limits

    const keptMap = (saved: Record<string, unknown>) => Object.fromEntries(Object.entries(saved).filter(([k]) => k !== 'records' && k !== 'tally'))
    await b.scan()
    // Interrupted: harNES quits during its first read, and starts again.
    expect(b.f.reading!('p1')).toBe(true)
    const mid = JSON.parse(JSON.stringify(b.f.persist!())) as Record<string, unknown>
    for (const [id, size] of Object.entries(legacy)) expect(keptMap(mid)[id]).toBe(size)
    b.restart()
    b.deps.limits = limits
    let whole = false
    for (let i = 0; i < 40 && !whole; i++) {
      await b.scan()
      const total = b.snap().totals['p1']
      if (b.f.reading!('p1')) expect(total?.complete ?? false).toBe(false)
      whole = !b.f.reading!('p1')
    }
    expect(whole).toBe(true)
    const rows = b.view()['p1']!.map((j) => [j.id, j.state])
    expect(rows).toContainEqual([ID, 'working'])
    // Its new turn, resumed by nothing harNES can see, is shown (not swept), under OWNER UNKNOWN naming P1.
    expect(b.view()[ORPHAN_UNKNOWN]!.map((j) => [j.id, j.state, j.owner?.label])).toEqual([[legacyId(2), 'done', 'P1 SITE']])
    expect(rows.map((r) => r[0])).not.toContain(legacyId(1))
    // Every tombstone an older build reads is still written: the cleared one at its size, the rest as they were.
    const end = b.f.persist!() as Record<string, unknown>
    for (const [id, size] of Object.entries(legacy)) if (id !== legacyId(2)) expect(keptMap(end)[id]).toBe(size)
    expect(b.snap().totals['p1']).toEqual({ count: 3, complete: true })
  })
})

describe('real case: two launches 2 s apart, two jobs 2 s apart, in the pane’s folder', () => {
  it('both are the pane’s: the launches can have started both, so neither is contested', async () => {
    const CWD = '/Users/me/projects-a/site'
    const b = board([{ id: 'p21', slot: 21, cwd: CWD, sessionId: S1, pid: 100 }])
    const t = b.now - 10 * MIN
    const S = '/private/tmp/claude-501/s/821034801039/scratchpad'
    b.say('p21', [
      bash('toolu_1', t - 241, `S=${S} && codex exec -s workspace-write --output-last-message $S/a-result.md "$(cat $S/a.txt)"`),
      bash('toolu_2', t + 1_704, `S=${S} && codex exec -s workspace-write --output-last-message $S/b-result.md "$(cat $S/b.txt)"`),
    ])
    b.rollout(ID, t, [meta(ID, CWD, t), started('t1', t + 1), complete('t1', t + 60_000, 'A.')])
    b.rollout(ID2, t + 1_906, [meta(ID2, CWD, t + 1_906), started('t1', t + 1_907), complete('t1', t + 60_000, 'B.')])
    await b.scan(4)
    expect(b.view()['p21']!.map((j) => j.id).sort()).toEqual([ID, ID2])
    expect(b.snap().totals['p21']).toMatchObject({ count: 2 })
  })
})

describe('real case: a resume whose id is in a variable', () => {
  it('a `codex exec resume "$SID"` in the job’s folder just before the turn ties the turn to that pane', async () => {
    const b = board([
      { id: 'p8', slot: 8, cwd: '/Users/me/projects-a/moonstone', sessionId: S1, pid: 100 },
      { id: 'p9', slot: 9, cwd: '/Users/me/projects-a/other', sessionId: S2, pid: 200 },
    ])
    const HQ = '/Users/me/projects-a/otter/den'
    const t = b.now - 30 * MIN
    const file = b.rollout(ID, t, [meta(ID, HQ, t), started('t1', t + 1), complete('t1', t + 3 * MIN, 'First.')])
    b.say('p8', [bash('toolu_a', t - 1000, `cd ~/projects-a/otter/den && codex exec -o .codex-jobs/r.md "Title: review"`)])
    await b.scan()
    const t2 = b.now - 2 * MIN
    b.say('p8', [bash('toolu_r', t2 - 10_508, `cd ~/projects-a/otter/den && SID=$(grep -m1 -o -E "session id: [0-9a-f-]+" .codex-jobs/r.log | awk '{print $3}'); [ -n "$SID" ] && codex exec resume "$SID" "Title: follow up"`)])
    b.append(file, [started('t2', t2), complete('t2', t2 + 20_000, 'Second.')])
    await b.scan()
    expect(b.view()['p8']!.map((j) => [j.id, j.route])).toEqual([[ID, 'launch']])
    // The same call in another folder, or too long before, ties nothing.
    const c = board([{ id: 'p8', slot: 8, cwd: '/Users/me/projects-a/moonstone', sessionId: S1, pid: 100 }])
    const f2 = c.rollout(ID, t, [meta(ID, HQ, t), started('t1', t + 1), complete('t1', t + 3 * MIN, 'First.')])
    c.say('p8', [bash('toolu_a', t - 1000, `cd ~/projects-a/otter/den && codex exec -o .codex-jobs/r.md "Title: review"`)])
    await c.scan()
    c.say('p8', [bash('toolu_r', t2 - 10_000, `cd ~/projects-a/elsewhere && codex exec resume "$SID" "Title: follow up"`)])
    c.append(f2, [started('t2', t2), complete('t2', t2 + 20_000, 'Second.')])
    await c.scan()
    expect(c.view()[ORPHAN_UNKNOWN]!.map((j) => j.id)).toEqual([ID])
  })
})

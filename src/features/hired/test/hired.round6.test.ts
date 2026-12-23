/**
 * Round 6 of the quest accuracy work, for hired jobs: a restored row shown
 * before its read is still aged by the looks when its record cannot be read;
 * an unnamed resume is not taken from a turn by a named launch of another
 * time; and a pane's count is IN ALL once everything it counts is read.
 *
 * Fixtures are synthetic, in the shapes Codex and Claude Code write, with
 * placeholder text.
 */

import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { turnOwner, type CodexLaunch, type PaneRef } from '../core'
import { Board, bash, meta, started, traffic, complete } from './harness'

const boards: Board[] = []
const unreadable: string[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const f of unreadable.splice(0)) {
    try {
      fs.chmodSync(f, 0o644)
    } catch {
      // Gone.
    }
  }
  for (const b of boards.splice(0)) b.dispose()
  vi.restoreAllMocks()
})

const MIN = 60_000
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const ID = '01a26900-0000-7000-8000-000000000001'

describe('finding 1: a restored row shown before its read, its record unreadable', () => {
  /** A job shown at work before its read (its writer verified under p1), then harNES restarts with the writer gone. */
  async function restoredProvisional(b: Board): Promise<string> {
    b.deps.limits = { rollout: 2048 }
    const t = b.now - 3 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), ...Array.from({ length: 12 }, (_, i) => traffic(3000, t + 10 + i))])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.state, j.task])).toEqual([[ID, 'working', 'reading']])
    b.restart()
    b.deps.limits = { rollout: 2048 }
    b.procs = []
    return file
  }

  it('EACCES on every read: two looks with no writer and it is LOST CONTACT, not AT WORK', async () => {
    if (process.getuid?.() === 0) return
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const file = await restoredProvisional(b)
    fs.chmodSync(file, 0o000)
    unreadable.push(file)
    // Readable by stat, not by read.
    expect(fs.statSync(file).size).toBeGreaterThan(0)
    expect(() => fs.readFileSync(file)).toThrow(/EACCES/)
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'lost-contact']])
    expect(b.f.quitReasons!()).toEqual([])
  })

  it('one look alone is not enough; once the record reads, its real state is shown', async () => {
    if (process.getuid?.() === 0) return
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const file = await restoredProvisional(b)
    fs.chmodSync(file, 0o000)
    unreadable.push(file)
    await b.f.scanNow()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['lost-contact'])
    // Readable again, its end written: read through, and DONE.
    fs.chmodSync(file, 0o644)
    b.append(file, [complete('t1', b.now - 1_000, 'Done.')])
    b.deps.limits = { rollout: 64 * 1024 * 1024 }
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'done']])
  })

  it('readable but read page by page over many scans: its writer gone two looks, LOST CONTACT before the read is over', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    await restoredProvisional(b)
    await b.scan(3)
    expect(b.f.reading!('p1')).toBe(true)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'lost-contact']])
  })

  it('a restored record read in full last run, at work, now unreadable: LOST CONTACT after two looks with no writer', async () => {
    if (process.getuid?.() === 0) return
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 3 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1)])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'working']])
    b.restart()
    // It grew while harNES was away (its checkpoint no longer reaches the end), and cannot be read now.
    b.append(file, [traffic(100, b.now)])
    fs.chmodSync(file, 0o000)
    unreadable.push(file)
    b.procs = []
    await b.f.scanNow()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    await b.scan(3)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'lost-contact']])
  })
})

describe('finding 2: a named launch takes a turn out of an unnamed resume only at that turn’s time', () => {
  const ID2 = '01a26900-0000-7000-8000-000000000002'
  const T = 1_800_000_000_000
  const pane: PaneRef = { id: 'p1', sessionId: S1, cwd: SITE, lastPromptAt: null }
  const unnamed: CodexLaunch = { toolUseId: 'toolu_r', at: T - 4_000, command: `cd ${SITE} && codex exec resume --last "Title: again"`, task: null, resumesUnnamed: true }
  const named = (at: number): CodexLaunch => ({ toolUseId: 'toolu_n', at, command: `cd ${SITE} && codex exec resume ${ID2} "Title: two"`, task: null, resumes: [ID2.toLowerCase()] })
  // This job's turn, and another job's turn in the same folder at the same moment.
  const rival = { id: ID2, cwd: SITE, startedAt: T + 300 }
  const ask = (launches: CodexLaunch[]) =>
    turnOwner(ID, T, [pane], new Map([['p1', launches]]), null, null, { cwd: SITE, home: '/Users/me' }, [rival])

  it('the other job was named by a launch an hour before its turn: it still competes, and neither turn is proved', () => {
    expect(ask([unnamed, named(T - 3_600_000)])).toMatchObject({ ambiguous: true, candidates: ['p1'] })
  })

  it('the other job was named by a launch at its own turn: that call began it, and the unnamed resume proves this turn', () => {
    expect(ask([unnamed, named(T + 300 - 2_000)])).toMatchObject({ paneId: 'p1', route: 'launch' })
  })
})

describe('finding 3: a count that stays RECORDED', () => {
  /** A pane with one launched job read to its end and one ephemeral run at work under it. */
  async function jobAndEphemeral(b: Board) {
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'One.')])
    const birth = b.now - 2 * MIN
    b.procs = [{ pid: 500, ppid: 100, birth, command: 'codex exec --ephemeral -s read-only -o /Users/me/out.md -' }]
    await b.scan(3)
    expect((b.view()['p1'] ?? []).map((j) => j.state).sort()).toEqual(['done', 'working'])
  }

  it('a process-only run at work does not hold the count back: everything read, it is IN ALL', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    await jobAndEphemeral(b)
    // Round 8: the ephemeral run is a row, never in the count (section 11).
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: true })
  })

  it('a pane on its second session whose first was never counted stays RECORDED (that session’s launches are unread)', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100, generation: 1 }])
    await jobAndEphemeral(b)
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: false })
    // The first session counted from a complete read (a saved tally): IN ALL.
    b.restart()
    const saved = b.saved as { tally: Record<string, unknown> }
    saved.tally[`p1|0`] = { ids: [], complete: true }
    b.start()
    await b.scan(3)
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: true })
  })
})

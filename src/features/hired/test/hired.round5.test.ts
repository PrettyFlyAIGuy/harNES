/**
 * Round 5 of the quest accuracy work, for hired jobs: one unnamed resume
 * proves one turn at most; a helper folder that cannot be listed is not read;
 * a record with a verified writer is shown before its first full read; every
 * read is certified by the print it took itself; a restored ephemeral run
 * with no process identity is never given an end; and a session the pane's
 * binding only guessed is evidence, not proof.
 *
 * Fixtures are synthetic, in the shapes Codex and Claude Code write, with
 * placeholder text.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { ORPHAN_UNKNOWN, newRecord, type QuestRecord } from '@core/quests'
import { QUEST_LIVENESS_EVENT } from '@core/liveness'
import { log } from '../../../main/log'
import { quitWarning } from '../core'
import { Board, asked, bash, complete, meta, started, traffic } from './harness'

const boards: Board[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) {
    // A folder a test made unreadable is made readable again before it is removed.
    try {
      fs.chmodSync(path.join(b.claude, 'projects'), 0o755)
    } catch {
      // Not there.
    }
    b.dispose()
  }
  vi.restoreAllMocks()
})

const MIN = 60_000
const HOUR = 60 * MIN
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
const ID = '01a26900-0000-7000-8000-000000000001'
const ID2 = '01a26900-0000-7000-8000-000000000002'
const records = (b: Board) => (b.f.persist!() as { records: QuestRecord[] }).records
const corrections = (spy: ReturnType<typeof vi.spyOn>) => spy.mock.calls.filter((c) => c[0] === QUEST_LIVENESS_EVENT).map((c) => c[1] as Record<string, unknown>)

describe('finding 4: one unnamed resume proves one turn at most', () => {
  /** Two jobs in the pane's folder, each started by a launch of its own, then both resumed at the same moment. */
  function twoResumed(b: Board, resumes: number) {
    const t = b.now - 30 * MIN
    const a = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), asked('Title: one', 't1', t + 2), complete('t1', t + 60_000, 'One.')])
    const c = b.rollout(ID2, t + 10_000, [meta(ID2, SITE, t + 10_000), started('t1', t + 10_001), asked('Title: two', 't1', t + 10_002), complete('t1', t + 70_000, 'Two.')])
    b.say('p1', [
      bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`),
      bash('toolu_b', t + 9_000, `cd ${SITE} && codex exec "Title: two"`),
    ])
    const t2 = b.now - 2 * MIN
    b.say('p1', Array.from({ length: resumes }, (_, i) => bash(`toolu_r${i}`, t2 - 4_000 + i * 100, `cd ${SITE} && codex exec resume --last "Title: again"`)))
    b.append(a, [started('t2', t2), complete('t2', t2 + 20_000, 'One again.')])
    b.append(c, [started('t2', t2 + 300), complete('t2', t2 + 21_000, 'Two again.')])
  }

  it('two turns in one folder that fit one `codex exec resume --last`: neither is proved, both OWNER UNKNOWN naming the pane', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    twoResumed(b, 1)
    await b.scan(3)
    expect(b.view()['p1'] ?? []).toEqual([])
    expect((b.view()[ORPHAN_UNKNOWN] ?? []).map((j) => [j.id, j.owner?.label]).sort()).toEqual([[ID, 'P1 SITE'], [ID2, 'P1 SITE']])
    // The pane started both sessions: it still counts them.
    expect(b.snap().totals['p1']).toMatchObject({ count: 2 })
  })

  it('two such calls can have resumed both: both turns are the pane’s', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    twoResumed(b, 2)
    await b.scan(3)
    expect((b.view()['p1'] ?? []).map((j) => j.id).sort()).toEqual([ID, ID2])
    expect(b.view()[ORPHAN_UNKNOWN] ?? []).toEqual([])
  })
})

describe('finding 6: a helper folder that cannot be listed is not read', () => {
  it('the pane’s count says RECORDED, and the folder is listed again until it reads', async () => {
    if (process.getuid?.() === 0) return
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'One.')])
    const transcript = b.transcriptOf({ cwd: SITE, sessionId: S1 })
    const subs = path.join(transcript.replace(/\.jsonl$/, ''), 'subagents')
    fs.mkdirSync(subs, { recursive: true })
    fs.chmodSync(subs, 0o000)
    try {
      await b.scan(2)
      expect(b.view()['p1']!.map((j) => j.id)).toEqual([ID])
      expect(b.snap().totals['p1']).toEqual({ count: 1, complete: false })
      expect(b.f.reading!('p1')).toBe(true)
    } finally {
      fs.chmodSync(subs, 0o755)
    }
    await b.scan()
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: true })
    expect(b.f.reading!('p1')).toBe(false)
  })
})

describe('finding 6: a record with a verified writer is shown before its first full read', () => {
  it('at work as soon as its writer is proved under the pane, "reading" until its title is read, counted by the quit warning', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.deps.limits = { rollout: 4096 }
    const t = b.now - 3 * MIN
    // Resumed from nothing the pane's transcripts show: only its writer ties it to the pane.
    const file = b.rollout(ID, t, [
      meta(ID, SITE, t), started('t1', t + 1), ...Array.from({ length: 8 }, (_, i) => traffic(3000, t + 10 + i)), asked('Title: Placeholder job', 't1', t + 100),
    ])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan()
    const [row] = b.view()['p1']!
    expect(row).toMatchObject({ id: ID, state: 'working', task: 'reading', route: 'process' })
    expect(b.f.quitReasons!()).toEqual([quitWarning(1, ['P1 SITE'])])
    // Read on, page by page: the same row, its title filled in once read.
    await b.scan(12)
    expect(b.view()['p1']!.map((j) => [j.id, j.state, j.task])).toEqual([[ID, 'working', 'Placeholder job']])
  })

  it('its writer gone (two looks) before the read is over: LOST CONTACT, not left at work', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.deps.limits = { rollout: 2048 }
    const t = b.now - 3 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), ...Array.from({ length: 12 }, (_, i) => traffic(3000, t + 10 + i))])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    b.procs = []
    await b.scan(3)
    expect(b.f.reading!('p1')).toBe(true)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['lost-contact'])
    expect(b.f.quitReasons!()).toEqual([])
  })
})

describe('finding 7: every hired read is certified by the print it took', () => {
  /** A finished job, rewritten in place (same inode, same size) right after its first read. */
  function rewrittenAfterRead(b: Board) {
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    const lines = (turn: string, said: string) => [meta(ID, SITE, t), started(turn, t + 1), asked('Title: one', turn, t + 2), complete(turn, t + 5_000, said)]
    const file = b.rollout(ID, t, lines('t1', 'AAAA.'))
    const scan = b.deps.scan
    let done = false
    b.deps.scan = async (f, start, end, visit, onId) => {
      const got = await scan(f, start, end, visit, onId)
      if (!done && f === file) {
        done = true
        const before = fs.statSync(file)
        fs.writeFileSync(file, lines('t9', 'BBBB.').map((l) => `${l}\n`).join(''))
        const after = fs.statSync(file)
        expect([after.ino, after.size]).toEqual([before.ino, before.size])
        fs.utimesSync(file, after.atime, new Date(after.mtimeMs + 5_000))
      }
      return got
    }
    return file
  }

  it('a rewrite on the same inode between the read and its print is read again, not certified', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    rewrittenAfterRead(b)
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => [j.id, j.attempt, j.answer])).toEqual([[ID, 'turn:t9', 'BBBB.']])
  })

  it('and its checkpoint is not saved over the new bytes: a restart reads what the file holds', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    rewrittenAfterRead(b)
    await b.f.scanNow()
    b.restart()
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.attempt])).toEqual([[ID, 'turn:t9']])
  })
})

describe('finding 8: a restored ephemeral run with no process identity', () => {
  it('is kept unverified, outcome unknown since its last sighting, never ended; it leaves the log a day after that sighting', async () => {
    const spy = vi.spyOn(log, 'info')
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const answer = path.join(b.root, 'answer.md')
    fs.writeFileSync(answer, 'An answer was written.\n')
    const seen = b.now - HOUR
    const r = newRecord('hired', 'codex-ephemeral:500:0', {
      attemptId: 'run', paneId: 'p1', ownerProof: 'ancestry', ownerLabel: 'P1 SITE', title: 'Placeholder', state: 'working',
      startedAt: seen - MIN, lastObservedAt: seen, process: null,
      extra: { agent: 'codex', route: 'process', outFile: answer, task: null, model: null, effort: null },
    })
    b.saved = { records: [r] }
    b.start()
    b.procs = []
    await b.scan()
    const [row] = b.view()['p1']!
    expect(row).toMatchObject({ state: 'outcome-unknown', finishedAt: null })
    const kept = records(b).find((x) => x.nativeId === r.nativeId)!
    expect([kept.state, kept.endedAt, kept.lastObservedAt, kept.extra?.['unverified']]).toEqual(['outcome-unknown', null, seen, true])
    expect(corrections(spy).filter((c) => c['quest'] === r.nativeId)).toEqual([])
    expect(b.f.processEvidence().find((e) => e.key.endsWith(r.nativeId))?.unverified).toBe(true)
    // Through a restart it stays as it was.
    b.restart()
    b.procs = []
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
    // A day after its last sighting: gone from the log and the records.
    b.now = seen + 24 * HOUR + MIN
    await b.scan()
    expect(b.view()['p1'] ?? []).toEqual([])
    expect(records(b).some((x) => x.nativeId === r.nativeId)).toBe(false)
  })
})

describe('finding 4: a session the binding only guessed is evidence, not proof', () => {
  it('a job only the guessed transcript’s launch explains is OWNER UNKNOWN naming the pane, RECORDED; proved later, it is the pane’s', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const pane = b.panes.get('p1') as { binding: { proof: string } }
    pane.binding.proof = 'heuristic'
    const t = b.now - 10 * MIN
    b.say('p1', [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'One.')])
    await b.scan(2)
    expect(b.view()['p1'] ?? []).toEqual([])
    expect((b.view()[ORPHAN_UNKNOWN] ?? []).map((j) => [j.id, j.owner?.label])).toEqual([[ID, 'P1 SITE']])
    expect(b.snap().totals['p1']?.complete ?? false).toBe(false)
    // A verified session record proves the same session: the launch is proof again.
    pane.binding.proof = 'session-record'
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => [j.id, j.route])).toEqual([[ID, 'launch']])
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: true })
  })

  it('a retired session whose owner was never proved: its launches prove nothing', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const old = b.transcriptOf({ cwd: SITE, sessionId: S2 })
    const t = b.now - 10 * MIN
    b.write(old, [bash('toolu_a', t - 1000, `cd ${SITE} && codex exec "Title: one"`)])
    ;(b.panes.get('p1') as { retired: unknown[] }).retired = [{ sessionId: S2, transcriptPath: old, ownerUnproven: true }]
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), complete('t1', t + 5_000, 'One.')])
    await b.scan(2)
    expect((b.view()[ORPHAN_UNKNOWN] ?? []).map((j) => j.id)).toEqual([ID])
    expect(b.view()['p1'] ?? []).toEqual([])
  })
})

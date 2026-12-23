/**
 * ROUND 9 OF THE QUEST ACCURACY WORK, hired jobs: CLEAR and RESULT land on
 * the exact job and attempt the row was drawn at, are kept at once (in the
 * records persist hands the layout), survive a quit, and never mark or clear a
 * newer attempt. Fixtures are synthetic, with placeholder text.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { Board, asked, bash, bashResult, complete, meta, started, traffic } from './harness'

const boards: Board[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
})

const MIN = 60_000
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const ID = '01a26b00-0000-7000-8000-000000000001'

type Saved = { records: Array<{ nativeId: string; attemptId: string | null; clearedAttempt: string | null; seenAttempt: string | null }> }
const savedOf = (b: Board) => (b.f.persist!() as Saved).records.find((r) => r.nativeId === ID)!
const clear = (b: Board, pane: string, id: string, attempt: string | null) => b.ipc().get('harnes:hiredClear')!({}, [pane], [{ pane, id, attempt }])
const look = (b: Board, key: string, attempt: string | null) => b.ipc().get('harnes:hiredSeen')!({}, [key], [attempt])

/** A pane with one launched job whose first turn is over (STOPPED: a row that wants a look). */
async function oneJob(b: Board) {
  const t = b.now - 30 * MIN
  b.say('p1', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: one"`), bashResult('toolu_a', t - 1000, { task: 'b0000a1aa' })])
  const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1000), asked('Title: Placeholder', 't1', t + 2000), complete('t1', t + 5 * MIN, 'One.')])
  await b.scan()
  return { file, t }
}

/** `codex exec resume`: a second turn in the same record, its writer under the pane, ended. */
async function resumeTurn(b: Board, file: string) {
  b.append(file, [started('t2', b.now)])
  b.procs = [{ pid: 400, ppid: 100, command: `codex exec resume ${ID}`, birth: b.now, holds: [file] }]
  await b.scan()
  b.append(file, [complete('t2', b.now, 'Two.')])
  await b.scan()
}

describe('first launch, nothing saved: the action is kept at once against the attempt shown', () => {
  it('CLEAR with nothing saved before it: in the records persist hands over, and still cleared after a quit', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    await oneJob(b)
    const [row] = b.view()['p1']!
    expect(row).toMatchObject({ id: ID, attempt: 'turn:t1' })
    clear(b, 'p1', ID, row!.attempt!)
    expect(b.view()['p1']).toBeUndefined()
    expect(savedOf(b)).toMatchObject({ attemptId: 'turn:t1', clearedAttempt: 'turn:t1' })
    b.restart()
    // Held from its saved record, not read yet: still hidden.
    expect(b.view()['p1']).toBeUndefined()
    await b.scan(2)
    expect(b.view()['p1']).toBeUndefined()
  })

  it('CLEAR at an attempt that is no longer the row\'s (a resumed turn ended since the draw) clears nothing', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const { file } = await oneJob(b)
    const drawn = b.view()['p1']![0]!.attempt!
    await resumeTurn(b, file)
    clear(b, 'p1', ID, drawn)
    expect(b.view()['p1']!.map((j) => [j.id, j.attempt])).toEqual([[ID, 'turn:t2']])
  })
})

describe('RESULT marks the attempt shown, never a newer one', () => {
  it('a new turn ended between the draw and the click: the click does not mark it seen', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const { file } = await oneJob(b)
    const [row] = b.view()['p1']!
    await resumeTurn(b, file)
    look(b, row!.key!, row!.attempt!)
    const [now] = b.view()['p1']!
    expect(now).toMatchObject({ attempt: 'turn:t2', seen: false })
    expect(savedOf(b).seenAttempt).not.toBe('turn:t2')
  })

  it('RESULT then a new turn before anything else is saved: the look is kept for its attempt only, and survives a quit', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const { file } = await oneJob(b)
    const [row] = b.view()['p1']!
    look(b, row!.key!, row!.attempt!)
    expect(b.view()['p1']![0]!.seen).toBe(true)
    expect(savedOf(b).seenAttempt).toBe('turn:t1')
    b.restart()
    expect(b.view()['p1']![0]!.seen).toBe(true)
    await resumeTurn(b, file)
    expect(b.view()['p1']![0]).toMatchObject({ attempt: 'turn:t2', seen: false })
  })
})

describe('a row shown before its read ("reading")', () => {
  /** Shown at work before its read, its writer then gone two looks: LOST CONTACT at its provisional attempt, the read not over. */
  async function lostBeforeRead(b: Board) {
    b.deps.limits = { rollout: 2048 }
    const t = b.now - 3 * MIN
    const file = b.rollout(ID, t, [
      meta(ID, SITE, t), started('t1', t + 1), ...Array.from({ length: 30 }, (_, i) => traffic(3000, t + 10 + i)), asked('Title: Placeholder job', 't1', t + 100),
    ])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.task])).toEqual([[ID, 'reading']])
    b.procs = []
    await b.scan(3)
    const [row] = b.view()['p1']!
    expect(row).toMatchObject({ id: ID, state: 'lost-contact' })
    expect(row!.attempt).toMatch(/^proc:300:/)
    return row!
  }

  it('CLEARed while LOST CONTACT, then quit and relaunched during the read: the read names the same run, and it stays cleared', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const row = await lostBeforeRead(b)
    clear(b, 'p1', ID, row.attempt!)
    expect(b.view()['p1']).toBeUndefined()
    b.restart()
    b.deps.limits = { rollout: 2048 }
    b.procs = []
    await b.scan(40)
    // Read to its end: the same turn, its own attempt now, still cleared.
    expect(savedOf(b).attemptId).toBe('turn:t1')
    expect(b.view()['p1']).toBeUndefined()
  })

  it('opened while LOST CONTACT: once read, the same run stays seen', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const row = await lostBeforeRead(b)
    look(b, row.key!, row.attempt!)
    await b.scan(40)
    expect(b.view()['p1']![0]).toMatchObject({ attempt: 'turn:t1', seen: true })
  })

  it('CLEARed while LOST CONTACT, then a newer turn begins before the read reaches it: the clear stays with the old run, the new turn is not hidden', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const row = await lostBeforeRead(b)
    clear(b, 'p1', ID, row.attempt!)
    const file = (b.f.persist!() as { records: Array<{ nativeId: string; extra: { file?: string } }> }).records.find((r) => r.nativeId === ID)!.extra.file!
    b.append(file, [started('t2', b.now), complete('t2', b.now + 1000, 'Two.')])
    await b.scan(40)
    const r = savedOf(b)
    expect(r.attemptId).toBe('turn:t2')
    expect(r.clearedAttempt).not.toBe('turn:t2')
  })
})

describe('CLEAR without the drawn rows', () => {
  it('is refused: returns false and clears nothing, not even a row ended before the click', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    await oneJob(b)
    expect(b.view()['p1']!.map((j) => j.id)).toEqual([ID])
    expect(b.ipc().get('harnes:hiredClear')!({}, ['p1'])).toBe(false)
    expect(b.ipc().get('harnes:hiredClear')!({}, ['p1'], 'not a list')).toBe(false)
    expect(b.view()['p1']!.map((j) => j.id)).toEqual([ID])
    expect(savedOf(b).clearedAttempt).toBeNull()
    // With the rows drawn it clears, and says so.
    expect(clear(b, 'p1', ID, 'turn:t1')).toBe(true)
    expect(b.view()['p1']).toBeUndefined()
  })
})

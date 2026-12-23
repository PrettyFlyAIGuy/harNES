/**
 * ROUND 9, the owner's marks before the board settles: a CLEAR or RESULT on a
 * Codex job or a Claude job made while the restore is still running reaches
 * the saved layout through ownerMarks (the host writes it, panes untouched),
 * so a quit, a crash or a second launch that also quits before settling keeps
 * it. Synthetic fixtures, placeholder text.
 */
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { newRecord, type QuestRecord } from '@core/quests'
import { Board, asked, bash, bashResult, complete, meta, started } from './harness'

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
const ID = '01a26b00-0000-7000-8000-000000000009'
const PANES = [{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }]
const clear = (b: Board, id: string, attempt: string) => b.ipc().get('harnes:hiredClear')!({}, ['p1'], [{ pane: 'p1', id, attempt }])
const look = (b: Board, key: string, attempt: string) => b.ipc().get('harnes:hiredSeen')!({}, [key], [attempt])
type Saved = { records: QuestRecord[]; tally?: unknown }
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))

/** A board that ran one Codex job to its end, and what it saved. */
async function codexBefore() {
  const b = board(PANES)
  const t = b.now - 30 * MIN
  b.say('p1', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: one"`), bashResult('toolu_a', t - 1000, { task: 'b0000a1aa' })])
  b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1000), asked('Title: Placeholder', 't1', t + 2000), complete('t1', t + 5 * MIN, 'One.')])
  await b.scan()
  return { b, saved: json(b.f.persist!()) as Saved }
}

/** The next launch, on the same files, from `saved`. */
function relaunch(prev: Board, saved: unknown): Board {
  const b = board([], { saved: undefined })
  fs.rmSync(b.root, { recursive: true, force: true })
  b.root = prev.root
  b.codex = prev.codex
  b.claude = prev.claude
  b.cache = prev.cache
  b.now = prev.now
  for (const p of PANES) b.addPane(p)
  b.saved = saved
  b.start()
  return b
}

describe('Codex job', () => {
  it('CLEAR before the settle, quit: the saved layout carries it, and the next launch keeps it cleared', async () => {
    const { b, saved } = await codexBefore()
    const second = relaunch(b, saved)
    await second.scan()
    const [row] = second.view()['p1']!
    clear(second, ID, row!.attempt!)
    expect(second.view()['p1']).toBeUndefined()
    // What the host writes into the saved layout before the settle.
    const marks = second.f.ownerMarks!(saved)!
    expect(marks).not.toBeNull()
    const written = json(marks.data) as Saved
    expect(written.tally).toEqual(saved.tally)
    expect(written.records.find((r) => r.nativeId === ID)).toMatchObject({ clearedAttempt: row!.attempt })
    const third = relaunch(b, written)
    expect(third.view()['p1']).toBeUndefined()
    await third.scan(2)
    expect(third.view()['p1']).toBeUndefined()
    // A second launch that quits before settling too: nothing new, the written marks stay.
    expect(third.f.ownerMarks!(written)).toBeNull()
  })

  it('RESULT before the settle on a first launch (nothing saved): the job goes into the saved layout as drawn, seen', async () => {
    const b = board(PANES)
    const t = b.now - 30 * MIN
    b.say('p1', [bash('toolu_a', t - 2000, `cd ${SITE} && codex exec "Title: one"`), bashResult('toolu_a', t - 1000, { task: 'b0000a1aa' })])
    b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1000), asked('Title: Placeholder', 't1', t + 2000), complete('t1', t + 5 * MIN, 'One.')])
    await b.scan()
    const [row] = b.view()['p1']!
    look(b, row!.key!, row!.attempt!)
    const written = json(b.f.ownerMarks!(undefined)!.data) as Saved
    expect(written.records.map((r) => [r.nativeId, r.seenAttempt])).toEqual([[ID, row!.attempt]])
    const next = relaunch(b, written)
    await next.scan(2)
    expect(next.view()['p1']![0]).toMatchObject({ id: ID, seen: true })
  })

  it('no owner action: nothing to write', async () => {
    const { b, saved } = await codexBefore()
    const second = relaunch(b, saved)
    await second.scan()
    expect(second.f.ownerMarks!(saved)).toBeNull()
  })
})

describe('Claude job', () => {
  const lostJob = (b: Board) => newRecord('hired', 'claude-job:gone0009', {
    paneId: 'p1', ownerProof: 'link', state: 'lost-contact', attemptId: 'lost:1', title: 'Placeholder lost job', generation: 0,
    lastObservedAt: b.now - 5 * MIN, endedAt: b.now - 5 * MIN, extra: { agent: 'claude', route: 'link', phase: 'working' },
  })

  it('CLEAR before the settle survives the quit', async () => {
    const first = board(PANES)
    const saved = json({ records: [lostJob(first)] })
    const b = relaunch(first, saved)
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => j.id)).toEqual(['claude-job:gone0009'])
    clear(b, 'claude-job:gone0009', 'lost:1')
    expect(b.view()['p1']).toBeUndefined()
    const written = json(b.f.ownerMarks!(saved)!.data)
    const next = relaunch(first, written)
    await next.scan(2)
    expect(next.view()['p1']).toBeUndefined()
  })

  it('RESULT before the settle survives the quit, on its attempt', async () => {
    const first = board(PANES)
    const saved = json({ records: [lostJob(first)] })
    const b = relaunch(first, saved)
    await b.scan(2)
    const [row] = b.view()['p1']!
    look(b, row!.key!, 'lost:1')
    const written = json(b.f.ownerMarks!(saved)!.data) as Saved
    expect(written.records[0]).toMatchObject({ attemptId: 'lost:1', seenAttempt: 'lost:1' })
    const next = relaunch(first, written)
    await next.scan(2)
    expect(next.view()['p1']![0]).toMatchObject({ id: 'claude-job:gone0009', seen: true })
  })
})

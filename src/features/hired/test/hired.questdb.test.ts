/** The quest database hears of every hired job that ended: with its receipt, what it was asked and said, and though its pane closed in the same second. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Board, asked, bash, bashResult, complete, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

const ID = '019f0000-0000-7000-8000-00000000aa01'
let b: Board
afterEach(() => b.dispose())

function job(): Board {
  const board = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1' }])
  const at = board.now - 60_000
  board.say('p1', [bash('t1', at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null', false)])
  board.rollout(ID, at, [meta(ID, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), complete('turn-1', at + 9_000, 'Nine ferns.')])
  board.say('p1', [bashResult('t1', at + 9_500, { printed: `session id: ${ID}\nNine ferns.` })])
  return board
}

describe('a hired job that ended', () => {
  it('is told with its receipt, its request and its answer', async () => {
    b = job()
    await b.scan(4)
    b.snap()
    const [r] = b.f.questRecords!()
    expect(r).toMatchObject({ kind: 'hired', nativeId: ID, attemptId: 'turn:turn-1', state: 'done', paneId: 'p1', extra: { receipt: 'delivered' } })
    expect(await b.f.questTexts!(r!)).toMatchObject({ prompt: 'Title: Count the ferns', result: 'Nine ferns.' })
  })

  it('is still told after its pane closed and took its row along', async () => {
    b = job()
    await b.scan(4)
    // A day on: nothing is owed for it, so it leaves with the pane.
    b.now += 25 * 3_600_000
    b.eject('p1', 'P1 SITE')
    expect((b.f.persist!() as { records: unknown[] }).records).toEqual([])
    expect(b.f.questRecords!().map((r) => [r.nativeId, r.state])).toEqual([[ID, 'done']])
  })
})

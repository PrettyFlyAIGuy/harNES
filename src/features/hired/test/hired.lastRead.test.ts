/** A JOB LAUNCHED JUST BEFORE ITS SESSION IS LET GO is still tied to its pane, and what the owner's close stops does not ask for them. */
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { Board, asked, bash, bashResult, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const A = '019f0000-0000-7000-8000-00000000aa01'
let b: Board
afterEach(() => b.dispose())
const P1 = { id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }
const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === A)
const launch = (): string => {
  const at = b.now - 1_000
  b.say('p1', [bash('t1', at - 500, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at, { task: 'bjob00001' })])
  return b.rollout(A, at, [meta(A, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200)])
}

describe('the last read', () => {
  it('a job launched since the last scan, its pane then closed', async () => {
    b = new Board([P1])
    b.procs = []
    await b.scan(2)
    launch()
    b.eject('p1', 'P1 SITE', 'itself')
    await b.scan(4)
    expect(rec()).toMatchObject({ paneId: 'p1', ownerProof: 'launch-id', ownerLabel: 'P1 SITE' })
    expect(rec()!.detachedAt).not.toBeNull()
  })
  it('a job launched since the last scan, its pane then on a new session (/clear)', async () => {
    b = new Board([P1])
    b.procs = []
    await b.scan(2)
    launch()
    const w = b.panes.get('p1') as { watcher: { sessionId: string; transcriptPath: string }; left?: unknown[] }
    const next = w.watcher.transcriptPath.replace('s1.jsonl', 's2.jsonl')
    fs.writeFileSync(next, '')
    // As main/panes leftSession says it.
    w.left = [{ transcript: w.watcher.transcriptPath, at: b.now, guessed: false }]
    w.watcher = { sessionId: 's2', transcriptPath: next }
    await b.scan(4)
    expect(rec()).toMatchObject({ paneId: 'p1', ownerProof: 'launch-id', detachedAt: null })
  })
})

describe('a job at work when its pane closes', () => {
  const running = async () => {
    b = new Board([P1])
    const f = launch()
    b.procs = [{ pid: 100, ppid: 1, command: 'claude', birth: b.now - 60_000 }, { pid: 300, ppid: 100, command: 'codex exec x', birth: b.now - 1_000, holds: [f] }]
    await b.scan(2)
    expect(rec()!.state).toBe('working')
  }
  it.each([['owner', { state: 'stopped', cause: 'its pane was closed' }, 'delivered'], ['itself', { state: 'lost-contact' }, 'unconfirmed']] as const)('closed by %s, its process gone with it', async (by, want, receipt) => {
    await running()
    b.eject('p1', 'P1 SITE', by)
    b.procs = []
    await b.scan(4)
    expect(rec()).toMatchObject(want)
    expect((b.f.questRecords!() as QuestRecord[]).find((r) => r.nativeId === A)!.extra!['receipt']).toBe(receipt)
  })
  it('closed by the owner, and it goes on: at work still', async () => {
    await running()
    b.eject('p1', 'P1 SITE', 'owner')
    await b.scan(4)
    expect(rec()!.state).toBe('working')
  })
})

it('open files that cannot be listed for hours (a Mac too loaded): a quiet job whose process still runs is at work', async () => {
  b = new Board([P1])
  const f = launch()
  b.procs = [{ pid: 100, ppid: 1, command: 'claude', birth: b.now - 60_000 }, { pid: 300, ppid: 100, command: 'codex exec x', birth: b.now - 1_000, holds: [f] }]
  await b.scan(2)
  b.lsofFails = true
  for (let i = 0; i < 6; i++) { b.now += 20 * 60_000; await b.scan(1) }
  expect(rec()!.state).toBe('working')
  // Its process gone, seen by looks that work: lost.
  b.lsofFails = false
  b.procs = [b.procs[0]!]
  await b.scan(4)
  expect(rec()!.state).toBe('lost-contact')
})

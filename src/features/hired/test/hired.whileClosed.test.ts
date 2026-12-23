/** A JOB THAT GOES ON WHILE harNES IS CLOSED (T6, 2026-12-21): found at the next start with its real ending, however long after, also once Codex has compressed its record. */
import fs from 'node:fs'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { Board, asked, bash, bashResult, complete, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const A = '019f0000-0000-7000-8000-00000000aa01'
const DAY = 86_400_000
let b: Board
afterEach(() => b.dispose())
const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === A)
/** One valid zstd frame holding the bytes as they are: Node before 22.15 has no encoder. */
const stored = (data: Buffer) => {
  expect(data.length).toBeLessThanOrEqual(131_072)
  const head = Buffer.alloc(13)
  head.set([0x28, 0xb5, 0x2f, 0xfd, 0x80, 0x58])
  head.writeUInt32LE(data.length, 6)
  head.writeUIntLE((data.length << 3) | 1, 10, 3)
  return Buffer.concat([head, data])
}
const pack = (file: string) => {
  const real = (zlib as unknown as { zstdCompressSync?(b: Buffer): Buffer }).zstdCompressSync
  fs.writeFileSync(`${file}.zst`, (real ?? stored)(fs.readFileSync(file)))
  fs.rmSync(file)
}

describe.each([[3, false], [30, false], [30, true]])('opened again %i days later (its record compressed: %s)', (days, packed) => {
  it.each([['on record at the quit', true, true], ['launched in the last moment', false, true], ['on record, its pane gone', true, false], ['launched in the last moment, its pane gone', false, false]] as const)('%s', async (_n, known, back) => {
    b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
    b.procs = [{ pid: 100, ppid: 1, command: 'claude', birth: b.now - 60_000 }]
    await b.scan(2)
    const saved = JSON.parse(JSON.stringify(b.f.persist!()))
    const at = b.now
    b.say('p1', [bash('t1', at - 500, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at, { task: 'bjob00001' })])
    const f = b.rollout(A, at, [meta(A, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200)])
    if (known) {
      b.procs.push({ pid: 300, ppid: 100, command: 'codex exec x', birth: at, holds: [f] })
      await b.scan(2)
      expect(rec()!.state).toBe('working')
    }
    // harNES is closed. The job goes on for an hour, and ends.
    const next = known ? JSON.parse(JSON.stringify(b.f.persist!())) : saved
    const end = at + 3_600_000
    b.append(f, [complete('turn-1', end, 'Nine.')])
    if (packed) pack(f)
    const pane = b.panes.get('p1') as { watcher: { transcriptPath: string } }
    b.now = at + days * DAY
    b.procs = []
    if (!back) b.panes.delete('p1')
    b.saved = next
    b.ejectFns = []
    b.start()
    // As main/owedReads says it for a pane that did not come back.
    if (!back) for (const fn of b.ejectFns) (fn as (e: unknown) => void)({ paneId: 'p1', label: 'P1 SITE', cwd: '/w/site', by: 'itself', sessions: [{ transcript: pane.watcher.transcriptPath, profile: null, owner: 'proved' }] })
    await b.scan(6)
    const told = [...(b.f.questRecords!() as QuestRecord[]), ...(b.f.persist!() as { records: QuestRecord[] }).records].find((r) => r.nativeId === A)
    expect(told).toMatchObject({ state: 'done', endedAt: end, paneId: 'p1' })
  })
})

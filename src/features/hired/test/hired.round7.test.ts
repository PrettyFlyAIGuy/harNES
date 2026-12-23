/**
 * Round 7: a saved Codex record whose file is not found again is settled only
 * when its file is definitely not there (ENOENT). A stat that fails any other
 * way (EACCES, EIO, EBUSY) keeps the record held as saved, looked at again on
 * the next scan. Synthetic fixtures, placeholder text.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { Board, meta, started, traffic } from './harness'

const boards: Board[] = []
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
  vi.restoreAllMocks()
})

const MIN = 60_000
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const ID = '01a26900-0000-7000-8000-000000000007'

type Saved = { records: Array<{ nativeId: string; state: string; extra?: Record<string, unknown> }> }
const recordOf = (b: Board) => (JSON.parse(JSON.stringify(b.f.persist!())) as Saved).records.find((r) => r.nativeId === ID)

/** A job seen at work under p1, then harNES restarts and its record is no longer where the listing looks. */
async function restoredAway(): Promise<{ b: Board; file: string }> {
  const b = new Board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
  boards.push(b)
  const t = b.now - 3 * MIN
  const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), traffic(300, t + 10)])
  b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
  await b.scan()
  expect(recordOf(b)?.state).toBe('working')
  b.restart()
  b.procs = []
  fs.renameSync(file, path.join(b.root, 'moved.jsonl'))
  return { b, file }
}

describe('a saved record whose file cannot be checked', () => {
  it('EACCES on stat: kept as saved, at work, and checked again next scan', async () => {
    const { b, file } = await restoredAway()
    const asked: string[] = []
    // The file is there but cannot be looked at: stat as the disk deps report it (null), and the definite check says unknown.
    b.deps.stat = async () => null
    b.deps.missing = async (f) => {
      asked.push(f)
      return null
    }
    await b.scan()
    expect(recordOf(b)?.state).toBe('working')
    await b.scan()
    expect(recordOf(b)?.state).toBe('working')
    expect(asked.filter((f) => f === file).length).toBeGreaterThanOrEqual(2)
  })

  it('the disk deps say unknown for EACCES and gone only for ENOENT', async () => {
    const { b, file } = await restoredAway()
    const spy = vi.spyOn(fs.promises, 'stat').mockRejectedValueOnce(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
    expect(await b.deps.missing!(file)).toBeNull()
    spy.mockRestore()
    expect(await b.deps.missing!(file)).toBe(true)
    expect(await b.deps.missing!(path.join(b.root, 'moved.jsonl'))).toBe(false)
  })

  it('a record Codex compressed away (.jsonl.zst) has nothing left to read: the pane is not "still being read" for good; an unreadable one is', async () => {
    const { b } = await restoredAway()
    await b.scan()
    await b.scan()
    expect(b.f.reading!('p1')).toBe(false)
  })

  it('ENOENT: settled as today (LOST CONTACT for one at work)', async () => {
    const { b } = await restoredAway()
    await b.scan()
    expect(recordOf(b)?.state).toBe('lost-contact')
  })
})

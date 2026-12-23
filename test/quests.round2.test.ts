/**
 * ROUND 2, the records (2026-12-11 review, findings 3, 5, 7 and 10).
 *
 *  - Helper keys name the parent session: helper file names recur across sessions on a real
 *    board.
 *  - A teardown says what it stopped; only that may read STOPPED ON QUIT.
 *  - Import markers are by profile and session, read from the old form.
 *  - The final synchronous save is the last write: an older background save
 *    cannot be renamed over it.
 *  - A checkpoint is bound to the file that was read.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { printBefore } from '../src/main/recordFile'
import os from 'node:os'
import path from 'node:path'
import { cleanTeardowns, newRecord, questKey, reconcileSource, settleUnobserved, teardownCovers, teardownSignalled } from '../src/core/quests'
import { QuestStore, importMark, migrateMark, parseQuestStore } from '../src/main/quests'
import { loadCheckpoint, saveCheckpoint } from '../src/main/checkpoint'

const readIdOf = async (f: string, through: number) => { const st = fs.statSync(f); return { dev: st.dev, ino: st.ino, print: await printBefore(f, through), printAt: through } }


let dir: string
beforeEach(async () => { dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r2-')) })
afterEach(async () => { await fsp.rm(dir, { recursive: true, force: true }) })

const helper = (session: string, id: string, over: Parameters<typeof newRecord>[2] = {}) =>
  newRecord('helper', id, { sessionId: session, paneId: 'p1', ownerProof: 'transcript', attemptId: `uuid:${session}-${id}`, lastObservedAt: 1_000, ...over })

describe('a helper is keyed by profile, parent session and id', () => {
  it('the same helper id in two sessions is two records', () => {
    const q = new QuestStore()
    q.settle('s-1', [helper('s-1', 'a46b9df0a1a6f5705', { state: 'done' })], true)
    q.settle('s-2', [helper('s-2', 'a46b9df0a1a6f5705', { state: 'working' })], true)
    expect(q.all()).toHaveLength(2)
    expect(q.sessionRecords('s-1').map((r) => r.state)).toEqual(['done'])
    expect(q.sessionRecords('s-2').map((r) => r.state)).toEqual(['working'])
    expect(questKey(helper('s-1', 'x'))).not.toBe(questKey(helper('s-2', 'x')))
  })

  it('records saved by an older build (no session in the key) load under the new key', () => {
    const body = JSON.stringify({ v: 2, records: [helper('s-1', 'a1'), helper('s-2', 'a1')], imported: ['mercs:s-1'], teardowns: [] })
    const data = parseQuestStore(body)!
    expect(data.records).toHaveLength(2)
    expect(data.imported).toEqual(['mercs:?|s-1'])
  })

  it('import markers are by profile; the old default-login marker moves a profile\'s legacy records once', () => {
    expect(migrateMark('mercs:s-1')).toBe('mercs:?|s-1')
    expect(migrateMark('mercs:s-1')).not.toBe(importMark(null, 's-1'))
    const file = path.join(dir, 'quests.json')
    fs.writeFileSync(file, JSON.stringify({ v: 2, records: [helper('s-1', 'a1', { ownerProof: 'legacy', profile: null, state: 'ended-unknown', clearedAttempt: 'stamp:1' })], imported: ['mercs:s-1'], teardowns: [] }))
    const q = new QuestStore({ file })
    expect(q.importLegacy('s-1', null, '/profiles/work')).toBe(false)
    expect(q.all().map((r) => r.profile)).toEqual(['/profiles/work'])
    // Once: a second import for the profile changes nothing.
    expect(q.importLegacy('s-1', { read: ['a2'] }, '/profiles/work')).toBe(false)
    q.dispose()
  })
})

describe('a teardown says what it stopped', () => {
  const at = 10_000
  const working = helper('s-1', 'a1', { state: 'working', lastObservedAt: at - 500, attemptId: 'uuid:a1-1' })
  const proc = { pid: 1, birth: 2 }

  it('a teardown with no list (any older build\'s) covers nothing: LOST CONTACT', () => {
    expect(settleUnobserved(working, [{ at, appStartedAt: 0 }])?.state).toBe('lost-contact')
  })

  it('a teardown that listed this attempt at work: STOPPED ON QUIT', () => {
    const t = { at, appStartedAt: 0, covered: [{ key: questKey(working), attempt: working.attemptId, proc }], processes: [proc], gone: [proc] }
    expect(settleUnobserved(working, [t])?.state).toBe('stopped-on-quit')
    expect(teardownCovers(t, questKey(working), 'uuid:other')).toBe(false)
    // Round 4: a null or stamp attempt matches nothing, on either side.
    expect(teardownCovers({ ...t, covered: [{ key: questKey(working), attempt: null, proc }] }, questKey(working), working.attemptId)).toBe(false)
    expect(teardownCovers({ ...t, covered: [{ key: questKey(working), attempt: 'stamp:1:2|3:4', proc }] }, questKey(working), 'stamp:1:2|3:4')).toBe(false)
    expect(teardownCovers(t, questKey(working), null)).toBe(false)
    // A helper with no process is not covered.
    expect(teardownCovers({ ...t, covered: [{ key: questKey(working), attempt: working.attemptId }] }, questKey(working), working.attemptId)).toBe(false)
    // CHANGED ON PURPOSE: a quit that signalled its process and ran out of time before its look stopped it all
    // the same, the owner asked for it (teardownStopped). Not while a look is out, not when one found it alive, and not
    // when the signal was never delivered: a quit cut short proves nothing.
    expect(teardownCovers({ ...t, gone: [] }, questKey(working), working.attemptId)).toBe(true)
    expect(teardownCovers({ ...t, gone: [], looking: true }, questKey(working), working.attemptId)).toBe(false)
    expect(teardownCovers({ ...t, gone: [], unverified: [{ pid: 1, root: 1 }] }, questKey(working), working.attemptId)).toBe(false)
    const { processes: _sent, ...unsent } = t
    expect(teardownCovers({ ...unsent, intended: [proc], gone: [] } as never, questKey(working), working.attemptId)).toBe(false)
  })

  it('lists survive the file, and the processes match by pid and birth', () => {
    const [t] = cleanTeardowns([{ at, appStartedAt: 0, covered: [{ key: 'k', attempt: null }, { bad: 1 }], processes: [{ pid: 42, birth: 5_000 }, { pid: 'x' }] }])
    expect(t!.covered).toEqual([{ key: 'k', attempt: null }])
    expect(teardownSignalled(t!, { pid: 42, birth: 5_400 })).toBe(true)
    expect(teardownSignalled(t!, { pid: 42, birth: 9_000 })).toBe(false)
  })

  it('the store lists only active helpers whose pane is being stopped, never an idle one', () => {
    const q = new QuestStore()
    q.settle('s-1', [working, helper('s-1', 'a2', { state: 'idle' }), helper('s-1', 'a3', { state: 'done' }), helper('s-1', 'a4', { state: 'working', paneId: 'p2' })], true)
    expect(q.atWork((r) => r.paneId === 'p1').map((c) => c.key)).toEqual([questKey(working)])
    // With no process for a pane, its helpers are not listed: the quit cannot vouch for them.
    expect(q.atWork(() => true, (r) => (r.paneId === 'p1' ? proc : null)).map((c) => c.key)).toEqual([questKey(working)])
    q.noteTeardown(at, 0, { covered: q.atWork(() => true, () => proc), processes: [proc] })
    expect(q.teardowns()[0]!.covered).toHaveLength(2)
    // Its look still out: nothing is stopped on quit yet (changed 2026-12-21: with no look to come, the signal is enough).
    q.teardownLooking(at, true)
    expect(reconcileSource(q.sessionRecords('s-1'), [], { complete: true, now: at + 1, teardowns: q.teardowns() }).records.find((r) => r.nativeId === 'a1')?.state).toBe('lost-contact')
    // Only a process the teardown signalled can be found gone.
    q.noteTeardownGone(at, [proc, { pid: 99, birth: 2 }])
    expect(q.teardowns()[0]!.gone).toEqual([proc])
    const { records } = reconcileSource(q.sessionRecords('s-1'), [], { complete: true, now: at + 1, teardowns: q.teardowns() })
    expect(records.find((r) => r.nativeId === 'a1')?.state).toBe('stopped-on-quit')
  })
})

describe('the final write is the last write', () => {
  it('a background save that began before saveSync is not renamed over it', async () => {
    const file = path.join(dir, 'quests.json')
    const q = new QuestStore({ file })
    q.settle('s-1', [helper('s-1', 'a1', { state: 'working' })], true)
    const pending = q.save()
    // The quit, while that save is still writing its temp file.
    q.noteTeardown(5_000, 0, { covered: q.atWork(), processes: [] })
    q.saveSync()
    q.close()
    await pending
    const saved = parseQuestStore(fs.readFileSync(file, 'utf8'))!
    expect(saved.teardowns.map((t) => t.at)).toEqual([5_000])
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('drain waits out a save in flight', async () => {
    const file = path.join(dir, 'quests.json')
    const q = new QuestStore({ file })
    q.settle('s-1', [helper('s-1', 'a1')], true)
    void q.save()
    await q.drain()
    expect(fs.existsSync(file)).toBe(true)
    q.dispose()
  })
})

describe('a checkpoint is bound to the bytes read', () => {
  it('a file replaced between the read and the save leaves no checkpoint', async () => {
    const src = path.join(dir, 't.jsonl')
    fs.writeFileSync(src, '{"a":1}\n{"a":2}\n')
    const before = await readIdOf(src, 16)
    // Replaced: same name, another inode.
    fs.writeFileSync(`${src}.new`, '{"b":1}\n{"b":2}\n')
    fs.renameSync(`${src}.new`, src)
    await saveCheckpoint(path.join(dir, 'cache'), src, 'k', 16, { n: 2 }, before)
    expect(await loadCheckpoint(path.join(dir, 'cache'), src, 'k', (x): x is { n: number } => !!x)).toBeNull()
    // The file that is there now, read: saved.
    await saveCheckpoint(path.join(dir, 'cache'), src, 'k', 16, { n: 2 }, await readIdOf(src, 16))
    expect((await loadCheckpoint(path.join(dir, 'cache'), src, 'k', (x): x is { n: number } => !!x))?.facts).toEqual({ n: 2 })
  })
})

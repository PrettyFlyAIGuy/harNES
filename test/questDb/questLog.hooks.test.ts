/** Said as it happens, through the real quest store: what comes and goes between two looks at the board. */
import { afterEach, describe, expect, it } from 'vitest'
import { FEATURE_SAVED_QUESTS } from '../../src/features/data'
import { createQuestLog, type QuestLogDeps } from '../../src/main/questLog'
import { QuestStore } from '../../src/main/quests'
import { all, cleanUp, dbFile, engine, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)

const deps = (home: string, over: Partial<QuestLogDeps> = {}): QuestLogDeps => ({
  home, off: false, appStartedAt: T0, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
  helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: () => null,
  savedRecords: (k, v) => FEATURE_SAVED_QUESTS[k]?.(v) ?? null, onStatus: () => {}, ...over,
})

describe('what comes and goes between two looks', () => {
  const board = (home: string, over: Partial<QuestLogDeps> = {}) => {
    let q: ReturnType<typeof createQuestLog> | null = null
    const store = new QuestStore({ onRecord: (r, why) => q?.record(r, why) })
    q = createQuestLog(deps(home, { helpers: () => ({ records: store.all(), whole: true }), ...over }))
    return { store, q }
  }
  const a = rec('helper', 'a')

  it('an attempt that ended and was replaced within a second is kept, with how it ended', () => {
    const home = tempHome()
    const { store, q } = board(home)
    store.settle('sess-1', [a], false)
    q.tick()
    store.settle('sess-1', [{ ...a, state: 'failed', endedAt: T0, cause: 'exit 1' }], false)
    store.settle('sess-1', [{ ...a, attemptId: 'uuid:a-2', cause: null }], false)
    q.tick()
    expect(q.db.attempts('helper||sess-1|a').map((x) => [x.attemptId, x.record.state])).toEqual([['uuid:a-1', 'failed'], ['uuid:a-2', 'working']])
    q.close()
  })

  it('a quest that began, ended and left the board while the database could not be written, before harNES quit, is there next time', () => {
    const home = tempHome()
    createQuestLog(deps(home)).close()
    const other = engine()(dbFile(home))
    other.exec('BEGIN IMMEDIATE')
    const { store, q } = board(home)
    store.settle('sess-1', [a], false)
    q.tick()
    store.settle('sess-1', [{ ...a, state: 'failed', endedAt: T0, seenAttempt: a.attemptId }], false)
    store.detachPane('pane-1', 'P1 DEMO')
    expect(store.all()).toEqual([])
    q.save()
    q.close()
    other.exec('ROLLBACK')
    other.close()
    const next = createQuestLog(deps(home))
    next.tick()
    expect(next.db.attempts('helper||sess-1|a').map((x) => x.record.state)).toEqual(['failed'])
    next.close()
  }, 20_000)

  it('a job its feature has let go and still lists has not come back; one that then changes has', () => {
    const home = tempHome()
    const job = rec('hired', 'j', { state: 'done', endedAt: T0 })
    let list = [job]
    const { q } = board(home, { featureRecords: () => list })
    q.record(job, 'changed')
    q.tick()
    q.record(job, 'released')
    for (let i = 0; i < 3; i++) q.tick()
    const seen = () => all<{ type: string }>(home, "SELECT type FROM events WHERE quest_key LIKE 'hired%' ORDER BY seq").map((e) => e.type)
    expect(seen()).toEqual(['quest.found', 'quest.released'])
    list = [{ ...job, state: 'failed' }]
    q.tick()
    expect(seen().length).toBeGreaterThan(2)
    expect(q.db.records('hired')[0]!.state).toBe('failed')
    q.close()
  })

  it('an ended quest its feature stops listing without a word has left the board; one missing for a look, or at work, has not', () => {
    const home = tempHome()
    const gone = rec('shell', 'gone', { state: 'done', endedAt: T0 })
    const blink = rec('shell', 'blink', { state: 'done', endedAt: T0 })
    const busy = rec('shell', 'busy')
    let list = [gone, blink, busy]
    const { q } = board(home, { featureRecords: () => list })
    q.tick()
    list = []
    q.tick()
    list = [blink]
    for (let i = 0; i < 6; i++) q.tick()
    const left = () => all<{ id: string }>(home, 'SELECT native_id AS id FROM attempts WHERE released_at IS NOT NULL').map((x) => x.id)
    expect(left()).toEqual(['gone'])
    expect(q.db.records('shell').find((r) => r.nativeId === 'gone')!.state).toBe('done')
    list = [gone, blink]
    q.record({ ...gone, state: 'failed' }, 'changed')
    q.tick()
    expect(left()).toEqual([])
    q.close()
  })

  it('one at work that nobody lists any more is closed off and leaves the board with that', async () => {
    const home = tempHome()
    const first = board(home, { featureRecords: () => [rec('shell', 'old')] })
    first.q.tick()
    first.q.close()
    let t = T0
    const { q } = board(home, { now: () => t, births: async () => new Map() })
    q.tick()
    t += 61_000
    q.tick()
    await q.closeStrays()
    q.tick()
    const [x] = all<{ state: string; released: number | null }>(home, 'SELECT state, released_at AS released FROM attempts')
    expect(x!.state).not.toBe('working')
    expect(x!.released).not.toBeNull()
    q.close()
  })

  it('and one that an earlier run left there', () => {
    const home = tempHome()
    const first = board(home, { featureRecords: () => [rec('shell', 'old', { state: 'done', endedAt: T0 })] })
    first.q.tick()
    first.q.close()
    let t = T0
    const { q } = board(home, { now: () => t })
    q.tick()
    t += 600_000
    for (let i = 0; i < 7; i++) q.tick()
    expect(all(home, 'SELECT native_id AS id FROM attempts WHERE released_at IS NULL')).toEqual([])
    q.close()
  })

  it('what is only in the list, such as a receipt, is saved', () => {
    const home = tempHome()
    const job = rec('hired', 'j', { state: 'done', endedAt: T0 })
    const { q } = board(home, { featureRecords: () => [job, { ...job, extra: { ...(job.extra ?? {}), receipt: 'read' } }] })
    q.record(job, 'changed')
    q.tick()
    q.tick()
    expect(q.db.records('hired')[0]!.extra?.['receipt']).toBe('read')
    q.close()
  })

  it('CLEAR in DETACHED on a helper whose attempt was never read is the owner’s, and at once', () => {
    const home = tempHome()
    const { store, q } = board(home)
    store.settle('sess-1', [{ ...a, attemptId: null, state: 'lost-contact', detachedAt: T0 }], false)
    q.tick()
    store.clearDetached()
    expect(all(home, "SELECT type, origin FROM events WHERE type LIKE 'receipt.%'")).toEqual([{ type: 'receipt.cleared', origin: 'user' }])
    q.close()
    expect(all(home, 'SELECT cleared FROM attempts')).toEqual([{ cleared: 1 }])
  })
})

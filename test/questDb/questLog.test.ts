import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { FEATURE_SAVED_QUESTS } from '../../src/features/data'
import { createQuestLog, helperRuns, helperTexts, putBackHelpers, questsFileState, type QuestLogDeps, type QuestTexts } from '../../src/main/questLog'
import { QuestStore } from '../../src/main/quests'
import { readLegacy } from '../../src/main/questDb/legacy'
import { ofFeatures } from '../helpers/featureHere'
import { all, cleanUp, dbFile, engine, rec, T0, tempHome, types } from './helpers'

afterEach(cleanUp)

const deps = (home: string, over: Partial<QuestLogDeps> = {}): QuestLogDeps => ({
  home, off: false, appStartedAt: T0, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
  helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: (id) => (id === 'pane-1' ? '/work/demo' : null),
  savedRecords: (k, v) => FEATURE_SAVED_QUESTS[k]?.(v) ?? null, onStatus: () => {}, ...over,
})

describe('the quest log on the board', () => {
  it('saves what the board says, with its project, and closes at quit with the last word', () => {
    const home = tempHome()
    let helpers: QuestRecord[] = [rec('helper', 'a')]
    const q = createQuestLog(deps(home, { helpers: () => ({ records: helpers, whole: true }), featureRecords: () => [rec('shell', 'b1')] }))
    q.tick()
    helpers = [{ ...helpers[0]!, state: 'stopped-on-quit', endedAt: T0 }]
    q.save()
    q.close()
    expect(all(home, 'SELECT native_id, state, project FROM attempts ORDER BY native_id')).toEqual([
      { native_id: 'a', state: 'stopped-on-quit', project: '/work/demo' }, { native_id: 'b1', state: 'working', project: '/work/demo' },
    ])
  })

  it('does not take helpers for gone when their list could not be read', () => {
    const home = tempHome()
    let list = { records: [rec('helper', 'a')], whole: true }
    const q = createQuestLog(deps(home, { helpers: () => list }))
    q.tick()
    list = { records: [], whole: false }
    q.tick()
    q.close()
    expect(types(home)).toEqual(['quest.found'])
  })

  it('takes one word a quest: a job listed twice, with and without its receipt, is not news every second', () => {
    const home = tempHome()
    const job = rec('hired', 'j', { state: 'done', endedAt: T0 })
    const q = createQuestLog(deps(home, { featureRecords: () => [{ ...job }, { ...job, extra: { receipt: 'delivered', receiptAt: T0 } }] }))
    for (let i = 0; i < 20; i++) q.tick()
    q.close()
    expect(types(home)).toEqual(['quest.found'])
  })

  it('never lets a fault in a feature reach the board', () => {
    const q = createQuestLog(deps(tempHome(), { featureRecords: () => { throw new Error('broken') } }))
    expect(() => { q.tick(); q.save(); q.close() }).not.toThrow()
  })
})

describe('what older versions saved', () => {
  it('is read from both files, marks without a record included, and neither file is touched', () => {
    const home = tempHome()
    const helper = rec('helper', 'a', { attemptId: 'uuid:a' })
    fs.writeFileSync(path.join(home, 'quests.json'), JSON.stringify({ v: 2, records: [helper, { broken: true }], imported: [], teardowns: [{ at: T0, appStartedAt: T0 - 5 }] }))
    fs.writeFileSync(path.join(home, 'layout.json'), JSON.stringify({ features: {
      shells: { cleared: ['gone1'], seen: ['b1', 'gone2'], running: {}, records: [rec('shell', 'b1', { state: 'failed' })] },
      hired: { 'job-1': 120, records: [rec('hired', 'job-2')], tally: {} }, summons: { duos: [] },
    } }))
    const before = ['quests.json', 'layout.json'].map((f) => fs.readFileSync(path.join(home, f), 'utf8'))
    const [q, l] = readLegacy(home, (k, v) => FEATURE_SAVED_QUESTS[k]?.(v) ?? null)
    expect(q).toMatchObject({ state: 'read', left: 1 })
    expect(q!.records.map((r) => r.nativeId)).toEqual(['a'])
    // A mark without a record is read by the feature that made it.
    const bare = ofFeatures(['shells', 'gone1'], ['shells', 'gone2'], ['hired', 'job-1'])
    expect(new Map(l!.records.map((r) => [r.nativeId, r.state]))).toEqual(new Map([['b1', 'failed'], ['job-2', 'working'], ...bare.map((id) => [id, 'ended-unknown'] as const)]))
    createQuestLog(deps(home)).close()
    expect(all<{ n: number }>(home, "SELECT count(*) AS n FROM events WHERE type = 'quest.imported'")[0]!.n).toBe(3 + bare.length)
    expect(['quests.json', 'layout.json'].map((f) => fs.readFileSync(path.join(home, f), 'utf8'))).toEqual(before)
  })

  it('that cannot be read is left alone and tried again next launch', () => {
    const home = tempHome()
    fs.writeFileSync(path.join(home, 'quests.json'), '{ half a fi')
    createQuestLog(deps(home)).close()
    expect(fs.readFileSync(path.join(home, 'quests.json'), 'utf8')).toBe('{ half a fi')
    fs.writeFileSync(path.join(home, 'quests.json'), JSON.stringify({ v: 2, records: [rec('helper', 'late')], imported: [], teardowns: [] }))
    createQuestLog(deps(home)).close()
    expect(types(home)).toEqual(['quest.imported'])
  })
})

describe('what a quest was asked and what came of it', () => {
  const done = (id: string, over = {}) => rec('helper', id, { state: 'done', endedAt: Date.now(), ...over })
  const words = (home: string) => all(home, "SELECT quest_key, role, body, full_bytes, truncated FROM texts WHERE role IN ('prompt', 'result') ORDER BY id")

  it('is fetched once it has ended, one quest at a time, and asked again only while its record is being read', async () => {
    const home = tempHome()
    const asked: string[] = []
    const answers: Array<QuestTexts | 'later' | null> = ['later', { prompt: 'Do the thing', promptCut: 10, result: 'Did it' }]
    const q = createQuestLog(deps(home, { helpers: () => ({ records: [done('a'), rec('helper', 'busy')], whole: true }), texts: async (r) => { asked.push(r.nativeId); return answers.shift() ?? null } }))
    q.tick()
    await q.fetchTexts()
    expect(asked).toEqual(['a'])
    q.close()
    const again = createQuestLog(deps(home, { texts: async (r) => { asked.push(r.nativeId); return answers.shift() ?? null } }))
    await again.fetchTexts()
    await again.fetchTexts()
    again.close()
    expect(asked).toEqual(['a', 'a'])
    expect(words(home)).toEqual([
      { quest_key: 'helper||sess-1|a', role: 'prompt', body: 'Do the thing', full_bytes: 22, truncated: 1 },
      { quest_key: 'helper||sess-1|a', role: 'result', body: 'Did it', full_bytes: 6, truncated: 0 },
    ])
  })

  it('is not fetched with the setting off, nor for a quest whose words were erased', async () => {
    const home = tempHome()
    let on = false
    const asked: string[] = []
    const make = () => createQuestLog(deps(home, { saveWords: () => on, helpers: () => ({ records: [done('a')], whole: true }), texts: async (r) => { asked.push(r.nativeId); return { prompt: 'secret', result: null } } }))
    let q = make()
    q.tick()
    await q.fetchTexts()
    q.db.erase('all')
    q.close()
    on = true
    q = make()
    q.tick()
    await q.fetchTexts()
    q.close()
    expect(asked).toEqual([])
    expect(words(home)).toEqual([])
  })

  it("is a helper's own request and last message, for that very attempt, and marks nothing seen", async () => {
    const profile = tempHome()
    const id = 'a0123456789abcdef'
    const dir = path.join(profile, 'projects', '-work-demo', 'sess-9', 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    const line = (o: object) => JSON.stringify({ isSidechain: true, sessionId: 'sess-9', agentId: id, timestamp: new Date(T0).toISOString(), ...o })
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), [
      line({ type: 'user', uuid: 'u-1', parentUuid: null, message: { role: 'user', content: 'Count the ferns' } }),
      line({ type: 'assistant', uuid: 'u-2', parentUuid: 'u-1', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'There are nine ferns.' }] } }),
      '',
    ].join('\n'))
    const store = new QuestStore()
    const r = rec('helper', id.slice(1), { profile, sessionId: 'sess-9', attemptId: 'uuid:u-1', extra: { slug: '-work-demo' } })
    const get = async (x: QuestRecord) => {
      let got = await helperTexts(x, null, store)
      for (let i = 0; i < 50 && got === 'later'; i++) {
        await new Promise((ok) => setTimeout(ok, 20))
        got = await helperTexts(x, null, store)
      }
      return got
    }
    expect(await get(r)).toEqual({ prompt: 'Count the ferns', result: 'There are nine ferns.' })
    expect(await get({ ...r, attemptId: 'uuid:u-other' })).toBeNull()
    expect(store.all()).toEqual([])
  })

  it('of a helper started three times while harNES was closed: every run is kept, in order, each with its own words', async () => {
    const profile = tempHome()
    const id = 'a0123456789abcdef'
    const dir = path.join(profile, 'projects', '-work-demo', 'sess-9', 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    const now = Date.now()
    const line = (at: number, o: object) => JSON.stringify({ isSidechain: true, sessionId: 'sess-9', agentId: id, timestamp: new Date(at).toISOString(), ...o })
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), [1, 2, 3].flatMap((n) => [
      line(now - 900_000 + n * 1_000, { type: 'user', uuid: `u-${n}`, parentUuid: null, message: { role: 'user', content: `Count fern bed ${n}` } }),
      line(now - 900_000 + n * 1_000 + 500, { type: 'assistant', uuid: `a-${n}`, parentUuid: `u-${n}`, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: `Bed ${n} has ${n * 3}.` }] } }),
    ]).concat('').join('\n'))
    const home = tempHome()
    const store = new QuestStore()
    const r = rec('helper', id.slice(1), { profile, sessionId: 'sess-9', attemptId: 'uuid:u-3', state: 'done', startedAt: now - 897_000, endedAt: now - 896_500, extra: { slug: '-work-demo' } })
    const make = () => createQuestLog(deps(home, { helpers: () => ({ records: [r], whole: true }), texts: (x) => helperTexts(x, null, store), runs: (x) => helperRuns(x, null, store) }))
    const count = () => all<{ n: number }>(home, 'SELECT count(*) AS n FROM events WHERE quest_key IS NOT NULL')[0]!.n
    const q = make()
    const results = () => all(home, "SELECT attempt, body FROM texts WHERE role = 'result' ORDER BY attempt")
    for (let i = 0; i < 200 && results().length < 3; i++) {
      q.tick()
      await q.fetchTexts()
      await new Promise((ok) => setTimeout(ok, 10))
    }
    const key = `helper|${profile}|sess-9|${id.slice(1)}`
    expect(q.db.attempts(key).map((x) => [x.attemptId, x.record.state, x.current])).toEqual([['uuid:u-1', 'done', false], ['uuid:u-2', 'done', false], ['uuid:u-3', 'done', true]])
    expect(results()).toEqual([1, 2, 3].map((n) => ({ attempt: `uuid:u-${n}`, body: `Bed ${n} has ${n * 3}.` })))
    q.db.rebuild()
    expect(q.db.attempts(key).filter((x) => x.current).map((x) => x.attemptId)).toEqual(['uuid:u-3'])
    q.close()
    const n = count()
    const again = make()
    for (let i = 0; i < 4; i++) { again.tick(); await again.fetchTexts() }
    again.close()
    expect(count()).toBe(n)
  })
})

describe('when quests.json is lost', () => {
  const file = (home: string) => path.join(home, 'quests.json')
  /** One start of harNES, as main/index does it. */
  const launch = (home: string) => {
    const state = questsFileState(file(home))
    let q: ReturnType<typeof createQuestLog> | null = null
    const store = new QuestStore({ file: file(home), onRecord: (r, why) => q?.record(r, why) })
    const put: number[] = []
    q = createQuestLog(deps(home, {
      helpers: () => ({ records: store.all(), whole: !store.writesHeld }), teardowns: () => store.teardowns(),
      ...(state === 'read' ? {} : { putBack: (r, t) => { put.push(r.length); putBackHelpers(store, r, t) } }),
    }))
    return { store, q, put, state, quit: () => { store.saveSync(); store.close(); q!.save(); q!.close() } }
  }
  const quit = { at: T0 + 9, appStartedAt: T0 - 9, covered: [{ key: 'helper||sess-1|a', attempt: 'uuid:a-1', proc: { pid: 4, birth: T0 - 9 } }], processes: [{ pid: 4, birth: T0 - 9, at: T0 }], gone: [{ pid: 4, birth: T0 - 9 }] }
  const filled = () => {
    const home = tempHome()
    const { store, quit: stop } = launch(home)
    putBackHelpers(store, [rec('helper', 'a'), rec('helper', 'b', { state: 'done', endedAt: T0, seenAttempt: 'uuid:b-1', detachedAt: T0 + 1 }), rec('helper', 'c', { sessionId: 'sess-2', profile: '/p' })], [quit])
    stop()
    return home
  }

  it.each(['missing', 'unreadable'] as const)('%s: every helper comes back from the database as it was, quits included', (how) => {
    const home = filled()
    const was = new QuestStore({ file: file(home) })
    if (how === 'missing') fs.rmSync(file(home))
    else fs.writeFileSync(file(home), '{ "v": 2, "records": [')
    const { store, state, put, quit: stop } = launch(home)
    expect([state, put]).toEqual([how, [3]])
    const sorted = (s: QuestStore) => s.all().sort((x, y) => x.nativeId.localeCompare(y.nativeId))
    expect(sorted(store)).toEqual(sorted(was))
    expect(store.teardowns()).toEqual(was.teardowns())
    stop()
    // And nothing was taken for having left the board.
    expect(types(home).filter((t) => t === 'quest.released')).toEqual([])
    const next = launch(home)
    expect([next.state, next.put, next.store.all().length]).toEqual(['read', [], 3])
    next.quit()
  })

  it('says and does nothing on a new Mac, or when no helper was ever saved', () => {
    const home = tempHome()
    const one = launch(home)
    expect([one.state, one.put, one.store.all()]).toEqual(['missing', [], []])
    one.quit()
    fs.rmSync(file(home), { force: true })
    const two = launch(home)
    expect([two.state, two.put]).toEqual(['missing', []])
    two.quit()
  })

  it('leaves a file that reads alone, whatever the database holds', () => {
    const home = filled()
    fs.writeFileSync(file(home), JSON.stringify({ v: 2, records: [], imported: [], teardowns: [] }))
    const { store, put, quit: stop } = launch(home)
    expect([put, store.all()]).toEqual([[], []])
    stop()
  })

  it('waits for a database held by another program rather than call every helper gone', () => {
    const home = filled()
    fs.rmSync(file(home))
    const other = new (class { db = engine()(dbFile(home)) })()
    other.db.exec('BEGIN IMMEDIATE')
    const { q, put, store } = launch(home)
    q!.tick()
    expect(put).toEqual([])
    other.db.exec('ROLLBACK')
    other.db.close()
    const until = Date.now() + 5_000
    while (!put.length && Date.now() < until) q!.tick()
    expect([put, store.all().length]).toEqual([[3], 3])
    expect(types(home).filter((t) => t === 'quest.released')).toEqual([])
    q!.close()
  })

  it('a helper cleared from DETACHED is kept in the database as cleared', () => {
    const home = filled()
    const { store, quit: stop } = launch(home)
    store.clearDetached()
    stop()
    expect(all(home, "SELECT state, cleared, cleared_at IS NOT NULL AS timed FROM attempts WHERE native_id = 'b'")).toEqual([{ state: 'done', cleared: 1, timed: 1 }])
  })
})

describe('a quest left at work by a run that crashed', () => {
  const shell = rec('shell', 'b1', { process: { pid: 41, birth: T0 - 60_000 }, extra: { command: 'make', procs: `41:${T0 - 60_000},42:${T0 - 59_000}` } })
  const key = 'shell||b1'
  /** A run that saw it at work and never got to say more. */
  const crashed = (r = shell) => {
    const home = tempHome()
    const q = createQuestLog(deps(home, { featureRecords: () => [r] }))
    q.tick()
    q.db.close()
    return home
  }
  /** The next start, `ms` in, with these processes running. */
  const next = async (home: string, births: Map<number, number | null> | null, over: Partial<QuestLogDeps> = {}, ms = 61_000) => {
    let t = T0
    const asked: number[][] = []
    const q = createQuestLog(deps(home, { now: () => t, births: async (p) => { asked.push(p); return births }, ...over }))
    q.tick()
    t += ms
    await q.closeStrays()
    q.tick()
    return { q, asked, later: async () => { t += 61_000; await q.closeStrays(); q.tick() } }
  }
  const state = (q: ReturnType<typeof createQuestLog>) => q.db.attempts(key)[0]!.record

  it('its process gone: ended, outcome unknown, with the evidence and no end time made up', async () => {
    const home = crashed()
    const { q, asked } = await next(home, new Map())
    expect(asked).toEqual([[41, 42]])
    expect(state(q)).toMatchObject({ state: 'outcome-unknown', endedAt: null, extra: { endedAfter: T0 } })
    expect(state(q).evidence.at(-1)).toMatchObject({ source: 'process', eventId: `gone:41:${T0 - 60_000},42:${T0 - 59_000}` })
    q.close()
    expect(all(home, "SELECT origin, occurred_at FROM events WHERE type = 'quest.state'")).toEqual([{ origin: 'process', occurred_at: null }])
    // Once is enough.
    const again = await next(home, new Map())
    expect(again.asked).toEqual([])
    again.q.close()
    expect(types(home)).toEqual(['quest.found', 'quest.state', 'quest.detail', 'quest.released'])
  })

  it('its pid is now another process: gone all the same', async () => {
    const { q } = await next(crashed(), new Map([[41, T0]]))
    expect(state(q).state).toBe('outcome-unknown')
    q.close()
  })

  it('still running, by any process of it: left at work until it is gone', async () => {
    const births = new Map<number, number | null>([[42, T0 - 59_000]])
    const { q, later } = await next(crashed(), births)
    expect(state(q).state).toBe('working')
    births.clear()
    await later()
    expect(state(q).state).toBe('outcome-unknown')
    q.close()
  })

  it('no process on record: lost contact, never called ended', async () => {
    const { q } = await next(crashed({ ...shell, process: null, extra: { command: 'make' } }), new Map())
    expect(state(q)).toMatchObject({ state: 'lost-contact', endedAt: null })
    q.close()
  })

  it.each<[string, Map<number, number | null> | null, Partial<QuestLogDeps>, number]>([
    ['a reader still reports it', new Map(), { featureRecords: () => [shell] }, 61_000],
    ['its pane is still being read', new Map(), { reading: () => true }, 61_000],
    ['the look at the processes failed', null, {}, 61_000],
    ['its start could not be read', new Map([[41, null]]), {}, 61_000],
    ['the board has only just come back', new Map(), {}, 5_000],
  ])('is not touched while %s', async (_name, births, over, ms) => {
    const { q } = await next(crashed(), births, over, ms)
    expect(state(q).state).toBe('working')
    q.close()
  })

  it('stopped by a quit on record that names it and its process: that, and when', async () => {
    const quit = { at: T0 + 500, appStartedAt: T0 - 1, covered: [{ key, attempt: 'b1' }], processes: [{ pid: 41, birth: T0 - 60_000, at: T0 + 500 }], gone: [{ pid: 41, birth: T0 - 60_000 }] }
    const { q } = await next(crashed(), new Map(), { teardowns: () => [quit] })
    expect(state(q)).toMatchObject({ state: 'stopped-on-quit', endedAt: T0 + 500 })
    q.close()
    // A quit that names another attempt proves nothing of this one.
    const other = await next(crashed(), new Map(), { teardowns: () => [{ ...quit, covered: [{ key, attempt: 'b2' }] }] })
    expect(state(other.q).state).toBe('outcome-unknown')
    other.q.close()
  })

  it('takes the real end when a reader finds it after all', async () => {
    let found: QuestRecord[] = []
    const { q } = await next(crashed(), new Map(), { featureRecords: () => found })
    expect(state(q).state).toBe('outcome-unknown')
    found = [{ ...shell, state: 'done', endedAt: T0 + 5, evidence: [{ source: 'notice', fileId: null, offset: null, eventId: 'n1', eventAt: T0 + 5 }] }]
    q.tick()
    expect(state(q)).toMatchObject({ state: 'done', endedAt: T0 + 5 })
    q.close()
  })
})

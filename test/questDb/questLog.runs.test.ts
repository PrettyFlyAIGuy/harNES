/** Runs of a helper harNES was not there for: every one its own record shows, with what the record says of its end. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { createQuestLog, helperRuns, type QuestLogDeps } from '../../src/main/questLog'
import { QuestStore } from '../../src/main/quests'
import { all, cleanUp, clock, ended, rec, T0, tempHome } from './helpers'

afterEach(cleanUp)

const deps = (home: string, over: Partial<QuestLogDeps> = {}): QuestLogDeps => ({
  home, off: false, appStartedAt: T0, appVersion: '1.0.0', saveWords: () => true, settled: () => true,
  helpers: () => ({ records: [], whole: true }), featureRecords: () => [], teardowns: () => [], folderOf: () => null, savedRecords: () => null, onStatus: () => {}, ...over,
})
const kept = (home: string) => all<{ a: string; s: string; e: number | null }>(home, 'SELECT attempt_id AS a, state AS s, ended_at AS e FROM attempts ORDER BY started_at').map((x) => [x.a, x.s, x.e])
const last = ended(rec('helper', 'h', { attemptId: 'uuid:h-2' }), 'done', T0)
const two = async () => [{ attempt: 'uuid:h-1', at: T0 - 5_000_000 }, { attempt: 'uuid:h-2', at: T0 - 60_000 }]

describe('from its own record', () => {
  it.each([[true], [false]])('one handed back, one that ended its turn, one cut off: each with its facts (SAVE QUEST TEXT %s)', async (words) => {
    const profile = tempHome()
    const id = 'a0123456789abcdef'
    const dir = path.join(profile, 'projects', '-work-demo', 'sess-9', 'subagents')
    fs.mkdirSync(dir, { recursive: true })
    const t0 = Date.now() - 900_000
    const row = (at: number, o: object) => JSON.stringify({ isSidechain: true, sessionId: 'sess-9', agentId: id, timestamp: new Date(t0 + at).toISOString(), ...o })
    const asks = (n: number) => row(n * 10_000, { type: 'user', uuid: `u-${n}`, parentUuid: null, message: { role: 'user', content: `Count fern bed ${n}` } })
    const says = (n: number, stop: string, content: object[]) => row(n * 10_000 + 5_000, { type: 'assistant', uuid: `a-${n}`, parentUuid: `u-${n}`, message: { role: 'assistant', stop_reason: stop, content } })
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), [
      asks(1), says(1, 'tool_use', [{ type: 'tool_use', id: 't1', name: 'SubagentHandback', input: { message: 'Three.' } }]),
      asks(2), says(2, 'end_turn', [{ type: 'text', text: 'Six.' }]),
      asks(3), says(3, 'tool_use', [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't3', name: 'Bash', input: {} }]),
      asks(4), '',
    ].join('\n'))
    const home = tempHome()
    const store = new QuestStore()
    const r = rec('helper', id.slice(1), { profile, sessionId: 'sess-9', attemptId: 'uuid:u-4', state: 'working', startedAt: t0 + 40_000, extra: { slug: '-work-demo', agentId: id } })
    const q = createQuestLog(deps(home, { saveWords: () => words, now: undefined, helpers: () => ({ records: [r], whole: true }), texts: async () => null, runs: async (x) => {
      for (let i = 0; i < 100; i++) {
        const got = await helperRuns(x, null, store)
        if (got) return got
        await new Promise((ok) => setTimeout(ok, 20))
      }
      return null
    } }))
    for (let i = 0; i < 6; i++) { q.tick(); await q.fetchTexts() }
    q.tick()
    expect(kept(home)).toEqual([['uuid:u-1', 'done', t0 + 15_000], ['uuid:u-2', 'done', t0 + 25_000], ['uuid:u-3', 'ended-unknown', null], ['uuid:u-4', 'working', null]])
    const cut = q.db.attempts(`helper|${profile}|sess-9|${id.slice(1)}`)[2]!.record
    expect(cut.extra?.['endedAfter']).toBe(t0 + 35_000)
    q.close()
  })
})

describe('looked up once each, and none skipped', () => {
  it('its record could not be read before harNES quit: read at the next start, the helper itself long off the board', async () => {
    const home = tempHome()
    const t = clock()
    let list: QuestRecord[] = [last]
    const first = createQuestLog(deps(home, { now: t.now, helpers: () => ({ records: list, whole: true }), runs: async () => null }))
    first.tick()
    await first.fetchTexts()
    list = []
    first.tick()
    first.save()
    first.close()
    expect(kept(home)).toHaveLength(1)
    let asks = 0
    const run = async () => {
      const q = createQuestLog(deps(home, { now: t.now, runs: async () => { asks++; return two() } }))
      for (let i = 0; i < 5; i++) { q.tick(); await q.fetchTexts(); t.pass(1_000) }
      q.save()
      q.close()
    }
    await run()
    expect(kept(home).map((x) => x[0])).toEqual(['uuid:h-1', 'uuid:h-2'])
    await run()
    expect(asks).toBe(1)
  })

  it('an older copy is put in its place while they are looked up: the runs saved since are looked up again, and the next start has them', async () => {
    const home = tempHome()
    const file = path.join(home, 'questdb', 'quests.db')
    const t = clock()
    const many = Array.from({ length: 12 }, (_, i) => ended(rec('helper', `h${i}`, { attemptId: 'uuid:h-2' }), 'done', T0))
    const start = () => createQuestLog(deps(home, { now: t.now, helpers: () => ({ records: many, whole: true }), runs: two }))
    const step = async (q: ReturnType<typeof start>, n: number) => { for (let i = 0; i < n; i++) { q.tick(); await q.fetchTexts(); t.pass(1_000) } }
    const first = start()
    await step(first, 4)
    first.save()
    first.close()
    const copy = fs.readFileSync(file)
    const q = start()
    await step(q, 5)
    // What came since goes with the file.
    const inner = q.db as unknown as { walDirty: boolean; foldWal(): void }
    inner.walDirty = true
    inner.foldWal()
    fs.writeFileSync(file, copy)
    await step(q, 30)
    q.save()
    q.close()
    const again = start()
    await step(again, 5)
    again.close()
    expect(all(home, "SELECT count(*) AS n FROM attempts WHERE attempt_id = 'uuid:h-1'")).toEqual([{ n: 12 }])
  })

  it('one that never can be read is given up after a few tries, and holds up no other', async () => {
    const home = tempHome()
    const t = clock()
    const bad = ended(rec('helper', 'bad', { attemptId: 'uuid:b-1' }), 'done', T0)
    let asked = 0
    const q = createQuestLog(deps(home, { now: t.now, helpers: () => ({ records: [bad, last], whole: true }), runs: async (r) => { if (r.nativeId !== 'bad') return two(); asked++; throw new Error('unreadable') } }))
    for (let i = 0; i < 100; i++) { q.tick(); await q.fetchTexts(); t.pass(5_000) }
    expect(asked).toBe(5)
    expect(kept(home).map((x) => x[0])).toContain('uuid:h-1')
    q.close()
  })

  it('a run on record under the name of its launch is not entered twice', async () => {
    const home = tempHome()
    const t = clock()
    let r = ended(rec('helper', 'h', { attemptId: 'call:t1', startedAt: T0 - 5_000_400 }), 'done', T0 - 4_000_000)
    const q = createQuestLog(deps(home, { now: t.now, helpers: () => ({ records: [r], whole: true }), runs: two }))
    q.tick()
    r = last
    for (let i = 0; i < 5; i++) { q.tick(); await q.fetchTexts(); t.pass(1_000) }
    q.tick()
    expect(kept(home).map((x) => x[0])).toEqual(['call:t1', 'uuid:h-2'])
    q.close()
  })
})

describe('the last look at what is at work', () => {
  it('is kept to the second when harNES quits, and an idle board writes nothing', () => {
    const home = tempHome()
    const t = clock()
    let list = [rec('hired', 'j', { attemptId: 'run', extra: { aliveAt: T0 } })]
    const q = createQuestLog(deps(home, { now: t.now, featureRecords: () => list.map((r) => ({ ...r, extra: { aliveAt: t.now() } })) }))
    for (let i = 0; i < 47; i++) { t.pass(1_000); q.tick() }
    q.save()
    expect(JSON.parse(q.db.noted('looks')!)).toEqual({ 'hired||j': ['run', t.now(), T0] })
    list = []
    for (let i = 0; i < 40; i++) { t.pass(1_000); q.tick() }
    const version = () => all<{ data_version: number }>(home, 'SELECT count(*) AS n FROM events')
    const wal = () => fs.statSync(path.join(home, 'questdb', 'quests.db-wal')).size
    const was = [wal(), version()]
    for (let i = 0; i < 200; i++) { t.pass(1_000); q.tick() }
    expect([wal(), version()]).toEqual(was)
    q.close()
  })
})

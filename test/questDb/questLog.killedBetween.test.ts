/** KILLED BETWEEN TWO WRITES, for helpers: neither quests.json nor how far a record was read may be ahead of the quest database. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createQuestLog, type QuestLog } from '../../src/main/questLog'
import { QuestStore } from '../../src/main/quests'
import { QuestDb, type QuestDbOptions } from '../../src/main/questDb/store'
import { SessionWatcher } from '../../src/main/watcher'
import { cleanUp, ended, open, rec, tempHome } from './helpers'

const T = Date.parse('2026-12-21T20:00:00Z')
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T) })
afterEach(() => { vi.useRealTimers(); cleanUp() })
const never: NonNullable<QuestDbOptions['elsewhere']> = { prepare: () => new Promise<never>(() => {}), inspect: async () => null, stop: () => {} }

/** The helpers' store and the database, as main/index joins them. */
function start(home: string, o: { first?: boolean; db?: 'never' } = {}) {
  let q: QuestLog | null = null
  const store = new QuestStore({ file: path.join(home, 'quests.json'), now: () => Date.now(), onRecord: (r, why) => q?.record(r, why), ...(o.first === false ? {} : { beforeSave: () => q?.owing() ?? null }) })
  q = createQuestLog({
    home, off: false, appStartedAt: Date.now(), appVersion: '1.0.0', saveWords: () => true, settled: () => true, onStatus: () => {}, births: async () => new Map(),
    helpers: () => ({ records: store.all(), whole: true }), featureRecords: () => [], teardowns: () => store.teardowns(), folderOf: () => null, savedRecords: () => null, ...(o.db ? { elsewhere: never } : {}),
  })
  const log = q
  return { store, log, die: () => { (log.db as unknown as { owner: { close(): void } | null }).owner?.close(); store.close() } }
}

describe('a helper that finished and went with its closed pane', () => {
  it.each([['the database ready', true, undefined], ['the database still being got ready', true, 'never'], ['quests.json first, as it was', false, undefined]] as const)('killed as quests.json without it lands (%s)', async (_n, first, db) => {
    const home = tempHome()
    const a = rec('helper', 'a')
    const was = start(home)
    was.store.settle('sess-1', [a], false)
    was.log.tick()
    await was.store.save()
    was.die()
    const x = start(home, { first, ...(db ? { db } : {}) })
    x.store.settle('sess-1', [ended(a, 'done', T + 1_000, { extra: { receipt: 'delivered', receiptAt: T + 1_100 } })], false)
    x.store.detachPane('pane-1', 'P1 DEMO')
    await x.store.save()
    expect(JSON.parse(fs.readFileSync(path.join(home, 'quests.json'), 'utf8')).records).toEqual([])
    x.die()
    const next = open(home)
    for (let i = 0; i < 5; i++) next.flush()
    expect(next.records('helper').map((r) => [r.state, r.endedAt])).toEqual(first ? [['done', T + 1_000]] : [['working', null]])
    next.close()
  })
})

it('says yes only when all of it is on disk: not with one held back, nor once closed; and yes where there is no database', () => {
  const home = tempHome(), db = open(home), inner = db as unknown as { stuck: Map<string, unknown> }
  db.sync([rec('shell', 'x')])
  expect(db.keep()).toBe(true)
  inner.stuck.set('shell||y', {})
  expect(db.keep()).toBe(false)
  inner.stuck.clear()
  expect(db.keep()).toBe(true)
  db.close()
  expect(db.keep()).toBe(false)
  expect(new QuestDb({ file: null }).keep()).toBe(true)
})

it('the database can be written nowhere, its waiting file included: quests.json is saved, holds on to the helper let go, and lets it go once that is on record', async () => {
  const home = tempHome(), a = rec('helper', 'a'), file = path.join(home, 'quests.json'), waiting = path.join(home, 'questdb', 'waiting.jsonl')
  const inFile = () => (JSON.parse(fs.readFileSync(file, 'utf8')) as { records: Array<{ nativeId: string; state: string }> }).records.map((r) => [r.nativeId, r.state])
  const run = async (o: { db?: 'never' }) => {
    const x = start(home, o)
    x.store.settle('sess-1', [a], false)
    x.store.settle('sess-1', [ended(a, 'done', T + 1_000, { extra: { receipt: 'delivered', receiptAt: T + 1_100 } })], false)
    x.store.detachPane('pane-1', 'P1 DEMO')
    await x.store.save()
    return x
  }
  fs.mkdirSync(waiting, { recursive: true })
  const x = await run({ db: 'never' })
  expect(x.store.all()).toEqual([])
  expect(inFile()).toEqual([['a', 'done']])
  x.store.noteTeardown(T, T - 1)
  x.store.saveSync()
  expect(inFile()).toEqual([['a', 'done']])
  // Killed here, and the next start finds a database that works: it is told, and only then let go.
  x.die()
  fs.rmdirSync(waiting)
  const next = start(home)
  next.store.detachMissing(new Set())
  next.log.tick()
  expect(next.log.db.records('helper').map((r) => [r.state, r.endedAt])).toEqual([['done', T + 1_000]])
  next.store.noteTeardown(T + 5, T - 1)
  await next.store.save()
  expect(inFile()).toEqual([])
  next.log.close(); next.store.close()
})

it('closed off as stopped by the quit, then its proven end is read: that stands, now and after a restart', () => {
  const home = tempHome(), r = rec('shell', 'x')
  const db = open(home)
  db.sync([r]); db.flush()
  db.release(ended(r, 'stopped-on-quit', T + 5_000, { cause: 'harNES quit' })); db.flush()
  db.release(ended(r, 'done', T + 1_000)); db.flush()
  const says = (x: typeof db) => x.records('shell').map((y) => [y.state, y.endedAt, y.cause])
  expect(says(db)).toEqual([['done', T + 1_000, null]])
  db.close()
  const next = open(home)
  expect(says(next)).toEqual([['done', T + 1_000, null]])
  next.close()
})

it('a helper whose record was read and whose place was saved, everything else gone: told again at the next start', async () => {
  const root = tempHome(), S = '11111111-2222-4333-8444-555555555555', SLUG = '-w-ferns', KEY = '0123456789abcdef'
  const row = (at: number, o: object) => `${JSON.stringify({ sessionId: S, timestamp: new Date(at).toISOString(), ...o })}\n`
  const sub = path.join(root, SLUG, S, 'subagents'), parent = path.join(root, SLUG, `${S}.jsonl`)
  fs.mkdirSync(sub, { recursive: true })
  const notice = `<task-notification>\n<task-id>a${KEY}</task-id>\n<status>completed</status>\n<summary>Agent "Count ferns" completed</summary>\n</task-notification>`
  fs.writeFileSync(parent, row(T - 60_000, { type: 'user', uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tl', content: 'x' }] }, toolUseResult: { status: 'async_launched', agentId: `a${KEY}`, isAsync: true } })
    + row(T - 20_000, { type: 'queue-operation', operation: 'enqueue', content: notice }))
  fs.writeFileSync(path.join(sub, `agent-a${KEY}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Count ferns' }))
  fs.writeFileSync(path.join(sub, `agent-a${KEY}.jsonl`), row(T - 59_000, { type: 'user', uuid: 'w1', message: { role: 'user', content: 'Count' } }) + row(T - 21_000, { type: 'assistant', uuid: 'w2', message: { id: 'm', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Nine.' }] } }))
  const cache = tempHome()
  const read = async (home: string, looks: number) => {
    const x = start(home), w = new SessionWatcher(S, SLUG, () => {}, root, cache, x.store)
    w.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile: null })
    for (let i = 0; i < looks; i++) { vi.setSystemTime(Date.now() + 20_000); w.setAgentRun(T - 100_000); await w.read() }
    await new Promise((r) => setTimeout(r, 50))
    w.dispose()
    return x
  }
  ;(await read(tempHome(), 6)).die()
  expect(fs.readdirSync(cache, { recursive: true }).filter((f) => String(f).endsWith('.json')).length).toBeGreaterThan(0)
  const x = await read(tempHome(), 3)
  x.log.tick()
  expect(x.log.db.records('helper').map((r) => [r.nativeId, r.state])).toEqual([[KEY, 'done']])
  x.log.close(); x.store.close()
})

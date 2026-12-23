/** KILLED BETWEEN TWO WRITES, for hired jobs: neither how far a record was read nor the saved board may be ahead of the quest database. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createQuestLog, savedQuestRecords, withQuests, type QuestLog } from '../../../main/questLog'
import type { MainHost } from '../../../main/host'
import { HIRED_KEY, legacyHiredRecords } from '../core'
import { startHired } from '../main'
import { Board, asked, bash, bashResult, complete, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const ID = '019f0000-0000-7000-8000-00000000aa01'
let b: Board
let q: QuestLog | null = null
let ejected: Array<(e: unknown) => void> = []
afterEach(() => { q?.close(); q = null; b.dispose() })
const layout = () => path.join(b.root, 'harnes', 'layout.json')

/** The jobs feature and the database, on what is on the disk. */
function start(saved?: unknown) {
  ejected = []
  const f = startHired({
    panes: b.panes, push: () => {}, emit: () => {}, teardowns: () => [], onQuestRecord: (r: never, why: never) => q?.record(r, why), questsKept: () => q?.keep() ?? false,
    on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') ejected.push(fn); return () => {} },
  } as unknown as MainHost, b.deps)
  if (saved !== undefined) f.restore!(saved)
  q = createQuestLog({
    home: path.join(b.root, 'harnes'), off: false, now: () => b.now, appStartedAt: b.now, appVersion: '1.0.0', saveWords: () => true, settled: () => true, onStatus: () => {},
    helpers: () => ({ records: [], whole: true }), teardowns: () => [], folderOf: () => null, births: async () => new Map(),
    featureRecords: () => [...savedQuestRecords({ [HIRED_KEY]: f.persist!() }), ...f.questRecords!()], savedRecords: (k, v) => (k === HIRED_KEY ? legacyHiredRecords(v) : null),
  })
  const log = q
  return {
    f, log,
    looks: async (n: number, tick = true) => { for (let i = 0; i < n; i++) { b.now += 10_000; await f.scanNow(); if (tick) { log.tick(); await log.closeStrays() } } },
    /** As main/index saves the board: the database first (layoutInput). */
    save: (first: boolean) => { const owing = first ? log.owing() ?? [] : []; fs.mkdirSync(path.dirname(layout()), { recursive: true }); fs.writeFileSync(layout(), JSON.stringify(withQuests({ [HIRED_KEY]: f.persist!() }, owing, { [HIRED_KEY]: 'hired' })[HIRED_KEY])) },
    die: () => { (log.db as unknown as { owner: { close(): void } | null }).owner?.close(); q = null },
  }
}
const board = () => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }, { id: 'p2', slot: 2, cwd: '/w/other', sessionId: 's2', pid: 200 }])
  b.procs = []
  const at = b.now - 60_000
  b.say('p1', [bash('t1', at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null', false)])
  b.rollout(ID, at, [meta(ID, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), complete('turn-1', at + 9_000, 'Nine ferns.')])
  b.say('p1', [bashResult('t1', at + 9_500, { printed: `session id: ${ID}\nNine ferns.` })])
  return at + 9_000
}
const known = (log: QuestLog) => log.db.records('hired').filter((r) => r.nativeId === ID).map((r) => [r.state, r.endedAt])

it('a Codex job whose record was read and whose place was saved, everything else gone: told again at the next start', async () => {
  const end = board()
  const a = start()
  await a.looks(12, false)
  a.die()
  expect(fs.readdirSync(b.cache, { recursive: true }).length).toBeGreaterThan(0)
  fs.rmSync(path.join(b.root, 'harnes'), { recursive: true, force: true })
  const n = start()
  await n.looks(12)
  expect(known(n.log)).toEqual([['done', end]])
})

it.each([[true], [false]])('a Codex job that went with its closed pane, killed as the board without it is saved (the database first: %s)', async (first) => {
  const end = board()
  const a = start()
  await a.looks(6, false)
  // A day on nothing is owed for it: it leaves with its pane.
  b.now += 25 * 3_600_000
  for (const fn of ejected) fn({ paneId: 'p1', label: 'P1 SITE', by: 'owner' })
  b.panes.delete('p1')
  a.save(first)
  expect(savedQuestRecords({ [HIRED_KEY]: JSON.parse(fs.readFileSync(layout(), 'utf8')) })).toEqual([])
  a.die()
  const n = start(JSON.parse(fs.readFileSync(layout(), 'utf8')))
  await n.looks(12)
  // Saved the other way round it is lost: that is what the order is for.
  expect(known(n.log)).toEqual(first ? [['done', end]] : [])
})

it('the database can be written nowhere, its waiting file included: the board is saved and holds on to the job let go, until it is on record', async () => {
  const end = board()
  const waiting = path.join(b.root, 'harnes', 'questdb', 'waiting.jsonl')
  const inFile = () => savedQuestRecords({ [HIRED_KEY]: JSON.parse(fs.readFileSync(layout(), 'utf8')) }).map((r) => [r.nativeId, r.state])
  const a = start()
  await a.looks(6, false)
  // Nothing goes into the database, and nothing beside it.
  vi.spyOn(a.log.db, 'flush').mockReturnValue(false)
  fs.mkdirSync(waiting, { recursive: true })
  b.now += 25 * 3_600_000
  for (const fn of ejected) fn({ paneId: 'p1', label: 'P1 SITE', by: 'owner' })
  b.panes.delete('p1')
  a.save(true)
  expect(savedQuestRecords({ [HIRED_KEY]: a.f.persist!() })).toEqual([])
  expect(inFile()).toEqual([[ID, 'done']])
  a.die()
  fs.rmdirSync(waiting)
  const n = start(JSON.parse(fs.readFileSync(layout(), 'utf8')))
  await n.looks(12)
  expect(known(n.log)).toEqual([['done', end]])
})

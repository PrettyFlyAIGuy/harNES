/** A CODEX PANE'S SUBAGENTS ARE ON RECORD like every other helper: through a new conversation, a close and a restart. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getAdapter } from '../src/agents'
import { questStanding } from '@core/questView'
import { createEventBus } from '../src/main/events'
import { createOwedReads } from '../src/main/owedReads'
import { paneRemoved } from '../src/main/paneRemoval'
import { QuestStore } from '../src/main/quests'
import { readAdapterPane } from '../src/main/reading'
import { makePane } from './helpers/pane'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-kids-')) })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }) })
const T = Date.now() - 60_000
const ev = (at: number, payload: object) => `${JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'event_msg', payload })}\n`
const spawn = (id: string, at: number) => ev(at, { type: 'collab_agent_spawn_end', call_id: `c-${id}`, new_thread_id: id, new_agent_nickname: `kid ${id}`, status: 'running' })
const done = (id: string, at: number) => ev(at, { type: 'collab_waiting_end', call_id: `w-${id}`, statuses: { [id]: { completed: 'Done.' } } })
const setup = () => {
  const file = path.join(dir, 'rollout-one.jsonl')
  const at = { file }
  vi.spyOn(getAdapter('codex'), 'locate').mockImplementation(() => at.file)
  return { file, at, pane: makePane({ id: 'c1', slot: 6, agentId: 'codex', startedAt: Date.now() }), quests: new QuestStore() }
}
const stored = (q: QuestStore) => q.all().map((r) => [r.nativeId, r.state, r.paneId, r.detachedAt !== null, r.extra?.['receipt'] ?? null])

it('is recorded at work, then done and delivered, and drawn from the record', async () => {
  const { file, pane, quests } = setup()
  fs.writeFileSync(file, spawn('k1', T))
  expect((await readAdapterPane(pane, quests, null))!.mercs).toMatchObject([{ agentId: 'k1', state: 'working', hasReport: false, statusOnly: true }])
  expect(stored(quests)).toEqual([['k1', 'working', 'c1', false, null]])
  fs.appendFileSync(file, done('k1', T + 5_000))
  const r = (await readAdapterPane(pane, quests, null))!
  expect(questStanding(r.mercs[0]!, T + 3 * 3_600_000)).toBe('filed')
  expect(stored(quests)).toEqual([['k1', 'done', 'c1', false, 'delivered']])
  expect(await readAdapterPane(pane, quests, null)).toBe(r)
})
it('one started just before its pane closed is on record, its end the close', async () => {
  const { file, pane } = setup()
  // Nothing is owed on it, so it leaves with its pane: what matters is that the database was told.
  const told: Array<[string, string]> = []
  const quests = new QuestStore({ now: ((first) => () => (first ? ((first = false), T - 5_000) : Date.now()))(true), dropped: (r) => told.push([r.nativeId, r.state]) })
  fs.writeFileSync(file, spawn('k1', T))
  await readAdapterPane(pane, quests, null)
  fs.appendFileSync(file, spawn('k2', T + 1_000))
  paneRemoved(pane, { quests, events: createEventBus() }, 'owner')
  await vi.waitFor(() => expect(told).toEqual([['k2', 'stopped']]))
  expect(stored(quests)).toEqual([['k1', 'stopped', 'c1', true, 'delivered']])
})
it('a pane that went by itself: what it cut off needs the owner', async () => {
  const { file, pane, quests } = setup()
  fs.writeFileSync(file, spawn('k1', T))
  await readAdapterPane(pane, quests, null)
  paneRemoved(pane, { quests, events: createEventBus() })
  expect(stored(quests)).toEqual([['k1', 'stopped', 'c1', true, 'none']])
})
it('a new conversation: the last of the old one is read first, and its rows stay', async () => {
  const { file, at, pane, quests } = setup()
  fs.writeFileSync(file, spawn('k1', T))
  await readAdapterPane(pane, quests, null)
  fs.appendFileSync(file, done('k1', T + 5_000))
  at.file = path.join(dir, 'rollout-two.jsonl')
  fs.writeFileSync(at.file, ev(T, { type: 'task_started', turn_id: 't' }))
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10 * 60_000)
  expect((await readAdapterPane(pane, quests, null))!.mercs).toMatchObject([{ agentId: 'k1', state: 'paid' }])
  expect(stored(quests)).toEqual([['k1', 'done', 'c1', false, 'delivered']])
})
it('after a restart, one that was at work went with the process that ran it', async () => {
  const { file, pane, quests } = setup()
  fs.writeFileSync(file, spawn('k1', T))
  expect((await readAdapterPane(pane, quests, Number.POSITIVE_INFINITY))!.mercs).toMatchObject([{ state: 'left' }])
  expect(stored(quests)).toEqual([['k1', 'stopped', 'c1', false, 'none']])
})

it('a pane that comes back and resumes: the old subagent ends, once, and one the resumed agent starts is a row of its own', async () => {
  for (const same of [true, false]) {
    const { file, at, pane, quests } = setup()
    fs.writeFileSync(file, spawn('k1', T))
    await readAdapterPane(pane, quests, null)
    // The next harNES: Codex goes on in the same record, or in a new one that begins with the old.
    const next = makePane({ id: 'c1', slot: 6, agentId: 'codex', startedAt: Date.now() })
    if (!same) {
      at.file = path.join(dir, 'rollout-resumed.jsonl')
      fs.copyFileSync(file, at.file)
    }
    const since = T + 30_000
    fs.appendFileSync(at.file, spawn('k2', T + 40_000))
    const r = (await readAdapterPane(next, quests, since))!
    await createOwedReads({ quests, panes: new Map([['c1', next]]), events: createEventBus(), noticeDir: null, sleep: async () => {} }).start()
    const rows = (await readAdapterPane(next, quests, since))!.mercs
    expect(r.mercs.filter((m) => m.agentId === 'k2')).toMatchObject([{ state: 'working' }])
    expect(rows.map((m) => [m.agentId, m.state]).sort()).toEqual([['k1', 'left'], ['k2', 'working']])
    expect(quests.all()).toHaveLength(2)
    vi.restoreAllMocks()
  }
})

/** EVERY CHANGE TO A HELPER'S RECORD IS TOLD ONCE; and what a slow quit or a missing pane left open is closed at the next start. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { newRecord, questKey, teardownCovers, type QuestRecord } from '@core/quests'
import { Retry } from '@core/retry'
import { QuestStore } from '../src/main/quests'
import { createReader } from '../src/main/reading'

let dir: string
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quest-changes-')) })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
const NOW = Date.now()
const helper = (o: Partial<QuestRecord> = {}) => newRecord('helper', '00000000000000a1', { sessionId: 's1', paneId: 'p1', ownerProof: 'transcript', attemptId: 'uuid:1', state: 'working', startedAt: NOW - 60_000, lastObservedAt: NOW - 1_000, ...o })

it('a store tells each change once, nothing it read back, and what the owner swept as swept', () => {
  const file = path.join(dir, 'quests.json')
  const told: string[] = []
  const open = () => new QuestStore({ file, onRecord: (r, why) => told.push(`${why} ${r.state}`) })
  const one = open()
  one.settle('s1', [helper()], true)
  one.settle('s1', [helper({ lastObservedAt: NOW })], true)
  one.settle('s1', [helper({ state: 'failed', cause: 'notice: failed', endedAt: NOW })], true)
  expect(told.splice(0)).toEqual(['changed working', 'changed failed'])
  one.saveSync()
  const two = open()
  expect(told).toEqual([])
  two.detachPane('p1', 'P1 W')
  two.clearDetached()
  expect(told).toEqual(['changed failed', 'cleared failed'])
  one.dispose(); two.dispose()
})

const reader = (quests: QuestStore, rows: Map<number, { birth: number | null }>) => createReader({ panes: new Map(), quests, ptyPid: () => null, changed: () => {}, noticeDir: null, procSnapshot: async () => ({ rows, wall: NOW, mono: 0, epoch: 0 }) } as never)

it('a quit that ran out of time to look still stopped what it signalled; not what a look found still there', () => {
  const quests = new QuestStore()
  const r = helper()
  const proc = { pid: 11, birth: 1_000_000 }
  const covers = () => teardownCovers(quests.teardowns()[0]!, questKey(r), 'uuid:1')
  quests.noteTeardown(NOW, NOW - 90_000, { covered: [{ key: questKey(r), attempt: 'uuid:1', proc }], intended: [proc] })
  expect(covers()).toBe(false)
  quests.noteTeardownDelivered(NOW, [{ ...proc, at: NOW }])
  expect(covers()).toBe(true)
  quests.noteTeardownGone(NOW, [], [{ pid: 12, root: 11 }])
  expect(covers()).toBe(false)
  quests.dispose()
})

it('a failed read is asked again always, with a pause that grows, and holds up no other', () => {
  const r = new Retry()
  const pauses: number[] = []
  let now = NOW
  for (let i = 0; i < 9; i++) {
    r.fail('a', now)
    const from = now
    while (!r.due('a', now)) now += 1_000
    pauses.push((now - from) / 1_000)
    expect(r.due('b', from)).toBe(true)
  }
  expect(pauses).toEqual([1, 2, 4, 8, 15, 15, 15, 15, 15])
  r.ok('a')
  r.fail('a', now)
  expect(r.due('a', now + 1_000)).toBe(true)
})

it('a helper saved before receipts were kept, its conversation cleared since: its session is read once, and says its launcher was told', async () => {
  const slug = '-w-ferns'
  const id = 'a00000000000000a1'
  const profile = path.join(dir, 'acct')
  const proj = path.join(profile, 'projects', slug)
  const at = (s: number) => new Date(NOW - 600_000 + s * 1_000).toISOString()
  const L = (o: object) => `${JSON.stringify(o)}\n`
  fs.mkdirSync(path.join(proj, 's1', 'subagents'), { recursive: true })
  fs.writeFileSync(path.join(proj, 's1', 'subagents', `agent-${id}.meta.json`), JSON.stringify({ description: 'Count ferns' }))
  fs.writeFileSync(path.join(proj, 's1', 'subagents', `agent-${id}.jsonl`), L({ type: 'user', uuid: '1', timestamp: at(1), message: { role: 'user', content: 'Count.' } }) + L({ type: 'assistant', timestamp: at(9), message: { id: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Nine.' }] } }))
  fs.writeFileSync(path.join(proj, 's1.jsonl'), L({ type: 'user', timestamp: at(12), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n<summary>Agent "Count ferns" completed</summary>\n</task-notification>` } }))
  const quests = new QuestStore()
  quests.settle('s1', [helper({ profile, state: 'done', endedAt: NOW - 590_000, extra: { agentId: id, slug } })], false, profile)
  reader(quests, new Map())
  await vi.waitFor(() => expect(quests.all()[0]!.extra).toMatchObject({ receipt: 'delivered' }))
  quests.dispose()
})

it('the clock set back past the pane\'s start: what its helpers write since is still that process\'s', async () => {
  const { agentSince } = await import('../src/main/reading')
  const pane = { launched: { line: '', at: Date.now() + 3_600_000 }, adoptedId: null, kind: 'agent' } as never
  expect(agentSince(pane, true)).toBeLessThanOrEqual(Date.now())
})

it.each([['still runs: not said to have stopped what ran in it', 0, true], ['gone, though the first looks fail', 2, false]] as Array<[string, number, boolean]>)('at the next start, a process the quit signalled %s', async (_n, fails, runs) => {
  const quests = new QuestStore()
  const r = helper()
  const proc = { pid: 11, birth: 1_000_000 }
  const covers = () => teardownCovers(quests.teardowns()[0]!, questKey(r), 'uuid:1')
  quests.noteTeardown(NOW, NOW - 90_000, { covered: [{ key: questKey(r), attempt: 'uuid:1', proc }], processes: [proc] })
  let left = fails
  createReader({ panes: new Map(), quests, ptyPid: () => null, changed: () => {}, noticeDir: null, procSnapshot: async () => { if (left-- > 0) throw new Error('ps timed out'); return { rows: new Map(runs ? [[11, { birth: 1_000_000 }]] : []), wall: NOW, mono: 0, epoch: 0 } } } as never)
  // Nothing is said while no look has worked.
  expect(covers()).toBe(false)
  await vi.waitFor(() => expect(quests.teardowns()[0]!.looking).toBeUndefined(), 5_000)
  expect(covers()).toBe(!runs)
  quests.dispose()
})

/** A HELPER'S RECORD THAT CANNOT BE READ is asked for again though nothing on disk moves: only a read that tried counts as a failure. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SessionWatcher } from '../src/main/watcher'
import { QuestStore } from '../src/main/quests'

const S = '11111111-2222-4333-8444-555555555555', K = '00000000000000a1'
const T = Date.UTC(2026, 11, 22, 9)
const iso = (s: number) => new Date(T + s * 1_000).toISOString()
const L = (o: object) => `${JSON.stringify(o)}\n`
let root: string, child: string, w: SessionWatcher, now = 0
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T })
  now = T
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'read-again-')))
  const sub = path.join(root, 'slug', S, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(root, 'slug', `${S}.jsonl`), L({ type: 'user', uuid: 'l1', timestamp: iso(-30), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] }, toolUseResult: { status: 'async_launched', agentId: `a${K}`, description: 'Count ferns' } }))
  child = path.join(sub, `agent-a${K}.jsonl`)
  fs.writeFileSync(path.join(sub, `agent-a${K}.meta.json`), JSON.stringify({ description: 'Count ferns' }))
  fs.writeFileSync(child, L({ type: 'user', uuid: 'u1', timestamp: iso(-29), message: { role: 'user', content: 'Count.' } }) + L({ type: 'assistant', uuid: 'a1', timestamp: iso(-5), message: { id: 'm', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Twelve ferns.' }] } }))
  w = new SessionWatcher(S, 'slug', () => {}, root, null, new QuestStore())
  w.setAgentRun(T - 3_600_000)
})
afterEach(() => { w.dispose(); fs.chmodSync(child, 0o644); vi.useRealTimers(); fs.rmSync(root, { recursive: true, force: true }) })
/** A second of the app: one read. */
const tick = async (n: number) => { let r; for (let i = 0; i < n; i++) { now += 1_000; vi.setSystemTime(now); r = await w.read() } return r!.mercs[0] }

it.each([[1], [2], [5], [40], [600]])('unreadable for %i s, then readable with nothing written: right within the longest pause, and whole again for whoever waits', async (seconds) => {
  fs.chmodSync(child, 0)
  await tick(seconds)
  expect(w.helperCoverage()).not.toBe('complete')
  fs.chmodSync(child, 0o644)
  const ticket = w.requestFresh()
  const m = await tick(16)
  expect(w.helperCoverage()).toBe('complete')
  expect(m!.state).not.toBe('joined')
  expect(m!.outcome).toBeDefined()
  expect(w.readSince(ticket)).toBe(true)
})
it('while it cannot be read it is tried less and less often, never every second', async () => {
  const open = vi.spyOn(fs.promises, 'open')
  fs.chmodSync(child, 0)
  await tick(5)
  open.mockClear()
  await tick(60)
  const tries = open.mock.calls.filter(([f]) => String(f) === child).length
  expect(tries).toBeGreaterThanOrEqual(3)
  expect(tries).toBeLessThan(20)
})

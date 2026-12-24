/**
 * A HELPER STOPPED AND WOKEN AGAIN (2026-12-23). Its record then says only that it works, and a command that went with the
 * stop asked for the owner as one nobody was told of. Every stop the lead's transcript tells of is kept, and the one nearest to the command's end is meant.
 */
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QuestStore, helperStoppedAt, setBoardQuests } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '5f43bc5e-fa35-4297-8716-18cd4855a14d'
const SLUG = '-Users-test-projects-app'
const MATE = 'afern-1c2d3e4f5a6b7c8d'
const T0 = Date.UTC(2026, 11, 23, 12)
const at = (s: number) => T0 + s * 1000
const iso = (s: number) => new Date(at(s)).toISOString()
const line = (o: unknown) => JSON.stringify(o) + '\n'
const call = (s: number, id: string, name: string, input: unknown) => line({ type: 'assistant', timestamp: iso(s), message: { content: [{ type: 'tool_use', id, name, input }] } })
const answer = (s: number, id: string, toolUseResult: unknown) => line({ type: 'user', timestamp: iso(s), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] }, toolUseResult })
const spawned = call(0, 't1', 'Agent', { name: 'fern', description: 'Count ferns', prompt: 'go' }) + answer(1, 't1', { status: 'teammate_spawned', agentId: MATE, agent_id: MATE, name: 'fern' })
const stop = (s: number, id: string, who = 'fern', what = 'Count ferns') => call(s, id, 'TaskStop', { task_id: who }) + answer(s + 1, id, { message: `Successfully stopped task: x (${what})`, task_id: 'txq', task_type: 'in_process_teammate', command: what })
const mate = (...wakes: number[]) => wakes.map((s) => line({ type: 'user', uuid: `u${s}`, timestamp: iso(s), isSidechain: true, message: { role: 'user', content: '<teammate-message teammate_id="team-lead">go on</teammate-message>' } }) + line({ type: 'assistant', timestamp: iso(s + 2), isSidechain: true, message: { id: `m${s}`, model: 'claude-opus-5-6', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `b${s}`, name: 'Read', input: {} }], usage: { input_tokens: 1, output_tokens: 1 } } })).join('')

let root: string
beforeEach(async () => { root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-stops-')) })
afterEach(async () => { setBoardQuests(null); await fsp.rm(root, { recursive: true, force: true }) })

async function read(parent: string, child: string, index: string | null = null): Promise<void> {
  const sub = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(sub, { recursive: true })
  await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), parent)
  await fsp.writeFile(path.join(sub, `agent-${MATE}.jsonl`), child)
  await fsp.writeFile(path.join(sub, `agent-${MATE}.meta.json`), JSON.stringify({ agentType: 'fern', name: 'fern', description: 'Count ferns', taskKind: 'in_process_teammate' }))
  const store = new QuestStore()
  setBoardQuests(store)
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, index, store)
  try { await w.read(); await w.read() } finally { w.dispose() }
}
const stoppedNear = (s: number) => { const t = helperStoppedAt(SESSION, MATE, null, at(s)); return t === null ? null : (t - T0) / 1000 }

describe('first read after the helper was woken again', () => {
  it('the stop is known all the same', async () => {
    await read(spawned + stop(100, 's1'), mate(2, 120))
    expect(stoppedNear(101)).toBe(101)
  })
  it('stopped twice: the stop nearest to the command\'s end, for each', async () => {
    await read(spawned + stop(100, 's1') + stop(300, 's2'), mate(2, 120, 320))
    expect([stoppedNear(101), stoppedNear(302)]).toEqual([101, 301])
  })
  it('never stopped, or another helper stopped: nothing', async () => {
    await read(spawned, mate(2, 120))
    expect(stoppedNear(101)).toBeNull()
    await read(spawned + stop(100, 's1', 'moss', 'Sort moss'), mate(2, 120))
    expect(stoppedNear(101)).toBeNull()
  })
})

it('an update: what an older version kept of the chat (notices-v11) has no such stops, so the chat is read again', async () => {
  const index = path.join(root, 'notices'), parent = spawned + stop(100, 's1') + stop(300, 's2')
  await read(parent, mate(2, 120, 320), index)
  const [name] = (await fsp.readdir(index)).filter((f) => f.endsWith('.json'))
  const kept = JSON.parse(await fsp.readFile(path.join(index, name!), 'utf8')) as { kind: string; facts: { stops?: unknown } }
  expect(kept.facts.stops).toBeDefined()
  delete kept.facts.stops
  await fsp.writeFile(path.join(index, name!), JSON.stringify({ ...kept, kind: 'notices-v11' }))
  await read(parent, mate(2, 120, 320), index)
  expect([stoppedNear(101), stoppedNear(302)]).toEqual([101, 301])
})

/**
 * FIRST LAUNCH: A VERDICT FROM AN EARLY PAGE IS PROVISIONAL. While
 * the parent read has not reached its end, a helper is drawn as last recorded
 * (or as read so far, marked checked) and nothing is written to its record;
 * once the read passes the notice, the verdict stands.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { newRecord, questKey } from '../src/core/quests'
import { QuestStore } from '../src/main/quests'
import { PAGING, SessionWatcher } from '../src/main/watcher'

const SESSION = '55555555-2222-3333-4444-555555555555'
const SLUG = '-home-fixture-r5'
const AGENT = 'a0123456789abcdef'
const KEY = '0123456789abcdef'
const T0 = Date.parse('2026-12-11T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
let parent: string
let subagents: string
const page = PAGING.parentBytes

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r5w-'))
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
  PAGING.parentBytes = 64 * 1024
})
afterEach(async () => {
  PAGING.parentBytes = page
  await fsp.rm(root, { recursive: true, force: true })
})

const launchRow = (toolUseId: string, ms: number) => JSON.stringify({
  type: 'user', timestamp: at(ms), uuid: `l-${toolUseId}`,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Helper' },
})
const noticeRow = (toolUseId: string, ms: number) => JSON.stringify({
  type: 'queue-operation', operation: 'enqueue', timestamp: at(ms),
  content: `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>completed</status>\n<summary>[summary]</summary>\n</task-notification>`,
})
const filler = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ type: 'system', timestamp: at(1_000 + i), uuid: `f-${i}`, content: `[text:${'x'.repeat(900)}]` }))

function write() {
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Helper' }))
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    JSON.stringify({ type: 'assistant', timestamp: at(30_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
  ].join('\n') + '\n')
  // The notice is ~600 KB in: several pages after the launch.
  fs.writeFileSync(parent, [launchRow('toolu_launch', 0), ...filler(600), noticeRow('toolu_launch', 900_000)].join('\n') + '\n')
}

const recKey = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: KEY })

describe('a helper read from an early parent page', () => {
  it('with no record yet: drawn as read so far, marked checked, and nothing recorded until the notice is reached', async () => {
    write()
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    const first = (await w.read()).mercs.find((m) => m.agentId === AGENT)!
    expect(w.helperCoverage()).toBe('partial')
    expect(first.checkedAt).toBeDefined()
    expect(quests.get(recKey)).toBeUndefined()
    let last = first
    for (let i = 0; i < 30 && w.helperCoverage() !== 'complete'; i++) last = (await w.read()).mercs.find((m) => m.agentId === AGENT)!
    expect(w.helperCoverage()).toBe('complete')
    expect(last.checkedAt).toBeUndefined()
    expect(last.outcome?.state ?? last.state).not.toBe('working')
    expect(quests.get(recKey)?.state).toBe('done')
    w.dispose()
  })

  it('with a record: drawn as last recorded, and the record is not overwritten by the early page', async () => {
    write()
    const quests = new QuestStore()
    const saved = newRecord('helper', KEY, { sessionId: SESSION, state: 'failed', attemptId: 'tool:toolu_launch', lastObservedAt: T0 + 5, title: 'Helper', endedAt: T0 + 4, ownerProof: 'transcript', extra: { agentId: AGENT } })
    quests.settle(SESSION, [saved], false)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    const first = (await w.read()).mercs.find((m) => m.agentId === AGENT)!
    expect(first.checkedAt).toBe(quests.get(recKey)!.lastObservedAt)
    expect(quests.get(recKey)!.state).toBe('failed')
    w.dispose()
  })
})

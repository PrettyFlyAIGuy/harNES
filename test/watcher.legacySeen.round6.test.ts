/**
 * FIRST LAUNCH ON A BOARD FROM AN OLDER VERSION: two panes each
 * have a v1 "seen" mark (~/.harnes/cache/mercs/<session>.json, shape
 * `{"v":1,"read":["<key>"],"cleared":{}}`, here scrubbed) for a helper that is
 * DONE, under a parent hundreds of MiB long, so the first read is paged. The
 * imported mark is a legacy record with nothing behind it; it must not make
 * the watcher withhold the helper (it was in no list and no count until the
 * parent finished). The helper is listed, seen, at every page of the read.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { questKey } from '../src/core/quests'
import { QuestStore } from '../src/main/quests'
import { PAGING, SessionWatcher } from '../src/main/watcher'

const SESSION = '66666666-2222-3333-4444-555555555555'
const SLUG = '-home-fixture-r6'
const AGENT = 'ac7c187dbdc07d142'
const KEY = 'c7c187dbdc07d142'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
let home: string
let parent: string
let subagents: string
const page = PAGING.parentBytes

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r6w-'))
  home = path.join(root, 'harnes')
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
  await fsp.mkdir(path.join(home, 'cache', 'mercs'), { recursive: true })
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
const filler = (n: number, from: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ type: 'system', timestamp: at(from + i), uuid: `f-${from}-${i}`, content: `[text:${'x'.repeat(900)}]` }))

function write(legacy: unknown) {
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Helper' }))
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    JSON.stringify({ type: 'assistant', timestamp: at(30_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:30]' }] } }),
  ].join('\n') + '\n')
  // The notice early, then ~600 KB of later history: the helper is DONE, the parent many pages long.
  fs.writeFileSync(parent, [launchRow('toolu_launch', 0), ...filler(20, 1_000), noticeRow('toolu_launch', 60_000), ...filler(600, 100_000)].join('\n') + '\n')
  fs.writeFileSync(path.join(home, 'cache', 'mercs', `${SESSION}.json`), JSON.stringify(legacy))
}

const recKey = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: KEY })

describe('a helper with a legacy seen mark, on a paged first read', () => {
  it('is listed, with its seen mark, at every page of the read, and recorded seen at the end', async () => {
    write({ v: 1, read: [KEY], cleared: {} })
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, path.join(home, 'cache', 'notices'), quests)
    let pages = 0
    for (let i = 0; i < 40; i++) {
      const r = await w.read()
      const m = r.mercs.find((x) => x.agentId === AGENT)
      expect(m, `page ${i}`).toBeDefined()
      expect(m!.read, `page ${i}`).toBe(true)
      pages++
      if (w.helperCoverage() === 'complete') break
    }
    expect(pages).toBeGreaterThan(2)
    expect(w.helperCoverage()).toBe('complete')
    expect(quests.get(recKey)?.state).toBe('done')
    expect(quests.get(recKey)?.seenAttempt).toBe(quests.get(recKey)?.attemptId)
    w.dispose()
  })

  it('a legacy CLEAR on the attempt it was read at still hides it while the read is paged; one on another stamp does not', async () => {
    write({ v: 1, read: [], cleared: {} })
    const sm = fs.statSync(path.join(subagents, `agent-${AGENT}.meta.json`))
    const st = fs.statSync(path.join(subagents, `agent-${AGENT}.jsonl`))
    // A v1 CLEAR is the file stamp it was cleared at, as the watcher spells it.
    const stamp = `${sm.size}:${sm.mtimeMs}|${st.size}:${st.mtimeMs}`
    for (const [cleared, listed] of [[stamp, false], ['1:2|3:4', true]] as const) {
      fs.writeFileSync(path.join(home, 'cache', 'mercs', `${SESSION}.json`), JSON.stringify({ v: 1, read: [], cleared: { [KEY]: cleared } }))
      const quests = new QuestStore()
      const w = new SessionWatcher(SESSION, SLUG, () => {}, root, path.join(home, 'cache', 'notices'), quests)
      const first = await w.read()
      expect(w.helperCoverage()).toBe('partial')
      expect(first.mercs.some((x) => x.agentId === AGENT)).toBe(listed)
      w.dispose()
    }
  })
})

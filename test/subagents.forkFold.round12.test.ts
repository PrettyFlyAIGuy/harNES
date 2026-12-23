/**
 * ROUND 12: A FORK'S OWN ROWS START AT ITS LAUNCH ROW.
 *
 * An inline fork's record opens with its parent's transcript copied in, the
 * parent's own timestamps and usage kept (a real one folded more than twice its tokens when read
 * from its first row instead of its launch row). Everything folded for a helper
 * now comes only from rows at or after its last `<fork-boilerplate>` row:
 * tokens, the newest answer and its stop, the model and effort, the
 * deliveries. Its start is its launch row's time when the parent holds no launch line (it can
 * hold only notices for the call), never a copied row's.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { activityFromFacts, emptyAgentFacts, foldAgentEntries } from '../src/core/subagents'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const T0 = Date.parse('2026-11-23T19:54:16Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const said = (id: string, ms: number, model: string, input: number, output: number, stop: string | null = 'end_turn') => ({
  type: 'assistant', isSidechain: true, uuid: `${id}-${ms}`, timestamp: at(ms),
  message: { id, role: 'assistant', model, stop_reason: stop, content: [{ type: 'text', text: 'Placeholder' }], usage: { input_tokens: input, output_tokens: output } },
  effort: model === 'claude-fable-5-2' ? 'high' : 'low',
})
const copied = [
  { type: 'user', isSidechain: true, uuid: 'copied-1', timestamp: at(0), message: { role: 'user', content: 'This session is being continued from a previous conversation. [parent summary]' } },
  said('msg_parent_1', 1_000, 'claude-fable-5-2', 30_000, 2_000),
  said('msg_parent_2', 2_000, 'claude-fable-5-2', 31_000, 3_000),
]
const LAUNCH_MS = 33 * 60_000
const launch = {
  type: 'user', isSidechain: true, uuid: 'launch-311', timestamp: at(LAUNCH_MS),
  message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'toolu_fork_call', content: [{ type: 'text', text: 'Fork started.' }] },
    { type: 'text', text: '<fork-boilerplate>\n[rules]\n</fork-boilerplate>\nFork directive.' },
  ] },
}
const own = [said('msg_own_1', LAUNCH_MS + 5_000, 'claude-opus-5-5', 40, 60)]

describe('a fork\'s fold starts at its launch row', () => {
  it('tokens are the fork\'s own rows\' only', () => {
    const f = foldAgentEntries(emptyAgentFacts(true), [...copied, launch, ...own])
    expect(f.tokens).toBe(100)
  })

  it('before its own first answer, the parent\'s copied model, effort and last answer are not the fork\'s', () => {
    const a = activityFromFacts(foldAgentEntries(emptyAgentFacts(true), [...copied, launch]))
    expect(a.model).toBeNull()
    expect(a.effort).toBeNull()
    expect(a.lastAssistantAt).toBeNull()
    expect(a.tokens).toBe(0)
  })

  it('folded across a checkpoint the same', () => {
    const saved = JSON.parse(JSON.stringify(foldAgentEntries(emptyAgentFacts(true), copied)))
    expect(foldAgentEntries(saved, [launch, ...own]).tokens).toBe(100)
  })
})

describe('a fork\'s start', () => {
  const SESSION = '12121212-5555-4333-8444-555555555555'
  const SLUG = '-home-fixture-r12f'
  const AGENT = 'a1ab6234863140bd6'
  let root: string
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r12f-'))
    const sub = path.join(root, SLUG, SESSION, 'subagents')
    await fsp.mkdir(sub, { recursive: true })
    // The parent holds no launch line for it, only notices for its call.
    fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), JSON.stringify({ type: 'assistant', uuid: 'p0', timestamp: at(0), message: { role: 'assistant', content: [{ type: 'text', text: 'parent' }] } }) + '\n')
    fs.writeFileSync(path.join(sub, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'fork', isFork: true, description: 'Fork' }))
    fs.writeFileSync(path.join(sub, `agent-${AGENT}.jsonl`), [...copied, launch, ...own].map((e) => JSON.stringify(e)).join('\n') + '\n')
  })
  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true })
  })

  it('is its launch row\'s time, not its first copied row\'s', async () => {
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, new QuestStore())
    const m = (await w.read()).mercs.find((x) => x.agentId === AGENT)
    w.dispose()
    expect(m?.startedAt).toBe(T0 + LAUNCH_MS)
    expect(m?.tokens).toBe(100)
  })
})

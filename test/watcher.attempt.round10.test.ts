/**
 * A HELPER'S ATTEMPT IS A FUNCTION OF ITS RECORD ALONE.
 *
 * Comparing every helper's attempt on a real board found hundreds of rows whose name
 * depended on how much of the record was read: a record past
 * TAIL_BYTES was read cold from its tail until an answer, so its launch prompt
 * (line 1) and any delivery before the tail were never folded, and the row was
 * named by its launch call; read from line 1 the same helper was named by line
 * 1's uuid. A CLEAR, seen or owner mark saved under one name then missed the
 * row under the other. And Claude Code's interrupt marker ("[Request
 * interrupted by user for tool use]") counted as
 * a delivery and started an attempt.
 *
 * The rule now: every attempt is named by the uuid of the delivery
 * that starts it, the first (the launch prompt) included; a launch call
 * (`tool:`) names nothing, and is only an alias for marks saved in rounds 10
 * and 11.
 * A tail read scans the part before the tail for deliveries first. Shapes are
 * the real records' (a plain-text launch prompt on line 1,
 * megabytes of tool results after it), with placeholder text.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { newRecord, questKey } from '../src/core/quests'
import { activityFromFacts, emptyAgentFacts, foldAgentEntries, helperVerdict, isWake } from '../src/core/subagents'
import { TAIL_BYTES } from '../src/core/transcript'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '10101010-2222-4333-8444-555555555555'
const SLUG = '-home-fixture-r10'
const AGENT = 'a4309f7c75bd8290c'
const KEY = '4309f7c75bd8290c'
const LAUNCH = 'toolu_01aR4nSd0OsUGfmr3OlsV4wg'
const T0 = Date.parse('2026-12-11T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
let home: string
let subagents: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r10a-'))
  home = path.join(root, 'harnes')
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
})
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

const L = (o: unknown) => JSON.stringify(o)
/** The launch prompt, as line 1 of a real helper record: a plain-text user row. */
const prompt = (uuid: string, ms: number) => L({ type: 'user', timestamp: at(ms), uuid, message: { role: 'user', content: 'Placeholder task' } })
/** A later delivery: a coordinator's message (it carries an origin). */
const delivery = (uuid: string, ms: number) => L({ type: 'user', timestamp: at(ms), uuid, origin: { kind: 'coordinator' }, message: { role: 'user', content: 'Placeholder follow-up' } })
const interrupt = (uuid: string, ms: number) => L({ type: 'user', timestamp: at(ms), uuid, message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } })
const answer = (uuid: string, ms: number, stop: string | null = null) => L({ type: 'assistant', timestamp: at(ms), uuid, message: { role: 'assistant', stop_reason: stop, content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'Read', input: {} }] } })
const done = (uuid: string, ms: number) => L({ type: 'assistant', timestamp: at(ms), uuid, message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Placeholder answer' }] } })
/** A tool result about 100 KB long: three of them push a record past TAIL_BYTES. */
const result = (uuid: string, ms: number) => L({ type: 'user', timestamp: at(ms), uuid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: 'x'.repeat(100 * 1024) }] } })
const bulk = (from: number, n: number) => Array.from({ length: n }, (_, i) => [answer(`b${from + i}`, from + i * 10), result(`b${from + i}`, from + i * 10 + 5)]).flat()

const parentLines = () => [
  L({ type: 'user', timestamp: at(0), uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: LAUNCH, content: '[text:10]' }] }, toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Helper' } }),
]
function write(child: string[]) {
  fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), parentLines().join('\n') + '\n')
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), L({ agentType: 'general-purpose', description: 'Helper', toolUseId: LAUNCH }))
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), child.join('\n') + '\n')
}
/** The attempt a whole read from line 1 names: the reference every read must agree with. */
function wholeAttempt(child: string[]): string | null {
  const a = activityFromFacts(foldAgentEntries(emptyAgentFacts(true), child.map((l) => JSON.parse(l))))
  return helperVerdict({ teammate: false, hasOutput: true, activity: a, launchToolUseId: LAUNCH, lastWriteMs: null, agentSince: null } as never).attempt
}
async function readAttempt(quests = new QuestStore(), index: string | null = path.join(home, 'notices')) {
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, index, quests)
  const r = await w.read()
  w.dispose()
  return { merc: r.mercs.find((m) => m.agentId === AGENT), quests }
}

describe('tail read and whole read name the same attempt', () => {
  it('the launch prompt on line 1, megabytes after it: the first attempt, by its launch row', async () => {
    const child = [prompt('7dbcf477-0000-4000-8000-000000000001', 100), ...bulk(1_000, 4), done('z', 9_000)]
    write(child)
    expect(fs.statSync(path.join(subagents, `agent-${AGENT}.jsonl`)).size).toBeGreaterThan(TAIL_BYTES)
    expect(wholeAttempt(child)).toBe('uuid:7dbcf477-0000-4000-8000-000000000001')
    expect((await readAttempt()).merc?.attempt).toBe('uuid:7dbcf477-0000-4000-8000-000000000001')
  })

  it('a later delivery before the tail is found: the attempt is its uuid, read cold, and after a restart from the checkpoint', async () => {
    const child = [prompt('w1', 100), done('d1', 500), delivery('w2-later', 1_000), ...bulk(2_000, 4), done('z', 9_000)]
    write(child)
    expect(wholeAttempt(child)).toBe('uuid:w2-later')
    expect((await readAttempt()).merc?.attempt).toBe('uuid:w2-later')
    // Restart: a new watcher reads the saved checkpoint, and names it the same.
    expect((await readAttempt()).merc?.attempt).toBe('uuid:w2-later')
    // A delivery written since is read forward: a new attempt, by its uuid.
    fs.appendFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [delivery('w3', 10_000), answer('a3', 10_500)].join('\n') + '\n')
    expect((await readAttempt()).merc?.attempt).toBe('uuid:w3')
  })

  it('without a notice index (no checkpoint), the same', async () => {
    const child = [prompt('w1', 100), done('d1', 500), delivery('w2-later', 1_000), ...bulk(2_000, 4), done('z', 9_000)]
    write(child)
    expect((await readAttempt(new QuestStore(), null)).merc?.attempt).toBe('uuid:w2-later')
  })
})

describe('an interrupt marker is not a delivery', () => {
  it('starts no attempt', async () => {
    const row = JSON.parse(interrupt('584b205a', 3_000))
    expect(isWake(row)).toBe(false)
    expect(isWake({ ...row, message: { role: 'user', content: '[Request interrupted by user]' } })).toBe(false)
    expect(isWake({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'This session is being continued...' } })).toBe(false)
    const child = [prompt('w1', 100), answer('a1', 1_000), interrupt('584b205a', 3_000), done('z', 9_000)]
    write(child)
    expect(wholeAttempt(child)).toBe('uuid:w1')
    expect((await readAttempt()).merc?.attempt).toBe('uuid:w1')
  })
})

describe('a mark saved under the first attempt\'s former name still applies', () => {
  const recKey = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: KEY })
  const saved = (over: Record<string, unknown>) => {
    const q = new QuestStore()
    q.settle(SESSION, [newRecord('helper', KEY, { sessionId: SESSION, state: 'done', attemptId: `tool:${LAUNCH}`, endedAt: T0 + 9_000, ...over } as never)], false)
    return q
  }
  const child = () => [prompt('w1', 100), ...bulk(1_000, 4), done('z', 9_000)]

  it('seen under its launch call (rounds 10 and 11 named it so): the row is still seen, the mark carried to the launch row (round 12)', async () => {
    write(child())
    const { merc, quests } = await readAttempt(saved({ seenAttempt: `tool:${LAUNCH}` }))
    expect(merc?.attempt).toBe('uuid:w1')
    expect(merc?.read).toBe(true)
    expect(quests.get(recKey)?.seenAttempt).toBe('uuid:w1')
  })

  it('cleared under its launch call: the row stays cleared', async () => {
    write(child())
    const { merc, quests } = await readAttempt(saved({ clearedAttempt: `tool:${LAUNCH}` }))
    expect(merc).toBeUndefined()
    expect(quests.get(recKey)?.clearedAttempt).toBe('uuid:w1')
  })

  it('a later attempt is not marked by the first one\'s former name', async () => {
    write([prompt('w1', 100), done('d1', 500), delivery('w2', 1_000), ...bulk(2_000, 4), done('z', 9_000)])
    const { merc } = await readAttempt(saved({ seenAttempt: `tool:${LAUNCH}` }))
    expect(merc?.attempt).toBe('uuid:w2')
    expect(merc?.read).not.toBe(true)
  })
})

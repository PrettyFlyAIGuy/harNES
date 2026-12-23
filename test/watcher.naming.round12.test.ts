/**
 * ROUND 12: A HELPER'S ATTEMPT NAME IS A FUNCTION OF ITS OWN
 * RECORD FILE ALONE.
 *
 * Replays found names that still hung on other files:
 * 1. Named teammates (many helpers part-way)
 *    have no `toolUseId` in their meta: named by line 1's uuid until the
 *    parent's launch line, far down the record, was read, then by the
 *    launch call. And a meta file is born or rewritten after the record's
 *    first line on most sampled helpers, so it cannot name either.
 * 2. Forks: most copy the parent's transcript inline (no
 *    fork-context-ref) and their `<fork-boilerplate>` launch row sits deep in the record. The
 *    copied rows before it, a copied
 *    coordinator message among them, are context, never deliveries.
 *
 * The rule: every attempt is named `uuid:<the delivery row that starts it>`,
 * the first included (its launch row: the first delivery, or a fork's
 * `<fork-boilerplate>` row). The launch call names nothing; a mark saved
 * under it in rounds 10 and 11 still finds the first attempt.
 * Shapes are the real records', text replaced by placeholders.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { activityFromFacts, emptyAgentFacts, foldAgentEntries, helperVerdict } from '../src/core/subagents'
import { TAIL_BYTES } from '../src/core/transcript'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '12121212-2222-4333-8444-555555555555'
const SLUG = '-home-fixture-r12'
const AGENT = 'a180a7405448ab7ff'
const LAUNCH = 'toolu_01s2HKsHD7YYTBAZVYCHdGHD'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const L = (o: unknown) => JSON.stringify(o)

let root: string
let subagents: string
let parent: string
let file: string
let meta: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r12n-'))
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  file = path.join(subagents, `agent-${AGENT}.jsonl`)
  meta = path.join(subagents, `agent-${AGENT}.meta.json`)
  await fsp.mkdir(subagents, { recursive: true })
})
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

const answer = (uuid: string, ms: number) => L({ type: 'assistant', isSidechain: true, uuid, timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'Read', input: {} }] } })
const done = (uuid: string, ms: number) => L({ type: 'assistant', isSidechain: true, uuid, timestamp: at(ms), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Placeholder answer' }] } })
const result = (uuid: string, ms: number, size = 100 * 1024) => L({ type: 'user', isSidechain: true, uuid, timestamp: at(ms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: 'x'.repeat(size) }] } })
const bulk = (from: number, n: number) => Array.from({ length: n }, (_, i) => [answer(`b${from + i}`, from + i * 10), result(`b${from + i}`, from + i * 10 + 5)]).flat()
/** A coordinator's message: `isMeta` with an origin. */
const coordinator = (uuid: string, ms: number) => L({ type: 'user', isSidechain: true, uuid, timestamp: at(ms), isMeta: true, origin: { kind: 'coordinator' }, message: { role: 'user', content: 'The coordinator sent a message while you were working: [placeholder]' } })
/** A fork's launch row: the fork call's result and `<fork-boilerplate>`, in one row. */
const forkLaunch = (uuid: string, ms: number) => L({
  type: 'user', isSidechain: true, uuid, timestamp: at(ms),
  message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'toolu_fork_call', content: [{ type: 'text', text: 'Fork started.' }] },
    { type: 'text', text: '<fork-boilerplate>\nYou are a worker fork. [placeholder]\n</fork-boilerplate>\nPlaceholder task' },
  ] },
})
const forkCall = (ms: number) => L({ type: 'assistant', isSidechain: true, uuid: `fc${ms}`, timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fork_call', name: 'Agent', input: {} }] } })
/** The rows before it: the parent's transcript copied in, a plain-text prompt and a coordinator message among it. */
const copiedContext = () => [
  L({ type: 'system', isSidechain: true, uuid: 's1', timestamp: at(1) }),
  L({ type: 'user', isSidechain: true, uuid: 'copied-prompt', timestamp: at(2), message: { role: 'user', content: 'This session is being continued from a previous conversation. [placeholder]' } }),
  answer('c3', 3), result('c3', 4, 200),
  coordinator('copied-coordinator', 5),
  answer('c6', 6), result('c6', 7, 200),
]
const refHead = () => [
  L({ type: 'fork-context-ref', agentId: AGENT.slice(1), parentSessionId: SESSION, parentLastUuid: 'p1', contextLength: 10 }),
]
/** A named teammate's line 1: its assignment. */
const teammatePrompt = (uuid: string) => L({ type: 'user', isSidechain: true, uuid, timestamp: at(100), message: { role: 'user', content: '<teammate-message teammate_id="team-lead">Placeholder task</teammate-message>' } })
const launchLine = () => L({
  type: 'user', timestamp: at(50), uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: LAUNCH, content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Helper' },
})
const filler = (n: number) => Array.from({ length: n }, (_, i) => L({ type: 'assistant', uuid: `pp${i}`, timestamp: at(10 + i), message: { role: 'assistant', content: [{ type: 'text', text: 'parent' }] } }))

function write(child: string[], opts: { launch?: boolean; metaCall?: boolean } = {}) {
  fs.writeFileSync(parent, [...filler(3), ...(opts.launch === false ? [] : [launchLine()])].join('\n') + '\n')
  fs.writeFileSync(meta, L({ agentType: 'general-purpose', description: 'Helper', ...(opts.metaCall === false ? {} : { toolUseId: LAUNCH }) }))
  fs.writeFileSync(file, child.join('\n') + '\n')
}
const whole = (child: string[]) => activityFromFacts(foldAgentEntries(emptyAgentFacts(true), child.map((l) => JSON.parse(l))))
const wholeName = (child: string[]) => helperVerdict({ teammate: false, hasOutput: true, activity: whole(child), launchToolUseId: LAUNCH, metaToolUseId: LAUNCH, lastWriteMs: null, agentSince: null } as never).attempt
const watcher = (quests = new QuestStore()) => new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
async function readOnce(quests = new QuestStore()) {
  const w = watcher(quests)
  const r = await w.read()
  w.dispose()
  return r.mercs.find((m) => m.agentId === AGENT)
}

describe('a named teammate', () => {
  it('read part-way, before its parent\'s launch line or meta call exist, then whole: the same name', async () => {
    const child = [teammatePrompt('tm-line1'), ...bulk(1_000, 4), done('z', 9_000)]
    write(child, { launch: false, metaCall: false })
    expect(fs.statSync(file).size).toBeGreaterThan(TAIL_BYTES)
    const w = watcher()
    const first = (await w.read()).mercs.find((m) => m.agentId === AGENT)
    expect(first?.attempt).toBe('uuid:tm-line1')
    // The parent's launch line is read later, and the meta gains the call.
    fs.appendFileSync(parent, launchLine() + '\n')
    fs.writeFileSync(meta, L({ agentType: 'general-purpose', description: 'Helper', toolUseId: LAUNCH }))
    const second = (await w.read()).mercs.find((m) => m.agentId === AGENT)
    w.dispose()
    expect(second?.attempt).toBe('uuid:tm-line1')
    // A fresh read of everything names it the same.
    expect((await readOnce())?.attempt).toBe('uuid:tm-line1')
    expect(wholeName(child)).toBe('uuid:tm-line1')
  })
})

describe('a fork, in both forms, is named by its <fork-boilerplate> row', () => {
  it('with fork-context-ref: read cold from its tail and read whole', async () => {
    const child = [...refHead(), forkCall(50), forkLaunch('boiler-ref', 100), ...bulk(1_000, 4), done('z', 9_000)]
    write(child)
    expect(fs.statSync(file).size).toBeGreaterThan(TAIL_BYTES)
    expect(wholeName(child)).toBe('uuid:boiler-ref')
    expect((await readOnce())?.attempt).toBe('uuid:boiler-ref')
  })

  it('with the parent\'s transcript copied inline: read cold and read whole', async () => {
    const child = [...copiedContext(), forkCall(50), forkLaunch('boiler-inline', 100), ...bulk(1_000, 4), done('z', 9_000)]
    write(child)
    expect(fs.statSync(file).size).toBeGreaterThan(TAIL_BYTES)
    expect(whole(child).firstWakeId).toBe('boiler-inline')
    expect(whole(child).laterWakeId).toBeUndefined()
    expect(wholeName(child)).toBe('uuid:boiler-inline')
    expect((await readOnce())?.attempt).toBe('uuid:boiler-inline')
  })

  it('a small inline fork, read from line 1, the same', async () => {
    const child = [...copiedContext(), forkCall(50), forkLaunch('boiler-small', 100), answer('a1', 200), done('z', 300)]
    write(child)
    expect(fs.statSync(file).size).toBeLessThan(TAIL_BYTES)
    expect((await readOnce())?.attempt).toBe('uuid:boiler-small')
  })

  it('a delivery after the launch row is a later attempt, by its own uuid', async () => {
    const child = [...copiedContext(), forkCall(50), forkLaunch('boiler-inline', 100), done('d1', 200), coordinator('real-later', 1_000), ...bulk(2_000, 4), done('z', 9_000)]
    write(child)
    expect(wholeName(child)).toBe('uuid:real-later')
    expect((await readOnce())?.attempt).toBe('uuid:real-later')
  })
})

describe('a copied coordinator message before a fork\'s launch row', () => {
  it('is context, not a delivery: it starts no attempt, read cold or whole', async () => {
    const child = [...copiedContext(), forkCall(50), forkLaunch('boiler', 100), ...bulk(1_000, 4), done('z', 9_000)]
    write(child)
    const a = whole(child)
    expect(a.firstWakeId).toBe('boiler')
    expect(a.laterWakeId).toBeUndefined()
    const merc = await readOnce()
    expect(merc?.attempt).not.toBe('uuid:copied-coordinator')
    expect(merc?.attempt).toBe('uuid:boiler')
  })
})

describe('no launch call names the first attempt', () => {
  it('with the launch line and the meta call present from the start, it is still the launch row', async () => {
    const child = [teammatePrompt('tm-line1'), answer('a1', 200), done('z', 300)]
    write(child)
    expect((await readOnce())?.attempt).toBe('uuid:tm-line1')
  })
})

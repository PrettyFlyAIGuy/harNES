/**
 * Closing a pane while a read is in flight.
 * 1. Closing a pane while a read that will settle its records is in flight
 *    never pulls its helper back out of DETACHED: the disposed watcher does
 *    not publish, and the store never lets an observation naming the pane
 *    that left (or no pane) clear `detachedAt` or re-own the record. A later
 *    look at its session (the host re-check's own watcher) is held the same
 *    way. Only a live pane back under that id takes it back.
 * 2. A pane without a fresh read at quit contributes to no definite count,
 *    and its helpers are not recorded as stopped by the quit.
 * Synthetic fixtures.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { newRecord, observe, questKey } from '../src/core/quests'
import type { Mercenary } from '../src/shared/types'
import { helperQuitReasons, stoppedByQuit } from '../src/main/status'
import { createEventBus } from '../src/main/events'
import { paneRemoved } from '../src/main/paneRemoval'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '99999999-2222-3333-4444-666666666666'
const SLUG = '-home-fixture-r11'
const AGENT = 'aep-runner-9cdbfe8e4354fb92'
const KEY = '9cdbfe8e4354fb92'
const T0 = Date.parse('2026-12-12T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
let parent: string
let subagents: string

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r11-'))
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
})
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

const helperFile = () => path.join(subagents, `agent-${AGENT}.jsonl`)
const toolCall = (n: number) => JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), uuid: `x${n}`, message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: {} }] } })

/** A helper at work (its last turn a tool call), in a parent read whole at once. */
function write() {
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder runner' }))
  fs.writeFileSync(helperFile(), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    toolCall(1),
  ].join('\n') + '\n')
  fs.writeFileSync(parent, JSON.stringify({
    type: 'user', timestamp: at(0), uuid: 'l-1',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_launch', content: '[text:10]' }] },
    toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Placeholder runner' },
  }) + '\n')
}

const owner = { paneId: 'p9', generation: 0, proof: 'launched' as const, label: 'P9 SITE', profile: null }
const recKey = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: KEY })
const pane = (w: SessionWatcher) => ({ id: 'p9', slot: 9, cwd: '/w/site', label: null, watcher: w })

/** A store holding a helper at work, settled from a whole read. */
async function settled() {
  write()
  const quests = new QuestStore()
  let pushes = 0
  const w = new SessionWatcher(SESSION, SLUG, () => { pushes += 1 }, root, null, quests)
  w.setOwner(owner)
  await w.read()
  expect(w.helperCoverage()).toBe('complete')
  expect(quests.get(recKey)).toMatchObject({ paneId: 'p9', detachedAt: null, state: 'working' })
  return { quests, w, pushes: () => pushes }
}

describe('1. a read in flight across the removal', () => {
  it('the read that settles after the close leaves the helper DETACHED with whose it was', async () => {
    const { quests, w } = await settled()
    // The helper wrote again: the next read re-reads it and settles the record.
    fs.appendFileSync(helperFile(), toolCall(2) + '\n')
    const pending = w.read()
    // Closed while that read is in flight (lifecycle removePane: dispose, then paneRemoved).
    w.dispose()
    paneRemoved(pane(w), { quests, events: createEventBus() })
    const detachedAt = quests.get(recKey)!.detachedAt
    expect(detachedAt).toEqual(expect.any(Number))
    await pending
    // The reproduction: the pending read overwrote it with a fresh observation, `detachedAt: null`.
    expect(quests.get(recKey)).toMatchObject({ paneId: 'p9', detachedAt, ownerLabel: 'P9 SITE' })
    expect(quests.detachedRows().map((r) => r.agentId)).toEqual([AGENT])
  })

  it('a later look at the closed pane\'s session (the host re-check\'s own watcher) does not re-own it', async () => {
    const { quests, w } = await settled()
    w.dispose()
    paneRemoved(pane(w), { quests, events: createEventBus() })
    const detachedAt = quests.get(recKey)!.detachedAt
    fs.appendFileSync(helperFile(), toolCall(2) + '\n')
    const late = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    late.setOwner(owner)
    await late.read()
    late.dispose()
    expect(quests.get(recKey)).toMatchObject({ paneId: 'p9', detachedAt })
  })

  it('a live pane back under that id (a conversation resumed in a new pane) takes it back', async () => {
    const { quests, w } = await settled()
    w.dispose()
    paneRemoved(pane(w), { quests, events: createEventBus() })
    quests.paneBack('p9')
    const back = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    back.setOwner(owner)
    fs.appendFileSync(helperFile(), toolCall(2) + '\n')
    await back.read()
    back.dispose()
    expect(quests.get(recKey)).toMatchObject({ paneId: 'p9', detachedAt: null })
  })

  it('a disposed watcher never settles into the store again', async () => {
    const { quests, w } = await settled()
    w.dispose()
    const before = quests.get(recKey)
    fs.appendFileSync(helperFile(), toolCall(2) + '\n')
    await w.read()
    expect(quests.get(recKey)).toBe(before)
  })

  it('the merge: an observation naming the pane that left, or no pane, keeps it DETACHED; another pane re-owns it', () => {
    const prev = newRecord('helper', KEY, { sessionId: SESSION, paneId: 'p9', ownerProof: 'launched', ownerLabel: 'P9 SITE', state: 'working', detachedAt: 5 })
    const seen = (paneId: string | null) => newRecord('helper', KEY, { sessionId: SESSION, paneId, ownerProof: paneId ? 'launched' : 'ambiguous', ownerLabel: 'P9', state: 'working', detachedAt: null })
    expect(observe(prev, seen('p9'))).toMatchObject({ paneId: 'p9', detachedAt: 5, ownerLabel: 'P9 SITE' })
    expect(observe(prev, seen(null))).toMatchObject({ paneId: 'p9', detachedAt: 5, ownerProof: 'launched' })
    expect(observe(prev, seen('p4'))).toMatchObject({ paneId: 'p4', detachedAt: null })
    // The store: the pane is gone, so the same id is refused until it is back.
    const quests = new QuestStore()
    quests.detachPane('p9', 'P9 SITE')
    quests.settle(SESSION, [{ ...prev, detachedAt: null, lastObservedAt: 1 }], true)
    expect(quests.get(recKey)).toMatchObject({ paneId: 'p9', detachedAt: expect.any(Number) })
  })
})

describe('2. the quit with no fresh read', () => {
  const merc = (over: Partial<Mercenary> = {}) =>
    ({ agentId: KEY, label: 'Placeholder', agentType: null, model: null, state: 'working', currentTool: null, tokens: 0, hasReport: true, read: false, finishedAt: null, startedAt: 1, parentKey: null, ...over }) as Mercenary
  const watcher = { helperCoverage: () => 'complete', shownUnconfirmed: () => ({ fresh: [], held: [] }) }

  it('a pane that missed the deadline is in no count: its helpers may still be working', () => {
    const list = [
      { id: 'p9', slot: 9, watcher, lastReading: { mercs: [merc()] } },
      { id: 'p1', slot: 1, watcher, lastReading: { mercs: [merc({ agentId: 'a1' }), merc({ agentId: 'a2' })] } },
    ]
    const [line] = helperQuitReasons(list, new Set(['p1']))
    // The reproduction: a last-tick row was counted under "3 helpers are still working".
    expect(line).toMatch(/\b2 helpers\b/)
    expect(line).toContain('P9')
    expect(line).not.toMatch(/\b3 helpers\b/)
    expect(helperQuitReasons([list[0]!], new Set())).toEqual(['Helpers in P9 are not confirmed yet and may still be working.'])
  })

  it('the teardown records only helpers of panes read fresh at quit', () => {
    const quests = new QuestStore()
    quests.settle(SESSION, [newRecord('helper', KEY, { sessionId: SESSION, paneId: 'p9', ownerProof: 'launched', state: 'working', attemptId: 'a', lastObservedAt: 1 })], true)
    const roots = new Map([['p9', { pid: 10, birth: 1 }]])
    const covered = (fresh?: Set<string>) => quests.atWork((r) => stoppedByQuit(r.paneId, roots, fresh), (r) => roots.get(r.paneId!) ?? null)
    expect(covered(new Set())).toEqual([])
    expect(covered(new Set(['p9'])).map((c) => c.key)).toEqual([recKey])
    expect(covered().map((c) => c.key)).toEqual([recKey])
  })
})

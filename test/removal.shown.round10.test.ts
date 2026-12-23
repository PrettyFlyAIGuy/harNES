/**
 * A pane closed during its first read
 * keeps every helper it was showing at work or held, in DETACHED, as it was
 * shown (a provisional one held, "last checked", never confirmed); and a
 * helper whose files carry a name before its id (`agent-aep-runner-<id>`) is
 * one helper wherever a row's id meets the store. Synthetic fixtures.
 */
import { questStanding } from '@core/questView'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { helperId, newRecord, questKey, teardownCovers } from '../src/core/quests'
import { helperQuitReasons } from '../src/main/status'
import { createEventBus } from '../src/main/events'
import { paneRemoved } from '../src/main/paneRemoval'
import { QuestStore } from '../src/main/quests'
import { PAGING, SessionWatcher } from '../src/main/watcher'

const SESSION = '99999999-2222-3333-4444-555555555555'
const SLUG = '-home-fixture-r10'
const AGENT = 'aep-runner-9cdbfe8e4354fb92'
const KEY = '9cdbfe8e4354fb92'
const T0 = Date.parse('2026-12-11T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
let parent: string
let subagents: string
const page = PAGING.parentBytes

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r10-'))
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
  PAGING.parentBytes = 64 * 1024
})
afterEach(async () => {
  PAGING.parentBytes = page
  await fsp.rm(root, { recursive: true, force: true })
})

const launchRow = (ms: number) => JSON.stringify({
  type: 'user', timestamp: at(ms), uuid: 'l-1',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_launch', content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Placeholder runner' },
})
const filler = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ type: 'system', timestamp: at(1_000 + i), uuid: `f-${i}`, content: `[text:${'x'.repeat(900)}]` }))

/** A helper at work (its last turn a tool call), launched early in a parent that takes several pages to read. */
function write() {
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder runner' }))
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
  ].join('\n') + '\n')
  fs.writeFileSync(parent, [launchRow(0), ...filler(600)].join('\n') + '\n')
}

const owner = { paneId: 'p9', generation: 0, proof: 'launched' as const, label: 'P9 SITE', profile: null }
const recKey = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: KEY })

describe('1. closed during the first read', () => {
  it('a helper shown at work but never stored goes to DETACHED, over with its pane and its outcome unknown, with its full key and attempt', async () => {
    write()
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    w.setOwner(owner)
    const shown = (await w.read()).mercs.find((m) => m.agentId === AGENT)!
    expect(w.helperCoverage()).toBe('partial')
    expect(shown.checkedAt).toBeDefined()
    expect(quests.get(recKey)).toBeUndefined()
    w.dispose()
    // The reproduction: the row vanished, nothing was detached.
    paneRemoved({ id: 'p9', slot: 9, cwd: '/w/site', label: null, watcher: w }, { quests, events: createEventBus() })
    const r = quests.get(recKey)!
    expect(r).toMatchObject({ nativeId: KEY, sessionId: SESSION, paneId: 'p9', attemptId: shown.attempt, detachedAt: expect.any(Number) })
    const [row] = quests.detachedRows()
    // 2026-12-21: a helper runs inside its pane's agent, so it is over; never confirmed at work, so how is not claimed.
    expect(row).toMatchObject({ agentId: AGENT, attempt: shown.attempt, uncertain: { state: 'outcome-unknown' }, endSeenAt: expect.any(Number), owner: { state: 'detached' } })
    expect(questStanding(row!, Date.now())).toBe('needs-you')
  })

  it('a stored record shown held says its outcome is unknown; a confirmed one that its session ended; a finished one leaves', () => {
    const quests = new QuestStore()
    const mk = (id: string, state: 'working' | 'done', at = 'uuid:a1') => newRecord('helper', id, { sessionId: SESSION, paneId: 'p9', attemptId: at, ownerProof: 'launched', state, lastObservedAt: 5, ...(state === 'done' ? { endedAt: 5 } : {}) })
    quests.settle(SESSION, [mk('1111111111111111', 'working'), mk('2222222222222222', 'working'), mk('3333333333333333', 'done')], false)
    const heldKey = questKey(mk('1111111111111111', 'working'))
    const fake = { shownUnconfirmed: () => ({ fresh: [], held: [heldKey] }) }
    paneRemoved({ id: 'p9', slot: 9, cwd: '/w/site', label: null, watcher: fake }, { quests, events: createEventBus() })
    const rows = quests.detachedRows()
    expect(rows.map((m) => [m.agentId, m.uncertain?.state ?? m.stopped?.by])).toEqual([['1111111111111111', 'outcome-unknown'], ['2222222222222222', 'session']])
    expect(quests.get(questKey(mk('3333333333333333', 'done')))).toBeUndefined()
  })

  it('a provisional row cleared before the close (an owner mark) is not brought back', () => {
    const quests = new QuestStore()
    const r = newRecord('helper', KEY, { sessionId: SESSION, paneId: 'p9', attemptId: 'uuid:a1', ownerProof: 'launched', state: 'working', lastObservedAt: 5, extra: { held: true, agentId: AGENT } })
    quests.clear(recKey, 'uuid:a1')
    paneRemoved({ id: 'p9', slot: 9, cwd: '/w/site', label: null, watcher: { shownUnconfirmed: () => ({ fresh: [r], held: [] }) } }, { quests, events: createEventBus() })
    expect(quests.detachedRows()).toEqual([])
  })
})

describe('2. one id for a helper whose files carry a name', () => {
  it('helperId', () => {
    expect(helperId('aep-runner-9cdbfe8e4354fb92')).toBe(KEY)
    expect(helperId('agent-aep-runner-9CDBFE8E4354FB92.jsonl')).toBe(KEY)
    expect(helperId(KEY)).toBe(KEY)
    expect(helperId('reviewer@team')).toBe('reviewer@team')
  })

  const detached = () => {
    const quests = new QuestStore()
    quests.settle(SESSION, [newRecord('helper', KEY, { sessionId: SESSION, paneId: 'p9', attemptId: 'uuid:a1', ownerProof: 'launched', state: 'working', lastObservedAt: 5, extra: { agentId: AGENT } })], false)
    quests.detachPane('p9', 'P9 SITE')
    return quests
  }

  it('CLEAR in DETACHED with the row\'s id (aep-runner-<id>) dismisses it; session, profile and attempt still have to match', () => {
    const quests = detached()
    const [row] = quests.detachedRows()
    expect(row!.agentId).toBe(AGENT)
    expect(quests.clearPicked(null, new Set(), [{ id: row!.agentId, attempt: 'uuid:a2', session: SESSION, profile: null }])).toBe(0)
    expect(quests.clearPicked(null, new Set(), [{ id: row!.agentId, attempt: 'uuid:a1', session: 'other', profile: null }])).toBe(0)
    expect(quests.clearPicked(null, new Set(), [{ id: row!.agentId, attempt: 'uuid:a1', session: SESSION, profile: '/p' }])).toBe(0)
    // The reproduction: this compared `aep-runner-…` with the bare id and left the row.
    expect(quests.clearPicked(null, new Set(), [{ id: row!.agentId, attempt: 'uuid:a1', session: SESSION, profile: null }])).toBe(1)
    expect(quests.detachedRows()).toEqual([])
  })

  it('an older session\'s row: CLEAR and seen by the row\'s id', () => {
    const quests = new QuestStore()
    const r = newRecord('helper', KEY, { sessionId: SESSION, paneId: 'p9', attemptId: 'uuid:a1', ownerProof: 'launched', state: 'lost-contact', lastObservedAt: 5, extra: { agentId: AGENT } })
    quests.settle(SESSION, [r], false)
    expect(quests.seenPicked('p9', new Set(), [{ id: AGENT, attempt: 'uuid:a1', session: SESSION, profile: null }])).toBe(1)
    expect(quests.clearPicked('p9', new Set(), [{ id: AGENT, attempt: 'uuid:a1', session: SESSION, profile: null }])).toBe(1)
  })

  it('a watcher\'s RESULT and owner mark by the row\'s id land on the bare-id record', async () => {
    write()
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    w.setOwner(owner)
    const shown = (await w.read()).mercs.find((m) => m.agentId === AGENT)!
    w.markReportSeen(AGENT, shown.attempt)
    expect(quests.get(recKey)?.seenAttempt).toBe(shown.attempt)
    expect((await w.readReport(AGENT)).file).toContain(KEY)
    w.dispose()
  })
})

describe('round 10 follow-ups: a guessed pane, the quit warning, the teardown record', () => {
  it('a guessed pane closed during its first read: its provisional helper goes to OWNER UNKNOWN, held, full key and attempt', async () => {
    write()
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    // No owner proved: the default (no pane), as a guessed pane's watcher reads.
    const shown = (await w.read()).mercs.find((m) => m.agentId === AGENT)!
    expect(shown.checkedAt).toBeDefined()
    expect(quests.get(recKey)).toBeUndefined()
    w.dispose()
    paneRemoved({ id: 'p5', slot: 5, cwd: '/w/site', label: null, watcher: w }, { quests, events: createEventBus() })
    expect(quests.get(recKey)).toMatchObject({ nativeId: KEY, sessionId: SESSION, paneId: null, ownerProof: 'ambiguous', attemptId: shown.attempt, detachedAt: null })
    expect(quests.detachedRows()).toEqual([])
    const [row] = quests.ownerlessRows(new Set())
    expect(row).toMatchObject({ agentId: AGENT, attempt: shown.attempt, unconfirmed: true, owner: { state: 'unknown' } })
    expect(row!.state).not.toBe('left')
  })

  it('the quit warning names a pane whose only helpers are provisional or held, in no count', () => {
    const watcher = (fresh: number, held: number) => ({
      helperCoverage: () => 'complete',
      shownUnconfirmed: () => ({ fresh: Array.from({ length: fresh }, () => ({})), held: Array.from({ length: held }, () => 'k') }),
    })
    expect(helperQuitReasons([{ id: 'p9', slot: 9, watcher: watcher(1, 0), lastReading: { mercs: [] } }])).toEqual(['Helpers in P9 are not confirmed yet and may still be working.'])
    expect(helperQuitReasons([{ id: 'p9', slot: 9, watcher: watcher(0, 1), lastReading: { mercs: [] } }])).toEqual(['Helpers in P9 are not confirmed yet and may still be working.'])
    // An earlier session's watcher showed it.
    expect(helperQuitReasons([{ id: 'p9', slot: 9, watcher: watcher(0, 0), retired: [watcher(1, 0)], lastReading: { mercs: [] } }])).toEqual(['Helpers in P9 are not confirmed yet and may still be working.'])
    expect(helperQuitReasons([{ id: 'p9', slot: 9, watcher: watcher(0, 0), lastReading: { mercs: [] } }])).toEqual([])
  })

  it('a real first read: the pane is named, nothing counted, and the teardown record covers nothing of it', async () => {
    write()
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    w.setOwner(owner)
    const mercs = (await w.read()).mercs
    expect(w.shownUnconfirmed().fresh.map((r) => r.nativeId)).toEqual([KEY])
    expect(helperQuitReasons([{ id: 'p9', slot: 9, watcher: w, lastReading: { mercs } }])).toEqual(['Helpers in P9 are not confirmed yet and may still be working.'])
    // At quit: no proof it was running, so not covered; it can never read "stopped when harNES quit".
    expect(quests.atWork()).toEqual([])
    quests.noteTeardown(Date.now(), Date.now() - 60_000, { covered: quests.atWork(), processes: [] })
    const [t] = quests.teardowns()
    expect(t!.covered ?? []).toEqual([])
    expect(teardownCovers(t!, recKey, w.shownUnconfirmed().fresh[0]!.attemptId)).toBe(false)
    w.dispose()
  })
})

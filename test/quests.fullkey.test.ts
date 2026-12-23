/**
 * HELPER LOOKUPS BY THE WHOLE KEY: a helper record's key is
 * profile + parent session + helper id, and the same helper id can recur in
 * two sessions of one pane (a /clear, a restore onto an older id). Opening a
 * report, marking a LOST CONTACT row seen, marking listed rows seen and CLEAR
 * must each hit the record of the session (and account) the row names.
 */
import { describe, expect, it, vi } from 'vitest'
import { CH } from '@shared/ipc'
import { cleanPicks, newRecord, pickNames, questKey, recordMerc } from '@core/quests'
import { QuestStore } from '../src/main/quests'
import { registerPanesIpc, type PanesIpcDeps } from '../src/main/ipc/panes'
import { createBoard } from '../src/main/board'
import { createPrefs } from '../src/main/prefs'
import type { Lifecycle } from '../src/main/lifecycle'
import { sweepPicks, whoOf } from '../src/renderer/components/QuestRail'
import type { IpcRouter } from '../src/main/ipc/router'
import { makePane } from './helpers/pane'

function router() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const add = (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn)
  const ipc: IpcRouter = { handle: add, on: add }
  return { ipc, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) as any } // eslint-disable-line
}

const ID = 'c173709894572e30'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'

const helper = (sessionId: string, over: object = {}) =>
  newRecord('helper', ID, { sessionId, paneId: 'a', attemptId: `uuid:${sessionId}`, state: 'lost-contact', title: `in ${sessionId.slice(0, 2)}`, ...over })

function harness(store: QuestStore, watchers: { current?: object; retired?: object[] } = {}) {
  const r = router()
  const pane = makePane({ id: 'a', watcher: (watchers.current ?? null) as never, retired: (watchers.retired ?? []) as never })
  const deps: PanesIpcDeps = {
    panes: new Map([[pane.id, pane]]), board: createBoard(), prefs: createPrefs({}),
    life: { markPrompt: vi.fn() } as unknown as Lifecycle,
    writePty: vi.fn(), resizePty: vi.fn(), ackOutput: vi.fn(), outputReady: vi.fn(), paintDemo: vi.fn(), sendOutput: vi.fn(),
    groups: () => [], readTail: async () => '', revealPath: vi.fn(), push: vi.fn(), quests: store,
  }
  registerPanesIpc(r.ipc, deps)
  return { ...r, deps }
}

const fakeWatcher = (sessionId: string, file: string | null, profile: string | null = null) => ({
  sessionId, profile, transcriptPath: `/t/${sessionId}.jsonl`,
  readReport: vi.fn(async () => ({ text: file ? `report of ${sessionId.slice(0, 2)}` : null, file })),
  reportFile: vi.fn(async () => file),
  markReportSeen: vi.fn(),
  markListedSeen: vi.fn(() => 0),
  clearPicked: vi.fn(() => 0),
  checkStamps: async <P>(p: P[]) => p,
})

describe('pickNames', () => {
  it('a pick that names a session hits only that session; one that names none hits any', () => {
    expect(pickNames({ session: S1 }, S1, null)).toBe(true)
    expect(pickNames({ session: S1 }, S2, null)).toBe(false)
    expect(pickNames({}, S2, null)).toBe(true)
    expect(pickNames({ session: null }, S2, null)).toBe(true)
  })
  it('an account named is matched too, the default login as null', () => {
    expect(pickNames({ session: S1, profile: null }, S1, null)).toBe(true)
    expect(pickNames({ session: S1, profile: null }, S1, '/p/work')).toBe(false)
    expect(pickNames({ session: S1, profile: '/p/work' }, S1, '/p/work')).toBe(true)
  })
  it('cleanPicks keeps the session and account across IPC', () => {
    expect(cleanPicks([{ pane: 'a', camp: 'x', id: ID, attempt: null, session: S2, profile: null }])).toEqual([{ pane: 'a', camp: 'x', id: ID, attempt: null, session: S2, profile: null }])
    expect(cleanPicks([{ pane: 'a', camp: 'x', id: ID, attempt: null, session: 7 }])).toEqual([{ pane: 'a', camp: 'x', id: ID, attempt: null }])
  })
})

describe('rows carry their whole key into picks', () => {
  it('a record row says its session and account; sweepPicks and whoOf pass them on', () => {
    const m = recordMerc({ ...helper(S2, { state: 'done' }), profile: '/p/work' })
    expect(m.session).toBe(S2)
    expect(m.profile).toBe('/p/work')
    expect(whoOf(m)).toEqual({ session: S2, profile: '/p/work', attempt: `uuid:${S2}` })
    expect(sweepPicks('a', [{ kind: 'own', merc: m, children: [] }])).toEqual([{ pane: 'a', camp: 'own', id: m.agentId, attempt: `uuid:${S2}`, session: S2, profile: '/p/work' }])
  })
  it('a shell row (no session) picks as before; the attempt is always sent, null included (round 9)', () => {
    expect(whoOf({})).toEqual({ attempt: null })
  })
})

describe('the same helper id in two sessions of one pane', () => {
  it('REPORT reads the watcher of the session the row names, not the first that has the id', async () => {
    const cur = fakeWatcher(S1, '/sub/S1/agent-a.jsonl')
    const old = fakeWatcher(S2, '/sub/S2/agent-a.jsonl')
    const { call } = harness(new QuestStore(), { current: cur, retired: [old] })
    expect(await call(CH.openReport, 'a', ID, false, { session: S2, profile: null })).toEqual({ text: 'report of 22', file: '/sub/S2/agent-a.jsonl' })
    expect(old.markReportSeen).toHaveBeenCalledWith(ID)
    expect(cur.markReportSeen).not.toHaveBeenCalled()
    // No session named (an older window): the first watcher with it, as before.
    expect(await call(CH.openReport, 'a', ID, false)).toEqual({ text: 'report of 11', file: '/sub/S1/agent-a.jsonl' })
  })
  it('SHOW RECORD reveals the named session\'s file', async () => {
    const cur = fakeWatcher(S1, '/sub/S1/agent-a.jsonl')
    const old = fakeWatcher(S2, '/sub/S2/agent-a.jsonl')
    const { call, deps } = harness(new QuestStore(), { current: cur, retired: [old] })
    await call(CH.revealReport, 'a', ID, { session: S2 })
    expect(deps.revealPath).toHaveBeenCalledWith('/sub/S2/agent-a.jsonl')
  })
  // ROUND 14: an open that found no record acknowledges nothing, in either session;
  // a LOST CONTACT row moves on by being listed long enough (seenOnSight).
  it('opening a LOST CONTACT row whose record is gone says so and marks neither session seen', async () => {
    const store = new QuestStore()
    store.settle(S1, [helper(S1)], true)
    store.settle(S2, [helper(S2)], true)
    const cur = fakeWatcher(S1, null)
    const { call } = harness(store, { current: cur })
    expect(await call(CH.openReport, 'a', ID, false, { session: S2, profile: null })).toEqual({ text: null, file: null, status: 'not-found', none: 'Its record could not be found.' })
    const seen = (s: string) => store.get(questKey(helper(s)))!.seenAttempt
    expect(seen(S2)).toBeNull()
    expect(seen(S1)).toBeNull()
  })
  it('seen and CLEAR by picks keep to the named session in the store', () => {
    const store = new QuestStore()
    store.settle(S1, [helper(S1)], true)
    store.settle(S2, [helper(S2)], true)
    // Both sessions retired from the pane (frozen rows): the same id and the same attempt token shape.
    const both = [helper(S1), helper(S2)].map((r) => ({ id: ID, attempt: r.attemptId }))
    expect(store.seenPicked('a', new Set(), [{ ...both[1]!, session: S2 }])).toBe(1)
    expect(store.get(questKey(helper(S1)))!.seenAttempt).toBeNull()
    expect(store.get(questKey(helper(S2)))!.seenAttempt).toBe(`uuid:${S2}`)
    expect(store.clearPicked('a', new Set(), [{ ...both[0]!, session: S2 }])).toBe(0)
    expect(store.clearPicked('a', new Set(), [{ ...both[0]!, session: S1 }])).toBe(1)
    expect(store.get(questKey(helper(S2)))!.clearedAttempt).toBeNull()
  })
  it('a pick with an account other than the record\'s does nothing', () => {
    const store = new QuestStore()
    store.settle(S1, [helper(S1)], true)
    expect(store.seenPicked('a', new Set(), [{ id: ID, attempt: `uuid:${S1}`, session: S1, profile: '/p/work' }])).toBe(0)
  })
  it('listed-seen and CLEAR reach only the watcher of the named session', async () => {
    const cur = fakeWatcher(S1, null)
    const old = fakeWatcher(S2, null)
    const { call } = harness(new QuestStore(), { current: cur, retired: [old] })
    const pick = { pane: 'a', camp: '\u0000own', id: ID, attempt: 'x', session: S2, profile: null }
    call(CH.questsSeen, 'a', [pick])
    // The watcher itself filters by pickNames (watcher.markListedSeen); both are handed the picks.
    expect(cur.markListedSeen).toHaveBeenCalled()
    await call(CH.clearQuests, ['a'], [pick])
    expect(old.clearPicked).toHaveBeenCalledWith([expect.objectContaining({ session: S2 })])
  })
})

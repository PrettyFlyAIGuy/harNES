/**
 * OWNERSHIP BY EACH WATCHER'S OWN PROOF.
 * A guessed session's helpers stay OWNER UNKNOWN after the pane is proved onto
 * another session, after the retired watcher is let go, and after a demotion;
 * work that has no owner is always in exactly one list.
 */
import { newRecord } from '@core/quests'
import { createReader, divertHelpers, ownerUnknownRows, type ReaderDeps } from '../src/main/reading'
import { QuestStore } from '../src/main/quests'
import type { SessionReading } from '../src/main/watcher'
import type { Pane } from '../src/main/panes'
import type { Mercenary } from '../src/shared/types'
import { makePane } from './helpers/pane'

const reading = (over: Partial<SessionReading> = {}): SessionReading => ({
  title: null, model: null, effort: null, stopReason: null, lastTurnId: null, tasksCompleted: 0,
  lastHumanAt: null, mercs: [], contextUsed: null, contextWindow: 0, contextInferred: false, ...over,
})
const merc = (id: string, state: Mercenary['state'], session: string): Mercenary => ({
  agentId: id, label: id, agentType: null, model: null, effort: null, state, currentTool: null, tokens: 0,
  hasReport: false, read: false, finishedAt: null, parentKey: null, session,
} as Mercenary)

function fakeWatcher(sessionId: string, next: () => SessionReading, unproven: boolean, coverage: () => 'partial' | 'complete' = () => 'complete') {
  return {
    sessionId, transcriptPath: '/nowhere', ownerUnproven: unproven,
    read: vi.fn(async () => next()),
    helperCoverage: vi.fn(coverage),
    requestFresh: () => 1, readSince: () => true,
    observeStatusline: vi.fn(), observeScreenPercent: vi.fn(), setAgentRun: vi.fn(), setOwner: vi.fn(), dispose: vi.fn(), start: vi.fn(),
  }
}

function readerOf(list: Pane[], quests?: QuestStore) {
  const deps: ReaderDeps = {
    panes: new Map(list.map((p) => [p.id, p])),
    ptyPid: () => 1,
    foregroundCommands: async () => new Map(),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
    ...(quests ? { quests } : {}),
  }
  return createReader(deps)
}

const OLD = '77777777-0000-4000-8000-000000000001'
const CUR = '77777777-0000-4000-8000-000000000002'

describe('divertHelpers, the one rule', () => {
  it('routes each source by its own proof', () => {
    const out = divertHelpers([
      { paneId: 'p1', label: 'P1 APP', proof: 'session-record', mercs: [merc('a1', 'paid', CUR)] },
      { paneId: 'p1', label: 'P1 APP', proof: 'heuristic', mercs: [merc('a2', 'working', OLD)] },
    ])
    expect(out.byPane.get('p1')!.map((m) => m.agentId)).toEqual(['a1'])
    expect(out.ownerless).toEqual([{ candidate: 'p1', row: { ...merc('a2', 'working', OLD), owner: { state: 'unknown', label: 'P1 APP' } } }])
  })
})

describe('a guessed session retired after the pane is proved onto another', () => {
  it('its helpers stay OWNER UNKNOWN, not the proved pane\'s, while its watcher reads them', async () => {
    const old = fakeWatcher(OLD, () => reading({ mercs: [merc('aold000000000001', 'working', OLD)] }), true)
    const cur = fakeWatcher(CUR, () => reading({ mercs: [merc('acur000000000001', 'paid', CUR)] }), false)
    const pane = makePane({ id: 'p1', watcher: cur as never, retired: [old] as never, binding: { sessionId: CUR, generation: 1, proof: 'session-record', since: 1 } as never })
    await readerOf([pane]).refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.agentId)).toEqual(['acur000000000001'])
    const unknown = ownerUnknownRows([pane])
    expect(unknown.map((m) => [m.agentId, m.owner?.state])).toEqual([['aold000000000001', 'unknown']])
  })

  it('a proved older session under a pane now on a guess stays the pane\'s', async () => {
    const old = fakeWatcher(OLD, () => reading({ mercs: [merc('aold000000000002', 'working', OLD)] }), false)
    const cur = fakeWatcher(CUR, () => reading({ mercs: [merc('acur000000000002', 'paid', CUR)] }), true)
    const pane = makePane({ id: 'p2', watcher: cur as never, retired: [old] as never, binding: { sessionId: CUR, generation: 0, proof: 'heuristic', since: null } as never })
    await readerOf([pane]).refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.agentId)).toEqual(['aold000000000002'])
    expect(ownerUnknownRows([pane]).map((m) => m.agentId)).toEqual(['acur000000000002'])
  })
})

describe('ownerless records no watcher reads', () => {
  const ownerless = (id: string, session: string, state: 'done' | 'working' = 'done') =>
    newRecord('helper', id, { sessionId: session, paneId: null, ownerProof: 'ambiguous', ownerLabel: 'P1 APP', state, attemptId: `tool:${id}`, extra: { agentId: `a${id}` } })

  it('after the retired guessed watcher is let go, its helper is still listed, once, in OWNER UNKNOWN', async () => {
    const quests = new QuestStore()
    quests.settle(OLD, [ownerless('0ld0000000000003', OLD)], true)
    const old = fakeWatcher(OLD, () => reading({ mercs: [{ ...merc('a0ld0000000000003', 'paid', OLD), attempt: 'tool:0ld0000000000003' }] }), true)
    const cur = fakeWatcher(CUR, () => reading(), false)
    const pane = makePane({ id: 'p1', watcher: cur as never, retired: [old] as never, binding: { sessionId: CUR, generation: 1, proof: 'session-record', since: 1 } as never })
    const r = readerOf([pane], quests)
    await r.refreshPane(pane)
    // Read whole with nothing at work: let go.
    expect(old.dispose).toHaveBeenCalled()
    // Not in the pane's list (frozenRows takes only its own), and in OWNER UNKNOWN exactly once.
    expect(pane.lastReading!.mercs).toEqual([])
    const listed = ownerUnknownRows([pane], quests)
    expect(listed.map((m) => [m.agentId, m.owner?.state, m.owner?.label])).toEqual([['a0ld0000000000003', 'unknown', 'P1 APP']])
  })

  it('a demoted or closed pane: its ownerless records are listed from the records; a session still read is not listed twice', () => {
    const quests = new QuestStore()
    quests.settle(OLD, [ownerless('0ld0000000000004', OLD)], true)
    // No pane reads OLD (demoted, or closed): listed.
    expect(ownerUnknownRows([], quests).map((m) => m.agentId)).toEqual(['a0ld0000000000004'])
    // A watcher reads OLD: its rows are listed from it, so the record is not.
    const w = fakeWatcher(OLD, () => reading(), true)
    const pane = makePane({ id: 'p3', watcher: w as never })
    expect(ownerUnknownRows([pane], quests)).toEqual([])
  })

  it('can be cleared from OWNER UNKNOWN, on the attempt it was shown at; one at work is not', () => {
    const quests = new QuestStore()
    quests.settle(OLD, [ownerless('0ld0000000000005', OLD), ownerless('0ld0000000000006', OLD, 'working')], true)
    expect(quests.clearOwnerless(new Set(), [{ id: '0ld0000000000005', attempt: 'tool:0ld0000000000006' }])).toBe(0)
    expect(quests.clearOwnerless(new Set(), [{ id: '0ld0000000000005', attempt: 'tool:0ld0000000000005' }])).toBe(1)
    expect(quests.clearOwnerless(new Set(), null)).toBe(0)
    expect(ownerUnknownRows([], quests).map((m) => m.agentId)).toEqual(['a0ld0000000000006'])
  })
})

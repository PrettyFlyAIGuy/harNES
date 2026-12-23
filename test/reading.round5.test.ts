/**
 * A RETIRED WATCHER IS LET GO ONLY ON A WHOLE READ (round 5, finding 9): a
 * partial reading with no active rows has not shown that none is at work.
 */
import { createReader, type ReaderDeps } from '../src/main/reading'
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

function fakeWatcher(sessionId: string, next: () => SessionReading, coverage: () => 'cold' | 'partial' | 'complete') {
  return {
    sessionId, transcriptPath: '/nowhere',
    read: vi.fn(async () => next()),
    helperCoverage: vi.fn(coverage),
    requestFresh: () => 1, readSince: () => true,
    observeStatusline: vi.fn(), observeScreenPercent: vi.fn(), setAgentRun: vi.fn(), setOwner: vi.fn(), dispose: vi.fn(), start: vi.fn(),
  }
}

function readerOf(list: Pane[]) {
  const deps: ReaderDeps = {
    panes: new Map(list.map((p) => [p.id, p])),
    ptyPid: () => 1,
    foregroundCommands: async () => new Map(),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
  }
  return createReader(deps)
}

describe('retiring an older session\'s watcher', () => {
  it('a partial reading with no active rows keeps the watcher, and its rows', async () => {
    let cover: 'partial' | 'complete' = 'partial'
    const old = fakeWatcher('old', () => reading({ mercs: [merc('aold000000000001', 'paid', 'old')] }), () => cover)
    const cur = fakeWatcher('cur', () => reading(), () => 'complete')
    const pane = makePane({ id: 'p1', watcher: cur as never, retired: [old] as never })
    const r = readerOf([pane])
    await r.refreshPane(pane)
    expect(pane.retired).toContain(old)
    expect(old.dispose).not.toHaveBeenCalled()
    expect(pane.lastReading!.mercs.map((m) => m.agentId)).toEqual(['aold000000000001'])
    // Read whole, with nothing at work: now it is let go.
    cover = 'complete'
    await r.refreshPane(pane)
    expect(pane.retired ?? []).not.toContain(old)
    expect(old.dispose).toHaveBeenCalled()
  })
})

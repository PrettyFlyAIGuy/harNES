/**
 * Every way a pane leaves the board runs one
 * once-only removal, so its outstanding work goes to DETACHED and its
 * finished work goes with it, whichever way it left.
 */
import { newRecord, questKey } from '@core/quests'
import { createBoard } from '../src/main/board'
import { createEventBus } from '../src/main/events'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { paneRemoved } from '../src/main/paneRemoval'
import { createPrefs } from '../src/main/prefs'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

interface Spawn { opts: { id: string }; onExit: (id: string, c: number, sig?: number) => void }

function harness(o: { quitting?: () => boolean; ptyPid?: number | null } = {}) {
  const spawns: Spawn[] = []
  const exits: Array<[string, number]> = []
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  const removed: Pane[] = []
  const deps: LifecycleDeps = {
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(),
    spawnPty: (async (opts: Spawn['opts'], _d: unknown, onExit: Spawn['onExit']) => {
      spawns.push({ opts, onExit })
      return {}
    }) as never,
    ptyPid: () => o.ptyPid ?? null,
    loginShellPath: async () => '/bin',
    processTable: async () => new Map(),
    killTree: () => [],
    sendExit: (id, code) => exits.push([id, code]),
    settled: () => true,
    quitting: o.quitting,
    ejected: (pane) => removed.push(pane),
  }
  return { life: createLifecycle(deps), spawns, exits, panes, board, removed }
}

beforeEach(() => { vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())

const exitOf = (h: ReturnType<typeof harness>, id: string) => h.spawns.find((s) => s.opts.id === id)!.onExit

describe('one removal for every way a pane leaves', () => {
  it('the agent exits cleanly (/exit): removed and detached, once', async () => {
    const h = harness()
    const id = await h.life.createSession('/w/p1', null)
    exitOf(h, id)(id, 0)
    // The reproduction: this deleted the pane and never called the detach.
    expect(h.removed.map((p) => p.id)).toEqual([id])
    expect(h.panes.has(id)).toBe(false)
    expect(h.exits).toEqual([[id, 0]])
  })

  it('the agent crashes after the owner typed: it stays, and nothing of it is detached (2026-12-22)', async () => {
    const h = harness()
    const id = await h.life.createSession('/w/p1', null)
    h.life.markPrompt(id)
    exitOf(h, id)(id, 1)
    expect(h.removed).toEqual([])
    expect(h.panes.get(id)?.notStarted?.why).toBe('ended')
  })

  it('a terminal closed with exit: removed and detached', async () => {
    const h = harness()
    const id = await h.life.createTerminal(null)
    exitOf(h, id)(id, 0)
    expect(h.removed.map((p) => p.id)).toEqual([id])
    expect(h.panes.has(id)).toBe(false)
  })

  it('eject, then the exit it causes: detached once, not twice', async () => {
    const h = harness({ ptyPid: 4242 })
    const id = await h.life.createSession('/w/p1', null)
    await h.life.eject(id)
    exitOf(h, id)(id, 0)
    expect(h.removed.map((p) => p.id)).toEqual([id])
    expect(h.exits).toEqual([[id, 0]])
  })

  it('eject of a terminal, then its exit: once', async () => {
    const h = harness({ ptyPid: 4242 })
    const id = await h.life.createTerminal(null)
    await h.life.eject(id)
    exitOf(h, id)(id, 0)
    expect(h.removed).toHaveLength(1)
  })

  it('a quit: nothing removed or detached (the board was saved; the next launch has its rows)', async () => {
    let quitting = false
    const h = harness({ quitting: () => quitting })
    const a = await h.life.createSession('/w/p1', null)
    const t = await h.life.createTerminal(null)
    quitting = true
    exitOf(h, a)(a, 0)
    exitOf(h, t)(t, 0)
    expect(h.removed).toEqual([])
    expect(h.panes.size).toBe(2)
  })

  it('a restored pane whose resume fails at once: parked and kept, not removed', async () => {
    const h = harness()
    const id = await h.life.createSession('/w/p1', null, { resumeId: '44444444-4444-4444-8444-444444444444' })
    exitOf(h, id)(id, 1)
    expect(h.removed).toEqual([])
    expect(h.panes.has(id)).toBe(true)
    expect(h.life.standby.has(id)).toBe(true)
  })
})

describe('what the removal does to the work, per kind of row', () => {
  it('helpers at work go to DETACHED with whose they were, finished ones go; shells and jobs hear the same', () => {
    const quests = new QuestStore({})
    const S = 'sess-1'
    const working = newRecord('helper', 'w1', { sessionId: S, paneId: 'pane-a', attemptId: 'a1', ownerProof: 'launched', state: 'working' })
    const done = newRecord('helper', 'd1', { sessionId: S, paneId: 'pane-a', attemptId: 'a2', ownerProof: 'launched', state: 'done', endedAt: 5 })
    const other = newRecord('helper', 'o1', { sessionId: 'sess-2', paneId: 'pane-b', attemptId: 'a3', ownerProof: 'launched', state: 'working' })
    quests.settle(S, [working, done], true)
    quests.settle('sess-2', [other], true)
    const events = createEventBus()
    const heard: Array<{ paneId: string; label: string }> = []
    events.on('pane-ejected', (e) => heard.push(e))
    paneRemoved({ id: 'pane-a', slot: 3, cwd: '/w/site', label: null }, { quests, events })
    expect(quests.get(questKey(working))).toMatchObject({ detachedAt: expect.any(Number), ownerLabel: expect.stringContaining('P3') })
    expect(quests.get(questKey(done))).toBeUndefined()
    expect(quests.get(questKey(other))!.detachedAt).toBeNull()
    expect(quests.detachedRows()).toHaveLength(1)
    // Shells and hired jobs detach on this event (their own tests cover what they do with it).
    expect(heard).toEqual([{ paneId: 'pane-a', label: expect.stringContaining('P3'), sessions: [], cwd: '/w/site', by: 'itself' }])
  })
})

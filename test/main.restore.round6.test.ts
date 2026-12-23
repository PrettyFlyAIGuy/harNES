/**
 * Round 6, item 1: a readable saved board must not lose a
 * pane that fails to start on restore. One pane of three fails; the saved
 * layout after a snapshot and after a quit still holds all three, with the
 * failed pane's feature state and quest marks unchanged, and the next launch
 * restores it.
 */
import { EMPTY_LAYOUT, serializeLayout, type PersistedLayout, type PersistedPane } from '@core/layout'
import { mergeFeatureData, type FeatureData } from '@core/slices'
import { newRecord } from '@core/quests'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore } from '../src/main/restore'
import { layoutPanes } from '../src/main/snapshot'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const C = '33333333-3333-4333-8333-333333333333'
const saved = (id: string, slot: number): PersistedPane =>
  ({ id, cwd: `/w/p${slot}`, slot, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', label: `L${slot}`, lastPromptAt: 100 + slot, lastActivityAt: 200 + slot }) as PersistedPane

// What each feature saved, per pane: shells records, hired records, as a feature keeps them.
const featureState: FeatureData = {
  shells: { records: [{ paneId: A, id: 'sa' }, { paneId: B, id: 'sb', state: 'working', command: '<cmd>' }, { paneId: C, id: 'sc' }] },
  hired: { records: [{ paneId: B, nativeId: 'job-b', state: 'working' }], tally: { [B]: 3 } },
}
const layout = (): PersistedLayout => ({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2), saved(C, 3)], features: featureState })

/**
 * A feature as the real ones behave: it keeps a pane's saved state while the
 * pane is on the board (shells detaches the saved shells of a pane that is not,
 * once the board has settled; topic drops its label).
 */
function featureLike(panes: Map<string, Pane>, data: FeatureData): FeatureData {
  const keep = (v: unknown) => {
    const o = v as { records: Array<{ paneId: string }> } & Record<string, unknown>
    return { ...o, records: o.records.filter((r) => panes.has(r.paneId)) }
  }
  return { shells: keep(data['shells']), hired: keep(data['hired']) }
}

function harness(failing: (cwd: string) => boolean, mode: 'all' | 'demand' = 'all') {
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  prefs.setSetting('restoreMode', mode)
  const spawned: string[] = []
  const exits = new Map<string, (id: string, code: number, sig?: number) => void>()
  const deps: LifecycleDeps = {
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(),
    spawnPty: (async (opts: { id: string; cwd: string }, _d: unknown, onExit: (id: string, code: number, sig?: number) => void) => {
      if (failing(opts.cwd)) throw new Error('chdir failed')
      spawned.push(opts.id)
      exits.set(opts.id, onExit)
      return {}
    }) as never,
    ptyPid: () => null,
    loginShellPath: async () => '/bin',
    processTable: async () => new Map(),
    killTree: () => [],
    sendExit: () => {},
    settled: () => true,
  }
  const life = createLifecycle(deps)
  const restore = createRestore({
    panes, board, prefs, slices: [],
    isResumable: () => true,
    createSession: (cwd, account, opts) => life.createSession(cwd, account, opts),
    keepUnstarted: (cwd, account, opts) => life.keepUnstarted(cwd, account, opts),
    member: () => ({ grouped: false }),
    restored: () => {},
    push: () => {},
    parked: () => life.standby.size,
  })
  return { panes, board, prefs, life, restore, spawned, exits }
}

beforeEach(() => {
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

/** layoutInput as main builds it, for a snapshot save and for the quit save alike. */
const save = (h: ReturnType<typeof harness>, savedFeatures: FeatureData) =>
  serializeLayout({
    ...EMPTY_LAYOUT,
    panes: layoutPanes(h.panes.values()),
    stage: { active: h.board.stage.active, pinned: [...h.board.stage.pinned] },
    features: mergeFeatureData(savedFeatures, featureLike(h.panes, savedFeatures)),
  } as never)

describe('a pane that fails to start on restore is kept', () => {
  for (const mode of ['all', 'demand'] as const) {
    it(`(${mode}) its spawn throws: still on the board, parked, saved with its feature state unchanged, and not DETACHED`, async () => {
      const h = harness((cwd) => cwd === '/w/p2', mode)
      const quests = new QuestStore({})
      quests.settle(B, [newRecord('helper', 'ab1', { paneId: B, sessionId: B, generation: 0, ownerProof: 'launched', state: 'working', startedAt: 1 })], true)
      const marksBefore = JSON.stringify(quests.all())
      await h.restore.run(layout())
      // On demand, the restore parks every pane; wake what is on stage as main's push does.
      if (mode === 'demand') {
        h.board.stage = { active: B, pinned: [] }
        h.life.wakeVisible()
        await new Promise((r) => setTimeout(r, 0))
      }
      expect([...h.panes.keys()].sort()).toEqual([A, B, C].sort())
      // Both modes: ON DEMAND, the default, re-parks the failed wake too.
      expect(h.life.standby.has(B)).toBe(true)
      expect(quests.detachMissing(new Set(h.panes.keys()))).toBe(0)
      expect(JSON.stringify(quests.all())).toBe(marksBefore)
      // A snapshot save, then the quit save: all three, and B's feature state byte for byte.
      for (let i = 0; i < 2; i++) {
        const out = save(h, featureState)
        expect(out.panes.map((p) => p.id)).toEqual([A, B, C])
        const b = out.panes.find((p) => p.id === B)!
        expect({ cwd: b.cwd, slot: b.slot, label: b.label, lastPromptAt: b.lastPromptAt, lastActivityAt: b.lastActivityAt }).toEqual({ cwd: '/w/p2', slot: 2, label: 'L2', lastPromptAt: 102, lastActivityAt: 202 })
        expect(JSON.stringify(out.features)).toBe(JSON.stringify(featureState))
      }
    })
  }

  it('its creation throws before it reaches the board: put back parked, saved, and the next launch restores it', async () => {
    const h = harness(() => false)
    const real = h.life.createSession
    const restore = createRestore({
      panes: h.panes, board: h.board, prefs: h.prefs, slices: [],
      isResumable: () => true,
      createSession: async (cwd, account, opts) => {
        if (opts.resumeId === B) throw new Error('refused')
        return real(cwd, account, opts)
      },
      keepUnstarted: (cwd, account, opts) => h.life.keepUnstarted(cwd, account, opts),
      member: () => ({ grouped: false }),
      restored: () => {},
      push: () => {},
      parked: () => h.life.standby.size,
    })
    await restore.run(layout())
    expect([...h.panes.keys()].sort()).toEqual([A, B, C].sort())
    expect(h.life.standby.has(B)).toBe(true)
    expect(h.spawned).toEqual([A, C])
    const out = save(h, featureState)
    expect(out.panes.map((p) => p.id)).toEqual([A, B, C])
    expect(JSON.stringify(out.features)).toBe(JSON.stringify(featureState))

    // Opening it tries again, and this time it starts.
    h.board.stage = { active: B, pinned: [] }
    h.life.wakeVisible()
    await new Promise((r) => setTimeout(r, 0))
    expect(h.spawned).toEqual([A, C, B])
    expect(h.panes.has(B)).toBe(true)

    // And the next launch, from the board saved while it was failing, restores it.
    const next = harness(() => false)
    await next.restore.run(out)
    expect(next.spawned).toEqual([A, B, C])
  })

  it('without the fix the pane would be gone: a createSession that throws and is not kept loses it', async () => {
    const h = harness(() => false)
    const restore = createRestore({
      panes: h.panes, board: h.board, prefs: h.prefs, slices: [],
      isResumable: () => true,
      createSession: async (cwd, account, opts) => {
        if (opts.resumeId === B) throw new Error('refused')
        return h.life.createSession(cwd, account, opts)
      },
      member: () => ({ grouped: false }),
      restored: () => {},
      push: () => {},
      parked: () => 0,
    })
    await restore.run(layout())
    expect(h.panes.has(B)).toBe(false)
  })
})

describe('a restored pane whose agent exits at once with an error (round 6 follow-up)', () => {
  const T0 = Date.parse('2026-12-11T20:00:00Z')
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0) })
  afterEach(() => vi.useRealTimers())

  it('exits 1 after 2 s: kept, parked, saved with its state, not DETACHED; opening it launches again, and never in a loop', async () => {
    const h = harness(() => false)
    const quests = new QuestStore({})
    quests.settle(B, [newRecord('helper', 'ab2', { paneId: B, sessionId: B, generation: 0, ownerProof: 'launched', state: 'working', startedAt: 1 })], true)
    const marks = JSON.stringify(quests.all())
    await h.restore.run(layout())
    expect(h.spawned).toEqual([A, B, C])
    // On screen when it fails: not woken again until the owner opens it.
    h.board.stage = { active: B, pinned: [] }
    vi.setSystemTime(T0 + 2_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.has(B)).toBe(true)
    expect(h.life.standby.has(B)).toBe(true)
    expect(quests.detachMissing(new Set(h.panes.keys()))).toBe(0)
    expect(JSON.stringify(quests.all())).toBe(marks)
    for (let i = 0; i < 2; i++) {
      const out = save(h, featureState)
      expect(out.panes.map((p) => p.id)).toEqual([A, B, C])
      expect(JSON.stringify(out.features)).toBe(JSON.stringify(featureState))
    }
    h.life.wakeVisible()
    await new Promise((r) => setTimeout(r, 0))
    expect(h.spawned).toEqual([A, B, C])
    // The owner opens it: away, then back.
    h.board.stage = { active: A, pinned: [] }
    h.life.wakeVisible()
    h.board.stage = { active: B, pinned: [] }
    h.life.wakeVisible()
    await new Promise((r) => setTimeout(r, 0))
    expect(h.spawned).toEqual([A, B, C, B])
  })

  it('a signal inside the window is kept too', async () => {
    const h = harness(() => false)
    await h.restore.run(layout())
    h.exits.get(B)!(B, 0, 9)
    expect(h.panes.has(B)).toBe(true)
  })

  it('exits 0: removed, as today', async () => {
    const h = harness(() => false)
    await h.restore.run(layout())
    vi.setSystemTime(T0 + 2_000)
    h.exits.get(B)!(B, 0)
    expect(h.panes.has(B)).toBe(false)
    expect(save(h, featureState).panes.map((p) => p.id)).toEqual([A, C])
  })

  it('the owner typed into it, then it exits 1: kept (2026-12-22)', async () => {
    const h = harness(() => false)
    await h.restore.run(layout())
    vi.setSystemTime(T0 + 1_000)
    h.life.markPrompt(B)
    vi.setSystemTime(T0 + 2_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.get(B)?.notStarted?.why).toBe('ended')
  })

  it('exits 1 after the boot window: kept, and it says it stopped (2026-12-22)', async () => {
    const h = harness(() => false)
    await h.restore.run(layout())
    vi.setSystemTime(T0 + 25_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.get(B)?.notStarted?.why).toBe('ended')
  })

  it('a new load (not restored) that exits 1 at once: removed, as today', async () => {
    const h = harness(() => false)
    const id = await h.life.createSession('/w/new', null)
    h.exits.get(id)!(id, 1)
    expect(h.panes.has(id)).toBe(false)
  })
})

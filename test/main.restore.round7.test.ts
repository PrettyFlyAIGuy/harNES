/**
 * The saved board and restore.
 *
 *  1a. A demand-restored pane whose launch throws when it is opened is parked
 *      again (it used to be left with no process and no way to retry).
 *  1b. The "owner said nothing" test of a restored pane failing at once is a
 *      per-launch count of real owner input, never a timestamp a transcript
 *      backfill can move.
 *  2.  A promoted terminal keeps one pane id across save and restore; the
 *      conversation it resumes is saved beside it, and only when verified.
 *  5.  Restore prunes a pane only when its transcript is definitely not there.
 */
import { EMPTY_LAYOUT, parseLayout, serializeLayout, type PersistedLayout, type PersistedPane } from '@core/layout'
import { mergeFeatureData, type FeatureData } from '@core/slices'
import { newRecord } from '@core/quests'
import { rotateBinding } from '@core/binding'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import { bindingOf, nextPartySlot, type Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore } from '../src/main/restore'
import { layoutPanes } from '../src/main/snapshot'
import { isResumable } from '../src/main/layout'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'
import { log } from '../src/main/log'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const S = '55555555-5555-4555-8555-555555555555'
const saved = (id: string, slot: number, extra: Partial<PersistedPane> = {}): PersistedPane =>
  ({ id, cwd: `/w/p${slot}`, slot, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', label: `L${slot}`, lastPromptAt: 100 + slot, lastActivityAt: 200 + slot, ...extra }) as PersistedPane

interface Spawned { id: string; cwd: string; command: string; args: string[] }

function harness(opts: { failing?: (cwd: string) => boolean; mode?: 'all' | 'demand'; resumable?: (p: PersistedPane) => boolean | 'unknown'; quitting?: () => boolean } = {}) {
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  prefs.setSetting('restoreMode', opts.mode ?? 'all')
  const spawned: Spawned[] = []
  const exits = new Map<string, (id: string, code: number, sig?: number) => void>()
  const deps: LifecycleDeps = {
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(),
    spawnPty: (async (o: Spawned, _d: unknown, onExit: (id: string, code: number, sig?: number) => void) => {
      if (opts.failing?.(o.cwd)) throw new Error('chdir failed')
      spawned.push({ id: o.id, cwd: o.cwd, command: o.command, args: [...o.args] })
      exits.set(o.id, onExit)
      return {}
    }) as never,
    ptyPid: () => null,
    loginShellPath: async () => '/bin',
    processTable: async () => new Map(),
    killTree: () => [],
    sendExit: () => {},
    settled: () => true,
    quitting: opts.quitting,
  }
  const life = createLifecycle(deps)
  const restore = createRestore({
    panes, board, prefs, slices: [],
    isResumable: opts.resumable ?? (() => true),
    createSession: (cwd, account, o) => life.createSession(cwd, account, o),
    keepUnstarted: (cwd, account, o) => life.keepUnstarted(cwd, account, o),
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

const tick = () => new Promise((r) => setTimeout(r, 0))

/** A feature as the real ones behave: it keeps a pane's saved records while the pane is on the board. */
function featureLike(panes: Map<string, Pane>, data: FeatureData): FeatureData {
  const keep = (v: unknown) => {
    const o = v as { records: Array<{ paneId: string }> } & Record<string, unknown>
    return { ...o, records: o.records.filter((r) => panes.has(r.paneId)) }
  }
  return { shells: keep(data['shells']), hired: keep(data['hired']) }
}

/** The layout main writes (layoutInput), through the file's own parse, as the next launch reads it. */
const save = (h: ReturnType<typeof harness>, features: FeatureData): PersistedLayout =>
  parseLayout(JSON.stringify(serializeLayout({
    ...EMPTY_LAYOUT,
    panes: layoutPanes(h.panes.values()),
    stage: { active: h.board.stage.active, pinned: [...h.board.stage.pinned] },
    features: mergeFeatureData(features, featureLike(h.panes, features)),
  } as never)))!

describe('1a. a demand-restored pane whose launch throws when opened', () => {
  for (const mode of ['all', 'demand'] as const) {
    it(`(${mode}) is parked again: kept, saved, and opening it again tries again, never in a loop`, async () => {
      let fail = true
      const h = harness({ failing: (cwd) => fail && cwd === '/w/p2', mode })
      await h.restore.run({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2)] })
      h.board.stage = { active: B, pinned: [] }
      h.life.wakeVisible()
      await tick()
      expect(h.panes.has(B)).toBe(true)
      expect(h.life.standby.has(B)).toBe(true)
      expect(save(h, { shells: { records: [] }, hired: { records: [] } }).panes.map((p) => p.id)).toEqual([A, B])
      // Still on screen: no retry by itself.
      h.life.wakeVisible()
      await tick()
      expect(h.spawned.filter((s) => s.id === B)).toHaveLength(0)
      // The owner opens it again, and the launch works this time.
      fail = false
      h.board.stage = { active: A, pinned: [] }
      h.life.wakeVisible()
      h.board.stage = { active: B, pinned: [] }
      h.life.wakeVisible()
      await tick()
      expect(h.spawned.filter((s) => s.id === B)).toHaveLength(1)
      expect(h.life.standby.has(B)).toBe(false)
    })
  }

  it('ejected while its launch was failing: not parked again', async () => {
    const h = harness({ failing: (cwd) => cwd === '/w/p2', mode: 'demand' })
    await h.restore.run({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2)] })
    h.board.stage = { active: B, pinned: [] }
    h.life.wakeVisible()
    await h.life.eject(B)
    await tick()
    expect(h.panes.has(B)).toBe(false)
    expect(h.life.standby.has(B)).toBe(false)
  })
})

describe('1b. owner input is counted per launch, not read off a timestamp', () => {
  const T0 = Date.parse('2026-12-11T20:00:00Z')
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0) })
  afterEach(() => vi.useRealTimers())

  const restored = async () => {
    const h = harness()
    await h.restore.run({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2)] })
    return h
  }

  it('a history backfill moves lastPromptAt, then an error exit at 2 s: kept, parked', async () => {
    const h = await restored()
    vi.setSystemTime(T0 + 1_000)
    // What main/reading does with the transcript's last human turn: no owner input.
    h.panes.get(B)!.lastPromptAt = T0 + 900
    vi.setSystemTime(T0 + 2_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.has(B)).toBe(true)
    expect(h.life.standby.has(B)).toBe(true)
  })

  it('the terminal\'s own reports (focus, mouse) are not input: kept', async () => {
    const h = await restored()
    h.life.noteInput(B, '\u001b[I')
    h.life.noteInput(B, '\u001b[<0;10;5M')
    vi.setSystemTime(T0 + 2_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.has(B)).toBe(true)
  })

  for (const [what, data] of [['a key typed into its box', 'h'], ['an Enter', '\r'], ['a paste', '\u001b[200~text\u001b[201~']] as const) {
    it(`${what}, then an error exit at 2 s: kept, and only its button opens it again (2026-12-22)`, async () => {
      const h = await restored()
      h.life.noteInput(B, data)
      vi.setSystemTime(T0 + 2_000)
      h.exits.get(B)!(B, 1)
      expect(h.panes.get(B)?.notStarted?.why).toBe('ended')
      h.board.stage = { active: A, pinned: [] }
      h.life.wakeVisible()
      h.board.stage = { active: B, pinned: [] }
      h.life.wakeVisible()
      await tick()
      expect(h.life.standby.has(B)).toBe(true)
    })
  }

  it('Ctrl-C before it was up (130) is a goodbye: removed; the same code without the key is not', async () => {
    const h = await restored()
    h.life.noteInput(B, '\u0003')
    h.exits.get(B)!(B, 130)
    expect(h.panes.has(B)).toBe(false)
    h.exits.get(A)!(A, 130)
    expect(h.panes.has(A)).toBe(true)
  })

  it('input in an earlier launch does not count for the next one', async () => {
    const h = await restored()
    h.board.stage = { active: B, pinned: [] }
    vi.setSystemTime(T0 + 1_000)
    h.exits.get(B)!(B, 1)
    expect(h.life.standby.has(B)).toBe(true)
    // Typed into the parked pane, then opened again: a new launch, counted from zero.
    h.life.noteInput(B, 'x')
    h.board.stage = { active: A, pinned: [] }
    h.life.wakeVisible()
    h.board.stage = { active: B, pinned: [] }
    h.life.wakeVisible()
    await tick()
    vi.setSystemTime(T0 + 3_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.has(B)).toBe(true)
  })
})

describe('2. a promoted terminal keeps one pane id across save and restore', () => {
  /** A terminal opened, then promoted the way main/reading does it, onto session S. */
  async function promoted(proof: 'session-record' | 'heuristic') {
    const h = harness()
    await h.restore.run({ ...EMPTY_LAYOUT, panes: [saved(A, 1)] })
    const X = await h.life.createTerminal(A)
    const pane = h.panes.get(X)!
    pane.running = 'claude'
    pane.agentId = 'claude'
    pane.slot = nextPartySlot(h.panes.values())
    pane.binding = rotateBinding(bindingOf(pane), S, proof, Date.now())
    pane.adoptedId = S
    h.board.stage = { active: X, pinned: [] }
    // What features and the quest store hold for it: all under the runtime pane id.
    const features: FeatureData = {
      shells: { records: [{ paneId: A, id: 'sa' }, { paneId: X, id: 'sx', state: 'working', command: '<cmd>' }] },
      hired: { records: [{ paneId: X, nativeId: 'job-x', state: 'working' }], tally: { [X]: 1 } },
    }
    const quests = new QuestStore({})
    quests.settle(S, [newRecord('helper', 'hx', { paneId: X, sessionId: S, generation: 1, ownerProof: 'session-record', state: 'working', startedAt: 1 })], true)
    return { h, X, features, quests }
  }

  it('verified: the pane, the stage, feature state and quest marks all name one id; it resumes S', async () => {
    const { h, X, features, quests } = await promoted('session-record')
    const out = save(h, features)
    // The reproduction: the pane id in the layout must be the one the board references name.
    expect(out.panes.map((p) => p.id)).toEqual([A, X])
    expect(out.stage.active).toBe(X)
    expect(out.panes[1]).toMatchObject({ id: X, resumeId: S })

    const next = harness()
    await next.restore.run(out)
    expect([...next.panes.keys()].sort()).toEqual([A, X].sort())
    expect(next.board.stage.active).toBe(X)
    // Every feature record and every quest mark still has its pane.
    for (const r of [...(out.features['shells'] as { records: Array<{ paneId: string }> }).records, ...(out.features['hired'] as { records: Array<{ paneId: string }> }).records]) {
      expect(next.panes.has(r.paneId)).toBe(true)
    }
    expect(quests.detachMissing(new Set(next.panes.keys()))).toBe(0)
    // Resumed on the verified conversation, and its watcher follows it.
    const launch = next.spawned.find((s) => s.id === X)!
    expect(launch.args.join(' ')).toContain(`--resume ${S}`)
    const back = next.panes.get(X)!
    expect(back.adoptedId).toBe(S)
    expect(back.watcher?.sessionId).toBe(S)
    expect(back.binding).toMatchObject({ sessionId: S, generation: 1 })
    // Saved again: the same shape, so a second restart is the same.
    const again = save(next, features)
    expect(again.panes[1]).toMatchObject({ id: X, resumeId: S, binding: { sessionId: S, generation: 1 } })
    expect(again.stage.active).toBe(X)
  })

  it('guessed: saved with no conversation to resume; restored parked on its own id, and opening it starts fresh', async () => {
    const { h, X, features, quests } = await promoted('heuristic')
    const out = save(h, features)
    expect(out.panes[1]).toMatchObject({ id: X, resumeId: null })

    const next = harness()
    await next.restore.run(out)
    expect(next.panes.has(X)).toBe(true)
    expect(next.life.standby.has(X)).toBe(true)
    expect(next.spawned.some((s) => s.id === X)).toBe(false)
    expect(quests.detachMissing(new Set(next.panes.keys()))).toBe(0)
    // Saved while parked: still no conversation to resume (never an id with no transcript).
    expect(save(next, features).panes[1]).toMatchObject({ id: X, resumeId: null })
    // Opened: a fresh conversation, never the guess.
    next.board.stage = { active: X, pinned: [] }
    next.life.wakeVisible()
    await tick()
    const launch = next.spawned.find((s) => s.id === X)!
    expect(launch.args).not.toContain('--resume')
    expect(launch.args.join(' ')).not.toContain(S)
    const fresh = launch.args[launch.args.indexOf('--session-id') + 1]!
    expect(next.panes.get(X)!.adoptedId).toBe(fresh)
    // Saved with that conversation only once its transcript is there.
    expect(save(next, features).panes[1]).toMatchObject({ id: X, resumeId: null })
    expect(layoutPanes(next.panes.values(), () => true)[1]).toMatchObject({ id: X, resumeId: fresh })
  })

  it('a guessed pane whose creation throws is kept parked on its own id with no conversation', async () => {
    const { h, features } = await promoted('heuristic')
    const out = save(h, features)
    const next = harness()
    const restore = createRestore({
      panes: next.panes, board: next.board, prefs: next.prefs, slices: [],
      isResumable: () => true,
      createSession: async (cwd, account, o) => {
        if (o.paneId) throw new Error('refused')
        return next.life.createSession(cwd, account, o)
      },
      keepUnstarted: (cwd, account, o) => next.life.keepUnstarted(cwd, account, o),
      member: () => ({ grouped: false }),
      restored: () => {},
      push: () => {},
      parked: () => next.life.standby.size,
    })
    await restore.run(out)
    const X = out.panes[1]!.id
    expect(next.panes.has(X)).toBe(true)
    expect(save(next, features).panes[1]).toMatchObject({ id: X, resumeId: null })
  })

  it('a board saved before round 7 (promoted pane under its conversation id, no resumeId) loads as it always did', () => {
    // The old shape, as layout.json held it.
    const text = JSON.stringify({
      version: 1,
      panes: [saved(A, 1), { ...saved(S, 2), binding: { sessionId: S, generation: 1 } }],
      stage: { active: S, pinned: [] },
    })
    const old = parseLayout(text)!
    expect(old.panes[1]).not.toHaveProperty('resumeId')
    const h = harness()
    return h.restore.run(old).then(() => {
      expect([...h.panes.keys()].sort()).toEqual([A, S].sort())
      expect(h.board.stage.active).toBe(S)
      expect(h.spawned.find((s) => s.id === S)!.args.join(' ')).toContain(`--resume ${S}`)
      // Saved again in the same shape: no resumeId where the id is the conversation.
      const out = save(h, { shells: { records: [] }, hired: { records: [] } })
      expect(out.panes[1]).not.toHaveProperty('resumeId')
      expect(out.panes[1]).toMatchObject({ id: S, binding: { sessionId: S, generation: 1 } })
    })
  })

  it('isResumable checks the conversation a pane resumes, and a guessed one is not checked', () => {
    const seen: string[] = []
    const stat = (f: string) => { seen.push(f); return { size: 10 } }
    expect(isResumable(saved('pane-x', 1, { resumeId: S }), stat)).toBe(true)
    expect(seen[0]!.endsWith(`/${S}.jsonl`)).toBe(true)
    expect(isResumable(saved('pane-x', 1, { resumeId: null }), stat)).toBe(true)
    expect(seen).toHaveLength(1)
  })
})

describe('5. restore prunes only a transcript that is definitely not there', () => {
  const err = (code: string) => () => { throw Object.assign(new Error(code), { code }) }
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}))

  it('isResumable: ENOENT is gone; a permission or disk error is unknown', () => {
    expect(isResumable(saved(A, 1), err('ENOENT'), () => true)).toBe(false)
    expect(isResumable(saved(A, 1), err('EACCES'), () => true)).toBe('unknown')
    expect(isResumable(saved(A, 1), err('EIO'), () => true)).toBe('unknown')
  })

  it('an unknown pane is kept, parked even in ALL mode, saved, and opening it tries the launch', async () => {
    const h = harness({ resumable: (p) => (p.id === B ? 'unknown' : true) })
    await h.restore.run({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2)] })
    expect([...h.panes.keys()].sort()).toEqual([A, B].sort())
    expect(h.life.standby.has(B)).toBe(true)
    expect(h.spawned.map((s) => s.id)).toEqual([A])
    expect(save(h, { shells: { records: [] }, hired: { records: [] } }).panes.map((p) => p.id)).toEqual([A, B])
    h.board.stage = { active: B, pinned: [] }
    h.life.wakeVisible()
    await tick()
    expect(h.spawned.map((s) => s.id)).toEqual([A, B])
  })

  it('a definitely missing one comes back too, to start a new conversation (test/restore.lostChat)', async () => {
    const h = harness({ resumable: (p) => p.id !== B })
    await h.restore.run({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2)] })
    expect([...h.panes.keys()]).toEqual([A, B])
  })
})

describe('an exit harNES itself caused is never a failed restore (round 7, gate run)', () => {
  const T0 = Date.parse('2026-12-11T20:00:00Z')
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0) })
  afterEach(() => vi.useRealTimers())
  const C = '33333333-3333-4333-8333-333333333333'
  const three = () => ({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(B, 2), saved(C, 3)], stage: { active: B, pinned: [] } })
  const none: FeatureData = { shells: { records: [] }, hired: { records: [] } }

  it('quit 5 s after restoring three panes: none parked, no warning, the saved layout as before the quit', async () => {
    let quitting = false
    const h = harness({ quitting: () => quitting })
    await h.restore.run(three())
    const before = JSON.stringify(save(h, none))
    const warn = vi.spyOn(log, 'warn')
    const error = vi.spyOn(log, 'error')
    vi.setSystemTime(T0 + 5_000)
    // shutdown: the flag first, then the teardown's signals reach every pane.
    quitting = true
    for (const id of [A, B, C]) h.exits.get(id)!(id, 0, 1)
    h.exits.get(C)!(C, 129)
    expect(h.life.standby.size).toBe(0)
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    expect(JSON.stringify(save(h, none))).toBe(before)
  })

  it('an eject inside the boot window removes the pane as today, with no failed-restore warning', async () => {
    const h = harness()
    await h.restore.run(three())
    const warn = vi.spyOn(log, 'warn')
    vi.setSystemTime(T0 + 2_000)
    await h.life.eject(B)
    h.exits.get(B)!(B, 0, 15)
    expect(h.panes.has(B)).toBe(false)
    expect(h.life.standby.has(B)).toBe(false)
    expect(save(h, none).panes.map((p) => p.id)).toEqual([A, C])
    expect(warn.mock.calls.map((c) => c[0])).not.toContain('restore-pane-exited')
  })

  it('a real early error exit with no quit in progress still parks', async () => {
    const h = harness({ quitting: () => false })
    await h.restore.run(three())
    vi.setSystemTime(T0 + 2_000)
    h.exits.get(B)!(B, 1)
    expect(h.panes.has(B)).toBe(true)
    expect(h.life.standby.has(B)).toBe(true)
  })

  it('a wake that fails while quitting is not parked again', async () => {
    let quitting = false
    const h = harness({ failing: (cwd) => cwd === '/w/p2', mode: 'demand', quitting: () => quitting })
    await h.restore.run(three())
    quitting = true
    h.board.stage = { active: B, pinned: [] }
    h.life.wakeVisible()
    await tick()
    expect(h.life.standby.has(B)).toBe(false)
  })
})

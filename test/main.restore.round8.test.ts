/**
 * Restore and pane identity.
 *
 *  1. A guessed promoted pane (saved with `resumeId: null`) keeps that, and
 *     its unstarted mark, through a launch that throws or quits at once, and
 *     until its new conversation's transcript is really there. A save and a
 *     restart then still find it on the board, parked, and opening it launches.
 *  2. A restored pane, parked or not, is never a load: no worktree, its saved
 *     folder kept, the shelf unchanged.
 */
import { EMPTY_LAYOUT, loadEffects, parseLayout, serializeLayout, type PersistedLayout, type PersistedPane } from '@core/layout'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore } from '../src/main/restore'
import { layoutPanes } from '../src/main/snapshot'
import { freshConversationExists, isResumable } from '../src/main/layout'
import { SessionWatcher } from '../src/main/watcher'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))
const worktrees = vi.hoisted(() => ({ made: [] as string[] }))
vi.mock('../src/main/worktree', () => ({
  ensureWorktree: vi.fn((cwd: string) => {
    worktrees.made.push(cwd)
    return `${cwd}-copy`
  }),
}))

const A = '11111111-1111-4111-8111-111111111111'
const X = 'pane-x'
const saved = (id: string, slot: number, extra: Partial<PersistedPane> = {}): PersistedPane =>
  ({ id, cwd: `/w/p${slot}`, slot, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', label: `L${slot}`, lastPromptAt: 100 + slot, lastActivityAt: 200 + slot, ...extra }) as PersistedPane

interface Spawned { id: string; cwd: string; command: string; args: string[] }
const enoent = (): never => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) }

function harness(opts: { failing?: () => boolean; mode?: 'all' | 'demand'; worktree?: boolean } = {}) {
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  prefs.setSetting('restoreMode', opts.mode ?? 'all')
  if (opts.worktree) for (const slot of [1, 2]) prefs.rememberProject(`/w/p${slot}`, { agentId: 'claude', model: 'opus', override: true, worktree: true })
  const spawned: Spawned[] = []
  const exits = new Map<string, (id: string, code: number, sig?: number) => void>()
  const deps: LifecycleDeps = {
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(),
    spawnPty: (async (o: Spawned, _d: unknown, onExit: (id: string, code: number, sig?: number) => void) => {
      if (o.id === X && opts.failing?.()) throw new Error('spawn refused')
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
  }
  const life = createLifecycle(deps)
  // As main restores (layout isResumable).
  const restore = createRestore({
    panes, board, prefs, slices: [],
    // A's transcript is there; X's new conversation is checked for real, and has none.
    isResumable: (p) => p.id === A || isResumable(p, enoent, () => true),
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
  worktrees.made.length = 0
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

const tick = () => new Promise((r) => setTimeout(r, 0))

/** What main writes: the real check of whether a new conversation exists, here with no transcript anywhere. */
const save = (h: ReturnType<typeof harness>, started: (p: Pane) => boolean = (p) => freshConversationExists(p, enoent)): PersistedLayout =>
  parseLayout(JSON.stringify(serializeLayout({
    ...EMPTY_LAYOUT,
    panes: layoutPanes(h.panes.values(), started),
    stage: { active: h.board.stage.active, pinned: [...h.board.stage.pinned] },
  } as never)))!

/** The guessed promoted pane as the last save left it. */
const board = (): PersistedLayout => ({ ...EMPTY_LAYOUT, panes: [saved(A, 1), saved(X, 2, { resumeId: null })], stage: { active: A, pinned: [] } })

async function open(h: ReturnType<typeof harness>, id: string): Promise<void> {
  h.board.stage = { active: A, pinned: [] }
  h.life.wakeVisible()
  h.board.stage = { active: id, pinned: [] }
  h.life.wakeVisible()
  await tick()
}

describe('1. a guessed pane keeps resumeId null until its new conversation exists', () => {
  it('first wake throws, save, restart: still on the board, parked, and opening it launches fresh', async () => {
    let fail = true
    const h = harness({ failing: () => fail })
    await h.restore.run(board())
    expect(h.life.standby.has(X)).toBe(true)
    await open(h, X)
    expect(h.spawned.some((s) => s.id === X)).toBe(false)
    expect(h.life.standby.has(X)).toBe(true)
    // The reproduction: this saved the conversation the failed launch had named.
    const out = save(h)
    expect(out.panes[1]).toMatchObject({ id: X, resumeId: null })
    expect(h.panes.get(X)!.unstartedFresh).toBe(true)

    fail = false
    const next = harness()
    await next.restore.run(out)
    expect(next.panes.has(X)).toBe(true)
    expect(next.life.standby.has(X)).toBe(true)
    await open(next, X)
    const launch = next.spawned.find((s) => s.id === X)!
    expect(launch.args).not.toContain('--resume')
    expect(launch.args).toContain('--session-id')
  })

  it('first wake quits at once: parked, still saved with no conversation, and restored', async () => {
    const h = harness()
    await h.restore.run(board())
    await open(h, X)
    h.exits.get(X)!(X, 1)
    expect(h.life.standby.has(X)).toBe(true)
    const out = save(h)
    expect(out.panes[1]).toMatchObject({ id: X, resumeId: null })
    const next = harness()
    await next.restore.run(out)
    expect(next.panes.has(X)).toBe(true)
    expect(next.life.standby.has(X)).toBe(true)
  })

  it('running but no transcript yet: still null; once the transcript is there, its new conversation is saved', async () => {
    const h = harness()
    await h.restore.run(board())
    await open(h, X)
    const launch = h.spawned.find((s) => s.id === X)!
    const fresh = launch.args[launch.args.indexOf('--session-id') + 1]!
    expect(h.panes.get(X)!.adoptedId).toBe(fresh)
    expect(save(h).panes[1]).toMatchObject({ id: X, resumeId: null })
    const seen: string[] = []
    const there = (p: Pane) => freshConversationExists(p, (f) => { seen.push(f); return { size: 10 } })
    expect(save(h, there).panes[1]).toMatchObject({ id: X, resumeId: fresh })
    expect(seen[0]).toContain(`${fresh}.jsonl`)
    // And an empty transcript is not a conversation.
    expect(save(h, (p) => freshConversationExists(p, () => ({ size: 0 }))).panes[1]).toMatchObject({ id: X, resumeId: null })
  })

  it('parked across restarts, its saved binding does not move; opened, it moves once onto the new conversation', async () => {
    const S = '55555555-5555-4555-8555-555555555555'
    const first: PersistedLayout = { ...board(), panes: [saved(A, 1), saved(X, 2, { resumeId: null, binding: { sessionId: S, generation: 1 } })] }
    const h = harness()
    await h.restore.run(first)
    const out = save(h)
    expect(out.panes[1]).toMatchObject({ id: X, resumeId: null, binding: { sessionId: S, generation: 1 } })
    const next = harness()
    await next.restore.run(out)
    expect(save(next).panes[1]).toMatchObject({ binding: { sessionId: S, generation: 1 } })
    await open(next, X)
    const launch = next.spawned.find((s) => s.id === X)!
    const fresh = launch.args[launch.args.indexOf('--session-id') + 1]!
    expect(next.panes.get(X)!.binding).toMatchObject({ sessionId: fresh, generation: 2 })
  })

  it('a launched pane with no watcher, or a watcher on another session, proves nothing', () => {
    expect(freshConversationExists({ adoptedId: 's', watcher: null }, () => ({ size: 1 }))).toBe(false)
    expect(freshConversationExists({ adoptedId: null, watcher: { sessionId: 's', transcriptPath: '/t' } }, () => ({ size: 1 }))).toBe(false)
    expect(freshConversationExists({ adoptedId: 's', watcher: { sessionId: 'o', transcriptPath: '/t' } }, () => ({ size: 1 }))).toBe(false)
    expect(freshConversationExists({ adoptedId: 's', watcher: { sessionId: 's', transcriptPath: '/t' } }, () => ({ size: 1 }))).toBe(true)
  })
})

describe('2. a restored pane is never a load', () => {
  for (const mode of ['all', 'demand'] as const) {
    it(`(${mode}) worktrees on: a parked guessed pane opens in its saved folder, no worktree, shelf unchanged`, async () => {
      const h = harness({ worktree: true, mode })
      const shelf = JSON.stringify(h.prefs.get().shelf)
      await h.restore.run(board())
      expect(worktrees.made).toEqual([])
      expect(h.panes.get(X)!.cwd).toBe('/w/p2')
      expect(h.panes.get(A)!.cwd).toBe('/w/p1')
      await open(h, X)
      expect(h.spawned.find((s) => s.id === X)!.cwd).toBe('/w/p2')
      expect(worktrees.made).toEqual([])
      expect(JSON.stringify(h.prefs.get().shelf)).toBe(shelf)
      expect(save(h).panes.map((p) => p.cwd)).toEqual(['/w/p1', '/w/p2'])
    })
  }

  it('a new load with worktrees on still makes one and goes on the shelf', async () => {
    const h = harness({ worktree: true })
    await h.life.createSession('/w/p1', null)
    expect(worktrees.made).toEqual(['/w/p1'])
    expect(Object.keys(h.prefs.get().shelf)).toContain('/w/p1')
  })

  it('loadEffects: the restored flag alone suppresses both', () => {
    const isolating = { agentId: 'claude', model: 'opus', worktree: true }
    expect(loadEffects({ restored: true }, isolating)).toEqual({ recordShelf: false, worktree: false })
    expect(loadEffects({ resumeId: null, restored: true }, isolating)).toEqual({ recordShelf: false, worktree: false })
    expect(loadEffects({}, isolating)).toEqual({ recordShelf: true, worktree: true })
  })
})

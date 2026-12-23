/**
 * A PROCESS STARTS AT ITS PANE'S SIZE (main/paneSize), so a shell's first prompt is
 * drawn for the width it is shown at: zsh left a highlighted "%" above it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_STAGE, START_COLS, pin, setActive, takesPlaceOf, visiblePanes } from '@core/stage'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import { createPaneSizes, START_WAIT_MS } from '../src/main/paneSize'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { SessionWatcher } from '../src/main/watcher'
import { makePane } from './helpers/pane'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('whose place a new pane takes', () => {
  const one = setActive(EMPTY_STAGE, 'a')
  it('the active pane\'s, and the panes in sight stay as many', () => {
    expect(takesPlaceOf(one, 'n')).toBe('a')
    const beside = pin(setActive(pin(one, 'a'), 'b'), 'a')
    expect(takesPlaceOf(beside, 'n')).toBe('b')
    expect(visiblePanes(setActive(beside, 'n'))).toHaveLength(visiblePanes(beside).length)
  })
  it('nobody\'s where the stage is empty, the active one is pinned and stays, or it is on the stage already', () => {
    expect(takesPlaceOf(EMPTY_STAGE, 'n')).toBe(null)
    expect(takesPlaceOf(pin(one, 'a'), 'n')).toBe(null)
    expect(takesPlaceOf(one, 'a')).toBe(null)
  })
})

describe('what the window has measured', () => {
  it('is kept, whole numbers only, and a pane not laid out has none', () => {
    const s = createPaneSizes()
    s.note('a', 0, 0); s.note('a', Number.NaN, 5)
    expect(s.of('a')).toBe(null)
    s.note('a', 108.7, 40.2)
    expect(s.of('a')).toEqual({ cols: 108, rows: 40 })
    s.forget('a')
    expect(s.of('a')).toBe(null)
  })
  it('is waited for, until it comes or the time is up, and never longer', async () => {
    const s = createPaneSizes()
    const comes = s.wait('a')
    s.note('b', 50, 20)
    s.note('a', 90, 30)
    expect(await comes).toEqual({ cols: 90, rows: 30 })
    const never = s.wait('c')
    await vi.advanceTimersByTimeAsync(START_WAIT_MS)
    expect(await never).toBe(null)
    expect(vi.getTimerCount()).toBe(0)
  })
})

function rig(over: Partial<LifecycleDeps> = {}) {
  const sizes = createPaneSizes()
  const board = createBoard()
  const panes = new Map<string, Pane>()
  const spawns: Array<{ id: string; cols?: number; rows?: number; at: number }> = []
  const began = Date.now()
  /** The window: it measures what is on the stage a moment after it hears of it. */
  const r = { measures: 40 as number | null, fails: false }
  const push = vi.fn(() => {
    const id = board.stage.active
    if (id && r.measures !== null && !sizes.of(id)) setTimeout(() => sizes.note(id, 77, 22), r.measures)
  })
  const life = createLifecycle({
    panes, board, prefs: createPrefs({}), push, sizes, killPty: vi.fn(), ptyPid: () => null, loginShellPath: async () => '/bin', processTable: async () => new Map(),
    killTree: () => [], sendExit: vi.fn(), settled: () => true,
    spawnPty: (async (o: { id: string; cols?: number; rows?: number }) => { if (r.fails) throw new Error('no'); spawns.push({ id: o.id, cols: o.cols, rows: o.rows, at: Date.now() - began }); return {} }) as never,
    ...over,
  } as LifecycleDeps)
  /** A pane on the stage, measured. */
  const shown = (id: string) => { panes.set(id, makePane({ id })); board.stage = setActive(board.stage, id); sizes.note(id, 108, 40) }
  const done = async <T,>(p: Promise<T>): Promise<T> => { await vi.advanceTimersByTimeAsync(1_000); return p }
  return Object.assign(r, { life, sizes, board, panes, spawns, push, shown, done })
}

describe('a start', () => {
  it.each([['a terminal', 'createTerminal'], ['an agent', 'createSession']] as const)('%s in the place of a pane starts at that pane\'s size, at once', async (_n, how) => {
    const r = rig()
    r.shown('a')
    await r.done(how === 'createTerminal' ? r.life.createTerminal('a') : r.life.createSession('/w', null))
    expect(r.spawns).toMatchObject([{ cols: 108, rows: 40, at: 0 }])
  })
  it('the first pane goes on the stage, is measured, and starts at that', async () => {
    const r = rig()
    const id = await r.done(r.life.createTerminal(null))
    expect(r.spawns).toMatchObject([{ id, cols: 77, rows: 22, at: 40 }])
    expect(r.board.stage.active).toBe(id)
  })
  it('so does one that makes the others smaller', async () => {
    const r = rig()
    r.shown('a')
    r.board.stage = pin(r.board.stage, 'a')
    await r.done(r.life.createTerminal('a'))
    expect(r.spawns).toMatchObject([{ cols: 77, at: 40 }])
  })
  it('a window that says nothing holds it a quarter of a second, no more', async () => {
    const r = rig()
    r.measures = null
    await r.done(r.life.createTerminal(null))
    expect(r.spawns).toMatchObject([{ cols: undefined, at: START_WAIT_MS }])
    expect(START_WAIT_MS).toBeLessThanOrEqual(250)
  })
  it('one that starts out of sight waits for nothing', async () => {
    const r = rig()
    r.shown('a')
    r.board.stage = pin(r.board.stage, 'a')
    await r.done(r.life.createSession('/w', null, { beside: true }))
    expect(r.spawns).toMatchObject([{ at: 0 }])
    expect(r.board.stage.active).toBe('a')
  })
  it('while the board is coming back nothing waits, and nothing takes the stage early', async () => {
    const r = rig({ settled: () => false })
    await r.done(r.life.createSession('/w', null, { paneId: 'x', resumeId: 'x' }))
    expect(r.spawns).toMatchObject([{ at: 0 }])
  })
  it('a pane on STANDBY starts when it is opened, at its own size', async () => {
    const r = rig()
    r.shown('a')
    const id = await r.done(r.life.createSession('/w', null, { standby: true, paneId: 'p', resumeId: 'p' }))
    expect(r.spawns).toEqual([])
    r.board.stage = setActive(r.board.stage, id)
    r.push()
    r.life.wakeVisible()
    await r.done(Promise.resolve())
    expect(r.spawns).toMatchObject([{ id, cols: 77, rows: 22 }])
  })
  it('closed while it is measured: nothing is started', async () => {
    const r = rig()
    r.measures = null
    const p = r.life.createTerminal(null)
    await vi.advanceTimersByTimeAsync(50)
    void r.life.eject([...r.panes.keys()][0]!)
    await r.done(p)
    expect(r.spawns).toEqual([])
  })
  it('one that cannot start leaves the stage as it was', async () => {
    const r = rig()
    r.shown('a')
    r.board.stage = pin(r.board.stage, 'a')
    const was = r.board.stage
    r.fails = true
    const p = r.life.createTerminal('a').catch((e: Error) => e.message)
    expect(await r.done(p)).toBe('no')
    expect(r.board.stage).toEqual(was)
  })
})

it('main and the window begin at the same width when neither knows better', () => {
  expect(START_COLS).toBe(120)
})

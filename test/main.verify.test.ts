import { DEMO_PANES, demoPaint, startDemo, type DemoDeps } from '../src/main/demo'
import { createBoard } from '../src/main/board'
import type { Pane } from '../src/main/panes'
import { parseBurst, parseCombo, parseScript, startVerifyHooks, windowHash, type VerifyDeps } from '../src/main/verify'
import { savedFrame, type FrameSource } from '../src/main/window'

vi.mock('electron', () => ({ BrowserWindow: class {} }))

describe('input for a scripted take', () => {
  it('a key with modifiers', () => {
    expect(parseCombo('cmd+shift+2')).toEqual({ kind: 'key', code: '2', modifiers: ['cmd', 'shift'] })
    expect(parseCombo('a')).toEqual({ kind: 'key', code: 'a', modifiers: [] })
  })
  it('a click at a coordinate', () => {
    expect(parseCombo('click:10,20')).toEqual({ kind: 'click', x: 10, y: 20 })
  })
  it('a click with bad numbers is nothing', () => {
    expect(parseCombo('click:x,20')).toBeNull()
    expect(parseCombo('click:10')).toBeNull()
  })
  it('a timeline of steps, keeping a colon in the step', () => {
    expect(parseScript('600:cmd+2;1800:click:5,6')).toEqual([{ at: 600, combo: 'cmd+2' }, { at: 1800, combo: 'click:5,6' }])
  })
  it('skips a step with no time or no input, and an empty script is empty', () => {
    expect(parseScript('x:cmd+1;500:;;700:a')).toEqual([{ at: 700, combo: 'a' }])
    expect(parseScript(undefined)).toEqual([])
  })
  it('a burst spec', () => {
    expect(parseBurst('12x250')).toEqual({ count: 12, interval: 250 })
    expect(parseBurst('12x')).toBeNull()
    expect(parseBurst(undefined)).toBeNull()
  })
  it('the screen to open on', () => {
    expect(windowHash({ HARNES_SMOKE_PICKER: '1', HARNES_SMOKE_SCREEN: 'x' })).toBe('picker')
    expect(windowHash({ HARNES_SMOKE_SCREEN: 'x' })).toBe('x')
    expect(windowHash({})).toBeUndefined()
  })
})

describe('the frame that gets saved', () => {
  const frame = { x: 1, y: 2, width: 3, height: 4 }
  const last = { x: 9, y: 9, width: 9, height: 9 }
  const win = (over: Partial<FrameSource> = {}): FrameSource => ({
    isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false, getNormalBounds: () => frame, ...over,
  })
  it('a normal window reports its own', () => expect(savedFrame(win(), last)).toBe(frame))
  it('minimised keeps the last good one', () => expect(savedFrame(win({ isMinimized: () => true }), last)).toBe(last))
  it('fullscreen keeps the last good one', () => expect(savedFrame(win({ isFullScreen: () => true }), last)).toBe(last))
  it('a destroyed window is never asked', () => {
    expect(savedFrame(win({ isDestroyed: () => true, getNormalBounds: () => { throw new Error('destroyed') } }), last)).toBe(last)
  })
  it('no window keeps the last good one', () => expect(savedFrame(null, last)).toBe(last))
})

describe('the hooks are off unless asked for', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  it('a normal boot starts nothing', () => {
    const deps = { window: vi.fn(), quit: vi.fn(), systemId: vi.fn(), createSession: vi.fn(), togglePin: vi.fn(), setActive: vi.fn(), push: vi.fn() }
    startVerifyHooks({}, deps as unknown as VerifyDeps)
    expect(vi.getTimerCount()).toBe(0)
    expect(deps.createSession).not.toHaveBeenCalled()
  })
  it('asked for, a session opens in each folder given', async () => {
    const deps = { createSession: vi.fn(async () => 'id'), togglePin: vi.fn(), setActive: vi.fn(), push: vi.fn(), window: () => null }
    startVerifyHooks({ HARNES_SMOKE_CWD: '/a, /b', HARNES_SMOKE_PIN: '1' }, deps as unknown as VerifyDeps)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(deps.createSession.mock.calls).toEqual([['/a', null], ['/b', null]])
    expect(deps.togglePin).toHaveBeenCalledTimes(1)
    expect(deps.setActive).toHaveBeenCalledTimes(1)
  })
})

describe('the demo board', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const harness = () => {
    const deps: DemoDeps & { paint: ReturnType<typeof vi.fn>; features: ReturnType<typeof vi.fn>; push: ReturnType<typeof vi.fn> } = {
      panes: new Map<string, Pane>(), board: createBoard(), paint: vi.fn(), features: vi.fn(), push: vi.fn(),
    }
    return deps
  }
  it('every pane is seated at once, with the first on stage', () => {
    const d = harness()
    startDemo({}, d)
    expect(d.panes.size).toBe(DEMO_PANES.length)
    expect([...d.panes.values()].map((p) => p.slot)).toEqual(DEMO_PANES.map((_, i) => i + 1))
    expect(d.board.stage.active).toBe('demo-1')
  })
  it('lets the features state theirs and holds one on stage', () => {
    const d = harness()
    startDemo({}, d)
    expect(d.features).toHaveBeenCalledTimes(1)
    expect([...d.board.stage.pinned]).toContain('demo-2')
  })
  it('every pane is a demo with no process', () => {
    const d = harness()
    startDemo({}, d)
    expect([...d.panes.values()].every((p) => p.demo && !p.watcher)).toBe(true)
  })
  it('paints once the window can take it', () => {
    const d = harness()
    startDemo({}, d)
    vi.advanceTimersByTime(1_199)
    expect(d.paint).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(d.paint).toHaveBeenCalledTimes(DEMO_PANES.length)
  })
  it('a reveal seeds them one at a time', () => {
    const d = harness()
    startDemo({ HARNES_SMOKE_REVEAL_MS: '100' }, d)
    vi.advanceTimersByTime(0)
    expect(d.panes.size).toBe(1)
    expect(d.board.stage.active).toBe('demo-1')
    vi.advanceTimersByTime(100)
    expect(d.panes.size).toBe(2)
    expect(d.board.stage.active).toBe('demo-1')
    vi.advanceTimersByTime(100 * DEMO_PANES.length)
    expect(d.features).not.toHaveBeenCalled()
  })
  it('a repaint clears the screen first', () => {
    expect(demoPaint(DEMO_PANES[0]!).startsWith('\u001b[2J\u001b[3J\u001b[H')).toBe(true)
  })
})

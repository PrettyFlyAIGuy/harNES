import { createPublisher, PUSH_DELAY_MS, type PublishDeps } from '../src/main/publish'
import { createAwakeHold, drainOutput, guarded, refreshPorts, startLoops, STATUS_TICK_MS, READING_TICK_MS, PORT_TICK_MS } from '../src/main/loops'
import { notifyPane, type NotifyDeps } from '../src/main/notify'
import { log } from '../src/main/log'
import { makePane } from './helpers/pane'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

function publisher(over: Partial<PublishDeps<{ n: number }>> = {}) {
  const events: string[] = []
  const deps: PublishDeps<{ n: number }> = {
    hasWindow: () => true,
    wake: () => events.push('wake'),
    send: () => events.push('send'),
    layoutInput: () => ({ n: 1 }),
    noted: () => events.push('noted'),
    settled: () => true,
    save: () => events.push('save'),
    ...over,
  }
  return { p: createPublisher(deps), events }
}

describe('sending the board', () => {
  it('wakes, sends, then saves, in that order', () => {
    const { p, events } = publisher()
    p.push(true)
    expect(events).toEqual(['wake', 'send', 'noted', 'save'])
  })
  it('NEVER saves before the restore has settled', () => {
    const { p, events } = publisher({ settled: () => false })
    p.push(true)
    vi.advanceTimersByTime(1000)
    expect(events).toEqual(['wake', 'send', 'noted'])
  })
  it('a burst of pushes is one send', () => {
    const { p, events } = publisher()
    p.push(); p.push(); p.push()
    expect(events).toEqual([])
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect(events.filter((e) => e === 'send')).toHaveLength(1)
  })
  it('the next burst sends again', () => {
    const { p, events } = publisher()
    p.push(); vi.advanceTimersByTime(PUSH_DELAY_MS)
    p.push(); vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect(events.filter((e) => e === 'send')).toHaveLength(2)
  })
  it('urgent goes now and takes the waiting one with it', () => {
    const { p, events } = publisher()
    p.push(); p.push(true)
    expect(events.filter((e) => e === 'send')).toHaveLength(1)
    vi.advanceTimersByTime(PUSH_DELAY_MS * 2)
    expect(events.filter((e) => e === 'send')).toHaveLength(1)
  })
  it('after an urgent push, a normal one can still be scheduled', () => {
    const { p, events } = publisher()
    p.push(); p.push(true); p.push()
    vi.advanceTimersByTime(PUSH_DELAY_MS)
    expect(events.filter((e) => e === 'send')).toHaveLength(2)
  })
  it('with no window, nothing happens at all', () => {
    const { p, events } = publisher({ hasWindow: () => false })
    p.push(); p.push(true)
    vi.advanceTimersByTime(1000)
    expect(events).toEqual([])
  })
  it('after stop nothing is sent or saved, including what was already waiting', () => {
    const { p, events } = publisher()
    p.push()
    p.stop()
    p.push(); p.push(true)
    vi.advanceTimersByTime(1000)
    expect(events).toEqual([])
  })
  it('saves the very input it noted', () => {
    const noted: unknown[] = []; const saved: unknown[] = []
    const input = { n: 7 }
    const { p } = publisher({ layoutInput: () => input, noted: (i) => noted.push(i), save: (i) => saved.push(i) })
    p.push(true)
    expect(noted[0]).toBe(input)
    expect(saved[0]).toBe(input)
  })
})

describe('a pass that must not overlap itself', () => {
  it('does not start while the last one runs, and runs again after', async () => {
    let finish = () => {}
    const pass = vi.fn(() => new Promise<void>((r) => { finish = r }))
    const tick = guarded(pass)
    tick(); tick(); tick()
    expect(pass).toHaveBeenCalledTimes(1)
    finish()
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    tick()
    expect(pass).toHaveBeenCalledTimes(2)
  })
  it('a failed pass does not stop the next', async () => {
    const pass = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined)
    const tick = guarded(pass)
    tick()
    await vi.advanceTimersByTimeAsync(0)
    tick()
    expect(pass).toHaveBeenCalledTimes(2)
  })
})

describe('draining output', () => {
  it('sends what each pane produced, and nothing for a pane with none', () => {
    const sent: string[][] = []
    drainOutput(['a', 'b'], (id) => (id === 'a' ? 'x' : ''), (id, c) => sent.push([id, c]))
    expect(sent).toEqual([['a', 'x']])
  })
  it('with no window it still drains, or a hidden app grows without bound', () => {
    const drain = vi.fn(() => 'x')
    drainOutput(['a', 'b'], drain, null)
    expect(drain).toHaveBeenCalledTimes(2)
  })
  it('counts rather than logs', () => {
    const count = vi.spyOn(log, 'count')
    drainOutput(['a'], () => 'xyz', () => {})
    expect(count).toHaveBeenCalledWith('out.bytes', 3)
  })
})

describe('the port scan', () => {
  const ports = (n: number) => [{ port: n } as never]
  it('hands the scan each real pane\'s shell', async () => {
    const scan = vi.fn(async (_shells: Map<number, string>) => new Map())
    await refreshPorts([makePane({ id: 'p1' }), makePane({ id: 'd', demo: {} as never }), makePane({ id: 'x' })], (id) => (id === 'x' ? null : 5), scan)
    expect([...scan.mock.calls[0]![0]]).toEqual([[5, 'p1']])
  })
  it('reports a change and takes it', async () => {
    const p = makePane({ id: 'a' })
    expect(await refreshPorts([p], () => 1, async () => new Map([['a', ports(3000)]]))).toBe(true)
    expect(p.ports).toEqual(ports(3000))
  })
  it('the same answer is no change', async () => {
    const p = makePane({ id: 'a', ports: ports(3000) })
    expect(await refreshPorts([p], () => 1, async () => new Map([['a', ports(3000)]]))).toBe(false)
  })
  it('a pane missing from the answer has stopped serving', async () => {
    const p = makePane({ id: 'a', ports: ports(3000) })
    expect(await refreshPorts([p], () => 1, async () => new Map())).toBe(true)
    expect(p.ports).toEqual([])
  })
  it('no listing keeps what every pane had', async () => {
    const p = makePane({ id: 'a', ports: ports(3000) })
    expect(await refreshPorts([p], () => 1, async () => null)).toBe(false)
    expect(p.ports).toEqual(ports(3000))
  })
})

describe('staying awake', () => {
  const hold = () => {
    const start = vi.fn(() => 7); const stop = vi.fn()
    return { h: createAwakeHold({ start, stop }), start, stop }
  }
  it('takes one blocker however often it is asked', () => {
    const { h, start } = hold()
    h(true, 'm'); h(true, 'm'); h(true, 'm')
    expect(start).toHaveBeenCalledTimes(1)
  })
  it('lets it go when the work ends, and can take it again', () => {
    const { h, start, stop } = hold()
    h(true, 'm'); h(false, 'm')
    expect(stop).toHaveBeenCalledWith(7)
    h(false, 'm')
    expect(stop).toHaveBeenCalledTimes(1)
    h(true, 'm')
    expect(start).toHaveBeenCalledTimes(2)
  })
  it('never releases what it does not hold', () => {
    const { h, stop } = hold()
    h(false, 'm')
    expect(stop).not.toHaveBeenCalled()
  })
})

describe('the timers', () => {
  it('each task runs at its own speed', async () => {
    const t = { output: vi.fn(), status: vi.fn(), awake: vi.fn(), reading: vi.fn(async () => {}), ports: vi.fn(async () => {}) }
    startLoops(t)
    await vi.advanceTimersByTimeAsync(PORT_TICK_MS)
    expect(t.status.mock.calls.length).toBe(Math.floor(PORT_TICK_MS / STATUS_TICK_MS))
    expect(t.awake.mock.calls.length).toBe(Math.floor(PORT_TICK_MS / STATUS_TICK_MS))
    expect(t.reading).toHaveBeenCalledTimes(PORT_TICK_MS / READING_TICK_MS)
    expect(t.ports).toHaveBeenCalledTimes(1)
    expect(t.output.mock.calls.length).toBeGreaterThan(200)
    vi.clearAllTimers()
  })
  it('a slow reading pass does not stack up', async () => {
    const t = { output: () => {}, status: () => {}, awake: () => {}, reading: vi.fn(() => new Promise<void>(() => {})), ports: async () => {} }
    startLoops(t)
    await vi.advanceTimersByTimeAsync(READING_TICK_MS * 5)
    expect(t.reading).toHaveBeenCalledTimes(1)
    vi.clearAllTimers()
  })
})

describe('telling the system', () => {
  const pane = () => makePane({ id: 'a', slot: 3, cwd: '/work/harnes', triaged: { status: 'needs-you', needsReason: 'asked' } })
  const deps = (over: Partial<NotifyDeps> = {}): NotifyDeps => ({ supported: () => true, show: vi.fn(), focusPane: vi.fn(), ...over })

  it('names the seat and the project', () => {
    const d = deps()
    notifyPane(pane(), d)
    expect(vi.mocked(d.show).mock.calls[0]![0].title).toBe('P3 harnes')
  })
  it('a click takes you to that pane', () => {
    const d = deps({ show: vi.fn((_t, onClick) => onClick()) })
    const p = pane()
    notifyPane(p, d)
    expect(d.focusPane).toHaveBeenCalledWith(p)
  })
  it('stays quiet where it is not supported', () => {
    const d = deps({ supported: () => false })
    notifyPane(pane(), d)
    expect(d.show).not.toHaveBeenCalled()
  })
  it('a refusal from the platform is never a crash', () => {
    expect(() => notifyPane(pane(), deps({ show: () => { throw new Error('no') } }))).not.toThrow()
  })
})

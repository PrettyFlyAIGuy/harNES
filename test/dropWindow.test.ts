/** The window's own answers to a drag (renderer/drop), on a stand-in page: what is ours, and what is left alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dragHasFiles, fileUrlPaths, letGoInside, watchDrops, type DropBoard } from '../src/renderer/drop'

type Listener = (e: unknown) => void
function page() {
  const on = new Map<string, Listener>()
  const el = () => ({ className: '', style: {} as Record<string, string>, textContent: '', isConnected: false, setAttribute() {}, remove() { this.isConnected = false } })
  const made: Array<ReturnType<typeof el>> = []
  const cell = { dataset: { stagePane: 'a' }, getBoundingClientRect: () => ({ left: 300, top: 60, right: 900, bottom: 600, width: 600, height: 540 }) }
  const box = { getBoundingClientRect: cell.getBoundingClientRect }
  const p = {
    screen: false, card: null as string | null,
    defaultView: { innerWidth: 1200, innerHeight: 700, addEventListener: (k: string, f: Listener) => on.set(k, f), removeEventListener: (k: string) => on.delete(k) },
    createElement: () => { const e = el(); made.push(e); return e },
    querySelectorAll: () => [cell],
    querySelector: (s: string) => (s.includes('.overlay') ? (p.screen ? {} : null) : box),
    elementFromPoint: () => ({ closest: (s: string) => (s === '[data-pane]' && p.card ? { dataset: { pane: p.card } } : null) }),
    body: { append: (...e: Array<{ isConnected: boolean }>) => e.forEach((x) => { x.isConnected = true }), getBoundingClientRect: cell.getBoundingClientRect },
  }
  const fire = (type: string, over: Record<string, unknown> = {}) => {
    const e = { type, clientX: 10, clientY: 10, target: 'one', preventDefault: vi.fn(), stopPropagation: vi.fn(), dataTransfer: { types: ['Files'], files: [{ name: 'f' }], effectAllowed: 'all', dropEffect: 'none', getData: () => '' }, ...over }
    on.get(type)?.(e)
    return e
  }
  return { p, on, made, fire }
}
let board: { [K in keyof DropBoard]: ReturnType<typeof vi.fn> }
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal('window', { harnes: { log: () => {} } })
  board = { nameOf: vi.fn((id: string) => ({ a: 'P1 FERN', z: 'P9 MOSS' })[id] ?? null), active: vi.fn(() => 'a'), toPane: vi.fn(), toFolder: vi.fn(), nothing: vi.fn() } as never
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const start = () => { const s = page(); const stop = watchDrops(board as unknown as DropBoard, s.p as unknown as Document); return { ...s, stop, plate: s.made[1]! } }

describe('a file over the window', () => {
  it('is said yes to at the first event, anywhere, and named', () => {
    const { fire, plate } = start()
    const e = fire('dragenter')
    expect(e.preventDefault).toHaveBeenCalled()
    expect(e.dataTransfer.dropEffect).toBe('copy')
    expect(plate).toMatchObject({ isConnected: true, textContent: 'DROP INTO P1 FERN' })
  })
  it('goes to the pane whose card is under it, as the hint says', () => {
    const { p, fire, plate } = start()
    p.card = 'z'
    fire('dragover')
    expect(plate.textContent).toBe('DROP INTO P9 MOSS')
    fire('drop')
    expect(board.toPane.mock.calls[0]![0]).toBe('z')
    expect(plate.isConnected).toBe(false)
  })
  it('moving from one part of the page to the next is not leaving it; leaving it is', () => {
    const { fire, plate } = start()
    fire('dragenter', { target: 'one' })
    fire('dragenter', { target: 'two' })
    fire('dragleave', { target: 'one' })
    expect(plate.isConnected).toBe(true)
    fire('dragleave', { target: 'two' })
    expect(plate.isConnected).toBe(false)
  })
  it('a drag that just stops takes its hint with it, and so does a key or the mouse', () => {
    const { fire, plate } = start()
    fire('dragover')
    vi.advanceTimersByTime(1_000)
    fire('dragover')
    vi.advanceTimersByTime(1_000)
    expect(plate.isConnected).toBe(true)
    vi.advanceTimersByTime(1_000)
    expect(plate.isConnected).toBe(false)
    fire('dragover')
    fire('mousemove', { buttons: 0 })
    expect(plate.isConnected).toBe(false)
  })
  it('a promised file comes with no types: said so, not turned away in silence', () => {
    const { fire } = start()
    const none = { dataTransfer: { types: [], files: [], effectAllowed: 'all', dropEffect: 'none', getData: () => '' } }
    expect(fire('dragover', none).preventDefault).toHaveBeenCalled()
    fire('drop', none)
    expect(board.nothing).toHaveBeenCalledWith('no-file')
  })
  it('with a screen over the board nothing takes it, and the hint says what to do', () => {
    const { p, fire, plate } = start()
    p.screen = true
    expect(fire('dragover').dataTransfer.dropEffect).toBe('none')
    expect(plate.textContent).toBe('CLOSE THIS SCREEN TO DROP A FILE')
    fire('drop')
    expect(board.toPane).not.toHaveBeenCalled()
    expect(board.nothing).toHaveBeenCalledWith('covered')
  })
})

describe('the plate and the drop are one', () => {
  it('the board changes under a still pointer: it goes where the plate says, or says why not', () => {
    const { p, fire, plate } = start()
    p.card = 'z'
    fire('dragover')
    expect(plate.textContent).toBe('DROP INTO P9 MOSS')
    p.card = 'a' // the list has moved; the plate has not been asked again
    fire('drop')
    expect(board.toPane.mock.calls[0]![0]).toBe('z')
    p.card = 'z'
    fire('dragover')
    board.nameOf.mockImplementation((id: string) => (id === 'a' ? 'P1 FERN' : null))
    fire('drop')
    expect(board.toPane).toHaveBeenCalledTimes(1)
    expect(board.nothing).toHaveBeenCalledWith('left')
  })
  it('any path over any board: 2,000 drops, each into the pane on the plate', () => {
    const { p, fire, plate } = start()
    const names: Record<string, string> = { a: 'P1 FERN', z: 'P9 MOSS', y: 'P4 IVY' }
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 16807) % 2147483647; return seed % n }
    board.nameOf.mockImplementation((id: string) => names[id] ?? null)
    for (let i = 0; i < 2_000; i++) {
      for (let k = rnd(4); k >= 0; k--) { p.card = [null, 'a', 'z', 'y'][rnd(4)]!; fire('dragover', { clientX: rnd(1200), clientY: rnd(700) }) }
      const read = plate.textContent
      p.card = [null, 'a', 'z', 'y'][rnd(4)]!
      board.toPane.mockClear()
      fire('drop', { clientX: rnd(1200), clientY: rnd(700) })
      expect(`DROP INTO ${names[board.toPane.mock.calls[0]![0] as string]}`).toBe(read)
    }
  })
})

describe('no file came', () => {
  it('let go well inside, over a pane: said; carried out, near an edge or just moving on: not', () => {
    const { fire } = start()
    const drag = (x: number, y: number) => { fire('dragenter', { clientX: x, clientY: y }); vi.advanceTimersByTime(20); fire('dragover', { clientX: x, clientY: y }); fire('dragleave') }
    drag(600, 300)
    expect(board.nothing).toHaveBeenCalledWith('lost')
    board.nothing.mockClear()
    drag(600, 30)
    fire('dragover', { clientX: 600, clientY: 300 })
    fire('drop', { clientX: 600, clientY: 300 })
    expect(board.nothing).not.toHaveBeenCalled()
  })
  it('a file on its way out fast has left, not been let go', () => {
    expect(letGoInside({ x: 900, y: 300 }, { x: 0, y: 0 }, 1200, 700)).toBe(true)
    expect(letGoInside({ x: 1100, y: 300 }, { x: 3, y: 0 }, 1200, 700)).toBe(false)
    expect(letGoInside({ x: 1150, y: 300 }, { x: 0, y: 0 }, 1200, 700)).toBe(false)
  })
})

it('harNES\'s own drags are left alone: a card being moved, and one with a picture in it', () => {
  const { fire } = start()
  const card = { types: ['text/plain'], files: [], effectAllowed: 'move', dropEffect: 'none', getData: () => '' }
  expect(fire('dragover', { dataTransfer: card }).preventDefault).not.toHaveBeenCalled()
  fire('dragstart')
  expect(fire('dragover').preventDefault).not.toHaveBeenCalled()
  fire('dragend')
  expect(fire('dragover').preventDefault).toHaveBeenCalled()
})

it('reads files out of what is dragged', () => {
  expect(dragHasFiles({ types: ['text/plain'] })).toBe(false)
  expect(fileUrlPaths('# x\nfile:///a/b%20c.png\nhttps://x.y/z')).toEqual(['/a/b c.png'])
})

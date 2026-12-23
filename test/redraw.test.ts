/** A PAGE LOADED AGAIN: an idle agent is told a size it did not have, then its own, and draws itself (main/redraw). */
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REDRAW_MS, createRedraw } from '../src/main/redraw'
import { createScreens } from '../src/main/screens'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Terminals as macOS has them: a program hears of a size only when it is another one, and an agent then draws its whole screen on the page there is. */
function board() {
  const agents = new Set(['a', 'b']), sizes = new Map<string, string>(), heard: string[] = [], told: string[] = []
  let page = new Set<string>()
  const screens = createScreens()
  const prints = (id: string) => { screens.printed(id, 0); page.add(id) }
  const redraw = createRedraw({
    lives: (id) => agents.has(id),
    tell: (id, cols, rows) => {
      told.push(`${id} ${cols}x${rows}`)
      if (cols < 1 || rows < 1 || sizes.get(id) === `${cols}x${rows}`) return
      sizes.set(id, `${cols}x${rows}`)
      heard.push(id)
      if (agents.has(id)) prints(id)
    },
  })
  const all = ['a', 'b', 'sh']
  return {
    agents, sizes, heard, told, redraw, prints,
    drawn: (id: string) => page.has(id),
    /** As main does at a page's end and at each start of one. */
    loads: () => { page = new Set(); redraw.pageGone(all.filter((id) => screens.prints(id) > 0)) },
    wait: () => vi.advanceTimersByTime(REDRAW_MS),
    clear: () => { heard.length = 0; told.length = 0 },
  }
}
const running = () => {
  const x = board()
  x.loads()
  for (const id of ['a', 'b', 'sh']) { x.redraw.resize(id, 100, 40); x.prints(id) }
  return x
}

it('a normal start: each size as it was measured, at once, nothing more', () => {
  const x = running()
  expect(x.told).toEqual(['a 100x40', 'b 100x40', 'sh 100x40'])
  x.wait()
  expect(x.told).toHaveLength(3)
  expect(vi.getTimerCount()).toBe(0)
})

describe('the page loaded again', () => {
  const again = () => { const x = running(); x.clear(); x.loads(); x.loads(); return x }
  it('each living agent draws itself, once, and ends at its own size', () => {
    const x = again()
    for (const id of ['a', 'b']) x.redraw.resize(id, 100, 40)
    x.wait()
    expect(x.told).toEqual(['a 99x40', 'b 99x40', 'a 100x40', 'b 100x40'])
    for (const id of ['a', 'b']) { expect(x.drawn(id)).toBe(true); expect(x.sizes.get(id)).toBe('100x40') }
    x.clear()
    x.redraw.resize('a', 100, 40)
    x.wait()
    expect(x.told).toEqual(['a 100x40'])
  })
  it('one not on the stage: when it is first shown', () => {
    const x = again()
    x.redraw.resize('a', 100, 40)
    vi.advanceTimersByTime(3_600_000)
    expect(x.drawn('b')).toBe(false)
    x.redraw.resize('b', 100, 40)
    x.wait()
    expect(x.drawn('b')).toBe(true)
  })
  it('a terminal is told its size and hears nothing of it; nor does a pane whose agent is dead or asleep', () => {
    const x = again()
    x.agents.delete('b')
    for (const id of ['sh', 'b']) x.redraw.resize(id, 100, 40)
    x.wait()
    expect(x.told).toEqual(['sh 100x40', 'b 100x40'])
    expect(x.heard).toEqual([])
  })
  it('measured twice while it is under way, or with a new size: it ends at the last one', () => {
    const x = again()
    x.redraw.resize('a', 100, 40)
    x.redraw.resize('a', 99, 40)
    x.redraw.resize('a', 120, 30)
    x.wait()
    expect(x.told).toEqual(['a 99x40', 'a 120x30'])
  })
  it('its new size happens to be one column less than the page before: it still hears of one', () => {
    const x = again()
    x.redraw.resize('a', 99, 40)
    x.wait()
    expect(x.heard.length).toBeGreaterThan(0)
    expect(x.sizes.get('a')).toBe('99x40')
  })
  it('not laid out yet: still owed', () => {
    const x = again()
    x.redraw.resize('a', 0, 0)
    x.redraw.resize('a', 100, 40)
    x.wait()
    expect(x.drawn('a')).toBe(true)
  })
  it('closed in between: nothing more is said to it', () => {
    const x = again()
    x.redraw.resize('a', 100, 40)
    x.redraw.forget('a')
    x.wait()
    expect(x.told).toEqual(['a 99x40'])
    expect(vi.getTimerCount()).toBe(0)
  })
  it('it crashes again: drawn again on the next page', () => {
    const x = again()
    x.redraw.resize('a', 100, 40)
    x.loads()
    x.wait()
    x.loads()
    x.redraw.resize('a', 100, 40)
    x.wait()
    expect(x.drawn('a')).toBe(true)
    expect(x.sizes.get('a')).toBe('100x40')
  })
})

it('main: asked for where the page goes or starts, before the count of prints could go; sizes pass through it; a pane that leaves is forgotten', () => {
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  const reset = main.slice(main.indexOf('onRendererReset: () => {'), main.indexOf('onRendererReset: () => {') + 300)
  expect(reset).toContain('redraw.pageGone([...panes.keys()].filter((id) => screens.prints(id) > 0))')
  expect(main).toContain('return redraw.resize(id, cols, rows)')
  expect(main).toContain('redraw.forget(id)')
  expect(main).toContain("p.kind === 'agent' && !p.diedAt && ptyPid(id) !== null")
})

import { describe, it, expect } from 'vitest'
import { SWITCH_TIMEOUT_MS, SwitchClock, newlyStarting } from '@core/switching'

describe('newlyStarting - which panes get the STARTING plate', () => {
  it('marks a pane woken from STANDBY', () => {
    expect(newlyStarting([{ id: 'a', standby: true }], [{ id: 'a', standby: false }])).toEqual(['a'])
  })

  it('marks a pane that is new on the board and running', () => {
    expect(newlyStarting([{ id: 'a' }], [{ id: 'a' }, { id: 'b' }])).toEqual(['b'])
  })

  it('does not mark a new pane that arrives parked', () => {
    expect(newlyStarting([], [{ id: 'b', standby: true }])).toEqual([])
  })

  it('leaves a pane that was already running alone', () => {
    expect(newlyStarting([{ id: 'a' }], [{ id: 'a' }])).toEqual([])
  })

  it('marks nothing on the first snapshot - a quiet live pane is not a starting one', () => {
    expect(newlyStarting(null, [{ id: 'a' }, { id: 'b', standby: false }])).toEqual([])
  })
})

describe('SwitchClock - click to screen', () => {
  const clock = () => {
    let t = 1000
    const c = new SwitchClock(() => t)
    return { c, at: (ms: number) => (t = 1000 + ms) }
  }

  it('times a running pane from click to its first painted frame', () => {
    const { c, at } = clock()
    c.click('a', false)
    at(12)
    c.snapshot('a')
    at(40)
    expect(c.painted('a')).toEqual({ pane: 'a', kind: 'running', snapshotMs: 12, paintMs: 40, firstTextMs: null, complete: true })
    expect(c.pending()).toBeNull()
  })

  it('ignores snapshots that name another pane', () => {
    const { c, at } = clock()
    c.click('a', false)
    at(5)
    c.snapshot('b')
    expect(c.painted('a')).toBeNull()
    at(9)
    c.snapshot('a')
    expect(c.painted('a')?.snapshotMs).toBe(9)
  })

  it('waits for first output on a starting pane, in either order', () => {
    const { c, at } = clock()
    c.click('a', true)
    at(10)
    c.snapshot('a')
    at(30)
    expect(c.painted('a')).toBeNull()
    at(1800)
    expect(c.output('a')).toMatchObject({ kind: 'starting', paintMs: 30, firstTextMs: 1800, complete: true })

    c.click('b', true)
    at(1810)
    c.snapshot('b')
    at(1900)
    expect(c.output('b')).toBeNull()
    at(1950)
    expect(c.painted('b')).toMatchObject({ snapshotMs: 10, firstTextMs: 100, paintMs: 150, complete: true })
  })

  it('reports a switch cut short by another click as incomplete', () => {
    const { c, at } = clock()
    c.click('a', true)
    at(500)
    const cut = c.click('b', false)
    expect(cut).toMatchObject({ pane: 'a', snapshotMs: null, complete: false })
    expect(c.pending()).toBe('b')
  })

  it('gives up after the time limit', () => {
    const { c, at } = clock()
    c.click('a', true)
    at(SWITCH_TIMEOUT_MS - 1)
    expect(c.expire()).toBeNull()
    at(SWITCH_TIMEOUT_MS)
    expect(c.expire()).toMatchObject({ pane: 'a', complete: false })
  })
})

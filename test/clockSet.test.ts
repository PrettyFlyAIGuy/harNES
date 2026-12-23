/** The Mac's clock set back or forward two hours while harNES runs: nothing may wait for the clock to catch up. */
import { createSteadyClock } from '@core/steadyClock'
import { OutputRhythm } from '@core/status'
import { evaluateStatuses } from '../src/main/status'
import { turnNow, QUIT_STUCK_MS, SILENT_MS } from '../src/main/instance'
import { createPresence } from '../src/main/presence'
import { makePane } from './helpers/pane'

const H2 = 2 * 3600_000
const T = 1_800_000_000_000

/** A wall clock somebody can set, and the steady one made from it. */
function clocks() {
  let wall = T
  const steady = createSteadyClock(() => wall)
  steady.now()
  return { steady, wall: () => wall, pass: (ms: number) => { wall += ms; return steady.now() }, set: (by: number) => { wall += by; steady.now() } }
}

describe('the steady clock', () => {
  it('is the wall clock until that goes back, then carries on without a gap', () => {
    const c = clocks()
    expect(c.pass(1_000)).toBe(c.wall())
    const before = c.steady.now()
    c.set(-H2)
    expect(c.steady.now()).toBe(before)
    expect(c.pass(5_000)).toBe(before + 5_000)
    expect(c.steady.ahead()).toBe(H2)
  })
  it('follows a jump forward, as waking from sleep is one', () => {
    const c = clocks()
    c.set(H2)
    expect(c.steady.now()).toBe(c.wall())
    expect(c.steady.ahead()).toBe(0)
  })
})

/** A pane that works, has the clock set, stops, and is left alone off the stage. */
function finish(by: number, on: 'steady' | 'wall') {
  const c = clocks()
  const now = () => (on === 'steady' ? c.steady.now() : c.wall())
  const p = makePane({ id: 'a', seenAt: T, triaged: { status: 'working', needsReason: null }, rhythm: new OutputRhythm() })
  const tick = () => evaluateStatuses({ panes: [p], isVisible: () => false, focused: () => false, alert: () => {} }, now())
  for (let i = 0; i < 40; i++) { c.pass(150); p.buffer = `step ${i}`; p.rhythm.onOutput(now()); tick() }
  c.set(by)
  for (let i = 0; i < 200; i++) { c.pass(150); tick() }
  return p.triaged
}

describe('a pane that finishes after the clock was set', () => {
  it('says DONE within half a minute, whichever way it was set', () => {
    expect(finish(-H2, 'steady').needsReason).toBe('done')
    expect(finish(H2, 'steady').needsReason).toBe('done')
  })
  it('which on the wall clock it did not', () => {
    expect(finish(-H2, 'wall').needsReason).not.toBe('done')
  })
})

describe('the note another copy left', () => {
  const note = (state: 'up' | 'quitting' | 'done') => ({ pid: 1, born: null, state, at: T + H2 })
  it('dated in the future holds nobody up: its age is how long it has been watched', () => {
    expect(turnNow(note('done'), T + H2, true, T, 1_000)).toBe('closing')
    expect(turnNow(note('done'), T + H2, true, T, 5_000)).toBe('start')
    expect(turnNow(note('quitting'), T + H2, true, T, QUIT_STUCK_MS)).toBe('stuck-closing')
    expect(turnNow(note('up'), T + H2, true, T, 1_000)).toBe('open')
    expect(turnNow(note('up'), T + H2, true, T, SILENT_MS)).toBe('stuck-open')
  })
})

it('a look: something stamped after the clock was set back is not seen by a touch from before', () => {
  const c = clocks()
  let input = T
  const p = createPresence({ now: c.steady.now, fromWall: (t) => t + c.steady.ahead(), inFront: () => true, locked: () => false, env: () => ({}), idleSeconds: () => Math.floor((c.steady.now() - input) / 1000) })
  p.focus(true)
  c.pass(2_000)
  c.set(-H2)
  const asked = c.wall()
  c.pass(10_000)
  expect(p.touchedSince(asked)).toBe(false)
  input = c.steady.now()
  c.pass(1_500)
  expect(p.touchedSince(asked)).toBe(true)
})

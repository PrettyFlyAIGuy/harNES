/**
 * EJECT's presses: two always, and with GUARD BUSY PANES on, one more for a
 * pane that is still working - an ask that names why.
 */

import { describe, it, expect } from 'vitest'
import { busyReason, ejectLabel, ejectPress, type EjectArm } from '@core/eject'
import { DEFAULT_SETTINGS } from '@core/settings'

/** Press EJECT `n` times on `id`, returning how many presses it took to close (0 = never). */
function pressesToClose(n: number, busy: string | null, guard: boolean, id = 'p1'): number {
  let arm: EjectArm | null = null
  for (let i = 1; i <= n; i++) {
    const r = ejectPress(arm, id, busy, guard)
    if (r.close) return i
    arm = r.arm
  }
  return 0
}

describe('what counts as busy', () => {
  const none = { out: 0, commands: 0 }
  it('is a working agent', () => {
    expect(busyReason('working', none)).toBe('Its agent is still working')
  })

  it('is an idle agent with work still going, as the card counts it: mercs and shells', () => {
    expect(busyReason('idle', { out: 2, commands: 0 })).toBe('Its agent is idle; 2 mercs still working')
    expect(busyReason('needs-you', { out: 1, commands: 1 })).toBe('Its agent is idle; 1 merc and 1 shell still working')
  })

  it('is not a pane with nothing running', () => {
    expect(busyReason('idle', none)).toBeNull()
    expect(busyReason('needs-you', none)).toBeNull()
  })
})

describe('EJECT', () => {
  it('ships with the guard on', () => {
    expect(DEFAULT_SETTINGS.confirmCloseWorking).toBe(true)
  })

  it('always takes two presses', () => {
    expect(pressesToClose(1, null, false)).toBe(0)
    expect(pressesToClose(5, null, false)).toBe(2)
    expect(pressesToClose(5, null, true)).toBe(2)
  })

  it('takes two presses on a busy pane when the guard is off', () => {
    expect(pressesToClose(5, 'Its agent is still working', false)).toBe(2)
  })

  it('asks once more on a busy pane when the guard is on, and says why', () => {
    const why = 'Its agent is still working'
    const first = ejectPress(null, 'p1', why, true)
    expect(first).toEqual({ arm: { id: 'p1', step: 'armed' }, close: false })
    const second = ejectPress(first.arm, 'p1', why, true)
    expect(second).toEqual({ arm: { id: 'p1', step: 'guard', why }, close: false })
    const label = ejectLabel(second.arm, 'p1')
    expect(label.text).toBe('STILL WORKING - PRESS AGAIN')
    expect(label.title).toContain(why)
    expect(ejectPress(second.arm, 'p1', why, true)).toEqual({ arm: null, close: true })
  })

  it('still closes on the third press if the pane went idle while it asked', () => {
    const armed = ejectPress(null, 'p1', 'x', true).arm
    const guard = ejectPress(armed, 'p1', 'x', true).arm
    expect(ejectPress(guard, 'p1', null, true).close).toBe(true)
  })

  it('starts over when the press lands on a different pane', () => {
    const armed: EjectArm = { id: 'p1', step: 'guard', why: 'x' }
    expect(ejectPress(armed, 'p2', null, true)).toEqual({ arm: { id: 'p2', step: 'armed' }, close: false })
  })

  it('reads plain EJECT for a pane that is not the one armed', () => {
    expect(ejectLabel(null, 'p1').text).toBe('EJECT')
    expect(ejectLabel({ id: 'p2', step: 'armed' }, 'p1').text).toBe('EJECT')
    expect(ejectLabel({ id: 'p1', step: 'armed' }, 'p1').text).toBe('EJECT? PRESS AGAIN')
  })
})

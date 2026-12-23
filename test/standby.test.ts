/**
 * STANDBY - restored consoles that start only when opened.
 *
 * A board of twenty-one came back as twenty-one live Claude Code processes and
 * the Mac ran out of application memory with harNES named at almost 9 GB.
 */
import { describe, it, expect } from 'vitest'
import { Standby, dueToWake, restoresOnStandby, RESTORE_MODES } from '@core/standby'

describe('restoresOnStandby', () => {
  it('parks restored panes only in ON DEMAND', () => {
    expect(restoresOnStandby('demand', false)).toBe(true)
    expect(restoresOnStandby('all', false)).toBe(false)
    expect(restoresOnStandby('off', false)).toBe(false)
  })

  it('never parks a Summons member, whose partner waits on it to be ready', () => {
    expect(restoresOnStandby('demand', true)).toBe(false)
  })

  it('offers the three modes, ON DEMAND first', () => {
    expect(RESTORE_MODES).toEqual(['demand', 'all', 'off'])
  })
})

describe('Standby', () => {
  it('hands a start function back exactly once', async () => {
    const s = new Standby()
    let started = 0
    s.hold('a', async () => { started += 1 })
    expect(s.has('a')).toBe(true)
    expect(s.size).toBe(1)

    const first = s.take('a')
    // Gone BEFORE it runs: a second wake mid-spawn must find nothing.
    expect(s.has('a')).toBe(false)
    expect(s.take('a')).toBeNull()
    await first?.()
    expect(started).toBe(1)
  })

  it('forgets a pane closed while parked', () => {
    const s = new Standby()
    s.hold('a', async () => {})
    s.hold('b', async () => {})
    s.forget('a')
    expect(s.ids()).toEqual(['b'])
    expect(s.take('a')).toBeNull()
  })
})

describe('dueToWake', () => {
  it('wakes the parked panes that are on the stage, and only those', () => {
    const onStage = new Set(['b', 'z'])
    expect(dueToWake(['a', 'b', 'c'], (id) => onStage.has(id))).toEqual(['b'])
    expect(dueToWake([], () => true)).toEqual([])
  })
})

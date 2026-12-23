/**
 * STAY AWAKE - when harNES holds the Mac out of idle sleep.
 *
 * The owner ran `caffeinate` by hand for long agent runs. Wrapping the agent in
 * it (`caffeinate -i claude`) would make the PTY's pid caffeinate's, and the
 * Claude socket Summons posts to is named by that pid - so harNES does it
 * itself, and only while something is actually working.
 */
import { describe, it, expect } from 'vitest'
import { wantAwake, STALE_WORK_MS, AWAKE_MODES } from '@core/awake'

const now = 10_000_000
const working = { status: 'working' as const, lastOutput: now - 1_000 }
const idle = { status: 'idle' as const, lastOutput: now - 1_000 }

describe('wantAwake', () => {
  it('WHILE WORKING holds only while a pane works or a summon quest runs', () => {
    expect(wantAwake('working', [idle, working], false, now)).toBe(true)
    expect(wantAwake('working', [idle], false, now)).toBe(false)
    expect(wantAwake('working', [], false, now)).toBe(false)
    // A quest between turns - both members idle while harNES runs the check - is still work.
    expect(wantAwake('working', [idle], true, now)).toBe(true)
  })

  it('does not let a pane stuck on WORKING hold the Mac awake forever', () => {
    const stuck = { status: 'working' as const, lastOutput: now - STALE_WORK_MS - 1 }
    expect(wantAwake('working', [stuck], false, now)).toBe(false)
    expect(wantAwake('working', [{ status: 'working' as const, lastOutput: null }], false, now)).toBe(false)
  })

  it('ALWAYS holds and OFF never does', () => {
    expect(wantAwake('always', [], false, now)).toBe(true)
    expect(wantAwake('off', [working], true, now)).toBe(false)
  })

  it('offers the three modes, WHILE WORKING first', () => {
    expect(AWAKE_MODES).toEqual(['working', 'always', 'off'])
  })
})

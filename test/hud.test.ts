import { describe, it, expect } from 'vitest'
import { computeHud, formatCount, EMPTY_HUD,
  formatUptime,
  shouldAlert, alertText } from '@core/hud'
import type { Mercenary, Session } from '@shared/types'

function merc(state: Mercenary['state']): Mercenary {
  return { agentId: 'x', label: 'x', agentType: null, model: null, state, currentTool: null, tokens: 0, hasReport: false }
}

function session(over: Partial<Session> = {}): Session {
  return {
    id: 's', slot: 1, title: 't', aiTitle: null, cwd: '/p', projectSlug: '-p', model: null,
    status: 'idle', needsReason: null, context: null, mercs: [], railPinned: false, configDir: null, archetype: null, kind: 'agent',
    ports: [], agentId: 'claude', peek: null, contested: false,
    ...over,
  }
}

describe('computeHud - every count is GLOBAL', () => {
  it('counts the whole party', () => {
    expect(computeHud({ sessions: [session(), session(), session()] }).party).toBe(3)
  })

  /**
   * A terminal is a party member. It holds a rail seat from the moment it
   * opens, so a board of eight consoles and three shells holds eleven - and a
   * PARTY that said 8 was describing a different board from the one on screen.
   */
  it('counts terminals as party members', () => {
    const hud = computeHud({
      sessions: [session(), session()],
      terminals: [{ id: 't1' }, { id: 't2' }, { id: 't3' }],
    })
    expect(hud.party).toBe(5)
  })

  it('counts terminals and nothing else: a shell has no subagents and never asks for you', () => {
    const hud = computeHud({
      sessions: [session({ status: 'needs-you', mercs: [merc('working')] })],
      terminals: [{ id: 't1' }, { id: 't2' }],
    })
    expect(hud.party).toBe(3)
    // The shells moved PARTY and left the other two counters alone.
    expect(hud.mercs).toBe(1)
    expect(hud.alert).toBe(1)
  })

  it('is unchanged when there are no terminals - the field is optional', () => {
    expect(computeHud({ sessions: [session(), session()] }).party).toBe(2)
  })

  it('counts the mercs RUNNING across EVERY session, not history', () => {
    // The whole board, not the focus - and what is happening, not what has happened.
    const hud = computeHud({
      sessions: [
        session({ mercs: [merc('working'), merc('joined')] }),
        session({ mercs: [merc('paid')] }),
        session({ mercs: [merc('left')] }), // gone: its record is deleted
        session({ mercs: [] }),
      ],
    })
    expect(hud.mercs).toBe(2)
  })

  it('counts alerts across every session', () => {
    const hud = computeHud({
      sessions: [
        session({ status: 'needs-you' }),
        session({ status: 'working' }),
        session({ status: 'needs-you' }),
      ],
    })
    expect(hud.alert).toBe(2)
  })

  it('is all zeroes for an empty board', () => {
    expect(computeHud({ sessions: [] })).toEqual(EMPTY_HUD)
  })

  it('never throws on malformed input', () => {
    expect(() => computeHud({ sessions: null as never })).not.toThrow()
    expect(computeHud({ sessions: null as never }).party).toBe(0)
  })
})

describe('formatCount', () => {
  it('pads to two digits, Mario-style', () => {
    expect(formatCount(0)).toBe('00')
    expect(formatCount(4)).toBe('04')
    expect(formatCount(12)).toBe('12')
  })

  it('shows large counts in full rather than truncating - a wrong number is worse', () => {
    expect(formatCount(128)).toBe('128')
    expect(formatCount(1024)).toBe('1024')
  })

  it('degrades safely', () => {
    expect(formatCount(-1)).toBe('00')
    expect(formatCount(Number.NaN)).toBe('00')
  })
})

describe('formatUptime', () => {
  const m = 60_000
  const h = 60 * m

  it('reads minutes under the hour, and never a bare zero unit', () => {
    expect(formatUptime(0)).toBe('0m')
    expect(formatUptime(8 * m)).toBe('8m')
    expect(formatUptime(59 * m)).toBe('59m')
  })

  it('adds hours, then drops to days and hours', () => {
    expect(formatUptime(h)).toBe('1h 0m')
    expect(formatUptime(2 * h + 14 * m)).toBe('2h 14m')
    expect(formatUptime(25 * h)).toBe('1d 1h')
  })

  it('truncates rather than rounds, so it never claims time that has not passed', () => {
    // 119 seconds is one minute of elapsed time you can defend, not two.
    expect(formatUptime(119_000)).toBe('1m')
  })

  it('survives a nonsense reading rather than printing NaN into the bar', () => {
    expect(formatUptime(Number.NaN)).toBe('0m')
    expect(formatUptime(-1)).toBe('0m')
  })
})

describe('shouldAlert - what is allowed to interrupt you', () => {
  const base = { status: 'needs-you' as const, needsReason: 'asked' as const, wasStatus: 'working' as const, wasReason: null, seen: false }

  it('interrupts for a question and for a failure', () => {
    expect(shouldAlert(base)).toBe(true)
    expect(shouldAlert({ ...base, needsReason: 'failed' })).toBe(true)
  })

  it('never interrupts for a pane you can see', () => {
    expect(shouldAlert({ ...base, seen: true })).toBe(false)
  })

  it('never interrupts for a turn that merely finished', () => {
    // The same rule the alert zone follows: a finished-but-unread turn is not
    // worth interrupting yourself for.
    expect(shouldAlert({ ...base, needsReason: 'done' })).toBe(false)
  })

  it('says it once, not on every tick it stays blocked', () => {
    expect(shouldAlert({ ...base, wasStatus: 'needs-you', wasReason: 'asked' })).toBe(false)
    // ...but a question that becomes a failure is a new thing to say.
    expect(shouldAlert({ ...base, needsReason: 'failed', wasStatus: 'needs-you', wasReason: 'asked' })).toBe(true)
  })

  it('says nothing about working or idle panes', () => {
    expect(shouldAlert({ ...base, status: 'working', needsReason: null })).toBe(false)
    expect(shouldAlert({ ...base, status: 'idle', needsReason: null })).toBe(false)
  })

  it('names the pane and why, because the name is where you have to go', () => {
    expect(alertText({ slot: 2, title: 'crystal-echoes', needsReason: 'asked' }))
      .toEqual({ title: 'P2 crystal-echoes', body: 'It is waiting on an answer.' })
    expect(alertText({ slot: 1, title: 'harNES', needsReason: 'failed' }).body).toMatch(/failed/)
  })
})


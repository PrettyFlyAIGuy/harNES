/** ⌘Q ASKS WHEN AN AGENT IS IN THE MIDDLE OF A TURN (2026-12-23): it asked for what an agent had started, and ended the agent's own turn without a word. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cardWord } from '@core/cardStatus'
import { agentQuitReason, quitHeadline } from '../src/main/status'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

type Word = Pane['triaged']
const pane = (slot: number, agent: Word['status'], card: Word = { status: agent, needsReason: null } as Word, more: Partial<Pane> = {}): Pane =>
  makePane({ id: `pane-${slot}`, slot, kind: 'agent', agent: { status: agent, needsReason: null }, triaged: card, ...more } as never)
const says = (list: Pane[], parked: string[] = []) => agentQuitReason(list, (id) => parked.includes(id))
const working = (...slots: number[]) => slots.map((s) => pane(s, 'working'))

describe('the line', () => {
  it('one, some, many: the first few by name in the order of the party, then a number', () => {
    expect(says(working(2))).toBe('1 agent is still working (P2). Quitting stops it.')
    expect(says(working(7, 1, 4))).toBe('3 agents are still working (P1, P4, P7). Quitting stops them.')
    expect(says(working(1, 2, 3, 4, 5))).toBe('5 agents are still working (P1, P2, P3, P4, P5). Quitting stops them.')
    expect(says(working(...Array.from({ length: 20 }, (_, i) => i + 1)))).toBe('20 agents are still working (P1, P2, P3, P4 and 16 more). Quitting stops them.')
  })
  it('the headline says work IS running', () => expect(quitHeadline([says(working(1))!])).toBe('Work is still running'))
})

describe('who is named', () => {
  it('nobody works: no line, so no question', () => {
    const quiet = [pane(1, 'idle'), pane(2, 'needs-you', { status: 'needs-you', needsReason: 'asked' } as Word), pane(3, 'needs-you', { status: 'needs-you', needsReason: 'done' } as Word), pane(4, 'needs-you', { status: 'needs-you', needsReason: 'failed' } as Word)]
    expect(quiet.map((p) => cardWord({ kind: 'agent', ...p.triaged }))).toEqual(['IDLE', 'HELP', 'DONE', 'FAILED'])
    expect(says(quiet)).toBeNull()
    expect(says([])).toBeNull()
  })
  it('one on STANDBY: not named', () => expect(says(working(1), ['pane-1'])).toBeNull())
  it('one whose card says WORKING only for what it started: that work has its own line', () => expect(says([pane(1, 'idle', { status: 'working', needsReason: null } as Word)])).toBeNull())
  it('a plain terminal at work: not an agent; one with an agent typed into it: is', () => {
    expect(says([pane(1, 'working', undefined, { kind: 'shell', running: null } as never)])).toBeNull()
    expect(says([pane(2, 'working', undefined, { kind: 'shell', running: 'claude' } as never)])).toBe('1 agent is still working (P2). Quitting stops it.')
  })
  it('every one it names has WORKING on its card', () => {
    const states = ['idle', 'working', 'needs-you'] as const, reasons = [null, 'asked', 'failed', 'done'] as const
    let slot = 0
    for (const a of states) for (const c of states) for (const r of reasons) for (const standby of [false, true]) {
      const p = pane(++slot, a, { status: c, needsReason: r } as Word)
      if (says([p], standby ? [p.id] : []) !== null) expect(cardWord({ kind: 'agent', ...p.triaged, standby })).toBe('WORKING')
    }
  })
})

describe('main', () => {
  const main = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  const ask = main.slice(main.indexOf('async function confirmQuit('), main.indexOf("app.on('before-quit'"))
  it('asks by it, first, on each pane\'s word as of now', () => {
    expect(ask).toContain('const reasons = [...(agents ? [agents] : []), ...helperQuitReasons(own, fresh), ...features.quitReasons()]')
    expect(ask.indexOf('statusTick(false)')).toBeGreaterThan(-1)
    expect(ask.indexOf('statusTick(false)')).toBeLessThan(ask.indexOf('agentQuitReason('))
  })
  it('not when the Mac itself logs out or shuts down: as before', () => {
    expect(main).toContain("powerMonitor.on('shutdown', () => { macEndsAt = steadyNow(); quitGate.macEnds() })")
    expect(ask).toContain('steadyNow() - macEndsAt < MAC_ENDS_MS ? null : agentQuitReason(')
  })
})

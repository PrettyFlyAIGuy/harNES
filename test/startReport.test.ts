/**
 * WHAT THE START LINES DID (main/startReport): the newest pane per agent and
 * the mode its own record shows, only where that record is certainly its own,
 * and a launch that quit as it started.
 */
import { newPane, type Pane } from '../src/main/panes'
import { observedLine } from '@core/startFlags'
import { EMPTY_LAYOUT, parseLayout, serializeLayout } from '@core/layout'
import { accessBadge, BOOT_MS, certainRecord, loadStartSeen, noteBoot, noteExit, resetStartReport, startFailures, startObservations, startSeen } from '../src/main/startReport'

const T = 1_000_000
function pane(id: string, agentId: string, over: Partial<Pane> = {}): Pane {
  const p = newPane({ id, cwd: '/w', slot: Number(id.replace(/\D/g, '')) || 1, account: null, configDir: null, kind: 'agent', agentId, model: null }, T)
  p.launched = { line: agentId === 'codex' ? 'codex --yolo' : 'claude', at: T }
  return Object.assign(p, over)
}
const withAccess = (p: Pane, access: NonNullable<Pane['lastReading']>['access']) => {
  p.lastReading = { title: null, model: null, stopReason: null, lastTurnId: null, tasksCompleted: 1, lastHumanAt: null, mercs: [], contextUsed: null, contextWindow: 0, contextInferred: false, access }
  return p
}

beforeEach(() => resetStartReport())

describe('whose record it is', () => {
  it('Claude is named by harNES, so always certain', () => {
    const a = pane('p1', 'claude')
    expect(certainRecord(a, [a, pane('p2', 'claude')])).toBe(true)
  })
  it('two Codex panes in one folder could be handed the same rollout: not certain', () => {
    const a = pane('p1', 'codex')
    expect(certainRecord(a, [a])).toBe(true)
    expect(certainRecord(a, [a, pane('p2', 'codex')])).toBe(false)
    expect(certainRecord(a, [a, pane('p2', 'codex', { cwd: '/elsewhere' })])).toBe(true)
    // A shell with Codex running in it searches the same way.
    expect(certainRecord(a, [a, pane('p3', 'claude', { kind: 'shell', running: 'codex' })])).toBe(false)
  })
})

describe('the card badge', () => {
  it('only elevated access, only on a certain record', () => {
    const a = withAccess(pane('p1', 'codex'), { approval: 'never', sandbox: 'danger-full-access' })
    expect(accessBadge(a, [a])).toEqual({ word: 'NO PROMPTS', text: 'Observed in its session record: permission prompts off, sandbox off.' })
    expect(accessBadge(a, [a, pane('p2', 'codex')])).toBeNull()
    const b = withAccess(pane('p3', 'claude'), { mode: 'auto' })
    expect(accessBadge(b, [b])).toBeNull()
    expect(accessBadge(pane('p4', 'claude'), [])).toBeNull()
  })
})

describe('launches that reported a mode', () => {
  it('newest first, only those that have reported', () => {
    const old = withAccess(pane('p1', 'claude'), { mode: 'auto' })
    const young = withAccess(pane('p2', 'claude', { launched: { line: 'claude --x', at: T + 5000 } }), { mode: 'bypassPermissions' })
    const waiting = pane('p3', 'claude', { launched: { line: 'claude --x', at: T + 9000 } })
    const obs = startObservations([old, young, waiting])
    expect(obs['claude']!.map((o) => o.slot)).toEqual([2, 1])
    expect(obs['claude']![0]).toMatchObject({ line: 'claude --x', access: { mode: 'bypassPermissions' } })
    expect(obs['codex']).toEqual([])
  })
  it('remembered after its pane is closed', () => {
    startObservations([withAccess(pane('p7', 'codex'), { approval: 'never', sandbox: 'danger-full-access' })])
    expect(startObservations([])['codex']).toMatchObject([{ slot: 7, access: { approval: 'never' } }])
  })
  it('an ambiguous Codex pane is skipped', () => {
    const a = withAccess(pane('p1', 'codex'), { approval: 'never', sandbox: 'danger-full-access' })
    expect(startObservations([a, pane('p2', 'codex')])['codex']).toEqual([])
  })
  it('a parked pane, never launched, does not count', () => {
    expect(startObservations([withAccess(pane('p1', 'claude', { launched: null }), { mode: 'auto' })])['claude']).toEqual([])
  })
})

describe('a launch that quits as it starts', () => {
  it('an error code within the first seconds: kept, with the error line first', () => {
    const p = pane('p3', 'codex', { launched: { line: 'codex -yolo', at: T } })
    noteBoot(p, '\x1b[31mwarming up\x1b[0m\r\nerror: unexpected argument \'-y\' found\r\n\r\n  tip: to pass \'-y\' as a value, use \'-- -y\'\r\n', T + 100)
    const f = noteExit(p, 2, T + 200)
    expect(f).toEqual({ slot: 3, agentLabel: 'CODEX', launchedAt: T, line: 'codex -yolo', code: 2, lines: ["error: unexpected argument '-y' found", "tip: to pass '-y' as a value, use '-- -y'"] })
    expect(startFailures()['codex']).toEqual(f)
  })
  it('a clean exit, a late one, or a shell is not a failed start', () => {
    expect(noteExit(pane('p1', 'codex'), 0, T + 10)).toBeNull()
    expect(noteExit(pane('p1', 'codex'), 1, T + BOOT_MS + 1)).toBeNull()
    expect(noteExit(pane('p1', 'codex', { kind: 'shell' }), 1, T + 10)).toBeNull()
    expect(startFailures()).toEqual({})
  })
  it('cleared once a later pane of that agent gets to its first turn', () => {
    noteExit(pane('p1', 'codex'), 2, T + 10)
    startObservations([withAccess(pane('p2', 'codex', { launched: { line: 'codex --yolo', at: T + 60_000 } }), { approval: 'never', sandbox: 'danger-full-access' })])
    expect(startFailures()).toEqual({})
  })
  it('keeps only the first few thousand bytes, and only while young', () => {
    const p = pane('p1', 'claude')
    noteBoot(p, 'x'.repeat(20_000), T + 1)
    noteBoot(p, 'more', T + 2)
    expect(p.bootText).toHaveLength(8000)
    const q = pane('p2', 'claude')
    noteBoot(q, 'late', T + BOOT_MS + 1)
    expect(q.bootText ?? '').toBe('')
  })
})

describe('across a restart or an update', () => {
  const YOLO = { approval: 'never', sandbox: 'danger-full-access' }
  /** Quit and open again: only what the saved board holds is left. */
  const restart = () => {
    const file = JSON.stringify(serializeLayout({ ...EMPTY_LAYOUT, startSeen: startSeen() }))
    resetStartReport()
    loadStartSeen(parseLayout(file)!.startSeen)
  }
  const says = (id: 'claude' | 'codex', line: string, panes: Pane[] = []) => observedLine(startObservations(panes)[id], line, id === 'claude' ? 'Claude' : 'Codex')
  const AMBER = { text: '\u2713 Worked last time: new Codex panes run with permission prompts and sandbox off.', tone: 'amber' }

  it('what the line was seen to do is still known, restart after restart, with nothing on the board', () => {
    startObservations([withAccess(pane('p1', 'codex'), YOLO)])
    for (let i = 0; i < 3; i++) {
      restart()
      expect(says('codex', 'codex --yolo')).toEqual(AMBER)
    }
  })
  it('a pane of this run confirms it: Working, and last time again after the next restart', () => {
    const p = () => withAccess(pane('p1', 'codex'), YOLO)
    startObservations([p()])
    restart()
    expect(says('codex', 'codex --yolo', [p()])).toEqual({ ...AMBER, text: AMBER.text.replace('Worked last time', 'Working') })
    restart()
    expect(says('codex', 'codex --yolo')).toEqual(AMBER)
  })
  it('a changed line starts anew, and what it shows then takes the old one\'s place', () => {
    startObservations([withAccess(pane('p1', 'codex'), YOLO)])
    restart()
    expect(says('codex', 'codex')).toBeNull()
    const p = withAccess(pane('p2', 'codex', { launched: { line: 'codex', at: T } }), { approval: 'on-request', sandbox: 'workspace-write' })
    expect(says('codex', 'codex', [p])).toMatchObject({ tone: 'neutral' })
    restart()
    expect(says('codex', 'codex')).toMatchObject({ tone: 'neutral' })
    expect(says('codex', 'codex --yolo')).toBeNull()
  })
  it('a pane of this run speaks before the memory, and is not called odd against it', () => {
    startObservations([withAccess(pane('p1', 'claude'), { mode: 'bypassPermissions' })])
    restart()
    expect(says('claude', 'claude', [withAccess(pane('p2', 'claude'), { mode: 'default' })])!.text).toBe('\u2713 Working: new Claude panes ask before acting.')
  })
  it('a new board, and an agent never started, say nothing', () => {
    restart()
    expect([says('claude', 'claude'), says('codex', 'codex')]).toEqual([null, null])
    startObservations([withAccess(pane('p1', 'claude'), { mode: 'default' })])
    restart()
    expect(startObservations([])['codex']).toEqual([])
    expect(parseLayout(JSON.stringify({ ...EMPTY_LAYOUT, startSeen: undefined }))!.startSeen).toEqual({})
  })
  it('a chat opened again on a changed line: its old record says nothing of this start until it has a turn', () => {
    const p = withAccess(pane('p1', 'codex', { launched: { line: 'codex', at: T, resumed: true } }), YOLO)
    p.lastReading!.accessAt = T - 5000
    expect(says('codex', 'codex', [p])).toBeNull()
    p.lastReading = { ...p.lastReading!, accessAt: T + 10, access: { approval: 'on-request', sandbox: 'workspace-write' } }
    expect(says('codex', 'codex', [p])).toMatchObject({ tone: 'neutral' })
    // Claude's mode has no time of its own: its newest turn has.
    const c = withAccess(pane('p2', 'claude', { launched: { line: 'claude', at: T, resumed: true } }), { mode: 'bypassPermissions' })
    expect(says('claude', 'claude', [c])).toBeNull()
    c.lastReading!.turn = { at: T + 10, failed: null }
    expect(says('claude', 'claude', [c])).toMatchObject({ tone: 'amber' })
  })
  it('a read-only partner says nothing of the line', () => {
    expect(says('codex', 'codex --yolo', [withAccess(pane('p1', 'codex', { caps: { readOnly: true } }), { approval: 'never', sandbox: 'read-only' })])).toBeNull()
  })
})

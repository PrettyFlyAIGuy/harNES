/**
 * WHAT THE START LINES DID (main/startReport): the newest pane per agent and
 * the mode its own record shows, only where that record is certainly its own,
 * and a launch that quit as it started.
 */
import { newPane, type Pane } from '../src/main/panes'
import { accessBadge, BOOT_MS, certainRecord, noteBoot, noteExit, resetStartReport, startFailures, startObservations } from '../src/main/startReport'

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
    expect(accessBadge(a, [a])).toEqual({ word: 'NO PROMPTS', text: 'Observed in its session record: no approval prompts, no sandbox.' })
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

import { newPane, type PaneBirth } from '../src/main/panes'
import type { DemoPane } from '../src/main/demo'

const birth = (over: Partial<PaneBirth> = {}): PaneBirth => ({
  id: 'a', cwd: '/w', slot: 3, account: null, configDir: null, kind: 'agent', agentId: 'claude', model: null, ...over,
})

describe('a new pane', () => {
  it('starts idle, unseen by nothing, with nothing read', () => {
    const p = newPane(birth(), 1000)
    expect(p.triaged).toEqual({ status: 'idle', needsReason: null })
    expect(p.startedAt).toBe(1000)
    expect(p.seenAt).toBe(1000) // A brand-new pane must not greet you with DONE.
    expect(p).toMatchObject({
      running: null, adoptedId: null, ports: [], watcher: null, buffer: '', ctxMissBuffer: null,
      stateSince: null, lastReading: null, wasWorking: false, wasBlocked: false,
    })
  })

  it('has no user decisions yet unless it brought them', () => {
    expect(newPane(birth())).toMatchObject({ railPinned: false, label: null, lastPromptAt: null, archetype: null })
    expect(newPane(birth({ railPinned: true, label: 'x', lastPromptAt: 5, archetype: 'warrior' as never })))
      .toMatchObject({ railPinned: true, label: 'x', lastPromptAt: 5, archetype: 'warrior' })
  })

  it('keeps what the caller said', () => {
    const p = newPane(birth({ id: 'z', cwd: '/q', slot: 9, account: 'work', configDir: '/c', kind: 'shell', agentId: 'codex', model: 'm', effort: 'high', caps: { readOnly: true } }))
    expect(p).toMatchObject({ id: 'z', cwd: '/q', slot: 9, account: 'work', configDir: '/c', kind: 'shell', agentId: 'codex', model: 'm', effort: 'high', caps: { readOnly: true } })
  })

  it('an ordinary pane has no capabilities and is not a demo', () => {
    const p = newPane(birth())
    expect(p.caps).toBeUndefined()
    expect(p.demo).toBeUndefined()
  })

  it('a demo pane carries its script', () => {
    const d = { cwd: '/d' } as DemoPane
    expect(newPane(birth({ demo: d })).demo).toBe(d)
  })

  it('no two panes share a tracker', () => {
    const [a, b] = [newPane(birth()), newPane(birth({ id: 'b' }))]
    expect(a.rhythm).not.toBe(b.rhythm)
    expect(a.gate).not.toBe(b.gate)
    expect(a.settle).not.toBe(b.settle)
    expect(a.hold).not.toBe(b.hold)
    expect(a.ports).not.toBe(b.ports)
  })
})

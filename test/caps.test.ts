import { cleanPaneCaps, parseLayout, serializeLayout, loadEffects, EMPTY_LAYOUT, type LayoutInput, type PersistedPane } from '@core/layout'
import { ADAPTERS, getAdapter } from '../src/agents'
import { layoutPanes } from '../src/main/snapshot'
import { makePane } from './helpers/pane'

describe('an ordinary pane launches exactly as it always has', () => {
  for (const a of ADAPTERS) {
    it(`${a.id} adds no flags and runs nothing first`, () => {
      expect(a.capabilityArgs?.({}) ?? []).toEqual([])
      expect(a.capabilityPrelaunch?.({}) ?? null).toBeNull()
    })
  }
})

describe('what each capability means to each agent', () => {
  const claude = getAdapter('claude')
  const codex = getAdapter('codex')

  it('Claude: accepting messages is its settings flag', () => {
    expect(claude.capabilityArgs!({ acceptInbound: true })).toEqual(['--settings', '{"crossSessionInbound":"accept"}'])
  })
  it('Claude: read-only means no editing tools', () => {
    expect(claude.capabilityArgs!({ readOnly: true })).toEqual(['--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit'])
  })
  it('Claude: both together, in the order it has always launched with', () => {
    expect(claude.capabilityArgs!({ acceptInbound: true, readOnly: true })).toEqual([
      '--settings', '{"crossSessionInbound":"accept"}',
      '--disallowedTools', 'Edit,Write,MultiEdit,NotebookEdit',
    ])
  })
  it('Codex: read-only is its sandbox', () => {
    expect(codex.capabilityArgs!({ readOnly: true })).toEqual(['-s', 'read-only'])
  })
  it('Codex: accepting messages needs its daemon up first, and no flag', () => {
    expect(codex.capabilityArgs!({ acceptInbound: true })).toEqual([])
    expect(codex.capabilityPrelaunch!({ acceptInbound: true })).toEqual({ command: 'codex', args: ['app-server', 'daemon', 'start'] })
  })
  it('a guest is a matter for the host, not the agent', () => {
    for (const a of ADAPTERS) expect(a.capabilityArgs?.({ guest: true }) ?? []).toEqual([])
  })
})

describe('a guest is not a load', () => {
  const isolating = { agentId: 'claude', model: 'auto', worktree: true }

  it('gets no worktree and leaves the cartridge alone', () => {
    expect(loadEffects({ caps: { guest: true } }, isolating)).toEqual({ recordShelf: false, worktree: false })
  })
  it('an ordinary load still does both', () => {
    expect(loadEffects({}, isolating)).toEqual({ recordShelf: true, worktree: true })
  })
  it('other capabilities do not make a pane a guest', () => {
    expect(loadEffects({ caps: { readOnly: true } }, isolating).recordShelf).toBe(true)
  })
  it('a guest restored from its saved capabilities stays a guest', () => {
    expect(loadEffects({ resumeId: 'r', caps: { guest: true } }, isolating)).toEqual({ recordShelf: false, worktree: false })
  })
})

describe('cleanPaneCaps', () => {
  it('keeps what is plainly on', () => {
    expect(cleanPaneCaps({ readOnly: true, acceptInbound: true, guest: true })).toEqual({ readOnly: true, acceptInbound: true, guest: true })
  })
  it.each([[undefined], [null], ['x'], [[]], [{}], [{ readOnly: false }], [{ readOnly: 'yes' }]])(
    'reads %j as nothing, which is what an ordinary pane has', (raw) => {
      expect(cleanPaneCaps(raw)).toBeUndefined()
    },
  )
  it('nothing but the known names survives a hand-edited file', () => {
    expect(cleanPaneCaps({ readOnly: true, command: 'rm -rf /', args: ['--evil'] })).toEqual({ readOnly: true })
  })
})

describe('capabilities survive a restart', () => {
  const input = (panes: PersistedPane[]): LayoutInput => ({
    window: null, systemId: 'nes-01', terminalFont: 'mono', panes,
    projects: {}, stage: { active: null, pinned: [] }, settings: EMPTY_LAYOUT.settings, spells: [],
  })

  it('are saved from the pane and read back', () => {
    const saved = layoutPanes([makePane({ id: 'a', caps: { readOnly: true, acceptInbound: true } })])
    expect(saved[0]!.caps).toEqual({ readOnly: true, acceptInbound: true })
    const back = parseLayout(JSON.stringify(serializeLayout(input(saved))))
    expect(back?.panes[0]?.caps).toEqual({ readOnly: true, acceptInbound: true })
  })

  it('an ordinary pane writes nothing for them', () => {
    const [p] = serializeLayout(input(layoutPanes([makePane({ id: 'a' })]))).panes
    expect(JSON.stringify(p)).not.toContain('caps')
  })
})

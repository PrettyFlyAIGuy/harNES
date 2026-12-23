/**
 * THE MODEL CHIP AND THE CHARACTER THAT FOLLOWS THE STARTING MODEL.
 *
 * The tier word under the sprite, filled while the pane is on the model it
 * started on and outlined once switched; the class drawn from the starting
 * model, launch or first reported, kept across restarts.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { modelTier, originalModel, sameModel } from '@core/runsOn'
import { displayArchetype, archetypeFor } from '@core/archetypes'
import { railStatus } from '@core/cardStatus'
import { serializeLayout, parseLayout } from '@core/layout'
import { noteFirstModel } from '../src/main/panes'
import { buildSessions, launchModel, layoutPanes } from '../src/main/snapshot'
import { PartyRail, sectionBlocks } from '../src/renderer/components/PartyRail'
import { bodyOffset } from '../src/renderer/components/Sprites'
import type { Pane } from '../src/main/panes'
import type { Session } from '@shared/types'
import { makePane } from './helpers/pane'

describe('modelTier', () => {
  it.each([
    ['claude-fable-5', 'FABLE'], ['claude-opus-5-5-20260101', 'OPUS'], ['claude-sonnet-5', 'SONNET'], ['claude-haiku-4-5', 'HAIKU'],
    ['opus', 'OPUS'], ['us.anthropic.claude-sonnet-5-v1:0', 'SONNET'],
    ['gpt-6.2-astra', 'ASTRA'], ['gpt-6.2-sol', 'SOL'], ['gpt-6.1-terra', 'TERRA'], ['gpt-6-luna', 'LUNA'],
  ])('%s is %s', (raw, tier) => expect(modelTier(raw)).toBe(tier))
  it.each([[null], [undefined], [''], ['inherit'], ['<synthetic>'], ['qwen3-coder-local'], ['glm-4.6'], ['gpt-console'], ['gpt-6-solar']])(
    '%j has no tier: an unknown model is never guessed at', (raw) => expect(modelTier(raw)).toBeNull(),
  )
})

describe('originalModel', () => {
  it('is the launch model when one was chosen', () => {
    expect(originalModel('claude-opus-5', 'claude-sonnet-5')).toBe('claude-opus-5')
  })
  it.each([[null], ['auto'], ['AUTO'], ['default'], ['']])('launched on %j, it is the first model the session reported', (launch) => {
    expect(originalModel(launch, 'claude-sonnet-5')).toBe('claude-sonnet-5')
  })
  it('a launch alias resolves to the first id the session reports in its tier', () => {
    expect(originalModel('opus', 'claude-opus-5-5')).toBe('claude-opus-5-5')
    expect(originalModel('opus', 'claude-sonnet-5')).toBe('opus')
  })
  it('is null until anything is known', () => {
    expect(originalModel(null, null)).toBeNull()
    expect(originalModel('auto', 'inherit')).toBeNull()
  })
})

describe('sameModel', () => {
  it('any change of model id is a switch, inside one tier too', () => {
    expect(sameModel('claude-fable-5', 'claude-opus-5')).toBe(false)
    expect(sameModel('claude-opus-5-5', 'claude-opus-5')).toBe(false)
    expect(sameModel('gpt-6.2-sol', 'gpt-6.1-sol')).toBe(false)
    expect(sameModel('claude-opus-5-5', 'claude-opus-5-5')).toBe(true)
  })
  it('the same model spelled differently is the same: case, a [1m] tag, a date stamp', () => {
    expect(sameModel('Claude-Opus-5-5', 'claude-opus-5-5')).toBe(true)
    expect(sameModel('claude-opus-5-5', 'claude-opus-5-5[1m]')).toBe(true)
    expect(sameModel('claude-opus-5-5-20260101', 'claude-opus-5-5')).toBe(true)
  })
  it('a bare launch alias names a tier, so it matches any id in that tier and no other', () => {
    expect(sameModel('claude-opus-5-5', 'opus')).toBe(true)
    expect(sameModel('claude-opus-5-5', 'opus[1m]')).toBe(true)
    expect(sameModel('claude-sonnet-5', 'opus')).toBe(false)
  })
  it('compares custom names by name', () => {
    expect(sameModel('qwen3', 'QWEN3')).toBe(true)
    expect(sameModel('qwen3', 'glm-4.6')).toBe(false)
  })
  it('nothing known to have changed is the same', () => {
    expect(sameModel(null, 'claude-opus-5')).toBe(true)
    expect(sameModel('claude-opus-5', null)).toBe(true)
  })
})

describe('the class follows the starting model', () => {
  it('BY MODEL draws from originalModel, so a switch never re-skins the pane', () => {
    const opts = { mode: 'family' as const }
    const before = displayArchetype({ id: 'p1', model: 'claude-haiku-4-5', originalModel: 'claude-haiku-4-5' }, opts)
    const after = displayArchetype({ id: 'p1', model: 'claude-fable-5', originalModel: 'claude-haiku-4-5' }, opts)
    expect(after).toBe(before)
    expect(after).toBe(archetypeFor('claude-haiku-4-5', 'p1'))
  })
  it('falls back to the current model before anything else is known', () => {
    expect(displayArchetype({ id: 'p1', model: 'claude-fable-5', originalModel: null }, { mode: 'family' })).toBe(archetypeFor('claude-fable-5', 'p1'))
  })
})

describe('the first model a pane reports', () => {
  it('is kept once and never replaced', () => {
    const pane = { firstModel: null as string | null }
    expect(noteFirstModel(pane, 'inherit')).toBe(false)
    expect(pane.firstModel).toBeNull()
    expect(noteFirstModel(pane, 'claude-sonnet-5')).toBe(true)
    expect(noteFirstModel(pane, 'claude-fable-5')).toBe(false)
    expect(pane.firstModel).toBe('claude-sonnet-5')
  })
  it('is saved with the pane and read back; an old file has none', () => {
    const p = makePane({ id: 'a', cwd: '/w/a', slot: 1, model: null, firstModel: 'claude-sonnet-5' })
    const [saved] = layoutPanes([p])
    expect(saved!.firstModel).toBe('claude-sonnet-5')
    const layout = serializeLayout({ window: null, systemId: 'nes-01', terminalFont: 'mono', panes: [saved!], projects: {}, stage: { active: null, pinned: [] }, settings: DEFAULT_SETTINGS, spells: [] })
    expect(parseLayout(JSON.stringify(layout))?.panes[0]!.firstModel).toBe('claude-sonnet-5')
    const legacy = { ...layout, panes: [{ id: 'b', cwd: '/w/b', account: null, slot: 1, railPinned: false }] }
    expect(parseLayout(JSON.stringify(legacy))?.panes[0]!.firstModel).toBeNull()
  })
  it("makes the card's originalModel when the pane was launched on AUTO", () => {
    const reading = { title: null, model: 'claude-fable-5', stopReason: null, lastTurnId: null, tasksCompleted: 0, lastHumanAt: null, mercs: [],
      contextUsed: null, contextWindow: null, contextInferred: false } as unknown as Pane['lastReading']
    const auto = makePane({ id: 'a', model: null, firstModel: 'claude-sonnet-5', lastReading: reading })
    const chosen = makePane({ id: 'b', model: 'claude-opus-5', firstModel: 'claude-sonnet-5', lastReading: reading })
    const [a, b] = buildSessions({ panes: [auto, chosen], parked: () => false, contestedExempt: new Set() })
    expect(a).toMatchObject({ model: 'claude-fable-5', originalModel: 'claude-sonnet-5' })
    expect(b).toMatchObject({ model: 'claude-fable-5', originalModel: 'claude-opus-5' })
  })
})

describe('the launch model, for the chip before any turn', () => {
  const autoModel = (agentId: string) => (agentId === 'codex' ? 'gpt-6.2-sol' : null)
  it('is the model it was launched with', () => {
    expect(launchModel('gpt-6.2-astra', 'codex', autoModel)).toBe('gpt-6.2-astra')
  })
  it.each([[null], ['auto']])('launched on %j, it is the agent\'s own default', (m) => {
    expect(launchModel(m, 'codex', autoModel)).toBe('gpt-6.2-sol')
  })
  it('is null when the default is not known, never guessed', () => {
    expect(launchModel(null, 'claude', autoModel)).toBeNull()
    expect(launchModel(null, 'codex')).toBeNull()
  })
  it('is on a new pane\'s card from the start, and the record is not touched', () => {
    const fresh = makePane({ id: 'n', agentId: 'codex', model: null, firstModel: null, lastReading: null })
    const [n] = buildSessions({ panes: [fresh], parked: () => false, contestedExempt: new Set(), autoModel })
    expect(n).toMatchObject({ model: null, launchModel: 'gpt-6.2-sol', originalModel: null })
  })
})

describe('the chip on the card', () => {
  beforeAll(() => vi.stubGlobal('document', { hidden: false }))
  afterAll(() => vi.unstubAllGlobals())
  const session = (over: Partial<Session> = {}): Session => ({
    id: 'p', slot: 3, title: 'harNES', aiTitle: null, cwd: '/p/harNES', projectSlug: '-p-harNES', model: 'claude-fable-5',
    status: 'idle', needsReason: null, context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null,
    lastPromptAt: null, configDir: null, agentId: 'claude', kind: 'agent', ports: [], ...over,
  }) as Session
  const noop = () => {}
  const draw = (s: Session) => renderToStaticMarkup(createElement(PartyRail, {
    sessions: [s], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: DEFAULT_SETTINGS, systemId: 'nes-01',
  } as never))
  it('is filled while the pane is on the model it started on', () => {
    const html = draw(session({ originalModel: 'claude-fable-5' }))
    expect(html).toMatch(/<span class="pcard-mdl"[^>]*title="claude-fable-5"[^>]*><span class="mdl-now">FABLE<\/span><\/span>/)
  })
  it('is outlined once switched, and says what it started on', () => {
    const html = draw(session({ model: 'claude-sonnet-5', originalModel: 'claude-opus-5' }))
    expect(html).toMatch(/<span class="pcard-mdl is-changed"[^>]*title="claude-sonnet-5\nSTARTED ON OPUS"[^>]*><span class="mdl-now">SONNET<\/span>/)
  })
  it('is outlined after a switch inside one tier, and names the id it started on', () => {
    const html = draw(session({ model: 'claude-opus-5-5', originalModel: 'claude-opus-5' }))
    expect(html).toMatch(/<span class="pcard-mdl is-changed"[^>]*title="claude-opus-5-5\nSTARTED ON claude-opus-5"[^>]*><span class="mdl-now">OPUS<\/span>/)
  })
  it('stays filled when a launch alias resolves to an id in its tier', () => {
    const html = draw(session({ model: 'claude-opus-5-5', originalModel: 'opus' }))
    expect(html).toMatch(/<span class="pcard-mdl"[^>]*><span class="mdl-now">OPUS<\/span>/)
  })
  it('before any turn, a new pane shows what it was launched on, filled', () => {
    const html = draw(session({ agentId: 'codex', model: null, launchModel: 'gpt-6.2-astra', originalModel: 'gpt-6.2-astra' }))
    expect(html).toMatch(/<span class="pcard-mdl"[^>]*title="gpt-6.2-astra\nAS LAUNCHED, NOT REPORTED YET"[^>]*><span class="mdl-now">ASTRA<\/span>/)
  })
  it('launched on AUTO, it shows the default until the session says, and is not called switched', () => {
    const html = draw(session({ agentId: 'codex', model: null, launchModel: 'gpt-6.2-sol', originalModel: null }))
    expect(html).toMatch(/<span class="pcard-mdl"[^>]*><span class="mdl-now">SOL<\/span>/)
  })
  it('what the session reports replaces the launch model', () => {
    const html = draw(session({ agentId: 'codex', model: 'gpt-6.2-sol', launchModel: 'gpt-6.2-astra', originalModel: 'gpt-6.2-astra' }))
    expect(html).toMatch(/<span class="pcard-mdl is-changed"[^>]*><span class="mdl-now">SOL<\/span>/)
  })
  it('CTX says NEW before the first turn, and -- once a turn has said nothing', () => {
    expect(draw(session({ model: null, launchModel: 'gpt-6.2-astra' }))).toMatch(/<div class="ctx none fresh">.*>NEW<\/span>/)
    expect(draw(session({ model: 'claude-fable-5' }))).toMatch(/<div class="ctx none">.*>--<\/span>/)
  })
  it('an unknown model keeps the space and prints nothing', () => {
    expect(draw(session({ model: 'qwen3-coder-local' }))).toMatch(/<span class="pcard-mdl"[^>]*><\/span>/)
    expect(draw(session({ model: null }))).toMatch(/<span class="pcard-mdl"[^>]*><\/span>/)
  })
})

describe('the body offset', () => {
  it('centres on the first 36 columns, scaled to the drawn height', () => {
    expect(bodyOffset(48, 52, 48)).toBeCloseTo(-5.54, 2)
    expect(bodyOffset(48, 50, 48)).toBeCloseTo(-5.76, 2)
  })
  it('a cel no wider than the body needs none (Handheld)', () => {
    expect(bodyOffset(36, 52, 48)).toBe(0)
    expect(bodyOffset(0, 0, 48)).toBe(0)
  })
})

describe('what a group header counts', () => {
  it('is what the card shows: main\'s status (helpers already in it), STANDBY is idle', () => {
    expect(railStatus({ status: 'working' })).toBe('working')
    expect(railStatus({ status: 'idle' })).toBe('idle')
    expect(railStatus({ status: 'needs-you' })).toBe('needs-you')
    expect(railStatus({ status: 'working', standby: true })).toBe('idle')
  })
})

describe('the rail cut into blocks', () => {
  type G = { kind: string; id?: string | null; n?: number }
  it("puts each group's cards under its header, and the loose ones under UNGROUPED", () => {
    const drawn: G[] = [{ kind: 'agents', n: 1 }, { kind: 'rule' }, { kind: 'section', id: 'w' }, { kind: 'agents', n: 2 }, { kind: 'shell' },
      { kind: 'section', id: 'p' }, { kind: 'section', id: null }, { kind: 'agents', n: 3 }]
    expect(sectionBlocks(drawn).map((b) => [b.kind, b.head?.id ?? null, b.items.length])).toEqual([
      ['lead', null, 1], ['lead', null, 1], ['section', 'w', 2], ['section', 'p', 0], ['rest', null, 1],
    ])
  })
  it('says UNGROUPED only when there are loose cards to say it over', () => {
    expect(sectionBlocks<G>([{ kind: 'section', id: 'w' }, { kind: 'agents' }, { kind: 'section', id: null }]).map((b) => b.kind)).toEqual(['section'])
  })
})

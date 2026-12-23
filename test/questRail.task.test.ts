/**
 * AN ARROW MEANS YOU CAN CLICK IT. A running merc is marked with
 * the party card's status square, never ▶, in the quest log and in the band;
 * its tool line is bare; and it has a TASK ▾ control where a finished row has
 * RESULT ▾. Every arrow left on screen is on a control. Rendered to markup.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { QuestRail } from '../src/renderer/components/QuestRail'
import { PartyRail } from '../src/renderer/components/PartyRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: 'claude-sonnet-5', state, currentTool: null, tokens: 0,
  hasReport: state === 'paid', finishedAt: state === 'working' ? null : Date.now() - 60 * 60_000, startedAt: Date.now() - 5 * 60_000, parentKey: null,
  // The attempt drawn: a helper row with none is offered no RESULT or CLEAR.
  attempt: `tool:${id}`, ...over,
})
const MERCS = [merc('00000000000000a1', 'working', { currentTool: 'Read(src/x.ts)', tokens: 15_000 }), merc('00000000000000a2', 'paid')]
const session = { id: 'p', slot: 9, title: 'moonstone', agentId: 'claude', mercs: MERCS } as unknown as Session
const codex: QuestCamp = {
  key: 'hired', title: 'CODEX MERCS', agentId: 'codex',
  mercs: [merc('job-1', 'working', { hasReport: false })],
  peek: () => '$ rg -n beatAt src',
  report: async () => null,
}

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

const log = () => renderToStaticMarkup(createElement(QuestRail, {
  sessions: [session], activeId: 'p', mode: 'all', onSetting: () => {}, onOpenReport: async () => null,
  onRevealReport: () => {}, onClear: () => {}, camps: () => [codex],
}))
/** Every arrow in the markup, and whether it sits inside a <button>. */
function arrows(html: string): Array<{ arrow: string; inButton: boolean }> {
  const out: Array<{ arrow: string; inButton: boolean }> = []
  const re = /<button\b|<\/button>|[▶▸▷▾▴]/g
  let depth = 0
  for (const m of html.matchAll(re)) {
    if (m[0] === '<button') depth++
    else if (m[0] === '</button>') depth--
    else out.push({ arrow: m[0], inButton: depth > 0 })
  }
  return out
}

describe('running rows in the quest log', () => {
  it('lead with the card status square and the word, never ▶', () => {
    const html = log()
    expect(html).toMatch(/<span class="qword"[^>]*><span class="run-sq" aria-hidden="true"><\/span>WORKING<\/span>/)
    expect(html).not.toContain('▶')
  })
  it('say the tool in use as one', () => {
    expect(log()).toContain('<div class="qcard-peek qhow">using Read(src/x.ts)</div>')
  })
  it('have TASK ▾ where a finished row has RESULT ▾, Codex jobs too', () => {
    const html = log()
    expect(html.match(/>TASK <!-- -->▾<\/button>|>TASK ▾<\/button>/g)).toHaveLength(2)
    expect(html).toMatch(/>RESULT (<!-- -->)?▾<\/button>/)
  })
  it('every arrow left is on a control', () => {
    const all = arrows(log())
    expect(all.length).toBeGreaterThan(0)
    expect(all.filter((a) => !a.inButton)).toEqual([])
  })
})

describe('running rows in the band', () => {
  it('carry the status square, not ▶, and no arrow outside a control', () => {
    const noop = () => {}
    const html = renderToStaticMarkup(createElement(PartyRail, {
      sessions: [{ ...session, aiTitle: null, cwd: '/p', projectSlug: '-p', model: null, status: 'working', needsReason: null, context: null,
        peek: null, contested: false, railPinned: false, label: null, lastPromptAt: null, configDir: null, kind: 'agent', ports: [] }],
      activeId: 'p', onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop, onConfig: noop, onSpells: noop,
      onShowQuest: noop, onReorder: noop, onSetting: noop, settings: { ...DEFAULT_SETTINGS, bandMode: 'active' }, systemId: 'nes-01',
    } as never))
    expect(html).toMatch(/<span class="sub"><span class="run-sq" aria-hidden="true"><\/span>using Read\(src\/x\.ts\)/)
    expect(arrows(html).filter((a) => !a.inButton)).toEqual([])
  })
})

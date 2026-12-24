/**
 * The quest log draws the states it cannot prove:
 * LOST CONTACT and OUTCOME UNKNOWN under NEEDS YOU (since 2026-12-21; until
 * then NEEDS ATTENTION and HISTORY), never as DONE; and work no pane owns in
 * the board's own DETACHED window.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'
import { ORPHAN_DETACHED } from '@core/quests'

const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: false, finishedAt: null, startedAt: Date.now() - 4 * 60_000, parentKey: null, ...over,
})
const session = (mercs: Mercenary[]) => ({ id: 'p', slot: 3, title: 'harnes', agentId: 'claude', mercs }) as unknown as Session

function draw(mercs: Mercenary[], extra: Record<string, unknown> = {}) {
  return renderToStaticMarkup(
    createElement(QuestRail, {
      sessions: [session(mercs)],
      activeId: 'p', mode: 'all', onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
      ...extra,
    } as never),
  )
}

describe('what cannot be proved is said, not guessed', () => {
  it('LOST CONTACT and OUTCOME UNKNOWN need you; neither is DONE; one with no time to go by is asked about, not dropped', () => {
    const html = draw([
      merc('0000000000000001', 'left', { label: 'Lost one', uncertain: { state: 'lost-contact', since: Date.now() - 600_000 } }),
      merc('0000000000000002', 'left', { label: 'Unknown one', finishedAt: Date.now() - 120_000, uncertain: { state: 'outcome-unknown', since: null } as never }),
      merc('0000000000000003', 'paid', { label: 'Done one', finishedAt: Date.now() - 60_000 }),
      merc('0000000000000004', 'left', { label: 'Timeless one', uncertain: { state: 'outcome-unknown', since: null } as never }),
    ])
    const at = (s: string) => html.indexOf(s)
    expect(html).toContain('WENT QUIET')
    expect(html).toContain('OUTCOME UNKNOWN')
    expect(at('! NEEDS YOU')).toBeGreaterThan(-1)
    expect(html).not.toContain('HISTORY')
    expect(html).not.toContain('>DONE<')
    for (const l of ['Lost one', 'Unknown one', 'Done one']) expect(at(l)).toBeGreaterThan(at('! NEEDS YOU'))
    // The lost one says when it was last heard from.
    expect(html).toMatch(/no word from it since (?:yesterday at )?\d\d:\d\d/)
    expect(at('Timeless one')).toBeGreaterThan(at('! NEEDS YOU'))
    expect(html).not.toContain('·')
  })

  it('work no pane owns has a box of its own, by the name of the pane it was in', () => {
    const orphan = merc('0000000000000009', 'working', { label: 'Orphaned build', owner: { state: 'detached', label: 'P2 SITE' } })
    const html = draw([], { orphans: [{ id: ORPHAN_DETACHED, title: 'DETACHED', mercs: [orphan] }] })
    expect(html).toContain('Orphaned build')
    expect(html).toContain('<span class="qsec-word">SITE</span>')
    // Below the two sections, in its own window: the row is at work there.
    expect(html.indexOf('Orphaned build')).toBeGreaterThan(html.indexOf('class="qgroup qorphan"'))
  })

  it('a feature asked for its orphan rows is asked by orphan id, and pane camps are not', () => {
    const asked: string[] = []
    const camp = (key: string, label: string): QuestCamp => ({
      key, title: key.toUpperCase(), mercs: [merc('00000000000000c1', 'left', { label, finishedAt: Date.now() - 60_000 })], word: () => 'DETACHED', stalled: () => true, report: async () => null,
    })
    const html = draw([], {
      orphans: [{ id: ORPHAN_DETACHED, title: 'DETACHED', mercs: [] }],
      camps: () => [camp('pane', 'Pane camp row')],
      orphanCamps: (id: string) => { asked.push(id); return [camp('hired', 'Orphan camp row')] },
    })
    const alone = draw([], { camps: () => [camp('pane', 'Pane camp row')] })
    expect(asked).toContain(ORPHAN_DETACHED)
    expect(html.split('Pane camp row').length).toBe(alone.split('Pane camp row').length)
    expect(html).toContain('Orphan camp row')
  })
})

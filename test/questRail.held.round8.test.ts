/**
 * A HELD ROW IS NOT DRAWN LIVE. A helper, Codex job or shell row
 * shown from its saved record ("last checked 21:53, not read yet") was drawn
 * with the lit green square and green WORKING, exactly like a row confirmed at
 * work now. It keeps its last word and its checked line, dim (`q-unconfirmed`),
 * with no working colour on the word.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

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

/** The markup of the row whose title is `label`. */
function rowOf(html: string, label: string): string {
  const at = html.indexOf(label)
  const start = html.lastIndexOf('<div data-quest=', at)
  return html.slice(start, html.indexOf('data-quest=', at) > 0 ? html.indexOf('data-quest=', at) : undefined)
}

describe('a held row is drawn dim, never like a live one', () => {
  it('a held helper keeps WORKING and its checked line, with the dim class and no working colour', () => {
    const checked = Date.parse('2026-12-11T21:53:00')
    const html = draw([
      merc('0000000000000001', 'working', { label: 'Held one', checkedAt: checked }),
      merc('0000000000000002', 'working', { label: 'Live one' }),
    ])
    const held = rowOf(html, 'Held one')
    const live = rowOf(html, 'Live one')
    expect(held).toContain('q-unconfirmed')
    expect(held).toContain('WORKING')
    expect(held).toContain('at work when last seen, ')
    expect(held).toContain('var(--hn-ink-faint)')
    expect(held).not.toContain('var(--hn-working-text)')
    expect(live).not.toContain('q-unconfirmed')
    expect(live).not.toContain('var(--hn-ink-faint)')
    expect(html).not.toContain('·')
  })

  it('a held camp row (a Codex job) is dim too; one never checked ("saved, not read yet") as well', () => {
    const camp: QuestCamp = {
      key: 'hired', title: 'CODEX', agentId: 'codex',
      mercs: [merc('00000000000000c1', 'working', { label: 'Held job', checkedAt: null }), merc('00000000000000c2', 'working', { label: 'Live job' })],
      report: async () => null,
    }
    const html = draw([], { camps: () => [camp] })
    expect(rowOf(html, 'Held job')).toContain('q-unconfirmed')
    expect(rowOf(html, 'Live job')).not.toContain('q-unconfirmed')
  })
})

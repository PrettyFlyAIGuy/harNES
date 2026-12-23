/**
 * AN OPEN ROW IS THERE TO BE READ: it shows
 * the quest as it is, in the log it was opened in, until its panel is shut;
 * and what no pane owns is said wherever "needs you" is.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NOBODYS, yourTurn } from '@core/questView'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN } from '@core/quests'
import { nextNeedsYou } from '@core/partyList'
import type { Mercenary } from '@shared/types'
import { QuestRail, openRowNow, type OpenPlace } from '../src/renderer/components/QuestRail'

const NOW = Date.UTC(2026, 11, 21, 15)
const merc = (o: Partial<Mercenary> = {}): Mercenary => ({ agentId: 'f000000000000001', label: 'Count the ferns', agentType: null, model: null, state: 'working', currentTool: 'Edit', tokens: 0, hasReport: true, startedAt: NOW - 60_000, finishedAt: null, parentKey: null, attempt: 'uuid:1', session: 's1', profile: null, ...o })
type Row = { merc: Mercenary; standing: 'at-work' | 'needs-you' | 'filed'; kept?: boolean }
const place = (row: Row, scope: string | null = 'p1'): OpenPlace<Row> => ({ id: 'x', scope, section: 'work', index: 0, row })
const running: Row = { merc: merc(), standing: 'at-work' }
const ask = (was: OpenPlace<Row>, o: Partial<Parameters<typeof openRowNow<Row>>[1]> = {}) => openRowNow(was, { scope: 'p1', now: null, dismissed: false, command: false, paneHere: true, ...o })

describe('openRowNow', () => {
  it('its quest as it is now, never the copy it was opened from; counted nowhere', () => {
    const now: Row = { merc: merc({ state: 'left', outcome: { state: 'failed', at: NOW }, read: true }), standing: 'filed' }
    expect(ask(place(running), { now })).toEqual({ ...now, kept: true })
  })
  it('shut only by the owner: another scope, a dismissal, its pane closed', () => {
    expect(ask(place(running), { scope: 'p2', now: running })).toBeNull()
    expect(ask(place(running), { scope: null, now: running })).toBeNull()
    expect(ask(place(running), { dismissed: true, now: running })).toBeNull()
    expect(ask(place(running), { paneHere: false })).toBeNull()
  })
  it('never by itself: a row no list holds any more stays while it is read, and one at work is not said to be', () => {
    const ended: Row = { merc: merc({ state: 'left' }), standing: 'needs-you' }
    expect(ask(place(ended))).toEqual({ ...ended, standing: 'filed', kept: true })
    expect(ask(place(running))).toMatchObject({ kept: true, standing: 'filed', merc: { state: 'left', uncertain: { state: 'outcome-unknown' } } })
  })
  it('a command read while it finished cleanly (its list forgets those): DONE, no clock, still open; not once its pane is gone', () => {
    const done = ask(place(running), { command: true })!
    expect(done).toMatchObject({ kept: true, standing: 'filed', merc: { state: 'paid', currentTool: null } })
    expect(ask(place(done), { command: true })).toEqual(done)
    expect(ask(place(running), { command: true, paneHere: false })).toBeNull()
  })
})

describe('PANE CLOSED and UNKNOWN PANE', () => {
  const draw = (m: Mercenary) => renderToStaticMarkup(createElement(QuestRail, { sessions: [], activeId: null, now: NOW, orphans: [{ id: 'orphan:detached', title: 'DETACHED', mercs: [m] }], onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
  const word = (html: string) => /<span class="qword"[^>]*>(?:<span[^>]*><\/span>)?([^<]*)</.exec(html)?.[1]
  const owner = { state: 'detached' as const, label: 'P4 FERN' }
  it('the row says how it ended; the window and its tag say where it is', () => {
    const html = draw(merc({ state: 'left', finishedAt: NOW - 60_000, outcome: { state: 'failed', at: NOW - 60_000 }, owner }))
    expect(word(html)).toMatch(/FAILED/)
    expect(html).toContain('>PANE CLOSED<')
    expect(html).not.toMatch(/DETACHED/)
    expect(html).toContain('P4 FERN')
    expect(word(draw(merc({ state: 'left', finishedAt: NOW - 60_000, uncertain: { state: 'lost-contact', since: NOW - 60_000 }, owner })))).toMatch(/WENT QUIET/)
  })
  it('its own box carries its numbers; the head counts only the pane it names', () => {
    const html = draw(merc({ state: 'left', finishedAt: NOW, outcome: { state: 'failed', at: NOW }, owner }))
    expect(html).toContain('title="0 need you">')
    expect(html).toMatch(/class="qorphan-n" data-rows="1">.*title="1 needs you">!/)
  })
  it('a pane nobody can name is said to be one, and the guess as a guess', () => {
    const html = renderToStaticMarkup(createElement(QuestRail, { sessions: [], activeId: null, now: NOW, orphans: [{ id: ORPHAN_UNKNOWN, title: 'x', mercs: [merc({ owner: { state: 'unknown', label: 'P4 FERN' } })] }], onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
    expect(html).toContain('>UNKNOWN PANE<')
    expect(html.replace(/&#x27;/g, "'")).toContain("harNES can't tell which pane started this.")
    expect(html).toContain('MAYBE P4 FERN')
  })
  it('what a closed pane left running is one thing in that box, with its number', () => {
    const html = renderToStaticMarkup(createElement(QuestRail, { sessions: [], activeId: null, now: NOW, orphans: [], attention: (id: string) => (id === ORPHAN_DETACHED ? 'THREE PROCESSES' : null), attentionCount: (id: string) => (id === ORPHAN_DETACHED ? 1 : 0), onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
    expect(html).toMatch(/>PANE CLOSED<.*title="1 needs you">!.*THREE PROCESSES/)
    expect(html).not.toContain('NO ACTIVE QUESTS')
  })
  it('the log never says there are no quests over one', () => {
    expect(draw(merc({ state: 'left', finishedAt: NOW, outcome: { state: 'failed', at: NOW }, owner }))).not.toContain('NO ACTIVE QUESTS')
  })
})

describe('YOUR TURN', () => {
  const pane = (id: string, since: number) => ({ pane: { id, slot: 1, title: id }, why: 'helpers' as const, helpers: 1, since })
  it('has one entry for the quests no pane owns, by how long they have waited, and none without them', () => {
    expect(yourTurn([], { count: 0, since: null })).toEqual([])
    expect(yourTurn([], { count: 2, since: 5 })).toEqual([{ pane: { id: NOBODYS, slot: null, title: 'CLOSED PANES' }, why: 'helpers', helpers: 2, since: 5 }])
    const list = yourTurn([pane('a', 1), pane('b', 9)], { count: 1, since: 5 })
    expect(list.map((e) => e.pane.id)).toEqual(['a', NOBODYS, 'b'])
    expect(nextNeedsYou(list.map((e) => e.pane.id), 'a')).toBe(NOBODYS)
    expect(nextNeedsYou(list.map((e) => e.pane.id), NOBODYS)).toBe('b')
  })
})

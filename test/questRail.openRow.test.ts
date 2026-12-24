/**
 * AN OPEN ROW IS THERE TO BE READ: it shows
 * the quest as it is, in the log it was opened in, until its panel is shut;
 * and what no pane owns is said wherever "needs you" is.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { NOBODYS, askKey, yourTurn } from '@core/questView'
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

const AT = NOW - 3 * 3_600_000
const CLOSED = { panes: [{ label: 'P4 FERN', at: AT, about: 'Sort the seeds', reopen: true, list: [], look: null }], since: null, run: 0 }
const owner = { state: 'detached' as const, label: 'P4 FERN', at: AT, aliveAt: NOW - 60_000 }
/** A command of a closed pane's: a process of its own, so it can go on. */
const camp = (mercs: Mercenary[]) => (id: string) => (id === ORPHAN_DETACHED ? [{ key: 'shells', title: 'SHELLS', mercs, word: () => '✗ FAILED', stalled: () => true, report: async () => null }] : [])
const failed = merc({ agentId: 'gone1', label: 'Count the ferns', state: 'left', finishedAt: NOW - 60_000, outcome: { state: 'failed', at: NOW - 60_000 }, owner })
const fern = { id: 'p1', slot: 1, kind: 'agent', agentId: 'claude', title: 'pond', cwd: '/w/pond', model: null, status: 'idle', needsReason: null, mercs: [merc({ agentId: 'own1', label: 'Water the moss' })] }
const log = (over: object = {}) => renderToStaticMarkup(createElement(QuestRail, { sessions: [fern], activeId: 'p1', now: NOW, orphans: [], closes: CLOSED, orphanCamps: camp([failed]), onReopen: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, ...over } as never))
const head = (html: string) => /<span class="rail-scope silk"[^>]*>([^<]*)</.exec(html)?.[1]
const word = (html: string) => /<span class="qword"[^>]*>(?:<span[^>]*><\/span>)?([^<]*)</.exec(html)?.[1]
const BOX = `closed:P4 FERN|${AT}`

describe('what is left of a pane that is gone', () => {
  it('has a box with that pane’s name, when it was closed, what it was about, and REOPEN', () => {
    const html = log({ sessions: [], activeId: null })
    expect(word(html)).toMatch(/FAILED/)
    expect(html).toContain('<span class="qsec-word">FERN</span>')
    expect(html).toMatch(/CLOSED (?:\d+ [A-Z]{3} )?\d+:\d\d (AM|PM)/)
    expect(html).toContain('Sort the seeds')
    expect(html).toContain('>REOPEN<')
    expect(html).not.toMatch(/DETACHED|CLOSED PANES/)
    expect(html).not.toContain('NO ACTIVE QUESTS')
  })
  it('one nobody closed is never said to be closed, and cannot be reopened', () => {
    const html = log({ closes: undefined })
    expect(html).toContain('<span class="qsec-word">FERN</span>')
    expect(html).toContain('GONE FROM THE BOARD')
    expect(html).not.toMatch(/CLOSED \d|REOPEN/)
  })
  it('its own box carries its numbers; the head counts only what it names', () => {
    const html = log({ sessions: [], activeId: null })
    expect(html).toContain('title="0 need you">')
    expect(html).toMatch(/class="qorphan-n" data-rows="1">.*title="1 needs you">!/)
  })
  it('REOPEN that could not says why, and the button stays', () => {
    const html = log({ reopenSaid: { label: 'P4 FERN', at: AT, text: 'Still closing. Try again in a moment.' } })
    expect(html).toMatch(/>REOPEN<.*Still closing\. Try again in a moment\./)
    expect(log({ reopenSaid: { label: 'P4 FERN', at: AT + 1, text: 'Still closing.' } })).not.toContain('Still closing')
  })
  it('a quest whose chat is still being read keeps its box, and is counted in READING YOUR CHATS', () => {
    const asks = { [askKey('shells', failed)]: 'reading' }
    const html = log({ asks })
    expect(html).toContain('READING YOUR CHATS 1 TO GO')
    expect(html).toMatch(/>FERN<[\s\S]*Still reading this chat\./)
    expect(html).not.toContain('Count the ferns')
    expect(head(log({ asks, closedOpen: BOX }))).toBe('FERN')
  })
  it('two panes gone: a box each', () => {
    const html = log({ orphanCamps: camp([failed, merc({ ...failed, agentId: 'gone2', label: 'Rake', owner: { ...owner, label: 'P7 POND' } })]) })
    expect(html.match(/data-box="closed"/g)).toHaveLength(2)
  })
  it('its processes still running are one thing in the same box', () => {
    const html = log({ gone: [{ label: 'P4 FERN', node: 'THREE PROCESSES' }] })
    expect(html.match(/data-box="closed"/g)).toHaveLength(1)
    expect(html).toMatch(/title="2 need you">!.*THREE PROCESSES/)
    expect(log({ orphanCamps: () => [], gone: [{ label: 'P9 REED', node: 'ONE PROCESS' }] })).toMatch(/>REED<.*ONE PROCESS/)
  })
  it('what had ended by the close, or was stopped by it, is in no box', () => {
    const over = merc({ ...failed, finishedAt: AT - 60_000, outcome: { state: 'failed', at: AT - 60_000 }, owner: { ...owner, aliveAt: AT - 60_000 } })
    expect(log({ orphanCamps: camp([over]) })).not.toContain('Count the ferns')
    // The same row of a pane nobody closed still asks.
    expect(log({ orphanCamps: camp([over]), closes: undefined })).toContain('Count the ferns')
  })
  it('a pane nobody can name is said to be one, and the guess as a guess', () => {
    const html = log({ sessions: [], activeId: null, orphanCamps: () => [], orphans: [{ id: ORPHAN_UNKNOWN, title: 'x', mercs: [merc({ owner: { state: 'unknown', label: 'P4 FERN' } })] }] })
    expect(html).toContain('>UNKNOWN PANE<')
    expect(html.replace(/&#x27;/g, "'")).toContain("harNES can't tell which pane started this.")
    expect(html).toContain('MAYBE P4 FERN')
  })
})

describe('YOUR TURN', () => {
  const pane = (id: string, since: number) => ({ pane: { id, slot: 1, title: id }, why: 'helpers' as const, helpers: 1, since })
  it('has one entry for the quests no pane owns, by how long they have waited, and none without them', () => {
    expect(yourTurn([], { count: 0, since: null })).toEqual([])
    expect(yourTurn([], { count: 2, since: 5 })).toEqual([{ pane: { id: NOBODYS, slot: null, title: 'UNKNOWN PANE' }, why: 'helpers', helpers: 2, since: 5 }])
    const list = yourTurn([pane('a', 1), pane('b', 9)], { count: 1, since: 5 })
    expect(list.map((e) => e.pane.id)).toEqual(['a', NOBODYS, 'b'])
    expect(nextNeedsYou(list.map((e) => e.pane.id), 'a')).toBe(NOBODYS)
    expect(nextNeedsYou(list.map((e) => e.pane.id), NOBODYS)).toBe('b')
  })
})

describe('YOUR TURN and closed panes', () => {
  it('each closed pane that needs you is an entry of its own, in its place by how long it has waited', () => {
    const c = (id: string, count: number, since: number) => ({ pane: { id, slot: null, title: id }, count, since })
    expect(yourTurn([], { count: 1, since: 9 }, [c('closed:a', 1, 5), c('closed:b', 0, 1), c('closed:c', 2, 12)]).map((e) => e.pane.id)).toEqual(['closed:a', NOBODYS, 'closed:c'])
  })
})

describe('its card in the party is selected', () => {
  it('its box stands first, framed as the card is, and the head names and counts it', () => {
    const html = log({ closedOpen: BOX })
    expect(head(html)).toBe('FERN')
    expect(html.indexOf('Count the ferns')).toBeLessThan(html.indexOf('Water the moss'))
    expect(html.match(/class="qgroup qorphan on"/g)).toHaveLength(1)
    expect(html).toMatch(/class="qhead-n "[^>]*title="1 needs you"/)
    expect(html).toMatch(/class="rail-scope qrest silk">P1 POND</)
    expect(html).toMatch(/Count the ferns[\s\S]*DISMISS[\s\S]*Water the moss/)
  })
  it('a pane selected: the usual order, the pane named, nothing framed', () => {
    const html = log()
    expect(head(html)).toBe('P1 POND')
    expect(html.indexOf('Count the ferns')).toBeGreaterThan(html.indexOf('Water the moss'))
    expect(html).not.toMatch(/qorphan on|qrest/)
  })
  it('nothing left in it: the log is the pane’s again', () => {
    expect(head(log({ closedOpen: BOX, orphanCamps: () => [] }))).toBe('P1 POND')
  })
  it('UNKNOWN PANE’s card brings its own box first', () => {
    const html = log({ closedOpen: NOBODYS, orphans: [{ id: ORPHAN_UNKNOWN, title: '', mercs: [merc({ agentId: 'u1', label: 'Whose is this', owner: { state: 'unknown', label: null } })] }] })
    expect(head(html)).toBe('UNKNOWN PANE')
    expect(html.indexOf('Whose is this')).toBeLessThan(html.indexOf('Water the moss'))
    expect(html.indexOf('Count the ferns')).toBeGreaterThan(html.indexOf('Water the moss'))
  })
})

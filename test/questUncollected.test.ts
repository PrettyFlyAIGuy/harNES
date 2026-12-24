/**
 * THE OWNER'S RULE OF 2026-12-21: a pane whose card says WORKING is not in
 * NEEDS YOU because of a quest. Its agent may still pick the result up. When
 * the pane stops and it has not, the quest needs the owner, for a day from then.
 */
import { ORPHAN_DETACHED } from '@core/quests'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { askKey, questView } from '@core/questView'
import { needsYouList } from '@core/partyList'
import { attentionSince, mercTally } from '@core/subagents'
import type { Mercenary, Session, SessionStatus, Terminal } from '@shared/types'
import { AskBook, NO_PLACE, askPlace, cleanAsks, sawAsking } from '../src/main/askBook'
import { QuestRail, paneMercLists, questSessions } from '../src/renderer/components/QuestRail'

const NOW = Date.UTC(2026, 11, 21, 15)
const HOUR = 3_600_000
const merc = (o: Partial<Mercenary> = {}): Mercenary => ({
  agentId: 'f000000000000001', label: 'Count the ferns', agentType: null, model: null, state: 'left', currentTool: null, tokens: 0, hasReport: true, startedAt: NOW - 2 * HOUR, finishedAt: NOW - HOUR,
  parentKey: null, attempt: 'uuid:1', session: 's1', profile: null, outcome: { state: 'failed', at: NOW - HOUR }, receipt: { state: 'unconfirmed', at: null }, ...o,
})
const running = merc({ state: 'working', finishedAt: null, outcome: undefined, receipt: undefined } as Partial<Mercenary>)
const session = (status: SessionStatus, mercs: Mercenary[], o: Partial<Session> = {}) => ({ id: 'p1', slot: 3, title: 'fern', agentId: 'claude', kind: 'agent', status, needsReason: null, statusSince: NOW - HOUR, model: null, mercs, ...o }) as unknown as Session

/** What the window shows for a board, through the same calls App makes. */
function board(sessions: Session[], asks: Record<string, number | null>, now = NOW, orphans: Mercenary[] = []) {
  const html = renderToStaticMarkup(createElement(QuestRail, { sessions, activeId: null, asks, now, orphans: orphans.length ? [{ id: ORPHAN_DETACHED, title: 'DETACHED', mercs: orphans }] : [], onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
  const lists = (id: string) => paneMercLists(sessions.find((s) => s.id === id)!, [], asks)
  const needs = needsYouList(sessions as never, (id) => ({ count: mercTally(lists(id), now).attention, since: attentionSince(lists(id), now) }))
  const section = (cls: string) => { const at = html.indexOf(`class="qgroup ${cls}"`); return at < 0 ? '' : html.slice(at, html.indexOf('class="qgroup ', at + 10) < 0 ? undefined : html.indexOf('class="qgroup ', at + 10)) }
  return { html, needs: needs.map((e) => e.why), head: Number(/title="(\d+) needs? you">/.exec(html)?.[1]), work: section('qwork'), asked: section('qneeds') }
}

describe('a failure nobody collected', () => {
  it('its pane WORKING: under AT WORK, saying so, in no count; stopped: NEEDS YOU, everywhere at once', () => {
    const at = board([session('working', [merc()])], { [askKey('own', merc())]: null })
    expect(at).toMatchObject({ needs: [], head: 0, asked: '' })
    expect(at.work).toContain('Count the ferns')
    expect(at.work).toContain('WAITING FOR ITS AGENT')
    expect(at.work).not.toContain('class="qgroup-n"')
    const after = board([session('idle', [merc()])], { [askKey('own', merc())]: NOW })
    expect(after).toMatchObject({ needs: ['helpers'], head: 1 })
    expect(after.asked).toContain('Count the ferns')
    expect(after.html).not.toContain('WAITING FOR ITS AGENT')
  })
  it('the agent\'s own HELP counts at once, its uncollected quests with it', () => {
    expect(board([session('needs-you', [merc()], { needsReason: 'asked' } as never)], {})).toMatchObject({ needs: ['help'], head: 1 })
  })
  it('a WORKING pane with only old rows (793 hours) is not in NEEDS YOU, and draws none of them', () => {
    const old = merc({ finishedAt: NOW - 793 * HOUR, startedAt: NOW - 794 * HOUR, outcome: { state: 'failed', at: NOW - 793 * HOUR } })
    for (const status of ['working', 'idle'] as const) {
      const b = board([session(status, [old])], {})
      expect(b).toMatchObject({ needs: [], head: 0 })
      expect(b.html).not.toContain('Count the ferns')
    }
  })
  it('a closed pane has nobody to wait on: its box counts it at once', () => {
    expect(board([], {}, NOW, [merc({ owner: { state: 'detached', label: 'P3 FERN' } })]).html).toContain('data-rows="1"')
  })
  it('a terminal its agent has left waits on nobody either, whatever it prints', () => {
    const t = { id: 't1', kind: 'shell', slot: 4, title: 'fern', cwd: '/w', status: 'working', needsReason: null, railPinned: false, mercs: [merc()] } as unknown as Terminal
    expect(board(questSessions([], [t]), {})).toMatchObject({ needs: ['helpers'], head: 1 })
  })
})

describe('the book (main/askBook): nothing is filed unseen', () => {
  const lists = (m: Mercenary) => [{ kind: 'own', mercs: [m] }]
  const key = askKey('own', merc())
  const P = askPlace('p1', 's1')
  const seenAtWork = () => { const b = new AskBook(); b.note(P, lists(running), false, NOW - HOUR); return b }
  const say = (b: AskBook) => b.view()[key]

  it('ended beside an idle agent: ten seconds for the agent to be told, so NEEDS YOU never flashes for one that is', () => {
    const b = seenAtWork()
    b.note(P, lists(merc()), false, NOW)
    b.note(P, lists(merc()), false, NOW + 9_999)
    expect(say(b)).toBeNull()
    // Told: it never asked anybody.
    b.note(P, lists(merc({ receipt: { state: 'delivered', at: NOW + 5_000 } })), false, NOW + 9_999)
    expect(say(b)).toBeUndefined()
    const c = seenAtWork()
    c.note(P, lists(merc()), false, NOW)
    c.note(P, lists(merc()), false, NOW + 10_000)
    expect(say(c)).toBe(NOW + 10_000)
  })
  it('the clock set back two hours: nothing waits those two hours, it asks', () => {
    const b = seenAtWork()
    b.note(P, lists(merc()), true, NOW, false)
    expect(say(b)).toBeNull()
    b.note(P, lists(merc()), true, NOW - 2 * HOUR, false)
    expect(say(b)).toBe(NOW - 2 * HOUR)
  })
  it('its card still WORKING for something else: waits an hour from its end, no more', () => {
    const c = seenAtWork()
    // The agent stopped long ago; a watch command keeps the card at WORKING.
    c.note(P, lists(merc()), true, NOW + 5 * HOUR, false)
    c.note(P, lists(merc()), true, NOW + 6 * HOUR - 1, false)
    expect(say(c)).toBeNull()
    c.note(P, lists(merc()), true, NOW + 6 * HOUR, false)
    expect(say(c)).toBe(NOW + 6 * HOUR)
    // Asking, it does not start another hour by itself; the agent's next turn does start one.
    c.note(P, lists(merc()), true, NOW + 6.5 * HOUR, false)
    expect(say(c)).toBe(NOW + 6 * HOUR)
    c.note(P, lists(merc()), true, NOW + 7 * HOUR, true)
    expect(say(c)).toBeNull()
  })
  it('a quest no pane owns ages by itself no more than any other: unseen for a year, it asks', () => {
    const b = seenAtWork()
    b.note(NO_PLACE, lists(merc()), false, NOW)
    b.note(NO_PLACE, lists(merc()), false, NOW + HOUR)
    const back = new AskBook(cleanAsks(JSON.parse(JSON.stringify(b.saved()))))
    back.note(NO_PLACE, lists(merc()), false, NOW + 8760 * HOUR)
    expect(say(back)).toBe(NOW + HOUR)
  })
  it('waiting for an answer when harNES closed, failed since under another attempt\'s name: asks at the next start', () => {
    const job = (o: Partial<Mercenary>) => [{ kind: 'jobs', mercs: [merc({ ...o })], open: (m: Mercenary) => m.attempt === 'blocked:1' }]
    const b = new AskBook()
    b.note(P, job({ attempt: 'blocked:1' }), false, NOW)
    expect(b.view()).toEqual({})
    const back = new AskBook(cleanAsks(JSON.parse(JSON.stringify(b.saved()))))
    const failed = { attempt: 'failed:2', finishedAt: NOW + HOUR, outcome: { state: 'failed' as const, at: NOW + HOUR } }
    back.note(P, job(failed), false, NOW + 72 * HOUR)
    back.note(P, job(failed), false, NOW + 73 * HOUR)
    expect(back.view()[askKey('jobs', merc(failed))]).toBe(NOW + 73 * HOUR)
  })
  it('unseen it asks for weeks; looked at, it is filed a day later, for good, even if the pane works again', () => {
    const b = seenAtWork()
    b.note(P, lists(merc()), false, NOW)
    b.note(P, lists(merc()), false, NOW + HOUR)
    b.note(P, lists(merc()), false, NOW + 500 * HOUR)
    expect(say(b)).toBe(NOW + HOUR)
    expect(b.looked([key, 'no such quest'], NOW + 500 * HOUR)).toBe(true)
    expect(b.looked([key], NOW + 510 * HOUR)).toBe(false)
    b.note(P, lists(merc()), false, NOW + 523 * HOUR)
    expect(say(b)).toBe(NOW + HOUR)
    b.note(P, lists(merc()), false, NOW + 524 * HOUR)
    expect(say(b)).toBe('filed')
    b.note(P, lists(merc()), true, NOW + 525 * HOUR)
    expect(say(b)).toBe('filed')
  })
  it('/clear: the old conversation\'s quests ask at once, though the new one is at work', () => {
    const b = seenAtWork()
    b.note(P, lists(merc()), true, NOW)
    expect(say(b)).toBeNull()
    const next = askPlace('p1', 's2')
    b.settle(new Set([next]), NOW + 1_000)
    b.note(next, lists(merc()), true, NOW + 1_000)
    expect(say(b)).toBe(NOW + 1_000)
  })
  it('one still at work at the /clear stays the old conversation\'s: when it ends, it asks though the new one is at work', () => {
    const b = seenAtWork()
    const next = askPlace('p1', 's2')
    b.note(next, lists(running), true, NOW)
    b.note(next, lists(merc()), true, NOW + HOUR)
    b.settle(new Set([next]), NOW + HOUR)
    expect(say(b)).toBe(NOW + HOUR)
  })
  it('a pane whose conversation is not read yet after a restart is not taken for another one', () => {
    const b = new AskBook(cleanAsks(JSON.parse(JSON.stringify((() => { const x = seenAtWork(); x.note(P, lists(merc()), true, NOW); return x.saved(NOW) })()))))
    expect(b.settle(new Set([askPlace('p1', null)]), NOW)).toBe(false)
    expect(b.settle(new Set(), NOW)).toBe(true)
  })
  it('at work when harNES closed on Friday, failed that night, met on Monday: asks', () => {
    const b = new AskBook(cleanAsks(JSON.parse(JSON.stringify(seenAtWork().saved(NOW)))))
    const later = (h: number) => b.note(P, lists(merc({ finishedAt: NOW + HOUR })), false, NOW + h * HOUR)
    later(62); later(63)
    expect(say(b)).toBe(NOW + 63 * HOUR)
  })
  it('first met a day after it ended, never seen at work (an old session, the first start of this rule): raises nothing', () => {
    const b = new AskBook()
    expect(b.note(P, lists(merc({ finishedAt: NOW - 30 * HOUR, outcome: { state: 'failed', at: NOW - 30 * HOUR } })), false, NOW)).toBe(false)
    expect(b.view()).toEqual({})
  })
  it('delivered, opened or cleared from the lists: nothing asks', () => {
    for (const m of [merc({ read: true }), merc({ receipt: { state: 'delivered', at: NOW } })]) {
      const b = seenAtWork()
      b.note(P, lists(merc()), false, NOW); b.note(P, lists(merc()), false, NOW + HOUR)
      b.note(P, lists(m), false, NOW + 2 * HOUR)
      expect(say(b)).toBeUndefined()
    }
  })
  it('damaged or older saved asks are dropped', () => {
    expect(cleanAsks([{ key, at: 5, pane: 'p1', seen: 5 }, { key, state: 'gone', since: 1, looked: null, place: '', seen: 1 }, null, 'x'])).toEqual([])
  })
})

describe('who saw it ask (sawAsking)', () => {
  it('a quest that failed to an empty chair: only a touch after it began to ask, and after it was on screen, is a look', () => {
    const asks = { a: NOW, waits: null, over: 'filed' as const }
    const lastTouch = (at: number) => (t: number) => at >= t
    const on = [{ key: 'a', since: NOW - 60_000 }, { key: 'waits', since: NOW }, { key: 'over', since: NOW }, { key: 'unknown', since: NOW }]
    // Still "there" for a minute after leaving; it failed 30 seconds in.
    expect(sawAsking(on, asks, lastTouch(NOW - 30_000))).toEqual([])
    expect(sawAsking(on, asks, lastTouch(NOW + 1))).toEqual(['a'])
    // Asking for long, only just on screen: a touch from before that is not a look at it.
    expect(sawAsking([{ key: 'a', since: NOW + 60_000 }], asks, lastTouch(NOW + 59_000))).toEqual([])
  })
})

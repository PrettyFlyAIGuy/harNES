/**
 * THE ALWAYS-ACTIVE QUEST LOG'S ONE RULE (core/questView, 2026-12-21).
 *
 * Two sections: AT WORK and NEEDS YOU. An ending whose outcome reached the
 * agent that launched it is drawn for a minute and leaves; one nobody has
 * collected needs you for a day; past that it is filed (kept, drawn nowhere).
 * And the invariant that broke on 12-21 ("! 40 HELPERS NEED YOU"
 * over a log that drew three rows and "37 OLDER"): the card's count is the
 * number of rows the log draws under NEEDS YOU for that pane, always.
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DELIVERED_LINGER_MS, QUEST_FRESH_MS, clockLabel, needsYouCount, needsYouSince, questStanding, questView, questsNeedYouLine } from '@core/questView'
import { attentionSince, mercTally, type MercList } from '@core/subagents'
import { QuestRail, paneMercLists } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

const NOW = Date.UTC(2026, 11, 21, 15, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN

const merc = (id: string, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state: 'working', currentTool: null, tokens: 0,
  hasReport: true, finishedAt: null, startedAt: NOW - 10 * MIN, parentKey: null, attempt: `uuid:${id}`, session: 's1', profile: null, ...over,
})
const done = (id: string, endedAgo: number, receipt?: Mercenary['receipt'], over: Partial<Mercenary> = {}) =>
  merc(id, { state: 'paid', finishedAt: NOW - endedAgo, ...(receipt ? { receipt } : {}), ...over })
const failed = (id: string, endedAgo: number, receipt?: Mercenary['receipt'], over: Partial<Mercenary> = {}) =>
  merc(id, { state: 'left', finishedAt: NOW - endedAgo, outcome: { state: 'failed', at: NOW - endedAgo }, ...(receipt ? { receipt } : {}), ...over })
const delivered = (ago: number): Mercenary['receipt'] => ({ state: 'delivered', at: NOW - ago })
const unconfirmed: Mercenary['receipt'] = { state: 'unconfirmed', at: null }

describe('questStanding: one row, one place', () => {
  it('a running, resting or held row is AT WORK, whatever its age', () => {
    expect(questStanding(merc('a', { startedAt: NOW - 30 * HOUR }), NOW)).toBe('at-work')
    expect(questStanding(merc('b', { outcome: { state: 'idle', at: NOW - 40 * HOUR } }), NOW)).toBe('at-work')
    expect(questStanding(merc('c', { checkedAt: NOW - 50 * HOUR, unconfirmed: true }), NOW)).toBe('at-work')
  })

  it('delivered: drawn for a minute from the delivery (59 s, 60 s, 61 s), then filed', () => {
    // Ended two hours before it was delivered (queued, then delivered two hours on): the minute runs from the delivery.
    const late = (ago: number) => done('d', 2 * HOUR, delivered(ago))
    expect(questStanding(late(59_000), NOW)).toBe('just-ended')
    expect(questStanding(late(DELIVERED_LINGER_MS), NOW)).toBe('filed')
    expect(questStanding(late(61_000), NOW)).toBe('filed')
    // A failure delivered to its launcher is not NEEDS YOU either.
    expect(questStanding(failed('f', 10_000, delivered(5_000)), NOW)).toBe('just-ended')
  })

  it('unconfirmed or no launcher left: NEEDS YOU for 24 hours from its end, then filed', () => {
    expect(questStanding(done('u', QUEST_FRESH_MS - 1, unconfirmed), NOW)).toBe('needs-you')
    expect(questStanding(done('u', QUEST_FRESH_MS, unconfirmed), NOW)).toBe('filed')
    expect(questStanding(failed('n', HOUR, { state: 'none', at: null }), NOW)).toBe('needs-you')
    // A row read before receipts were kept: unconfirmed.
    expect(questStanding(done('old', HOUR), NOW)).toBe('needs-you')
    // 792 hours: filed.
    expect(questStanding(failed('ancient', 792 * HOUR, unconfirmed), NOW)).toBe('filed')
  })

  it('opened by the owner: filed; with no end on record: a day from when harNES first saw it ended, else from its start', () => {
    expect(questStanding(done('r', MIN, unconfirmed, { read: true }), NOW)).toBe('filed')
    const untimed = (o: Partial<Mercenary>) => questStanding(merc('t', { state: 'left', finishedAt: null, outcome: { state: 'stopped', at: null }, ...o }), NOW)
    expect(untimed({ endSeenAt: NOW - HOUR, startedAt: NOW - 90 * HOUR })).toBe('needs-you')
    expect(untimed({ endSeenAt: NOW - 25 * HOUR })).toBe('filed')
    expect(untimed({ startedAt: NOW - HOUR })).toBe('needs-you')
    expect(untimed({ startedAt: NOW - 90 * HOUR })).toBe('filed')
    // Nothing at all to go by: asked about, never dropped in silence.
    expect(untimed({ startedAt: null })).toBe('needs-you')
  })

  it('still going under DETACHED or OWNER UNKNOWN (drawn left): AT WORK, whatever its age', () => {
    expect(questStanding(merc('g', { state: 'left', running: true, startedAt: NOW - 90 * HOUR, owner: { state: 'detached', label: 'P1' } }), NOW)).toBe('at-work')
  })

  it('awaiting the owner\'s answer (open): NEEDS YOU whatever its age', () => {
    expect(questStanding(merc('q', { state: 'left', finishedAt: NOW - 90 * HOUR }), NOW, true)).toBe('needs-you')
  })

  it('a lost-contact row ages from when it was last heard from', () => {
    const lost = (ago: number) => merc('l', { state: 'left', finishedAt: null, uncertain: { state: 'lost-contact', since: NOW - ago } })
    expect(questStanding(lost(3 * HOUR), NOW)).toBe('needs-you')
    expect(questStanding(lost(25 * HOUR), NOW)).toBe('filed')
  })
})

describe('questView: classified per attempt before any folding', () => {
  it('a failed helper under a running parent is its own NEEDS YOU row', () => {
    const parent = merc('aaaaaaaaaaaaaaa1')
    const child = failed('aaaaaaaaaaaaaaa2', 5 * MIN, unconfirmed, { parentKey: 'aaaaaaaaaaaaaaa1' })
    const v = questView([{ kind: 'own', mercs: [parent, child] }], NOW)
    expect(v.atWork.map((r) => r.merc.agentId)).toEqual(['aaaaaaaaaaaaaaa1'])
    expect(v.needsYou.map((r) => r.merc.agentId)).toEqual(['aaaaaaaaaaaaaaa2'])
  })

  it('NEEDS YOU newest end first; AT WORK longest running first; since = the oldest needing end', () => {
    const lists: MercList[] = [{ kind: 'own', mercs: [done('x', 3 * HOUR, unconfirmed), done('y', MIN, unconfirmed), merc('w1', { startedAt: NOW - MIN }), merc('w2', { startedAt: NOW - HOUR })] }]
    const v = questView(lists, NOW)
    expect(v.needsYou.map((r) => r.merc.agentId)).toEqual(['y', 'x'])
    expect(v.atWork.map((r) => r.merc.agentId)).toEqual(['w2', 'w1'])
    expect(needsYouSince(lists, NOW)).toBe(NOW - 3 * HOUR)
    expect(attentionSince(lists, NOW)).toBe(NOW - 3 * HOUR)
    expect(needsYouCount(lists, NOW)).toBe(2)
  })
})

describe('the clock and the card line', () => {
  it('4M 12S under an hour, never 04:12, 1H 04M from an hour, 3D from a day', () => {
    expect(clockLabel(NOW - 252_000, NOW)).toBe('4M 12S')
    expect(clockLabel(NOW - (HOUR + 4 * MIN), NOW)).toBe('1H 04M')
    expect(clockLabel(NOW - 3 * 24 * HOUR - 5 * HOUR, NOW)).toBe('3D')
    expect(clockLabel(NOW + 5_000, NOW)).toBe('0S')
    expect(clockLabel(null, NOW)).toBeNull()
  })

  it('QUESTS, not helpers: a quest is every row the log draws', () => {
    expect(questsNeedYouLine(1)).toBe('1 QUEST NEEDS YOU')
    expect(questsNeedYouLine(3)).toBe('3 QUESTS NEED YOU')
  })
})

// --- THE INVARIANT: the card's count is the rows the log draws under NEEDS YOU ---

const shellCamp = (mercs: Mercenary[]): QuestCamp => ({
  key: 'shells', title: 'SHELLS', mercs, counts: false, holds: () => true, report: async () => null,
  stalled: (m) => m.state === 'left',
  utility: { mark: () => null, tag: 'SHELL', action: 'OUTPUT', labels: { asked: 'RAN', answered: 'OUTPUT', whole: 'ALL', reveal: 'SHOW', none: 'none' } },
})
const codexCamp = (mercs: Mercenary[], awaiting: readonly string[] = []): QuestCamp => ({
  key: 'hired', title: 'CODEX', agentId: 'codex', mercs, report: async () => null,
  stalled: (m) => m.state === 'left',
  clearable: (m) => !awaiting.includes(m.agentId),
})
const session = (id: string, slot: number, title: string, mercs: Mercenary[]) => ({ id, slot, title, agentId: 'claude', mercs, model: null }) as unknown as Session

/** A mixed board: helpers (nested too), shells and Codex jobs in every standing, on two panes. */
function board(): { sessions: Session[]; camps: (id: string) => QuestCamp[] } {
  const fern = session('fern', 3, 'fern', [
    merc('f000000000000001'),
    failed('f000000000000002', 5 * MIN, unconfirmed, { parentKey: 'f000000000000001' }),
    done('f000000000000003', 20 * MIN, delivered(19 * MIN)),
    done('f000000000000004', 2 * HOUR, unconfirmed),
    done('f000000000000005', 30 * HOUR, unconfirmed),
    done('f000000000000006', 20_000, delivered(10_000)),
    merc('f000000000000007', { state: 'left', finishedAt: null, uncertain: { state: 'lost-contact', since: NOW - 40 * MIN } }),
  ])
  const glow = session('glow', 7, 'glowworms', [
    done('a000000000000001', 3 * MIN, unconfirmed, { parentKey: 'a000000000000009' }),
    merc('a000000000000009', { state: 'paid', finishedAt: NOW - MIN, receipt: delivered(MIN - 1000) }),
  ])
  const shells: Record<string, Mercenary[]> = {
    fern: [
      merc('bshellrun', { agentType: 'shell' }),
      merc('bshellfail', { agentType: 'shell', state: 'left', finishedAt: NOW - 10 * MIN, receipt: unconfirmed }),
      merc('bshelldone', { agentType: 'shell', state: 'left', finishedAt: NOW - 10 * MIN, receipt: delivered(9 * MIN) }),
      merc('bshellold', { agentType: 'shell', state: 'left', finishedAt: NOW - 800 * HOUR, receipt: unconfirmed }),
    ],
    glow: [merc('bglowfail', { agentType: 'shell', state: 'left', finishedAt: NOW - 50 * MIN, receipt: { state: 'none', at: null } })],
  }
  const codex: Record<string, Mercenary[]> = {
    fern: [
      merc('codex-1', { agentType: 'codex' }),
      merc('codex-2', { agentType: 'codex', state: 'paid', finishedAt: NOW - 3 * HOUR, receipt: unconfirmed }),
      merc('codex-3', { agentType: 'codex', state: 'left', finishedAt: NOW - 90 * HOUR }),
    ],
    glow: [merc('codex-4', { agentType: 'codex', state: 'left', finishedAt: NOW - 30 * MIN, uncertain: { state: 'outcome-unknown', since: NOW - 30 * MIN }, receipt: delivered(29 * MIN) })],
  }
  return {
    sessions: [fern, glow],
    camps: (id) => [shellCamp(shells[id] ?? []), codexCamp(codex[id] ?? [], ['codex-3'])],
  }
}

function needsRows(html: string): number {
  const at = html.indexOf('class="qgroup qneeds"')
  if (at < 0) return 0
  const end = html.indexOf('class="qgroup qwork"', at)
  const part = html.slice(at, end < 0 ? undefined : end)
  return (part.match(/ data-quest="/g) ?? []).length
}
const headNeeds = (html: string) => Number(/title="(\d+) needs? you">!(\d+)</.exec(html)?.[2] ?? -1)

describe('the card count is the NEEDS YOU rows drawn, always', () => {
  const { sessions, camps } = board()
  const draw = (activeId: string | null) => renderToStaticMarkup(createElement(QuestRail, {
    sessions, activeId, camps, now: NOW, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
  } as never))

  it('per pane: mercTally(...).attention equals the rows under NEEDS YOU and the head\'s "!"', () => {
    for (const s of sessions) {
      const count = mercTally(paneMercLists(s, camps(s.id)), NOW).attention
      const html = draw(s.id)
      expect(needsRows(html), s.id).toBe(count)
      expect(headNeeds(html), s.id).toBe(count)
    }
  })

  it('the exact rows, by rule: fresh unconfirmed or launcher-gone endings, a job awaiting input, nothing delivered or a day old', () => {
    const fern = questView(paneMercLists(sessions[0]!, camps('fern')), NOW)
    expect(fern.needsYou.map((r) => r.merc.agentId).sort()).toEqual(['bshellfail', 'codex-2', 'codex-3', 'f000000000000002', 'f000000000000004', 'f000000000000007'].sort())
    expect(fern.justEnded.map((r) => r.merc.agentId)).toEqual(['f000000000000006'])
    const glow = questView(paneMercLists(sessions[1]!, camps('glow')), NOW)
    expect(glow.needsYou.map((r) => r.merc.agentId).sort()).toEqual(['a000000000000001', 'bglowfail'])
  })

  it('ALL PANES: the head\'s "!" and the NEEDS YOU rows are the sum of the cards\' counts', () => {
    const sum = sessions.reduce((n, s) => n + mercTally(paneMercLists(s, camps(s.id)), NOW).attention, 0)
    const html = draw(null)
    expect(needsRows(html)).toBe(sum)
    expect(headNeeds(html)).toBe(sum)
    expect(sum).toBe(8)
  })
})

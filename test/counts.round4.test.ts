/**
 * EVERY COUNT SHOWN EQUALS THE ROWS IT DESCRIBES (round 4; the always-active
 * log, 2026-12-21).
 *
 * For the demo quest scene (HARNES_DEMO_SCENE=quests) and two mixed boards:
 * the head's square (at work) and "!" (needs you), each section's number
 * (NEEDS YOU, AT WORK), the tally the party card reads at the same clock, the
 * card's badge and the HUD's MERCS. With no pane selected the head is every
 * pane's rows added up. The legend, the title's OUT and DONE and RECORDED are
 * gone: the log states no lifetime count, so none is drawn.
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, paneMercLists, READING_HISTORY } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'
import { DEMO_PANES } from '../src/main/demo'
import { questStatePanes } from '../src/main/demoQuests'
import { isConfirmedAtWork, mercTally, questJournal } from '../src/core/subagents'
import { questView } from '../src/core/questView'
import { hudWithTally } from '../src/core/hud'

const T = Date.parse('2026-12-11T12:00:00Z')
const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: true, finishedAt: state === 'paid' || state === 'left' ? T - 60_000 : null, startedAt: T - 600_000, parentKey: null, ...over,
})

const shellCamp = (mercs: Mercenary[]): QuestCamp => ({
  key: 'shells', title: 'SHELLS', mercs, counts: false, holds: () => true, report: async () => null,
  stalled: (m) => m.state === 'left',
  utility: { mark: () => null, tag: 'SHELL', action: 'OUTPUT', labels: { asked: 'RAN', answered: 'OUTPUT', whole: 'ALL', reveal: 'SHOW', none: 'none' } },
})
const codexCamp = (mercs: Mercenary[], total?: { count: number; complete: boolean }): QuestCamp =>
  ({ key: 'hired', title: 'CODEX', agentId: 'codex', mercs, report: async () => null, stalled: (m) => m.state === 'left', ...(total ? { total } : {}) })

interface Board { sessions: Session[]; camps: Record<string, QuestCamp[]> }

function draw(b: Board, id: string | null): string {
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: b.sessions, activeId: id, camps: (sid: string) => b.camps[sid] ?? [],
    onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T,
  } as never))
}

/** A section's number and the rows it counts (`qneeds` NEEDS YOU, `qwork` AT WORK; the last-minute tail is not counted). */
function section(html: string, cls: 'qneeds' | 'qwork'): { count: number; rows: number } {
  const at = html.indexOf(`<div class="qgroup ${cls}">`)
  if (at < 0) return { count: 0, rows: 0 }
  const next = html.indexOf('<div class="qgroup ', at + 10)
  const part = html.slice(at, next < 0 ? undefined : next)
  const rows = part.split(' data-quest="').slice(1).filter((c) => !/^[^"]*" class="[^"]*q-std-just-ended/.test(c)).length
  return { count: Number(/<span class="qgroup-n">(\d+)<\/span>/.exec(part)?.[1] ?? 0), rows }
}
const headOf = (html: string) => ({
  atWork: Number(/title="\d+ at work"><span class="run-sq" aria-hidden="true"><\/span>(\d+)</.exec(html)?.[1] ?? -1),
  needs: Number(/title="\d+ needs? you">!(\d+)</.exec(html)?.[1] ?? -1),
})

/** Check every number one pane shows. */
function checkPane(b: Board, s: Session): void {
  const camps = b.camps[s.id] ?? []
  const lists = paneMercLists(s, camps)
  const t = mercTally(lists, T)
  const view = questView(lists, T)
  const html = draw(b, s.id)
  const needs = section(html, 'qneeds')
  const work = section(html, 'qwork')
  // Each section's number is the rows drawn under it, the head says the same, and so does the card's tally.
  expect(needs.count, `${s.title} NEEDS YOU`).toBe(needs.rows)
  expect(work.count, `${s.title} AT WORK`).toBe(work.rows)
  expect(headOf(html), `${s.title} head`).toEqual({ atWork: work.rows, needs: needs.rows })
  expect([t.atWork, t.attention], `${s.title} tally`).toEqual([work.rows, needs.rows])
  expect([view.atWork.length, view.needsYou.length]).toEqual([work.rows, needs.rows])
  // 2026-12-21: no legend, no title OUT/DONE, no RECORDED: the log states no lifetime count.
  expect(html).not.toContain('qgroup-sum')
  expect(html).not.toContain('qgroup-out')
  expect(html).not.toMatch(/IN ALL|RECORDED/)
  if (s.readingHistory === true) expect(html).toContain(`P${s.slot} ${READING_HISTORY}`)
  expect(html).not.toContain('·')
  // The card's badge: the busy mercs among the journal's AT WORK rows (commands are not mercs).
  const journal = questJournal(lists)
  const busy = journal.active.reduce((n, e) => {
    const counted = lists.find((l) => l.kind === e.kind)?.counts !== false
    // Round 9: only rows confirmed at work in this run (not held, not unconfirmed) are busy.
    return n + (counted ? [e.merc, ...e.children].filter(isConfirmedAtWork).length : 0)
  }, 0)
  expect(t.out, `${s.title} badge`).toBe(busy)
}

function checkBoard(b: Board): void {
  for (const s of b.sessions) checkPane(b, s)
  const tally = (id: string) => mercTally(paneMercLists(b.sessions.find((s) => s.id === id)!, b.camps[id] ?? []), T)
  // ALL PANES: the head and the sections are every pane's rows added up.
  const all = draw(b, null)
  const sum = (k: 'atWork' | 'attention') => b.sessions.reduce((n, s) => n + tally(s.id)[k], 0)
  expect(headOf(all)).toEqual({ atWork: sum('atWork'), needs: sum('attention') })
  expect(section(all, 'qneeds')).toEqual({ count: sum('attention'), rows: sum('attention') })
  expect(section(all, 'qwork')).toEqual({ count: sum('atWork'), rows: sum('atWork') })
  // The HUD's MERCS: the badges added up.
  const hud = hudWithTally({ mercs: 0 } as never, b.sessions, tally)
  expect(hud.mercs).toBe(b.sessions.reduce((n, s) => n + tally(s.id).out, 0))
}

const sessionOf = (id: string, slot: number, title: string, mercs: Mercenary[], over: Partial<Session> = {}) =>
  ({ id, slot, title, agentId: 'claude', mercs, ...over }) as unknown as Session

describe('the demo quest scene', () => {
  it('every count on every pane equals its rows, and the pane reading history says so on its own line', () => {
    const panes = questStatePanes(DEMO_PANES, T)
    const sessions = panes.map((p, i) => sessionOf(`demo-${i + 1}`, i + 1, p.title, p.mercs ?? [], { readingHistory: (p as { readingHistory?: boolean }).readingHistory === true }))
    // demo-2 keeps its Codex camp with jobs on record; demo-5 is still reading (its Codex total too).
    const camps: Record<string, QuestCamp[]> = {
      'demo-2': [codexCamp([merc('cx-1', 'paid'), merc('cx-2', 'paid')], { count: 9, complete: true })],
      'demo-5': [codexCamp([merc('cx-3', 'working')], { count: 4, complete: false })],
    }
    checkBoard({ sessions, camps })
  })
})

// 2026-12-21: the legend is gone, so a camp's lifetime total is drawn nowhere, IN ALL or RECORDED.
describe('a camp total against the rows drawn (round 6)', () => {
  const pane = (total: { count: number; complete: boolean }) => {
    const b: Board = {
      sessions: [sessionOf('q1', 1, 'fern', [merc('a200000000000001', 'paid')])],
      camps: { q1: [codexCamp([merc('cx-a', 'paid'), merc('cx-b', 'paid'), merc('cx-c', 'working')], total)] },
    }
    checkBoard(b)
    return draw(b, 'q1')
  }
  for (const [what, total] of [['larger than the rows', { count: 59, complete: true }], ['smaller than the rows', { count: 2, complete: true }], ['equal to the rows', { count: 3, complete: true }], ['incomplete', { count: 3, complete: false }]] as const) {
    it(`a total ${what}: drawn nowhere; the rows are what is counted`, () => {
      const html = pane(total)
      expect(html).not.toMatch(/IN ALL|RECORDED|>59</)
      expect(headOf(html)).toEqual({ atWork: 1, needs: 3 })
    })
  }
})

describe('two mixed boards', () => {
  it('helpers, teammates, a helper under a parent, shells, Codex jobs, uncertain rows and a delivered tail', () => {
    const mercs = [
      merc('a000000000000001', 'working'),
      merc('a000000000000002', 'working', { outcome: { state: 'idle', at: T - 30_000 } }),
      merc('a000000000000003', 'left', { outcome: { state: 'failed', at: T - 90_000 } }),
      ...Array.from({ length: 9 }, (_, i) => merc(`d00000000000000${i}`, 'paid', { finishedAt: T - (i + 1) * 60_000 })),
      merc('c000000000000001', 'paid', { parentKey: 'd000000000000000' }),
      merc('c000000000000002', 'working', { parentKey: 'd000000000000006' }),
      merc('e000000000000001', 'left', { uncertain: { state: 'outcome-unknown', since: null } }),
      merc('e000000000000002', 'left', { uncertain: { state: 'lost-contact', since: T - 5_000 } }),
      merc('g000000000000001', 'paid', { finishedAt: T - 30_000, receipt: { state: 'delivered', at: T - 10_000 } }),
      merc('g000000000000002', 'paid', { finishedAt: T - 30 * 3_600_000 }),
    ]
    const b: Board = {
      sessions: [sessionOf('p1', 1, 'glowworms', mercs), sessionOf('p2', 2, 'moonbeam', [merc('f000000000000001', 'paid')])],
      camps: {
        p1: [shellCamp([merc('shellrun1', 'working'), merc('shelldone', 'paid'), merc('shellstop', 'left')]), codexCamp([merc('codex-1', 'working'), merc('codex-2', 'paid')], { count: 30, complete: true })],
        p2: [codexCamp([merc('codex-3', 'left', { uncertain: { state: 'lost-contact', since: T - 1_000 } })])],
      },
    }
    checkBoard(b)
    // The delivered ending is drawn as AT WORK's tail and counted nowhere; the day-old one is filed.
    const html = draw(b, 'p1')
    expect(html).toMatch(/data-quest="[^"]*g000000000000001[^"]*" class="[^"]*q-std-just-ended/)
    expect(html).not.toContain('g000000000000002')
  })

  it('a board still reading, with a partial Codex history and an OWNER UNKNOWN row', () => {
    const mercs = [
      merc('a100000000000001', 'working', { checkedAt: T - 60_000 }),
      merc('a100000000000002', 'paid'),
      merc('a100000000000003', 'working', { owner: { state: 'unknown', label: 'P3 X' } }),
      merc('a100000000000004', 'left', { stopped: { at: T - 120_000, by: 'harNES' } }),
    ]
    const b: Board = {
      sessions: [sessionOf('p3', 3, 'fern', mercs, { readingHistory: true }), sessionOf('p4', 4, 'moonbeam', [])],
      camps: { p3: [codexCamp([merc('codex-4', 'paid'), merc('codex-5', 'working')], { count: 12, complete: false })], p4: [codexCamp([merc('codex-6', 'paid')], { count: 6, complete: false })] },
    }
    checkBoard(b)
  })
})

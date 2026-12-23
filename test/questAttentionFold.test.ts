/**
 * NEEDS ATTENTION FOLDED PAST THREE until 2026-12-21: the newest three
 * top-level rows, then one button with the rest. The always-active log folds
 * nothing (NEEDS YOU draws every row), so the rail tests below pin that; the
 * fold helpers stay tested for the code that still calls them.
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ATTENTION_SHOWN, attentionFold, clearEntries, sweepPicks } from '../src/renderer/components/QuestRail'
import { QuestRail } from '../src/renderer/components/QuestRail'
import { OWN_CAMP } from '../src/core/quests'
import { questJournal } from '../src/core/subagents'
import type { Mercenary, Session } from '@shared/types'

const T = Date.parse('2026-12-11T12:00:00Z')
const hex = (n: number) => n.toString(16).padStart(16, '0')
const merc = (n: number, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: `a${hex(n)}`, label: `Quest ${n}`, agentType: null, model: null, state: 'paid', currentTool: null, tokens: 0, hasReport: true,
  finishedAt: T - n * 60_000, startedAt: T - 6_000_000, parentKey: null, session: 's1', profile: null, attempt: `tool:${n}`, ...over,
})
const stuck = (n: number, over: Partial<Mercenary> = {}) => merc(n, { state: 'left', stopped: { by: 'session', at: T - n * 60_000 }, ...over })
const draw = (mercs: Mercenary[], props: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(QuestRail, {
  sessions: [{ id: 'p1', slot: 1, title: 'P1', agentId: 'claude', mercs } as unknown as Session], activeId: 'p1', mode: 'active',
  onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T, ...props,
} as never))
const rows = (html: string) => (html.match(/data-quest=/g) ?? []).length

describe('attentionFold', () => {
  const j = (ms: Mercenary[]) => questJournal([{ kind: OWN_CAMP, mercs: ms }]).stalled

  it('three or fewer: nothing folds', () => {
    const e = j([stuck(1), stuck(2), stuck(3)])
    expect(attentionFold(e, false)).toMatchObject({ shown: e, hidden: [], rest: 0, folds: false })
  })

  it('folds past the newest three, counting the helpers folded under hidden rows', () => {
    const kid = stuck(9, { agentId: `a${hex(90)}`, parentKey: hex(5) })
    const e = j([stuck(1), stuck(2), stuck(3), stuck(4), stuck(5), kid])
    const f = attentionFold(e, false)
    expect(ATTENTION_SHOWN).toBe(3)
    expect(f.shown.map((x) => x.merc.label)).toEqual(['Quest 1', 'Quest 2', 'Quest 3'])
    expect(f.hidden.map((x) => x.merc.label)).toEqual(['Quest 4', 'Quest 5'])
    expect(f.rest).toBe(3)
    expect(f.folds).toBe(true)
    expect(attentionFold(e, true)).toMatchObject({ shown: e, hidden: [], rest: 0, folds: true })
  })

  it('never folds active work away', () => {
    const e = j([stuck(1), stuck(2), stuck(3), stuck(4)])
    e[3] = { ...e[3]!, children: [merc(50, { state: 'working', parentKey: hex(4) })] }
    expect(attentionFold(e, false).hidden).toEqual([])
  })
})

describe('CLEAR while folded', () => {
  const att = [stuck(1), stuck(2), stuck(3), stuck(4), stuck(5)]
  const done = [merc(20), merc(21)]
  const journal = questJournal([{ kind: OWN_CAMP, mercs: [...att, ...done] }])

  it('takes only the attention rows drawn; DONE keeps its whole sweep', () => {
    const picks = sweepPicks('p1', clearEntries(journal, true, attentionFold(journal.stalled, false).shown))
    expect(picks.map((p) => p.id).sort()).toEqual([1, 2, 3, 20, 21].map((n) => `a${hex(n)}`).sort())
  })

  it('unfolded: every attention row, as before', () => {
    const picks = sweepPicks('p1', clearEntries(journal, true, attentionFold(journal.stalled, true).shown))
    expect(picks).toHaveLength(7)
  })
})

// 2026-12-21 (the always-active log): NEEDS YOU folds nothing. Every row that needs you is drawn, so the
// card's "! n" is always the rows the log draws (it once read "! 40" over three rows and "37 OLDER").
// attentionFold above is kept as a helper only; the rail no longer calls it.
describe('the rail', () => {
  it('three: three rows, no fold button', () => {
    const html = draw([stuck(1), stuck(2), stuck(3)])
    expect(rows(html)).toBe(3)
    expect(html).not.toContain('qattn-more')
  })

  it('five: every row drawn, the section number the rows, CLEAR takes them all, nothing OLDER', () => {
    const html = draw([stuck(1), stuck(2), stuck(3), stuck(4), stuck(5)])
    expect(rows(html)).toBe(5)
    expect(html).toMatch(/! NEEDS YOU<\/span><span class="qgroup-n">5</)
    expect(html).not.toContain('OLDER')
    expect(html).toMatch(/ data-clear="5"/)
    expect(html).toContain('Quest 4')
  })

  it('a helper of a stuck row is its own row, never folded under it', () => {
    const kid = stuck(9, { agentId: `a${hex(90)}`, parentKey: hex(5) })
    const html = draw([stuck(1), stuck(2), stuck(3), stuck(4), stuck(5), kid])
    expect(rows(html)).toBe(6)
    expect(html).not.toContain('more quests')
  })

  it('seen is offered nothing: no row is marked seen by being on screen', () => {
    let offered: unknown[] = []
    draw([stuck(1, { read: false }), stuck(2), stuck(3), stuck(4), stuck(5)], { onSeenRows: (r: unknown[]) => { offered = r } })
    expect(offered).toEqual([])
  })

  it('running rows are under AT WORK, the stuck ones all under NEEDS YOU', () => {
    const html = draw([merc(30, { state: 'working', finishedAt: null }), stuck(1), stuck(2), stuck(3), stuck(4)])
    expect(html).toMatch(/class="qgroup qwork"[^]*Quest 30/)
    expect(html).not.toContain('OLDER')
    expect(rows(html)).toBe(5)
  })
})

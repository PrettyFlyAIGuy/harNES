/**
 * THE OWNER'S MARK NAMES THE ATTEMPT DRAWN. Main refuses a CLEAR or
 * RESULT that names no attempt and saves the mark against the full key and
 * the attempt shown. So the rail offers neither on a pane's own helper row
 * whose attempt is null, and always sends the attempt it drew: the row's
 * RESULT, the pane's CLEAR (rows and the helpers folded under them), and the
 * party click's open.
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, markable, sweepPicks, whoOf } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import { OWN_CAMP } from '../src/core/quests'
import type { Mercenary, Session } from '@shared/types'

const T = Date.parse('2026-12-11T12:00:00Z')
const merc = (id: string, attempt: string | null | undefined, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state: 'paid', currentTool: null, tokens: 0, hasReport: true,
  finishedAt: T - 60_000, startedAt: T - 600_000, parentKey: null, session: 's1', profile: null, ...(attempt !== undefined ? { attempt } : {}), ...over,
})
const draw = (mercs: Mercenary[], camps: QuestCamp[] = []) => renderToStaticMarkup(createElement(QuestRail, {
  sessions: [{ id: 'p1', slot: 1, title: 'P1', agentId: 'claude', mercs } as unknown as Session], activeId: 'p1', mode: 'all', followActive: true,
  camps: () => camps, onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T,
} as never))
const results = (html: string) => (html.match(/>RESULT /g) ?? []).length

describe('a pane\'s own helper with no attempt drawn', () => {
  it('is offered no RESULT; one with its attempt is', () => {
    expect(results(draw([merc('a0000000000000001', null)]))).toBe(0)
    expect(results(draw([merc('a0000000000000002', undefined)]))).toBe(0)
    expect(results(draw([merc('a0000000000000003', 'tool:1')]))).toBe(1)
  })

  it('is left out of the pane\'s CLEAR, a helper folded under a row too; every pick carries its attempt', () => {
    const lead = merc('a00000000000000a1', 'tool:a')
    const kidNone = merc('a00000000000000b1', null, { parentKey: '00000000000000a1' })
    const kidSome = merc('a00000000000000b2', 'uuid:k2', { parentKey: '00000000000000a1' })
    const bare = merc('a00000000000000c1', null)
    const picks = sweepPicks('p1', [{ kind: OWN_CAMP, merc: lead, children: [kidNone, kidSome] }, { kind: OWN_CAMP, merc: bare, children: [] }])
    expect(picks.map((p) => [p.id, p.attempt])).toEqual([['a00000000000000a1', 'tool:a'], ['a00000000000000b2', 'uuid:k2']])
    for (const p of picks) expect(p.attempt).not.toBeNull()
    // Nothing markable: no CLEAR drawn at all.
    expect(draw([bare])).not.toContain('class="qclear')
    expect(draw([lead])).toContain('class="qclear')
  })

  it('a camp\'s rows go to their camp by its own rules: not held back for want of a helper attempt', () => {
    const camp: QuestCamp = { key: 'hired', title: 'CODEX', agentId: 'codex', mercs: [merc('job-1', undefined)], report: async () => null, stalled: () => false }
    expect(markable('hired', camp.mercs[0]!)).toBe(true)
    expect(results(draw([], [camp]))).toBe(1)
  })

  it('RESULT and REVEAL always send the attempt drawn, null included', () => {
    expect(whoOf(merc('a1', 'tool:1'))).toEqual({ session: 's1', profile: null, attempt: 'tool:1' })
    expect(whoOf(merc('a1', undefined))).toMatchObject({ attempt: null })
  })
})

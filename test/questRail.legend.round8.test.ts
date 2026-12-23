/**
 * THE LEGEND IS GONE (2026-12-21, the always-active quest log). Until then the
 * legend said each kind's lifetime count with IN ALL or RECORDED (round 8:
 * IN ALL only on a complete total). The log now draws only what is at work and
 * what needs you, so it states no lifetime count at all: no kind labels, no
 * IN ALL, no RECORDED, whatever the camp's total and whether the pane is still
 * reading its history.
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'
import { DEMO_PANES } from '../src/main/demo'

const T = Date.parse('2026-12-11T12:00:00Z')
const merc = (id: string, state: Mercenary['state']): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: true, finishedAt: state === 'paid' ? T - 60_000 : null, startedAt: T - 600_000, parentKey: null,
})
const codex = (mercs: Mercenary[], total?: { count: number; complete: boolean }): QuestCamp =>
  ({ key: 'hired', title: 'CODEX', agentId: 'codex', mercs, report: async () => null, stalled: () => false, ...(total ? { total } : {}) })

function draw(camp: QuestCamp, reading = false): string {
  const base = DEMO_PANES[0]!
  const s = { ...base, mercs: [merc('a1', 'paid')], ...(reading ? { readingHistory: true } : {}) } as unknown as Session
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: [s], activeId: s.id, camps: () => [camp], now: T,
    onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
  } as never))
}

describe('no legend, whatever the totals', () => {
  const cases: Array<[string, QuestCamp, boolean]> = [
    ['no total', codex([merc('codex-ephemeral:1600:6', 'working')]), false],
    ['an incomplete total', codex([merc('j1', 'paid')], { count: 3, complete: false }), false],
    ['a complete total of 0', codex([merc('codex-ephemeral:1600:6', 'working')], { count: 0, complete: true }), false],
    ['a complete total', codex([merc('j1', 'paid')], { count: 5, complete: true }), false],
    ['a complete total while reading history', codex([merc('j1', 'paid')], { count: 5, complete: true }), true],
  ]
  for (const [what, camp, reading] of cases) {
    it(`${what}: no kind labels, no IN ALL, no RECORDED`, () => {
      const html = draw(camp, reading)
      expect(html).not.toContain('qgroup-sum')
      expect(html).not.toContain('qgroup-kind')
      expect(html).not.toMatch(/IN ALL|RECORDED/)
    })
  }

  it('the rows are still drawn: the working Codex run under AT WORK', () => {
    expect(draw(codex([merc('codex-ephemeral:1600:6', 'working')]))).toMatch(/class="qgroup qwork"[^]*data-quest=/)
  })
})

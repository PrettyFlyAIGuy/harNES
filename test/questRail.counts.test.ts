/**
 * EVERY COUNT IS THE ROWS IT LABELS (the always-active log).
 *
 * It once read "3 OUT 74 DONE" in a pane's title over a list reading DONE
 * 76, and AT WORK 3 over four rows (three builders and a serving shell).
 * Since 2026-12-21 the log draws two sections, NEEDS YOU and AT WORK, every
 * attempt its own row: each section's number is the rows drawn under it
 * (AT WORK's last-minute tail of delivered endings is drawn and counted
 * nowhere), the head's square and "!" are the same numbers, and so is the
 * tally the party card reads (mercTally at the same clock).
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, paneMercLists } from '../src/renderer/components/QuestRail'
import { mercTally } from '@core/subagents'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

const T = Date.parse('2026-12-11T18:57:29Z')
const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: true, finishedAt: state === 'paid' || state === 'left' ? T - 60_000 : null, startedAt: T - 600_000, parentKey: null, ...over,
})
const idle = (id: string) => merc(id, 'working', { outcome: { state: 'idle', at: T - 30_000 } })
const session = (mercs: Mercenary[]) => ({ id: 'p', slot: 24, title: 'emberlymoonlight', agentId: 'claude', mercs }) as unknown as Session

const shellCamp = (mercs: Mercenary[]): QuestCamp => ({
  key: 'shells', title: 'SHELLS', mercs, counts: false, holds: () => false, report: async () => null,
  stalled: (m) => m.state === 'left',
  utility: { mark: () => null, tag: 'SHELL', action: 'OUTPUT', labels: { asked: 'RAN', answered: 'OUTPUT', whole: 'ALL', reveal: 'SHOW', none: 'none' } },
})
const codexCamp = (mercs: Mercenary[]): QuestCamp => ({ key: 'hired', title: 'CODEX', agentId: 'codex', mercs, report: async () => null, stalled: (m) => m.state === 'left' })

function draw(mercs: Mercenary[], camps: QuestCamp[] = []): string {
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: [session(mercs)], activeId: 'p', camps: () => camps, now: T,
    onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
  } as never))
}
const tally = (mercs: Mercenary[], camps: QuestCamp[] = []) => mercTally(paneMercLists(session(mercs), camps), T)

/** Each section drawn (2026-12-21: NEEDS YOU, AT WORK): its word, its number, the rows it counts (cards, the last-minute tail left out). */
function sections(html: string): Array<{ word: string; count: number; rows: number; tail: number }> {
  const out: Array<{ word: string; count: number; rows: number; tail: number }> = []
  for (const part of html.split(/<div class="qgroup (?=q(?:needs|work|orphan)")/).slice(1)) {
    const head = /<span class="qsec-word"[^>]*>(?:<span[^>]*><\/span>)?([^<]+)<\/span>(?:<span class="qgroup-n">(\d+)<\/span>)?/.exec(part)
    if (!head) continue
    const cards = part.split(' data-quest="').slice(1)
    const tail = cards.filter((c) => /^[^"]*" class="[^"]*q-std-just-ended/.test(c)).length
    out.push({ word: head[1]!.replace(/^! /, ''), count: Number(head[2] ?? 0), rows: cards.length - tail, tail })
  }
  return out
}
/** The head's two counts: the square (at work) and "!" (needs you). */
const head = (html: string) => ({
  atWork: Number(/title="\d+ at work"><span class="run-sq" aria-hidden="true"><\/span>(\d+)</.exec(html)?.[1] ?? -1),
  needs: Number(/title="\d+ needs? you">!(\d+)</.exec(html)?.[1] ?? -1),
})

describe('every heading\'s number is the rows under it, and the head agrees', () => {
  it('three idle builders and a serving shell: all four AT WORK (resting is a word, not a section)', () => {
    const mercs = [idle('as1b-e72a69fe73f67218'), idle('as2b-20c701abc2f22b70'), idle('as3b-58807395792502dc')]
    const camps = [shellCamp([merc('baqdn6411', 'working')])]
    const html = draw(mercs, camps)
    const s = sections(html)
    // 2026-12-21: no IDLE section; the always-active log has NEEDS YOU and AT WORK only.
    expect(s.map((x) => [x.word, x.count])).toEqual([['AT WORK', 4]])
    for (const x of s) expect(x.count).toBe(x.rows)
    expect(head(html)).toEqual({ atWork: 4, needs: 0 })
    expect(tally(mercs, camps).atWork).toBe(4)
    expect(html).not.toContain('>IDLE</span><span class="qgroup-n"')
  })

  it('while the builders worked: AT WORK 4 over four rows, and 4 in the head', () => {
    const mercs = [merc('as1b-e72a69fe73f67218', 'working'), merc('as2b-20c701abc2f22b70', 'working'), merc('as3b-58807395792502dc', 'working')]
    const camps = [shellCamp([merc('baqdn6411', 'working')])]
    const html = draw(mercs, camps)
    expect(sections(html)).toEqual([{ word: 'AT WORK', count: 4, rows: 4, tail: 0 }])
    expect(head(html).atWork).toBe(4)
    expect(tally(mercs, camps).atWork).toBe(4)
  })

  const mixed = (): [Mercenary[], QuestCamp[]] => [
    [
      merc('a000000000000001', 'working'),
      idle('a000000000000002'),
      merc('a000000000000003', 'left', { outcome: { state: 'failed', at: T - 90_000 } }),
      ...Array.from({ length: 7 }, (_, i) => merc(`d00000000000000${i}`, 'paid', { finishedAt: T - (i + 1) * 60_000 })),
      merc('c000000000000001', 'paid', { parentKey: 'd000000000000000' }),
      merc('c000000000000002', 'paid', { parentKey: 'd000000000000006' }),
      merc('e000000000000001', 'left', { uncertain: { state: 'outcome-unknown', since: null } }),
      // Delivered to its launcher 20 s ago: the tail of AT WORK, counted nowhere.
      merc('g000000000000001', 'paid', { finishedAt: T - 30_000, receipt: { state: 'delivered', at: T - 20_000 } }),
      // Delivered two minutes ago: filed, drawn nowhere.
      merc('g000000000000002', 'paid', { finishedAt: T - 180_000, receipt: { state: 'delivered', at: T - 120_000 } }),
      // Ended two days ago, never collected: filed.
      merc('g000000000000003', 'left', { finishedAt: T - 48 * 3_600_000, outcome: { state: 'failed', at: T - 48 * 3_600_000 } }),
    ],
    [
      shellCamp([merc('shellrun1', 'working'), merc('shelldone', 'paid'), merc('shellstop', 'left')]),
      codexCamp([merc('codex-job-1', 'working'), merc('codex-job-2', 'paid')]),
    ],
  ]

  it('a mixed board: each section is its rows, and both equal the tally the card reads', () => {
    const [mercs, camps] = mixed()
    const html = draw(mercs, camps)
    const s = sections(html)
    expect(s.map((x) => x.word)).toEqual(['NEEDS YOU', 'AT WORK'])
    for (const x of s) expect(x.count, x.word).toBe(x.rows)
    const by = Object.fromEntries(s.map((x) => [x.word, x]))
    // AT WORK: the working helper, the idle teammate, the running shell, the running Codex job.
    expect(by['AT WORK']!.count).toBe(4)
    expect(by['AT WORK']!.tail).toBe(1)
    // NEEDS YOU: every fresh ending nobody collected, each attempt its own row: the failed helper, 7 done,
    // 2 helpers under them, the uncertain one, the done and the stopped shell, the done Codex job.
    expect(by['NEEDS YOU']!.count).toBe(14)
    const t = tally(mercs, camps)
    expect(head(html)).toEqual({ atWork: t.atWork, needs: t.attention })
    expect([t.atWork, t.attention]).toEqual([by['AT WORK']!.count, by['NEEDS YOU']!.count])
    expect(html).not.toContain('g000000000000002')
    expect(html).not.toContain('g000000000000003')
    expect(html).not.toContain('·')
  })

  // 2026-12-21: no ALL | AT WORK switch, no DONE or HISTORY section, no per-pane title with OUT and DONE.
  it('draws no DONE, HISTORY, OLDER or OUT/DONE title', () => {
    const [mercs, camps] = mixed()
    const html = draw(mercs, camps)
    expect(html).not.toMatch(/>DONE<\/span><span class="q(?:sec|group)-n"/)
    expect(html).not.toContain('>HISTORY<')
    expect(html).not.toMatch(/\d+ OLDER/)
    expect(html).not.toContain('qgroup-out')
    expect(html).not.toContain('rail-switch')
  })

  it('a finished parent with a helper still at work: the helper AT WORK, the parent its own row under NEEDS YOU', () => {
    const mercs = [merc('f000000000000001', 'paid'), merc('f000000000000002', 'working', { parentKey: 'f000000000000001' })]
    const html = draw(mercs)
    expect(sections(html).map((x) => [x.word, x.count])).toEqual([['NEEDS YOU', 1], ['AT WORK', 1]])
    expect(head(html)).toEqual({ atWork: 1, needs: 1 })
    const t = tally(mercs)
    expect([t.atWork, t.attention]).toEqual([1, 1])
  })
})

/**
 * THE RAIL DRAWS EVERY ROW IT COUNTS, IN BOTH MODES. Under AT WORK a camp's own filter dropped an unread
 * STOPPED Claude job that the journal placed under NEEDS ATTENTION; a working
 * helper kept the pane on the list, the journal drew the stopped row,
 * and its camp's lookup was not there: the rail threw. Now every row's kind
 * is looked up among all the pane's camps, and what AT WORK shows is what the
 * journal's sections hold.
 *
 * Proved broadly: every demo scene state, and generated row mixes (each state
 * alone and all mixed, in the pane's own list and in camps, including a camp
 * with only finished rows, only held rows, or none) under ALL and AT WORK.
 * Fails on any throw, or on a section whose number is not the rows drawn under it.
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'
import { DEMO_PANES } from '../src/main/demo'
import { questStatePanes } from '../src/main/demoQuests'

const T = Date.parse('2026-12-11T12:00:00Z')
const MIN = 60_000

/** One merc in every state a row can be drawn in. */
const STATES: Record<string, Partial<Mercenary> & { state: Mercenary['state'] }> = {
  starting: { state: 'joined' },
  working: { state: 'working', currentTool: 'Bash' },
  waiting: { state: 'working', hasReport: true, outcome: { state: 'waiting', at: T - MIN } },
  idle: { state: 'working', hasReport: true, outcome: { state: 'idle', at: T - 2 * MIN } },
  held: { state: 'working', checkedAt: T - 5 * MIN },
  unconfirmed: { state: 'working', checkedAt: T - 5 * MIN, unconfirmed: true },
  heldNoTime: { state: 'working', checkedAt: null },
  done: { state: 'paid', finishedAt: T - 3 * MIN },
  doneSeen: { state: 'paid', finishedAt: T - 3 * MIN, read: true },
  failed: { state: 'left', finishedAt: T - 4 * MIN, outcome: { state: 'failed', at: T - 4 * MIN } },
  killed: { state: 'left', finishedAt: T - 4 * MIN, outcome: { state: 'killed', at: T - 4 * MIN } },
  stopped: { state: 'left', finishedAt: T - 4 * MIN, outcome: { state: 'stopped', at: T - 4 * MIN } },
  stoppedNoTime: { state: 'left', finishedAt: null, outcome: { state: 'stopped', at: null } },
  stoppedSeen: { state: 'left', finishedAt: T - 4 * MIN, read: true, outcome: { state: 'stopped', at: T - 4 * MIN } },
  turnLimit: { state: 'paid', finishedAt: T - 6 * MIN, outcome: { state: 'turn-limit', at: T - 6 * MIN } },
  endedUnknown: { state: 'paid', finishedAt: T - 6 * MIN, outcome: { state: 'ended-unknown', at: null } },
  quit: { state: 'left', finishedAt: T - 9 * MIN, stopped: { at: T - 9 * MIN, by: 'harNES' } },
  sessionEnded: { state: 'left', finishedAt: null, stopped: { at: T - 9 * MIN, by: 'session' } },
  lost: { state: 'left', finishedAt: T - 20 * MIN, uncertain: { state: 'lost-contact', since: T - 20 * MIN } },
  lostSeen: { state: 'left', finishedAt: T - 20 * MIN, read: true, uncertain: { state: 'lost-contact', since: T - 20 * MIN } },
  outcomeUnknown: { state: 'left', finishedAt: null, uncertain: { state: 'outcome-unknown', since: null } },
  detached: { state: 'left', finishedAt: T - 30 * MIN, owner: { state: 'detached', label: 'P3 OLD' } },
  ownerUnknown: { state: 'left', finishedAt: T - 30 * MIN, owner: { state: 'unknown', label: 'P4 GUESS' } },
}
const ONLY_FINISHED = ['done', 'doneSeen', 'endedUnknown']
const ONLY_HELD = ['held', 'unconfirmed', 'heldNoTime']

const merc = (id: string, name: string, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, currentTool: null, tokens: 0, hasReport: true,
  finishedAt: null, startedAt: T - 30 * MIN, parentKey: null, ...STATES[name]!, ...over,
})

/** A camp whose own filter is narrower than the journal (as hired's Claude jobs' is: only needs-input or failed). */
const camp = (key: string, mercs: Mercenary[], over: Partial<QuestCamp> = {}): QuestCamp => ({
  key, title: key.toUpperCase(), agentId: key === 'cx' ? 'codex' : 'claude', mercs, report: async () => null,
  stalled: (m) => m.outcome?.state === 'failed', ...over,
})
const shellCamp = (mercs: Mercenary[]): QuestCamp => ({
  key: 'shells', title: 'SHELLS', mercs, counts: false, holds: () => true, report: async () => null, stalled: (m) => m.state === 'left',
  utility: { mark: () => null, tag: 'SHELL', action: 'OUTPUT', labels: { asked: 'RAN', answered: 'OUTPUT', whole: 'ALL', reveal: 'SHOW', none: 'none' } },
})

interface Board { sessions: Session[]; camps: Record<string, QuestCamp[]> }
const sessionOf = (id: string, slot: number, mercs: Mercenary[], over: Partial<Session> = {}) =>
  ({ id, slot, title: `PANE ${slot}`, agentId: 'claude', mercs, ...over }) as unknown as Session

function draw(b: Board, id: string, mode: 'all' | 'active'): string {
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: b.sessions, activeId: id, mode, followActive: true, camps: (sid: string) => b.camps[sid] ?? [],
    onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T,
  } as never))
}

/**
 * Each section drawn (2026-12-21, the always-active log: NEEDS YOU, AT WORK, a board window): its number and
 * the rows it counts (every card; AT WORK's last-minute tail of delivered endings is drawn and counted nowhere).
 */
function sections(html: string): Array<{ word: string; count: number; rows: number }> {
  const out: Array<{ word: string; count: number; rows: number }> = []
  for (const part of html.split(/<div class="qgroup (?=q(?:needs|work|orphan)")/).slice(1)) {
    const head = /<span class="qsec-word"[^>]*>(?:<span[^>]*><\/span>)?([^<]+)<\/span>(?:<span class="qgroup-n">(\d+)<\/span>)?/.exec(part)
    const rows = part.split(' data-quest="').slice(1).filter((c) => !/^[^"]*" class="[^"]*q-std-just-ended/.test(c)).length
    out.push({ word: head?.[1] ?? '(only)', count: head ? Number(head[2] ?? 0) : -1, rows })
  }
  return out
}

/** Draw every pane in both modes: no throw, and every section's number is the rows drawn under it. */
function checkBoard(b: Board, what: string): void {
  for (const s of b.sessions) {
    for (const mode of ['all', 'active'] as const) {
      let html = ''
      expect(() => { html = draw(b, s.id, mode) }, `${what} ${s.id} ${mode}: drawn`).not.toThrow()
      for (const x of sections(html)) if (x.count >= 0) expect(x.count, `${what} ${s.id} ${mode} ${x.word}`).toBe(x.rows)
    }
  }
}

describe('the AT WORK filter and the journal agree', () => {
  it('a working helper and an unread STOPPED Claude job its camp does not call stalled: drawn under NEEDS YOU, no throw', () => {
    const b: Board = {
      sessions: [sessionOf('p23', 23, [merc('h1', 'working')])],
      camps: { p23: [camp('cj', [merc('claude-job:7178d1da', 'stopped')])] },
    }
    checkBoard(b, 'P23')
    const html = draw(b, 'p23', 'active')
    expect(html).toContain('! NEEDS YOU')
    expect(sections(html).map((x) => [x.word, x.count])).toEqual([['! NEEDS YOU', 1], ['AT WORK', 1]])
    expect(html).toContain('data-quest="')
    expect((html.match(/ data-quest="/g) ?? []).length).toBe(2)
  })

  it('every demo scene state, in both modes', () => {
    const panes = questStatePanes(DEMO_PANES, T)
    const sessions = panes.map((p, i) => sessionOf(`demo-${i + 1}`, i + 1, p.mercs ?? [], { readingHistory: (p as { readingHistory?: boolean }).readingHistory === true }))
    checkBoard({ sessions, camps: {} }, 'demo')
    // And with each scene's rows given again as a camp's.
    const camps = Object.fromEntries(panes.map((p, i) => [`demo-${i + 1}`, [camp('cx', (p.mercs ?? []).map((m) => ({ ...m, agentId: `cx-${m.agentId}`, parentKey: null })))]]))
    checkBoard({ sessions, camps }, 'demo as camps')
  })

  it('each state alone, in the pane\'s own list, in a camp, and in a camp beside a working helper', () => {
    for (const name of Object.keys(STATES)) {
      checkBoard({ sessions: [sessionOf('p1', 1, [merc('a1', name)])], camps: {} }, `own ${name}`)
      checkBoard({ sessions: [sessionOf('p1', 1, [])], camps: { p1: [camp('cx', [merc('j1', name)])] } }, `camp ${name}`)
      checkBoard({ sessions: [sessionOf('p1', 1, [merc('h1', 'working')])], camps: { p1: [camp('cj', [merc('j1', name)]), shellCamp([merc('s1', name)])] } }, `beside ${name}`)
    }
  })

  it('every state mixed, with a camp of only finished rows, one of only held rows and one with none (a total only)', () => {
    const names = Object.keys(STATES)
    const own = [...names.map((n, i) => merc(`a${i}`, n)), merc('kid-0000000000000001', 'working', { parentKey: 'a5' }), merc('kid-0000000000000002', 'done', { parentKey: 'a7' })]
    const b: Board = {
      sessions: [sessionOf('p1', 1, own), sessionOf('p2', 2, []), sessionOf('p3', 3, [merc('h', 'working')])],
      camps: {
        p1: [
          camp('cx', names.map((n, i) => merc(`j${i}`, n)), { total: { count: 40, complete: true } }),
          camp('cj', ONLY_FINISHED.map((n, i) => merc(`f${i}`, n))),
          camp('hd', ONLY_HELD.map((n, i) => merc(`h${i}`, n))),
          camp('none', [], { total: { count: 3, complete: true } }),
          shellCamp(names.map((n, i) => merc(`s${i}`, n))),
        ],
        p2: [camp('cj', ONLY_FINISHED.map((n, i) => merc(`f${i}`, n))), camp('none', [], { total: { count: 3, complete: false } })],
        p3: [camp('hd', ONLY_HELD.map((n, i) => merc(`h${i}`, n))), camp('cj', ['stopped', 'killed', 'lost'].map((n, i) => merc(`x${i}`, n)))],
      },
    }
    checkBoard(b, 'mixed')
  })
})

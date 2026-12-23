/**
 * ONE MERC-COUNT RULE, EVERYWHERE, from one fixture.
 *
 * One pane with Claude subagents (running, starting, done, a done one with a
 * helper still at work, a done one with a done helper, one whose record is
 * gone), Codex jobs (running, done, stalled) and background shells (one
 * running, one stopped). Every count the board shows for it is drawn and read
 * back: the card's counter and its tooltip, the band's done line and its
 * tooltip, the quest panel's title, headings and legend, the top bar's MERCS
 * and the collapsed quest log tab.
 *
 *   AT WORK (OUT) = running now, helpers included, Claude and Codex.
 *   DONE = every merc in the quest log's DONE part, helpers folded under a row
 *          included; stalled jobs and shells are neither.
 *
 * Here: OUT 4 (c1, h2, c5, job-1), DONE 6 (c3, h3, c4, c6 gone, job-2, job-3).
 * c2 is finished but its helper h2 still works, so c2 and its done helper h1
 * sit under AT WORK and are not DONE yet. Lives with the hired feature, whose
 * camp it uses; it goes when the feature does.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { EMPTY_HUD, computeHud, hudWithTally } from '@core/hud'
import { agentKey, mercTally, mercWork } from '@core/subagents'
import { busyReason } from '@core/eject'
import { evaluateStatuses, paneWork } from '../../../main/status'
import { log } from '../../../main/log'
import { makePane } from '../../../../test/helpers/pane'
import { PartyRail } from '../../../renderer/components/PartyRail'
import { QuestRail, paneMercLists } from '../../../renderer/components/QuestRail'
import { RailTab } from '../../../renderer/components/RailTab'
import type { QuestCamp } from '../../../renderer/feature'
import type { Mercenary, Session } from '@shared/types'
import { hiredRenderer } from '../renderer'
import { hiredWorkList, type HiredJob, type HiredView } from '../core'

const NOW = Date.now()
const id = (n: number) => `a${String(n).padStart(15, '0')}`
const merc = (n: number, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id(n), label: `Quest ${n}`, agentType: 'general-purpose', model: 'claude-sonnet-5', state, currentTool: null,
  tokens: 0, hasReport: state === 'paid', finishedAt: state === 'paid' || state === 'left' ? NOW - n * 60_000 : null,
  startedAt: NOW - 30 * 60_000, parentKey: null, ...over,
})
const under = (n: number) => ({ parentKey: agentKey(id(n)) })

const OWN: Mercenary[] = [
  merc(1, 'working', { tokens: 41_000 }),
  merc(2, 'paid', { tokens: 12_000 }),
  merc(21, 'paid', { tokens: 3_000, ...under(2) }),
  merc(22, 'working', { tokens: 9_000, ...under(2) }),
  merc(3, 'paid', { tokens: 20_000 }),
  merc(31, 'paid', { tokens: 5_000, ...under(3) }),
  merc(4, 'paid', { tokens: 7_000 }),
  merc(5, 'joined'),
  merc(6, 'left', { tokens: 1_000 }),
]
const job = (n: number, state: HiredJob['state']): HiredJob => ({
  id: `job-${n}`, paneId: 'p19', route: 'output', task: `Job ${n}`, prompt: null, state,
  startedAt: NOW - 20 * 60_000, finishedAt: state === 'working' ? null : NOW - n * 60_000,
  lastCommand: null, answer: null, model: 'gpt-6.2-sol', effort: 'medium', provider: 'openai', file: '',
})
const JOBS: HiredView = { p19: [job(1, 'working'), job(2, 'done'), job(3, 'done'), job(4, 'lost-contact')] }

const pane = (over: Partial<Session> = {}): Session => ({
  id: 'p19', slot: 19, title: 'glowworms', aiTitle: null, cwd: '/p/glowworms', projectSlug: '-p-glowworms', model: 'claude-opus-5-5',
  status: 'working', needsReason: null, context: null, mercs: OWN, peek: null, contested: false, railPinned: false, label: null,
  lastPromptAt: NOW - 60_000, configDir: null, agentId: 'claude', kind: 'agent', ports: [], ...over,
}) as Session
const OTHER = pane({ id: 'p4', slot: 4, title: 'moonbeam', mercs: [merc(7, 'working'), merc(8, 'working'), merc(9, 'paid')] })

/** The shells camp, as the shells feature hands it: not mercs, never counted. */
const shells: QuestCamp = {
  key: 'shells', title: 'SHELLS', counts: false,
  mercs: [merc(90, 'working', { label: 'npm run dev' }), merc(91, 'left', { label: 'npm test' })],
  stalled: (m) => m.state !== 'working',
  utility: {
    mark: () => null, tag: 'SHELL', action: 'OUTPUT',
    labels: { asked: 'COMMAND', answered: 'OUTPUT', whole: 'WHOLE COMMAND', reveal: 'SHOW FILE', none: '' },
  },
  report: async () => null,
}

// The hired feature as the window has it, and the camps as App gathers them.
// Round 8: with the pane's complete total, as main states it (IN ALL is said only on one).
const ui = hiredRenderer.useFeature({ snap: { features: { hired: { jobs: JOBS, totals: { p19: { count: 4, complete: true } } } } } as never, activeSession: null })
const camps = (paneId: string): QuestCamp[] => [...(ui.questCamps?.(paneId) ?? []), ...(paneId === 'p19' ? [shells] : [])]
// What App does: one tally per pane, from the pane's own mercs and its camps.
const SESSIONS = [pane(), OTHER]
const tallyOf = (paneId: string) => mercTally(paneMercLists(SESSIONS.find((s) => s.id === paneId)!, camps(paneId)))

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

function rail(activeId: string | null, over: Partial<Session> = {}) {
  const noop = () => {}
  return renderToStaticMarkup(createElement(PartyRail, {
    sessions: [pane(over)], activeId, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: { ...DEFAULT_SETTINGS, bandMode: 'active' }, systemId: 'nes-01',
    tally: tallyOf, bandLines: ui.bandLines,
  } as never))
}
function quests(mode: 'all' | 'active', over: Partial<Session> = {}) {
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: [pane(over)], activeId: 'p19', mode, onSetting: () => {}, onOpenReport: async () => null,
    onRevealReport: () => {}, onClear: () => {}, camps,
  }))
}

describe('one merc-count rule, everywhere', () => {
  const t = tallyOf('p19')

  it('the tally: 4 at work, 6 done, 33K tokens from the Claude ones', () => {
    expect(t.out).toBe(4)
    expect(t.done).toBe(6)
    expect(t.doneBy).toEqual([{ name: 'CLAUDE', n: 4, tokens: 33_000 }, { name: 'CODEX', n: 2, tokens: 0 }])
    expect(t.doneTokens).toBe(33_000)
  })

  it('the card counter is AT WORK, its tooltip adds DONE', () => {
    const html = rail(null)
    expect(html).toMatch(/<span class="merc-chip pcard-mercs" title="4 mercs at work\u20036\u00a0done"><svg[^]*?<\/svg>4<\/span>/)
  })

  it('on stage, with the band open, the counter steps aside: the band lists every one at work', () => {
    const html = rail('p19')
    expect(html).not.toContain('pcard-mercs')
    // Its own three running mercs as rows, the running Codex job as its line.
    expect(html.match(/class="merc working|class="merc joined/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(html).toContain('<span class="run-sq" aria-hidden="true"></span>codex')
  })

  it('the band done line counts what the quest panel DONE counts, Codex included; tokens are the Claude ones', () => {
    const html = rail('p19')
    expect(html).toContain('title="6 done: 4 Claude, 2 Codex. 33K tokens is the Claude ones; the Codex ones report none. Show them in the quest log.">6 done\u200333K TOK ▸</button>')
  })

  // 2026-12-21 (the always-active log): no OUT/DONE title, no DONE heading, no legend. The head's two
  // counts and each section's number are the rows drawn, and the same tally the party card reads.
  const cardsIn = (html: string, cls: string) => {
    const at = html.indexOf(`class="qgroup ${cls}"`)
    if (at < 0) return 0
    const next = html.indexOf('class="qgroup ', at + 10)
    return html.slice(at, next < 0 ? undefined : next).split(' data-quest="').slice(1).filter((c) => !/^[^"]*" class="[^"]*q-std-(?:just-ended|uncollected)/.test(c)).length
  }
  it('the quest log head: at work and NEEDS YOU, the tally\'s numbers and the rows drawn', () => {
    const html = quests('all')
    const work = Number(/title="(\d+) at work"><span class="run-sq" aria-hidden="true"><\/span>(\d+)</.exec(html)?.[2] ?? -1)
    const needs = Number(/title="\d+ needs? you">!(\d+)</.exec(html)?.[1] ?? -1)
    expect(work).toBe(t.atWork)
    expect(needs).toBe(t.attention)
    expect(cardsIn(html, 'qwork')).toBe(t.atWork)
    expect(cardsIn(html, 'qneeds')).toBe(t.attention)
    // AT WORK draws Quest 1, Quest 5, Quest 22 (on its own: its parent Quest 2 has finished), Job 1 and npm run dev.
    expect(t.atWork).toBe(5)
  })

  it('its card not WORKING: what ended uncollected needs you, the tally and the rows alike', () => {
    const idle = mercTally(paneMercLists(pane({ status: 'idle' }), camps('p19')))
    const html = quests('all', { status: 'idle' })
    expect(idle.attention).toBeGreaterThan(0)
    expect(cardsIn(html, 'qneeds')).toBe(idle.attention)
    expect(t.attention).toBe(0)
  })

  it('each section\'s number is its rows, commands included', () => {
    const html = quests('all', { status: 'idle' })
    const n = (cls: string) => Number(new RegExp(`class="qgroup ${cls}"[^]*?<span class="qgroup-n">(\\d+)</span>`).exec(html)?.[1] ?? 0)
    expect(n('qwork')).toBe(cardsIn(html, 'qwork'))
    expect(n('qneeds')).toBe(cardsIn(html, 'qneeds'))
  })

  it('draws no legend: no kind totals, no IN ALL, no RECORDED', () => {
    const html = quests('all')
    expect(html).not.toContain('qgroup-sum')
    expect(html).not.toMatch(/IN ALL|RECORDED/)
  })

  it('the top bar MERCS is the sum of every pane AT WORK, and the collapsed quest log tab says the same', () => {
    const hud = hudWithTally({ ...EMPTY_HUD, mercs: 999 }, SESSIONS, tallyOf)
    expect(tallyOf('p4').out).toBe(2)
    expect(hud.mercs).toBe(6)
    const tab = renderToStaticMarkup(createElement(RailTab, { side: 'quest', count: hud.mercs, onOpen: () => {} }))
    expect(tab).toContain('title="Show the quest log (⌘J): 6 mercs at work"')
    expect(tab).toContain('<span class="rail-tab-slot" aria-hidden="true">6</span>')
  })
})

/**
 * AND EVERY OTHER CONSUMER OF THE COUNT: main's status, the HUD
 * as main builds it, the card's "Turn finished" tooltip and EJECT's guard read
 * the same function (core/subagents mercWork) on the same lists. Main's lists
 * are the pane's own mercs and each feature's workLists: the hired camp's is
 * hiredWorkList, the very list its window camp draws; the shells list is the
 * camp's, as the shells feature hands both sides (shellWorkList). The keep-alive
 * reads host.work, which is main's paneWork (see the warm feature's tests).
 */
describe('one work count, main and window alike', () => {
  const shellsList = { kind: 'shells', counts: false as const, mercs: shells.mercs }
  const main = paneWork({ lastReading: { mercs: OWN } as never }, [hiredWorkList(JOBS['p19']!), shellsList])
  const t = tallyOf('p19')

  it('main counts what the window counts: 4 mercs at work, 1 shell, 5 busy', () => {
    expect(main).toMatchObject({ out: 4, commands: 1, busy: 5 })
    expect({ out: t.out, commands: t.commands, busy: t.busy }).toEqual({ out: main.out, commands: main.commands, busy: main.busy })
  })

  it('main\'s status holds WORKING on it after the turn ends, and stores the same count', () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => {})
    const p = makePane({ id: 'p19', seenAt: 0, triaged: { status: 'working', needsReason: null }, lastReading: { mercs: OWN } as never })
    evaluateStatuses({ panes: [p], isVisible: () => false, focused: () => false, alert: () => {}, work: (x) => paneWork(x, [hiredWorkList(JOBS['p19']!), shellsList]) }, 10_000)
    expect(p.triaged.status).toBe('working')
    expect(p.agent.status).not.toBe('working')
    expect(p.work).toEqual(main)
    info.mockRestore()
  })

  it('the HUD as main builds it says what the window\'s top bar says', () => {
    const other = mercWork([{ kind: 'own', mercs: OTHER.mercs }])
    const fromMain = computeHud({ sessions: [pane({ work: main }), { ...OTHER, work: other }] })
    expect(fromMain.mercs).toBe(hudWithTally({ ...EMPTY_HUD }, SESSIONS, tallyOf).mercs)
  })

  it('the card\'s tooltip and EJECT\'s guard say the same numbers', () => {
    const html = rail(null, { status: 'working', agentStatus: 'needs-you' })
    expect(html).toContain('title="Turn finished.\u20034 mercs and 1 shell still working"')
    expect(busyReason('needs-you', mercWork(paneMercLists(pane(), camps('p19'))))).toBe('Its agent is idle; 4 mercs and 1 shell still working')
  })
})

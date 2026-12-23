/**
 * PACKAGE 6: PUBLICATION. One reconciled quest revision feeds the rows, every
 * count and every decision; CLEAR takes only the rows the log showed, on their
 * attempts; one completion cue only for a success seen live; the first read of
 * a pane's history says READING HISTORY; restored caps and context windows
 * claim nothing the evidence does not prove.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { createRevisions, isLiveSuccess } from '../src/main/revision'
import { QuestRail, sweepPicks, READING_HISTORY } from '../src/renderer/components/QuestRail'
import { detectPartyEvents } from '../src/core/animation'
import { mercTally, mercWork, isInterimNotice, noticesInEnvelope, helperVerdict, seenOnSight, mercWord, questJournal, QUEST_DONE_SHOWN } from '../src/core/subagents'
import { cleanPicks, newRecord, OWN_CAMP, recordMerc } from '../src/core/quests'
import { reconcileCaps } from '../src/core/layout'
import { ContextTracker, isWindowEvidence } from '../src/core/context'
import { QuestStore } from '../src/main/quests'
import { startFeatures } from '../src/main/features'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: state !== 'working', finishedAt: state === 'working' ? null : Date.now() - 60_000, startedAt: Date.now() - 600_000,
  parentKey: null, attempt: `tool:${id}`, ...over,
})

describe('one revision: rows, counts and decisions describe one set', () => {
  function board() {
    const state = {
      own: [merc('h1', 'working'), merc('h2', 'paid')] as Mercenary[],
      jobs: [merc('j1', 'working')] as Mercenary[],
      settled: true,
      reading: false,
    }
    const revisions = createRevisions({
      panes: () => [{ id: 'p1', mercs: state.own }],
      lists: () => [{ kind: 'hired', mercs: state.jobs }],
      reading: () => state.reading,
      features: () => ({ hired: { jobs: state.jobs.map((m) => m.agentId) } }),
      settled: () => state.settled,
      now: () => 1,
    })
    return { state, revisions }
  }

  it('the features\' snapshot and the counts are taken in the same instant, and numbered', () => {
    const { state, revisions } = board()
    const a = revisions.publish()
    expect(a.n).toBe(1)
    expect(a.panes.get('p1')!.work).toEqual(mercWork([{ kind: 'own', mercs: state.own }, { kind: 'hired', mercs: state.jobs }]))
    expect(a.features).toEqual({ hired: { jobs: ['j1'] } })
    // The state moves; until the next publish everything still reads revision 1.
    state.jobs = [merc('j1', 'working'), merc('j2', 'working')]
    expect(revisions.work('p1').out).toBe(2)
    expect(revisions.current().n).toBe(1)
    const b = revisions.publish()
    expect([b.n, revisions.work('p1').out, (b.features['hired'] as { jobs: string[] }).jobs]).toEqual([2, 3, ['j1', 'j2']])
  })

  it('the window\'s tally over the published rows equals main\'s work for that revision', () => {
    const { revisions } = board()
    const rev = revisions.publish()
    const lists = rev.panes.get('p1')!.lists
    expect(mercTally(lists).out).toBe(rev.panes.get('p1')!.work.out)
  })

  it('a completion is news only when seen at work and then DONE, live', () => {
    const { state, revisions } = board()
    // RESTORE: not settled yet. What finishes now is not news.
    state.settled = false
    revisions.publish()
    state.own = [merc('h1', 'paid'), merc('h2', 'paid')]
    revisions.publish()
    expect(revisions.takeSuccesses('p1')).toBe(0)
    // Settled, but the history is still being read: still a baseline.
    state.settled = true
    state.reading = true
    state.own = [merc('h3', 'working')]
    revisions.publish()
    state.own = [merc('h3', 'paid')]
    revisions.publish()
    expect(revisions.takeSuccesses('p1')).toBe(0)
    // Live: the first live revision is the baseline, the next can carry news.
    state.reading = false
    state.own = [merc('h4', 'working'), merc('h5', 'working'), merc('h6', 'working')]
    revisions.publish()
    state.own = [
      merc('h4', 'paid'),
      // Lost contact and an end not on record are not successes.
      merc('h5', 'left', { uncertain: { state: 'lost-contact', since: 1 } }),
      merc('h6', 'paid', { outcome: { state: 'ended-unknown', at: 1 } }),
    ]
    revisions.publish()
    expect(revisions.takeSuccesses('p1')).toBe(1)
    // Taken once.
    expect(revisions.takeSuccesses('p1')).toBe(0)
  })

  it('DONE found in history (never seen at work) is not a success', () => {
    const { state, revisions } = board()
    revisions.publish()
    state.own = [...state.own, merc('old', 'paid')]
    revisions.publish()
    expect(revisions.takeSuccesses('p1')).toBe(0)
    expect(isLiveSuccess(merc('x', 'paid', { uncertain: { state: 'outcome-unknown', since: null } }))).toBe(false)
  })
})

describe('delayed restore: no animation for history', () => {
  const s = (over: Partial<Session>): Session => ({ id: 'p', status: 'idle', mercs: [], ...over }) as unknown as Session
  it('a pane whose history is still being read animates nothing', () => {
    const prev = [s({ readingHistory: true })]
    const next = [s({ readingHistory: true, mercs: [merc('a', 'working'), merc('b', 'paid')] })]
    expect(detectPartyEvents(prev, next)).toEqual([])
  })
  it('a finished row appearing late is not a hire; an end not on record collects nothing', () => {
    expect(detectPartyEvents([s({})], [s({ mercs: [merc('b', 'paid')] })])).toEqual([])
    expect(detectPartyEvents([s({ mercs: [merc('c', 'working')] })], [s({ mercs: [merc('c', 'paid', { outcome: { state: 'ended-unknown', at: 1 } })] })])).toEqual([])
    expect(detectPartyEvents([s({ mercs: [merc('c', 'working')] })], [s({ mercs: [merc('c', 'paid')] })])).toEqual([{ kind: 'merc-paid', sessionId: 'p', agentId: 'c' }])
  })
})

describe('CLEAR takes the displayed eligible attempts', () => {
  it('mixed child states: the finished parent and its finished helper, never the one at work', () => {
    const parent = merc('p0', 'left', { outcome: { state: 'failed', at: 1 } })
    const kids = [merc('k1', 'paid', { parentKey: 'p0' }), merc('k2', 'working', { parentKey: 'p0' }), merc('k3', 'working', { parentKey: 'p0', outcome: { state: 'idle', at: 1 } })]
    const picks = sweepPicks('pane', [{ kind: OWN_CAMP, merc: parent, children: kids }])
    expect(picks).toEqual([
      { pane: 'pane', camp: OWN_CAMP, id: 'p0', attempt: 'tool:p0' },
      { pane: 'pane', camp: OWN_CAMP, id: 'k1', attempt: 'tool:k1' },
    ])
  })

  const sess = (mercs: Mercenary[]) => ({ id: 's', slot: 2, title: 'site', agentId: 'claude', mercs }) as unknown as Session
  /** The CLEAR the log draws, and how many rows it says it takes. */
  function clearOf(mode: 'all' | 'active', only?: string, more: Mercenary[] = []): string | null {
    const html = renderToStaticMarkup(createElement(QuestRail, {
      sessions: [sess([merc('done1', 'paid'), merc('fail1', 'left', { outcome: { state: 'failed', at: Date.now() - 60_000 } }), merc('run1', 'working'), ...more])],
      activeId: 's', mode, onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
      camps: () => (only ? [{ key: 'hired', title: 'CODEX MERCS', agentId: 'codex', mercs: [merc('job1', 'paid')], report: async () => null }] : []),
    }))
    return / data-clear="(\d+)"/.exec(html)?.[1] ?? null
  }

  // 2026-12-21 (the always-active log): CLEAR sits on NEEDS YOU and takes its rows, never one at work.
  it('NEEDS YOU: the uncollected done row and the failure, nothing at work', () => {
    expect(clearOf('all')).toBe('2')
    // With a camp, its rows are the camp's own picks too.
    expect(clearOf('all', 'hired')).toBe('3')
  })

  it('a row that is not drawn (filed: opened, or a day old) is not cleared: CLEAR takes only what it shows', () => {
    const opened = merc('read1', 'paid', { read: true })
    const old = merc('old1', 'left', { finishedAt: Date.now() - 48 * 3600_000, outcome: { state: 'failed', at: Date.now() - 48 * 3600_000 } })
    expect(clearOf('active', undefined, [opened, old])).toBe('2')
    const shown = sweepPicks('s', [{ kind: OWN_CAMP, merc: merc('fail1', 'left', { outcome: { state: 'failed', at: 1 } }), children: [] }])
    expect(shown.map((p) => p.id)).toEqual(['fail1'])
  })

  it('picks over IPC are checked: anything not shaped like one is dropped', () => {
    expect(cleanPicks([{ pane: 'a', camp: 'c', id: 'x', attempt: 7 }, { pane: 1 }, null, 'x'])).toEqual([{ pane: 'a', camp: 'c', id: 'x', attempt: null }])
  })

  it('the store clears a frozen row only on the attempt it was shown at', () => {
    const q = new QuestStore()
    q.settle('old', [newRecord('helper', 'h1', { paneId: 'p', sessionId: 'old', state: 'done', attemptId: 'uuid:2', endedAt: 1 })], false)
    expect(q.clearPicked('p', new Set(['live']), [{ id: 'h1', attempt: 'uuid:1' }])).toBe(0)
    expect(q.clearPicked('p', new Set(['live']), [{ id: 'h1', attempt: 'uuid:2' }])).toBe(1)
    q.settle('old', [newRecord('helper', 'h2', { paneId: 'p', sessionId: 'old', state: 'working', attemptId: 'uuid:3' })], false)
    expect(q.clearPicked('p', new Set(['live']), [{ id: 'h2', attempt: 'uuid:3' }])).toBe(0)
  })
})

describe('helpers seen on sight: the shells\' rule', () => {
  it('a cut-off or lost one moves on; a real failure waits for its result', () => {
    expect(seenOnSight(merc('a', 'left', { stopped: { at: 1, by: 'harNES' } }))).toBe(true)
    expect(seenOnSight(merc('b', 'left', { uncertain: { state: 'lost-contact', since: 1 } }))).toBe(true)
    expect(seenOnSight(merc('c', 'left', { outcome: { state: 'failed', at: 1 } }))).toBe(false)
    expect(seenOnSight(merc('d', 'left', { stopped: { at: 1, by: 'session' }, read: true }))).toBe(false)
    expect(seenOnSight(merc('e', 'paid'))).toBe(false)
  })
  it('a record-only row carries its attempt, so seen and CLEAR name it', () => {
    const r = newRecord('helper', 'h', { state: 'lost-contact', attemptId: 'uuid:9', paneId: 'p', lastObservedAt: 5 })
    expect(recordMerc(r).attempt).toBe('uuid:9')
  })
})

describe('the interim notice: completed, but still waiting on its own work', () => {
  const env = (extra: string, result = 'x') => `<task-notification>\n<task-id>a48edcf34071e6ef1</task-id>\n<status>completed</status>\n${extra}\n<result>${result}</result>\n</task-notification>`
  it('reads Claude Code\'s note, never the helper\'s quoted result', () => {
    expect(isInterimNotice(env('<note>This agent stopped with background work of its own still running. It may resume.</note>'))).toBe(true)
    expect(isInterimNotice(env('<summary>Agent "x" is waiting on its own background work</summary>'))).toBe(true)
    expect(isInterimNotice(env('<summary>Agent "x" finished</summary>', 'This agent stopped with background work of its own still running'))).toBe(false)
    const [n] = noticesInEnvelope(env('<note>This agent stopped with background work of its own still running.</note>'), 5, 'enqueue')
    expect(n!.interim).toBe(true)
  })
  it('the verdict is WAITING, at work, busy and never DONE', () => {
    const [n] = noticesInEnvelope(env('<note>This agent stopped with background work of its own still running.</note>'), 5, 'enqueue')
    const v = helperVerdict({ teammate: false, hasOutput: true, activity: null, notice: n!, metaFinished: false, metaWrittenMs: null, lastWriteMs: 4, agentSince: 0 })
    expect(v.state).toBe('waiting')
    const m = merc('w', 'working', { outcome: { state: 'waiting', at: 5 } })
    expect(mercWord(m)).toBe('WAITING')
    expect(mercTally([{ kind: 'own', mercs: [m] }])).toMatchObject({ out: 1, done: 0 })
  })
})

describe('READING HISTORY and RECORDED', () => {
  const sess = (over: Partial<Session> = {}) => ({ id: 's', slot: 4, title: 'site', agentId: 'claude', mercs: [merc('d', 'paid')], ...over }) as unknown as Session
  const draw = (s: Session, camps: QuestCamp[] = []) => renderToStaticMarkup(createElement(QuestRail, {
    sessions: [s], activeId: 's', mode: 'all', onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, camps: () => camps,
  }))

  // 2026-12-21: no RECORDED or DONE count anywhere; the line names the pane it is about.
  it('while the first read is going: a plain line naming the pane, and no RECORDED or DONE count', () => {
    const html = draw(sess({ readingHistory: true }))
    expect(html).toContain(`<div class="qgroup-reading silk"`)
    expect(html).toContain(`P4 ${READING_HISTORY}</div>`)
    expect(html).not.toContain('RECORDED')
    expect(html).not.toContain('1 DONE')
    const done = draw(sess())
    expect(done).not.toContain(READING_HISTORY)
    expect(done).not.toContain('1 DONE')
  })

  it('a pane with nothing listed yet still shows that it is being read', () => {
    const html = draw(sess({ readingHistory: true, mercs: [] }))
    expect(html).toContain(READING_HISTORY)
  })

  it('the line is fixed: one height, no spinner, nothing scrolls or animates', () => {
    const css = readFileSync('src/renderer/styles.css', 'utf8')
    const rule = /\.qgroup-reading \{([^}]*)\}/.exec(css)?.[1] ?? ''
    expect(rule).toContain('height: 24px')
    expect(rule).toContain('white-space: nowrap')
    expect(rule).toContain('overflow: hidden')
    expect(rule).not.toMatch(/animation|overflow-y|scroll/)
  })

  // 2026-12-21: the legend and its lifetime totals are gone; a camp with nothing at work or needing you draws nothing.
  it('a Codex camp with jobs on record but none in the last day draws no count, IN ALL or RECORDED', () => {
    const camp: QuestCamp = { key: 'hired', title: 'CODEX MERCS', agentId: 'codex', mercs: [], total: { count: 11, complete: true }, report: async () => null }
    const html = draw(sess(), [camp])
    expect(html).not.toContain('CODEX 11')
    expect(html).not.toMatch(/IN ALL|RECORDED/)
  })

  // 2026-12-21: nothing pages (no DONE, no OLDER). NEEDS YOU draws every row; the list scrolls, nothing is hidden.
  it('every row that needs you is drawn: no OLDER fold; the reading line never scrolls', () => {
    const many = Array.from({ length: QUEST_DONE_SHOWN + 4 }, (_, i) => merc(`d${i}`, 'paid'))
    const html = draw(sess({ mercs: many }))
    expect((html.match(/class="qcard q-paid/g) ?? []).length).toBe(QUEST_DONE_SHOWN + 4)
    expect(html).not.toContain('OLDER')
    const css = readFileSync('src/renderer/styles.css', 'utf8')
    for (const sel of ['.qgroup-reading', '.ctx-unknown']) {
      const rule = new RegExp(`${sel.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[1] ?? ''
      expect(rule).not.toMatch(/overflow(-y)?: (auto|scroll)/)
    }
  })

  it('no middle dots anywhere in the new words', () => {
    expect(draw(sess({ readingHistory: true }))).not.toContain('·')
  })
})

describe('C1: pair caps follow the restored pair', () => {
  it('a shape {acceptInbound, guest} with no pair: dropped', () => {
    const derived = ['acceptInbound', 'guest', 'readOnly'] as const
    expect(reconcileCaps({ acceptInbound: true, guest: true }, { grouped: false, derived })).toBeUndefined()
    // Still in a pair: kept.
    expect(reconcileCaps({ acceptInbound: true, guest: true }, { grouped: true, caps: { acceptInbound: true, guest: true } })).toEqual({ acceptInbound: true, guest: true })
    // An independently configured capability stays.
    expect(reconcileCaps({ acceptInbound: true, extra: true } as never, { grouped: false, derived })).toEqual({ extra: true })
    // No feature claims them (Summons removed): left as saved.
    expect(reconcileCaps({ acceptInbound: true }, { grouped: false })).toEqual({ acceptInbound: true })
    // A board saved before panes carried caps: the feature's say.
    expect(reconcileCaps(undefined, { grouped: true, caps: { guest: true } })).toEqual({ guest: true })
  })

  it('every feature is asked: one that groups the pane answers, otherwise their pair-only caps are gathered', () => {
    const host = { panes: new Map(), board: {}, createSession: async () => {}, groups: () => [], markPrompt: () => {}, push: () => {}, settings: () => ({}) } as never
    const f = startFeatures([
      { key: 'a', start: () => ({ member: () => ({ grouped: false, derived: ['acceptInbound'] }) }) },
      { key: 'b', start: () => ({ member: (_s: unknown, id: string) => (id === 'in' ? { grouped: true, caps: { guest: true } } : { grouped: false, derived: ['guest'] }) }) },
    ], host)
    const layout = { features: {} } as never
    expect(f.member(layout, 'in')).toEqual({ grouped: true, caps: { guest: true } })
    expect(f.member(layout, 'out')).toEqual({ grouped: false, derived: ['acceptInbound', 'guest'] })
  })
})

describe('C2: a restored context reading claims no window it cannot prove', () => {
  it('a pane that ran past 800K: after a compact, a restored tail neither falls back to 200K nor claims 1M', () => {
    const t = new ContextTracker('claude-opus-5-5')
    t.seed({ maxObserved: 868_000, window: null })
    t.observeUsage({ input_tokens: 60_000 })
    expect(t.windowUnknown).toBe(true)
    expect(t.snapshot()!.windowUnknown).toBe(true)
    expect(t.evidence()).toEqual({ maxObserved: 868_000, window: null })
  })
  it('measured evidence draws the bar: a statusline, an auto-compact, a [1m] model, or the agent\'s own percentage', () => {
    const a = new ContextTracker()
    a.seed({ maxObserved: 868_000, window: 1_000_000 })
    expect(a.windowUnknown).toBe(false)
    a.observeUsage({ input_tokens: 500_000 })
    expect(a.snapshot()!.remainingPct).toBe(50)
    const b = new ContextTracker('claude-opus-5-5[1m]')
    b.observeUsage({ input_tokens: 400_000 })
    expect(b.windowUnknown).toBe(false)
    const c = new ContextTracker()
    c.observeUsage({ input_tokens: 400_000 })
    expect(c.windowUnknown).toBe(true)
    c.observeScreenPercent(40)
    expect(c.windowUnknown).toBe(false)
    const d = new ContextTracker()
    d.observeUsage({ input_tokens: 400_000 })
    d.observeStatusline(40, 1_000_000)
    expect(d.windowUnknown).toBe(false)
    const e = new ContextTracker()
    e.observeCompactBoundary({ trigger: 'auto', preTokens: 990_000, postTokens: 20_000 })
    expect([e.windowUnknown, e.contextWindow]).toEqual([false, 1_000_000])
  })
  it('under 200K with nothing more known it stays the usual estimate, and evidence round-trips', () => {
    const t = new ContextTracker()
    t.observeUsage({ input_tokens: 50_000 })
    expect(t.windowUnknown).toBe(false)
    expect(t.snapshot()!.inferred).toBe(true)
    expect(isWindowEvidence(t.evidence())).toBe(true)
    expect(isWindowEvidence({ maxObserved: -1, window: null })).toBe(false)
  })
})

describe('the DONE heading and the title count the same rows', () => {
  it('a run cut off at its turn limit is NEEDS ATTENTION until its result is opened, then history: never drawn under DONE', () => {
    const cut = merc('t1', 'paid', { hasReport: true, finishedAt: 5, outcome: { state: 'turn-limit', at: 5 } })
    const ok = merc('d1', 'paid', { hasReport: true, finishedAt: 4 })
    const j = questJournal([{ kind: 'own', mercs: [cut, ok] }])
    expect([j.stalled.length, j.done.length, j.history.length]).toEqual([1, 1, 0])
    expect(mercTally([{ kind: 'own', mercs: [cut, ok] }]).done).toBe(j.done.length)
    const opened = questJournal([{ kind: 'own', mercs: [{ ...cut, read: true }, ok] }])
    expect([opened.stalled.length, opened.done.length, opened.history.length]).toEqual([0, 1, 1])
  })
})

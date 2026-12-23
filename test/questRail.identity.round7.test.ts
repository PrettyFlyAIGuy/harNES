/**
 * ONE HELPER ROW, ONE IDENTITY.
 * Two sessions shown in one pane (a /clear, a retired session) can reuse a
 * helper id. Keyed by pane and id alone, opening RESULT on one showed the same
 * report under both rows, and CLEAR left the second pick out. The report, the
 * open state, seen and the picks are keyed by camp, account, session, native id
 * and attempt (questRowId).
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, SEEN_CHECK_MS, SEEN_DWELL_MS, SeenWatch, questFoldId, questRowId, questSessions, sweepPicks } from '../src/renderer/components/QuestRail'
import type { Mercenary, Session, Terminal } from '@shared/types'

const OLD = '72727272-0000-4000-8000-000000000001'
const CUR = '72727272-0000-4000-8000-000000000002'
const ID = 'a72000000000000a1'
const done = (session: string, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: ID, label: `Placeholder ${session.slice(-1)}`, agentType: null, model: null, state: 'paid', currentTool: null, tokens: 0,
  hasReport: true, finishedAt: Date.now() - 60 * 60_000, startedAt: Date.now() - 2 * 60 * 60_000, parentKey: null,
  session, profile: null, attempt: `tool:${session.slice(-1)}`, ...over,
} as Mercenary)

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

describe('two sessions in one pane sharing a helper id', () => {
  const rows = [done(OLD), done(CUR)]

  it('have two identities: by session, by account and by attempt', () => {
    expect(questRowId('own', rows[0]!)).not.toBe(questRowId('own', rows[1]!))
    expect(questRowId('own', done(CUR, { profile: '/acct' }))).not.toBe(questRowId('own', rows[1]!))
    expect(questRowId('own', done(CUR, { attempt: 'tool:other' }))).not.toBe(questRowId('own', rows[1]!))
    expect(questRowId('shells', rows[1]!)).not.toBe(questRowId('own', rows[1]!))
  })

  it('CLEAR takes both picks, each naming its own session and attempt', () => {
    const picks = sweepPicks('p1', rows.map((m) => ({ kind: 'own', merc: m, children: [] })))
    expect(picks.map((p) => [p.id, p.session, p.attempt])).toEqual([[ID, OLD, 'tool:1'], [ID, CUR, 'tool:2']])
  })

  it('seen is told for both', () => {
    const w = new SeenWatch()
    for (let t = 0; t <= SEEN_DWELL_MS; t += SEEN_CHECK_MS) w.show('p1', rows.map((m) => ({ camp: 'own', merc: m })), t)
    const seen = w.leave(SEEN_DWELL_MS)
    expect(seen.get('own')!.map((m) => m.session)).toEqual([OLD, CUR])
  })

  it('each row carries its own key, which its report and open state are held under', () => {
    const session = { id: 'p1', slot: 1, title: 'app', agentId: 'claude', mercs: rows } as unknown as Session
    const html = renderToStaticMarkup(createElement(QuestRail, {
      sessions: [session], activeId: 'p1', mode: 'all', onSetting: () => {}, onOpenReport: async () => null,
      onRevealReport: () => {}, onClear: () => {},
    }))
    const keys = [...html.matchAll(/data-quest="([^"]*)"/g)].map((m) => m[1])
    expect(keys).toHaveLength(2)
    expect(new Set(keys).size).toBe(2)
  })
})

describe('a parent\'s fold', () => {
  it('is its own per session and account', () => {
    expect(questFoldId('own', { session: OLD, profile: null }, 'k1')).not.toBe(questFoldId('own', { session: CUR, profile: null }, 'k1'))
    expect(questFoldId('own', { session: CUR, profile: '/acct' }, 'k1')).not.toBe(questFoldId('own', { session: CUR, profile: null }, 'k1'))
  })
})

describe('a terminal whose agent exited', () => {
  const term = (mercs?: Mercenary[]) => ({ id: 't1', slot: 4, title: 'site', kind: 'shell', cwd: '/w', railPinned: false, ports: [], status: 'idle', needsReason: null, ...(mercs ? { mercs } : {}) }) as unknown as Terminal

  it('is listed in the log under its own pane while it holds helpers, and not otherwise', () => {
    expect(questSessions([], [term()])).toEqual([])
    const listed = questSessions([], [term([done(OLD)])])
    expect(listed.map((s) => [s.id, s.mercs.length])).toEqual([['t1', 1]])
    const html = renderToStaticMarkup(createElement(QuestRail, {
      sessions: listed, activeId: 't1', mode: 'all', onSetting: () => {}, onOpenReport: async () => null,
      onRevealReport: () => {}, onClear: () => {},
    }))
    expect(html).toContain('Placeholder 1')
    expect(html).toMatch(/RESULT (<!-- -->)?▾/)
  })
})

/**
 * ROUND 10.
 *
 * 3. A helper was marked seen while hidden: with CODEX selected in the
 *    legend, the unread session-ended helper was fed to the seen tracker
 *    before the kind filter ran, and leaving the pane marked it. The tracker
 *    is now offered only rows actually drawn (kind filter, ALL / AT WORK, the
 *    DONE fold, a closed helper fold), then only those on screen in the log's
 *    own scrolling list (onScreen); a row that leaves the display before its
 *    dwell stops its clock.
 * 5. Views stated more than the records prove: the party band drew a held
 *    helper live (running square, a tool or "thinking"), and the empty rail
 *    under AT WORK said every quest had reported back over helpers whose
 *    outcomes are unknown.
 *
 * Also: the party click and the log's row lookup use one key (focusKey,
 * main's helperId), so a helper id with a name prefix opens its row.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, SEEN_CHECK_MS, SEEN_DWELL_MS, SeenWatch, focusKey, focusNames, onScreen } from '../src/renderer/components/QuestRail'
import { MercRow } from '../src/renderer/components/PartyRail'
import type { QuestCamp } from '../src/renderer/feature'
import { OWN_CAMP } from '../src/core/quests'
import { railBand } from '../src/core/subagents'
import type { Mercenary, Session } from '@shared/types'

const T = Date.now()
const merc = (id: string, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state: 'paid', currentTool: null, tokens: 0, hasReport: true,
  finishedAt: T - 60_000, startedAt: T - 600_000, parentKey: null, session: 's1', profile: null, attempt: `tool:${id}`, ...over,
})
/** A helper: its session ended, not looked at (seenOnSight). */
const ended = (id: string, over: Partial<Mercenary> = {}) => merc(id, { state: 'left', stopped: { at: T - 120_000, by: 'session' }, read: false, ...over })
const codex: QuestCamp = { key: 'hired', title: 'CODEX MERCS', agentId: 'codex', mercs: [merc('job1')], report: async () => null }
/** A camp that asks to be told what was seen (as the shells' camp does). */
const asking = (mercs: Mercenary[]): QuestCamp => ({ key: 'shells', title: 'SHELLS', mercs, seen: () => {}, report: async () => null, stalled: (m) => m.state === 'left' })

type Fed = ReadonlyArray<{ camp: string; merc: Mercenary; id: string }>
function fed(mercs: Mercenary[], camps: QuestCamp[], opts: { mode?: 'all' | 'active'; startKind?: Record<string, string>; activeId?: string | null } = {}) {
  let rows: Fed = []
  const html = renderToStaticMarkup(createElement(QuestRail, {
    sessions: [{ id: 'p23', slot: 23, title: 'P23', agentId: 'claude', mercs } as unknown as Session],
    activeId: opts.activeId === undefined ? 'p23' : opts.activeId, mode: opts.mode ?? 'all',
    camps: () => camps, onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
    onSeenRows: (r: Fed) => { rows = r },
    ...(opts.startKind ? { startKind: opts.startKind } : {}),
  } as never))
  const drawn = new Set([...html.matchAll(/data-quest="([^"]*)"/g)].map((m) => m[1]!.replace(/&quot;/g, '"')))
  return { rows, html, drawn }
}
const ids = (r: Fed) => r.map((x) => x.merc.agentId)

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

// 2026-12-21 (the always-active log; review: "sight-based seen marks are not dismissal"): the rail feeds the
// seen tracker nothing. A row leaves NEEDS YOU only when it is opened, dismissed, cleared, delivered or a day
// old, never by having been on screen. (Until then: only drawn rows were offered, round 10 item 3.)
describe('the seen tracker is offered nothing', () => {
  it('neither the session-ended helper nor any camp row is offered, though both are drawn', () => {
    const r = fed([ended('a47389725a9c14b83')], [codex, asking([merc('b1', { state: 'paid' })])])
    expect(r.html).toContain('Quest a47389725a9c14b83')
    expect(r.html).toContain('Quest b1')
    expect(r.rows).toEqual([])
  })

  it('no pane followed: nothing is offered', () => {
    expect(fed([ended('a5000000000000005')], [], { activeId: null }).rows).toEqual([])
  })

  it('a helper under a parent is drawn as its own row (nothing folds away)', () => {
    const parent = merc('a1000000000000001')
    const kid = merc('a2000000000000002', { parentKey: '1000000000000001' })
    const r = fed([], [asking([parent, kid])])
    expect(r.html).toContain('Quest a1000000000000001')
    expect(r.html).toContain('Quest a2000000000000002')
    expect(r.html).not.toContain('OLDER')
  })
})

describe('SeenWatch: a row that leaves the display stops its clock', () => {
  const row = (id: string) => ({ camp: OWN_CAMP, merc: ended(id) })
  it('one not on screen long enough is dropped, and starts again when it comes back', () => {
    const w = new SeenWatch()
    w.show('p23', [row('a1')], 0)
    w.show('p23', [], 1000)
    w.show('p23', [row('a1')], 1200)
    expect(w.leave(1200 + SEEN_DWELL_MS - 1).size).toBe(0)
  })
  it('a row hidden before its dwell, never shown again, is not reported on leaving', () => {
    const w = new SeenWatch()
    w.show('p23', [row('a1')], 0)
    w.show('p23', [], 500)
    expect(w.show('p9', [], 10 * SEEN_DWELL_MS).size).toBe(0)
  })
  it('one on screen long enough and then hidden was seen, and is told on leaving', () => {
    const w = new SeenWatch()
    w.show('p23', [row('a1')], 0)
    for (let t = SEEN_CHECK_MS; t <= SEEN_DWELL_MS; t += SEEN_CHECK_MS) w.show('p23', [row('a1')], t)
    w.show('p23', [], SEEN_DWELL_MS + 1)
    expect(w.leave(SEEN_DWELL_MS + 2).get(OWN_CAMP)?.map((m) => m.agentId)).toEqual(['a1'])
  })
})

describe('onScreen: inside the log\'s scrolling list', () => {
  beforeAll(() => vi.stubGlobal('CSS', { escape: (s: string) => s }))
  const rect = (top: number, height: number) => ({ top, bottom: top + height, height })
  const list = (clientHeight: number, rows: Record<string, ReturnType<typeof rect>>) => ({
    clientHeight,
    getBoundingClientRect: () => rect(0, 400),
    querySelector: (q: string) => {
      if (q === '.rail-head') return { getBoundingClientRect: () => rect(0, 30) }
      const id = /data-quest="(.*)"\]$/.exec(q)?.[1]
      return id && rows[id] ? { getBoundingClientRect: () => rows[id] } : null
    },
  }) as unknown as HTMLElement
  const want = [{ id: 'in' }, { id: 'under-head' }, { id: 'below' }, { id: 'edge' }, { id: 'missing' }]

  it('counts rows in view below the head; not those scrolled away, under the head or not drawn', () => {
    const el = list(400, { in: rect(100, 40), 'under-head': rect(-20, 40), below: rect(420, 40), edge: rect(392, 40) })
    expect(onScreen(el, want).map((r) => r.id)).toEqual(['in'])
  })
  it('a list with no box (hidden) or a window not showing says nothing: none count', () => {
    expect(onScreen(list(0, { in: rect(100, 40) }), want)).toEqual([])
    vi.stubGlobal('document', { hidden: true })
    expect(onScreen(list(400, { in: rect(100, 40) }), want)).toEqual([])
    vi.stubGlobal('document', { hidden: false })
    expect(onScreen(null, want)).toEqual([])
  })
})

describe('the rail says only what is true of the rows', () => {
  // 2026-12-21: ended rows whose outcome is unknown are not "reported back": a day fresh, they need you.
  it('ten helpers with unknown outcomes: NEEDS YOU 10, no claim that every quest reported back', () => {
    const history = Array.from({ length: 10 }, (_, i) => merc(`a${String(i).padStart(16, '0')}`, { outcome: { state: 'ended-unknown', at: null } }))
    const html = renderToStaticMarkup(createElement(QuestRail, {
      sessions: [{ id: 'p20', slot: 20, title: 'P20', agentId: 'claude', mercs: history } as unknown as Session],
      activeId: 'p20', onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T,
    } as never))
    expect(html).not.toMatch(/reported back/i)
    expect(html).toMatch(/! NEEDS YOU<\/span><span class="qgroup-n">10</)
    // A day later all ten are filed: the empty words, and still no claim about how they ended.
    const later = renderToStaticMarkup(createElement(QuestRail, {
      sessions: [{ id: 'p20', slot: 20, title: 'P20', agentId: 'claude', mercs: history } as unknown as Session],
      activeId: 'p20', onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T + 25 * 3600_000,
    } as never))
    expect(later).toContain('NO ACTIVE QUESTS IN P20')
    expect(later).not.toMatch(/reported back/i)
  })

  // 2026-12-21: no HISTORY section. A failure that was looked at (opened) is filed; nothing says "no record of how".
  it('a failure that was looked at is filed, never drawn under a HISTORY heading', () => {
    const html = renderToStaticMarkup(createElement(QuestRail, {
      sessions: [{ id: 'p1', slot: 1, title: 'P1', agentId: 'claude', mercs: [merc('a6000000000000006', { state: 'left', outcome: { state: 'failed', at: T }, read: true }), merc('a7000000000000007')] } as unknown as Session],
      activeId: 'p1', onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, now: T,
    } as never))
    expect(html).not.toContain('HISTORY')
    expect(html).not.toContain('Quest a6000000000000006')
    expect(html).toContain('Quest a7000000000000007')
    expect(html).not.toContain('no record of how')
  })
})

describe('one key for the party click and the log\'s row lookup', () => {
  const H = '9cdbfe8e4354fb92'
  it('a name prefix, the runner name and the bare id are one key', () => {
    expect(focusKey(`agent-aep-runner-${H}`)).toBe(H)
    expect(focusKey(`aep-runner-${H}`)).toBe(H)
    expect(focusKey(H)).toBe(H)
    expect(focusKey('bf5y5xtae')).toBe('bf5y5xtae')
  })
  it('a click on `agent-aep-runner-<id>` names the row drawn as `aep-runner-<id>`', () => {
    const row = merc(`aep-runner-${H}`)
    expect(focusNames({ key: focusKey(`agent-aep-runner-${H}`), session: 's1', attempt: row.attempt }, row, true)).toBe(true)
  })
})

describe('the party band never draws a held helper live', () => {
  const held = merc('a8000000000000008', { state: 'working', currentTool: 'Bash', checkedAt: T - 60_000 })
  const unconfirmed = merc('a9000000000000009', { state: 'working', currentTool: null, unconfirmed: true, checkedAt: T - 60_000 })
  const live = merc('aa00000000000000a', { state: 'working', currentTool: 'Read' })
  const row = (m: Mercenary) => renderToStaticMarkup(createElement(MercRow, { merc: m, lunging: false, onShow: () => {} }))

  it('first read: a held row has no running square, no tool or "thinking", and the held words, dim', () => {
    const h = row(held)
    expect(h).not.toContain('run-sq')
    expect(h).not.toContain('Bash')
    expect(h).toContain('not read yet')
    expect(h).toMatch(/class="merc working[^"]* held"/)
    const u = row(unconfirmed)
    expect(u).not.toContain('run-sq')
    expect(u).not.toContain('thinking')
    expect(u).toContain('not confirmed since')
    // A confirmed one is drawn live, as before.
    expect(row(live)).toContain('run-sq')
    expect(row(live)).toContain('Read')
  })

  it('confirmed runners take the cap first; "+N more" says "running" only when none withheld is held', () => {
    const b = railBand([held, live], { focused: true, cap: 1 })
    expect(b.rows.map((m) => m.agentId)).toEqual([live.agentId])
    expect(b.overflow).toBe(1)
    expect(b.overflowHeld).toBe(1)
  })
})

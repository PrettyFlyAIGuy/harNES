/**
 * THE PARTY RAIL'S VIEW (VIEW ▾): rows, counts, sort, filters, the button's
 * caption, the drag pause and the days. See core/railView.
 *
 * STATUS ACCURACY IS THE POINT. A row in the menu and a card's word must never
 * disagree, so the first block walks every status a card can be in and checks
 * that it lands in exactly one row, the row named by the word the card prints.
 */
import { describe, expect, it } from 'vitest'
import {
  ACTIVE_ROWS, NO_VIEW, RAIL_ROWS, activeCount, applySnapshot, arrangeView, bucketCounts, clearFilters, filterCount, keepHeld, moveBlocked,
  isActiveBucket, railBucket, railChoices, railValue, toggleChoice, takeSnapshot, toggleActive, toggleRow, unusedCount, viewActive, viewCaption, type RailView,
} from '@core/railView'
import { cardStatus, cardWord, type CardWordInput } from '@core/cardStatus'
import { NEEDS_REASONS, SESSION_STATUSES, statusLabel, statusShort } from '@core/status'
import { daysToMs, engagementAt, parseFindQuery } from '@core/stage'
import type { NeedsReason, SessionStatus } from '@shared/types'

const D = 86_400_000
const now = 1_800_000_000_000

/** Every input a card's word can be read from: both kinds, every status, every reason (and junk), standby or not. */
function everyCard(): Array<CardWordInput & { why: string }> {
  const reasons: Array<NeedsReason | null> = [null, ...NEEDS_REASONS, 'mystery' as NeedsReason]
  const out: Array<CardWordInput & { why: string }> = []
  for (const status of SESSION_STATUSES) {
    for (const needsReason of reasons) {
      for (const standby of [undefined, false, true]) out.push({ kind: 'agent', status, needsReason, standby, why: `agent ${status}/${needsReason}/${standby}` })
    }
    out.push({ kind: 'shell', status, why: `shell ${status}` })
  }
  return out
}

describe('every card status lands in exactly one menu row, named by the card’s own word', () => {
  it('each reachable status and reason: one row, its label exactly the word the card prints (1:1, no exceptions)', () => {
    for (const c of everyCard()) {
      const word = cardWord(c)
      const rows = RAIL_ROWS.filter((r) => r === railBucket(c))
      expect(rows, c.why).toHaveLength(1)
      expect(rows[0], c.why).toBe(word)
      expect(word, c.why).not.toBe('NEEDS YOU')
    }
  })

  it('a needs-you with no known reason prints HELP and counts under HELP', () => {
    for (const standby of [undefined, false]) {
      const c = { kind: 'agent' as const, status: 'needs-you' as SessionStatus, needsReason: null, standby }
      expect(cardWord(c)).toBe('HELP')
      expect(railBucket(c)).toBe('HELP')
    }
  })

  it('the card’s word is statusShort (the stage’s statusLabel says the same), STANDBY over it, and a shell only WORKING or IDLE', () => {
    for (const c of everyCard()) {
      if (c.kind === 'shell') {
        expect(cardWord(c)).toBe(c.status === 'working' ? 'WORKING' : 'IDLE')
        continue
      }
      expect(cardWord(c)).toBe(c.standby ? 'STANDBY' : statusShort(c.status, c.needsReason))
      expect(statusShort(c.status, c.needsReason)).toBe(statusLabel(c.status, c.needsReason))
    }
  })

  it('every row is reachable, and no word goes without a row: a new status word fails here', () => {
    const words = new Set(everyCard().map((c) => cardWord(c)))
    const buckets = new Set(everyCard().map((c) => railBucket(c)))
    expect([...buckets].sort()).toEqual([...RAIL_ROWS].sort())
    for (const w of words) expect((RAIL_ROWS as readonly string[]).includes(w), w).toBe(true)
    // The words a card can print today, all of them, one per row: no NEEDS YOU.
    expect([...words].sort()).toEqual([...RAIL_ROWS].sort())
    expect([...words].sort()).toEqual(['DONE', 'FAILED', 'HELP', 'IDLE', 'STANDBY', 'WORKING'])
  })

  it('a pane whose turn ended while its helpers run is WORKING on the card and in the menu', () => {
    // Main stores working (core/cardStatus paneStatus); the agent's own status is only the tooltip.
    for (const agentStatus of SESSION_STATUSES) {
      const s = { kind: 'agent' as const, status: 'working' as SessionStatus, agentStatus, needsReason: null }
      expect(cardStatus(s, { out: 2, commands: 1 }).status).toBe('working')
      expect(cardWord(s)).toBe('WORKING')
      expect(railBucket(s)).toBe('WORKING')
    }
  })

  it('DONE (finished unseen) and IDLE (seen) are different rows; FAILED is its own', () => {
    expect(railBucket({ kind: 'agent', status: 'needs-you', needsReason: 'done' })).toBe('DONE')
    expect(railBucket({ kind: 'agent', status: 'idle', needsReason: null })).toBe('IDLE')
    expect(railBucket({ kind: 'agent', status: 'needs-you', needsReason: 'failed' })).toBe('FAILED')
    expect(railBucket({ kind: 'agent', status: 'needs-you', needsReason: 'asked' })).toBe('HELP')
    expect(railBucket({ kind: 'agent', status: 'needs-you', needsReason: null })).toBe('HELP')
    expect(railBucket({ kind: 'agent', status: 'needs-you', needsReason: 'done', standby: true })).toBe('STANDBY')
  })
})

type M = CardWordInput & { id: string; slot: number; lastPromptAt: number | null }
const agent = (id: string, slot: number, status: SessionStatus, needsReason: NeedsReason | null = null, ageDays: number | null = null, standby = false): M =>
  ({ kind: 'agent', id, slot, status, needsReason, standby, lastPromptAt: ageDays === null ? null : now - ageDays * D })
const shell = (id: string, slot: number, status: SessionStatus, ageDays: number | null = null): M =>
  ({ kind: 'shell', id, slot, status, lastPromptAt: ageDays === null ? null : now - ageDays * D })

const party: M[] = [
  agent('a', 1, 'working'),
  agent('b', 2, 'needs-you', 'asked', 1),
  agent('c', 3, 'idle', null, 9),
  agent('d', 4, 'needs-you', 'done'),
  shell('e', 5, 'working', 2),
  agent('f', 6, 'needs-you', 'failed', 4),
  agent('g', 7, 'idle', null, null, true),
  agent('h', 8, 'needs-you', null),
  shell('i', 9, 'idle', 12),
]
const ageOf = (m: M) => m.lastPromptAt
const opts = (view: RailView, over: Partial<{ unusedMs: number; typedMs: number | null }> = {}) =>
  ({ view, ageOf, now, unusedMs: daysToMs(7), typedMs: null, ...over })
const ids = (ms: readonly { id: string }[]) => ms.map((m) => m.id).join('')

describe('counts', () => {
  it('count every card under its row, the whole party', () => {
    expect(bucketCounts(party)).toEqual({ HELP: 2, FAILED: 1, DONE: 1, WORKING: 2, IDLE: 2, STANDBY: 1 })
  })
})

describe('the STATUS sort', () => {
  it('HELP first, down the rows, ties by slot; favorites and groups do not count', () => {
    expect(takeSnapshot(party).join('')).toBe('bhfdaecig')
  })
  it('is a snapshot: a card whose word changes stays put until REFRESH ORDER', () => {
    const snap = takeSnapshot(party)
    const later = party.map((m) => (m.id === 'b' ? { ...m, status: 'working' as SessionStatus, needsReason: null } : m))
    const view: RailView = { ...NO_VIEW, order: 'status', snapshot: snap }
    expect(ids(arrangeView(later, opts(view)))).toBe('bhfdaecig')
    // REFRESH ORDER takes a new one.
    expect(ids(arrangeView(later, opts({ ...view, snapshot: takeSnapshot(later) })))).toBe('hfdabecig')
  })
  it('a card that arrives goes last until the next refresh; one that leaves is gone', () => {
    const snap = takeSnapshot(party)
    const next = [...party.filter((m) => m.id !== 'f'), agent('z', 10, 'needs-you', 'asked')]
    expect(ids(applySnapshot(next, snap))).toBe('bhdaecigz')
  })
})

describe('filters', () => {
  it('ticked statuses match if any one does', () => {
    const v = toggleRow(toggleRow(NO_VIEW, 'WORKING'), 'HELP')
    expect(v.show).toEqual(['HELP', 'WORKING'])
    expect(ids(arrangeView(party, opts(v)))).toBe('abeh')
  })
  it('ACTIVE is every row but IDLE and STANDBY, and every card status lands in or out of it by its word', () => {
    expect([...ACTIVE_ROWS]).toEqual(['HELP', 'FAILED', 'DONE', 'WORKING'])
    expect(RAIL_ROWS.filter((r) => !isActiveBucket(r))).toEqual(['IDLE', 'STANDBY'])
    for (const c of everyCard()) {
      const w = cardWord(c)
      expect(isActiveBucket(railBucket(c)), c.why).toBe(w !== 'IDLE' && w !== 'STANDBY')
    }
    expect(activeCount(bucketCounts(party))).toBe(6)
  })
  it('ticking ACTIVE draws the active cards, ticks no row, and is OR\'d with the rows', () => {
    const v = toggleActive(NO_VIEW)
    expect(v.active).toBe(true)
    expect(v.show).toEqual([])
    expect(ids(arrangeView(party, opts(v)))).toBe('abdefh')
    // ACTIVE plus IDLE: everything but STANDBY.
    expect(ids(arrangeView(party, opts(toggleRow(v, 'IDLE'))))).toBe('abcdefhi')
    // ACTIVE plus a row it already holds changes nothing.
    expect(ids(arrangeView(party, opts(toggleRow(v, 'HELP'))))).toBe('abdefh')
    // And untick.
    expect(toggleActive(v)).toEqual(NO_VIEW)
  })
  it('ACTIVE follows a card whose word changes, on the next draw', () => {
    const v = toggleActive(NO_VIEW)
    const later = party.map((m) => (m.id === 'a' ? { ...m, status: 'idle' as SessionStatus } : m.id === 'c' ? { ...m, status: 'working' as SessionStatus } : m))
    expect(ids(arrangeView(later, opts(v)))).toBe('bcdefh')
  })
  it('ACTIVE under STATUS keeps the snapshot order until REFRESH ORDER', () => {
    const snap = takeSnapshot(party)
    const v: RailView = { ...NO_VIEW, order: 'status', snapshot: snap, active: true }
    expect(ids(arrangeView(party, opts(v)))).toBe('bhfdae')
  })
  it('ACTIVE and the age row: AND, oldest first', () => {
    expect(ids(arrangeView(party, opts({ ...NO_VIEW, active: true, unused: true }, { unusedMs: daysToMs(1) })))).toBe('fe')
  })
  it('the age row narrows the ticks (AND), and lists oldest first', () => {
    const v = { ...toggleRow(NO_VIEW, 'IDLE'), unused: true }
    expect(ids(arrangeView(party, opts(v)))).toBe('ic')
    // On its own: every pane over N days, oldest first. Unknown ages are never old.
    expect(ids(arrangeView(party, opts({ ...NO_VIEW, unused: true })))).toBe('ic')
  })
  it('age follows the chosen days', () => {
    const v = { ...NO_VIEW, unused: true }
    expect(ids(arrangeView(party, opts(v, { unusedMs: daysToMs(3) })))).toBe('icf')
    expect(ids(arrangeView(party, opts(v, { unusedMs: daysToMs(1) })))).toBe('icfe')
    expect(unusedCount(party, ageOf, now, daysToMs(7))).toBe(2)
    expect(unusedCount(party, ageOf, now, daysToMs(3))).toBe(3)
  })
  it('a typed >Nd works for any N and wins over the chosen days for its query', () => {
    for (const [q, want] of [['>1d', 'icfe'], ['>3d', 'icf'], ['>10d', 'i'], ['>30d', ''], ['>12h', 'icfeb']] as const) {
      const typed = parseFindQuery(q).olderThanMs
      expect(ids(arrangeView(party, opts({ ...NO_VIEW, unused: true }, { typedMs: typed }))), q).toBe(want)
      expect(ids(arrangeView(party, opts(NO_VIEW, { typedMs: typed }))), q).toBe(want)
    }
  })
  it('summon partners share one age, so the age filter keeps both and they stay side by side', () => {
    const pair = [{ id: 'dev', lastPromptAt: now - 5 * D }, { id: 'qa', lastPromptAt: null }]
    const members = [agent('dev', 1, 'working', null, 5), agent('qa', 2, 'idle'), agent('solo', 3, 'idle', null, 1)]
    const groups = [{ memberIds: ['dev', 'qa'] }]
    const age = (m: M) => engagementAt(m, members, groups)
    expect(pair.map((p) => engagementAt(p, pair, groups))).toEqual([now - 5 * D, now - 5 * D])
    expect(ids(arrangeView(members, { view: { ...NO_VIEW, unused: true }, ageOf: age, now, unusedMs: daysToMs(3), typedMs: null }))).toBe('devqa')
  })
  it('clearing drops every tick and keeps the order', () => {
    const v: RailView = { order: 'status', show: ['HELP'], active: true, unused: true, snapshot: ['a'] }
    expect(clearFilters(v)).toEqual({ order: 'status', show: [], active: false, unused: false, snapshot: ['a'] })
  })
  it('a card that stops matching stays while your hand is on it, in its place', () => {
    const shown = [party[1]!, party[7]!]
    expect(ids(keepHeld(shown, ['b', 'a', 'h'], party, new Set(['a'])))).toBe('bah')
    expect(ids(keepHeld(shown, ['a', 'b', 'h'], party, new Set(['a'])))).toBe('abh')
    expect(ids(keepHeld(shown, ['b', 'h'], party, new Set()))).toBe('bh')
    // A card never drawn is not brought in.
    expect(ids(keepHeld(shown, ['b', 'h'], party, new Set(['c'])))).toBe('bh')
  })
})

describe('the VIEW button and the drag pause', () => {
  it('captions: VIEW, VIEW n gold, FILTER n, STATUS, STATUS n; gold never while a view is on', () => {
    expect(viewCaption(NO_VIEW, 0)).toEqual({ word: 'VIEW', n: null, gold: false })
    expect(viewCaption(NO_VIEW, 3)).toEqual({ word: 'VIEW', n: 3, gold: true })
    expect(viewCaption({ ...NO_VIEW, show: ['HELP'] }, 3)).toEqual({ word: 'FILTER', n: 1, gold: false })
    expect(viewCaption({ ...NO_VIEW, show: ['HELP'], unused: true }, 3)).toEqual({ word: 'FILTER', n: 2, gold: false })
    expect(viewCaption({ ...NO_VIEW, order: 'status' }, 3)).toEqual({ word: 'STATUS', n: null, gold: false })
    expect(viewCaption({ ...NO_VIEW, order: 'status', show: ['HELP', 'WORKING'] }, 3)).toEqual({ word: 'STATUS', n: 2, gold: false })
    expect(filterCount({ ...NO_VIEW, unused: true })).toBe(1)
    expect(filterCount({ ...NO_VIEW, active: true })).toBe(1)
    expect(filterCount({ ...NO_VIEW, active: true, show: ['IDLE'], unused: true })).toBe(3)
    expect(viewCaption({ ...NO_VIEW, active: true }, 3)).toEqual({ word: 'FILTER', n: 1, gold: false })
    expect(viewCaption({ ...NO_VIEW, order: 'status', active: true }, 3)).toEqual({ word: 'STATUS', n: 1, gold: false })
    expect(moveBlocked({ ...NO_VIEW, active: true }, null)).toBe('CLEAR FILTERS TO MOVE CARDS')
    expect(viewActive(NO_VIEW)).toBe(false)
  })
  it('moving is paused while sorted or filtered, with the line to say why; plain FIND words leave it alone', () => {
    expect(moveBlocked(NO_VIEW, null)).toBeNull()
    expect(moveBlocked({ ...NO_VIEW, order: 'status' }, null)).toBe('CHOOSE MANUAL TO MOVE CARDS')
    expect(moveBlocked({ ...NO_VIEW, order: 'status', show: ['HELP'] }, null)).toBe('CHOOSE MANUAL TO MOVE CARDS')
    expect(moveBlocked({ ...NO_VIEW, show: ['HELP'] }, null)).toBe('CLEAR FILTERS TO MOVE CARDS')
    expect(moveBlocked({ ...NO_VIEW, unused: true }, null)).toBe('CLEAR FILTERS TO MOVE CARDS')
    expect(moveBlocked(NO_VIEW, daysToMs(7))).toBe('CLEAR FILTERS TO MOVE CARDS')
  })
})

describe('the chosen days are saved; nothing else of the view is', () => {
  it('unusedDays defaults to 7, survives the round trip through layout.json, and is a whole number 1 or more', async () => {
    const { DEFAULT_SETTINGS, applySetting, cleanSettings, clampDays } = await import('@core/settings')
    expect(DEFAULT_SETTINGS.unusedDays).toBe(7)
    expect(cleanSettings({}).unusedDays).toBe(7)
    const saved = JSON.parse(JSON.stringify(applySetting(DEFAULT_SETTINGS, 'unusedDays', 3)))
    expect(cleanSettings(saved).unusedDays).toBe(3)
    expect(applySetting(DEFAULT_SETTINGS, 'unusedDays', 0).unusedDays).toBe(1)
    expect(applySetting(DEFAULT_SETTINGS, 'unusedDays', 2.7).unusedDays).toBe(2)
    expect(clampDays('7d')).toBe(7)
    expect(clampDays('')).toBe(7)
    expect(clampDays('0')).toBe(7)
    expect(clampDays('junk')).toBe(7)
    expect(clampDays(null)).toBe(7)
    expect(clampDays(5000)).toBe(999)
    // The order, the ticks and the snapshot are not settings: there is no key for them to land in.
    for (const key of ['railOrder', 'railView', 'show', 'snapshot']) expect(key in DEFAULT_SETTINGS).toBe(false)
  })
})

describe('agent and model views', () => {
  const mixed = [
    { ...agent('a', 2, 'working'), agentId: 'codex', model: 'qwen3:8b' },
    { ...agent('b', 4, 'idle', null, 10), agentId: 'claude', model: 'qwen3:8b' },
    { ...agent('c', 1, 'working'), agentId: 'claude', model: 'claude-opus-5-5-20260101' },
    { ...agent('d', 3, 'idle'), agentId: 'local-runner', model: null, launchModel: 'custom/model:12b' },
    { ...agent('e', 5, 'idle'), agentId: 'codex', model: 'inherit', launchModel: 'auto' },
    shell('s', 6, 'idle'),
  ]
  it('discovers agent labels, custom models and unreported consoles separately from shells', () => {
    expect(railChoices(mixed, 'agent')).toEqual([
      { value: 'claude', count: 2 }, { value: 'codex', count: 2 },
      { value: 'local-runner', count: 1 }, { value: 'shell', count: 1 },
    ])
    expect(railChoices(mixed, 'model')).toEqual([
      { value: 'custom/model:12b', count: 1 }, { value: 'opus 5.5', count: 1 },
      { value: 'qwen3:8b', count: 2 }, { value: '', count: 1 },
    ])
    expect(railValue({ kind: 'agent', model: 'local-x', launchModel: 'old' }, 'model')).toBe('local-x')
    expect(ids(arrangeView(mixed, opts(toggleChoice(NO_VIEW, 'model', ''))))).toBe('e')
    expect(ids(arrangeView(mixed, opts(toggleChoice(NO_VIEW, 'agent', 'shell'))))).toBe('s')
  })
  it('selects alternatives within a category and intersects with status and age', () => {
    const one = toggleChoice(NO_VIEW, 'agent', 'claude')
    const both = toggleChoice(one, 'agent', 'codex')
    const qwen = toggleChoice(both, 'model', 'qwen3:8b')
    expect(ids(arrangeView(mixed, opts(qwen)))).toBe('ab')
    expect(ids(arrangeView(mixed, opts(toggleActive(qwen))))).toBe('a')
    expect(ids(arrangeView(mixed, opts(qwen, { typedMs: 7 * D })))).toBe('b')
    expect(ids(arrangeView(mixed, opts(toggleChoice(qwen, 'agent', 'codex'))))).toBe('b')
    expect(viewCaption(qwen, 5)).toEqual({ word: 'FILTER', n: 3, gold: false })
    expect(moveBlocked(qwen, null)).toBe('CLEAR FILTERS TO MOVE CARDS')
    expect(clearFilters(qwen)).toEqual(NO_VIEW)
  })
  it('keeps an unavailable checked model removable without listing stale unselected models', () => {
    const pane = { kind: 'agent', agentId: 'codex', model: 'changed' } as const
    expect(railChoices([pane], 'model', ['previous'])).toContainEqual({value: 'previous', count: 0})
    expect(railChoices([pane], 'model')).toEqual([{value: 'changed', count: 1}])
  })
  it('freezes name order with slot ties and preserves it across Clear Filters', () => {
    expect(takeSnapshot(mixed, 'agent').join('')).toBe('cbaeds')
    const snapshot = takeSnapshot(mixed, 'model')
    expect(snapshot.join('')).toBe('dcabes')
    const v: RailView = { ...NO_VIEW, order: 'model', snapshot }
    const changed = mixed.map(m => m.id === 'a' ? { ...m, model: 'alpha' } : m)
    expect(ids(arrangeView(changed, opts(v)))).toBe('dcabes')
    expect(takeSnapshot(changed, 'model')[0]).toBe('a')
    expect(viewCaption(v, 0).word).toBe('MODEL')
    expect(moveBlocked(v, null)).toBe('CHOOSE MANUAL TO MOVE CARDS')
    expect(clearFilters(toggleChoice(v, 'agent', 'claude'))).toEqual(v)
  })
})

describe('alphabetical Party order', () => {
  const cards = [
    { ...agent('a', 1, 'idle'), title: 'Project 10' },
    { ...shell('b', 2, 'working'), title: 'project 2', label: 'QA' },
    { ...agent('c', 3, 'working'), title: 'Project 2', label: 'dev' },
    { ...agent('d', 4, 'idle'), title: 'alpha' },
    { ...agent('e', 5, 'working'), title: 'PROJECT 2', label: 'Dev' },
  ]
  it('sorts naturally by title and label, keeping exact ties in slot order both ways', () => {
    expect(takeSnapshot(cards, 'az').join('')).toBe('dceba')
    expect(takeSnapshot(cards, 'za').join('')).toBe('abced')
    expect(ids(cards)).toBe('abcde')
  })
  it('keeps the order across filter changes and takes new names on refresh', () => {
    const view: RailView = { ...NO_VIEW, order: 'za', snapshot: takeSnapshot(cards, 'za'), show: ['WORKING'] }
    expect(ids(arrangeView(cards, opts(view)))).toBe('bce')
    expect(viewCaption(view, 0)).toEqual({ word: 'Z-A', n: 1, gold: false })
    const renamed = cards.map(c => c.id === 'd' ? { ...c, title: 'Zebra' } : c)
    expect(ids(arrangeView(renamed, opts(clearFilters(view))))).toBe('abced')
    expect(takeSnapshot(renamed, 'za').join('')).toBe('dabce')
    expect(ids(arrangeView(renamed, opts(NO_VIEW)))).toBe('abcde')
  })
})

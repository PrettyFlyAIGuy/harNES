/** NOTHING IS FILED UNSEEN: a command or job that ended stays listed, and on record, until the owner has looked, however old its end. Looked at, opened, cleared or told, it goes as before. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { detachPane, newRecord, retainRecords } from '@core/quests'
import { QUEST_FRESH_MS, askKey } from '@core/questView'
import type { Mercenary } from '@shared/types'
import { FAILED_COMMAND } from './helpers/failedCommand'
import { ASKS_MAX, AskBook, cleanAsks } from '../src/main/askBook'
import { QuestStore, awaitsLook, setBoardQuests } from '../src/main/quests'

const T = Date.UTC(2026, 11, 21, 18)
const DAY = QUEST_FRESH_MS
afterEach(() => setBoardQuests(null))
const merc = FAILED_COMMAND(T)
const list = { kind: 'shells', name: 'SHELLS', mercs: [merc] } as never
const key = askKey('shells', merc)

describe('the asks say what still waits for a look', () => {
  it('from its end until a day after the owner looked, across a save', () => {
    const b = new AskBook()
    b.note('p1', [list], false, T, false)
    expect(b.awaits('bfern0001')).toBe(true)
    b.note('p1', [list], false, T + 3 * DAY, false)
    const again = new AskBook(b.saved())
    expect(again.awaits('bfern0001')).toBe(true)
    expect(again.awaits('other')).toBe(false)
    expect(again.looked([key], T + 3 * DAY)).toBe(true)
    again.note('p1', [list], false, T + 3 * DAY + 60_000, false)
    expect(again.awaits('bfern0001')).toBe(true)
    again.note('p1', [list], false, T + 4 * DAY, false)
    expect(again.awaits('bfern0001')).toBe(false)
  })
  it('the board\'s own store answers the features; with none, nothing waits', () => {
    expect(awaitsLook('bfern0001')).toBe(false)
    const q = new QuestStore({ now: () => T } as never)
    q.noteAsks([{ id: 'p1', lists: [list], working: false }], new Set(['p1']))
    setBoardQuests(q)
    expect(awaitsLook('bfern0001')).toBe(true)
    q.dispose()
  })
})

it('asked while its record could not be read, its run without a name: still asks when the run has one, two days later', () => {
  const of = (attempt: string | null) => ({ kind: 'own', name: 'H', mercs: [{ ...merc, attempt, finishedAt: T, outcome: { state: 'failed', at: T } } as Mercenary] }) as never
  const b = new AskBook()
  b.note('p1', [of(null)], false, T + 60_000, false); b.note('p1', [of(null)], false, T + 120_000, false)
  const since = Object.values(b.view())[0]
  b.note('p1', [of('uuid:u1')], false, T + 2 * DAY, false)
  expect(Object.entries(b.view()).map(([k, v]) => [JSON.parse(k)[4], v])).toEqual([['uuid:u1', since]])
})

describe('an end looked at and filed while its run had no name', () => {
  const row = (attempt: string | null, end: number | null) => ({ kind: 'own', name: 'H', mercs: [{ ...merc, attempt, ...(end === null ? { state: 'working', outcome: undefined, finishedAt: null, receipt: undefined } : { finishedAt: end, outcome: { state: 'failed', at: end } }) } as Mercenary] }) as never
  const filed = () => {
    const b = new AskBook()
    const note = (r: never, at: number) => { b.note('p1', [r], false, at, false); return Object.values(b.view()).filter((v) => typeof v === 'number').length }
    note(row(null, T), T + 60_000)
    expect(note(row(null, T), T + 120_000)).toBe(1)
    b.looked([askKey('own', (row(null, T) as { mercs: Mercenary[] }).mercs[0]!)], T + 120_000)
    expect(note(row(null, T), T + 26 * 3_600_000)).toBe(0)
    return note
  }
  it('sent on again and failed again: the new failure asks', () => {
    const note = filed(), next = T + 27 * 3_600_000
    note(row('uuid:u2', null), next)
    note(row('uuid:u2', next + 60_000), next + 61_000)
    expect(note(row('uuid:u2', next + 60_000), next + 120_000)).toBe(1)
  })
  it('the very same end, its run named later: it does not ask again', () => {
    const note = filed()
    for (const h of [26.1, 27, 80]) expect(note(row('uuid:u1', T), T + h * 3_600_000)).toBe(0)
  })
})

describe('the book itself', () => {
  const at = (id: string, o: Partial<Mercenary>) => ({ kind: 'shells', name: 'SHELLS', mercs: [{ ...merc, agentId: id, ...o } as Mercenary] }) as never
  it('an open one no list names for a day of harNES running is forgotten; one that asks is not', () => {
    const b = new AskBook()
    b.note('p1', [at('wrapper', { state: 'working', outcome: undefined, finishedAt: null, receipt: undefined }), list], false, T, false)
    for (let h = 1; h <= 26; h++) { b.note('p1', [], false, T + h * 3_600_000, false); b.sweep(T + h * 3_600_000) }
    expect([b.awaits('wrapper'), b.awaits('bfern0001')]).toEqual([false, true])
  })
  it('closed for a month, an open one is still there at the start', () => {
    const b = new AskBook()
    b.note('p1', [at('w', { state: 'working', outcome: undefined, finishedAt: null, receipt: undefined })], false, T, false)
    const again = new AskBook(b.saved())
    again.sweep(T + 30 * DAY)
    expect(again.awaits('w')).toBe(true)
  })
  it('the size limit cuts filed ones only', () => {
    const ask = (i: number, state: 'asks' | 'filed') => ({ key: askKey('shells', { ...merc, agentId: `${state}${i}` } as Mercenary), state, since: T, looked: null, place: 'p1', seen: T + i })
    const all = [ask(0, 'asks'), ...Array.from({ length: ASKS_MAX + 50 }, (_, i) => ask(i + 1, 'filed'))]
    const kept = new AskBook(cleanAsks(JSON.parse(JSON.stringify(new AskBook(all).saved()))))
    expect(kept.saved().length).toBe(ASKS_MAX)
    expect(kept.awaits('asks0')).toBe(true)
  })
})

describe('the first start of a version that keeps the book', () => {
  const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'unseen-')), 'quests.json')
  const row = (id: string, o: Partial<Mercenary>) => ({ ...merc, agentId: id, ...o }) as Mercenary
  // Old endings of every shape: with a time, with only a last sign of life, first noticed ended today, and left at work.
  const old = (t: number) => [
    ...Array.from({ length: 6 }, (_, i) => row(`timed${i}`, { finishedAt: t, outcome: { state: 'failed', at: t } as never, endSeenAt: undefined })),
    ...Array.from({ length: 6 }, (_, i) => row(`untimed${i}`, { finishedAt: null, outcome: undefined, uncertain: { state: 'lost', since: t } as never, endSeenAt: T })),
  ]
  const run = (saved: object, first: Mercenary[], then: Mercenary[]) => {
    const f = file()
    fs.writeFileSync(f, JSON.stringify({ v: 2, records: [], imported: [], teardowns: [], owners: [], ...saved }))
    let now = T
    const q = new QuestStore({ file: f, now: () => now } as never)
    const say = (store: QuestStore, mercs: Mercenary[]) => { for (let i = 0; i < 5; i++) { now += 10_000; store.noteAsks([{ id: 'p1', lists: [{ kind: 'shells', name: 'S', mercs }] as never, working: false }], new Set(['p1'])) } return Object.entries(store.questAsks()).filter(([, v]) => typeof v === 'number').map(([k]) => JSON.parse(k)[3] as string) }
    say(q, first)
    const asked = say(q, then)
    q.saveSync(); q.dispose()
    // The start after: the same answer.
    now += DAY
    const next = new QuestStore({ file: f, now: () => now } as never)
    const later = say(next, then)
    next.dispose(); fs.rmSync(path.dirname(f), { recursive: true, force: true })
    return [asked, later]
  }
  const recent = row('recent', { finishedAt: T - 20 * 60_000, outcome: { state: 'failed', at: T - 20 * 60_000 } as never })
  const atWork = (l: Mercenary[]) => l.map((m) => ({ ...m, state: 'working', outcome: undefined, uncertain: undefined, finishedAt: null, receipt: undefined, endSeenAt: undefined }) as Mercenary)
  it('a dozen that ended 30 hours ago: none asks, now or at the next start; one that ended 20 minutes ago does', () => {
    const rows = [...old(T - 30 * 3_600_000), recent]
    expect(run({}, rows, rows)).toEqual([['recent'], ['recent']])
    // Left at work by the version before, and found ended.
    expect(run({}, atWork(rows), rows)).toEqual([['recent'], ['recent']])
  })
  it('found at work by a look since, its last line 30 hours old, then gone with no word: it ended after the upgrade, and asks', () => {
    const t = T - 30 * 3_600_000
    const lost = (o: Partial<Mercenary>) => row('job', { finishedAt: t, outcome: undefined, uncertain: { state: 'lost', since: t } as never, endSeenAt: undefined, ...o })
    expect(run({}, atWork([lost({})]), [lost({ aliveAt: T + 60_000 })])[0]).toEqual(['job'])
    // The last look that found it alive was the old version's.
    expect(run({}, atWork([lost({})]), [lost({ aliveAt: t + 60_000 })])).toEqual([[], []])
  })
  it('a board that kept the book: at work when harNES closed, over 30 hours ago, asks', () => {
    const rows = old(T - 30 * 3_600_000)
    expect(run({ asks: [] }, atWork(rows), rows)[0]).toHaveLength(12)
  })
})

it('its pane closes, or the saved list is cut to its size: the one that waits is kept', () => {
  const r = (id: string, o = {}) => newRecord('hired', id, { paneId: 'p1', state: 'failed', attemptId: 'turn:1', endedAt: T, ...o })
  const waits = (x: { nativeId: string }) => x.nativeId === 'a'
  const late = T + 2 * DAY
  expect(detachPane([r('a'), r('b')], 'p1', 'P1', late, waits).map((x) => x.nativeId)).toEqual(['a'])
  expect(detachPane([r('a')], 'p1', 'P1', late)).toEqual([])
  const newer = [r('b', { endedAt: T + 2 }), r('c', { endedAt: T + 1 })]
  expect(retainRecords([r('a'), ...newer], 1, late, waits).map((x) => x.nativeId)).toEqual(['a', 'b'])
  expect(retainRecords([r('a'), ...newer], 1, late).map((x) => x.nativeId)).toEqual(['b'])
})


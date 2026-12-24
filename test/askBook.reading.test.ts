/**
 * NOBODY IS ASKED BEFORE harNES HAS LOOKED (2026-12-23). After the update to 1.0.0 every chat was read again from its
 * first line; the rows kept from before did not say whether their agent was told, and 57 quests asked for the owner at
 * once, nearly all told long ago. Quiet is only what is undecided because an old chat is not read yet, judged for each
 * quest alone. What nobody was told of asks as soon as it is, and what harNES saw at work since it started as fast as ever.
 */
import { describe, expect, it } from 'vitest'
import { askKey, needsYouCount, questStanding, questView } from '@core/questView'
import type { Mercenary } from '@shared/types'
import { AskBook, cleanAsks } from '../src/main/askBook'
import { BLOCKED_MS, STALLED_MS, decidingAll, type Deciding } from '../src/main/deciding'
import { FAILED_COMMAND } from './helpers/failedCommand'

const START = Date.UTC(2026, 11, 23, 17, 41)
const MIN = 60_000
const ended = (at: number, more: Partial<Mercenary> = {}) => ({ ...FAILED_COMMAND(at), finishedAt: at, outcome: { state: 'failed', at }, ...more }) as Mercenary
const old = ended(START - 600 * MIN)
const list = (m: Mercenary) => [{ kind: 'shells', name: 'SHELLS', mercs: [m] }] as never
const says = (b: AskBook, m: Mercenary) => b.view()[askKey('shells', m)]
const asks = (b: AskBook, m: Mercenary) => typeof says(b, m) === 'number'
const again = (b: AskBook) => new AskBook(cleanAsks(JSON.parse(JSON.stringify(b.saved()))))
let bytes = 0
const READING = (): Deciding => ({ state: 'reading', at: `${bytes += 1}` })
const STUCK = (): Deciding => ({ state: 'reading', at: 'the same' })
const LOCKED = (): Deciding => ({ state: 'blocked', at: '' })
const READ = () => null
/** One look at the board `min` minutes after harNES began; `start`: when it began. */
const look = (b: AskBook, m: Mercenary, min: number, deciding: () => Deciding | null, o: { agent?: boolean; card?: boolean; start?: number } = {}) => {
  const now = START + min * MIN
  b.began(o.start ?? START, now, min * MIN)
  b.note('p1', list(m), o.card ?? o.agent ?? false, now, o.agent ?? false, deciding)
}
/** Looked at every quarter of a minute, as harNES does and more often. */
const watch = (b: AskBook, m: Mercenary, from: number, to: number, deciding: () => Deciding | null) => { for (let t = from; t <= to; t += 0.25) look(b, m, t, deciding) }

describe('one that ended before the start, its chat not read yet', () => {
  it('asks nobody, however long the reading takes, and is gone when it finds its agent was told', () => {
    const b = new AskBook()
    for (let t = 0; t <= 600; t += 9) { look(b, old, t, READING); expect(says(b, old)).toBe('reading') }
    look(b, { ...old, receipt: { state: 'delivered', at: START - 599 * MIN } } as Mercenary, 601, READ)
    expect(says(b, old)).toBeUndefined()
  })
  it('asks ten seconds after the reading when nobody was told: what one reader found, another needs a look to use', () => {
    const b = new AskBook()
    look(b, old, 0, READING); look(b, old, 9, READ); look(b, old, 9 + 9 / 60, READ)
    expect(says(b, old)).toBe('reading')
    look(b, old, 9 + 10 / 60, READ)
    expect(asks(b, old)).toBe(true)
  })
  it('counts nowhere, and is no row that needs you or is at work', () => {
    const lists = [{ kind: 'shells', mercs: [old], pane: { working: false, asks: { [askKey('shells', old)]: 'reading' as const } } }]
    expect(questStanding(old, START, false, { working: false, asked: 'reading' })).toBe('reading')
    expect(needsYouCount(lists, START)).toBe(0)
    const v = questView(lists, START)
    expect([v.needsYou, v.atWork, v.uncollected, v.reading].map((x) => x.length)).toEqual([0, 0, 0, 1])
  })
  it('one saved as asking by a harNES that did not look first goes quiet, and comes back only if nobody was told', () => {
    const b = new AskBook(cleanAsks([{ key: askKey('shells', old), state: 'asks', since: START - 5 * MIN, looked: null, place: 'p1', seen: START - 5 * MIN }]))
    look(b, old, 0, READING)
    expect(says(b, old)).toBe('reading')
    look(b, old, 8, READ); look(b, old, 9, READ)
    expect(asks(b, old)).toBe(true)
  })
  it('at work when harNES was last open, ended while it was closed: quiet too until read', () => {
    const b = new AskBook()
    b.note('p1', list({ ...old, state: 'working', outcome: undefined, finishedAt: null, receipt: undefined } as Mercenary), false, START - 700 * MIN)
    const next = again(b)
    look(next, old, 0, READING)
    expect(says(next, old)).toBe('reading')
  })
  it('LOOKED AT stays looked at: asked and seen before the update, it is filed a day after that look, not after a new one', () => {
    const DAY = 24 * 60
    const b = new AskBook(cleanAsks([{ key: askKey('shells', old), state: 'asks', since: START - 60 * MIN, looked: START - 30 * MIN, place: 'p1', seen: START - 5 * MIN }]))
    look(b, old, 0, READING); look(b, old, 5, READ); look(b, old, 6, READ)
    expect(says(b, old)).toBe(START - 60 * MIN)
    look(b, old, DAY - 31, READ)
    expect(asks(b, old)).toBe(true)
    look(b, old, DAY - 29, READ)
    expect(says(b, old)).toBe('filed')
  })
  it('its card WORKING for something else: the hour its agent has to collect it runs from the first look, not from the end of the reading', () => {
    const b = new AskBook()
    look(b, old, 0, READING, { card: true })
    for (let t = 5; t <= 50; t += 5) look(b, old, t, READING, { card: true })
    look(b, old, 51, READ, { card: true }); look(b, old, 59, READ, { card: true })
    expect(says(b, old)).toBeNull()
    look(b, old, 61, READ, { card: true })
    expect(asks(b, old)).toBe(true)
  })
})

describe('what never waits for the reading', () => {
  it('a failure since the start', () => {
    const m = ended(START + MIN); const b = new AskBook()
    look(b, m, 1, READING); look(b, m, 2, READING)
    expect(asks(b, m)).toBe(true)
  })
  it('a job that ran on through the start and died without a word: its last line is older, this run saw it at work', () => {
    const m = { ...old, aliveAt: START + 30 * MIN } as Mercenary; const b = new AskBook()
    look(b, m, 31, READING); look(b, m, 32, READING)
    expect(asks(b, m)).toBe(true)
  })
  it('one that asked with its chat read: at once after a restart, and again after its agent had a turn and a second restart', () => {
    let b = new AskBook()
    look(b, old, 0, READ)
    expect(asks(b, old)).toBe(true)
    b = again(b)
    look(b, old, 10, READING, { start: START + 10 * MIN })
    expect(asks(b, old)).toBe(true)
    look(b, old, 11, READING, { agent: true })
    expect(says(b, old)).toBeNull()
    b = again(b)
    look(b, old, 20, READING, { start: START + 20 * MIN }); look(b, old, 21, READING, { start: START + 20 * MIN })
    expect(asks(b, old)).toBe(true)
  })
  it('the clock set back two hours: what fails from then on is no old one', () => {
    const b = new AskBook()
    look(b, old, 0, READING)
    const m = ended(START - 119 * MIN)
    look(b, m, -119, READING); look(b, m, -118, READING)
    expect(asks(b, m)).toBe(true)
  })
  it('one no time is known of', () => {
    const m = { ...old, finishedAt: null, startedAt: null, outcome: undefined } as Mercenary; const b = new AskBook()
    look(b, m, 0, READING); look(b, m, 1, READING)
    expect(asks(b, m)).toBe(true)
  })
})

describe('the quiet ends, and stays ended until harNES quits', () => {
  it('ten minutes without a new byte of its own chat', () => {
    const b = new AskBook()
    watch(b, old, 0, STALLED_MS / MIN - 1, STUCK)
    expect(says(b, old)).toBe('reading')
    watch(b, old, STALLED_MS / MIN - 0.75, STALLED_MS / MIN + 1, STUCK)
    expect(asks(b, old)).toBe(true)
    // Its chat moves again, then stands again: it goes on asking.
    for (let t = 12; t < 60; t += 5) { look(b, old, t, READING); expect(asks(b, old)).toBe(true) }
    expect(b.unreadable()).toEqual([])
  })
  it('its chat cannot be read: after ten seconds, and it says so', () => {
    const b = new AskBook()
    look(b, old, 0, LOCKED); look(b, old, (BLOCKED_MS - 1_000) / MIN, LOCKED)
    expect(says(b, old)).toBe('reading')
    look(b, old, BLOCKED_MS / MIN, LOCKED); look(b, old, BLOCKED_MS / MIN + 1 / 60, LOCKED)
    expect(asks(b, old)).toBe(true)
    expect(b.unreadable()).toEqual([askKey('shells', old)])
    // Read after all: it asks on, for the usual reason, and now with proof.
    look(b, old, 2, READ)
    expect([asks(b, old), b.unreadable().length, b.saved()[0]!.read]).toEqual([true, 0, true])
  })
  it('the Mac sleeps eight hours in the middle of the reading: that is no standstill, and nobody is asked on waking', () => {
    const b = new AskBook()
    watch(b, old, 0, 1, STUCK)
    watch(b, old, 481, 485, STUCK)
    expect(says(b, old)).toBe('reading')
    watch(b, old, 485.25, 492, STUCK)
    expect(asks(b, old)).toBe(true)
  })
  it('one failed read in between is no locked chat', () => {
    const b = new AskBook()
    for (let i = 0; i < 20; i++) look(b, old, i * 0.1, i % 2 ? LOCKED : READING)
    expect(says(b, old)).toBe('reading')
  })
  it('without proof: the next start looks again first', () => {
    let b = new AskBook()
    watch(b, old, 0, 11, STUCK)
    expect(asks(b, old)).toBe(true)
    b = again(b)
    look(b, old, 20, READING, { start: START + 20 * MIN })
    expect(says(b, old)).toBe('reading')
  })
  it('another quest\'s chat that moves on is no progress for this one', () => {
    const other = { ...old, agentId: 'bmoss0002', attempt: 'bmoss0002' } as Mercenary
    const b = new AskBook()
    for (let t = 0; t <= 12; t += 0.25) {
      b.began(START, START + t * MIN, t * MIN)
      b.note('p1', [{ kind: 'shells', name: 'S', mercs: [old, other] }] as never, false, START + t * MIN, false, (_k, m) => (m === old ? STUCK() : READING()))
    }
    expect([asks(b, old), says(b, other)]).toEqual([true, 'reading'])
  })
})

it('several files decide: all must be read, and one that cannot be is enough to stop waiting', () => {
  const r: Deciding = { state: 'reading', at: '5' }
  expect(decidingAll([null, null])).toBeNull()
  expect(decidingAll([null, r])).toEqual(r)
  expect(decidingAll([r, { state: 'blocked', at: '' }])!.state).toBe('blocked')
})

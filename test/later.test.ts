import { afterEach, describe, expect, it, vi } from 'vitest'
import { AWAY_MS, NOTHING_LATER, bringBack, cleanLater, dawn, hear, isNextDay, lookedAt, onBoard, putAway, sortLater, type LaterState, type Needs } from '@core/later'
import { NOBODYS } from '@core/questView'
import { needsYouList } from '@core/partyList'
import { REREAD_MS, createLater, type LaterDeps } from '../src/main/later'
import { parseLayout, serializeLayout, EMPTY_LAYOUT } from '@core/layout'

vi.mock('../src/main/log', () => ({ log: { info: () => {}, warn: () => {}, debug: () => {}, error: () => {} } }))

const TZ = process.env['TZ']
const zone = (tz: string) => { process.env['TZ'] = tz }
afterEach(() => { if (TZ === undefined) delete process.env['TZ']; else process.env['TZ'] = TZ })

const MIN = 60_000
const HOUR = 60 * MIN
/** A local time in December 2026. */
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime()
const quiet: Needs = { own: null, quests: [] }
const put = (now: number, needs: Needs = { own: 'asked', quests: [] }, id = 'a') => putAway(NOTHING_LATER, [{ id, needs }], now)
const awayIds = (s: LaterState) => Object.keys(s.away)

/** Somebody is there for these spans; the clock is looked at every ten minutes. Returns when it came back. */
function backAt(s: LaterState, from: number, to: number, there: (t: number) => boolean): number | null {
  for (let t = from; t <= to; t += 10 * MIN) {
    s = dawn(s, t, there(t))
    if (awayIds(s).length === 0) return t
  }
  return null
}

describe('coming back the next day', () => {
  it('the first time somebody is back after a night', () => {
    const there = (t: number) => t < at(21, 23) || t >= at(22, 8, 30)
    expect(backAt(put(at(21, 17)), at(21, 17), at(23, 0), there)).toBe(at(22, 8, 30))
  })
  it('not over midnight, and not after an evening away', () => {
    const there = (t: number) => t < at(21, 18) || t >= at(21, 22)
    expect(backAt(put(at(21, 17)), at(21, 17), at(22, 3, 50), there)).toBeNull()
  })
  it('put away at 01:00: that same morning is the next day', () => {
    const there = (t: number) => t < at(22, 1, 30) || t >= at(22, 9)
    expect(backAt(put(at(22, 1)), at(22, 1), at(23, 0), there)).toBe(at(22, 9))
  })
  it('put away at 05:00: today is that day', () => {
    const there = (t: number) => t < at(22, 6) || (t >= at(22, 10) && t < at(22, 23)) || t >= at(23, 9)
    expect(backAt(put(at(22, 5)), at(22, 5), at(24, 0), there)).toBe(at(23, 9))
  })
  it('a break under three hours over 04:00 is no night; noon is the latest', () => {
    const there = (t: number) => t < at(22, 3) || t >= at(22, 5, 30)
    expect(backAt(put(at(21, 23)), at(21, 23), at(23, 0), there)).toBe(at(22, 12))
    // Nobody away at all, and nobody there at noon.
    expect(backAt(put(at(21, 23)), at(21, 23), at(23, 0), () => true)).toBe(at(22, 12))
    expect(backAt(put(at(21, 17)), at(21, 17), at(23, 0), () => false)).toBe(at(22, 12))
    expect(isNextDay('2026-12-21', at(22, 4), { from: at(22, 4) - AWAY_MS, to: at(22, 4) })).toBe(true)
  })
  it('three days away, with harNES closed: back at the first look', () => {
    const s = cleanLater(JSON.parse(JSON.stringify({ ...put(at(18, 17)), here: at(18, 18) })))
    const now = dawn(s, at(21, 7), true)
    expect(awayIds(now)).toEqual([])
    expect(now.back).toEqual({ a: 'day' })
  })
  it('a restart the same day leaves it put away', () => {
    const s = cleanLater(JSON.parse(JSON.stringify(put(at(21, 10)))))
    expect(awayIds(dawn(s, at(21, 15), true))).toEqual(['a'])
  })
  it('a clock set back does not hide it for good', () => {
    // It was put away while the clock was a year ahead.
    const s = put(at(21, 17) + 365 * 24 * HOUR)
    const there = (t: number) => t < at(21, 23) || t >= at(22, 9)
    expect(backAt(s, at(21, 17), at(23, 0), there)).toBe(at(22, 9))
    // And an hour back in the night neither loses it nor brings it early.
    const dst = dawn(put(at(21, 17)), at(21, 16), true)
    expect(awayIds(dst)).toEqual(['a'])
    expect(dst.here).toBe(at(21, 16))
  })
  it('a time zone change: the day is the one on the clock where you are', () => {
    zone('America/New_York')
    const s = dawn(put(at(21, 22)), at(21, 23), true)
    // 04:30 in New York is 10:30 in Paris, and noon there is the latest.
    const [morning, noon] = [at(22, 4, 30), at(22, 6)]
    zone('Europe/Paris')
    expect(awayIds(dawn(dawn(s, morning, true), noon, true))).toEqual([])
    // Three and a half hours after 23:00 in New York is 23:30 in Los Angeles: still the same day there.
    zone('America/New_York')
    const soon = at(22, 2, 30)
    zone('America/Los_Angeles')
    expect(awayIds(dawn(s, soon, true))).toEqual(['a'])
  })
  it('a day of 23 hours', () => {
    zone('America/New_York')
    const eve = new Date(2026, 2, 7, 22).getTime()
    const s = put(eve)
    expect(awayIds(dawn(s, new Date(2026, 2, 8, 3, 59).getTime(), true))).toEqual(['a'])
    expect(awayIds(dawn(s, new Date(2026, 2, 8, 4, 1).getTime(), true))).toEqual([])
  })
})

describe('coming back for news', () => {
  const needs: Needs = { own: 'asked', quests: ['ended x', 'asks y'] }
  const s = put(at(21, 10), needs)
  it('what was known is not news; a new question or failure is', () => {
    expect(hear(s, 'a', needs)).toEqual({ state: s, news: false })
    expect(hear(s, 'a', { ...needs, own: 'failed' }).news).toBe(true)
    expect(hear(s, 'a', { own: null, quests: ['ended z'] }).news).toBe(true)
    expect(awayIds(hear(s, 'a', { own: null, quests: ['ended z'] }).state)).toEqual([])
  })
  it('a question gone and asked again is news; a failure listed again is not', () => {
    const gone = hear(s, 'a', quiet)
    expect(gone.news).toBe(false)
    expect(hear(gone.state, 'a', { own: 'asked', quests: [] }).news).toBe(true)
    expect(hear(gone.state, 'a', { own: null, quests: ['asks y'] }).news).toBe(true)
    expect(hear(gone.state, 'a', { own: null, quests: ['ended x'] }).news).toBe(false)
  })
})

describe('the owner’s hand', () => {
  it('opened from LATER it is back; ALL BACK holds them until they are looked at', () => {
    const s = putAway(NOTHING_LATER, [{ id: 'a', needs: quiet }, { id: 'b', needs: quiet }], at(21, 10))
    expect(bringBack(s, ['a'], true)).toMatchObject({ away: { b: {} }, back: {} })
    const all = bringBack(s, ['a', 'b', 'nobody'], false)
    expect(all).toMatchObject({ away: {}, back: { a: 'asked', b: 'asked' } })
    expect(lookedAt(all, 'a').back).toEqual({ b: 'asked' })
    // Put away again, it is not waiting for a look.
    expect(putAway(all, [{ id: 'a', needs: quiet }], at(21, 11)).back).toEqual({ b: 'asked' })
  })
  it('an ejected pane takes its mark with it', () => {
    const s = put(at(21, 10))
    expect(onBoard(s, () => true)).toBe(s)
    expect(awayIds(onBoard(s, () => false))).toEqual([])
  })
})

describe('NEEDS YOU', () => {
  it('leaves out what is put away and leads with last night’s, idle ones too', () => {
    const pane = (id: string, status: string, needsReason: string | null, statusSince: number) =>
      ({ id, kind: 'agent', status, needsReason, statusSince }) as never as Parameters<typeof needsYouList>[0][number]
    const back = { d: 'day', e: 'asked' } as const
    const needs = needsYouList(
      [pane('a', 'needs-you', 'asked', 1), pane('b', 'needs-you', 'failed', 2), pane('c', 'idle', null, 3), pane('d', 'idle', null, 4), pane('e', 'idle', null, 5)],
      () => ({ count: 0, since: null }), (id) => id in back,
    )
    expect(sortLater(needs, { away: ['b'], back }).map((e) => [e.pane.id, e.why])).toEqual([['d', 'back'], ['a', 'help'], ['e', 'back']])
  })
})

describe('saved with the board', () => {
  it('comes back as it was; what cannot be read is not put away', () => {
    const s = putAway(NOTHING_LATER, [{ id: 'a', needs: { own: 'failed', quests: ['ended x'] } }], at(21, 10))
    const layout = serializeLayout({ ...EMPTY_LAYOUT, later: s })
    expect(parseLayout(JSON.stringify(layout))!.later).toEqual(s)
    const bad = { here: 'x', away: { a: { at: 'soon', day: '2026-12-21', own: null, quests: [] }, b: { at: 5, day: '2026-12-21', own: 'maybe', quests: [] }, c: { at: 5, day: '2026-12-21', own: null, quests: [3] }, d: null, g: { at: 5, own: null, quests: [] }, ok: { at: 5, day: '2026-12-21', own: null, quests: [] } }, back: { ok: 'day', e: 'day', f: 'never' } }
    expect(cleanLater(bad)).toEqual({ here: null, away: { ok: { at: 5, day: '2026-12-21', own: null, quests: [] } }, back: { e: 'day' } })
    for (const v of [null, 7, 'x', [], { away: [] }]) expect(cleanLater(v)).toEqual(NOTHING_LATER)
    // A board from before LATER.
    const { later: _none, ...old } = layout
    expect(parseLayout(JSON.stringify(old))!.later).toEqual(NOTHING_LATER)
  })
})

describe('main', () => {
  const merc = (id: string, more: object) => ({ agentId: id, state: 'left', attempt: '1', session: 's', profile: null, finishedAt: at(21, 9), ...more })
  const rig = (over: Partial<LaterDeps> = {}) => {
    const words = new Map<string, { status: never; needsReason: never }>()
    const say = (id: string, status: string, needsReason: string | null) => words.set(id, { status, needsReason } as never)
    const lists: Record<string, unknown[]> = {}
    const clock = { now: at(21, 10), version: 0 }
    const changed = vi.fn()
    const later = createLater({
      now: () => clock.now, present: () => true, settled: () => true, word: (id) => words.get(id) ?? null,
      lists: (id) => [{ kind: 'own', mercs: (lists[id] ?? []) as never }], asks: () => () => undefined, changed,
      // Everything here changes by hand: always read again.
      version: () => String(clock.version++), ...over,
    })
    return { words, say, lists, clock, changed, later }
  }
  it('a finished turn stays put away and says nothing; a new question comes back first', () => {
    const r = rig()
    r.say('a', 'needs-you', 'done')
    r.later.put(['a', 'gone', 7])
    expect(r.later.view()).toEqual({ away: ['a'], back: {} })
    r.say('a', 'working', null)
    expect(r.later.word('a')).toBe(true)
    r.say('a', 'needs-you', 'done')
    expect(r.later.word('a')).toBe(true)
    r.say('a', 'needs-you', 'asked')
    expect(r.later.word('a')).toBe(false)
    expect(r.later.view()).toEqual({ away: [], back: {} })
  })
  it('a quest that fails brings its pane back, one that finishes does not, and the closed panes the same', () => {
    for (const id of ['a', NOBODYS]) {
      const r = rig()
      r.say('a', 'idle', null)
      r.lists[id] = [merc('one', { outcome: { state: 'failed', at: at(21, 9) } })]
      r.later.put([id])
      r.lists[id]!.push(merc('two', { state: 'paid' }))
      r.later.tick()
      expect(r.later.away(id)).toBe(true)
      r.lists[id]!.push(merc('three', { outcome: { state: 'failed', at: at(21, 9) } }))
      expect(r.later.tick()).toBe(true)
      expect(r.later.away(id)).toBe(false)
    }
  })
  it('a failure whose run is named late is the same one; the next run’s is not', () => {
    const r = rig()
    r.say('a', 'idle', null)
    const failed = { outcome: { state: 'failed', at: at(21, 9) } }
    r.lists['a'] = [merc('one', { ...failed, attempt: null })]
    r.later.put(['a'])
    r.lists['a'] = [merc('one', { ...failed, attempt: 'run 1' })]
    r.later.tick()
    expect(r.later.away('a')).toBe(true)
    r.lists['a'] = [merc('one', { ...failed, attempt: 'run 2' })]
    r.later.tick()
    expect(r.later.away('a')).toBe(false)
  })
  it('a failure put away without a name is not the next run’s: that one brings its pane back', () => {
    const put = at(21, 10)
    const cases: Array<[string, object, boolean]> = [
      ['the same end, its run read by now', { finishedAt: at(21, 9), outcome: { state: 'failed', at: at(21, 9) } }, true],
      ['the next run, failed since', { finishedAt: put + 1, outcome: { state: 'failed', at: put + 1 } }, false],
      ['only what it ended after is known', { finishedAt: null, outcome: { state: 'failed', at: null, after: at(21, 9) } }, false],
      ['...and it had been seen over by then', { finishedAt: null, outcome: { state: 'failed', at: null, after: at(21, 9) }, endSeenAt: at(21, 9) }, true],
      ['nothing is known', { finishedAt: null, outcome: { state: 'failed', at: null } }, false],
    ]
    for (const [what, later, stays] of cases) {
      const r = rig()
      r.say('a', 'idle', null)
      r.lists['a'] = [merc('one', { outcome: { state: 'failed', at: at(21, 9) }, attempt: null })]
      r.later.put(['a'])
      r.lists['a'] = [merc('one', { ...later, attempt: 'run 2' })]
      r.clock.now += 60 * MIN
      r.later.tick()
      expect(r.later.away('a'), what).toBe(stays)
    }
    // Sent on and at work: its name is not taken either, so its failure is news when it comes.
    const r = rig()
    r.say('a', 'idle', null)
    r.lists['a'] = [merc('one', { outcome: { state: 'failed', at: at(21, 9) }, attempt: null })]
    r.later.put(['a'])
    r.lists['a'] = [merc('one', { state: 'working', attempt: 'run 2', finishedAt: null })]
    r.later.tick()
    expect(r.later.away('a')).toBe(true)
    r.lists['a'] = [merc('one', { attempt: 'run 2', finishedAt: put + 1, outcome: { state: 'failed', at: put + 1 } })]
    r.later.tick()
    expect(r.later.away('a')).toBe(false)
  })
  it('a job’s question is the same one when its file is written again, and new once it had gone', () => {
    const job = (attempt: string, open = true) => [{ kind: 'jobs', open: () => open, mercs: [merc('j', { attempt, ...(open ? {} : { state: 'working' }) })] }]
    let lists = job('t1')
    const r = rig({ lists: () => lists as never })
    r.say('a', 'idle', null)
    r.later.put(['a'])
    for (const [next, away] of [[job('t2'), true], [job('t3', false), true], [job('t4'), false]] as const) {
      lists = next
      r.later.tick()
      expect(r.later.away('a')).toBe(away)
    }
  })
  it('typing brings it back; being shown does not; opening it ends the wait for a look', () => {
    const r = rig()
    r.say('a', 'needs-you', 'asked')
    r.later.put(['a'])
    r.later.opened('a')
    expect(r.later.away('a')).toBe(true)
    r.later.typed('a')
    expect(r.later.view()).toEqual({ away: [], back: {} })
    r.later.put(['a'])
    r.later.back(['a'], false)
    expect(r.later.view().back).toEqual({ a: 'asked' })
    r.later.opened('a')
    expect(r.later.view().back).toEqual({})
  })
  it('nothing is news, and no pane is gone, before the board is back', () => {
    const ready = { yes: false }
    const r = rig({ settled: () => ready.yes })
    r.later.load(put(at(21, 9), { own: null, quests: [] }))
    expect(r.later.tick()).toBe(false)
    expect(r.later.away('a')).toBe(true)
    ready.yes = true
    r.later.tick()
    expect(r.later.away('a')).toBe(false)
  })
})

describe('what a status tick costs', () => {
  type Q = { agentId: string; state: string; attempt: string | null; session: string; profile: null; finishedAt: number; outcome: { state: string; at: number } | null }
  const quest = (id: string, state: string, attempt: string | null): Q => ({ agentId: id, state: state === 'failed' ? 'left' : state === 'work' ? 'working' : 'paid', attempt, session: 's', profile: null, finishedAt: at(21, 9), outcome: state === 'failed' ? { state: 'failed', at: at(21, 9) } : null })
  function board() {
    const b = { now: at(21, 10), version: 0, reads: 0, words: {} as Record<string, unknown>, lists: {} as Record<string, Q[]>, asks: {} as Record<string, number | null | 'filed'> }
    const make = (version: () => string) => createLater({
      now: () => b.now, present: () => true, settled: () => true, word: (id) => (b.words[id] ?? null) as never,
      lists: (id) => { b.reads += 1; return [{ kind: 'own', mercs: (b.lists[id] ?? []) as never }] }, asks: () => (k) => b.asks[k], version, changed: () => {},
    })
    return { b, make }
  }
  it('a pane’s quests are gone through when something changed, or every few seconds, and not in between', () => {
    const { b, make } = board()
    b.words['a'] = { status: 'idle', needsReason: null }
    const l = make(() => String(b.version))
    l.put(['a'])
    l.tick()
    const from = b.reads
    for (let i = 0; i < 20; i++) { b.now += 150; l.tick() }
    expect(b.reads).toBe(from)
    b.version += 1
    l.tick()
    expect(b.reads).toBeGreaterThan(from)
    const then = b.reads
    b.now += REREAD_MS
    l.tick()
    expect(b.reads).toBeGreaterThan(then)
  })
  it('and it comes to the same as going through them every time, over 400 random boards', () => {
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    for (let run = 0; run < 400; run++) {
      const { b, make } = board()
      const ids = ['a', 'b', NOBODYS]
      for (const id of ids) { b.words[id] = { status: 'idle', needsReason: null }; b.lists[id] = [] }
      const each = make(() => String(b.reads))
      const lazy = make(() => String(b.version))
      for (let step = 0; step < 25; step++) {
        const id = ids[rnd(3)]!
        const what = rnd(8)
        if (what === 0) { each.put([id]); lazy.put([id]) }
        else if (what === 1) { const opened = rnd(2) === 0; each.back([id], opened); lazy.back([id], opened) }
        else if (what <= 3) b.words[id] = [{ status: 'idle', needsReason: null }, { status: 'needs-you', needsReason: 'asked' }, { status: 'needs-you', needsReason: 'failed' }, { status: 'working', needsReason: null }][rnd(4)]
        else if (what <= 6) {
          const q = `q${rnd(4)}`
          b.lists[id] = [...b.lists[id]!.filter((m) => m.agentId !== q), quest(q, ['done', 'failed', 'work'][rnd(3)]!, [null, 'r1', 'r2'][rnd(3)]!)]
          b.version += 1
        }
        b.now += 150
        each.tick()
        lazy.tick()
        expect(lazy.view(), `run ${run} step ${step}`).toEqual(each.view())
        expect(lazy.saved()).toEqual(each.saved())
      }
    }
  })
})

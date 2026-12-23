/**
 * THE FILING RULE.
 *  - A quest that needs the owner is filed only when the owner has looked at it since it began asking, and 24 hours have passed since that look.
 *  - Until then it stays. When its pane works again it goes back to waiting, and asks afresh when the pane stops.
 *  - A new ending, or a return to work, forgets the old ask. After /clear, old quests ask at once.
 *  - First start after the upgrade: what ended more than 24 hours before is filed already.
 *  - It waits while the agent itself works, then at most an hour while only other jobs keep the card at WORKING.
 *
 * THE ADAPTER below is the only part that knows askBook's shape (as of 17:42).
 */
import { describe, expect, it } from 'vitest'
import { AskBook, askPlace, cleanAsks } from '../src/main/askBook'
import { askKey, questView } from '@core/questView'
import type { Mercenary } from '@shared/types'

const SETTLED = 30_000

// --- the adapter ---
type Pane = { agent: boolean; card: boolean }
const LOOK = ['looked', 'look', 'noteLooked', 'markLooked', 'sawRow'].find((n) => typeof (AskBook.prototype as never as Record<string, unknown>)[n] === 'function')
class Rule {
  place = askPlace('p1', 'before')
  constructor(public book = new AskBook()) {}
  /** /clear: the pane goes on under a new conversation. */
  clear(now: number) { this.place = askPlace('p1', 'after'); this.book.settle(new Set([this.place]), now) }
  /** Main looks at the pane's rows. `agent`: the agent itself is working. `card`: its card says WORKING. */
  /** Twice, half a minute apart: main looks many times a second, and an idle agent may be given a few seconds to be told. */
  note(m: Mercenary, p: Pane, now: number) { for (const t of [now, now + SETTLED]) (this.book.note as (...a: unknown[]) => unknown)(this.place, [{ kind: 'hired', mercs: [m] }], p.card, t, p.agent) }
  look(m: Mercenary, now: number) { (this.book as never as Record<string, (...a: unknown[]) => unknown>)[LOOK!]!([askKey('hired', m)], now) }
  stand(m: Mercenary, p: Pane, now: number): string {
    const v = questView([{ kind: 'hired', mercs: [m], pane: { working: p.card, agentWorking: p.agent, asks: this.book.view() } as never }], now)
    return v.needsYou.length ? 'needs-you' : v.uncollected.length ? 'waiting' : v.atWork.length ? 'at-work' : 'filed'
  }
  at(m: Mercenary, p: Pane, now: number) { this.note(m, p, now); return this.stand(m, p, now + SETTLED) }
  restart(now: number) { return new Rule(new AskBook(cleanAsks(JSON.parse(JSON.stringify(this.book.saved(now)))))) }
}

// --- the cases ---
const T = Date.UTC(2026, 11, 21, 9)
const MIN = 60_000
const HOUR = 60 * MIN
const STOPPED: Pane = { agent: false, card: false }
const WORKS: Pane = { agent: true, card: true }
const OTHERS: Pane = { agent: false, card: true }
const job = (over: Partial<Mercenary> = {}): Mercenary => ({ agentId: 'j1', label: 'Count ferns', agentType: 'codex', model: null, state: 'left', currentTool: null, tokens: 0, hasReport: true, finishedAt: T, startedAt: T - HOUR, parentKey: null, attempt: 'turn:1', receipt: { state: 'unconfirmed', at: null }, ...over }) as Mercenary
const running = (): Mercenary => job({ state: 'working', finishedAt: null, receipt: undefined })
const begun = (p: Pane) => { const r = new Rule(); r.note(running(), p, T - MIN); return r }

describe('with no look', () => {
  it('ten days on, it still needs the owner', () => {
    const r = begun(STOPPED)
    for (const h of [0, 1, 25, 100, 240]) expect(r.at(job(), STOPPED, T + h * HOUR), `${h} h`).toBe('needs-you')
  })
  it('also when it ended while harNES was closed for the weekend', () => {
    const r = begun(STOPPED).restart(T)
    expect(r.at(job({ finishedAt: T + 3 * HOUR }), STOPPED, T + 62 * HOUR)).toBe('needs-you')
  })
  it('works again: waiting; stops: asks, however long that took', () => {
    const r = begun(WORKS)
    expect(r.at(job(), WORKS, T)).toBe('waiting')
    expect(r.at(job(), STOPPED, T + HOUR)).toBe('needs-you')
    expect(r.at(job(), WORKS, T + HOUR + MIN)).toBe('waiting')
    expect(r.at(job(), WORKS, T + 30 * HOUR)).toBe('waiting')
    expect(r.at(job(), STOPPED, T + 31 * HOUR)).toBe('needs-you')
  })
  it('lost for one look, running again, failed two days later: asks', () => {
    const r = begun(STOPPED)
    expect(r.at(job({ uncertain: { state: 'lost-contact', since: T } } as Partial<Mercenary>), STOPPED, T)).toBe('needs-you')
    r.note(running(), STOPPED, T + MIN)
    expect(r.at(job({ finishedAt: T + 48 * HOUR }), STOPPED, T + 48 * HOUR)).toBe('needs-you')
  })
  it('only other jobs keep the card at WORKING: it waits an hour at most', () => {
    const r = begun(OTHERS)
    expect(r.at(job(), OTHERS, T)).toBe('waiting')
    expect(r.at(job(), OTHERS, T + 59 * MIN)).toBe('waiting')
    expect(r.at(job(), OTHERS, T + 61 * MIN)).toBe('needs-you')
  })
})

describe.skipIf(!LOOK)('with a look', () => {
  it('filed 24 hours after the look, not after the end, and not a minute before', () => {
    const r = begun(STOPPED); r.note(job(), STOPPED, T)
    r.look(job(), T + 30 * HOUR)
    expect(r.at(job(), STOPPED, T + 53 * HOUR + 59 * MIN)).toBe('needs-you')
    expect(r.at(job(), STOPPED, T + 54 * HOUR + MIN)).toBe('filed')
  })
  it('a second look does not start the day again', () => {
    const r = begun(STOPPED); r.note(job(), STOPPED, T)
    r.look(job(), T + HOUR); r.look(job(), T + 20 * HOUR)
    expect(r.at(job(), STOPPED, T + 25 * HOUR + MIN)).toBe('filed')
  })
  it('a look while it was only waiting does not count', () => {
    const r = begun(WORKS); r.note(job(), WORKS, T)
    r.look(job(), T + MIN)
    r.note(job(), STOPPED, T + HOUR)
    expect(r.at(job(), STOPPED, T + 40 * HOUR)).toBe('needs-you')
  })
  it('a look from before the pane worked again does not count for the next ask', () => {
    const r = begun(STOPPED); r.note(job(), STOPPED, T); r.look(job(), T + MIN)
    r.note(job(), WORKS, T + HOUR); r.note(job(), STOPPED, T + 2 * HOUR)
    expect(r.at(job(), STOPPED, T + 40 * HOUR)).toBe('needs-you')
  })
  it('a look at an ending it came back from does not count for the next one', () => {
    const r = begun(STOPPED); r.note(job(), STOPPED, T); r.look(job(), T + MIN)
    r.note(running(), STOPPED, T + HOUR)
    const again = job({ finishedAt: T + 2 * HOUR })
    r.note(again, STOPPED, T + 2 * HOUR)
    expect(r.at(again, STOPPED, T + 40 * HOUR)).toBe('needs-you')
  })
  it('the look and the ask outlive a restart', () => {
    const r = begun(STOPPED); r.note(job(), STOPPED, T); r.look(job(), T + HOUR)
    const s = r.restart(T + 2 * HOUR)
    expect(s.at(job(), STOPPED, T + 20 * HOUR)).toBe('needs-you')
    expect(s.at(job(), STOPPED, T + 25 * HOUR + MIN)).toBe('filed')
  })
})

describe('/clear', () => {
  it('a quest that waited on the old conversation asks at once, though the pane works on', () => {
    const r = begun(WORKS)
    expect(r.at(job(), WORKS, T)).toBe('waiting')
    r.clear(T + MIN)
    expect(r.stand(job(), WORKS, T + MIN)).toBe('needs-you')
    expect(r.at(job(), WORKS, T + 5 * MIN)).toBe('needs-you')
    expect(r.at(job(), WORKS, T + 48 * HOUR)).toBe('needs-you')
  })
})

describe('the first start with this rule: nothing saved', () => {
  it('what ended a day before is filed, what ended since asks, and both stay so', () => {
    const old = new Rule(); const fresh = new Rule()
    const before = job({ finishedAt: T - 24 * HOUR - MIN }); const since = job({ finishedAt: T - 23 * HOUR })
    expect(old.at(before, STOPPED, T)).toBe('filed')
    expect(fresh.at(since, STOPPED, T)).toBe('needs-you')
    expect(old.at(before, WORKS, T + HOUR)).toBe('filed')
    expect(fresh.at(since, STOPPED, T + 72 * HOUR)).toBe('needs-you')
  })
})

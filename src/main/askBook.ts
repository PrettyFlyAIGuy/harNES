/**
 * WHICH ENDINGS ARE ASKING FOR THE OWNER, and whether they have looked.
 * Nothing is filed unseen: an ending nobody collected asks until
 * the owner has looked at it, and is filed a day after that look (or at once
 * when it is opened, dismissed, cleared or delivered: core/questView). Every
 * quest goes through here, those no pane owns too, and nothing here ages by
 * itself.
 *
 *   open      at work, or waiting on the owner's answer. Remembered, so that one
 *             found ended at the next start is news, however long ago it ended.
 *   waits     it ended, and its pane's agent may still collect it: the agent is
 *             at work, or its card still says WORKING for something else, for
 *             COLLECT_GRACE_MS at most. And COLLECT_SETTLE_MS in any case: an
 *             idle agent is told a moment after the job ends.
 *   reading   it ended before harNES started, and the chats that say whether its agent was told are not read to the
 *             end (main/deciding). After an update every chat is read again from its first line, and 57 quests asked at
 *             once, nearly all told long ago (2026-12-23). It asks when they are read, cannot be read, or the reading
 *             gets nowhere. What harNES saw at work since it started never waits for this, nor one that has asked
 *             before with its chats read (`read`).
 *   asks      nobody will collect it now. Its pane at work again: it waits
 *             again, and asks afresh when that stops, the old look forgotten.
 *   filed     looked at a day ago. That is the end of it.
 *
 * An ending harNES first meets a day after its own evidence, with no memory of
 * it open, is filed already: opening an old session, or the first start of
 * this rule, raises nothing.
 *
 * Saved with the quest records. `place` is the pane AND the conversation a quest
 * belongs to: after /clear nobody is left who could collect the old one's.
 */

import { askKey, COLLECT_GRACE_MS, COLLECT_SETTLE_MS, questAskFrom, questEndAt, QUEST_FRESH_MS, questStanding, type QuestAsk, type QuestAsks } from '@core/questView'
import { helperId } from '@core/quests'
import type { MercList } from '@core/subagents'
import { DecidingPace, type Deciding } from './deciding'
import type { Mercenary } from '@shared/types'

/** At most this many filed ones are kept beside the unanswered (bounded). */
export const ASKS_MAX = 5_000

export type AskState = 'open' | 'waits' | 'reading' | 'asks' | 'filed'
/** `since`: when it came to this state. `looked`: the owner's first look since it began to ask. `seen`: when a list last named it. `read`: it asked with its chats read. */
export interface SavedAsk { key: string; state: AskState; since: number; looked: number | null; place: string; seen: number; read?: true }
type Ask = Omit<SavedAsk, 'key'>

/** A pane and the conversation it is on; `''` when it has none harNES can name. */
export const askPlace = (paneId: string, sessionId: string | null | undefined): string => `${paneId}\u0000${sessionId ?? ''}`
/** Where the quests no pane owns are: nobody is there to collect them. */
export const NO_PLACE = askPlace('', null)

/** An open quest's key: without its attempt, which some kinds rename as it ends (a Claude job's is its phase). */
const openKey = (kind: string, m: Mercenary): string => `open ${askKey(kind, { ...m, attempt: null })}`

/** Less than `ms` since `t`? These times are saved, so on the wall clock: one still to come means it was set back, and the wait is over. */
const within = (t: number, now: number, ms: number): boolean => now >= t && now - t < ms

export class AskBook {
  private asks = new Map<string, Ask>()
  /** The ids `awaits` answers by; null: something changed since. */
  private index: Set<string> | null = null
  /** When each place's agent was last found stopped, while it stays so. */
  private stopped = new Map<string, number>()

  /**
   * `before`: THE UPGRADE RULE. At the first start of
   * a version that keeps this book, what had ended more than a day earlier is
   * filed, whether the version before still listed it or not. Null: no such start.
   */
  constructor(saved: readonly SavedAsk[] = [], readonly before: number | null = null) {
    for (const { key, ...a } of saved) this.asks.set(key, a)
  }

  /** Since when a quest that was `reading` is decided, by key: what one reader found (a helper its lead stopped) another needs a look to use. */
  private readonly decided = new Map<string, number>()
  private readonly pace = new DecidingPace()
  /** When harNES started, on the clock the ends are dated by: what is older is known only from the records. */
  private from = -Infinity
  private steady = 0
  /** This run's start, and a clock nobody sets back. The wall clock set back: the start goes back with it, or what ends from then on would read as old. */
  began(at: number, now: number, steady: number): void {
    this.from = Math.min(this.from === -Infinity ? at : this.from, now)
    this.steady = steady
  }

  /** Those that ask because their chat cannot be read. */
  unreadable(): string[] {
    return [...this.pace.blocked].filter((k) => this.asks.get(k)?.state === 'asks')
  }

  /**
   * One place's lists as just published. `card`: its card says WORKING; `agent`: the agent itself is at work; `deciding`:
   * what is still to be read before anybody can say whether a quest's agent was told. Returns whether anything changed.
   */
  note(place: string, lists: readonly MercList[], card: boolean, now: number, agent = card, deciding: (kind: string, m: Mercenary) => Deciding | null = () => null): boolean {
    if (agent) this.stopped.delete(place)
    else if (!this.stopped.has(place)) this.stopped.set(place, now)
    // MAY ITS AGENT STILL COLLECT WHAT ENDED AT `ended`? While it is at work; and while its card says WORKING for
    // something else, for an hour from whichever came later: the agent stopping, or the quest ending.
    const collects = (ended: number): boolean => agent || (card && within(Math.max(this.stopped.get(place)!, ended), now, COLLECT_GRACE_MS))
    let changed = false
    for (const l of lists) {
      for (const m of l.mercs) {
        const key = askKey(l.kind, m)
        const open = openKey(l.kind, m)
        const awaits = l.open?.(m) === true
        // Where it stands by itself: open, settled (delivered, opened), or for somebody to collect.
        const s = questStanding(m, now, awaits, { working: false, asked: now })
        if (s === 'at-work' || awaits) {
          // Going on, or going on again: whatever it asked before is forgotten.
          if (this.asks.delete(key)) changed = true
          const was = this.asks.get(open)
          // THE CONVERSATION IT WAS STARTED IN stays its place: a /clear while it runs does not hand it to the next one.
          if (was) was.seen = now
          else { this.asks.set(open, { state: 'open', since: now, looked: null, place, seen: now }); changed = true }
          continue
        }
        const wasOpen = this.asks.get(open)
        if (wasOpen) { this.asks.delete(open); changed = true }
        let a = this.asks.get(key)
        // ITS RUN HAS A NAME NOW: what was asked while its record could not be read is asked of this run.
        if (!a && m.attempt != null) {
          const unnamed = askKey(l.kind, { ...m, attempt: null })
          const was = this.asks.get(unnamed)
          // Never a FILED one, nor a look from before this end: that was at the end somebody saw, and this run may be the next.
          const end = Math.max(questEndAt(m) ?? now, questAskFrom(m) ?? now)
          if (was && was.state !== 'filed') { this.asks.delete(unnamed); this.asks.set(key, (a = { ...was, looked: was.looked !== null && was.looked < end ? null : was.looked })); changed = true }
        }
        if (s !== 'needs-you') {
          if (a) { this.asks.delete(key); changed = true }
          continue
        }
        // KNOWN ONLY FROM RECORDS NOT READ YET: nothing since harNES started says it was at work, and it has not asked with them read.
        const last = questEndAt(m) ?? questAskFrom(m)
        const unread = a?.read || a?.state === 'filed' ? null : deciding(l.kind.replace(/^\u0000/, ''), m)
        const quiet = unread !== null && last !== null && Math.max(last, m.aliveAt ?? last) < this.from && this.pace.holds(key, unread, this.steady)
        if (!a) {
          const from = questAskFrom(m)
          if (!wasOpen && from !== null && now - from >= QUEST_FRESH_MS) continue
          // By the latest evidence of its end, not by when this version first saw it over; a row the version before
          // left at work is open here only until its end is read.
          // Found at work by a look since, it ended after that look, however old the last line it wrote.
          const by = questEndAt(m) ?? from
          const ended = by === null ? null : Math.max(by, m.aliveAt ?? by)
          if (this.before !== null && ended !== null && ended < this.before) {
            this.asks.set(key, { state: 'filed', since: now, looked: null, place, seen: now })
            changed = true
            continue
          }
          a = { state: 'waits', since: now, looked: null, place: wasOpen?.place ?? place, seen: now }
          this.asks.set(key, a)
          changed = true
          // Met already over: whoever could have been told has been, or will not be.
          if (quiet) a.state = 'reading'
          else if (!wasOpen && !collects(now)) Object.assign(a, { state: 'asks' }, unread ? {} : { read: true })
          continue
        }
        a.seen = now
        if (a.state === 'filed') continue
        if (quiet) {
          this.decided.delete(key)
          if (a.state !== 'reading') { a.state = 'reading'; changed = true }
          continue
        }
        if (a.state === 'reading') {
          if (!this.decided.has(key)) this.decided.set(key, now)
          if (!this.pace.blocked.has(key) && within(this.decided.get(key)!, now, COLLECT_SETTLE_MS)) continue
          this.decided.delete(key)
          // One the owner has looked at asks as it did, its look kept; any other as one that has waited since it was first met.
          a.state = a.looked !== null ? 'asks' : 'waits'
          changed = true
        }
        if (!unread) this.pace.forget(key)
        if (a.state === 'asks' && a.looked !== null && now - a.looked >= QUEST_FRESH_MS) {
          a.state = 'filed'
          changed = true
          continue
        }
        const waits = a.place === place && collects(a.state === 'waits' ? a.since : 0)
        const settling = a.state === 'waits' && within(a.since, now, COLLECT_SETTLE_MS)
        const next = waits || settling ? 'waits' : 'asks'
        if (next !== a.state) { Object.assign(a, { state: next, since: now, looked: null }); changed = true }
        if (next === 'asks' && !unread && !a.read) { a.read = true; changed = true }
      }
    }
    if (changed) this.index = null
    return changed
  }

  /**
   * IS THIS ONE NOT DONE WITH: at work when it was last listed, or ended and the
   * owner has yet to look (nothing is filed unseen)? The features list it, and
   * keep its record, for as long, however old its end. `session`: whose helper.
   */
  awaits(agentId: string, session?: string | null): boolean {
    if (!this.index) {
      this.index = new Set()
      for (const [k, a] of this.asks) {
        if (a.state === 'filed') continue
        try {
          const [, , sess, id] = JSON.parse(k.replace(/^open /, '')) as [string, string | null, string | null, string]
          this.index.add(helperId(id)).add(`${sess}|${helperId(id)}`)
        } catch { /* a key from elsewhere names nothing */ }
      }
    }
    return this.index.has(session === undefined ? helperId(agentId) : `${session}|${helperId(agentId)}`)
  }

  /** When each open quest was first missed from the lists, in this run. */
  private missed = new Map<string, number>()
  /**
   * AN OPEN QUEST NO LIST NAMES ANY MORE, for a day with harNES running: another
   * row stands for it (the shell that ran a Codex job), or it finished cleanly.
   * Forgotten, or its record would be kept for good. One that asks is never
   * forgotten here. Called after every list was noted, at the same `now`.
   */
  sweep(now: number): boolean {
    let changed = false
    for (const [k, a] of this.asks) {
      if (a.state !== 'open' || a.seen === now) { this.missed.delete(k); continue }
      const since = this.missed.get(k)
      if (since === undefined || since > now) this.missed.set(k, now)
      else if (now - since >= QUEST_FRESH_MS) { this.asks.delete(k); this.missed.delete(k); changed = true }
    }
    if (changed) this.index = null
    return changed
  }

  /** The places on the board. A quest that waits on one that is not there (closed, cleared, not brought back) asks. */
  settle(places: ReadonlySet<string>, now: number): boolean {
    let changed = false
    for (const a of this.asks.values()) {
      if (a.state !== 'waits' || places.has(a.place) || places.has(askPlace(a.place.split('\u0000')[0]!, null))) continue
      Object.assign(a, { state: 'asks', since: now, looked: null })
      changed = true
    }
    if (changed) this.index = null
    return changed
  }

  /** The owner looked at these (sawAsking says which). Only what is asking takes it, and only its first look. */
  looked(keys: Iterable<string>, now: number): boolean {
    let changed = false
    for (const k of keys) {
      const a = this.asks.get(k)
      if (a?.state === 'asks' && a.looked === null) { a.looked = now; changed = true }
    }
    return changed
  }

  /** What `view` says of one, without the rest. */
  said(key: string): QuestAsk | undefined {
    const a = this.asks.get(key)
    return !a || a.state === 'open' ? undefined : a.state === 'waits' ? null : a.state === 'filed' || a.state === 'reading' ? a.state : a.since
  }

  /** What the window draws by: null while it waits, since when it asks, or filed. */
  view(): QuestAsks {
    const out: Record<string, QuestAsk> = {}
    for (const [k, a] of this.asks) if (a.state !== 'open') out[k] = a.state === 'waits' ? null : a.state === 'filed' || a.state === 'reading' ? a.state : a.since
    return out
  }

  saved(_now?: number): SavedAsk[] {
    return bounded([...this.asks].map(([key, a]) => ({ key, ...a })))
  }
}

/** How long an unanswered one that no list names is kept, on the board's own time. */
const GONE_MS = 30 * 24 * 60 * 60_000

/** The filed ones are cut to ASKS_MAX, the latest listed kept. One still unanswered is never cut. */
function bounded(all: SavedAsk[]): SavedAsk[] {
  const filed = all.filter((a) => a.state === 'filed').sort((x, y) => y.seen - x.seen)
  const open = all.filter((a) => a.state !== 'filed').sort((x, y) => y.seen - x.seen)
  // Dismissed or cleared, it left the lists for good: gone a month after the latest one listed (never by the clock: harNES may have been closed).
  const rest = open.filter((a) => a.seen >= open[0]!.seen - GONE_MS)
  return [...rest, ...filed.slice(0, Math.max(0, ASKS_MAX - rest.length))]
}

const STATES: ReadonlySet<unknown> = new Set(['open', 'waits', 'reading', 'asks', 'filed'])
/** Saved asks from anywhere off disk. */
export function cleanAsks(v: unknown): SavedAsk[] {
  if (!Array.isArray(v)) return []
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x)
  return bounded(v.filter((x): x is SavedAsk => {
    const a = x as SavedAsk | null
    return !!a && typeof a === 'object' && typeof a.key === 'string' && STATES.has(a.state) && num(a.since) && (a.looked === null || num(a.looked)) && typeof a.place === 'string' && num(a.seen)
  }).map(({ key, state, since, looked, place, seen, read }) => ({ key, state, since, looked, place, seen, ...(read === true ? { read } : {}) })))
}

/** A quest's row that could be read in the quest log (core/questView askKey), and since when without a break. */
export interface Shown { key: string; since: number }

/**
 * THE QUESTS SOMEBODY SAW ASKING. A person counts as there for a minute after
 * they last touched the Mac, and a quest can fail in that minute to an empty
 * chair: so there must have been a touch after it began to ask AND after it
 * came on screen.
 */
export function sawAsking(shown: Iterable<Shown>, asks: QuestAsks, touchedSince: (t: number) => boolean): string[] {
  const out: string[] = []
  for (const s of shown) {
    const asked = asks[s.key]
    if (typeof asked === 'number' && touchedSince(Math.max(asked, s.since))) out.push(s.key)
  }
  return out
}

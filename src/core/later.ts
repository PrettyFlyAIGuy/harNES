/**
 * LATER: what the owner put away until tomorrow. Eight red cards
 * hid the two that needed them today, and "I'd rather do the later myself", so
 * nothing is ever put away by harNES.
 *
 *   PUT AWAY    by a press only (putAway). Its card leaves NEEDS YOU and every
 *               count and mark made from it, and lies in LATER at the foot of
 *               the party list, its status told truly.
 *   COMES BACK  - when the owner asks for it: opened from LATER, typed into,
 *                 or ALL BACK (bringBack);
 *               - when something NEW needs them there (hear): a question or a
 *                 failure, the pane's or a quest's, that was not standing when
 *                 it was put away. A finished turn or quest is not one.
 *               - the next day (dawn): the first time somebody is back after
 *                 three hours or more away that ran past 04:00, and at noon at
 *                 the latest. These lead NEEDS YOU, above today's.
 *
 * WHAT CAME BACK WAITS FOR A LOOK (`back`): it is in NEEDS YOU until it is
 * opened, whatever its status says by then. A reply nobody read can be over by
 * morning, and it was put away as something to do.
 *
 * IT ONLY SORTS. Nothing here marks anything seen, filed or dismissed, and what
 * needs the owner is decided elsewhere (core/cardStatus, core/questView) and
 * handed in. Times are the wall clock's, because a day is. Pure.
 */

/** This long away, past DAY_STARTS_AT, is a night. */
export const AWAY_MS = 3 * 60 * 60 * 1000
/** Before this hour it is still last night. */
export const DAY_STARTS_AT = 4
/** Back at this hour whether anybody was away or not. */
export const NOON = 12
/** A clock this far behind a mark was set back; less is a clock being kept right. */
const SET_BACK_MS = 60 * 1000

export type OwnNeed = 'asked' | 'failed'

/**
 * What needs the owner in one place now, as far as LATER asks: its own question
 * or failure, and the names of its quests' ones. `asks …` is a question, which
 * can be put again; any other name is an end, which happens once.
 */
export interface Needs { own: OwnNeed | null; quests: readonly string[] }
const isQuestion = (name: string): boolean => name.startsWith('asks ')

export interface LaterMark {
  /** When it was put away. */
  at: number
  /**
   * The day it was put away on, as the clock there said (`2026-12-21`; before
   * 04:00 it is still the day before). Kept, because the next day is the one
   * after it wherever the Mac wakes up.
   */
  day: string
  /** The needs that were standing then: known, so not news. A question is forgotten once it is gone. */
  own: OwnNeed | null
  quests: string[]
}

export interface LaterState {
  /** When somebody was last at harNES. */
  here: number | null
  /** What is put away, by pane id (or the id of the entry for closed panes). */
  away: Readonly<Record<string, LaterMark>>
  /** What came back and has not been looked at: `day` leads NEEDS YOU. */
  back: Readonly<Record<string, 'day' | 'asked'>>
}

export const NOTHING_LATER: LaterState = { here: null, away: {}, back: {} }

const without = <V>(r: Readonly<Record<string, V>>, ids: ReadonlySet<string>): Record<string, V> =>
  Object.fromEntries(Object.entries(r).filter(([id]) => !ids.has(id)))

export const isAway = (s: LaterState, id: string): boolean => Object.hasOwn(s.away, id)

/** The owner pressed LATER on these. */
export function putAway(s: LaterState, places: ReadonlyArray<{ id: string; needs: Needs }>, now: number): LaterState {
  const fresh = places.filter((p) => !isAway(s, p.id))
  if (fresh.length === 0) return s
  const marks = fresh.map((p): [string, LaterMark] => [p.id, { at: now, day: dayOf(now), own: p.needs.own, quests: [...new Set(p.needs.quests)] }])
  // Whoever pressed it is here.
  return { here: now, away: { ...s.away, ...Object.fromEntries(marks) }, back: without(s.back, new Set(fresh.map((p) => p.id))) }
}

/** The owner wants these again. `opened`: by opening one, which is the look; ALL BACK is not. */
export function bringBack(s: LaterState, ids: readonly string[], opened: boolean): LaterState {
  const mine = new Set(ids.filter((id) => isAway(s, id)))
  if (mine.size === 0) return s
  const back = opened ? s.back : { ...s.back, ...Object.fromEntries([...mine].map((id) => [id, 'asked' as const])) }
  return { ...s, away: without(s.away, mine), back }
}

/** The owner looked at this pane: it needs no holding in NEEDS YOU any more. */
export function lookedAt(s: LaterState, id: string): LaterState {
  return Object.hasOwn(s.back, id) ? { ...s, back: without(s.back, new Set([id])) } : s
}

/**
 * WHAT NEEDS THE OWNER THERE NOW. Something new brings it back. A question that
 * no longer stands is forgotten, so one asked again is new: better one card too
 * many than a question nobody sees. A quest's end is remembered, so a list read
 * late (every one is, after a start) makes no news of it. `news`: it came back.
 */
export function hear(s: LaterState, id: string, needs: Needs): { state: LaterState; news: boolean } {
  const m = s.away[id]
  if (!m) return { state: s, news: false }
  const known = new Set(m.quests)
  if ((needs.own !== null && needs.own !== m.own) || needs.quests.some((q) => !known.has(q))) {
    return { state: { ...s, away: without(s.away, new Set([id])) }, news: true }
  }
  const standing = new Set(needs.quests)
  const quests = m.quests.filter((q) => !isQuestion(q) || standing.has(q))
  if (needs.own === m.own && quests.length === m.quests.length) return { state: s, news: false }
  return { state: { ...s, away: { ...s.away, [id]: { ...m, own: needs.own, quests } } }, news: false }
}

/**
 * A QUEST'S END HAS ITS OWN NAME NOW: it was put away under `from`, before the
 * run it ended could be read. The same end, so not news; the old name is spent,
 * and the next run's end is.
 */
export function named(s: LaterState, id: string, from: string, to: string): LaterState {
  const m = s.away[id]
  if (!m || from === to || !m.quests.includes(from) || m.quests.includes(to)) return s
  return { ...s, away: { ...s.away, [id]: { ...m, quests: m.quests.map((q) => (q === from ? to : q)) } } }
}

/** The day `t` belongs to, on this Mac's own calendar. */
export function dayOf(t: number): string {
  const d = new Date(t)
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (d.getHours() < DAY_STARTS_AT ? 1 : 0), NOON)
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
}

/** Is what was put away on `day` due? `away`: the break that somebody just came back from, or null. */
export function isNextDay(day: string, now: number, away: { from: number; to: number } | null): boolean {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const dawn = new Date(y, m - 1, d + 1, DAY_STARTS_AT).getTime()
  if (now < dawn) return false
  if (now >= new Date(y, m - 1, d + 1, NOON).getTime()) return true
  return away !== null && away.to - away.from >= AWAY_MS && away.from < dawn && away.to >= dawn
}

/**
 * THE CLOCK, asked every second or so. `present`: somebody is at harNES now.
 * The break is from when somebody last was, whether harNES ran through it or
 * not. A clock found set back takes the marks with it: one dated in a future
 * that is not coming would hide its card until then.
 */
export function dawn(s: LaterState, now: number, present: boolean): LaterState {
  let away = s.away
  const ahead = Object.entries(away).filter(([, m]) => m.at - now > SET_BACK_MS)
  if (ahead.length) away = { ...away, ...Object.fromEntries(ahead.map(([id, m]) => [id, { ...m, at: now, day: dayOf(now) }])) }
  const from = s.here === null ? null : Math.min(s.here, now)
  const gone = present && from !== null ? { from, to: now } : null
  const due = Object.keys(away).filter((id) => isNextDay(away[id]!.day, now, gone))
  const here = present ? now : from
  if (due.length === 0) return here === s.here && away === s.away ? s : { ...s, here, away }
  return { here, away: without(away, new Set(due)), back: { ...s.back, ...Object.fromEntries(due.map((id) => [id, 'day' as const])) } }
}

/** Only what is still on the board: an ejected pane takes its mark with it. */
export function onBoard(s: LaterState, has: (id: string) => boolean): LaterState {
  const gone = new Set([...Object.keys(s.away), ...Object.keys(s.back)].filter((id) => !has(id)))
  return gone.size === 0 ? s : { ...s, away: without(s.away, gone), back: without(s.back, gone) }
}

/**
 * NEEDS YOU WITHOUT WHAT IS PUT AWAY, and with what came back: last night's
 * first, then the rest as they came.
 */
export function sortLater<E extends { pane: { id: string } }>(
  needs: readonly E[],
  later: { away: readonly string[]; back: Readonly<Record<string, 'day' | 'asked'>> },
): E[] {
  const away = new Set(later.away)
  const here = needs.filter((e) => !away.has(e.pane.id))
  const lead = (e: E): boolean => later.back[e.pane.id] === 'day'
  return [...here.filter(lead), ...here.filter((e) => !lead(e))]
}

const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0
const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

/** Off the disk. A mark that cannot be read is no mark: its card is where it can be seen. */
export function cleanLater(v: unknown): LaterState {
  const d = object(v)
  const away: Record<string, LaterMark> = {}
  for (const [id, raw] of Object.entries(object(d['away']))) {
    const m = object(raw)
    const own = m['own']
    const quests = m['quests']
    const day = m['day']
    if (!id || !time(m['at']) || !(own === null || own === 'asked' || own === 'failed')) continue
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue
    if (!Array.isArray(quests) || !quests.every((q): q is string => typeof q === 'string')) continue
    away[id] = { at: m['at'], day, own, quests: [...quests] }
  }
  const back: Record<string, 'day' | 'asked'> = {}
  for (const [id, why] of Object.entries(object(d['back']))) if (id && !Object.hasOwn(away, id) && (why === 'day' || why === 'asked')) back[id] = why
  return { here: time(d['here']) ? d['here'] : null, away, back }
}

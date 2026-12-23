/**
 * LATER in main (core/later): keeps what is put away, hears what is new there,
 * and brings it back. The banners, the sounds and the saving are main's, so the
 * one copy is here and the window draws what the snapshot says.
 *
 * WHAT NEEDS THE OWNER IS NOT WORKED OUT HERE. A pane's own question or failure
 * is its published word (core/cardStatus paneStatus), a quest's place is the
 * quest log's (core/questView) on what askBook says of it.
 *
 * AT EVERY STATUS TICK, SO NEARLY FREE. A pane's word is one look. Its quests
 * can be thousands and are gone through only when they or what askBook says of
 * them have changed (`version`), or REREAD_MS after the last time.
 */

import { NOBODYS, askKey, questAtWork, questStanding, type QuestAsk } from '@core/questView'
import { NOTHING_LATER, bringBack, cleanLater, dawn, hear, isAway, lookedAt, named, onBoard, putAway, type LaterState, type Needs } from '@core/later'
import { endedBadly, type MercList } from '@core/subagents'
import type { Mercenary, NeedsReason, SessionStatus } from '@shared/types'
import type { AppSnapshot } from '@shared/ipc'
import { log } from './log'

const ended = (kind: string, m: Mercenary): string => `ended ${askKey(kind, m)}`

/**
 * The questions and failures standing in these lists. A quest that simply
 * finished is neither, though it waits in NEEDS YOU to be read. A question is
 * named apart from an end: the same quest may do both. And without its attempt,
 * as in askBook: a Claude job's is the time its state file was last written, so
 * the same question would be news each time that file was.
 */
export function questNeeds(lists: readonly MercList[], ask: AskOf, now: number): string[] {
  const out: string[] = []
  for (const l of lists) {
    const working = l.pane?.working ?? false
    for (const m of l.mercs) {
      const open = l.open?.(m) === true
      // Most have simply finished: nothing more is asked about those.
      if (!open && !endedBadly(m) && !m.uncertain && !l.stalled?.(m)) continue
      if (questStanding(m, now, open, { working, asked: ask(askKey(l.kind, m)) }) !== 'needs-you') continue
      out.push(open ? `asks ${askKey(l.kind, { ...m, attempt: null })}` : ended(l.kind, m))
    }
  }
  return out
}

/**
 * This run had certainly ended by `t`. A time it ended AFTER, or was last looked
 * at, is not when it ended: then only having been seen over by `t` will do.
 */
function overBy(m: Mercenary, t: number): boolean {
  const end = m.outcome?.at ?? m.stopped?.at ?? (m.outcome || m.uncertain ? null : m.finishedAt) ?? m.endSeenAt ?? null
  return !questAtWork(m) && end !== null && Math.max(end, m.aliveAt ?? end) <= t
}

/** What askBook says of a quest, by its askKey. */
type AskOf = (key: string) => QuestAsk | undefined
/** The quests are gone through again after this long, whatever `version` says. */
export const REREAD_MS = 5_000
/** The name of an end put away before its run could be read (askKey's last part is the run). */
const unnamed = (name: string): boolean => name.startsWith('ended ') && name.endsWith(',null]')

export interface LaterDeps {
  /** The wall clock: a day is one. */
  now(): number
  /** Somebody is at harNES now (main/presence). */
  present(): boolean
  /** The saved board is back. Before that nothing on it is news, and a pane not there yet is not gone. */
  settled(): boolean
  /** The pane as last published, or null when it is not on the board. */
  word(id: string): { status: SessionStatus; needsReason: NeedsReason | null } | null
  /** Its quest lists, or with NOBODYS those no pane owns. */
  lists(id: string): readonly MercList[]
  asks(): AskOf
  /** Changes when any pane's lists or any ask does. */
  version(): string
  changed(): void
}

export function createLater(deps: LaterDeps) {
  let state: LaterState = NOTHING_LATER
  /** The quests' needs by pane, as read at `read`. */
  let quests = new Map<string, string[]>()
  let read: { version: string; at: number } | null = null

  const set = (next: LaterState): boolean => {
    const moved = next.away !== state.away || next.back !== state.back
    state = next
    return moved
  }
  const ownOf = (w: { status: SessionStatus; needsReason: NeedsReason | null } | null): Needs['own'] =>
    w?.status === 'needs-you' && (w.needsReason === 'asked' || w.needsReason === 'failed') ? w.needsReason : null
  const needsOf = (id: string): Needs => ({ own: id === NOBODYS ? null : ownOf(deps.word(id)), quests: questNeeds(deps.lists(id), deps.asks(), deps.now()) })
  const known = (id: string): boolean => id === NOBODYS || deps.word(id) !== null
  const ids = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [])
  /** `again`: its quests are gone through; otherwise they are as they were, and only its own word is new. */
  const heard = (id: string, again: boolean): boolean => {
    let s = state
    // An end put away before its run could be read, and read now (askBook has the same step). Only a run
    // over by then can be that one: its helper may have been sent on since, and failed again.
    const mark = s.away[id]
    if (again && mark?.quests.some(unnamed)) for (const l of deps.lists(id)) for (const m of l.mercs) if (m.attempt != null && overBy(m, mark.at)) s = named(s, id, ended(l.kind, { ...m, attempt: null }), ended(l.kind, m))
    if (again || !quests.has(id)) quests.set(id, questNeeds(deps.lists(id), deps.asks(), deps.now()))
    const h = hear(s, id, { own: id === NOBODYS ? null : ownOf(deps.word(id)), quests: quests.get(id)! })
    if (h.news) log.info('later-back', { panes: [id], why: 'news' })
    return set(h.state)
  }

  return {
    load(saved: unknown): void { state = cleanLater(saved) },
    saved: (): LaterState => state,
    view: (): NonNullable<AppSnapshot['later']> => ({ away: Object.keys(state.away), back: { ...state.back } }),
    away: (id: string): boolean => isAway(state, id),
    /** LATER, or ALL LATER: the owner's press. */
    put(raw: unknown): void {
      const on = [...new Set(ids(raw))].filter(known)
      if (!set(putAway(state, on.map((id) => ({ id, needs: needsOf(id) })), deps.now()))) return
      log.info('later', { panes: on })
      deps.changed()
    },
    /** ALL BACK, or (opened) one of them opened. */
    back(raw: unknown, opened: boolean): void {
      if (!set(bringBack(state, ids(raw), opened))) return
      log.info('later-back', { panes: ids(raw), why: opened ? 'opened' : 'all' })
      deps.changed()
    },
    /** The owner opened this pane, from anywhere: what came back has had its look. One still put away stays so. */
    opened(id: string): void { if (set(lookedAt(state, id))) deps.changed() },
    /** The owner typed into it: they are working there. */
    typed(id: string): void {
      const was = state
      if (set(lookedAt(bringBack(was, [id], true), id))) {
        if (isAway(was, id)) log.info('later-back', { panes: [id], why: 'typed' })
        deps.changed()
      }
    },
    /** A pane's word moved. Said before its banner and its sound: true when it is still put away, so neither is owed. */
    word(id: string): boolean {
      if (!isAway(state, id)) return false
      heard(id, true)
      return isAway(state, id)
    },
    /** Every status tick. Returns whether anything moved. */
    tick(): boolean {
      if (!deps.settled()) return false
      let moved = set(onBoard(state, known))
      const away = Object.keys(state.away)
      if (away.length > 0) {
        const version = deps.version()
        const again = !read || read.version !== version || Math.abs(deps.now() - read.at) >= REREAD_MS
        if (again) {
          quests = new Map()
          read = { version, at: deps.now() }
        }
        for (const id of away) if (heard(id, again)) moved = true
      } else read = null
      const before = Object.keys(state.away)
      if (set(dawn(state, deps.now(), deps.present()))) {
        moved = true
        const back = before.filter((id) => !isAway(state, id))
        if (back.length) log.info('later-back', { panes: back, why: 'day' })
      }
      return moved
    },
  }
}

export type Later = ReturnType<typeof createLater>

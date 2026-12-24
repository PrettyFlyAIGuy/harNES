/**
 * PANES THE OWNER CLOSED, and what comes back from them.
 *
 * EJECT means "I'm done with this pane". What had ended by then, and what the
 * eject itself stopped, is filed with it: it asks nobody, though it stays on
 * record. Only what GOES ON after it (the close's own list) comes back, as one card for that pane, by
 * its own name. A pane that left any other way (a crash, an update, its agent
 * gone) was never closed by anybody, and is never said to have been.
 *
 * Pure: main keeps the list (main/closedPanes), the window and main read it here.
 */

import type { Mercenary } from '@shared/types'
import type { Archetype } from './archetypes'
import type { MercList } from './subagents'
import { askKey, questAtWork, type QuestAsk } from './questView'

/** One ejected pane as the window hears of it. */
export interface ClosedPane {
  /** As its rows say it (core/quests paneLabel): "P3 PINE-CONE". */
  label: string
  at: number
  /** What its conversation was about, when its agent had said. */
  about: string | null
  /** harNES can open it again with its chat, and has not yet. */
  reopen: boolean
  /**
   * WHAT WAS STILL GOING WHEN IT CLOSED, and the eject did not stop (listKey):
   * servers, Codex jobs, background jobs, also one that only waits for an
   * answer. Saved with the close. Nothing on it is ever filed unseen.
   */
  list: readonly string[]
  /** Its character. */
  look: { id: string; agentId: string; model: string | null; archetype: Archetype | null; randomClass: string | null } | null
}

/** What main knows of closes (main/closedPanes). */
export interface Closes {
  panes: readonly ClosedPane[]
  /** When harNES began to keep them. A pane gone before that may have been ejected or not: what had ended by then is filed. Null: no such day. */
  since: number | null
  /** When this run of harNES began: what went before it, went while harNES was closed. */
  run: number
}
export const NO_CLOSES: Closes = { panes: [], since: null, run: 0 }

/** A row's name on a closed pane's list. Its attempt is not in it: a job that goes on in a new run is the same job. */
export const listKey = (kind: string, m: Pick<Mercenary, 'agentId'>): string => `${kind.replace(/^\u0000/, '')}|${m.agentId}`

/**
 * What a pane being ejected has still going: at work, or waiting for an answer.
 * Never its helpers, which end with it. And whatever NOBODY CAN SAY YET, a
 * helper's end too (`asked`: main/askBook has its chat still being read): it
 * asks or is filed once that is read, not by the eject.
 */
export function stillGoing(lists: ReadonlyArray<Pick<MercList, 'kind' | 'mercs' | 'open'>>, own: string, asked: (key: string) => QuestAsk | undefined = () => undefined): string[] {
  return lists.flatMap((l) => l.mercs.filter((m) => asked(askKey(l.kind, m)) === 'reading' || (l.kind !== own && (questAtWork(m) || l.open?.(m) === true))).map((m) => listKey(l.kind, m)))
}

/** What an eject stops may still write as it goes: life or an end up to here is the eject's. */
export const CLOSED_GRACE_MS = 15_000

/** The close that detached this row, or null when no owner closed its pane. By the pane's name and the very moment. */
export function closeOf(owner: Mercenary['owner'], closed: readonly ClosedPane[]): ClosedPane | null {
  if (owner?.state !== 'detached' || owner.at == null) return null
  return closed.find((c) => c.at === owner.at && c.label === owner.label) ?? null
}

/**
 * WORK FIRST MET AFTER THE CLOSE is on no list (begun in its last second, read
 * later). It went on if it ended, or was seen alive, clearly after it. A helper
 * is no process of its own: it cannot.
 */
export function wentOn(m: Mercenary, at: number, helper: boolean): boolean {
  if (questAtWork(m)) return true
  if (helper) return false
  const end = m.outcome?.at ?? m.stopped?.at ?? m.finishedAt ?? null
  return (end !== null && end > at + CLOSED_GRACE_MS) || (m.owner?.aliveAt ?? 0) > at + CLOSED_GRACE_MS
}

/** The lists of gone panes' rows, each row saying when its owner closed the pane and whether it was filed with that. */
export function withCloses<L extends Pick<MercList, 'kind' | 'mercs' | 'open'>>(lists: readonly L[], closes: Closes, own: string): L[] {
  return lists.map((l) => ({
    ...l,
    mercs: l.mercs.map((m) => {
      if (m.owner?.state !== 'detached') return m
      const going = questAtWork(m) || l.open?.(m) === true
      const c = closeOf(m.owner, closes.panes)
      if (c) {
        const listed = c.list.includes(listKey(l.kind, m))
        const last = m.uncertain ? m.uncertain.since ?? m.owner.aliveAt ?? c.at : null
        return { ...m, owner: { ...m.owner, closedAt: c.at,
          ...(!going && !listed && !wentOn(m, c.at, l.kind === own) ? { filed: true as const } : {}),
          ...(listed && last !== null && last < closes.run ? { whileShut: true as const } : {}) } }
      }
      // AN OLD BOARD'S: gone before harNES kept closes.
      const before = closes.since !== null && (m.owner.at == null || m.owner.at < closes.since)
      return before && !going && !wentOn(m, closes.since! - CLOSED_GRACE_MS, l.kind === own) ? { ...m, owner: { ...m.owner, filed: true as const } } : m
    }),
  }))
}

/** "P3 PINE-CONE" without the seat number: that seat is somebody else's by now. */
export const closedName = (label: string | null): string => (label ?? '').replace(/^P\d+\s+/, '').toUpperCase() || 'UNNAMED PANE'

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
/** The card's last line: "CLOSED 10:22 AM", with its date on another day; a pane nobody closed is only gone. */
export function closedLine(at: number | null, now: number): string {
  if (at === null) return 'GONE FROM THE BOARD'
  const d = new Date(at)
  const today = new Date(now).toDateString() === d.toDateString()
  return `CLOSED ${today ? '' : `${d.getDate()} ${MONTHS[d.getMonth()]} `}${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}

/** One pane that is gone, with what is left of it: a card in the party and a box in the quest log. */
export interface ClosedGroup<L> {
  id: string
  name: string
  label: string | null
  closedAt: number | null
  about: string | null
  reopen: boolean
  look: ClosedPane['look']
  lists: L[]
}

export const CLOSED_ID = 'closed:'
export const isClosedId = (id: string | null | undefined): boolean => !!id && id.startsWith(CLOSED_ID)
const groupId = (label: string | null, at: number | null): string => `${CLOSED_ID}${label ?? ''}|${at ?? ''}`
export const closedIdOf = (owner: Mercenary['owner']): string => groupId(owner?.label ?? null, owner?.closedAt ?? null)

/**
 * ONE GROUP FOR EACH PANE THAT IS GONE. `lists`: from withCloses. `left`: the
 * labels of gone panes whose processes still run; they join their pane's group.
 */
export function closedGroups<L extends Pick<MercList, 'kind' | 'mercs'>>(lists: readonly L[], closed: readonly ClosedPane[], left: readonly string[] = []): ClosedGroup<L>[] {
  const out = new Map<string, ClosedGroup<L>>()
  const group = (label: string | null, at: number | null): ClosedGroup<L> => {
    const id = groupId(label, at)
    let g = out.get(id)
    if (!g) {
      const c = at === null ? null : closed.find((x) => x.label === label && x.at === at) ?? null
      out.set(id, g = { id, name: closedName(label), label, closedAt: at, about: c?.about ?? null, reopen: c?.reopen ?? false, look: c?.look ?? null, lists: [] })
    }
    return g
  }
  for (const l of lists) {
    const by = new Map<string, Mercenary[]>()
    for (const m of l.mercs) {
      if (m.owner?.filed) continue
      const g = group(m.owner?.label ?? null, m.owner?.closedAt ?? null)
      by.set(g.id, [...(by.get(g.id) ?? []), m])
    }
    for (const [id, mercs] of by) out.get(id)!.lists.push({ ...l, mercs })
  }
  for (const label of new Set(left)) {
    if ([...out.values()].some((g) => g.label === label)) continue
    const last = closed.filter((c) => c.label === label).sort((a, b) => b.at - a.at)[0]
    group(label, last?.at ?? null)
  }
  return [...out.values()]
}

/** What REOPEN came to. `closing`, `open`, `unread` and `failed` may pass: the button stays. `gone`: its chat is not on this Mac any more. */
export type ReopenResult = { id: string } | { why: 'closing' | 'open' | 'unread' | 'failed' | 'gone' }
export const REOPEN_SAYS: Record<'closing' | 'open' | 'unread' | 'failed' | 'gone', string> = {
  closing: 'Still closing. Try again in a moment.',
  open: 'This chat is still open somewhere else.',
  unread: "harNES can't read this chat right now. Try again in a moment.",
  failed: "This pane didn't open. Try again in a moment.",
  gone: 'This chat is no longer on this Mac.',
}

/**
 * THE ALWAYS-ACTIVE QUEST LOG (owner's decision 2026-12-18, built 2026-12-21).
 *
 * The quest log shows two things and nothing else: what is AT WORK, and what
 * NEEDS YOU. No DONE list, no HISTORY, no graveyard. Every count of quests
 * that need you on the board comes from this file: the quest log's rows and
 * its head, the party card's "! 3 QUESTS NEED YOU", the party list's NEEDS
 * YOU and its WAITING time, the top bar's YOUR TURN. So the card can never say
 * a number the log does not draw.
 *
 * ONE RULE PER ROW, decided per attempt before any folding (a failed helper
 * under a running parent is its own row, not hidden in the parent's family):
 *
 *   AT WORK     running, resting between jobs (IDLE), or held (a saved row not
 *               confirmed yet). Never filed by age: a 26-hour build stays.
 *   NEEDS YOU   it is waiting on the owner's answer (a job awaiting input,
 *               never filed by age), or it ended, its launcher was never shown
 *               the outcome and cannot pick it up now, and it has not been
 *               opened or dismissed. Until the owner has looked at it.
 *   UNCOLLECTED would need you, but its pane's card says WORKING: its agent may
 *               still pick it up. Drawn under AT WORK
 *               with how it ended, WAITING FOR ITS AGENT, counted nowhere.
 *   READING     it ended before harNES started, and the chat that says whether its agent was told is not read to its
 *               end yet (main/askBook). Counted nowhere; the log's head says that chats are being read.
 *   JUST ENDED  its outcome was delivered back to the agent that launched it:
 *               drawn at the foot of AT WORK, in its own word (DONE, FAILED),
 *               for DELIVERED_LINGER_MS after the delivery, counted nowhere.
 *   FILED       everything else: delivered a while ago, opened by the owner, or
 *               looked at QUEST_FRESH_MS ago (main/askBook: nothing is filed
 *               unseen). Kept in the stored records, drawn and counted nowhere.
 *
 * Pure: `now` is passed in, from the one renderer clock.
 */

import type { Mercenary } from '@shared/types'
// Types only: core/subagents imports this file (mercTally), so nothing runtime comes back.
import type { MercList } from './subagents'

/**
 * HOW LONG AN ENDING STAYS ONCE THE OWNER HAS LOOKED AT IT. Also how old, by its
 * own evidence, one harNES first meets already over must be to raise nothing.
 */
export const QUEST_FRESH_MS = 24 * 60 * 60 * 1000

/**
 * HOW LONG A QUEST WAITS ON A PANE WHOSE AGENT HAS STOPPED (the owner's rule,
 * 2026-12-21): its card can say WORKING for days on a command that only watches,
 * and a failure beside it must not stay unsaid that long.
 */
export const COLLECT_GRACE_MS = 60 * 60 * 1000

/** How long an ending may take to reach an idle agent before anybody else is asked: it is told within a second or two. */
export const COLLECT_SETTLE_MS = 10_000

/** How long a row whose outcome reached its launcher stays drawn (JUST ENDED), from the delivery. */
export const DELIVERED_LINGER_MS = 60_000

export type QuestStanding = 'at-work' | 'uncollected' | 'reading' | 'needs-you' | 'just-ended' | 'filed'

/** What main says of each uncollected ending, by askKey (main/askBook): null while its agent may still collect it, since when it has asked for the owner, `reading` while nobody can say yet, or filed. */
export type QuestAsk = number | null | 'reading' | 'filed'
export type QuestAsks = Readonly<Record<string, QuestAsk>>

/** One row's name in QuestAsks: its list, whose it is, and its attempt. The pane is not in it: a closed pane's row keeps its place. */
export function askKey(kind: string, m: Pick<Mercenary, 'agentId' | 'session' | 'profile' | 'attempt'>): string {
  return JSON.stringify([kind.replace(/^\u0000/, ''), m.profile ?? null, m.session ?? null, m.agentId, m.attempt ?? null])
}

/** What the row's pane adds to where it stands. */
export interface PaneSays {
  /** Its card says WORKING: its agent may still collect what ended. */
  working: boolean
  /** What main says of this row (QuestAsks), and it decides. Undefined: main has not said, so `working` and its own evidence do. */
  asked?: QuestAsk | undefined
}

/** The time an ending's day is counted from when main has not said (QuestAsks): its end, or when harNES first saw it. */
export function questAskFrom(m: Pick<Mercenary, 'finishedAt' | 'outcome' | 'stopped' | 'uncertain' | 'checkedAt' | 'endSeenAt' | 'startedAt'>): number | null {
  return m.endSeenAt ?? questEndAt(m) ?? m.startedAt ?? null
}

/**
 * WHEN IT ENDED, as well as the row can say: a proved end, else what it ended
 * after, else when it was last heard from or last checked. Null: nothing says.
 */
export function questEndAt(m: Pick<Mercenary, 'finishedAt' | 'outcome' | 'stopped' | 'uncertain' | 'checkedAt'>): number | null {
  const t = m.outcome?.at ?? m.outcome?.after ?? m.stopped?.at ?? m.finishedAt ?? m.uncertain?.since ?? m.checkedAt ?? null
  return typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null
}

/** Still at work for the quest log: running, resting (IDLE), or held at work from its record. */
export function questAtWork(m: Pick<Mercenary, 'state' | 'outcome' | 'running'>): boolean {
  // Drawn under DETACHED or OWNER UNKNOWN, and still going: no pane is at fault for that, and it is not over.
  if (m.running === true) return true
  // core/subagents isRunning or isIdle: hired or working, resting (IDLE) included.
  return m.state === 'joined' || m.state === 'working'
}

/**
 * WHERE ONE ROW STANDS NOW. `open`: its camp says it is waiting on the owner's
 * answer (a job awaiting input, drawn `left`): NEEDS YOU, whatever its age.
 */
export function questStanding(
  m: Pick<Mercenary, 'state' | 'outcome' | 'finishedAt' | 'stopped' | 'uncertain' | 'checkedAt' | 'read' | 'receipt' | 'endSeenAt' | 'startedAt' | 'running' | 'owner'>,
  now: number,
  open = false,
  pane: PaneSays = { working: false },
): QuestStanding {
  if (questAtWork(m)) return 'at-work'
  // WAITING FOR THE OWNER it needs them, whatever else is said; unless they dismissed it, which the window says as `filed`
  // while UNDO runs (renderer/hiddenQuests). Main's book never holds an open row as filed (main/askBook note).
  if (open) return pane.asked === 'filed' ? 'filed' : 'needs-you'
  // FILED WITH THE PANE ITS OWNER CLOSED (core/closedPanes): it was over by then, or the close stopped it.
  // Not while nobody can say yet: its chat is still being read.
  if (m.owner?.filed) return pane.asked === 'reading' ? 'reading' : 'filed'
  const r = m.receipt
  const end = questEndAt(m)
  if (r?.state === 'delivered') {
    const at = r.at ?? end
    return at !== null && now - at < DELIVERED_LINGER_MS ? 'just-ended' : 'filed'
  }
  // OPENED BY THE OWNER: collected. (DISMISS and CLEAR take the row out of the lists before it gets here.)
  if (m.read === true) return 'filed'
  // MAIN SAYS (main/askBook): it waits on its agent, it asks, or the owner looked at it a day ago. Never filed unseen.
  if (pane.asked !== undefined) return pane.asked === null ? 'uncollected' : pane.asked === 'filed' || pane.asked === 'reading' ? pane.asked : 'needs-you'
  // Not said: harNES first met it already over (or this is no live board). A day old by its own evidence, it is filed.
  const from = questAskFrom(m)
  if (from !== null && now - from >= QUEST_FRESH_MS) return 'filed'
  return pane.working ? 'uncollected' : 'needs-you'
}

/** One row the quest log draws: its list (OWN or a camp's key), the row, and where it stands. */
export interface QuestRow {
  kind: string
  merc: Mercenary
  standing: QuestStanding
}

export interface QuestView {
  /** Newest end first. */
  needsYou: QuestRow[]
  /** Longest running first; a row with no known start after those with one. */
  atWork: QuestRow[]
  /** Ended, nobody told, their pane still at work: newest first. Counted in neither number. */
  uncollected: QuestRow[]
  /** Ended before harNES started, their chat not read to its end yet. Counted in neither number. */
  reading: QuestRow[]
  /** Delivered in the last minute, newest first. Counted in neither number. */
  justEnded: QuestRow[]
}

/** What a list's pane says of one of its rows. */
const saysOf = (l: Pick<MercList, 'kind' | 'pane'>, m: Mercenary): PaneSays =>
  l.pane ? { working: l.pane.working, asked: l.pane.asks?.[askKey(l.kind, m)] } : { working: false }

/** The lists' rows, each placed by questStanding. Filed rows are left out. */
export function questView(lists: readonly Pick<MercList, 'kind' | 'mercs' | 'open' | 'pane'>[], now: number): QuestView {
  const out: QuestView = { needsYou: [], atWork: [], uncollected: [], reading: [], justEnded: [] }
  for (const l of lists) {
    for (const m of l.mercs) {
      const standing = questStanding(m, now, l.open?.(m) === true, saysOf(l, m))
      if (standing === 'filed') continue
      const row = { kind: l.kind, merc: m, standing }
      if (standing === 'needs-you') out.needsYou.push(row)
      else if (standing === 'at-work') out.atWork.push(row)
      else if (standing === 'uncollected') out.uncollected.push(row)
      else if (standing === 'reading') out.reading.push(row)
      else out.justEnded.push(row)
    }
  }
  const newest = (a: QuestRow, b: QuestRow) => (questEndAt(b.merc) ?? -Infinity) - (questEndAt(a.merc) ?? -Infinity)
  out.needsYou.sort(newest)
  out.uncollected.sort(newest)
  out.justEnded.sort((a, b) => (b.merc.receipt?.at ?? questEndAt(b.merc) ?? -Infinity) - (a.merc.receipt?.at ?? questEndAt(a.merc) ?? -Infinity))
  out.atWork.sort((a, b) => (a.merc.startedAt ?? Infinity) - (b.merc.startedAt ?? Infinity))
  return out
}

/** How many of these lists' rows need you now: the number every "needs you" on the board says. */
export function needsYouCount(lists: readonly Pick<MercList, 'kind' | 'mercs' | 'open' | 'pane'>[], now: number): number {
  let n = 0
  for (const l of lists) for (const m of l.mercs) if (questStanding(m, now, l.open?.(m) === true, saysOf(l, m)) === 'needs-you') n += 1
  return n
}

/**
 * SINCE WHEN THESE ROWS HAVE NEEDED YOU: the oldest end among the NEEDS YOU
 * rows (a row awaiting input with no end: its last check). Null when none
 * does, or none says when. The party list's WAITING counts from it.
 */
export function needsYouSince(lists: readonly Pick<MercList, 'kind' | 'mercs' | 'open' | 'pane'>[], now: number): number | null {
  let oldest: number | null = null
  for (const l of lists) {
    for (const m of l.mercs) {
      if (questStanding(m, now, l.open?.(m) === true, saysOf(l, m)) !== 'needs-you') continue
      const said = saysOf(l, m).asked
      const t = typeof said === 'number' ? said : m.endSeenAt ?? questEndAt(m)
      if (t !== null && (oldest === null || t < oldest)) oldest = t
    }
  }
  return oldest
}

/**
 * A RUNNING CLOCK: `12S`, `4M 12S` under an hour, `1H 04M` from an hour, `3D`
 * from a day: never `04:12`, which is a time of day. Never negative. Null when the start is not known.
 */
export function clockLabel(since: number | null | undefined, now: number): string | null {
  if (since === null || since === undefined || !Number.isFinite(since)) return null
  const s = Math.max(0, Math.floor((now - since) / 1000))
  const two = (n: number) => String(n).padStart(2, '0')
  if (s < 60) return `${s}S`
  if (s < 3600) return `${Math.floor(s / 60)}M ${two(s % 60)}S`
  if (s < 86_400) return `${Math.floor(s / 3600)}H ${two(Math.floor((s % 3600) / 60))}M`
  return `${Math.floor(s / 86_400)}D`
}

/**
 * THE CARD'S LINE FOR ITS QUESTS THAT NEED YOU: "! 3 QUESTS NEED YOU" (the
 * rail draws the "!"). A quest is what the quest log calls every row, helper,
 * shell or Codex job alike.
 */
export function questsNeedYouLine(n: number): string {
  return n === 1 ? '1 QUEST NEEDS YOU' : `${n} QUESTS NEED YOU`
}

/** The id of YOUR TURN's entry for the quests harNES can match to no pane. No pane has it: choosing it opens the quest log on those rows. */
export const NOBODYS = 'nobodys-quests'

/**
 * YOUR TURN'S LIST: every pane that needs the owner, each closed pane that
 * left something behind which does (core/closedPanes), and one entry for what
 * harNES can match to no pane (UNKNOWN PANE), all by how long they have waited. Whatever the quest log draws as needing the owner is
 * in it, so the top bar never says ALL CLEAR over one.
 */
export function yourTurn<P extends { id: string }>(
  panes: ReadonlyArray<{ pane: P; why: 'help' | 'failed' | 'done' | 'helpers' | 'cut' | 'back'; helpers: number; since: number | null }>,
  nobodys: { count: number; since: number | null },
  closed: ReadonlyArray<{ pane: { id: string; slot: null; title: string; when?: string; about?: string | null }; count: number; since: number | null }> = [],
): Array<{ pane: P | { id: string; slot: null; title: string; when?: string; about?: string | null }; why: 'help' | 'failed' | 'done' | 'helpers' | 'cut' | 'back'; helpers: number; since: number | null }> {
  const mine = [...closed, { pane: { id: NOBODYS, slot: null, title: 'UNKNOWN PANE' }, count: nobodys.count, since: nobodys.since }]
    .filter((e) => e.count > 0).map((e) => ({ pane: e.pane, why: 'helpers' as const, helpers: e.count, since: e.since }))
  if (mine.length === 0) return [...panes]
  return [...panes, ...mine].sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity))
}

/**
 * The quest rail - the detail view for the board's mercenaries.
 *
 * The rail is the glance ("who joined, what are they doing"); these cards are the
 * detail, for the pane selected in the party, or the whole board with none.
 *
 * WHAT NEEDS YOU, THEN WHAT IS AT WORK, and nothing else:
 * no ALL | ACTIVE switch, no DONE list, no history. core/questView places every row.
 *
 * THE GROUP IS THE WINDOW, not the quest. Every quest used to be its own FF
 * window - the loudest treatment this app has - which put maximum emphasis on
 * the least distinguishing level: twelve near-identical white rectangles, while
 * the thing that actually organises them, WHICH SESSION HIRED THIS, got a thin
 * grey rule. The hierarchy was upside down, and the outlines that were supposed
 * to give the log structure were the thing burying it.
 *
 * So the window moved up a level. One frame per session, its name in the title
 * bar, the quests inside as plain rows divided by hairlines. This is also the
 * rule the app already states for the spell bar: FF never boxed the items of a
 * list, it boxed the list.
 */

import { Draw, Part } from './Part'
import { GAP } from '@core/gap'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN, OWN_CAMP, helperId, type QuestPick } from '@core/quests'
import { isActiveMerc, isRunning, isStopped, isLostContact, endedBadly, owesALook, formatTokens, mercWord, journalRows, type MercList, type QuestEntry, type QuestJournal } from '@core/subagents'
import { NOBODYS, askKey, clockLabel, questEndAt, questView, type QuestAsks, type QuestStanding } from '@core/questView'
import { CHAT_UNREADABLE, QUIET_LINE, UNKNOWN_PANE, WAITING_FOR_AGENT, answerCommand, needsLine, plainWord, standingLine } from '@core/questPlain'
import { closedGroups, closedLine, closedName, withCloses, NO_CLOSES, type Closes } from '@core/closedPanes'
import { railStatus } from '@core/cardStatus'
import { ageLabel } from '@core/stage'
import { runsOnLine, runsOnParts } from '@core/runsOn'
import { REPORT_WORDS, helperNone, type MercReport } from '@shared/ipc'
import type { QuestCamp, UtilityRows } from '../feature'
// The registry, not a copy of it: what an agent can do is the adapter's to say.
import { getAdapter, DEFAULT_AGENT_ID } from '../../agents'
import type { QuestMode } from '@core/settings'
import type { Mercenary, Session, Terminal } from '@shared/types'
import { HarnessMark } from './HarnessMark'

function stateColor(state: Mercenary['state']): string {
  switch (state) {
    case 'working':
      return 'var(--hn-working-text)'
    case 'joined':
      return 'var(--hn-merc)'
    case 'paid':
      return 'var(--hn-selected)'
    case 'left':
      // The faint ink: the border colour on a dark ground, readable ink on a
      // light one, where GONE in the border colour all but vanished.
      return 'var(--hn-ink-faint)'
  }
}

/** Which card the party asked the log to show. `n` makes a repeat ask count. */
export interface QuestFocus {
  /** A search hit has an exact source, including when camps reuse an id. */
  kind?: string
  sessionId: string
  /** A merc's agent key, or null for "the finished ones". */
  key: string | null
  /**
   * THE REST OF THE ROW'S IDENTITY: its parent session, account
   * and attempt, as the party drew it. Two helpers of one pane can share an
   * id (two sessions, a resume): the click opens the one clicked. Absent: not
   * known (the first row with the key).
   */
  session?: string | null
  profile?: string | null
  attempt?: string | null
  n: number
}

/**
 * THE KEY A PARTY CLICK AND THE LOG'S ROW LOOKUP BOTH USE: main's
 * one form for a helper id (core/quests helperId), so `agent-aep-runner-<id>`,
 * `aep-runner-<id>` and the bare id name one row. A camp's row (a shell)
 * has no hex tail and goes as written.
 */
export function focusKey(id: string): string {
  return helperId(id)
}

/** Is this row the one a focus names: its key, and its session, account and (`exact`) attempt where the focus says them? */
export function focusNames(focus: Pick<QuestFocus, 'key' | 'session' | 'profile' | 'attempt'>, m: Pick<Mercenary, 'agentId' | 'session' | 'profile' | 'attempt'>, exact: boolean): boolean {
  if (focusKey(m.agentId) !== focus.key) return false
  if (focus.session !== undefined && (m.session ?? null) !== focus.session) return false
  if (focus.profile !== undefined && (m.profile ?? null) !== focus.profile) return false
  if (exact && focus.attempt !== undefined && (m.attempt ?? null) !== focus.attempt) return false
  return true
}

/** Where a card's words and report come from: the host's mercs, or a camp's. */
interface CardSource {
  /** `look` false: read without it counting as the row looked at (a pending panel's refresh off screen). */
  report(m: Mercenary, look?: boolean): Promise<MercReport | null>
  reveal?(m: Mercenary): void
  word(m: Mercenary): string
  peek(m: Mercenary): string | null
  title?(m: Mercenary): string | undefined
}

const whenOf = (t: number): string => new Date(t).toLocaleString()

/**
 * THE HOVER ON A ROW'S TIME, BY THE LINE'S RULE: it says what the
 * time is. An end ("Ended", "Stopped", "Failed") only when a record proves it
 * then; a last write, a last word or a last look is labelled as one. Undefined
 * when the row has no time to state.
 */
export function endTitle(m: Mercenary): string | undefined {
  const at = m.finishedAt ?? null
  if (m.checkedAt !== undefined) {
    if (m.checkedAt === null) return 'Not checked in this run'
    return `${m.unconfirmed ? 'Last seen at work' : 'Last checked'} ${whenOf(m.checkedAt)}, not confirmed since`
  }
  if (m.uncertain?.state === 'lost-contact') {
    const since = m.uncertain.since ?? at
    return since !== null ? `Last heard from ${whenOf(since)}; how it ended is not on record` : undefined
  }
  if (m.uncertain?.state === 'outcome-unknown') return at !== null ? `Last write ${whenOf(at)}; how it ended is not on record` : undefined
  if (m.stopped?.by === 'session') return `Last write ${whenOf(m.stopped.at)}; its session ended after`
  if (m.stopped?.by === 'harNES') return `Stopped when harNES quit, ${whenOf(m.stopped.at)}`
  if (m.outcome) {
    const o = m.outcome
    switch (o.state) {
      case 'idle': return o.at !== null ? `Idle since ${whenOf(o.at)}` : undefined
      case 'waiting': return undefined
      case 'failed': case 'killed': case 'stopped': {
        const word = o.state === 'failed' ? 'Failed' : o.state === 'killed' ? 'Killed' : 'Stopped'
        return o.at !== null ? `${word} ${whenOf(o.at)}` : at !== null ? `${word}; last write ${whenOf(at)}` : undefined
      }
      case 'turn-limit': return o.at !== null ? `Hit its turn limit ${whenOf(o.at)}` : undefined
      // No end on record: its last activity, said as that, never "Ended".
      case 'ended-unknown': return o.after != null ? `Last active ${whenOf(o.after)}; how it ended is not on record` : at !== null ? `Ended ${whenOf(at)}, outcome not on record` : undefined
    }
  }
  if (at === null) return undefined
  if (m.owner) return `Last seen ${whenOf(at)}`
  if (m.state === 'paid') return `Ended ${whenOf(at)}`
  return `Last seen ${whenOf(at)}`
}

/** The row as its own record has it, its owner's word set aside; one still going reads as at work. */
export function withoutOwner(m: Mercenary): Mercenary {
  const { owner: _owner, running, ...rest } = m
  void _owner
  return running ? { ...rest, state: 'working' } : rest
}

/** One kind of merc in a pane's journal: the pane's own, or a camp's. */
interface Kind {
  /** OWN, or the camp's key. */
  key: string
  /** Whose mark its rows carry, by adapter id. Null for a camp that names none. */
  agentId: string | null
  /** CLAUDE, CODEX: the legend's word for it. */
  name: string
  count: number
  /** Its count is what has been read so far, not yet every one: the legend says RECORDED. */
  partial?: boolean
  src: CardSource
  stalled?(m: Mercenary): boolean
  /** In the legend and the head count. False for a camp of commands. */
  counts: boolean
  utility?: UtilityRows
  facts?(m: Mercenary): string | null
}

/** The report panel's words, for a quest. A camp of commands brings its own. */
const QUEST_LABELS = { asked: 'ASKED', answered: 'ANSWERED', whole: 'WHOLE PROMPT', reveal: 'SHOW RECORD', none: 'No final message in this record.' }

/** The key the pane's own mercs go by among its kinds. Camp keys are feature keys. */
const OWN = OWN_CAMP

/** How often an open TASK ▾ reads its merc's record again. */
const LIVE_MS = 3_000
/** How often an open panel still reading its record asks again. */
export const PENDING_MS = 1_000

/**
 * WHAT THE PANEL SAYS WITH NO ANSWER TO SHOW: "nothing written"
 * only when the attempt's whole span was searched; otherwise that its record
 * is still being read, or that its answer could not be found.
 */
export function reportNone(report: Pick<MercReport, 'status' | 'none'> & { file?: string | null }, running: boolean, none: string): string {
  // THE REPORT'S OWN WORDS FIRST (round 14, MercReport.none): a feature's, or a helper's status.
  if (report.none) return report.none
  if (report.status) return helperNone({ status: report.status, file: report.file ?? null }) ?? none
  return running ? 'Nothing written yet.' : none
}

/**
 * Under a request cut for size: how much is cut, and where the rest is when
 * a button in this panel opens it (MercReport.askedRest, round 14).
 */
export function askedCutText(cut: number, rest?: string | null): string {
  const n = cut.toLocaleString('en-US')
  return rest ? `Cut here: ${n} more characters, which ${rest} opens in full.` : `Cut here: ${n} more characters are not shown.`
}

/** A prompt longer than this is folded to three lines until asked for. */
const ASKED_FOLD = 140

/** What an open whose read failed or came back empty-handed shows: never "nothing written". */
export const UNREAD: MercReport = { text: null, file: null, status: 'not-found' }
/** The report a load gave, or UNREAD for none or a failed one. */
export function settledReport(report: MercReport | null | undefined): MercReport {
  return report ?? UNREAD
}

/**
 * WHETHER THE FOLDED PROMPT HIDES ANY OF IT: folded to three
 * lines, a short prompt of many lines, or one that wraps past three, is cut
 * as surely as a long one; the button shows whenever the fold hides text.
 */
export function askedFolds(text: string, overflowed: boolean): boolean {
  return overflowed || text.length > ASKED_FOLD || text.split('\n').length > 3
}

/**
 * A PANEL STILL READING ITS RECORD, FOLLOWED: every `every` ms
 * the open asks again, as a look (the open marks the attempt read once it
 * shows the answer) only while `onScreen` says the row is in view; each
 * answer is handed to `show`. It stops by itself once the report is no
 * longer pending, so the mark is made at most once; the returned function
 * stops it too (the panel closed).
 */
export function followPending(load: (look: boolean) => Promise<MercReport | null>, onScreenNow: () => boolean, show: (r: MercReport) => void, every = PENDING_MS): () => void {
  let busy = false
  let stopped = false
  const t = setInterval(() => {
    if (busy || stopped) return
    busy = true
    void load(onScreenNow()).then(settledReport, () => UNREAD).then((report) => {
      busy = false
      if (stopped) return
      if (report.status !== 'pending') {
        stopped = true
        clearInterval(t)
      }
      show(report)
    })
  }, every)
  return () => {
    stopped = true
    clearInterval(t)
  }
}

/** The request, folded to three lines until unfolded; says when the fold or a cut hides some of it. */
function AskedBlock({ text, cut, rest, open, label, toggle }: { text: string; cut: number | undefined; rest: string | null | undefined; open: boolean; label: string; toggle: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [over, setOver] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && !open) setOver(el.scrollHeight > el.clientHeight + 1)
  }, [text, open])
  return (
    <>
      <div ref={ref} className={`qasked ${open ? 'open' : ''}`}>{text}</div>
      {/* NEVER A CUT TEXT CALLED WHOLE: past what RESULT carries, it says so. */}
      {open && !!cut && <div className="qcard-answer-text qcard-answer-none">{askedCutText(cut, rest)}</div>}
      {(askedFolds(text, over) || !!cut) && (
        <button type="button" className="qcard-kids silk" aria-expanded={open} onClick={toggle}>
          {open ? 'LESS ▴' : `${cut ? 'MORE' : label} ▾`}
        </button>
      )}
    </>
  )
}

/** A kind for a row whose camp is not among the pane's: drawn by its own word, with no report. */
function strayKind(key: string): Kind {
  return { key, agentId: null, name: key.toUpperCase(), count: 0, counts: true, src: { report: async () => null, word: mercWord, peek: () => null } }
}

/**
 * WHOSE QUESTS THE LOG IS SHOWING, beside its title: the pane it follows, by
 * slot and name as the pane's own window in the log names it ("P8 MOONSTONE"),
 * or ALL PANES when nothing is selected. The log always followed the party's
 * selection; nothing at the top of it said so.
 */
export function questScope(followed: Pick<Session, 'slot' | 'title'> | null | undefined): string {
  return followed ? `P${followed.slot} ${followed.title}`.toUpperCase() : 'ALL PANES'
}

/**
 * ONE HELPER ROW'S IDENTITY in the log: its camp, account, session,
 * native id and attempt. Two sessions shown in one pane can reuse a helper id
 * (a /clear, a retired session): keyed by pane and id alone, opening RESULT on
 * one showed the same report under both rows and CLEAR left the second out.
 */
export function questRowId(camp: string, m: Pick<Mercenary, 'agentId' | 'session' | 'profile' | 'attempt'>): string {
  return JSON.stringify([camp, m.profile ?? null, m.session ?? null, m.agentId, m.attempt ?? null])
}

/**
 * A PARENT'S FOLD in the log: its camp, account, session and key,
 * so unfolding one session's parent never unfolds another's with the same id.
 */
export function questFoldId(camp: string, m: Pick<Mercenary, 'session' | 'profile'>, key: string): string {
  return JSON.stringify([camp, m.profile ?? null, m.session ?? null, key])
}

/**
 * THE PANES THE LOG LISTS: every session, and each terminal that
 * still holds helpers of a session it ran before its agent exited, under its
 * own pane id, so RESULT and CLEAR reach them as they reach a session's.
 */
export function questSessions(sessions: readonly Session[], terminals: readonly Terminal[], camps?: (paneId: string) => readonly QuestCamp[]): Session[] {
  // IDLE, whatever the terminal prints: the agent that could have collected these has exited.
  // Its helpers, or a feature's rows: a command or a Codex job its agent left is as much a quest as a helper.
  const held = terminals.filter((t) => (t.mercs?.length ?? 0) > 0 || (camps?.(t.id) ?? []).some((c) => c.mercs.length > 0))
  if (held.length === 0) return sessions as Session[]
  return [
    ...sessions,
    ...held.map((t) => ({ ...t, kind: 'agent', status: 'idle', needsReason: null, agentId: DEFAULT_AGENT_ID, mercs: t.mercs ?? [], model: null, context: null } as unknown as Session)),
  ]
}

/** How long a row must have been listed, in the pane the log follows, to count as seen. */
export const SEEN_DWELL_MS = 1500
/** While a row is in its dwell it is checked this often: each check must pass. */
export const SEEN_CHECK_MS = 250
/** Two passed checks further apart than this prove nothing between them (a throttled timer): the dwell starts again. */
export const SEEN_GAP_MS = 1000

type SeenRow = { camp: string; merc: Mercenary; at: number; last: number }
const dwelt = (r: SeenRow, dwell: number) => r.last - r.at >= dwell

/**
 * WHAT THE OWNER HAS SEEN, for a camp that asks (QuestCamp.seen). A row counts
 * once the log has listed it for SEEN_DWELL_MS while following its pane, and it
 * is reported when the log moves to another pane or closes: never while it is
 * still on screen, so a row does not jump from NEEDS ATTENTION to DONE under
 * the eyes reading it. Paging through the party past a pane is not seeing it.
 */
export class SeenWatch {
  private pane: string | null = null
  private rows = new Map<string, SeenRow>()

  constructor(private readonly dwell = SEEN_DWELL_MS, private readonly gap = SEEN_GAP_MS) {}

  /**
   * The log now lists `rows` (camp key and merc) of `pane`. Returns what was
   * seen in the pane it was following before, when it has just moved.
   */
  show(pane: string | null, rows: ReadonlyArray<{ camp: string; merc: Mercenary }>, now: number): Map<string, Mercenary[]> {
    const left = pane === this.pane ? new Map<string, Mercenary[]>() : this.leave(now)
    this.pane = pane
    if (pane === null) return left
    // CONTINUOUS VISIBILITY, PROVED BY CHECKS: each call is a
    // check of what is on screen now. A row's time counts only between
    // consecutive passed checks; a failed check (the row not passed in), or a
    // gap too long to vouch for, starts its 1.5 s again. A picker opened over
    // the rail through its own state rerenders nothing here, so the rail
    // checks on a timer while any row dwells (dwellChecks).
    const ids = new Set<string>()
    for (const r of rows) {
      const id = questRowId(r.camp, r.merc)
      ids.add(id)
      const prev = this.rows.get(id)
      if (!prev || (!dwelt(prev, this.dwell) && now - prev.last > this.gap)) this.rows.set(id, { ...r, at: now, last: now })
      else if (!dwelt(prev, this.dwell)) prev.last = now
    }
    // A ROW THAT LEAVES THE DISPLAY STOPS ITS CLOCK: one not on
    // screen long enough yet is dropped, and starts again if it comes back.
    // One that was is kept: it was seen, and is told when the log moves on.
    for (const [id, r] of this.rows) {
      if (!ids.has(id) && !dwelt(r, this.dwell)) this.rows.delete(id)
    }
    return left
  }

  /** Whether any row is still in its dwell: the rail checks on a timer only then. */
  get dwelling(): boolean {
    for (const r of this.rows.values()) if (!dwelt(r, this.dwell)) return true
    return false
  }

  /**
   * Whether any of these offered rows (the drawn ones that ask) is still to be
   * seen: in its dwell, or dropped from it by a failed check. A cover that
   * goes away rerenders nothing either, so the checks go on until each is seen
   * or no longer offered.
   */
  waiting(ids: Iterable<string>): boolean {
    if (this.dwelling) return true
    for (const id of ids) {
      const r = this.rows.get(id)
      if (!r || !dwelt(r, this.dwell)) return true
    }
    return false
  }

  /** The pane the seen rows belong to: the one being followed until `leave`. */
  get following(): string | null {
    return this.pane
  }

  /** The log stops following its pane: the rows listed long enough, by camp. */
  leave(now: number): Map<string, Mercenary[]> {
    const out = new Map<string, Mercenary[]>()
    // Proved time only: the moment of leaving vouches for nothing.
    void now
    for (const r of this.rows.values()) {
      if (!dwelt(r, this.dwell)) continue
      out.set(r.camp, [...(out.get(r.camp) ?? []), r.merc])
    }
    this.rows.clear()
    this.pane = null
    return out
  }
}

/**
 * THE DWELL'S TIMER: while any row dwells, `check` runs every
 * SEEN_CHECK_MS, so a cover the rail is not told about (it rerenders and
 * resizes nothing) fails a check and restarts the row. It stops by itself
 * once no row dwells; the returned function stops it too.
 */
export function dwellChecks(check: () => void, dwelling: () => boolean, every = SEEN_CHECK_MS): () => void {
  if (!dwelling()) return () => {}
  const id = setInterval(() => {
    check()
    if (!dwelling()) clearInterval(id)
  }, every)
  return () => clearInterval(id)
}

/**
 * WHICH DRAWN ROWS ARE ON SCREEN, inside the log's own scrolling
 * list: a row counts once at least 12px of it (or all of a shorter one) is in
 * the list's box, below its head. A list with no box (hidden, not laid out)
 * or a window not showing can say nothing, so nothing counts: the tracker
 * never marks what it cannot know was in view.
 */
export function onScreen<R extends { id: string }>(list: HTMLElement | null, rows: readonly R[], covered = false): R[] {
  // SOMETHING OVER THE RAIL: the World Map, a menu, the picker -
  // the app says so (QuestRail `covered`), and each row is also asked of
  // the page: the element at its middle must be the rail's own.
  if (covered || !list || rows.length === 0 || list.clientHeight === 0) return []
  if (typeof document !== 'undefined' && document.hidden) return []
  // A window not in front (another app's over it, or it is not the key window) is not being looked at.
  if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) return []
  const topmost = typeof document !== 'undefined' && typeof document.elementFromPoint === 'function'
    ? (x: number, y: number) => document.elementFromPoint(x, y)
    : null
  const box = list.getBoundingClientRect()
  const head = list.querySelector('.rail-head')?.getBoundingClientRect()
  const top = Math.max(box.top, head ? head.bottom : box.top)
  return rows.filter((r) => {
    const el = list.querySelector(`[data-quest="${CSS.escape(r.id)}"]`)
    if (!el) return false
    const b = el.getBoundingClientRect() as DOMRect
    if (b.height <= 0) return false
    const shown = Math.min(b.bottom, box.bottom) - Math.max(b.top, top)
    if (shown < Math.min(b.height, 12)) return false
    if (!topmost) return true
    const hit = topmost((b.left ?? box.left ?? 0) + (b.width ?? 0) / 2, Math.max(b.top, top) + shown / 2)
    return !!hit && typeof list.contains === 'function' && list.contains(hit)
  })
}

/** How long a row must be readable to have been looked at, and how often that is checked. */
export const LOOK_MS = 1_500
const LOOK_EVERY_MS = 500
const LOOK_AGAIN_MS = 5_000

/**
 * WHICH ROWS A PERSON COULD READ just now: most of the row inside the list's
 * box below its head, its top (the name and the status line) included, and
 * nothing over either end of what shows. Whether a person is there is main's to
 * say (AppSnapshot.personHere), never the page's: it is told it is visible even
 * when the window is closed.
 */
export function readable<R extends { id: string }>(list: HTMLElement | null, rows: readonly R[], covered = false): R[] {
  if (covered || !list || list.clientHeight === 0) return []
  const box = list.getBoundingClientRect()
  const top = Math.max(box.top, list.querySelector('.rail-head')?.getBoundingClientRect().bottom ?? box.top)
  return rows.filter((r) => {
    const el = list.querySelector(`[data-quest="${CSS.escape(r.id)}"]`)
    const b = el?.getBoundingClientRect()
    if (!el || !b || b.height <= 0 || b.top < top - 1) return false
    const bottom = Math.min(b.bottom, box.bottom)
    if (bottom - b.top < Math.min(b.height * 0.6, box.bottom - top)) return false
    const x = b.left + b.width / 2
    return [b.top + 6, bottom - 4].every((y) => { const hit = document.elementFromPoint(x, y); return !!hit && el.contains(hit) })
  })
}

/**
 * THE LEGEND'S FILTER AFTER A PARTY CLICK: a row clicked while its
 * pane's legend shows another kind alone has no card to scroll to (P9 under
 * ALL with CODEX selected). The filter is let go, so every kind shows.
 */
export function kindsForFocus(only: Record<string, string>, pane: string, kind: string): Record<string, string> {
  if (only[pane] === undefined || only[pane] === kind) return only
  const next = { ...only }
  delete next[pane]
  return next
}

/**
 * THE PANE'S WHOLE LOG ASKED FOR: its finished line ("77 done")
 * counts every kind, so a legend filtered to one kind lets go.
 */
export function kindsForAll(only: Record<string, string>, pane: string): Record<string, string> {
  if (only[pane] === undefined) return only
  const next = { ...only }
  delete next[pane]
  return next
}

/**
 * WHAT AN EMPTY LOG SAYS: NO ACTIVE QUESTS over every pane, NO ACTIVE QUESTS
 * IN P12 when it follows one. The same words whether the pane has never hired
 * a helper or every one has finished: either way nothing is at work or needs you.
 */
export function questEmptyText(followed: { slot: number } | null): string {
  return followed ? `NO ACTIVE QUESTS IN P${followed.slot}` : 'NO ACTIVE QUESTS'
}

/** "Claude Code" is CLAUDE in the legend: one word fits two kinds on a line. */
const shortName = (label: string): string => (label.split(' ')[0] ?? label).toUpperCase()

/**
 * A PANE'S MERCS AS THE TALLY TAKES THEM: its own, then each camp's, unfiltered
 * by the log's mode. The quest panel's title and the window's other counts (the
 * card, the band, the HUD) all run mercTally on exactly this, so they agree.
 */
export function paneMercLists(s: Pick<Session, 'agentId' | 'mercs'> & Partial<Pick<Session, 'status' | 'standby' | 'kind'>>, camps: readonly QuestCamp[], asks?: QuestAsks): MercList[] {
  // Its card's own word (core/cardStatus railStatus): while it says WORKING, its agent may still collect what ended.
  const pane = { working: s.status !== undefined && railStatus({ status: s.status, standby: s.standby === true }) === 'working', asks }
  return [
    { pane, kind: OWN, name: shortName(getAdapter(s.agentId).label), mercs: s.mercs },
    ...camps.map((c) => ({
      pane,
      kind: c.key,
      name: c.agentId ? shortName(getAdapter(c.agentId).label) : c.title,
      mercs: c.mercs,
      stalled: c.stalled,
      counts: c.counts,
      holds: c.holds,
      outlives: c.outlives,
      open: openOf(c),
    })),
  ]
}

/**
 * WHAT A PANE LEFT RUNNING (FeatureUi.questAttention) WAITS WHILE ITS AGENT
 * WORKS, as its uncollected quests do (the owner's rule: a WORKING pane is not
 * in NEEDS YOU). By the agent's own status, not the card's: a command that only
 * watches must not hold it back. The log and every count ask here.
 */
export const leftWaits = (s: Partial<Pick<Session, 'status' | 'agentStatus' | 'standby'>>): boolean => s.standby !== true && (s.agentStatus ?? s.status) === 'working'

/** The lists of one of the board's own windows (DETACHED, OWNER UNKNOWN): no pane is left to collect for them. The log draws these; YOUR TURN counts them. */
export function orphanLists(mercs: readonly Mercenary[], camps: readonly QuestCamp[], asks?: QuestAsks): MercList[] {
  const pane = { working: false, asks }
  return [{ pane, kind: OWN, mercs: [...mercs] }, ...camps.map((c) => ({ pane, kind: c.key, mercs: c.mercs, open: openOf(c) }))]
}

/**
 * WAITING ON THE OWNER'S ANSWER (core/subagents MercList.open): a row its camp
 * draws ended that CLEAR may not take (a job awaiting input). Undefined for a
 * camp with no rule of its own.
 */
export function openOf(c: Pick<QuestCamp, 'clearable' | 'open'>): MercList['open'] {
  if (c.open) return c.open
  const clearable = c.clearable
  return clearable ? (m) => !isRunning(m) && !clearable(m) : undefined
}

/**
 * The line that opens a report: whose merc it is, its type, and what it runs
 * on (the provider too, when it is not the tool's own). The same words as the
 * row's run line, from the same formatter, so the two cannot disagree.
 */
function factsOf(kind: Kind, m: Mercenary): string {
  const agent = kind.agentId ? getAdapter(kind.agentId).label : null
  const type = m.agentType && m.agentType !== 'general-purpose' && m.agentType.toLowerCase() !== (kind.agentId ?? '') ? m.agentType : null
  return [agent, type, runsOnLine(m)].filter(Boolean).join(GAP)
}

/**
 * WHAT A ROW RUNS ON: `OPUS 5.5 · MED · 53K TOK`, on a line of its own.
 *
 * The status line was already at its width on a finished row, and the owner
 * had to ask an agent in a terminal whether its helpers were on Opus. So the
 * model, the effort and the tokens moved under the status. The model is the
 * part that gives way when the column is narrow - its whole recorded name is
 * in the tooltip - because a model name can be any length (people run their
 * own) and the effort and count are short and always worth reading.
 */
function RunLine({ m, action }: { m: Mercenary; action?: React.ReactNode }) {
  const p = runsOnParts(m)
  const tokens = m.tokens > 0 && !m.tokensHidden ? formatTokens(m.tokens) : null
  if (!p.model && !p.effort && !tokens) return null
  return (
    <div className="qcard-meta qcard-run">
      {p.model && (
        <span className="qrun-model" title={p.full ?? undefined}>
          {p.model}
        </span>
      )}
      {p.effort && <span className="qrun-fixed">{p.effort}</span>}
      {tokens && <span className="qrun-fixed">{tokens}</span>}
      {action}
    </div>
  )
}

/**
 * WHAT THE PANE'S OWN AGENT RUNS ON, under its title bar: its mark, then the
 * model and effort off its own record. Its helpers each say theirs; without
 * this line the one agent they all answer to was the only one that did not.
 *
 * SAID IN WORDS, "PANE AGENT". A bare "FABLE 5.2 · HIGH" above the rows read
 * as one more helper, or as a heading for them, and nobody could tell which.
 * The label is what tells it from the rows beneath.
 */
export function PaneRunsOn({ agentId, model, effort }: { agentId: string; model: string | null; effort?: string | null }) {
  const p = runsOnParts({ model, effort })
  if (!p.model) return null
  return (
    <div className="qgroup-runs" title={`The agent you talk to in this pane${p.full ? `: ${p.full}` : ''}`}>
      <HarnessMark agentId={agentId} size={14} />
      <span className="qgroup-runs-k">PANE AGENT</span>
      <span className="qrun-model">{p.model}</span>
      {p.effort && <span className="qrun-fixed">{p.effort}</span>}
    </div>
  )
}

/**
 * A FINISHED ROW'S AGE: "7h ago", or "just now" in its first minute, so a DONE
 * row always says when it came back. `age` is ageLabel's, which is null under a
 * minute (and for the party card stays that way). Nothing when no time is known.
 */
export function finishedAge(age: string | null, finishedAt: number | null | undefined): string | null {
  if (age) return `${age} ago`
  return finishedAt !== null && finishedAt !== undefined && Number.isFinite(finishedAt) ? 'just now' : null
}

/** How long a row must have stood still for DISMISS or CLEAR to take it: one that slid under the pointer was not the one meant. */
export const STILL_MS = 500
/** Does this press count? Not the second click of a double-click, nor one on rows that came or moved just now. A key's press has no detail. */
export const meant = (detail: number, now: number, movedAt: readonly number[]): boolean => detail <= 1 && movedAt.every((t) => now - t >= STILL_MS)

/**
 * CLEAR, AT THE RIGHT OF A PANE'S DONE HEADING, for that pane alone. It used
 * to sit in the log's head and clear every pane the log listed - one pane
 * with a pane on stage, the whole board with none, the same word in the same
 * place. In the heading it can only mean the rows under it.
 */
export function PaneClear({ sessionId, picks, onClear }: { sessionId: string; picks: QuestPick[]; onClear: (sessionIds: string[], picks: QuestPick[], e: React.MouseEvent) => void }) {
  const count = picks.length
  return (
    <button
      type="button"
      className="qclear silk"
      data-clear={count}
      onClick={(e) => onClear([sessionId], picks, e)}
      title={count === 1 ? 'Hide this row. Nothing is stopped, and its record is kept.' : 'Hide these rows. Nothing is stopped, and the records are kept.'}
    >
      CLEAR
    </button>
  )
}

/**
 * WHAT A PANE'S CLEAR TAKES: the rows its log is showing in the parts CLEAR
 * sweeps (whatever the mode and the kind filter left there), and the helpers
 * folded under each, every one on the attempt it was drawn at. Anything at
 * work or resting (IDLE) is left; so is every row a filter hid, because it
 * is not here to be named.
 */
/** A helper row's session and account, as a pick carries them (core/quests pickNames); nothing for a row that has none. */
export function whoOf(m: Pick<Mercenary, 'session' | 'profile' | 'attempt'>): { session?: string; profile?: string | null; attempt?: string | null } {
  return {
    ...(typeof m.session === 'string' ? { session: m.session } : {}),
    ...(m.profile !== undefined ? { profile: m.profile } : {}),
    // The attempt drawn: RESULT marks only it seen.
    // Always sent: main refuses a mark that names no attempt.
    attempt: m.attempt ?? null,
  }
}

/**
 * MAY THE OWNER'S MARK BE SENT FOR THIS ROW? A pane's own helper
 * row only with the attempt it was drawn at: main refuses a CLEAR or RESULT
 * that names none, so neither is offered on such a row. A camp's rows go to
 * their camp, by their own rules.
 */
export function markable(kind: string, m: Pick<Mercenary, 'attempt'>): boolean {
  return kind !== OWN || (m.attempt ?? null) !== null
}

/**
 * MAY CLEAR TAKE THIS ROW: the one rule the hover's count, the
 * picks sent and (by what is sent) the handlers go by. Not running, its mark
 * sendable (markable), and its camp's own rule where it has one
 * (QuestCamp.clearable: a job awaiting input is drawn `left` and is not finished).
 */
export function clearableRow(kind: string, m: Mercenary, camp?: Pick<QuestCamp, 'clearable'> | null): boolean {
  // A FINISHED HELPER WITH NO DELIVERY: no attempt to name, so it
  // goes by its file stamp (clearStamp); a LOST CONTACT one only its record
  // holds has no stamp either, and goes as itself, the store checking at the
  // click that its record still has no attempt and is not at work.
  const nameable = markable(kind, m) || (kind === OWN && (typeof m.clearStamp === 'string' || ((m.attempt ?? null) === null && isLostContact(m))))
  return !isActiveMerc(m) && nameable && (camp?.clearable ? camp.clearable(m) : true)
}

export function sweepPicks(
  pane: string,
  rows: ReadonlyArray<{ kind: string; merc: Mercenary; children: readonly Mercenary[] }>,
  campOf: (kind: string) => Pick<QuestCamp, 'clearable'> | null | undefined = () => null,
): QuestPick[] {
  const out: QuestPick[] = []
  const seen = new Set<string>()
  for (const e of rows) {
    for (const m of [e.merc, ...e.children]) {
      if (!clearableRow(e.kind, m, campOf(e.kind))) continue
      const k = questRowId(e.kind, m)
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ pane, camp: e.kind, id: m.agentId, attempt: m.attempt ?? null, ...whoOf(m), ...((m.attempt ?? null) === null && m.clearStamp ? { stamp: m.clearStamp } : {}) })
    }
  }
  return out
}

/** DISMISS on a closed pane's card: everything of it that has ended and asks, by the rule CLEAR has. */
export function endedPicks(lists: readonly MercList[], camps: readonly QuestCamp[], now: number): QuestPick[] {
  return sweepPicks(ORPHAN_DETACHED, questView(lists, now).needsYou.map((r) => ({ kind: r.kind, merc: r.merc, children: [] })), (kind) => camps.find((c) => c.key === kind))
}

/** How many top-level NEEDS ATTENTION rows a pane shows before the rest fold into one button. */
export const ATTENTION_SHOWN = 3

/**
 * NEEDS ATTENTION, FOLDED PAST THE NEWEST THREE. The journal's own
 * order (newest first); `rest` is every row left out, the helpers folded
 * under each included, so the button says the exact number. An entry with
 * anything at work in it is never folded away. Open: every row, as before.
 */
export function attentionFold(entries: readonly QuestEntry[], open: boolean): { shown: QuestEntry[]; hidden: QuestEntry[]; rest: number; folds: boolean } {
  if (entries.length <= ATTENTION_SHOWN) return { shown: [...entries], hidden: [], rest: 0, folds: false }
  const working = (e: QuestEntry) => isActiveMerc(e.merc) || e.children.some(isActiveMerc)
  const folds = entries.some((e, i) => i >= ATTENTION_SHOWN && !working(e))
  const shown: QuestEntry[] = []
  const hidden: QuestEntry[] = []
  entries.forEach((e, i) => {
    if (open || i < ATTENTION_SHOWN || working(e)) shown.push(e)
    else hidden.push(e)
  })
  return { shown, hidden, rest: journalRows(hidden), folds }
}

/**
 * WHAT A PANE'S CLEAR SWEEPS: DONE and HISTORY whole, as before, and NEEDS
 * ATTENTION only as drawn: a row folded away was not seen, so CLEAR never
 * takes it.
 */
export function clearEntries(journal: Pick<QuestJournal, 'done' | 'history'>, drawsEnded: boolean, attention: readonly QuestEntry[]): QuestEntry[] {
  return [...(drawsEnded ? journal.done : []), ...attention, ...(drawsEnded ? journal.history : [])]
}

/** The plain line a pane's window shows while its history is first read. No spinner: nothing moves. */
export const READING_CHATS = 'READING YOUR CHATS'
/** Under it, with one pane in front whose own chat is not read yet. */
export const STILL_READING = 'Still reading this chat.'

/** A box for work no pane on the board owns. `of`: the pane that is gone; null for UNKNOWN PANE. */
interface OrphanPanel {
  id: string
  title: string
  rows: DrawnRow[]
  /** Its processes still running, and how many panes' that is. */
  left: React.ReactNode
  leftN: number
  /** A quest of it is not decided: its chat is still being read. */
  unread: boolean
  of: { when: string; about: string | null; reopen: (() => void) | null; said: string | null } | null
}

/** One row the log draws, with whose pane it is under and how it stands (core/questView). */
interface DrawnRow {
  /** The pane, or the board's window (ORPHAN_*), it is listed under. */
  pane: string
  /** "P8" and the pane's name, or DETACHED and whose it was. */
  tag: { slot: string | null; name: string }
  kind: string
  merc: Mercenary
  standing: QuestStanding
  /** Its report is open and it has since left the section (reading it collected it): still drawn, counted nowhere. */
  kept?: boolean
}

/** Where the open row was last drawn, so it stays there while it is read. */
export interface OpenPlace<R> {
  id: string
  /** The scope it was opened in: a pane's id, or null for ALL PANES. */
  scope: string | null
  /** Its kind as it was drawn: a pane's last command takes its kind out of the lists with it. */
  drawn?: Kind | undefined
  /** The section, or the board window's id, and its place there. */
  section: string
  index: number
  row: R
}

/**
 * THE OPEN ROW, WHEN ITS SECTION NO LONGER HOLDS IT. It stays only so the owner can finish
 * reading, as the quest truly is now, and only in the log it was opened in:
 *  - `now`: its quest as the lists have it (read, so filed; or ended and
 *    delivered). Drawn where it was, counted nowhere.
 *  - no list holds it any more: a panel being read never closes by itself. A
 *    command is let go only when it finished cleanly, so it is DONE; another
 *    quest at work whose row is gone (a new attempt has one of its own) is over
 *    with no word of how.
 * Only the owner shuts it: another scope, dismissed or cleared, its pane closed.
 */
export function openRowNow<R extends { merc: Mercenary; standing: QuestStanding; kept?: boolean }>(
  was: OpenPlace<R> | null,
  o: { scope: string | null; now: R | null; dismissed: boolean; command: boolean; paneHere: boolean },
): R | null {
  if (!was || was.scope !== o.scope || o.dismissed || !o.paneHere) return null
  if (o.now) return { ...o.now, kept: true }
  const row: R = { ...was.row, kept: true, standing: 'filed' }
  if (!isRunning(was.row.merc)) return row
  return { ...row, merc: o.command ? { ...was.row.merc, state: 'paid', currentTool: null } : { ...was.row.merc, state: 'left', currentTool: null, uncertain: { state: 'outcome-unknown', since: null } } }
}

/**
 * A ROW'S KIND, IN WORDS, beside its pane tag: CLAUDE HELPER, CODEX JOB,
 * CLAUDE JOB, SHELL. A quest's kind is what launched it and how; a command
 * says its own tag word.
 */
export function kindChip(kind: { key: string; name: string; utility?: UtilityRows }, m: Mercenary): string {
  if (kind.utility) return typeof kind.utility.tag === 'function' ? kind.utility.tag(m) : kind.utility.tag
  if (kind.key === OWN) return `${kind.name} HELPER`
  if (m.agentType === 'claude') return 'CLAUDE JOB'
  return `${kind.name} JOB`
}

/**
 * WHEN A ROW STARTED BEING WATCHED, for a running row whose own start is not
 * known: the quest log's first sight of it (TRACKED). Kept by row identity in
 * the window's own storage, so a restart does not start the count again, and
 * never shown as its real runtime. The oldest go past TRACKED_MAX.
 */
const TRACKED_KEY = 'harnes.quests.tracked'
const TRACKED_MAX = 200
let firstSeen: Map<string, number> | null = null
export function trackedSince(id: string, now: number): number {
  if (!firstSeen) {
    firstSeen = new Map()
    try {
      const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(TRACKED_KEY) ?? '[]')
      if (Array.isArray(saved)) for (const e of saved) if (Array.isArray(e) && typeof e[0] === 'string' && typeof e[1] === 'number' && Number.isFinite(e[1])) firstSeen.set(e[0], e[1])
    } catch { /* nothing usable saved: counted from now */ }
  }
  const was = firstSeen.get(id)
  if (was !== undefined && was <= now) return was
  firstSeen.set(id, now)
  while (firstSeen.size > TRACKED_MAX) firstSeen.delete(firstSeen.keys().next().value!)
  try { globalThis.localStorage?.setItem(TRACKED_KEY, JSON.stringify([...firstSeen])) } catch { /* storage full or off: this run still counts */ }
  return now
}

/** "last heard 41m ago", "41m ago", "just now" (the face draws capitals): an ended row's age, said as what its time is. */
export function endedAgo(m: Mercenary, now: number): string | null {
  const end = questEndAt(m)
  const said = finishedAge(ageLabel(end, now), end)
  if (!said) return null
  return m.uncertain?.state === 'lost-contact' ? `last heard ${said}` : said
}

export function QuestRail({
  unreadable,
  sessions,
  activeId,
  onOpenReport,
  onRevealReport,
  onClear,
  onHide,
  before,
  focus,
  camps,
  attention,
  attentionCount,
  orphans,
  orphanCamps,
  now: nowProp,
  asks,
  covered,
  personHere = true,
  onLooked,
  hidden = 0,
  onUndo,
  closedOpen = null,
  closes = NO_CLOSES,
  gone = [],
  onReopen,
  reopenSaid = null,
}: {
  /** The box whose card in the party is the one selected (core/closedPanes id, or NOBODYS): it leads, framed as the card is, and the head names it. */
  closedOpen?: string | null
  /** What main knows of the panes the owner ejected (AppSnapshot.closedPanes). */
  closes?: Closes
  /** What gone panes left running that is no quest (FeatureUi.questGone). */
  gone?: ReadonlyArray<{ label: string; node: React.ReactNode }>
  /** REOPEN an ejected pane with its chat. */
  onReopen?: ((label: string, at: number) => void) | undefined
  /** Why it could not, under the button that was pressed. */
  reopenSaid?: { label: string; at: number; text: string } | null
  /** Rows DISMISS or CLEAR hid in the last ten seconds, and the way back (renderer/hiddenQuests). */
  hidden?: number
  onUndo?: (() => void) | undefined
  /** Somebody is looking at harNES now (AppSnapshot.personHere, main/presence). */
  personHere?: boolean | undefined
  /** These asking rows (core/questView askKey) have been readable since then. Main decides whether anybody looked. */
  onLooked?: ((shown: Array<{ key: string; since: number }>) => void) | undefined
  /** When each uncollected ending first needed you (AppSnapshot.questAsks). */
  asks?: QuestAsks | undefined
  /** Those that ask because their chat cannot be read, by askKey (AppSnapshot.questsUnreadable). */
  unreadable?: readonly string[] | undefined
  /** A screen lies over the board: nothing under it is being looked at. */
  covered?: boolean
  /** No longer used: the always-active log has no kind filter. */
  startKind?: Record<string, string>
  /** No longer used: no row is marked seen by being on screen. */
  onSeenRows?: (rows: ReadonlyArray<{ camp: string; merc: Mercenary; id: string }>) => void
  /** No longer used: see onSeenRows. */
  onSeen?: (sessionId: string, picks: QuestPick[]) => void
  /** Features' rows in the board's own windows. See FeatureUi.questOrphanCamps. */
  orphanCamps?: (orphanId: string) => QuestCamp[]
  /**
   * Quests no pane on the board owns (DETACHED, OWNER UNKNOWN), each in a
   * window of the board's own below the two sections. See AppSnapshot.orphans.
   */
  orphans?: Array<{ id: string; title: string; mercs: Mercenary[] }>
  /** What a feature says needs you about a pane that is not a merc. See FeatureUi.questAttention. */
  attention?: (paneId: string) => React.ReactNode
  /** How many things that is. See FeatureUi.questAttentionCount. */
  attentionCount?: (paneId: string) => number
  sessions: Session[]
  activeId: string | null
  /** No longer used: the log is always active. */
  mode?: QuestMode
  /** Hide the whole column (⌘J brings it back). */
  onHide?: () => void
  /** Windows drawn above the quest log's sections: a summon's quest cards. */
  before?: React.ReactNode
  /** No longer used: the ALL | AT WORK switch is gone. */
  onSetting?: (key: string, value: unknown) => void
  /** `look` false: read without it counting as the row looked at. */
  onOpenReport: (sessionId: string, merc: Mercenary, look?: boolean) => Promise<MercReport | null>
  /** Show a merc's record in Finder. */
  onRevealReport: (sessionId: string, merc: Mercenary) => void
  /** A card the party asked to see. */
  focus?: QuestFocus | null
  /** Hired mercs under a pane, from features. See QuestCamp. */
  camps?: (paneId: string) => QuestCamp[]
  /** CLEAR and DISMISS: these rows (picks), under these panes, leave the log. */
  onClear: (sessionIds: string[], picks: QuestPick[]) => void
  /** The one renderer clock (App's useQuestClock), so every timer and every count reads one time. */
  now?: number
}) {
  const now = nowProp ?? Date.now()
  const orphanKey = (id: string) => id === ORPHAN_DETACHED || id === ORPHAN_UNKNOWN
  const allCampsOf = (id: string): QuestCamp[] => (orphanKey(id) ? orphanCamps?.(id) : camps?.(id)) ?? []
  const followedId = activeId !== null && sessions.some((s) => s.id === activeId) ? activeId : null
  const followed = sessions.find((s) => s.id === followedId) ?? null
  // THE SCOPE THE HEAD ALREADY SELECTS: the pane the party has on stage, or every pane.
  const scoped = followed ? [followed] : sessions

  // WHERE EACH ROW'S WORDS, REPORT AND MARK COME FROM, per pane (or board window).
  const kindsCache = new Map<string, Map<string, Kind>>()
  const kindsOf = (paneId: string): Map<string, Kind> => {
    const hit = kindsCache.get(paneId)
    if (hit) return hit
    const session = sessions.find((x) => x.id === paneId)
    const ownAgentId = session?.agentId ?? DEFAULT_AGENT_ID
    const kinds = new Map<string, Kind>()
    kinds.set(OWN, {
      key: OWN,
      counts: true,
      agentId: ownAgentId,
      name: shortName(getAdapter(ownAgentId).label),
      count: 0,
      stalled: (m) => isStopped(m) || isLostContact(m),
      src: {
        report: (m, look) => onOpenReport(paneId, m, look),
        reveal: (m) => onRevealReport(paneId, m),
        word: mercWord,
        peek: () => null,
      },
    })
    for (const c of allCampsOf(paneId)) {
      kinds.set(c.key, {
        key: c.key,
        counts: c.counts !== false,
        utility: c.utility,
        facts: c.facts,
        agentId: c.agentId ?? null,
        name: c.agentId ? shortName(getAdapter(c.agentId).label) : c.title,
        count: c.mercs.length,
        stalled: c.stalled,
        src: {
          report: c.report,
          reveal: c.reveal,
          word: (m) => c.word?.(m) ?? mercWord(m),
          peek: (m) => c.peek?.(m) ?? null,
          title: (m) => c.timeTitle?.(m),
        },
      })
    }
    kindsCache.set(paneId, kinds)
    return kinds
  }

  // EVERY ROW IN SCOPE, each placed by the one rule (core/questView), the same
  // lists and the same clock the card's "! n QUESTS NEED YOU" counts.
  const needsYou: DrawnRow[] = []
  const atWork: DrawnRow[] = []
  const uncollected: DrawnRow[] = []
  const justEnded: DrawnRow[] = []
  for (const s of scoped) {
    const v = questView(paneMercLists(s, allCampsOf(s.id), asks), now)
    const tag = { slot: `P${s.slot}`, name: s.title }
    const put = (into: DrawnRow[], rows: readonly { kind: string; merc: Mercenary; standing: QuestStanding }[]) => {
      for (const r of rows) into.push({ pane: s.id, tag, ...r })
    }
    put(needsYou, v.needsYou)
    put(atWork, v.atWork)
    put(uncollected, v.uncollected)
    put(justEnded, v.justEnded)
  }
  const byEnd = (a: DrawnRow, b: DrawnRow) => (questEndAt(b.merc) ?? -Infinity) - (questEndAt(a.merc) ?? -Infinity)
  needsYou.sort(byEnd)
  atWork.sort((a, b) => (a.merc.startedAt ?? Infinity) - (b.merc.startedAt ?? Infinity))
  uncollected.sort(byEnd)
  justEnded.sort(byEnd)

  /** Gone panes with a quest whose chat is not read yet. */
  let closedUnread = 0
  // THE BOARD'S OWN BOXES, after the two sections whichever pane the log follows: one for each pane that is gone and left
  // something that went on (core/closedPanes), and UNKNOWN PANE. Work whose pane is gone must not be missed. The one whose
  // card is selected in the party comes before them. Under the same rule: an ended row a day old is filed.
  const boxOf = (id: string, pane: string, title: string, lists: MercList[], node: React.ReactNode, leftN: number, of: { when: string; about: string | null; reopen: (() => void) | null; said: string | null } | null): OrphanPanel => {
    const v = questView(lists, now)
    if (v.reading.length > 0) closedUnread += 1
    const rows: DrawnRow[] = [...v.needsYou, ...v.atWork, ...v.uncollected, ...v.justEnded].map((r) => ({
      pane,
      // A guess is said as one. In a closed pane's own box, its name is the title.
      tag: { slot: null, name: pane === ORPHAN_UNKNOWN && r.merc.owner?.label ? `MAYBE ${r.merc.owner.label}`.toUpperCase() : '' },
      ...r,
    }))
    return { id, title, rows, left: node, leftN, unread: v.reading.length > 0, of }
  }
  const orphanMercs = (id: string) => (orphans ?? []).find((o) => o.id === id)?.mercs ?? []
  const closedLists = withCloses(orphanLists(orphanMercs(ORPHAN_DETACHED), allCampsOf(ORPHAN_DETACHED), asks), closes, OWN_CAMP)
  const orphanPanels: OrphanPanel[] = [
    ...closedGroups(closedLists, closes.panes, gone.map((g) => g.label)).map((g) => {
      const mine = gone.filter((x) => x.label === g.label)
      return boxOf(g.id, ORPHAN_DETACHED, g.name, g.lists, mine.length ? mine.map((x, k) => <div key={k}>{x.node}</div>) : null, mine.length, {
        when: closedLine(g.closedAt, now), about: g.about,
        reopen: g.reopen && onReopen && g.label !== null && g.closedAt !== null ? () => onReopen(g.label!, g.closedAt!) : null,
        said: reopenSaid && reopenSaid.label === g.label && reopenSaid.at === g.closedAt ? reopenSaid.text : null,
      })
    }),
    boxOf(NOBODYS, ORPHAN_UNKNOWN, UNKNOWN_PANE, orphanLists(orphanMercs(ORPHAN_UNKNOWN), allCampsOf(ORPHAN_UNKNOWN), asks), null, 0, null),
  ].filter((o) => o.rows.length > 0 || o.leftN > 0 || o.unread)
  // Nothing left in it (all dismissed): the log is the pane's again.
  const lead = orphanPanels.find((o) => o.id === closedOpen) ?? null

  // ONE CARD OPEN AT A TIME, keyed by pane and row (questRowId), with its report once read.
  const [openId, setOpenId] = useState<string | null>(null)
  const [reports, setReports] = useState<Record<string, MercReport | 'loading'>>({})
  const [copied, setCopied] = useState<string | null>(null)
  const [askOpen, setAskOpen] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const rowIdOf = (r: Pick<DrawnRow, 'pane' | 'kind' | 'merc'>) => `${r.pane}/${questRowId(r.kind, r.merc)}`

  // AN OPEN ROW STAYS UNTIL ITS PANEL IS SHUT (openRowNow): opening a RESULT collects the row, which files it. It is
  // counted nowhere meanwhile, so the head and the section say what the party card says.
  const openPlace = useRef<OpenPlace<DrawnRow> | null>(null)
  const dismissed = useRef(new Set<string>())
  const sections: Array<[string, DrawnRow[]]> = [['needs', needsYou], ['work', atWork], ['uncollected', uncollected], ['ended', justEnded], ...orphanPanels.map((o): [string, DrawnRow[]] => [o.id, o.rows])]
  let placeNow: OpenPlace<DrawnRow> | null = null
  if (openId) {
    for (const [section, rows] of sections) {
      const index = rows.findIndex((r) => rowIdOf(r) === openId)
      if (index >= 0) placeNow = { id: openId, scope: followedId, section, index, row: rows[index]!, drawn: kindsOf(rows[index]!.pane).get(rows[index]!.kind) }
    }
    const was = openPlace.current?.id === openId ? openPlace.current : null
    // Opened in another pane's log, or just dismissed: shut, though its row may still be listed for a moment.
    if (placeNow && ((was && was.scope !== followedId) || dismissed.current.has(openId))) placeNow = null
    else if (!placeNow && was) {
      const pane = was.row.pane
      const session = scoped.find((s) => s.id === pane)
      const orphan = orphanKey(pane) ? (orphans ?? []).find((o) => o.id === pane) : undefined
      const all = session ? paneMercLists(session, allCampsOf(pane), asks)
        : pane === ORPHAN_DETACHED ? closedLists : orphanKey(pane) ? orphanLists(orphan?.mercs ?? [], allCampsOf(pane), asks) : []
      let found: DrawnRow | null = null
      for (const l of all) for (const m of l.mercs) if (rowIdOf({ pane, kind: l.kind, merc: m }) === openId) found = { ...was.row, merc: m, standing: 'filed' }
      const row = openRowNow(was, { scope: followedId, now: found, dismissed: dismissed.current.has(openId), command: !!(kindsOf(pane).get(was.row.kind) ?? was.drawn)?.utility, paneHere: !!session || orphanKey(pane) })
      if (row) {
        placeNow = { ...was, row }
        let into = sections.find(([k]) => k === was.section)?.[1]
        if (!into && orphanKey(pane)) {
          // It was the window's only row: the window stays with it.
          const owner = row.merc.owner
          const panel: OrphanPanel = { id: was.section, title: pane === ORPHAN_UNKNOWN ? UNKNOWN_PANE : closedName(owner?.label ?? null), rows: [], left: null, leftN: 0, unread: false,
            of: pane === ORPHAN_UNKNOWN ? null : { when: closedLine(owner?.closedAt ?? null, now), about: null, reopen: null, said: null } }
          orphanPanels.push(panel)
          into = panel.rows
        }
        into?.splice(Math.min(was.index, into.length), 0, row)
      }
    }
  }
  const openHere = openId !== null && placeNow !== null
  useEffect(() => {
    openPlace.current = placeNow
    if (openId && !placeNow) setOpenId(null)
  })
  // LOOKED AT (main/askBook): nothing is filed unseen, and a quest is seen here or nowhere. A card's count, or its pane
  // on the stage with this log hidden or scrolled away, shows nobody how it ended.
  const asking = [...needsYou, ...orphanPanels.flatMap((o) => o.rows)].filter((r) => r.standing === 'needs-you' && !r.kept).map((r) => ({ id: rowIdOf(r), key: askKey(r.kind, r.merc) }))
  const askingRef = useRef(asking)
  askingRef.current = asking
  const anyAsking = asking.length > 0
  useEffect(() => {
    if (!anyAsking || !personHere || covered || !onLooked) return
    const since = new Map<string, { at: number; wall: number }>()
    const told = new Map<string, number>()
    const t = setInterval(() => {
      // The dwell by a clock nobody can set back; the time told to main is the wall's, as its own are.
      const at = performance.now()
      const now = readable(listRef.current, askingRef.current)
      for (const k of [...since.keys()]) if (!now.some((r) => r.key === k)) since.delete(k)
      for (const r of now) if (!since.has(r.key)) since.set(r.key, { at, wall: Date.now() })
      // Said again now and then while it stays in front: the touch that makes it a look may come later.
      const shown = now.filter((r) => at - since.get(r.key)!.at >= LOOK_MS && at - (told.get(r.key) ?? -LOOK_AGAIN_MS) >= LOOK_AGAIN_MS)
      for (const r of shown) told.set(r.key, at)
      if (shown.length) onLooked(shown.map((r) => ({ key: r.key, since: since.get(r.key)!.wall })))
    }, LOOK_EVERY_MS)
    return () => clearInterval(t)
  }, [anyAsking, personHere, covered, onLooked])
  /** CLEAR and DISMISS: gone at once, its panel with it. */
  const movedAt = useRef(new Map<string, { top: number; at: number }>())
  useLayoutEffect(() => {
    // Where each row stands in the list, and since when. Scrolling moves none of them.
    const now = performance.now()
    const next = new Map<string, { top: number; at: number }>()
    for (const el of listRef.current?.querySelectorAll<HTMLElement>('[data-quest]') ?? []) {
      const was = movedAt.current.get(el.dataset['quest']!)
      next.set(el.dataset['quest']!, was && was.top === el.offsetTop ? was : { top: el.offsetTop, at: now })
    }
    movedAt.current = next
  })
  const clearRows = (panes: string[], picks: QuestPick[], rows: readonly DrawnRow[], e: React.MouseEvent) => {
    if (!meant(e.detail, performance.now(), rows.map((r) => movedAt.current.get(rowIdOf(r))?.at ?? -STILL_MS))) return
    for (const r of rows) dismissed.current.add(rowIdOf(r))
    if (openId && rows.some((r) => rowIdOf(r) === openId)) setOpenId(null)
    onClear(panes, picks)
  }
  // THE HEAD COUNTS WHAT IT NAMES, and nothing else: a pane, or the box whose card is selected. Each box carries its own numbers too.
  const needsN = needsYou.filter((r) => !r.kept).length + scoped.reduce((n, x) => n + (leftWaits(x) ? 0 : attentionCount?.(x.id) ?? 0), 0)
  const workN = atWork.filter((r) => !r.kept).length
  const inLead = (standing: QuestStanding) => lead!.rows.filter((r) => r.standing === standing && !r.kept).length
  const headNeeds = lead ? inLead('needs-you') + lead.leftN : needsN
  const headWork = lead ? inLead('at-work') : workN
  // The open row's loader, while it is still running: TASK ▾ follows it live.
  const liveLoad = useRef<(() => Promise<MercReport | null>) | null>(null)
  // The open row's loader, for a finished row's panel still reading its record.
  const openLoad = useRef<((look: boolean) => Promise<MercReport | null>) | null>(null)
  const openReport = (id: string, load: (look: boolean) => Promise<MercReport | null>, live = false) => {
    if (openId === id) {
      setOpenId(null)
      liveLoad.current = null
      openLoad.current = null
      return
    }
    dismissed.current.delete(id)
    setOpenId(id)
    liveLoad.current = live ? () => load(true) : null
    openLoad.current = live ? null : load
    setReports((r) => ({ ...r, [id]: 'loading' }))
    // A FAILED OR EMPTY LOAD says the record could not be read, never "nothing written".
    void load(true).then(settledReport, () => UNREAD).then((report) => setReports((r) => ({ ...r, [id]: report })))
  }
  // A RUNNING ROW'S TASK ▾ UPDATES WHILE IT IS OPEN, without flashing back to Reading….
  useEffect(() => {
    if (!openId) return
    const t = setInterval(() => {
      const load = liveLoad.current
      if (!load) return
      void load().then(settledReport, () => UNREAD).then((report) => {
        // What was read stays when a later read finds nothing (its row may be gone by then).
        setReports((r) => (r[openId] === undefined || report === UNREAD ? r : { ...r, [openId]: report }))
      })
    }, LIVE_MS)
    return () => clearInterval(t)
  }, [openId])
  // A FINISHED ROW'S PANEL STILL READING ITS RECORD ASKS AGAIN.
  const openStatus = openId ? reports[openId] : undefined
  const pendingOpen = !!openId && openStatus !== undefined && openStatus !== 'loading' && openStatus.status === 'pending'
  useEffect(() => {
    const load = openLoad.current
    if (!openId || !pendingOpen || !load) return
    return followPending(
      load,
      () => onScreen(listRef.current, [{ id: openId }]).length > 0,
      (report) => setReports((r) => (r[openId] === undefined || r[openId] === 'loading' ? r : { ...r, [openId]: report })),
    )
  }, [openId, pendingOpen])

  // THE PARTY POINTS, THE LOG ANSWERS: a row clicked in the party is scrolled
  // to and, when it has ended, opened. A row the log no longer draws (filed)
  // has nowhere to go.
  useEffect(() => {
    if (!focus) return
    if (focus.key === null) {
      // A box that is selected leads the list: its top is that box's.
      listRef.current?.scrollTo({ top: 0 })
      return
    }
    const all = [...needsYou, ...atWork, ...uncollected, ...justEnded, ...orphanPanels.flatMap((o) => o.rows)].filter((r) => r.pane === focus.sessionId && (!focus.kind || (focus.kind === 'own' ? r.kind === OWN : r.kind === focus.kind)))
    const hit = all.find((r) => focusNames(focus, r.merc, true)) ?? all.find((r) => focusNames(focus, r.merc, false))
    if (!hit) return
    const rowId = rowIdOf(hit)
    const src = kindsOf(hit.pane).get(hit.kind)?.src
    if (!isRunning(hit.merc) && hit.merc.hasReport && openId !== rowId && src && markable(hit.kind, hit.merc)) openReport(rowId, (look) => src.report(hit.merc, look))
    // Two frames: an opened row is drawn by the render this effect causes.
    requestAnimationFrame(() => requestAnimationFrame(() =>
      listRef.current?.querySelector(`[data-quest="${CSS.escape(rowId)}"]`)?.scrollIntoView({ block: 'nearest' }),
    ))
    // Only a new ask moves the log; a snapshot arriving must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.n])

  const activeAgentId = followed?.agentId ?? sessions[0]?.agentId ?? DEFAULT_AGENT_ID
  const hires = followed
    ? getAdapter(followed.agentId).hiresSubagents
    : sessions.length
      ? sessions.some((s) => getAdapter(s.agentId).hiresSubagents)
      : getAdapter(activeAgentId).hiresSubagents

  /** The picks that take these rows out (CLEAR, DISMISS), by the one rule CLEAR always had (clearableRow). */
  const picksOf = (rows: readonly DrawnRow[]): { panes: string[]; picks: QuestPick[] } => {
    const picks: QuestPick[] = []
    const panes: string[] = []
    for (const r of rows) {
      const camp = allCampsOf(r.pane).find((c) => c.key === r.kind)
      const got = sweepPicks(r.pane, [{ kind: r.kind, merc: r.merc, children: [] }], () => camp)
      if (got.length === 0) continue
      picks.push(...got)
      if (!panes.includes(r.pane)) panes.push(r.pane)
    }
    return { panes, picks }
  }

  /** A row on its own: one that cannot be drawn leaves the rest of the log standing. */
  const card = (r: DrawnRow) => (
    <Part key={rowIdOf(r)} name="quest" what="THIS QUEST’S ROW" className="part-row"><Draw it={() => drawRow(r)} /></Part>
  )
  const drawRow = (r: DrawnRow) => {
    const m = r.merc
    const id = rowIdOf(r)
    const kind = kindsOf(r.pane).get(r.kind) ?? (placeNow?.id === id ? placeNow.drawn : undefined) ?? strayKind(r.kind)
    const src = kind.src
    // HOW IT STANDS, never whose it was: its box's title says that. In the plain words of core/questPlain.
    const bare = withoutOwner(m)
    // A command its list let go of as it finished (openRowNow): the feature has no word for it any more.
    const gone = r.kept === true && !!kind.utility && m.state === 'paid'
    const own = gone || r.kind === OWN ? mercWord(bare) : src.word(m)
    const word = plainWord(own === 'DETACHED' || own === 'OWNER UNKNOWN' ? mercWord(bare) : own)
    const open = openHere && openId === id
    const report = reports[id]
    const needs = r.standing === 'needs-you' && !r.kept
    // By what it is doing, wherever its row is: one still going with its pane gone is as live as any.
    const running = isRunning(bare)
    const held = m.checkedAt !== undefined
    // THE RUNNING CLOCK, on the status line: from its start, or
    // TRACKED from the log's first sight of it when its start is not known.
    const start = m.startedAt ?? null
    // Resting between jobs, nothing is on the clock.
    // NOT CONFIRMED AT WORK NOW (held), it stands still at the last time it was: at least that long.
    const tracked = r.standing === 'at-work' && (start === null || held)
    const from = start ?? (held ? null : trackedSince(id, now))
    const until = held ? m.checkedAt ?? null : now
    // "At least" some seconds says nothing: left out under a minute.
    const counts = from !== null && until !== null && (!tracked || until - from >= 60_000)
    const clock = r.standing === 'at-work' && word !== 'RESTING' && counts ? clockLabel(from, until) : null
    // LOST CONTACT AND OUTCOME UNKNOWN say their time on a line of its own: beside words that long it was cut to "LAST H…".
    const said = r.standing === 'at-work' ? null : endedAgo(m, now)
    const ago = m.uncertain || word === 'RAN OUT OF TURNS' ? null : said
    const heard = m.uncertain && m.uncertain.since === null && said ? (m.uncertain.state === 'lost-contact' ? said : `last seen ${said}`) : null
    const facts = kind.facts?.(m) ?? factsOf(kind, m)
    const labels = kind.utility?.labels ?? QUEST_LABELS
    const wholeAsk = askOpen === id
    const trouble = owesALook(m) || endedBadly(m) || (kind.stalled?.(m) ?? false) || m.uncertain != null || m.outcome?.state === 'turn-limit' || m.outcome?.state === 'ended-unknown'
    const wordColor = held ? 'var(--hn-ink-faint)' : r.standing === 'at-work' ? stateColor(bare.state) : trouble ? 'var(--hn-danger-text)' : 'var(--hn-selected)'
    const ageTitle = src.title?.(m) ?? endTitle(m)
    const dismiss = needs ? picksOf([r]) : null
    // A Claude job gone quiet, not known to wait: the way to it, inside DETAILS only.
    const look = running && src.peek(bare) === QUIET_LINE ? answerCommand(m) : null
    const copyCommand = (cmd: string) => (
      <button type="button" className="qcard-report qanswer" onClick={() => { void navigator.clipboard.writeText(cmd); setCopied(`${id}#answer`); setTimeout(() => setCopied((c) => (c === `${id}#answer` ? null : c)), 1500) }}>
        {copied === `${id}#answer` ? 'COPIED' : 'COPY COMMAND'}
      </button>
    )
    const panel = open && (
      <div className="qcard-answer">
        {look && <div className="qcard-peek qhow">To open it, run this in a terminal:</div>}
        {look && <div className="qcard-peek qcommand">{look}</div>}
        {look && copyCommand(look)}
        {facts && <span className="qfact">{facts}</span>}
        {report === 'loading' || report === undefined ? (
          <div className="qcard-answer-text">Reading…</div>
        ) : (
          <>
            {!report.asked && !report.status && (report.text || report.askedNone) && (
              <>
                <span className="qk">{labels.asked}</span>
                <div className="qcard-answer-text qcard-answer-none">{report.askedNone ?? REPORT_WORDS.noRequest}</div>
                <span className="qk">{needs && trouble && !kind.utility ? 'WHAT HAPPENED' : running && !kind.utility ? 'LATEST' : labels.answered}</span>
              </>
            )}
            {report.asked && (
              <>
                <span className="qk">{labels.asked}</span>
                <AskedBlock text={report.asked} cut={report.askedCut} rest={report.askedRest} open={wholeAsk} label={labels.whole} toggle={() => setAskOpen(wholeAsk ? null : id)} />
                <span className="qk">{needs && trouble && !kind.utility ? 'WHAT HAPPENED' : running && !kind.utility ? 'LATEST' : labels.answered}</span>
              </>
            )}
            {report.text ? (
              <div className="qcard-answer-text">{report.text}</div>
            ) : (
              <div className="qcard-answer-text qcard-answer-none">{reportNone(report, running && !kind.utility, labels.none)}</div>
            )}
            {report.lastRan && (
              <>
                <span className="qk">{running ? 'RUNNING NOW' : 'LAST RAN'}</span>
                <div className="qcard-peek">$ {report.lastRan}</div>
              </>
            )}
          </>
        )}
        <div className="qcard-answer-actions">
          {report && report !== 'loading' && report.text && (
            <button
              type="button"
              className="rail-mode silk"
              onClick={() => {
                void navigator.clipboard.writeText(report.text ?? '')
                setCopied(id)
                setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500)
              }}
            >
              {copied === id ? 'COPIED' : 'COPY'}
            </button>
          )}
          {src.reveal && !(r.kind === OWN && report && report !== 'loading' && report.file === null) && (
            <button type="button" className="rail-mode silk" onClick={() => src.reveal?.(m)} title={kind.utility ? 'Show the file in Finder' : 'Show the record in Finder'}>
              {labels.reveal}
            </button>
          )}
        </div>
      </div>
    )
    // DETAILS on a quest that did not finish: often only its last words are there, and RESULT promised more.
    const panelWord = word === '✓ DONE' || word === 'RESTING' ? 'RESULT' : 'DETAILS'
    // The button that opens the row: TASK on a running quest, OUTPUT on a command, RESULT on an ended quest.
    const action = kind.utility ? (
      <button type="button" className="qcard-report" aria-expanded={open} onClick={() => openReport(id, (look) => src.report(m, look))} title="The command, and the end of what it printed">
        {kind.utility.action} {open ? '▴' : '▾'}
      </button>
    ) : running && !m.statusOnly ? (
      <button type="button" className="qcard-report" aria-expanded={open} onClick={() => openReport(id, (look) => src.report(m, look), true)} title="What it was asked, and the latest thing it wrote (follows it while open)">
        TASK {open ? '▴' : '▾'}
      </button>
    ) : m.hasReport && markable(r.kind, m) ? (
      <button type="button" className="qcard-report" aria-expanded={open} onClick={() => openReport(id, (look) => src.report(m, look))} title={trouble ? 'What is known about where it stopped' : 'What it was asked, and what it said when it finished'}>
        {panelWord} {open ? '▴' : '▾'}
      </button>
    ) : null
    // THE LINES UNDER IT, in this order: how it stands, the last thing it ran or asked, and why it is yours or what to do.
    const answer = needs && word === 'NEEDS INPUT' ? answerCommand(m) : null
    const why = gone ? null : kind.utility?.why?.(m) ?? null
    const said1 = gone ? null : src.peek(bare)
    // The command to answer with has a line of its own below: a text that only names it is no question.
    const peek = answer && said1?.includes(answer) ? null : said1
    const how = kind.utility ? why ?? peek ?? (word === 'STOPPED' ? "harNES can't tell what stopped it" : null) : word === 'NEEDS INPUT' ? (peek ? null : 'It is waiting for your answer.') : standingLine(bare, word, now)
    const codexRan = r.kind !== OWN && !kind.utility && (word === '✗ FAILED' || word === 'NEEDS INPUT' || running) && !held ? peek : null
    const ran = codexRan === null ? null : kind.agentId !== 'codex' || codexRan.startsWith('$ ') ? codexRan : `last ran: ${codexRan}`
    const todo = answer ? 'To answer it, run this in a terminal:' : needs && word !== 'NEEDS INPUT' ? unreadable?.includes(askKey(r.kind, m)) ? CHAT_UNREADABLE : needsLine(word, action ? (kind.utility ? kind.utility.action : panelWord) : null) : null
    // DISMISS: this row leaves the log (the CLEAR rule, one row).
    // On the model's line, under RESULT, when there is one: beside the pane tag and CLAUDE HELPER it cut both short.
    const dismissBtn = dismiss && dismiss.picks.length > 0 ? (
      <button type="button" className="qcard-report qdismiss" onClick={(e) => clearRows(dismiss.panes, dismiss.picks, [r], e)} title="Take this row out of NEEDS YOU. Its record is kept.">
        DISMISS
      </button>
    ) : null
    const run = runsOnParts(m)
    const dismissOnRun = !kind.utility && !!(run.model || run.effort || (m.tokens > 0 && !m.tokensHidden))
    return (
      <div key={id} data-quest={id} className={`qcard q-${m.state} q-std-${r.standing} ${kind.utility ? 'q-util' : ''} ${word === '✓ DONE' ? 'q-done' : ''} ${needs ? 'q-needs' : ''} ${held ? 'q-unconfirmed' : ''}`}>
        <span className="qmark">{kind.utility ? kind.utility.mark(m) : kind.agentId ? <HarnessMark agentId={kind.agentId} /> : null}</span>
        <div className="qbody">
          {kind.utility ? (
            <div className="qutil-line">
              <span className={`qutil-what ${open ? 'open' : ''}`} title={m.label}>{m.label}</span>
            </div>
          ) : (
            <div className="qcard-head">
              <span className="qcard-name" title={m.label}>{m.label}</span>
            </div>
          )}
          <div className="qcard-meta qcard-line">
            <span className="qword" style={{ color: wordColor }}>{running && !held && <span className="run-sq" aria-hidden="true" />}{word}</span>
            {clock && (
              <span className={`qtime ${tracked ? 'tracked' : ''}`} title={tracked ? (held ? 'From its start to when it was last seen at work' : 'Its start is not on record: the time since the quest log first saw it') : `On this quest for ${clock}`}>
                {tracked ? `AT LEAST ${clock}` : clock}
              </span>
            )}
            {!clock && ago && <span className="qage" title={ageTitle}>{ago}</span>}
            {action}
          </div>
          {!kind.utility && <RunLine m={m} action={dismissOnRun ? dismissBtn : null} />}
          {r.standing === 'uncollected' && <div className="qcard-meta quncollected" title="It ended while this pane's agent was at work. The agent may still pick it up; if it does not, this quest needs you once the agent stops.">{WAITING_FOR_AGENT}</div>}
          {how && <div className={why ? 'qutil-why' : 'qcard-peek qhow'}>{how}</div>}
          {ran && <div className={`qcard-peek ${word === 'NEEDS INPUT' ? 'qhow' : ''}`} title={ran}>{ran}</div>}
          {todo && <div className="qcard-peek qhow">{todo}</div>}
          {answer && <div className="qcard-peek qcommand">{answer}</div>}
          {answer && copyCommand(answer)}
          {heard && <div className="qcard-peek qheard" title={ageTitle}>{heard}</div>}
          <div className="qowner">
            {/* In a board window, a row with nobody's name to give says nothing its window's title has not said. */}
            {r.tag.name && (
              <span className="qpane" title={[r.tag.slot, r.tag.name].filter(Boolean).join(' ')}>
                {r.tag.slot && <b>{r.tag.slot}</b>}
                <span className="qpane-n">{r.tag.name}</span>
              </span>
            )}
            <span className="qkind">{kindChip(kind, m)}</span>
            {!dismissOnRun && dismissBtn}
          </div>
          {panel}
        </div>
      </div>
    )
  }

  // WHAT A FEATURE SAYS NEEDS YOU ABOUT A PANE (processes a closed pane left running), first under NEEDS YOU.
  const left = scoped.map((s) => ({ id: s.id, node: attention?.(s.id), waits: leftWaits(s) })).filter((a) => !!a.node)
  const attn = left.filter((a) => !a.waits)
  const attnWaits = left.filter((a) => a.waits)
  // Only while there is something to read: a new pane has no history, whatever was typed in it.
  // CHATS THAT STILL DECIDE SOMETHING, of the whole board: quests from before harNES started are asked about by nobody
  // until those are read (main/deciding). Read for other reasons, a chat is said to be read, and not counted.
  const undecidedIn = (s: Session): boolean => questView(paneMercLists(s, allCampsOf(s.id), asks), now).reading.length > 0
  const chatsLeft = sessions.filter(undecidedIn).length + closedUnread
  const reading = scoped.filter((s) => s.readingHistory === true && s.hasPast !== false)
  const clearAll = picksOf(needsYou.filter((r) => !r.kept))
  const nothing = needsYou.length === 0 && atWork.length === 0 && uncollected.length === 0 && justEnded.length === 0 && left.length === 0 && orphanPanels.length === 0 && reading.length === 0

  /** A box of the board's own: what is left of a pane that is gone, or of one nobody can name. */
  const orphanBox = (o: OrphanPanel) => {
    const ended = o.rows.filter((r) => r.standing === 'needs-you' && !r.kept)
    const working = o.rows.filter((r) => r.standing === 'at-work' && !r.kept).length
    const clear = picksOf(ended)
    return (
      <div key={o.id} className={`qgroup qorphan${o === lead ? ' on' : ''}`} data-box={o.of ? 'closed' : 'unknown'} data-needs={ended.length + o.leftN > 0 ? '' : undefined}>
        <div className="qgroup-head qsec-head">
          <span className="qsec-word">{o.title}</span>
          <span className="qorphan-n" data-rows={ended.length + working}>
            {working > 0 && <span className="qgroup-n" style={{ color: 'var(--hn-working-text)' }} title={`${working} at work`}><span className="run-sq" aria-hidden="true" />{working}</span>}
            {ended.length + o.leftN > 0 && <span className="qgroup-n" style={{ color: 'var(--hn-danger-text)' }} title={`${ended.length + o.leftN} ${ended.length + o.leftN === 1 ? 'needs' : 'need'} you`}>!{ended.length + o.leftN}</span>}
          </span>
          {clear.picks.length > 0 && <PaneClear sessionId={o.id} picks={clear.picks} onClear={(_, picks, e) => clearRows(clear.panes, picks, ended, e)} />}
        </div>
        {o.of && (
          <div className="qclosed">
            <span className="qclosed-when silk">{o.of.when}</span>
            {o.of.reopen && <button type="button" className="qcard-report" onClick={o.of.reopen} title="Open this pane again, with its chat">REOPEN</button>}
            {o.of.said && <span className="qclosed-said" role="status">{o.of.said}</span>}
            {o.of.about && <span className="qclosed-about" title={o.of.about}>{o.of.about}</span>}
          </div>
        )}
        {!o.of && <div className="qcard-peek qhow qorphan-why">harNES can't tell which pane started {o.rows.length === 1 ? 'this' : 'these'}.</div>}
        {o.left && <div className="qattn">{o.left}</div>}
        {o.unread && <div className="qcard-peek qhow qorphan-why">{STILL_READING}</div>}
        {o.rows.map(card)}
      </div>
    )
  }

  return (
    <div className="quests" ref={listRef}>
      {/* ONE ROW, BUILT LIKE THE PARTY'S HEAD (docs/DESIGN-SYSTEM.md §8.2): the
          title, the two counts (a square for at work, "!" for needs you: shape
          and number, never colour alone), then HIDE. No ALL | AT WORK switch:
          the log is always active. */}
      <div className="rail-head">
        <span className="rail-title silk">QUEST LOG</span>
        <span className="rail-head-extra qhead-counts">
          <span className={`qhead-n ${headWork ? '' : 'zero'}`} style={{ color: headWork ? 'var(--hn-working-text)' : undefined }} title={`${headWork} at work`}>
            <span className="run-sq" aria-hidden="true" />{headWork}
          </span>
          <span className={`qhead-n ${headNeeds ? '' : 'zero'}`} style={{ color: headNeeds ? 'var(--hn-danger-text)' : undefined }} title={`${headNeeds} ${headNeeds === 1 ? 'needs' : 'need'} you`}>
            !{headNeeds}
          </span>
        </span>
        {onHide && (
          <button type="button" className="rail-mode silk rail-hide" onClick={onHide} title="Hide the quest log (⌘J)">
            HIDE
          </button>
        )}
        <span className="rail-scope silk" title={lead ? `What is left of ${lead.title}, selected in the party` : followed ? `Following ${followed.title}, the pane selected in the party` : 'No pane selected: every pane’s quests'}>
          {lead ? lead.title : questScope(followed)}
        </span>
      </div>

      {lead && <>
        {orphanBox(lead)}
        {/* Whose the rows below are, now that the head names something else. */}
        {(followed || needsYou.length + atWork.length + uncollected.length + justEnded.length > 0) && <div className="rail-scope qrest silk">{questScope(followed)}</div>}
      </>}
      {followed && <PaneRunsOn agentId={followed.agentId} model={followed.model} effort={followed.effort} />}
      {(chatsLeft > 0 || reading.length > 0) && (
        <div className="qgroup-reading silk" title="harNES is reading your chats to see what happened before it started. Everything works meanwhile. What nobody was told of shows up here once its chat is read.">
          {READING_CHATS}{chatsLeft > 0 ? ` ${chatsLeft} TO GO` : ''}
        </div>
      )}
      {followed && undecidedIn(followed) && <div className="qcard-meta qempty" style={{ padding: 8 }}>{STILL_READING}</div>}

      {/* Nothing is said to be none while a chat that may still ask is being read. */}
      {nothing && !(followed ? undecidedIn(followed) : chatsLeft > 0) && (
        <div className="qcard-meta qempty" style={{ padding: 8 }}>
          {!hires ? `harNES can’t read subagent activity for ${getAdapter(activeAgentId).label} yet.` : questEmptyText(followed)}
        </div>
      )}

      {(needsYou.length > 0 || attn.length > 0) && (
        <div className="qgroup qneeds">
          <div className="qgroup-head qsec-head">
            <span className="qsec-word" style={{ color: 'var(--hn-danger-text)' }}>! NEEDS YOU</span>
            {needsN > 0 && <span className="qgroup-n">{needsN}</span>}
            {clearAll.picks.length > 0 && (
              <PaneClear sessionId={clearAll.panes[0] ?? ''} picks={clearAll.picks} onClear={(_, picks, e) => clearRows(clearAll.panes, picks, needsYou, e)} />
            )}
          </div>
          {attn.map((a) => <div key={`attn-${a.id}`} className="qattn">{a.node}</div>)}
          {needsYou.map(card)}
        </div>
      )}

      {/* A summon's card is tall: under what needs you, never in front of it. */}
      {before}

      {(atWork.length > 0 || uncollected.length > 0 || justEnded.length > 0 || attnWaits.length > 0) && (
        <div className="qgroup qwork">
          <div className="qgroup-head qsec-head">
            <span className="qsec-word" style={{ color: 'var(--hn-working-text)' }}><span className="run-sq" aria-hidden="true" />AT WORK</span>
            {workN > 0 && <span className="qgroup-n">{workN}</span>}
          </div>
          {atWork.map(card)}
          {/* UNCOLLECTED: it ended, and this pane's agent is at work and may still pick it up. Not asked of you yet, and counted nowhere. */}
          {uncollected.map(card)}
          {attnWaits.map((a) => (
            <div key={`attn-${a.id}`} className="qattn">
              <div className="qcard-meta quncollected qattn-waits" title="This pane's agent is at work and may still end them. They need you once it stops.">{WAITING_FOR_AGENT}</div>
              {a.node}
            </div>
          ))}
          {/* JUST ENDED: its outcome reached the agent that launched it. Shown here for a minute, counted nowhere. */}
          {justEnded.map(card)}
        </div>
      )}

      {orphanPanels.filter((o) => o !== lead).map(orphanBox)}

      {/* AT THE FOOT, over the list, so nothing moves under the pointer when it comes or goes. */}
      {hidden > 0 && (
        <div className="qundo silk" role="status">
          <span>{hidden} HIDDEN.</span>
          <button type="button" className="rail-mode silk" onClick={onUndo} title={hidden === 1 ? 'Bring it back' : 'Bring them back'}>UNDO</button>
        </div>
      )}
    </div>
  )
}

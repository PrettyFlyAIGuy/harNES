/**
 * The stage: `stage = [active, ...pinned]`, at most 4 visible.
 *
 * v1 renders one pane, but the data model supports four from day one so pinning is
 * additive rather than a refactor.
 *
 * The hard lesson encoded here (from an earlier tool whose cursor also moved its panes):
 * WHICH PANES ARE VISIBLE IS EXPLICIT STATE, never a side effect of moving a cursor.
 * Every function below returns a new StageState; nothing mutates.
 */

import { sectionOf, type RailSection } from './groups'
import type { PaneGroup } from './groups'
import { groupOf } from './groups'
import { MIN_PANE_PX } from './ledgerFit'

export const MAX_VISIBLE = 4

export interface StageState {
  /** The session on the stage now. Null only when the party is empty. */
  active: string | null
  /** Held open (SPLIT), in that order. The active one is in it while it is held (isHeld). */
  pinned: string[]
  /**
   * In sight, not held: the pane you left by going to another one that was
   * already on the stage. The next pane you open from outside takes its place.
   */
  beside?: string[]
}

export const EMPTY_STAGE: StageState = { active: null, pinned: [] }

/** The explicit visible set, derived once and only here. */
export function visiblePanes(stage: StageState): string[] {
  const out: string[] = []
  if (stage.active) out.push(stage.active)
  for (const id of [...stage.pinned, ...(stage.beside ?? [])]) {
    if (id !== stage.active && !out.includes(id)) out.push(id)
  }
  return out.slice(0, MAX_VISIBLE)
}

/**
 * WHOSE PLACE A NEW PANE TAKES when it is made active: that of the one pane in sight
 * that is not held. With none, or two, which gives every pane a new size. Null then, and
 * for a pane already in sight. The new one is as large as this one is now: main
 * starts its process at that size, and the window draws its first output at it.
 */
export function takesPlaceOf(stage: StageState, id: string): string | null {
  const seen = visiblePanes(stage)
  const leaves = seen.filter((x) => !stage.pinned.includes(x))
  return leaves.length === 1 && !seen.includes(id) ? leaves[0]! : null
}

/** A process starts at this size when nothing is known of its pane's, and so does its terminal in the window. */
export const START_COLS = 120
export const START_ROWS = 30

export function isVisible(stage: StageState, sessionId: string): boolean {
  return visiblePanes(stage).includes(sessionId)
}

/** `beside` is there only while somebody is in it. */
function withBeside(stage: StageState, beside: readonly string[] = []): StageState {
  return beside.length > 0 ? { active: stage.active, pinned: stage.pinned, beside: [...beside] } : { active: stage.active, pinned: stage.pinned }
}

/** How many more panes can be pinned before the stage is full. */
export function remainingSlots(stage: StageState): number {
  return Math.max(0, MAX_VISIBLE - visiblePanes(stage).length)
}

/**
 * Bring a session to the stage.
 *
 * ONE ALREADY IN SIGHT ONLY GETS THE KEYBOARD: every pane stays, and what is held
 * stays held. A click into the second of two panes used to close the first.
 *
 * The outgoing active pane is NOT auto-pinned - staying visible is something you
 * ask for, and silently keeping panes around is how a stage fills up by accident.
 */
export function setActive(stage: StageState, sessionId: string): StageState {
  if (!sessionId || sessionId === stage.active) return stage
  const seen = visiblePanes(stage)
  if (!seen.includes(sessionId)) return { active: sessionId, pinned: stage.pinned.filter((id) => id !== sessionId) }
  return withBeside({ active: sessionId, pinned: stage.pinned }, seen.filter((id) => id !== sessionId && !stage.pinned.includes(id)))
}

/**
 * Pin a session so it stays visible when something else takes the stage.
 * Refuses silently when the stage is full - the caller surfaces that to the user.
 */
export function pin(stage: StageState, sessionId: string): StageState {
  if (!sessionId) return stage
  if (stage.pinned.includes(sessionId)) return stage
  // Pinning the active pane means "keep it when I move on".
  if (remainingSlots(stage) <= 0) return stage
  return withBeside({ active: stage.active, pinned: [...stage.pinned, sessionId] }, stage.beside?.filter((id) => id !== sessionId))
}

/** Letting the active pane go also closes what stood beside it only because of that: this is the way back to one pane. */
export function unpin(stage: StageState, sessionId: string): StageState {
  if (!stage.pinned.includes(sessionId)) return stage
  return withBeside({ active: stage.active, pinned: stage.pinned.filter((id) => id !== sessionId) }, sessionId === stage.active ? [] : stage.beside)
}

export function togglePin(stage: StageState, sessionId: string): StageState {
  return stage.pinned.includes(sessionId) ? unpin(stage, sessionId) : pin(stage, sessionId)
}

/** Is the active pane held open (SPLIT), so that it stays when another card is clicked? */
export function isHeld(stage: StageState): boolean {
  return stage.active !== null && stage.pinned.includes(stage.active)
}

/** Under the title of a held pane until there is a second one: until then nothing else on the stage has moved. */
export const HELD_ALONE = ['Held open.', 'Click another card to put it beside this one.'] as const
/** SPLIT on a full stage holds nothing, and says so. */
export const STAGE_FULL = 'Four panes is the most. This one is not held.'

/**
 * Drop a session that no longer exists.
 *
 * When the active pane disappears the stage promotes a pinned one rather than going
 * blank; `fallback` (usually the first party member) covers the rest.
 */
export function removeSession(stage: StageState, sessionId: string, fallback?: string | null): StageState {
  const pinned = stage.pinned.filter((id) => id !== sessionId)
  const beside = (stage.beside ?? []).filter((id) => id !== sessionId)
  if (stage.active !== sessionId) return withBeside({ active: stage.active, pinned }, beside)
  const promoted = pinned[0] ?? beside[0] ?? fallback ?? null
  return withBeside({
    active: promoted,
    pinned: promoted !== null ? pinned.filter((id) => id !== promoted) : pinned,
  }, beside.filter((id) => id !== promoted))
}

/**
 * Reconcile the stage against the party that actually exists.
 *
 * Called after any party change so a dead session can never linger as a ghost pane.
 */
export function reconcile(stage: StageState, liveSessionIds: string[]): StageState {
  const live = new Set(liveSessionIds)
  const pinned = stage.pinned.filter((id) => live.has(id))
  const beside = (stage.beside ?? []).filter((id) => live.has(id))
  const active = stage.active && live.has(stage.active) ? stage.active : (pinned[0] ?? beside[0] ?? liveSessionIds[0] ?? null)
  // Still the active one, and held: it stays held. One promoted to the stage is not.
  const held = active === stage.active
  return withBeside({ active, pinned: held ? pinned : pinned.filter((id) => id !== active) }, beside.filter((id) => id !== active))
}

/**
 * THE STAGE AS SHOWN: the stored stage plus the active pane's companions.
 *
 * A group that shares the stage (a summon's duo) is split on screen whenever
 * one of its members is active, and only then. It is DERIVED, never stored:
 * the partner used to be pinned when it was summoned, and a pin is exactly the
 * thing that stays when you move on, so the partner rode along beside every
 * unrelated pane you switched to - and was saved that way (live test
 * 2026-12-05, issue 8). Main shows and wakes what this returns; layout.json
 * keeps the stored stage.
 */
export function withCompanions(stage: StageState, groups: readonly PaneGroup[]): StageState {
  if (!stage.active) return stage
  const g = groupOf(groups.filter((x) => x.sharesStage), stage.active)
  if (!g) return stage
  const partners = g.memberIds.filter((id) => id !== stage.active)
  if (partners.length === 0) return stage
  return withBeside({ active: stage.active, pinned: [...partners, ...stage.pinned.filter((id) => !partners.includes(id))] }, stage.beside?.filter((id) => !partners.includes(id)))
}

/**
 * Drop stored pins of panes whose place on the stage their group decides.
 *
 * Heals a board saved while a summon pinned its partner: restored, that pin
 * kept the partner beside every pane. A duo member comes back on screen with
 * its duo (withCompanions), so a stored pin can only put it somewhere it does
 * not belong.
 */
export function dropCompanionPins(stage: StageState, groups: readonly PaneGroup[]): StageState {
  const governed = new Set(groups.filter((g) => g.sharesStage && g.memberIds.length > 1).flatMap((g) => g.memberIds))
  const pinned = stage.pinned.filter((id) => !governed.has(id))
  return pinned.length === stage.pinned.length ? stage : withBeside({ active: stage.active, pinned }, stage.beside)
}

/**
 * THE ORDER THEY ARE DRAWN IN: as they were while the same panes are there, so the
 * one you click does not change places under the pointer. Of three, the active one
 * has the wide place and goes there.
 */
export function drawnOrder(was: readonly string[], now: string[]): string[] {
  const same = now.length !== 3 && was.length === now.length && now.every((id) => was.includes(id))
  return same ? [...was] : now
}

/** Cycle the stage through the party - the TAB binding. */
export function cycleActive(stage: StageState, order: string[], direction: 1 | -1 = 1): StageState {
  if (order.length === 0) return stage
  const current = stage.active ? order.indexOf(stage.active) : -1
  const next = current === -1 ? 0 : (current + direction + order.length) % order.length
  return setActive(stage, order[next]!)
}

/**
 * Order the rail: pinned sessions first, each block in its own manual order.
 *
 * This is the ONLY thing allowed to move a row without the user asking, and it
 * only ever fires because the user pinned something. Status never sorts the
 * rail - a row that relocates when its state changes costs you the spatial
 * memory of where your sessions are.
 */
/**
 * The next free rail seat: one past the highest one taken.
 *
 * PAST THE MAXIMUM, never the count. Counting the panes is the version this
 * replaced, and it is wrong the moment the two numbers disagree - which they do
 * as soon as anything is closed, because closing a pane leaves its seat empty
 * rather than renumbering the board underneath you. Nine panes whose seats run
 * to eleven then handed the next console seat ten, and it opened into the
 * MIDDLE of the rail: below the pane it should have followed, above the one
 * already sitting on eleven. "Always at the bottom" is the whole contract of
 * loading a cartridge, and a count cannot keep it.
 *
 * Empty board answers 1, so the first seat is P1 rather than P0.
 */
export function nextSlot(taken: readonly number[]): number {
  let max = 0
  for (const n of taken) {
    if (Number.isFinite(n)) max = Math.max(max, Math.trunc(n))
  }
  return Math.max(0, max) + 1
}

/**
 * Close the gaps, keeping the order.
 *
 * Seats drift: closing panes leaves holes, and a board that once held two
 * different assignment rules can even hold DUPLICATES - two cards claiming one
 * seat, whose order then depends on which happened to be created first. Neither
 * is visible in the rail itself, but the stage and the HUD both print the
 * number, so a board of ten reading P11 is the app contradicting itself.
 *
 * Applied when the board is rebuilt from a layout, which is the one moment the
 * whole ordering is known at once and nothing is mid-move.
 */
export function compactSlots<T extends { slot: number }>(panes: readonly T[]): T[] {
  return [...panes]
    .sort((a, b) => a.slot - b.slot)
    .map((p, i) => ({ ...p, slot: i + 1 }))
}

/**
 * Split an ordered rail into drawable groups, with the pinned group closed off.
 *
 * Two jobs, both of which have to happen in one walk because they interact:
 *
 * 1. CONSECUTIVE CONSOLES ARE GROUPED. A summon duo's bracket spans adjacent
 *    cards, and the thing that finds those runs only understands consoles - so a
 *    shell in the middle has to end the group rather than be handed to it.
 * 2. THE PINNED GROUP GETS A RULE UNDER IT, emitted on the transition from a
 *    pinned card to an unpinned one. Drawn from the transition rather than from
 *    a count, which is what makes it free in both directions: pin nothing and
 *    there is no rule at all, pin everything and there is no trailing rule under
 *    the last card either. A line only appears where it separates two things
 *    that really are different.
 *
 * Pure and generic over the two shapes so it can be tested without a DOM: all
 * it needs to know about a member is which kind it is and whether it is pinned.
 */
export type RailGroup<A, S> =
  | { kind: 'agents'; items: A[] }
  | { kind: 'shell'; pane: S }
  | { kind: 'rule' }
  /** A section starts here. Null is the cards in no section, after the ones in one. */
  | { kind: 'section'; id: string | null }

export function railGroups<
  A extends { id: string; kind: 'agent'; railPinned: boolean },
  S extends { id: string; kind: 'shell'; railPinned: boolean },
>(
  members: Array<A | S>,
  /** Sections to draw, and the one card never hidden: a closed section keeps what is on stage in view. */
  layout: { sections: readonly RailSection[]; keepOpen?: string | null } = { sections: [] },
): Array<RailGroup<A, S>> {
  const out: Array<RailGroup<A, S>> = []
  let closedPinned = false
  let current: string | null = null
  for (const m of members) {
    if (!closedPinned && !m.railPinned) {
      closedPinned = true
      // Only when something was actually pinned above it.
      if (out.length > 0) out.push({ kind: 'rule' })
    }
    if (!m.railPinned && layout.sections.length > 0) {
      const section = sectionOf(layout.sections, m.id)
      const id = section?.id ?? null
      if (id !== current) {
        out.push({ kind: 'section', id })
        current = id
      }
      if (section?.collapsed && m.id !== layout.keepOpen) continue
    }
    if (m.kind === 'agent') {
      const last = out[out.length - 1]
      if (last && last.kind === 'agents') last.items.push(m)
      else out.push({ kind: 'agents', items: [m] })
    } else {
      out.push({ kind: 'shell', pane: m })
    }
  }
  return out
}

/**
 * Does a rail card answer the search box?
 *
 * EVERY WORD HAS TO LAND, each anywhere on the card. `codex fern` is the Codex
 * pane on fern, not every Codex pane plus every fern pane - a search box that
 * widens as you type more is one you stop trusting. The words may land on
 * different fields, so the order you type them in does not matter.
 *
 * Case-insensitive substring, the same as the cartridge filter. A fuzzy matcher
 * would surface surprising cards in a column you are scanning by eye.
 *
 * The caller decides what counts as the card. It should be what the card SHOWS,
 * so a match can always be seen: matching a path or a model string the card
 * does not print turns one typed letter into "everything", and a hit you cannot
 * find on the card reads as a bug.
 */
export function railMatches(query: string, fields: ReadonlyArray<string | null | undefined>): boolean {
  const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return true
  const hay = fields.filter((f): f is string => !!f).map((f) => f.toLowerCase())
  return words.every((w) => hay.some((f) => f.includes(w)))
}

/* ------------------------------------------------------------ engagement */

/**
 * WHEN YOU LAST SPOKE TO A PANE - the one clock that says what you have let go
 * of. Agent output is a different clock ("is anything happening") and the
 * status already shows it; this one is yours. Main stamps it on every Enter
 * you press into the pane, so a relay Summons pastes in never refreshes it.
 *
 * A GROUP SHARES ONE CLOCK. A member may never get a prompt from you at all - a
 * Summons reviewer is briefed through its partner - so the group's age is the
 * newest prompt any member has had, and a stale filter can never split a bracket
 * by keeping one card and dropping its partner.
 */
export function engagementAt<T extends { id: string; lastPromptAt?: number | null }>(
  member: T,
  members: readonly T[],
  groups: readonly Pick<PaneGroup, 'memberIds'>[],
): number | null {
  const ids = groups.find((g) => g.memberIds.includes(member.id))?.memberIds ?? [member.id]
  let newest: number | null = null
  for (const id of ids) {
    const at = members.find((m) => m.id === id)?.lastPromptAt ?? null
    if (at !== null && (newest === null || at > newest)) newest = at
  }
  return newest
}

/**
 * Days to milliseconds. The threshold that fills
 * the VIEW menu's NOT USED IN N DAYS row is the chosen days (Settings
 * unusedDays, 7 by default), never a constant here.
 */
export const daysToMs = (days: number): number => days * 86_400_000

/**
 * How long ago, in the smallest unit that still reads as one number: 3m, 5h,
 * 8d. Nothing under a minute - the status row already says what is happening
 * right now - and nothing at all for a pane that has never been spoken to
 * through this app, which is unknown rather than old.
 */
export function ageLabel(at: number | null | undefined, now: number): string | null {
  if (at === null || at === undefined || !Number.isFinite(at)) return null
  const ms = Math.max(0, now - at)
  const m = Math.floor(ms / 60_000)
  if (m < 1) return null
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

/**
 * HOW LONG SOMETHING HAS BEEN RUNNING: `ageLabel` with the remainder kept past
 * the first hour - 42m, 1h 58m, 3h, 2d 5h. A one-number age is right for "how
 * long ago" (a rough answer is the honest one), but a shell started at 13:39
 * read RUNNING 1H at 15:37, which is nearly an hour wrong about the thing the
 * row is there to say. Used wherever a running job's age is shown - the
 * journal row and the card's band line - so the two always agree.
 */
export function runningLabel(at: number | null | undefined, now: number): string | null {
  if (at === null || at === undefined || !Number.isFinite(at)) return null
  const mins = Math.floor(Math.max(0, now - at) / 60_000)
  if (mins < 1) return null
  if (mins < 60) return `${mins}m`
  const d = Math.floor(mins / 1_440)
  const h = Math.floor((mins % 1_440) / 60)
  const m = mins % 60
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`
  return m > 0 ? `${h}h ${m}m` : `${h}h`
}

/**
 * The search box's one operator: `>7d` (or `>12h`, `>30m`) keeps the cards you
 * have not prompted in that long. Pulled out of the query so the words around
 * it still match the card the ordinary way. More than one keeps the last.
 */
export function parseFindQuery(query: string): { words: string; olderThanMs: number | null } {
  const words: string[] = []
  let olderThanMs: number | null = null
  for (const tok of (query ?? '').split(/\s+/).filter(Boolean)) {
    const m = /^>(\d+)([mhd])$/i.exec(tok)
    if (!m) { words.push(tok); continue }
    const n = Number(m[1])
    const unit = m[2]!.toLowerCase()
    olderThanMs = n * (unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000)
  }
  return { words: words.join(' '), olderThanMs }
}

/**
 * Has it been longer than `olderThanMs` since you spoke to it? Unknown is never
 * stale: a pane this app has no record of prompting is not one you can be
 * said to have abandoned.
 */
export function isStale(at: number | null, now: number, olderThanMs: number): boolean {
  return at !== null && now - at > olderThanMs
}

/**
 * THE REVIEW ORDER, oldest first - used only while a `>` filter is on. The saved
 * order is untouched: this is a temporary view of the cards the filter chose,
 * arranged for the question it answers ("which have I let go of longest?"),
 * and it ignores favorites for the same reason, so the one you have not
 * touched in a month is the first thing you see. Unknown ages go last.
 */
export function oldestFirst<T>(items: readonly T[], ageOf: (item: T) => number | null): T[] {
  return [...items].sort((a, b) => {
    const x = ageOf(a), y = ageOf(b)
    if (x === null && y === null) return 0
    if (x === null) return 1
    if (y === null) return -1
    return x - y
  })
}

export function railOrder<T extends { slot: number; railPinned: boolean }>(sessions: T[]): T[] {
  return [...sessions].sort((a, b) => {
    if (a.railPinned !== b.railPinned) return a.railPinned ? -1 : 1
    return a.slot - b.slot
  })
}

/**
 * Move one session to a new index. The primitive behind drag-to-reorder.
 *
 * Pure and total: an id that is not present, or an index off either end, returns
 * the order unchanged rather than throwing or silently dropping a session. A
 * reorder that loses a pane would lose a running Claude from the rail.
 */
/**
 * Which card the drop is aimed at, given the one the pointer is over.
 *
 * THE RULE IS: HOVERING THE CARD YOU ARE CARRYING CHANGES NOTHING. Without it
 * a drag oscillates, visibly, several times a second:
 *
 *   1. You hold card A over card B, so the preview shows A in B's place.
 *   2. The preview has now put A under your pointer - it moved there.
 *   3. The next dragover reports A, so the target becomes A itself.
 *   4. A card cannot displace itself, so the preview reverts to the real order.
 *   5. That puts B back under the pointer, and step 1 happens again.
 *
 * Nothing about that loop needs the mouse to move: dragover fires continuously,
 * so the rail flashes between two arrangements until you let go. Ignoring the
 * dragged card keeps the target on the last real one, which is also what the
 * pointer means - you are still over the gap you aimed at.
 *
 * Pure, because the loop above is a rule rather than a rendering detail, and a
 * rule that took a paragraph to explain is one that should be tested.
 */
export function hoverTarget(
  dragId: string | null,
  hoveredId: string,
  current: string | null,
): string | null {
  if (!dragId) return current
  return hoveredId === dragId ? current : hoveredId
}

/**
 * How fast the rail scrolls while a card is carried near its edge, in pixels a
 * second: negative is up, zero is still.
 *
 * The rail scrolls, and a drag could only reach the cards already on screen -
 * carrying one to the bottom stopped at the last visible card, so moving a
 * session past the ones below it meant dropping it, scrolling, and picking it up
 * again. Hold it inside the edge band and the rail moves to meet it; the closer
 * to the edge, the faster. Past the edge - over the sticky head, or below the
 * rail entirely - is full speed, because pushing beyond the end is the plainest
 * way to say "further".
 *
 * `top` is where cards stop being visible, which is under the sticky head, not
 * the top of the rail.
 */
export const DRAG_SCROLL_EDGE_PX = 64
export const DRAG_SCROLL_MAX_PX_S = 900

export function dragScrollSpeed(y: number, top: number, bottom: number): number {
  // A rail too short for two full bands splits what it has, so the middle third
  // always holds still.
  const edge = Math.min(DRAG_SCROLL_EDGE_PX, (bottom - top) / 3)
  if (!(edge > 0)) return 0
  const depth = (into: number) => DRAG_SCROLL_MAX_PX_S * Math.min(1, into / edge)
  if (y > bottom - edge) return depth(y - (bottom - edge))
  if (y < top + edge) return -depth(top + edge - y)
  return 0
}

/**
 * SEVERAL CARDS DROPPED ON ONE: they land together at that card's place, in the
 * order they already had. Dragged down they land after it, dragged up before it,
 * exactly as one card does - with one card this is `moveInOrder`. Same array
 * back when nothing moves.
 */
export function moveManyInOrder(ids: string[], moving: readonly string[], onto: string): string[] {
  const set = new Set(moving.filter((id) => ids.includes(id)))
  if (set.size === 0 || set.has(onto) || !ids.includes(onto)) return ids
  const first = ids.findIndex((id) => set.has(id))
  const down = ids.indexOf(onto) > first
  const carried = ids.filter((id) => set.has(id))
  const rest = ids.filter((id) => !set.has(id))
  const at = rest.indexOf(onto) + (down ? 1 : 0)
  const next = [...rest.slice(0, at), ...carried, ...rest.slice(at)]
  return next.every((id, i) => id === ids[i]) ? ids : next
}

export function moveInOrder(ids: string[], id: string, toIndex: number): string[] {
  const from = ids.indexOf(id)
  if (from === -1) return ids
  const to = Math.max(0, Math.min(ids.length - 1, Math.trunc(toIndex)))
  if (to === from) return ids
  const next = [...ids]
  next.splice(to, 0, next.splice(from, 1)[0]!)
  return next
}

/**
 * Apply a hand-made order to the party that actually exists.
 *
 * The renderer sends the arrangement it is showing, which may be stale - a
 * session can be loaded or can exit between the drag starting and the drop
 * landing. Ids it does not know keep their existing relative order and follow
 * the ones it named, so a stale list can never drop a pane off the rail, and
 * ids it names that no longer exist are simply ignored.
 */
export function applyPartyOrder(currentIds: string[], desiredIds: string[]): string[] {
  const live = new Set(currentIds)
  const named: string[] = []
  const seen = new Set<string>()
  for (const id of desiredIds) {
    if (!live.has(id) || seen.has(id)) continue
    seen.add(id)
    named.push(id)
  }
  return [...named, ...currentIds.filter((id) => !seen.has(id))]
}

/**
 * WHAT A CARD'S BOTTOM ROW SAYS.
 *
 * Two panes on one project are the same card twice, and the row that could
 * tell them apart named the topic only while a pane was idle: a working,
 * asking or finished pane showed its newest output line there instead, which
 * on a real board was footer noise ("Crunched for 18s", "main"). So on a card
 * that shares its folder with another and has no name you typed, the row
 * always names the topic, whatever the status. Every other card keeps the
 * live line while it is busy, as before - including a shared card you named,
 * since the name already tells it apart.
 *
 * `topic` is the line a feature may supply (see FeatureUi.paneTopic); the
 * agent's own title stands in until it does.
 */
export type CardFoot =
  | { kind: 'live'; text: string }
  | { kind: 'about'; text: string }
  | { kind: 'blank' }

export function cardFoot(
  s: {
    status: string
    peek: string | null
    aiTitle: string | null
    contested?: boolean
    label?: string | null
    lastPromptAt?: number | null
  },
  topic: string | null = null,
): CardFoot {
  const about = topic || s.aiTitle
  if (s.contested && !s.label) {
    if (about) return { kind: 'about', text: about }
    // Only an idle pane can truthfully be "never asked": a busy one with no
    // recorded prompt (a restored pane, a demo) is busy with something, and
    // its own line says what.
    if (s.lastPromptAt == null && s.status === 'idle') return { kind: 'about', text: 'Nothing asked yet' }
    if (s.peek && s.status !== 'idle') return { kind: 'live', text: s.peek }
    return { kind: 'blank' }
  }
  if (s.peek && s.status !== 'idle') return { kind: 'live', text: s.peek }
  if (about) return { kind: 'about', text: about }
  return { kind: 'blank' }
}

/** The gap between split panes, px. */
export const GRID_GAP = 14

/**
 * Grid shape for n visible panes. One is full-bleed; four is a 2x2.
 *
 * ONE COLUMN WHEN TWO WOULD BE TOO NARROW. Side by side, a pane narrower than
 * MIN_PANE_PX cannot fit even its last-level title bar (core/ledgerFit), so
 * EJECT ran off its edge in a small window. Below that the panes stack instead.
 * `width` is the stage's; unknown (0), it stays two columns.
 */
export function gridFor(n: number, width = 0): { columns: string; rows: string; cols: 1 | 2 } {
  if (n <= 1) return { columns: '1fr', rows: '1fr', cols: 1 }
  if (width > 0 && (width - GRID_GAP) / 2 < MIN_PANE_PX) return { columns: '1fr', rows: `repeat(${n}, minmax(0, 1fr))`, cols: 1 }
  return { ...gridShape(n), cols: 2 }
}

function gridShape(n: number): { columns: string; rows: string } {
  if (n === 2) return { columns: '1fr 1fr', rows: '1fr' }
  if (n === 3) return { columns: '1fr 1fr', rows: '1fr 1fr' }
  return { columns: '1fr 1fr', rows: '1fr 1fr' }
}

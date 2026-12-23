/**
 * THE PARTY RAIL'S VIEW: the VIEW ▾ menu in the FIND row (docs/DESIGN-SYSTEM.md
 * §8.2). It sorts by name, status, agent or model and can show only
 * the panes not used in N days. Pure: the rail holds the state and draws it.
 *
 * A VIEW, NEVER THE ORDER. Nothing here writes a slot. The saved manual order,
 * the favorites and the groups are exactly as they were when you go back to
 * MANUAL and clear the filters.
 *
 * THE ROWS ARE THE CARDS' OWN WORDS. Each card's row is read from cardWord
 * (core/cardStatus), the function the card prints its word with, so a count in
 * the menu is the number of cards showing that word. Words and rows are 1:1
 * (NEEDS YOU is retired: a needs-you pane with no known reason prints HELP),
 * and the check under RAIL_ROWS fails to compile if a word has no row.
 */

import { cardWord, type CardWord, type CardWordInput } from '@core/cardStatus'
import { modelKey, originalModel } from '@core/runsOn'
import { isStale, oldestFirst } from '@core/stage'

/** A row of the menu: every word a card can print, one row each. */
export type RailBucket = CardWord

/** The rows, top to bottom, which is also the STATUS order: who needs you first. */
export const RAIL_ROWS = ['HELP', 'FAILED', 'DONE', 'WORKING', 'IDLE', 'STANDBY'] as const satisfies readonly RailBucket[]
const _everyWordHasARow: [Exclude<RailBucket, (typeof RAIL_ROWS)[number]>] extends [never] ? true : never = true
void _everyWordHasARow

/**
 * ACTIVE: every row but IDLE and STANDBY, i.e. a pane that is doing something or
 * has something for you. One tick of its own in the menu, over the rows it
 * stands for; it does not tick them.
 */
export const ACTIVE_ROWS = ['HELP', 'FAILED', 'DONE', 'WORKING'] as const satisfies readonly RailBucket[]

/** Is this row one of ACTIVE's? */
export function isActiveBucket(b: RailBucket): boolean {
  return (ACTIVE_ROWS as readonly RailBucket[]).includes(b)
}

/** ACTIVE's count, from the rows' counts. */
export function activeCount(counts: Record<RailBucket, number>): number {
  return ACTIVE_ROWS.reduce((n, r) => n + counts[r], 0)
}

/** The menu row a card counts under, from the word it prints. */
export function railBucket(m: CardWordInput): RailBucket {
  return cardWord(m)
}

/** The colour family a row's square and word take, as the cards draw them. */
export function bucketTone(b: RailBucket): 'tone-alert' | 'tone-done' | 'tone-working' | 'tone-idle' {
  if (b === 'HELP' || b === 'FAILED') return 'tone-alert'
  if (b === 'DONE') return 'tone-done'
  if (b === 'WORKING') return 'tone-working'
  return 'tone-idle'
}

export type RailFacet = 'agent' | 'model'
export type RailIdentity = { kind: 'agent' | 'shell'; agentId?: string; model?: string | null; launchModel?: string | null }
export type RailChoice = { value: string; count: number }

/** A shell has no model. A console awaiting a reading can still be filtered.
 * Prefer the current model to the launch choice. Keep custom names intact. */
export function railValue(m: RailIdentity, facet: RailFacet): string | null {
  if (m.kind === 'shell') return facet === 'agent' ? 'shell' : null
  if (facet === 'agent') return m.agentId ?? ''
  return modelKey(originalModel(m.model, null) ?? originalModel(m.launchModel, null)) ?? ''
}

const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

/** Put missing readings after named models and plain shells last. */
function compareValues(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null || b === null) return a === null ? 1 : -1
  if (!a || !b) return a ? -1 : 1
  return names.compare(a, b) || a.localeCompare(b)
}

/** Count across the whole party, like status. Keep a checked row at zero
 * when its last pane closes or switches models so it can still be unticked. */
export function railChoices(members: readonly RailIdentity[], facet: RailFacet, selected: readonly string[] = []): RailChoice[] {
  const counts = new Map<string, number>(selected.map(value => [value, 0]))
  for (const m of members) {
    const value = railValue(m, facet)
    if (value !== null) counts.set(value, (counts.get(value) ?? 0) + 1)
  }
  return [...counts].sort(([a], [b]) => compareValues(a, b)).map(([value, count]) => ({ value, count }))
}

export const ORDER_LABELS = {
  manual: 'MANUAL', status: 'STATUS', az: 'A-Z', za: 'Z-A', agent: 'AGENT', model: 'MODEL',
} as const

export interface RailView {
  order: keyof typeof ORDER_LABELS
  /** Alternatives within a category, intersection across categories. */
  filters?: Partial<Record<RailFacet, readonly string[]>>
  /** The ticked rows. Empty: every status. */
  show: readonly RailBucket[]
  /** The ACTIVE tick: any of ACTIVE_ROWS, OR'd with the ticked rows. */
  active: boolean
  /** The NOT USED IN N DAYS tick. */
  unused: boolean
  /** Ids in sorted order, taken when a sort is chosen and on REFRESH ORDER. Null in MANUAL. */
  snapshot: readonly string[] | null
}

export const NO_VIEW: RailView = { order: 'manual', show: [], active: false, unused: false, snapshot: null }

/** How many filters are ticked; ACTIVE and the age row count as one each. */
export function filterCount(v: RailView): number {
  return (v.filters?.agent?.length ?? 0) + (v.filters?.model?.length ?? 0) + v.show.length + (v.active ? 1 : 0) + (v.unused ? 1 : 0)
}

/** Is anything other than the plain manual rail on? */
export function viewActive(v: RailView): boolean {
  return v.order !== 'manual' || filterCount(v) > 0
}

/** How many cards print each row's word, over the whole party. */
export function bucketCounts(members: readonly CardWordInput[]): Record<RailBucket, number> {
  const out = Object.fromEntries(RAIL_ROWS.map((r) => [r, 0])) as Record<RailBucket, number>
  for (const m of members) out[railBucket(m)]++
  return out
}

/**
 * Sort by name, agent, model or urgency, breaking ties by saved slot.
 * Favorites and groups are ignored: the first card that needs you is the first
 * card. Taken once, so the cards do not move under you as their words change.
 */
export function takeSnapshot<T extends CardWordInput & { id: string; slot: number; title?: string; label?: string | null }>(
  members: readonly T[], order: Exclude<RailView['order'], 'manual'> = 'status',
): string[] {
  if (order === 'az' || order === 'za') {
    // Match the card's name line: project first, then the optional pane label.
    const direction = order === 'az' ? 1 : -1
    return [...members].sort((a, b) =>
      direction * (names.compare(a.title ?? '', b.title ?? '') || names.compare(a.label ?? '', b.label ?? '')) ||
      a.slot - b.slot
    ).map(m => m.id)
  }
  if (order !== 'status') {
    return members.map(m => ({ id: m.id, slot: m.slot, value: railValue(m, order) }))
      .sort((a, b) => compareValues(a.value, b.value) || a.slot - b.slot).map(m => m.id)
  }
  const rank = (m: T) => RAIL_ROWS.indexOf(railBucket(m))
  return [...members].sort((a, b) => rank(a) - rank(b) || a.slot - b.slot).map((m) => m.id)
}

/**
 * The cards in the snapshot's order. A card that arrived since goes at the
 * end, in the order it came in, until the next REFRESH ORDER; a card that has
 * gone is simply not there.
 */
export function applySnapshot<T extends { id: string }>(items: readonly T[], snapshot: readonly string[]): T[] {
  const at = new Map(snapshot.map((id, i) => [id, i]))
  const known = items.filter((m) => at.has(m.id)).sort((a, b) => at.get(a.id)! - at.get(b.id)!)
  return [...known, ...items.filter((m) => !at.has(m.id))]
}

export interface ArrangeOpts<T> {
  view: RailView
  ageOf: (m: T) => number | null
  now: number
  /** The chosen days, in ms (Settings unusedDays). */
  unusedMs: number
  /** A `>Nd` typed in FIND, which wins over the chosen days for that query. */
  typedMs: number | null
}

/**
 * WHAT THE RAIL DRAWS, from the cards FIND's words let through (in manual
 * order): the ticked statuses and ACTIVE (any one matches), then agent, model and age (AND), then the
 * order. Oldest first while an age filter is on, as `>Nd` always has; else the
 * chosen snapshot; else the order they came in.
 */
export function arrangeView<T extends CardWordInput & { id: string }>(items: readonly T[], o: ArrangeOpts<T>): T[] {
  const { view } = o
  const byStatus = view.show.length > 0 || view.active
  const keep = (b: RailBucket) => view.show.includes(b) || (view.active && isActiveBucket(b))
  let out = byStatus ? items.filter((m) => keep(railBucket(m))) : [...items]
  for (const facet of ['agent', 'model'] as const) {
    const selected = view.filters?.[facet]
    if (selected?.length) out = out.filter(m => {
      const value = railValue(m, facet)
      return value !== null && selected.includes(value)
    })
  }
  const threshold = o.typedMs ?? (view.unused ? o.unusedMs : null)
  if (threshold !== null) {
    out = out.filter((m) => isStale(o.ageOf(m), o.now, threshold))
    return oldestFirst(out, o.ageOf)
  }
  if (view.order !== 'manual' && view.snapshot) return applySnapshot(out, view.snapshot)
  return out
}

/** How many panes have gone longer than `unusedMs` without a prompt. Unknown ages are never counted. */
export function unusedCount<T>(members: readonly T[], ageOf: (m: T) => number | null, now: number, unusedMs: number): number {
  return members.filter((m) => isStale(ageOf(m), now, unusedMs)).length
}

/**
 * WHAT THE VIEW BUTTON SAYS.
 *   at rest       VIEW ▾, or VIEW n ▾ with n in gold: panes not used in the chosen days
 *   filtered      FILTER n ▾, n the filters ticked
 *   sorted        the chosen order with the number of checked filters
 * While a view is on, its number is in normal ink and the gold count steps
 * aside (it stays on the menu's age row), so one number on the button never
 * means two things told apart only by colour.
 */
export function viewCaption(v: RailView, unused: number): { word: 'VIEW' | 'FILTER' | typeof ORDER_LABELS[Exclude<RailView['order'], 'manual'>]; n: number | null; gold: boolean } {
  const n = filterCount(v)
  if (v.order !== 'manual') return { word: ORDER_LABELS[v.order], n: n > 0 ? n : null, gold: false }
  if (n > 0) return { word: 'FILTER', n, gold: false }
  return unused > 0 ? { word: 'VIEW', n: unused, gold: true } : { word: 'VIEW', n: null, gold: false }
}

/**
 * MAY CARDS BE MOVED BY HAND? Not while the rail is sorted, filtered by status
 * or age, or under a typed `>Nd`: the order on screen is not the saved order,
 * so a drop could not mean anything you could see. FIND's plain words leave the
 * manual order on screen, and the drag works as it always has.
 * Returns the line to show instead, or null when moving is allowed.
 */
export function moveBlocked(v: RailView, typedMs: number | null): string | null {
  if (v.order !== 'manual') return 'CHOOSE MANUAL TO MOVE CARDS'
  if (filterCount(v) > 0 || typedMs !== null) return 'CLEAR FILTERS TO MOVE CARDS'
  return null
}

/** Every tick cleared, the order kept: what × and CLEAR FILTERS do (× also clears the words). */
export function clearFilters(v: RailView): RailView {
  const { filters, ...rest } = v
  return { ...rest, show: [], active: false, unused: false }
}

export function toggleChoice(v: RailView, facet: RailFacet, value: string): RailView {
  const selected = v.filters?.[facet] ?? []
  const next = selected.includes(value) ? selected.filter(x => x !== value) : [...selected, value]
  return { ...v, filters: { ...v.filters, [facet]: next } }
}

/** Tick or untick ACTIVE. The rows it stands for keep their own ticks. */
export function toggleActive(v: RailView): RailView {
  return { ...v, active: !v.active }
}

/** Tick or untick one row. */
export function toggleRow(v: RailView, b: RailBucket): RailView {
  return { ...v, show: v.show.includes(b) ? v.show.filter((x) => x !== b) : RAIL_ROWS.filter((r) => r === b || v.show.includes(r)) }
}

/**
 * A CARD THAT STOPS MATCHING WAITS FOR YOUR HAND. While the pointer is pressed
 * on a card, or its name box is open, it stays where it was drawn even if the
 * filter no longer lets it through; it leaves on the next draw after that.
 * `prev` is the last drawn order; `all` the whole party, to find the card in.
 */
export function keepHeld<T extends { id: string }>(next: readonly T[], prev: readonly string[], all: readonly T[], held: ReadonlySet<string>): T[] {
  const out = [...next]
  for (const id of held) {
    if (out.some((m) => m.id === id)) continue
    const at = prev.indexOf(id)
    const card = all.find((m) => m.id === id)
    if (at < 0 || !card) continue
    // After the nearest card drawn above it last time that is still drawn.
    let i = 0
    for (let k = at - 1; k >= 0; k--) {
      const j = out.findIndex((m) => m.id === prev[k])
      if (j >= 0) { i = j + 1; break }
    }
    out.splice(i, 0, card)
  }
  return out
}

/**
 * WHERE A JUMP FROM THE HUD LANDS on the party list (core/partyList):
 *   all       the whole list in your order, FIND and filters cleared
 *   working   VIEW's WORKING row ticked: the working panes, in your order
 * NEEDS YOU is reached through YOUR TURN and NEXT (⌘G), which open the pane.
 */
export type PartyTarget = 'all' | 'working'

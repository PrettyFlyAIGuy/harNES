/**
 * COLLECTIONS: named groups you make for your panes, drawn as sections of the rail.
 *
 * MANUAL ON PURPOSE. Not everybody lays out a disk the same way: a flat `~/code`
 * would be one giant group, and worktrees scatter by where they happen to sit. So a
 * group is something you name, one per pane, none by default, and folders are only
 * ever a suggestion you can decline. Pure, so all of this is tested with no app.
 *
 * REMOVABLE. This folder is the whole feature.
 */

import type { LayoutSlice } from '@core/slices'

export const COLLECTIONS_KEY = 'collections'
export const MAX_NAME = 24
/** Below this a board has no need of groups, so it is not offered any. */
export const MIN_PANES_TO_OFFER = 4
const MIN_PANES_TO_SUGGEST = 6

export interface Collection {
  id: string
  name: string
  collapsed: boolean
  paneIds: string[]
  /**
   * MADE EMPTY ON PURPOSE (NEW GROUP with nothing selected), and not filled yet.
   * Such a group stays, showing DRAG CARDS HERE, until a card joins it or it is
   * disbanded. Once it has held a card it is an ordinary group again, and goes
   * when its last card leaves. Only ever true; absent otherwise.
   */
  fresh?: true
}

export interface CollectionsState {
  collections: Collection[]
  /** DISMISS is remembered: the offer is not made again. */
  suggestionDeclined: boolean
  /**
   * CREATE is remembered too. It used not to be, so disbanding every group the
   * offer made brought the offer straight back - asking again about a choice
   * you had just made and then undone on purpose. Taking it counts as handled.
   */
  suggestionAccepted?: boolean
}

/** What the window receives: the record, and what it may offer. */
export interface CollectionsView extends CollectionsState {
  suggestion: Suggestion[]
  /** What GROUP BY FOLDER in the GROUPS ▾ menu would do now. See planByFolder. */
  byFolder: FolderPlan
}

export const EMPTY: CollectionsState = { collections: [], suggestionDeclined: false, suggestionAccepted: false }

export function cleanName(raw: unknown): string {
  return typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim() : ''
}

/** Anything to a valid state. A pane in two groups stays in the first; an empty group goes. */
export function cleanState(raw: unknown, paneIds?: ReadonlySet<string>): CollectionsState {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const seenPanes = new Set<string>()
  const seenIds = new Set<string>()
  const collections: Collection[] = []
  for (const entry of Array.isArray(d['collections']) ? d['collections'] : []) {
    const c = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    const id = c['id']
    const name = cleanName(c['name'])
    if (typeof id !== 'string' || !id || !name || seenIds.has(id)) continue
    const members: string[] = []
    for (const p of Array.isArray(c['paneIds']) ? c['paneIds'] : []) {
      if (typeof p !== 'string' || seenPanes.has(p) || (paneIds && !paneIds.has(p))) continue
      seenPanes.add(p)
      members.push(p)
    }
    const fresh = members.length === 0 && c['fresh'] === true
    if (members.length === 0 && !fresh) continue
    seenIds.add(id)
    collections.push({ id, name, collapsed: c['collapsed'] === true, paneIds: members, ...(fresh ? { fresh: true as const } : {}) })
  }
  return { collections, suggestionDeclined: d['suggestionDeclined'] === true, suggestionAccepted: d['suggestionAccepted'] === true }
}

export const collectionsSlice: LayoutSlice = {
  key: COLLECTIONS_KEY,
  clean: (raw, paneIds) => cleanState(raw, paneIds),
}

// A group left empty goes; one made empty on purpose and never filled stays.
const withoutPanes = (list: Collection[], panes: readonly string[]): Collection[] =>
  list
    .map((c) => ({ ...c, paneIds: c.paneIds.filter((p) => !panes.includes(p)) }))
    .filter((c) => c.paneIds.length > 0 || c.fresh)

/** The group with a card in it: no longer fresh. */
const filled = ({ fresh: _fresh, ...c }: Collection): Collection => c

/** Put panes in a group, or in none. One group per pane; a group left empty goes. */
export function assign(state: CollectionsState, paneIds: readonly string[], id: string | null): CollectionsState {
  if (id !== null && !state.collections.some((c) => c.id === id)) return state
  // Decided before the panes leave, so moving a group's only pane to itself keeps it.
  const target = state.collections.find((c) => c.id === id)
  const rest = state.collections
    .filter((c) => c.id !== id)
  const others = withoutPanes(rest, paneIds)
  if (!target) return { ...state, collections: others }
  const merged = { ...(paneIds.length > 0 ? filled(target) : target), paneIds: [...target.paneIds.filter((p) => !paneIds.includes(p)), ...paneIds] }
  // In its place in the list: a group does not jump because a pane joined it.
  const order = state.collections.map((c) => c.id)
  const collections = [...others, merged].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  return { ...state, collections }
}

/** A new group holding these panes. A name already in use means that group. */
export function create(state: CollectionsState, id: string, rawName: string, paneIds: readonly string[]): CollectionsState {
  const name = cleanName(rawName)
  if (!name || paneIds.length === 0) return state
  const same = state.collections.find((c) => c.name.toLowerCase() === name.toLowerCase())
  if (same) return assign(state, paneIds, same.id)
  const others = withoutPanes(state.collections, paneIds)
  return { ...state, collections: [...others, { id, name, collapsed: false, paneIds: [...paneIds] }] }
}

/**
 * A NEW GROUP FROM THE GROUPS ▾ MENU, the selection bar or the drop strip: with
 * these panes, or none. With none it is made fresh and stays, empty, until it is
 * filled or disbanded. A name already in use means that group, as with `create`.
 */
export function createGroup(state: CollectionsState, id: string, rawName: string, paneIds: readonly string[]): CollectionsState {
  if (paneIds.length > 0) return create(state, id, rawName, paneIds)
  const name = cleanName(rawName)
  if (!name || state.collections.some((c) => c.name.toLowerCase() === name.toLowerCase())) return state
  return { ...state, collections: [...state.collections, { id, name, collapsed: false, paneIds: [], fresh: true }] }
}

/** The id of the group called this, any case, if there is one. */
export function groupNamed(state: CollectionsState, rawName: string): string | null {
  const name = cleanName(rawName).toLowerCase()
  return state.collections.find((c) => c.name.toLowerCase() === name)?.id ?? null
}

/** A name for a group made without one (the drop strip): GROUP 1, GROUP 2, the first not taken. */
export function nextGroupName(state: CollectionsState): string {
  const taken = new Set(state.collections.map((c) => c.name.toLowerCase()))
  let n = state.collections.length + 1
  while (taken.has(`group ${n}`)) n++
  return `GROUP ${n}`
}

/** DISBAND ALL: every group goes, empty ones too. The panes stay on the board, ungrouped. */
export function removeAll(state: CollectionsState): CollectionsState {
  return state.collections.length === 0 ? state : { ...state, collections: [] }
}

/** COLLAPSE ALL and EXPAND ALL. Same record back when every group is already so. */
export function setAllCollapsed(state: CollectionsState, collapsed: boolean): CollectionsState {
  if (state.collections.every((c) => c.collapsed === collapsed)) return state
  return { ...state, collections: state.collections.map((c) => ({ ...c, collapsed })) }
}

export function rename(state: CollectionsState, id: string, rawName: string): CollectionsState {
  const name = cleanName(rawName)
  const taken = state.collections.some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase())
  if (!name || taken) return state
  return { ...state, collections: state.collections.map((c) => (c.id === id ? { ...c, name } : c)) }
}

/** Move a group to just before another. Same record back if that changes nothing. */
export function moveBefore(state: CollectionsState, id: string, beforeId: string): CollectionsState {
  const moving = state.collections.find((c) => c.id === id)
  if (!moving || id === beforeId || !state.collections.some((c) => c.id === beforeId)) return state
  const rest = state.collections.filter((c) => c.id !== id)
  const next = [...rest]
  next.splice(rest.findIndex((c) => c.id === beforeId), 0, moving)
  return next.every((c, i) => c === state.collections[i]) ? state : { ...state, collections: next }
}

/** The group goes; its panes stay on the board, ungrouped. */
export function remove(state: CollectionsState, id: string): CollectionsState {
  return { ...state, collections: state.collections.filter((c) => c.id !== id) }
}

export function toggleCollapsed(state: CollectionsState, id: string): CollectionsState {
  return { ...state, collections: state.collections.map((c) => (c.id === id ? { ...c, collapsed: !c.collapsed } : c)) }
}

/** Panes that have closed leave their groups. Same object back when nothing moved. */
export function prune(state: CollectionsState, live: ReadonlySet<string>): CollectionsState {
  const gone = state.collections.flatMap((c) => c.paneIds).filter((p) => !live.has(p))
  return gone.length === 0 ? state : { ...state, collections: withoutPanes(state.collections, gone) }
}

/**
 * Panes that move together stay together: when one member of a duo is in a group,
 * the rest join it, whichever arrived first. Same object back when nothing moved.
 */
export function keepTogether(state: CollectionsState, together: ReadonlyArray<readonly string[]>): CollectionsState {
  let next = state
  for (const members of together) {
    const home = members.map((m) => next.collections.find((c) => c.paneIds.includes(m))).find(Boolean)
    if (home && !members.every((m) => home.paneIds.includes(m))) next = assign(next, members, home.id)
  }
  return next
}

export interface Suggestion {
  /** The group it would make: the folder's own name, as it is on disk. */
  name: string
  /**
   * The folder, as the offer shows it: its real name verbatim, or the shortest
   * run of parent folders that tells it apart when two share a name.
   */
  label: string
  paneIds: string[]
}

/** Has the offer been answered, either way? Then it is not made again. */
export function suggestionHandled(state: CollectionsState): boolean {
  return state.suggestionDeclined || state.suggestionAccepted === true
}

/**
 * The folders that hold two or more of these panes, each with its label and the
 * name the group would take. Hidden folders and home itself are not names anyone
 * chose. Shared by the offer and by GROUP BY FOLDER.
 */
function foldersOf(panes: ReadonlyArray<{ id: string; cwd: string }>, home: string): Suggestion[] {
  const byParent = new Map<string, string[]>()
  for (const p of panes) {
    const parent = p.cwd.replace(/\/+$/, '').split('/').slice(0, -1).join('/')
    const base = parent.split('/').pop() ?? ''
    if (!base || base.startsWith('.') || parent === home.replace(/\/+$/, '')) continue
    byParent.set(parent, [...(byParent.get(parent) ?? []), p.id])
  }
  const kept = [...byParent].filter(([, ids]) => ids.length >= 2)
  const labels = folderLabels(kept.map(([parent]) => parent))
  return kept.map(([parent, ids]) => {
    const label = labels.get(parent) ?? parent
    return { name: cleanName(label) || label, label, paneIds: ids }
  })
}

/**
 * Groups a board's folders would make, or nothing. Offered while a board has no
 * groups, until you say no; never applied unasked. Only when there is something to gain: enough panes, at least two folders
 * holding two or more each.
 */
export function suggestFromFolders(panes: ReadonlyArray<{ id: string; cwd: string }>, home: string): Suggestion[] {
  if (panes.length < MIN_PANES_TO_SUGGEST) return []
  const out = foldersOf(panes, home)
  return out.length >= 2 ? out : []
}

/** What GROUP BY FOLDER would do: the groups, and how many loose cards stay loose. */
export interface FolderPlan {
  groups: Suggestion[]
  stayLoose: number
}

/**
 * GROUP BY FOLDER, asked for from the GROUPS ▾ menu. Only LOOSE cards are
 * touched: a card already in a group stays where you put it, and no group is
 * rearranged. A folder needs two or more loose cards; one such folder is enough
 * (the offer's minimums are for asking unprompted, and this was asked for).
 */
export function planByFolder(state: CollectionsState, panes: ReadonlyArray<{ id: string; cwd: string }>, home: string): FolderPlan {
  const grouped = new Set(state.collections.flatMap((c) => c.paneIds))
  const loose = panes.filter((p) => !grouped.has(p.id))
  const groups = foldersOf(loose, home)
  return { groups, stayLoose: loose.length - groups.reduce((n, g) => n + g.paneIds.length, 0) }
}

/** Carry out a plan: each folder a new group, or into the group already called that. */
export function applyPlan(state: CollectionsState, plan: FolderPlan, newId: () => string): CollectionsState {
  let next = state
  for (const g of plan.groups) next = create(next, newId(), g.name, g.paneIds)
  return next
}

/**
 * WHAT A FOLDER IS CALLED, as you named it: `fern`, `projects-a`, verbatim. It
 * used to strip `projects-` and shout the rest, which offered groups called B
 * and nothing that matched a folder you could find. Two folders with one name
 * (`a/work`, `b/work`) get the shortest run of parents that tells them apart.
 */
export function folderLabels(parents: readonly string[]): Map<string, string> {
  const parts = parents.map((p) => p.replace(/\/+$/, '').split('/').filter(Boolean))
  const out = new Map<string, string>()
  parents.forEach((parent, i) => {
    const mine = parts[i]!
    let k = 1
    const tail = (segs: string[], n: number) => segs.slice(-n).join('/')
    while (k < mine.length && parts.some((other, j) => j !== i && tail(other, k) === tail(mine, k))) k++
    out.set(parent, tail(mine, k))
  })
  return out
}

/* ------------------------------------------------------------ selection */

/**
 * WHICH CARDS ARE PICKED OUT on the rail, for grouping several at once. Lives in
 * the window only: never saved, never sent to main until something is done with it.
 */
export interface Selection {
  ids: readonly string[]
  /** The last card clicked, which a ⇧-click selects a range from. */
  anchor: string | null
}

export const NO_SELECTION: Selection = { ids: [], anchor: null }

/**
 * A click on a card, and what it does to the selection. ⌘ toggles the card; ⇧ adds
 * every card from the anchor to it, in the order the rail shows them; a plain
 * click clears the selection and is the rail's own (it opens the pane), which is
 * what `handled: false` says.
 */
export function clickSelection(
  sel: Selection,
  id: string,
  mods: { toggle: boolean; range: boolean },
  order: readonly string[],
): { next: Selection; handled: boolean } {
  if (mods.range && sel.anchor !== null && order.includes(sel.anchor) && order.includes(id)) {
    const [a, b] = [order.indexOf(sel.anchor), order.indexOf(id)].sort((x, y) => x - y)
    const add = order.slice(a!, b! + 1).filter((x) => !sel.ids.includes(x))
    return { next: { ids: [...sel.ids, ...add], anchor: sel.anchor }, handled: true }
  }
  if (mods.toggle || mods.range) {
    const ids = sel.ids.includes(id) ? sel.ids.filter((x) => x !== id) : [...sel.ids, id]
    return { next: { ids, anchor: id }, handled: true }
  }
  return { next: { ids: [], anchor: id }, handled: false }
}

/** The selection, keeping only cards still on the board. Same object when none left. */
export function keepLive(sel: Selection, live: ReadonlySet<string>): Selection {
  const ids = sel.ids.filter((id) => live.has(id))
  const anchor = sel.anchor !== null && live.has(sel.anchor) ? sel.anchor : null
  return ids.length === sel.ids.length && anchor === sel.anchor ? sel : { ids, anchor }
}

/** In the order the rail shows them, so a group filled from a selection reads as it did. */
export function inOrder(ids: readonly string[], order: readonly string[]): string[] {
  const at = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length)
  return [...ids].sort((a, b) => at(a) - at(b))
}

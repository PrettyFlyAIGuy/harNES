/**
 * Organising the cartridge shelf.
 *
 * A flat list ordered one way is fine at five projects and useless at forty. People
 * keep their work in a handful of parent directories, so that is the grouping the
 * shelf uses, with sorting and filtering on top.
 *
 * Pure and generic over anything cartridge-shaped, so level select and the world map
 * share one implementation.
 */

import type { ShelfRecord } from './layout'
import { projectSlug } from './transcript'
import { isUserProject } from './worldmap'

export interface ProjectLike {
  path: string
  sessionCount: number
  lastUsedMs: number
}

export type ProjectSort = 'recent' | 'name' | 'sessions'

export const PROJECT_SORTS: ProjectSort[] = ['recent', 'name', 'sessions']

export const SORT_LABELS: Record<ProjectSort, string> = {
  recent: 'RECENT',
  name: 'A-Z',
  sessions: 'MOST USED',
}

/** The next sort in the cycle, for a single toggle key. */
export function nextSort(current: ProjectSort): ProjectSort {
  const i = PROJECT_SORTS.indexOf(current)
  return PROJECT_SORTS[(i + 1) % PROJECT_SORTS.length]!
}

/** Directory leaf - what the cartridge label reads. */
export function projectName(path: string): string {
  if (typeof path !== 'string' || !path.trim()) return 'unknown'
  const parts = path.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] || 'unknown'
}

/**
 * The shelf a project belongs on: its parent directory, `~`-shortened.
 *
 * This is the grouping that matches how people actually keep work - several project
 * roots, each holding many repos.
 */
export function parentDir(path: string, home = '/Users'): string {
  if (typeof path !== 'string' || !path.trim()) return 'elsewhere'
  const trimmed = path.replace(/\/+$/, '')
  const cut = trimmed.lastIndexOf('/')
  if (cut <= 0) return '/'
  const parent = trimmed.slice(0, cut)
  // ~-shorten: /Users/me/projects-fern -> ~/projects-fern
  const m = parent.match(new RegExp(`^${home}/[^/]+(/.*)?$`))
  if (m) return `~${m[1] ?? ''}`
  return parent
}

/** Where a folder is, in the parts a line needs: another drive by its name, home as ~. */
export interface Place {
  /** The drive's name, for a folder that is not on the Mac's own. */
  drive: string | null
  /** The folders on the way, with the slash after them: `~/projects-fern/`. */
  way: string
  name: string
}

export function placeOf(path: string): Place {
  const clean = (path ?? '').replace(/\/+$/, '')
  const vol = /^\/Volumes\/([^/]+)(?:\/(.*))?$/.exec(clean)
  if (vol && !vol[2]) return { drive: vol[1]!, way: '', name: '' }
  // /Users/Shared is nobody's home.
  const short = vol ? vol[2]! : clean.replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+(?=\/|$)/, '~')
  const cut = short.lastIndexOf('/')
  return { drive: vol ? vol[1]! : null, way: short.slice(0, cut + 1), name: short.slice(cut + 1) }
}

/** What stands on a cartridge that its name alone does not tell apart. */
export interface PlaceTag {
  text: string
  /** The drive's name, not a folder's. */
  drive: boolean
}

/**
 * ONLY WHERE IT MATTERS: the drive on a cartridge from another one, and the
 * folder where one drive has the same name twice. Every cartridge had its
 * folder once, cut to "projects-kett…", and it told nobody anything.
 */
export function placeTags(paths: readonly string[]): Map<string, PlaceTag> {
  const same = new Map<string, string[]>()
  for (const p of paths) {
    const key = projectName(p).toLowerCase()
    same.set(key, [...(same.get(key) ?? []), p])
  }
  const out = new Map<string, PlaceTag>()
  for (const group of same.values()) {
    for (const p of group) {
      const { drive, way } = placeOf(p)
      // Two of a name on one drive: its name would not tell them apart.
      const twins = group.filter((q) => q !== p && placeOf(q).drive === drive)
      if (drive !== null && twins.length === 0) {
        out.set(p, { text: drive, drive: true })
        continue
      }
      // One on the Mac's own drive whose twin is on another: the twin's tag tells them apart.
      if (twins.length === 0) continue
      // The nearest folder that is not the same for its twins: usually the parent.
      const folders = (w: string): string[] => w.split('/').filter(Boolean).reverse()
      const mine = folders(way)
      const others = twins.map((q) => folders(placeOf(q).way))
      const at = mine.findIndex((f, i) => others.every((o) => o[i] !== f))
      out.set(p, { text: mine[Math.max(at, 0)] ?? '/', drive: false })
    }
  }
  return out
}

export function sortProjects<T extends ProjectLike>(list: T[], sort: ProjectSort): T[] {
  const out = [...(list ?? [])]
  switch (sort) {
    case 'name':
      return out.sort((a, b) => projectName(a.path).localeCompare(projectName(b.path)))
    case 'sessions':
      return out.sort((a, b) => b.sessionCount - a.sessionCount || b.lastUsedMs - a.lastUsedMs)
    case 'recent':
    default:
      return out.sort((a, b) => b.lastUsedMs - a.lastUsedMs)
  }
}

/**
 * Match a typed query against the project name and its path.
 *
 * Case-insensitive substring, deliberately - a fuzzy matcher would surface
 * surprising results in a list you are scanning visually.
 */
export function filterProjects<T extends ProjectLike>(list: T[], query: string): T[] {
  const q = (query ?? '').trim().toLowerCase()
  if (!q) return [...(list ?? [])]
  return (list ?? []).filter(
    (p) => projectName(p.path).toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
  )
}

export interface ProjectGroup<T> {
  parent: string
  projects: T[]
}

/**
 * Split into shelves by parent directory.
 *
 * Groups keep the order the sorted list gave them, so switching sort reorders both
 * the shelves and what sits on each one.
 */
export function groupByParent<T extends ProjectLike>(list: T[], home = '/Users'): ProjectGroup<T>[] {
  const groups = new Map<string, T[]>()
  for (const p of list ?? []) {
    const key = parentDir(p.path, home)
    const bucket = groups.get(key)
    if (bucket) bucket.push(p)
    else groups.set(key, [p])
  }
  return [...groups.entries()].map(([parent, projects]) => ({ parent, projects }))
}

/**
 * A stable label colour per project, so a shelf reads as a wall of different games.
 * Deterministic from the path: the same project keeps its colour between launches.
 */
const LABEL_COLORS = [
  '#f83800', // red
  '#0058f8', // blue
  '#00a800', // green
  '#f8b800', // gold
  '#6844fc', // violet
  '#3cbcfc', // cyan
  '#f87858', // salmon
  '#58d854', // lime
]

/**
 * The little pixel-art block pattern printed on a cartridge label.
 *
 * Deterministic from the path, so a project's cartridge art is stable between
 * launches and a drawer reads as a wall of different games rather than a row of
 * identical shells. Returns a 4x4 grid of colour-or-null cells.
 */
export function labelArt(path: string): (string | null)[] {
  // Some paths came out all dark, and one in twelve with a cell or two (2026-12-23).
  // Those are drawn again from another seed; the rest stay as they always were.
  for (let n = 0; n < 40; n++) {
    const cells = artOf(path, hash(n === 0 ? (path ?? '') : `${path}#${n}`))
    if (cells.filter(Boolean).length >= MIN_LIT) return cells
  }
  return artOf(path, 0).map((_, i) => (i % 5 === 0 ? labelColor(path) : null))
}

/** Fewer lit cells than this read as a fault, not as a picture. No more than that: people know their cartridges by them. */
export const MIN_LIT = 3

function artOf(path: string, seed: number): (string | null)[] {
  const palette = [labelColor(path), LABEL_COLORS[(seed + 3) % LABEL_COLORS.length]!, '#f8f8f8', '#bcbcbc']
  const cells: (string | null)[] = []
  for (let i = 0; i < 16; i++) {
    const bit = (seed >>> i % 32) ^ (seed * (i + 1))
    // Roughly half the cells stay dark, which is what makes it read as artwork.
    cells.push(bit % 5 < 2 ? null : palette[bit % palette.length]!)
  }
  return cells
}

function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

export function labelColor(path: string): string {
  if (typeof path !== 'string' || path.length === 0) return LABEL_COLORS[0]!
  return LABEL_COLORS[hash(path) % LABEL_COLORS.length]!
}

/**
 * Pinned cartridges first, each block keeping the order it was given.
 *
 * A SEPARATE PASS, not a fourth sort. Pinning is not a way of ordering the
 * shelf - it is a claim that these few are always worth the front, whichever
 * order the rest happen to be in. Folded into the sort it would fight with the
 * one the user chose; kept apart, RECENT still means recent, inside both blocks.
 */
export function pinnedFirst<T extends ProjectLike>(list: T[], pinned: readonly string[]): T[] {
  const set = new Set(pinned ?? [])
  if (set.size === 0) return [...(list ?? [])]
  const front: T[] = []
  const rest: T[] = []
  for (const p of list ?? []) (set.has(p.path) ? front : rest).push(p)
  return [...front, ...rest]
}

/** Add or remove a pin. Returns a NEW list; an unknown path pins, a known one unpins. */
export function togglePinned(pinned: readonly string[], path: string): string[] {
  const list = (pinned ?? []).filter((p) => typeof p === 'string' && p)
  return list.includes(path) ? list.filter((p) => p !== path) : [...list, path]
}

/**
 * Take cartridges off the shelf.
 *
 * THE DRAWER IS NOT A CHOICE YOU MADE. It is every folder your agent has ever
 * run in, which on a real machine is forty entries deep and full of things you
 * touched once - a burner, a clone you read and deleted, somebody else's repo.
 * Sorting cannot fix that, because the problem is not the order: they should
 * not be there at all.
 *
 * HIDDEN, NOT DELETED, and the distinction is the whole design. Nothing on disk
 * is touched and no history is rewritten - the transcript that put a folder in
 * the drawer is still where it was. All this records is that you do not want to
 * see it, which is a preference. No confirmation to click through: hiding is
 * cheap because getting it back is cheap.
 *
 * THERE IS AN UNHIDE LIST NOW. The first cut had none, on the theory that LOAD
 * FOLDER was the way back - which meant finding each folder on disk again, one
 * at a time, with no record on screen of what had been hidden. So the screen
 * offers UNDO straight after a hide and a HIDDEN list with RESTORE beside the
 * folder filter, and harNES's own shelf record (core/layout ShelfRecord) is
 * what makes a restored cartridge always come back.
 */
export function hideProjects(hidden: readonly string[], paths: readonly string[]): string[] {
  const list = (hidden ?? []).filter((p) => typeof p === 'string' && p)
  const seen = new Set(list)
  for (const path of paths) {
    if (typeof path === 'string' && path && !seen.has(path)) {
      seen.add(path)
      list.push(path)
    }
  }
  return list
}

/**
 * Put one back, which is what LOAD FOLDER means for a folder you had removed.
 *
 * Without this, choosing a hidden folder from disk would appear to do nothing:
 * the session would start and the cartridge still would not be on the shelf.
 */
export function unhideProject(hidden: readonly string[], path: string): string[] {
  return (hidden ?? []).filter((p) => typeof p === 'string' && p && p !== path)
}

/** Put several back: exactly these paths, and nothing else that is hidden. */
export function restoreProjects(hidden: readonly string[], paths: readonly string[]): string[] {
  const back = new Set(paths)
  return (hidden ?? []).filter((p) => typeof p === 'string' && p && !back.has(p))
}

/**
 * Make every one of these a favorite, or none of them.
 *
 * SETS, NEVER FLIPS. Favoriting a marked set that is half favorites already
 * must leave all of them favorites; a toggle per cart would unfavorite the
 * half you meant to keep.
 */
export function setFavorites(pinned: readonly string[], paths: readonly string[], on: boolean): string[] {
  const list = (pinned ?? []).filter((p) => typeof p === 'string' && p)
  const given = (paths ?? []).filter((p): p is string => typeof p === 'string' && p.length > 0)
  if (!on) {
    const off = new Set(given)
    return list.filter((p) => !off.has(p))
  }
  const seen = new Set(list)
  for (const p of given) {
    if (!seen.has(p)) {
      seen.add(p)
      list.push(p)
    }
  }
  return list
}

/**
 * THE SHELF: what Claude Code's transcripts found, joined with harNES's own
 * record of every folder loaded here. See core/layout ShelfRecord for why the
 * second exists.
 *
 * - One cartridge per path, however many account trees found it.
 * - Last used is the later of the two sources.
 * - A recorded folder that is missing right now is left off - and left in the
 *   record, so a disk that comes back brings it back.
 * - A recorded folder the agent merely ran in follows the same rule discovery
 *   does (no temp, no hidden infrastructure); one chosen by hand shows anyway.
 *   Home, and anything above it, never does.
 */
export function shelfProjects(
  found: ReadonlyArray<{ slug: string; path: string; sessionCount: number; lastUsedMs: number }>,
  record: ShelfRecord,
  opts: { exists: (path: string) => boolean; home: string },
): Array<{ slug: string; path: string; sessionCount: number; lastUsedMs: number }> {
  const byPath = new Map<string, { slug: string; path: string; sessionCount: number; lastUsedMs: number }>()
  for (const f of found ?? []) {
    const had = byPath.get(f.path)
    if (had) {
      had.sessionCount += f.sessionCount
      had.lastUsedMs = Math.max(had.lastUsedMs, f.lastUsedMs)
    } else {
      byPath.set(f.path, { slug: f.slug, path: f.path, sessionCount: f.sessionCount, lastUsedMs: f.lastUsedMs })
    }
  }
  const home = opts.home.replace(/\/+$/, '')
  for (const [path, entry] of Object.entries(record ?? {})) {
    const had = byPath.get(path)
    if (had) {
      had.lastUsedMs = Math.max(had.lastUsedMs, entry.lastUsedMs)
      continue
    }
    if (path === '/' || path === home || home.startsWith(`${path.replace(/\/+$/, '')}/`)) continue
    if (!entry.chosen && !isUserProject(path, home)) continue
    if (!opts.exists(path)) continue
    // No transcript left to count, so the loads harNES saw stand in for sessions.
    byPath.set(path, { slug: projectSlug(path), path, sessionCount: entry.loads, lastUsedMs: entry.lastUsedMs })
  }
  return [...byPath.values()].sort((a, b) => b.lastUsedMs - a.lastUsedMs)
}

// ---------------------------------------------------------------------------
// The screen's rules. Pure, so the picker's behaviour can be tested without a
// DOM: the component asks these and does what they say.
// ---------------------------------------------------------------------------

/** LOAD FOLDER's place in the cursor order. Not a path, so it never collides with one. */
export const BROWSE_KEY = '\u0000browse'

/**
 * Where the cursor is, given the cartridge it is ON.
 *
 * THE CURSOR IS A CARTRIDGE, NOT A POSITION. Favoriting reorders the shelf,
 * and a cursor that kept its number would then sit on whatever slid into that
 * slot - so Enter or DELETE landed on a different cartridge than the one
 * lit a moment ago. When its cartridge has gone (hidden), it stays near where
 * it was rather than jumping to the start. -1 for an empty shelf.
 */
export function cursorIndex(keys: readonly string[], key: string | null, fallback: number): number {
  if (keys.length === 0) return -1
  if (key !== null) {
    const i = keys.indexOf(key)
    if (i >= 0) return i
  }
  return Math.max(0, Math.min(fallback, keys.length - 1))
}

/**
 * Drop the marks on anything no longer in view.
 *
 * A mark on a cart you cannot see is a mark you cannot clear, and keeping it
 * meant a cartridge filtered out and back came back marked. Returns the SAME
 * set when nothing went, so a component can prune on every render without
 * looping.
 */
export function pruneMarks(marked: ReadonlySet<string>, inView: readonly string[]): ReadonlySet<string> {
  const view = new Set(inView)
  let gone = false
  for (const p of marked) if (!view.has(p)) gone = true
  if (!gone) return marked
  return new Set([...marked].filter((p) => view.has(p)))
}

export function toggleMark(marked: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(marked)
  if (!next.delete(path)) next.add(path)
  return next
}

/**
 * Shift-click: mark the run from the last cartridge marked to the one clicked,
 * in the order on screen, across the favorites band. LOAD FOLDER is never part
 * of it. With no anchor in view, the run is the one cart.
 */
export function markRange(
  order: readonly string[],
  anchor: string | null,
  target: string,
  marked: ReadonlySet<string>,
): Set<string> {
  const next = new Set(marked)
  const carts = order.filter((k) => k !== BROWSE_KEY)
  const a = anchor === null ? -1 : carts.indexOf(anchor)
  const b = carts.indexOf(target)
  if (b < 0) return next
  if (a < 0) {
    next.add(target)
    return next
  }
  for (let i = Math.min(a, b); i <= Math.max(a, b); i++) next.add(carts[i]!)
  return next
}

export type ClickAction = 'move' | 'load' | 'toggle' | 'range' | 'none'

/**
 * What a click on a cartridge does.
 *
 * NORMAL: select, then load. `armed` means this cart is the cursor AND you put
 * it there, by a click or a key, in this visit. The cursor sits on the first
 * cart from the moment the shelf opens, so "is it the cursor" alone made the
 * very first click on that cart a load - which is exactly what select-then-load
 * was written to prevent. ⌘-click starts selection mode with that mark.
 *
 * SELECTING: a click anywhere on a cart toggles its mark, shift-click marks a
 * run, and NOTHING LOADS - not even with zero marks left, which is why the mode
 * does not end by itself. LOAD FOLDER does nothing while selecting.
 */
export function clickAction(o: {
  kind: 'project' | 'browse'
  selecting: boolean
  armed: boolean
  meta?: boolean
  shift?: boolean
}): ClickAction {
  if (o.selecting) {
    if (o.kind === 'browse') return 'none'
    return o.shift ? 'range' : 'toggle'
  }
  if (o.meta && o.kind === 'project') return 'toggle'
  return o.armed ? 'load' : 'move'
}

/** What was chosen for one cartridge on LOAD. `kept`: agent or model, not only where it works. */
export interface LoadChoice { agentId: string; model: string; worktree: boolean; kept: boolean }

/**
 * CHOSEN IS NOT SAVED. A choice on LOAD is about the load it was made
 * for: it is saved when that cartridge is loaded, and gone with the window. It
 * used to be written at the press, so a CODEX that was then cancelled with ESC
 * started Codex from ⇧⌘N later, and SEPARATE COPY made a branch on disk.
 */
export class LoadChoices {
  private made = new Map<string, LoadChoice>()
  choose(path: string, agentId: string, model: string, worktree: boolean, kept: boolean): void {
    this.made.set(path, { agentId, model, worktree, kept: kept || this.made.get(path)?.kept === true })
  }
  /** The one for the cartridge being loaded. Every other is dropped with it. */
  take(path: string): LoadChoice | null {
    const c = this.made.get(path) ?? null
    this.made.clear()
    return c
  }
  drop(): void { this.made.clear() }
}

/**
 * Who has the keyboard. `input` is a text box, `control` a focused button that
 * is not a cartridge (a sort, an account, a corner box), `shelf` is the tray.
 * `clicked` is a control that has the focus only because it was just clicked.
 * `empty` is the find box with nothing typed: it has the letters, the shelf has the arrows.
 */
export type ShelfFocus = 'shelf' | 'input' | 'empty' | 'control' | 'clicked'

export type ShelfKeyAction =
  | 'next' | 'prev' | 'enter' | 'activate' | 'escape' | 'mark' | 'hide'
  | 'terminal' | 'sort' | 'favorite' | 'mark-all'

/**
 * What a key does on the shelf, or null for "not ours, leave it alone".
 *
 * ENTER AND SPACE ON A FOCUSED BUTTON ARE THAT BUTTON'S. Enter used to load the
 * cursor cartridge whatever had focus, so tabbing to SORT and pressing Enter
 * booted a pane. Reached with TAB, that is: after a click on an option ENTER is
 * LOAD's, as LOAD's button says. Single-letter shortcuts ignore modifier chords, so ⌘P or
 * ⌥S are never mistaken for P or S. ⌘A marks everything only when the shelf has
 * the keyboard: in the filter box it selects the text, as it does everywhere.
 */
export function shelfKey(
  e: { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean },
  focus: ShelfFocus,
): ShelfKeyAction | null {
  // ⌘ only: a ⌃ key means nothing here, and is not the plain letter either.
  const chord = e.metaKey && !e.ctrlKey
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey
  const typing = focus === 'input' || focus === 'empty'
  if (chord && (e.key === 't' || e.key === 'T')) return 'terminal'
  if (chord && (e.key === 'a' || e.key === 'A')) return typing ? null : 'mark-all'
  if (e.key === 'Escape') return 'escape'
  if (!plain) return null
  // In text ← → ↑ move its own caret; ↓ goes down to the shelf. With no text there is no caret to move, and every
  // arrow moves the cartridges, as the shelf's head says: right after ⌘N it is the find box that has the keyboard.
  if (focus === 'input' && e.key.startsWith('Arrow')) return e.key === 'ArrowDown' ? 'enter' : null
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return 'next'
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return 'prev'
  if (e.key === 'Enter') return focus === 'control' ? null : 'activate'
  if (typing) return null
  if (e.key === ' ') return focus === 'control' || focus === 'clicked' ? null : 'mark'
  if (e.key === 'Backspace' || e.key === 'Delete') return 'hide'
  if (e.key === 's' || e.key === 'S') return 'sort'
  if (e.key === 'p' || e.key === 'P') return 'favorite'
  return null
}

/**
 * The folder filter, after the shelf changed under it.
 *
 * Hiding the last cartridge in the folder you are filtered to used to leave the
 * filter on and the folder control gone - it draws only with two or more
 * folders - so the shelf was empty with nothing on screen to undo it. A filter
 * whose folder emptied, or that could no longer be seen, is cleared.
 */
export function keepFolder(
  folder: string | null,
  shelves: ReadonlyArray<{ parent: string; count: number }>,
): string | null {
  if (!folder) return null
  if (shelves.length < 2) return null
  return shelves.some((s) => s.parent === folder && s.count > 0) ? folder : null
}

/** The shelf, minus what you took off it. */
export function visibleProjects<T extends ProjectLike>(
  list: T[],
  hidden: readonly string[],
): T[] {
  if (!hidden || hidden.length === 0) return list
  const gone = new Set(hidden)
  return list.filter((p) => !gone.has(p.path))
}

/**
 * How wide a cartridge label is, in characters. Measured off the rendered
 * shelf: a 116px cart in the 14px label face fits twelve.
 */
export const CAPTION_COLS = 12
/** Two lines is the box every cart reserves. A third would make the shelf ragged. */
export const CAPTION_LINES = 2

/**
 * Break a project's name across the two lines a cartridge label has.
 *
 * NEVER MID-WORD, which is the entire rule. The browser's own wrapping breaks
 * wherever the pixel runs out, and on real folder names that reads as damage:
 * WINDOWGARDENS became "WINDOWGARDE / NS", BLUEBELLWOOD became "BLUEBELLWOO /
 * D", and a one-or-two character orphan on the second line looks like a
 * rendering fault rather than a name. It also made every cart a different
 * height, so a shelf of them sat on three different baselines and the
 * selection outlines around them looked misaligned.
 *
 * So the only place a name may break is a place the NAME breaks - a dash, a
 * dot, an underscore, a slash, a space. `blog.fern.example` has two such places and
 * uses one; `fernsong-paper-kites` has two and uses one. A word with none and
 * no room is truncated with an ellipsis instead, on one clean line: losing the
 * tail of a long name costs less than splitting it into nonsense, and the full
 * name is on the cart's tooltip and spelled out in the detail bar the moment
 * you select it.
 *
 * Pure, and character-counted rather than measured, because the shelf is a
 * fixed-width grid in a fixed-width face - the one situation where counting
 * characters is not an approximation of the layout but a description of it.
 */
export function captionLines(
  name: string,
  cols = CAPTION_COLS,
  maxLines = CAPTION_LINES,
): string[] {
  const clip = (word: string) => (word.length > cols ? `${word.slice(0, cols - 1)}\u2026` : word)
  // Separators stay ATTACHED to the token they follow, so a line ends with the
  // dash or dot that explains why it ended there.
  const tokens = (name.match(/[^-._/ ]*[-._/ ]+|[^-._/ ]+/g) ?? []).filter(Boolean)
  const lines: string[] = []
  let line = ''
  for (const token of tokens) {
    if (line && line.length + token.length > cols) {
      lines.push(line)
      line = ''
      if (lines.length === maxLines) break
    }
    // A token too long for an empty line cannot be helped by another break.
    line = line ? line + token : clip(token)
  }
  if (line && lines.length < maxLines) lines.push(line)
  if (lines.length === 0) return name ? [clip(name)] : []
  // Anything that did not fit is admitted on the last line rather than dropped
  // silently, so a truncated name always LOOKS truncated.
  const used = lines.join('').length
  if (used < name.length) {
    const last = lines[lines.length - 1]!
    lines[lines.length - 1] = last.length >= cols ? `${last.slice(0, cols - 1)}\u2026` : `${last}\u2026`
  }
  return lines
}

/**
 * Every shelf present in a list, with how many cartridges sit on each.
 *
 * Feeds the folder filter. Ordered by SIZE, because a filter is scanned for the
 * one you want and the big shelves are the ones you mean most often; ties fall
 * back to the name so the row does not reshuffle as sessions are recorded.
 */
export function parentCounts<T extends ProjectLike>(
  list: T[],
  home = '/Users',
): Array<{ parent: string; count: number }> {
  const counts = new Map<string, number>()
  for (const p of list ?? []) {
    const key = parentDir(p.path, home)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([parent, count]) => ({ parent, count }))
    .sort((a, b) => b.count - a.count || a.parent.localeCompare(b.parent))
}

/** Keep only the cartridges on one shelf. An empty or unknown shelf keeps all. */
export function onShelf<T extends ProjectLike>(list: T[], parent: string | null, home = '/Users'): T[] {
  if (!parent) return [...(list ?? [])]
  return (list ?? []).filter((p) => parentDir(p.path, home) === parent)
}

/**
 * Which panes are sharing a working directory with another pane.
 *
 * TWO WRITERS IN ONE TREE is the first failure anyone running several agents
 * hits: they edit the same files, and what you gain in parallelism you pay
 * back in conflicts. harNES has always known every pane's directory and never
 * said anything about it, so the collision was only visible afterwards, in the
 * diff.
 *
 * Exact directories, deliberately. Two panes in sibling folders of one repo
 * can collide too, but saying so needs a repo root and a judgement about how
 * related is too related; saying "these two are in the same place" needs
 * neither and is never wrong. A pane counts only against panes that can
 * write - `exempt` carries the ids a caller knows are safe, which is how a
 * duo whose reviewer is read-only avoids being flagged for the arrangement it
 * was designed with.
 */
export function contestedPanes(
  panes: ReadonlyArray<{ id: string; cwd: string }>,
  exempt: ReadonlySet<string> = new Set(),
): Set<string> {
  const byCwd = new Map<string, string[]>()
  for (const p of panes) {
    if (exempt.has(p.id) || !p.cwd) continue
    const list = byCwd.get(p.cwd) ?? []
    list.push(p.id)
    byCwd.set(p.cwd, list)
  }
  const out = new Set<string>()
  for (const ids of byCwd.values()) {
    if (ids.length > 1) for (const id of ids) out.add(id)
  }
  return out
}

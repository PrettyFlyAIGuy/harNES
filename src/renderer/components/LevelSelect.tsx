/**
 * Level select - the project picker, drawn as a NES game drawer.
 *
 * Cartridges sit front-out in a tray, one drawer per parent directory; arrow keys
 * flip along the row and the selected cart lifts out of its slot. The drawer scrolls
 * rather than shrinking the carts - a NES cartridge is wider than it is tall, and an
 * earlier cut that stood them on their spines to fit more per row read as batteries.
 *
 * Grouping by parent directory matches how the work is actually kept: several
 * project roots, each holding many repos.
 */

import { modelChoices, type ModelCatalog } from '@core/models'
import { validProfileName } from '@core/env'
import { EmptyShelf } from './EmptyShelf'
import { useEffect, useMemo, useRef, useState } from 'react'
import { reveal, useLoadFit } from '../loadFit'
import {
  accountLabel,
  conversationsLine,
  helpLine,
  loginApplies,
  modelLabel,
  opensWithNote,
  type LoadTip,
} from '@core/loadBar'
import { ADAPTERS, getAdapter } from '../../agents'
import {
  BROWSE_KEY,
  clickAction,
  cursorIndex,
  filterProjects,
  keepFolder,
  labelArt,
  labelColor,
  markRange,
  nextSort,
  onShelf,
  parentCounts,
  placeOf,
  placeTags,
  pinnedFirst,
  projectName,
  pruneMarks,
  shelfKey,
  sortProjects,
  captionLines,
  toggleMark,
  visibleProjects,
  SORT_LABELS,
  PROJECT_SORTS,
  type ProjectSort,
  type PlaceTag,
  type ShelfFocus,
} from '@core/projects'

export interface ProjectOption {
  slug: string
  path: string
  sessionCount: number
  lastUsedMs: number
  /** What this cartridge will load on. Resolved in main; see ipc.ProjectOption. */
  agentId: string
  /** 'auto' for the agent's own default. */
  model: string
  /** Every console loaded here gets its own copy of the repository. */
  worktree: boolean
  /** Whether isolation is possible at all: it needs a git repository. */
  git: boolean
  /** The cartridge overrides the Config agent and model. */
  remembered: boolean
}

function shortPath(p: string): string {
  const { drive, way, name } = placeOf(p)
  return `${drive === null ? '' : `${drive}: `}${way}${name}`
}

/**
 * A folder on one line, shortened in the middle when there is no room: never the
 * drive it is on, never its own name.
 */
function PathLine({ path, className }: { path: string; className: string }) {
  const { drive, way, name } = placeOf(path)
  return (
    <span className={`path-line ${className}`}>
      {drive === null ? null : <span className="path-drive">{drive}:&nbsp;</span>}
      {/* The slash goes with the name: …/fern-docs. */}
      <span className="path-way">{way.slice(0, -1)}</span>
      <span className="path-name">{way.slice(-1)}{name}</span>
    </span>
  )
}

// Lives in core/loadBar now, with the sentences that use it; the world map
// still imports it from here.
export { ago } from '@core/loadBar'

/**
 * Lines broken by captionLines, each kept to itself. The type is not all of one width, so a line can still be a little
 * too long: the browser broke it once more, and what came after, its "…" with it, was below the edge.
 */
const Lines = ({ of }: { of: string[] }) => <>{of.map((l, i) => <span key={i} className="cart-line">{l}</span>)}</>

/** How many characters a tag has room for on a line: its own small type across the cartridge. */
const TAG_COLS = 13

/**
 * One cartridge, drawn as sharp pixel art.
 *
 * The real NES silhouette: portrait shell, a wider base flange, the moulded grip
 * ridges running down the left, and a dark label window carrying the game art. Done
 * as inline SVG on an integer grid with crispEdges - CSS gradients and clip-paths
 * gave soft, drifting edges at these sizes, and this is meant to look printed.
 *
 * The project name sits UNDER the cart, the way a shelf is captioned, which also
 * spares the label from having to fit arbitrary-length directory names.
 */
export function Cartridge({
  name,
  path,
  pathShown = false,
  cursor,
  live,
  onClick,
  onHover,
  onFocus,
  pinned,
  onPin,
  checked,
  onCheck,
  innerRef,
  tag,
}: {
  name: string
  /** Drives the deterministic label colour and art; and it is said on hover, unless `pathShown`. */
  path: string
  /** The screen says the path of the one pointed at (LOAD's shelf head): no tooltip over it. A screen reader is told either way. */
  pathShown?: boolean
  cursor: boolean
  live?: boolean
  /** Given the event, so the shelf can read ⌘ and shift off the click. */
  onClick: (e: React.MouseEvent) => void
  /** Kept for the world map, which moves its cursor on hover. */
  onHover?: () => void
  /** The world map's cursor follows the keyboard's focus too. */
  onFocus?: () => void
  /** Held at the front of the tray. */
  pinned?: boolean
  onPin?: () => void
  /**
   * Marked. Undefined means this cart cannot be marked at all - LOAD FOLDER is
   * not a cartridge and has no box.
   */
  checked?: boolean
  onCheck?: () => void
  innerRef?: (el: HTMLButtonElement | null) => void
  /** Where it is, when its name does not say. See core/projects placeTags. */
  tag?: PlaceTag | undefined
}) {
  const art = labelArt(path)
  const shell = live ? '#a8c8a0' : cursor ? '#d8d8d8' : '#8a8a8a'
  const shellLit = live ? '#c8e0c0' : cursor ? '#f8f8f8' : '#a8a8a8'
  const shellDim = live ? '#7c9c74' : cursor ? '#a8a8a8' : '#6c6c6c'

  return (
    // THREE BUTTONS SIDE BY SIDE, not one with two inside it. The box and the
    // star used to be spans nested in the cartridge's own button - a button
    // cannot contain another - so neither could take focus or say whether it
    // was on, and both were 20px corner targets. They are siblings now, each
    // focusable, each with a hit area reaching the corner. The wrapper is what
    // lifts on the cursor, so the corners lift with the cart.
    <div className={`cart-wrap ${cursor ? 'cursor' : ''}`} data-path={path}>
      {/* THE TOOLTIP IS THE PATH, not the name. The name is printed on the
          cart already; what a tooltip is for is the thing that is not. */}
      <button
        type="button"
        ref={innerRef}
        className={`cart ${cursor ? 'cursor' : ''} ${live ? 'live' : ''} ${checked ? 'checked' : ''}`}
        onClick={onClick}
        onMouseEnter={onHover}
        onFocus={onFocus}
        {...(pathShown ? { 'aria-description': path } : { title: path })}
      >
        <span className="cart-pic">
          <CartArt art={art} path={path} shell={shell} shellLit={shellLit} shellDim={shellDim} />
          {tag ? <span className={`cart-tag ${tag.drive ? 'drive' : ''}`}>{captionLines(tag.text, TAG_COLS).join('\n')}</span> : null}
        </span>
        {/* Broken where the NAME breaks, never mid-word - see captionLines. */}
        <span className="cart-caption"><Lines of={captionLines(name)} /></span>
      </button>
      {/* THE BOX, top left, drawn dimly on every cart at rest: marking is how
          you start hiding things, so it has to be visible before you know the
          feature exists, and a half-finished selection you cannot see is how
          you hide the wrong four projects. */}
      {onCheck ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={Boolean(checked)}
          aria-label={checked ? `Unmark ${name}` : `Mark ${name}`}
          className={`cart-check ${checked ? 'on' : ''}`}
          title={checked ? 'Unmark' : 'Mark (SPACE)'}
          onClick={onCheck}
        >
          {/* A TICK, not a cross. Marking is choosing, and a cross on a gold
              plate read as "delete" before anything had been decided. */}
          <span className="cart-glyph">{checked ? '✓' : ''}</span>
        </button>
      ) : null}
      {/* THE STAR, top right, as a SOLID PLATE rather than a glyph: gold with
          a dark star when it is a favorite, a hollow outline when it is not,
          readable from across the room. */}
      {onPin ? (
        <button
          type="button"
          aria-pressed={Boolean(pinned)}
          aria-label={pinned ? `Remove ${name} from favorites` : `Add ${name} to favorites`}
          className={`cart-pin ${pinned ? 'on' : ''}`}
          title={pinned ? 'Remove from favorites (P)' : 'Add to favorites (P)'}
          onClick={onPin}
        >
          <span className="cart-glyph">★</span>
        </button>
      ) : null}
    </div>
  )
}

/** The shell and label art: the pixel drawing, apart from the controls around it. */
function CartArt({ art, path, shell, shellLit, shellDim }: {
  art: (string | null)[]
  path: string
  shell: string
  shellLit: string
  shellDim: string
}) {
  return (
      <svg viewBox="0 0 26 32" width="100%" style={{ shapeRendering: 'crispEdges', display: 'block' }}>
        {/* Base flange - the wider lip the shell sits on. */}
        <rect x="0" y="24" width="26" height="8" fill={shell} />
        <rect x="0" y="24" width="26" height="1" fill={shellLit} />
        <rect x="0" y="31" width="26" height="1" fill={shellDim} />
        {/* The connector slot in the base. */}
        <rect x="7" y="27" width="12" height="3" fill="#3c3c3c" />

        {/* The shell. */}
        <rect x="2" y="1" width="22" height="24" fill={shell} />
        <rect x="2" y="1" width="22" height="1" fill={shellLit} />
        <rect x="2" y="1" width="1" height="24" fill={shellLit} />
        <rect x="23" y="1" width="1" height="24" fill={shellDim} />
        {/* Chamfered top shoulders. */}
        <rect x="2" y="1" width="2" height="1" fill="transparent" />
        <rect x="2" y="1" width="1" height="1" fill="var(--hn-bg)" />
        <rect x="23" y="1" width="1" height="1" fill="var(--hn-bg)" />

        {/* Moulded grip ridges down the left. */}
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <rect key={i} x="4" y={4 + i * 3} width="5" height="2" fill={shellDim} />
        ))}

        {/* The label window. */}
        <rect x="11" y="3" width="11" height="15" fill="#101010" />
        <rect x="11" y="3" width="11" height="1" fill={labelColor(path)} />
        {/* Printed art. */}
        {art.map((c, i) =>
          c ? (
            <rect
              key={i}
              x={12 + (i % 4) * 2.25}
              y={5.5 + Math.floor(i / 4) * 2.75}
              width="2.25"
              height="2.75"
              fill={c}
            />
          ) : null,
        )}
      </svg>
  )
}


/**
 * The empty slot with a folder on the label.
 *
 * WHY IT HAS TO EXIST. The drawer is built from directories already worked
 * in, which is a good default and a closed loop: a project you have never
 * opened has no record, so it has no cartridge, so there is no way to open it.
 * This is the way out of that loop. A folder loaded from here goes on harNES's
 * own shelf record at once (core/layout ShelfRecord) - it used to wait for the
 * agent to write a session file, so a pane closed without typing left nothing
 * behind and the cartridge never arrived.
 */
function BrowseCart({ cursor, onClick, innerRef }: {
  cursor: boolean
  onClick: (e: React.MouseEvent) => void
  innerRef?: (el: HTMLButtonElement | null) => void
}) {
  const shell = cursor ? '#d8d8d8' : '#6c6c6c'
  const shellLit = cursor ? '#f8f8f8' : '#8a8a8a'
  const shellDim = cursor ? '#a8a8a8' : '#4c4c4c'
  const ink = 'var(--hn-selected)'
  return (
    <div className={`cart-wrap ${cursor ? 'cursor' : ''}`}>
    <button
      type="button"
      ref={innerRef}
      className={`cart ${cursor ? 'cursor' : ''}`}
      onClick={onClick}
      title="Choose a folder from disk"
    >
      <svg viewBox="0 0 26 32" width="100%" style={{ shapeRendering: 'crispEdges', display: 'block' }}>
        <rect x="0" y="24" width="26" height="8" fill={shell} />
        <rect x="0" y="24" width="26" height="1" fill={shellLit} />
        <rect x="0" y="31" width="26" height="1" fill={shellDim} />
        <rect x="7" y="27" width="12" height="3" fill="#3c3c3c" />
        <rect x="2" y="1" width="22" height="24" fill={shell} />
        <rect x="2" y="1" width="22" height="1" fill={shellLit} />
        <rect x="2" y="1" width="1" height="24" fill={shellLit} />
        <rect x="23" y="1" width="1" height="24" fill={shellDim} />
        <rect x="2" y="1" width="1" height="1" fill="var(--hn-bg)" />
        <rect x="23" y="1" width="1" height="1" fill="var(--hn-bg)" />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <rect key={i} x="4" y={4 + i * 3} width="5" height="2" fill={shellDim} />
        ))}
        {/* A folder on the label, drawn on the same grid as the art it replaces:
            a tab, a body, and a gap where a cartridge would carry a picture. */}
        <rect x="11" y="3" width="11" height="15" fill="#101010" />
        <rect x="11" y="3" width="11" height="1" fill={ink} />
        <rect x="12.5" y="7" width="4" height="1.5" fill={ink} />
        <rect x="12.5" y="8.5" width="8" height="6" fill={ink} />
        <rect x="14" y="10" width="5" height="3" fill="#101010" />
      </svg>
      <span className="cart-caption">LOAD FOLDER</span>
    </button>
    </div>
  )
}

/**
 * THE FOLDER FILTER, as one control instead of a row of them.
 *
 * It was a chip per shelf, which is legible at four shelves and unusable at
 * nine: `~/projects-kettle/kettle-tea-room/apps` is a chip as wide as a
 * sentence, the row wrapped onto three lines, and the depth of somebody's
 * directory tree decided how much of the screen the filter took. A list that
 * OPENS is bounded by its own panel however long the paths are, and it collapses
 * to one button on the same line as the sorts, where the other filters live.
 *
 * SEARCHABLE, because the reason to have nine shelves is that you cannot see
 * nine at once. Typing narrows the list; arrows and Enter choose without the
 * mouse; Escape leaves it as it was.
 */
function FolderPicker({
  shelves,
  total,
  value,
  onChange,
  onOpenChange,
}: {
  shelves: Array<{ parent: string; count: number }>
  total: number
  value: string | null
  onChange: (parent: string | null) => void
  /** The tray's own key handler stands down while this is open. */
  onOpenChange: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [cur, setCur] = useState(0)

  const rows = useMemo(() => {
    const all = [{ parent: null as string | null, count: total }, ...shelves]
    const needle = q.trim().toLowerCase()
    if (!needle) return all
    return all.filter((r) => (r.parent ?? 'all').toLowerCase().includes(needle))
  }, [shelves, total, q])

  const set = (next: boolean) => {
    setOpen(next)
    onOpenChange(next)
    if (!next) setQ('')
  }

  const choose = (i: number) => {
    const row = rows[i]
    if (!row) return
    onChange(row.parent)
    set(false)
  }

  useEffect(() => setCur(0), [q])

  const label = value ?? 'ALL'
  const count = value ? (shelves.find((s) => s.parent === value)?.count ?? 0) : total

  return (
    <span className="folder-pick">
      <button type="button" className={`shelf-btn ${value ? 'on' : ''}`} onClick={() => set(!open)}>
        <span className="mkey">FOLDER</span>
        <span className="folder-label">{label}</span> {count} ▾
      </button>

      {open ? (
        <>
          {/* Clicking anywhere else closes it, which is what every menu does and
              the only way out that does not require finding the button again. */}
          <span className="folder-scrim" onClick={() => set(false)} />
          <span
            className="folder-menu"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                set(false)
              } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                e.stopPropagation()
                setCur((c) => Math.max(0, Math.min(rows.length - 1, c + (e.key === 'ArrowDown' ? 1 : -1))))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                e.stopPropagation()
                choose(cur)
              }
            }}
          >
            <input
              className="shelf-filter folder-search"
              placeholder="find a folder…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              autoFocus
            />
            <span className="folder-list">
              {rows.map((r, i) => (
                <button
                  type="button"
                  key={r.parent ?? '*all*'}
                  className={`folder-row ${i === cur ? 'on' : ''} ${r.parent === value ? 'sel' : ''}`}
                  onMouseEnter={() => setCur(i)}
                  onClick={() => choose(i)}
                  title={r.parent ?? 'Every folder'}
                >
                  <span className="folder-row-name">{r.parent ?? 'ALL FOLDERS'}</span>
                  <span className="folder-row-n">{r.count}</span>
                </button>
              ))}
              {rows.length === 0 ? <span className="folder-row-none">No folder matches that.</span> : null}
            </span>
          </span>
        </>
      ) : null}
    </span>
  )
}

/**
 * THE HIDDEN LIST, beside the folder filter. Every path taken off the shelf,
 * including ones discovery would no longer find, each with RESTORE. Absent when
 * nothing is hidden: a control for an empty list is noise.
 */
function HiddenPicker({
  hidden,
  onRestore,
  onOpenChange,
}: {
  hidden: string[]
  onRestore: (paths: string[]) => void
  /** The tray's own key handler stands down while this is open. */
  onOpenChange: (open: boolean) => void
}) {
  const [open, setOpen] = useState(false)
  const set = (next: boolean) => {
    setOpen(next)
    onOpenChange(next)
  }
  // The last one restored closes the list: it would otherwise be an empty
  // panel hanging from a button that has just disappeared.
  useEffect(() => {
    if (open && hidden.length === 0) set(false)
  }, [hidden.length, open])

  return (
    <span className="folder-pick">
      <button type="button" className="shelf-btn" onClick={() => set(!open)} title="Cartridges you hid">
        <span className="mkey">HIDDEN</span> {hidden.length} ▾
      </button>
      {open ? (
        <>
          <span className="folder-scrim" onClick={() => set(false)} />
          <span
            className="folder-menu"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                set(false)
              }
            }}
          >
            <span className="folder-list">
              {hidden.map((p) => (
                <span key={p} className="folder-row hidden-row" title={p}>
                  <span className="folder-row-name">{shortPath(p)}</span>
                  <button type="button" className="shelf-btn" onClick={() => onRestore([p])}>
                    RESTORE
                  </button>
                </span>
              ))}
            </span>
          </span>
        </>
      ) : null}
    </span>
  )
}

/** Who has the keyboard, read off what has focus. See core/projects shelfKey. */
function focusOf(target: EventTarget | null, clicked: Element | null): ShelfFocus {
  const el = target as HTMLElement | null
  const tag = el?.tagName
  if (tag === 'INPUT' && el!.classList.contains('shelf-filter') && (el as HTMLInputElement).value === '') return 'empty'
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return 'input'
  // A cartridge is the shelf itself; any other button is a control of its own.
  if (tag === 'BUTTON' && !el!.classList.contains('cart')) return el === clicked ? 'clicked' : 'control'
  return 'shelf'
}

export function LevelSelect({
  projects,
  accounts,
  onPick,
  onCreateAccount,
  onTerminal,
  onBrowse,
  pinned,
  onFavorite,
  hidden,
  onHide,
  onRestore,
  onChoose,
  onClose,
  models,
}: {
  /** What each agent says it can run, for the cartridge's MODEL row. */
  models?: ModelCatalog
  projects: ProjectOption[]
  accounts: string[]
  onPick: (cwd: string, account: string | null) => void
  /** Make a new auth profile; resolves to the updated list. */
  onCreateAccount: (name: string) => Promise<string[]>
  /**
   * Change what THIS cartridge loads on, before loading it.
   *
   * On the cartridge rather than in CONFIG because that is where the question is
   * actually asked: a project is worked on with one agent far more often than
   * not, and a single global default meant every cartridge silently changed
   * hands the moment somebody tried the other one.
   */
  onChoose: (path: string, agentId: string, model: string, worktree: boolean, rememberHarness: boolean) => void
  /** Boot nothing: a plain shell instead of a cartridge. */
  onTerminal: () => void
  /**
   * Load a cartridge that is not in the drawer yet: pick a folder from disk.
   * On the account chosen on this screen, like every other load from it.
   */
  onBrowse: (account: string | null) => void
  /** Paths held at the front of the tray. */
  pinned: string[]
  /** Sets, never flips. See core/projects setFavorites. */
  onFavorite: (paths: string[], on: boolean) => void
  /** Paths taken off the shelf. Filtered out before anything else looks. */
  hidden: string[]
  onHide: (paths: string[]) => void
  /** Put hidden paths back. UNDO and the HIDDEN list both come here. */
  onRestore: (paths: string[]) => void
  onClose: () => void
}) {
  const [sort, setSort] = useState<ProjectSort>('recent')
  const [query, setQuery] = useState('')
  // NULL IS THE DEFAULT, not the first profile. Null is the shared global
  // login, which is what every pane ran on before profiles existed; the day a
  // first profile is made must not silently move every later load onto it.
  const [account, setAccount] = useState<string | null>(null)
  /** The new-login box is open: it owns the keyboard while it is. See LoginGroup. */
  const [naming, setNaming] = useState(false)
  const [accountList, setAccountList] = useState(accounts)
  const createAccount = async (name: string) => {
    const list = await onCreateAccount(name)
    setAccountList(list)
    if (list.includes(name)) setAccount(name)
  }
  const tips = useLoadTip()
  const now = useMemo(() => Date.now(), [])
  const selectedRef = useRef<HTMLButtonElement | null>(null)

  /** Which shelf the tray is narrowed to, or null for all of them. */
  const [shelf, setShelf] = useState<string | null>(null)
  /** The folder menu or the hidden list owns the keyboard while it is open. */
  const [folderOpen, setFolderOpen] = useState(false)
  const [hiddenOpen, setHiddenOpen] = useState(false)

  /**
   * THE CURSOR IS A CARTRIDGE, by path - see core/projects cursorIndex. Null
   * means "the first one". `lastIndex` is where it was drawn last, so a cursor
   * whose cartridge was just hidden stays where it was rather than jumping.
   */
  const [cursorKey, setCursorKey] = useState<string | null>(null)
  const lastIndex = useRef(0)
  /**
   * The cartridge YOU put the cursor on, by a click or a key, in this visit.
   * Only that one loads on a second click - see core/projects clickAction.
   */
  const [armedKey, setArmedKey] = useState<string | null>(null)

  /**
   * SELECTION MODE. Explicit, because the body of a cartridge has to mean one
   * thing at a time: in normal mode a click selects and a second loads; in
   * selection mode a click marks and NOTHING loads. It does not end when the
   * last mark is removed - the click after un-marking your last cartridge
   * would otherwise load it. Escape or DONE ends it.
   */
  const [selecting, setSelecting] = useState(false)
  /**
   * Marked, by path - the shelf reorders under you when you sort or filter,
   * and a set of positions would then be marking whatever slid into the slots.
   */
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set())
  /** The last cartridge marked, where a shift-click run starts. */
  const [anchor, setAnchor] = useState<string | null>(null)
  /**
   * What the last hide took off, until the next action or the shelf closes.
   * UNDO puts back exactly these and nothing else.
   */
  const [undo, setUndo] = useState<string[] | null>(null)

  /**
   * HIDDEN COMES OFF FIRST, before the filter, the sort and the shelf counts.
   * A hidden cartridge is not a cartridge that sorts last - it is not on the
   * shelf, so it must not be in the count in the header, in the folder menu's
   * totals, or reachable with an arrow key.
   */
  const shown = useMemo(() => visibleProjects(projects, hidden), [projects, hidden])
  const shelves = useMemo(() => parentCounts(shown), [shown])
  const tags = useMemo(() => placeTags(shown.map((p) => p.path)), [shown])
  /** The cartridge pointed at, or reached with TAB: its path is said before the cursor's, until the cursor moves. */
  const [over, setOver] = useState<string | null>(null)
  const pathAt = (target: EventTarget): string | null => (target as Element).closest<HTMLElement>('[data-path]')?.dataset['path'] ?? null
  // A shelf scrolled by the keys slides under a pointer that rests: Chromium calls that a move too, from where it was.
  const pointer = useRef('')
  // Between two cartridges is a gap: the line waits a moment there, and does not flicker.
  const leaving = useRef<ReturnType<typeof setTimeout>>()
  const leaveSoon = () => {
    clearTimeout(leaving.current)
    leaving.current = setTimeout(() => setOver(null), 200)
  }
  useEffect(() => () => clearTimeout(leaving.current), [])
  const pointAt = (e: React.MouseEvent) => {
    const now = `${e.screenX},${e.screenY}`
    if (now === pointer.current) return
    pointer.current = now
    const path = pathAt(e.target)
    clearTimeout(leaving.current)
    if (path !== null) setOver(path)
    else leaveSoon()
  }

  const ordered = useMemo(
    () => pinnedFirst(sortProjects(onShelf(filterProjects(shown, query), shelf), sort), pinned),
    [shown, query, sort, shelf, pinned],
  )

  // A FILTER WHOSE FOLDER EMPTIED is cleared, or the shelf would be empty with
  // the control that could undo it no longer drawn. See core/projects keepFolder.
  useEffect(() => {
    const keep = keepFolder(shelf, shelves)
    if (keep !== shelf) setShelf(keep)
  }, [shelf, shelves])

  // A CARTRIDGE THAT LEAVES VIEW LOSES ITS MARK, for good: filtering it out
  // and back must not bring the mark back. See core/projects pruneMarks.
  useEffect(() => {
    setMarked((m) => pruneMarks(m, ordered.map((p) => p.path)))
  }, [ordered])

  /**
   * ONE FLAT SHELF, and LOAD FOLDER is the first cart in the tray.
   *
   * The drawer used to group by parent directory, which reads well in the
   * abstract and failed on a real machine: forty cartridges across nine parents
   * gave nine full-width bands, several holding a single cart. Sorting already
   * answers "where is it", and the folder filter narrows when it does not.
   *
   * BROWSE IS A CART, not a toolbar button: it belongs in the same tray,
   * reachable by the same arrow keys and the same Enter. ⌘T opens a shell.
   */
  const items = useMemo(() => {
    const isPinned = (path: string) => pinned.includes(path)
    return [
      // FAVORITES FIRST, in a band of their own. With no label, a pinned
      // project looks like a recently-used one, and nothing on screen says the
      // feature exists.
      ...ordered.filter((p) => isPinned(p.path)).map((p) => ({ kind: 'project' as const, p, band: 'pinned' as const })),
      { kind: 'browse' as const, band: 'tray' as const },
      ...ordered.filter((p) => !isPinned(p.path)).map((p) => ({ kind: 'project' as const, p, band: 'tray' as const })),
    ]
  }, [ordered, pinned])
  const keys = useMemo(() => items.map((i) => (i.kind === 'browse' ? BROWSE_KEY : i.p.path)), [items])
  const pinnedCount = items.filter((i) => i.band === 'pinned').length
  const cursorAt = cursorIndex(keys, cursorKey, lastIndex.current)
  /** No projects at all: two cartridges instead of a tray, and which of them the keys are on. */
  const none = projects.length === 0
  const [noneAt, setNoneAt] = useState<0 | 1>(0)
  const at = items[cursorAt]
  const selected = at?.kind === 'project' ? at.p : null
  const visibleMarked = useMemo(
    () => ordered.filter((p) => marked.has(p.path)).map((p) => p.path),
    [ordered, marked],
  )

  useEffect(() => {
    lastIndex.current = Math.max(0, cursorAt)
  })

  // A new filter, sort or folder starts the cursor at the front again, and
  // nobody has put it there.
  useEffect(() => {
    setCursorKey(null)
    lastIndex.current = 0
  }, [query, sort, shelf])

  const mapRef = useRef<HTMLDivElement>(null)
  const fit = useLoadFit(mapRef, none, `${pinnedCount > 0}/${selecting}/${accountList.length}`)
  /** The list that scrolls: the shelf, or with the favorites in it from level 4. */
  const scroller = () => mapRef.current?.querySelector<HTMLElement>(fit >= 4 ? '.drawer-body' : '.shelf') ?? null
  const [more, setMore] = useState(false)
  const noteMore = () => {
    const el = scroller()
    setMore(!!el && el.scrollHeight - el.clientHeight - el.scrollTop > 8)
  }
  useEffect(noteMore)
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [cursorAt, items])
  // In a small window the list's height changes under the chosen one: with what gives way, and with the box.
  const seen = useRef('')
  useEffect(() => {
    const [cart, list] = [selectedRef.current, scroller()]
    const now = `${cursorKey}/${fit}/${list?.clientHeight}`
    if (now === seen.current) return
    seen.current = now
    if (fit > 0 && cart && list?.contains(cart)) reveal(cart, list)
  })

  /** Put the cursor on a cartridge, by your hand. */
  const moveTo = (i: number) => {
    const key = keys[i]
    if (key === undefined) return
    lastIndex.current = i
    setCursorKey(key)
    setArmedKey(key)
    setOver(null)
  }

  /**
   * Run whatever the cursor is on. Enter, the detail bar's button, and a second
   * click on a cart you selected all come through here. Never while selecting.
   */
  const activate = (i: number) => {
    if (selecting) return
    const item = items[i]
    if (!item) return
    if (item.kind === 'browse') return onBrowse(account)
    // A login only reaches Claude Code (core/loadBar loginApplies). The bar
    // does not offer one for a Codex cartridge, so none is sent either: a
    // choice you cannot see must not ride along on the pane.
    onPick(item.p.path, loginApplies(item.p.agentId) ? account : null)
  }

  const startSelecting = () => {
    setSelecting(true)
    setUndo(null)
  }

  const endSelecting = () => {
    setSelecting(false)
    setMarked(new Set())
    setAnchor(null)
    // Leaving the mode is not choosing a cartridge: the click after DONE on
    // the cart the cursor happened to be on must select, not load.
    setArmedKey(null)
  }

  const mark = (path: string) => {
    startSelecting()
    setMarked((m) => toggleMark(m, path))
    setAnchor(path)
  }

  const hide = (paths: string[]) => {
    if (paths.length === 0) return
    onHide(paths)
    setUndo(paths)
    setMarked(new Set())
    setAnchor(null)
  }

  const favorite = (paths: string[], on: boolean) => {
    if (paths.length === 0) return
    onFavorite(paths, on)
    setUndo(null)
  }

  const restore = (paths: string[]) => {
    onRestore(paths)
    setUndo(null)
  }

  /**
   * A CLICK ON A CARTRIDGE. What it means is decided in core/projects
   * clickAction: select then load in normal mode, mark in selection mode, and
   * ⌘-click starts selection mode with that mark.
   */
  const clickAt = (i: number, e: React.MouseEvent) => {
    const item = items[i]
    if (!item) return
    const action = clickAction({
      kind: item.kind,
      selecting,
      armed: i === cursorAt && keys[i] === armedKey,
      meta: e.metaKey || e.ctrlKey,
      shift: e.shiftKey,
    })
    if (action === 'move') moveTo(i)
    else if (action === 'load') activate(i)
    else if (action === 'toggle' && item.kind === 'project') {
      mark(item.p.path)
      moveTo(i)
    } else if (action === 'range' && item.kind === 'project') {
      setMarked((m) => markRange(keys, anchor, item.p.path, m))
      setAnchor(item.p.path)
      setUndo(null)
      moveTo(i)
    }
  }

  /**
   * ↓ MEANS YOU ARE DONE TYPING, so the filter gives the keyboard to the shelf,
   * on the cartridge under the cursor. ← and → stay the text's, while there is any. Every single-letter shortcut on this screen is gated on not-typing,
   * so while the box held focus the legend advertised keys that silently went
   * into the filter instead. Going down to the shelf is the signal that you
   * have stopped naming and started choosing.
   */
  const leaveFilter = () => {
    const el = document.activeElement as HTMLElement | null
    if (el?.tagName === 'INPUT') el.blur()
  }

  // THE LATEST HANDLER, registered once. The rules are in core/projects
  // shelfKey; this only carries them out.
  /** The button last pressed with the pointer: it holds the focus, and nobody went to it with the keyboard. */
  const clickedRef = useRef<Element | null>(null)
  const onKeyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  onKeyRef.current = (e: KeyboardEvent) => {
    // A menu that is open owns the keyboard outright - arrows in a list must
    // not also flip the tray behind it.
    if (folderOpen || hiddenOpen || naming) return
    const action = shelfKey(e, focusOf(e.target, clickedRef.current))
    if (!action) return
    e.preventDefault()
    if (none && action !== 'escape' && action !== 'terminal') {
      if (action === 'next' || action === 'prev') setNoneAt(action === 'next' ? 1 : 0)
      else if (action === 'activate') noneAt ? onTerminal() : activate(cursorAt)
      return
    }
    const item = items[cursorAt]
    switch (action) {
      case 'enter':
        leaveFilter()
        moveTo(cursorAt)
        break
      case 'next':
        leaveFilter()
        moveTo(Math.min(cursorAt + 1, items.length - 1))
        break
      case 'prev':
        leaveFilter()
        moveTo(Math.max(cursorAt - 1, 0))
        break
      case 'activate':
        activate(cursorAt)
        break
      case 'escape':
        // Selection is a state you are IN, and Escape leaves the innermost one.
        // Backing out of the tray with four carts silently still marked is how
        // you come back and hide them by accident.
        if (selecting) endSelecting()
        else onClose()
        break
      case 'mark':
        if (item?.kind === 'project') mark(item.p.path)
        break
      case 'mark-all':
        startSelecting()
        setMarked(new Set(ordered.map((p) => p.path)))
        break
      case 'hide':
        // In selection mode it hides what is marked, and nothing when nothing
        // is; otherwise the one under the cursor, the whole gesture for the
        // common case of one stray folder.
        if (selecting) hide(visibleMarked)
        else if (item?.kind === 'project') hide([item.p.path])
        break
      case 'terminal':
        // The global chord still works while the tray is open: this screen is
        // where you are when you realise you wanted a shell instead.
        onTerminal()
        break
      case 'sort':
        setSort((s) => nextSort(s))
        break
      case 'favorite':
        // The same letter the rail uses to hold a session at the top.
        if (item?.kind === 'project') favorite([item.p.path], !pinned.includes(item.p.path))
        break
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onKeyRef.current(e)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const cart = (item: (typeof items)[number], i: number) => {
    const isCursor = i === cursorAt
    const ref = isCursor ? (el: HTMLButtonElement | null) => (selectedRef.current = el) : undefined
    if (item.kind === 'browse') {
      return <BrowseCart key={BROWSE_KEY} cursor={isCursor} onClick={(e) => clickAt(i, e)} innerRef={ref} />
    }
    const path = item.p.path
    const isPinned = pinned.includes(path)
    return (
      <Cartridge
        key={path}
        name={projectName(path).toUpperCase()}
        path={path}
        // Not while marking, nor in the smallest windows: there the head has no room for it (styles.css, data-fit 6).
        pathShown={!selecting && fit < 6}
        cursor={isCursor}
        onClick={(e) => clickAt(i, e)}
        pinned={isPinned}
        onPin={() => favorite([path], !isPinned)}
        checked={marked.has(path)}
        onCheck={() => mark(path)}
        innerRef={ref}
        tag={tags.get(path)}
      />
    )
  }

  const where = over !== null && keys.includes(over) ? over : (selected?.path ?? null)
  const markedPinned = visibleMarked.filter((p) => pinned.includes(p)).length

  return (
    // `tray`: this screen is a fixed frame with one scrolling region inside it,
    // not a page that grows. See .map.tray.
    <div className="map tray" ref={mapRef} data-fit={fit || undefined}
      onPointerDownCapture={(e) => { clickedRef.current = (e.target as Element).closest('button') }}
      onFocusCapture={(e) => { if (e.target !== clickedRef.current) clickedRef.current = null }}>
      <div className="map-title">
        {/* PROJECT SELECT, not LEVEL SELECT. Everything on this shelf is a
            directory on your disk, and "level" names nothing you could go and
            look at. */}
        <span className="map-name">PROJECT SELECT</span>
        <span className="qcard-meta map-count" style={{ marginLeft: 16 }}>
          {/* The COUNT is not a key. Gold means "press this" everywhere else in
              the app; the count states a fact and stands apart. */}
          <span className="count">{ordered.length} {ordered.length === 1 ? 'CARTRIDGE' : 'CARTRIDGES'}</span>
        </span>
        {/* ONE KEY UP HERE, and it is the way out. The title used to carry seven
            key hints in a row, every one the same size and colour, and read as
            an instruction manual standing between you and the shelf. Each of
            the others is printed on the control it belongs to now. */}
        <button type="button" className="kw map-back" onClick={onClose}><b>ESC</b> BACK</button>
      </div>

      {/* Nothing to find, sort or show yet. */}
      <div className="shelf-controls" hidden={none}>
        <input
          className="shelf-filter"
          placeholder="find a project…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus={!none}
        />
        {/* LABELLED, so the row reads as two questions - how to order the
            shelf, and which of it to show - instead of a run of buttons that
            looked exactly like the launch choices further down. */}
        <span className="shelf-lab">
          SORT<span className="d-key">S</span>
        </span>
        {PROJECT_SORTS.map((s) => (
          <button
            type="button"
            key={s}
            className={`shelf-btn ${sort === s ? 'on' : ''}`}
            onClick={() => setSort(s)}
          >
            {SORT_LABELS[s]}
          </button>
        ))}
        {shelves.length > 1 || hidden.length > 0 ? <span className="shelf-lab shelf-lab-gap">SHOW</span> : null}
        {shelves.length > 1 && (
          <FolderPicker
            shelves={shelves}
            total={shown.length}
            value={shelf}
            onChange={setShelf}
            onOpenChange={setFolderOpen}
          />
        )}
        {hidden.length > 0 ? (
          <HiddenPicker hidden={hidden} onRestore={restore} onOpenChange={setHiddenOpen} />
        ) : null}
      </div>

      {/* `selecting`: every box at full strength. Boxes that are dim until
          hovered are fine while you are aiming at one and wrong the moment
          there is a selection to read. */}
      <div className={`drawer ${selecting ? 'selecting' : ''}`}>
        <div className="drawer-head">
          <span className="drawer-name">CARTRIDGES</span>
          {selecting ? (
            <SelectionBar
              marked={visibleMarked.length}
              markedPinned={markedPinned}
              onFavorite={(on) => favorite(visibleMarked, on)}
              onHide={() => hide(visibleMarked)}
              onDone={endSelecting}
              hideTip={tips.bind('hide')}
            />
          ) : (
            <>
              {/* WHERE THE ONE YOU ARE ON IS, at once: under the pointer, else
                  under the cursor. On LOAD FOLDER, where all of them come from:
                  harNES's own record of every folder loaded here, and the
                  folders your agent's session files name. */}
              {where !== null ? (
                <PathLine className="drawer-where" path={where} />
              ) : (
                <span className="drawer-count drawer-from">
                  every folder you have loaded here, or your agent has worked in
                </span>
              )}
              <span className="drawer-remove">
                {/* The shelf's own keys, at the shelf. */}
                <span className="kw drawer-hint"><b>ARROWS</b> MOVE</span>
                {/* SELECT SEVERAL, not SELECT. Putting the cursor on a cartridge
                    is already selecting it; this is the other thing - marking a
                    handful to hide or favorite at once. */}
                <button type="button" className="shelf-btn" onClick={startSelecting} hidden={none}>
                  SELECT SEVERAL<span className="d-key">SPACE</span>
                </button>
              </span>
            </>
          )}
          {/* UNDO, until the next action or until the shelf closes. It puts
              back exactly what that hide took, and nothing else. */}
          {undo ? (
            <span className="drawer-undo">
              <span className="drawer-count">HID {undo.length}</span>
              <button type="button" className="shelf-btn on" onClick={() => restore(undo)}>
                UNDO
              </button>
            </span>
          ) : null}
        </div>
        <div className="drawer-body" onScroll={noteMore} onMouseMove={pointAt} onMouseLeave={leaveSoon}
          onFocus={(e) => { if (e.target !== clickedRef.current) setOver(pathAt(e.target)) }} onBlur={() => setOver(null)}>
        {pinnedCount > 0 && (
          <div className="shelf-pinned">
            <span className="shelf-label">★ FAVORITES</span>
            <div className="shelf-row">{items.slice(0, pinnedCount).map((item, i) => cart(item, i))}</div>
          </div>
        )}
        {none ? (
          <EmptyShelf at={noneAt} onBrowse={() => activate(cursorAt)} onTerminal={onTerminal} />
        ) : (
          <div className="shelf" onScroll={noteMore}>
            {items.slice(pinnedCount).map((item, n) => cart(item, n + pinnedCount))}
          </div>
        )}
        </div>
        {/* THERE IS MORE BELOW, said where the list is cut. Only where the window made it small. */}
        {fit > 0 && more ? (
          <button type="button" className="drawer-more silk" tabIndex={-1} onClick={() => scroller()?.scrollBy({ top: scroller()!.clientHeight - 24 })}>MORE ▾</button>
        ) : null}
      </div>

      {ordered.length === 0 && !none && <div className="qcard-meta">Nothing matches that filter.</div>}

      {/* With no projects the two cartridges say it all; a login is still chosen here by whoever has several. */}
      {(!none || accountList.length > 0) && <LoadBar
        target={at?.kind === 'browse' ? { kind: 'browse' } : selected ? { kind: 'project', project: selected } : null}
        favorite={selected ? pinned.includes(selected.path) : false}
        selecting={selecting}
        now={now}
        catalog={models}
        onChoose={onChoose}
        login={{
          account,
          accounts: accountList,
          onAccount: setAccount,
          onCreate: createAccount,
          onNamingChange: setNaming,
        }}
        tip={tips.tip}
        bindTip={tips.bind}
        onFavorite={() => selected && favorite([selected.path], !pinned.includes(selected.path))}
        onHide={() => selected && hide([selected.path])}
        onLoad={() => activate(cursorAt)}
      />}
    </div>
  )
}

/**
 * THE SELECTION BAR, in the drawer's own header so it pushes nothing around
 * and covers no cartridge you are deciding about. Each button says its count.
 * FAVORITE sets every marked one; it does not flip each.
 */
export function SelectionBar({ marked, markedPinned, onFavorite, onHide, onDone, hideTip }: {
  marked: number
  markedPinned: number
  onFavorite: (on: boolean) => void
  onHide: () => void
  onDone: () => void
  hideTip?: TipHandlers
}) {
  return (
    <span className="drawer-remove">
      <span className="drawer-count">
        {marked} MARKED — click to mark, shift-click a run, ⌘A all. Nothing is deleted
      </span>
      <button type="button" className="shelf-btn" disabled={marked === 0} onClick={() => onFavorite(true)}>
        ★ FAVORITE {marked}
      </button>
      <button type="button" className="shelf-btn" disabled={markedPinned === 0} onClick={() => onFavorite(false)}>
        UNFAVORITE {markedPinned}
      </button>
      {/* NOT IN THE DANGER COLOUR. Red said "delete", and nothing here
          deletes anything: the folder and its conversations stay, and UNDO
          or HIDDEN brings it back. The words carry the weight instead. */}
      <button type="button" className="d-act d-small" disabled={marked === 0} onClick={onHide} {...hideTip}>
        HIDE FROM SHELF {marked}
        <span className="d-key">DELETE</span>
      </button>
      <button type="button" className="shelf-btn on" onClick={onDone}>
        DONE
      </button>
    </span>
  )
}

/** What a control needs to drive the help line. */
export interface TipHandlers {
  onMouseEnter: () => void
  onMouseLeave: () => void
  onFocus: (e: React.FocusEvent<HTMLElement>) => void
  onBlur: () => void
}

/** How long the pointer rests on a control before the line explains it. */
const TIP_DELAY_MS = 400
/** How long the line holds after the pointer leaves, so moving between two
 *  LOGIN buttons does not blank it for a moment in the gap. */
const TIP_LINGER_MS = 120

/**
 * Which of the four explained controls the help line is about, if any.
 *
 * DELAYED ON HOVER, so sweeping the mouse across the bar on the way to LOAD
 * does not flicker four paragraphs past you. Once the line is explaining
 * something, the next control explains at once - you are reading by then.
 *
 * KEYBOARD FOCUS ONLY, read off :focus-visible. A click focuses the button it
 * lands on, and a tip that stayed up after the mouse had gone because of a
 * click would be the line arguing with the pointer.
 */
function useLoadTip(): { tip: LoadTip | null; bind: (tip: LoadTip) => TipHandlers } {
  const [pointed, setPointed] = useState<LoadTip | null>(null)
  const [focused, setFocused] = useState<LoadTip | null>(null)
  const pointedNow = useRef<LoadTip | null>(null)
  const timer = useRef<number | null>(null)
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  const point = (tip: LoadTip | null) => {
    pointedNow.current = tip
    setPointed(tip)
  }
  useEffect(() => clear, [])
  const bind = (tip: LoadTip): TipHandlers => ({
    onMouseEnter: () => {
      clear()
      if (pointedNow.current) point(tip)
      else timer.current = window.setTimeout(() => point(tip), TIP_DELAY_MS)
    },
    onMouseLeave: () => {
      clear()
      timer.current = window.setTimeout(() => point(null), TIP_LINGER_MS)
    },
    onFocus: (e) => {
      if (e.currentTarget.matches(':focus-visible')) setFocused(tip)
    },
    onBlur: () => setFocused((f) => (f === tip ? null : f)),
  })
  return { tip: pointed ?? focused, bind }
}

/** Everything the LOGIN group needs from the screen that owns the choice. */
export interface LoginProps {
  account: string | null
  accounts: string[]
  onAccount: (account: string | null) => void
  /** Make a new login; the screen selects it once it exists. */
  onCreate: (name: string) => Promise<void>
  /** The naming box is open, and owns the keyboard. */
  onNamingChange: (naming: boolean) => void
}

/**
 * THE CONFIRM STEP, and the only one. Selecting fills this bar; the button
 * here and the Enter key are the two ways to actually boot. It is a bar rather
 * than a dialog because it is also the thing that tells you WHAT you are about
 * to open.
 *
 * READ TOP TO BOTTOM: which project, how it opens, what to do. The verbs used
 * to share the name's line and the settings were squeezed into one row under
 * them, so FAVORITE, a red HIDE and LOAD were all asking for attention before
 * you had read what LOAD would start.
 */
export function LoadBar({
  target,
  favorite,
  selecting,
  now,
  catalog,
  onChoose,
  login,
  tip,
  bindTip,
  onFavorite,
  onHide,
  onLoad,
}: {
  target: { kind: 'browse' } | { kind: 'project'; project: ProjectOption } | null
  favorite: boolean
  selecting: boolean
  now: number
  catalog?: ModelCatalog
  onChoose: (path: string, agentId: string, model: string, worktree: boolean, rememberHarness: boolean) => void
  login: LoginProps
  tip: LoadTip | null
  bindTip: (tip: LoadTip) => TipHandlers
  onFavorite: () => void
  onHide: () => void
  onLoad: () => void
}) {
  const project = target?.kind === 'project' ? target.project : null
  const browse = target?.kind === 'browse'
  const help = helpLine({
    tip,
    selecting,
    works: project ? { git: project.git, worktree: project.worktree } : null,
  })
  return (
    <div className="drawer-detail d-load">
      <div className="d-head">
        <span className="d-name">{browse ? 'LOAD FOLDER' : project ? projectName(project.path).toUpperCase() : ''}</span>
        {project ? (
          <span className="d-sub">{conversationsLine(project.sessionCount, project.lastUsedMs, now)}</span>
        ) : null}
      </div>
      {browse ? (
        <span className="d-meta">Choose any folder on disk. It stays on the shelf once loaded.</span>
      ) : project ? (
        <PathLine className="d-meta" path={project.path} />
      ) : null}

      {target ? (
        <>
          <div className="d-open">
            <span className="d-open-k">OPENS WITH</span>
            {/* Said out loud, because a default and a remembered choice look
                the same on screen and are different claims. A folder not yet
                loaded has, by definition, nothing chosen. */}
            <span className="d-open-note">{opensWithNote(project ? project.remembered : false)}</span>
          </div>
          <div className="d-groups">
            {project ? <OpensWith project={project} onChoose={onChoose} catalog={catalog} bindTip={bindTip} /> : null}
            {/* LOAD FOLDER is loaded on the login chosen here too, so it keeps
                the group; its agent is not known until it is loaded. */}
            {browse || (project && loginApplies(project.agentId)) ? (
              <LoginGroup {...login} bindTip={bindTip} />
            ) : null}
          </div>
        </>
      ) : null}

      {/* ONE LINE, ALWAYS THERE. Fixed height, so the bar does not jump when
          it fills; the explained control's name leads in gold, so the line
          says what it is about before it says anything. */}
      <div className={`d-tip ${help.name ? '' : 'd-tip-quiet'}`} aria-live="polite">
        {help.name ? <b>{help.name}</b> : null}
        {help.text}
      </div>

      <div className="d-foot">
        <span className="d-acts">
          {/* THE DISCOVERABLE FAVORITE. The star on the cart is for the hand
              that already knows; this is how anyone finds out it exists. */}
          {project ? (
            <button type="button" className={`d-act d-fav ${favorite ? 'on' : ''}`} onClick={onFavorite}>
              ★ {favorite ? 'FAVORITED' : 'FAVORITE'}
              <span className="d-key">P</span>
            </button>
          ) : null}
          {/* HIDE FROM SHELF, in the plain style. Nothing is deleted - the
              folder and its conversations stay, and UNDO or HIDDEN puts it
              back - so it does not wear the colour that means you might lose
              something. */}
          {project ? (
            <button type="button" className="d-act" onClick={onHide} {...bindTip('hide')}>
              HIDE FROM SHELF
              <span className="d-key">DELETE</span>
            </button>
          ) : null}
        </span>
        <span className="d-acts">
          {/* NOTHING LOADS IN SELECTION MODE, and the button says so by being
              unavailable; the line above says why. */}
          <button type="button" className="d-act d-primary" disabled={selecting || !target} onClick={onLoad}>
            {browse ? 'CHOOSE FOLDER…' : 'LOAD CARTRIDGE'}
            {/* ENTER, not RET. The key is called Enter and is printed "return"
                on exactly one keyboard; "RET" is neither. */}
            <span className="d-key">ENTER</span>
          </button>
        </span>
      </div>
    </div>
  )
}

/**
 * WHAT THIS CARTRIDGE LOADS ON - agent, model and where it works, per project.
 *
 * Shown as the answer it already has rather than as an empty choice: every
 * cartridge is going to load on something, and the honest interface is one that
 * says what, next to the button that does it. Changing it here remembers the
 * change for this project. Cartridges without an override follow Config.
 *
 * LABEL ABOVE ITS BUTTONS. The groups used to run together on one line with
 * their labels inline, in the same outlined buttons as the sorts at the top of
 * the screen, so they read as more shelf filters rather than as "how this
 * project will open".
 *
 * The model list comes from the chosen agent, so switching agent switches the
 * models on offer - and AGENT DEFAULT stays first, because "whatever the agent
 * defaults to" is a real answer and not an absence of one.
 */
function OpensWith({
  project,
  onChoose,
  catalog,
  bindTip,
}: {
  project: ProjectOption
  onChoose: (path: string, agentId: string, model: string, worktree: boolean, rememberHarness: boolean) => void
  catalog?: ModelCatalog
  bindTip: (tip: LoadTip) => TipHandlers
}) {
  // The agent's OWN list when it has given one - Codex's catalogue as Codex
  // publishes it - and the adapter's aliases otherwise. See core/models.
  const models = modelChoices(catalog, project.agentId, getAdapter(project.agentId).models)
  // A model the current agent does not offer is one the OTHER agent did; it is
  // shown as AGENT DEFAULT rather than as a name this agent would not understand.
  const model = models.includes(project.model) ? project.model : 'auto'
  return (
    <>
      <div className="d-group">
        <span className="d-group-label">AGENT</span>
        <span className="d-row">
          {ADAPTERS.map((a) => (
            <button
              type="button"
              key={a.id}
              className={`shelf-btn ${a.id === project.agentId ? 'on' : ''}`}
              onClick={() => onChoose(project.path, a.id, a.id === project.agentId ? model : 'auto', project.worktree, true)}
            >
              {a.label}
            </button>
          ))}
        </span>
      </div>
      <div className="d-group">
        <span className="d-group-label">MODEL</span>
        <span className="d-row">
          {models.map((m) => (
            <button
              type="button"
              key={m}
              className={`shelf-btn ${m === model ? 'on' : ''}`}
              onClick={() => onChoose(project.path, project.agentId, m, project.worktree, true)}
            >
              {modelLabel(m)}
            </button>
          ))}
        </span>
      </div>
      {/* WORKS IN. Offered only where it can work: a folder that is not a
          repository has no worktrees, and a control that does nothing is
          worse than an absent one. See core/worktree. */}
      {project.git ? (
        <div className="d-group">
          <span className="d-group-label">WORKS IN</span>
          <span className="d-row">
            {[false, true].map((w) => (
              <button
                type="button"
                key={String(w)}
                className={`shelf-btn ${project.worktree === w ? 'on' : ''}`}
                onClick={() => onChoose(project.path, project.agentId, model, w, false)}
                {...bindTip(w ? 'separate-copy' : 'this-folder')}
              >
                {w ? 'SEPARATE COPY' : 'THIS FOLDER'}
              </button>
            ))}
          </span>
        </div>
      ) : null}
    </>
  )
}

/**
 * WHICH SIGN-IN THIS LOAD USES. It sat in the top row beside the sorts, where
 * its DEFAULT button read as a shelf category; it is a launch choice, so it is
 * here with the others. Chosen for this load only, unlike the three beside it.
 *
 * ALWAYS SHOWN for Claude Code, even with no named logins yet. It used to
 * appear only once a profile existed, and nothing in the app could make one -
 * so per-pane login was plumbed, tested, and invisible.
 */
function LoginGroup({
  account,
  accounts,
  onAccount,
  onCreate,
  onNamingChange,
  bindTip,
}: LoginProps & { bindTip: (tip: LoadTip) => TipHandlers }) {
  const [naming, setNamingState] = useState(false)
  const [newName, setNewName] = useState('')
  const nameOk = validProfileName(newName)
  const setNaming = (next: boolean) => {
    setNamingState(next)
    onNamingChange(next)
  }
  const create = async () => {
    if (!nameOk) return
    await onCreate(newName)
    setNewName('')
    setNaming(false)
  }
  // Gone while naming - the cursor moved to a Codex cartridge, say - the box
  // must not go on holding the screen's keyboard.
  useEffect(() => () => onNamingChange(false), [])
  const tip = bindTip('login')
  return (
    <div className="d-group">
      <span className="d-group-label">LOGIN</span>
      <span className="d-row">
        {/* NULL IS STANDARD, not the first profile. Null is the shared
            sign-in every pane ran on before profiles existed; the day a first
            profile is made must not silently move every later load onto it. */}
        <button
          type="button"
          className={`shelf-btn ${account === null ? 'on' : ''}`}
          onClick={() => onAccount(null)}
          {...tip}
        >
          {accountLabel(null)}
        </button>
        {accounts.map((a) => (
          <button
            type="button"
            key={a}
            className={`shelf-btn ${account === a ? 'on' : ''}`}
            onClick={() => onAccount(a)}
            {...tip}
          >
            {accountLabel(a)}
          </button>
        ))}
        {naming ? (
          <input
            className={`shelf-filter d-name-box${newName && !nameOk ? ' bad' : ''}`}
            placeholder="name (a-z 0-9 . - _)"
            value={newName}
            autoFocus
            onChange={(e) => setNewName(e.target.value.toLowerCase())}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void create() }
              else if (e.key === 'Escape') { e.preventDefault(); setNaming(false); setNewName('') }
              e.stopPropagation()
            }}
            onBlur={() => { if (!newName) setNaming(false) }}
          />
        ) : (
          <button type="button" className="shelf-btn" onClick={() => setNaming(true)} {...tip}>
            + NEW
          </button>
        )}
      </span>
    </div>
  )
}


/** The cartridge-load moment: brief and skippable, never in the way. */
export function CartridgeLoad({ label }: { label: string }) {
  return (
    <div className="map" style={{ alignItems: 'center', justifyContent: 'center', gap: 24 }}>
      <div className="ps2p" style={{ fontSize: 20, color: 'var(--hn-text)' }}>
        LOADING CARTRIDGE
      </div>
      <div className="drawer" style={{ padding: 0 }}>
        <div className="drawer-slot" style={{ justifyContent: 'center', minHeight: 150 }}>
          <Cartridge
            name={label.toUpperCase()}
            path={label}
            cursor
            onClick={() => {}}
            onHover={() => {}}
          />
        </div>
      </div>
      <div className="silk blink" style={{ fontSize: 14, color: 'var(--hn-selected)' }}>
        ● ● ●
      </div>
    </div>
  )
}

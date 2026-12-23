/**
 * THE LEDGER IS ONE ROW, at every pane width.
 *
 * It used to wrap: `.ledger-row` was `flex-wrap: wrap`, so once the title, the
 * port chips and the controls together were wider than the pane, the controls
 * (SUMMON, the zoom, EJECT) dropped onto a second line - and in a split every
 * ledger was three fixed rows. Nobody could tell when the second row would
 * appear, and the terminal started at a different height depending on it.
 *
 * Now things give way in a fixed order as the room runs out, one LEVEL at a
 * time, and the row never wraps:
 *
 *    0 FULL          everything; the subtitle truncates with an ellipsis
 *    1 NO_ABOUT      the subtitle (the conversation's name) goes
 *    2 PORTS_SHORT   port chips drop the tool name: FRONT 8889, not FRONT 8889 LADLE
 *    3 PORTS_MENU    the ports fold into one PORTS n ▾ menu button
 *    4 MODEL_SHORT   the model loses its effort: SONNET 5.5, not SONNET 5.5 · MED
 *    5 NO_MODEL      the model goes (the rail card's chip still says it)
 *    6 NO_TAGS       a feature's tags go (SUMMON's ALPHA)
 *    7 ACTIONS_SHORT a feature's controls and chip lose their long words: SUMMON, not
 *                  SUMMON CODEX; A · DEV → P23 · RND 1/2, not SUMMON A · DEV → P23 · BUILD · RND 1/2
 *    8 NO_ACTIONS    a feature's controls go entirely - unless they are KEPT
 *    9 NAME_SHORT    the pane's name truncates, never below its slot and a few letters
 *   10 ACTIONS_TINY  KEPT controls shrink to their glyphs (SEND ▶ -> ▶), never gone;
 *                  a feature's chip goes (the rail card and the quest log still say it)
 *   11 NO_PORTS      the PORTS menu goes (a paired pane at ~500px with ports needs it)
 *   12 NAME_SLOT     the name goes, and the SPLIT badge: the pane is its P-number
 *   13 PANE_MENU     the zoom and a feature's controls fold into ONE ▾ pane menu
 *                  (a feature's own menu, SUMMON's A ▾, folds into it too, so
 *                  there is never more than one)
 *   14 EJECT_SHORT   EJECT becomes ✕ (✕? when armed); still two presses
 *   15 EJECT_MENU    EJECT goes into the pane menu too: P-number and ▾, nothing else
 *
 * NOTHING CLIPS AT ANY WIDTH (owner, 2026-12-04). Levels 12-15 exist because
 * the zoom and EJECT never changed, and a quarter-stage pane was narrower than
 * they are: EJECT ran off the pane's edge. The last level needs MIN_PANE_PX of
 * pane, and the stage keeps every pane at least that wide (StageArea stacks
 * panes in one column below it; the window's minimum width keeps the stage
 * column there).
 *
 * KEPT: a feature marks controls that run something live (a paired pane's
 * SEND, STOP, DISMISS) with `data-ledger-keep`. Those are never hidden: level 8
 * frees nothing for them, so the name gives way first, then they go tiny.
 * Unkept controls (SUMMON, which starts nothing yet) go before the name does.
 *
 * The zoom and EJECT change last of all (levels 13-15). Nothing is ever drawn
 * narrower than its content: a control that does not fit is a level, not a
 * squeeze.
 *
 * Pure: the renderer measures what each piece is worth in pixels and asks
 * pickLevel which level to draw. A level that frees nothing (no ports, so 2
 * and 3 change nothing) is skipped because the lowest level that fits wins.
 */

export const LEDGER_LEVEL = {
  FULL: 0,
  NO_ABOUT: 1,
  PORTS_SHORT: 2,
  PORTS_MENU: 3,
  MODEL_SHORT: 4,
  NO_MODEL: 5,
  NO_TAGS: 6,
  ACTIONS_SHORT: 7,
  NO_ACTIONS: 8,
  NAME_SHORT: 9,
  ACTIONS_TINY: 10,
  NO_PORTS: 11,
  NAME_SLOT: 12,
  PANE_MENU: 13,
  EJECT_SHORT: 14,
  EJECT_MENU: 15,
} as const
export type LedgerLevel = (typeof LEDGER_LEVEL)[keyof typeof LEDGER_LEVEL]
export const MAX_LEDGER_LEVEL: LedgerLevel = LEDGER_LEVEL.EJECT_MENU

/**
 * The narrowest the subtitle is worth keeping. Below this it is an ellipsis
 * and a letter or two, which says nothing the hover does not say better.
 */
export const MIN_ABOUT_PX = 72

/**
 * The narrowest the title (slot and name) ever gets: `P22 PROJ…` still says
 * which pane this is. The stylesheet's min-width on a NAME_SHORT title is the
 * same number.
 */
export const MIN_TITLE_PX = 96

/** What a truncated name keeps beside the slot and badges: a few letters and the ellipsis. */
export const MIN_NAME_PX = 40

/**
 * The narrowest a pane may be drawn: its ledger at the last level (P-number and
 * the ▾ pane menu, with the ledger's own padding and frame) fits in this with
 * room to spare. StageArea never splits the stage into panes narrower than this.
 */
export const MIN_PANE_PX = 120

/**
 * HYSTERESIS. Giving way happens the moment the row would not fit; coming back
 * waits until there is this much to spare beyond what the fuller level needs.
 * Without it a pane resized across a boundary, or one whose status word or
 * port list nudges a few pixels, flips between two levels on every frame.
 */
export const LEDGER_HYSTERESIS_PX = 24

/** What the pieces of the row measure, in px. */
export interface LedgerPieces {
  /** What never changes with the level: a feature's chip, the zoom and EJECT, the gaps between. */
  base: number
  /** The slot and the name at full width (the subtitle and model are separate). */
  title: number
  /** Is there a subtitle at all? Worth MIN_ABOUT_PX at level 0, nothing after. */
  hasAbout: boolean
  /** The ports group as full chips, short chips, and the menu button. All 0 with no ports. */
  portsFull: number
  portsShort: number
  portsMenu: number
  /** The model line with its effort, and without. 0 when there is no model. */
  modelFull: number
  modelShort: number
  /**
   * A feature's controls, with the gap after them, in each form: with their
   * tags, without, with short words, as glyphs. All 0 with none.
   */
  actionsFull: number
  actionsNoTags: number
  actionsShort: number
  actionsTiny: number
  /** The controls are live and must never be hidden (`data-ledger-keep`). */
  actionsKeep: boolean
  /** A feature's chip (a summon's status), with the gap before it, full and short. 0 with none. */
  chipFull: number
  chipShort: number
  /** The title as its P-number alone (NAME_SLOT). Absent: never below MIN_TITLE_PX. */
  slot?: number
  /**
   * The title less the name: the slot, and the SPLIT badge on a pinned pane.
   * A truncated name keeps MIN_NAME_PX beside these, so `SPLIT P2` never
   * leaves the name a sliver of an ellipsis.
   */
  titleFixed?: number
  /** Of `base`: the zoom, with the gap after it. 0 or absent when the pane has none. */
  zoom?: number
  /** Of `base`: EJECT in full, and as ✕. 0 or absent when the pane has none. */
  ejectFull?: number
  ejectShort?: number
  /** The ▾ pane menu button, with the gap before it. */
  menu?: number
}

/** The width the row needs at every level, index = level. */
export function ledgerNeeds(p: LedgerPieces): number[] {
  const out: number[] = []
  for (let level = 0; level <= MAX_LEDGER_LEVEL; level++) out.push(needAt(p, level as LedgerLevel))
  return out
}

function needAt(p: LedgerPieces, level: LedgerLevel): number {
  const s = ledgerShows(level, p.actionsKeep)
  const title =
    s.name === 'full' ? p.title
    : s.name === 'slot' && p.slot !== undefined ? Math.min(p.title, p.slot)
    : Math.min(p.title, Math.max(MIN_TITLE_PX, (p.titleFixed ?? 0) + MIN_NAME_PX))
  const about = p.hasAbout && s.about ? MIN_ABOUT_PX : 0
  const ports = s.ports === 'full' ? p.portsFull : s.ports === 'short' ? p.portsShort : s.ports === 'menu' ? p.portsMenu : 0
  const model = s.model === 'full' ? p.modelFull : s.model === 'short' ? p.modelShort : 0
  // What folds into the pane menu stops costing the row; the menu button costs
  // it instead - only when there is something to fold.
  const zoom = p.zoom ?? 0
  const ejectFull = p.ejectFull ?? 0
  const foldable = zoom > 0 || ejectFull > 0 || p.actionsFull > 0
  const menu = s.menu && foldable ? (p.menu ?? 0) : 0
  const own =
    (s.zoom === 'menu' ? -zoom : 0) +
    (s.eject === 'short' ? (p.ejectShort ?? ejectFull) - ejectFull : s.eject === 'menu' ? -ejectFull : 0)
  const actions =
    s.actions === 'none' || s.actions === 'menu' ? 0
    : s.actions === 'tiny' ? p.actionsTiny
    : s.actions === 'short' ? p.actionsShort
    : s.tags ? p.actionsFull
    : p.actionsNoTags
  const chip = s.chip === 'full' ? p.chipFull : s.chip === 'short' ? p.chipShort : 0
  return p.base + own + menu + title + about + ports + model + actions + chip
}

/**
 * The level to draw in `available` px, given the one drawn now.
 *
 * Going DOWN the list (giving way) is immediate: the lowest level above the
 * current one that fits. Coming back UP to a fuller level needs that level to
 * fit with LEDGER_HYSTERESIS_PX to spare. If nothing fits, the first level
 * that needs as little as the last.
 */
export function pickLevel(
  needs: readonly number[],
  available: number,
  current: LedgerLevel,
  hysteresis = LEDGER_HYSTERESIS_PX,
): LedgerLevel {
  const last = needs.length - 1
  for (let level = 0; level <= last; level++) {
    const slack = level < current ? hysteresis : 0
    if (needs[level]! + slack <= available) return level as LedgerLevel
  }
  // Nothing fits: the fewest changes that reach the smallest need, so a level
  // that frees nothing (tiny forms with no kept controls) is not drawn for show.
  const least = needs[last]!
  return needs.findIndex((n) => n === least) as LedgerLevel
}

/** What a level draws, read by the renderer. `keep`: the feature's controls are live (see above). */
export function ledgerShows(level: LedgerLevel, keep = false): {
  about: boolean
  ports: 'full' | 'short' | 'menu' | 'none'
  model: 'full' | 'short' | 'none'
  tags: boolean
  actions: 'full' | 'short' | 'none' | 'tiny' | 'menu'
  name: 'full' | 'short' | 'slot'
  chip: 'full' | 'short' | 'none'
  /** Is the ▾ pane menu drawn? */
  menu: boolean
  zoom: 'row' | 'menu'
  eject: 'full' | 'short' | 'menu'
} {
  const menu = level >= LEDGER_LEVEL.PANE_MENU
  return {
    about: level < LEDGER_LEVEL.NO_ABOUT,
    ports:
      level < LEDGER_LEVEL.PORTS_SHORT ? 'full'
      : level < LEDGER_LEVEL.PORTS_MENU ? 'short'
      : level < LEDGER_LEVEL.NO_PORTS ? 'menu'
      : 'none',
    model: level < LEDGER_LEVEL.MODEL_SHORT ? 'full' : level < LEDGER_LEVEL.NO_MODEL ? 'short' : 'none',
    tags: level < LEDGER_LEVEL.NO_TAGS,
    actions:
      level < LEDGER_LEVEL.ACTIONS_SHORT ? 'full'
      : level < LEDGER_LEVEL.NO_ACTIONS ? 'short'
      : !keep ? 'none'
      : level < LEDGER_LEVEL.ACTIONS_TINY ? 'short'
      : !menu ? 'tiny'
      : 'menu',
    name: level < LEDGER_LEVEL.NAME_SHORT ? 'full' : level < LEDGER_LEVEL.NAME_SLOT ? 'short' : 'slot',
    chip: level < LEDGER_LEVEL.ACTIONS_SHORT ? 'full' : level < LEDGER_LEVEL.ACTIONS_TINY ? 'short' : 'none',
    menu,
    zoom: menu ? 'menu' : 'row',
    eject: level < LEDGER_LEVEL.EJECT_SHORT ? 'full' : level < LEDGER_LEVEL.EJECT_MENU ? 'short' : 'menu',
  }
}

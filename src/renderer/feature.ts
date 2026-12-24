/**
 * WHAT A FEATURE MAY PUT ON THE BOARD. A feature is a hook, called once per render
 * with what the board is showing, answering with the pieces it wants drawn. Every
 * piece is optional, and with no features the board draws exactly as itself.
 *
 * The list of features never changes while the app runs, so calling their hooks in
 * a loop keeps React's rules.
 */

import { createElement, type ReactNode } from 'react'
import type { PaneGroup, RailSection } from '@core/groups'
import type { QuestPick } from '@core/quests'
import type { AppSnapshot } from '@shared/ipc'
import type { Mercenary, Session } from '@shared/types'
import type { MercReport } from '@shared/ipc'
import { breaks } from './breaker'
import { Part, type PartProps } from './components/Part'
import { rlog } from './log'
import { FeatureStopped, errorForLog, isStopped } from './stopped'

export interface FeatureView {
  snap: AppSnapshot
  /** The session on stage, if it is one. */
  activeSession: Session | null
}

/** A group as the rail draws it: bracketed by the class, labelled by the tag. */
export interface RailGroup extends PaneGroup {
  className: string
  tag: string
}

/** What the rail tells a section header when it draws it. */
export interface SectionHeaderCtx {
  /** The status a pane's card shows (helpers and STANDBY included), for roll-ups. */
  statusOf(paneId: string): string | undefined
  /** Drawn in NEEDS YOU at the top of the list, not in its usual place (core/partyList). */
  pulled?(paneId: string): boolean
  /** Its mercs at work right now: the number on its card's merc counter (core/subagents mercTally `out`). */
  atWork?(paneId: string): number
  /** The card's own merc mark, for a count of mercs at work drawn anywhere else. */
  mercMark?: ReactNode
}

/**
 * A section of the rail, with the header the feature draws over it. A function
 * is handed what only the rail knows, such as what each card is showing.
 */
export interface RailSectionUi extends RailSection {
  header: ReactNode | ((ctx: SectionHeaderCtx) => ReactNode)
  /**
   * Drawn under the header while the section has no cards at all (a group made
   * empty on purpose). The rail makes it a drop target for the section.
   */
  placeholder?: ReactNode
}

/**
 * PICKING OUT SEVERAL CARDS on the rail, so they can be moved as one. A feature
 * owns the selection (the first that offers one); the rail only reports clicks,
 * draws what is picked, and carries the picked cards in a drag. Without one, a
 * ⌘-click is an ordinary click and nothing on the rail is ever selected.
 */
export interface RailSelection {
  has(paneId: string): boolean
  /**
   * A card was clicked, with the cards in the order the rail shows them. True when
   * the selection took the click (⌘ or ⇧), so the pane is not opened; a plain
   * click answers false and opens it as ever.
   */
  click(paneId: string, mods: { toggle: boolean; range: boolean }, order: readonly string[]): boolean
  /** What a drag that starts on this card carries: the whole selection when it is in one. */
  carried(paneId: string): readonly string[]
}

/** A strip over the top of the rail while a card is dragged, which does something with what is dropped on it. */
export interface RailDropStrip {
  label: string
  onDrop(paneIds: readonly string[]): void
}

export interface HudStat {
  key: string
  label: string
  /** A count (zero-padded, 07) or a reading drawn as given (OK). */
  value: number | string
  className?: string
  /** What the tile says when you point at it. */
  title?: string
  /** Its place among the counts, after PARTY and MERCS; lower first. Default 50. */
  order?: number
  /** Makes the tile a button. */
  onClick?(): void
  /** The tile's button is holding something open (aria-expanded). */
  pressed?: boolean
  /** Drawn under the tile, anchored to it: a panel the tile opened. */
  panel?: ReactNode
}

/**
 * A CAMP: mercs hired from somewhere other than the pane's own agent, listed
 * under the pane in the quest log beside its own. The host draws the camp's
 * header and its cards exactly as it draws its own mercs, so the two never
 * look like two features.
 */
export interface QuestCamp {
  key: string
  /** What these mercs are, e.g. CODEX MERCS. */
  title: string
  /** The agent they run, by adapter id: its mark leads each of their rows. */
  agentId?: string
  mercs: Mercenary[]
  /** They run on when their pane closes: EJECT does not say it stops them. */
  outlives?: boolean
  /** A merc's state in words, where the host's words do not fit (STALLED). */
  word?(m: Mercenary): string | null
  /** It stopped without finishing: listed under NEEDS ATTENTION, and kept under the ACTIVE mode. */
  stalled?(m: Mercenary): boolean
  /**
   * The quest log listed these rows while their pane was the one it followed,
   * and then moved on: the owner has seen them. A camp whose NEEDS ATTENTION
   * is news rather than a fault (a shell a restart stopped) moves them on.
   */
  seen?(mercs: Mercenary[]): void
  /**
   * MAY CLEAR TAKE THIS ROW: the camp's handler's own rule, where
   * "not running" is not enough (a job awaiting input is drawn `left`). The
   * hover's count, the picks sent and so the handler all go by it. Absent:
   * every row that is not running.
   */
  clearable?(m: Mercenary): boolean
  /** Does this row wait for the owner's answer? Absent: one that is not at work and not clearable does. */
  open?(m: Mercenary): boolean
  /** A line under a working merc: what it is doing. */
  peek?(m: Mercenary): string | null
  /**
   * THE HOVER ON A ROW'S TIME, where the camp knows better what that time is:
   * an end only when its record proves it, otherwise a labelled
   * last write or last look. Absent or undefined: the host's (endTitle).
   */
  timeTitle?(m: Mercenary): string | undefined
  /** `look` false: read without it counting as the owner looking (a pending panel's refresh off screen). */
  report(m: Mercenary, look?: boolean): Promise<MercReport | null>
  reveal?(m: Mercenary): void
  /** The opened report's first line, where agent · type · model does not fit. */
  facts?(m: Mercenary): string | null
  /**
   * Counted in the pane's legend and head count, and offered there as a
   * filter. Default true: those count agent work, and a camp of commands is not.
   */
  counts?: boolean
  /** For a camp of commands: whether a running one keeps its pane at work. See core/subagents MercList.holds. */
  holds?: (m: Mercenary) => boolean
  /** Its rows are commands, not agents, and are drawn in their own shape. See UtilityRows. */
  utility?: UtilityRows
  /**
   * How many of this kind the pane has had in all, when that is more than the
   * rows listed (a camp that lists only recent rows). `complete` false: the
   * read of its history is not finished, and the legend says RECORDED, not IN ALL.
   */
  total?: { count: number; complete: boolean }
}

/**
 * A ROW FOR A COMMAND, NOT A QUEST. A background shell has no model, no tokens
 * and no answer, only output and an exit status, and drawn as a quest it read
 * as an agent's assignment. So its row has a shape of its own: its mark, a
 * small tag word, its state and age on the first line; what it is for on the
 * second, in the terminal's face, cut to one line; and why it stopped, when it
 * did. The opened panel is the report's, with its own words.
 */
export interface UtilityRows {
  /** In the gutter, where an agent's mark goes. */
  mark(m: Mercenary): ReactNode
  /** The bordered word that opens the row: SHELL (or per row: MONITOR). */
  tag: string | ((m: Mercenary) => string)
  /** The button that opens the panel: OUTPUT. */
  action: string
  /** A third line, in the danger colour: why it is not running. */
  why?(m: Mercenary): string | null
  /** The panel's words for the report's ASKED, ANSWERED, WHOLE PROMPT, SHOW RECORD, and an empty answer. */
  labels: { asked: string; answered: string; whole: string; reveal: string; none: string }
}

export interface FeatureUi {
  groups?: RailGroup[]
  /** A row on this pane's rail card. */
  railRow?(paneId: string): ReactNode
  /** Something the rail's search box should find this pane by. */
  searchTerm?(paneId: string): string | null
  /**
   * What this pane is working on now, in a few words, when a feature knows.
   * Drawn where the agent's own title would be (the card's bottom row, the
   * stage header); the first feature with an answer wins.
   */
  paneTopic?(paneId: string): string | null
  /** Sections of the rail. A pane stays in the first that names it. */
  railSections?: RailSectionUi[]
  /** Under the rail's head. */
  railBanner?: ReactNode
  /** A control on this pane's rail card. */
  cardAction?(paneId: string): ReactNode
  /** Cards were dragged into a section, or out of them all. */
  onDropInto?(paneIds: readonly string[], sectionId: string | null): void
  /** In the rail's head, beside its title. */
  railHead?: ReactNode
  /** Under the rail's list, above the dock. */
  railFoot?: ReactNode
  /** See RailSelection. The first feature with one owns the rail's selection. */
  railSelection?: RailSelection
  /** See RailDropStrip. The first feature with one has it. */
  railDropStrip?: RailDropStrip
  /** Beside this pane's title on stage. */
  stageChip?(paneId: string): ReactNode
  /** Controls for the pane on stage. */
  stageActions?: ReactNode
  /** Above the quest log. */
  questCards?: ReactNode
  /** Camps of hired mercs under this pane in the quest log. */
  questCamps?(paneId: string): QuestCamp[]
  /**
   * This feature's rows in one of the board's own windows, for work no pane on
   * the board owns: `orphanId` is core/quests ORPHAN_DETACHED or ORPHAN_UNKNOWN.
   * CLEAR in that window calls onClearQuests with the same id.
   */
  questOrphanCamps?(orphanId: string): QuestCamp[]
  /**
   * Something about this pane that is not a merc but needs you (browsers it left
   * running), drawn first under its NEEDS ATTENTION in the quest log. Null for
   * nothing; a pane with an answer is listed even with no quests.
   */
  questAttention?(paneId: string): ReactNode
  /** What panes no longer on the board left running, each with the label it left under: it joins that pane's own box and card. */
  questGone?(): Array<{ label: string; node: ReactNode }>
  /** How many things questAttention draws there: counted with the pane's quests that need you, so no heading, card or tile leaves them out. */
  questAttentionCount?(paneId: string): number
  /** At the far end of the pane's status row on its card, before the merc counter (a running shell). */
  cardChip?(paneId: string): ReactNode
  /**
   * A warning about this pane (open files climbing), drawn on its card in
   * place of the preview line while there is one, so the card never grows.
   */
  cardAlert?(paneId: string): ReactNode
  /**
   * A line for this pane's card tooltip: something worth knowing that is not
   * worth a mark on the card (a cache kept warm). Every feature's line is shown.
   */
  cardNote?(paneId: string): string | null
  /**
   * Lines in the band under the focused card, before its "N done" line.
   * `show` points the quest log at a row, as a merc's line in the band does.
   */
  bandLines?(paneId: string, show: (m: Mercenary) => void): ReactNode
  /**
   * CLEAR in the quest log, for these panes. `picks` (core/quests QuestPick)
   * are the exact rows it takes, each on the attempt it was drawn at: a
   * feature sweeps only its own camps' picks, and nothing a filter hid.
   */
  onClearQuests?(paneIds: string[], picks?: QuestPick[]): void
  /** Over the board. */
  overlay?: ReactNode
  /**
   * The overlay stopped and is not drawn any more: close it for good, wherever
   * that is kept. With none, a note over the stage offers to reload it.
   */
  overlayStopped?(): void
  hudStats?: HudStat[]
  /** A key pressed anywhere. */
  onKey?(e: KeyboardEvent): void
  /** This feature's shortcuts for CONFIG's KEYBOARD SHORTCUTS list, as [keys, word] (['⇧⌘F', 'CHATS']). */
  keyHints?: ReadonlyArray<readonly [string, string]>
  /**
   * A button on a CONFIG row this feature owns (a sound's TEST), by setting key.
   * The row's own key (T) presses it too.
   */
  configAction?(settingKey: string): ConfigAction | null
}

/** A button on a CONFIG row. See FeatureUi.configAction. */
export interface ConfigAction {
  label: string
  run(): void
}

export interface RendererFeature {
  key: string
  /** What the person calls it, when that is not its key: said if it stops. */
  label?: string
  useFeature(view: FeatureView): FeatureUi
}

/** Everything the features in this build want drawn, as one. */
export function useFeatures(list: readonly RendererFeature[], view: FeatureView) {
  return mergeFeatureUis(list.map((f) => {
    try {
      if (import.meta.env.MODE === 'breaktest' && breaks(`feature:${f.key}`)) throw new Error('broken on purpose')
      return { key: f.key, label: f.label, ui: f.useFeature(view) }
    } catch (e) {
      // Not passed over here: its hooks were half called, and React counts them. The board is opened again without it (WindowGuard).
      throw new FeatureStopped(f.key, f.label ?? f.key.toUpperCase(), e)
    }
  }))
}

/** Failures already logged: these are asked many times a second. */
const said = new Set<string>()

export function mergeFeatureUis(all: ReadonlyArray<{ key: string; label?: string | undefined; ui: FeatureUi }>) {
  /** Ask one feature something. If that fails it has no answer, the others still do, and the log hears it once. */
  const ask = <T,>(key: string, slot: string, none: T, f: () => T): T => {
    try {
      return f()
    } catch (e) {
      if (!said.has(`${key}.${slot}`)) {
        said.add(`${key}.${slot}`)
        rlog.error('part-stopped', { part: `${key}.${slot}`, ...errorForLog(e) })
      }
      return none
    }
  }
  /** Each feature's functions, made safe to ask. What they draw has a Part round it (pieces). */
  const uis = all.map(({ key, label, ui }) => ({
    key,
    what: label ?? key.toUpperCase(),
    ui: Object.fromEntries(Object.entries(ui).map(([slot, v]) =>
      [slot, typeof v === 'function' ? (...a: unknown[]) => ask(key, slot, undefined, () => (v as (...x: unknown[]) => unknown)(...a)) : v])) as FeatureUi,
  }))
  /** Each feature's piece under its own key, or nothing at all when none has one. */
  const pieces = (slot: string, pick: (ui: FeatureUi) => ReactNode, as: PartProps['as'] = 'bit'): ReactNode => {
    const drawn = uis.flatMap(({ key, what, ui }) => {
      const node = pick(ui)
      return node === null || node === undefined || node === false ? [] : [createElement(Part, { key, name: `${key}.${slot}`, what, ...(slot === 'overlay' && ui.overlayStopped ? { as: 'screen' as const, onStopped: ui.overlayStopped } : { as }) }, node)]
    })
    return drawn.length > 0 ? drawn : undefined
  }
  return {
    groups: uis.flatMap(({ ui }) => ui.groups ?? []),
    railRow: (id: string) => pieces('railRow', (ui) => ui.railRow?.(id)),
    railSections: uis.flatMap(({ ui }) => ui.railSections ?? []),
    railBanner: pieces('railBanner', (ui) => ui.railBanner),
    cardAction: (id: string) => pieces('cardAction', (ui) => ui.cardAction?.(id)),
    onDropInto: (ids: readonly string[], section: string | null): void => { for (const { ui } of uis) ui.onDropInto?.(ids, section) },
    railHead: pieces('railHead', (ui) => ui.railHead),
    railFoot: pieces('railFoot', (ui) => ui.railFoot),
    railSelection: uis.find(({ ui }) => ui.railSelection)?.ui.railSelection,
    railDropStrip: uis.find(({ ui }) => ui.railDropStrip)?.ui.railDropStrip,
    searchTerm: (id: string): string | null =>
      uis.map(({ ui }) => ui.searchTerm?.(id)).filter(Boolean).join(' ') || null,
    paneTopic: (id: string): string | null => {
      for (const { ui } of uis) {
        const t = ui.paneTopic?.(id)
        if (t) return t
      }
      return null
    },
    stageChip: (id: string) => pieces('stageChip', (ui) => ui.stageChip?.(id)),
    cardChip: (id: string) => pieces('cardChip', (ui) => ui.cardChip?.(id)),
    cardAlert: (id: string) => pieces('cardAlert', (ui) => ui.cardAlert?.(id)),
    cardNote: (id: string): string | null =>
      uis.map(({ ui }) => ui.cardNote?.(id)).filter(Boolean).join('\n') || null,
    bandLines: (id: string, show: (m: Mercenary) => void) => pieces('bandLines', (ui) => ui.bandLines?.(id, show)),
    stageActions: pieces('stageActions', (ui) => ui.stageActions),
    questCards: pieces('questCards', (ui) => ui.questCards, 'block'),
    questCamps: (id: string): QuestCamp[] => uis.flatMap(({ ui }) => ui.questCamps?.(id) ?? []),
    questOrphanCamps: (id: string): QuestCamp[] => uis.flatMap(({ ui }) => ui.questOrphanCamps?.(id) ?? []),
    questAttention: (id: string) => pieces('questAttention', (ui) => ui.questAttention?.(id)),
    questGone: (): Array<{ label: string; node: ReactNode }> => uis.flatMap(({ ui }) => ui.questGone?.() ?? []),
    questAttentionCount: (id: string): number => uis.reduce((n, { ui }) => n + (ui.questAttentionCount?.(id) ?? 0), 0),
    onClearQuests: (ids: string[], picks?: QuestPick[]): void => { for (const { ui } of uis) ui.onClearQuests?.(ids, picks) },
    overlay: pieces('overlay', (ui) => ui.overlay, 'gone'),
    /** Is one of them really over the board? One that stopped is not, though its feature thinks so. */
    overlayUp: uis.some(({ key, ui }) => !!ui.overlay && !isStopped(`${key}.overlay`)),
    hudStats: uis.flatMap(({ ui }) => ui.hudStats ?? []),
    onKey: (e: KeyboardEvent): void => { for (const { ui } of uis) ui.onKey?.(e) },
    keyHints: uis.flatMap(({ ui }) => ui.keyHints ?? []),
    configAction: (key: string): ConfigAction | null => {
      for (const { ui } of uis) {
        const a = ui.configAction?.(key)
        if (a) return a
      }
      return null
    },
  }
}

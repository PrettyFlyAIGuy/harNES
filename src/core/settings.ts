import { ALL_ARCHETYPES, MODEL_FAMILIES, type ClassMode } from './archetypes'
import { cleanTerminalFont, DEFAULT_TERMINAL_FONT, TERMINAL_FACES, type TerminalFontSetting } from './theme'
import { DEFAULT_EQUIPPED } from './spells'
import { AWAKE_MODES, type AwakeMode } from './awake'
import { RESTORE_MODES, type RestoreMode } from './standby'
export type { AwakeMode, RestoreMode }

/**
 * User settings.
 *
 * Kept in core and pure, so the rules about what a setting may be live in one
 * place and can be tested without an app. Main owns the values and persists them
 * with the layout; the renderer only ever reads them off the snapshot.
 *
 * The bar for adding one: a setting has to answer a question two reasonable
 * people would answer differently. Anything with one right answer should just BE
 * that answer - a preference nobody changes is a decision nobody made.
 */

/**
 * How much of the party's hired help the rail unrolls.
 *
 *   all     every session shows every mercenary
 *   active  only the focused session does, capped - the default
 *   none    no bands at all
 *
 * THREE STATES, not a boolean plus a hidden rule. This used to be
 * `showMercsInParty: boolean` whose "on" secretly meant "for the focused session
 * only" - so the rail had a mode nobody had named, and the column control that
 * offered ALL and NONE could not express the state the app actually shipped in.
 * Worse, NONE could not switch it off: the focus rule lived below the control
 * and kept the focused band open regardless, which is a toggle that visibly
 * fails to do the one thing it says.
 *
 * `showMercsInParty: false` and `none` were always the same setting written
 * twice, so they are now one.
 */
export type BandMode = 'all' | 'active' | 'none'

export const BAND_MODES: BandMode[] = ['all', 'active', 'none']

/**
 * The quest log has only TWO states, not three: ACTIVE, the quests still
 * running, and ALL, finished ones included - both for the console on stage.
 * See questGroups.
 *
 * NONE belongs to the party because the band is an ornament on a card that
 * remains: switching it off still leaves you the session. The quest log IS its
 * contents, so a NONE there is not a filter at all - it is "close this rail",
 * which is a different kind of decision and already lives in CONFIG as
 * `showQuestRail`. Offering it as a third filter put a destructive option one
 * click from a routine one and made the two rails look like they answered the
 * same question when they do not.
 */
export type QuestMode = 'all' | 'active'

export const QUEST_MODES: QuestMode[] = ['all', 'active']

/** How the party list draws its panes, NEEDS YOU included. See core/partyList. */
export type PartyDensity = 'cards' | 'compact'
export const PARTY_DENSITIES: readonly PartyDensity[] = ['cards', 'compact']


/**
 * Which model a loaded console runs.
 *
 * This is a PARTY setting as much as a model one, and that is why it is here
 * rather than buried in the launch code. CLASS = MODEL: the model picks the
 * family and the session id picks the variant inside it, so leaving the model to
 * whatever the CLI defaults to means the party composition is decided for you.
 * Someone who wants a board of warriors, or who simply does not want another
 * cleric, currently has no way to say so.
 *
 * AUTO is the default and means "whatever Claude Code would have chosen" - no
 * flag is passed at all. That matters: hardcoding today's default would freeze
 * this app's idea of it, and the CLI's default is not ours to own.
 */
/**
 * A PLAIN STRING, for the same reason `loadAgent` is one.
 *
 * It used to be a union of Anthropic model names, which was correct while there
 * was one agent and became a silent bug the moment there were two: CONFIG
 * offered the selected agent's models, and cleanSettings rejected every one it
 * had not been told about and reverted to AUTO. A picker whose choices do not
 * survive being chosen is worse than a picker with fewer choices.
 *
 * The list of valid models belongs to whichever adapter is selected, and core
 * cannot see the adapter registry - it is pure and the registry reads files. So
 * core validates the SHAPE and the adapter decides the meaning.
 */
export type LoadModel = string

/** AUTO is not a model. It means "pass no model flag and let the agent decide". */
export const AUTO_MODEL = 'auto'

/** What sends a macOS banner: HELP and FAILED, those and DONE, or nothing. */
export type NotifyMode = 'urgent' | 'done' | 'off'
export const NOTIFY_MODES: readonly NotifyMode[] = ['urgent', 'done', 'off']

export type BarFill = 'tint' | 'blue' | 'black'
export const BAR_FILLS: readonly BarFill[] = ['tint', 'blue', 'black']

export interface Settings {
  /** How much of the party's hired help the rail unrolls. */
  bandMode: BandMode
  /** How many mercenary rows before the band collapses to "+n more". */
  mercBandCap: number
  /**
   * NOT USED IN N DAYS, chosen in the party rail's VIEW menu: the count on
   * VIEW and the menu's age row both read it. A
   * whole number, 1 or more. The only part of the rail's view that is saved;
   * the order and the ticks reset on restart, as FIND does.
   */
  unusedDays: number
  /**
   * Battle animations - the attack lunge, the merc moves, and the needs-you
   * jump. Postures are NOT motion and always show, which is what keeps the
   * needs-you signal intact when this is off.
   */
  animations: boolean
  /**
   * Whether the party carries weapons. ON draws the armed cels; OFF draws the
   * original unarmed set, every pose and animation included. Dead and stone
   * are unarmed either way. A look, not a signal: nothing reads from it.
   */
  weapons: boolean
  /**
   * How the party comes back on launch.
   *
   *   demand  every card comes back; each console starts when you open it
   *   all     every console starts at launch
   *   off     the board starts empty
   *
   * THREE STATES, replacing `restoreOnLaunch: boolean`. Whether to restore and
   * how much of it to start are one question with three answers, not a toggle
   * plus a second toggle that only means something while the first is on. See
   * core/standby for why ON DEMAND is the default.
   */
  restoreMode: RestoreMode
  /**
   * How much of the board's work the quest log lists.
   *
   * RETIRED: the quest log always shows what is at work and what
   * needs you. Still read and kept, so an older settings file loads unchanged;
   * nothing offers it.
   *
   * Whether the rail exists at all is `showQuestRail`, deliberately kept apart:
   * see QuestMode.
   */
  questMode: QuestMode
  /**
   * How the party list draws its panes, NEEDS YOU included: FULL ('cards'), every pane a
   * full card, or COMPACT, every pane the three-line compact card (sprite,
   * name, status and counts, last line; no model chip, CTX bar or helper
   * band). One size for the whole list. Set from the FULL | COMPACT
   * switch under FIND. A board saved under ROWS, the size COMPACT replaced,
   * opens COMPACT. See core/partyList.
   */
  partyDensity: PartyDensity
  /** Show the quest rail at all. Closing a rail is not a filter. */
  showQuestRail: boolean
  /** Show the party rail at all. Hidden, a tab on the left edge brings it back. */
  showPartyRail: boolean
  /** Hold the Mac out of idle sleep: while agents work, always, or never. See core/awake. */
  stayAwake: AwakeMode
  /**
   * The model a loaded console runs, which is also what picks its class.
   * AUTO passes no flag and lets the agent decide.
   */
  loadModel: LoadModel
  /**
   * DEFAULT MODEL, KEPT PER AGENT. `loadModel` is the one the selected agent
   * starts on; this remembers each agent's own, so switching DEFAULT AGENT
   * brings back that agent's model instead of carrying a model id the new
   * agent has never heard of. Written by applySetting, never shown as a row.
   */
  loadModels: Record<string, LoadModel>
  /**
   * Which agent a loaded console runs.
   *
   * A PLAIN STRING, deliberately. core/ is pure - no filesystem, no Electron -
   * and the agent registry is not, because adapters read session files. Validating
   * against the live list here would drag that dependency into the one layer that
   * has stayed clean, and would also mean a fork could not add an agent without
   * editing core. An id nothing recognises resolves to the flagship where it is
   * used, which is the same answer with none of the coupling.
   */
  loadAgent: string
  /**
   * DEFAULT AGENT was set by hand. Until it is, a Mac with only the other agent
   * installed starts that one (main/startCheck defaultLaunch).
   */
  agentChosen: boolean
  /**
   * THE START COMMANDS: what harNES runs to start Claude Code and Codex, typed
   * as a command line with your own flags (`claude --dangerously-skip-permissions`).
   * harNES adds what it needs and wins where the two collide. See
   * core/startCommand. The binary alone is today's behaviour.
   */
  claudeStart: string
  codexStart: string
  /** EJECT asks once more, naming why, when the pane is still working. See core/eject. */
  confirmCloseWorking: boolean
  /**
   * Tell the system when a pane needs you and you are looking elsewhere.
   *
   * The board already says everything; this is the one channel allowed to
   * reach past it, and only for a pane you cannot currently see that is
   * blocked on a question or has failed. See core/hud shouldAlert for why
   * a finished turn is not on that list.
   */
  notifyNeedsYou: NotifyMode
  /**
   * Terminal type size, in px. THE STAGE ONLY.
   *
   * The chrome around it is a fixed pixel design - the rail's type sits on a
   * grid and scaling it would break the layout it was measured for - while the
   * terminal is somebody else's output being read for minutes at a time. They
   * are different jobs and only one of them is a reading surface, so only one
   * of them zooms.
   */
  terminalFontSize: number
  /**
   * Ids of the spells on the fast bar, in order. See EQUIP_SLOTS.
   *
   * Lives in settings rather than in the spellbook because it is a preference
   * about the interface, not a property of a spell - the same book can be worn
   * differently.
   */
  equipped: string[]
  /** Show the spell bar, inside the pane you are viewing. */
  showSpellBar: boolean
  /**
   * Cartridges held at the front of the tray, by absolute path.
   *
   * PATHS, not slugs: the slug is a lossy encoding of the path and two different
   * directories can produce the same one. A pin that followed the wrong project
   * home would be worse than no pin.
   *
   * Not in SETTING_SPECS - there is nothing to choose in CONFIG. It is a
   * setting because it is a preference that has to outlive the window, and the
   * place you set it is the tray itself.
   */
  pinnedProjects: string[]
  /**
   * Cartridges taken off the shelf, by path.
   *
   * A SETTING for the same reason pinnedProjects is one: it is a preference
   * that has to outlive the window, and the place you set it is the tray. Not
   * in SETTING_SPECS - there is nothing to cycle, and a list of forty paths is
   * not a row in CONFIG. See core/projects hideProjects for why hiding rather
   * than deleting is the whole point.
   */
  hiddenProjects: string[]
  /**
   * The classes allowed in the party, by archetype id.
   *
   * AN ALLOW-LIST, and empty means ALL of them - so a settings file written
   * before this existed, and a fresh install, both mean "the whole cast"
   * without anyone having to enumerate it. A deny-list would have had the
   * opposite default and would have needed migrating the day another body
   * shipped.
   *
   * Not in SETTING_SPECS as a value to cycle: twelve classes is a screen, not a
   * row. CONFIG opens it.
   */
  roster: string[]
  /**
   * Whether the model narrows which class a session draws.
   *
   * `family` keeps CLASS = MODEL. `roster` draws from every class allowed,
   * whatever is running - variety instead of a signal, which is the right trade
   * for a board where one model does all the work. Set on the roster screen,
   * beside the classes it governs.
   */
  classMode: ClassMode
  /**
   * Which classes each model family may draw, when assigning BY MODEL.
   *
   * A family with no entry keeps its native classes, so the default is the
   * hardcoded mapping this replaced - and switching every family to the same
   * three classes is how you get a board of nothing but mages.
   */
  familyRoster: Record<string, string[]>
  /**
   * The face the terminal renders in.
   *
   * IN SETTINGS, not beside them. It lived as its own top-level value with its
   * own IPC message because it began as a two-state toggle in the footer - and
   * the moment it became a list of faces it was a preference like every other
   * one, which is to say something CONFIG has to be able to show.
   */
  terminalFace: TerminalFontSetting
  /**
   * The fill behind the two control windows - the ledger strip under a pane's
   * title and the spell bar along its foot. Set TOGETHER, because they are the
   * same kind of thing and a screen where they differed would read as two
   * apps. `tint` lifts them a shade off the terminal so they stop blending in;
   * `blue` is the palette's panel fill - the FF1 command window as the NES
   * drew it; `black` is the terminal's own ground, for a screen that wants no
   * furniture at all.
   */
  barFill: BarFill
  /**
   * Lines of history each terminal keeps, off-stage ones included. The largest
   * part of the window's memory on a big board that is your choice to make: less
   * means less to scroll back through, and nothing else changes.
   */
  scrollback: string
  /**
   * WHAT FEATURES KEEP HERE, unread by the host, so a build without a feature
   * leaves its settings alone. Anything in a saved file the host does not know
   * lands here: a key from an older build is not lost, and a feature removed and
   * added back finds its choices where it left them. See SettingContribution.
   */
  features: Record<string, unknown>
}

export const SCROLLBACK_CHOICES = ['1000', '2000', '5000', '10000', '50000'] as const
export const DEFAULT_SCROLLBACK = 10_000

export const DEFAULT_SETTINGS: Settings = {
  scrollback: String(DEFAULT_SCROLLBACK),
  // ACTIVE BY DEFAULT: the pane you are on lists its
  // running mercs under its card. The quest log lists them too, and the card
  // changes height when the selection moves: known, and wanted all the same.
  // Saved boards keep what they chose.
  bandMode: 'active',
  mercBandCap: 4,
  unusedDays: 7,
  animations: true,
  weapons: true,
  restoreMode: 'demand',
  questMode: 'active',
  partyDensity: 'cards',
  stayAwake: 'working',
  showQuestRail: true,
  showPartyRail: true,
  loadModel: 'auto',
  loadModels: {},
  loadAgent: 'claude',
  agentChosen: false,
  claudeStart: 'claude',
  codexStart: 'codex',
  confirmCloseWorking: true,
  notifyNeedsYou: 'urgent',
  terminalFontSize: 13,
  equipped: DEFAULT_EQUIPPED,
  showSpellBar: true,
  pinnedProjects: [],
  hiddenProjects: [],
  roster: [],
  classMode: 'roster',
  familyRoster: {},
  terminalFace: DEFAULT_TERMINAL_FONT,
  barFill: 'tint',
  features: {},
}

/** A start command is one line of reasonable length; blank is the default. See core/startCommand. */
export const START_MAX = 1000
function cleanStart(raw: unknown, dflt: string): string {
  if (typeof raw !== 'string') return dflt
  const line = raw.replace(/[\r\n]+/g, ' ').trim().slice(0, START_MAX)
  return line || dflt
}

/** The band cap is a small integer; anything else would break the scale guard. */
export const MIN_BAND_CAP = 1
export const MAX_BAND_CAP = 12

/** The days field takes up to three digits; a week by default. */
export const DEFAULT_UNUSED_DAYS = 7
export const MAX_UNUSED_DAYS = 999

/**
 * The days a pane may go without a prompt before it counts as not used: a
 * whole number from 1 to 999. A number is truncated and clamped; a string is
 * read for its leading digits, so a pasted `7d` is 7; anything else (empty,
 * zero, junk) is the default.
 */
export function clampDays(raw: unknown, fallback = DEFAULT_UNUSED_DAYS): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number.parseInt(raw.trim(), 10) : Number.NaN
  if (!Number.isFinite(n)) return fallback
  const whole = Math.trunc(n)
  if (whole < 1) return typeof raw === 'number' ? 1 : fallback
  return Math.min(MAX_UNUSED_DAYS, whole)
}

/** Below 9 the TUI's box drawing collapses; above 24 a pane holds no columns. */
export const MIN_TERM_SIZE = 9
export const MAX_TERM_SIZE = 24

/**
 * Coerce anything into a usable Settings.
 *
 * Settings arrive from disk and from IPC, so both are treated as hostile: a
 * missing key falls back to its default and a wrong type never reaches the UI.
 * A settings file that fails to parse must not be able to blank the interface.
 */
/**
 * Coerce a family-to-classes map from disk.
 *
 * Unknown families and unknown classes are dropped rather than kept: this is
 * read straight into the thing that decides what a pane draws, and a name
 * nothing recognises would resolve to no sprite at all.
 */
function cleanFamilyRoster(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object') return {}
  const out: Record<string, string[]> = {}
  for (const [family, list] of Object.entries(raw as Record<string, unknown>)) {
    if (!MODEL_FAMILIES.includes(family as never)) continue
    if (!Array.isArray(list)) continue
    const keep = list.filter(
      (x): x is string => typeof x === 'string' && (ALL_ARCHETYPES as string[]).includes(x),
    )
    if (keep.length > 0) out[family] = keep
  }
  return out
}

/** Agent id to model id, both non-empty strings. Anything else is dropped. */
function cleanModels(raw: unknown): Record<string, LoadModel> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, LoadModel> = {}
  for (const [agent, model] of Object.entries(raw as Record<string, unknown>)) {
    if (agent.trim() && typeof model === 'string' && model.trim()) out[agent] = model.trim()
  }
  return out
}

/** Keys of the host's that were renamed long ago: migrated above, so not kept. */
const RETIRED_KEYS = new Set(['summonModel', 'summonAgent'])

/**
 * What a saved file holds that the host does not read. Never validated here: that
 * is the owning feature's job, when it reads the value. See SettingContribution.
 */
function keptFeatures(d: Record<string, unknown>): Record<string, unknown> {
  const raw = d['features']
  const kept: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
  for (const [key, value] of Object.entries(d)) {
    if (!(key in DEFAULT_SETTINGS) && !RETIRED_KEYS.has(key)) kept[key] = value
  }
  return kept
}

export function cleanSettings(raw: unknown): Settings {
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const bool = (key: keyof Settings): boolean =>
    typeof d[key] === 'boolean' ? (d[key] as boolean) : (DEFAULT_SETTINGS[key] as boolean)
  const cap = d['mercBandCap']
  const term = d['terminalFontSize']
  const clamp = (v: unknown, lo: number, hi: number, dflt: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.trunc(v))) : dflt
  // Migration, not a fallback: a layout written before the mode existed carries
  // the old boolean, and its `false` is exactly `none`. Dropping it would
  // silently switch the bands back on for anyone who had turned them off.
  const legacy = d['showMercsInParty']
  const mode = d['bandMode']
  const legacyQuest = d['showQuestRail']
  const qmode = d['questMode']
  const awake = d['stayAwake']
  // MIGRATED: a layout written before ON DEMAND existed carries the old
  // boolean, and its `false` is exactly OFF. Its `true` takes the new default,
  // which still restores the whole board - it just starts it lazily.
  const restore = d['restoreMode']
  const legacyRestore = d['restoreOnLaunch']
  // MIGRATED, NOT JUST RENAMED. These two were `summonModel` and `summonAgent`
  // until "summon" was freed for calling a second agent onto a task. They are
  // PERSISTED, so reading only the new name would silently reset the choice of
  // everyone who had already made one - a rename that quietly undoes a
  // preference is a rename that broke something.
  const model = d['loadModel'] ?? d['summonModel']
  const agent = d['loadAgent'] ?? d['summonAgent']
  return {
    bandMode: BAND_MODES.includes(mode as BandMode)
      ? (mode as BandMode)
      : legacy === false
        ? 'none'
        : DEFAULT_SETTINGS.bandMode,
    // A layout written during the brief window when the log had a NONE lands on
    // ACTIVE and keeps the rail, rather than opening to an empty column whose
    // cause is not visible from the column.
    questMode: QUEST_MODES.includes(qmode as QuestMode)
      ? (qmode as QuestMode)
      : DEFAULT_SETTINGS.questMode,
    partyDensity: d['partyDensity'] === 'rows'
      ? 'compact'
      : PARTY_DENSITIES.includes(d['partyDensity'] as PartyDensity)
        ? (d['partyDensity'] as PartyDensity)
        : DEFAULT_SETTINGS.partyDensity,
    showQuestRail: typeof legacyQuest === 'boolean' ? legacyQuest : DEFAULT_SETTINGS.showQuestRail,
    showPartyRail: typeof d['showPartyRail'] === 'boolean' ? (d['showPartyRail'] as boolean) : DEFAULT_SETTINGS.showPartyRail,
    stayAwake: AWAKE_MODES.includes(awake as AwakeMode) ? (awake as AwakeMode) : DEFAULT_SETTINGS.stayAwake,
    loadModel:
      typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_SETTINGS.loadModel,
    loadAgent:
      typeof agent === 'string' && agent.trim() ? agent.trim() : DEFAULT_SETTINGS.loadAgent,
    // A file from before this was kept: anything but the default was a choice.
    agentChosen: d['agentChosen'] === true || (typeof agent === 'string' && !!agent.trim() && agent.trim() !== DEFAULT_SETTINGS.loadAgent),
    loadModels: cleanModels(d['loadModels']),
    claudeStart: cleanStart(d['claudeStart'], DEFAULT_SETTINGS.claudeStart),
    codexStart: cleanStart(d['codexStart'], DEFAULT_SETTINGS.codexStart),
    mercBandCap: clamp(cap, MIN_BAND_CAP, MAX_BAND_CAP, DEFAULT_SETTINGS.mercBandCap),
    unusedDays: clampDays(d['unusedDays']),
    animations: bool('animations'),
    weapons: bool('weapons'),
    restoreMode: RESTORE_MODES.includes(restore as RestoreMode)
      ? (restore as RestoreMode)
      : legacyRestore === false
        ? 'off'
        : DEFAULT_SETTINGS.restoreMode,
    confirmCloseWorking: bool('confirmCloseWorking'),
    // It was a switch until 1.0: off stays off, on is HELP and FAILED, as it was.
    notifyNeedsYou: NOTIFY_MODES.includes(d['notifyNeedsYou'] as NotifyMode) ? (d['notifyNeedsYou'] as NotifyMode) : d['notifyNeedsYou'] === false ? 'off' : DEFAULT_SETTINGS.notifyNeedsYou,
    terminalFontSize: clamp(term, MIN_TERM_SIZE, MAX_TERM_SIZE, DEFAULT_SETTINGS.terminalFontSize),
    equipped: Array.isArray(d['equipped'])
      ? (d['equipped'] as unknown[]).filter((x): x is string => typeof x === 'string')
      : DEFAULT_SETTINGS.equipped,
    showSpellBar: bool('showSpellBar'),
    scrollback: (SCROLLBACK_CHOICES as readonly string[]).includes(d['scrollback'] as string) ? (d['scrollback'] as string) : DEFAULT_SETTINGS.scrollback,
    features: keptFeatures(d),
    terminalFace: cleanTerminalFont(d['terminalFace']),
    barFill: BAR_FILLS.includes(d['barFill'] as BarFill) ? (d['barFill'] as BarFill) : DEFAULT_SETTINGS.barFill,
    // An explicit 'family' is honoured; anything else - including a settings
    // file written before this existed - takes the default.
    classMode: d['classMode'] === 'family' ? 'family' : DEFAULT_SETTINGS.classMode,
    familyRoster: cleanFamilyRoster(d['familyRoster']),
    roster: Array.isArray(d['roster'])
      ? (d['roster'] as unknown[]).filter(
          (x): x is string => typeof x === 'string' && (ALL_ARCHETYPES as string[]).includes(x),
        )
      : DEFAULT_SETTINGS.roster,
    pinnedProjects: Array.isArray(d['pinnedProjects'])
      ? (d['pinnedProjects'] as unknown[]).filter((x): x is string => typeof x === 'string' && Boolean(x))
      : DEFAULT_SETTINGS.pinnedProjects,
    hiddenProjects: Array.isArray(d['hiddenProjects'])
      ? (d['hiddenProjects'] as unknown[]).filter((x): x is string => typeof x === 'string' && Boolean(x))
      : DEFAULT_SETTINGS.hiddenProjects,
  }
}

/**
 * Apply one change. Returns a NEW object, and an unknown key changes nothing -
 * the renderer names the setting, and a typo must not silently invent one.
 */
export function applySetting(
  current: Settings,
  key: string,
  value: unknown,
  contributions: readonly SettingContribution[] = [],
): Settings {
  const owned = contributions.find((c) => c.key === key)
  if (owned) return { ...current, features: { ...current.features, [key]: owned.clean(value) } }
  if (!(key in DEFAULT_SETTINGS) || key === 'features' || key === 'loadModels') return current
  const next = cleanSettings({ ...current, [key]: value })
  // DEFAULT MODEL IS PER AGENT. A model chosen is remembered for the agent it
  // was chosen for; a new agent brings back its own, or AUTO. The model that was
  // on before is filed under the agent it belonged to first, so a file written
  // before this existed keeps its choice for the agent it was made with.
  if (key === 'loadModel') return { ...next, loadModels: { ...current.loadModels, [current.loadAgent]: next.loadModel } }
  if (key === 'loadAgent' && next.loadAgent !== current.loadAgent) {
    const kept = { ...current.loadModels, [current.loadAgent]: current.loadModel }
    return { ...next, agentChosen: true, loadModels: kept, loadModel: kept[next.loadAgent] ?? AUTO_MODEL }
  }
  return next
}

/**
 * A SETTING A FEATURE OWNS. The host stores it and offers its row; only the
 * feature knows what it means, so a build without the feature has no row and
 * still keeps the value.
 */
export interface SettingContribution {
  key: string
  /** What it reads as when nothing has been chosen. */
  fallback: unknown
  /** Anything to a valid value. A saved file can hold anything. */
  clean(raw: unknown): unknown
  /**
   * What it read as when unset before 1.0, where that has changed since. A
   * board saved by an older version that never wrote the key was living on this
   * value, so it is written in once (withOldDefaults) and stays the owner's.
   */
  before?: unknown
  /**
   * Its row in CONFIG, on the tab it names, after the row `after` names (a
   * host row or an earlier contribution's). With no `after`, or one naming a
   * row that is not there, it goes last, which is last on its own tab. Without
   * a row it is set where it is used.
   */
  row?: SettingSpec & { after?: string }
}

/**
 * A BOARD FROM BEFORE A DEFAULT CHANGED keeps what it had: the old default of
 * every setting it does not hold is written into it. `raw` is the saved file's
 * settings, in any shape an older version left. Only core/layout calls this,
 * and only for a file without its mark, so it runs once per board.
 */
export function withOldDefaults(raw: unknown, contributions: readonly SettingContribution[]): Record<string, unknown> {
  const d: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
  const had = d['features']
  const features: Record<string, unknown> = had && typeof had === 'object' && !Array.isArray(had) ? { ...had } : {}
  // An early file kept a feature's setting beside the host's own (featureValues).
  for (const c of contributions) if ('before' in c && !(c.key in features) && !(c.key in d)) features[c.key] = c.before
  return { ...d, features }
}

/** The rows CONFIG shows: the host's, with each feature's in its place. */
export function settingSpecs(contributions: readonly SettingContribution[]): SettingSpec[] {
  const out = [...SETTING_SPECS]
  for (const { row } of contributions) {
    if (!row) continue
    const { after, ...spec } = row
    const at = after === undefined ? -1 : out.findIndex((s) => s.key === after)
    out.splice(at < 0 ? out.length : at + 1, 0, spec)
  }
  return out
}

/** A setting's value, wherever it is kept. */
export function settingValue(
  settings: Settings,
  key: string,
  contributions: readonly SettingContribution[] = [],
): unknown {
  const owned = contributions.find((c) => c.key === key)
  if (owned) return owned.clean(settings.features[key] ?? owned.fallback)
  return settings[key as keyof Settings]
}

export interface SettingSpec {
  /**
   * `system` is the one key here that does NOT name a setting.
   *
   * The theme lives on the snapshot rather than in Settings - it is set through
   * its own IPC call and saved with the layout - so it cannot be a `keyof
   * Settings`. It is listed anyway because the config window is where somebody
   * goes looking for it: the bar's SYSTEM control cycles blind, showing one
   * name at a time with nothing to say what any of them are, which is how a
   * seven-theme set reads as two or three. The menu supplies its value and
   * takes its writes; everything else about the row is ordinary.
   */
  key: string
  label: string
  /** The CONFIG tab it is on. See CONFIG_TABS. */
  tab: ConfigTab
  /** One line, in the app's own voice, on what it is. */
  detail: string
  /**
   * The second line: what changing it does that is not obvious from the row
   * (when it applies, what it costs, how to undo it). Drawn dimmer, under the
   * first, so the help is a sentence and a consequence rather than a paragraph.
   */
  effect?: string
  /**
   * `screen` is a row that OPENS something rather than holding a value. Eleven
   * sprites is not a value you cycle through on one line.
   */
  kind: 'toggle' | 'number' | 'choice' | 'screen' | 'text'
  /** A choice carries its own options, so the menu never hardcodes a setting. */
  choices?: readonly string[]
  /**
   * ...unless the options are only knowable at runtime. The agent list lives in
   * a registry core cannot import, and the model list depends on which agent is
   * selected, so the menu supplies these and the spec only names them.
   */
  choicesFrom?: 'agents' | 'models' | 'systems'
  /**
   * Display copy for a choice, when the stored id is not what you want read.
   * `martialartist` is an id, not a word; the menu should say MARTIAL ARTIST.
   */
  labels?: Readonly<Record<string, string>>
  /** Numbers carry their own bounds, so the menu never hardcodes a setting. */
  min?: number
  max?: number
  /**
   * How far one arrow press moves a number; 1 when absent. A number with a
   * wide range (minutes, up to hours) would otherwise take hundreds of presses.
   * Any value in range can still be typed: a number row takes digits.
   */
  step?: number
  /** A word after a number, so `45` reads as `45 MIN`. Not shown for a value `labels` names. */
  unit?: string
}

/**
 * THE TABS, in order. One long list mixed rail visibility, AI labelling,
 * launch defaults, sprite art and an alpha feature, and a scrollbar was the only
 * hint there was more; six places to look tell you where a row lives before you
 * read it. A tab with no rows in this build is not drawn.
 */
export type ConfigTab = 'board' | 'sessions' | 'terminal' | 'appearance' | 'background' | 'sound'
export const CONFIG_TABS: readonly ConfigTab[] = ['board', 'sessions', 'terminal', 'appearance', 'background', 'sound']
export const TAB_LABELS: Readonly<Record<ConfigTab, string>> = {
  board: 'BOARD', sessions: 'SESSIONS', terminal: 'TERMINAL', appearance: 'APPEARANCE', background: 'BACKGROUND', sound: 'SOUND',
}

/** Where the two command lines apply: said on both rows, the same. */
const START_WHERE = 'Used when harNES starts a pane: + LOAD, ⌘N, SUMMON or a restored party. In a plain terminal you type your own flags. Panes already running keep theirs.'

/**
 * What the settings window renders, in order, tab by tab. Copy lives here
 * rather than in the component so the wording sits beside the behaviour it
 * describes. `detail` says what the row is; `effect` says what changing it does.
 */
export const SETTING_SPECS: SettingSpec[] = [
  // BOARD: the two rails and what they show.
  {
    key: 'showPartyRail',
    tab: 'board',
    label: 'PARTY RAIL',
    detail: 'The party: every pane, down the left side.',
    effect: 'Hidden, a PARTY tab holds the left edge. ⌘B brings it back.',
    kind: 'toggle',
  },
  {
    key: 'showQuestRail',
    tab: 'board',
    label: 'QUEST LOG',
    detail: 'The quests of the pane you are viewing, down the right side.',
    effect: 'Hidden, a QUEST LOG tab holds the right edge. ⌘J brings it back.',
    kind: 'toggle',
  },
  {
    key: 'showSpellBar',
    tab: 'board',
    label: 'SPELL BAR',
    detail: 'Buttons for the prompts you put on the bar, under the agent you are viewing.',
    effect: 'Hidden, ⌘K still opens SPELLS and ⌘1 to ⌘6 still cast.',
    kind: 'toggle',
  },
  {
    key: 'bandMode',
    tab: 'board',
    label: 'SHOW MERCS',
    detail: 'Mercs are the helpers an agent starts. In FULL cards: which panes list the ones at work under their card. COUNTS ONLY keeps a number.',
    effect: 'COMPACT cards only ever show the number. The quest log shows the ones at work either way.',
    kind: 'choice',
    choices: BAND_MODES,
    labels: { all: 'EVERY PANE', active: 'SELECTED PANE', none: 'COUNTS ONLY' },
  },
  {
    key: 'mercBandCap',
    tab: 'board',
    label: 'MERC ROW LIMIT',
    detail: 'In FULL cards: how many mercs a card lists before it offers “+n more”. Pressing that shows them all.',
    effect: 'Only used where SHOW MERCS lists them: with COUNTS ONLY, or COMPACT cards, it changes nothing.',
    kind: 'number',
    min: MIN_BAND_CAP,
    max: MAX_BAND_CAP,
  },
  // SESSIONS: how panes start, come back and close.
  {
    key: 'loadAgent',
    tab: 'sessions',
    label: 'DEFAULT AGENT',
    detail: 'The agent a project opens with, unless that project has its own choice.',
    effect: 'Until you choose one, a Mac with only the other agent installed opens that one.',
    kind: 'choice',
    choicesFrom: 'agents',
  },
  {
    key: 'loadModel',
    tab: 'sessions',
    label: 'DEFAULT MODEL',
    detail: 'The model that agent opens with, unless a project has its own choice. AUTO lets the agent decide.',
    effect: 'Kept per agent: switch DEFAULT AGENT and its own model comes back.',
    kind: 'choice',
    choicesFrom: 'models',
  },
  {
    key: 'claudeStart',
    tab: 'sessions',
    label: 'CLAUDE COMMAND',
    detail: 'The command line that starts Claude Code, with any flags of yours: claude --verbose. harNES adds the session and model itself.',
    effect: START_WHERE,
    kind: 'text',
  },
  {
    key: 'codexStart',
    tab: 'sessions',
    label: 'CODEX COMMAND',
    detail: 'The command line that starts Codex, with any flags of yours: codex --search. harNES adds the model and a summon\'s sandbox.',
    effect: START_WHERE,
    kind: 'text',
  },
  {
    key: 'restoreMode',
    tab: 'sessions',
    label: 'RESTORE PARTY',
    detail: 'How the party comes back at launch. ON DEMAND starts each pane when you open it. ALL AT ONCE starts them all. OFF starts empty.',
    effect: 'Applies next launch.',
    kind: 'choice',
    choices: RESTORE_MODES,
    labels: { demand: 'ON DEMAND', all: 'ALL AT ONCE', off: 'OFF' },
  },
  {
    key: 'confirmCloseWorking',
    tab: 'sessions',
    label: 'CONFIRM BUSY EJECT',
    detail: 'EJECT takes two presses. With this on, it takes a third while the pane or a helper it started is still working.',
    effect: 'The third press says what is still running, so a stray ⌘W⌘W cannot end a turn.',
    kind: 'toggle',
  },
  // TERMINAL: the text inside a pane.
  {
    key: 'terminalFontSize',
    tab: 'terminal',
    label: 'TEXT SIZE',
    detail: 'The size of the text in the terminal. The party and the quest log keep theirs.',
    effect: 'On the board, ⌘+ and ⌘− change it and ⌘0 resets it.',
    kind: 'number',
    min: MIN_TERM_SIZE,
    max: MAX_TERM_SIZE,
    unit: 'PX',
  },
  {
    key: 'terminalFace',
    tab: 'terminal',
    label: 'TERMINAL FONT',
    detail: 'The typeface in the terminal. SYSTEM is the Mac’s own monospace font. PLEX is built for long reading.',
    effect: 'PIXEL has no line-drawing characters, so the boxes an agent draws can look broken.',
    kind: 'choice',
    choices: TERMINAL_FACES.map((f) => f.id),
    labels: Object.fromEntries(TERMINAL_FACES.map((f) => [f.id, f.label])),
  },
  {
    key: 'scrollback',
    tab: 'terminal',
    label: 'TERMINAL HISTORY',
    detail: 'Lines each terminal keeps to scroll back through, on every pane.',
    effect: 'Less history uses less memory. harNES asks before a cut, because the lines it drops cannot come back.',
    kind: 'choice',
    choices: SCROLLBACK_CHOICES,
    labels: { '1000': '1,000', '2000': '2,000', '5000': '5,000', '10000': '10,000', '50000': '50,000' },
  },
  // APPEARANCE: how it looks.
  {
    key: 'system',
    tab: 'appearance',
    label: 'THEME',
    detail: 'The look of the whole window: its colors and its characters.',
    effect: 'Colors and sprites change at once, in every pane.',
    kind: 'choice',
    choicesFrom: 'systems',
  },
  {
    key: 'roster',
    tab: 'appearance',
    label: 'PARTY ROSTER',
    detail: 'Which of the twelve classes may join the party. It changes how panes look, never the agent or its model.',
    effect: 'ENTER opens the roster. ESC comes back here.',
    kind: 'screen',
  },
  {
    key: 'animations',
    tab: 'appearance',
    label: 'BATTLE ANIMATIONS',
    detail: 'Attack lunges, arrivals, and the jump when a pane needs you.',
    effect: 'With this off the characters still change pose, so nothing is lost.',
    kind: 'toggle',
  },
  {
    key: 'weapons',
    tab: 'appearance',
    label: 'WEAPONS',
    detail: 'Every party member carries its weapon, in every pose.',
    effect: 'OFF draws the original unarmed party.',
    kind: 'toggle',
  },
  {
    key: 'barFill',
    tab: 'appearance',
    label: 'PANE BAR COLOR',
    detail: 'The color behind the pane title bar and the spell bar.',
    effect: 'TINT is a shade apart from the terminal. THEME COLOR is the theme’s panel color. BACKGROUND is the same as the terminal.',
    kind: 'choice',
    choices: BAR_FILLS,
    labels: { tint: 'TINT', blue: 'THEME COLOR', black: 'BACKGROUND' },
  },
  // BACKGROUND: what harNES does while you look elsewhere.
  {
    key: 'notifyNeedsYou',
    tab: 'background',
    label: 'MAC NOTIFICATIONS',
    detail: 'A macOS banner when a pane you are not looking at needs you.',
    effect: 'ALSO WHEN DONE adds panes that finish while you are not looking at harNES. Several at once share one banner.',
    kind: 'choice',
    choices: NOTIFY_MODES,
    labels: { urgent: 'HELP AND FAILED', done: 'ALSO WHEN DONE', off: 'OFF' },
  },
  {
    key: 'stayAwake',
    tab: 'background',
    label: 'STAY AWAKE',
    detail: 'Keep the Mac from idle sleep. WHILE WORKING holds only while an agent works or a summon runs.',
    effect: 'The screen can still sleep and lock, and closing the lid still sleeps the Mac.',
    kind: 'choice',
    choices: AWAKE_MODES,
    labels: { working: 'WHILE WORKING', always: 'ALWAYS', off: 'OFF' },
  },
]

/**
 * What RESET CONFIG says when there is nothing to put back. When there is, the
 * window names the rows itself (see resetSummary), so the promise is exactly
 * the list it keeps.
 */
export const RESTORE_DETAIL =
  'Everything here is already on its default. Your favorites, the spells on your bar and your roster are never touched: you made those.'

/**
 * RESET CONFIG, IN WORDS: what the next two presses put back, by name. The old
 * line promised "every row" while skipping the theme; this one is built from
 * the same list the reset uses, so it cannot promise more than it does.
 */
export function resetSummary(labels: readonly string[], cut: HistoryCut | null = null): { detail: string; effect: string } {
  if (labels.length === 0) return { detail: RESTORE_DETAIL, effect: '' }
  return {
    detail: `Puts back to default: ${labels.join(', ')}.`,
    effect: `${cut ? `${cutWarning(cut)} ` : ''}Your favorites, the spells on your bar and your roster stay. Press twice.`,
  }
}

/**
 * A CUT IN TERMINAL HISTORY: every terminal drops its oldest lines the moment
 * the setting falls, and no setting brings them back. So it is asked first,
 * with both numbers, from its own row and from RESET CONFIG. Null: no cut.
 */
export interface HistoryCut { from: number; to: number }
export function historyCut(from: unknown, to: unknown): HistoryCut | null {
  const a = Number(from), b = Number(to)
  return Number.isFinite(a) && Number.isFinite(b) && b < a ? { from: a, to: b } : null
}
const lines = (n: number): string => String(n).replace(/\B(?=(\d{3})+$)/g, ',')
export function cutWarning({ from, to }: HistoryCut): string {
  return `TERMINAL HISTORY goes from ${lines(from)} to ${lines(to)} lines: every terminal drops its older lines at once, and they cannot come back.`
}

/**
 * What RESET CONFIG puts back that no row shows: the DEFAULT MODEL kept for an
 * agent that is not the one chosen now, and having chosen DEFAULT AGENT at all
 * (until then a Mac without it opens the agent it has). `name` prints an agent.
 */
export function resetExtras(settings: Settings, name: (agentId: string) => string): string[] {
  const models = Object.entries(settings.loadModels)
    .filter(([agent, model]) => agent !== settings.loadAgent && model !== AUTO_MODEL)
    .map(([agent]) => `DEFAULT MODEL for ${name(agent)}`)
  return [...(settings.agentChosen && settings.loadAgent === DEFAULT_SETTINGS.loadAgent ? ['DEFAULT AGENT'] : []), ...models]
}

/**
 * The CLI flag a load model asks for, or none.
 *
 * AUTO returns an EMPTY list rather than today's default model name. Writing the
 * default down here would freeze this app's idea of what Claude Code's default
 * is, and that default is not ours to own - it changes when the CLI changes, and
 * a hardcoded copy would go quietly wrong rather than loudly.
 */
export function loadArgs(model: LoadModel): string[] {
  return model === AUTO_MODEL ? [] : ['--model', model]
}

/**
 * The rows CONFIG can put back: everything it shows a value for.
 *
 * NOT EVERY SETTING, and the exclusions are the point. `equipped`,
 * `pinnedProjects`, `roster` and `familyRoster` are things you MADE - a spell
 * bar you arranged, cartridges you favorited, a cast you chose - and they
 * live in Settings only because they have to outlive the window. A control
 * called RESTORE DEFAULTS that silently emptied your favorites would be the
 * kind of surprise this app is written to avoid, so it restores exactly the
 * rows you can see it restoring.
 *
 * The roster is excluded for the same reason twice over: its CONFIG row opens
 * a screen rather than holding a value, so there is nothing on that line for
 * a reset to put back.
 *
 * THEME (`system`) is not in this list because it is not a setting at all - it
 * is on the snapshot, not in here - so this reset has nothing to write. RESET
 * CONFIG still puts it back: the window adds it, through the theme's own call,
 * and names it in the list it shows. Filtering on the row's kind would not
 * catch it; it is an ordinary choice row whose value lives somewhere else.
 */
export function resettableKeys(contributions: readonly SettingContribution[] = []): string[] {
  return settingSpecs(contributions).filter((s) => s.kind !== 'screen' && s.key !== 'system').map((s) => s.key)
}

/** Deep enough for what settings actually hold: scalars, and arrays of strings. */
function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((x, i) => x === b[i])
  }
  return a === b
}

/**
 * Which of those rows are not on their default.
 *
 * Drives both the mark beside a changed row and the count on the restore row,
 * from one place - so the number can never disagree with what is marked.
 */
export function changedSettings(settings: Settings, contributions: readonly SettingContribution[] = []): string[] {
  const dflt = (k: string) => contributions.find((c) => c.key === k)?.fallback ?? DEFAULT_SETTINGS[k as keyof Settings]
  return resettableKeys(contributions).filter((k) => !same(settingValue(settings, k, contributions), dflt(k)))
}

/**
 * Put the visible rows back, and leave everything else exactly as it was.
 * Returns a new object; the caller decides whether to keep it.
 */
export function restoreDefaults(settings: Settings, contributions: readonly SettingContribution[] = []): Settings {
  const next: Record<string, unknown> = { ...settings, features: { ...settings.features } }
  for (const key of resettableKeys(contributions)) {
    if (contributions.some((c) => c.key === key)) delete (next['features'] as Record<string, unknown>)[key]
    else next[key] = DEFAULT_SETTINGS[key as keyof Settings]
  }
  // DEFAULT MODEL put back is every agent's put back: a remembered model would
  // otherwise return the next time DEFAULT AGENT moved.
  if (resettableKeys(contributions).includes('loadModel')) next['loadModels'] = {}
  if (resettableKeys(contributions).includes('loadAgent')) next['agentChosen'] = false
  return cleanSettings(next)
}

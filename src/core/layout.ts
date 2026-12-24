/**
 * Layout persistence: the board you left is the board you come back to.
 *
 * What is saved is DELIBERATELY small: the party (which project, which account),
 * the stage (what was on it and what was pinned), the two chrome settings, and the
 * window frame. Nothing derived is stored - no status, no context, no titles.
 * Those come from the transcripts on restore, and a stale copy of any of them
 * would render a lie for the first second of every launch.
 *
 * Everything here is pure. Reading and writing the file lives in main/layout.ts,
 * so the rules below can be tested without a filesystem or an Electron app.
 *
 * PARSING IS ADVERSARIAL. This file is on disk between runs, so it can be
 * hand-edited, truncated by a crash mid-write, or left behind by an older version.
 * A layout that does not parse must degrade to "no layout" - never to a crash on
 * boot, and never to a half-applied board.
 */

import { cleanBoardRun, cleanCutOff, type BoardRun, type CutOff } from './cutOff'
import { NOTHING_LATER, cleanLater, type LaterState } from './later'
import { cleanStartSeen, type StartSeen } from './startFlags'
import { launchChoice } from './models'
import { isWorktreePath } from './worktree'
import { MAX_VISIBLE, type StageState } from './stage'
import { type TerminalFontSetting } from './theme'
import type { PaneCaps } from '@shared/types'
import { cleanSavedBinding } from './binding'

/**
 * The id a layout falls back to when it names no system, or names one as a
 * non-string.
 *
 * A LITERAL, not an import from the registry. core is pure and the registry is
 * not - it loads themes off disk - and more importantly a layout should not have
 * to be rewritten because a fork changed which system ships first. An id nothing
 * recognises resolves to the flagship where it is USED, so this only has to name
 * something plausible, not something guaranteed.
 */
const FALLBACK_SYSTEM_ID = 'nes-01'
import { cleanSettings, type Settings, withOldDefaults, type SettingContribution } from './settings'
import { cleanSpells, type Spell } from './spells'
import { cleanFeatureData, readFeatureData, type FeatureData, type LayoutSlice } from './slices'

/** Bumped when the shape changes incompatibly; an older or newer file is ignored. */
export const LAYOUT_VERSION = 1
/**
 * Which set of defaults a saved board knows. A file without it is from before
 * 1.0, when KEEP CACHE WARM and AI PANE LABELS were on unless turned off; its
 * owner keeps that (settings withOldDefaults). A board made since has it.
 */
export const DEFAULTS_MARK = 2

export interface PersistedPane {
  /** How it must be launched again. See shared/types PaneCaps. */
  caps?: PaneCaps | undefined
  /**
   * The session id harNES assigned. For an agent that ASSIGNS, restoring means
   * resuming this conversation; for one that DISCOVERS, it is only this pane's
   * name and the conversation cannot be reopened by id at all.
   */
  id: string
  cwd: string
  account: string | null
  slot: number
  /** Pinned to the top of the rail. See Session.railPinned. */
  railPinned: boolean
  /** The name you gave this pane, or null. See Session.label. */
  label?: string | null
  /** When you last pressed Enter into it, or null. See Session.lastPromptAt. */
  lastPromptAt?: number | null
  /** See Session.lastActivityAt. */
  lastActivityAt?: number | null
  /** Its agent had died and was not opened again. See Pane.diedAt. */
  diedAt?: number | null
  /** Its agent was in the middle of a turn as this was saved; and what was said of an earlier one. See core/cutOff. */
  midTurn?: true
  cutOff?: CutOff
  /**
   * The class it was loaded as, or null for derived. Persisted because it is
   * a CHOICE - a restored party that came back wearing different bodies would
   * have thrown away the only part of the composition the user picked by hand.
   */
  archetype: string | null
  /** RANDOM mode's pick, made when the pane was created. See Session.randomClass. */
  randomClass?: string | null
  /**
   * The first model its session reported, kept so a pane launched on AUTO
   * comes back as the same character. See Session.originalModel.
   */
  firstModel?: string | null
  /**
   * Which agent this pane runs.
   *
   * PERSISTED, because it is a property of the pane and not of the current
   * setting. Without it a restored board rebuilt every pane from
   * `settings.loadAgent`, so a Codex pane came back as Claude the moment the
   * setting said Claude - reading a transcript that does not exist, for a
   * session that is not the one you left.
   */
  agentId: string | null
  /**
   * The model it was launched with, or null for the agent's own default.
   *
   * PERSISTED for the same reason `agentId` is: it is a property of this pane,
   * chosen when it was loaded. Reading the current setting on restore meant a
   * board could come back speaking to different models than the one you left,
   * which is a different party wearing the same names.
   */
  model: string | null
  /**
   * The effort it was launched with, or null/absent for the agent's default.
   * Persisted beside the model for the same reason; only a summoned partner
   * is ever launched with one. Optional so older layouts read as default.
   */
  effort?: string | null
  /**
   * Which session the pane was bound to when saved, and the binding's
   * generation (core/binding). Absent on a board saved before bindings.
   */
  binding?: { sessionId: string; generation: number } | undefined
  /**
   * The conversation a restore resumes, when it is not `id`. A
   * promoted terminal keeps its own pane id, which the stage, features and
   * quest marks name; this is the agent's session it was verified to hold.
   * Null: the session was only guessed, so the pane comes back parked and
   * starts fresh when opened, never resuming a guess. Absent (every board
   * saved before round 7, and every pane harNES launched): `id` itself.
   */
  resumeId?: string | null | undefined
}

/**
 * A cartridge's saved settings. An agent and model chosen on the cartridge
 * override Config. Worktree isolation is independent of that override.
 */
export interface ProjectChoice {
  agentId: string
  /** 'auto' means the agent's own default; anything else is a model name. */
  model: string
  /** Older layouts recorded every launch and did not distinguish overrides. */
  override?: boolean
  /**
   * Give every console loaded here its own working copy of the repository.
   *
   * ON THE CARTRIDGE rather than in CONFIG, because it is a fact about this
   * project - whether its files are worth isolating - and not a preference
   * about every project you will ever open. See core/worktree.
   */
  worktree: boolean
}

/** A ceiling, so a long-lived install does not carry an unbounded map forever. */
export const MAX_PROJECT_CHOICES = 300

/**
 * One cartridge harNES has seen loaded. See ShelfRecord.
 *
 * `lastUsedMs` 0 means "loaded at some point, when unknown" - what the backfill
 * writes - so those sort to the end under RECENT rather than pretending.
 */
export interface ShelfEntry {
  lastUsedMs: number
  loads: number
  /**
   * Chosen by hand with LOAD FOLDER (or put back with RESTORE). The stronger
   * signal: it shows even where the found-by-transcript rule would not offer
   * a folder, such as a temp or hidden path.
   */
  chosen?: true
}

/**
 * HARNES KEEPS ITS OWN SHELF. The drawer used to be built only from Claude
 * Code's session files, which Claude Code deletes after about a month - so a
 * folder not worked in for a month dropped off the shelf without a word, and a
 * folder used only with Codex never arrived at all. This record is every
 * folder loaded here, by any agent, on any account, kept by harNES.
 *
 * SEPARATE FROM `projects`, which is launch choices capped at 300 and evicted
 * by insertion order. And a record is never dropped because its folder is
 * missing: a disk that is unplugged comes back.
 */
export type ShelfRecord = Record<string, ShelfEntry>

/** Large, so it is a guard against a runaway file rather than a limit anyone meets. */
export const MAX_SHELF = 5000

/** Over the ceiling, the least recently used go first. */
function capShelf(map: ShelfRecord): ShelfRecord {
  const keys = Object.keys(map)
  if (keys.length <= MAX_SHELF) return map
  const keep = new Set(
    keys.sort((a, b) => map[b]!.lastUsedMs - map[a]!.lastUsedMs).slice(0, MAX_SHELF),
  )
  const out: ShelfRecord = {}
  for (const [k, v] of Object.entries(map)) if (keep.has(k)) out[k] = v
  return out
}

/** The shelf record, parsed adversarially. */
export function cleanShelf(v: unknown): ShelfRecord {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: ShelfRecord = {}
  for (const [path, entry] of Object.entries(v as Record<string, unknown>)) {
    if (!path.startsWith('/')) continue
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    const lastUsedMs = isFinite_(e['lastUsedMs']) && e['lastUsedMs'] > 0 ? Math.round(e['lastUsedMs']) : 0
    const loads = isFinite_(e['loads']) && e['loads'] > 0 ? Math.floor(e['loads']) : 0
    out[path] = e['chosen'] === true ? { lastUsedMs, loads, chosen: true } : { lastUsedMs, loads }
  }
  return capShelf(out)
}

/**
 * Note a folder on the shelf. `load` counts a launch; `now` moves last-used
 * forward (never back); `chosen` is sticky once set.
 */
export function recordShelf(
  map: ShelfRecord,
  path: string,
  o: { now?: number; load?: boolean; chosen?: boolean } = {},
): ShelfRecord {
  if (typeof path !== 'string' || !path.startsWith('/')) return map
  const prev = map[path]
  const lastUsedMs = Math.max(prev?.lastUsedMs ?? 0, isFinite_(o.now) ? o.now : 0)
  const loads = (prev?.loads ?? 0) + (o.load ? 1 : 0)
  const entry: ShelfEntry = prev?.chosen || o.chosen ? { lastUsedMs, loads, chosen: true } : { lastUsedMs, loads }
  return capShelf({ ...map, [path]: entry })
}

/**
 * ONE-TIME BACKFILL from the launch choices, which already name every folder
 * loaded here. When each was last used is unknown, so they sort to the end.
 * Adds only what is missing, so running it twice changes nothing. Worktree
 * copies are skipped: the shelf is of projects, not of the copies made of them.
 */
export function backfillShelf(map: ShelfRecord, paths: readonly string[]): ShelfRecord {
  const out: ShelfRecord = { ...map }
  for (const path of paths) {
    if (typeof path !== 'string' || !path.startsWith('/') || out[path] || isWorktreePath(path)) continue
    out[path] = { lastUsedMs: 0, loads: 0 }
  }
  return capShelf(out)
}

export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface PersistedLayout {
  version: number
  /** See DEFAULTS_MARK. */
  defaults: number
  /** Saved by a harNES that keeps the closes of ejected panes (main/closedPanes). */
  closes?: true
  window: WindowBounds | null
  systemId: string
  terminalFont: TerminalFontSetting
  panes: PersistedPane[]
  /** Per-project agent and model, keyed by absolute path. See ProjectChoice. */
  projects: Record<string, ProjectChoice>
  /** Every folder loaded here. See ShelfRecord. */
  shelf: ShelfRecord
  stage: StageState
  settings: Settings
  /** The spellbook. Written by hand as often as by the app, so parsed hostilely. */
  spells: Spell[]
  /** What each feature saved, keyed by feature. See core/slices. */
  features: FeatureData
  /** What the owner put away until tomorrow. See core/later. */
  later: LaterState
  /** What each agent's command line was last seen to do. See core/startFlags. */
  startSeen: StartSeen
  /** The run of harNES that saved this. See core/cutOff. */
  run?: BoardRun | undefined
}

/**
 * A window smaller than this is not a layout, it is a mistake - a bad restore can
 * otherwise hand back a 1x1 window with no visible way to fix it.
 */
export const MIN_WINDOW = { width: 640, height: 400 }

export const EMPTY_LAYOUT: PersistedLayout = {
  version: LAYOUT_VERSION,
  defaults: DEFAULTS_MARK,
  window: null,
  systemId: FALLBACK_SYSTEM_ID,
  terminalFont: 'mono',
  panes: [],
  projects: {},
  shelf: {},
  stage: { active: null, pinned: [] },
  settings: cleanSettings(undefined),
  spells: cleanSpells(undefined),
  features: {},
  later: NOTHING_LATER,
  startSeen: {},
}

function isFinite_(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function cleanFont(v: unknown): TerminalFontSetting {
  return v === 'pixel' ? 'pixel' : 'mono'
}

function cleanBounds(v: unknown): WindowBounds | null {
  if (!v || typeof v !== 'object') return null
  const b = v as Record<string, unknown>
  if (!isFinite_(b['x']) || !isFinite_(b['y'])) return null
  if (!isFinite_(b['width']) || !isFinite_(b['height'])) return null
  if (b['width'] < MIN_WINDOW.width || b['height'] < MIN_WINDOW.height) return null
  return {
    x: Math.round(b['x']),
    y: Math.round(b['y']),
    width: Math.round(b['width']),
    height: Math.round(b['height']),
  }
}

/**
 * Normalise a stage against the panes that actually exist.
 *
 * Shared by save and load on purpose: the same rule that keeps a dead id out of the
 * file keeps a dead id out of a restored board, so the two can never disagree.
 * Mirrors `stage.reconcile`, but works on persisted ids rather than live panes and
 * enforces the visible cap, which a file could otherwise exceed.
 */
export function cleanStage(
  stage: { active: unknown; pinned: unknown; beside?: unknown },
  knownIds: string[],
): StageState {
  const known = new Set(knownIds)
  const active = typeof stage.active === 'string' && known.has(stage.active) ? stage.active : null
  const ids = (raw: unknown): string[] => [...new Set(Array.isArray(raw) ? raw : [])].filter((id): id is string => typeof id === 'string' && known.has(id))
  // The active pane occupies one of the visible slots, held or not.
  let room = MAX_VISIBLE - 1
  const pinned = ids(stage.pinned).filter((id) => id === active || room-- > 0)
  const beside = ids(stage.beside).filter((id) => id !== active && !pinned.includes(id) && room-- > 0)
  return { active, pinned, ...(beside.length > 0 ? { beside } : {}) }
}

/**
 * Only the known names, and only when plainly on, so a hand-edited file cannot
 * put anything else in a launch. Undefined for none: an ordinary pane saves nothing.
 */
export function cleanPaneCaps(v: unknown): PaneCaps | undefined {
  if (!v || typeof v !== 'object') return undefined
  const raw = v as Record<string, unknown>
  const caps: PaneCaps = {}
  for (const name of ['readOnly', 'acceptInbound', 'guest'] as const) {
    if (raw[name] === true) caps[name] = true
  }
  return Object.keys(caps).length > 0 ? caps : undefined
}

export function cleanPanes(v: unknown): PersistedPane[] {
  if (!Array.isArray(v)) return []
  const out: PersistedPane[] = []
  const seen = new Set<string>()
  for (const entry of v) {
    if (!entry || typeof entry !== 'object') continue
    const p = entry as Record<string, unknown>
    const id = p['id']
    const cwd = p['cwd']
    // A pane with no id cannot be resumed and a pane with no cwd cannot be spawned.
    if (typeof id !== 'string' || !id) continue
    if (typeof cwd !== 'string' || !cwd) continue
    if (seen.has(id)) continue
    seen.add(id)
    const account = p['account']
    out.push({
      id,
      cwd,
      account: typeof account === 'string' && account ? account : null,
      slot: isFinite_(p['slot']) ? p['slot'] : out.length + 1,
      railPinned: p['railPinned'] === true,
      label: typeof p['label'] === 'string' && p['label'].trim() ? (p['label'] as string).trim() : null,
      lastPromptAt: isFinite_(p['lastPromptAt']) && p['lastPromptAt'] > 0 ? p['lastPromptAt'] : null,
      lastActivityAt: isFinite_(p['lastActivityAt']) && p['lastActivityAt'] > 0 ? p['lastActivityAt'] : null,
      ...(isFinite_(p['diedAt']) && p['diedAt'] > 0 ? { diedAt: p['diedAt'] } : {}),
      ...(p['midTurn'] === true ? { midTurn: true } : {}),
      ...(cleanCutOff(p['cutOff']) ? { cutOff: cleanCutOff(p['cutOff']) } : {}),
      archetype: typeof p['archetype'] === 'string' && p['archetype'] ? (p['archetype'] as string) : null,
      randomClass: typeof p['randomClass'] === 'string' && p['randomClass'] ? (p['randomClass'] as string) : null,
      firstModel: typeof p['firstModel'] === 'string' && p['firstModel'].trim() ? (p['firstModel'] as string).trim() : null,
      // A layout written before agents existed has none, and null means "use
      // the default", which is what those panes were.
      agentId: typeof p['agentId'] === 'string' && p['agentId'] ? (p['agentId'] as string) : null,
      // Absent in a layout written before the model was carried per pane, and
      // null is exactly what those panes ran: the agent's own default.
      model: typeof p['model'] === 'string' && p['model'] ? (p['model'] as string) : null,
      effort: launchChoice(p['effort']),
      caps: cleanPaneCaps(p['caps']),
      ...(cleanSavedBinding(p['binding']) ? { binding: cleanSavedBinding(p['binding']) } : {}),
      ...(p['resumeId'] === null || (typeof p['resumeId'] === 'string' && p['resumeId'])
        ? { resumeId: p['resumeId'] as string | null } : {}),
    })
  }
  // Slot is the rail order, so restore walks it in that order rather than file order.
  return out.sort((a, b) => a.slot - b.slot)
}

export interface LayoutInput {
  window: WindowBounds | null
  systemId: string
  terminalFont: TerminalFontSetting
  panes: PersistedPane[]
  projects: Record<string, ProjectChoice>
  /** Optional for the same reason as `features`. */
  shelf?: ShelfRecord
  stage: StageState
  settings: Settings
  spells: Spell[]
  /** Optional, so a caller with no features still compiles and saves. */
  features?: FeatureData
  later?: LaterState
  startSeen?: StartSeen
  run?: BoardRun | undefined
}

/**
 * The project map, parsed adversarially and capped.
 *
 * An entry naming an agent that no longer exists is KEPT rather than dropped:
 * `getAdapter` resolves an unknown id to the flagship where it is used, and
 * deleting the entry here would silently throw away a choice that a fork - or a
 * reinstalled adapter - would have understood perfectly well.
 */
function cleanProjects(v: unknown): Record<string, ProjectChoice> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
  const out: Record<string, ProjectChoice> = {}
  let n = 0
  for (const [path, entry] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_PROJECT_CHOICES) break
    if (!path.startsWith('/')) continue
    if (!entry || typeof entry !== 'object') continue
    const c = entry as Record<string, unknown>
    const agentId = c['agentId']
    const model = c['model']
    if (typeof agentId !== 'string' || !agentId) continue
    out[path] = {
      agentId,
      model: typeof model === 'string' && model ? model : 'auto',
      ...(typeof c['override'] === 'boolean' ? { override: c['override'] } : {}),
      // Absent in a file written before isolation existed, and those projects
      // were not isolated.
      worktree: c['worktree'] === true,
    }
    n += 1
  }
  return out
}

export function projectOverride(choice: ProjectChoice | undefined): ProjectChoice | undefined {
  if (!choice) return undefined
  // Older builds saved the original Claude/Auto defaults on every launch.
  const overrides = choice.override ?? (choice.agentId !== 'claude' || choice.model !== 'auto')
  return overrides ? choice : undefined
}

/**
 * The model a new pane launches with, or null for the agent's own default.
 *
 * A MODEL BELONGS TO THE AGENT IT WAS CHOSEN FOR. Model names are per agent -
 * `opus` means nothing to Codex and `gpt-5` nothing to Claude Code - so a
 * remembered or default model only applies when the pane is running the agent
 * it was chosen with. Without that check a Codex reviewer summoned onto a
 * project remembered as Claude on opus launched as `codex -m opus`, and DEFAULT
 * MODEL leaked across a change of DEFAULT AGENT the same way.
 *
 * `explicit` is the pane's own (a restored pane's, or one chosen for this
 * launch) and wins outright. AUTO, from anywhere, passes no flag.
 */
export function launchModel(
  agentId: string,
  explicit: string | null | undefined,
  remembered: ProjectChoice | undefined,
  defaults: { agentId: string; model: string },
): string | null {
  const pick =
    explicit ??
    (remembered && remembered.agentId === agentId ? remembered.model : undefined) ??
    (defaults.agentId === agentId ? defaults.model : undefined)
  return pick && pick !== 'auto' ? pick : null
}

export function resolveLaunchChoice(
  defaults: { agentId: string; model: string },
  choice: ProjectChoice | undefined,
  explicit: { agentId?: string | null; model?: string | null } = {},
): { agentId: string; model: string | null } {
  const override = projectOverride(choice)
  const agentId = explicit.agentId ?? override?.agentId ?? defaults.agentId
  return { agentId, model: launchModel(agentId, explicit.model, override, defaults) }
}

/**
 * A new cartridge load goes on the shelf and isolates if requested. A RESTORED
 * pane is never a load: resumed, or parked with no conversation to
 * resume (`resumeId: null`), it opens in its saved folder, makes no worktree
 * and adds nothing to the shelf.
 */
export function loadEffects(
  opts: { resumeId?: string | null; caps?: PaneCaps; restored?: boolean },
  choice: ProjectChoice | undefined,
): { recordShelf: boolean; worktree: boolean } {
  const recordShelf = !opts.caps?.guest && !opts.resumeId && !opts.restored
  return { recordShelf, worktree: recordShelf && choice?.worktree === true }
}

/** Record a cartridge's settings, evicting the least recently configured at the cap. */
export function rememberChoice(
  map: Record<string, ProjectChoice>,
  cwd: string,
  choice: ProjectChoice,
): Record<string, ProjectChoice> {
  if (!cwd.startsWith('/')) return map
  const out: Record<string, ProjectChoice> = {}
  for (const [k, v] of Object.entries(map)) if (k !== cwd) out[k] = v
  out[cwd] = { ...choice, model: choice.model || 'auto', worktree: choice.worktree === true }
  const keys = Object.keys(out)
  if (keys.length <= MAX_PROJECT_CHOICES) return out
  for (const k of keys.slice(0, keys.length - MAX_PROJECT_CHOICES)) delete out[k]
  return out
}

/** Build the object that gets written. Normalised, so saving twice is idempotent. */
export function serializeLayout(input: LayoutInput, slices: readonly LayoutSlice[] = []): PersistedLayout {
  const panes = cleanPanes(input.panes)
  return {
    version: LAYOUT_VERSION,
    defaults: DEFAULTS_MARK,
    closes: true,
    window: cleanBounds(input.window),
    systemId: typeof input.systemId === 'string' && input.systemId
      ? input.systemId
      : FALLBACK_SYSTEM_ID,
    terminalFont: cleanFont(input.terminalFont),
    panes,
    projects: cleanProjects(input.projects),
    shelf: cleanShelf(input.shelf ?? {}),
    stage: cleanStage(input.stage, panes.map((p) => p.id)),
    settings: cleanSettings(input.settings),
    spells: cleanSpells(input.spells),
    features: cleanFeatureData(input.features ?? {}, slices, new Set(panes.map((p) => p.id))),
    later: cleanLater(input.later),
    startSeen: cleanStartSeen(input.startSeen),
    ...(cleanBoardRun(input.run) ? { run: cleanBoardRun(input.run) } : {}),
  }
}

/**
 * Parse what was on disk. Null means "no usable layout" - boot fresh.
 *
 * A version mismatch is not an error worth reporting: it is an old harNES's file,
 * and starting fresh is the correct migration until there is a second version.
 */
export function parseLayout(text: string, slices: readonly LayoutSlice[] = [], contributions: readonly SettingContribution[] = []): PersistedLayout | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const d = raw as Record<string, unknown>
  if (d['version'] !== LAYOUT_VERSION) return null
  const panes = cleanPanes(d['panes'])
  const stageRaw = (d['stage'] && typeof d['stage'] === 'object' ? d['stage'] : {}) as Record<string, unknown>
  const projects = cleanProjects(d['projects'])
  return {
    version: LAYOUT_VERSION,
    defaults: DEFAULTS_MARK,
    ...(d['closes'] === true ? { closes: true as const } : {}),
    window: cleanBounds(d['window']),
    systemId: typeof d['systemId'] === 'string' && d['systemId']
      ? d['systemId']
      : FALLBACK_SYSTEM_ID,
    terminalFont: cleanFont(d['terminalFont']),
    panes,
    projects,
    // A file from before the shelf had its own record has no key at all, and
    // gets the backfill once; the next save writes the key, so it never runs
    // again. See backfillShelf.
    shelf: 'shelf' in d ? cleanShelf(d['shelf']) : backfillShelf({}, Object.keys(projects)),
    stage: cleanStage(
      { active: stageRaw['active'], pinned: stageRaw['pinned'], beside: stageRaw['beside'] },
      panes.map((p) => p.id),
    ),
    settings: cleanSettings(d['defaults'] === DEFAULTS_MARK ? d['settings'] : withOldDefaults(d['settings'], contributions)),
    spells: cleanSpells(d['spells']),
    features: cleanFeatureData(readFeatureData(d), slices, new Set(panes.map((p) => p.id))),
    later: cleanLater(d['later']),
    startSeen: cleanStartSeen(d['startSeen']),
    ...(cleanBoardRun(d['run']) ? { run: cleanBoardRun(d['run']) } : {}),
  }
}

/**
 * Drop the panes that cannot come back, keeping the stage consistent with what is
 * left. `survives` answers "is this session still resumable" - in the app, whether
 * its transcript is still on disk.
 *
 * Kept separate from parsing because the answer needs the filesystem, and because
 * "the file was fine, the session is gone" is a different outcome from "the file
 * was corrupt".
 */
export function pruneLayout(
  layout: PersistedLayout,
  survives: (pane: PersistedPane) => boolean,
  slices: readonly LayoutSlice[] = [],
): PersistedLayout {
  const panes = layout.panes.filter(survives)
  return {
    ...layout,
    panes,
    stage: cleanStage(layout.stage, panes.map((p) => p.id)),
    // Same rule as the stage: what names a pane that cannot come back is cleaned.
    features: cleanFeatureData(layout.features, slices, new Set(panes.map((p) => p.id))),
  }
}

/**
 * A RESTORED PANE'S CAPABILITIES, reconciled against the restored membership.
 * Saved caps win over a feature's say for a board saved before panes carried
 * their own; but caps a feature grants only to its members (a summon pair's
 * `acceptInbound`, `guest`, `readOnly`) are dropped from a pane that is not
 * one of them now. Any other capability, configured on its own, is kept.
 */
export function reconcileCaps(
  saved: PaneCaps | undefined,
  member: { caps?: PaneCaps | undefined; grouped: boolean; derived?: ReadonlyArray<keyof PaneCaps> },
): PaneCaps | undefined {
  if (!saved) return member.caps
  if (member.grouped || !member.derived?.length) return saved
  const kept: PaneCaps = { ...saved }
  for (const k of member.derived) delete kept[k]
  return Object.keys(kept).length > 0 ? kept : undefined
}

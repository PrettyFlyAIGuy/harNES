/**
 * The one typed IPC surface, defined once.
 *
 * Main owns PTYs and all file watching; the renderer is a pure view. Every message
 * that crosses the boundary is named here, so neither side can invent one.
 */

import type { Closes, ReopenResult } from '@core/closedPanes'
import type { CastResult } from '@core/cast'
import type { Hud, Mercenary, Session, Terminal, World } from '@shared/types'
import type { System, TerminalFontSetting } from '@core/theme'
import type { Settings } from '@core/settings'
import type { Spell } from '@core/spells'
import type { ModelCatalog } from '@core/models'
import type { StartCheck, StartFailure, StartObservation } from '@core/startFlags'
import type { QuestPick } from '@core/quests'

/** A helper's parent session and account: with its id, its record's whole key. */
export interface HelperWho {
  session?: string | null
  profile?: string | null
  /**
   * The attempt the row showed. Opening its RESULT marks only that
   * attempt seen: a wake before the request arrives makes a newer attempt,
   * which stays unread. Absent: an older renderer (the current attempt).
   */
  attempt?: string | null
}

/** What REPORT shows. `text` is null when the record holds no final message. */
export interface MercReport {
  text: string | null
  file: string | null
  /** What it was asked, when the record says: the whole request (shown folded until WHOLE PROMPT). The row shows only a short title. */
  asked?: string | null
  /** Characters of the request past what `asked` carries: the panel says it is cut. */
  askedCut?: number
  /**
   * Why `text` is null when it is not "nothing written": the
   * record's index is still being built (`pending`), the record, attempt or
   * rows could not be found (`not-found`), or the record is there but could
   * not be read (`unavailable`, round 14). Absent: `text` is the answer, or
   * the whole source holds none.
   */
  status?: ReportStatus
  /**
   * THE LINE THE PANEL DRAWS WHEN `text` IS NULL, in place of its
   * camp's fixed words: the feature's own claim about why there is none ("It
   * printed nothing.", "Output unavailable: its file was not found.", "Still
   * reading its record."). A full sentence; no middle dots. Absent: the
   * camp's words for a whole source that holds nothing.
   */
  none?: string
  /**
   * WHERE THE REST OF A CUT REQUEST IS: the label of the button in
   * this panel that opens it ("SHOW RECORD"), or null/absent when nothing
   * here opens it, and the cut note then only says how much is cut.
   */
  askedRest?: string | null
  /** The line under ASKED when the record holds no request; absent: "No request on record." */
  askedNone?: string
  /** The last command a merc that stalled ran, when one is known. */
  lastRan?: string | null
}

/** A helper's report words when its answer cannot be shown, sent as MercReport.none. */
export const REPORT_WORDS = {
  pending: 'Still reading its record.',
  notFound: 'Its answer could not be found in the record.',
  noRecord: 'Its record could not be found.',
  unavailable: 'Its record could not be read.',
  noRequest: 'No request on record.',
} as const

/** Why a report shows no text, when that is not "nothing written" (MercReport.status). */
export type ReportStatus = 'pending' | 'not-found' | 'unavailable'

/** A report's words for its status: why it shows no answer, when that is not "nothing written". */
export function helperNone(r: { status?: ReportStatus; file: string | null }): string | undefined {
  if (r.status === 'pending') return REPORT_WORDS.pending
  if (r.status === 'unavailable') return REPORT_WORDS.unavailable
  if (r.status === 'not-found') return r.file === null ? REPORT_WORDS.noRecord : REPORT_WORDS.notFound
  return undefined
}

export interface ProjectOption {
  slug: string
  path: string
  sessionCount: number
  lastUsedMs: number
  /**
   * The agent this cartridge will load on, using its own choice or Config.
   *
   * RESOLVED IN MAIN, not derived in the picker. Main is what actually decides
   * at launch, so a picker computing its own answer could show one agent and
   * start another the moment the two rules drifted apart.
   */
  agentId: string
  /** Likewise the model: 'auto' means the agent's own default. */
  model: string
  /**
   * Whether a console loaded here gets its own working copy. See
   * core/worktree for what that buys and what it costs.
   */
  worktree: boolean
  /**
   * Whether isolation is even available: it is a git worktree, so a folder
   * that is not a repository cannot have one.
   *
   * RESOLVED IN MAIN, and the shelf hides the choice when it is false - a
   * control that does nothing is worse than an absent one, because it invites
   * the click.
   */
  git: boolean
  /**
   * True when the cartridge overrides the Config agent and model.
   *
   * The picker says which, because "what this cartridge runs on" and "what
   * everything runs on until told otherwise" look identical on screen and are
   * not the same claim.
   */
  remembered: boolean
}

/** What the window is told when quests are not being saved, or were not readable. */
export interface QuestSaving {
  failing: boolean
  message: string
}

/** The Mac's process list could not be read for a minute or more (main/procHealth). */
export interface ProcUnread {
  since: number
  /** The list of programs itself: worse than not seeing who holds which file. */
  list?: boolean
  message: string
}

export interface AppSnapshot {
  /**
   * THE QUEST REVISION this snapshot publishes (main/revision): its rows, every
   * count, and main's status, keep-alive, quit and CLEAR decisions come from
   * this one revision, so they never describe different sets.
   */
  questRev?: number
  /**
   * Somebody is looking at harNES now (main/presence). Nothing counts as seen
   * while this is false. The page cannot tell by itself: it is told it is
   * visible even while the window is closed. Absent: assume so.
   */
  personHere?: boolean
  sessions: Session[]
  /**
   * Plain shells, kept APART from the party. See types.Terminal: a list of its
   * own is what stops a terminal being counted as a party member by accident.
   */
  terminals: Terminal[]
  hud: Hud
  stage: { active: string | null; pinned: string[] }
  systemId: string
  terminalFont: TerminalFontSetting
  settings: Settings
  spells: Spell[]
  /**
   * When THIS RUN of harNES started, epoch ms.
   *
   * Sent rather than measured in the renderer: a renderer reload would restart
   * a clock kept there, and the bar would quietly claim a fresh session while
   * every pane on it carried on.
   */
  startedAt: number
  /** What each feature in this build reports, by its key. Read through its own accessor. */
  features: Record<string, unknown>
  /**
   * What each agent can be launched on, as the agents themselves said this
   * run. Empty until they have been asked; see main/models.
   */
  models: ModelCatalog
  /**
   * Whether each START row's binary is on the PATH, by agent id: null when it
   * is the agent's own name (not checked). See main/startCheck. Absent before
   * main has looked.
   */
  startFound?: Record<string, boolean | null>
  /** Agents not on this Mac at all, by id: neither the START row's binary nor the agent's own. */
  startMissing?: Record<string, boolean>
  /**
   * Launches of each agent that harNES can tie to their own session records,
   * with the permission mode each recorded, newest first, by agent id. See
   * main/startReport.
   */
  startObserved?: Record<string, StartObservation[]>
  /** The newest launch per agent whose agent quit as it started, with what it printed. */
  startFailures?: Record<string, StartFailure>
  /** Something to say about saving quests (main/questDb). Absent: they are being saved. */
  questSaving?: QuestSaving | null
  /** The process list cannot be read, so quests may be late or missed. Absent: it can. */
  procUnread?: ProcUnread | null
  /** Named logins whose settings.json cannot be read, and was left alone. See main/loginSettings. */
  loginsUnread?: Array<{ login: string; file: string }>
  /**
   * Quests no pane on the board owns, in the board's own windows: DETACHED
   * (its pane was closed) and OWNER UNKNOWN. `id` is the pseudo pane id
   * (core/quests ORPHAN_DETACHED, ORPHAN_UNKNOWN) that CLEAR and a feature's
   * questCamps are asked with. Absent or empty: nothing to show.
   */
  orphans?: Array<{ id: string; title: string; mercs: Mercenary[] }>
  /** What main says of each uncollected ending, by core/questView askKey: null while it waits on its agent, since when it asks, `reading` while its chat is not read yet, or filed. */
  questAsks?: Record<string, number | null | 'reading' | 'filed'>
  /** Those of them that ask because harNES cannot read the chat that would say more. */
  questsUnreadable?: string[]
  /** The panes the owner ejected lately (core/closedPanes). */
  closedPanes?: Closes
  /** Put away until tomorrow, and come back but not looked at (core/later): pane ids, and core/questView NOBODYS. */
  later?: { away: string[]; back: Record<string, 'day' | 'asked'> }
}

export interface CreateSessionRequest {
  cwd: string
  account?: string | null
  /** Chosen by hand with LOAD FOLDER: it goes on the shelf wherever it is. */
  chosen?: boolean
}

/** About a drop. `ask`: it stays up, and can be answered. See main/attach. */
export interface AttachNote { pane: string; say: string | null; ask?: 'wait' | 'add' }

/** Renderer -> main. */
export interface HarnesApi {
  getSnapshot(): Promise<AppSnapshot>
  createSession(req: CreateSessionRequest): Promise<string>
  /**
   * Load without asking where. `from` is the pane whose cwd and account the new
   * one inherits; null means the directory harNES itself was launched in.
   */
  loadHere(from: string | null): Promise<string>
  /**
   * Open an agent pane's folder in another agent, beside it (⌥⌘N). `agentId`
   * names which; absent, the first that is not the pane's own. Null when
   * nothing opened: a terminal, or an agent not on this Mac (the party says so).
   */
  openOther(from: string, agentId?: string): Promise<string | null>
  /**
   * Open a plain shell on the stage. `from` is the pane whose directory it
   * starts in; null means home. Never a party member - see types.Terminal.
   */
  openTerminal(from: string | null): Promise<string>
  /**
   * Pick any directory from disk, for a project the picker cannot know about.
   *
   * The cartridge drawer is built from directories Claude Code has ALREADY run
   * in, which is most of what you want and cannot be all of it: a project you
   * have never opened has no record, so it has no cartridge, so there is no way
   * in. Returns the chosen path, or null if the dialog was dismissed.
   */
  browseForProject(): Promise<string | null>
  /**
   * The folder a dropped path means. A directory is itself; a file is the
   * directory holding it. Null when the path is neither, or is gone.
   */
  folderForDrop(path: string): Promise<string | null>
  /**
   * EJECT. Closes the pane and takes its whole process tree with it - the
   * agent, the shell, and any server either of them left listening on a port.
   * A closed pane that leaves a dev server squatting on 3000 is the failure
   * this exists to end.
   */
  closeSession(sessionId: string): Promise<void>
  /** Open http://localhost:<port> in the default browser. */
  openPort(port: number): Promise<void>
  /** Open a URL from the terminal in the default browser. http(s) only. */
  openUrl(url: string): Promise<void>
  /** CONFIG's TEST on NOTIFY: one banner, now. */
  testBanner(): Promise<void>
  /** Open macOS's notification settings for harNES. */
  bannerSettings(): Promise<void>
  /** A banner for several panes was clicked: show what needs you. */
  onShowNeeds(cb: () => void): () => void
  /** Stop the server a pane has on a port. Refuses pids outside the pane's tree. */
  killPort(sessionId: string, port: number): Promise<boolean>
  write(sessionId: string, data: string): void
  resize(sessionId: string, cols: number, rows: number): void
  setActive(sessionId: string): Promise<void>
  /**
   * Reorder the party by hand. Takes the FULL desired order rather than a
   * from/to pair: the renderer already knows the arrangement it is showing, and
   * sending it whole means main never has to reconstruct drag arithmetic that
   * could disagree with what is on screen.
   */
  setPartyOrder(sessionIds: string[]): Promise<void>
  /** Pin or unpin a session to the top of the rail. */
  toggleRailPin(sessionId: string): Promise<void>
  /** Name a pane yourself. Empty clears it. See Session.label. */
  setLabel(sessionId: string, label: string): Promise<void>
  /** LATER: put these away until tomorrow. See core/later. */
  putLater(ids: string[]): Promise<void>
  /** REOPEN an ejected pane with its chat: the pane's id, or why not. */
  reopenPane(label: string, at: number): Promise<ReopenResult>
  /** Bring these back. `opened`: because one of them was opened. */
  bringBack(ids: string[], opened: boolean): Promise<void>
  /** SPLIT. False: the stage is full, and nothing changed. */
  togglePin(sessionId: string): Promise<boolean>
  markSeen(sessionId: string): void
  /** Report a pane's RENDERED screen so main can run the status scan on it. */
  reportScreen(sessionId: string, text: string, upTo?: number): void
  /** The window has just begun listening, so whatever it was owed before is forgotten. */
  outputReady(): void
  /** The window has parsed this much of a pane's output. See core/flow. */
  outputAck(sessionId: string, bytes: number): void
  /**
   * Forward renderer log lines to main, which owns the log file. Batched by the
   * caller - see renderer/log.ts - so this is not one message per line.
   */
  log(entries: Array<{ lvl: string; msg: string; ctx?: Record<string, unknown> }>): void
  /** The on-disk path of a dropped File, or '' when it has none (pasted data). */
  pathForFile(file: File): string
  /** Save pasted bytes under ~/.harnes/attachments and return the path. */
  saveAttachment(bytes: Uint8Array, mime: string): Promise<string>
  /**
   * Put files into a pane, the way its program takes them, and see that they got
   * there. Answers once they have, or with why not. See main/attach.
   */
  attach(sessionId: string, files: Array<{ path: string; picture: boolean }>): Promise<{ ok: boolean; say?: string }>
  /** What there is to say about a drop on its way into a pane; null: nothing any more. */
  onAttachNote(cb: (note: AttachNote) => void): () => void
  /** Said to a note that asks: put the files in now, or let go of them. */
  attachAnswer(sessionId: string, what: 'add' | 'cancel'): void
  setSystem(id: string): Promise<void>
  /** Change one setting. An unknown key is ignored, never invented. */
  setSetting(key: string, value: unknown): Promise<void>
  /**
   * Put every row CONFIG shows a value for back to what harNES ships with.
   * Favorites, the spell bar and the roster are untouched - see
   * core/settings resettableKeys.
   */
  resetSettings(): Promise<void>
  /**
   * Cast a spell into a pane: type its prompt at the pane's PTY.
   *
   * Main resolves the id against the book it owns rather than accepting text from
   * the renderer - the renderer may name a spell, but it may not put arbitrary
   * keystrokes into a session.
   */
  /** `send: false`: only insert it, whatever the spell says. What happened comes back (core/cast). */
  castSpell(sessionId: string, spellId: string, opts?: { send?: boolean }): Promise<CastResult>
  /** Write the whole book. The renderer edits a copy and sends it back. */
  setSpells(spells: Spell[]): Promise<void>
  /**
   * A finished merc's report: what it said when it finished, as text, and the
   * record it came from. Marks the merc read. Opens nothing.
   */
  /** `live`: the merc is still running (TASK ▾), so reading it does not count as its report seen. */
  /**
   * `who`: the helper's parent session and account, when the row knows them.
   * Helper ids recur across sessions; with them the right record is read.
   */
  openReport(sessionId: string, agentKey: string, live?: boolean, who?: HelperWho): Promise<MercReport | null>
  /** Show a merc's record in Finder. */
  revealReport(sessionId: string, agentKey: string, who?: HelperWho): Promise<void>
  /**
   * Sweep the finished quests out of these sessions' logs, and say how many
   * rows went. The renderer names the sessions it is showing, because CLEAR
   * clears what you can see - clearing a group the filter is hiding would be
   * the control doing more than it says.
   *
   * `picks` (core/quests QuestPick), when given, are the exact rows CLEAR
   * takes, each on the attempt it was drawn at: a filtered view never sweeps
   * the rows it hides. Without them, every finished row of those sessions.
   */
  clearQuests(sessionIds: string[], picks?: QuestPick[]): Promise<number>
  /**
   * The log listed these helper rows long enough while following their pane:
   * a cut-off or lost one moves on (core/subagents seenOnSight).
   */
  questsSeen(sessionId: string, picks: QuestPick[]): void
  /** Quests no pane owns, drawn whole enough to read (core/questView askKey), and since when. Main decides whether anybody looked. */
  questsLooked(shown: Array<{ key: string; since: number }>): void
  getWorlds(): Promise<World[]>
  listAccounts(): Promise<string[]>
  /**
   * Make a new auth profile and return the updated list. A profile is a config
   * dir harNES owns under ~/.harnes/profiles/<name>; a pane loaded on it gets
   * its own keychain entry, so `/login` there touches nobody else.
   */
  createAccount(name: string): Promise<string[]>
  /**
   * Systems loaded from the user's theme directory.
   *
   * Sent over IPC rather than shared, because the registry is module state and
   * main and the renderer are different PROCESSES with different copies of it.
   * Main registering a theme did nothing for the picker, which cycled the
   * built-ins and silently skipped every user theme - the exact failure an
   * extension point must not have.
   */
  listUserSystems(): Promise<System[]>
  listProjects(): Promise<ProjectOption[]>
  /**
   * Change what a cartridge loads on, remembered for that project.
   *
   * Takes effect on the NEXT load - a console already on the board owns its
   * agent and model for life, which is the same rule CONFIG has always followed.
   */
  setProjectChoice(path: string, agentId: string, model: string, worktree: boolean, rememberHarness: boolean): Promise<void>
  /**
   * Take cartridges off the shelf, put them back, or (un)favorite them.
   *
   * EACH IS ONE OPERATION IN MAIN, applied to the state main holds now. The
   * renderer used to send a whole replacement list built from the snapshot it
   * last saw, so two changes in quick succession could each be built from the
   * same old list and the second would undo the first.
   */
  hideProjects(paths: string[]): Promise<void>
  /** Unhide, and put each on harNES's own shelf so it always comes back. */
  restoreProjects(paths: string[]): Promise<void>
  /** Sets, never flips: every path ends favorite (or not), whatever it was. */
  setFavorite(paths: string[], on: boolean): Promise<void>

  /** Ask the agents for their model lists again, unless that was just done. */
  refreshModels(): Promise<void>
  /**
   * Ask the agent whether a START line will start, using its own parser and
   * starting nothing. See main/startProbe.
   */
  checkStart(agentId: string, line: string): Promise<StartCheck>
  /** Put away the note about a launch that quit as it started. */
  dismissStartFailure(agentId: string): Promise<void>
  /** The line about many agents cut off together: read. Their cards go on saying it. */
  dismissCutOff(): Promise<void>
  /** TRY AGAIN: start panes that were not started (Session.notStarted). */
  tryStart(paneIds: string[]): Promise<void>

  /** Main -> renderer. Each returns an unsubscribe. */
  /** `print`: the output's number, which goes back with the first report it is in. See main/screens. */
  onOutput(cb: (sessionId: string, chunk: string, print?: number) => void): () => void
  onSnapshot(cb: (snapshot: AppSnapshot) => void): () => void
  onExit(cb: (sessionId: string, code: number) => void): () => void
}

/** Channel names, so a typo cannot silently break a route. */
export const CH = {
  snapshot: 'harnes:snapshot',
  getSnapshot: 'harnes:getSnapshot',
  createSession: 'harnes:createSession',
  loadHere: 'harnes:loadHere',
  openOther: 'harnes:openOther',
  openTerminal: 'harnes:openTerminal',
  browseForProject: 'harnes:browseForProject',
  folderForDrop: 'harnes:folderForDrop',
  closeSession: 'harnes:closeSession',
  openPort: 'harnes:openPort',
  openUrl: 'harnes:openUrl',
  testBanner: 'harnes:testBanner',
  bannerSettings: 'harnes:bannerSettings',
  showNeeds: 'harnes:showNeeds',
  killPort: 'harnes:killPort',
  write: 'harnes:write',
  resize: 'harnes:resize',
  setActive: 'harnes:setActive',
  setPartyOrder: 'harnes:setPartyOrder',
  toggleRailPin: 'harnes:toggleRailPin',
  setLabel: 'harnes:setLabel',
  putLater: 'harnes:putLater',
  reopenPane: 'harnes:reopenPane',
  bringBack: 'harnes:bringBack',
  togglePin: 'harnes:togglePin',
  markSeen: 'harnes:markSeen',
  reportScreen: 'harnes:reportScreen',
  outputAck: 'harnes:outputAck',
  outputReady: 'harnes:outputReady',
  log: 'harnes:log',
  saveAttachment: 'harnes:saveAttachment',
  attach: 'harnes:attach',
  attachNote: 'harnes:attachNote',
  attachAnswer: 'harnes:attachAnswer',
  setSystem: 'harnes:setSystem',
  setSetting: 'harnes:setSetting',
  resetSettings: 'harnes:resetSettings',
  castSpell: 'harnes:castSpell',
  setSpells: 'harnes:setSpells',
  openReport: 'harnes:openReport',
  revealReport: 'harnes:revealReport',
  clearQuests: 'harnes:clearQuests',
  questsSeen: 'harnes:questsSeen',
  questsLooked: 'harnes:questsLooked',
  getWorlds: 'harnes:getWorlds',
  listAccounts: 'harnes:listAccounts',
  createAccount: 'harnes:createAccount',
  listUserSystems: 'harnes:listUserSystems',
  listProjects: 'harnes:listProjects',
  setProjectChoice: 'harnes:setProjectChoice',
  hideProjects: 'harnes:hideProjects',
  restoreProjects: 'harnes:restoreProjects',
  setFavorite: 'harnes:setFavorite',
  refreshModels: 'harnes:refreshModels',
  checkStart: 'harnes:checkStart',
  dismissStartFailure: 'harnes:dismissStartFailure',
  dismissCutOff: 'harnes:dismissCutOff',
  tryStart: 'harnes:tryStart',
  output: 'harnes:output',
  exit: 'harnes:exit',
} as const

declare global {
  interface Window {
    harnes: HarnesApi
  }
}

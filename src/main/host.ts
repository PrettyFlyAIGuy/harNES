/**
 * WHAT A FEATURE MAY ASK OF THE MAIN PROCESS, and what it may offer back. A
 * feature is handed a MainHost when the app starts; every hook it returns is
 * optional, and with no features at all the app runs exactly as itself.
 *
 * A feature may import the host's own modules (`main/panes`, `main/watcher`...)
 * but never `main/index`.
 */

import type { DecidedBy } from './deciding'
import type { MercList, MercWork } from '@core/subagents'
import type { PaneGroup } from '@core/groups'
import type { NeedsReason, SessionStatus } from '@shared/types'
import type { Settings } from '@core/settings'
import type { QuestChange, Teardown, TeardownAttempt, QuestRecord } from '@core/quests'
import type { Board } from './board'
import type { IpcRouter } from './ipc/router'
import type { CreateOptions } from './lifecycle'
import type { Pane } from './panes'
import type { RestoredMember } from './restore'
import type { QuestTexts } from './questLog'

/**
 * WHAT HAPPENED ON THE BOARD, typed, for features to listen to (see main/events).
 * Each names a fact, never a reaction to it: the sound feature hears these, and
 * removing it changes nothing about who says them.
 */
export interface HostEvents {
  /**
   * A pane's status moved, on the status tick. `seen`: on stage in a focused
   * window. `alert`: core/hud shouldAlert said this is worth interrupting for
   * (a fresh HELP or FAILED you cannot see), the same gate NOTIFY uses.
   */
  status: {
    paneId: string
    status: SessionStatus
    needsReason: NeedsReason | null
    wasStatus: SessionStatus
    wasReason: NeedsReason | null
    seen: boolean
    alert: boolean
    /** Put away until tomorrow (core/later) with nothing new to ask: no sound is owed. */
    later?: boolean
    /**
     * Since the pane last went WORKING, something ended in a success harNES saw
     * happen live, after the restore baseline: its own turn, or a row seen at
     * work and then DONE. A DONE reached by work that was lost, stopped, or
     * found already over in history is not one. Absent: not known (counts as yes).
     */
    success?: boolean
  }
  /** A spell was cast into a pane and typed. */
  cast: { paneId: string; spellId: string }
  /** A summoned pair ended on its reviewer's final verdict. */
  verdict: { partyId: string; verdict: string }
  /** A Codex job an agent started has finished. */
  'job-done': { paneId: string; jobId: string }
  /**
   * A pane was ejected and its processes stopped. A feature keeping quest
   * records detaches that pane's outstanding ones (core/quests detachPane),
   * keeping `label` so the board's DETACHED window can say whose they were.
   */
  'pane-ejected': {
    paneId: string
    label: string
    /**
     * Every session the pane was showing or had bound: its own and
     * each older one its watchers still followed, the transcript's absolute
     * path. A feature that had not read the pane yet reads these itself.
     */
    sessions: Array<{ transcript: string; profile: string | null; owner: 'proved' | 'guessed' }>
    /** Its folder. */
    cwd?: string
    /** The owner closed it, or it went by itself. What an owner's close stops does not ask for them. */
    by?: 'owner' | 'itself'
    /** The moment of an owner's close (main/closedPanes): every row of it is detached then. Absent: now. */
    at?: number
    /** The processes the eject signalled. Absent or null: not known. */
    stopped?: readonly number[] | null
    /** A feature says so when the eject did stop a row of its list (core/closedPanes ClosedPane.list). */
    over?: (kind: string, id: string) => void
    /** Its agent had died on its own by then (Pane.diedAt): what ran in it went with that, not with this close. */
    died?: number
  }
}
export type HostEventName = keyof HostEvents

/** How a banner about to go up should behave, as a feature would have it. */
export interface NoticeChoice {
  /** False keeps it down (quiet hours). */
  show: boolean
  /** True raises it without the system sound (one is already playing, or none is wanted). */
  silent: boolean
}

export interface MainHost {
  panes: Map<string, Pane>
  board: Board
  createSession(cwd: string, account: string | null, opts?: CreateOptions): Promise<string>
  /** Panes that belong together, as the features report them. */
  groups(): PaneGroup[]
  /** You spoke to this pane. */
  markPrompt(id: string): void
  /** Something the board shows has moved. */
  push(): void
  /** The settings as they stand, features' own included. */
  settings?(): Settings
  /**
   * The environment a command run from main should get: the login shell's
   * PATH, which a GUI launch does not have.
   */
  env?(): Promise<NodeJS.ProcessEnv>
  /** Show a file in Finder. */
  reveal?(file: string): void
  /**
   * ANOTHER FEATURE ALREADY LISTS THIS, by an id the work carries (a Codex
   * session id). One job can be seen twice - a `codex exec` an agent started
   * in the background is both a Codex job and a background shell - and the
   * board must list it once. The more specific feature claims it; the other
   * asks here and leaves it out. With the claiming feature removed nothing is
   * claimed, and the work shows the other way again. Never the asker's own claims.
   */
  claimed?(id: string): boolean
  /**
   * The work another feature claims by this id has ENDED (its row says DONE,
   * FAILED, STOPPED...): a wrapper still running after it, a shell that ran
   * `codex exec`, is then its own work again. False while it runs or when no
   * feature claims it.
   */
  claimEnded?(id: string): boolean
  /**
   * WHAT A PANE STILL HAS RUNNING, counted the one way every count on the
   * board is (core/subagents mercWork): its own subagents and every feature's
   * list - Codex jobs, background shells not serving a port. The same number
   * its status, its card and the eject guard read.
   */
  work?(paneId: string): MercWork
  /**
   * A QUEST RECORD CHANGED, as it now stands (core/quests QuestChange). Every
   * feature that keeps records says so from the one place it writes them, for
   * the quest database. Not for what a restore reads back. Must not throw.
   */
  onQuestRecord?(r: QuestRecord, why: QuestChange): void
  /**
   * IS ALL OF THAT ON DISK NOW? Ask before saving how far a source was read, if what was read is not kept with it: only
   * on yes. Absent: there is no quest database.
   */
  questsKept?(): boolean
  /** Listen to the board. Returns the way to stop. See HostEvents. */
  on?<K extends HostEventName>(name: K, fn: (e: HostEvents[K]) => void): () => void
  /** Say what happened, for anyone listening. See HostEvents. */
  emit?<K extends HostEventName>(name: K, e: HostEvents[K]): void
  /** The saved board has finished coming back. Before then, nothing on it is news. */
  settled?(): boolean
  /**
   * HARNES'S RECORDED QUITS (core/quests Teardown), oldest first: the only
   * evidence a feature may use to say harNES's own quit stopped something.
   */
  teardowns?(): readonly Teardown[]
  /** The window has focus and is on screen. */
  windowFocused?(): boolean
  /** The window is on the screen: not closed, hidden or minimized. Behind other windows counts as on it. */
  windowShown?(): boolean
  /**
   * SOMEBODY IS LOOKING AT harNES NOW (main/presence): the window has the focus
   * and somebody has used the Mac in the last minute. Ask this, not
   * windowFocused, before counting anything as seen. Absent: assume so.
   */
  personHere?(): boolean
  /** Only the current app window and its main frame may access private data. */
  trusted?(event: unknown): boolean
  /** This pane is on stage (active or pinned). */
  visible?(paneId: string): boolean
  /**
   * The pane's screen as main has it is what it shows NOW: the window is there,
   * has reported it, and keeps up. False: type nothing into it. See main/screens.
   */
  screenLive?(paneId: string): boolean
  /** ...and is of all the pane has printed so far, to the last byte: what an Enter needs. */
  screenCurrent?(paneId: string): boolean
  /** What stands in its prompt box, no key or paste put there: the agent's own suggestion. See main/box. */
  boxNobodys?(paneId: string): boolean
  /** Type into a pane for harNES itself: a line of its own, or that line's Return. A line left without one keeps spells out (main/box). */
  typeOwn?(paneId: string, data: string): boolean
  /**
   * A macOS banner about the Mac rather than a pane (open files running out).
   * A click brings the window forward. Never throws; a refused banner is dropped.
   */
  banner?(text: { title: string; body: string }): void
}

export interface HelpItem { label: string; click(): void }

export interface FeatureHandle {
  /** Panes that belong together, which the host keeps as one. See core/groups. */
  groups?(): PaneGroup[]
  /** What the window reads, as `snapshot.features[key]`. */
  snapshot?(): unknown
  /** What is saved, as `layout.features[key]`, and handed to `restore` next launch. */
  persist?(): unknown
  /**
   * QUESTS `persist` LEAVES OUT, for the quest database (main/questLog), which
   * keeps every one: those that ended cleanly and are listed no more, or past
   * the cut. Asked once a second beside the `records` in what `persist`
   * answers, and must change nothing. Repeating one of those is harmless.
   */
  questRecords?(): QuestRecord[]
  /**
   * WHAT THIS QUEST WAS ASKED AND WHAT CAME OF IT, of that very attempt, for the
   * quest database: asked once, after it ended. Must mark nothing as seen.
   * `later`: its record is still being read. Null: not this feature's, or gone.
   */
  questTexts?(r: QuestRecord): Promise<QuestTexts | 'later' | null>
  /** Every reading pass. */
  tick?(): Promise<void> | void
  /** What this feature says about a pane on a saved board, before it launches. */
  member?(saved: unknown, paneId: string): RestoredMember | null
  /** The saved board was read at launch, whether or not its panes will come back. */
  loaded?(saved: unknown): void
  /** Every saved pane exists and the stage is back. */
  restore?(saved: unknown): void
  /** The demo board is up: state whatever this feature shows on it. */
  demo?(now: number): void
  /**
   * Why quitting now would lose work, in a sentence each. Asked when the app
   * is about to quit; any answer means the user is asked first.
   */
  quitReasons?(): string[]
  /**
   * HARNES IS QUITTING NOW: the attempts of this feature's own that are at
   * work and will be stopped, by record key (core/quests questKey) and
   * attempt. They go into the recorded teardown's `covered` list, and only
   * covered attempts (or processes in its `processes` list) may later read
   * "stopped when harNES quit". Synchronous: asked once, during shutdown.
   */
  atTeardown?(): TeardownAttempt[]
  /** This feature lists the work `id` names as a row of its own. See MainHost.claimed. */
  claims?(id: string): boolean
  /** The work `id` names, which this feature claims, has ended. See MainHost.claimEnded. */
  claimEnded?(id: string): boolean
  /**
   * The work this feature knows of for a pane, as lists for core/subagents
   * mercWork: the same mercs its window camp draws (Codex jobs; shells as a
   * list that `counts: false`). See MainHost.work.
   */
  workLists?(paneId: string): MercList[]
  /**
   * This feature's first full read of a pane's history is still going, so its
   * rows and counts for that pane may be incomplete (the log says READING
   * HISTORY, and counts say RECORDED). Absent: never reading.
   */
  reading?(paneId: string): boolean
  /** The files that say whether the agent of this ended work (its id) was told: how far they are read. Null: read, or none. */
  deciding?(id: string): DecidedBy | null
  ipc?(ipc: IpcRouter): void
  /**
   * THE OWNER'S MARKS BEFORE THE BOARD SETTLES. Until a restore
   * settles the layout is never saved, so a CLEAR or a seen mark made in that
   * window lived only in memory. Given what the saved layout holds under this
   * feature's key, answer it with this run's CLEAR and seen marks applied and
   * nothing else changed; `print` names the marks (unchanged print: nothing
   * new to write). Null or absent: nothing to add. The host writes it into the
   * saved layout, panes untouched.
   */
  ownerMarks?(saved: unknown): { data: unknown; print: string } | null
  /**
   * A NOTIFY banner is about to go up for this pane. Answer to keep it down or
   * make it silent; no answer leaves it as the host would show it. Any feature
   * keeping it down keeps it down; any asking for silence gets silence.
   */
  notice?(n: { paneId: string; reason: NeedsReason | null }): NoticeChoice | null
  /**
   * Extra arguments for an agent pane about to launch, after the adapter's own.
   * Asked at every launch and resume; an empty list adds nothing. Removing the
   * feature removes the arguments.
   */
  launchArgs?(launch: { paneId: string; agentId: string }): string[]
  /** Lines for the menu bar's Help menu. Asked once, as the menu is made; harNES comes forward before `click`. */
  helpItems?(): HelpItem[]
}

export interface MainFeature {
  key: string
  start(host: MainHost): FeatureHandle
}


/**
 * A PANE'S LIFE: launching it, parking and waking it, and ending it. The one place
 * that decides what gets started, so the agent, its flags and its folder are all
 * chosen here and the adapter is asked for the command.
 *
 * The PTY and the process table are passed in, so what a launch would run can be
 * tested without running it.
 */

import type { CutOff } from '@core/cutOff'
import { steadyNow } from '@core/steadyClock'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { declinedTrust, endedText, endedUnasked, FOLDER_GONE, interrupted, lastSaid, NEW_CHAT, SAME_CHAT } from '@core/agentEnd'
import { DEFAULT_AGENT_ID, getAdapter } from '../agents'
import { NODE_FS } from '../agents/nodeFs'
import { pickForSeat, type Archetype } from '@core/archetypes'
import { loadEffects, resolveLaunchChoice } from '@core/layout'
import { launchChoice } from '@core/models'
import type { ProcessRow } from '@core/ports'
import { isVisible, reconcile, removeSession as stageRemove, setActive as stageSetActive, takesPlaceOf, type StageState } from '@core/stage'
import { Standby, dueToWake } from '@core/standby'
import type { NotRunning, PaneCaps } from '@shared/types'
import type { Board } from './board'
import { plainLines } from '@core/startFlags'
import { runPrelaunch } from './launch'
import { log } from './log'
import { bindingIsGuess, newPane, nextPartySlot, type Pane } from './panes'
import { forgetRole } from './ports'
import type { Prefs } from './prefs'
import { agentMissing, agentStart, defaultLaunch, notePath, startKey } from './startCheck'
import { BOOT_MS, certainRecord, noteBoot, noteExit, noteFound, noteLoginDone, noteLoginStop, noteMissing } from './startReport'
import { realFolder, sessionSlug } from './realFolder'
import { loginStopText, mergeStart, missingAgentText } from '@core/startCommand'
import { ensureProfile, harnesHome, profileDir } from './profiles'
import type { PaneSize, PaneSizes } from './paneSize'
import type { spawnPty as SpawnPty } from './pty'
import { SessionWatcher, projectsRootFor } from './watcher'
import type { QuestStore } from './quests'
import { restoredBinding } from '@core/binding'
import { composerDraft } from '@core/status'
import { isProof } from '@core/chatOwner'
import { ensureWorktree } from './worktree'

export interface CreateOptions {
  /** Resume an existing conversation instead of dictating a new id (restore). */
  resumeId?: string | null
  /**
   * A RESTORED pane's own id, when it is not the conversation it resumes (round
   * 7): a promoted terminal comes back on the id the stage, features and quest
   * marks name. With no resumeId it is a restored pane whose session was only
   * guessed: it starts a fresh conversation when opened. Absent: the pane's id
   * is its session id, as for every pane harNES launched.
   */
  paneId?: string | null
  /** A restored pane whose chat is gone: it starts a new one. See Pane.lostChat. */
  lostChat?: { id: string; say: string | null }
  /** Keep a restored pane in the rail position it had last run. */
  slot?: number
  /** Restore a pane that was pinned to the top of the rail. */
  railPinned?: boolean
  /** Restore the name you gave it. */
  label?: string | null
  /** Restore when you last spoke to it. */
  lastPromptAt?: number | null
  /** Its agent was cut off in the middle of a turn (Pane.cutOff). One object from parked to started: what was seen stays seen. */
  cutOff?: CutOff
  /** Its agent had died when harNES quit (Pane.diedAt). */
  diedAt?: number
  /** Restore when its agent last did anything. */
  lastActivityAt?: number | null
  /** Which agent this pane runs. Restored panes carry their original. */
  agentId?: string | null
  /**
   * The model to launch with, or 'auto' for the agent's own default. Restored
   * panes carry the one they ran; a new pane takes the project's memory.
   */
  model?: string | null
  /** How hard it thinks, or 'auto'/null for the agent's own default. A summon's choice. */
  effort?: string | null
  /**
   * Open without taking the stage: the active pane stays active. A summon's
   * partner opens beside the pane that called it, and the caller keeps the
   * selection and the keyboard (live test 2026-12-04, issue 6).
   */
  beside?: boolean
  /** Restored panes carry the class they were loaded as; new ones take the setting. */
  archetype?: string | null
  /** A restored pane's RANDOM pick. A new pane gets one here when the party is in RANDOM mode. */
  randomClass?: string | null
  /** A restored pane's first reported model. See Pane.firstModel. */
  firstModel?: string | null
  /** What it must be launched able to do. See shared/types PaneCaps. */
  caps?: PaneCaps
  /** A restored pane's saved binding (core/binding restoredBinding). */
  binding?: { sessionId: string; generation: number }
  /**
   * Put the pane on the board now and start its process when it is opened.
   * Restore only - see core/standby.
   */
  standby?: boolean
  /**
   * The folder was chosen by hand with LOAD FOLDER. Its cartridge shows even
   * where the found-by-transcript rule would not offer it. See layout.ShelfEntry.
   */
  chosen?: boolean
  /**
   * A pane that is only of use running (a summon's partner): if its login cannot
   * be prepared it is not kept, and whoever asked is told by its absence.
   */
  runningOrNothing?: boolean
}

/** Characters kept of the end of a pane's output. */
const LAST_OUT = 2_000

export interface LifecycleDeps {
  panes: Map<string, Pane>
  board: Board
  prefs: Prefs
  spawnPty: typeof SpawnPty
  killPty(id: string): void
  ptyPid(id: string): number | null
  loginShellPath(): Promise<string>
  /** Look for the agent before starting it, and say so when it is not there. Absent: it is not looked for. */
  agentMissing?: typeof agentMissing
  /** Is this folder certainly not there? Absent: it is not looked for. */
  folderMissing?(dir: string): boolean
  /** The user's shell has not finished starting, so a missing agent may turn up. See main/shellPath. */
  shellPathPending?(): boolean
  processTable(): Promise<ReadonlyMap<number, ProcessRow> | null>
  killTree(shellPid: number, table: ReadonlyMap<number, ProcessRow>): number[]
  /** Tell the window a pane has ended. */
  sendExit(id: string, code: number): void
  /** The saved board has finished coming back. */
  settled(): boolean
  push(urgent?: boolean): void
  /** What the window has measured (main/paneSize). Absent: every process starts at the usual size. */
  sizes?: PaneSizes
  /**
   * On screen now, the stage as SHOWN: the stored stage plus a duo's partner
   * (core/stage withCompanions). Defaults to the stored stage alone.
   */
  visible?(id: string): boolean
  /** Features' extra arguments for an agent pane about to launch (main/host launchArgs). */
  launchArgs?(launch: { paneId: string; agentId: string }): string[]
  /** The board's quest records, handed to every watcher. Omitted: each keeps its own. */
  quests?: QuestStore
  /**
   * harNES is quitting: set before the teardown signals anything. A pane's
   * exit from then on is the app stopping it, never a failed restore.
   */
  quitting?(): boolean
  /**
   * A pane LEFT THE BOARD, by any way (eject, its agent or shell exiting):
   * called once per pane, after its processes were stopped or had ended. Its
   * outstanding work is DETACHED; its finished rows go with it.
   */
  ejected?(pane: Pane, by?: 'owner' | 'itself', stopped?: readonly number[] | null): void
}

export interface Lifecycle {
  standby: Standby
  createSession(cwd: string, account: string | null, opts?: CreateOptions): Promise<string>
  createTerminal(from: string | null): Promise<string>
  /** A restored pane whose creation threw before it reached the board: kept, parked (see keepUnstarted). */
  keepUnstarted(cwd: string, account: string | null, opts: CreateOptions): void
  /** TRY AGAIN: start these panes now, if they are waiting to be. */
  tryStart(ids: readonly string[]): Promise<void>
  /** Start every parked pane now on stage. */
  wakeVisible(): void
  markPrompt(id: string): void
  /** Input from the owner reached this pane (the window's keyboard, a paste, a spell): counted per launch. */
  noteInput(id: string, data: string): void
  eject(id: string): Promise<void>
}

export function createLifecycle(deps: LifecycleDeps): Lifecycle {
  const { panes, board, prefs, spawnPty, killPty, ptyPid, loginShellPath, processTable, killTree, sendExit, settled, push } = deps
  /**
   * Restored panes whose process has not started yet. A map of its own rather
   * than a field on Pane: a parked pane is an ordinary pane in every other
   * respect, and the only thing that differs is a launch still owed. See
   * core/standby.
   */
  const standby = new Standby()

  /**
   * Start every parked pane that is now on the stage.
   *
   * NOT DURING RESTORE. Each restored pane takes the stage as it is created, so a
   * push landing mid-restore would start whichever pane happened to be passing
   * through - one process nobody opened. The saved stage is applied when the
   * board is complete, and the push that follows starts the panes on it.
   */
  function wakeVisible(): void {
    if (!settled()) return
    const shown = shownNow()
    // A failed restored pane parked while on screen waits until the owner opens it again (parkFailed).
    for (const id of [...untilOpened]) if (!shown(id) || !standby.has(id)) untilOpened.delete(id)
    // One whose agent died waits for its button: opened by a click on its card, nobody would read why.
    for (const id of dueToWake(standby.ids().filter((id) => !untilOpened.has(id) && !waitsForButton(id)), shown)) void wake(id)
  }

  /** Its agent died once it was up: only the button opens it again. */
  const buttonOnly = new WeakSet<Pane>()
  const waitsForButton = (id: string): boolean => {
    const pane = panes.get(id)
    return !!pane && pane.notStarted?.why === 'ended' && buttonOnly.has(pane)
  }

  const shownNow = () => deps.visible ?? ((id: string) => isVisible(board.stage, id))

  /**
   * Restored panes that could not start, parked while on screen: not woken
   * again until they have left the screen and the owner opens them, so a
   * launch that fails at once is never retried in a loop.
   */
  const untilOpened = new Set<string>()

  /**
   * THE SIZE THIS PANE'S PROCESS STARTS AT: its own when the window has said it,
   * or that of the pane whose place it takes. A pane about to take the stage that
   * neither answers for goes on it now, and is waited for briefly (main/paneSize).
   * One that starts out of sight waits for nothing. `takes`: a new pane, on its
   * way to the stage. Empty: nothing is known, and it starts as large as ever.
   */
  async function startSize(id: string, takes: boolean): Promise<Partial<PaneSize>> {
    const { sizes } = deps
    if (!sizes) return {}
    const known = sizes.of(id) ?? sizes.of(takesPlaceOf(board.stage, id))
    if (known) return known
    if (!settled()) return {}
    if (takes && board.stage.active !== id) {
      board.stage = stageSetActive(board.stage, id)
      push(true)
    }
    return (shownNow()(id) ? await sizes.wait(id) : null) ?? {}
  }
  /** A new pane that could not start leaves the stage as it found it. */
  const backTo = (was: StageState, id: string): void => { if (board.stage.active === id) board.stage = was }

  /** Panes the app itself is stopping (eject): their exit is never a failed restore. */
  const stopping = new Set<string>()
  /** Panes already taken off the board: removal runs once per pane object. */
  const removed = new WeakSet<Pane>()

  /**
   * THE ONE WAY A PANE LEAVES THE BOARD: eject, an agent that exits
   * (/exit, a crash after it started), a terminal closed with `exit`. Each
   * used to do its own part; a natural exit skipped the detach, so a job
   * awaiting input, a working helper or an owed shell had no row until the
   * next restart. Once only, so an eject and the exit it causes detach once.
   * Not for a quit (the board was saved; the exit handlers return first) or a
   * failed restore (parked, kept).
   */
  function removePane(id: string, code: number, how: 'eject' | 'exit' = 'exit', stopped: readonly number[] | null = null): void {
    const pane = panes.get(id)
    if (!pane || removed.has(pane)) return
    removed.add(pane)
    standby.forget(id)
    untilOpened.delete(id)
    noteLoginDone(pane)
    pane.watcher?.dispose()
    for (const w of pane.retired ?? []) w.dispose()
    for (const p of pane.ports) forgetRole(p.port)
    panes.delete(id)
    // As each did before: an eject reconciles the stage, an exit hands it on.
    board.stage = how === 'eject' ? reconcile(board.stage, [...panes.keys()]) : stageRemove(board.stage, id, [...panes.keys()][0] ?? null)
    deps.ejected?.(pane, how === 'eject' ? 'owner' : 'itself', stopped)
    sendExit(id, code)
    push()
  }

  /**
   * A PROCESS WHOSE PANE LEFT WHILE IT WAS BEING SPAWNED: stopped
   * the way eject stops a pane's, by its terminal's pid and that process's
   * tree (killTree, which checks each pid's birth before a late SIGKILL).
   * Never if another pane has taken the id since: its terminal is that pane's.
   */
  async function stopOrphan(id: string): Promise<void> {
    if (panes.has(id)) return
    const shellPid = ptyPid(id)
    const table = shellPid !== null ? await tableNow(id) : null
    if (panes.has(id)) return
    if (shellPid !== null) stopping.add(id)
    const stopped = shellPid !== null && table ? killTree(shellPid, table) : []
    killPty(id)
    log.info('session-orphan-stopped', { pane: id, stopped: stopped.length })
  }

  /** The process table, asked twice before giving up: without it, what the pane started is left running. */
  async function tableNow(id: string): Promise<ReadonlyMap<number, ProcessRow> | null> {
    const table = (await processTable()) ?? (await processTable())
    if (!table) log.warn('eject-look-failed', { pane: id })
    return table
  }

  /** A RESTORED PANE THAT COULD NOT START: parked, so opening it tries again (createSession, onExit). */
  function parkFailed(id: string, start: () => Promise<void>): void {
    standby.hold(id, start)
    if (shownNow()(id)) untilOpened.add(id)
  }

  async function wake(id: string): Promise<void> {
    const start = standby.take(id)
    const pane = panes.get(id)
    if (!start || !pane) return
    // Its life starts now, not when its card came back: a `discover` adapter
    // searches for the record from this moment, and an hour-old lower bound would
    // let it adopt a record some other pane wrote in the meantime.
    // The same conversation opened again keeps the bound its record was found by.
    if (pane.notStarted?.why !== 'ended') pane.startedAt = Date.now()
    pane.seenAt = steadyNow()
    log.info('pane-wake', { pane: id, standby: standby.size })
    try {
      await start()
    } catch (err) {
      // RE-PARKED: the callback was taken above, so a pane left as it
      // was would have no process and no way to try again. parkFailed holds it
      // until the owner opens it again (it is on screen now), so a launch that
      // fails at once is never retried in a loop. Not if it was ejected meanwhile,
      // or the launch already parked itself.
      log.error('pane-wake-failed', { pane: id, err: String(err) })
      if (panes.has(id) && !standby.has(id) && !deps.quitting?.()) parkFailed(id, start)
    }
    // EJECTED WHILE IT WAS STARTING. The eject found no process to stop, so the
    // one that has just arrived belongs to a pane that no longer exists - nothing
    // drains it and nothing will ever close it. A process nobody can see is the
    // exact thing this feature exists to stop.
    if (!panes.has(id)) killPty(id)
    push()
  }

  /** Asked for by hand, so not held back as one that failed on screen is (untilOpened). */
  async function tryStart(ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      if (!standby.has(id)) continue
      untilOpened.delete(id)
      await wake(id)
    }
  }

  /**
   * YOU SPOKE TO THIS PANE. Stamped on every Enter the renderer sends into it
   * and on every spell cast that submits - the keyboard, which is the one path
   * a Summons relay never takes, so a pane the relay has been feeding for an
   * hour still reads as yours from whenever you last typed. Saved with the
   * layout, so the clock survives a restart. See Session.lastPromptAt.
   */
  function markPrompt(id: string): void {
    const pane = panes.get(id)
    if (!pane || pane.demo) return
    pane.promptBefore = pane.lastPromptAt
    pane.lastPromptAt = Date.now()
    if (pane.lostChat) pane.lostChat.say = null
    // Spoken to: whatever comes of it, that turn is behind it (core/cutOff).
    delete pane.cutOff
    // Sent: whatever was in the box went with it.
    pane.draftAt = null
    // The one input that does start work: the screen that moves next is believed.
    pane.settle.submitted(steadyNow())
    pane.ownerInputs = (pane.ownerInputs ?? 0) + 1
    // Pushed now rather than with the next change: the card's age is the one
    // reading that should answer the keypress, and the layout save rides along.
    push()
  }

  /**
   * INPUT FROM THE OWNER, counted for this launch. Only what the window sends
   * from its keyboard reaches here (main/index wraps the panes IPC's write):
   * relays and keep-alives write to the PTY directly. The terminal's own
   * answers (focus, mouse, replies to the agent's queries) are not input.
   */
  function noteInput(id: string, data: string): void {
    const pane = panes.get(id)
    if (!pane || typeof data !== 'string' || !data) return
    const owner = data.includes('\r') || data === '\u0003' || composerDraft(data, null, 1) !== null
    if (owner) pane.ownerInputs = (pane.ownerInputs ?? 0) + 1
    if (data === '\u0003') pane.ctrlC = true
  }

  /**
   * THE CONVERSATION A PANE IS IN, as its agent names it, or null when that is not
   * certain: a guess would open somebody else's chat in this pane.
   */
  function conversationNow(pane: Pane): string | null {
    const adapter = getAdapter(pane.agentId)
    if (adapter.identity === 'assign') {
      const w = pane.watcher
      return w && !bindingIsGuess(pane) && fs.existsSync(w.transcriptPath) ? w.sessionId : null
    }
    // Its newest chat has no record: nothing to open again, and the one before it is not where the owner was.
    if (pane.chatUnwritten) return null
    // Its own process held it, or it was started on it.
    if (isProof(pane.chat?.proof) && pane.chat!.id) return pane.chat!.id
    // Codex writes a record with its first prompt: nobody wrote in this one since it began, so any record is another's.
    if ((pane.lastPromptAt ?? 0) < pane.startedAt) return null
    // Another pane open in the folder may not have written yet, so both are asked.
    if (!adapter.onlyConversation || !certainRecord(pane, panes.values())) return null
    try {
      return adapter.onlyConversation({ cwd: pane.cwd, realCwd: realFolder(pane.cwd), sessionId: pane.id, startedAt: pane.startedAt, configDir: pane.configDir }, NODE_FS)
    } catch {
      return null
    }
  }

  async function createSession(
    cwd: string,
    account: string | null,
    opts: CreateOptions = {},
  ): Promise<string> {
    // harNES DICTATES the session id rather than guessing which transcript belongs to
    // the pane it just launched. Guessing "newest transcript in this project" is wrong
    // by construction: at spawn time the newest one is the PREVIOUS session.
    // A RESTORED pane already has an id - the conversation it is resuming - and
    // reuses it, so the watcher joins the same transcript it did last run.
    const claudeSessionId = opts.resumeId ?? crypto.randomUUID()
    const id = opts.paneId ?? claudeSessionId
    // Restored from the saved board: resumed on its conversation, or (a guessed
    // one) on its pane id alone.
    const restored = Boolean(opts.resumeId || opts.paneId)
    // Where its login lives, whether or not that can be used now: `launch` prepares it, at every try.
    const configDir = account ? profileDir(account) : null

    // ONE RULE FOR SEATS, shared with createTerminal and with promotion. This
    // was `panes.size + 1` - a count - which is why a freshly loaded cartridge
    // could open above a pane that was already there. See core/stage nextSlot.
    // Read before the seat is taken: nothing may be awaited between the two.
    const PATH = deps.agentMissing && !restored && !opts.agentId ? await loginShellPath() : null
    const slot = opts.slot ?? nextPartySlot(panes.values())
    const { settings, projects } = prefs.get()
    const projectCwd = cwd
    const choice = projects[projectCwd]
    const { agentId, model } = resolveLaunchChoice(
      PATH !== null ? defaultLaunch(settings, PATH, deps.shellPathPending?.() ?? false, deps.agentMissing) : { agentId: settings.loadAgent, model: settings.loadModel },
      choice, opts,
    )
    const effects = loadEffects({ ...opts, restored }, choice)

    // NOT SILENT. ensureWorktree logs why it gave up, but a log is not where
    // you look; the pane carries the fact to its own header (Session.copyFailed).
    let copyFailed = false
    if (effects.worktree) {
      const made = ensureWorktree(projectCwd)
      if (made) cwd = made
      else {
        copyFailed = true
        log.warn('worktree-fallback', { pane: id, cwd: projectCwd, reason: 'no separate copy; opening in the shared folder' })
      }
    }
    const pane = newPane({
      id, cwd, slot, account, configDir,
      kind: 'agent',
      railPinned: opts.railPinned ?? false,
      label: opts.label ?? null,
      lastPromptAt: opts.lastPromptAt ?? null,
      lastActivityAt: opts.lastActivityAt ?? null,
      agentId,
      model,
      effort: launchChoice(opts.effort),
      caps: opts.caps,
      // The setting is read ONCE, here. After this the pane owns its class, so
      // changing CONFIG never reaches back into a console already on the board.
      // NULL FOR A NEW PANE. Its class is derived from the model, out of the
      // classes the roster allows. This carried `settings.loadClass` - a second
      // control for the same question, and the one that had to go when the roster
      // arrived: two ways to decide a party's classes is one way too many.
      // A restored pane keeps whatever a layout recorded before that.
      archetype: (opts.archetype as Archetype | null) ?? null,
      // RANDOM, BALANCED: a NEW pane (no resumeId) is given its class now, away
      // from its neighbours and from the classes already on the board, and keeps
      // it. A restored pane carries the pick it was given, or none - and none
      // means the derived class it has always drawn, so an upgrade reshuffles
      // nobody. See core/archetypes pickForSeat.
      randomClass: restored
        ? ((opts.randomClass as Archetype | null) ?? null)
        : opts.archetype
          ? null
          : pickForSeat([...panes.values()].filter((p) => p.kind === 'agent'), slot, {
              mode: settings.classMode, roster: settings.roster, families: settings.familyRoster,
            }),
    })
    // A restored pane keeps the first model it reported, so it comes back as
    // the character it was drawn as. A new pane has seen none yet.
    if (restored && opts.firstModel) pane.firstModel = opts.firstModel
    // ITS CONVERSATION, when not its id (a promoted terminal, restored): what
    // the next save resumes, and the session relays and keep-alives address.
    // A GUESSED one has no conversation to resume until it starts a fresh one:
    // saved meanwhile with none (snapshot resumeOf), never as an id that has no transcript.
    if (id !== claudeSessionId) {
      if (opts.resumeId) pane.adoptedId = claudeSessionId
      else pane.unstartedFresh = true
    }
    if (opts.lostChat) pane.lostChat = { ...opts.lostChat }
    if (opts.diedAt) pane.diedAt = opts.diedAt
    if (opts.cutOff) pane.cutOff = opts.cutOff
    if (copyFailed) pane.copyFailed = true
    // ITS SAVED CONVERSATION FROM THE START, as the watcher block
    // below sets it: a pane closed while its launch is still awaited, before
    // it has a watcher, names it on leaving (paneRemoval ejectedSessions).
    if (restored && getAdapter(pane.agentId).identity === 'assign') {
      pane.binding = pane.unstartedFresh && !pane.adoptedId ? restoredBinding(opts.binding?.sessionId ?? id, opts.binding) : restoredBinding(claudeSessionId, opts.binding)
    }
    panes.set(id, pane)
    // BACK ON THE BOARD under an id that left it this run (a conversation
    // resumed in a new pane): its watcher may take its helpers back.
    deps.quests?.paneBack(id)
    if (effects.recordShelf) {
      prefs.recordShelf(projectCwd, { now: Date.now(), load: true, chosen: opts.chosen === true })
    }
    log.info('session-start', {
      pane: id,
      cwd,
      account,
      configDir,
      slot,
      // THREE MODES, not two. `reopen` is a pane coming back on an agent that
      // cannot be told which conversation to open - the board is restored, the
      // conversation is not - and calling that "resume" in the log would hide the
      // one fact somebody debugging a restored Codex pane needs.
      mode: !opts.resumeId
        ? (restored ? 'fresh' : 'new')
        : getAdapter(pane.agentId).identity === 'assign'
          ? 'resume'
          : 'reopen',
      standby: Boolean(opts.standby),
    })

    // WHICH AGENT. The adapter owns the command and its flags entirely - main
    // does not know that --session-id is a Claude Code spelling, and that is the
    // point: adding an agent must not mean editing this function.
    const adapter = getAdapter(pane.agentId)
    /**
     * EVERYTHING THAT STARTS THE PROCESS, and nothing else. Run now for a new
     * pane; held for a parked one, and run by wake() when it is opened - so a
     * pane that starts late starts exactly the way it would have at launch.
     */
    /** Set when its agent died: the conversation to open again, or null when none is known for certain. */
    let again: { id: string | null } | null = null
    /** Not started, and why. On the board to be tried again; only a partner nobody asked to keep leaves. */
    const holdBack = (why: NotRunning): void => {
      pane.launched = null
      if (opts.runningOrNothing) return removePane(id, 127)
      pane.notStarted = why
      // A new pane has no conversation yet. Saved as one that has not started, a restart keeps it (snapshot resumeOf).
      if (!restored && !again) pane.unstartedFresh = true
      parkFailed(id, launch)
      // A new pane takes the stage only after this: it is not to be tried again by that alone.
      untilOpened.add(id)
    }
    const launch = async (): Promise<void> => {
      // A new chat is looked for from now, not from when the lost one began.
      if (again && !again.id) pane.startedAt = Date.now()
      // THE FOLDER IS GONE (moved, renamed, on a disk not plugged in). The agent
      // would quit at once and be blamed for it.
      if (deps.folderMissing?.(cwd)) {
        log.warn('folder-missing', { pane: id })
        holdBack({ why: 'folder', say: FOLDER_GONE, file: cwd })
        push()
        return
      }
      // NEVER ON ANOTHER LOGIN. A named login that could not be prepared used to
      // fall back to the default one: another account, with its permissions, and
      // not a word. It stays on the board, not started, and says why.
      let loginDir: string | null = null
      if (account) {
        try {
          loginDir = (await ensureProfile({ account })).dir
        } catch (err) {
          if (removed.has(pane)) return
          const code = (err as NodeJS.ErrnoException).code
          log.warn('login-not-prepared', { pane: id, err: code ?? 'unknown' })
          const file = profileDir(account)
          const say = loginStopText(account, code)
          holdBack({ why: 'login', say, file })
          noteLoginStop(pane, account, file, say, !opts.runningOrNothing)
          push()
          return
        }
        if (removed.has(pane)) return
        noteLoginDone(pane)
      }
      pane.notStarted = null
      // A capability may need something running first (Codex's daemon), and flags.
      // Both are the adapter's to say; see agents/types.
      const caps = opts.caps ?? {}
      const PATH = await loginShellPath()
      notePath(PATH)
      // THE START COMMAND (CONFIG ▸ SESSIONS): its binary and your flags, read
      // now, so a change applies to the next pane started and none running.
      const start = adapter.start ? agentStart(adapter, prefs.get().settings, PATH) : null
      // NOT ON THIS MAC. The terminal would only fail with exit 1 and not a word,
      // so it is looked for first and the reason given: which agent, what to do.
      if (adapter.start && deps.agentMissing?.(adapter, prefs.get().settings, PATH)) {
        if (removed.has(pane)) return
        const pending = deps.shellPathPending?.() ?? false
        log.warn('agent-not-found', { pane: id, agent: adapter.id, pending })
        pane.launched = null
        const say = missingAgentText(adapter.start, pending)
        noteMissing(pane, say)
        // A restored card is kept and tries again when opened; a new one had nothing yet.
        if (restored || pane.unstartedFresh || again) holdBack({ why: 'agent', say })
        else removePane(id, 127)
        push()
        return
      }
      noteFound(adapter.id)
      const pre = adapter.capabilityPrelaunch?.(caps) ?? null
      // The daemon is the same agent: the same binary.
      if (pre) await runPrelaunch(start && pre.command === adapter.start?.binary ? { ...pre, command: start.command } : pre, log, { ...process.env, PATH })
      pane.reopened = adapter.identity === 'discover' ? (again?.id ?? null) : null
      const spec = adapter.launch({
        // Opened again after its agent died: the conversation it was in, never the
        // same --session-id, which Claude refuses once it has a transcript.
        sessionId: again?.id ?? claudeSessionId,
        ...(adapter.identity === 'discover' && again?.id ? { reopen: again.id } : {}),
        // ONLY AN AGENT THAT ASSIGNS CAN RESUME. Codex has no --resume <id> - its
        // resume is an interactive picker - so asking for one would either be
        // ignored or drop the user into a list they did not ask for.
        resume: adapter.identity === 'assign' && (again ? again.id !== null : Boolean(opts.resumeId)),
        // The pane's own model, resolved at birth. See Pane.model.
        model: pane.model,
        effort: pane.effort ?? null,
      })
      // harNES's own args last; where yours name the same flag, its own win.
      const harnesArgs = [...spec.args, ...(adapter.capabilityArgs?.(caps) ?? []), ...(deps.launchArgs?.({ paneId: id, agentId: adapter.id }) ?? [])]
      const merged = start && adapter.start ? mergeStart(start.parsed, harnesArgs, adapter.start, caps.readOnly === true) : { args: harnesArgs, dropped: [] }
      const command = start ? start.command : spec.command
      if (start && (start.parsed.flags.length || start.command !== spec.command || start.parsed.errors.length)) {
        // Flag names only, never values: a value can be a path or a token.
        log.info('agent-start', {
          pane: id, command, own: start.parsed.flags.filter((f) => f.startsWith('-')).map((f) => f.split('=')[0]),
          dropped: merged.dropped, ignored: start.parsed.ignored.length, unusable: start.parsed.errors.length > 0, found: start.found,
        })
      }
      // WHAT THIS LAUNCH WAS STARTED FROM, so CONFIG can say what the pane ran
      // with and, if it quits at once, why. See main/startReport.
      const key = startKey(adapter.id)
      pane.launched = key ? { line: String(prefs.get().settings[key] ?? ''), at: Date.now(), resumed: restored || !!again } : null
      pane.diedAt = null
      pane.bootText = ''
      pane.lastOut = ''
      // What the owner had said to it when this launch began: any word since is input in this run.
      // COUNTED, not compared: a transcript backfill moves
      // lastPromptAt with no word from the owner. Only noteInput and
      // markPrompt count.
      pane.ownerInputs = 0
      pane.ctrlC = false
      // The banner and a resumed conversation are about to be painted. That is
      // a launch, not a turn - see core/status ScreenCause.
      pane.settle.caused('boot', steadyNow())
      const size = await startSize(id, !restored && !opts.beside)
      // CLOSED WHILE ITS LAUNCH WAS PREPARED: nothing is started.
      if (removed.has(pane)) return
      await spawnPty(
        {
          id, cwd, configDir: loginDir, command,
          // --resume and --session-id are mutually exclusive: one continues a
          // conversation, the other names a new one.
          // The model is a PARTY decision as much as a capability one - class is
          // derived from it - so it comes from settings rather than being left to
          // whatever the CLI defaults to. AUTO adds nothing.
          // Your flags from the start command first, then harNES's (see mergeStart).
          args: merged.args,
          ...size,
        },
        (paneId, chunk, isEcho) => {
          const p = panes.get(paneId)
          if (!p) return
          // Output TIMING is all main takes from the stream; the scan text comes from
          // the renderer's terminal buffer, which is the actual rendered screen.
          p.rhythm.onOutput(steadyNow(), isEcho)
          // ...and its first few seconds of text, in case it quits on them.
          noteBoot(p, chunk)
          p.lastOut = ((p.lastOut ?? '') + chunk).slice(-LAST_OUT)
        },
        (paneId, code, sig) => {
          log.info('session-exit', { pane: paneId, code })
          // STOPPED BY HARNES ITSELF: the quit's teardown, or an
          // eject. Decided by what the app is doing, not by timing: no park, no
          // warning, nothing removed (the quit saved the board before any
          // signal; an eject has already removed the pane).
          const byApp = stopping.delete(paneId)
          if (deps.quitting?.()) return
          const p = panes.get(paneId)
          const booting = !!p?.launched && Date.now() - p.launched.at <= BOOT_MS
          // ASKED FOR, whatever the code: no to its trust question, or Ctrl-C before it was up. Gone, as with /exit.
          // Only while it starts: hours later the same signal is something else's.
          if (p && !byApp && ((booting && interrupted(code, sig, p.ctrlC === true)) || (!sig && declinedTrust(code, plainLines(p.lastOut ?? '').join(' '), !!p.lastReading?.turn)))) return removePane(paneId, code)
          // IT DIED (core/agentEnd): a signal or an error code nobody here asked
          // for. /exit and Ctrl-C twice give 0 and close the pane as ever.
          // A PANE NEVER LEAVES THE BOARD FOR THAT once it is somebody's: it was on
          // the saved board, or was typed in, or had got going. It stays, says so,
          // and its button opens the same conversation. Only a brand-new one that
          // quit as it started, untouched, goes, and the notice says why (noteExit).
          const died = !!p && !byApp && endedUnasked(code, sig)
          const touched = !!again || (p?.ownerInputs ?? 0) > 0
          const keep = died && (!booting || restored || touched)
          // For CONFIG as well: the START line may be what it failed on.
          const failed = p && died ? noteExit(p, code, Date.now(), { signal: sig ?? null, kept: keep }) : null
          // The code only: what it printed can quote a value of yours.
          if (failed) log.warn('agent-start-failed', { pane: paneId, code })
          if (p && keep) {
            again = { id: conversationNow(p) }
            p.diedAt = Date.now()
            log.warn('agent-died', { pane: paneId, code, sig: sig ?? null, known: again.id !== null })
            p.notStarted = {
              why: 'ended',
              say: `${endedText(adapter.label, code, sig)} ${again.id ? SAME_CHAT : NEW_CHAT}`,
              lines: lastSaid(p.buffer, plainLines(p.lastOut ?? '').join('\n'), sig),
            }
            // A restored one whose resume failed at once, untouched, tries again when it is opened.
            if (booting && !touched) buttonOnly.delete(p)
            else buttonOnly.add(p)
            parkFailed(paneId, launch)
            push()
            return
          }
          removePane(paneId, code)
        },
      )
      // CLOSED WHILE ITS SPAWN WAS AWAITED: the process that has
      // just arrived belongs to no pane. Stopped as an eject stops a pane's
      // (its tree, with the birth check, then the terminal), and nothing more
      // of the pane is made.
      if (removed.has(pane)) {
        await stopOrphan(id)
        return
      }
      // A GUESSED PANE'S NEW CONVERSATION: named only once its
      // process is running, and still saved with none to resume
      // (unstartedFresh stays set) until its transcript is really there; see
      // snapshot resumeOf. Clearing it before the spawn lost the pane: a launch
      // that threw left a saved id with no transcript, which restore prunes.
      if (pane.unstartedFresh && !restored) {
        // A new pane at last started, under its own id: from here on it is as any other.
        pane.unstartedFresh = false
      } else if (pane.unstartedFresh) {
        pane.adoptedId = claudeSessionId
        if (pane.watcher) pane.binding = restoredBinding(claudeSessionId, opts.binding)
      }
    }
    if (opts.standby) standby.hold(id, launch)
    else {
      const was = board.stage
      try {
        await launch()
      } catch (err) {
        backTo(was, id)
        // A RESTORED PANE THAT COULD NOT BE STARTED (its folder gone, a spawn
        // refused) stays on the board, PARKED: its card, its saved work and
        // its features' state are kept and saved, and opening it tries the
        // launch again. Only restore passes a resumeId; a new load still fails
        // to the one who asked.
        if (!restored) throw err
        log.error('restore-pane-failed', { pane: id, cwd, err: String(err) })
        parkFailed(id, launch)
      }
    }

    // CLOSED WHILE ITS LAUNCH WAS AWAITED: gone from the board, its
    // sessions already named on leaving. No watcher is made for it.
    if (removed.has(pane)) return id

    // ONLY AN AGENT THAT ASSIGNS GETS A WATCHER. The watcher tails a transcript
    // at a path derived from a session id we chose, and watches a sibling
    // directory for subagents. An agent that cannot be told its own id has neither,
    // so pointing a watcher at a path it invented would set up a file watch that
    // can never fire. Those panes are read by their adapter instead.
    if (adapter.identity === 'assign') {
      // Under its real path: see main/realFolder.
      const slug = sessionSlug(projectsRootFor(configDir), cwd, claudeSessionId)
      // Verification hook: attach the watcher to an EXISTING session instead, so the
      // rail can be checked against real recorded data. Never set in normal use.
      const attach = process.env['HARNES_SMOKE_ATTACH']
      const attachSlug = process.env['HARNES_SMOKE_SLUG']
      // An account pane writes inside its profile; see projectsRootFor.
      pane.watcher = new SessionWatcher(attach || claudeSessionId, attachSlug || slug, () => push(), projectsRootFor(configDir), path.join(harnesHome(), 'cache', 'notices'), deps.quests)
      // Back on its own id; a generation saved further on carries on (core/binding).
      // A GUESSED PANE NOT YET STARTED keeps the binding it was saved with:
      // moved onto a conversation that does not exist yet, every
      // restart while parked counted a new generation.
      if (restored) pane.binding = pane.unstartedFresh && !pane.adoptedId ? restoredBinding(opts.binding?.sessionId ?? id, opts.binding) : restoredBinding(claudeSessionId, opts.binding)
      pane.watcher.start()
      // The exact path the rail will watch. Bug 10 was this path disagreeing with
      // where the pane actually writes, and it took four launches to see; printed
      // once per session it would have been the first line anyone read.
      log.info('session-watching', { pane: id, transcript: pane.watcher.transcriptPath })
    } else {
      log.info('session-adapter', { pane: id, agent: adapter.id, identity: adapter.identity })
    }

    // A NEW SUMMON TAKES THE STAGE. You just chose a cartridge and loaded it;
    // the console you asked for is the one you want to look at, and the rail
    // was the only thing that showed it had arrived. A RESTORED pane does not:
    // the board comes back in sequence and the stage it was left on is applied
    // once every pane exists, so switching here would flicker through them all.
    // A pane opened BESIDE another (a summon's partner) leaves the stage to
    // whoever has it, and whoever asked places it on the stage.
    if (!board.stage.active || (!restored && !opts.beside)) board.stage = stageSetActive(board.stage, id)
    push()
    return id
  }

  /**
   * Open a plain shell on the stage.
   *
   * NOT a load. It shares createSession's PTY, its stage handling and its exit
   * path, and deliberately nothing else: no session id to dictate, no adapter, no
   * watcher, no auth profile, no class. Every one of those exists to make sense of
   * a coding agent's session record, and a shell does not write one.
   *
   * THE USER'S OWN SHELL, as a login shell. `-l` is what makes it the terminal
   * they recognise: their prompt, their aliases, their PATH. Without it you get a
   * bare `zsh` that shares a name with their shell and none of its behaviour.
   */
  async function createTerminal(from: string | null): Promise<string> {
    const parent = from ? panes.get(from) : null
    const cwd = parent?.cwd ?? os.homedir()
    const id = crypto.randomUUID()
    const shell = process.env['SHELL'] || '/bin/zsh'
    const pane = newPane({
      id, cwd, account: null, configDir: null,
      /**
       * A REAL PARTY SLOT, like every other pane.
       *
       * Terminals used to number themselves - T1, T2 - on the reasoning that a
       * shell holds no party seat. The rail then had nowhere to draw them, so an
       * opened terminal existed only for as long as it held the stage: click any
       * party card and it was gone, with no card to click your way back to. Four
       * live shells accumulated that way in one session, invisible, while the
       * party counter sat at 8 and the board looked like it had refused to open
       * anything at all.
       *
       * So a shell takes a seat from the moment it exists. What it does NOT have
       * yet is a character: no class, no sprite, no gauge - the rail draws it as
       * an unassigned slot. Running an agent in it fills that in, which is what
       * `refreshShells` has always done on promotion. The seat comes first and
       * the character arrives later, rather than the pane being invisible until
       * it has one.
       */
      slot: nextPartySlot(panes.values()),
      kind: 'shell',
      // A shell runs no agent until one is noticed in it, and the promotion sets
      // both of these to what it actually found.
      agentId: DEFAULT_AGENT_ID,
      model: null,
    })
    panes.set(id, pane)
    log.info('terminal-start', { pane: id, cwd, shell })

    const was = board.stage
    const size = await startSize(id, true)
    // Closed in that moment: nothing is started.
    if (!panes.has(id)) return id
    await spawnPty(
      { id, cwd, configDir: null, command: shell, args: ['-l'], ...size },
      (paneId, chunk, isEcho) => {
        const p = panes.get(paneId)
        if (!p) return
        p.rhythm.onOutput(steadyNow(), isEcho)
        void chunk
      },
      (paneId, code) => {
        // `exit` at the prompt closes the pane, which is the only close a terminal
        // needs and the one every terminal already has.
        log.info('terminal-exit', { pane: paneId, code })
        if (deps.quitting?.()) return
        removePane(paneId, code)
      },
    ).catch((err: unknown) => {
      backTo(was, id)
      throw err
    })

    board.stage = stageSetActive(board.stage, id)
    push()
    return id
  }

  /**
   * A RESTORED PANE WHOSE CREATION FAILED before it reached the board: put
   * back as a parked card built from what was saved, so the next save keeps
   * it and its features' state, and nothing of it is DETACHED. Opening it
   * tries the whole restore again; a failure there leaves the card as it was.
   */
  function keepUnstarted(cwd: string, account: string | null, opts: CreateOptions): void {
    const id = opts.paneId ?? opts.resumeId
    if (!id || panes.has(id)) return
    // ITS ACCOUNT'S PROFILE, as the saved entry names it: where its
    // conversation was written, so a close names that transcript (paneRemoval).
    const pane = newPane({
      id, cwd, slot: opts.slot ?? nextPartySlot(panes.values()), account, configDir: account ? profileDir(account) : null,
      kind: 'agent',
      railPinned: opts.railPinned ?? false,
      label: opts.label ?? null,
      lastPromptAt: opts.lastPromptAt ?? null,
      lastActivityAt: opts.lastActivityAt ?? null,
      agentId: opts.agentId ?? DEFAULT_AGENT_ID,
      model: opts.model ?? 'auto',
      effort: launchChoice(opts.effort),
      caps: opts.caps,
      archetype: (opts.archetype as Archetype | null) ?? null,
      randomClass: (opts.randomClass as Archetype | null) ?? null,
    })
    if (opts.firstModel) pane.firstModel = opts.firstModel
    // Its saved binding as it was: a guessed one has no session of its own yet.
    pane.binding = restoredBinding(opts.resumeId ?? opts.binding?.sessionId ?? id, opts.binding)
    if (opts.resumeId && opts.resumeId !== id) pane.adoptedId = opts.resumeId
    if (!opts.resumeId) pane.unstartedFresh = true
    if (opts.lostChat) pane.lostChat = { ...opts.lostChat }
    if (opts.diedAt) pane.diedAt = opts.diedAt
    if (opts.cutOff) pane.cutOff = opts.cutOff
    panes.set(id, pane)
    standby.hold(id, async () => {
      panes.delete(id)
      try {
        await createSession(cwd, account, { ...opts, standby: false })
      } finally {
        if (!panes.has(id)) panes.set(id, pane)
      }
    })
    log.info('restore-pane-kept', { pane: id })
  }

  /**
   * EJECT. The tree is read BEFORE the shell is hung up - once the shell is
   * gone its children are launchd's and there is no tree to read - and every
   * process in it is stopped, so a server the agent left in the background
   * does not keep the port after the pane that started it has vanished.
   */
  async function eject(id: string): Promise<void> {
    const pane = panes.get(id)
    if (!pane) return
    const shellPid = ptyPid(id)
    const table = shellPid !== null ? await tableNow(id) : null
    // A parked pane has no process to stop - only a launch that must now never run.
    standby.forget(id)
    untilOpened.delete(id)
    if (shellPid !== null) stopping.add(id)
    // Null: what runs under it could not be read, so what the eject stops is not known.
    const stopped = shellPid === null ? [] : table ? killTree(shellPid, table) : null
    killPty(id)
    log.info('session-eject', { pane: id, ports: pane.ports.map((p) => p.port), stopped: stopped?.length ?? null })
    removePane(id, 0, 'eject', stopped)
  }

  return { standby, createSession, keepUnstarted, createTerminal, tryStart, wakeVisible, markPrompt, noteInput, eject }
}

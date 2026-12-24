/**
 * Electron main: it owns PTYs and all file watching;
 * the renderer is a pure view over IPC.
 */

import { SAVED_STEP_MS } from '@core/cutOff'
import { steadyFromWall, steadyNow } from '@core/steadyClock'
import { app, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, powerSaveBlocker, shell } from 'electron'
import { procSnapshots } from './liveness'
import { onProcHealth, procHealth } from './procHealth'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import {
  spawnPty,
  writePty,
  resizePty,
  killPty,
  releaseAll,
  ptyIdentity,
  drainPty,
  ptyOwes,
  ptyWroteAt,
  ptyPid,
  foregroundCommands,
  processParents,
  processBirths,
  processStarts,
  shellCwds,
  pausePty,
  resumePty,
} from './pty'
import { endShellProbes, loginShellPath, onLateShellPath, shellPathPending } from './shellPath'
import { claimedSessionIds, panes, type Pane } from './panes'
import { buildSessions, buildTerminals, layoutPanes } from './snapshot'
import { createModelCatalog } from './models'
import { discoverProjects, readTail, projectsRoot } from './watcher'
import { logLoginTrouble, unreadLogins } from './loginSettings'
import { closeHome, ensureProfile, profileDir, readContextFile, listProfiles, harnesHome } from './profiles'
import { computeHud } from '@core/hud'
import {
  isVisible,
  withCompanions,
  setActive as stageSetActive,
  togglePin as stageTogglePin,
} from '@core/stage'
import { type PersistedLayout, type WindowBounds } from '@core/layout'
import { loadLayout, saveLayout, isResumable, layoutKeptCloses, freshConversationExists, readLayoutNow, layoutStamp } from './layout'
import { claudeDaemons, scanPorts, killPort, killTree, processTable, processSnapshot, processSnapshotSync, quitTeardown, QUIT_BUDGET_MS, signal } from './ports'
import { log, startLogging } from './log'
import { DEMO_CATALOG, demoAsks, demoPaint, startDemo } from './demo'
import { createPrefs } from './prefs'
import { createBoard } from './board'
import { agentQuitReason, awakeReadings, evaluateStatuses, helperQuitReasons, quitHeadline, stoppedByQuit } from './status'
import { railStatus } from '@core/cardStatus'
import { askPlace, NO_PLACE, sawAsking, type Shown } from './askBook'
import { createRevisions } from './revision'
import { agentBinary, agentMissing, agentStart, defaultLaunch, folderMissing, notePath } from './startCheck'
import { createStartProbe, nodeProbeDeps } from './startProbe'
import { dismissFailure, loadStartSeen, startFailures, startObservations, startSeen } from './startReport'
import { getAdapter } from '../agents'
import { lockHolders } from './lockHolders'
import { chatsReadSince, createReader, followsGuess, ownerUnknownRows } from './reading'
import { readBranch } from './git'
import { createLifecycle } from './lifecycle'
import { createRestore } from './restore'
import { createRedraw } from './redraw'
import { cutOffPanes } from './cutOff'
import { createQuitGate } from './quitGate'
import { createWindowHost } from './window'
import { createAboutWindow } from './about'
import { menuTemplate } from './menu'
import { createScreens } from './screens'
import { createBoxes } from './box'
import { pressesReturn } from '@core/status'
import { createPaneSizes } from './paneSize'
import { createPresence } from './presence'
import { createLater } from './later'
import { NOBODYS } from '@core/questView'
import { endForCertain, sayInstance } from './instance'
import { startCaptureHooks, startVerifyHooks, type VerifyDeps } from './verify'
import { createLimitsTold, limitKey } from '@core/turnFailure'
import { notifyDone, notifyPane, type NotifyDeps } from './notify'
import { createDoneBanners } from './doneBanners'
import { createMarksSaver, createPublisher } from './publish'
import { createFlowControl } from './flow'
import { createChangeGate } from '@core/reconcile'
import { createAwakeHold, drainOutput, refreshPorts, startLoops } from './loops'
import { registerBoardIpc } from './ipc/board'
import { registerPanesIpc } from './ipc/panes'
import { registerPrefsIpc } from './ipc/prefs'
import { registerAttachIpc } from './ipc/attach'
import { registerSystemIpc } from './ipc/system'
import { getSystem, registerSystems } from '../systems'
import { installUserSystems } from './systems'
import { wantAwake } from '@core/awake'
import { NO_WORK, type MercWork, type MercList } from '@core/subagents'
import { startMemoryLog } from './memory'
import { anyGroupActive, contestedExemptIds, type PaneGroup } from '@core/groups'
import { mergeFeatureData, type FeatureData } from '@core/slices'
import { MAIN_FEATURES } from '../features/main'
import { FEATURE_SAVED_QUESTS, FEATURE_QUEST_KIND, FEATURE_SETTINGS, FEATURE_SLICES } from '../features/data'
import { savesQuestWords } from '@core/questWords'
import { startFeatures } from './features'
import { createEventBus } from './events'
import { paneRemoved } from './paneRemoval'
import { createOwedReads } from './owedReads'
import { decidingAll, type Deciding } from './deciding'
import { CH, type AppSnapshot } from '@shared/ipc'
import { QuestStore } from './quests'
import { elsewhere } from './questPrepare'
import { createQuestLog, helperRuns, helperTexts, putBackHelpers, questsFileState, withQuests, type QuestLog } from './questLog'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN } from '@core/quests'
import { orphanTitle } from '@core/questPlain'
import { listKey, stillGoing, withCloses, type ReopenResult } from '@core/closedPanes'
import { canReopen, chatOpen, createClosedPanes, reopenOptions } from './closedPanes'
import type { Mercenary, Session } from '@shared/types'

// This copy has its turn: main/boot took the lock before loading any of this.
// Another one opened now asks for it, is refused and goes; this one comes forward.
app.on('second-instance', () => {
  log.info('second-copy-turned-away')
  if (shuttingDown || !app.isReady()) return
  host.revive()
  if (host.get()) host.reveal()
  else openWindow(host.lastFrame())
  app.focus({ steal: true })
})
// Its folder is this account's alone, before anything below writes to it.
if (!closeHome()) log.warn('home-not-private', { dir: harnesHome() })

const prefs = createPrefs(process.env, FEATURE_SETTINGS)
/**
 * EVERY HELPER ANY PANE HAS RUN, as quest records (main/quests), kept in
 * ~/.harnes/quests.json. Not on the demo board or a smoke run, which must
 * never touch the board you left.
 */
const questsFile = questsFileState(path.join(harnesHome(), 'quests.json'))
const quests = new QuestStore({
  onRecord: (r, why) => questLog?.record(r, why),
  beforeSave: () => questLog?.owing() ?? null,
  file: process.env['HARNES_DEMO'] || process.env['HARNES_SMOKE_CWD'] ? null : path.join(harnesHome(), 'quests.json'),
})
/** What happened on the board, for features to hear. See main/events and HostEvents. */
const events = createEventBus()
/** The window is up and has focus. */
const windowFocused = (): boolean => Boolean(host.get()?.isFocused())
const windowShown = (): boolean => {
  const win = host.get()
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()
}
/** Whether somebody is looking at harNES now. See main/presence: nothing is marked seen without it. */
const presence = createPresence({
  now: steadyNow,
  fromWall: steadyFromWall,
  inFront: () => {
    const win = host.get()
    return !!win && !win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized()
  },
  idleSeconds: () => powerMonitor.getSystemIdleTime(),
  locked: () => powerMonitor.getSystemIdleState(60) === 'locked',
  env: () => process.env,
})
const personHere = (): boolean => presence.here()
/** The panes the owner ejected: what they left finds its way back to them (core/closedPanes). */
const closedPanes = createClosedPanes({ file: process.env['HARNES_DEMO'] ? null : path.join(harnesHome(), 'closed-panes.json'), now: () => Date.now(), kept: () => layoutKeptCloses() })
/** What the window was last told. */
let toldHere: boolean | null = null
const board = createBoard()
/** Launching, waking and ending panes. See main/lifecycle. */
const paneSizes = createPaneSizes()
const life = createLifecycle({
  sizes: paneSizes,
  panes,
  board,
  prefs,
  spawnPty,
  killPty,
  ptyPid,
  loginShellPath,
  agentMissing,
  folderMissing,
  shellPathPending,
  processTable,
  killTree,
  sendExit: (id, code) => {
    flow.forget(id)
    screens.forget(id)
    boxes.forget(id)
    paneSizes.forget(id)
    redraw.forget(id)
    host.send(CH.exit, id, code)
  },
  settled: () => restore.settled(),
  push: (urgent) => pushSnapshot(urgent),
  quests,
  // Set before the quit's teardown signals anything (shutdown).
  quitting: () => shuttingDown,
  // ITS OUTSTANDING WORK IS DETACHED, with whose it was: the board's DETACHED
  // window lists it until CLEAR. Features keeping records hear the same. Every
  // way a pane leaves comes here once (lifecycle removePane, round 9).
  ejected: (pane, by, stopped) => paneRemoved(pane, { quests, events, ...(pane.demo ? {} : { closed: (label: string) => closing(pane, label) }) }, by, stopped),
  visible: (id) => shown(id),
  // Read at launch time, by which point every feature has started.
  launchArgs: (launch) => features.launchArgs(launch),
})
const restore = createRestore({
  panes,
  board,
  prefs,
  slices: FEATURE_SLICES,
  isResumable,
  cutOff: (layout) => cutOffPanes(layout),
  createSession: (cwd, account, opts) => life.createSession(cwd, account, opts),
  keepUnstarted: (cwd, account, opts) => life.keepUnstarted(cwd, account, opts),
  member: (layout, id) => features.member(layout, id),
  restored: (layout) => features.restored(layout),
  groups: () => paneGroups(),
  push: () => pushSnapshot(),
  parked: () => life.standby.size,
})
/** Sessions followed when harNES last ran and by nobody now: read once to their end. See main/owedReads. */
const owedReads = createOwedReads({ quests, panes, events, changed: () => pushSnapshot(), closedAt: (id) => closedPanes.closedAt(id) })
const publisher = createPublisher({
  hasWindow: () => host.get() !== null,
  wake: () => life.wakeVisible(),
  // Nothing new, nothing sent: every send is a copy of the board and a render of it.
  send: () => {
    // ONE REVISION per send: the rows, the counts, the pane statuses and every
    // decision until the next send come from it (main/revision).
    revisions.publish()
    statusTick(false)
    const board = snapshot()
    if (sentBoard.changed(JSON.stringify(board))) host.send(CH.snapshot, board)
  },
  layoutInput,
  noted: (input) => host.noteFrame(input.window),
  settled: () => restore.settled(),
  save: saveLayout,
  unsettled: () => saveOwnerMarks(),
})
function pushSnapshot(urgent = false): void { publisher.push(urgent) }
const reader = createReader({
  panes,
  ptyPid,
  foregroundCommands,
  processParents,
  processStarts,
  lockHolders,
  quests,
  shellCwds,
  readContextFile,
  readBranch,
  isVisible: (id) => shown(id),
  changed: () => pushSnapshot(),
})
/**
 * When this run started. Stamped once at module load, never refreshed: it is
 * the app's own age, so anything that could reset it mid-run would be a bug.
 */
const appStartedAt = Date.now()
const flow = createFlowControl({ pause: pausePty, resume: resumePty })
const sentBoard = createChangeGate()
logLoginTrouble((msg, ctx) => log.warn(msg, ctx))
/** Which panes' screens the window is reporting now. See main/screens. */
const screens = createScreens()
const boxes = createBoxes()
/** Agents drawn anew on a page that was loaded again. See main/redraw. */
const redraw = createRedraw({
  tell: (id, cols, rows) => {
    panes.get(id)?.settle.caused('redraw', steadyNow())
    resizePty(id, cols, rows)
  },
  lives: (id) => { const p = panes.get(id); return !!p && p.kind === 'agent' && !p.diedAt && ptyPid(id) !== null },
})
const host = createWindowHost({
  mayClose: () => shuttingDown,
  onFocus: (on, itself) => presence.focus(on, itself),
  onRendererReset: () => {
    flow.resetAll()
    redraw.pageGone([...panes.keys()].filter((id) => screens.prints(id) > 0))
    screens.reset()
    sentBoard.reset()
  },
})
/**
 * What the saved board held for each feature, carried to every save so a feature
 * this build does not have keeps its data. See core/slices.
 */
let savedFeatures: FeatureData = {}

/**
 * Verification hook: force every pane to report a given context percentage, so
 * the gauge can be looked at before a live statusline has produced one. Never
 * set in normal use.
 */
const SMOKE_CTX = Number(process.env['HARNES_SMOKE_CTX'])

/**
 * What each agent can be launched on, asked of the agents themselves. Read at
 * startup and again when a picker opens; see main/models. The PATH is the
 * login shell's, the same one the consoles get - a GUI launch's own PATH does
 * not have Homebrew on it.
 */
const modelCatalog = createModelCatalog({
  env: async () => ({ ...process.env, PATH: await loginShellPath() }),
  log,
  onChange: () => pushSnapshot(),
  // The demo board shows a fixed catalogue, never the installed agents' own.
  ...(process.env['HARNES_DEMO'] ? { read: async () => DEMO_CATALOG } : {}),
  bins: () => ({ claude: agentBinary(getAdapter('claude'), prefs.get().settings), codex: agentBinary(getAdapter('codex'), prefs.get().settings) }),
})

/** Whether each START row's binary is there, remembered per line typed (a stat per change, not per snapshot). */
const foundFor = new Map<string, boolean | null>()
// The login shell's PATH, once, before anything is checked against it: a GUI
// launch's own PATH has no Homebrew, and a binary there would read as missing.
const pathKnown = (p: string): void => {
  notePath(p)
  foundFor.clear()
  missingAt = -Infinity
  pushSnapshot()
}
void loginShellPath().then(pathKnown).catch(() => {})
onLateShellPath(pathKnown)

/** Which agents are not here at all. Looked at again every few seconds, so installing one clears the note. */
const MISSING_EVERY_MS = 5_000
let missingAt = Infinity
let missingFor = ''
let missingNow: Record<string, boolean> = {}
function startMissing(): Record<string, boolean> {
  // Before the shell has answered, a GUI launch's bare PATH would call everything missing.
  const settings = prefs.get().settings
  const lines = `${settings.claudeStart}\n${settings.codexStart}`
  if (missingAt === Infinity || (lines === missingFor && steadyNow() - missingAt < MISSING_EVERY_MS)) return missingNow
  missingAt = steadyNow()
  missingFor = lines
  missingNow = Object.fromEntries(['claude', 'codex'].map((id) => [id, !shellPathPending() && agentMissing(getAdapter(id), settings)]))
  return missingNow
}
/** The agents' own parsers, asked about a START line as CONFIG is typed into. See main/startProbe. */
const startProbe = createStartProbe(nodeProbeDeps(() => loginShellPath()))

function startFound(): Record<string, boolean | null> {
  const out: Record<string, boolean | null> = {}
  for (const id of ['claude', 'codex']) {
    const line = String(prefs.get().settings[id === 'claude' ? 'claudeStart' : 'codexStart'])
    if (!foundFor.has(`${id}:${line}`)) foundFor.set(`${id}:${line}`, agentStart(getAdapter(id), prefs.get().settings).found)
    out[id] = foundFor.get(`${id}:${line}`) ?? null
  }
  return out
}

/**
 * The stage as it is on screen: the stored one plus the active pane's duo
 * partner (core/stage withCompanions). Everything that asks "is this pane
 * visible" asks this; only the saved layout reads board.stage itself.
 */
function shownStage() {
  return withCompanions(board.stage, paneGroups())
}
function shown(id: string): boolean {
  return isVisible(shownStage(), id)
}

/** Panes that belong together, as features report them. See core/groups. */
function paneGroups(): PaneGroup[] {
  return features.groups()
}

/** The party cards, with what only this file knows passed in. */
function boardSessions(): Session[] {
  const rev = revisions.current()
  return buildSessions({
    work: (id) => rev.panes.get(id)?.work ?? null,
    readingHistory: (id) => rev.panes.get(id)?.reading ?? false,
    panes: panes.values(),
    parked: (id) => life.standby.has(id),
    contestedExempt: contestedExemptIds(paneGroups()),
    forcedContextPct: SMOKE_CTX,
    autoModel: (agentId) => modelCatalog.get()[agentId]?.auto.model ?? null,
  })
}

function snapshot(): AppSnapshot {
  const rev = revisions.current()
  const sessions = boardSessions()
  const terminals = buildTerminals(panes.values(), steadyNow())
  return {
    questRev: rev.n,
    personHere: personHere(),
    sessions,
    terminals,
    hud: computeHud({ sessions, terminals }),
    // AS SHOWN, with a duo's partner beside its active member. layoutInput
    // saves the stored stage, which never holds it.
    stage: shownStage(),
    systemId: prefs.get().systemId,
    terminalFont: prefs.get().terminalFont,
    settings: prefs.get().settings,
    spells: prefs.get().spells,
    startedAt: appStartedAt,
    // From the revision: taken in the same instant as the counts.
    features: rev.features,
    models: modelCatalog.get(),
    startFound: startFound(),
    startMissing: startMissing(),
    startObserved: startObservations(panes.values()),
    startFailures: startFailures(),
    questSaving,
    procUnread: procHealth.view(),
    loginsUnread: unreadLogins(),
    orphans: orphanGroups(),
    questAsks: questAsksNow(),
    questsUnreadable: quests.unreadable(),
    later: later.view(),
    closedPanes: closedPanes.view(),
  }
}

const questAsksNow = () => ({ ...quests.questAsks(), ...demoAsks(panes.values()) })

/** The board's own quest windows: work no pane on the board owns. See AppSnapshot.orphans. */
function orphanGroups(): AppSnapshot['orphans'] {
  const detached = quests.detachedRows()
  const unknown = ownerUnknownRows(panes.values(), quests)
  return [
    ...(detached.length ? [{ id: ORPHAN_DETACHED, title: orphanTitle(ORPHAN_DETACHED), mercs: detached }] : []),
    ...(unknown.length ? [{ id: ORPHAN_UNKNOWN, title: orphanTitle(ORPHAN_UNKNOWN), mercs: unknown }] : []),
  ]
}

/** The board as it should come back next launch. */
function layoutInput() {
  // It leaves out jobs that went with their pane: only those the quest database has on disk.
  const owing = questLog?.owing() ?? []
  return {
    window: host.frame(),
    systemId: prefs.get().systemId,
    terminalFont: prefs.get().terminalFont,
    settings: prefs.get().settings,
    spells: prefs.get().spells,
    projects: prefs.get().projects,
    shelf: prefs.get().shelf,
    panes: layoutPanes(panes.values(), freshConversationExists, (id) => life.standby.has(id)),
    run: { openedAt: appStartedAt, savedAt: Math.floor(Date.now() / SAVED_STEP_MS) * SAVED_STEP_MS },
    stage: board.stage,
    features: withQuests(mergeFeatureData(savedFeatures, features.persisted()), owing, FEATURE_QUEST_KIND),
    later: later.saved(),
    startSeen: startSeen(),
  }
}

/** Held until they are clicked or closed: a banner object that is collected loses its click. */
const banners = new Set<Notification>()
function banner(text: { title: string; body: string }, silent: boolean, onClick: () => void): void {
  const n = new Notification({ ...text, silent })
  banners.add(n)
  // The oldest go first; a hundred unanswered banners need no more.
  if (banners.size > 100) banners.delete(banners.values().next().value!)
  n.on('click', () => {
    banners.delete(n)
    onClick()
  })
  n.on('close', () => banners.delete(n))
  // macOS took it. Whether it was drawn is macOS's to decide: a Focus, or harNES switched off there.
  n.on('show', () => log.info('banner-accepted'))
  n.show()
}

const bannerDeps = (silent: boolean): NotifyDeps => ({
  supported: () => Notification.isSupported(),
  show: (text, onClick) => banner(text, silent, onClick),
  focusPane: (p) => {
    board.stage = stageSetActive(board.stage, p.id)
    // Somebody clicked the banner: no need to ask whether they are here.
    p.seenAt = steadyNow()
    host.reveal()
    app.focus({ steal: true })
    pushSnapshot()
  },
})

function notify(pane: Pane): void {
  // Any feature may keep the banner down or make it silent (QUIET, or a cue
  // already played for this event). See FeatureHandle.notice.
  const choice = features.notice({ paneId: pane.id, reason: pane.triaged.needsReason })
  if (choice.show) notifyPane(pane, bannerDeps(choice.silent))
}

const doneBanners = createDoneBanners({
  stillDone: (id) => panes.get(id)?.triaged.needsReason === 'done' && !later.away(id),
  show: (ids) => {
    const said = ids.map((id) => ({ pane: panes.get(id)!, choice: features.notice({ paneId: id, reason: 'done' }) })).filter((x) => x.choice.show)
    notifyDone(said.map((x) => x.pane), {
      ...bannerDeps(said.some((x) => x.choice.silent)),
      showNeeds: () => {
        host.reveal()
        app.focus({ steal: true })
        host.send(CH.showNeeds)
      },
    })
  },
})

/**
 * THE QUEST REVISION (main/revision): taken at every send, read by everything
 * that counts or decides until the next one.
 */
const revisions = createRevisions({
  panes: () => [...panes.values()].filter((p) => !p.demo).map((p) => ({ id: p.id, mercs: p.lastReading?.mercs ?? [] })),
  lists: (id) => features.workLists(id),
  reading: (id) => paneReading(id),
  features: () => features.snapshots(),
  settled: () => restore.settled(),
  now: () => Date.now(),
})

/**
 * A pane's first full read of its quest history is still going: its own
 * helpers (a cold or partial read of any session it is bound to), or any
 * feature's (FeatureHandle.reading).
 */
function paneReading(id: string): boolean {
  const pane = panes.get(id)
  if (!pane || pane.demo) return false
  for (const w of [pane.watcher, ...(pane.retired ?? [])]) {
    if (w && w.helperCoverage() !== 'complete') return true
  }
  return features.reading(id)
}

/**
 * WHAT IS STILL TO BE READ BEFORE ANYBODY CAN SAY WHETHER A QUEST'S AGENT WAS TOLD (main/deciding): asked for one quest,
 * of the reader of its kind. A helper's command or job is decided by the pane's own reader too: its lead may have stopped
 * the helper, and it with it. `pane` null: the quests no pane owns.
 */
const decidingOf = (pane: Pane | null) => (kind: string, m: Mercenary): Deciding | null => {
  // Until the board is back nothing is read.
  if (!restore.settled()) return { state: 'reading', at: 'the board' }
  const own = (session: string | null | undefined, agentId: string | null): Deciding | null => {
    const w = pane ? [pane.watcher, ...(pane.retired ?? [])].find((x) => !!x && (!session || x.sessionId === session)) : null
    return w ? w.deciding(agentId) : session ? owedReads.deciding(session) : null
  }
  if (kind === 'own') return own(m.session, m.agentId)
  const by = features.deciding(kind, m.agentId)
  return by && decidingAll([by.files, by.lead === null ? null : own(by.lead, null)])
}

/** What a pane still has running, in the current revision. See main/revision. */
const workOf = (pane: Pane): MercWork => revisions.work(pane.id)

/** Which pane and conversation its quests belong to: after /clear nobody is left to collect the old one's. */
const placeOf = (pane: Pane): string => askPlace(pane.id, pane.watcher?.sessionId)

/** The quests no pane on the board owns, as lists: what a closed pane left (each row knowing of its close), and what fits no pane. */
const nobodysLists = (ids: readonly string[] = [ORPHAN_DETACHED, ORPHAN_UNKNOWN]): MercList[] =>
  withCloses(orphanGroups()!.filter((o) => ids.includes(o.id)).map((o): MercList => ({ kind: 'own', mercs: o.mercs })).concat(ids.flatMap((id) => features.workLists(id))), closedPanes.view(), 'own')

/** AN EJECT, WRITTEN DOWN FIRST: the pane, and what it has still going (core/closedPanes). harNES may be killed a second later. */
function closing(pane: Pane, label: string): { at: number; over(kind: string, id: string): void; done(): void } {
  const saved = layoutPanes([pane], freshConversationExists)[0] ?? null
  const rows = nobodysLists([ORPHAN_DETACHED]).flatMap((l) => l.mercs.map((m) => `${m.owner?.label}|${m.owner?.at}`))
  const at = closedPanes.add({
    id: pane.id, label, about: pane.lastReading?.title ?? null, pane: saved, reopen: canReopen(saved, isResumable),
    list: stillGoing(revisions.current().panes.get(pane.id)?.lists ?? [], 'own', (key) => quests.askOf(key)),
    look: { id: pane.id, agentId: pane.agentId, model: pane.lastReading?.model ?? pane.firstModel ?? null, archetype: pane.archetype, randomClass: pane.randomClass },
  }, (l, t) => rows.includes(`${l}|${t}`))
  const over = new Set<string>()
  return { at, over: (kind, id) => void over.add(listKey(kind, { agentId: id })), done: () => closedPanes.stopped(at, label, over) }
}

/**
 * REOPEN: an ejected pane as it was, with its chat, on the stage. Never a chat
 * that is open somewhere else. What stands in the way for now is said, and the
 * button stays; it goes when the pane is back, or its chat is gone for good.
 */
async function reopenPane(label: unknown, at: unknown): Promise<ReopenResult> {
  const p = closedPanes.paneOf(label, at)
  if (!p) return { why: 'gone' }
  if (!panes.has(p.id)) {
    if (chatOpen(p.resumeId ?? p.id, p.account ? profileDir(p.account) : null, claimedSessionIds(panes.values()))) {
      // Its own Claude is given a moment to end after the eject.
      return { why: Date.now() - Number(at) < 10_000 ? 'closing' : 'open' }
    }
    const chat = isResumable(p)
    if (chat === 'unknown') return { why: 'unread' }
    if (chat) await life.createSession(p.cwd, p.account, reopenOptions(p))
    if (chat && !panes.has(p.id)) return { why: 'failed' }
  }
  // Said here: a chat opened again counts as a restored pane, and one of those leaves the stage as it was.
  if (panes.has(p.id)) board.stage = stageSetActive(board.stage, p.id)
  closedPanes.reopened(label, at)
  pushSnapshot()
  return panes.has(p.id) ? { id: p.id } : { why: 'gone' }
}

/** Main's picture of the pane is of all it has printed, what still waits to go to the window included. */
const screenCurrent = (id: string): boolean => screens.current(id) && !ptyOwes(id)

const boxNobodys = (id: string): boolean => (panes.get(id)?.draftAt ?? null) === null && boxes.nobodys(id, ptyWroteAt(id))

/** What the owner put away until tomorrow. See core/later. */
const later = createLater({
  now: () => Date.now(),
  present: () => personHere(),
  settled: () => restore.settled(),
  word: (id) => panes.get(id)?.triaged ?? null,
  lists: (id) => (id === NOBODYS ? nobodysLists([ORPHAN_UNKNOWN]) : revisions.current().panes.get(id)?.lists ?? []),
  asks: () => {
    const demo = demoAsks(panes.values())
    return (key) => (Object.hasOwn(demo, key) ? demo[key] : quests.askOf(key))
  },
  version: () => `${revisions.current().n}/${quests.asksVersion}`,
  changed: () => pushSnapshot(),
})

/**
 * WHICH ENDINGS ASK FOR THE OWNER (main/askBook), on the words just settled:
 * every pane's quests, and those no pane owns, which nobody is left to collect.
 */
function askTick(): boolean {
  const lists = revisions.current().panes
  const at = [...panes.values()].filter((p) => !p.demo).map((pane) => {
    // A terminal somebody typed `claude` in has an agent as much as a pane does, while it runs.
    const hasAgent = pane.kind === 'agent' || Boolean(pane.running)
    return {
      id: placeOf(pane), lists: lists.get(pane.id)?.lists ?? [],
      working: hasAgent && railStatus({ status: pane.triaged.status, standby: life.standby.has(pane.id) }) === 'working',
      agent: hasAgent && pane.agent.status === 'working',
      deciding: decidingOf(pane),
    }
  })
  const nobodys = nobodysLists()
  const all: Array<{ id: string; lists: readonly MercList[]; working: boolean; agent: boolean; deciding: (kind: string, m: Mercenary) => Deciding | null }> = [...at, { id: NO_PLACE, lists: nobodys, working: false, agent: false, deciding: decidingOf(null) }]
  return quests.noteAsks(all, restore.settled() ? new Set(at.map((p) => p.id)) : null, { startedAt: appStartedAt, steady: steadyNow() })
}

/**
 * SOMEBODY HAD THESE ROWS IN FRONT OF THEM in the quest log, the only place a
 * quest is looked at: the ones that were asking, and that a person touched the
 * Mac since, are looked at. Presence is asked here and now, never taken from
 * the window's last snapshot.
 */
function questsLooked(shown: readonly Shown[]): boolean {
  if (!personHere()) return false
  const keys = sawAsking(shown, quests.questAsks(), (t) => presence.touchedSince(t))
  return keys.length > 0 && quests.lookedAt(keys)
}

/** The limits already told (core/turnFailure limitKey); and whether the pane changing now stopped at one of them. */
const limitsTold = createLimitsTold()
let told = false

/** Re-decide every pane, and tell the board if any of them moved. */
function statusTick(push = true): void {
  const here = personHere()
  if (here !== toldHere) {
    toldHere = here
    log.info('person', { here })
    if (push) pushSnapshot()
  }
  // No window, so no sends: the revision is taken here instead.
  if (push && !host.get()) revisions.publish()
  const changed = evaluateStatuses({
    panes: panes.values(),
    isVisible: (id) => shown(id),
    focused: personHere,
    seenUpTo: () => presence.seenUpTo(),
    hereSince: () => presence.hereSince(),
    transition: ({ pane, wasStatus, wasReason, seen, alert, success }) => {
      const { status, needsReason } = pane.triaged
      // Before the banner and the sound: news brings it back, and then both are owed as ever.
      const put = later.word(pane.id)
      // A USED-UP LIMIT STOPS EVERY PANE ON THE ACCOUNT: the first one says it, the rest only show it.
      told = limitsTold(needsReason === 'failed' ? limitKey(pane.configDir, pane.failure ?? null) : null, alert && !put && restore.settled())
      events.emit('status', { paneId: pane.id, status, needsReason, wasStatus, wasReason, seen: seen || told, alert: alert && !told, success, ...(put ? { later: true } : {}) })
      // Finished, really finished (not lost or stopped), with nobody looking at harNES.
      if (needsReason === 'done' && wasStatus === 'working' && success && !personHere() && restore.settled() && prefs.get().settings.notifyNeedsYou === 'done') doneBanners.finished(pane.id)
    },
    // Held until the board has finished coming back, or a restore that
    // brings back a blocked pane greets you with a notification for a
    // question you were asked yesterday.
    alert: (pane) => { if (!told && !later.away(pane.id) && prefs.get().settings.notifyNeedsYou !== 'off' && restore.settled()) notify(pane) },
    work: workOf,
    successes: (pane) => revisions.takeSuccesses(pane.id),
  }, steadyNow())
  // Before the board is back nothing is read, so nothing saved asks: it is said to be unread instead (decidingOf).
  const asked = askTick()
  const moved = later.tick()
  if ((changed || asked || moved) && push) pushSnapshot()
}

const holdAwake = createAwakeHold({
  start: () => powerSaveBlocker.start('prevent-app-suspension'),
  stop: (id) => powerSaveBlocker.stop(id),
})

/** A branch changes rarely, and this reads a file per pane sharing a project. */
const BRANCH_EVERY_PASSES = 5
let passes = 0

async function refreshAll(): Promise<void> {
  const branches = passes++ % BRANCH_EVERY_PASSES === 0 ? await reader.refreshBranches() : false
  // Together: a slow `ps` on a busy machine must not hold every pane's reading up.
  // Panes are independent; twelve serial awaits were twelve round-trips of latency.
  const [shells, moved, pids] = await Promise.all([
    reader.refreshShells(),
    Promise.all([...panes.values()].map(reader.refreshPane)),
    reader.refreshClaudePids(),
  ])
  if (branches || shells || pids || moved.some(Boolean)) pushSnapshot()
  await features.tick()
}

/** Push a demo pane's canned screen into the terminal it has instead of a PTY. */
function paintDemo(pane: Pane): void {
  if (!pane.demo || !host.get()) return
  host.send(CH.output, pane.id, demoPaint(pane.demo, demoCols.get(pane.id)))
}
/** How wide each demo pane is drawn. */
const demoCols = new Map<string, number>()
/** A pane was measured: a process is told, and a demo pane, which has none, is drawn again at its new width. */
function resizePane(id: string, cols: number, rows: number): void {
  const pane = panes.get(id)
  if (!pane?.demo) {
    paneSizes.note(id, cols, rows)
    return redraw.resize(id, cols, rows)
  }
  if (demoCols.get(id) === cols) return
  demoCols.set(id, cols)
  paintDemo(pane)
}

const verifyDeps: VerifyDeps = {
  window: () => host.get(),
  quit: () => app.quit(),
  systemId: () => prefs.get().systemId,
  createSession: (cwd, account) => life.createSession(cwd, account),
  togglePin: (id) => { board.stage = stageTogglePin(board.stage, id) },
  setActive: (id) => { board.stage = stageSetActive(board.stage, id) },
  push: () => pushSnapshot(),
}

function openWindow(bounds: WindowBounds | null): void {
  host.open(bounds)
  startCaptureHooks(process.env, verifyDeps)
}

function trustedFrame(event: unknown): boolean {
  const sender = host.get()?.webContents
  const e = event as Electron.IpcMainInvokeEvent
  return !shuttingDown && !!sender && e.sender === sender && e.senderFrame === sender.mainFrame
}

onProcHealth(() => pushSnapshot())

/** What the window says about saving quests, or null (main/questLog). */
let questSaving: AppSnapshot['questSaving'] = null
/** Every quest, kept for good, beside the files the board comes back from. Opened once the app is ready. */
let questLog: QuestLog | null = null

const features = startFeatures(MAIN_FEATURES, {
  trusted: trustedFrame,
  panes,
  board,
  createSession: (cwd, account, opts) => life.createSession(cwd, account, opts),
  groups: paneGroups,
  markPrompt: (id) => life.markPrompt(id),
  push: () => pushSnapshot(),
  onQuestRecord: (r, why) => questLog?.record(r, why),
  questsKept: () => questLog?.keep() ?? false,
  settings: () => prefs.get().settings,
  env: async () => ({ ...process.env, PATH: await loginShellPath() }),
  reveal: (file) => shell.showItemInFolder(file),
  on: (name, fn) => events.on(name, fn),
  emit: (name, e) => events.emit(name, e),
  settled: () => restore.settled(),
  teardowns: () => quests.teardowns(),
  windowFocused,
  windowShown,
  personHere,
  visible: (id) => shown(id),
  screenLive: (id) => screens.live(id, steadyNow()),
  screenCurrent: (id) => screenCurrent(id),
  boxNobodys: (id) => boxNobodys(id),
  typeOwn: (id, data) => {
    const took = writePty(id, data)
    if (took) boxes.own(id, !pressesReturn(data), steadyNow())
    return took
  },
  work: (id) => {
    const pane = panes.get(id)
    return pane ? workOf(pane) : NO_WORK
  },
  banner: (text) => {
    try {
      if (!Notification.isSupported()) return
      const n = new Notification(text)
      n.on('click', () => {
        host.reveal()
        app.focus({ steal: true })
      })
      n.show()
      log.info('banner', { title: text.title })
    } catch (err) {
      log.warn('banner-failed', { err: String(err) })
    }
  },
})

startLoops({
  output: () => {
    const send = host.get()
      ? (id: string, chunk: string) => {
          host.send(CH.output, id, chunk, screens.printed(id, steadyNow()))
          flow.sent(id, chunk.length)
        }
      : null
    drainOutput(panes.keys(), drainPty, send)
  },
  status: statusTick,
  awake: () => holdAwake(
    wantAwake(prefs.get().settings.stayAwake, awakeReadings(panes.values(), steadyNow()), anyGroupActive(paneGroups()), steadyNow()),
    prefs.get().settings.stayAwake,
  ),
  reading: refreshAll,
  ports: async () => {
    if (await refreshPorts(panes.values(), ptyPid, (shells) => scanPorts(shells))) pushSnapshot()
  },
})

// User themes are registered BEFORE the first window, so the very first paint
// can already be one - a theme that needed a restart to take effect would be a
// worse extension point than none.
const USER_SYSTEMS = installUserSystems(registerSystems)

app.whenReady().then(() => {
  // Opened first: everything below is worth having a record of, and a crash
  // during boot is the one there is otherwise no evidence for at all.
  startLogging({
    version: app.getVersion(),
    packaged: app.isPackaged,
    electron: process.versions['electron'],
    home: harnesHome(),
    projects: projectsRoot(),
    // The fingerprint of bug 10. A GUI launch has no config dir; a terminal
    // launch may, and that difference silently moved where the rail looked.
    inheritedConfigDir: Boolean(process.env['CLAUDE_CONFIG_DIR']),
  })
  // Who is using the memory macOS charges to harNES. See core/memory.
  startMemoryLog(() =>
    [...panes.values()].filter((p) => !p.demo).map((p) => ({ id: p.id, slot: p.slot, pid: ptyPid(p.id) })),
  )
  // SLEEP AND WAKE break every run of liveness misses (main/liveness): a miss
  // before the Mac slept and one after it are not two looks a minute apart.
  powerMonitor.on('suspend', () => procSnapshots.discontinuity('suspend'))
  powerMonitor.on('resume', () => procSnapshots.discontinuity('resume'))
  powerMonitor.on('shutdown', () => { macEndsAt = steadyNow(); quitGate.macEnds() })
  powerMonitor.on('suspend', () => presence.away('sleep', true))
  powerMonitor.on('resume', () => presence.away('sleep', false))
  powerMonitor.on('lock-screen', () => presence.away('lock', true))
  powerMonitor.on('unlock-screen', () => presence.away('lock', false))
  powerMonitor.on('user-did-resign-active', () => presence.away('user', true))
  powerMonitor.on('user-did-become-active', () => presence.away('user', false))
  registerIpc()
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate(Boolean(process.env['VITE_DEV_SERVER_URL']), () => about.open(), features.helpItems().map((i) => ({ ...i, click: () => { if (host.get()) host.reveal(); i.click() } })))))
  // After the board is back, not before: asking two CLIs for their catalogues
  // is nothing the first paint needs, and a restore is busy enough.
  setTimeout(() => void modelCatalog.refresh(true), 5000)

  // The saved board. Chrome settings are applied BEFORE the window exists, so the
  // first paint is already the system you left on rather than a default that
  // swaps a frame later. The smoke hooks override, so verification stays
  // deterministic no matter what is on disk.
  const first = loadLayout()
  const restored = first.state === 'read' ? first.layout : null
  // Taken here, not in restoreParty: with restoring off, the data must still survive.
  if (restored) takeUpLayout(restored)
  openWindow(restored?.window ?? null)

  // The demo party: a full rail to click through without spending a Claude
  // session on every pane. Never fires unless the flag is set.
  if (process.env['HARNES_DEMO']) {
    startDemo(process.env, {
      panes, board,
      paint: paintDemo,
      features: (now) => features.demo(now),
      push: () => pushSnapshot(),
    })
  }

  const smoke = process.env['HARNES_SMOKE_CWD']
  // BEFORE ANYTHING IS RESTORED OR SAVED: a first run imports the files as the last version left them.
  questLog = createQuestLog({
    home: harnesHome(),
    off: Boolean(process.env['HARNES_DEMO'] || smoke),
    ...(process.env['HARNES_DEMO'] || smoke ? {} : { elsewhere: elsewhere(harnesHome(), path.join(harnesHome(), 'questdb', 'quests.db')) }),
    appStartedAt,
    appVersion: app.getVersion(),
    saveWords: () => savesQuestWords(prefs.get().settings),
    settled: () => restore.settled(),
    helpers: () => ({ records: quests.all(), whole: !quests.writesHeld }),
    ...(questsFile === 'read' ? {} : {
      putBack: (records, teardowns) => {
        putBackHelpers(quests, records, teardowns)
        // The board may have settled without them: those whose pane did not come back are DETACHED, as then.
        if (restore.settled()) quests.detachMissing(new Set(panes.keys()))
        pushSnapshot()
      },
    }),
    featureRecords: () => features.questRecords(),
    teardowns: () => quests.teardowns(),
    folderOf: (id) => panes.get(id)?.cwd ?? launchLayout?.panes.find((p) => p.id === id)?.cwd ?? null,
    savedRecords: (key, saved) => FEATURE_SAVED_QUESTS[key]?.(saved) ?? null,
    texts: (r) => (r.kind === 'helper' ? helperTexts(r, path.join(harnesHome(), 'cache', 'notices'), quests) : features.questTexts(r)),
    runs: (r) => helperRuns(r, path.join(harnesHome(), 'cache', 'notices'), quests),
    births: processBirths,
    reading: (id) => paneReading(id),
    onStatus: (s) => {
      questSaving = s.message ? { failing: s.state === 'not-saving', message: s.message } : null
      pushSnapshot()
    },
  })
  // A SAVED BOARD THAT COULD NOT BE READ is not a fresh install: every save
  // stays held (layout saveLayout), nothing is detached, and the read is tried
  // again until it reads or the file is found gone.
  if (first.state === 'unreadable') retryLayout(Boolean(smoke))
  else settleLayout(restored, Boolean(smoke))
  startVerifyHooks(process.env, verifyDeps)
  app.on('activate', () => {
    // The Dock icon brings a closed window back as it was left, and a dead one to life.
    if (!host.get()) openWindow(host.lastFrame())
    // Minimized, the Mac brings the board back by itself, but not while About is in sight.
    else if (host.revive() || host.closed() || host.get()?.isMinimized()) host.reveal()
  })
})

/** The saved board as it was read at launch: the base the owner's marks are written into before the restore settles. */
let launchLayout: PersistedLayout | null = null

/**
 * THE OWNER'S CLEAR AND SEEN MARKS, KEPT BEFORE THE BOARD SETTLES.
 * The layout is never saved until the restore settles (a half-restored board
 * must not replace the saved one), but rows restored from it are shown, and
 * cleared or looked at, for minutes on a large board. Only their marks are
 * written (publish createMarksSaver): the saved layout as read at launch, each
 * feature's saved data with this run's marks applied, nothing else. Written
 * at the push after the click (a crash keeps it), at a quit, and again by a
 * second launch that quits before settling, on top of what the first wrote.
 * Helper marks are in the quest store's own file (QuestStore ownerMark).
 */
const saveOwnerMarks = createMarksSaver<PersistedLayout>({
  settled: () => restore.settled(),
  // As the file is NOW, never the copy read at launch: another
  // writer's change since is kept. Only once a board was read at launch.
  read: () => (launchLayout ? readLayoutNow() : null),
  stamp: () => layoutStamp(),
  marks: (saved) => features.ownerMarks(saved),
  save: (layout) => {
    const ok = saveLayout(layout)
    if (ok) log.info('owner-marks-saved', { before: 'settle' })
    return ok
  },
})

/** The saved board's own settings and the features' saved data, taken up once it is read. */
function takeUpLayout(layout: PersistedLayout): void {
  launchLayout = structuredClone(layout)
  savedFeatures = layout.features
  features.loaded(layout)
  prefs.load(layout)
  later.load(layout.later)
  loadStartSeen(layout.startSeen)
  host.noteFrame(layout.window)
}

/** Bring the saved board back, or, with nothing to bring back, free the board to be saved. */
function settleLayout(restored: PersistedLayout | null, smoke: boolean): void {
  if (restored && !smoke) owedReads.expect(restored)
  // Restoring and smoke-launching would fight over the rail, so the saved party
  // only comes back on a normal boot.
  if (restored && !smoke && prefs.get().settings.restoreMode !== 'off') {
    void restore.run(restored).then(() => {
      // A pane that did not come back cannot finish its work: DETACHED, with whose it was.
      const n = quests.detachMissing(new Set(panes.keys()))
      if (n > 0) log.info('quests-detached', { missing: n })
      void owedReads.start()
    })
    return
  }
  // Nothing to bring back: the board is free to be saved from here on.
  restore.skip(smoke ? null : restored)
  // Nothing came back, so nothing saved has a pane: outstanding work is DETACHED.
  quests.detachMissing(new Set(panes.keys()))
  if (!smoke) void owedReads.start()
}

/** How often an unreadable saved board is read again: twice 5 s apart (so a permanent parse failure is set aside about 10 s in), then up to once a minute. */
const LAYOUT_RETRY_MS = [5_000, 5_000, 15_000, 30_000, 60_000]

/** Read an unreadable saved board again until it reads or is gone; saves stay held meanwhile. */
function retryLayout(smoke: boolean, attempt = 0): void {
  const wait = LAYOUT_RETRY_MS[Math.min(attempt, LAYOUT_RETRY_MS.length - 1)]!
  const t = setTimeout(() => {
    if (shuttingDown) return
    const again = loadLayout()
    if (again.state === 'unreadable') return retryLayout(smoke, attempt + 1)
    log.info('layout-retry-settled', { state: again.state, attempts: attempt + 1 })
    if (again.state === 'read') takeUpLayout(again.layout)
    settleLayout(again.state === 'read' ? again.layout : null, smoke)
    pushSnapshot()
  }, wait)
  t.unref?.()
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') void shutdown()
})

/**
 * Bypass Electron's graceful quit.
 *
 * PTY read threads are native and can fire into a tearing-down V8. Killing them and
 * calling app.exit() is the difference between quitting and crashing on quit.
 */
let shuttingDown = false

async function shutdown(): Promise<void> {
  if (shuttingDown) return
  shuttingDown = true
  // A copy opened from here on waits for this one to finish (main/instance).
  sayInstance('quitting')
  endShellProbes()
  // THE BACKSTOP: whatever happens below, the app exits. Each step is bounded
  // (quitTeardown's budget, every `ps` its own timeout); this is for the step
  // nobody foresaw.
  setTimeout(() => {
    log.warn('shutdown-bound-hit', { ms: QUIT_BUDGET_MS + 4_000 })
    // What the steps before it saved is saved; the database still gets its close.
    try { questLog?.close() } catch { /* going anyway */ }
    try { log.flushSync('shutdown') } catch { /* going anyway */ }
    leave('shutdown complete (bounded)')
  }, QUIT_BUDGET_MS + 4_000)
  // THE LAYOUT FIRST, and on its own: before any signal, and depending on
  // nothing after it. Last write wins, and it happens BEFORE the panes are torn
  // down - killPty removes them from the map, and an empty map serialises to an
  // empty party. Quitting mid-restore, or with a saved board that could not be
  // read, leaves the file alone (layout saveLayout holds it).
  try {
    // `closedAt`: this was a quit, and what it saw at work is what it cuts off (core/cutOff).
    if (restore.settled()) saveLayout({ ...layoutInput(), run: { openedAt: appStartedAt, savedAt: Date.now(), closedAt: Date.now() } })
    else saveOwnerMarks()
  } catch (err) {
    log.warn('shutdown-layout-save-failed', { err: String(err) })
  }
  // Nothing goes out after the last save: panes exiting would each save a smaller board.
  publisher.stop()
  try {
    log.flushSync('shutdown')
  } catch {
    // The log is not worth a lost quit.
  }
  const roots = new Map<string, number>()
  // EACH ROOT'S IDENTITY FROM LAUNCH: the quit signals only the process it started.
  const launched = new Map<string, number>()
  for (const pane of panes.values()) {
    const who = ptyIdentity(pane.id)
    if (!who) continue
    roots.set(pane.id, who.pid)
    launched.set(pane.id, who.spawnedAt)
  }
  try {
    const { timedOut, verdicts } = await quitTeardown({
      roots,
      launched,
      snapshotSync: (ms, only) => processSnapshotSync(ms, only),
      snapshot: () => processSnapshot(),
      daemons: (asked) => claudeDaemons(asked),
      drain: () => quests.drain(),
      // THE RECORDED TEARDOWN (core/quests Teardown): the attempts at work whose
      // pane's process this quit stops, the features' own, and what it means
      // to signal. Only those may later read "stopped when harNES quit". A
      // helper is listed with its pane's process, which must be found gone
      // after the signal (`gone` below) before the quit is its cause.
      record: (at, rootProcs, intended) => {
        quests.noteTeardown(at, appStartedAt, {
          covered: [...quests.atWork((r) => stoppedByQuit(r.paneId, rootProcs, quitFresh), (r) => (r.paneId !== null ? rootProcs.get(r.paneId) ?? null : null)), ...features.atTeardown()],
          // MEANT, NOT YET SENT: `processes` is written from the signals delivered.
          intended,
        })
        quests.saveSync()
        questLog?.save()
        quests.close()
        for (const pane of panes.values()) pane.watcher?.dispose()
      },
      send: (pid, sig) => signal(pid, sig),
      releaseAll: () => releaseAll(),
      delivered: (at, list) => {
        quests.noteTeardownDelivered(at, list)
        quests.saveSync()
      },
      gone: (at, gone, unverified) => {
        quests.noteTeardownGone(at, gone, unverified)
        quests.saveSync()
        questLog?.save()
      },
      now: () => Date.now(),
      elapsed: () => performance.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      warn: (msg, ctx) => log.warn(msg, ctx),
    })
    if (timedOut) log.warn('shutdown-budget-short', { budget: QUIT_BUDGET_MS })
    const held = verdicts.filter((v) => v.verdict !== 'gone')
    if (held.length) log.info('shutdown-trees-held', { trees: held.map((v) => ({ root: v.root, verdict: v.verdict, pids: v.held.slice(0, 8) })) })
  } catch (err) {
    log.warn('shutdown-teardown-failed', { err: String(err) })
    try { releaseAll() } catch { /* going anyway */ }
  }
  questLog?.close()
  leave('shutdown complete')
}

/**
 * THE END, with everything saved and closed: the layout and quests.json were
 * written synchronously above and the quest database is closed. So the next
 * copy may start, and this process goes for certain, whatever Electron's own
 * threads are waiting for.
 */
function leave(words: string): void {
  // The smoke run's proof that everything above finished. See scripts/smoke.mjs.
  console.error(`[harNES] ${words}`)
  endForCertain()
  sayInstance('done')
  app.releaseSingleInstanceLock()
  app.exit(0)
}

/**
 * ASK BEFORE QUITTING STOPS WORK. Quitting kills every process a pane started,
 * which takes a pane's background Codex jobs with it, silently. A feature that
 * knows of such work says so, and the user decides. Never on a scripted run.
 * One at a time, and a fault never ends that: main/quitGate.
 */

/** How long the quit warning waits for a fresh reading of every pane's helpers. */
const QUIT_READ_MS = 2_000

/**
 * Re-read every pane's helpers now; the panes that have a FRESH reading: one
 * that began after this asked (a read in flight from before, or from before a
 * STANDBY wake, does not count), finished in time, and covered the whole
 * session. refreshPane settling, even with its caught-error false, proves
 * none of that; anything else is "not read yet and may still be working".
 */
async function freshHelperReadings(): Promise<Set<string>> {
  // EVERY WATCHER THAT CONTRIBUTES ROWS: the pane's own and each retired one
  // still read (an older session with helpers at work). The pane is fresh only
  // when all of them read in full since this asked; a retired watcher that
  // failed must not leave the current one to vouch for the pane.
  const asked = [...panes.values()].filter((p) => p.watcher).map((p) => ({
    p,
    tickets: [p.watcher!, ...(p.retired ?? [])].map((w) => ({ w, ticket: w.requestFresh() })),
  }))
  // A pane whose agent names its own chats (Codex) has no watcher: every chat of it, read since this asked.
  const chats = [...panes.values()].filter((p) => !p.watcher && !p.demo && getAdapter(p.agentId).chats)
  const since = steadyNow()
  const all = Promise.all([...asked.map(({ p }) => p), ...chats].map((p) => reader.refreshPane(p).catch(() => false)))
  await Promise.race([all, new Promise((resolve) => setTimeout(resolve, QUIT_READ_MS))])
  // A pane on a guessed transcript is never fresh: its helpers are OWNER UNKNOWN, and the warning says it may have work.
  return new Set(asked.filter(({ p, tickets }) => p.watcher !== null && tickets.length > 0 && !followsGuess(p)
    && tickets[0]!.w === p.watcher && tickets.every(({ w, ticket }) => w.readSince(ticket))).map(({ p }) => p.id)
    .concat(chats.filter((p) => chatsReadSince(p, since)).map((p) => p.id)))
}

/** The panes read fresh by the quit warning: only their helpers may be recorded as stopped by the quit. */
let quitFresh: Set<string> | undefined

/** macOS said it is logging out, restarting or shutting down, then; it may be called off again (another app's question), so only for a while. */
let macEndsAt = -Infinity
const MAC_ENDS_MS = 10 * 60_000

async function confirmQuit(closed: AbortSignal): Promise<boolean> {
  // The panes' own subagents first: they live inside their session's process
  // and die with it, exactly like the background commands.
  // From a reading taken now, not the last tick's; a pane not read in time is
  // said to be unread, never counted as having none at work.
  const smoke = Object.keys(process.env).some((k) => k.startsWith('HARNES_SMOKE'))
  const fresh = smoke ? undefined : await freshHelperReadings()
  quitFresh = fresh
  // Each pane's word as of now: a turn begun or ended since the last tick counts as it is.
  if (!smoke) statusTick(false)
  // ONE REVISION, taken now, for the panes' helpers; the features' reasons in
  // the same synchronous pass, from the same state the revision just took.
  const rev = revisions.publish()
  const own = [...panes.values()].map((p) => ({
    id: p.id,
    slot: p.slot,
    watcher: p.watcher,
    retired: p.retired ?? [],
    lastReading: { mercs: rev.panes.get(p.id)?.lists[0]?.mercs ?? [] },
  }))
  // AGENTS IN THE MIDDLE OF A TURN: a slip on ⌘Q ended them all without a word. Not when the Mac itself is ending: that never waited for them.
  const agents = steadyNow() - macEndsAt < MAC_ENDS_MS ? null : agentQuitReason([...panes.values()].filter((p) => !p.demo), (id) => life.standby.has(id))
  const reasons = [...(agents ? [agents] : []), ...helperQuitReasons(own, fresh), ...features.quitReasons()]
  if (reasons.length === 0 || Object.keys(process.env).some((k) => k.startsWith('HARNES_SMOKE'))) return true
  const go = await askQuit({ message: quitHeadline(reasons), detail: reasons.join('\n') }, closed)
  log.info('quit-asked', { reasons, quit: go })
  return go
}

/** The question with nothing to prepare, for when preparing the other one failed. */
async function plainQuit(closed: AbortSignal): Promise<boolean> {
  return askQuit({ message: 'Quit harNES?', detail: 'harNES could not check what is still running. Quitting stops it.' }, closed)
}

async function askQuit(words: { message: string; detail: string }, closed: AbortSignal): Promise<boolean> {
  // A sheet on a closed (hidden) window is a question nobody can see.
  const win = host.get()?.isVisible() ? host.get() : null
  const opts = { type: 'warning' as const, buttons: ['Quit anyway', 'Cancel'], defaultId: 1, cancelId: 1, ...words, signal: closed }
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return response === 0
}

/** One quit at a time, and a fault never ends that (main/quitGate). */
const quitGate = createQuitGate({
  ask: confirmQuit,
  plain: plainQuit,
  quit: () => void shutdown(),
  failed: (step, err) => log.error('quit-question-failed', { step, err: String(err) }),
})

app.on('before-quit', (e) => {
  e.preventDefault()
  quitGate.request()
})

const about = createAboutWindow(() => getSystem(prefs.get().systemId))
// The quit question is a sheet on the board: About must not stand in front of it. After the quit is on its way, so nothing here can hold it back.
app.on('before-quit', () => about.close())

function registerIpc(): void {
  const ipc = ipcMain
  const push = (urgent?: boolean) => pushSnapshot(urgent)
  registerBoardIpc(ipc, {
    snapshot,
    sessions: boardSessions,
    refreshModels: () => {
      // CONFIG or the picker is opening: look for the agents again too.
      push()
      return modelCatalog.refresh()
    },
    checkStart: (agentId, line) => startProbe.check(agentId, line),
    tryStart: (ids) => life.tryStart(ids),
    dismissCutOff: () => {
      for (const p of panes.values()) if (p.cutOff?.many) p.cutOff.seen = true
      push()
    },
    dismissStartFailure: (agentId) => {
      dismissFailure(agentId)
      push()
    },
  })
  registerPanesIpc(ipc, {
    panes, board, prefs, life, push, quests,
    cast: (paneId, spellId) => { later.typed(paneId); events.emit('cast', { paneId, spellId }) },
    later,
    reopenPane,
    screenCurrent,
    boxHoldsOwn: (id) => boxes.holdsOwn(id),
    screenLive: (id) => screens.live(id, steadyNow()),
    // The window's writes are the owner's input (keys, paste, spells): counted
    // per launch (lifecycle noteInput). Relays and keep-alives do not come this way.
    writePty: (id, data) => {
      const before = panes.get(id)?.ownerInputs ?? 0
      life.noteInput(id, data)
      if ((panes.get(id)?.ownerInputs ?? 0) !== before) later.typed(id)
      return writePty(id, data)
    },
    resizePty: resizePane,
    ackOutput: (id, bytes) => flow.acked(id, bytes),
    outputReady: () => {
      flow.resetAll()
      // The demo prints its screens once. A window slower than that to load was left with blank panes.
      for (const pane of panes.values()) if (pane.demo) paintDemo(pane)
    },
    paintDemo,
    sendOutput: (id, text) => host.send(CH.output, id, text),
    personHere,
    questsLooked: (shown) => { if (questsLooked(shown)) pushSnapshot() },
    screenReported: (id, upTo) => {
      screens.reported(id, upTo)
      const p = panes.get(id)
      if (p && (p.kind === 'agent' || p.running)) boxes.shown(id, p.agentId, p.buffer, ptyWroteAt(id), steadyNow())
    },
    groups: paneGroups,
    readTail,
    revealPath: (file) => shell.showItemInFolder(file),
    // A click's watcher keeps its report indexes where the panes' watchers do.
    noticeDir: process.env['HARNES_DEMO'] || process.env['HARNES_SMOKE_CWD'] ? null : path.join(harnesHome(), 'cache', 'notices'),
  })
  registerSystemIpc(ipc, {
    panes, push,
    ptyPid,
    killPort,
    openExternal: (url) => void shell.openExternal(url),
    testBanner: () => banner({ title: 'harNES', body: 'This is what a banner looks like.' }, false, () => host.reveal()),
    bannerSettings: () => void shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=app.harnes.console'),
    // PARENTED TO THE WINDOW, which on macOS is the difference between a sheet
    // that belongs to harNES and a loose application-modal panel. The loose one
    // is owned by nothing, so it does not go away with the window that loaded it
    // and it can be left painted over the board while the main process is busy
    // spawning the console you just chose - which is exactly when this happens,
    // every time.
    chooseFolder: (choice) => {
      const win = host.get()
      return win ? dialog.showOpenDialog(win, choice) : dialog.showOpenDialog(choice)
    },
    attachmentsDir: () => path.join(harnesHome(), 'attachments'),
  })
  registerAttachIpc(ipc, {
    panes,
    parked: (id) => life.standby.has(id),
    current: (id) => screens.current(id),
    printed: (id) => screens.prints(id),
    writePty: (id, data) => {
      life.noteInput(id, data)
      return writePty(id, data)
    },
    sendOutput: (id, text) => host.send(CH.output, id, text),
    drafted: (pane) => { pane.draftAt ??= steadyNow() },
    note: (n) => host.send(CH.attachNote, n),
    keepDir: () => path.join(harnesHome(), 'attachments', 'drops'),
    // macOS empties this one itself, and the floating screenshot is gone from it as soon as it is let go.
    tempDirs: () => [...new Set([os.tmpdir(), fs.realpathSync(os.tmpdir())])],
    toPng: (file) => {
      const image = nativeImage.createFromPath(file)
      return image.isEmpty() ? null : image.toPNG()
    },
  })
  registerPrefsIpc(ipc, {
    prefs, push,
    defaultLaunch: () => defaultLaunch(prefs.get().settings, undefined, shellPathPending()),
    userSystems: USER_SYSTEMS,
    listProfiles,
    ensureProfile,
    discoverProjects,
  })
  features.registerIpc(ipc)
}

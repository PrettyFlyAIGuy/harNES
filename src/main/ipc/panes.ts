/** Everything the window does to one pane, or to the party's order. */

import type { ReopenResult } from '@core/closedPanes'
import type { Later } from '../later'
import { steadyNow } from '@core/steadyClock'
import os from 'node:os'
import { CH, helperNone, type MercReport } from '@shared/ipc'
import { membersWith, type PaneGroup } from '@core/groups'
import { otherAgent } from '@core/otherAgent'
import { cleanPaneLabel } from '@core/paneLabel'
import { castPrompt, castSays, castStop, castText, promptArrived, type CastPane, type CastResult, type CastWhy, asksBeside } from '@core/cast'
import { applyPartyOrder, pin as stagePin, setActive as stageSetActive, togglePin as stageTogglePin } from '@core/stage'
import { composerDraft, inputCause, looksWaiting, menuOpen, pressesReturn } from '@core/status'
import { agentIds } from '../../agents'
import type { Board } from '../board'
import type { Lifecycle } from '../lifecycle'
import { log } from '../log'
import { bindingIsGuess, type Pane } from '../panes'
import { demoReport } from '../demo'
import type { Prefs } from '../prefs'
import type { IpcRouter } from './router'
import { isOwnerlessHelper, readerKey, type QuestStore } from '../quests'
import { readerSessions, refreshing } from '../reading'
import { SessionWatcher, projectsRootFor, type ReportRead } from '../watcher'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN, OWN_CAMP, cleanPicks, helperId, pickNames, recordMerc, type QuestRecord } from '@core/quests'
import { seenOnSight } from '@core/subagents'

export interface PanesIpcDeps {
  panes: Map<string, Pane>
  board: Board
  prefs: Prefs
  life: Lifecycle
  /** Main's picture of the pane's screen is of all it has printed (main/screens current), and not an old one (live). */
  screenCurrent?(id: string): boolean
  /** A line of harNES's own stands unsent in its box (main/box). */
  boxHoldsOwn?(id: string): boolean
  screenLive?(id: string): boolean
  /** False: the terminal is gone or refused it. */
  writePty(id: string, data: string): boolean
  resizePty(id: string, cols: number, rows: number): void
  /** The window has begun listening. Output sent before that will never be answered. */
  outputReady(): void
  /** The window has parsed this much. */
  ackOutput(id: string, bytes: number): void
  /** Show a demo pane's canned screen. */
  paintDemo(pane: Pane): void
  /** Write straight to a pane's terminal in the window. */
  sendOutput(id: string, text: string): void
  /** Somebody is looking at harNES now. See main/presence. Absent: assume so. */
  personHere?(): boolean
  /** The quest log had these rows of nobody's in front of a person. See main/askBook. */
  questsLooked?(shown: Array<{ key: string; since: number }>): void
  /** The window reported this pane's screen. See main/screens. */
  screenReported?(id: string, upTo?: number): void
  groups(): PaneGroup[]
  readTail(file: string): Promise<string>
  /** Show a file in Finder. Never "open with": see openReport. */
  revealPath(file: string): void
  push(urgent?: boolean): void
  /** A spell went into a pane. For anyone listening (main/events `cast`). */
  /** REOPEN (main/closedPanes). */
  reopenPane?: (label: unknown, at: unknown) => Promise<ReopenResult>
  /** What is put away until tomorrow (main/later). */
  later?: Pick<Later, 'opened' | 'put' | 'back'>
  cast?(paneId: string, spellId: string): void
  /** The board's quest records: rows no current watcher reads (older sessions, closed panes). */
  quests?: QuestStore
  /**
   * Where the watchers a click makes (a DETACHED or OWNER UNKNOWN row's) keep
   * their checkpoints: the panes' own folder, so a record's report index
   * built once is found again. Omitted: kept in memory only.
   */
  noticeDir?: string | null
}

/** How often a send looks for its prompt in the pane's box, and for how long. See core/cast. */
const CAST_LOOK_MS = 250
const CAST_SHOW_MS = 10_000
/** How long a cast waits for the pane's picture to catch up, and how often it asks. */
const CAST_SEE_MS = 1_500
const CAST_SEE_STEP_MS = 50

export function registerPanesIpc(ipc: IpcRouter, deps: PanesIpcDeps): void {
  const { panes, board, prefs, life, push } = deps

  ipc.on(CH.outputReady, () => deps.outputReady())
  ipc.on(CH.outputAck, (_e, id: string, bytes: number) => deps.ackOutput(id, bytes))

  // `chosen`: picked by hand with LOAD FOLDER, which puts it on the shelf even
  // where discovery would not. See layout.ShelfEntry.
  ipc.handle(CH.createSession, async (_e, req: { cwd: string; account?: string | null; chosen?: boolean }) =>
    req?.chosen === true
      ? life.createSession(req.cwd ?? process.cwd(), req.account ?? null, { chosen: true })
      : life.createSession(req?.cwd ?? process.cwd(), req?.account ?? null),
  )

  // Load without the picker. The inheritance lives HERE rather than in the
  // renderer because `account` is a main-side concept - the snapshot only carries
  // the resolved configDir, and re-deriving an account from that would be guessing.
  ipc.handle(CH.openTerminal, async (_e, from: string | null) => life.createTerminal(from))

  ipc.handle(CH.loadHere, async (_e, from: string | null) => {
    const parent = from ? panes.get(from) : null
    // NOT process.cwd(). A GUI-launched app's working directory is `/`, so
    // loading with no pane to inherit from opened a console at the root of
    // the filesystem - which is not a project, and is the one directory you
    // least want an agent pointed at. Home is the honest "nowhere in
    // particular".
    // THE SAME AGENT AS THE PANE YOU ARE IN, whatever the project or CONFIG would open.
    const own = parent && (parent.kind === 'agent' || parent.running) ? parent.agentId : null
    return own ? life.createSession(parent!.cwd, parent!.account, { agentId: own }) : life.createSession(parent?.cwd ?? os.homedir(), parent?.account ?? null)
  })

  // THE SAME FOLDER, THE OTHER AGENT (⌥⌘N). `guest`: working in a folder already
  // open, so it is no load: no separate copy is made even where the project asks
  // for one, and the shelf and the project's own agent and model stay as they were.
  ipc.handle(CH.openOther, async (_e, from: string, want?: string) => {
    const parent = panes.get(from)
    if (!parent || parent.kind !== 'agent') return null
    const agentId = otherAgent(parent.agentId, agentIds(), want)
    if (!agentId) return null
    // A named login is Claude's alone.
    const id = await life.createSession(parent.cwd, agentId === 'claude' ? parent.account : null, { agentId, caps: { guest: true }, beside: true })
    // Not on this Mac: createSession has said so and left no pane.
    if (!panes.has(id)) return null
    // BESIDE THE ONE YOU ARE IN, and it takes the keyboard.
    if (board.stage.active === from) board.stage = stagePin(board.stage, from)
    board.stage = stageSetActive(board.stage, id)
    push(true)
    return id
  })

  ipc.handle(CH.closeSession, (_e, id: string) => life.eject(id))

  ipc.on(CH.write, (_e, id: string, data: string) => {
    deps.writePty(id, data)
    if (typeof data !== 'string') return
    if (pressesReturn(data)) {
      life.markPrompt(id)
      return
    }
    const pane = panes.get(id)
    if (!pane) return
    if (data === '\u001a' && pane.running) pane.suspended = true
    const atMenu = menuOpen(pane.buffer)
    // Whether something you typed is now sitting unsent in its box.
    pane.draftAt = composerDraft(data, pane.draftAt, steadyNow(), atMenu)
    // A key that answers a menu starts work like a prompt does. Anything else
    // you send moves the screen without asking the agent for anything: keys
    // into the composer, or the focus report a selection makes. See
    // core/status inputCause and ScreenCause.
    const cause = inputCause(data, atMenu)
    if (cause === 'answer') pane.settle.submitted(steadyNow())
    else pane.settle.caused(cause, steadyNow())
  })

  ipc.on(CH.resize, (_e, id: string, cols: number, rows: number) => {
    // The agent repaints at the new size; that repaint is not a turn.
    panes.get(id)?.settle.caused('redraw', steadyNow())
    deps.resizePty(id, cols, rows)
  })

  ipc.handle(CH.setActive, (_e, id: string) => {
    board.stage = stageSetActive(board.stage, id)
    deps.later?.opened(id)
    const pane = panes.get(id)
    // Looking at it clears the needs-you("done"); with nobody there, the status tick does when somebody is.
    if (pane && (deps.personHere?.() ?? true)) pane.seenAt = steadyNow()
    // Opened: what it says of its cut-off turn is read, there (core/cutOff).
    if (pane?.cutOff && (deps.personHere?.() ?? true)) pane.cutOff.seen = true
    // Selecting it re-attaches, refits and focuses its terminal, and the agent
    // answers with a repaint. Said here as well as by the focus report, because
    // an agent that never asked for focus reports still repaints.
    pane?.settle.caused('redraw', steadyNow())
    // A demo pane has no PTY, so its stage content is pushed on selection.
    if (pane?.demo) deps.paintDemo(pane)
    // Urgent: the window is waiting on this to draw the pane you clicked.
    push(true)
  })

  /**
   * Reorder the party by hand.
   *
   * `slot` has always been the rail's order and is already persisted, so this
   * only has to renumber it. Order is NEVER changed automatically - a row that
   * moves on its own costs you the spatial memory of where your sessions are,
   * which is the whole reason status does not sort the rail.
   *
   * Panes missing from `ids` keep their relative order and follow the ones that
   * were named, so a stale list from a renderer that has not seen a new session
   * cannot drop it off the rail.
   */
  ipc.handle(CH.setPartyOrder, (_e, ids: string[]) => {
    if (!Array.isArray(ids)) return
    const current = [...panes.values()].sort((a, b) => a.slot - b.slot).map((p) => p.id)
    const next = applyPartyOrder(current, ids.filter((id) => typeof id === 'string'))
    next.forEach((id, i) => {
      const pane = panes.get(id)
      if (pane) pane.slot = i + 1
    })
    log.info('party-reordered', { asked: ids.length, applied: next.length })
    push()
  })

  ipc.handle(CH.toggleRailPin, (_e, id: string) => {
    const pane = panes.get(id)
    if (!pane) return
    const pinned = !pane.railPinned
    // A GROUP IS FAVORITED AS ONE. Starring one half moved it to the top of the
    // rail and left its partner in the middle - the bracket broken, the pair
    // that works as a unit filed in two places. Every member takes the star.
    const ids = membersWith(deps.groups(), id)
    for (const pid of ids) {
      const p = panes.get(pid)
      if (p) p.railPinned = pinned
    }
    log.info('rail-pin', { pane: id, pinned, panes: ids.length })
    push()
  })

  ipc.handle(CH.setLabel, (_e, id: string, label: unknown) => {
    const pane = panes.get(id)
    if (!pane) return
    pane.label = cleanPaneLabel(label)
    log.info('pane-label', { pane: id, set: pane.label !== null })
    push()
  })

  ipc.handle(CH.reopenPane, (_e, label: unknown, at: unknown) => deps.reopenPane?.(label, at) ?? { why: 'gone' })
  ipc.handle(CH.putLater, (_e, ids: unknown) => deps.later?.put(ids))
  ipc.handle(CH.bringBack, (_e, ids: unknown, opened: unknown) => deps.later?.back(ids, opened === true))

  // Answers whether anything changed: a full stage holds no more, and the window says so.
  ipc.handle(CH.togglePin, (_e, id: string) => {
    const was = board.stage
    board.stage = stageTogglePin(was, id)
    push()
    return board.stage !== was
  })

  ipc.on(CH.reportScreen, (_e, id: string, text: string, upTo?: unknown) => {
    if (process.env['HARNES_DEBUG_SCREEN'] && typeof text === 'string') {
      console.error(`[screen ${id}] len=${text.length} waiting=${looksWaiting(text)}\n---\n${text.slice(-900)}\n---`)
    }
    const pane = panes.get(id)
    // The rendered screen replaces the raw byte accumulation entirely - see
    // renderer screenText() for why the stream is not a usable picture.
    if (pane && typeof text === 'string') {
      pane.buffer = text
      deps.screenReported?.(id, typeof upTo === 'number' ? upTo : undefined)
    }
  })

  ipc.on(CH.markSeen, (_e, id: string) => {
    const pane = panes.get(id)
    if (pane && (deps.personHere?.() ?? true)) pane.seenAt = steadyNow()
    push()
  })

  /**
   * Cast a spell. The renderer names one; main looks it up and types it.
   *
   * Deliberately NOT "write this text to that pane": that would be an IPC channel
   * for putting arbitrary keystrokes into a live Claude session, which is a much
   * larger thing to expose than a list of prompts the user wrote.
   *
   * WHAT MAY STOP IT is core/cast's, asked here for every way in, and asked again
   * before Return. The answer says what happened, never what was meant to.
   */
  const casting = new Set<string>()
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  const castPane = (id: string): CastPane | null => {
    const p = panes.get(id)
    if (!p) return null
    return {
      name: `P${p.slot}`, agent: p.kind === 'agent' || Boolean(p.running), shell: p.kind === 'shell', agentId: p.agentId,
      screen: p.buffer,
      // A keep-alive or a relayed message still waiting there would go out with the spell.
      draft: (p.draftAt !== null && p.draftAt !== undefined) || deps.boxHoldsOwn?.(id) === true,
      help: p.triaged.status === 'needs-you' && p.triaged.needsReason === 'asked',
    }
  }
  /** Until main has seen what the pane last printed: a question may be on its way. False: it cannot see the pane. */
  const seen = async (id: string): Promise<boolean> => {
    for (let waited = 0; waited < CAST_SEE_MS; waited += CAST_SEE_STEP_MS) {
      if (deps.screenCurrent?.(id) ?? true) return true
      await wait(CAST_SEE_STEP_MS)
    }
    // It never stops printing: a picture that keeps up is as good as there is.
    return deps.screenLive?.(id) ?? true
  }
  ipc.handle(CH.castSpell, async (_e, id: string, spellId: string, opts?: { send?: boolean }): Promise<CastResult> => {
    const pane = panes.get(id)
    let at = castPane(id)
    const spell = prefs.get().spells.find((s) => s.id === spellId)
    // The window may ask for less than the spell does, never more.
    const sends = spell?.submit === true && opts?.send !== false
    const refuse = (why: CastWhy): CastResult => {
      log.info('spell-refused', { pane: id, why })
      return { ok: false, why, say: castSays(why, at?.name) }
    }
    if (casting.has(id)) return refuse('busy')
    const stop = castStop(at, sends)
    if (stop) return refuse(stop)
    if (!pane || !at || !spell) return refuse('failed')
    const done = (sent: boolean, say?: string): CastResult => {
      log.info('spell-cast', { pane: id, spell: spell.id, submit: spell.submit, sent })
      deps.cast?.(id, spell.id)
      return { ok: true, sent, ...(say ? { say } : {}) }
    }
    if (pane.demo) {
      // A demo pane has no PTY, so the cast is echoed into its terminal instead.
      // Without this the demo shows a feature that visibly does nothing, which
      // is worse than not showing it at all.
      deps.sendOutput(id, `\r\n> ${castPrompt(spell).replace(/\n/g, '\r\n  ')}`)
      return done(sends)
    }
    casting.add(id)
    try {
      // THE LAST LOOK before anything is typed, at the screen as it is.
      if (!await seen(id)) return refuse('failed')
      at = castPane(id)
      const late = castStop(at, sends)
      if (late || !at) return refuse(late ?? 'no-pane')
      if (!deps.writePty(id, castText(spell, at))) return refuse('failed')
      // In the box and unsent from this moment: a draft, on the clock drafts are timed by.
      pane.draftAt ??= steadyNow()
      if (!sends) return done(false)
      const typed = pane.ownerInputs ?? 0
      const promptedAt = pane.lastPromptAt
      const text = castPrompt(spell)
      for (let waited = 0; waited < CAST_SHOW_MS; waited += CAST_LOOK_MS) {
        await wait(CAST_LOOK_MS)
        const now = castPane(id)
        if (!now) return done(false)
        // They pressed Return themselves: it went, with whatever they added.
        if (pane.lastPromptAt !== promptedAt) return done(true)
        if (asksBeside(now, text)) return done(false, `${now.name} asked something first. The prompt was not sent.`)
        if ((pane.ownerInputs ?? 0) !== typed) return done(false, 'You were typing, so the prompt was not sent.')
        if (!promptArrived(now, text)) continue
        // And the last look before Return, the same way.
        const saw = await seen(id)
        const last = castPane(id)
        if (!saw || !last || asksBeside(last, text) || !promptArrived(last, text) || (pane.ownerInputs ?? 0) !== typed) continue
        if (!deps.writePty(id, '\r')) return done(false, 'The prompt is on the line, not sent.')
        life.markPrompt(id)
        return done(true)
      }
      return done(false, 'The prompt is on the line, not sent. Press Return in the pane.')
    } finally {
      casting.delete(id)
    }
  })

  /**
   * REPORT READS THE ANSWER; IT DOES NOT OPEN A FILE.
   *
   * It handed the merc's own record to the system's "open with default app".
   * That record is a JSON log of the whole run - megabytes, `.jsonl`, which no
   * application on a Mac claims - so the click brought up "There is no
   * application set to open this document", and turned the merc into "left
   * the party" on the way. The answer is now read out of the record and
   * shown in the quest log.
   */
  /**
   * THE WATCHER THAT CAN READ THIS HELPER'S RECORD: the pane's own, a retired
   * one, or - for a row only the records still hold (an older session of the
   * pane, a closed pane) - one made for the session the record names.
   */
  /** The helper's own session and account, as the row named them (absent fields match any). */
  const whoOf = (raw: unknown): { session?: string; profile?: string | null } => {
    const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
    return {
      ...(typeof o['session'] === 'string' ? { session: o['session'] } : {}),
      ...(typeof o['profile'] === 'string' || o['profile'] === null ? { profile: o['profile'] as string | null } : {}),
    }
  }
  /** The attempt the row showed, when the renderer said: undefined when it did not. */
  const shownAttempt = (raw: unknown): string | null | undefined => {
    const a = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['attempt'] : undefined
    return typeof a === 'string' || a === null ? a : undefined
  }
  /** The helper record a row names: by its whole key when the row says its session and account. */
  const helperRecord = (paneId: string | null, agentKey: string, who: { session?: string | null; profile?: string | null }, also: (r: QuestRecord) => boolean = () => true): QuestRecord | null =>
    deps.quests?.all().find((r) => r.kind === 'helper' && r.nativeId === helperId(agentKey) && pickNames(who, r.sessionId, r.profile)
      && (paneId !== null ? r.paneId === paneId : r.detachedAt !== null) && also(r)) ?? null
  /**
   * THE WATCHERS BEHIND THE OWNER UNKNOWN WINDOW: every pane still
   * following a guessed session, its own watcher and retired ones. Their
   * helpers are the window's rows, so RESULT and CLEAR reach them through these.
   */
  // Round 6: by each watcher's own proof, so a proved pane's retired guessed session is here too.
  const unknownWatchers = (): SessionWatcher[] =>
    [...panes.values()].filter((p) => !p.demo && refreshing(p))
      .flatMap((p) => (bindingIsGuess(p) ? [p.watcher, ...(p.retired ?? [])] : (p.retired ?? []).filter((w) => w.ownerUnproven)))
      .filter((w): w is SessionWatcher => !!w)
  /** Every session a watcher reads: the ownerless records of any other are listed from the records (reading ownerUnknownRows). */
  // Round 7: only watchers still refreshing (reading readerSessions), by profile and session.
  const readSessions = (): Set<string> => readerSessions(panes.values())
  const watcherFor = async (sessionId: string, agentKey: string, who: { session?: string | null; profile?: string | null } = {}): Promise<SessionWatcher | null> => {
    if (sessionId === ORPHAN_UNKNOWN) {
      const live = unknownWatchers().filter((w) => pickNames(who, w.sessionId, w.profile))
      for (const w of live) if (await w.reportFile(agentKey)) return w
      // A ROW ONLY THE RECORDS HOLD (its session no watcher reads): one made for the session it names.
      const read = readSessions()
      const rec = deps.quests?.all().find((r) => isOwnerlessHelper(r) && r.nativeId === helperId(agentKey)
        && !read.has(readerKey(r.sessionId!, r.profile)) && pickNames(who, r.sessionId, r.profile))
      const slug = typeof rec?.extra?.['slug'] === 'string' ? (rec.extra['slug'] as string) : null
      if (rec?.sessionId && slug && deps.quests) return new SessionWatcher(rec.sessionId, slug, () => {}, projectsRootFor(rec.profile), deps.noticeDir ?? null, deps.quests)
      return live[0] ?? null
    }
    const pane = panes.get(sessionId)
    // Only the watcher of the session (and account) the row names: the same helper id in another session is another helper.
    const live = pane ? [pane.watcher, ...(pane.retired ?? [])].filter((w): w is SessionWatcher => !!w && pickNames(who, w.sessionId, w.profile)) : []
    for (const w of live) if (await w.reportFile(agentKey)) return w
    const quests = deps.quests
    if (!quests) return live[0] ?? null
    if (!pane && sessionId !== ORPHAN_DETACHED) return null
    const rec = helperRecord(pane ? pane.id : null, agentKey, who)
    const slug = typeof rec?.extra?.['slug'] === 'string' ? (rec.extra['slug'] as string) : null
    if (!rec?.sessionId || !slug) return live[0] ?? null
    return new SessionWatcher(rec.sessionId, slug, () => {}, projectsRootFor(rec.profile), deps.noticeDir ?? null, quests)
  }

  /**
   * A HELPER REPORT AS THE PANEL DRAWS IT: why there is no answer
   * in its own words (MercReport.none), and the rest of a cut request in its
   * record (SHOW RECORD).
   */
  const withWords = (r: ReportRead): MercReport => {
    const none = helperNone(r)
    return { ...r, ...(none ? { none } : {}), ...(r.askedCut ? { askedRest: r.file ? 'SHOW RECORD' : null } : {}) }
  }

  ipc.handle(CH.openReport, async (_e, sessionId: string, agentKey: string, live?: unknown, rawWho?: unknown) => {
    const pane = panes.get(sessionId)
    // A demo merc has no record: its report is stated with it.
    if (pane?.demo && typeof agentKey === 'string') return demoReport(pane.demo, agentKey)
    if (typeof agentKey !== 'string') return null
    const who = whoOf(rawWho)
    const w = await watcherFor(sessionId, agentKey, who)
    // No watcher reads it: still a row the records hold (a LOST CONTACT one of a session no watcher follows).
    const held = !w && deps.quests && (pane || sessionId === ORPHAN_DETACHED) && helperRecord(pane ? pane.id : null, agentKey, who)
    // NOTHING HOLDS IT: the open says it could not be found.
    if (!w && !held) return withWords({ text: null, file: null, status: 'not-found' })
    // ONLY THE ATTEMPT THE ROW SHOWED: a wake before this request arrived made a newer one, still unread.
    const shown = shownAttempt(rawWho)
    // Its request and answer are that attempt's, not the newest one's.
    // NO WATCHER, NO RECORD READ: it says so, never "nothing written".
    const report: ReportRead = w ? await w.readReport(agentKey, shown) : { text: null, file: null, status: 'not-found' }
    // ONLY AN OPEN THAT SHOWED THE ANSWER IS A LOOK: one still being
    // read, or whose record, attempt or rows could not be found, acknowledges
    // nothing, a LOST CONTACT row's included: that one moves on by
    // being listed long enough (seenOnSight), not by an open that showed
    // nothing. A running merc's TASK ▾ is not its report read either.
    if (w && report.file && !report.status && live !== true) {
      if (shown === undefined) w.markReportSeen(agentKey)
      else w.markReportSeen(agentKey, shown)
    }
    return withWords(report)
  })

  // LISTED LONG ENOUGH: a cut-off or lost helper moves from NEEDS ATTENTION to HISTORY.
  ipc.on(CH.questsLooked, (_e, shown: unknown) => {
    if (!Array.isArray(shown)) return
    deps.questsLooked?.(shown.slice(0, 500).filter((x): x is { key: string; since: number } => !!x && typeof x === 'object' && typeof (x as { key?: unknown }).key === 'string' && Number.isFinite((x as { since?: unknown }).since)))
  })
  ipc.on(CH.questsSeen, (_e, sessionId: unknown, rawPicks: unknown) => {
    if (typeof sessionId !== 'string') return
    const pane = panes.get(sessionId)
    if (!pane || pane.demo) return
    const picks = cleanPicks(rawPicks).filter((p) => p.camp === OWN_CAMP && p.pane === sessionId)
    if (picks.length === 0) return
    const live = [pane.watcher, ...(pane.retired ?? [])].filter((w): w is SessionWatcher => !!w)
    let n = 0
    for (const w of live) n += w.markListedSeen(picks)
    if (deps.quests) {
      const frozen = picks.filter((p) => {
        const r = helperRecord(pane.id, p.id, p)
        return !!r && seenOnSight(recordMerc(r))
      })
      n += deps.quests.seenPicked(pane.id, new Set(live.map((w) => w.sessionId)), frozen)
    }
    if (n > 0) push()
  })

  ipc.handle(CH.revealReport, async (_e, sessionId: string, agentKey: string, rawWho?: unknown) => {
    if (typeof agentKey !== 'string') return
    const w = await watcherFor(sessionId, agentKey, whoOf(rawWho))
    if (!w) return
    const file = await w.reportFile(agentKey)
    if (file) deps.revealPath(file)
  })

  ipc.handle(CH.clearQuests, async (_e, sessionIds: string[], rawPicks?: unknown) => {
    const ids = Array.isArray(sessionIds) ? sessionIds : []
    let cleared = 0
    // THE ROWS THE LOG SHOWED, each on its attempt: only those go (core/quests QuestPick).
    if (rawPicks !== undefined) {
      const picks = cleanPicks(rawPicks).filter((p) => p.camp === OWN_CAMP && ids.includes(p.pane))
      for (const id of ids) {
        const mine = picks.filter((p) => p.pane === id)
        if (mine.length === 0) continue
        if (id === ORPHAN_DETACHED) {
          if (deps.quests) cleared += deps.quests.clearPicked(null, new Set(), mine)
          continue
        }
        // OWNER UNKNOWN: the guessed panes' watchers hold these rows.
        if (id === ORPHAN_UNKNOWN) {
          for (const w of unknownWatchers()) cleared += w.clearPicked(await w.checkStamps(mine))
          if (deps.quests) cleared += deps.quests.clearOwnerless(readSessions(), mine)
          continue
        }
        const pane = panes.get(id)
        if (!pane) continue
        const live = [pane.watcher, ...(pane.retired ?? [])].filter((w): w is SessionWatcher => !!w)
        // STAMPS RE-READ AT THE CLICK, by each watcher, before any clears.
        for (const w of live) cleared += w.clearPicked(await w.checkStamps(mine))
        if (deps.quests) cleared += deps.quests.clearPicked(pane.id, new Set(live.map((w) => w.sessionId)), mine)
      }
      if (cleared > 0) {
        log.info('quests-cleared', { sessions: ids.length, quests: cleared, picked: picks.length })
        push()
      }
      return cleared
    }
    for (const id of ids) {
      const pane = panes.get(id)
      cleared += pane?.watcher?.clearFinished() ?? 0
      for (const w of pane?.retired ?? []) cleared += w.clearFinished()
      // Rows only the records hold: an older session's, and the board's DETACHED window.
      if (pane && deps.quests) {
        const live = new Set([pane.watcher?.sessionId, ...(pane.retired ?? []).map((w) => w.sessionId)].filter((x): x is string => !!x))
        cleared += deps.quests.clearFrozen(pane.id, live)
      }
      if (id === ORPHAN_DETACHED && deps.quests) cleared += deps.quests.clearDetached()
      if (id === ORPHAN_UNKNOWN) {
        for (const w of unknownWatchers()) cleared += w.clearFinished()
        if (deps.quests) cleared += deps.quests.clearOwnerless(readSessions(), null)
      }
    }
    if (cleared > 0) {
      log.info('quests-cleared', { sessions: ids.length, quests: cleared })
      push()
    }
    return cleared
  })
}

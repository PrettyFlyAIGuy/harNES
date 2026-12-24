/**
 * WHAT EVERY PANE IS DOING, re-decided on the status tick. No Electron: the
 * window and the notification are passed in, so this is tested directly.
 */

import { DEFAULT_STATUS_CONFIG, computeStatus, refreshSeen, type StatusWhy } from '@core/status'
import { paneStatus } from '@core/cardStatus'
import { midTurn } from './cutOff'
import { shouldAlert } from '@core/hud'
import type { TurnFailure } from '@core/turnFailure'
import { NO_WORK, helpersQuitWarning, isRunning, mercWork, runningMercCount, type MercList, type MercWork } from '@core/subagents'
import type { AwakePane } from '@core/awake'
import type { Mercenary, NeedsReason, SessionStatus } from '@shared/types'
import { log } from './log'
import { couldNotRun, type Pane } from './panes'

export interface StatusDeps {
  panes: Iterable<Pane>
  /** On stage right now. */
  isVisible(id: string): boolean
  /** Somebody is looking at harNES now (main/presence here): what they can see on stage needs no alert. */
  focused(): boolean
  /**
   * Until when they have seen what is on stage (main/presence): their last
   * touch, or null with nobody looking. A reply that finished in an empty
   * room, or just after somebody walked off, still needs you. Absent: now.
   */
  seenUpTo?(): number | null
  /**
   * Since when somebody has been there without a break (main/presence); null
   * with nobody. A reply that finished before that finished in an empty room:
   * being back is not seeing it, touching its pane is. Absent: always there.
   */
  hereSince?(): number | null
  /** A pane has just come to need you and you are not looking at it. */
  alert(pane: Pane): void
  /**
   * Any status change, with what it was and whether it alerted: for listeners
   * on the board (main/events `status`). Called before `alert`.
   */
  transition?(t: { pane: Pane; wasStatus: SessionStatus; wasReason: NeedsReason | null; seen: boolean; alert: boolean; success: boolean }): void
  /**
   * What the pane still has running: its own subagents and every feature's
   * list (Codex jobs, background shells), through core/subagents mercWork -
   * the function every count in the window runs. Omitted: nothing is.
   */
  work?(pane: Pane): MercWork
  /**
   * Rows of this pane newly seen to end in success since last asked (main/revision
   * takeSuccesses): seen at work, then DONE, after the restore baseline.
   */
  successes?(pane: Pane): number
}

/**
 * WHAT A PANE STILL HAS RUNNING, the one count (core/subagents mercWork): its
 * own subagents off its reading, then every feature's list (Codex jobs,
 * background shells). Its status, the HUD's MERCS, the keep-alive and the
 * eject guard all come from this; the window runs mercWork on the same lists.
 */
export function paneWork(pane: Pick<Pane, 'lastReading'>, featureLists: readonly MercList[]): MercWork {
  return mercWork([{ kind: 'own', mercs: pane.lastReading?.mercs ?? [] }, ...featureLists])
}

/**
 * Each pane's own subagents at work, as the quit warning words them. See
 * core/subagents helpersQuitWarning. From each pane's latest reading; `fresh`,
 * when given, names the panes re-read just now, and a pane with helpers to
 * read that is not among them, or whose read was cold or partial
 * (SessionWatcher helperCoverage), is named as not read: never counted as
 * none. Panes are named by slot (P3), which two panes in one folder never share.
 */
/** A watcher as the quit warning asks it (SessionWatcher.shownUnconfirmed). */
interface ShownUnconfirmed { shownUnconfirmed?(): { fresh: readonly unknown[]; held: readonly unknown[] } }

export function helperQuitReasons(
  list: Iterable<{ id: string; lastReading?: { mercs: Mercenary[] } | null; slot?: number; watcher?: (ShownUnconfirmed & { helperCoverage?(): string }) | null; retired?: ReadonlyArray<ShownUnconfirmed> }>,
  fresh?: ReadonlySet<string>,
): string[] {
  let n = 0
  const names: string[] = []
  const unread: string[] = []
  for (const p of list) {
    const name = p.slot && p.slot > 0 ? `P${p.slot}` : p.id
    // NO FRESH READ AT QUIT: its rows are the last tick's, and a
    // helper drawn working then may have ended since. In no count: named as
    // may still be working.
    const stale = !!p.watcher && !!fresh && !fresh.has(p.id)
    if (p.watcher && (stale || (p.watcher.helperCoverage?.() ?? 'complete') !== 'complete')) {
      if (!unread.includes(name)) unread.push(name)
    }
    // A ROW DRAWN FROM ITS SAVED RECORD (held or provisional, `checkedAt`) is
    // not a look: never counted as still working, its pane said to be not read
    // yet instead (round 7 final gate: the quest scene's P5 said both).
    const mercs = p.lastReading?.mercs ?? []
    // Or held as not confirmed (`unconfirmed`, its host not proved, round 10):
    // in no count either, so the pane is named, never left out.
    if (mercs.some((m) => (m.checkedAt !== undefined || m.unconfirmed === true) && isRunning(m)) && !unread.includes(name)) unread.push(name)
    // AND WHAT ITS WATCHERS SHOWED UNCONFIRMED: helpers drawn at
    // work from a read not yet whole, never stored, or records drawn held, in
    // its own session or an earlier one (or under OWNER UNKNOWN for a guessed
    // pane). In no count; the pane is named as may still be working.
    const shown = [p.watcher, ...(p.retired ?? [])].map((w) => w?.shownUnconfirmed?.()).filter((x) => !!x)
    if (shown.some((s) => s.fresh.length > 0 || s.held.length > 0) && !unread.includes(name)) unread.push(name)
    const at = stale ? 0 : runningMercCount(mercs.filter((m) => m.checkedAt === undefined))
    if (at === 0) continue
    n += at
    if (!names.includes(name)) names.push(name)
  }
  const said = helpersQuitWarning(n, names, unread)
  return said ? [said] : []
}

/** The quit warning names this many panes, and then says how many more. */
const QUIT_NAMES = 4

/**
 * THE AGENTS IN THE MIDDLE OF A TURN, as the quit warning words them: the panes whose card says WORKING for the agent's own
 * turn, as EJECT asks. One that is WORKING only for what it started is named by that work's own line. Null: none.
 */
export function agentQuitReason(list: Iterable<Pick<Pane, 'id' | 'slot' | 'kind' | 'running'> & { agent: Pick<Pane['agent'], 'status'>; triaged: Pick<Pane['triaged'], 'status'> }>, parked: (id: string) => boolean): string | null {
  const names = [...list]
    .filter((p) => midTurn(p, parked(p.id)))
    .sort((a, b) => a.slot - b.slot)
    .map((p) => (p.slot > 0 ? `P${p.slot}` : p.id))
  const n = names.length
  if (n === 0) return null
  const where = n > QUIT_NAMES + 1 ? `${names.slice(0, QUIT_NAMES).join(', ')} and ${n - QUIT_NAMES} more` : names.join(', ')
  return `${n} agent${n === 1 ? ' is' : 's are'} still working (${where}). Quitting stops ${n === 1 ? 'it' : 'them'}.`
}

/**
 * WHO THE QUIT'S TEARDOWN MAY RECORD AS STOPPED: a helper of a
 * pane whose process this quit stops (`roots`) and whose helpers were read
 * fresh at quit (`fresh`, from the quit warning's read). One drawn working
 * only by an older read may have ended since: never recorded as "stopped when
 * harNES quit". No fresh read asked (`fresh` undefined): as the roots say.
 */
export function stoppedByQuit(paneId: string | null, roots: ReadonlyMap<string, unknown>, fresh?: ReadonlySet<string>): boolean {
  return paneId !== null && roots.has(paneId) && (fresh === undefined || fresh.has(paneId))
}

/** The breakdown as the run log says it: busy per kind, no names, no prompts. */
const workLog = (w: MercWork) => ({ busy: w.busy, out: w.out, commands: w.commands, byKind: w.byKind })
const sameWork = (a: MercWork, b: MercWork) =>
  a.busy === b.busy && a.out === b.out && a.commands === b.commands && JSON.stringify(a.byKind) === JSON.stringify(b.byKind)

/** The launch each pane's agent was last seen running in, by its own status file; -1 when that names another session than the record read. */
const cameUp = new WeakMap<Pane, number>()

/**
 * WHAT THE PANE'S RECORD SAYS OF ITS NEWEST TURN: how it died, null when it did
 * not, undefined when there is no record to go by and the screen decides (core/
 * status looksErrored): no conversation yet, a record that cannot be read, or an
 * old one resumed by an agent that has not shown it is up, or the record of a
 * session the agent has left (a /clear not followed yet). A parked pane has no
 * agent, so nothing failed in it; started again, it says what it said before.
 */
export function recordedFailure(pane: Pane, now: number): TurnFailure | null | undefined {
  const launch = pane.launched?.at ?? 0
  if (pane.claudePid) cameUp.set(pane, pane.watcher && pane.claudePid.sessionId !== pane.watcher.sessionId ? -1 : launch)
  const turn = pane.lastReading?.turn
  if (!turn) return undefined
  const seen = cameUp.get(pane)
  if (seen === -1 || (seen !== launch && !(launch > 0 && (turn.at ?? 0) >= launch))) return undefined
  if (!turn.failed) return null
  // A PROMPT JUST SENT: it is over at once, and the record says so a moment later. If nothing went in, it is back.
  if ((pane.lastPromptAt ?? 0) > (turn.at ?? 0) && pane.settle.trusted(now)) return null
  return turn.failed
}

/** It failed before this launch: said on its card, but not news. */
const oldFailure = (pane: Pane): boolean => (pane.lastReading?.turn?.at ?? Infinity) < (pane.launched?.at ?? 0)

/** The `why`s that mean bytes were seen and set aside. See core/status StatusWhy. */
const IGNORED: ReadonlySet<StatusWhy> = new Set<StatusWhy>(['typing', 'redraw', 'boot', 'keepalive', 'brief'])
/** The last one logged per pane, so a spell of it is one line. */
const ignoredBefore = new WeakMap<Pane, StatusWhy | null>()
/** Since when a pane that was cut off is in front of its owner. */
const cutInFront = new WeakMap<Pane, number>()
/** The agent's own word last tick, so a change in it alone still reaches the board. */
const agentBefore = new WeakMap<Pane, SessionStatus>()
/** The last HELP override logged per pane, so a spell of it is one line. */
const overrideBefore = new WeakMap<Pane, 'suppressed' | 'forced' | null>()

/**
 * THE STATUS TICK. Everything harNES already knows, re-read often.
 *
 * SPLIT FROM THE READING LOOP, and that split is the whole point. Status used to
 * be evaluated once a second on the same timer that reads transcripts, stats the
 * context drop-file and shells out to `ps` - so the cheapest question in the app
 * ("has this pane's screen changed?") ran at the cadence of the most expensive
 * one, and up to a second of pure lag sat in front of thresholds that are
 * already deliberately slow.
 *
 * Nothing here touches a disk or a process. It reads a buffer the renderer
 * already pushed and some timestamps, so it can run several times a second and
 * cost nothing, and a pane's status now changes about as fast as the thresholds
 * themselves allow rather than a second later.
 *
 * The thresholds are NOT reduced. They are what keeps the rail from flickering -
 * a blip is not work, and an alert that retracts itself teaches you to ignore
 * alerts. This removes the lag ON TOP of them, which was never deliberate.
 */
/** Returns whether anything the board shows moved. */
export function evaluateStatuses(deps: StatusDeps, now: number): boolean {
  let changed = false
  const seenTo = deps.seenUpTo ? deps.seenUpTo() : now
  const hereSince = deps.hereSince ? deps.hereSince() : -Infinity

  for (const pane of deps.panes) {
    if (pane.demo) continue // stated, not observed

    // A terminal has one bit of state and no triage: "command not found" is a
    // Tuesday in a shell, not an alert, and a prompt sitting there is what a
    // shell IS. It still has to be noticed changing, or its word goes stale.
    if (pane.kind === 'shell' && !pane.running) {
      const busy = pane.rhythm.isWorking(now)
      if (busy !== pane.wasWorking) {
        pane.wasWorking = busy
        changed = true
      }
      continue
    }

    // The screen is observed on the same tick it is read, so the settle tracker
    // and the marker scan can never disagree about what was on screen.
    pane.settle.observe(pane.buffer, now)
    // Seen BEFORE triage, because the turn's end is now stamped inside it: a
    // visible pane whose seen-stamp lagged a tick behind would read as having
    // finished while you looked away.
    // LEFT DONE IN AN EMPTY ROOM: stays so until its pane is opened, clicked,
    // typed in or scrolled (ipc/panes setActive, markSeen).
    const ended = Math.max(pane.finishedAt ?? -Infinity, pane.stateSince ?? -Infinity)
    const missed = ended > (pane.seenAt ?? -Infinity) && (hereSince === null || ended < hereSince)
    pane.seenAt = refreshSeen(!missed && seenTo !== null && deps.isVisible(pane.id), Math.max(seenTo ?? 0, pane.seenAt ?? 0), pane.seenAt)
    const failure = recordedFailure(pane, now)
    pane.failure = failure ?? null
    const { stateSince, why, helpOverride, ...agent } = computeStatus({
      rhythm: pane.rhythm,
      settle: pane.settle,
      hold: pane.hold,
      // The AGENT's own turn: its screen rules are about it, not its helpers.
      wasWorking: pane.agent.status === 'working',
      buffer: pane.buffer,
      now,
      stateSince: pane.stateSince,
      seenAt: pane.seenAt,
      gate: pane.gate,
      // Claude Code's own pid file, when there is one: it alone decides HELP.
      // No agent is running to ask: whatever is left on its screen is no question.
      helpFromAgent: couldNotRun(pane) ? 'quiet' : (pane.claudePid?.verdict ?? null),
      failedByRecord: couldNotRun(pane) ? true : failure === undefined ? undefined : failure !== null,
    })
    // THE SCREEN AND THE AGENT DISAGREED ABOUT HELP, once per spell of it, so a
    // HELP that did not show (or showed before the screen) can be read back.
    const override = helpOverride ?? null
    if (override !== (overrideBefore.get(pane) ?? null)) {
      if (override) {
        log.info(override === 'suppressed' ? 'help-suppressed' : 'help-from-pidfile', {
          pane: pane.id,
          screenReason: override === 'suppressed' ? 'asked' : null,
          pid: pane.claudePid?.pid ?? null,
          status: pane.claudePid?.status ?? null,
          waitingFor: pane.claudePid?.waitingFor ?? null,
        })
      }
      overrideBefore.set(pane, override)
    }
    pane.stateSince = stateSince
    // A LIVE SUCCESS: its own turn ending under harNES's eyes, or a row seen at
    // work and then DONE. Only one of these makes the pane's DONE a completion.
    if ((pane.agent.status === 'working' && agent.status !== 'working') || (deps.successes?.(pane) ?? 0) > 0) pane.liveSuccess = true
    pane.agent = agent
    // CUT OFF WHEN harNES CLOSED (core/cutOff): said until it works again, and news until its owner has had it open.
    if (pane.cutOff && agent.status === 'working') {
      delete pane.cutOff
      changed = true
    } else if (pane.cutOff && !pane.cutOff.seen && deps.isVisible(pane.id)) {
      // On the stage as harNES came back, nobody opened it: read once somebody has touched the Mac with it in front of them.
      const from = cutInFront.get(pane) ?? now
      cutInFront.set(pane, from)
      if (seenTo !== null && seenTo > from) {
        pane.cutOff.seen = true
        changed = true
      }
    }
    // THE PANE'S WORD: the agent's turn and every piece of work it started.
    // See core/cardStatus paneStatus. Everything downstream reads this.
    const work = deps.work?.(pane) ?? NO_WORK
    if (!sameWork(work, pane.work)) {
      log.info('pane-work', { pane: pane.id, ...workLog(work), was: pane.work.busy })
      pane.work = work
      changed = true
    }
    const verdict = paneStatus({
      agent,
      work,
      wasBusy: pane.busy,
      finishedAt: pane.finishedAt,
      lastWorkAt: pane.lastWorkAt,
      seenAt: pane.seenAt,
      now,
    })
    pane.busy = verdict.busy
    pane.finishedAt = verdict.finishedAt
    pane.lastWorkAt = verdict.lastWorkAt
    const triaged = { status: verdict.status, needsReason: verdict.needsReason }
    if (triaged.status !== pane.triaged.status || triaged.needsReason !== pane.triaged.needsReason) {
      // ASKED BEFORE THE STATE MOVES, because the answer depends on what it
      // was as much as on what it is - see core/hud shouldAlert.
      const seen = (deps.isVisible(pane.id) && deps.focused()) || (triaged.needsReason === 'failed' && !!failure && !couldNotRun(pane) && oldFailure(pane))
      const alert = shouldAlert({
        status: triaged.status,
        needsReason: triaged.needsReason,
        wasStatus: pane.triaged.status,
        wasReason: pane.triaged.needsReason,
        seen,
      })
      const was = pane.triaged
      const success = pane.liveSuccess === true
      // THE LINE THAT EXPLAINS A FLICKER. The status is `bytes && !settled`,
      // so the word alone can never say which half moved - and a pane seen
      // bouncing between IDLE and WORKING with nothing happening in it is
      // exactly the report that needs both. Logged before the state moves, at
      // info, because a diagnostic nobody runs the app at the level of is not
      // a diagnostic.
      //
      // AND WHAT ELSE WAS RUNNING: the agent's own word beside the
      // pane's, and the work by kind, so a DONE that came early or late can be
      // read back from the log alone.
      log.info('pane-status', {
        pane: pane.id,
        from: pane.triaged.status,
        to: triaged.status,
        reason: triaged.needsReason,
        agent: agent.status,
        agentReason: agent.needsReason,
        work: workLog(work),
        bytes: pane.rhythm.isWorking(now),
        settled: pane.settle.settledFor(now, DEFAULT_STATUS_CONFIG.quietMs),
        // Which rule let WORKING in (turn, prompt, motion), or which one was
        // holding a moving screen out of it (typing, redraw, boot, brief).
        cause: why ?? null,
      })
      pane.triaged = triaged
      pane.statusSince = now
      // A new spell of work: what ends it is judged afresh.
      if (triaged.status === 'working') pane.liveSuccess = false
      changed = true
      deps.transition?.({ pane, wasStatus: was.status, wasReason: was.needsReason, seen, alert, success })
      if (alert) deps.alert(pane)
    } else if (agent.status !== (agentBefore.get(pane) ?? 'idle')) {
      // The card's tooltip reads the agent's word: a change in it is news.
      changed = true
    }
    agentBefore.set(pane, agent.status)

    // MOVEMENT THAT WAS NOT CALLED WORK, once per spell of it. Without this
    // line a fix that hides a blip also hides the evidence that the blip
    // happened, and the next run log could not say whether it worked.
    const ignored = why && IGNORED.has(why) ? why : null
    if (ignored !== (ignoredBefore.get(pane) ?? null)) {
      if (ignored) log.info('pane-motion-ignored', { pane: pane.id, cause: ignored, status: pane.triaged.status })
      ignoredBefore.set(pane, ignored)
    }

    const working = pane.rhythm.isWorking(now)
    // A transition happens a handful of times a minute at most, and it is the
    // single most useful thing in the log when a pane's status looks wrong.
    //
    // INFO, NOT DEBUG. This was the line that would have explained a pane
    // flickering between IDLE and WORKING with nothing happening in it - and it
    // was written at a level nobody runs the app at, so the one report of that
    // flicker arrived with no record of it at all. A diagnostic that only exists
    // when you already knew to ask for it is not a diagnostic. The volume is the
    // same handful of lines a minute the comment above already promised.
    //
    // BOTH HALVES OF THE ANSWER. `working` is
    // `rhythm.isWorking && !settled`, so the flag alone cannot say which half
    // moved: bytes arriving, or the screen changing under them. Recording the
    // two separately turns "it flipped" into "it flipped because X", which is
    // the whole difference between this line being evidence and being noise.
    if (working !== pane.wasWorking) {
      // `working` here IS the byte rhythm - the first version of this line
      // logged it twice under two names, which looked like corroboration and
      // was one signal wearing a hat. The status the rail actually shows is
      // logged where it changes, above, with both inputs beside it.
      log.info('pane-activity', { pane: pane.id, bytes: working })
    }
    // The claim the jump is based on. When a pane alerts wrongly - or fails to -
    // this line and its timestamp are the evidence.
    const blockedNow = pane.gate.pendingSince !== null
    if (blockedNow !== pane.wasBlocked) {
      log.info('pane-block-candidate', { pane: pane.id, pending: blockedNow })
      pane.wasBlocked = blockedNow
    }
    pane.wasWorking = working
  }

  return changed
}

/** What core/awake needs from each real pane. */
export function awakeReadings(panes: Iterable<Pane>, now: number): AwakePane[] {
  return [...panes].filter((p) => !p.demo).map((p) => ({
    // A plain shell keeps no triage - its card reads the output rhythm - so
    // the same rhythm says whether it is working. A long build in a harNES
    // terminal is work as much as an agent's turn is.
    status: p.kind === 'shell' && !p.running ? (p.rhythm.isWorking(now) ? 'working' : 'idle') : p.triaged.status,
    lastOutput: p.rhythm.lastOutput,
  }))
}

/**
 * THE QUIT DIALOG'S HEADLINE. "Work is still running" only when a
 * reason says something IS still running or working, from a confirmed count
 * ("2 helpers are still working", "1 Codex job is still running"); when every
 * reason only says work MAY still be running (rows held, provisional or not
 * proved alive), the headline says that too, never more than its lines.
 */
export function quitHeadline(reasons: readonly string[]): string {
  return reasons.some((r) => /\b(is|are) still (running|working)\b/.test(r)) ? 'Work is still running' : 'Work may still be running'
}

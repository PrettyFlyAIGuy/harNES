/**
 * Summons, main's half: the relay.
 *
 * features/summons/core.ts decides; this file does. It summons the partner, watches both
 * members' readings for a finished turn, reads the reply off the record,
 * delivers through whatever way in the adapter describes - Claude's socket,
 * Codex's queue, or typing into the PTY - runs the acceptance check, and
 * writes the outcome down. Everything it touches on the machine arrives
 * through `SummonHost`, so the whole loop runs in a test against a fake board.
 *
 * ONE QUEUE PER PARTY. A turn ending, a check finishing and a STOP can land in
 * the same tick, and the state machine is pure - so events are applied one at
 * a time, in order, and nothing reads a party while another event is half way
 * through changing it.
 *
 * ONE RUN AT A TIME. Every START, WATCH and STOP opens a new run. A delivery,
 * a review or a reply that belongs to an earlier run is dropped where it
 * stands: STOP invalidates whatever was still on its way.
 */

import { cleanPlan, filtered, recentWork, requestOf, reviewPaths, BRIEF_LIMIT, FOCUS_LIMIT, type ReviewPlan, type ReviewPreview } from './handoff'
import { AUTO, cleanPartnerChoices, type PartnerChoice } from '@core/models'
import crypto from 'node:crypto'
import { getAdapter } from '../../agents'
import { sendExec, sendSocket } from '../../main/inbox'
import type { Inbox, InboxContext } from '../../agents'
import {
  cleanSummon,
  createSummon,
  isActive,
  isQuesting,
  manualRelay,
  memberByRole,
  nextLabel,
  noteDelivery,
  outcomeOf,
  record,
  summonOf,
  step,
  toView,
  type CheckResult,
  type SummonRole,
  type DeliveryVia,
  type MessageKind,
  type Party,
  type SummonAction,
  type SummonEvent,
  type SummonView,
  type StepContext,
} from './core'
import { queuesWhileWorking, type ComposerState } from './composer'
import {
  compactionsIn,
  completedTurns,
  createWatch,
  findingsMessage,
  needsRefresh,
  nextWatchReview,
  reviewPrompt,
  watchReply,
  watchTurn,
  wrapUpPrompt,
  cleanCap,
  type CompletedTurn,
  type WatchReview,
} from './watch'
import type { RecordCursor, WorkspaceSnapshot } from './workspace'
import { isNoticeText, noticeBody, noticeText, reviewerLine, stateBriefing, statusLine, capped, type LinkFacts, type LinkMode, type NoticeKind } from './notices'
import type { LinkStatus } from './linkhook'

export interface SummonPaneView {
  id: string
  cwd: string
  account: string | null
  agentId: string
  slot: number
  /** The PTY's pid - the agent's own when harNES launched it. */
  pid: number | null
  /** The record's id: assigned, or adopted from a promoted shell. */
  sessionId: string | null
  /**
   * Changes when the agent finishes a turn. Built by the host from the reading
   * - the stop reason and the turn count - so the relay never has to know how
   * either agent writes its record.
   */
  turnKey: string
  /** True when `turnKey` describes a FINISHED turn rather than one in flight. */
  turnEnded: boolean
  contextUsed: number | null
  /** The context window, when known, for the reviewer refresh. */
  contextWindow?: number | null
  /**
   * A menu is open on the pane's screen - a list waiting for a keypress. Typing
   * a message and Enter into it would ANSWER the menu, so a typed delivery
   * waits. See core/status menuOpen.
   */
  menuOpen: boolean
  /**
   * The pane has painted and gone quiet: its agent is up and not mid-output.
   * A pane that has not got there yet has no composer to type into and, for
   * Claude, no socket to post to.
   */
  ready: boolean
  /**
   * What the prompt box shows (composer.ts). Typing happens only into one that
   * is positively `empty`. Absent means unknown, which waits.
   */
  composer?: ComposerState
  /**
   * harNES cannot see this pane's screen now (no window, one that crashed or
   * hung), so `composer` and `menuOpen` are an old picture. Typing waits.
   */
  blind?: boolean
  /** The picture is of all the pane has printed so far (main/screens). False: something may have come up since. Absent: not known, taken as so. */
  current?: boolean
  /** A choice list or a permission question is on the screen (core/cast atQuestion). */
  asks?: boolean
  /** Its last turn stopped at a usage limit that has not reset yet: a message now would only fail too. */
  limited?: boolean
  /** What stands in its prompt box, no key or paste put there: the agent's own suggestion (main/box). */
  nobodys?: boolean
  /** Changes with every key the owner presses there. */
  keys?: string
  /** Its prompt box holds this text and nothing else, and nothing asks beside it (core/composer boxHoldsOnly). Absent: `composer` is all there is to go by. */
  holds?(text: string): boolean
  /** The owner has typed keys into it that were not sent (pane.draftAt). Typing waits. */
  draft?: boolean
  /** When the owner last pressed Enter into it, or null. */
  promptedAt?: number | null
  /** The model it runs, when known (not AUTO), for naming a partner in a notice. */
  model?: string | null
}

export interface SummonLog {
  info(msg: string, ctx?: Record<string, unknown>): void
  warn(msg: string, ctx?: Record<string, unknown>): void
  error(msg: string, ctx?: Record<string, unknown>): void
}

export interface SummonHost {
  pane(id: string): SummonPaneView | null
  /** SUMMONS is on, so new pairs may be made. Pairs already open do not ask. Absent: it is. */
  allowed?(): boolean
  /**
   * Where a pane's process is standing NOW, or null when that cannot be read.
   * A folder renamed under a running session moves the process with it but
   * not harNES's record of it - see add().
   */
  liveCwd?(paneId: string): Promise<string | null>
  /** Is this an existing directory? */
  folderExists?(path: string): boolean
  /**
   * Summon a partner: same folder and account, this agent, born into this
   * role, on the MODEL and EFFORT chosen for it (AUTO: the agent's own).
   */
  summon(cwd: string, account: string | null, agentId: string, role: SummonRole, choice?: PartnerChoice, from?: string): Promise<string>
  /** The human just addressed these panes - a quest was submitted to the pair. See markPrompt. */
  engaged?(paneIds: string[]): void
  /** These panes are about to stop being a pair; whatever they shared, settle now. */
  unlinking?(paneIds: string[]): void
  /** The tail of a pane's session record, for the adapter's `lastMessage`. */
  recordTail(paneId: string): Promise<string | null>
  /** The head, for an adapter whose thread id lives inside the record. */
  recordHead(paneId: string): Promise<string | null>
  /**
   * WATCH's turn cursor: the whole lines appended to a pane's record since
   * `cursor`. A null cursor answers the end, with no text.
   */
  readRecord?(paneId: string, cursor: RecordCursor | null, recent?: boolean): Promise<{ cursor: RecordCursor | null; text: string; fresh: boolean }>
  /** WATCH: the folder's dirty state now (workspace.ts takeSnapshot). */
  dirtyPaths?(cwd: string): Promise<string[]>
  snapshot?(cwd: string): Promise<WorkspaceSnapshot>
  /** WATCH: the change between two snapshots, as text for the reviewer. */
  delta?(prev: WorkspaceSnapshot | null, cur: WorkspaceSnapshot): Promise<string>
  writePty(paneId: string, data: string): void
  /** Put the newcomer right under the pane that summoned it, once. */
  placeAfter(anchorId: string, newId: string): void
  runCheck(cwd: string, command: string): Promise<CheckResult>
  /** Something the snapshot shows has changed. */
  changed(): void
  /** One line per finished party, for the record. */
  outcome(record: Record<string, unknown>): void
  log: SummonLog
  now(): number
  /* Injectable I/O, so the loop runs in a test. */
  sendSocket?(path: string, lines: string[]): Promise<boolean>
  sendExec?(command: string, args: string[]): Promise<boolean>
  sleep?(ms: number): Promise<void>
  /**
   * LINK CONTEXT (linkhook.ts). Has this pane's link hook run since it
   * launched? A pane whose hook is live is told through it, not typed to.
   */
  linkHookLive?(paneId: string): boolean
  /** Write what a pane's link hook prints. */
  linkStatus?(paneId: string, status: LinkStatus): void
}

export interface SummonManager {
  preview(from: string): Promise<ReviewPreview>
  editBrief(summonId: string, brief: string, focus: string): void
  add(from: string, agentId: string, choice?: PartnerChoice, plan?: ReviewPlan): Promise<string | null>
  unlink(summonId: string): void
  setQuest(summonId: string, task: string, check: string): void
  start(summonId: string): Promise<void>
  /** WATCH: review every implementer turn against the quest's TASK, until STOP. */
  watch(summonId: string, plan?: ReviewPlan): Promise<void>
  /** WATCH: one final review of everything since the watch began, then stop. */
  wrapUp(summonId: string): Promise<void>
  /** WATCH: reviews allowed per hour, or null for no cap. */
  setWatchCap(summonId: string, perHour: number | null): void
  stop(summonId: string, reason?: string): Promise<void>
  send(from: string): Promise<boolean>
  /** Called on the reading tick. Notices finished turns, missing members, a spent plan. */
  tick(): Promise<void>
  views(): SummonView[]
  /**
   * Bring saved duos back. Members that did not come back are dropped. A duo
   * that was mid-task comes back stopped - unless `keepPhase`, which only the
   * demo board uses, because its parties are stated rather than run.
   */
  restore(list: SummonView[], opts?: { keepPhase?: boolean }): void
  /** Every link notice on its way has landed or been dropped. For tests. */
  noticesIdle(): Promise<void>
}

/** Bracketed paste, so a multi-line message lands as one prompt rather than firing at its first newline. */
const PASTE_START = '\u001b[200~'
const PASTE_END = '\u001b[201~'
/** Codex treats a fast burst as a paste and needs a beat before Enter; Claude is happy either way. */
const SUBMIT_DELAY_MS = 180
/** How often a held message looks again. There is no give-up: it waits until it can, or until STOP. */
const HOLD_POLL_MS = 1_000
/** How long the box may take to hold just the message, or the pane to stop printing, before the card says it waits. */
const PASTE_SHOW_MS = 5_000
/**
 * How often it looks for the moment the picture is whole. Claude Code at work
 * prints every tenth of a second or so and is whole in between (measured: two
 * looks as a rule, half a second at the worst), so this is short.
 */
const CURRENT_POLL_MS = 20
/** Hands off the keys this long before a Return: the last one may not have been drawn yet. */
const KEYS_QUIET_MS = 2_000
/** A reviewer told to /compact gets this long before reviews resume regardless. */
const REFRESH_PAUSE_MS = 120_000

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** WATCH's machine-side state per party: cursors and snapshots never cross IPC. */
interface WatchIo {
  implCursor: RecordCursor | null
  revCursor: RecordCursor | null
  /** The newest turn time read, so a fresh record does not replay older turns. */
  implLastAt: number
  revLastAt: number
  startSnap: WorkspaceSnapshot | null
  lastSnap: WorkspaceSnapshot | null
  polling: boolean
  /** A /compact was typed into the reviewer; reviews wait until this time or its next turn. */
  refreshUntil: number
  refreshed: boolean
  /** The implementer's prompts so far in a turn still running, to tell a notice's reply from work. */
  implCarry: { prompts: string[]; capture?: boolean }
}

export function createSummonManager(host: SummonHost): SummonManager {
  const parties = new Map<string, Party>()
  /** Panes launched INTO a party, which is what makes their inbox usable - see deliver. */
  const born = new Set<string>()
  /** Per-party serial queues. */
  const queues = new Map<string, Promise<void>>()
  /** The current run per party. Bumped out of band by START, WATCH, STOP and UNLINK. */
  const runs = new Map<string, number>()
  /** Parties with a delivery waiting on a pane right now. */
  const holding = new Set<string>()
  /** Panes a delivery is being made to: their turns are not heard until it lands. */
  const delivering = new Map<string, number>()
  /** Callers waiting to hear that a party's queue is now held up (see settle). */
  const holdWaiters = new Map<string, Array<() => void>>()
  const watchIo = new Map<string, WatchIo>()
  const sleep = host.sleep ?? defaultSleep
  const socket = host.sendSocket ?? sendSocket
  const exec = host.sendExec ?? sendExec

  const runOf = (summonId: string): number => runs.get(summonId) ?? 0
  const bump = (summonId: string): number => {
    const n = runOf(summonId) + 1
    runs.set(summonId, n)
    return n
  }
  const live = (summonId: string, run: number): boolean => parties.has(summonId) && runOf(summonId) === run

  const names = (party: Party): StepContext => {
    const out: StepContext = { names: {} }
    for (const m of party.members) {
      const p = host.pane(m.paneId)
      out.names[m.paneId] = p ? `P${p.slot} ${getAdapter(p.agentId).label}` : m.paneId
    }
    return out
  }

  const enqueue = (summonId: string, fn: () => Promise<void>): Promise<void> => {
    const prev = queues.get(summonId) ?? Promise.resolve()
    const next = prev.then(fn, fn).catch((err) => host.log.error('summon-queue-threw', { party: summonId, err: String(err) }))
    queues.set(summonId, next)
    return next
  }

  /**
   * Wait for a party's work, but not for a pane that is not ready to be typed
   * to. A held delivery waits until STOP now, and the reading tick must keep
   * going for every other party meanwhile.
   */
  const settle = (summonId: string, work: Promise<void>): Promise<void> => {
    if (holding.has(summonId)) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const list = holdWaiters.get(summonId) ?? []
      list.push(resolve)
      holdWaiters.set(summonId, list)
      void work.then(resolve, resolve).finally(() => {
        const l = holdWaiters.get(summonId)
        if (l) holdWaiters.set(summonId, l.filter((f) => f !== resolve))
      })
    })
  }

  const setHeld = (summonId: string, held: Party['held']): void => {
    const p = parties.get(summonId)
    if (!p) return
    if (held) {
      holding.add(summonId)
      for (const f of holdWaiters.get(summonId) ?? []) f()
      holdWaiters.delete(summonId)
    } else {
      holding.delete(summonId)
    }
    if (p.held?.reason === held?.reason && p.held?.paneId === held?.paneId) return
    parties.set(summonId, { ...p, held })
    host.changed()
  }

  const who = (summonId: string, paneId: string): string => {
    const p = parties.get(summonId)
    return (p && names(p).names[paneId]) ?? paneId
  }

  /**
   * WHY A PANE CANNOT BE TYPED TO RIGHT NOW, or null when it can.
   *
   * Typing presses keys, and the Enter after it ANSWERS whatever is on screen.
   * So the relay types only into a composer it has positively identified as
   * empty (composer.ts), with no keys of yours sitting unsent in it and no menu
   * or prompt up. Claude may be typed to while it works: Claude Code queues the
   * message. Anything the relay cannot place keeps it waiting.
   */
  const blockReason = (cur: SummonPaneView): string | null => {
    if (cur.blind) return 'harNES cannot see its screen right now'
    if (cur.menuOpen || cur.asks) return 'a menu is open'
    if (cur.limited) return 'its usage limit is used up'
    if (cur.draft) return 'you have unsent text in its prompt box'
    const c = cur.composer ?? 'none'
    if (c === 'none') return cur.ready ? 'its prompt box is not showing (a prompt may be open)' : 'no prompt box on screen yet'
    // A suggestion of the agent's own is not somebody's text: the message takes its place.
    if (c === 'text' && !cur.nobodys) return 'its prompt box is not empty'
    if (!queuesWhileWorking(cur.agentId) && !cur.ready) return 'it is working'
    return null
  }

  /**
   * Type a message into a pane and send it, guarded at both ends. Answers the
   * way it went, or 'none' if the run ended first.
   */
  const typeInto = async (summonId: string, run: number, paneId: string, text: string, inboxAgain?: () => Promise<DeliveryVia | null>): Promise<DeliveryVia> =>
    typeGuarded(summonId, paneId, text, () => live(summonId, run), inboxAgain)

  /**
   * ONE TYPIST PER PANE. A relayed message and a link notice can both be
   * waiting on the same prompt box; pasted together they would land as one
   * garbled prompt. Each waits for the one before it.
   */
  const typing = new Map<string, Promise<unknown>>()
  const typeGuarded = (summonId: string, paneId: string, text: string, alive: () => boolean, inboxAgain?: () => Promise<DeliveryVia | null>, finishPaste = false): Promise<DeliveryVia> => {
    const prev = typing.get(paneId) ?? Promise.resolve()
    const next = prev.then(() => typeNow(summonId, paneId, text, alive, inboxAgain, finishPaste), () => typeNow(summonId, paneId, text, alive, inboxAgain, finishPaste))
    typing.set(paneId, next.catch(() => undefined))
    return next
  }

  const typeNow = async (summonId: string, paneId: string, text: string, alive: () => boolean, inboxAgain: (() => Promise<DeliveryVia | null>) | undefined, finishPaste: boolean): Promise<DeliveryVia> => {
    let lastReason: string | null = null
    const hold = (reason: string) => {
      if (reason !== lastReason) {
        host.log.warn('summon-deliver-held', { party: summonId, pane: paneId, reason })
        lastReason = reason
      }
      setHeld(summonId, { paneId, reason, since: parties.get(summonId)?.held?.since ?? host.now() })
    }
    /** It has been pasted a second time because the first never showed. */
    let again = false
    try {
      for (;;) {
        // Phase one: wait for a positively empty composer, in a whole picture.
        let printing = 0
        for (;;) {
          if (!alive()) return 'none'
          const cur = host.pane(paneId)
          if (!cur) return 'none'
          const reason = blockReason(cur)
          if (!reason && cur.current === false) {
            if ((printing += CURRENT_POLL_MS) >= PASTE_SHOW_MS) hold('it does not stop printing')
            await sleep(CURRENT_POLL_MS)
            continue
          }
          if (!reason) break
          hold(reason)
          await sleep(HOLD_POLL_MS)
        }
        if (lastReason && inboxAgain) {
          // A partner that was starting may only now have opened its inbox.
          const again = await inboxAgain()
          if (again) return again
        }
        let keys = host.pane(paneId)?.keys
        host.writePty(paneId, `${PASTE_START}${text}${PASTE_END}`)
        const pastedAt = host.now()
        await sleep(SUBMIT_DELAY_MS)
        // PHASE TWO: THE LAST LOOK. Enter answers whatever is on the
        // screen, so it goes only when the picture is of all the pane has printed,
        // nothing asks, the box holds this message and nothing else, and no key
        // was just pressed there. Anything else waits, and the card says for whom.
        let shown = false
        let waited = 0
        printing = 0
        let cleared = false
        let quiet = KEYS_QUIET_MS
        const pause = async (ms: number): Promise<void> => {
          await sleep(ms)
          waited += ms
          quiet += ms
        }
        for (;;) {
          // A notice, once pasted, is finished rather than left in your box: a newer one waits its turn.
          if (!finishPaste && !alive()) {
            host.log.warn('summon-deliver-cancelled', { party: summonId, pane: paneId, note: 'run ended after the paste; the text is left unsent in the prompt box' })
            return 'none'
          }
          // FROM THIS LOOK TO THE ENTER NOTHING WAITS.
          const cur = host.pane(paneId)
          if (!cur) return 'none'
          // You sent it yourself (with or without additions): it is delivered.
          if (typeof cur.promptedAt === 'number' && cur.promptedAt > pastedAt) return 'pty'
          const c = cur.composer ?? 'none'
          // An old picture says nothing about what Enter would answer. Neither
          // the time waited nor what it showed counts until it is seen again.
          if (cur.blind) {
            hold('harNES cannot see its screen right now')
            await sleep(HOLD_POLL_MS / 4)
            continue
          }
          if (cur.keys !== keys) {
            keys = cur.keys
            quiet = 0
          }
          const holds = cur.holds ? cur.holds(text) : c === 'text'
          // What the message itself says can read like a question. `holds` has looked past it.
          const asked = cur.menuOpen || cur.asks === true
          if (asked && !(cur.holds && holds)) hold('a prompt opened before Enter')
          else if (c === 'none' && !(cur.holds && holds)) hold('its prompt box is not showing')
          else if (cur.draft || quiet < KEYS_QUIET_MS) hold('you are typing in its prompt box')
          else if (holds) {
            if (cur.current !== false) {
              host.writePty(paneId, '\r')
              return 'pty'
            }
            shown = true
            if ((printing += CURRENT_POLL_MS) >= PASTE_SHOW_MS) hold('it does not stop printing')
            await pause(CURRENT_POLL_MS)
            continue
          } else if (c === 'empty' && cur.current !== false && (shown || (waited >= PASTE_SHOW_MS && !again))) {
            // It showed the paste and is empty again without an Enter of yours: cleared. Paste again.
            // Or it never took it: once more, and only once, or an agent that hangs is handed a pile of them.
            if (!shown) again = true
            cleared = true
            break
          } else if (waited >= PASTE_SHOW_MS) hold('its prompt box does not hold just the message')
          await pause(HOLD_POLL_MS / 4)
        }
        if (cleared) {
          host.log.warn('summon-deliver-cleared', { party: summonId, pane: paneId })
          lastReason = null
          continue
        }
      }
    } finally {
      // Only its own hold: a notice and a relayed message can be waiting on different panes.
      if (parties.get(summonId)?.held?.paneId === paneId) setHeld(summonId, null)
      else if (!parties.get(summonId)?.held) holding.delete(summonId)
    }
  }

  /**
   * Deliver one message into one pane.
   *
   * THE INBOX IS FOR PANES BORN INTO THE PARTY. A Claude pane launched with
   * bypass permissions HOLDS a socket message from an unverified sender for
   * approval - and a review sitting in a queue nobody can see is a party that
   * looks hung. Panes harNES launched for a party were told to accept, so the
   * socket or the queue is always tried first there; a pane that was already
   * on the board was not, so it is typed to, under typeInto's guard.
   */
  const deliverText = (summonId: string, run: number, to: string, text: string): Promise<DeliveryVia> =>
    deliverGuarded(summonId, to, text, () => live(summonId, run))

  const deliverGuarded = async (summonId: string, to: string, text: string, alive: () => boolean, finishPaste = false): Promise<DeliveryVia> => {
    const pane = host.pane(to)
    if (!pane) {
      host.log.warn('summon-deliver-no-pane', { to })
      return 'none'
    }
    const adapter = getAdapter(pane.agentId)
    const inboxOf = async (): Promise<Inbox | null> => {
      if (!born.has(pane.id) || !adapter.inbox) return null
      const now = host.pane(pane.id) ?? pane
      const ctx: InboxContext = {
        pid: now.pid, sessionId: now.sessionId, cwd: now.cwd,
        recordHead: await host.recordHead(pane.id),
      }
      try {
        return adapter.inbox(ctx, text)
      } catch (err) {
        host.log.error('summon-inbox-threw', { pane: pane.id, agent: adapter.id, err: String(err) })
        return null
      }
    }
    const post = async (inbox: Inbox | null): Promise<DeliveryVia | null> => {
      // Its inbox would take it and the turn would fail: typeNow holds it instead, saying why.
      if (host.pane(pane.id)?.limited) return null
      if (inbox?.kind === 'socket') {
        if (await socket(inbox.path, inbox.lines)) return 'socket'
        host.log.warn('summon-socket-failed', { pane: pane.id, path: inbox.path })
      } else if (inbox?.kind === 'exec') {
        if (await exec(inbox.command, inbox.args)) return 'queue'
        host.log.warn('summon-queue-failed', { pane: pane.id, command: inbox.command })
      }
      return null
    }
    if (!alive()) return 'none'
    const posted = await post(await inboxOf())
    if (posted) return posted
    delivering.set(pane.id, (delivering.get(pane.id) ?? 0) + 1)
    try {
      return await typeGuarded(summonId, pane.id, text, alive, born.has(pane.id) ? async () => post(await inboxOf()) : undefined, finishPaste)
    } finally {
      const left = (delivering.get(pane.id) ?? 1) - 1
      if (left > 0) delivering.set(pane.id, left)
      else delivering.delete(pane.id)
    }
  }

  /** Remember where a member's turns stood, so only a NEW one fires. */
  const watermark = (party: Party, paneId: string): Party => {
    const pane = host.pane(paneId)
    return pane ? { ...party, turns: { ...party.turns, [paneId]: pane.turnKey } } : party
  }

  const finish = (party: Party): void => {
    const view = toView(party)
    const record = {
      party: party.id, label: party.label, ...outcomeOf(view), endedAt: party.endedAt, task: party.watch?.handoff ? null : party.quest?.task.slice(0, 200) ?? null,
      ...(party.watch ? { mode: party.watch.handoff?.mode ?? 'watch', reviewed: party.watch.reviewed, turnsSeen: party.watch.turns, openFindings: party.watch.open.length, lastVerdict: party.watch.lastVerdict } : {}),
    }
    host.log.info('summon-outcome', record)
    host.outcome(record)
  }

  const apply = async (summonId: string, run: number, actions: SummonAction[]): Promise<void> => {
    for (const action of actions) {
      const party = parties.get(summonId)
      if (!party) return
      if (action.type === 'log') {
        host.log.info(action.msg, action.ctx)
        continue
      }
      if (action.type === 'deliver') {
        // A delivery from a run that has ended is dropped, and so is the rest of its batch.
        if (!live(summonId, run)) return
        // Mark the receiver's turns BEFORE the message lands, so the reply is
        // the first change seen and an earlier, unrelated turn cannot be taken
        // for it.
        parties.set(summonId, watermark(party, action.to))
        const via = await deliverText(summonId, run, action.to, action.text)
        const now = host.now()
        const cur = parties.get(summonId)
        if (!cur) return
        // Not delivered: STOP came first. Nothing is recorded as sent, and the
        // rest of this batch - the reviewer's brief after the implementer's - is
        // not sent either.
        if (via === 'none' || !live(summonId, run)) return
        // And again after: turns that ended while it waited were not replies to it.
        parties.set(summonId, watermark(noteDelivery(cur, action, via, now), action.to))
        host.log.info('summon-relay', { party: summonId, to: action.to, kind: action.kind, round: action.round, bytes: action.text.length, via })
        host.changed()
        continue
      }
      if (action.type === 'run-check') {
        host.changed()
        const cwd = host.pane(party.members[0].paneId)?.cwd ?? host.pane(party.members[1].paneId)?.cwd
        const result = cwd
          ? await host.runCheck(cwd, action.command)
          : { ok: false, code: null, at: host.now(), output: 'no pane to run the check in' }
        host.log.info('summon-check', { party: summonId, ok: result.ok, code: result.code })
        if (!live(summonId, run)) return
        await dispatchNow(summonId, { type: 'check', result })
      }
    }
  }

  const dispatchNow = async (summonId: string, event: SummonEvent): Promise<void> => {
    const party = parties.get(summonId)
    if (!party) return
    const before = party.phase
    const { party: next, actions } = step(party, event, names(party))
    parties.set(summonId, next)
    await apply(summonId, runOf(summonId), actions)
    const after = parties.get(summonId)
    if (after && before !== after.phase && (after.phase === 'approved' || after.phase === 'stopped')) {
      finish(after)
      announceEnd(party, after)
    }
    host.changed()
  }

  const dispatch = (summonId: string, event: SummonEvent): Promise<void> => enqueue(summonId, () => dispatchNow(summonId, event))

  const summonFor = (paneId: string): Party | null => summonOf([...parties.values()], paneId)

  /* ------------------------------------------------------ LINK NOTICES */

  /** What the link is doing, in a notice's terms. */
  const modeOf = (party: Party): LinkMode =>
    party.phase === 'watching' ? (party.watch?.wrapping ? 'wrapping' : 'watching')
      : isQuesting(party) ? 'quest' : 'linked'

  const factsOf = (party: Party, mode: LinkMode = modeOf(party)): LinkFacts => {
    const n = names(party).names
    const impl = memberByRole(party, 'implementer').paneId
    const rev = memberByRole(party, 'reviewer').paneId
    const model = host.pane(rev)?.model
    const open = new Map<string, number>()
    for (const f of party.watch?.open ?? []) open.set(f.batch, (open.get(f.batch) ?? 0) + 1)
    return {
      label: party.label, dev: n[impl] ?? impl, qa: `${n[rev] ?? rev}${model ? ` (${model})` : ''}`, mode,
      task: mode === 'linked' ? null : (mode === 'quest' ? party.quest?.task
        : party.watch?.handoff ? 'Continue the current request.' : party.watch?.task) ?? null,
      ...(party.watch?.handoff && mode !== 'linked' ? { automatic: party.watch.handoff.mode } : {}),
      open: [...open].map(([batch, count]) => ({ batch, count })),
    }
  }

  /** One pending typed notice per pane: a newer one replaces it (and stops it, if it is still waiting). */
  interface NoticeBox {
    gen: number
    busy: Promise<void> | null
    next: { summonId: string; run: number; kind: NoticeKind; text: string } | null
  }
  const boxes = new Map<string, NoticeBox>()
  /** Parties whose implementer has been told something this link, and this watch. */
  const toldLink = new Set<string>()
  const toldWatch = new Set<string>()
  /** Per party: the implementer's record, read for compactions (typed panes only). */
  const linkIo = new Map<string, { cursor: RecordCursor | null; seen: Set<string>; reading: boolean }>()

  const pumpNotices = (paneId: string): Promise<void> => {
    const box = boxes.get(paneId)!
    if (box.busy) return box.busy
    box.busy = (async () => {
      try {
        while (box.next) {
          const item = box.next
          box.next = null
          const gen = box.gen
          // Dropped by a newer notice, by START, WATCH or STOP (a new run), or
          // by the pane going. UNLINK's own notice outlives the party it ends.
          const alive = () => box.gen === gen && !!host.pane(paneId) && (item.kind === 'unlink' || live(item.summonId, item.run))
          const via = await deliverGuarded(item.summonId, paneId, item.text, alive, true)
          if (via === 'none') continue
          if (item.kind !== 'unlink') toldLink.add(item.summonId)
          if (item.kind === 'watch' || item.kind === 'state') toldWatch.add(item.summonId)
          if (item.kind === 'end') toldWatch.delete(item.summonId)
          host.log.info('summon-notice', { party: item.summonId, pane: paneId, kind: item.kind, bytes: item.text.length, via })
          host.changed()
        }
      } finally {
        box.busy = null
      }
    })()
    return box.busy
  }

  /** The hook's files for every Claude member of a party, kept current. */
  const syncStatus = (party: Party): void => {
    if (!host.linkStatus) return
    const f = factsOf(party)
    for (const m of party.members) {
      const pane = host.pane(m.paneId)
      if (!pane || getAdapter(pane.agentId).id !== 'claude') continue
      if (m.role === 'implementer') host.linkStatus(m.paneId, { line: capped(statusLine(f)), state: capped(stateBriefing(f)) })
      else host.linkStatus(m.paneId, { line: capped(reviewerLine(f)), state: capped(reviewerLine(f)) })
    }
  }

  /**
   * TELL THE IMPLEMENTER what just happened to its link. Through its hook when
   * the hook is live there (a one-shot briefing on its next prompt, no reply
   * turn); otherwise as a typed notice under the usual guard, coalesced: a
   * newer notice replaces one still waiting.
   */
  const tell = (party: Party, kind: NoticeKind, opts: { mode?: LinkMode; reason?: string | null } = {}): void => {
    const dev = memberByRole(party, 'implementer').paneId
    const pane = host.pane(dev)
    if (!pane) return
    const f = factsOf(party, opts.mode)
    if (host.linkHookLive?.(dev) && host.linkStatus) {
      const brief = capped(noticeBody(kind, f, opts.reason))
      if (kind === 'unlink') host.linkStatus(dev, { line: null, state: null, brief })
      else {
        const now = factsOf(party)
        host.linkStatus(dev, { line: capped(statusLine(now)), state: capped(stateBriefing(now)), brief })
      }
      host.log.info('summon-notice', { party: party.id, pane: dev, kind, via: 'hook' })
      return
    }
    // A typed end notice only for someone who was told what is ending.
    const box = boxes.get(dev) ?? { gen: 0, busy: null, next: null }
    boxes.set(dev, box)
    if (kind === 'end' || kind === 'unlink') {
      const pendingKind = box.next?.kind ?? null
      const briefed = party.messages.some((m) => m.kind === 'brief' && m.to === dev && m.via !== 'none')
      const told = kind === 'unlink' ? (toldLink.has(party.id) || briefed) : opts.mode === 'quest' ? briefed : toldWatch.has(party.id)
      if (!told) {
        // Never heard the start, so the end is noise: cancel what is waiting, say nothing.
        if (pendingKind && pendingKind !== 'unlink') { box.gen++; box.next = null }
        host.log.info('summon-notice-skipped', { party: party.id, pane: dev, kind, reason: 'never told' })
        return
      }
    }
    box.gen++
    box.next = { summonId: party.id, run: runOf(party.id), kind, text: noticeText(kind, f, opts.reason) }
    void pumpNotices(dev)
  }

  /** A typed implementer that compacted has lost its briefings: the current state, once per compaction. */
  const watchCompactions = async (party: Party): Promise<void> => {
    if (!host.readRecord || (party.phase === 'watching' && party.watch?.handoff)) return
    const dev = memberByRole(party, 'implementer').paneId
    const pane = host.pane(dev)
    if (!pane || host.linkHookLive?.(dev)) return
    let io = linkIo.get(party.id)
    if (!io) {
      io = { cursor: null, seen: new Set(), reading: false }
      linkIo.set(party.id, io)
    }
    if (io.reading) return
    io.reading = true
    try {
      const r = await host.readRecord(dev, io.cursor)
      const first = io.cursor === null
      io.cursor = r.cursor
      if (first) return // the cursor starts at the end: only compactions from now count
      const fresh = compactionsIn(pane.agentId, r.text).filter((id) => !io!.seen.has(id))
      for (const id of fresh) io.seen.add(id)
      const cur = parties.get(party.id)
      // A quest's turns are read as its reports, so no typed notice goes in mid-quest.
      if (fresh.length > 0 && cur && modeOf(cur) !== 'quest') {
        host.log.info('summon-compacted', { party: party.id, pane: dev, boundaries: fresh.length })
        tell(cur, 'state')
      }
    } finally {
      io.reading = false
    }
  }

  /** A party ended a quest or a watch: the implementer hears the watch is off, and the link stays. */
  const announceEnd = (before: Party, after: Party): void => {
    if (!before.watch?.handoff) tell(after, 'end', { mode: modeOf(before), reason: after.stopReason ?? (after.phase === 'approved' ? 'QA approved' : null) })
    toldWatch.delete(after.id)
    syncStatus(after)
  }

  /* ------------------------------------------------------------- WATCH */

  const note = (summonId: string, m: { kind: MessageKind; from: string; role: SummonRole | 'host'; to: string; summary: string; bytes: number; via: DeliveryVia; round: number }): void => {
    const p = parties.get(summonId)
    if (!p) return
    parties.set(summonId, record(p, { at: host.now(), ...m }))
  }

  /** Completed turns since a member's cursor, in order. */
  const readTurns = async (paneId: string, cursor: RecordCursor | null, lastAt: number, carry?: { prompts: string[]; capture?: boolean }): Promise<{ cursor: RecordCursor | null; turns: CompletedTurn[] }> => {
    const pane = host.pane(paneId)
    if (!pane || !host.readRecord) return { cursor, turns: [] }
    // A new partner may not have created its session file at attach time.
    // Read its first completed turn instead of seeking straight past it.
    const r = await host.readRecord(paneId, cursor, !cursor)
    if (r.fresh && carry) carry.prompts = []
    let turns = completedTurns(pane.agentId, r.text, carry ? isNoticeText : undefined, carry)
    // A different record (a new session after /clear): nothing older than what was already read.
    if (r.fresh) turns = turns.filter((t) => t.at === null || t.at > lastAt)
    return { cursor: r.cursor, turns }
  }

  const tokensNow = (party: Party): Party => {
    const tokens = { ...party.tokens }
    for (const m of party.members) {
      const used = host.pane(m.paneId)?.contextUsed
      if (typeof used !== 'number') continue
      const t = tokens[m.paneId]
      tokens[m.paneId] = { start: t?.start ?? used, last: used }
    }
    return { ...party, tokens }
  }

  /** The text of one review, with the delta taken now. */
  const buildReview = async (party: Party, io: WatchIo, review: WatchReview): Promise<string> => {
    const w = party.watch!
    const impl = memberByRole(party, 'implementer').paneId
    const cwd = host.pane(impl)?.cwd ?? null
    let delta = 'No diff is available: harNES could not take a snapshot of the folder.'
    if (w.handoff) {
      // Only list paths, never send the contents of unrelated dirty files.
      try {
        delta = reviewPaths(cwd && host.dirtyPaths ? await host.dirtyPaths(cwd) : [])
      } catch { delta = reviewPaths([]) }
    } else if (cwd && host.snapshot && host.delta) {
      try {
        const cur = await host.snapshot(cwd)
        delta = await host.delta(review.kind === 'wrapup' ? io.startSnap : io.lastSnap, cur)
        if (review.kind !== 'wrapup') io.lastSnap = cur
      } catch (err) {
        host.log.warn('summon-watch-snapshot-failed', { party: party.id, err: String(err) })
      }
    }
    const implName = names(party).names[impl] ?? impl
    if (review.kind === 'wrapup') {
      return wrapUpPrompt({ review, task: w.task, open: w.open, reports: w.reports, delta, turns: w.turns })
    }
    return reviewPrompt({
      review, task: (w.handoff?.auto && review.turn?.task) || w.task, open: w.open, implementer: implName, turnNumber: w.turns - w.pending.length,
      handoff: w.handoff, delta, batch: review.batch ? w.batches.find((b) => b.id === review.batch) ?? null : null, label: party.label,
    })
  }

  const endWatch = (summonId: string, reason: string): void => {
    const p = parties.get(summonId)
    if (!p || p.phase !== 'watching') return
    const { party: ended } = step(p, { type: 'stop', reason, now: host.now() }, names(p))
    parties.set(summonId, ended)
    bump(summonId)
    finish(ended)
    announceEnd(p, ended)
    host.changed()
  }

  /** One pass of WATCH for one party: read turns in order, take a reply, send the next review. */
  const pollWatch = async (summonId: string, run: number): Promise<void> => {
    const io = watchIo.get(summonId)
    let party = parties.get(summonId)
    if (!io || !party?.watch || party.phase !== 'watching' || !live(summonId, run)) return
    const impl = memberByRole(party, 'implementer').paneId
    const rev = memberByRole(party, 'reviewer').paneId
    const now = host.now()

    // 1. The implementer's finished turns, each queued in order.
    const ir = await readTurns(impl, io.implCursor, io.implLastAt, io.implCarry)
    io.implCursor = ir.cursor
    if (!live(summonId, run)) return
    party = parties.get(summonId)!
    let w = party.watch!
    for (const t of ir.turns) {
      if (t.at !== null) io.implLastAt = Math.max(io.implLastAt, t.at)
      // The answer to a harNES notice ("noted") is not work: it is never queued for review.
      if (t.fromNotice) {
        host.log.info('summon-watch-notice-reply', { party: summonId, turn: t.id })
        continue
      }
      if (w.handoff) {
        if (!t.text.trim() || (t.peer && !w.batches.length)) continue
        if (w.handoff.mode === 'review' && (w.inFlight || w.pending.length)) continue
        const brief = requestOf(t.requests ?? [])
        const task = (w.handoff.auto && brief) || w.task || 'Review the completed work in this folder.'
        w = { ...w, task, handoff: { ...w.handoff, stage: w.handoff.stage === 'catchup' ? 'catchup' : 'live' } }
      }
      w = watchTurn(w, w.handoff ? { id: t.id, text: filtered(t.text), task: w.task } : t, now)
      host.log.info('summon-watch-turn', { party: summonId, turn: t.id, bytes: t.text.length, fixOf: w.pending.at(-1)?.id === t.id ? w.pending.at(-1)?.fixOf ?? null : null })
    }
    const previousStage = w.handoff?.stage
    if (w.handoff?.stage === 'prompt') {
      const first = requestOf(io.implCarry.prompts)
      if (first) {
        w = { ...w, task: w.handoff.auto ? first : w.task, handoff: { ...w.handoff, stage: 'reply' } }
      }
    }
    parties.set(summonId, tokensNow({ ...party, watch: w }))
    if (previousStage !== w.handoff?.stage || w.turns !== party.watch!.turns) host.changed()

    // 2. The reviewer's finished turns: the first one while a review is out is its answer.
    const rr = await readTurns(rev, io.revCursor, io.revLastAt)
    if (!live(summonId, run)) return
    io.revCursor = rr.cursor
    for (const t of rr.turns) {
      if (t.at !== null) io.revLastAt = Math.max(io.revLastAt, t.at)
      if (io.refreshUntil > 0) {
        io.refreshUntil = 0 // the /compact turn
        continue
      }
      party = parties.get(summonId)!
      if (!party.watch?.inFlight) {
        host.log.info('summon-watch-reviewer-unasked', { party: summonId, turn: t.id })
        continue
      }
      const res = watchReply(party.watch, party.watch.handoff ? filtered(t.text, 8000) : t.text, host.now(), party.label)
      if (!res.ignored && res.w.handoff?.stage === 'catchup') {
        res.w = { ...res.w, handoff: { ...res.w.handoff, stage: 'live' } }
      }
      if (res.ignored) {
        host.log.info('summon-watch-reply-ignored', { party: summonId, turn: t.id })
        continue
      }
      parties.set(summonId, { ...party, watch: res.w, verdict: res.w.lastVerdict === 'approve' ? 'approve' : res.w.lastVerdict === 'findings' ? 'needs-attention' : party.verdict, findings: party.findings + (res.relay?.findings.length ?? 0) })
      note(summonId, { kind: 'review', from: rev, role: 'reviewer', to: impl, summary: res.w.lastSummary ?? 'review', bytes: t.text.length, via: 'none', round: res.w.reviewed })
      host.log.info('summon-watch-reply', { party: summonId, verdict: res.w.lastVerdict, relay: res.relay?.batch ?? null, done: res.done })
      host.changed()
      if (res.done) {
        if (res.w.handoff?.mode === 'review') {
          endWatch(summonId, res.w.lastVerdict === 'unreadable' ? 'No verdict found. Check the QA pane.' : 'Review complete')
        } else endWatch(summonId, 'wrapped up: final review done')
        return
      }
      if (res.relay) {
        const text = findingsMessage({ batch: res.relay.batch, findings: res.relay.findings, reviewer: who(summonId, rev), task: party.watch.inFlight.turn?.task || res.w.task })
        const via = await deliverText(summonId, run, impl, text)
        if (!live(summonId, run)) return
        if (via !== 'none') note(summonId, { kind: 'fix', from: rev, role: 'reviewer', to: impl, summary: `${res.relay.batch}: ${res.relay.findings.length} finding${res.relay.findings.length === 1 ? '' : 's'} sent`, bytes: text.length, via, round: res.w.reviewed })
        host.changed()
      }
      break
    }
    if (!live(summonId, run)) return

    // 3. The next review, if none is out.
    party = parties.get(summonId)!
    const revPane = host.pane(rev)
    // Never longer than the pause itself: the clock may have been set back since.
    if (io.refreshUntil > 0 && host.now() < io.refreshUntil && io.refreshUntil - host.now() <= REFRESH_PAUSE_MS) return
    io.refreshUntil = 0
    // 4. A reviewer running out of context is refreshed before its next review.
    // Every review carries the task and the open findings, so it re-briefs itself.
    if (!party.watch!.inFlight && revPane && needsRefresh(revPane.contextUsed, revPane.contextWindow) && !io.refreshed && party.watch!.pending.length > 0) {
      io.refreshed = true
      host.log.info('summon-watch-refresh', { party: summonId, used: revPane.contextUsed, window: revPane.contextWindow })
      const via = await typeInto(summonId, run, rev, '/compact')
      if (via !== 'none') io.refreshUntil = host.now() + REFRESH_PAUSE_MS
      return
    }
    if (revPane && !needsRefresh(revPane.contextUsed, revPane.contextWindow)) io.refreshed = false

    const { w: w2, review } = nextWatchReview(party.watch!, host.now())
    parties.set(summonId, { ...party, watch: w2 })
    if (w2 !== party.watch) host.changed()
    if (!review) return
    const text = await buildReview(parties.get(summonId)!, io, review)
    if (!live(summonId, run)) return
    // Whatever the reviewer finished before this review is not its answer.
    const skip = await readTurns(rev, io.revCursor, io.revLastAt)
    io.revCursor = skip.cursor
    const via = await deliverText(summonId, run, rev, text)
    if (!live(summonId, run)) return
    const after = parties.get(summonId)!
    if (via === 'none') {
      // Not delivered: put it back as not out, so the next pass tries again.
      parties.set(summonId, { ...after, watch: { ...after.watch!, inFlight: null, wrapSent: review.kind === 'wrapup' ? false : after.watch!.wrapSent, pending: review.turn ? [review.turn, ...after.watch!.pending] : after.watch!.pending, nextReview: after.watch!.nextReview } })
      return
    }
    note(summonId, {
      kind: review.kind === 'organic' ? 'report' : review.kind === 'verify' ? 'fix' : 'brief', from: review.kind === 'wrapup' ? 'host' : impl,
      role: review.kind === 'wrapup' ? 'host' : 'implementer', to: rev,
      summary: review.turn?.id === 'pending-request' ? 'Current work sent for review' : review.kind === 'wrapup' ? `R${review.n} wrap up sent` : review.kind === 'verify' ? `R${review.n} verify ${review.batch} sent` : `R${review.n} turn sent for review`,
      bytes: text.length, via, round: review.n,
    })
    host.log.info('summon-watch-review', { party: summonId, n: review.n, kind: review.kind, batch: review.batch, bytes: text.length, via })
    host.changed()
  }

  return {
    async preview(from) {
      const pane = host.pane(from)
      if (!pane || !host.readRecord) return { brief: '', reply: '', state: 'empty' }
      const record = await host.readRecord(from, null, true)
      return recentWork(pane.agentId, record.text).preview
    },

    editBrief(summonId, brief, focus) {
      const p = parties.get(summonId)
      if (p?.phase !== 'watching' || !p.watch?.handoff || p.watch.wrapping) return
      const w = p.watch
      const task = filtered(brief, BRIEF_LIMIT)
      parties.set(summonId, { ...p, watch: { ...w, task, handoff: {
        ...p.watch.handoff, auto: !task || (task === w.task && p.watch.handoff.auto), focus: filtered(focus, FOCUS_LIMIT),
      } } })
      host.changed()
    },

    async add(from, agentId, choice, plan) {
      const pane = host.pane(from)
      if (!pane) return null
      if (host.allowed?.() === false) {
        host.log.warn('summon-add-refused', { pane: from, reason: 'SUMMONS is off' })
        return null
      }
      if (summonFor(from)) {
        host.log.warn('summon-add-refused', { pane: from, reason: 'already in a party' })
        return null
      }
      const adapter = getAdapter(agentId)
      // ONE WAY, AND ALWAYS THE OTHER HARNESS. The summoner is DEV and the
      // partner QA for the life of the duo - the partner is launched read-only,
      // so roles cannot change without relaunching it, and there is no SWAP.
      // Same-harness pairs are refused: two Codex sessions in one folder are
      // the pair the relay could confuse, and the same model reviewing itself
      // is the weaker second opinion.
      if (adapter.id === getAdapter(pane.agentId).id) {
        host.log.warn('summon-add-refused', { pane: from, reason: 'same harness', agent: adapter.id })
        return null
      }
      // THE FOLDER AS IT IS NOW. A project renamed while its session ran on
      // (oldname -> newname) keeps the session working and leaves harNES's
      // record pointing at nothing - and a partner started there dies before
      // it can print a word. So ask where the summoner really is, and refuse
      // in so many words when there is nowhere to start.
      const cwd = (await host.liveCwd?.(from)) ?? pane.cwd
      if (host.folderExists && !host.folderExists(cwd)) {
        host.log.warn('summon-add-refused', { pane: from, reason: 'folder missing', cwd })
        return null
      }
      let newId: string
      try {
        newId = await host.summon(cwd, pane.account, adapter.id, 'reviewer', choice, from)
      } catch (err) {
        host.log.error('summon-failed', { pane: from, agent: adapter.id, err: String(err) })
        return null
      }
      const id = crypto.randomUUID()
      const label = nextLabel([...parties.values()].map((p) => p.label))
      let party = createSummon(id, label, from, newId)
      party = watermark(watermark(party, from), newId)
      parties.set(id, party)
      born.add(newId)
      host.placeAfter(from, newId)
      // NOT PINNED. The duo is split on stage whenever either member is active,
      // and only then: its group says so (summonGroups sharesStage). Pinning the
      // partner here kept it beside every pane you switched to.
      host.log.info('summon-link', {
        party: id, label, implementer: from, reviewer: newId, agent: adapter.id,
        model: choice?.model ?? AUTO, effort: choice?.effort ?? AUTO,
      })
      toldLink.delete(id)
      toldWatch.delete(id)
      if (plan) {
        await this.watch(id, plan)
        return id
      }
      tell(party, 'link')
      syncStatus(party)
      host.changed()
      return id
    },

    unlink(summonId) {
      const party = parties.get(summonId)
      if (!party) return
      bump(summonId)
      if (isActive(party)) {
        // Ending first, so the outcome is written and the members hear nothing more.
        const { party: ended } = step(party, { type: 'stop', reason: 'unlinked', now: host.now() }, names(party))
        finish(ended)
      }
      host.unlinking?.(party.members.map((m) => m.paneId))
      // The implementer hears the partner is gone; the reviewer's hook goes quiet.
      tell(party, 'unlink')
      const rev = memberByRole(party, 'reviewer').paneId
      host.linkStatus?.(rev, { line: null, state: null, brief: null })
      if (!host.linkHookLive?.(memberByRole(party, 'implementer').paneId)) host.linkStatus?.(memberByRole(party, 'implementer').paneId, { line: null, state: null, brief: null })
      parties.delete(summonId)
      queues.delete(summonId)
      watchIo.delete(summonId)
      linkIo.delete(summonId)
      toldLink.delete(summonId)
      toldWatch.delete(summonId)
      holding.delete(summonId)
      host.log.info('summon-unlink', { party: summonId })
      host.changed()
    },

    setQuest(summonId, task, check) {
      const party = parties.get(summonId)
      if (!party || isActive(party)) return
      const t = typeof task === 'string' ? task.trim().slice(0, 4_000) : ''
      const c = typeof check === 'string' ? check.trim().slice(0, 1_000) : ''
      parties.set(summonId, { ...party, quest: t || c ? { task: t, check: c } : null })
      host.changed()
    },

    start(summonId) {
      const asked = parties.get(summonId)
      if (!asked || isActive(asked)) return Promise.resolve()
      bump(summonId)
      // Submitting the quest is you speaking to the pair, as surely as an
      // Enter in either console would be.
      host.engaged?.(asked.members.map((m) => m.paneId))
      return enqueue(summonId, async () => {
        const party = parties.get(summonId)
        if (!party?.quest) return
        const tokens: Record<string, number> = {}
        for (const m of party.members) {
          const p = host.pane(m.paneId)
          if (p?.contextUsed !== null && p?.contextUsed !== undefined) tokens[m.paneId] = p.contextUsed
        }
        // Whatever either member finished before START is not a reply to it.
        parties.set(summonId, watermark(watermark(party, party.members[0].paneId), party.members[1].paneId))
        await dispatchNow(summonId, { type: 'start', quest: party.quest, now: host.now(), tokens })
        const started = parties.get(summonId)
        if (started) syncStatus(started)
      })
    },

    watch(summonId, plan) {
      const asked = parties.get(summonId)
      if (!asked || isActive(asked)) return Promise.resolve()
      let task = plan?.brief ?? asked.quest?.task.trim() ?? ''
      if ((!task && !plan) || !host.readRecord) {
        host.log.warn('summon-watch-refused', { party: summonId, reason: task ? 'no record reader' : 'no task' })
        return Promise.resolve()
      }
      const run = bump(summonId)
      const since = host.now()
      host.engaged?.(asked.members.map((m) => m.paneId))
      return enqueue(summonId, async () => {
        const party = parties.get(summonId)
        if (!party || !live(summonId, run)) return
        const impl = memberByRole(party, 'implementer').paneId
        const rev = memberByRole(party, 'reviewer').paneId
        // Only an explicit review plan includes recent work. A legacy WATCH
        // keeps its forward-only contract, including when restored.
        const opened = await Promise.all([host.readRecord!(impl, null, !!plan), host.readRecord!(rev, null)]).catch(() => null)
        if (!live(summonId, run)) return
        if (!opened) {
          await dispatchNow(summonId, { type: 'stop', reason: 'Could not read the session. Retry in the Quest Log.', now: host.now() })
          return
        }
        const [ic, rc] = opened
        const context = plan ? recentWork(host.pane(impl)?.agentId ?? '', ic.text) : null
        if (plan?.auto && context?.preview.brief) task = context.preview.brief
        const cwd = host.pane(impl)?.cwd ?? null
        let snap: WorkspaceSnapshot | null = null
        if (!plan && cwd && host.snapshot) {
          try {
            snap = await host.snapshot(cwd)
          } catch (err) {
            host.log.warn('summon-watch-snapshot-failed', { party: summonId, err: String(err) })
          }
        }
        if (!live(summonId, run)) return
        const now = host.now()
        const cur = parties.get(summonId)!
        const prevCap = cur.watch?.maxPerHour ?? null
        let watch = createWatch(task, now, prevCap)
        if (plan && context) {
          const pending = context.preview.state === 'working'
          const seed = context.turn ?? (pending && plan.mode === 'watch'
            ? { id: 'pending-request', text: context.preview.reply || 'The request is in progress. No final reply yet.' }
            : null)
          if (seed && !watch.task) watch.task = 'Review the completed work in this folder.'
          watch.handoff = { mode: plan.mode, focus: plan.focus, auto: plan.auto,
            stage: seed ? 'catchup' : pending ? 'reply' : 'prompt' }
          if (seed) watch = watchTurn(watch, { ...seed, task: watch.task }, now)
        }
        parties.set(summonId, tokensNow({
          ...cur, phase: 'watching', watch, round: 0, messages: [], startedAt: now, endedAt: null,
          stopReason: null, verdict: null, findings: 0, fixed: 0, confirmed: 0, disputes: {}, checks: [], tokens: {},
          held: null, stoppedPip: null, pending: null, lastText: {},
        }))
        watchIo.set(summonId, {
          implCursor: ic.cursor, revCursor: rc.cursor, implLastAt: since, revLastAt: since,
          startSnap: snap, lastSnap: snap, polling: false, refreshUntil: 0, refreshed: false, implCarry: { prompts: context?.carry ?? [], capture: !!plan },
        })
        host.log.info('summon-watch-start', { party: summonId, task: plan ? plan.mode : task.slice(0, 80), git: snap?.git ?? null })
        // The implementer is told, once, what a watch reads and how to answer it.
        toldWatch.delete(summonId)
        const watching = parties.get(summonId)!
        if (!plan) tell(watching, 'watch')
        syncStatus(watching)
        host.changed()
      })
    },

    wrapUp(summonId) {
      const party = parties.get(summonId)
      if (!party || party.phase !== 'watching' || !party.watch || party.watch.handoff?.mode === 'review' || party.watch.wrapping) return Promise.resolve()
      parties.set(summonId, { ...party, watch: { ...party.watch, wrapping: true } })
      host.log.info('summon-watch-wrap', { party: summonId })
      host.changed()
      const run = runOf(summonId)
      return settle(summonId, enqueue(summonId, () => pollWatch(summonId, run)))
    },

    setWatchCap(summonId, perHour) {
      const party = parties.get(summonId)
      if (!party) return
      const cap = cleanCap(perHour)
      const w = party.watch ?? createWatch(party.quest?.task ?? '', host.now(), cap)
      parties.set(summonId, { ...party, watch: { ...w, maxPerHour: cap } })
      host.changed()
    },

    stop(summonId, reason = 'stopped by you') {
      // Out of band first: a new run, so a delivery held on a pane lets go at
      // once, and anything still on its way from the old run is dropped.
      bump(summonId)
      return dispatch(summonId, { type: 'stop', reason, now: host.now() })
    },

    async send(from) {
      const party = summonFor(from)
      if (!party) return false
      const tail = await host.recordTail(from)
      const pane = host.pane(from)
      const text = tail && pane ? (getAdapter(pane.agentId).lastMessage?.(tail) ?? null) : null
      if (!text) {
        host.log.warn('summon-send-nothing', { pane: from })
        return false
      }
      const action = manualRelay(party, from, text, names(party))
      if (!action) return false
      const run = runOf(party.id)
      await settle(party.id, enqueue(party.id, () => apply(party.id, run, [action])))
      return true
    },

    async tick() {
      for (const party of [...parties.values()]) {
        if (party.members.every((m) => host.pane(m.paneId))) {
          syncStatus(party)
          await watchCompactions(party)
        }
        // A member that has gone. When both are gone the record goes with them;
        // one gone ends the task and leaves the outcome for the survivor's card.
        const present = party.members.filter((m) => host.pane(m.paneId))
        if (present.length === 0) {
          parties.delete(party.id)
          queues.delete(party.id)
          watchIo.delete(party.id)
          linkIo.delete(party.id)
          host.changed()
          continue
        }
        if (present.length === 1 && party.phase !== 'stopped' && party.phase !== 'approved') {
          const gone = party.members.find((m) => !host.pane(m.paneId))!
          bump(party.id)
          await settle(party.id, dispatch(party.id, { type: 'member-left', paneId: gone.paneId, now: host.now() }))
          continue
        }
        if (party.phase === 'watching') {
          const io = watchIo.get(party.id)
          if (!io || io.polling) continue
          io.polling = true
          const run = runOf(party.id)
          const work = enqueue(party.id, () => pollWatch(party.id, run)).finally(() => { io.polling = false })
          await settle(party.id, work)
          continue
        }
        if (!isQuesting(party)) continue

        const live0 = parties.get(party.id)
        if (!live0 || !isQuesting(live0)) continue

        for (const m of live0.members) {
          // A member being typed to is not heard until the message lands.
          if (delivering.has(m.paneId)) continue
          const pane = host.pane(m.paneId)
          if (!pane) continue
          const key = pane.turnKey
          const cur = parties.get(live0.id) ?? live0
          const seen = cur.turns[m.paneId]
          if (seen === key) continue
          // Something changed. Record it either way; act only on a finished turn.
          parties.set(live0.id, { ...cur, turns: { ...cur.turns, [m.paneId]: key } })
          if (!pane.turnEnded) continue
          const expected = (m.role === 'implementer' && cur.phase === 'building') || (m.role === 'reviewer' && cur.phase === 'reviewing')
          if (!expected) continue
          const tail = await host.recordTail(m.paneId)
          const text = tail ? (getAdapter(pane.agentId).lastMessage?.(tail) ?? null) : null
          if (!text) {
            host.log.warn('summon-turn-unreadable', { party: live0.id, pane: m.paneId })
            continue
          }
          await settle(live0.id, dispatch(live0.id, { type: 'turn', paneId: m.paneId, text, now: host.now(), ...(pane.contextUsed !== null ? { tokens: pane.contextUsed } : {}) }))
        }
      }
    },

    views() {
      return [...parties.values()].map(toView)
    },

    async noticesIdle() {
      for (let i = 0; i < 50; i++) {
        const busy = [...boxes.values()].map((b) => b.busy).filter((b): b is Promise<void> => !!b)
        if (busy.length === 0) return
        await Promise.all(busy)
      }
    },

    restore(list, opts = {}) {
      for (const view of list) {
        const party = cleanSummon(view)
        if (!party) continue
        if (opts.keepPhase) {
          party.phase = view.phase
          party.stopReason = view.stopReason
          party.endedAt = view.endedAt
          // The demo states a held delivery and a watch mid-review as they are drawn.
          party.held = view.held ?? null
          if (party.watch && view.watch) {
            const v = view.watch
            party.watch = {
              ...party.watch, wrapping: v.wrapping, held: v.held,
              inFlight: v.inFlight ? { ...v.inFlight, turn: null, sentAt: 0 } : null,
              pending: Array.from({ length: v.pendingCount }, (_, i) => ({ id: `demo-${i}`, text: '', at: 0, fixOf: null })),
            }
          }
        }
        if (!party.members.every((m) => host.pane(m.paneId))) continue
        if (party.members.some((m) => summonFor(m.paneId))) continue
        let p = party
        for (const m of p.members) {
          p = watermark(p, m.paneId)
          // Restored members were relaunched into their roles - see restoreParty.
          born.add(m.paneId)
        }
        parties.set(p.id, p)
        syncStatus(p)
      }
      if (list.length > 0) host.log.info('summon-restore', { asked: list.length, linked: parties.size })
      host.changed()
    },
  }
}

/** The renderer's calls, registered in one line from index.ts. */
export function registerSummonIpc(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ipc: { handle(channel: string, listener: (event: any, ...args: any[]) => any): void },
  ch: {
    summonAdd: string; summonDismiss: string; summonSetQuest: string; summonStart: string; summonStop: string; summonSend: string
    summonPreview?: string; summonEditBrief?: string; summonWatch?: string; summonWrapUp?: string; summonWatchCap?: string
  },
  manager: SummonManager,
): void {
  const s = (v: unknown): string => (typeof v === 'string' ? v : '')
  // The choice is cleaned here, at the trust boundary: it ends up on a command
  // line, and only plain tokens or AUTO may get that far. See core/models.
  if (ch.summonPreview) ipc.handle(ch.summonPreview, (_e, id: unknown) => manager.preview(s(id)))
  if (ch.summonEditBrief) ipc.handle(ch.summonEditBrief, (_e, id: unknown, task: unknown, focus: unknown) => manager.editBrief(s(id), s(task), s(focus)))
  ipc.handle(ch.summonAdd, ((_e: unknown, from: unknown, agentId: unknown, choice: unknown, plan: unknown) =>
    manager.add(s(from), s(agentId), cleanPartnerChoices({ [s(agentId) || 'x']: choice })[s(agentId) || 'x'], cleanPlan(plan))) as never)
  ipc.handle(ch.summonDismiss, ((_e: unknown, id: unknown) => manager.unlink(s(id))) as never)
  ipc.handle(ch.summonSetQuest, ((_e: unknown, id: unknown, task: unknown, check: unknown) => manager.setQuest(s(id), s(task), s(check))) as never)
  // START and WATCH wait until STOP when a pane cannot be typed to; the window never waits on them.
  ipc.handle(ch.summonStart, ((_e: unknown, id: unknown) => { void manager.start(s(id)) }) as never)
  ipc.handle(ch.summonStop, ((_e: unknown, id: unknown) => { void manager.stop(s(id)) }) as never)
  ipc.handle(ch.summonSend, ((_e: unknown, from: unknown) => manager.send(s(from))) as never)
  if (ch.summonWatch) ipc.handle(ch.summonWatch, ((_e: unknown, id: unknown, plan: unknown) => { void manager.watch(s(id), cleanPlan(plan)) }) as never)
  if (ch.summonWrapUp) ipc.handle(ch.summonWrapUp, ((_e: unknown, id: unknown) => { void manager.wrapUp(s(id)) }) as never)
  if (ch.summonWatchCap) ipc.handle(ch.summonWatchCap, ((_e: unknown, id: unknown, n: unknown) => manager.setWatchCap(s(id), typeof n === 'number' ? n : null)) as never)
}

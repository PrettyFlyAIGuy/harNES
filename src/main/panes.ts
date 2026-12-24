/**
 * The pane: everything main knows about one console or terminal.
 *
 * A leaf on purpose. It imports types and adapters and no Electron, so anything
 * that needs a pane can depend on this file without a cycle, and a test can
 * build one. Optional features keep their own state keyed by pane id rather
 * than adding fields here, so deleting a feature leaves this file alone.
 */

import type { CutOff } from '@core/cutOff'
import { realFolder } from './realFolder'
import { BlockedGate, OutputRhythm, ScreenSettle, WorkHold, type Triaged } from '@core/status'
import type { Archetype } from '@core/archetypes'
import type { PortInfo } from '@core/ports'
import { nextSlot } from '@core/stage'
import { NO_WORK, type MercWork } from '@core/subagents'
import { knownModel } from '@core/runsOn'
import type { ChatProof } from '@core/chatOwner'
import type { NotRunning, PaneCaps, PaneKind } from '@shared/types'
import { getAdapter } from '../agents'
import { NODE_FS } from '../agents/nodeFs'
import type { TurnFailure } from '@core/turnFailure'
import { UNBOUND, launchedBinding, type PaneBinding } from '@core/binding'
import type { DemoPane } from './demo'
import type { SessionWatcher } from './watcher'
import type { ClaudePidState } from './claudePidFiles'

export interface Pane {
  /** What it was launched able to do. See shared/types PaneCaps. */
  caps?: PaneCaps | undefined
  id: string
  cwd: string
  slot: number
  account: string | null
  configDir: string | null
  /** Pinned to the top of the rail. See Session.railPinned. */
  railPinned: boolean
  /** The name you gave it. See Session.label. */
  label: string | null
  /** When you last pressed Enter into it. See Session.lastPromptAt and markPrompt. */
  lastPromptAt: number | null
  /** The ENTER before that one. */
  promptBefore?: number | null
  /** Ctrl-Z was typed at its agent: the next one seen in this terminal may be the same, in the middle of a turn. */
  suspended?: boolean
  /**
   * The chat it is in, for an agent that names its own (Codex): main/agentChats. Null: none yet, or none that is
   * certainly its own. Absent: not looked yet.
   */
  chat?: { file: string; id: string | null; proof: ChatProof } | null
  /** It has begun a newer chat that nobody has written in yet. */
  chatUnwritten?: boolean
  /** The chat its agent was started on, by name. */
  reopened?: string | null
  /**
   * When keys went into it from the keyboard that were not sent: a draft may be
   * sitting in its prompt box. Null once a prompt is sent or Ctrl-C clears it.
   * Anything that types into a pane on its own must leave it alone while this
   * is set. See core/status composerDraft.
   */
  draftAt: number | null
  /**
   * How many times the owner put input into it since its process was last
   * started: keys typed into its box, an Enter, a paste, a spell. Never a
   * transcript backfill, a restore or a relayed message. Reset at each launch
   * (lifecycle); a restored pane failing at once with none is kept.
   */
  ownerInputs?: number
  /** The owner pressed Ctrl-C in this launch. */
  ctrlC?: boolean
  /** See Session.lastActivityAt. */
  lastActivityAt: number | null
  /** The branch its folder is on, read only where another pane shares its project. */
  branch: string | null
  /** Set only in demo mode: status and mercenaries are stated, not observed. */
  demo?: DemoPane
  rhythm: OutputRhythm
  /** Confirms a pane is really blocked on a human before the rail claims it. */
  gate: BlockedGate
  settle: ScreenSettle
  /** Bridges the short silences inside a turn, so the rail does not flip on them. */
  hold: WorkHold
  /**
   * A party member, or a plain shell. See shared/types.PaneKind.
   *
   * A shell pane shares the PTY plumbing and nothing else: no watcher, no
   * adapter, no transcript, no seat in the party. It is checked in the handful
   * of places that would otherwise go looking for a session record that will
   * never exist.
   */
  kind: PaneKind
  /**
   * The agent currently running INSIDE a shell pane, or null.
   *
   * This is what makes a terminal a party member and back again. `kind` says
   * what the pane's PTY is - a shell is a shell for its whole life - and this
   * says what is in front of it right now. A shell with an agent running in it
   * is presented as a session, with a class, a slot and a quest log; when the
   * agent exits it is a terminal again, because it is one.
   *
   * Deriving the presentation instead of flipping `kind` is deliberate: a
   * promotion that mutated the pane's nature would have to be undone correctly
   * on every exit path, and the one that got missed would leave a dead party
   * member sitting at a shell prompt.
   */
  running: string | null
  /** What runs in this terminal is one of the agent's jobs or chores, not a chat (core/foreground isAgentJob). */
  agentJob?: boolean
  /** Which adapter reads this pane. Persisted, so it survives a restore. */
  agentId: string
  /**
   * The model it was launched with, or null for the agent's own default.
   *
   * Resolved ONCE, at spawn, from the project's remembered choice or the CONFIG
   * default - and then owned by the pane, exactly like `agentId`. Reading the
   * setting at restore time is what let a board come back on models it was
   * never run with.
   */
  model: string | null
  /** The effort it was launched with, or null for the agent's own. Same rule as `model`. */
  effort?: string | null
  /**
   * It was asked for its own copy of the repository and did not get one, so it
   * is working in the shared folder. Set once, at launch; see Session.copyFailed.
   */
  copyFailed?: boolean
  /**
   * For a SHELL pane that an agent was noticed in: the conversation it is
   * actually having, found by discoverTranscript.
   *
   * `id` is harNES's name for the pane; this is the agent's name for the
   * session, and they are different for a promoted pane because harNES did not
   * launch it. Kept because it is the only thing that can bring the
   * conversation back after a restart.
   *
   * ALSO SET on an agent pane restored from a promoted terminal: the
   * pane keeps the terminal's own id, which the stage, features and quest
   * marks name, and this is the conversation it resumed and follows.
   */
  adoptedId: string | null
  /**
   * A restored pane whose saved session was only a guess, not yet started: it
   * starts a fresh conversation when opened, and until then is saved with no
   * conversation to resume (snapshot resumeOf). Round 7.
   */
  unstartedFresh?: boolean
  /**
   * It came back without its chat (main/restore): the id Claude Code no longer
   * has, saved again until the new chat has begun, and what is said meanwhile
   * (core/standby lostChatSay), null once the owner has written in it.
   */
  lostChat?: { id: string; say: string | null }
  /** Its agent was cut off in the middle of a turn when harNES quit, and has not worked since. See core/cutOff. */
  cutOff?: CutOff
  /** What this pane's process tree is serving. Refreshed by the port scan. */
  ports: PortInfo[]
  /**
   * The class this pane draws, or null to derive it from the model.
   *
   * Stamped at load from `settings.loadClass`, exactly like `agentId`, and
   * persisted - so the party you composed comes back as the party you composed.
   */
  archetype: Archetype | null
  /** RANDOM mode's pick, stamped at creation and persisted. See Session.randomClass. */
  randomClass: Archetype | null
  /**
   * The first model its session reported, or null before any turn. Kept and
   * persisted so a pane launched on AUTO keeps the character it was first
   * drawn as across restarts. See Session.originalModel and noteFirstModel.
   */
  firstModel: string | null
  /** When it was loaded - the lower bound a `discover` adapter searches from. */
  startedAt: number
  /**
   * When its agent's process was last started, and the START line (CONFIG ▸
   * SESSIONS) it was started from. Null until it is: a parked pane has not
   * been. What CONFIG ties an observed permission mode to; see main/startReport.
   * `resumed`: on a conversation whose record may be older than this start.
   */
  launched?: { line: string; at: number; resumed?: boolean } | null
  /** It was not started, and why: its card and plate say so until it is. */
  notStarted?: NotRunning | null
  /**
   * WHEN ITS AGENT DIED ON ITS OWN (a signal, or an exit code other than 0, that
   * harNES did not cause), or null. The pane stays. Set in the exit handler, null
   * again when its agent is launched, and saved, so a quit in between keeps it.
   */
  diedAt?: number | null
  /** Its first output after that, kept a few seconds to say why it quit, if it does. */
  bootText?: string
  /** The end of what it printed, for what it said as it left. */
  lastOut?: string
  watcher: SessionWatcher | null
  /**
   * WHICH SESSION THIS PANE IS, and how that is known (core/binding). The
   * generation goes up each time the pane is bound to another session (a
   * /clear). Absent on a pane built by hand: read through bindingOf.
   */
  binding?: PaneBinding
  /**
   * Watchers of sessions this pane was bound to before, still read while a
   * helper in them is at work. Their rows stay the pane's.
   */
  retired?: SessionWatcher[]
  /** The sessions it moved on from (leftSession), the newest last. */
  left?: LeftSession[]
  buffer: string
  /** The screen the context figure was last NOT found on, so it is not re-parsed. */
  ctxMissBuffer: string | null
  stateSince: number | null
  seenAt: number | null
  lastReading: Awaited<ReturnType<SessionWatcher['read']>> | null
  wasWorking: boolean
  /** Last seen state of the dwell gate, so only transitions are logged. */
  wasBlocked: boolean
  /**
   * Claude Code's own pid file for this pane, read on the reading tick (main/
   * claudePidFiles). Null when there is none to read: the screen decides HELP.
   * When readable, it alone decides HELP. See core/claudePidFile.
   */
  claudePid: ClaudePidState | null
  /** How its newest turn died, by its own record, as of the last status tick (main/status recordedFailure). */
  failure?: TurnFailure | null
  /**
   * The pane's status, as of the last evaluation.
   *
   * STORED, NOT DERIVED ON DEMAND. Evaluating has side effects - the settle
   * tracker and the dwell gate both advance - so doing it while building a
   * snapshot tied how often a pane is observed to how often something else
   * happened to ask for one. It is computed in exactly one place now, on the
   * status tick, and everything else reads the answer.
   */
  triaged: Triaged
  /**
   * When `triaged` last changed: set on the status tick, in the one place the
   * change is made (main/status). The party list's NEEDS YOU waits from it.
   */
  statusSince: number
  /**
   * Its AGENT's own status, off its screen, before the work it started is
   * counted. `triaged` is the pane's (core/cardStatus paneStatus): this is what
   * the agent's turn says, for the rules that are about the turn itself (the
   * keep-alive, the topic) and for the card's "Turn finished" tooltip.
   */
  agent: Triaged
  /** What it still had running on the last status tick. See core/subagents mercWork. */
  work: MercWork
  /** The pane (agent or work) was at work on the last tick. */
  busy: boolean
  /** When the pane as a whole last stopped working: what DONE is measured from. */
  finishedAt: number | null
  /** The last tick its work was above zero. See core/cardStatus WORK_TAIL_MS. */
  lastWorkAt: number | null
  /**
   * Since it last went WORKING, something ended in a live success harNES
   * watched happen: its own turn, or a row seen at work and then DONE (main/revision
   * takeSuccesses). Only then is its DONE worth a completion cue. Absent: no.
   */
  liveSuccess?: boolean
}

/** What only the caller can say about a pane being born. */
export type PaneBirth =
  Pick<Pane, 'id' | 'cwd' | 'slot' | 'account' | 'configDir' | 'kind' | 'agentId' | 'model'> &
  Partial<Pick<Pane, 'railPinned' | 'label' | 'lastPromptAt' | 'lastActivityAt' | 'effort' | 'caps' | 'archetype' | 'randomClass' | 'firstModel' | 'demo'>>

/**
 * A new pane. The ONE place a pane is put together, so a field added to Pane has
 * one place to get its starting value, whether the pane is a load, a terminal or
 * a demo.
 */
export function newPane(birth: PaneBirth, now = Date.now()): Pane {
  return {
    railPinned: false,
    label: null,
    lastPromptAt: null,
    lastActivityAt: null,
    archetype: null,
    randomClass: null,
    firstModel: null,
    ...birth,
    draftAt: null,
    branch: null,
    running: null,
    rhythm: new OutputRhythm(),
    gate: new BlockedGate(),
    settle: new ScreenSettle(),
    hold: new WorkHold(),
    // Only a promoted shell has one; a pane harNES launched named itself.
    adoptedId: null,
    ports: [],
    startedAt: now,
    watcher: null,
    // A launched agent named its session; a terminal has none until one is found in it.
    binding: birth.kind === 'agent' ? launchedBinding(birth.id, now) : UNBOUND,
    buffer: '',
    ctxMissBuffer: null,
    stateSince: null,
    // Seen from birth. You just loaded this pane, so you know it exists - without
    // this, the boot repaint reads as work, its ending reads as a finished turn, and
    // a brand-new session greets you with a false DONE.
    seenAt: now,
    lastReading: null,
    wasWorking: false,
    wasBlocked: false,
    claudePid: null,
    triaged: { status: 'idle', needsReason: null },
    statusSince: now,
    agent: { status: 'idle', needsReason: null },
    work: NO_WORK,
    busy: false,
    finishedAt: null,
    lastWorkAt: null,
    ...(getAdapter(birth.agentId).chats ? { chat: null } : {}),
  }
}

/** A session a pane moved on from: what had not been read of it yet is still that pane's. */
export interface LeftSession {
  transcript: string
  at: number
  guessed: boolean
}

/**
 * THE PANE NO LONGER FOLLOWS THIS SESSION (a /clear, a resume, its agent gone).
 * Said here, in one place, for every feature that reads transcripts: each reads
 * it once more to its end, whether or not it had opened it yet.
 */
export function leftSession(pane: Pane, w: { transcriptPath: string; ownerUnproven?: boolean }, at = Date.now()): void {
  pane.left = [...(pane.left ?? []).filter((l) => l.transcript !== w.transcriptPath), { transcript: w.transcriptPath, at, guessed: w.ownerUnproven === true || bindingIsGuess(pane) }].slice(-20)
}

/** A pane's binding, or what a launched pane's would be. */
export function bindingOf(pane: Pick<Pane, 'binding' | 'id' | 'kind' | 'adoptedId'>): PaneBinding {
  if (pane.binding) return pane.binding
  if (pane.kind === 'agent') return launchedBinding(pane.id)
  return pane.adoptedId ? { sessionId: pane.adoptedId, generation: 0, proof: 'heuristic', since: null } : UNBOUND
}

/**
 * IS THIS PANE'S SESSION ONLY A GUESS? True when the session its watcher follows
 * was taken as the newest unclaimed transcript (or an old adopted id with no
 * binding), not proved by a launch or a verified session record. A feature must
 * not credit that transcript's work to the pane while this is true: the work's
 * owner is unknown. Becomes false when a proof arrives for the same session.
 * For a retired watcher, read SessionWatcher.ownerUnproven instead.
 */
export function bindingIsGuess(pane: Pick<Pane, 'binding' | 'id' | 'kind' | 'adoptedId'>): boolean {
  return bindingOf(pane).proof === 'heuristic'
}

/** Every open pane, by id. The one place a pane is registered. */
export const panes = new Map<string, Pane>()

/**
 * Is this shell pane worth saving? Yes while an agent is in front of it, also
 * when its chat is not known: it then comes back in its seat with a new one and
 * says so (core/standby). It used to be left out without a word: seven panes
 * were lost in one update. Not for a job (`codex exec`, `claude -p`, a login).
 */
export function resumableShell(pane: Pick<Pane, 'running' | 'adoptedId' | 'chat' | 'agentJob'>): boolean {
  // `codex "help me"` and `codex help me` look the same from outside: a chat found in it decides.
  return Boolean(pane.running && (pane.adoptedId || pane.chat || !pane.agentJob))
}

/**
 * The next free party slot.
 *
 * EVERY PANE COUNTS, terminals included. They were skipped while a shell held
 * no seat; counting them then would have handed a promoted shell the number an
 * unpromoted one was already drawing.
 */
export function nextPartySlot(panes: Iterable<Pane>): number {
  return nextSlot([...panes].map((p) => p.slot))
}

/** Session ids already being watched, so two panes cannot claim one transcript. */
export function claimedSessionIds(panes: Iterable<Pane>): Set<string> {
  const out = new Set<string>()
  for (const p of panes) {
    out.add(p.id)
    if (p.watcher) out.add(p.watcher.sessionId)
  }
  return out
}

/** Its agent is not running and something went wrong: FAILED on its card. */
export const couldNotRun = (pane: Pick<Pane, 'notStarted'>): boolean => !!pane.notStarted

/** Where a non-watcher pane's record is: the chat known to be its own, or for an agent that cannot say, its adapter's search. */
export function recordFileFor(pane: Pane): string | null {
  if (pane.chat !== undefined) return pane.chat?.file ?? null
  try {
    return getAdapter(pane.agentId).locate(
      { cwd: pane.cwd, realCwd: realFolder(pane.cwd), sessionId: pane.id, startedAt: pane.startedAt, configDir: pane.configDir },
      NODE_FS,
    )
  } catch {
    return null
  }
}

/**
 * Keep the first model a pane's session reports, once. Later turns on other
 * models never replace it: it is what the pane started on. Returns whether it
 * was set, so the caller knows the layout has something new to save.
 */
export function noteFirstModel(pane: Pick<Pane, 'firstModel'>, model: string | null | undefined): boolean {
  if (pane.firstModel) return false
  const m = knownModel(model)
  if (!m) return false
  pane.firstModel = m
  return true
}

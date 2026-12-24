/**
 * The one typed surface shared by main, renderer and core.
 * Defined once, so the processes cannot disagree about a shape.
 */

// TYPE ONLY. core/ imports this file, so a value import back would be a cycle;
// an archetype id is a name for a body and belongs beside the bodies.
import type { Archetype } from '@core/archetypes'
import type { PortInfo } from '@core/ports'
import type { MercWork } from '@core/subagents'

/** How a session presents in the party rail. Triple-encoded in the UI: color + glyph + text. */
export type SessionStatus = 'working' | 'idle' | 'needs-you'

/** Why a session needs you. Drives the copy on the rail card. */
export type NeedsReason = 'asked' | 'failed' | 'done'

/** Lifecycle of a mercenary (subagent). */
export type MercState = 'joined' | 'working' | 'paid' | 'left'

/** Context HP tiers -> palette role. */
export type HpTier = 'ok' | 'warn' | 'low'

export interface ContextHp {
  /** Tokens currently occupying the context window. */
  used: number
  /** The context window in tokens (may be inferred; see core/context). */
  window: number
  /** Percent of the window still free. This is the HP number the bar shows. */
  remainingPct: number
  /** Filled segments out of `segmentCount`. */
  segments: number
  segmentCount: number
  tier: HpTier
  /** True when `window` was inferred rather than reported by a statusline. */
  inferred: boolean
  /**
   * The session has held more than the default window and nothing measured
   * the one it has (core/context ContextTracker.windowUnknown): the card says
   * WINDOW UNKNOWN instead of a percentage of a guessed window.
   */
  windowUnknown?: boolean
}

export interface Mercenary {
  /** Stable id from the subagents dir filename; survives resume. */
  agentId: string
  /** Rail label. From meta.json `description`, falling back to `name`. */
  label: string
  agentType: string | null
  /**
   * The model that ANSWERED, from its newest turn, as recorded - whatever the
   * endpoint called itself. Before any turn, what it was asked to run on.
   */
  model: string | null
  /** The effort its newest turn ran at (`medium`, `high`, ...), as recorded. Null when unknown. */
  effort?: string | null
  /**
   * Who serves the model, only when that is not the tool's own (a Codex job on
   * a local provider, say). Absent otherwise: saying `openai` on every row is noise.
   */
  provider?: string | null
  state: MercState
  /** One-line live state: the current tool call. */
  currentTool: string | null
  tokens: number
  /**
   * Its `tokens` does not cover its whole record: read from its
   * tail, or drawn from a saved record. Drawn as nothing; any sum that would
   * include it is none (core/subagents sumTokens).
   */
  tokensHidden?: boolean
  /**
   * A finished helper with no attempt known (no delivery read: round 12) has
   * nothing a CLEAR could name but its record's file stamp. The
   * pick carries it, and the click clears only while the files still match.
   */
  clearStamp?: string
  /**
   * It has finished and left an answer to read. Every finished merc has one:
   * the message it handed back, or the last thing it wrote. See finalMessage.
   */
  hasReport: boolean
  /** Only lifecycle events are available. There is no live task to open. */
  statusOnly?: boolean
  /**
   * Its answer has been opened. READ IS NOT LEAVING: a read merc stays DONE,
   * dimmed. It used to turn into "left the party", which made a click on
   * REPORT look like it had sent the merc away.
   */
  read?: boolean
  /** When it finished (its record's last write), for newest-first and the age. */
  finishedAt?: number | null
  /** When it began, where that is known: a running row then says how long. */
  startedAt?: number | null
  /** The merc that hired this one, when it was hired by a merc, by agent key. */
  parentKey?: string | null
  /**
   * It was at work when the process running it went away: harNES quit, or
   * the session ended. Rides on state `left`; NEEDS ATTENTION until seen,
   * neither at work nor DONE. `at`: for `harNES`, the recorded quit that
   * covers it; for `session`, its record's last write (it ended after that).
   * See core/subagents helperVerdict.
   */
  stopped?: { at: number; by: 'harNES' | 'session' } | null
  /**
   * How a helper ended, or that it rests, as its record said (core/subagents
   * helperVerdict). `idle` rides on `working` (a teammate between jobs: AT
   * WORK, not busy, never DONE); `turn-limit` and `ended-unknown` on `paid`;
   * `failed`, `killed` and `stopped` on `left` (NEEDS ATTENTION until seen).
   * `after`: no end time on record, only its last activity, which
   * it ended after (`at` is then null).
   */
  outcome?: { state: 'idle' | 'waiting' | 'failed' | 'killed' | 'stopped' | 'turn-limit' | 'ended-unknown'; at: number | null; after?: number | null; /** Its owner's EJECT stopped it. */ closed?: true } | null
  /**
   * harNES cannot prove how it ended (core/quests). Rides on state `left`.
   * LOST CONTACT: it was seen at work and can no longer be read; NEEDS
   * ATTENTION until its result is opened, then HISTORY. OUTCOME UNKNOWN: found
   * already over, with no record of how; HISTORY. Neither is at work or DONE.
   */
  uncertain?: { state: 'lost-contact' | 'outcome-unknown'; since: number | null } | null
  /**
   * No pane on the board owns it: its pane was closed (DETACHED), or more than
   * one could and none is proved (OWNER UNKNOWN). `label` is the pane it was
   * in, or could be in. Listed in the board's own window, not under a pane.
   */
  owner?: {
    state: 'detached' | 'unknown'
    label: string | null
    /** When its pane left the board, and the last proof that it was at work: whether it went on after that (core/closedPanes). */
    at?: number | null
    aliveAt?: number | null
    /** Its owner closed that pane then (EJECT). Absent: the pane went some other way. */
    closedAt?: number
    /** Over by then, or stopped by it: filed with the pane. It asks nobody. */
    filed?: true
    /** It outlived its pane, and was gone when harNES started again. */
    whileShut?: true
  } | null
  /**
   * The attempt this row shows (core/quests attemptToken): CLEAR and "seen"
   * name it, so a newer attempt that arrived after the row was drawn is never
   * swept or marked by a click made on the older one. Absent: not known.
   */
  attempt?: string | null
  /** When it was asked again while its record had it at work (Codex): main/adapterHelpers says whether that began a new run. */
  asks?: number[]
  /**
   * The helper's parent session (the transcript that started it). Helper ids
   * recur across sessions, so a row is told apart by session and id.
   */
  session?: string | null
  /**
   * The account (config dir) the helper ran under; null: the default login.
   * With the session and id it is the record's whole key (core/quests
   * questKey). Absent: not known (a row that is not a helper's).
   */
  profile?: string | null
  /**
   * A SAVED ROW NOT READ AGAIN YET: while a pane's history is still being read
   * (READING HISTORY), what the records last said, and when that was checked
   * (epoch ms; null when never). Absent on a row read this run.
   */
  checkedAt?: number | null
  /**
   * HELD AS NOT CONFIRMED, with `checkedAt` as when it was last seen
   * at work: its records say at work, but nothing proves the process that runs
   * it is still there. It keeps its word and section, drawn dim, and is in no
   * busy count. Absent: confirmed, or a saved row still being read.
   */
  unconfirmed?: boolean
  /**
   * DID THE AGENT THAT LAUNCHED IT GET ITS OUTCOME (2026-12-21, core/questView)?
   * Kept apart from how it ended, from the owner opening it and from DISMISS.
   *  - `delivered`: a record proves the outcome reached its launcher (a
   *    delivered notice, a foreground result, a teammate's word read by its
   *    lead, the agent's own stop). `at`: when, by the delivery's own row.
   *  - `unconfirmed`: it ended and nothing proves the launcher has it.
   *  - `none`: there is no launcher left to tell (its session ended or harNES quit).
   * Absent on a row still at work, and on an ended row read before receipts
   * were kept: both read as `unconfirmed` once ended.
   */
  receipt?: { state: 'delivered' | 'unconfirmed' | 'none'; at: number | null } | null
  /**
   * WHEN HARNES FIRST SAW IT ENDED, for an ending whose time no record gives
   * (core/quests settleFacts). Never shown as its end: it is where its day of
   * needing the owner starts. Absent when the end is on record.
   */
  endSeenAt?: number | null
  /** The latest look that found it at work, when its end is not on record: it ended no earlier. */
  aliveAt?: number
  /**
   * STILL AT WORK, though drawn under its owner's word (DETACHED, OWNER
   * UNKNOWN) with `state` left: the quest log never files it (core/questView).
   */
  running?: boolean
}

/**
 * What the STAGE needs to draw a pane, and the only thing two very different
 * panes have in common.
 *
 * A party session and a plain terminal share a window, a title bar and a status
 * word, and nothing else: one is a character with a class, a context gauge and a
 * quest log, the other is a shell. Naming the overlap here is what lets the
 * stage render both without the rail, the HUD or the world map ever having to
 * learn that terminals exist - they take `Session[]`, and a terminal is not one.
 */
export interface StagePane {
  id: string
  /**
   * The party slot: P1, P2, ... Every pane holds one, terminals included -
   * see createTerminal for why a shell takes a seat the moment it exists.
   */
  slot: number
  /** The project. See Session.title for why it is never the conversation. */
  title: string
  /** The agent's name for the conversation, when it has one. */
  aiTitle: string | null
  status: SessionStatus
  needsReason: NeedsReason | null
  kind: PaneKind
  /**
   * The local ports this pane's process tree is serving, one entry per port.
   * On the overlap because a dev server is as likely to be started in a plain
   * terminal as by an agent, and the strip that shows them is the title bar
   * both kinds share.
   */
  ports: PortInfo[]
}

/**
 * A pane is a party member or a terminal.
 *
 * `agent` is a console running a coding agent - the thing the whole app is
 * about. `shell` is a plain login shell: no transcript, no model, no class, no
 * quests, and deliberately no seat in the party. It is a tool you keep beside
 * the work, not a member of it.
 */
export type PaneKind = 'agent' | 'shell'

/**
 * A plain terminal on the stage.
 *
 * NOT a Session, and that is the whole design. Terminals travel in their own
 * list on the snapshot, so every count, gauge and rail that takes sessions is
 * structurally unable to include one - no filter to remember, and no way for a
 * shell to turn up in the party total because somebody forgot.
 */
export interface Terminal extends StagePane {
  kind: 'shell'
  cwd: string
  /**
   * Held at the top of the rail. A shell can be favorited like anything else:
   * it sits in the same rail, under the same rule, and the ordering reads this
   * flag rather than asking what kind of pane it is.
   */
  railPinned: boolean
  label?: string | null
  lastPromptAt?: number | null
  /**
   * HELPERS OF THE SESSIONS IT RAN before its agent exited, from the
   * records: listed under this pane until cleared or the pane is closed.
   * Absent when it has none.
   */
  mercs?: Mercenary[]
}

/**
 * THE PANE IS THERE, ITS AGENT IS NOT RUNNING, AND THIS IS WHY. One state for all
 * of them, tried again from the plate on the stage.
 *   login     its named login could not be prepared
 *   folder    its project folder is not there
 *   agent     Claude Code or Codex was not found on this Mac
 *   ended     the agent stopped without being asked to (core/agentEnd)
 */
export interface NotRunning {
  why: 'login' | 'folder' | 'agent' | 'ended'
  say: string
  /** The folder or file it is about. */
  file?: string
  /** The last lines on its screen. */
  lines?: string[]
}

export interface Session extends StagePane {
  kind: 'agent'
  /** Its process was not started, and why. Tried again from its plate, the notice, or by opening it again. */
  notStarted?: NotRunning
  /** It came back without its chat, in the words for it, until the owner writes in the new one (core/standby lostChatSay). */
  lostChat?: string
  /** Its agent was cut off in the middle of a turn when harNES quit, at `at`, and has not worked since (core/cutOff). `news`: its owner has not had it open yet: a card in NEEDS YOU, or one line for many. */
  cutOff?: { at: number; news?: 'card' | 'line' }
  id: string
  /** Party slot, 1-based. `P1`, `P2`, ... in the rail. */
  slot: number
  /**
   * THE PROJECT, ALWAYS - the folder this console runs in.
   *
   * It used to be the agent's own title for the conversation, which Claude
   * Code writes and then REWRITES as the session develops. So a console opened
   * on `minnows` was called minnows until the talk turned, and then it was
   * called "what do you recommend" - and a rail of five of those is five
   * sentences, none of which says which project it is in.
   *
   * The name is the thing you navigate by, so it has to be the thing that does
   * not move. See `aiTitle` for the other one, which is still worth showing
   * where there is room for it.
   */
  title: string
  /**
   * The agent's own name for this conversation, or null before it has picked
   * one. Shown where a second line is free; never in place of the project.
   */
  aiTitle: string | null
  cwd: string
  projectSlug: string
  model: string | null
  /** The effort its newest turn ran at, off its own record; else what it was launched with. */
  effort?: string | null
  /** The PANE's status: its agent's turn and the work it started (core/cardStatus paneStatus). */
  status: SessionStatus
  needsReason: NeedsReason | null
  /**
   * When main last changed `status` or `needsReason` (Pane.statusSince, set on
   * the status tick where the change is made). The party list's NEEDS YOU
   * counts WAITING from it. Absent on a demo pane that does not say.
   */
  statusSince?: number | null
  /**
   * Its agent's own status, before its work was counted: WORKING while the
   * turn runs. The card's tooltip says "Turn finished" when this is not
   * WORKING and `status` is. Absent on a demo pane.
   */
  agentStatus?: SessionStatus
  /**
   * What main counted as still running for it, from the quest revision this
   * snapshot publishes (main/revision): the same mercWork the window runs on
   * the same lists. The HUD's MERCS in main.
   */
  work?: MercWork
  /**
   * The first full read of this pane's quest history (helpers, background
   * shells, Codex jobs) is still going: the log says READING HISTORY and its
   * counts say RECORDED, so an incomplete log is never read as complete.
   */
  readingHistory?: boolean
  /** With readingHistory: one of its conversations was on disk before harNES first looked. False: there is no history to read, and the log does not say so. */
  hasPast?: boolean
  context: ContextHp | null
  mercs: Mercenary[]
  /**
   * The one line that says what this pane is doing, off its own screen.
   *
   * The rail could say WORKING and never what the work was, so finding out
   * meant switching to the pane - the exact cost the rail exists to remove.
   * Null when the screen has nothing on it worth carrying. See core/status
   * peekLine for why this is never simply the last line.
   */
  peek: string | null
  /** Its last turn's timing, when its timer line was the newest thing on screen: "worked 51s · done 12:04 PM". See core/status peekTimer. */
  peekTimer?: string | null
  /**
   * Another console is working in this same directory.
   *
   * Two agents editing one tree is the first failure of running several at
   * once, and harNES has always known every pane's directory without ever
   * saying so. A mark on the card is the whole feature: it does not stop you,
   * because sometimes it is what you meant.
   */
  contested: boolean
  /**
   * MORE ACCESS THAN THE AGENT'S DEFAULT, as its own session record shows it:
   * `word` for the card ("NO PROMPTS", "NO SANDBOX"), `text` for its tooltip.
   * Absent when the record shows nothing elevated, has not said yet, or might
   * not be this pane's (two Codex panes in one folder). See core/startFlags.
   */
  access?: { word: string; text: string } | null
  /**
   * The cartridge said SEPARATE COPY and the copy could not be made, so this
   * pane opened in the shared folder instead (main/worktree never refuses a
   * launch). The stage header says so; absent means nothing went wrong, or no
   * copy was asked for. This launch only: a restored pane is not told again.
   */
  copyFailed?: boolean
  /**
   * PINNED TO THE TOP OF THE RAIL - the messaging-app sense of the word, which is
   * the one the user means. Pinned sessions sort above unpinned ones and hold
   * their own manual order inside that block.
   *
   * NOT the same as `StageState.pinned` in core/stage.ts, which is about panes
   * being visible on the stage. That one is called SPLIT in the interface.
   */
  railPinned: boolean
  /**
   * THE NAME YOU GAVE IT, or null. Two consoles on one project wear the same
   * title, the same class and often the same status, and the agent's own
   * title for each moves as the talk turns - so neither tells you which one
   * is the release fix. This one does, because you wrote it, and it stays
   * put until you change it. Shown beside the project, never in place of it.
   */
  label?: string | null
  /**
   * WHEN YOU LAST PRESSED ENTER INTO IT, or null if this app has no record.
   * Your clock, not the agent's: a pane whose agent is still printing and
   * whose last word from you was three weeks ago is one you have let go of,
   * and that is the thing the age on the card and the `>7d` filter answer.
   * See core/stage engagementAt for how a duo shares one.
   */
  lastPromptAt?: number | null
  /**
   * When its agent last did something that counts: a new turn on the record, or a
   * subagent starting or finishing. The second clock. `lastPromptAt` says what you
   * have let go of, this says whether anything is happening. A resume replaying
   * old output does not move it.
   */
  lastActivityAt?: number | null
  /** Its branch, when that tells it apart from another pane on this project. */
  branch?: string | null
  /** Config dir backing this pane's auth profile. */
  configDir: string | null
  /**
   * Restored but not started: the card is drawn from the transcript, and the
   * process starts when the pane is opened. See core/standby. Absent means
   * running, so a demo pane or an older snapshot reads as it always did.
   */
  standby?: boolean
  /**
   * The auth profile's name, for the card. Null is the shared global login -
   * every null-account pane reads ONE keychain entry, so `/login` in any of
   * them re-logs all of them. The card says which panes share, because that is
   * invisible from inside the terminal until it bites.
   */
  account?: string | null
  /**
   * Which agent this session runs.
   *
   * On the SNAPSHOT because the interface has to ask the registry what this
   * agent can do - whether it hires subagents, most of all. Without it the quest
   * log told every Codex user "no mercenaries hired" for ever, which reads as a
   * fault rather than as a fact about the agent.
   */
  agentId: string
  /**
   * The class this session was loaded as, or null to derive it from the model.
   *
   * Chosen ONCE, at load, and carried on the pane from then on - so changing
   * the setting composes the next member of the party rather than re-skinning
   * the ones already in it.
   */
  archetype: Archetype | null
  /**
   * RANDOM mode's pick for this pane, made once when it was created (see core/
   * archetypes pickRosterClass) and kept across restarts. Only drawn while the
   * party is in RANDOM mode and the class is still allowed; null for panes made
   * before this existed, which keep their derived class.
   */
  randomClass?: Archetype | null
  /**
   * The model this pane STARTED on: its launch model, or the first one its
   * session reported when it was launched on AUTO (core/runsOn originalModel).
   * BY MODEL draws the class from this, so the class never swaps mid-session,
   * and the card's model chip is outlined when `model` has moved off it.
   * Null until anything is known.
   */
  originalModel?: string | null
  /**
   * WHAT IT WAS LAUNCHED ON, before its session has said: the model it was
   * started with, or - started on AUTO - the agent's own default (Codex's
   * config.toml, else the model Codex marks as its default). The card's model
   * chip shows this until a turn reports `model`, so a new pane has a chip from
   * the moment it exists (live test 2026-12-04, issue 5). Never shown in place
   * of a reported model, and never counted as the original: a guess does not
   * get to say the pane was switched.
   */
  launchModel?: string | null
}

/**
 * What a pane has to be launched able to do, saved with it so it comes back the
 * same way whether or not the feature that asked is still installed: a reviewer
 * stays read-only after the feature that made it one is gone. Names, not flags: each adapter says what
 * a capability means to its agent, so nothing executable lives in layout.json.
 */
export interface PaneCaps {
  /** It may read the tree but not change it. */
  readOnly?: boolean
  /** Messages from outside the pane reach it. See agents/types inbox. */
  acceptInbound?: boolean
  /** Working in another pane's folder, so opening it is not a load. See loadEffects. */
  guest?: boolean
}

/** The global counter strip. Every count spans ALL sessions. */
export interface Hud {
  party: number
  /** Mercs at work now: running Claude subagents. The window adds features' (Codex jobs). */
  mercs: number
  alert: number
}

/** A project on the world map. */
export interface World {
  projectSlug: string
  name: string
  path: string
  levels: WorldLevel[]
  /** Levels withheld by the per-world cap; rendered as "+n more". */
  overflow: number
}

export interface WorldLevel {
  sessionId: string
  label: string
  /** Its pane's P-number, when live. */
  slot?: number
  status: SessionStatus
  /** True when this session is live in the party right now. */
  live: boolean
  /** Its pane is on STANDBY: open, and nothing runs in it. */
  standby?: boolean
  mercs: number
  /** Last write, for newest-first ordering. */
  lastUsedMs: number
}

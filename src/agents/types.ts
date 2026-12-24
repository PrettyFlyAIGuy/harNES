/**
 * THE AGENT CONTRACT.
 *
 * harNES watches a coding agent run in a terminal. Everything above this file -
 * the rail, the stage, the quest log, the gauges - is written against the
 * READING below and knows nothing about who produced it. Everything that knows
 * about a particular agent lives in one file beside this one.
 *
 * That boundary is the point. Adding an agent should mean writing one module and
 * registering it, not touching the app; and a fork that adds an agent should
 * never have to merge changes to the interface it plugs into.
 *
 * WHAT AN ADAPTER OWES, at minimum, is nothing. Every field of a reading is
 * optional and a missing one blanks its gauge rather than breaking a pane - a
 * pane with no telemetry is still a terminal you can work in, which is exactly
 * what a brand-new adapter should be before its author has worked out where its
 * agent keeps anything.
 */

import type { Mercenary, PaneCaps } from '@shared/types'
import type { StartRules } from '@core/startCommand'
import type { AccessReading } from '@core/startFlags'

/**
 * How harNES learns which session on disk belongs to a pane.
 *
 * `assign` - the agent lets us name the session before it starts (Claude Code
 *   takes --session-id), so the mapping is exact and free.
 * `discover` - it does not, so the adapter has to find the record afterwards by
 *   working directory and start time. Less exact: two panes opened on the same
 *   directory in the same second can be confused. That is a real limitation and
 *   it belongs in the contract rather than hidden in an implementation.
 */
export type SessionIdentity = 'assign' | 'discover'

export interface LaunchSpec {
  /** The binary. Resolved on PATH, like any shell would. */
  command: string
  args: string[]
}

export interface LaunchOptions {
  /** The session id harNES generated. Only meaningful when identity is 'assign'. */
  sessionId: string
  /** Continue an existing session rather than starting one. */
  resume: boolean
  /** The model the user picked in CONFIG, or null for the agent's own default. */
  model: string | null
  /**
   * How hard the model thinks - `high`, `max`, ... - or null/absent for the
   * agent's own default. Chosen when a partner is summoned; the names come
   * from the agent itself (see core/models), so the adapter only spells the
   * flag.
   */
  effort?: string | null
  /**
   * For an agent that names its own sessions: the one to open again, by the name
   * its record gives it (`onlyConversation`). Absent: a new one.
   */
  reopen?: string | null
}

/** Reads a session record one line at a time. See AgentAdapter.reader. */
export interface RecordReader {
  feed(line: string): void
  reading(): AgentReading
}

export interface AgentReading {
  title?: string | null
  model?: string | null
  /** The effort the newest turn ran at, as the agent recorded it. */
  effort?: string | null
  /** Tokens consumed, against `contextWindow`. */
  contextUsed?: number | null
  contextWindow?: number | null
  /** True when the figure is estimated rather than reported by the agent. */
  contextInferred?: boolean
  /** Turns finished this session - the HUD's TASKS total. */
  tasksCompleted?: number
  mercs?: Mercenary[]
  /**
   * WHERE THE NEWEST TURN STANDS, for the Summons relay, which forwards a reply
   * the moment a turn ends and must never forward one that has not.
   *
   * `stopReason` is `end_turn` once the newest turn has finished, null while
   * one is running, and anything else when it stopped without finishing (an
   * interrupt). `lastTurnId` names that turn. An adapter that reports neither
   * is taken to have finished a turn whenever its count moves - coarse, and
   * wrong mid-turn for any agent that records a turn before it ends.
   */
  stopReason?: string | null
  lastTurnId?: string | null
  /**
   * The permission mode the session is running under, as the agent recorded
   * it, or null before it has said (Codex says so at its first turn). See
   * core/startFlags.
   */
  access?: AccessReading | null
  /** When the record said so; null when it has no time for it (Claude: see `turn`). */
  accessAt?: number | null
}

/**
 * The only filesystem an adapter is allowed to see.
 *
 * INJECTED, not imported. An adapter that reaches for node:fs cannot be loaded
 * by the renderer - which needs the registry to render the agent picker - and
 * cannot be unit-tested without a real disk. A four-method port fixes both: the
 * modules stay pure, the menu can import them, and `locate` gets tested against
 * a directory tree written in a test file.
 *
 * It is deliberately tiny. An adapter that needs more than this is doing
 * something harNES should probably be doing for it.
 */
export interface FileSystemPort {
  /** Entries of a directory, or [] if it cannot be read. Never throws. */
  list(dir: string): Array<{ name: string; isDir: boolean }>
  /** Modification time in epoch ms, or null. Never throws. */
  mtime(file: string): number | null
  /** The first `bytes` of a file as UTF-8, or null. Never throws. */
  head(file: string, bytes: number): string | null
  /** Join path segments, so an adapter never has to know the separator. */
  join(...parts: string[]): string
  /** The user's home directory. */
  home(): string
  codexHome?(): string | undefined
}

export interface LocateContext {
  /** The pane's working directory. */
  cwd: string
  /** Its real path, symlinks followed, in composed Unicode: what an agent usually records. */
  realCwd?: string
  /** The session id harNES assigned, for adapters that could use it. */
  sessionId: string
  /** When the pane was loaded - the lower bound for a discovered record. */
  startedAt: number
  /** The agent's config dir, when harNES manages one for this pane. */
  configDir: string | null
}

/** One chat's record, as its first line states it. */
export interface ChatHead {
  /** The agent's own name for the chat. */
  id: string | null
  cwd: string
  /** When the chat began: with the terminal, or at a new chat inside it. */
  beganAt: number | null
}

/**
 * WHERE AN AGENT THAT NAMES ITS OWN CHATS KEEPS THEM, so harNES can tell whose
 * each one is (main/agentChats, core/chatOwner). An adapter without this is
 * asked `locate` instead.
 */
export interface ChatFinder {
  /** Every record under the agent's folder, newest written first. Walks it all: asked seldom. */
  all(fs: FileSystemPort): string[]
  /** The folder a chat begun at this moment is filed in. */
  dayDir(fs: FileSystemPort, at: number): string
  isRecord(name: string): boolean
  /** The id a record's name carries, and when that chat began. */
  idOf(file: string): { id: string; beganAt: number | null } | null
  /** A record's first line: a terminal's own chat, `not-one` (a subagent's, an exec job's, an editor's), or `partial`: not written whole yet. */
  head(text: string): ChatHead | 'not-one' | 'partial'
  headBytes: number
  /** The folder of the lock files a running chat is held by, one per chat. */
  lockDir(fs: FileSystemPort): string
  /** The chat a lock file is for; null for any other file there. */
  lockId(name: string): string | null
  /** The program that holds them, and how its shared server's command line reads. */
  command: string
  server: RegExp
}

export interface AgentAdapter {
  /** Stable id. Persisted in layouts, so treat it as a public name. */
  id: string
  /** What the interface calls it. */
  label: string
  identity: SessionIdentity

  launch(opts: LaunchOptions): LaunchSpec

  /**
   * Absolute path of this pane's session record, or null if it has not appeared
   * yet. Called repeatedly, so it must be cheap and must tolerate absence - a
   * record usually does not exist until the agent has done something.
   */
  locate(ctx: LocateContext, fs: FileSystemPort): string | null

  /** See ChatFinder. */
  chats?: ChatFinder

  /**
   * The one conversation that can be this pane's, by the name `launch({ reopen })`
   * takes: null unless exactly ONE terminal record of its folder was written
   * since it began. The other could be an open pane's, a closed one's or another
   * terminal app's, and opening somebody else's chat is worse than a new one.
   */
  onlyConversation?(ctx: LocateContext, fs: FileSystemPort): string | null

  /**
   * Turn a session record into a reading. Given the file's TEXT rather than its
   * path so the parsing is pure and testable without a filesystem.
   */
  parse(text: string): AgentReading

  /**
   * Optional, for an agent whose record only ever grows, one JSON object a line.
   * The host then hands over only the lines it has not seen, so a long record costs
   * what was added to it instead of the whole file each time. The reader must end up
   * where `parse` would have.
   */
  reader?(): RecordReader

  /** Whether the adapter can display recorded subagent activity. */
  hiresSubagents: boolean

  /**
   * Whether this agent opens a picture itself when its PATH is pasted.
   *
   * It is what a terminal does with a file dragged onto it, and an agent that
   * takes pictures answers with `[Image #1]` in its prompt. False: the path is
   * typed as text, for the agent to read as any other file. See core/attach.
   */
  attachesPictures: boolean

  /**
   * Model names this agent can be asked for, offered in CONFIG. Empty means
   * "whatever the agent defaults to", and harNES passes no model flag.
   */
  models: string[]

  /*
   * SUMMONS. Everything below is OPTIONAL, and an adapter that declares none
   * of it still works in a party: harNES types into its PTY, reads nothing
   * back, and the pane is a member that only the user can hear from. The three
   * capabilities are DATA, not I/O - an adapter says how to reach its agent and
   * main does the reaching - so they can be unit-tested and the renderer can
   * still import the registry.
   */

  /**
   * How to post a message into this pane from outside, or null to type it.
   *
   * Claude Code listens on a per-session Unix socket; Codex takes a queued
   * message on a thread through its app-server daemon. The returned value is
   * the exact bytes or the exact command, so the encoding lives in one place.
   */
  inbox?(ctx: InboxContext, text: string): Inbox | null

  /**
   * The agent's last reply, from the text of its session record - what the
   * relay forwards to the partner when a turn ends. Null when there is none.
   */
  lastMessage?(text: string): string | null

  /**
   * The flags that give this agent these capabilities. Empty for none: an
   * ordinary pane launches exactly as `launch` says.
   */
  capabilityArgs?(caps: PaneCaps): string[]
  /**
   * What `readOnly` really gets you from this agent, for the SUMMON window: a
   * few capitals, and a sentence. Said by the adapter because only it knows
   * whether that is a sandbox or a few tools taken away.
   */
  readOnlyWords?: { label: string; detail: string }
  /**
   * Its START row in CONFIG (core/startCommand): the flags harNES decides on
   * its command line, and the ones that turn permission prompts off. Absent:
   * the agent has no START row and always starts as `launch` says.
   */
  start?: StartRules

  /**
   * Something to run BEFORE a pane with these capabilities launches - Codex's
   * shared daemon, without which the TUI embeds its own server and cannot be
   * addressed.
   */
  capabilityPrelaunch?(caps: PaneCaps): LaunchSpec | null
}

/** What main knows about a pane when it wants to reach the agent inside it. */
export interface InboxContext {
  /** The PTY's process id. When harNES launched the agent directly, this IS the agent's pid. */
  pid: number | null
  /** The record's own id: assigned (Claude) or discovered (Codex). */
  sessionId: string | null
  cwd: string
  /** The head of the located session record, for agents whose thread id lives inside it. */
  recordHead: string | null
}

/**
 * A way in. `socket` writes the lines to a Unix socket and closes; `exec` runs
 * a command and treats exit 0 as delivered. Main falls back to the PTY when an
 * adapter returns null or the attempt fails.
 */
export type Inbox =
  | { kind: 'socket'; path: string; lines: string[] }
  | { kind: 'exec'; command: string; args: string[] }

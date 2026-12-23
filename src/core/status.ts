/**
 * Session status - working / idle / needs-you: the app's core signal.
 *
 * "Working" comes from PTY output TIMING, not from scraping strings: a busy claude
 * repaints its spinner several times a second, and that rhythm is the signal. The
 * one place we look at buffer content is the waiting check, which is double-gated.
 *
 * Everything here takes an explicit `now`, so tests drive it with a fake clock and
 * nothing reads the wall clock behind your back.
 */

import { GAP } from './gap'
import { framedBox } from './promptFrame'
import type { NeedsReason, SessionStatus } from '@shared/types'

/**
 * EVERY STATUS AND EVERY REASON, as values, so a test can walk them all. The
 * two checks below fail to compile if a member is added to either type and not
 * here, which is what keeps the VIEW menu's rows honest (core/railView).
 */
export const SESSION_STATUSES = ['working', 'idle', 'needs-you'] as const satisfies readonly SessionStatus[]
export const NEEDS_REASONS = ['asked', 'failed', 'done'] as const satisfies readonly NeedsReason[]
type Missing<T, L extends readonly unknown[]> = Exclude<T, L[number]>
const _allStatuses: [Missing<SessionStatus, typeof SESSION_STATUSES>] extends [never] ? true : never = true
const _allReasons: [Missing<NeedsReason, typeof NEEDS_REASONS>] extends [never] ? true : never = true
void _allStatuses
void _allReasons

/**
 * The words a status can print, card or stage. A union, not `string`, so a new
 * word is a type change every reader of it has to answer - the VIEW menu's
 * rows among them (core/railView RailBucket).
 */
export type StatusWord = 'WORKING' | 'IDLE' | 'HELP' | 'FAILED' | 'DONE'

export interface StatusConfig {
  /** No output for this long means the turn is over. */
  quietMs: number
  /** Output must keep arriving this long before it counts as work, to kill flicker. */
  streakMs: number
}

export const DEFAULT_STATUS_CONFIG: StatusConfig = {
  quietMs: 3_000,
  streakMs: 800,
}

/**
 * How long a pane must sit on a prompt-shaped screen, SILENT, before harNES will
 * claim it is blocked on a human.
 *
 * Claude Code prints things that look like questions and then answers them
 * itself. Without a dwell, every one of those flickered the rail to HELP
 * and back, which is worse than no signal at all: an alert that retracts itself
 * teaches you to ignore alerts.
 *
 * Five seconds is deliberately longer than `quietMs` (3s, "the turn is over").
 * The turn ending is not the same claim as a human being needed, and the second
 * claim has to be more expensive to make than the first.
 */
export const DEFAULT_BLOCK_DWELL_MS = 5_000

/**
 * Confirms a pane is REALLY waiting on a person.
 *
 * The rule is one line: looking blocked is not being blocked, and OUTPUT IS THE
 * DISPROOF. A pane that resumes printing was never waiting on you, whatever its
 * screen looked like a moment ago, so any output resets the clock and the claim
 * has to be earned again from zero.
 *
 * One gate per pane, fed once per poll. Transient by design and never persisted -
 * a stamp surviving a restart would greet you with an alert about a conversation
 * that ended yesterday.
 */
export class BlockedGate {
  private since: number | null = null
  private confirmed = false

  constructor(private readonly dwellMs: number = DEFAULT_BLOCK_DWELL_MS) {}

  /**
   * @param looksWaiting the screen scan says this is a prompt (and the pane is not working)
   * @param quiet no output for long enough that the turn is over
   * @returns whether the pane is confirmed blocked on a human
   *
   * EARNING THE CLAIM AND KEEPING IT ARE DIFFERENT TESTS. Before it is
   * confirmed, any output resets the dwell - that is the disproof. After it is
   * confirmed, only the prompt going away (or real work, which the caller folds
   * into `looksWaiting`) retracts it. A pane sat on a question gets a stray blip
   * of output now and then that is too short to be work; letting that retract
   * the claim dropped a real ASKED to DONE and re-notified about the same
   * question seconds later - about once an hour, per waiting pane.
   */
  observe(looksWaiting: boolean, quiet: boolean, now: number): boolean {
    if (!looksWaiting) {
      this.since = null
      this.confirmed = false
      return false
    }
    if (this.confirmed) return true
    if (!quiet) {
      this.since = null
      return false
    }
    if (this.since === null) this.since = now
    this.confirmed = now - this.since >= this.dwellMs
    return this.confirmed
  }

  /** When the current candidate block began, for diagnostics. Null when not pending. */
  get pendingSince(): number | null {
    return this.since
  }

  reset(): void {
    this.since = null
    this.confirmed = false
  }
}

/**
 * How long WORKING is held after the output that earned it stops counting.
 *
 * An agent mid-turn goes silent for three to six seconds at a time - waiting on
 * a tool, a slow API reply - and `quietMs` alone called each of those gaps the
 * end of the turn. Logs showed hundreds of IDLE spells under three seconds
 * long, each sandwiched between two WORKINGs: the rail flipping on a pane that
 * never stopped. Holding the word bridges the gap; a question or a failure
 * still shows at once, because those outrank work in `triage`.
 */
export const DEFAULT_WORK_HOLD_MS = 3_000

/** Keeps a pane WORKING through a short gap in the evidence. One per pane. */
export class WorkHold {
  private lastAt: number | null = null

  constructor(private readonly holdMs: number = DEFAULT_WORK_HOLD_MS) {}

  observe(working: boolean, now: number): boolean {
    if (working) {
      this.lastAt = now
      return true
    }
    return this.lastAt !== null && now - this.lastAt < this.holdMs
  }

  reset(): void {
    this.lastAt = null
  }
}

/**
 * Phrases that mark a prompt as a DECISION rather than incidental numbered output.
 * Half of the double gate; on their own these appear in ordinary prose all the time.
 */
const DECISION_PHRASES = [
  'do you want',
  'would you like',
  'select an option',
  'choose an option',
  'how would you like',
  'proceed?',
  'continue?',
  // Seen on the real folder-trust prompt, which the first cut of this list missed.
  'do you trust',
  'trust this folder',
  // The strongest signal of all: a prompt that is explicitly waiting on a keypress.
  'enter to confirm',
  'esc to cancel',
  // Codex's spelling of it, on its trust and update menus - which read as IDLE
  // without it, because nothing else on them is a question.
  'press enter to continue',
  // Claude Code's sign-in, which prints no key hint at all.
  'select login method',
]

/**
 * The other half of the gate: a numbered-option list with a selection caret.
 * Claude Code uses more than one caret glyph depending on the prompt, so all of
 * them count - keying on a single glyph missed the folder-trust prompt entirely.
 */
/**
 * A selectable option line.
 *
 * TWO SHAPES, because Claude Code ships both. The numbered form (`> 1. Yes`) needs
 * its number: a bare `>` is a shell prompt, a markdown quote and an arrow in
 * ordinary prose, so on its own it means nothing. The TUI cursor glyphs are the
 * opposite - `❯ No, exit` carries no number at all, and those glyphs effectively
 * never appear outside a cursor, so any option text after one is signal.
 *
 * Missing the second shape is what made the real folder-trust prompt read as IDLE:
 * the decision phrases below were updated for it and this line was not, so the
 * double gate could never close and a pane blocked on a question looked asleep.
 */
const OPTION_MARKER = /(?:[❯›▶]\s*\S)|(?:>\s*\d+[.)])/

/**
 * Strip ANSI escape sequences.
 *
 * The buffer scan reads RAW PTY output, where a rendered line like `> 1. Yes` is
 * actually `\x1b[38;5;5m>\x1b[0m 1. Yes` - colour codes sit between every glyph.
 * Any pattern written against what you SEE on screen fails against that unless the
 * codes come out first. This cost a real miss on the folder-trust prompt.
 */
export function stripAnsi(text: string): string {
  if (typeof text !== 'string') return ''
  return (
    text
      // CSI / SGR sequences: colours, cursor moves, erases.
      .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
      // OSC sequences (window titles, hyperlinks), terminated by BEL or ST.
      .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
      // Remaining two-character escapes.
      .replace(/\u001b[@-Z\\-_]/g, '')
  )
}

/**
 * Does the visible buffer show claude waiting on a decision?
 *
 * Double-gated deliberately. A numbered list alone is just output; a question alone
 * is just prose. Only both together mean the pane is blocked on you.
 */
export function looksWaiting(buffer: string | null | undefined): boolean {
  if (typeof buffer !== 'string' || buffer.length === 0) return false
  // The same screen has the same answer. Every quiet pane is asked about several times a second.
  const known = looked.get(buffer)
  if (known !== undefined) return known
  const waiting = readsWaiting(buffer)
  if (looked.size >= LOOKED_MAX) looked.delete(looked.keys().next().value!)
  looked.set(buffer, waiting)
  return waiting
}
/** The last screens looked at, oldest first: more than a full board has panes. */
const LOOKED_MAX = 100
const looked = new Map<string, boolean>()

function readsWaiting(buffer: string): boolean {
  const clean = stripAnsi(buffer)
  // A choice waiting for a key, even where the pane is too low to show which one is on.
  if (menuOpen(buffer)) return true
  if (!OPTION_MARKER.test(clean)) return false
  // JOINED, because a narrow pane breaks a phrase anywhere between its words.
  const haystack = oneLine(clean).toLowerCase()
  return DECISION_PHRASES.some((p) => haystack.includes(p))
}

/** The words of these lines as one, without where they were broken or the bar beside a quoted path. */
const oneLine = (s: string): string =>
  // A single space is left alone: that is most of a screen, and this runs on every new one.
  (s.includes('│') ? s.replace(/\n\s*│/g, '\n') : s).replace(/\s{2,}|[^\S ]/g, ' ')

/** How far up a question can reach in a pane of a few columns. */
const LIVE_LINES = 60

/**
 * THE END OF A SCREEN WITH NO PROMPT BOX ON IT, as lines and as one line of
 * words; null while the agent's box is in sight. What stands at the bottom then
 * is a question, a start, or output: never a reply above an empty prompt, whose
 * words must not be taken for a question.
 */
export function liveEnd(screen: string): { lines: string[]; text: string } | null {
  if (framedBox(screen)) return null
  const lines = stripAnsi(screen).split('\n').filter((l) => l.trim()).slice(-LIVE_LINES)
  return { lines, text: oneLine(lines.join('\n')) }
}

/**
 * A hint that the screen is waiting for a KEYPRESS, not for a message. Composers
 * never print these; every menu seen in Claude Code and Codex does.
 */
const KEYPRESS_HINT = /enter to confirm|esc to cancel|press enter to continue|enter to select/i
/** The same and the rest of them, where nothing else can be at the bottom: with no prompt box in sight. */
const KEYPRESS_LINE = /enter to (?:confirm|continue|select)|esc to cancel|enter continue · esc|[↑↓]\/?[↑↓] to navigate|tab to amend/i

/** How far from the bottom a menu can sit and still be the thing on screen. */
const MENU_TAIL_LINES = 8

/**
 * Is a MENU open - a list waiting for a keypress - at the bottom of the screen?
 *
 * Stricter than looksWaiting on purpose, because it answers a different
 * question. looksWaiting asks "is this pane waiting on you", and an idle
 * composer after "would you like me to…?" arguably is. menuOpen asks "would
 * typing a message and pressing Enter answer a menu instead of sending it" -
 * and at a composer it would not, so a question in the last reply must not
 * count. Only an option caret AND a keypress hint, both in the last few lines,
 * mean a menu is up.
 *
 * OR THE HINT ALONE, WITH NO PROMPT BOX IN SIGHT. Recorded with both agents at 100,
 * 54, 31 and 18 columns (test/fixtures/questions.json): in a narrow pane the hint
 * is broken over lines, the options push the caret far up, and Claude Code
 * scrolls it out of its own question. A missed one is worse than an odd one.
 */
export function menuOpen(screen: string | null | undefined): boolean {
  if (typeof screen !== 'string' || screen.length === 0) return false
  const tail = stripAnsi(screen)
    .split('\n')
    .filter((l) => l.trim())
    .slice(-MENU_TAIL_LINES)
    .join('\n')
  if (KEYPRESS_HINT.test(tail) && OPTION_MARKER.test(tail)) return true
  const end = liveEnd(screen)
  return end !== null && KEYPRESS_LINE.test(oneLine(end.lines.slice(-MENU_TAIL_LINES).join('\n')))
}

/**
 * Errors worth surfacing as needs-you("failed"). Deliberately narrow, and only for
 * a pane with no record to ask: an idle agent has "permission denied" on its screen
 * from a command that failed an hour ago (core/turnFailure).
 */
const ERROR_PATTERNS = [
  /\bcommand not found\b/i,
  /\bpermission denied\b/i,
  /^\s*error:/im,
  /\bfatal:/i,
  /\bEADDRINUSE\b/,
]

/**
 * Lines that CARRY an error but do not mean the session failed.
 *
 * Claude Code reports a failed hook by printing the hook's own stderr - so a
 * SessionStart hook that cannot find `node` puts "command not found" on screen
 * of a session that is otherwise perfectly alive, and leaves it there for as
 * long as the banner is on screen. The rail read that as FAILED
 * from the first second of a brand-new console.
 *
 * The tell is Claude Code's own word for it: NON-BLOCKING. It has already
 * decided the failure does not stop the session, and harNES second-guessing
 * that produces an alert about something the user cannot act on - which is the
 * expensive kind of false positive, because it teaches you to ignore the rail.
 */
const BENIGN_LINE = /non-blocking/i

export function looksErrored(buffer: string | null | undefined): boolean {
  if (typeof buffer !== 'string' || buffer.length === 0) return false
  const clean = stripAnsi(buffer)
    .split('\n')
    .filter((line) => !BENIGN_LINE.test(line))
    .join('\n')
  return ERROR_PATTERNS.some((re) => re.test(clean))
}

/**
 * Tracks one pane's output rhythm.
 *
 * Feed it every PTY chunk with the time it arrived. Echo of your own keystrokes must
 * be flagged, or typing into an idle pane would make it look busy.
 */
export class OutputRhythm {
  private lastOutputAt: number | null = null
  private streakStartAt: number | null = null

  constructor(private readonly config: StatusConfig = DEFAULT_STATUS_CONFIG) {}

  /** Record a chunk of PTY output. `isEcho` marks the terminal echoing your typing. */
  onOutput(now: number, isEcho = false): void {
    if (isEcho) return
    if (this.lastOutputAt === null || now - this.lastOutputAt > this.config.quietMs) {
      // A fresh burst after silence starts a new streak.
      this.streakStartAt = now
    }
    this.lastOutputAt = now
  }

  /** True while output is still arriving AND has been for long enough to trust. */
  isWorking(now: number): boolean {
    if (this.lastOutputAt === null || this.streakStartAt === null) return false
    if (now - this.lastOutputAt >= this.config.quietMs) return false
    // The streak is how long output actually SPANNED, not how long ago it started.
    // Measuring against `now` would credit silence as work and let a single blip
    // read as busy for the next few seconds - exactly the flicker this rule exists
    // to kill.
    return this.lastOutputAt - this.streakStartAt >= this.config.streakMs
  }

  /** True once the pane has gone quiet for a full turn's worth of silence. */
  isQuiet(now: number): boolean {
    if (this.lastOutputAt === null) return true
    return now - this.lastOutputAt >= this.config.quietMs
  }

  get lastOutput(): number | null {
    return this.lastOutputAt
  }

  reset(): void {
    this.lastOutputAt = null
    this.streakStartAt = null
  }
}

export interface TriageInput {
  /** From `looksWaiting` on the visible buffer. */
  waiting: boolean
  /** From `looksErrored`. */
  errored: boolean
  /** From `OutputRhythm.isWorking`. */
  working: boolean
  /** When this pane last entered its current resting state. */
  stateSince: number | null
  /** When you last had this pane on the stage. */
  seenAt: number | null
}

export interface Triaged {
  status: SessionStatus
  needsReason: NeedsReason | null
}

/**
 * Turn raw signals into the one thing the rail shows.
 *
 * Order matters, most-urgent first: a pane blocked on a question outranks an error,
 * which outranks work still in flight. The subtle case is the last one - a pane that
 * finished while you were looking elsewhere is a pane that needs you, because
 * nobody has read its result yet.
 *
 * `stateSince`/`seenAt` are transient by design and must never be persisted; a cold
 * start with stale stamps would greet you with false "done" alerts.
 */
export function triage(input: TriageInput): Triaged {
  if (input.waiting) return { status: 'needs-you', needsReason: 'asked' }
  if (input.errored) return { status: 'needs-you', needsReason: 'failed' }
  if (input.working) return { status: 'working', needsReason: null }

  const finishedUnseen =
    input.stateSince !== null && (input.seenAt === null || input.stateSince > input.seenAt)
  if (finishedUnseen) return { status: 'needs-you', needsReason: 'done' }

  return { status: 'idle', needsReason: null }
}

/**
 * Keep the seen-stamp current for every pane that is ON SCREEN.
 *
 * A pane you can see cannot have finished "while you looked away", so its stamp
 * advances continuously. Two subtleties, both learned from running the real app:
 *
 *  - Stamping only at birth is not enough: a freshly loaded pane keeps repainting
 *    AFTER it is created, and that repaint ending registers as an unseen turn.
 *  - VISIBLE, not active. A pinned pane is on the stage too; alerting about a pane
 *    the user is looking at is exactly the false positive this exists to prevent.
 */
export function refreshSeen(isVisible: boolean, now: number, seenAt: number | null): number | null {
  return isVisible ? now : seenAt
}

/**
 * The rail's status word, short.
 *
 * The long form spelled "NEEDS YOU · ASKED", which in a narrow rail crowds out the
 * session NAME - and the name is the field you actually navigate by. The prefix
 * was redundant anyway: colour and glyph already say "needs you", so the word
 * only has to say WHICH kind. The stage keeps the long form, where there is room
 * and no competition.
 */
export function statusShort(status: SessionStatus, reason: NeedsReason | null): StatusWord {
  if (status === 'working') return 'WORKING'
  if (status === 'idle') return 'IDLE'
  switch (reason) {
    case 'asked':
      // HELP, not ASKED: what you are being asked for, in one word.
      return 'HELP'
    case 'failed':
      return 'FAILED'
    case 'done':
      return 'DONE'
    default:
      // NO NEEDS YOU. HELP already says "the agent needs you", so a
      // needs-you with no known reason says HELP too. triage and cardStatus never
      // make one; this is the fallback. The word only: the jump, the HELP chip and
      // the banner stay keyed on asked/failed (animation needsIntervention, hud).
      return 'HELP'
  }
}

/**
 * Copy for the stage's status line. Status is triple-encoded: colour + glyph + text.
 *
 * ONE WORD, not two joined by a dot. It read `NEEDS YOU · ASKED` and `IDLE ·
 * ZZZ`, which spends the widest label in the app restating what the colour and
 * the glyph have already said, and separates the restatement from the fact with
 * a punctuation mark doing the work a space should do. HELP is the fact.
 */
export function statusLabel(status: SessionStatus, reason: NeedsReason | null): StatusWord {
  if (status === 'working') return 'WORKING'
  if (status === 'idle') return 'IDLE'
  switch (reason) {
    case 'asked':
      // HELP, not ASKED: what you are being asked for, in one word.
      return 'HELP'
    case 'failed':
      return 'FAILED'
    case 'done':
      return 'DONE'
    default:
      // NO NEEDS YOU. HELP already says "the agent needs you", so a
      // needs-you with no known reason says HELP too. triage and cardStatus never
      // make one; this is the fallback. The word only: the jump, the HELP chip and
      // the banner stay keyed on asked/failed (animation needsIntervention, hud).
      return 'HELP'
  }
}

/** The glyph half of the triple encoding, so colour is never load-bearing alone. */
export function statusGlyph(status: SessionStatus): string {
  switch (status) {
    case 'working':
      return '▶'
    case 'idle':
      return 'z'
    case 'needs-you':
      return '!'
  }
}

/**
 * A pane's full status, assembled.
 *
 * `stateSince` is advanced by the caller whenever the resting state changes; this
 * function only reads it.
 */
/**
 * The region of the screen we read evidence from.
 *
 * ANCHORED ON THE MARKER, not on a line count. A fixed tail was the first cut
 * and it cannot keep its promise: whether an animation falls inside the window
 * depends on how many lines happen to sit between the banner and the question,
 * which is a property of the agent's layout and not of anything we control.
 *
 * So when a choice marker is on screen the evidence is the block it starts -
 * from the first marked option to the end. Anything repainting ABOVE the
 * question is then excluded however far above it sits. With no marker there is
 * no question to be stable about, and the last few lines are the best available
 * proxy for "has anything happened".
 *
 * Blank lines are dropped first, so a pane that pads its output with whitespace
 * cannot push the evidence out of view.
 */
export function evidenceTail(buffer: string | null, lines = 12): string {
  if (!buffer) return ''
  const kept = buffer.split('\n').map((l) => l.trimEnd()).filter((l) => l.length > 0)
  const marked = kept.findIndex((l) => OPTION_MARKER.test(l))
  if (marked >= 0) return kept.slice(marked).join('\n')
  return kept.slice(-lines).join('\n')
}

/** A line that is nothing but a horizontal rule: an edge of an agent's input box. */
const RULE = /^\s*[─━═]{8,}\s*$/

/**
 * The part of the screen the settle tracker watches: the evidence region with
 * the agent's own chrome cut off the bottom.
 *
 * WHAT SITS BELOW THE INPUT BOX IS NOT THE AGENT'S WORK. Claude Code keeps a
 * row of hints under its prompt - "← for agents", "◐ medium · /effort",
 * "Image in clipboard · ctrl+v to paste" - and a status line the user
 * configures, and repaints them on their own clock: a hint rotates, the
 * clipboard is polled, focus comes back. Each repaint is a few small chunks a
 * second or so apart, which is exactly the shape of a streak, and each one
 * changes the last line of the screen, so the plain tail called it work.
 * Panes nobody had typed into for days read WORKING for six seconds whenever
 * the owner looked at them, and a word that moves on its own is a word you
 * stop reading.
 *
 * The input box is the boundary. Its bottom edge is the last rule on screen,
 * its top edge the rule a few lines above that, and the region is what sits
 * above the box - where every spinner, every streamed line and every tool
 * result is drawn. A screen with no such box - Codex, a dialog, a shell -
 * keeps the plain tail, so nothing that worked before works differently.
 */
export function settleRegion(buffer: string | null, lines = 12): string {
  if (!buffer) return ''
  const kept = buffer.split('\n').map((l) => l.trimEnd()).filter((l) => l.length > 0)
  const bottom = lastRule(kept, kept.length - 8, kept.length)
  if (bottom < 0) return evidenceTail(buffer, lines)
  const top = lastRule(kept, bottom - 6, bottom)
  const above = kept.slice(0, top >= 0 ? top : bottom)
  const marked = above.findIndex((l) => OPTION_MARKER.test(l))
  if (marked >= 0) return above.slice(marked).join('\n')
  return above.slice(-lines).join('\n')
}

/** Index of the last rule line in `[from, to)`, or -1. */
function lastRule(lines: string[], from: number, to: number): number {
  for (let i = to - 1; i >= Math.max(0, from); i--) if (RULE.test(lines[i]!)) return i
  return -1
}

/**
 * Whether the part of the screen we READ EVIDENCE FROM is holding still.
 *
 * This exists because "is it working" was answered by asking whether bytes were
 * arriving, and bytes are not work. Codex animates its splash while it sits on a
 * question: output never stops, so the pane reported WORKING forever and a
 * genuine "needs you" was invisible. The assumption underneath was that an agent
 * STOPS PRINTING when it wants you - true of Claude Code, and not a property of
 * terminals.
 *
 * So the test moved from the stream to the screen, and specifically to the
 * region the marker scan already reads. That is the honest place to look: the
 * evidence we are about to trust is exactly the thing that has to be stable. A
 * banner repainting higher up is not evidence of anything, and now it does not
 * count as work either.
 */
export class ScreenSettle {
  private last: string | null = null
  private since: number | null = null
  /** The run of changes nobody caused: when it began, when it last moved, how many. */
  private runStart: number | null = null
  private runLast: number | null = null
  private runChanges = 0
  /** What caused the newest change, or null when nothing we did explains it. */
  private lastCause: ScreenCause | null = null
  private stamps: Record<ScreenCause, number | null> = { typing: null, redraw: null, boot: null, keepalive: null }
  private promptAt: number | null = null

  observe(buffer: string | null, now: number): void {
    const tail = settleRegion(buffer)
    if (tail !== this.last) {
      // The first look at a pane is not a change: there was nothing to change from.
      const first = this.last === null
      this.last = tail
      this.since = now
      if (!first) this.changed(now)
    } else if (this.since === null) {
      this.since = now
    }
  }

  /** True once the evidence region has been unchanged for `ms`. */
  settledFor(now: number, ms: number): boolean {
    if (this.since === null) return false
    return now - this.since >= ms
  }

  /**
   * Something harNES or the user did that makes the screen move: a keystroke,
   * a selection, a resize, a launch. Changes inside that thing's window are
   * put down to it, not to the agent. See ScreenCause.
   */
  caused(cause: ScreenCause, now: number): void {
    this.stamps[cause] = now
  }

  /**
   * A prompt was SENT - Enter into the composer, a spell that submits, a relay.
   * That is the one input that does start work, so for a while afterwards a
   * moving screen is trusted on sight, and the typing that led up to it is no
   * longer an excuse.
   */
  submitted(now: number): void {
    this.promptAt = now
    this.stamps.typing = null
    // A real prompt sent while a keep-alive was answering is real work, and
    // must not be hidden as the keep-alive's.
    this.stamps.keepalive = null
  }

  /** A prompt went in recently enough that the next movement is its answer. */
  trusted(now: number): boolean {
    return this.promptAt !== null && now - this.promptAt <= PROMPT_TRUST_MS
  }

  /**
   * The screen has been moving on its own for long enough to call it work: a
   * run of changes nobody caused, close together, over more than a moment.
   */
  sustained(now: number): boolean {
    if (this.runStart === null || this.runLast === null) return false
    if (now - this.runLast > MOTION_MAX_GAP_MS) return false
    return this.runChanges >= MOTION_MIN_CHANGES && this.runLast - this.runStart >= MOTION_MIN_SPAN_MS
  }

  /** Why a moving screen is not being called work, for the log. */
  get ignoredAs(): StatusWhy {
    return this.lastCause ?? 'brief'
  }

  private changed(now: number): void {
    const cause = this.causeAt(now)
    this.lastCause = cause
    if (cause) {
      // A change we explain breaks the run: whatever moves next has to show it
      // is the agent's doing from scratch.
      this.runStart = null
      this.runLast = null
      this.runChanges = 0
      return
    }
    if (this.runStart === null || this.runLast === null || now - this.runLast > MOTION_MAX_GAP_MS) {
      this.runStart = now
      this.runChanges = 0
    }
    this.runChanges++
    this.runLast = now
  }

  /** The most specific thing that explains a change now. Typing beats a redraw beats a launch. */
  private causeAt(now: number): ScreenCause | null {
    for (const cause of ['typing', 'redraw', 'keepalive', 'boot'] as const) {
      const at = this.stamps[cause]
      if (at !== null && now - at <= CAUSE_WINDOW_MS[cause]) return cause
    }
    return null
  }

  reset(): void {
    this.last = null
    this.since = null
    this.runStart = null
    this.runLast = null
    this.runChanges = 0
    this.lastCause = null
    this.stamps = { typing: null, redraw: null, boot: null, keepalive: null }
    this.promptAt = null
  }
}

/**
 * WHY A SCREEN MOVED WHEN NOBODY ASKED THE AGENT ANYTHING. harNES caused it.
 *
 *  - `typing`: your keystrokes in the composer. The agent draws them, and a
 *    long draft or a slash menu reaches the part of the screen we read, and
 *    a question typed but not sent made the card say WORKING.
 *  - `redraw`: the pane was selected, resized or focused. Claude Code answers
 *    focus by checking the clipboard a second later and, if a picture is
 *    there, showing "Image in clipboard" for exactly eight seconds - which is
 *    why one switch made TWO WORKING blips, eight seconds apart, in the run
 *    log of 2026-11-18. The second blip is the hint going away; it lands
 *    outside this window and is caught by MOTION_* instead.
 *  - `boot`: the process was just launched (a new pane or a wake from
 *    STANDBY), and it paints its banner and the whole resumed conversation.
 *  - `keepalive`: harNES sent the pane a keep-alive (the keep-alive feature), a small
 *    message so the conversation's cache does not expire while the agent
 *    sits idle. The short turn it causes is harNES's doing, not work the
 *    owner asked for: it must not turn the card WORKING, and so its end can
 *    never stamp the pane DONE or notify. Stated by the sender with
 *    `caused('keepalive')` just before it types.
 */
export type ScreenCause = 'typing' | 'redraw' | 'boot' | 'keepalive'

/**
 * How long each cause keeps explaining what moves after it.
 *
 * Typing: two seconds after the last key. The agent's own reaction to a key -
 * a suggestion list, a resized box - comes well inside that, and a pause to
 * think while typing renews it with the next key.
 *
 * Redraw: four seconds, to cover the clipboard hint arriving one second after
 * focus plus however long the clipboard check takes on a loaded machine.
 *
 * Boot: ten seconds. Panes woken from STANDBY on a large board's restart drew text
 * after about 0.7s and kept repainting for one to two seconds more; ten leaves
 * room for a slow machine and is still shorter than any turn worth reporting.
 *
 * Keep-alive: two minutes. The turn is one cached request answered with "ok",
 * normally a few seconds; two minutes covers a slow API on a loaded laptop. A
 * reply that takes longer than that will show as WORKING and then DONE, the one
 * way a keep-alive can still flag a pane. Anything real that starts inside the
 * window (a job's notice waking the agent) is hidden for at most the window's
 * remainder; the owner's own prompt ends the window at once (see submitted).
 */
export const CAUSE_WINDOW_MS: Record<ScreenCause, number> = {
  typing: 2_000,
  redraw: 4_000,
  boot: 10_000,
  keepalive: 120_000,
}

/**
 * After a prompt is sent, how long a moving screen is believed at once. The
 * spinner normally starts within a second; ten allows for a slow API and a
 * loaded laptop without letting a stale Enter vouch for much.
 */
export const PROMPT_TRUST_MS = 10_000

/**
 * WHAT WORK LOOKS LIKE WHEN NOBODY SENT A PROMPT: the screen keeps moving.
 *
 * A working agent repaints the region we read for the whole turn - Claude
 * Code's spinner animates and its counter ticks every second, Codex's
 * "Working (5s)" does the same. A blip changes it once or twice and stops.
 * In a measured run the idle panes were
 * printing bytes almost without pause, so the byte rhythm said "busy" on
 * nearly every tick and the only thing between an idle pane and WORKING was
 * one change of screen. Most WORKING spells lasted under twelve
 * seconds, most of them exactly 5.9s: one change, 3s of unsettled screen,
 * then 3s of WorkHold. Off stage, each one then ended as DONE.
 *
 * So, from idle, the screen must change at least three times, each within
 * 1.5s of the last, over at least 1.2s. A spinner passes in about 1.2s; a
 * reduced-motion spinner, whose only movement is the counter, in about 2s.
 * A pane already WORKING is not asked again, so none of this can end a turn.
 */
export const MOTION_MIN_CHANGES = 3
export const MOTION_MIN_SPAN_MS = 1_200
export const MOTION_MAX_GAP_MS = 1_500

/**
 * What a write into a pane was, for ScreenCause - when it was not an Enter,
 * which the caller treats as a prompt before asking.
 *
 * A focus report is the terminal saying it was selected or left - xterm sends
 * ESC [ I and ESC [ O when the agent asked for them - and that is a redraw.
 * A single key or Esc pressed while a menu is open is an ANSWER: Claude Code
 * takes "1" with no Enter, and the agent goes to work on it. The terminal's
 * answers to the agent's questions are a redraw too. Arrows, mouse reports and
 * everything else are typing.
 */
const FOCUS_REPORTS = /^(?:\u001b\[[IO])+$/
const MENU_ANSWER = /^(?:[0-9A-Za-z]|\u001b)$/

/**
 * THE TERMINAL ANSWERING THE AGENT, NOT A KEY. An agent asks its terminal
 * things (what colour is the background, where is the cursor, what are you),
 * and xterm writes the answers into the pane the same way it writes keys.
 * Claude Code asks at start and again every thirty minutes for as long as it
 * runs (measured 2026-11-19: every pane got a write at the same offset every
 * half hour, all night, with nobody at the keyboard). Read as typing, each one
 * left a "draft" in the box that no send ever cleared, and no keep-alive was
 * ever sent.
 *
 * A write made ONLY of such answers: cursor position (CSI r;c R), device
 * attributes (CSI ? … c, CSI > … c), mode and status reports (CSI … $y, CSI … n),
 * the keyboard-protocol flags (CSI ? n u), window reports (CSI … t), and the
 * OSC and DCS replies (colours, the terminal's name). A key press never has
 * these shapes: a key's CSI u has no `?`, and Shift-F3 (CSI 1;2 R) is the one
 * overlap, which types nothing into a prompt box.
 */
const TERMINAL_REPORTS = new RegExp(
  '^(?:' +
    [
      '\\u001b\\[\\??\\d+;\\d+(?:;\\d+)*R',
      '\\u001b\\[[?>]\\d*(?:;\\d+)*c',
      '\\u001b\\[\\??\\d+(?:;\\d+)*\\$y',
      '\\u001b\\[\\??\\d+(?:;\\d+)*n',
      '\\u001b\\[\\?\\d+u',
      '\\u001b\\[\\d+(?:;\\d+)*t',
      '\\u001b\\]\\d+;[^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)',
      '\\u001bP[^\\u001b]*\\u001b\\\\',
    ].join('|') +
    ')+$',
)

export function isTerminalReport(data: string): boolean {
  return TERMINAL_REPORTS.test(data)
}

export function inputCause(data: string, atMenu = false): ScreenCause | 'answer' {
  if (FOCUS_REPORTS.test(data) || TERMINAL_REPORTS.test(data)) return 'redraw'
  if (atMenu && MENU_ANSWER.test(data)) return 'answer'
  return 'typing'
}

/** Mouse reports, X10 and SGR: the wheel over a pane, never a character in its box. */
const MOUSE_REPORT = /^(?:\u001b\[(?:M[\s\S]{3}|<\d+;\d+;\d+[Mm]))+$/

/** Does what was typed press Return? The line breaks inside a paste do not: a paste of several lines lands in the box, unsent. */
export const pressesReturn = (data: string): boolean => data.replace(/\u001b\[200~[\s\S]*?\u001b\[201~/g, '').includes('\r')

/**
 * WHETHER SOMETHING MAY BE SITTING UNSENT IN A PANE'S PROMPT BOX, after a write
 * from the keyboard: when it started, or null.
 *
 * Anything harNES types into a pane on its own (a keep-alive) would land in the
 * middle of a half-written prompt and send it mangled. The box itself cannot be
 * read reliably, so this errs one way: any key that was not a send counts as a
 * draft until the next send. An arrow counts (up recalls an old prompt into the
 * box); Ctrl-C clears the box in Claude Code, so it ends the draft; focus and
 * mouse reports, and the terminal's answers to the agent's own questions (see
 * TERMINAL_REPORTS), are the terminal talking, not you, and change nothing.
 */
export function composerDraft(data: string, was: number | null, now: number, atMenu = false): number | null {
  if (pressesReturn(data)) return null
  if (data === '\u0003') return null
  if (FOCUS_REPORTS.test(data) || MOUSE_REPORT.test(data) || TERMINAL_REPORTS.test(data)) return was
  // A single key answering a menu is a choice, not text in the box.
  if (atMenu && MENU_ANSWER.test(data)) return was
  return was ?? now
}

/**
 * Why a pane's word is what it is, when bytes and a moving screen were in
 * play. Logged on `pane-status`, so a wrong WORKING in the next run log says
 * which rule let it through.
 *
 *  - `turn`: already WORKING; the old rule applies until the turn ends.
 *  - `prompt`: a prompt was sent moments ago. See PROMPT_TRUST_MS.
 *  - `motion`: the screen kept moving on its own. See MOTION_*.
 *  - `typing`, `redraw`, `boot`, `keepalive`: ignored, harNES caused it. See ScreenCause.
 *  - `brief`: ignored, it moved too little to be work.
 */
export type StatusWhy = 'turn' | 'prompt' | 'motion' | ScreenCause | 'brief'

export interface StatusResult extends Triaged {
  /** `stateSince` as the caller should now store it: moved to `now` if the turn just ended. */
  stateSince: number | null
  /** Why bytes counted as work, or why they did not. Absent when no bytes were in play. */
  why?: StatusWhy
  /**
   * When the agent's own status file overrode the screen on HELP: `suppressed`
   * when the screen said HELP and the file said not waiting, `forced` when the
   * file said waiting on you and the screen had not caught up. Absent otherwise.
   */
  helpOverride?: 'suppressed' | 'forced'
}

export function computeStatus(opts: {
  rhythm: OutputRhythm
  buffer: string | null
  now: number
  stateSince: number | null
  seenAt: number | null
  /** Per-pane dwell gate. Omitted, the old instant behaviour is kept. */
  gate?: BlockedGate
  /** Per-pane screen tracker. Omitted, the old byte-only behaviour is kept. */
  settle?: ScreenSettle
  /** Per-pane work hold. Omitted, WORKING ends the moment the evidence does. */
  hold?: WorkHold
  /** Whether the pane was shown WORKING last time, so the turn's end is seen as it happens. */
  wasWorking?: boolean
  /**
   * The agent's own word on HELP (core/claudePidFile helpVerdict). `help` and
   * `quiet` decide HELP outright; `unknown` or absent keeps the screen's word.
   */
  helpFromAgent?: 'help' | 'quiet' | 'unknown' | null
  /**
   * Whether the newest turn died, by the agent's own record (core/turnFailure).
   * It alone decides FAILED; absent, there is no record to ask and the screen's
   * phrases do.
   */
  failedByRecord?: boolean | undefined
}): StatusResult {
  // BYTES ARE NOT WORK. An agent that repaints a banner while waiting on a
  // question streams output continuously, so the stream alone said WORKING and
  // the pane could never be seen to need anyone. Output must be arriving AND the
  // evidence region must be moving.
  const settled = opts.settle?.settledFor(opts.now, DEFAULT_STATUS_CONFIG.quietMs) ?? false
  const moving = opts.rhythm.isWorking(opts.now) && !settled
  // ...AND, FROM IDLE, SOMETHING HAS TO SAY THE AGENT STARTED. Either a prompt
  // was just sent, or the screen has kept moving on its own long enough to be
  // a spinner rather than a repaint. See MOTION_MIN_CHANGES and ScreenCause.
  // A pane already WORKING keeps the old rule, so a turn ends exactly as
  // before and typing ahead during a turn cannot end it.
  let why: StatusWhy | null = null
  let evidence = moving
  if (moving && opts.settle) {
    if (opts.wasWorking) why = 'turn'
    else if (opts.settle.trusted(opts.now)) why = 'prompt'
    else if (opts.settle.sustained(opts.now)) why = 'motion'
    else {
      why = opts.settle.ignoredAs
      evidence = false
    }
  }
  const working = opts.hold ? opts.hold.observe(evidence, opts.now) : evidence
  // THE TURN ENDS ON THIS TICK, NOT THE NEXT. The stamp used to be written after
  // triage had already read the old one, so every finish went WORKING -> IDLE
  // -> DONE across two ticks: 194 IDLE flashes in one run, on the way to the
  // word that was true all along.
  const stateSince = opts.wasWorking && !working ? opts.now : opts.stateSince
  // A pane still actively printing is not waiting on you, whatever is on screen.
  // The raw evidence, not the held word: the hold bridges gaps in WORK and must
  // never delay a question or a failure, which outrank work anyway.
  const seemsWaiting = !evidence && looksWaiting(opts.buffer)
  // ...and one that has only JUST stopped printing has not proved anything yet.
  // A settled screen counts as quiet for the same reason it counts as not-working.
  const quiet = opts.rhythm.isQuiet(opts.now) || settled
  const screenWaiting = opts.gate ? opts.gate.observe(seemsWaiting, quiet, opts.now) : seemsWaiting
  // THE AGENT'S OWN WORD BEATS THE SCREEN ON HELP. A question in
  // the last reply's prose, under a caret-bearing hint, read as HELP on a pane
  // Claude Code itself said was idle. When its status file is readable, HELP
  // is what it says and nothing else; the screen is the fallback only. The
  // gate still observes the screen, so its diagnostics are unchanged.
  let waiting = screenWaiting
  let helpOverride: StatusResult['helpOverride']
  if (opts.helpFromAgent === 'help') {
    if (!screenWaiting) helpOverride = 'forced'
    waiting = true
  } else if (opts.helpFromAgent === 'quiet') {
    if (screenWaiting) helpOverride = 'suppressed'
    waiting = false
  }
  const triaged = triage({
    waiting,
    errored: !evidence && (opts.failedByRecord ?? looksErrored(opts.buffer)),
    working,
    stateSince,
    seenAt: opts.seenAt,
  })
  const out: StatusResult = why ? { ...triaged, stateSince, why } : { ...triaged, stateSince }
  if (helpOverride) out.helpOverride = helpOverride
  return out
}

/**
 * THE ONE LINE THAT SAYS WHAT A PANE IS DOING, for the card in the rail.
 *
 * The rail could say a pane was WORKING and never what it was working on, so
 * learning that meant switching to it - which is the cost the rail exists to
 * remove. This is the cheapest possible answer: the agent's own most recent
 * line, already on the pane's screen, already in main.
 *
 * NOT THE LAST NON-EMPTY LINE, which is never the answer. The bottom of an
 * agent's screen is its own furniture: a box drawn around an empty prompt and
 * a row of hints under it. Taking the last line would report "? for shortcuts"
 * for ever, on every pane, which is worse than reporting nothing.
 *
 * So the scan looks for what agents actually mark: every Claude Code action
 * begins with a bullet, its results with an elbow, its spinner with an
 * asterisk; Codex uses a bullet too. A marked line is the agent saying "this
 * is what I am doing", and it is the line worth carrying. Only when nothing is
 * marked - a plain shell, an agent that marks nothing - does this fall back to
 * the last line that is neither furniture nor a bare prompt, which for a shell
 * is its prompt, and that is the honest answer for a shell.
 */
/**
 * What an agent uses to mark ITS OWN doing. Prompt glyphs are deliberately
 * absent: `›` and `❯` open a composer waiting for you, so treating them as
 * activity made a fresh Codex pane report its placeholder for ever.
 */
const MARKERS = '●⏺✻✳✶✽*•⎿'
/** Box drawing, and nothing else on the line: a frame, not a fact. */
const FURNITURE = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼╔╗╚╝═║▏▕|+\-_=.·]*$/
/** An agent's own hint row. Short and specific, so it cannot swallow real output. */
const CHROME = [
  '? for shortcuts',
  'for shortcuts',
  'esc to interrupt',
  'ctrl+c to exit',
  'press enter to continue',
  // Placeholder rows: text an agent prints while waiting for you to type,
  // which reads as a sentence and says nothing about what it is doing.
  'ask codex to do anything',
  'try "',
]

export const PEEK_MAX = 72

/**
 * CLAUDE CODE'S OWN TIMER LINE, which says how long the turn took and not what
 * it did: "Churned for 51s · done 12:04 PM", "Sautéed for 2m 3s", "Cogitated
 * for 1h 2m". The verb changes every turn, so it is matched by its shape - one
 * word ending in -ed, " for ", a duration, an optional " · done " and a time -
 * never by a list of words. The card skips it for the agent's last real line,
 * and carries the timing in its tooltip (see peekTimer).
 */
const TIMER = /^(\p{L}[\p{L}'’-]*ed) for ((?:\d+(?:\.\d+)?\s*[hms]\s*)+?)\s*(?:[·•|-]\s*done\s+(.+?))?\s*$/iu

/** The timing in a timer line, as the tooltip says it: "worked 51s · done 12:04 PM". Null for any other line. */
export function timerText(line: string): string | null {
  const m = TIMER.exec(line.trim())
  if (!m) return null
  const took = m[2]!.trim().replace(/\s+/g, ' ')
  return m[3] ? `worked ${took}${GAP}done ${m[3].trim()}` : `worked ${took}`
}

export function peekLine(buffer: string | null | undefined, max = PEEK_MAX): string | null {
  if (typeof buffer !== 'string' || buffer.length === 0) return null
  // A line inside a box carries the frame with it; the frame is not the line.
  const clean = (line: string): string =>
    line.replace(/^[\s│┃║▏▕|]+/, '').replace(/[\s│┃║▏▕|]+$/, '').trim()

  const lines = stripAnsi(buffer)
    .split('\n')
    .map(clean)
    .filter((l) => l.length > 0 && !FURNITURE.test(l))

  const isChrome = (l: string): boolean => {
    const low = l.toLowerCase()
    return CHROME.some((c) => low.startsWith(c) || low === c)
  }
  const trim = (l: string): string => (l.length > max ? `${l.slice(0, max - 1)}…` : l)

  // What the agent MARKED as its own doing, newest first. Its timer line is
  // marked too (✻ Churned for 51s), and says nothing about what it did.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (MARKERS.includes(line[0] ?? '')) {
      const said = line.slice(1).trim()
      // A bare marker is a spinner frame with nothing behind it yet.
      if (said.length > 0 && !isChrome(said) && !timerText(said)) return trim(said)
    }
  }
  // Nothing marked: the last line that is not furniture, not chrome, and not
  // an empty prompt waiting for you.
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    if (isChrome(line)) continue
    if (/^[>$#%❯›]\s*$/.test(line)) continue
    if (timerText(MARKERS.includes(line[0] ?? '') ? line.slice(1) : line)) continue
    return trim(line)
  }
  return null
}

/**
 * HOW LONG THE LAST TURN TOOK, when the newest thing on screen is the agent's
 * timer line ("worked 51s · done 12:04 PM"), for the card's tooltip. Null when
 * the agent has said something since, or there is none: an older turn's
 * timing beside a newer line would describe the wrong turn.
 */
export function peekTimer(buffer: string | null | undefined): string | null {
  if (typeof buffer !== 'string' || buffer.length === 0) return null
  const lines = stripAnsi(buffer)
    .split('\n')
    .map((l) => l.replace(/^[\s│┃║▏▕|]+/, '').replace(/[\s│┃║▏▕|]+$/, '').trim())
    .filter((l) => l.length > 0 && !FURNITURE.test(l))
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!
    const said = MARKERS.includes(line[0] ?? '') ? line.slice(1).trim() : line
    const t = timerText(said)
    if (t) return t
    // A marked line that is not the timer: the agent spoke after it.
    if (MARKERS.includes(line[0] ?? '') && said.length > 0) return null
  }
  return null
}

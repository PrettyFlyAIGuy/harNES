/**
 * IS THE SHELL WAITING AT AN EMPTY PROMPT? Asked before harNES types a command for
 * somebody, because a line added to what they are typing is the wrong line, and a
 * letter sent to a question the shell asks as it starts is an answer to it.
 *
 * Nothing is added to the shell to find out. zsh, fish and bash since 5.1 switch
 * bracketed paste on (ESC[?2004h) when their line editor begins to wait and off
 * (ESC[?2004l) when it stops, and at no other time: not for `read`, not for a
 * program's own question. What the person sends is known, since it goes through
 * harNES. A shell that never says so (macOS's own bash 3.2) is never typed into.
 * Not to be told apart from the prompt: text a startup file puts on it (zsh's print -z).
 *
 * IN DOUBT THE ANSWER IS NO. Pure: what is printed and what is sent go in.
 */

const ESC = '\x1b'
/** On, off, and the mark zsh draws before a new prompt, and not before the rest of an unfinished line (quote>). */
const TOKEN = /\x1b\[\?2004([hl])|\x1b\[7m[%#]\x1b\[27m/g
/** Longer than any of them: what may be the beginning of one is kept for the next piece. */
const LONGEST = 16
/** What a terminal answers by itself: where the cursor is, what it can do, that it has the focus. Nobody typed it. */
const REPLY = /^(?:\x1b\[[?>]?[\d;]*[cRn]|\x1b\[[IO]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\)+$/
/** Ends the line, whoever reads it: Return, and ^C. */
const ENDS = /[\r\n\x03]/

export class PromptWatch {
  private carry = ''
  private waiting = false
  /** Something is on the prompt, or may be. */
  private taken = false
  /** The line harNES typed, for as long as nobody has touched it. */
  private mine: string | null = null
  /** Sent while nobody was seen to wait for it: it may turn up on the next prompt. */
  private ahead = false
  /** A Return is on its way to the line editor. */
  private sent = false
  /**
   * IS IT A NEW PROMPT, or the rest of an unfinished line? zsh marks each new one, so
   * from a shell that has ever done so one without the mark is not. From one that
   * never does nothing can be told once the person has sent a line of their own.
   */
  private marked = false
  private marks = false
  private own = false
  /** Printed since the prompt, until that is known to be a redraw or not. */
  private since: string | null = null
  /** How many prompts there have been. */
  prompts = 0

  printed(chunk: string): void {
    const text = this.carry + chunk
    let done = 0
    for (const m of text.matchAll(TOKEN)) {
      done = m.index + m[0].length
      if (m[1] === 'h') this.begins()
      else if (m[1] === 'l') this.stops()
      else this.marked = this.marks = true
    }
    const rest = Math.max(done, text.length - LONGEST)
    const open = text.lastIndexOf(ESC)
    this.carry = open >= rest ? text.slice(open) : ''
    if (this.waiting && this.since !== null) this.look(done ? text.slice(done) : chunk)
  }

  private begins(): void {
    this.waiting = true
    this.prompts++
    this.taken = this.ahead || (this.marks ? !this.marked : this.own)
    this.mine = null
    this.ahead = this.sent = this.marked = false
    this.since = ''
  }
  private stops(): void {
    // Not by a Return known here: what was typed since came too late for this line, and is on its way to the next.
    if (!this.sent && this.taken) this.ahead = true
    this.waiting = this.sent = this.marked = false
    this.mine = null
    this.since = null
  }
  /** Text that turns up behind the prompt is something on it, whoever put it there. A prompt drawn again starts by going back to the left. */
  private look(more: string): void {
    this.since += more
    const upTo = /\r|\x1b\[\d*A/.exec(this.since!)
    const text = (upTo ? this.since!.slice(0, upTo.index) : this.since!)
      .replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78]/g, '')
    if (/[^\x00-\x20\x7f\x1b]/.test(text) && !text.includes(ESC)) {
      this.taken = true
      this.since = null
    } else if (upTo || this.since!.length > 2_000) this.since = null
  }

  /** The person sent this, by typing or pasting. */
  person(data: string): void {
    if (!data || REPLY.test(data)) return
    const end = Math.max(data.lastIndexOf('\r'), data.lastIndexOf('\n'), data.lastIndexOf('\x03'))
    const reading = this.waiting && !this.sent
    if (end < 0) {
      if (reading) {
        this.taken = true
        this.mine = null
      } else this.ahead = true
      return
    }
    const text = data.slice(0, end).replace(/[\r\n]/g, '')
    // A line harNES typed is whole, and so is an empty one.
    if (text !== '' || !reading || (this.taken && this.mine === null)) this.own = true
    if (reading) this.sent = true
    this.mine = null
    this.ahead = end < data.length - 1
  }

  /** harNES typed this. */
  typed(line: string): void {
    this.taken = true
    this.mine = line
    this.since = null
  }

  /** Waiting at a prompt with nothing on it. */
  get empty(): boolean { return this.waiting && !this.sent && !this.taken }
  /** Waiting at a prompt, whatever is on it. */
  get atPrompt(): boolean { return this.waiting && !this.sent }
  /** harNES's own line is on the prompt, untouched. */
  get line(): string | null { return this.mine }
}

/** Whether what was sent ends a line. */
export const submits = (data: string): boolean => !REPLY.test(data) && ENDS.test(data)

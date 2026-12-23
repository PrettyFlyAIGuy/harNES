/** A stand-in for zsh, as zsh was seen to behave in a terminal: what it prints around a prompt, and what it does with what it is sent. */

const NEW = `\x1b[1m\x1b[7m%\x1b[27m\x1b[1m\x1b[0m${' '.repeat(20)}\r \r`
const DRAW = '\r\x1b[0m\x1b[27m\x1b[24m\x1b[J'
const ON = '\x1b[?2004h'
const OFF = '\x1b[?2004l'

export class StandInShell {
  /** starting: its rc file runs. asking: it waits for one key. prompt: its line editor waits. running: a program does. */
  at: 'starting' | 'asking' | 'prompt' | 'running' = 'starting'
  /** What is on the prompt. */
  line = ''
  private open = false
  /** Sent while nothing was reading. */
  private ahead = ''
  /** Every key a question got. */
  answers: string[] = []
  ran: string[] = []
  constructor(private print: (s: string) => void, private o: { question?: boolean; silent?: boolean } = {}) {}

  /** The rc file, or the program, comes to its end. */
  goOn(): void {
    if (this.at === 'starting' && this.o.question && this.answers.length === 0) {
      this.at = 'asking'
      this.print('Update? [Y/n] ')
      const k = this.ahead[0]
      if (k !== undefined) {
        this.ahead = this.ahead.slice(1)
        this.send(k)
      }
    } else if (this.at === 'starting' || this.at === 'running') this.prompt(true)
  }
  private prompt(fresh: boolean): void {
    this.at = 'prompt'
    this.line = ''
    this.print(this.o.silent ? 'sh$ ' : `${fresh ? NEW : ''}${DRAW}${fresh ? '~ % ' : 'quote> '}\x1b[K${ON}`)
    const more = this.ahead
    this.ahead = ''
    if (more) this.send(more)
  }
  send(data: string): void {
    for (const c of data) {
      if (this.at === 'asking') {
        this.answers.push(c)
        this.print(c)
        this.prompt(true)
      } else if (this.at !== 'prompt') this.ahead += c
      else if (c === '\x03') {
        this.open = false
        this.print(`${this.o.silent ? '' : OFF}\r\n`)
        this.prompt(true)
      } else if (c === '\r') {
        this.print(`${this.o.silent ? '' : OFF}\r\r\n`)
        if ((this.line.split("'").length - 1) % 2) this.open = !this.open
        if (this.open) this.prompt(false)
        else if (!this.line) this.prompt(true)
        else {
          this.ran.push(this.line)
          this.at = 'running'
        }
      } else {
        this.line += c
        this.print(c)
      }
    }
  }
}

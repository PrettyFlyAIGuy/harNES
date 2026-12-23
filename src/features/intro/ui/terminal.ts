/**
 * INSTALL IT HERE: the person's own shell, in a window over the gates, with the
 * agent's command typed on its prompt. harNES never presses Return: not here, not in main.
 *
 * IT TYPES ONLY WHEN A BUTTON WAS PRESSED, once for each press, and main types it
 * only onto an empty prompt. Once the agent is installed its sign-in is a button,
 * never something that appears by itself. Whenever the line was not typed it is
 * shown here with COPY.
 */

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import { AGENT_WORDS, answers, standsFor, type AgentId, type AgentStates } from '../core'
import type { TypeAnswer } from '../ipc'
import { submits } from '../prompt'
import { BUTTONS, WORDS, line as say } from '../words'
import { esc, type Ctx, type Road } from './ctx'

const THEME = {
  background: '#000000', foreground: '#dcdcdc', cursor: '#f8f8f8', selectionBackground: '#0058f8',
  black: '#101010', red: '#f87858', green: '#58d854', yellow: '#f8d878', blue: '#3cbcfc', magenta: '#f878f8', cyan: '#3cbcfc', white: '#dcdcdc',
  brightBlack: '#7c7c7c', brightRed: '#f87858', brightGreen: '#58d854', brightYellow: '#f8d878', brightBlue: '#3cbcfc', brightMagenta: '#f878f8', brightCyan: '#3cbcfc', brightWhite: '#ffffff',
}

/** A shell that takes longer than this to be there is said to be starting. */
const SLOW_MS = 700

export function createTerminal(x: Ctx): Road['terminal'] {
  const { api } = x.host
  let agent: AgentId | null = null
  let term: Terminal | null = null
  let resize: ResizeObserver | null = null
  /** What the terminal is for now. */
  let step: 'install' | 'signin' = 'install'
  /** Its command: not asked for, being typed, on the prompt, run by the person, or not typed and why. */
  let line: 'offer' | 'wait' | 'typed' | 'sent' | 'taken' | 'busy' | 'unsure' = 'offer'
  /** The command itself, for COPY. */
  let text = ''
  let copied = false
  /** When harNES's line came onto the prompt: an ENTER already on its way does not run it. */
  let typedAt = -Infinity
  /** What still runs in it, when somebody wants to close it. */
  let asking: string | null = null
  let over = false
  let failed = false
  /** Its first command has not been typed yet. */
  let opening = true
  /** When the sentence under it last changed. */
  let drawnAt = -Infinity
  let openedAt = 0
  let later: ReturnType<typeof setTimeout> | null = null
  /** Bumped with every opening, so an old reader stops. */
  let round = 0

  const box = (): HTMLElement => x.$('tty')
  let shown = ''
  /** The sentence, the command when it has to be copied, and the buttons. */
  function draw(sentence: string, code: string, buttons: string): void {
    const html = `<p class="tty-say" role="status">${sentence}</p>${code ? `<code class="tty-line">${esc(code)}</code>` : ''}<div class="acts">${buttons}</div>`
    // Left alone when it is the same: a look every few seconds must not take a button from under a press.
    if (html === shown) return
    shown = html
    drawnAt = performance.now()
    box().querySelector('.tty-foot')!.innerHTML = html
  }
  const b = (act: string, label: string, kind = ''): string => `<button type="button" class="b ${kind}" data-tty="${act}">${label}</button>`
  /** `own`: the person pressed for it. What changes by itself waits until the words before it could be read. */
  function foot(own = false): void {
    if (!agent) return
    if (!own && standsFor(drawnAt, performance.now()) > 0) {
      later ??= setTimeout(() => { later = null; foot() }, 50)
      return
    }
    const { name } = AGENT_WORDS[agent]
    if (asking !== null) {
      draw(esc(say('tty.close?', { name: asking })), '', b('keep', BUTTONS.keep, 'gold') + b('kill', BUTTONS.anyway, 'quiet'))
      return x.focus(box().querySelector('.acts button'))
    }
    const ready = x.agents?.[agent] === 'ready'
    if (failed) return draw(two('tty.failed'), '', b('close', BUTTONS.on, 'gold'))
    if (over || ready) return draw(over ? WORDS['tty.over'] : say('tty.ready', { Agent: name }), '', b('close', BUTTONS.on, 'gold'))
    const close = b('close', BUTTONS.close, 'quiet')
    const missed = line === 'taken' || line === 'busy' || line === 'unsure'
    const copy = missed ? b('copy', copied ? BUTTONS.copied : BUTTONS.copy, '') : ''
    const code = missed ? text : ''
    // ENTER runs it once they could read that it does.
    if (line === 'typed' && typedAt === Infinity) typedAt = performance.now()
    if (line === 'wait' && opening) {
      if (performance.now() - openedAt >= SLOW_MS) return draw(WORDS['tty.wait'], '', close)
      // Most shells are there at once: nothing is said that would be gone again. Its place is kept, so the terminal keeps its size.
      draw('\u00a0', '', close)
      drawnAt = -Infinity
      later ??= setTimeout(() => { later = null; foot() }, 50)
      return
    }
    if (step === 'install') return draw(WORDS[missed ? 'tty.copy' : line === 'sent' ? 'tty.sent' : 'tty.typed'], code, copy + close)
    if (line === 'typed') return draw(WORDS['tty.signin.typed'], '', close)
    draw(line === 'taken' ? two('tty.taken') : line === 'busy' ? two('tty.busy')
      : line === 'unsure' ? WORDS['tty.copy']
      : line === 'sent' ? WORDS['tty.signin.sent']
      : say('gates.signin', { Agent: name }), code, `<span class="row">${b('signin', `SIGN IN TO ${name.toUpperCase()}`, line === 'sent' ? '' : 'gold')}</span>${copy}${close}`)
  }
  const two = (slot: 'tty.failed' | 'tty.taken' | 'tty.busy'): string => `${WORDS[`${slot}.1`]}<br>${WORDS[`${slot}.2`]}`

  /** Somebody asked for the command: main types it, or says why not. */
  function ask(a: AgentId): void {
    const mine = round
    if (line === 'wait') return
    line = 'wait'
    copied = false
    foot(true)
    void api.introTermType(a).catch((): TypeAnswer => ({ said: 'unsure', line: '' })).then((got) => {
      if (mine !== round) return
      line = got.said === 'there' ? 'typed' : got.said
      opening = false
      if (got.said === 'typed') typedAt = Infinity
      text = got.line || (x.agents?.signIn?.[a] ?? AGENT_WORDS[a].install)
      if (asking === null) foot()
    })
  }

  async function listen(mine: number, t: Terminal): Promise<void> {
    let prompts = 0
    while (mine === round) {
      const got = await api.introTermRead().catch(() => ({ text: '', ended: true, prompts: 0 }))
      if (mine !== round) return
      if (got.text) t.write(got.text)
      // A command has ended: what it did to the agent is worth a look now.
      if (got.prompts > prompts && prompts) void x.look()
      prompts = Math.max(prompts, got.prompts)
      if (got.ended) {
        over = true
        return foot()
      }
    }
  }

  function open(a: AgentId): void {
    if (agent) return
    agent = a
    asking = null
    over = failed = false
    opening = true
    drawnAt = typedAt = -Infinity
    openedAt = performance.now()
    step = x.agents?.[a] === 'signin' ? 'signin' : 'install'
    line = 'offer'
    shown = ''
    const mine = ++round
    x.$('say').inert = x.$('say').hidden = true
    const el = box()
    el.hidden = false
    // data-own-terminal: this one is part of the intro, so its keys are its own (renderer/keyboard).
    el.innerHTML = '<h3>TERMINAL<span>YOUR OWN SHELL</span></h3><div class="tty-screen" data-own-terminal></div><div class="tty-foot"></div>'
    const t = new Terminal({ fontFamily: "'JetBrains Mono', ui-monospace, monospace", fontSize: Math.max(16, Math.round(x.U.t * 1.05)), lineHeight: 1.2, theme: THEME, cursorBlink: true, scrollback: 5_000 })
    const fit = new FitAddon()
    t.loadAddon(fit)
    const screen = el.querySelector<HTMLElement>('.tty-screen')!
    t.open(screen)
    fit.fit()
    t.onData((data) => {
      if (submits(data)) {
        x.stir()
        if (line === 'typed') {
          line = 'sent'
          if (asking === null) foot(true)
        }
      }
      void api.introTermWrite(data)
    })
    // harNES's own ⌘ keys do nothing here; ⌘C and ⌘V are the menu bar's.
    t.attachCustomKeyEventHandler((e) => {
      if (e.metaKey) return false
      if (e.key !== 'Enter' || line !== 'typed' || answers(typedAt, performance.now(), e.repeat)) return true
      e.preventDefault()
      return false
    })
    t.onResize(({ cols, rows }) => void api.introTermResize(cols, rows))
    resize = new ResizeObserver(() => { try { fit.fit() } catch { /* not laid out */ } })
    resize.observe(screen)
    term = t
    t.focus()
    line = 'offer'
    void api.introTermOpen(t.cols, t.rows).then((opened) => {
      if (mine !== round) return
      if (opened) {
        void listen(mine, t)
        return ask(a)
      }
      over = true
      failed = true
      foot()
    })
  }

  function drop(): void {
    round++
    agent = null
    asking = null
    resize?.disconnect()
    term?.dispose()
    resize = term = null
    box().hidden = true
    box().innerHTML = ''
    x.$('say').inert = x.$('say').hidden = false
    x.since = performance.now()
  }

  async function leave(): Promise<boolean> {
    if (!agent) return true
    const said = await api.introTermClose(false)
    if (!said.closed) {
      asking = said.running ?? 'a command'
      foot(true)
      return false
    }
    drop()
    return true
  }

  return {
    open, leave, drop,
    isOpen: () => agent !== null,
    since: () => (agent ? drawnAt : -Infinity),
    main: () => box().querySelector<HTMLElement>('.acts button'),
    /** harNES looked again, and this is what it found. */
    heard(states: AgentStates) {
      if (!agent || over) return
      // Installed. Its sign-in is offered, and typed when they press for it.
      if (states[agent] === 'signin' && step === 'install') {
        step = 'signin'
        line = 'offer'
      }
      if (asking === null) foot()
    },
    answer(act: string) {
      if (act === 'keep') {
        asking = null
        foot(true)
        term?.focus()
      } else if (act === 'signin') {
        ask(agent!)
        // The next key is theirs, and it belongs on the prompt.
        term?.focus()
      } else if (act === 'copy') {
        void navigator.clipboard.writeText(text).then(() => {
          copied = true
          x.sfx.yes()
          foot(true)
          term?.focus()
        }, () => {})
      } else if (act === 'kill') void api.introTermClose(true).then(() => { drop(); void x.look() })
      else void leave().then((gone) => { if (gone) void x.look() })
    },
  }
}

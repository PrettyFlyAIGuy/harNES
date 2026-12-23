/**
 * IS THE PANE'S PROMPT BOX POSITIVELY EMPTY?
 *
 * A pane that was already on the board is reached by typing, and typing is the
 * owner's keyboard. "No menu on screen" was the old test (core/status menuOpen),
 * and it let three things through: a blank startup screen, a permission prompt
 * that prints no keypress hint, and the owner's half-written message. So the
 * relay now types only into a composer it can SEE, framed the way the agent
 * draws it, holding nothing or the agent's own placeholder. Anything it cannot
 * place is `none`, and `none` waits.
 *
 * Pure: the screen is the rendered text main already holds (pane.buffer).
 */

import { framedBox } from './promptFrame'
import { liveEnd, menuOpen } from './status'

/** What the bottom of the screen shows. */
export type ComposerState =
  /** A composer, holding nothing but the agent's placeholder. Safe to type into. */
  | 'empty'
  /** A composer holding text: a draft, or the relay's own paste waiting for Enter. */
  | 'text'
  /** No composer the relay recognises: starting, a prompt, a menu, an unknown layout. */
  | 'none'

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
const RULE = /^[─━]{8,}$/
const BOX_TOP = /^╭─+╮$/
/** An option caret on a numbered row: `❯ 1. Yes`, `› 2. No`. A choice list, never a composer. */
const OPTION_ROW = /^\s*[❯›>▌]\s*\d+[.)]\s/
/** Questions a permission prompt asks. Seen without a keypress hint, so menuOpen alone misses them. */
const QUESTION = /do you want to (proceed|make this edit|create|allow|run)|allow (this )?command\?|approve (this|the) /i
/** How far up from the bottom the composer may sit: the hint row and a status line live under it. */
const TAIL = 10

/** Text an agent prints in an empty box, which is not a draft. */
const PLACEHOLDERS: Record<string, RegExp[]> = {
  claude: [/^Try "/, /^Press up to edit queued messages/i],
  codex: [/^Ask Codex to do anything$/, /^Ask a follow-up question$/],
}

function tailLines(screen: string): string[] {
  return screen
    .replace(ANSI, '')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => l.trim().length > 0)
    .slice(-TAIL)
}

function judge(agentId: string, content: string): ComposerState {
  const c = content.trim()
  if (!c) return 'empty'
  return (PLACEHOLDERS[agentId] ?? []).some((re) => re.test(c)) ? 'empty' : 'text'
}

/** A choice list or a permission question near the bottom of the screen, whether or not it prints a key hint. */
export function asksNow(screen: string | null | undefined): boolean {
  if (typeof screen !== 'string') return false
  if (tailLines(screen).some((l) => OPTION_ROW.test(l) || QUESTION.test(l))) return true
  // IN A NARROW PANE a question is broken over many lines, and its options reach far up. With no
  // prompt box in sight there is nothing else down there to take it for.
  const end = liveEnd(screen)
  return end !== null && (end.lines.some((l) => OPTION_ROW.test(l)) || QUESTION.test(end.text))
}

export function composerState(agentId: string, screen: string | null | undefined): ComposerState {
  if (typeof screen !== 'string' || !screen.trim()) return 'none'
  const lines = tailLines(screen)
  // A choice list or a permission question anywhere near the bottom means the
  // keyboard answers it, whatever else is drawn.
  if (asksNow(screen)) return 'none'
  // Both agents' boxes today, however tall: a long message is not in the last few lines.
  const framed = framedBox(screen)
  if (framed && (agentId === 'claude' || agentId === 'codex')) return judge(agentId, framed.held.join('\n'))

  if (agentId === 'claude') {
    for (let i = lines.length - 1; i >= 1; i--) {
      const above = lines[i - 1]!.trim()
      const line = lines[i]!
      // Today's Claude Code: a rule, `❯ ` and the draft, then a rule.
      const modern = /^\s*[❯>]\s?(.*)$/.exec(line)
      if (modern && RULE.test(above)) {
        // A draft of several lines pushes the closing rule down: still text.
        const below = lines[i + 1]?.trim() ?? ''
        if (!RULE.test(below)) return 'text'
        return judge(agentId, modern[1] ?? '')
      }
      // The boxed composer of earlier releases: `│ > draft │` under a ╭──╮.
      const boxed = /^\s*│\s*[❯>]\s?(.*?)\s*│$/.exec(line)
      if (boxed && BOX_TOP.test(above)) {
        const below = lines[i + 1]?.trim() ?? ''
        if (!/^╰─+╯$/.test(below)) return 'text'
        return judge(agentId, boxed[1] ?? '')
      }
    }
    return 'none'
  }

  if (agentId === 'codex') {
    // Codex draws `› ` and the draft near the bottom, a hint or status row under it.
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const m = /^\s*[›▌]\s?(.*)$/.exec(lines[i]!)
      if (m) return judge(agentId, m[1] ?? '')
    }
    return 'none'
  }

  // An agent this file does not know: never guess.
  return 'none'
}

const bare = (s: string): string => s.replace(/[\s│┃|]/g, '')
const RULE_START = /^\s*[─━╰╭]/
/** What both agents draw for a paste too long to show. */
const FOLDED = /^\[Pasted(?:text#\d+(?:\+\d+lines?)?|Content\d+chars)\]$/i
/** Below either of these no agent folds a paste, so a fold is not of this text. Seen: Claude Code 3 lines, Codex 1,000 letters. */
const FOLD_LINES = 3
const FOLD_CHARS = 800
/** The least of a text's end that stands for it. */
const END_CHARS = 40

/**
 * IS THIS TEXT IN THE PROMPT BOX, WHOLE, WITH NOTHING BEFORE OR AFTER IT? What a
 * Return harNES presses on its own must be sure of. Read off what both agents
 * drew when it was pasted into them (test/fixtures/boxes.json, codexBoxes.json).
 * A box that cannot be read to its end is not one. True also says that nothing
 * asks: what the text itself says is left out of that.
 */
export function boxHoldsOnly(agentId: string, screen: string | null | undefined, text: string): boolean {
  if (typeof screen !== 'string') return false
  const want = bare(text)
  const folds = text.split('\n').length > FOLD_LINES || text.length > FOLD_CHARS
  const holds = (held: string): boolean => held === want || (folds && FOLDED.test(held))
  const box = framedBox(screen)
  if (box) {
    // In a low pane Codex shows the end of a long text, and an arrow for the rest above it. That the
    // rest is this text's is for who asks to know: it went into an empty box, and no key since.
    const [first = '', ...more] = box.held
    const end = /\s↑$/.test(first) ? bare([first.slice(0, -1), ...more].join('')) : ''
    if (!holds(bare(box.held.join(''))) && !(end.length >= END_CHARS && want.endsWith(end))) return false
    // THE MESSAGE'S OWN WORDS ARE NOT A QUESTION, and any others are: the same screen with the box
    // emptied has to be a pane at its empty prompt.
    const rest = [...box.lines.slice(0, box.at), box.lines[box.at]!.slice(0, 1), ...box.lines.slice(box.end)].join('\n')
    return composerState(agentId, rest) === 'empty' && !menuOpen(rest)
  }
  // The box of earlier releases.
  if (composerState(agentId, screen) !== 'text') return false
  const lines = screen.replace(ANSI, '').split('\n')
  let at = lines.length - 1
  while (at >= 0 && !/^\s*│?\s*[❯›>▌](?:\s|$)/.test(lines[at]!)) at--
  if (at < 0) return false
  const closed = at > 0 && RULE_START.test(lines[at - 1]!)
  let held = bare(lines[at]!.replace(/^\s*│?\s*[❯›>▌]/, ''))
  for (let i = at + 1; i < lines.length; i++) {
    if (closed ? RULE_START.test(lines[i]!) : !lines[i]!.trim() && holds(held)) return holds(held)
    held += bare(lines[i]!)
  }
  return !closed && holds(held)
}

/**
 * Whether the agent takes a message typed while it works, queueing it for when
 * the turn allows. Claude Code does (it may even read it within the current
 * turn, after a tool call). Others wait for quiet, as before.
 */
export function queuesWhileWorking(agentId: string): boolean {
  return agentId === 'claude'
}

/** Does the composer now show the start of what the relay pasted? Claude folds a long paste to a marker. */
export function showsPaste(screen: string | null | undefined, text: string): boolean {
  if (typeof screen !== 'string') return false
  const clean = screen.replace(ANSI, '')
  if (/\[Pasted text #\d+/.test(clean)) return true
  const first = text.split('\n').find((l) => l.trim())?.trim().slice(0, 24) ?? ''
  return first.length > 0 && clean.includes(first)
}

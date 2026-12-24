/**
 * WHAT IS TYPED INTO A PANE WHOSE AGENT IS NOT READY YET IS NOT LOST. A new pane's
 * agent takes seconds to start, and in a new folder it asks first whether it may
 * trust it: letters typed then went nowhere, and the ENTER behind them answered
 * "No, exit". So each pane that has just been opened has a keeper, until its agent
 * first shows a prompt box:
 *
 *  - It is given what the terminal itself hands out: typed, pasted, dictated and
 *    composed letters alike, and so in order.
 *  - WORDS NEVER GO TO A QUESTION. They wait, are seen waiting (WaitingWords), and
 *    then stand in the prompt. NOTHING IS SENT BY ITSELF: an ENTER behind them is
 *    dropped, and pressed again by whoever has seen them there.
 *  - ENTER answers a question only once that has been in view and the keys were still.
 *  - BACKSPACE takes a letter back, ESC all of them.
 *  - They are that pane's alone. It closes, or its agent ends: they go with it.
 *
 * A plain terminal has none: a shell takes early typing by itself.
 */

/** A question has to be in view this long before any key answers it... */
export const SEEN_MS = 1_000
/** ...and the keys still this long before ENTER or a number does: one on its way was meant for something else. */
export const STILL_MS = 1_200
/** With nothing kept, a pane nobody here can read is let go of: after this long with something on its screen, or with nothing. */
const ODD_MS = 10_000
const START_MS = 60_000
/** An agent that is there in this time has the words before anybody could read that they wait. */
const SAY_MS = 1_000

const PASTED = /\x1b\[20[01]~/g
/** The keys that move about in a list. Every other sequence is the terminal's own answer to its program, and goes through. */
const MOVES = /^(\t|\x1b\[Z|\x1b(\[|O)[A-DHF]|\x1b\[[56]~)$/

export class Keeper {
  text = ''
  /** When a key last came. */
  private last = -Infinity
  /** Somebody is choosing an answer. */
  private choosing = false
  /** ENTER was pressed behind the words: that one was theirs, the next is not. */
  private ended = false

  /** Is this kept from the agent? `asked`: how long its question has been in view, or null when it asks nothing. */
  takes(data: string, asked: number | null, now: number): boolean {
    const words = this.text !== ''
    const seen = asked !== null && asked >= SEEN_MS
    const still = now - this.last >= STILL_MS
    const answers = (): false => { this.choosing = true; return false }
    if (data === '\r') {
      this.last = now
      if (seen && (this.choosing || (still && (!words || this.ended)))) return answers()
      this.ended = words
      return true
    }
    if (data === '\x7f') {
      this.last = now
      this.text = [...this.text].slice(0, -1).join('')
      return true
    }
    if (data === '\x1b') {
      this.last = now
      if (!words) return asked === null ? false : seen ? answers() : true
      this.text = ''
      this.ended = false
      return true
    }
    if (MOVES.test(data)) {
      this.last = now
      return asked === null ? words : seen ? answers() : true
    }
    // ⌥ with a letter comes as ESC and the letter: to a question that is an ESC.
    if (/^\x1b[^\r[\]OPX^_]/.test(data)) return asked !== null
    // ⌃C and its like are meant for the program, whatever it does; not for a question nobody has seen.
    if (/^[\x00-\x1a\x1c-\x1f]$/.test(data) && data !== '\n') return asked !== null && !seen
    const clean = data.replace(PASTED, '').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    if (!clean || (data.startsWith('\x1b') && !data.startsWith('\x1b[200~') && data !== '\x1b\r')) return false
    // A number picks from the list, SPACE ticks: never in the middle of words.
    if (seen && /^[\d ]$/.test(data) && (!words || this.ended) && (still || this.choosing)) { this.last = now; return answers() }
    this.last = now
    // What was meant as two messages does not run together.
    this.text += (this.ended ? '\n' : '') + clean
    this.choosing = this.ended = false
    return true
  }
}

/** What the keepers ask of the stage. */
export interface Panes {
  /** An agent's pane or a shell's; null when there is none by this id. */
  kind(pane: string): 'agent' | 'shell' | null
  /** Its agent is not running: the plate says why. */
  stopped(pane: string): boolean
  answers(pane: string): boolean
  ready(pane: string): boolean
  blank(pane: string): boolean
  /** It has the keyboard, with nothing over it. */
  here(pane: string): boolean
  active(): string | null
  /** As if typed there. */
  put(pane: string, text: string): void
}

/** The words that wait in the pane on the stage. */
export interface Waiting { text: string; asks: boolean }
interface Kept { keeper: Keeper; from: number; known: boolean; askedAt: number | null; oddAt: number | null }
const keepers = new Map<string, Kept>()
let panes: Panes | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let waiting: Waiting | null = null
const watching = new Set<() => void>()
export const waitingWords = (): Waiting | null => waiting
export const onWaiting = (f: () => void): (() => void) => { watching.add(f); return () => void watching.delete(f) }
/** When the key went down that is being heard now: a busy window hears of it late. */
let pressedAt: number | null = null
export function pressed(at: number): void {
  pressedAt = at
  setTimeout(() => { pressedAt = null }, 0)
}

export const keeping = (pane: string): boolean => keepers.has(pane)

/** This pane has just been opened. `text`: typed on the way to it. */
export function keepFor(pane: string, text = ''): void {
  if (!keepers.has(pane)) keepers.set(pane, { keeper: new Keeper(), from: performance.now(), known: false, askedAt: null, oddAt: null })
  if (text) keepers.get(pane)!.keeper.takes(text, null, performance.now())
  timer ??= setTimeout(look, 0)
}

/** The prompt box is there: the words go into it, as a paste when they are more than one line. Never with a Return. */
const put = (pane: string, text: string): void => {
  const t = text.replace(/\n+$/, '')
  if (t) panes!.put(pane, t.includes('\n') || t.length > 500 ? `\x1b[200~${t.replace(/\n/g, '\r')}\x1b[201~` : t)
}

/** How it stands with this pane. Its keeper may be done after it. */
function step(pane: string, k: Kept, now: number): void {
  const { keeper } = k
  const end = (): void => void keepers.delete(pane)
  const kind = panes!.kind(pane)
  // Not told of it yet; or it is closed.
  if (kind === null) return k.known || now - k.from > ODD_MS ? end() : undefined
  k.known = true
  if (kind === 'shell' || (!panes!.stopped(pane) && !panes!.answers(pane) && panes!.ready(pane))) {
    end()
    return put(pane, keeper.text)
  }
  if (panes!.stopped(pane)) return end()
  const asks = panes!.answers(pane)
  k.askedAt = asks && panes!.here(pane) ? k.askedAt ?? now : null
  k.oddAt = asks || panes!.blank(pane) ? null : k.oddAt ?? now
  // Something nobody here can read, for a long time. Words stay, in sight, until they are dropped.
  if (!asks && !keeper.text && (now - (k.oddAt ?? now) > ODD_MS || now - k.from > START_MS)) end()
}

function look(): void {
  timer = null
  if (!panes) return
  const now = performance.now()
  for (const [pane, k] of [...keepers]) step(pane, k, now)
  const at = panes.active()
  const k = at === null ? undefined : keepers.get(at)
  const next = k?.keeper.text.trim() && (k.askedAt !== null || now - k.from > SAY_MS) ? { text: k.keeper.text, asks: panes.answers(at!) } : null
  if (next?.text !== waiting?.text || next?.asks !== waiting?.asks) {
    waiting = next
    for (const f of watching) f()
  }
  if (keepers.size || waiting) timer = setTimeout(look, 40)
}

/** From the terminal, on its way to the agent (Stage onData). True: it is kept, and goes no further. */
export function kept(pane: string, data: string): boolean {
  const k = keepers.get(pane)
  if (!k || !panes) return false
  const now = performance.now()
  step(pane, k, now)
  if (!keepers.has(pane)) return false
  const at = pressedAt ?? now
  return k.keeper.takes(data, panes.answers(pane) ? at - (k.askedAt ?? at) : null, at)
}

/** For renderer/keyboard, while the app runs. */
export function runKeepers(stage: Panes): () => void {
  panes = stage
  if (keepers.size) timer ??= setTimeout(look, 0)
  return () => { panes = null; keepers.clear() }
}

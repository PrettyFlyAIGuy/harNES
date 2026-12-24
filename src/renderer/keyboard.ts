/**
 * WHO HAS THE KEYBOARD: harNES or the agent in a pane. Never both, never the
 * wrong one (2026-12-21: ESC on the World Map interrupted Claude under it, and
 * a font size typed into CONFIG went on into the agent).
 *
 * One rule, asked here by the terminals (Stage) and the board's keys (App):
 *
 *  - While anything of harNES's is open over the board (SURFACES), no terminal
 *    has the focus, takes it, or hears a key or a paste.
 *  - While somebody types in one of harNES's own boxes (FIND, a name), no
 *    terminal takes the focus from it by itself.
 *  - harNES's own chords are harNES's even in a terminal: ⌘ ones and ⌃TAB.
 *    Every other key there is the agent's, ⌃ with a letter included.
 *  - NO KEY ANSWERS A QUESTION NOBODY HAS SEEN YET. For a second after harNES
 *    gave a pane the keyboard, nothing typed, pasted or dictated reaches it if it
 *    is asking (Arrival). One that has just been opened keeps it all instead, and
 *    its question gets none of it (renderer/keeper).
 *    Nor does ESC reach an agent if ESC is what brought the pane back: pressed
 *    twice on the map, the second one said No, or stopped the agent's work.
 *  - When the last surface closes, the pane that had the keyboard gets it back.
 *  - A PRESS STAYS WHERE IT WENT DOWN until the key is released (Presses). ENTER
 *    on the map closes it and the pane has the keyboard again: what is left of
 *    that ENTER, and every repeat of it, is not the agent's.
 *  - One of harNES's boxes that closes, or anything of its own that goes while it
 *    has the keyboard, leaves it to the pane on the stage: it is never nobody's.
 *  - TAB goes round inside what is open. Behind a whole SCREEN the board is
 *    inert as well: nothing there can be reached or pressed (WAY_OUT excepted).
 *
 * SURFACES are found by what they are in the page, not reported one by one, so
 * a window, menu or question made the usual way is covered without a line here.
 * test/keyboard.surfaces.test.ts reads the source for ones that are not.
 */

import { boardKey, type BoardKeyEvent } from '@core/boardKeys'
import { keepFor, keeping, pressed as pressedAt, runKeepers } from './keeper'

export const SURFACES: ReadonlyArray<{ selector: string; what: string }> = [
  { selector: 'dialog[open]', what: 'CHATS' },
  { selector: '.overlay', what: 'CONFIG, PARTY ROSTER, SPELLS and its editor, SUMMON, DISCARD CHANGES?' },
  { selector: '.map', what: 'LOAD, WORLD MAP and the cartridge plate' },
  { selector: '[role="dialog"]', what: 'the MAC panel' },
  { selector: '[role="alertdialog"]', what: 'any question' },
  { selector: '[role="menu"]', what: 'GROUPS, VIEW, PORTS, the pane menu, MOVE, a group bar menu, a spell menu' },
  { selector: '.cg-menu', what: 'the group picker on a card' },
  { selector: '.intro:not([data-leaving])', what: 'the intro, over everything, until its last button is pressed' },
]
/** The ones that cover the board, as against a menu beside it: a press outside a menu still lands. */
const SCREENS = 'dialog[open], .overlay, .map, [role="alertdialog"], .intro:not([data-leaving])'
/** What works from behind a screen: the logo, which closes it. */
export const WAY_OUT = '[data-way-out]'
const ANY = SURFACES.map((s) => s.selector).join(', ')

type Page = Pick<Document, 'querySelector' | 'activeElement'>

/** The topmost thing of harNES's open over the board, or null. */
export function openSurface(doc: Pick<Document, 'querySelectorAll'>): HTMLElement | null {
  return [...doc.querySelectorAll<HTMLElement>(ANY)].at(-1) ?? null
}
export const covered = (doc: Pick<Document, 'querySelector'>): boolean => doc.querySelector(ANY) !== null
/** One that covers the board is up: no pane under it can be aimed at. For renderer/drop. */
export const screenOpen = (doc: Pick<Document, 'querySelector'>): boolean => doc.querySelector(SCREENS) !== null

/**
 * Everything to be made inert behind this screen: whatever is beside it, and
 * beside each thing that holds it, up to the page. Never a part that holds the
 * way out: that is gone into instead.
 */
export function behind(screen: Element, root: Element): Element[] {
  const out: Element[] = []
  const take = (el: Element): void => {
    if (el.matches(WAY_OUT)) return
    if (el.querySelector(WAY_OUT)) for (const c of [...el.children]) take(c)
    else out.push(el)
  }
  for (let at: Element | null = screen; at && at !== root; at = at.parentElement) {
    for (const s of at.parentElement ? [...at.parentElement.children] : []) if (s !== at) take(s)
  }
  return out
}

const STOPS = 'button:not(:disabled), input:not(:disabled), textarea, select, summary, a[href], [tabindex="0"]'
const stopsIn = (el: Element): HTMLElement[] =>
  [...el.querySelectorAll<HTMLElement>(STOPS)].filter((x) => x.offsetParent !== null && x.tabIndex >= 0 && !x.closest('[inert]'))

const TERMINAL = '.xterm'
/** A terminal that is part of a harNES screen (the intro's), not a pane: it types like any box there. */
const OWN_TERMINAL = '[data-own-terminal]'
const inTerminal = (el: Element | null): boolean => !!el?.closest(TERMINAL) && !el.closest(OWN_TERMINAL)

const isBox = (el: Element | null): boolean => !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && !inTerminal(el)
/** Somebody is typing in one of harNES's own boxes: not a terminal's hidden one. */
export function typingInHarnes(doc: Pick<Document, 'activeElement'>): boolean {
  return isBox(doc.activeElement)
}

/** A pane is being opened: the keyboard will be its agent's, so whichever of harNES's boxes has it lets go. Every way in calls this. */
export function leaveBoxes(doc: Pick<Document, 'activeElement'> = document): void {
  if (typingInHarnes(doc)) (doc.activeElement as HTMLElement).blur()
}

/**
 * WHAT IS TYPED BETWEEN THE PRESS THAT OPENS A PANE AND THE PANE. There is no terminal
 * for it yet: letters went to the pane before it, or to the loading plate and nowhere.
 * They are collected here and handed to that pane's keeper (renderer/keeper), and to no
 * other's: opened twice in a row, each has its own. ENTER is not collected.
 */
export class Held {
  private text = ''
  /** Is this press kept from the page? A chord is not: another pane can be opened, or FIND. */
  takes(e: Pick<KeyboardEvent, 'type' | 'key' | 'metaKey' | 'ctrlKey' | 'isComposing'>): boolean {
    if (e.type !== 'keydown' || e.metaKey || e.ctrlKey || e.isComposing || /^(Shift|Alt|CapsLock|Fn|Dead|Process)$/.test(e.key)) return false
    if ([...e.key].length === 1) this.text += e.key
    else if (e.key === 'Backspace') this.text = [...this.text].slice(0, -1).join('')
    return true
  }
  add(text: string): void { this.text += text }
  /** Everything collected so far, once. */
  give(): string { const t = this.text; this.text = ''; return t }
}
/** The pane that is being opened now, the last one asked for. */
let held: { keys: Held; id: string | null } | null = null
/** The longest a pane that has opened may take to have the keyboard. */
const HELD_MS = 10_000
/** What the watcher below was given: which pane an element is in, and typing into one. */
let stage: Terminals | null = null
/** A pane is being opened. Call the answer with its id once its process runs, or null when it did not open. */
export function holdTyping(doc: Document = document): (id: string | null) => void {
  leaveBoxes(doc)
  const mine = { keys: new Held(), id: null as string | null }
  held = mine
  return (id) => {
    if (id === null) return void (held === mine && (held = null))
    mine.id = id
    keepFor(id, mine.keys.give())
    const from = performance.now()
    const look = (): void => {
      const at = doc.activeElement
      // It has the keyboard; or somebody went elsewhere, or opened another one.
      if (held === mine && ((at && stage?.paneOf(at) === id) || performance.now() - from > HELD_MS)) held = null
      const more = mine.keys.give()
      if (more) keepFor(id, more)
      if (held === mine) setTimeout(look, 15)
    }
    look()
  }
}

/** May a terminal take the focus now? */
export const mayTakeFocus = (doc: Page): boolean => !covered(doc) && !typingInHarnes(doc)

/** A chord of harNES's own, pressed in a terminal. */
export const isHarnesKey = (e: BoardKeyEvent): boolean =>
  (e.metaKey || (e.ctrlKey && e.key === 'Tab')) && boardKey(e) !== null

/** Does the agent get this key? Asked by every terminal for every key (xterm attachCustomKeyEventHandler). */
export const agentHears = (e: BoardKeyEvent, doc: Page): boolean => !covered(doc) && !isHarnesKey(e)

/** A key event, as much of it as the rule needs. */
export type PressEvent = BoardKeyEvent & Pick<KeyboardEvent, 'type' | 'repeat' | 'target'>

/**
 * WHOSE EACH PRESS IS, from the key going down until it is released. A terminal
 * is given a repeat, a keypress or a release only of a key that went down in
 * that same terminal while the agent could hear it.
 *
 * NO KEY STAYS DEAD: a new press is judged afresh, whatever is remembered of
 * the last one. macOS sends no release for a letter while ⌘ is held.
 */
export class Presses {
  /** Each key that is down, where it went down, and whether it is the agent's there. */
  private down = new Map<string, { at: EventTarget | null; agent: boolean }>()
  /**
   * The key that went down last and whose text is still to come: a keypress may
   * not say which it is. Null after that: a dictation tool sends text with no
   * key of its own, and it is not the last key's.
   */
  private last: string | null = null

  private agents(id: string, at: EventTarget | null): boolean {
    const d = this.down.get(id)
    return !!d && d.agent && d.at === at
  }

  /** May this event go on to what has the focus? `terminal`: that is a terminal. `unseen`: this key is not for it yet (Arrival). */
  passes(e: PressEvent, terminal: boolean, doc: Page, unseen: (key: string) => boolean = () => false): boolean {
    const id = e.code || e.key
    if (e.type === 'keyup') {
      const ok = !terminal || !this.down.has(id) || this.agents(id, e.target)
      this.down.delete(id)
      if (this.last === id) this.last = null
      // Letters released under ⌘ were never heard to be.
      if (e.key === 'Meta') for (const [k, d] of this.down) if (!d.agent) this.down.delete(k)
      return ok
    }
    if (e.type === 'keypress') {
      const of = this.down.has(id) ? id : this.last
      this.last = null
      return !terminal || of === null || this.agents(of, e.target)
    }
    // ⌘ with a key types nothing, so there is no text to wait for.
    this.last = e.metaKey ? null : id
    if (!e.repeat) {
      // Never a chord of harNES's or the Mac's, nor a key that types nothing by itself.
      if (terminal && !e.metaKey && !isHarnesKey(e) && !/^(Shift|Alt|Control|Meta|CapsLock|Fn)$/.test(e.key) && unseen(e.key)) {
        // Gone, not kept for later: its keypress, its repeats and its release go the same way.
        this.down.set(id, { at: e.target, agent: false })
        return false
      }
      this.down.set(id, { at: e.target, agent: terminal && agentHears(e, doc) })
      return true
    }
    // The board hears its own chords held down (⌘↑); the terminal refuses them itself.
    if (terminal) return isHarnesKey(e) || this.agents(id, e.target)
    // ENTER, SPACE and ESC do one thing a press: held, they would answer the question they opened.
    // In a box they are typing, if that is where they went down.
    const box = typingInHarnes(doc) && this.down.get(id)?.at === e.target ? doc.activeElement!.tagName : null
    if (e.key === 'Escape') return false
    if (e.key === 'Enter') return box === 'TEXTAREA'
    return e.key !== ' ' || box !== null
  }

  /** The window lost the keyboard: releases will not be heard. */
  clear(): void {
    this.down.clear()
    this.last = null
  }
}

/** How long after a pane was given the keyboard ENTER may not answer what it asks. A question that comes later is answered at once, as in any terminal. */
export const UNSEEN_MS = 1_000

/**
 * WHICH PANE HARNES HAS JUST GIVEN THE KEYBOARD TO, and when. ENTER on the World
 * Map goes to a pane; pressed twice, the second one said Yes to the permission
 * question waiting there. However it came: the map, NEXT, a quest's
 * row, CHATS, a banner, a window closed, a pane whose neighbour went. Only a
 * press on the pane itself is somebody looking at it already.
 */
export class Arrival {
  private pane: string | null = null
  private at = 0
  private touched: { pane: string; at: number } | null = null
  /** The last press was an ESC of harNES's: it closed something, or let go of a box. */
  private esc = false
  private byEsc = false

  came(pane: string, now: number): void {
    // A click on a pane of a split gives it the stage a moment later, and the keyboard once more.
    if (this.touched?.pane === pane && now - this.touched.at < UNSEEN_MS) return
    this.pane = pane
    this.at = now
    this.byEsc = this.esc
  }
  /** A key went down, and whether it was harNES's. */
  press(key: string, harnes: boolean): void { this.esc = harnes && key === 'Escape' }
  /** It has been drawn only now: the second counts from here. */
  drawn(pane: string, now: number): void {
    if (this.pane === pane) this.at = now
  }
  touch(pane: string, now: number): void {
    this.touched = { pane, at: now }
    if (this.pane === pane) this.pane = null
  }
  /** Something of harNES's opened over the board: a press on a pane before that says nothing about after. */
  covered(): void { this.touched = null }
  /** `pressed`: when the key went down, which a busy window may only hear of later. */
  unseen(pane: string | null, pressed: number): boolean {
    return pane !== null && pane === this.pane && pressed - this.at < UNSEEN_MS
  }
  /** The same second, for a second ESC after the one that gave this pane the keyboard. */
  escaped(pane: string | null, pressed: number): boolean { return this.byEsc && this.unseen(pane, pressed) }
}

/** Is this key, or this text (null), too early for the pane that has the keyboard? It is dropped then, never kept. */
export function tooEarly(key: string | null, pane: string | null, pressed: number, arrival: Arrival, on: Pick<Terminals, 'answers' | 'agent'>): boolean {
  if (pane === null || !arrival.unseen(pane, pressed)) return false
  if (on.answers(pane)) return true
  // With nothing asked, only a second ESC: it stops an agent at work.
  return key === 'Escape' && arrival.escaped(pane, pressed) && on.agent(pane)
}

/** What the watcher needs from the stage. */
export interface Terminals {
  /** The pane whose terminal holds this element, or null. */
  paneOf(el: Element): string | null
  /** Give a pane's terminal the focus, if it is on the stage. */
  focus(pane: string): boolean
  /** Is it asking something, a menu, a permission, a choice, so that any key would be an answer (core/cast keysAnswer)? */
  answers(pane: string): boolean
  /** Has it drawn what takes the keys: its prompt box, or a question? Always, for a plain terminal. */
  ready(pane: string): boolean
  /** An agent's pane, a shell's, or none that is known. */
  kind(pane: string): 'agent' | 'shell' | null
  /** Its agent is not running, and a plate says why. */
  stopped(pane: string): boolean
  /** Has nothing been drawn in it yet? */
  blank(pane: string): boolean
  /** Is an agent in front of it? In a plain terminal every ESC is the program's (vim). */
  agent(pane: string): boolean
  /** Send text to the agent as typed there. */
  type(el: Element, text: string): void
  /** The same, by its id, wherever the keyboard is. */
  put(pane: string, text: string): void
  /** The pane that has the stage now: where the keyboard goes when the one that had it is gone. */
  active(): string | null
}

/** A terminal asked for the focus and was refused: it gets it when the board is clear. */
let owed: string | null = null
/**
 * The board behind a screen is inert, and stays so for a moment after the screen has
 * gone (watchKeyboard `look`). Focus given in between is refused without a word: a
 * pane opened beside another (⌥⌘N) lost the keyboard to it that way.
 */
let boardShut = false
/** Take the focus for this pane, or have it wait. The one way harNES focuses a terminal. */
export function takeFocus(pane: string, focus: () => void, doc: Page = document): void {
  if (mayTakeFocus(doc) && !boardShut) {
    owed = null
    focus()
  } else if (covered(doc) || boardShut) owed = pane
}

/** Does this pane's agent ask something on its screen now? The card's HELP says so only seconds later. */
export const asksNow = (pane: string): boolean => !!stage && !stage.stopped(pane) && stage.answers(pane)

/** A screen of harNES's is about to go, and the keyboard is this new pane's from then on, whoever had it before. */
export function leaveTo(pane: string): void {
  keepFor(pane)
  takeFocus(pane, () => stage?.focus(pane))
}

/**
 * Keep the rule as things open and close. Watches the page for surfaces coming
 * and going, however they are drawn; what terminals print is not looked at.
 */
export function watchKeyboard(terminals: Terminals, doc: Document = document): () => void {
  stage = terminals
  let open = covered(doc)
  const arrival = new Arrival()
  /** The pane that had the keyboard when the first surface opened. */
  let had: string | null = null
  /** ...as it was before the press that is opening it: a button takes the focus first. */
  let pressed: string | null = null

  const pane = (): string | null => (doc.activeElement && inTerminal(doc.activeElement) ? terminals.paneOf(doc.activeElement) : null)

  /** The keys go to what is open: a terminal under it lets go. */
  const settle = (): void => {
    const top = openSurface(doc)
    const at = doc.activeElement
    if (!top || (at && at !== doc.body && !inTerminal(at))) return
    if (inTerminal(at)) (at as HTMLElement).blur()
    const box = top.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]') ?? top
    if (box.contains(doc.activeElement) && doc.activeElement !== doc.body) return
    if (!box.hasAttribute('tabindex')) box.tabIndex = -1
    box.focus({ preventScroll: true })
  }

  /**
   * STOPS AT BOTH ENDS OF THE PAGE while something is open. Past the last thing
   * TAB can reach, Chromium takes the focus out of the page, a moment later and
   * over anything done about it here. With these it lands on one, and onTab
   * puts it back inside. They are the way out of nothing, so never made inert.
   */
  const ends = [0, 1].map(() => {
    const s = doc.createElement('span')
    s.tabIndex = 0
    s.dataset['wayOut'] = ''
    s.setAttribute('aria-hidden', 'true')
    return s
  })
  const setEnds = (on: boolean): void => {
    if (on === ends[0]!.isConnected) return
    if (on) {
      doc.body.prepend(ends[0]!)
      doc.body.append(ends[1]!)
    } else for (const s of ends) s.remove()
  }

  /** What this made inert, to give back exactly that. */
  let shut: Element[] = []
  const shutBoard = (): void => {
    const screen = [...doc.querySelectorAll(SCREENS)].at(-1)
    const next = screen ? behind(screen, doc.body) : []
    for (const el of shut) if (!next.includes(el)) el.removeAttribute('inert')
    // One that was inert already is somebody else's (FitRow), and stays so after.
    const mine = next.filter((el) => shut.includes(el) || !el.hasAttribute('inert'))
    for (const el of mine) el.setAttribute('inert', '')
    shut = mine
    boardShut = mine.length > 0
  }

  const look = (): void => {
    const now = covered(doc)
    setEnds(now)
    shutBoard()
    if (now === open) {
      if (now) settle()
      return
    }
    open = now
    if (now) {
      arrival.covered()
      had = pane() ?? pressed
      settle()
      return
    }
    const back = owed ?? had
    const mine = back !== null
    owed = had = null
    if (typingInHarnes(doc)) return
    // Not taken from a keyboard user who opened it from a button: only given back to a pane that had it, or when nothing has it.
    if (!mine && doc.activeElement && doc.activeElement !== doc.body) return
    if (!(back && terminals.focus(back))) {
      const a = terminals.active()
      if (a) terminals.focus(a)
    }
  }

  /** Of harNES's own, what has the keyboard. */
  let mine: Element | null = null
  /** It went, and took the keyboard with it: if nothing else has it a moment later, the pane on the stage does. */
  const left = (): void => {
    setTimeout(() => {
      // The window itself may be behind another one: what had the keyboard has it still.
      if (!mine || covered(doc) || (doc.activeElement && doc.activeElement !== doc.body)) return
      mine = null
      const a = terminals.active()
      if (a) terminals.focus(a)
    }, 0)
  }
  const onIn = (e: FocusEvent): void => {
    arrive(e.target as Element)
    mine = inTerminal(e.target as Element) ? null : (e.target as Element)
  }
  // A box typed in and then clicked away from, onto nothing. A button is let go of as it was: only its going counts.
  const onOut = (e: FocusEvent): void => { if (isBox(e.target as Element)) left() }

  const seen = new MutationObserver((list) => {
    if (list.every((m) => inTerminal(m.target as Element))) return
    look()
    if (mine && !mine.isConnected) left()
  })
  seen.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'data-leaving'] })

  const stopKeepers = runKeepers({ ...terminals, here: (id) => pane() === id && !covered(doc) })
  /** tooEarly, but for a pane with a keeper: that judges every key itself, and loses no letter. */
  const early = (key: string | null, at: string | null, when: number): boolean =>
    !(at !== null && keeping(at) && !terminals.stopped(at)) && tooEarly(key, at, when, arrival, terminals)

  const arrive = (el: Element | null): void => {
    const p = el && inTerminal(el) ? terminals.paneOf(el) : null
    if (p === null) return
    arrival.came(p, performance.now())
    requestAnimationFrame(() => requestAnimationFrame(() => arrival.drawn(p, performance.now())))
  }
  const onPress = (e: Event): void => {
    // A press is somebody going elsewhere by themselves: what they type now is not for the pane that opened.
    const to = e.target as Element
    if (held?.id && !(inTerminal(to) && terminals.paneOf(to) === terminals.active())) held = null
    const p = inTerminal(e.target as Element) ? terminals.paneOf(e.target as Element) : null
    if (p !== null) arrival.touch(p, performance.now())
    pressed = pane()
    // Only for what this press opens.
    setTimeout(() => { pressed = null }, 500)
  }
  // A click on a terminal beside an open menu, or anything else that gives one the focus.
  const onFocus = (e: FocusEvent): void => {
    if (!covered(doc) || !inTerminal(e.target as Element)) return
    owed = terminals.paneOf(e.target as Element) ?? owed
    settle()
  }
  /** The pane that opened has the keyboard: what was collected for it goes to its keeper before the next letter does. */
  const arrived = (): void => {
    if (!held?.id || pane() !== held.id) return
    keepFor(held.id, held.keys.give())
    held = null
  }
  /** The last gate, for what is not a key: a paste, an input method, a dictated word. */
  const onText = (e: Event): void => {
    arrived()
    if (!inTerminal(e.target as Element)) return
    // A dictated "yes" is an answer as much as a typed one.
    if (!covered(doc) && !early(null, terminals.paneOf(e.target as Element), e.timeStamp)) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  /** TAB, judged by where it landed: a screen may move the focus itself, and only leaving it is put right. */
  const onTab = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || e.ctrlKey || e.metaKey || !covered(doc)) return
    const back = e.shiftKey
    setTimeout(() => {
      const top = openSurface(doc)
      if (!top || (doc.activeElement !== top && top.contains(doc.activeElement))) return
      const stops = stopsIn(top)
      ;(back ? stops.at(-1) : stops[0])?.focus()
    }, 0)
  }
  /** Before anything else on the page, so no handler acts on what is not its own. */
  const presses = new Presses()
  const onKey = (e: KeyboardEvent): void => {
    if (e.type === 'keydown') pressedAt(e.timeStamp)
    arrived()
    // Part of a composed letter (onCompose): the terminal would read it out of its box.
    if (held && (e.isComposing || e.keyCode === 229) && inTerminal(e.target as Element)) return e.stopImmediatePropagation()
    if (!typingInHarnes(doc) && held?.keys.takes(e)) {
      e.preventDefault()
      e.stopImmediatePropagation()
      return
    }
    const at = inTerminal(e.target as Element) ? terminals.paneOf(e.target as Element) : null
    // Before the press is judged: a second ESC is held to what the first one was. ⌘W closes with one of its own, which nobody pressed.
    if (e.type === 'keydown' && !e.repeat && e.isTrusted) arrival.press(e.key, at === null || covered(doc))
    if (presses.passes(e, inTerminal(e.target as Element), doc, (key) => early(key, at, e.timeStamp))) return
    e.preventDefault()
    e.stopImmediatePropagation()
  }
  const onAway = (): void => presses.clear()
  // The window came back, a banner clicked perhaps: what it shows is as new as a pane just opened.
  const onBack = (): void => arrive(doc.activeElement)
  const win = doc.defaultView!
  const keys = ['keydown', 'keypress', 'keyup'] as const
  for (const k of keys) win.addEventListener(k, onKey, true)
  win.addEventListener('blur', onAway)
  win.addEventListener('focus', onBack)
  /**
   * TEXT WITH NO KEY OF ITS OWN: dictation, the emoji picker, words sent whole.
   * xterm drops it while any key is down, a dictation shortcut being held or one
   * whose release it never heard. So it is sent from here, once, and xterm never
   * sees it. Not a composition's, which xterm reads itself, nor what a keypress
   * leaves in the box after xterm has sent it.
   */
  let composing = false
  let fromPress = false
  const onCompose = (e: Event): void => {
    // A pane is being opened: the letter is that one's, and the terminal it is composed in never hears of it.
    if (held && inTerminal(e.target as Element)) {
      e.stopImmediatePropagation()
      if (e.type !== 'compositionend') return
      held.keys.add((e as CompositionEvent).data)
      ;(e.target as HTMLTextAreaElement).value = ''
      return
    }
    if (e.type === 'compositionstart') composing = true
    // xterm reads what was composed a moment later, with anything typed right behind it.
    else setTimeout(() => { composing = false }, 0)
  }
  const onPressed = (e: KeyboardEvent): void => {
    fromPress = e.type === 'keypress'
    if (fromPress) setTimeout(() => { fromPress = false }, 0)
  }
  const onInsert = (e: InputEvent): void => {
    const ofPress = fromPress
    fromPress = false
    if (ofPress || composing || e.isComposing || e.inputType !== 'insertText' || !e.data || !inTerminal(e.target as Element)) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (held) return held.keys.add(e.data)
    terminals.type(e.target as Element, e.data)
  }
  const text = ['paste', 'beforeinput', 'compositionstart'] as const
  doc.addEventListener('pointerdown', onPress, true)
  doc.addEventListener('focusin', onFocus, true)
  doc.addEventListener('focusin', onIn, true)
  doc.addEventListener('focusout', onOut, true)
  doc.addEventListener('keydown', onTab, true)
  for (const t of text) doc.addEventListener(t, onText, true)
  // After onText: what is covered is refused there and never gets this far.
  doc.addEventListener('beforeinput', onInsert, true)
  for (const k of keys) doc.addEventListener(k, onPressed, true)
  for (const c of ['compositionstart', 'compositionend']) doc.addEventListener(c, onCompose, true)
  look()
  return () => {
    seen.disconnect()
    stopKeepers()
    setEnds(false)
    for (const k of keys) win.removeEventListener(k, onKey, true)
    win.removeEventListener('blur', onAway)
    win.removeEventListener('focus', onBack)
    for (const el of shut) el.removeAttribute('inert')
    boardShut = false
    doc.removeEventListener('keydown', onTab, true)
    doc.removeEventListener('pointerdown', onPress, true)
    doc.removeEventListener('focusin', onFocus, true)
    doc.removeEventListener('focusin', onIn, true)
    doc.removeEventListener('focusout', onOut, true)
    for (const t of text) doc.removeEventListener(t, onText, true)
    doc.removeEventListener('beforeinput', onInsert, true)
    for (const k of keys) doc.removeEventListener(k, onPressed, true)
    for (const c of ['compositionstart', 'compositionend']) doc.removeEventListener(c, onCompose, true)
  }
}

/**
 * The stage - the real terminal.
 *
 * xterm.js instances live in a module-level map, NOT in React state: re-rendering
 * must never dispose or recreate a terminal, and dispose order is a tested concern.
 * The DOM renderer is used deliberately; the beta CanvasAddon accounted for most of an earlier
 * tool's hardest renderer bugs and is not adopted here.
 */

import { CUT_OFF_SAY, CUT_OFF_SHORT } from '@core/cutOff'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { isImageAttachment } from '@core/attachments'
import '@xterm/xterm/css/xterm.css'
import { HELD_ALONE, START_COLS, START_ROWS } from '@core/stage'
import { systemToXtermTheme, terminalFontFamily } from '@core/theme'
import { FLOW_ACK_EVERY } from '@core/flow'
import { DEFAULT_SCROLLBACK } from '@core/settings'
import { getSystem } from '../../systems'
import type { TerminalFontSetting } from '@core/theme'
import { statusLabel } from '@core/status'
import { PORT_ARM_MS, portStopPress } from '@core/ports'
import { ledgerShows } from '@core/ledgerFit'
import { PortsMeasure, StagePorts } from './StagePorts'
import { PaneMenu } from './PaneMenu'
import { useLedgerFit } from './useLedgerFit'
import { runsOnLine, runsOnParts } from '@core/runsOn'
import { COPY_FAILED_NOTICE } from '@core/worktree'
import { agentHears, takeFocus } from '../keyboard'
import { kept } from '../keeper'
import { rlog } from '../log'
import type { NotRunning, Session, StagePane } from '@shared/types'
import { getAdapter } from '../../agents'

interface Held {
  term: Terminal
  fit: FitAddon
  attached: HTMLElement | null
  /** The number of the last output it has parsed (main/screens): what a report of its screen is of. */
  print?: number
}

/** Module-level, never React state. */
const terminals = new Map<string, Held>()
/** Panes with no agent running (Session.notStarted), and what ENTER does there: the plate's button. */
const stoppedPanes = new Map<string, () => void>()

/**
 * THE PANE IS THERE AND ITS AGENT IS NOT RUNNING: why, the last it printed, and
 * the one thing to do. Over the terminal, which keeps the keyboard, so ENTER is
 * heard there and nothing else is: there is no agent to type to.
 */
function StoppedPlate({ id, why, active }: { id: string; why: NotRunning; active: boolean }) {
  const again = useCallback(() => {
    void window.harnes.tryStart([id])
    getTerminal(id)?.focus()
  }, [id])
  useEffect(() => {
    stoppedPanes.set(id, again)
    return () => { if (stoppedPanes.get(id) === again) stoppedPanes.delete(id) }
  }, [id, again])
  return (
    <div className="stopped" role="status">
      <span className="stopped-k silk">{why.why === 'ended' ? 'STOPPED' : 'NOT STARTED'}</span>
      <span className="stopped-say">{why.say.replace(/ (\S+)$/, '\u00a0$1')}</span>
      {why.file ? <span className="stopped-file">{why.file}</span> : null}
      {why.lines?.length ? <pre className="stopped-lines" aria-label="The last lines on its screen">{why.lines.join('\n')}</pre> : null}
      <button type="button" className="stopped-try" onClick={again}>
        {why.why === 'ended' ? 'OPEN IT AGAIN' : 'TRY AGAIN'}
        {active ? <span className="d-key">ENTER</span> : null}
      </button>
    </div>
  )
}

/** For renderer/keyboard: which pane an element is in, giving one the focus, and typing into one. */
export const stageTerminals = {
  paneOf(el: Element): string | null {
    for (const [id, h] of terminals) if (h.term.element?.contains(el)) return id
    return null
  },
  focus(id: string): boolean {
    const t = terminals.get(id)?.term
    if (!t?.element?.isConnected) return false
    t.focus()
    return true
  },
  type(el: Element, text: string): void {
    for (const h of terminals.values()) if (h.term.element?.contains(el)) return h.term.input(text, true)
  },
  put(id: string, text: string): void { terminals.get(id)?.term.input(text, true) },
}

export function getTerminal(sessionId: string): Terminal | undefined {
  return terminals.get(sessionId)?.term
}

/**
 * Build a terminal for a session, WITHOUT attaching it to the DOM.
 *
 * Every session gets one from its first byte of output, whether or not it is on
 * screen, because the terminal's rendered buffer is the only faithful picture of
 * what a pane is showing. Attaching happens later, when a Stage renders it.
 */
/** How much history a terminal keeps. See Settings.scrollback. */
let scrollback = DEFAULT_SCROLLBACK

/** For every terminal now and every one to come. Cutting it trims what they hold. */
export function setScrollback(lines: number): void {
  scrollback = lines
  for (const { term } of terminals.values()) term.options.scrollback = lines
}

/** `as`: the pane whose size it starts at, so what its process prints first is drawn at the width it was printed for (core/stage takesPlaceOf). */
export function ensureTerminal(sessionId: string, systemId: string, font: TerminalFontSetting, as: string | null = null): Held {
  let held = terminals.get(sessionId)
  if (held) return held
  const system = getSystem(systemId)
  const like = as === null ? undefined : terminals.get(as)?.term
  const term = new Terminal({
    cols: like?.cols ?? START_COLS,
    rows: like?.rows ?? START_ROWS,
    fontFamily: terminalFontFamily(system, font),
    fontSize: 13,
    lineHeight: 1.2,
    theme: systemToXtermTheme(system),
    cursorBlink: true,
    scrollback,
    allowProposedApi: true,
    // EMBEDDED LINKS TOO. The addon below finds URLs written out as text; a
    // program can also print a hyperlink (OSC 8), which Claude Code does for
    // the links it writes. Those never reach the addon - xterm handles them
    // itself, and with no handler set it asks "navigate to…?" and calls
    // window.open, which Electron turns into a bare app window with none of
    // the browser's sign-ins. Both kinds take the same road out.
    linkHandler: {
      activate: (_e, uri) => void window.harnes.openUrl(uri),
      allowNonHttpProtocols: false,
    },
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  // LINKS ARE LINKS. Terminal.app underlines a URL and opens it on Cmd-click;
  // an agent that answers with a link to what it just published is answering
  // with something you should be able to click. The addon finds URLs in the
  // rendered rows, and main opens them in the default browser - never inside
  // the app, which has no business rendering a web page.
  term.loadAddon(new WebLinksAddon((_e, uri) => void window.harnes.openUrl(uri)))
  // Not yet the agent's, while it starts or asks its first question: renderer/keeper.
  term.onData((data) => { if (!kept(sessionId, data)) window.harnes.write(sessionId, data) })
  // WHOSE KEY IT IS, asked before the terminal reads it (renderer/keyboard): not
  // the agent's while a screen or menu is open, nor when it is harNES's own chord.
  term.attachCustomKeyEventHandler((e) => {
    const again = stoppedPanes.get(sessionId)
    if (!again || !agentHears(e, document)) return agentHears(e, document)
    // Its agent is not running: ENTER is the plate's button, once a press that went down here.
    e.preventDefault()
    if (e.type === 'keydown' && e.key === 'Enter' && !e.repeat) again()
    return false
  })
  // And every way harNES gives a terminal the focus goes through the same rule.
  const focus = term.focus.bind(term)
  term.focus = () => takeFocus(sessionId, focus)
  // THE SCREEN REPORTS ITSELF, rather than being polled.
  //
  // main runs the status scan on the pane's RENDERED screen, and the renderer is
  // the only process that has one - so this hop is on the critical path for
  // every status change. It used to be a one-second interval, which put up to a
  // second of pure lag in front of thresholds that are already deliberately
  // slow: a pane that started printing could sit on IDLE for a second before the
  // 800ms streak had even begun counting.
  //
  // onWriteParsed fires when xterm has finished applying a write, which is
  // exactly when the screen last changed. Debounced, because a busy agent writes
  // many times a frame and the scan does not need to see every one of them.
  term.onWriteParsed(() => scheduleReport(sessionId))
  held = { term, fit, attached: null }
  terminals.set(sessionId, held)
  return held
}

/**
 * Put a terminal's element into this host.
 *
 * MOVED, NEVER RE-OPENED, and that distinction is the whole of this function.
 * xterm's `open()` RETURNS EARLY when the terminal already has an element -
 * read its source: the second call only updates the window reference and then
 * returns, so it never appends anything to the new parent. Calling it again is
 * a silent no-op.
 *
 * That mattered because switching panes REMOUNTS the stage: the visible set
 * changes, React drops the old pane's host div and builds a fresh one when it
 * comes back, so `attached` is stale by construction on every return visit.
 * The terminal was then still parented to a div that had been thrown away -
 * PTY alive, buffer intact, and none of it in the document. The pane rendered
 * black for ever, and the only tell was that content had been there a moment
 * before you clicked away.
 *
 * Moving the element keeps everything: the rendered rows, the scrollback, the
 * textarea that has focus. The caller refits afterwards, because the geometry
 * was measured against the box it just left.
 */
export function attachTerminal(
  term: { element?: HTMLElement | undefined; open(parent: HTMLElement): void },
  host: HTMLElement,
): 'opened' | 'moved' {
  const el = term.element
  if (el) {
    host.appendChild(el)
    return 'moved'
  }
  term.open(host)
  return 'opened'
}

/**
 * Pending screen reports, one timer per pane.
 *
 * 80ms is under a frame at 12fps and far below every threshold that consumes
 * it, so it costs nothing in responsiveness while collapsing a burst of writes
 * into one scan.
 */
const REPORT_DEBOUNCE_MS = 80
const reportTimers = new Map<string, ReturnType<typeof setTimeout>>()

/** Its screen as it is, with how much of what main sent is in it. */
export function reportNow(sessionId: string): void {
  const text = screenText(sessionId)
  if (text !== null) window.harnes.reportScreen(sessionId, text, terminals.get(sessionId)?.print)
}

function scheduleReport(sessionId: string): void {
  if (reportTimers.has(sessionId)) return
  reportTimers.set(
    sessionId,
    setTimeout(() => {
      reportTimers.delete(sessionId)
      reportNow(sessionId)
    }, REPORT_DEBOUNCE_MS),
  )
}

/** `parsed` runs once xterm has applied the chunk, when the screen reflects it. */
export function writeToTerminal(sessionId: string, chunk: string, parsed?: () => void, print?: number): void {
  const held = terminals.get(sessionId)
  if (!held) {
    // Nothing will ever parse it, so main must not wait to hear that it has.
    window.harnes.outputAck(sessionId, chunk.length)
    return
  }
  // SAID AFTER PARSING, not on arrival: that is what makes this flow control, and it
  // goes in batches because a callback per chunk would be work for no one.
  const done = (): void => {
    if (print !== undefined) held.print = print
    parsed?.()
  }
  const owed = (unacked.get(sessionId) ?? 0) + chunk.length
  if (owed < FLOW_ACK_EVERY) {
    unacked.set(sessionId, owed)
    held.term.write(chunk, done)
    return
  }
  unacked.set(sessionId, 0)
  held.term.write(chunk, () => {
    done()
    window.harnes.outputAck(sessionId, owed)
  })
}

/** Output handed to a terminal that main has not been told about yet. */
const unacked = new Map<string, number>()

/** Which agent runs in this pane, or null for a plain shell. */
function agentOf(pane: StagePane): string | null {
  return pane.kind === 'agent' ? (pane as Session).agentId : null
}

/**
 * Files dropped or pasted onto a pane, handed to main, which puts them in the way
 * that pane's program takes them, sees that they arrived and says so when they
 * did not (main/attach). A File with no path of its own (pasted data, a drag out
 * of a browser) is saved under ~/.harnes/attachments first. Null: it went well,
 * or main has said what did not; 'unread': nothing here could be read.
 */
export async function attachFiles(sessionId: string, files: FileList | File[], urls: readonly string[] = []): Promise<'unread' | null> {
  const out: Array<{ path: string; picture: boolean }> = urls.map((path) => ({ path, picture: isImageAttachment(null, path) }))
  let unread = 0
  for (const file of Array.from(files)) {
    let onDisk = window.harnes.pathForFile(file)
    if (!onDisk) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        if (bytes.byteLength > 0) onDisk = await window.harnes.saveAttachment(bytes, file.type || 'application/octet-stream')
      } catch (err) {
        rlog.warn('drop-unread', { pane: sessionId, err: String((err as Error)?.name ?? err) })
      }
    }
    if (onDisk) out.push({ path: onDisk, picture: isImageAttachment(file.type, onDisk) })
    else unread += 1
  }
  if (out.length > 0) await window.harnes.attach(sessionId, out)
  return unread > 0 ? 'unread' : null
}

/**
 * The pane's RENDERED screen, as text.
 *
 * This is what the status scan must read. The raw PTY byte stream is not the
 * layout: a full-screen TUI positions the cursor constantly, so bytes arrive in an
 * order that has nothing to do with what the user sees, and a pattern matched
 * against the stream misses prompts that are plainly on screen.
 */
export function screenText(sessionId: string): string | null {
  const held = terminals.get(sessionId)
  if (!held) return null
  const buf = held.term.buffer.active
  const lines: string[] = []
  const start = buf.baseY
  const end = start + held.term.rows
  for (let y = start; y < end; y++) {
    const line = buf.getLine(y)
    if (line) lines.push(line.translateToString(true))
  }
  return lines.join('\n')
}

export function disposeTerminal(sessionId: string): void {
  const held = terminals.get(sessionId)
  if (!held) return
  // Order matters: drop the map entry first so nothing can write into a disposing
  // terminal, then dispose the addon before the terminal that owns it.
  terminals.delete(sessionId)
  unacked.delete(sessionId)
  const pending = reportTimers.get(sessionId)
  if (pending) {
    clearTimeout(pending)
    reportTimers.delete(sessionId)
  }
  try {
    held.fit.dispose()
  } catch {
    /* already gone */
  }
  try {
    held.term.dispose()
  } catch {
    /* already gone */
  }
}

/**
 * Fit a terminal to its box - and then CHECK the result against the box.
 *
 * A FIT IS A PROPOSAL, NOT A MEASUREMENT. The addon divides the box by an
 * unrounded cell height while the renderer draws each row at a rounded one, so
 * over forty-odd rows the two arithmetics disagree by more than a row and the
 * grid comes out TALLER than the box it was measured for. `.term` clips, so the
 * overflow is simply never drawn, and the row that falls off is always the LAST
 * one - which in a shell is always the prompt. The pane reads as hung when it is
 * only cut off.
 *
 * The correction is measured from the rendered screen rather than recomputed
 * from the font: that element's height IS what the renderer decided, and a
 * second arithmetic disagreeing with the DOM is what caused this in the first
 * place. When the fit was already right it does nothing.
 *
 * ONE FUNCTION, because there are two places that fit - a resize and a font
 * change - and a correction applied in only one of them is a bug that comes
 * back the next time you change the type size.
 */
function fitToBox(held: Held, sessionId: string): void {
  const host = held.attached
  try {
    held.fit.fit()
    const screen = held.term.element?.querySelector('.xterm-screen') as HTMLElement | null
    const before = held.term.rows
    const box = host?.clientHeight ?? 0
    if (screen && before > 0 && screen.offsetHeight > 0 && box > 0) {
      const cell = screen.offsetHeight / before
      const fits = Math.max(1, Math.floor(box / cell))
      if (fits < before) {
        // Suppressed to one line a minute per pane: dragging the window resizes
        // continuously and this runs on every frame of it.
        rlog.once('info', `fit:${sessionId}`, 'stage-fit-trim', {
          pane: sessionId, before, fits, box, cell: Math.round(cell * 100) / 100,
        })
        // The rows are about to be reflowed under it, so the selection's own
        // coordinates stop describing the text it was taken from. Cleared
        // BEFORE the resize, so the layer is never repainted from stale ones.
        held.term.clearSelection()
        held.term.resize(held.term.cols, fits)
      }
    }
    // A 0x0 fit permanently blanks the view; refuse to propagate one.
    const { cols, rows } = held.term
    if (cols > 0 && rows > 0) window.harnes.resize(sessionId, cols, rows)
  } catch {
    /* not laid out yet; the next fit picks it up */
  }
}

export function applyTerminalTheme(
  systemId: string,
  font: TerminalFontSetting,
  fontSize?: number,
): void {
  const system = getSystem(systemId)
  const theme = systemToXtermTheme(system)
  const family = terminalFontFamily(system, font)
  // Entries, not values: the PTY is told its new size by session id, and the map
  // key is the only place that id exists.
  for (const [sessionId, held] of terminals.entries()) {
    held.term.options.theme = theme
    // THE FAMILY COUNTS AS A RESIZE. This refit used to fire only when the SIZE
    // changed, which quietly broke the one control that changes the family:
    // VT323 and JetBrains Mono have different cell metrics, so switching face
    // left rows and columns measured for the font that is no longer there. The
    // grid then disagreed with the box - too many columns for the width - and
    // the PTY had been told a width the pane does not have, so the agent kept
    // wrapping to it.
    const changed =
      held.term.options.fontFamily !== family ||
      (Boolean(fontSize) && held.term.options.fontSize !== fontSize)
    held.term.options.fontFamily = family
    if (fontSize) held.term.options.fontSize = fontSize
    if (!changed) continue
    fitToBox(held, sessionId)
  }
}

/** Keys that are only held: pressing one is not using the pane. */
const MODIFIERS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn'])

export function Stage({
  session,
  systemId,
  terminalFont,
  terminalFontSize,
  pinned = false,
  onStart,
  spellBar,
  zoom,
  eject,
  paneChip,
  topic,
  paneActions,
  menuItems,
  starting = false,
  split = false,
  held = false,
}: {
  /**
   * More than one pane on the stage. The ledger is one row here too (see
   * core/ledgerFit); StageArea still gives every pane's ledger the height of
   * the tallest, so the terminals in a split all start on the same line.
   */
  split?: boolean
  /** The active pane, held open by SPLIT: it stays when another card is clicked. */
  held?: boolean
  /**
   * The agent is booting and has drawn nothing yet: woken from STANDBY or just
   * loaded. A plate says so, because a blank terminal after a click reads as
   * the click not having worked - and a parked pane takes a few seconds to
   * start by design, longer on a busy machine.
   */
  starting?: boolean
  /**
   * The pane to draw - a party session or a plain terminal.
   *
   * TYPED AS THE OVERLAP, not as a Session. The stage needs a title, a slot, a
   * status word and an id, and both kinds of pane have exactly that; asking for
   * a Session here would have meant inventing a fake one for every terminal.
   */
  session: StagePane | null
  systemId: string
  terminalFont: TerminalFontSetting
  /** Type size for the terminal only; the chrome never scales. */
  terminalFontSize: number
  /** A pinned pane stays visible but reads as subordinate to the active one. */
  pinned?: boolean
  /**
   * The terminal's zoom, drawn on this window's own title bar.
   *
   * Passed in for the same reason the spell bar is: the control belongs to the
   * thing it changes - the type inside THIS window - but only the app knows
   * which pane is active and what size is set. Given to the active pane alone;
   * four split panes would otherwise show four copies of one global control.
   */
  zoom?: React.ReactNode
  /** What the empty state's PRESS START does. Only reachable with no session. */
  onStart?: () => void
  /**
   * EJECT, drawn on the title bar of the active pane only, beside the status
   * word. Built by the app for the same reason the zoom is: only the app knows
   * which pane is active and whether the chord has armed it.
   */
  eject?: React.ReactNode
  /**
   * The spell bar, rendered along the bottom edge INSIDE this window.
   *
   * Passed in rather than built here: the bar belongs to the pane it types into,
   * but only the app knows which pane is focused and what is equipped. Only the
   * active pane is given one - a bar on every split pane would be four copies of
   * one control, three of which do nothing you asked for.
   */
  spellBar?: React.ReactNode
  /** Summons: the duo's chip on the ledger's second row, and the active pane's controls. */
  paneChip?: React.ReactNode
  /** What a feature says this pane is on now; drawn before the agent's own title. */
  topic?: string | null
  paneActions?: React.ReactNode
  /** Only in the ▾ pane menu, never on the bar: OPEN IN the other agent. */
  menuItems?: React.ReactNode
}) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const paneRef = useRef<HTMLDivElement | null>(null)
  /** Somebody used this pane: a reply waiting here has been seen. Said only while one is. */
  const waitingId = session && session.status === 'needs-you' && (session as Partial<Session>).needsReason === 'done' ? session.id : null
  const used = () => { if (waitingId) window.harnes.markSeen(waitingId) }
  /** The port whose STOP is armed (first press of its ✕), or null. See core/ports portStopPress. */
  const [portArmed, setPortArmed] = useState<number | null>(null)
  useEffect(() => {
    if (portArmed === null) return
    const t = setTimeout(() => setPortArmed(null), PORT_ARM_MS)
    return () => clearTimeout(t)
  }, [portArmed])
  /** The one-row ledger: what gives way, and how far. See core/ledgerFit. */
  const { rowRef: ledgerRowRef, measureRef: ledgerMeasureRef, level: ledgerLevel, keep: ledgerKeep, over: ledgerOver } = useLedgerFit()

  // A paste of files; xterm's own paste keeps the text case. Drops are the whole
  // window's, not the pane's: renderer/drop.
  useEffect(() => {
    const host = hostRef.current
    if (!host || !session) return
    const id = session.id
    const onPaste = (e: ClipboardEvent) => {
      const files = e.clipboardData?.files
      if (!files || files.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      void attachFiles(id, files)
    }
    host.addEventListener('paste', onPaste, true)
    return () => host.removeEventListener('paste', onPaste, true)
  }, [session?.id])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !session) return

    const held = ensureTerminal(session.id, systemId, terminalFont)

    if (held.attached !== host) {
      attachTerminal(held.term, host)
      held.attached = host
      /**
       * A SELECTION DOES NOT SURVIVE BEING MOVED.
       *
       * The element is carried between hosts rather than reopened (see
       * attachTerminal), which keeps the rows, the scrollback and the focus -
       * and also keeps whatever the selection layer had already painted, in a
       * box that has just been re-measured underneath it. What was left was a
       * blue plate sitting at a fixed height on the screen while the text
       * scrolled past behind it: no longer over the words it was taken from,
       * and impossible to get rid of because nothing in the app had ever
       * cleared a selection.
       *
       * Dropping it on the move is the honest reading of the gesture. You
       * selected some text in a pane; you have now gone somewhere else and come
       * back. A highlight that outlives that is not your selection any more, it
       * is a leftover.
       *
       * CLEARING IS ALL THAT HAPPENS HERE. The first version of this also
       * forced `refresh(0, rows - 1)` to be sure the painted layer went with
       * the model - and that blanked the pane on every return visit, because a
       * repaint demanded before the moved element has been laid out in its new
       * host renders against geometry that is not there yet. It is the same
       * hazard attachTerminal is written around, arriving one line later.
       * A check in the running app caught it. Nothing is needed: clearSelection
       * repaints the selection layer itself, and the fit that follows this
       * repaints the rest.
       */
      held.term.clearSelection()
    }

    const doFit = () => fitToBox(held, session.id)

    doFit()
    // ONLY THE ACTIVE PANE TAKES THE KEYBOARD. Every pane that mounted took it,
    // so a summon's partner split in beside you stole the typing from the pane
    // that called it (live test 2026-12-04, issue 6), and a restored board
    // left the keys with whichever pane happened to mount last.
    if (!pinned) held.term.focus()

    const ro = new ResizeObserver(doFit)
    ro.observe(host)
    return () => ro.disconnect()
  }, [session?.id, systemId, terminalFont, terminalFontSize])

  /** A pane that was beside the active one and is now the one you are in: nothing above mounts again, so it takes the keyboard here. */
  const wasPinned = useRef(pinned)
  useEffect(() => {
    const took = wasPinned.current && !pinned
    wasPinned.current = pinned
    if (took && session) terminals.get(session.id)?.term.focus()
  }, [pinned, session?.id])

  useEffect(() => {
    applyTerminalTheme(systemId, terminalFont, terminalFontSize)
  }, [systemId, terminalFont, terminalFontSize])

  if (!session) {
    return (
      /* THE EMPTY STAGE TAKES A FOLDER: dragging the one you are looking at onto
         the screen that has nothing on it needs no teaching. See renderer/drop. */
      <div className="stage">
        {/*
          A real button, not a caption. This said PRESS START and then ignored
          every press: no click handler, nothing bound to Enter or Space, so the
          only ways in were two chords and a button in the other rail. An empty
          state that names an action has to perform it.
        */}
        <button type="button" className="stage-empty" onClick={onStart} autoFocus>
          <span className="blink">PRESS START</span>
          <span className="stage-empty-hint">
            ENTER, ⌘N, or drop a folder here
          </span>
        </button>
      </div>
    )
  }

  // A terminal has no model; an agent says what it runs on once its record does.
  const agent = session.kind === 'agent' ? (session as Session) : null
  const runs = agent ? runsOnParts(agent) : null
  // Only once the model is known: an effort with no model beside it says little.
  const stageRuns = agent && runs?.model ? { line: runsOnLine(agent)!, full: runs.full } : null

  const shows = ledgerShows(ledgerLevel, ledgerKeep)
  const stopPort = (port: number) => {
    const next = portStopPress(portArmed, port)
    setPortArmed(next.armed)
    if (next.stop) void window.harnes.killPort(session.id, port)
  }
  const disarmPort = (port: number) => setPortArmed((a) => (a === port ? null : a))
  const portChips = (
    <StagePorts ports={session.ports} mode={shows.ports} armedPort={portArmed} onStop={stopPort} onDisarm={disarmPort} />
  )
  const hasAbout = !!topic || !!(session.aiTitle && session.aiTitle !== topic)
  const modelText = !stageRuns ? null : shows.model === 'full' ? stageRuns.line : shows.model === 'short' ? (runs?.model ?? null) : null
  // The controls: a feature's actions, then the zoom and EJECT together. From
  // PANE_MENU on, the zoom and the actions fold into the ▾ pane menu, and at
  // EJECT_MENU so does EJECT. The row keeps every piece drawn, hidden by the
  // ledger's attributes, so each can still be measured in every form; the
  // menu draws its own copies, wired to the same handlers.
  const inMenu = shows.menu && (zoom || eject || (paneActions && shows.actions === 'menu')) ? (
    <PaneMenu>
      {paneActions && shows.actions === 'menu' ? <span className="pane-menu-actions">{paneActions}</span> : null}
      {menuItems ? <span className="pane-menu-open">{menuItems}</span> : null}
      {zoom && shows.zoom === 'menu' ? <span className="pane-menu-zoom">{zoom}</span> : null}
      {eject && shows.eject === 'menu' ? <span className="pane-menu-eject">{eject}</span> : null}
    </PaneMenu>
  ) : null
  const controls =
    paneActions || zoom || eject ? (
      <span className="ledger-right">
        {paneActions ? <span className="ledger-actions">{paneActions}</span> : null}
        {zoom || eject ? (
          <span className="ledger-own">
            {inMenu}
            {zoom ? <span className="ledger-zoom">{zoom}</span> : null}
            {eject ? <span className="ledger-eject">{eject}</span> : null}
          </span>
        ) : null}
      </span>
    ) : null

  return (
    <div
      className={`stage ${pinned ? 'pinned' : ''}`}
      ref={paneRef}
      // A reply that finished with nobody there stays DONE until its pane is used: clicked, typed in or scrolled.
      onPointerDownCapture={used}
      onWheelCapture={used}
      onKeyDownCapture={(e) => { if (!e.metaKey && !MODIFIERS.has(e.key)) used() }}
    >
      {/* THE LEDGER. One band across the top of the window, on the bar fill,
          the way the spell bar is a window of its own along the foot. Nothing
          sits over the text. */}
      {/* ONE ROW, AT EVERY WIDTH. It wrapped: `flex-wrap: wrap` dropped the
          controls onto a second line whenever the name, the ports and the
          controls together were wider than the pane, and a split drew three
          fixed rows. Now things give way in a fixed order instead - the
          subtitle, the ports' tool names, the ports into one menu, the model's
          effort, the model, a feature's tags, its long words, then its
          controls (unless they are live ones, which are never hidden), then
          the name, keeping P22 and a few letters, then live controls go to
          their glyphs. The zoom and EJECT never change. See core/ledgerFit.

          The state is the COLOUR OF THE SLOT CHIP, not a word on its own line:
          the party rail already says it on the card for this pane. */}
      <div
        className={`ledger${split ? ' split' : ''}${ledgerOver ? ' over' : ''}`}
        data-fit={ledgerLevel}
        data-tags={shows.tags ? 'on' : 'off'}
        data-actions={shows.actions}
        data-name={shows.name}
        data-chip={shows.chip}
        data-zoom={shows.zoom}
        data-eject={shows.eject}
      >
        <div className="ledger-inner">
        <div className="ledger-row" ref={ledgerRowRef} data-has-about={hasAbout ? '1' : '0'}>
          <span
            className="stage-title"
            style={{ color: pinned ? 'var(--hn-text-dim)' : 'var(--hn-text)' }}
            // THE WHOLE LINE ON HOVER: in a narrow pane the subtitle and model
            // give way first, and this is where what they said can still be read.
            title={[`P${session.slot} ${session.title}`, topic, session.aiTitle && session.aiTitle !== topic ? session.aiTitle : null, stageRuns?.full ?? stageRuns?.line]
              .filter(Boolean).join('\n')}
          >
            {/* SPLIT, not PIN. This badge marks a pane held on the stage while
                something else is active - which the footer has called SPLIT
                since the two senses of "pin" were separated. The word PIN is
                retired; a favorite is a star. */}
            {pinned ? <span className="skey stage-split">SPLIT</span> : null}
            {/* LIT AT THE PRESS. Until another card is clicked nothing else on the stage
                moves, and SPLIT read as doing nothing (2026-12-23). */}
            {held ? <span className="skey stage-split held">SPLIT</span> : null}
            {/* P, for every pane. The slot is DIM and the name BRIGHT, which is
                the separation a dot was standing in for. */}
            <span
              className="skey"
              data-ledger="slot"
              title={statusLabel(session.status, session.needsReason)}
              style={{
                color:
                  session.status === 'working'
                    ? 'var(--hn-working-text)'
                    : session.status === 'idle'
                      ? 'var(--hn-idle)'
                      : 'var(--hn-danger-text)',
              }}
            >
              P
              {session.slot}
            </span>
            {/* THE NAME KEEPS ITS SPACE. It is what you tell panes apart by;
                it truncates only when every other level has given way. */}
            <span className="stage-name">{session.title}</span>
            {/* The conversation's own name, beside the project rather than in
                place of it. The first thing to give way. */}
            {shows.about && topic ? <span className="stage-about" data-ledger="about">{topic}</span> : null}
            {shows.about && session.aiTitle && session.aiTitle !== topic ? (
              <span className="stage-about" data-ledger="about" style={topic ? { opacity: 0.8 } : undefined}>
                {topic ? `started as ${session.aiTitle}` : session.aiTitle}
              </span>
            ) : null}
            {/* What its agent is running on, off its own record - the same
                words the quest log puts under the pane's title bar. */}
            {modelText ? (
              <span className="stage-about stage-runs" data-ledger="model" title={stageRuns?.full ?? undefined}>
                {modelText}
              </span>
            ) : null}
            {/* ASKED FOR A SEPARATE COPY AND DID NOT GET ONE. Said here, in the
                danger colour, because the launch never stops for it. Never
                gives way. */}
            {agent?.copyFailed ? (
              <span className="stage-about stage-warn" style={{ color: 'var(--hn-danger-text)' }}>
                {COPY_FAILED_NOTICE}
              </span>
            ) : null}
          </span>
          {paneChip ? <span className="ledger-chip">{paneChip}</span> : null}
          {portChips}
          {controls}
          {/* Every form of the pieces that give way, drawn unseen, so the
              ledger knows what each would cost before choosing. */}
          <span className="ledger-measure" data-measure-box aria-hidden ref={ledgerMeasureRef}>
            <PortsMeasure ports={session.ports} armedPort={portArmed} />
            <button type="button" className="stage-eject pane-menu-btn" data-measure="menu" tabIndex={-1}>▾</button>
            {stageRuns ? (
              <>
                <span className="stage-about stage-runs" data-measure="model-full">{stageRuns.line}</span>
                {runs?.model ? <span className="stage-about stage-runs" data-measure="model-short">{runs.model}</span> : null}
              </>
            ) : null}
          </span>
        </div>
        </div>
      </div>
      {/* It came back without its chat. A line of its own: the title bar has no room for a sentence. */}
      {agent?.lostChat ? <div className="stage-note" role="status">{agent.lostChat}</div> : null}
      {agent?.cutOff && !agent.notStarted ? <div className="stage-note" role="status" title={CUT_OFF_SAY}><span className="stage-note-long">{CUT_OFF_SAY}</span><span className="stage-note-short">{CUT_OFF_SHORT}</span></div> : null}
      {held && !split ? <div className="stage-note" role="status" title={HELD_ALONE.join(' ')}>{HELD_ALONE[0]} <span className="stage-note-more">{HELD_ALONE[1]}</span></div> : null}
      <div className="term" ref={hostRef}>
        {/* Over the terminal, never instead of it: the terminal is attached
            and focused underneath, so the first thing the agent draws replaces
            this and anything you type goes straight to it. */}
        {/* NOT STARTED, and why: in the plate's place, which would say STARTING for ever. */}
        {agent?.notStarted ? (
          <StoppedPlate id={session.id} why={agent.notStarted} active={!pinned} />
        ) : starting && (
          <div className="boot-hint" role="status">
            <span className="boot-hint-k silk blink">
              STARTING {session.kind === 'agent' ? getAdapter(agentOf(session)).label : 'SHELL'}…
            </span>
            <span className="boot-hint-sub">It appears here as soon as it’s ready.</span>
          </div>
        )}
      </div>
      {spellBar}
    </div>
  )
}

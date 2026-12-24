/**
 * The shell. Party rail left, stage centre, quest rail right, HUD on top.
 *
 * The renderer is a pure view over IPC: it holds no PTYs, does no file watching,
 * and derives nothing main already computed.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react'
import type { PartyTarget } from '@core/railView'
import { Hud } from './components/Hud'
import { CmdKey } from './components/CmdKey'
import { PartyRail, type ClosedPanes, type RailViewBridge } from './components/PartyRail'
import { isCloseKey, screenToClose } from './closeScreen'
import { attachFiles, reportNow, writeToTerminal, disposeTerminal, ensureTerminal, screenText, setScrollback, stageTerminals } from './components/Stage'
import { covered, holdTyping, openSurface, typingInHarnes, takeFocus, watchKeyboard } from './keyboard'
import { attachSays } from '@core/attach'
import { composerState } from '@core/composer'
import { watchDrops, type DropBoard } from './drop'
import { DropNotes, useDropNotes } from './components/DropNote'
import { STAGE_FULL, cycleActive, isHeld, moveInOrder, railOrder, takesPlaceOf } from '@core/stage'
import { DEFAULT_SETTINGS, MIN_TERM_SIZE, MAX_TERM_SIZE } from '@core/settings'
import { DEFAULT_SPELLS, equippedSpells } from '@core/spells'
import { StageArea } from './components/StageArea'
import { QuestRail, focusKey, endedPicks, orphanLists, leftWaits, paneMercLists, questSessions, whoOf, type QuestFocus } from './components/QuestRail'
import { WorldMap } from './components/WorldMap'
import { ProcUnreadNotice } from './components/ProcUnreadNotice'
import { QuestSaveNotice } from './components/QuestSaveNotice'
import { LoginSettingsNotice } from './components/LoginSettingsNotice'
import { StartFailNotice } from './components/StartFailNotice'
import { CutOffNotice } from './components/CutOffNotice'
import { SettingsMenu } from './components/SettingsMenu'
import { RosterMenu } from './components/RosterMenu'
import { SpellBook } from './components/SpellBook'
import { LevelSelect, CartridgeLoad, type ProjectOption } from './components/LevelSelect'
import { RENDERER_FEATURES } from '../features/renderer'
import { useFeatures } from './feature'
import { WaitingWords } from './components/WaitingWords'
import { Part, StoppedNotes, onPartReloaded } from './components/Part'
import { Breaker } from './breaker'
import { hearPanes } from './paneOutput'
import { featureOn, onStopped } from './stopped'
import { keepUnchanged } from '@core/reconcile'
import { arrangeBySections } from '@core/groups'
import { isLightGround, smallInk, systemToCssVars } from '@core/theme'
import { getSystem, registerSystems } from '../systems'
import { SpriteSetContext, WeaponsContext } from './components/Sprites'
import { FitRow } from './components/FitRow'
import { agentKey, attentionSince, isRunning, mercTally, type MercTally } from '@core/subagents'
import { NOBODYS, needsYouCount, needsYouSince, questView, yourTurn } from '@core/questView'
import { boardKey, goesOnHeld } from '@core/boardKeys'
import { OpenInItems } from './components/OpenInItems'
import { LaterItem } from './components/Later'
import { PaneSheet } from './components/PaneSheet'
import { Tips } from './components/Tips'
import { paneSheet } from '@core/paneSheet'
import { NEXT_KEY, needsYouList, nextNeedsYou, type NeedsEntry } from '@core/partyList'
import { LoadChoices } from '@core/projects'
import { sortLater } from '@core/later'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN, OWN_CAMP, type QuestPick } from '@core/quests'
import { NO_CLOSES, REOPEN_SAYS, closedGroups, closedLine, closedName, isClosedId, withCloses } from '@core/closedPanes'
import { hudWithTally } from '@core/hud'
import { EJECT_ARM_MS, EJECT_GUARD_MS, busyReason, ejectLabel, ejectPress, ejectStops, type EjectArm } from '@core/eject'
import type { AppSnapshot } from '@shared/ipc'
import { STARTING_MAX_MS, SwitchClock, newlyStarting, type SwitchTiming } from '@core/switching'
import { rlog } from './log'
import { HiddenQuests } from './hiddenQuests'
import { NO_CAST_PANE, atQuestion, boxInSight, castSays, isAsking, keysAnswer, type CastResult } from '@core/cast'
import { CastNote, type CastNoteState } from './components/CastNote'
import type { Mercenary, Session, World } from '@shared/types'
import { RailHeadSpacer, RailTab, panesNeedingYou } from './components/RailTab'

const EMPTY: AppSnapshot = {
  sessions: [],
  terminals: [],
  hud: { party: 0, mercs: 0, alert: 0 },
  stage: { active: null, pinned: [] },
  systemId: 'nes-01',
  terminalFont: 'mono',
  settings: DEFAULT_SETTINGS,
  spells: DEFAULT_SPELLS,
  startedAt: Date.now(),
  features: {},
  models: {},
}

/** Asking rows that could be read. Stable, so the log's dwell is not restarted every render. */
const onLooked = (shown: Array<{ key: string; since: number }>) => window.harnes.questsLooked(shown)
/** CONFIG's START rows ask the agent about a line through main. Stable, so asking is not re-armed every render. */
const checkStart = (agentId: string, line: string) => window.harnes.checkStart(agentId, line)

/**
 * THE QUEST LOG'S CLOCK: now, ticking each second while `on` (something needs
 * you, or a quest is at work or just ended), still otherwise. Only the log
 * prints running timers, so only the log redraws on it (TickingQuestRail).
 */
function useQuestClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(t)
  }, [on])
  return now
}

/**
 * The quest log on its own clock, so a tick redraws it and not the whole
 * board. `at` is when App last counted: the log is never behind the counts.
 */
function TickingQuestRail({ ticking, at, ...props }: Omit<ComponentProps<typeof QuestRail>, 'now'> & { ticking: boolean; at: number }) {
  return <QuestRail {...props} now={Math.max(useQuestClock(ticking), at)} />
}

/** The board as last sent: one opened again in the same page (WindowGuard) starts from it, not from an empty one. */
let lastSnap: AppSnapshot = EMPTY

/** A board with nothing put away. */
const NO_LATER: NonNullable<AppSnapshot['later']> = { away: [], back: {} }

export function App() {
  const [snap, setSnap] = useState<AppSnapshot>(lastSnap)
  // A ref so the long-lived listeners below never close over a stale snapshot.
  const snapRef = useRef<AppSnapshot>(lastSnap)
  const [config, setConfig] = useState(false)
  /** The roster screen, opened from CONFIG. See RosterMenu. */
  const [roster, setRoster] = useState(false)
  const [book, setBook] = useState(false)
  const [worlds, setWorlds] = useState<World[] | null>(null)

  const [picker, setPicker] = useState<{ projects: ProjectOption[]; accounts: string[] } | null>(null)
  const [loading, setLoading] = useState<string | null>(null)

  useEffect(() => { setScrollback(Number(snap.settings.scrollback)) }, [snap.settings.scrollback])

  // System -> CSS custom properties at :root, swapped wholesale.
  useEffect(() => {
    const system = getSystem(snap.systemId)
    const vars = systemToCssVars(system, snap.terminalFont)
    for (const [k, v] of Object.entries(vars)) document.documentElement.style.setProperty(k, v)
    // OPTIONAL ROLES ARE CLEARED, not left behind. Swapping wholesale only
    // swaps what the new system names; a role it leaves out would keep the
    // last system's value - Handheld green marks on the NES, say.
    for (const k of ['--hn-group-a', '--hn-group-b', '--hn-group-c', '--hn-mark-ink', '--hn-track']) {
      if (!(k in vars)) document.documentElement.style.removeProperty(k)
    }
    // Harness marks are SVG cells coloured by attribute, which a variable
    // cannot reach - so the stylesheet repaints them, and only under this flag.
    if (system.palette.markInk) document.documentElement.dataset['markInk'] = ''
    else delete document.documentElement.dataset['markInk']
    // Which system is on, for the few rules that belong to one (Handheld's finished quests).
    document.documentElement.dataset['system'] = system.id
    // SMALL TEXT GETS READABLE INK. Where the palette's dim text is too faint
    // for 11-13px labels (the Handheld), they take its full ink; on a light
    // ground, the faint labels that borrow the border colour move to it too.
    // See core/theme smallInk.
    document.documentElement.style.setProperty('--hn-ink-small', smallInk(system.palette))
    if (isLightGround(system.palette.bg)) document.documentElement.dataset['light'] = ''
    else delete document.documentElement.dataset['light']
    // The bar fill is a CONFIG choice, not a palette fact, so it rides on an
    // attribute and the stylesheet resolves it against whatever palette is on.
    document.documentElement.dataset['barFill'] = snap.settings.barFill
  }, [snap.systemId, snap.terminalFont, snap.settings.barFill])

  // Marks a scrolling rail so its scrollbar shows only while it moves - see
  // the stylesheet. One listener for every list, capture-phase because scroll
  // does not bubble.
  useEffect(() => {
    const timers = new Map<Element, ReturnType<typeof setTimeout>>()
    const onScroll = (e: Event) => {
      const el = e.target
      if (!(el instanceof Element) || !el.matches('.rail-list, .quests')) return
      el.classList.add('is-scrolling')
      clearTimeout(timers.get(el))
      timers.set(el, setTimeout(() => el.classList.remove('is-scrolling'), 900))
    }
    document.addEventListener('scroll', onScroll, true)
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [])

  /**
   * STARTING: panes that were woken from STANDBY, or just loaded, and have not
   * printed yet. The stage puts a plate over them, so a pane that is booting
   * reads as booting rather than as a click that did nothing. A ref mirrors the
   * set because the output handler runs on every chunk and must not set state
   * on every one of them.
   */
  const [starting, setStarting] = useState<ReadonlySet<string>>(() => new Set())
  const startingRef = useRef<ReadonlySet<string>>(starting)
  const setStartingBoth = (next: ReadonlySet<string>) => {
    startingRef.current = next
    setStarting(next)
  }
  const hadSnapshot = useRef(false)
  // Panes with TEXT on screen. Not "has sent a byte": an agent's first bytes
  // are invisible setup - alternate screen, hide the cursor - and a plate that
  // left on those left a blank pane behind it. And a new console's text can
  // reach this window before the snapshot that adds it; a plate raised over a
  // screen that already says something would be a flash of a lie.
  const spoke = useRef(new Set<string>())
  /**
   * CLICK TO SCREEN, one `switch-timing` line per switch in the run log. The
   * question "is it the app or the laptop" has an answer in numbers: the
   * snapshot leg is main's work, the paint leg is this window's, and a
   * starting pane's first-output leg is the agent booting.
   */
  const clock = useRef(new SwitchClock(() => performance.now()))
  const logSwitch = (t: SwitchTiming | null) => {
    if (t) rlog.info('switch-timing', { ...t })
  }

  useEffect(() => {
    const take = (s: AppSnapshot) => {
      const before = hadSnapshot.current ? [...snapRef.current.sessions, ...snapRef.current.terminals] : null
      hadSnapshot.current = true
      const fresh = newlyStarting(before, [...s.sessions, ...s.terminals]).filter((id) => !spoke.current.has(id))
      if (fresh.length > 0) {
        setStartingBoth(new Set([...startingRef.current, ...fresh]))
        // A plate never outlives its purpose by much: an agent that has said
        // nothing in this long is not starting, it is waiting.
        setTimeout(() => {
          const next = new Set(startingRef.current)
          if (fresh.some((id) => next.delete(id))) setStartingBoth(next)
        }, STARTING_MAX_MS)
      }
      clock.current.snapshot(s.stage.active)
      const kept = keepUnchanged(snapRef.current, s)
      snapRef.current = lastSnap = kept
      setSnap(kept)
    }
    void window.harnes.getSnapshot().then(take)
    const offSnap = window.harnes.onSnapshot(take)
    hearPanes((id, chunk, print) => {
      // Build the terminal on first output even for an off-stage pane: its buffer is
      // what the status scan reads, so a background pane must keep one too.
      ensureTerminal(id, snapRef.current.systemId, snapRef.current.terminalFont, takesPlaceOf(snapRef.current.stage, id))
      if (spoke.current.has(id)) {
        writeToTerminal(id, chunk, undefined, print)
        return
      }
      // Until a pane has drawn text, ask after each write whether it has now.
      // Only until then: it reads the whole screen.
      writeToTerminal(id, chunk, () => {
        if (spoke.current.has(id) || !/\S/.test(screenText(id) ?? '')) return
        spoke.current.add(id)
        if (startingRef.current.has(id)) {
          const next = new Set(startingRef.current)
          next.delete(id)
          setStartingBoth(next)
          logSwitch(clock.current.output(id))
        }
      }, print)
    }, (id) => {
      disposeTerminal(id)
      spoke.current.delete(id)
    })
    const expiry = setInterval(() => logSwitch(clock.current.expire()), 5000)
    return () => {
      offSnap()
      clearInterval(expiry)
    }
  }, [])

  /**
   * Make a pane the active one, timed. Every way of switching on purpose comes
   * through here - a card, a click on a split pane, the cycle chords - so the
   * log sees the switches you actually feel. Clicking the pane you are already
   * on is not a switch and is not timed.
   */
  const switchTo = useCallback((id: string) => {
    const s = snapRef.current
    if (id !== s.stage.active) {
      const pane = s.sessions.find((x) => x.id === id)
      logSwitch(clock.current.click(id, pane?.standby === true || startingRef.current.has(id)))
    }
    void window.harnes.setActive(id)
  }, [])

  // The painted leg: two frames after the stage was rebuilt for the new active
  // pane. Child effects - the stage attaching its terminal - have run by the
  // time this does, and the second frame is the first one drawn after them.
  useEffect(() => {
    const id = snap.stage.active
    if (!id || clock.current.pending() !== id) return
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => logSwitch(clock.current.painted(id)))
    })
    return () => cancelAnimationFrame(raf)
  }, [snap.stage.active])

  /**
   * A BACKSTOP, not the mechanism.
   *
   * Panes report their own screen the moment xterm parses a write (see
   * Stage.scheduleReport), which is what makes the rail keep up. This sweep
   * exists for the changes that arrive without a write - a resize reflowing the
   * buffer, a pane whose first report was dropped because main was not ready -
   * and it is deliberately slow, because anything that depends on it is already
   * a bug.
   */
  useEffect(() => {
    const t = setInterval(() => {
      for (const s of snapRef.current.sessions) {
        reportNow(s.id)
      }
    }, 5000)
    return () => clearInterval(t)
  }, [])


  /**
   * Which slot is being dragged, and which it is over. Local to the drag: the
   * committed order round-trips through main, so the bar has one source of
   * truth the moment you let go.
   */
  const [dragSlot, setDragSlot] = useState<string | null>(null)
  const [overSlot, setOverSlot] = useState<string | null>(null)

  const equipped = useMemo(
    () => equippedSpells(snap.spells, snap.settings.equipped),
    [snap.spells, snap.settings.equipped],
  )

  /**
   * The bar as drawn: the committed order, or the preview while a slot is being
   * carried. Only the DRAG is previewed locally - the drop commits through main.
   */
  const shownSlots = useMemo(() => {
    if (!dragSlot || !overSlot || dragSlot === overSlot) return equipped
    const ids = equipped.map((s) => s.id)
    const next = moveInOrder(ids, dragSlot, ids.indexOf(overSlot))
    if (next === ids) return equipped
    return next
      .map((id) => equipped.find((s) => s.id === id))
      .filter((s): s is (typeof equipped)[number] => Boolean(s))
  }, [equipped, dragSlot, overSlot])

  /** Spells on the bar that this pane is too narrow to show. */
  const [barHidden, setBarHidden] = useState(0)
  // WHERE A SPELL GOES: the agent pane on the stage. Main decides again, and says what happened (core/cast).
  const castTarget = snap.sessions.find((x) => x.id === snap.stage.active) ?? null
  // The same two signs main goes by, for how the bar looks.
  const castAsking = !!castTarget && isAsking({
    agentId: castTarget.agentId, screen: screenText(castTarget.id),
    help: castTarget.status === 'needs-you' && castTarget.needsReason === 'asked',
  })
  const cast = (spellId: string, opts?: { send?: boolean }): Promise<CastResult> =>
    castTarget ? window.harnes.castSpell(castTarget.id, spellId, opts) : Promise.resolve({ ok: false, why: 'no-pane', say: NO_CAST_PANE })
  const [castNote, setCastNote] = useState<(CastNoteState & { pane: string | null }) | null>(null)
  /** From the bar or ⌘1 to 6: what did not happen is said over the stage. */
  const castHere = async (spellId: string, opts?: { send?: boolean }) => {
    setCastNote(null)
    const pane = snap.stage.active
    const r = await cast(spellId, opts).catch((): CastResult => ({ ok: false, why: 'failed', say: castSays('failed') }))
    if (r.say) setCastNote({ n: Date.now(), pane, spellId, ask: !r.ok && r.why === 'draft', say: r.say })
    // Your part is typed next: from the bar's button, the keyboard goes to the pane.
    if (r.ok && pane) takeFocus(pane, () => stageTerminals.focus(pane))
  }
  const closeNote = () => setCastNote(null)
  /** SPLIT. What it did stands in the pane's title (Stage held); what it could not do is said here. */
  const hold = async (id: string) => {
    setCastNote(null)
    if ((await window.harnes.togglePin(id)) === false) setCastNote({ n: Date.now(), pane: id, spellId: '', ask: false, say: STAGE_FULL })
  }
  /** The book asks first when something written in it would be lost (SpellBook leaveRef). */
  const leaveBook = useRef<((go: () => void) => void) | null>(null)
  const closeBook = (then?: () => void) => {
    const go = () => { setBook(false); then?.() }
    if (leaveBook.current) leaveBook.current(go)
    else go()
  }

  /**
   * The spell bar, built here and rendered by the ACTIVE pane.
   *
   * It lives inside the terminal window because that is where the prompt it
   * types into lives - the chip and its effect are eight pixels apart. Only the
   * focused pane gets one; four copies on a split board would be one control
   * repeated, three of which do nothing you asked for.
   */
  // NOT ON A TERMINAL. A spell is a prompt typed at an agent; fired into a
  // shell it is a paragraph of English at a zsh prompt, which is a syntax error
  // with your keystrokes in it.
  const activeIsShell = snap.terminals.some((t) => t.id === snap.stage.active)
  const spellBar = snap.settings.showSpellBar && !activeIsShell ? (

    <div className="spellbar">
      <WaitingWords />
      {/* Slots reorder by dragging, through the same core function the
          party rail uses - a reorder that could lose a slot is the same
          bug in both places, so it is fixed in one. */}
      {/* WHOLE BUTTONS OR NONE. The slots sit in a one-row box that wraps and
          hides the overflow, so a spell that does not fit drops out of sight
          entirely instead of showing half its name. The book button stays
          outside it, always visible, and reaches the rest. */}
      <FitRow className="spellbar-slots" onHidden={setBarHidden}>
      {equipped.length === 0 ? (
        <button type="button" className="spellchip empty" onClick={() => setBook(true)}>
          PUT ON BAR
        </button>
      ) : (
        shownSlots.map((sp, i) => (
          <button
            key={sp.id}
            type="button"
            className={`spellchip ${sp.submit ? 'sends' : ''} ${castAsking ? 'waits' : ''} ${dragSlot === sp.id ? 'dragging' : ''}`}
            disabled={!snap.stage.active}
            // Dim, not disabled: a press says why.
            title={castAsking ? castSays('menu', `P${castTarget!.slot}`) : `${sp.detail} (⌘${i + 1})\ndrag to reorder`}
            draggable
            onDragStart={(e) => {
              setDragSlot(sp.id)
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', sp.id)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              e.dataTransfer.dropEffect = 'move'
              if (sp.id !== overSlot) setOverSlot(sp.id)
            }}
            onDrop={(e) => {
              e.preventDefault()
              void window.harnes.setSetting('equipped', shownSlots.map((x) => x.id))
              setDragSlot(null)
              setOverSlot(null)
            }}
            onDragEnd={() => {
              setDragSlot(null)
              setOverSlot(null)
            }}
            onClick={() => {
              void castHere(sp.id)
            }}
          >
            {/* The chord, printed whole. It was drawn as a bare digit in the
                border grey - the one piece of type on the bar you could not
                read, on the bar whose entire purpose is to save you a reach for
                the mouse. A shortcut you cannot see is not a shortcut. */}
            <span className="slot hk"><CmdKey />{i + 1}</span>
            {sp.name}
            {sp.submit && <span className="spell-send">SENDS</span>}
          </button>
        ))
      )}
      </FitRow>
      <button type="button" className="spellchip more" onClick={() => setBook(true)} title={barHidden > 0 ? `${barHidden} more on the bar than fit here. Their keys still cast them. Open the spell book (⌘K)` : 'Open the spell book (⌘K)'}>
        SPELLS{barHidden > 0 ? <span className="more-n">+{barHidden}</span> : null} <span className="slot hk"><CmdKey />K</span>
      </button>
    </div>
        
  ) : activeIsShell ? undefined : <WaitingWords alone />

  /**
   * THE TERMINAL'S ZOOM, drawn on the terminal's own title bar.
   *
   * It began as a pair of A−/A+ buttons in the footer, which was wrong twice.
   * It sat at the bottom of the window among controls for the whole board,
   * while the only thing it changes is the type inside the console - so it
   * belongs on that window, the way a window's own controls do.
   *
   * And it invented a notation. THE BUTTON IS THE KEY: these are drawn as the
   * chords they already are, so pressing one with the mouse and pressing it on
   * the keyboard are visibly the same act. A−/A+ was a second vocabulary for
   * something the app had already named ⌘− and ⌘+.
   */
  const zoomBar = (
    <span className="stage-zoom">
      <button
        type="button"
        className="zk"
        disabled={snap.settings.terminalFontSize <= MIN_TERM_SIZE}
        onClick={() =>
          void window.harnes.setSetting('terminalFontSize', snap.settings.terminalFontSize - 1)
        }
        title="Smaller terminal text"
      >
        <CmdKey />−
      </button>
      {/* The size is the reset, and says which chord does it. */}
      <button
        type="button"
        className="zv"
        onClick={() =>
          void window.harnes.setSetting('terminalFontSize', DEFAULT_SETTINGS.terminalFontSize)
        }
        title={`Reset to ${DEFAULT_SETTINGS.terminalFontSize}px (⌘0)`}
      >
        {snap.settings.terminalFontSize}
      </button>
      <button
        type="button"
        className="zk"
        disabled={snap.settings.terminalFontSize >= MAX_TERM_SIZE}
        onClick={() =>
          void window.harnes.setSetting('terminalFontSize', snap.settings.terminalFontSize + 1)
        }
        title="Bigger terminal text"
      >
        <CmdKey />+
      </button>
    </span>
  )

  /**
   * EJECT - close the active pane, and everything it started.
   *
   * TWO PRESSES. A pane holds a conversation and a process tree, and either
   * the button or ⌘W ending both on one stray press is the wrong trade. The
   * first press ARMS it for three seconds and the control says so, in the
   * danger colour; the second press within that window closes. Shared between
   * the button and the chord, so they are visibly the same act.
   *
   * With CONFIG ▸ GUARD BUSY PANES on, a pane still working asks once more and
   * says why. The presses live in core/eject; `busyRef` is filled in once the
   * features (which know the pane's hired Codex jobs) exist, further down.
   */
  const [ejectArm, setEjectArm] = useState<EjectArm | null>(null)
  useEffect(() => {
    if (!ejectArm) return
    const t = setTimeout(() => setEjectArm(null), ejectArm.step === 'guard' ? EJECT_GUARD_MS : EJECT_ARM_MS)
    return () => clearTimeout(t)
  }, [ejectArm])
  const busyRef = useRef<(id: string) => string | null>(() => null)
  const eject = useCallback(() => {
    const active = snapRef.current.stage.active
    if (!active) return
    const guard = snapRef.current.settings.confirmCloseWorking
    const busy = guard ? busyRef.current(active) : null
    setEjectArm((arm) => {
      const next = ejectPress(arm, active, busy, guard)
      // Main kills the tree and answers with an exit, which disposes the terminal.
      if (next.close) void window.harnes.closeSession(active)
      return next.arm
    })
  }, [])
  const ejectRef = useRef(eject)
  ejectRef.current = eject
  // The party rail's search box, for ⌘F. `findPending` carries a ⌘F pressed
  // while the rail was hidden across the render that brings it back.
  const findRef = useRef<HTMLInputElement>(null)
  // The party rail's view (VIEW ▾): the order ⌘[ ⌘] walk while sorted, and whether ⌘↑ ⌘↓ may move a card.
  const railViewRef = useRef<RailViewBridge | null>(null)
  const partyPending = useRef<PartyTarget | null>(null)
  const [partyNarrowed, setPartyNarrowed] = useState(false)
  const openParty = (target: PartyTarget) => {
    if (railViewRef.current) railViewRef.current.open(target)
    else {
      partyPending.current = target
      void window.harnes.setSetting('showPartyRail', true)
    }
  }
  // A banner for several finished panes was clicked: every screen away, and the list that starts with NEEDS YOU.
  const needsList = useRef(() => {})
  needsList.current = () => {
    closeBook(() => {
      setPicker(null); setConfig(false); setRoster(false); setWorlds(null)
      openParty('all')
    })
  }
  useEffect(() => window.harnes.onShowNeeds(() => needsList.current()), [])
  const findPending = useRef(false)
  useEffect(() => {
    if (!snap.settings.showPartyRail) return
    if (partyPending.current) {
      railViewRef.current?.open(partyPending.current)
      partyPending.current = null
    }
    if (!findPending.current) return
    findPending.current = false
    findRef.current?.focus()
  }, [snap.settings.showPartyRail])
  const ejectShown = ejectLabel(ejectArm, snap.stage.active)
  const ejectButton = (
    <button
      type="button"
      className={`stage-eject ${ejectArm && ejectArm.id === snap.stage.active ? 'armed' : ''}`}
      onClick={eject}
      title={ejectShown.title}
      aria-label={ejectShown.text}
    >
      {/* Words, and a ✕ the narrowest title bars show instead (core/ledgerFit EJECT_SHORT). */}
      <span className="hk eject-word"><CmdKey />W</span>
      <span className="eject-word">{ejectShown.text}</span>
      <span className="eject-glyph" aria-hidden>{ejectArm && ejectArm.id === snap.stage.active ? '✕?' : '✕'}</span>
    </button>
  )

  const activeSession = snap.sessions.find((s) => s.id === snap.stage.active) ?? null
  // What the features in this build add to the board. See renderer/feature.
  // The list is this board's for good: hooks are called in it (WindowGuard opens another board without one that failed).
  const [featureList] = useState(() => RENDERER_FEATURES.filter((f) => featureOn(f.key)))
  const features = useFeatures(featureList, { snap, activeSession })
  // A feature's window that stopped is no longer over the board: drawn again to say so.
  const [, partStopped] = useState(0)
  useEffect(() => onStopped(() => partStopped((n) => n + 1)), [])
  // RELOAD was pressed and its button is gone: the keyboard goes back to the pane.
  useEffect(() => onPartReloaded(() => {
    const at = snapRef.current.stage.active
    if (at) setTimeout(() => takeFocus(at, () => stageTerminals.focus(at)), 0)
  }), [])
  // What EJECT's guard asks about: the pane's agent, and the work it has
  // running - the same tally its card counts (core/subagents mercWork), shells
  // included unless they serve a port, Claude's background jobs left out: they run on. See core/eject.
  busyRef.current = (id) => {
    const s = snapRef.current.sessions.find((x) => x.id === id)
    if (!s) return null
    return busyReason(s.agentStatus ?? s.status, ejectStops(paneMercLists(s, features.questCamps(id))))
  }

  /**
   * THE FOOTER'S ACTIONS, shared with the chords that used to own them.
   *
   * The footer advertised nine bindings and did nothing when you clicked any of
   * them, which taught the wrong thing twice: that these are labels rather than
   * controls, and that this row of the interface is inert. Every hint is now the
   * button for the thing it names, firing the same callback the chord does - so
   * there is one implementation per action and the two paths cannot drift.
   */
  const cycleTo = useCallback(
    (dir: 1 | -1) => {
      // Terminals cycle too. They are on the stage, so a chord that walks the
      // stage and skips them would strand you in one with no way out but a
      // click - and ⌘] is how you leave every other pane.
      // With sections, in the order the rail draws them. Without, as it has always been.
      const all = [...snap.sessions, ...snap.terminals]
      // SORTED BY STATUS (VIEW ▾), in the order the rail draws them.
      const order = railViewRef.current?.order
        ?? (features.railSections.length > 0 ? arrangeBySections(railOrder(all), features.railSections) : all).map((x) => x.id)
      const next = cycleActive(snap.stage, order, dir)
      if (next.active && next.active !== snap.stage.active) {
        switchTo(next.active)
      }
    },
    [snap.sessions, snap.terminals, snap.stage, switchTo, features.railSections],
  )

  const moveActive = useCallback(
    (delta: -1 | 1) => {
      const focused = snap.stage.active
      if (!focused) return
      // NOT WHILE SORTED OR FILTERED: the order on screen is not the saved one. Say so; move nothing.
      const view = railViewRef.current
      if (view?.blocked) {
        view.notify(view.blocked)
        return
      }
      const ids = arrangeBySections(snap.sessions, features.railSections).map((x) => x.id)
      const next = moveInOrder(ids, focused, ids.indexOf(focused) + delta)
      if (next !== ids) void window.harnes.setPartyOrder(next)
    },
    [snap.sessions, snap.stage.active, features.railSections],
  )

  /**
   * Take the user's themes into THIS process's registry.
   *
   * The registry is module state and main and the renderer are separate
   * processes, so main loading a theme did nothing here - the picker cycled the
   * built-ins and skipped every user theme without a word. One fetch at boot,
   * and a re-render so the picker sees them.
   */
  /**
   * THE BOTTOM BAR FADES AT ITS RIGHT EDGE only while there is more of it to
   * scroll to, so a row that fits is never dimmed. Set on the element directly:
   * it moves on every scroll and resize, which is no reason to re-render the app.
   */
  const footerRef = useRef<HTMLDivElement | null>(null)
  const markFooterMore = useCallback(() => {
    const el = footerRef.current
    if (el) el.classList.toggle('more', el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
  }, [])
  useEffect(() => {
    const el = footerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(markFooterMore)
    ro.observe(el)
    markFooterMore()
    return () => ro.disconnect()
  }, [markFooterMore])
  const [, setUserSystems] = useState(0)
  useEffect(() => {
    void window.harnes.listUserSystems().then((list) => {
      const added = registerSystems(list)
      if (added.length > 0) setUserSystems((n) => n + added.length)
    })
  }, [])

  // Verification hook: `#picker` opens the tray on load, so the screen that
  // needs a keypress can still be captured. See HARNES_SMOKE_PICKER in main.
  useEffect(() => {
    if (window.location.hash === '#config') setConfig(true)
    if (window.location.hash === '#roster') setRoster(true)
    if (window.location.hash !== '#picker') return
    void (async () => {
      const [projects, accounts] = await Promise.all([
        window.harnes.listProjects(),
        window.harnes.listAccounts(),
      ])
      setPicker({ projects, accounts })
    })()
  }, [])

  const openMap = useCallback(async () => {
    setWorlds(await window.harnes.getWorlds())
  }, [])

  // `look` false: a pending panel's refresh off screen, read without marking it seen.
  const onOpenReport = useCallback(async (sessionId: string, merc: Mercenary, look = true) => {
    const key = agentKey(merc.agentId)
    return key ? window.harnes.openReport(sessionId, key, isRunning(merc) || !look, whoOf(merc)) : null
  }, [])

  const onRevealReport = useCallback((sessionId: string, merc: Mercenary) => {
    const key = agentKey(merc.agentId)
    if (key) void window.harnes.revealReport(sessionId, key, whoOf(merc))
  }, [])

  /**
   * THE PARTY POINTS AT THE QUEST LOG. A merc row, or a card's DONE line, puts
   * that pane on stage (the log follows the stage), brings the log back if it
   * was hidden, and asks it to show that merc - or, for DONE, every finished
   * one, which is ALL's job.
   */
  const [questFocus, setQuestFocus] = useState<QuestFocus | null>(null)
  const onShowQuest = useCallback((sessionId: string, merc: Mercenary | null) => {
    switchTo(sessionId)
    const settings = snapRef.current.settings
    if (!settings.showQuestRail) void window.harnes.setSetting('showQuestRail', true)
    // QUEST SCOPE IS NOT TOUCHED. The log shows this pane's finished quests
    // for as long as it follows it (QuestRail's reveal); the filter you chose stays.
    // A camp's row (a shell) has an id that is not an agent key: it goes as written.
    // THE WHOLE ROW: two helpers of a pane can share an id; its session, account and attempt tell them apart.
    setQuestFocus({
      sessionId,
      key: merc ? focusKey(merc.agentId) : null,
      ...(merc && merc.session !== undefined ? { session: merc.session } : {}),
      ...(merc && merc.profile !== undefined ? { profile: merc.profile } : {}),
      ...(merc && merc.attempt !== undefined ? { attempt: merc.attempt } : {}),
      n: Date.now(),
    })
  }, [switchTo])

  // CLEARING IS HIDING, NOT DELETING. Main keeps the swept agents' files where
  // they are and simply stops listing them, so the log can be emptied without
  // the user wondering what they just threw away.
  // ONLY THE ROWS IT SHOWED (core/quests QuestPick): each on its attempt.
  const onClearQuests = useCallback((sessionIds: string[], picks: QuestPick[]) => {
    void window.harnes.clearQuests(sessionIds, picks)
  }, [])

  const onLoad = useCallback(async () => {
    const [projects, accounts] = await Promise.all([
      window.harnes.listProjects(),
      window.harnes.listAccounts(),
    ])
    setPicker({ projects, accounts })
  }, [])

  /**
   * EVERY WAY A PANE OPENS goes through here. The keyboard will be its agent's
   * (renderer/keyboard leaveBoxes), and one opens after another: pressed three
   * times, ⇧⌘N gives three panes, also while the first is still loading.
   */
  const opening = useRef<Promise<unknown>>(Promise.resolve())
  const openPane = useCallback((label: string | null, open: () => Promise<string | null>): Promise<void> => {
    const opened = holdTyping()
    let id: string | null = null
    const mine = opening.current.catch(() => {}).then(async () => {
      if (label !== null) setLoading(label)
      try {
        id = await open()
      } finally {
        if (label !== null) setLoading(null)
        opened(id)
      }
    })
    opening.current = mine
    return mine
  }, [])

  // Load into the focused pane's directory, no picker. The overlay is the same
  // system-load beat the picked route uses, so the two paths feel identical
  // once the choice is out of the way.
  const onLoadHere = useCallback(async () => {
    const from = snap.stage.active
    const here = [...snap.sessions, ...snap.terminals].find((s) => s.id === from)
    await openPane(here ? (here.cwd.split('/').pop() ?? here.title) : 'harNES', () => window.harnes.loadHere(from))
  }, [snap.stage.active, snap.sessions, snap.terminals, openPane])

  /** ⌥⌘N, and the ▾ pane menu's OPEN IN: this pane's folder in the other agent, beside it. Nothing from a terminal. */
  const onOpenOther = useCallback(async (agentId?: string) => {
    const from = snap.sessions.find((s) => s.id === snap.stage.active)
    if (!from) return
    await openPane(from.cwd.split('/').pop() ?? from.title, () => window.harnes.openOther(from.id, agentId))
  }, [snap.stage.active, snap.sessions, openPane])

  /**
   * A plain shell, not a load.
   *
   * IT STARTS AT HOME, and ⇧ starts it here.
   *
   * It was the other way round, with no way to get home at all: ⌘T always
   * opened in the focused pane's directory on the reasoning that the terminal
   * you want is the one beside the work you are looking at. Sometimes it is -
   * but that is the SPECIAL case, and it had the plain chord while the general
   * one had no chord, so a shell at home meant opening a shell somewhere else
   * and cd-ing out of it.
   *
   * This is also the rule the app already states next door: ⌘N opens the
   * picker and ⇧⌘N loads where you are. Shift means HERE. ⌘T was the one chord
   * that read it backwards.
   *
   * No system-load overlay: that beat exists to cover a cartridge booting, and
   * a shell has nothing to boot.
   */
  const onOpenTerminal = useCallback(async (here = false) => {
    // main falls back to the home directory when it is given no pane to
    // inherit from, so "at home" is simply declining to name one.
    await openPane(null, () => window.harnes.openTerminal(here ? snap.stage.active : null))
  }, [snap.stage.active, openPane])

  /**
   * Load a cartridge that is not in the drawer: choose a folder from disk.
   *
   * The picker stays OPEN behind the dialog and closes only on a real choice, so
   * cancelling puts you back where you were rather than back at the board.
   */
  /** What was chosen on LOAD and not loaded yet. Gone with the screen, however it goes. */
  const choices = useRef(new LoadChoices())
  const loadOpen = picker !== null
  useEffect(() => { if (!loadOpen) choices.current.drop() }, [loadOpen])

  const onBrowse = useCallback(async (account: string | null) => {
    const picked = await window.harnes.browseForProject()
    if (!picked) return
    // CHOOSING A FOLDER IS THE UNHIDE. It is the one gesture that already means
    // "I want this folder", so it is the one the tray honours - without this,
    // picking a folder you had removed would start a session and leave the
    // shelf looking exactly as it did, which reads as the button being broken.
    // One operation in main, so it cannot race another change. See ipc HarnesApi.hideProjects.
    void window.harnes.restoreProjects([picked])
    setPicker(null)
    // ON THE ACCOUNT CHOSEN ON THE SCREEN, like every other load from it -
    // this passed null, so LOAD FOLDER always ran on the default login.
    // `chosen` puts it on the shelf wherever it is. See layout.ShelfEntry.
    await openPane(picked.split('/').pop() ?? picked, () => window.harnes.createSession({ cwd: picked, account, chosen: true }))
  }, [openPane])

  /**
   * Put hidden cartridges back, then read the shelf again: a folder restored
   * from the HIDDEN list may not have been on the list the tray opened with,
   * and main has just recorded it so that it will be.
   */
  const onRestoreProjects = useCallback(async (paths: string[]) => {
    await window.harnes.restoreProjects(paths)
    const projects = await window.harnes.listProjects()
    setPicker((p) => (p ? { ...p, projects } : p))
  }, [])

  const onPickProject = useCallback(async (cwd: string, account: string | null) => {
    const chosen = choices.current.take(cwd)
    setPicker(null)
    // The system-load moment: brief, and never blocking the session starting.
    await openPane(cwd.split('/').pop() ?? cwd, async () => {
      if (chosen) await window.harnes.setProjectChoice(cwd, chosen.agentId, chosen.model, chosen.worktree, chosen.kept)
      return window.harnes.createSession({ cwd, account })
    })
  }, [openPane])

  // The two screens with a MODEL choice on them ask the agents for their lists
  // as they open, so a model shipped this morning is on offer this afternoon.
  // Main skips the read when the last one is recent. See main/models.
  const choosing = config || picker !== null
  useEffect(() => {
    if (choosing) void window.harnes.refreshModels()
  }, [choosing])

  // FILES DRAGGED ONTO THE WINDOW, anywhere in it. See renderer/drop.
  const dropNote = useDropNotes()
  const dropBoard = useRef<DropBoard | null>(null)
  dropBoard.current = {
    nameOf: (id) => {
      const p = [...snap.sessions, ...snap.terminals].find((x) => x.id === id)
      return p ? `P${p.slot} ${p.title.toUpperCase()}` : null
    },
    active: () => snapRef.current.stage.active,
    toPane: (id, files, urls) => {
      // Seen where it went: a pane dropped on through its card, or beside the active one, comes to the front with the keyboard.
      if (id !== snapRef.current.stage.active) switchTo(id)
      takeFocus(id, () => stageTerminals.focus(id))
      attachFiles(id, files, urls)
        .then((bad) => { if (bad) dropNote.tell(attachSays(bad)) })
        .catch((err: unknown) => {
          rlog.error('drop-failed', { pane: id, how: 'window', err: String(err) })
          dropNote.tell(attachSays('unread'))
        })
    },
    // A dropped folder IS a chosen project, so it takes exactly the path the picker does.
    toFolder: (file) => {
      const onDisk = window.harnes.pathForFile(file)
      const open = onDisk ? window.harnes.folderForDrop(onDisk) : Promise.resolve(null)
      void open.then((dir) => (dir ? void onPickProject(dir, null) : dropNote.tell(attachSays('unread'))))
    },
    nothing: (why) => dropNote.tell(attachSays(why)),
  }
  useEffect(() => watchDrops({
    nameOf: (id) => dropBoard.current!.nameOf(id),
    active: () => dropBoard.current!.active(),
    toPane: (...a) => dropBoard.current!.toPane(...a),
    toFolder: (f) => dropBoard.current!.toFolder(f),
    nothing: (w) => dropBoard.current!.nothing(w),
  }), [])

  // WHO HAS THE KEYBOARD, for as long as the app runs. See renderer/keyboard.
  useEffect(() => watchKeyboard({
    ...stageTerminals,
    active: () => snapRef.current.stage.active,
    // Off the screen as it is now, and the card's HELP.
    // Never a plain terminal: what stands on its screen is no menu of an agent's.
    answers: (id) => {
      const s = snapRef.current.sessions.find((x) => x.id === id)
      // One whose agent is not running takes ENTER for its button: nobody has read why it stopped, either.
      return !!s && (!!s.notStarted || keysAnswer({ screen: screenText(id), help: s.status === 'needs-you' && s.needsReason === 'asked' }))
    },
    // By either reader of a prompt box: an older Codex draws no frame round its own, and would keep what is typed waiting for nothing.
    ready: (id) => {
      const s = snapRef.current.sessions.find((x) => x.id === id)
      return !s || boxInSight(screenText(id)) || atQuestion(screenText(id)) || composerState(s.agentId, screenText(id)) !== 'none'
    },
    kind: (id) => (snapRef.current.sessions.some((x) => x.id === id) ? 'agent' : snapRef.current.terminals.some((x) => x.id === id) ? 'shell' : null),
    stopped: (id) => !!snapRef.current.sessions.find((x) => x.id === id)?.notStarted,
    blank: (id) => !/\S/.test(screenText(id) ?? ''),
    // A terminal with an agent running in it is one of the sessions while it does.
    agent: (id) => snapRef.current.sessions.some((x) => x.id === id),
  }), [])

  // ⌘W CLOSES THE SCREEN THAT IS UP, whichever it is, and never reaches the pane
  // under it. Caught on the way down: some screens keep every key to themselves.
  const covering = screenToClose({ worlds: !!worlds, picker: !!picker, config, book, roster, loading: !!loading })
  useEffect(() => {
    const onW = (e: KeyboardEvent) => {
      if (!isCloseKey(e)) return
      // Anything else that is open (SUMMON, CHATS, a menu) closes on Escape, so it is sent one.
      const own = covering ? null : openSurface(document)
      if (!covering && !own) return
      e.preventDefault()
      e.stopPropagation()
      // Held, it closes one screen, not the one behind it as well.
      if (e.repeat) return
      if (own) {
        const at = own.contains(document.activeElement) ? document.activeElement! : own
        at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      } else if (covering === 'worlds') setWorlds(null)
      else if (covering === 'picker') setPicker(null)
      else if (covering === 'config') setConfig(false)
      else if (covering === 'book') closeBook()
      else if (covering === 'roster') {
        // Back to CONFIG, where it was opened from, as its own way out does.
        setRoster(false)
        setConfig(true)
      }
    }
    window.addEventListener('keydown', onW, true)
    return () => window.removeEventListener('keydown', onW, true)
  }, [covering])

  // Global keys. Deliberately few, and never swallowed from the terminal: xterm has
  // focus, so these only fire when a chord the terminal does not claim is pressed.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // One more pane, pressed while the last is still loading: its plate is no screen to answer first.
      if (loading && !e.repeat && !(worlds || picker || config || book || roster)) {
        const again = boardKey(e)?.action
        if (again === 'load-here' || again === 'other-agent' || again === 'terminal' || again === 'terminal-here') {
          e.preventDefault()
          if (again === 'load-here') void onLoadHere()
          else if (again === 'other-agent') void onOpenOther()
          else void onOpenTerminal(again === 'terminal-here')
        }
        return
      }
      if (worlds || picker || loading || config || book || roster || covered(document)) return // what is open owns the keyboard (renderer/keyboard)
      // Features first (⌘L, ⇧⌘F). Then the board's own chords: which key does
      // what is core/boardKeys, the list CONFIG prints under KEYBOARD SHORTCUTS.
      if (!e.repeat) features.onKey(e)
      const chord = e.defaultPrevented ? null : boardKey(e)
      // One press, one cast, one pane: only moving about and the zoom go on while a chord is held.
      if (chord && e.repeat && !goesOnHeld(chord.action)) return e.preventDefault()
      // Typing a name, or in FIND, is not a moment to send a prompt or close a pane.
      if (chord && (chord.action === 'cast' || chord.action === 'eject') && typingInHarnes(document)) return e.preventDefault()
      if (chord) {
        e.preventDefault()
        const active = snap.stage.active
        const zoom = (to: number) => void window.harnes.setSetting('terminalFontSize', to)
        switch (chord.action) {
          case 'previous-pane': cycleTo(-1); break
          case 'next-pane': cycleTo(1); break
          case 'move-up': moveActive(-1); break
          case 'move-down': moveActive(1); break
          case 'map': void openMap(); break
          case 'load': void onLoad(); break
          case 'load-here': void onLoadHere(); break
          case 'other-agent': void onOpenOther(); break
          // ⌘T opens a shell at home; with shift, in this pane's folder.
          case 'terminal': void onOpenTerminal(false); break
          case 'terminal-here': void onOpenTerminal(true); break
          case 'favorite': if (active) void window.harnes.toggleRailPin(active); break
          // SPLIT: keep this pane on the stage when something else takes focus.
          case 'split': if (active) void hold(active); break
          // Zoom the terminal only: the chrome is a fixed pixel design.
          case 'zoom-in': zoom(snap.settings.terminalFontSize + 1); break
          case 'zoom-out': zoom(snap.settings.terminalFontSize - 1); break
          case 'zoom-reset': zoom(DEFAULT_SETTINGS.terminalFontSize); break
          // The number on a spell's button is the key that casts it.
          case 'cast': {
            const sp = equipped[chord.slot ?? 0]
            if (sp) void castHere(sp.id)
            break
          }
          case 'party': void window.harnes.setSetting('showPartyRail', !snapRef.current.settings.showPartyRail); break
          // FIND: a hidden rail comes back first, since asking to search it says you want to see it.
          case 'find':
            if (snapRef.current.settings.showPartyRail) {
              findRef.current?.focus()
              findRef.current?.select()
            } else {
              findPending.current = true
              void window.harnes.setSetting('showPartyRail', true)
            }
            break
          case 'next-need': nextRef.current(); break
          case 'quest-log': void window.harnes.setSetting('showQuestRail', !snapRef.current.settings.showQuestRail); break
          case 'spells': setBook(true); break
          // Twice, or three times for a busy pane: see the button.
          case 'eject': ejectRef.current(); break
          case 'config': setConfig(true); break
        }
        return
      }
      // PRESS START, meant literally. Gated on an EMPTY STAGE - no panes of any
      // kind - because the rule this enforces is "there is nothing here that
      // could want this key", and the moment anything is on screen Enter and
      // space belong to it and nothing else.
      //
      // IT SAID "EMPTY PARTY" AND THAT WAS NOT THE SAME THING. A terminal is
      // deliberately not a party member, so a board holding only a shell counted
      // as empty: every Enter and every space typed at that shell - `cd` and a
      // return, a space between two words - was swallowed by this line and
      // opened the cartridge screen instead. The gate has to name the thing it
      // is actually protecting, which is the SCREEN, not the roster.
      const boardEmpty = snap.sessions.length === 0 && snap.terminals.length === 0
      if ((e.key === 'Enter' || e.key === ' ') && boardEmpty) {
        e.preventDefault()
        void onLoad()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [snap, worlds, picker, loading, config, book, roster, equipped, openMap, onLoad, onLoadHere, onOpenOther, onOpenTerminal, cycleTo, moveActive, features])

  // EVERY MERC COUNT ON THE BOARD, from one tally per pane: the card's counter
  // and band, the HUD's MERCS and the collapsed quest log tab. The quest panel
  // runs the same function on the same lists. See core/subagents mercTally.
  // THE PANES THAT HAVE QUESTS, decided once: every session, and a terminal still holding what an agent it ran left
  // behind. The log, every count and YOUR TURN read this one list, so none of them can miss a pane another draws.
  const questPanes = questSessions(snap.sessions, snap.terminals, features.questCamps)
  // DISMISS and CLEAR (renderer/hiddenQuests): gone from every count at once, told to main when UNDO has run out.
  const tellCleared = useRef<(ids: string[], picks: QuestPick[]) => void>(() => {})
  tellCleared.current = (ids, picks) => {
    onClearQuests(ids, picks)
    features.onClearQuests(ids, picks)
  }
  const [, hiddenChanged] = useState(0)
  const [hiddenQuests] = useState(() => new HiddenQuests((ids, picks) => tellCleared.current(ids, picks), () => hiddenChanged((n) => n + 1)))
  useEffect(() => {
    const settle = () => hiddenQuests.settle()
    window.addEventListener('pagehide', settle)
    return () => window.removeEventListener('pagehide', settle)
  }, [hiddenQuests])
  const asks = hiddenQuests.over(snap.questAsks)
  const listsOf = (s: Session) => paneMercLists(s, features.questCamps(s.id), asks)
  // THE COUNTS AT ONE INSTANT. A count can change with time alone (a need over
  // a day old is filed, core/questView), so they are worked out for a given `now`.
  const later = snap.later ?? NO_LATER
  const closes = snap.closedPanes ?? NO_CLOSES
  const countAt = (now: number) => {
    const tallies = new Map<string, MercTally>()
    const tallyOf = (id: string): MercTally => {
      let t = tallies.get(id)
      if (!t) {
        const s = questPanes.find((x) => x.id === id)
        t = mercTally(s ? listsOf(s) : [], now)
        // Processes the pane left running count as a quest does, and wait while its agent works as one does.
        const left = s && !leftWaits(s) ? features.questAttentionCount(id) : 0
        if (left) t = { ...t, attention: t.attention + left }
        tallies.set(id, t)
      }
      return t
    }
    // NEEDS YOU, over the whole board, longest wait first (core/partyList): the
    // top of the party list, and what NEXT (⌘G) walks. A helper's need is the
    // tally's `attention`, the quest log's NEEDS ATTENTION rows, so the card's
    // "!", the log and this section always agree.
    const needs = needsYouList(questPanes, (id) => {
      const count = tallyOf(id).attention
      if (count === 0) return { count, since: null }
      const s = questPanes.find((x) => x.id === id)
      return { count, since: s ? attentionSince(listsOf(s), now) : null }
    }, (id) => Object.hasOwn(later.back, id))
    // And the quests no pane owns, as one entry: the log draws them, so YOUR TURN says them (core/questView yourTurn).
    const listsAt = (id: string) => orphanLists((snap.orphans ?? []).find((o) => o.id === id)?.mercs ?? [], features.questOrphanCamps(id), asks)
    const unknown = listsAt(ORPHAN_UNKNOWN)
    // What each closed pane left, by its own name (core/closedPanes): in NEEDS YOU when it does, else at the party's foot while it runs.
    const left = features.questGone().map((g) => g.label)
    const gone = closedGroups(withCloses(listsAt(ORPHAN_DETACHED), closes, OWN_CAMP), closes.panes, left).map((g) => ({
      pane: { id: g.id, slot: null, title: g.name, when: closedLine(g.closedAt, now), about: g.about, look: g.look },
      count: needsYouCount(g.lists, now) + left.filter((l) => l === g.label).length, since: needsYouSince(g.lists, now), atWork: questView(g.lists, now).atWork.length, reading: questView(g.lists, now).reading.length, ended: () => endedPicks(g.lists, features.questOrphanCamps(ORPHAN_DETACHED), Date.now()),
    }))
    const everything = yourTurn(needs, { count: needsYouCount(unknown, now), since: needsYouSince(unknown, now) }, gone)
    const runOn = gone.filter((g) => g.count === 0 && g.atWork + g.reading > 0)
    // LATER (core/later): what the owner put away is in none of this, and last night's leads.
    const turn = sortLater(everything, later)
    const closed = everything.find((e) => e.pane.id === NOBODYS && later.away.includes(NOBODYS)) as NeedsEntry<ClosedPanes> | undefined
    // The clock runs while something needs you, or a quest is at work or just ended (its timer, its last minute).
    const ticking = needs.length > 0 || questPanes.some((s) => {
      const v = questView(listsOf(s), now)
      return v.atWork.length > 0 || v.uncollected.length > 0 || v.justEnded.length > 0
    })
      // Rows no pane owns (DETACHED, OWNER UNKNOWN) have clocks and a day to run out too.
      || (snap.orphans ?? []).some((o) => o.mercs.length > 0) || [ORPHAN_DETACHED, ORPHAN_UNKNOWN].some((id) => features.questOrphanCamps(id).some((c) => c.mercs.length > 0))
    // What the counts come to, as one string: the only thing a passing second can change here.
    const look = JSON.stringify([questPanes.map((s) => tallyOf(s.id)), turn.map((e) => [e.pane.id, e.why, e.helpers, e.since]), closed?.helpers ?? 0, ticking, gone])
    return { tallyOf, turn, closed, gone, runOn, ticking, look }
  }
  const countedAt = Date.now()
  const { tallyOf, turn, closed, gone, runOn, ticking, look } = countAt(countedAt)
  const hud = hudWithTally(snap.hud, snap.sessions, tallyOf)
  /** Cut off too many together for a card each in NEEDS YOU: one line over the party says it, and YOUR TURN with it (core/cutOff). */
  const cutOff = snap.sessions.filter((s) => s.cutOff?.news === 'line' && !later.away.includes(s.id)).length
  // NO REDRAW EACH SECOND. The party list and the top bar print no running
  // time, so the board is recounted each second and drawn again only when a
  // count changed; the quest log's timers have their own clock.
  const countRef = useRef({ countAt, look })
  countRef.current = { countAt, look }
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!ticking) return
    const t = setInterval(() => {
      const c = countRef.current
      if (c.countAt(Date.now()).look !== c.look) redraw((n) => n + 1)
    }, 1_000)
    return () => clearInterval(t)
  }, [ticking])
  const turnRef = useRef(turn)
  turnRef.current = turn
  /** The box of the quest log somebody is on (a closed pane's, or UNKNOWN PANE), and the pane on stage then: that pane cannot say so. */
  const atNobodys = useRef<{ stage: string; box: string } | null>(null)
  /** The quest log on the rows no pane on the board owns: NEXT when it reaches them, and their card in the party. */
  const openNobodys = (box: string) => {
    atNobodys.current = { stage: snapRef.current.stage.active ?? '', box }
    if (!snapRef.current.settings.showQuestRail) void window.harnes.setSetting('showQuestRail', true)
    setQuestFocus({ sessionId: box, key: null, n: Date.now() })
  }
  // Any pane chosen since is where you are: the log is its again, also when that is the pane they were opened from.
  useEffect(() => {
    if (atNobodys.current !== null && atNobodys.current.stage !== (snap.stage.active ?? '')) atNobodys.current = null
  }, [snap.stage.active])
  const leaveNobodys = () => {
    if (atNobodys.current === null) return
    atNobodys.current = null
    redraw((n) => n + 1)
  }
  const closedOpen = atNobodys.current !== null && atNobodys.current.stage === (snap.stage.active ?? '') ? atNobodys.current.box : null
  const [reopenSaid, setReopenSaid] = useState<{ label: string; at: number; text: string } | null>(null)
  const onReopen = (label: string, at: number) => void openPane(closedName(label), async () => {
    const r = await window.harnes.reopenPane(label, at)
    setReopenSaid('why' in r ? { label, at, text: REOPEN_SAYS[r.why] } : null)
    return 'id' in r ? r.id : null
  })
  const nextRef = useRef(() => {})
  /** Where the next press goes. YOUR TURN names it, so what it says is where it goes. */
  const nextId = (): string | null => {
    const active = snapRef.current.stage.active
    // Still on that box if the stage has not moved since it was opened: the next press goes on from there.
    const from = atNobodys.current !== null && atNobodys.current.stage === (active ?? '') ? atNobodys.current.box : active
    return nextNeedsYou(turnRef.current.map((e) => e.pane.id), from, active)
  }
  nextRef.current = () => {
    const id = nextId()
    atNobodys.current = null
    if (id === NOBODYS || isClosedId(id)) openNobodys(id!)
    else if (id) switchTo(id)
  }

  return (
    // The whole board draws one sprite set, chosen by the system. Everything
    // beneath this reads it from context rather than being handed a theme.
    <SpriteSetContext.Provider value={getSystem(snap.systemId).sprites}>
    <WeaponsContext.Provider value={snap.settings.weapons !== false}>
    <div className="app">
      {import.meta.env.MODE === 'breaktest' ? <Breaker part="window" /> : null}
      <Part name="hud" what="THE TOP BAR" className="hud">
      <Hud
        hud={hud}
        terminals={snap.terminals}
        onParty={openParty}
        partyWhole={snap.settings.showPartyRail && !partyNarrowed}
        systemId={snap.systemId}
        sessions={snap.sessions}
        needs={turn}
        cutOff={cutOff}
        next={nextId()}
        onNext={() => nextRef.current()}
        startedAt={snap.startedAt}
        stats={features.hudStats}
        // Every screen that can cover the board, in one place. Null when none
        // of them is up, so the logo is only a control when it has a job.
        onHome={
          picker || config || roster || book || worlds
            ? () => {
                closeBook(() => {
                  setPicker(null)
                  setConfig(false)
                  setRoster(false)
                  setWorlds(null)
                })
              }
            : null
        }
      />
      </Part>

      <div className="body" style={{ position: 'relative' }}>
        {/* OVER THE BOARD, INSIDE THE BODY. The rails keep working underneath,
            so an overlay reads as something happening on the stage rather than as
            the app stopping, and sits absolute against this box. */}
        {features.overlay}
        {/* The party rail can go the same way the quest log does - and comes
            back the same way: a tab on the edge it left from, or ⌘B. */}
        {snap.settings.showPartyRail ? (
        <Part name="party" what="THE PARTY LIST" className="rail">
        <PartyRail
          onHide={() => void window.harnes.setSetting('showPartyRail', false)}
          sessions={snap.sessions}
          // The shells sit in this rail too - they hold party seats. Without
          // this the rail could not draw them, and an opened terminal was
          // reachable only while it happened to hold the stage.
          terminals={snap.terminals}
          activeId={snap.stage.active}
          onSelect={(id) => { leaveNobodys(); switchTo(id) }}
          onStageAlready={(id) => takeFocus(id, () => stageTerminals.focus(id))}
          onReorder={(ids) => void window.harnes.setPartyOrder(ids)}
          onRailPin={(id) => void window.harnes.toggleRailPin(id)}
          onLabel={(id, label) => void window.harnes.setLabel(id, label)}
          onSetting={(k, v) => void window.harnes.setSetting(k, v)}
          settings={snap.settings}
          systemId={snap.systemId}
          onPickProject={() => void onLoad()}
          onTerminal={() => void onOpenTerminal()}
          onConfig={() => setConfig(true)}
          onSpells={() => setBook(true)}
          onShowQuest={onShowQuest}
          groups={features.groups}
          railRow={features.railRow}
          tally={tallyOf}
          cardChip={features.cardChip}
          cardAlert={features.cardAlert}
          bandLines={features.bandLines}
          paneTopic={features.paneTopic}
          cardNote={features.cardNote}
          searchTerm={features.searchTerm}
          sections={features.railSections}
          fixed={cutOff > 0 ? <CutOffNotice n={cutOff} onDismiss={() => void window.harnes.dismissCutOff()} /> : null}
          banner={
            <>
              <QuestSaveNotice saving={snap.questSaving} />
              <ProcUnreadNotice unread={snap.procUnread} />
              <LoginSettingsNotice unread={snap.loginsUnread} />
              <StartFailNotice failures={snap.startFailures} onConfig={() => setConfig(true)} onDismiss={(id) => void window.harnes.dismissStartFailure(id)} onTry={(ids) => void window.harnes.tryStart(ids)} />
              {features.railBanner}
            </>
          }
          cardAction={features.cardAction}
          onDropInto={features.onDropInto}
          railHead={features.railHead}
          railFoot={features.railFoot}
          selection={features.railSelection}
          dropStrip={features.railDropStrip}
          featureStamp={JSON.stringify(snap.features)}
          onNarrowed={setPartyNarrowed}
          findRef={findRef}
          viewRef={railViewRef}
          needs={turn}
          onClosedPanes={openNobodys}
          closedOpen={closedOpen}
          away={later.away}
          closedAway={closed ?? null}
          runOn={runOn}
          onDismissClosed={(id) => hiddenQuests.hide([ORPHAN_DETACHED], gone.find((g) => g.pane.id === id)?.ended() ?? [])}
          onLater={(ids) => void window.harnes.putLater(ids)}
          onBack={(ids, opened) => void window.harnes.bringBack(ids, opened)}
          onNext={() => nextRef.current()}
          nextKey={NEXT_KEY}
        />
        </Part>
        ) : (
          <RailTab side="party" count={panesNeedingYou(snap.sessions.filter((s) => !later.away.includes(s.id)))} onOpen={() => void window.harnes.setSetting('showPartyRail', true)} />
        )}

        {/* The centre column carries a spacer of the SAME class as the rails'
            heads (a hidden head), so all three columns start their first window
            on one line. Matching the class rather than a measured margin means
            they cannot drift apart when the head's type changes. */}
        <div className="stage-col">
          {castNote && castNote.pane === snap.stage.active && (
            <CastNote note={castNote} onInsert={() => void castHere(castNote.spellId, { send: false })} onClose={closeNote} />
          )}
          <StoppedNotes />
          <RailHeadSpacer />
          <Part name="stage" what="THE STAGE" className="stage">
          <StageArea
            sessions={snap.sessions}
            terminals={snap.terminals}
            stage={snap.stage}
            systemId={snap.systemId}
            terminalFont={snap.terminalFont}
            terminalFontSize={snap.settings.terminalFontSize}
            onFocus={switchTo}
            starting={starting}
            onStart={() => void onLoad()}
            spellBar={spellBar}
            zoom={zoomBar}
            eject={ejectButton}
            paneChip={features.stageChip}
            paneTopic={features.paneTopic}
            paneActions={features.stageActions}
            menuItems={
              <>
                {turn.some((e) => e.pane.id === snap.stage.active) ? <LaterItem onLater={() => void window.harnes.putLater([snap.stage.active!])} /> : null}
                {activeSession ? <OpenInItems own={activeSession.agentId} missing={snap.startMissing} onOpen={(id) => void onOpenOther(id)} /> : null}
              </>
            }
          />
          </Part>
        </div>

        {snap.settings.showQuestRail && (
        <Part name="quests" what="THE QUEST LOG" className="quests">
        <TickingQuestRail
          ticking={ticking}
          at={countedAt}
          sessions={questPanes}
          asks={asks}
          unreadable={snap.questsUnreadable}
          hidden={hiddenQuests.count}
          onUndo={() => hiddenQuests.undo()}
          activeId={snap.stage.active}
          closedOpen={closedOpen}
          closes={closes}
          gone={features.questGone()}
          onReopen={onReopen}
          reopenSaid={reopenSaid}
          onOpenReport={onOpenReport}
          onRevealReport={onRevealReport}
          focus={questFocus}
          camps={features.questCamps}
          attention={features.questAttention}
          attentionCount={features.questAttentionCount}
          orphans={snap.orphans}
          orphanCamps={features.questOrphanCamps}
          onClear={(ids, picks) => hiddenQuests.hide(ids, picks)}
          onSeen={(id, picks) => window.harnes.questsSeen(id, picks)}
          personHere={snap.personHere}
          onLooked={onLooked}
          // EVERY SCREEN THAT COVERS THE BOARD, the rail with it: the
          // World Map and the picker (.map), the cartridge plate, CONFIG, the
          // roster and the spellbook (.overlay), and a feature's overlay (a
          // summons). None of the rail's rows is seen while one is up.
          covered={!!(worlds || picker || loading || config || book || roster || features.overlayUp)}
          onHide={() => void window.harnes.setSetting('showQuestRail', false)}
          before={features.questCards}
        />
        </Part>
        )}
        {/* THE WAY BACK, WHERE IT LEFT. A hidden quest log used to leave only
            ⌘J and a footer hint among ten - and the place you look for a
            missing column is where the column was. So a slim tab holds the
            edge, and one click brings the log back. */}
        {!snap.settings.showQuestRail && (
          <RailTab side="quest" count={hud.mercs} onOpen={() => void window.harnes.setSetting('showQuestRail', true)} />
        )}

        {/* ONE WINDOW AT A TIME. The roster opened ON TOP of CONFIG - behind it,
            as it happened, which is the DOM order telling on itself - and even
            drawn in front it would have been two dialogs deep with two Escapes
            to get out. It is a sub-screen, so it REPLACES its parent and Escape
            puts the parent back, which is how a console menu has always worked:
            you go in, and you come back out to where you were. */}
        {roster && (
          <Part as="screen" name="roster" what="PARTY ROSTER" onStopped={() => setRoster(false)}>
          <RosterMenu
            roster={snap.settings.roster}
            familyRoster={snap.settings.familyRoster}
            mode={snap.settings.classMode}
            onSet={(next) => void window.harnes.setSetting('roster', next)}
            onSetFamily={(next) => void window.harnes.setSetting('familyRoster', next)}
            onSetMode={(next) => void window.harnes.setSetting('classMode', next)}
            onClose={() => {
              setRoster(false)
              setConfig(true)
            }}
          />
          </Part>
        )}

        {book && (
          <Part as="screen" name="spells" what="SPELLS" onStopped={() => { leaveBook.current = null; setBook(false) }}>
          <SpellBook
            spells={snap.spells}
            equipped={snap.settings.equipped}
            onSetSpells={(list) => void window.harnes.setSpells(list)}
            onSetEquipped={(ids) => void window.harnes.setSetting('equipped', ids)}
            target={castTarget ? `P${castTarget.slot} ${castTarget.title}`.toUpperCase() : null}
            onCast={(spellId, opts) => cast(spellId, opts)}
            onClose={() => setBook(false)}
            leaveRef={leaveBook}
          />
          </Part>
        )}

        {config && (
          <Part as="screen" name="config" what="CONFIG" onStopped={() => setConfig(false)}>
          <SettingsMenu
            settings={snap.settings}
            models={snap.models}
            systemId={snap.systemId}
            onSet={(k, v) => void window.harnes.setSetting(k, v)}
            onSetSystem={(id) => void window.harnes.setSystem(id)}
            onOpenRoster={() => {
              setConfig(false)
              setRoster(true)
            }}
            onReset={() => void window.harnes.resetSettings()}
            onClose={() => setConfig(false)}
            rowAction={features.configAction}
            keyHints={features.keyHints}
            startFound={snap.startFound}
            startMissing={snap.startMissing}
            startObserved={snap.startObserved}
            startFailures={snap.startFailures}
            checkStart={checkStart}
          />
          </Part>
        )}

        {picker && (
          <Part as="screen" name="load" what="LOAD" onStopped={() => setPicker(null)}>
          <LevelSelect
            models={snap.models}
            projects={picker.projects}
            accounts={picker.accounts}
            onPick={(cwd, account) => void onPickProject(cwd, account)}
            onCreateAccount={(name) => window.harnes.createAccount(name)}
            onTerminal={() => {
              setPicker(null)
              void onOpenTerminal()
            }}
            onBrowse={(account) => void onBrowse(account)}
            onChoose={(path, agentId, model, worktree, rememberHarness) => {
              // Shown here and kept nowhere until it is loaded. See core/projects LoadChoices.
              setPicker((p) =>
                p
                  ? {
                      ...p,
                      projects: p.projects.map((proj) =>
                        proj.path === path
                          ? { ...proj, ...(rememberHarness ? { agentId, model, remembered: true } : {}), worktree }
                          : proj,
                      ),
                    }
                  : p,
              )
              choices.current.choose(path, agentId, model, worktree, rememberHarness)
            }}
            // HIDE, RESTORE AND FAVORITE ARE ONE OPERATION EACH IN MAIN. These
            // used to send a whole replacement list built from this snapshot,
            // so two changes before the next snapshot arrived lost the first.
            pinned={snap.settings.pinnedProjects}
            onFavorite={(paths, on) => void window.harnes.setFavorite(paths, on)}
            hidden={snap.settings.hiddenProjects}
            onHide={(paths) => void window.harnes.hideProjects(paths)}
            onRestore={(paths) => void onRestoreProjects(paths)}
            onClose={() => setPicker(null)}
          />
          </Part>
        )}

        {loading && <Part as="screen" name="cartridge" what="THE LOADING SCREEN" onStopped={() => setLoading(null)}><CartridgeLoad label={loading} /></Part>}

        {worlds && (
          <Part as="screen" name="map" what="THE MAP" onStopped={() => setWorlds(null)}>
          <WorldMap
            worlds={worlds}
            onEnter={(id) => {
              void window.harnes.setActive(id)
              setWorlds(null)
            }}
            onStart={(cwd) => {
              setWorlds(null)
              void onPickProject(cwd, null)
            }}
            onClose={() => setWorlds(null)}
          />
          </Part>
        )}
      </div>

      <DropNotes
        notes={dropNote.notes}
        active={snap.stage.active}
        onGone={dropNote.drop}
        onAnswer={(pane, what) => {
          window.harnes.attachAnswer(pane, what)
          // The note's button took the keyboard: back to the pane that had it.
          const at = snapRef.current.stage.active
          if (at) takeFocus(at, () => stageTerminals.focus(at))
        }}
      />
      {/* The footer is reference again. The spell bar moved INSIDE the terminal
          window, where the prompt it types into actually lives. */}
      <div
        className="footer"
        ref={footerRef}
        // A TAB STOP, so the arrow keys can scroll a row that overflows.
        tabIndex={0}
        aria-label="Shortcuts"
        // A MOUSE PRESS HERE LEAVES THE KEYBOARD WHERE IT WAS, in the pane: after SPLIT
        // or FAVORITE the next words went to the button. TAB reaches them as before.
        onMouseDown={(e) => e.preventDefault()}
        // A mouse wheel scrolls the row sideways when the hints overflow it.
        onWheel={(e) => {
          const el = e.currentTarget
          if (e.deltaY !== 0 && el.scrollWidth > el.clientWidth) el.scrollLeft += e.deltaY
        }}
        onScroll={markFooterMore}
      >
        {/* SWITCH names two directions, so it is drawn as two: the bracket you
            click is the way you go. Same for MOVE. A single button under a
            two-direction label would have to guess, and guessing wrong on every
            other click is worse than not being clickable. */}
        <span className="hint">
          <button type="button" className="hk" onClick={() => cycleTo(-1)} title="Previous pane"><CmdKey />[</button>
          <button type="button" className="hk" onClick={() => cycleTo(1)} title="Next pane">]</button>
          <span className="hl">SWITCH</span>
        </span>
        <button
          type="button"
          className="hint act"
          title="Keep this pane at the top of the party"
          onClick={() => {
            if (snap.stage.active) void window.harnes.toggleRailPin(snap.stage.active)
          }}
        >
          <span className="hk"><CmdKey />P</span><span className="hl">FAVORITE</span>
        </button>
        <span className="hint">
          <button type="button" className="hk" onClick={() => moveActive(-1)} title="Move up"><CmdKey />↑</button>
          <button type="button" className="hk" onClick={() => moveActive(1)} title="Move down">↓</button>
          <span className="hl">MOVE</span>
        </span>
        <button
          type="button"
          className={`hint act${isHeld(snap.stage) ? ' on' : ''}`}
          aria-pressed={isHeld(snap.stage)}
          title={isHeld(snap.stage) ? 'This pane is held open. Press again to let it go.' : 'Hold this pane open, so the next card you click opens beside it'}
          onClick={() => {
            if (snap.stage.active) void hold(snap.stage.active)
          }}
        >
          <span className="hk"><CmdKey />\</span><span className="hl">SPLIT</span>
        </button>
        <button type="button" className="hint act" title="Every project, with the running ones lit" onClick={() => void openMap()}>
          <span className="hk"><CmdKey />M</span><span className="hl">MAP</span>
        </button>
        <button type="button" className="hint act" title="Load a project: choose a cartridge or a folder (⌘N)" onClick={() => void onLoad()}>
          <span className="hk"><CmdKey />N</span><span className="hl">LOAD</span>
        </button>
        <button type="button" className="hint act" title={"Opens a plain terminal in your home folder. (⌘T)\nHold ⇧ to open it in the selected pane’s folder."} onClick={(e) => void onOpenTerminal(e.shiftKey)}>
          <span className="hk"><CmdKey />T</span><span className="hl">TERMINAL</span>
        </button>
        {/* Reads as the way back as much as the way out: with the log hidden,
            this is the one visible control that brings it back. */}
        <button type="button" className="hint act" title={snap.settings.showQuestRail ? 'Hide the quest log' : 'Show the quest log'} onClick={() => void window.harnes.setSetting('showQuestRail', !snap.settings.showQuestRail)}>
          <span className="hk"><CmdKey />J</span><span className="hl">QUESTS</span>
        </button>
        <button type="button" className="hint act" title="Your saved prompts, and new ones" onClick={() => setBook(true)}>
          <span className="hk"><CmdKey />K</span><span className="hl">SPELLS</span>
        </button>
        <button type="button" className="hint act" title="Every setting, and all the shortcuts" onClick={() => setConfig(true)}>
          <span className="hk"><CmdKey />,</span><span className="hl">CONFIG</span>
        </button>
        <button type="button" className="hint act" title="Close the active pane and stop what it started — press twice. Claude background jobs keep running" onClick={eject}>
          <span className="hk"><CmdKey />W</span><span className="hl">EJECT</span>
        </button>
        {/* TERM AND SYSTEM MOVED TO CONFIG (TERMINAL ▸ TERMINAL FONT, APPEARANCE
            ▸ THEME), where each says what it changes. Two cyclers at the end of
            the shortcut row were the only controls in it that were settings. */}
      </div>
    </div>
    {/* EVERY TOOLTIP IN THE WINDOW, and the party's character sheets. */}
    <Part as="gone" name="tips" what="THE TOOLTIPS">
    <Tips sheet={(id) => {
      const p = snap.sessions.find((s) => s.id === id) ?? snap.terminals.find((t) => t.id === id)
      if (!p) return null
      const s = snap.settings
      return <PaneSheet seed={id} sheet={paneSheet(p, { classes: { mode: s.classMode, roster: s.roster, families: s.familyRoster }, weapons: s.weapons !== false })} />
    }} />
    </Part>
    </WeaponsContext.Provider>
    </SpriteSetContext.Provider>
  )
}

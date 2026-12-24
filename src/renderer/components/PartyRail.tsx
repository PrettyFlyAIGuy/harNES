/**
 * The party rail: the primary interface, mercenaries included.
 *
 * Sessions are party members; their subagents hang beneath them as mercenaries -
 * deliberately lighter, tethered, and never selectable as a stage pane.
 */

import { Draw, Part } from './Part'
import { GAP } from '@core/gap'
import { sameCard } from '@core/reconcile'
import { Fragment, memo, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type ReactNode, type RefObject, useMemo } from 'react'
import type { ContextHp, Mercenary, Session, Terminal } from '@shared/types'
import { arrangeBySections, dropTargetMany, emptySectionSlots, groupRuns, membersWith, previewSections } from '@core/groups'
import type { RailDropStrip, RailGroup, RailSectionUi, RailSelection } from '../feature'
import { HarnessMark } from './HarnessMark'
import { checkedText, unconfirmedText } from '@core/quests'
import { railBand, isHeldMerc, mercWork, formatTokens, mercWord, mercCountLabel, doneLineTitle, tallyTitle, type MercTally } from '@core/subagents'
import type { Settings } from '@core/settings'
import { cardStatus, cardWord, railStatus } from '@core/cardStatus'
import {
  NO_VIEW, type PartyTarget, applySnapshot, arrangeView, bucketCounts, clearFilters, filterCount, keepHeld, moveBlocked, takeSnapshot,
  railValue, toggleActive, toggleChoice, toggleRow, unusedCount, viewActive, type RailView,
} from '@core/railView'
import { CUT_OFF_SAY, cutOffWords } from '@core/cutOff'
import { helpersLine, panesWord, withoutPulled, type NeedsEntry, type NeedsWhy, type PartyDensity } from '@core/partyList'
import { NOBODYS } from '@core/questView'
import { isClosedId, type ClosedPane } from '@core/closedPanes'
import { plainWord } from '@core/questPlain'
import { choiceLabel, ViewMenu } from './ViewMenu'
import { LaterBadge, LaterHead } from './Later'
import { modelTier, modelWords, sameModel } from '@core/runsOn'
import {
  daysToMs, dragScrollSpeed, engagementAt, hoverTarget, moveManyInOrder,
  parseFindQuery, railGroups, railMatches, railOrder, cardFoot,
} from '@core/stage'
import {
  AnimationDirector,
  detectPartyEvents,
  eventKey,
  needsIntervention,
  poseFor,
  LUNGE_MS,
} from '@core/animation'
import { Sprite, MercSprite, MercIcon, PixelGrid, useSpriteBodyDx } from './Sprites'
import { displayArchetype, ARCHETYPE_PARTS, type Archetype } from '@core/archetypes'
import { getSystem } from '../../systems'

/**
 * Battle animation state for the rail. Diffs each snapshot into events
 * (core/animation), rate-limits them, and exposes the set of keys currently
 * mid-lunge. Purely presentational - main knows nothing about any of this.
 */
function useBattleAnimations(sessions: Session[]): Set<string> {
  const prevRef = useRef<Session[]>([])
  const directorRef = useRef(new AnimationDirector())
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())
  const [lunging, setLunging] = useState<Set<string>>(() => new Set())

  useEffect(() => {
    const events = detectPartyEvents(prevRef.current, sessions)
    prevRef.current = sessions
    if (events.length === 0) return

    const now = performance.now()
    for (const ev of events) {
      const key = eventKey(ev)
      if (!directorRef.current.offer(key, now)) continue
      setLunging((prev) => new Set(prev).add(key))
      const timer = setTimeout(() => {
        timersRef.current.delete(timer)
        setLunging((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }, LUNGE_MS)
      timersRef.current.add(timer)
    }
    // Deliberately NO per-run cleanup: snapshots arrive about once a second, and a
    // cleanup here would cancel the pending clear and freeze a sprite mid-lunge.
  }, [sessions])

  // Unmount only: let no timer outlive the rail.
  useEffect(() => {
    const timers = timersRef.current
    return () => timers.forEach(clearTimeout)
  }, [])

  return lunging
}

/**
 * Drag to reorder the party.
 *
 * Order is the user's to arrange and NEVER changes on its own - a row that moves
 * because its status changed costs you the spatial memory of where your sessions
 * live, which is exactly the habit this rail refuses. Status is signalled in
 * place, by colour, glyph, posture and text.
 *
 * The drop is previewed locally so the row follows the cursor, but the committed
 * order round-trips through main, which owns `slot`. Nothing is persisted here.
 */
function useDragOrder<T extends { id: string }>(
  sessions: readonly T[],
  onReorder: (ids: string[], carried: readonly string[], onto: string) => void,
  /** What a drag starting on this card carries; itself alone unless a feature says more. */
  carriedOf: (id: string) => readonly string[] = (id) => [id],
  /**
   * WHY CARDS CANNOT BE MOVED RIGHT NOW (sorted or filtered: core/railView
   * moveBlocked), or null. A drag that starts then is refused and the line is
   * shown instead; nothing moves.
   */
  blocked: () => string | null = () => null,
  onBlocked: (line: string) => void = () => {},
) {
  // The cards being carried, the grabbed one among them. One card, as ever,
  // unless it is part of a selection, which then travels whole.
  const [carried, setCarried] = useState<readonly string[] | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  /**
   * THE SAME TWO FACTS, IN REFS, BECAUSE THE DROP CANNOT WAIT FOR A RENDER.
   *
   * The order was committed from `previewOrder`, which is computed during
   * render and captured by the drop handler of THAT render. Hover a card and
   * release quickly and the two events land in one batch: React has not
   * re-rendered, so the drop still holds the pre-hover closure where nothing
   * was hovered and the preview was null - and the card goes back where it
   * came from, having visibly followed the cursor the whole way.
   *
   * State still drives the preview, because that is a rendering concern. The
   * commit reads refs, because that is a now concern.
   */
  const dragRef = useRef<readonly string[] | null>(null)
  const overRef = useRef<string | null>(null)

  const ids = sessions.map((s) => s.id)
  let previewOrder: T[] | null = null
  if (carried && overId && !carried.includes(overId)) {
    const nextIds = moveManyInOrder(ids, carried, overId)
    if (nextIds !== ids) {
      previewOrder = nextIds
        .map((id) => sessions.find((s) => s.id === id))
        .filter((s): s is T => Boolean(s))
    }
  }

  /** Aim the drop at the card `id`. See core/stage hoverTarget. */
  const hover = (id: string) => {
    // A card you are carrying is not a target, and treating it as one is
    // what made the rail flash.
    const next = dragRef.current?.includes(id) ? overRef.current : hoverTarget(dragRef.current?.[0] ?? null, id, overRef.current)
    overRef.current = next
    // Always set, never compared against `overId`: the scroll loop can aim
    // twice before React re-renders, and the rendered value would be stale.
    // An unchanged value costs React nothing.
    setOverId(next)
  }

  const clear = () => {
    dragRef.current = null
    overRef.current = null
    setCarried(null)
    setOverId(null)
  }

  /** Land whatever the preview shows. Reads refs: see above. */
  const commit = () => {
    const from = dragRef.current
    const onto = overRef.current
    if (from && onto && !from.includes(onto)) {
      const next = moveManyInOrder(ids, from, onto)
      if (next !== ids) onReorder(next, from, onto)
    }
    clear()
  }

  const handlers = (id: string) => ({
    draggable: true,
    // How the scroll loop finds the card under a pointer that has stopped
    // moving - see useDragScroll.
    'data-pane': id,
    onDragStart: (e: React.DragEvent) => {
      const line = blocked()
      if (line) {
        e.preventDefault()
        onBlocked(line)
        return
      }
      const wanted = carriedOf(id).filter((x) => ids.includes(x))
      const going = wanted.includes(id) ? wanted : [id]
      dragRef.current = going
      overRef.current = null
      setCarried(going)
      e.dataTransfer.effectAllowed = 'move'
      // Firefox refuses to start a drag without payload; the ids are also the
      // honest thing to carry.
      e.dataTransfer.setData('text/plain', going.join(','))
      // SEVERAL CARDS SAY SO. The browser's picture of the one card under the
      // pointer would hide that the rest are coming too.
      if (going.length > 1) dragPicture(e, `${going.length} CARDS`)
    },
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      hover(id)
    },
    // Fires even when the drop lands outside the rail, so the preview can
    // never be left stranded.
    onDragEnd: clear,
  })

  /**
   * THE DROP BELONGS TO THE WHOLE RAIL, not to the card under the pointer.
   *
   * It lived on each card, so letting go in the gap between two cards, on the
   * pin rule, or on LOAD below the last card threw the drag away and the card
   * went back where it started - having shown its new place the whole way. Now
   * that the rail scrolls to the bottom under a drag, releasing past the last
   * card is the ordinary way to put a card last. Whatever the preview shows
   * when you let go anywhere in the rail is what you get.
   */
  const zone = {
    onDragOver: (e: React.DragEvent) => {
      if (!dragRef.current) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
    },
    onDrop: (e: React.DragEvent) => {
      if (!dragRef.current) return
      e.preventDefault()
      commit()
    },
  }

  /** Let go of the cards without reordering, handing back what was carried. */
  const release = (): readonly string[] | null => {
    const from = dragRef.current
    clear()
    return from
  }
  /** Aim at nothing: the card is over something that is not a card. */
  const unhover = () => {
    overRef.current = null
    setOverId(null)
  }

  return { carried, overId, handlers, zone, hover, commit, release, unhover, previewOrder }
}

/** The drag's picture: a plate reading `text`, drawn once and gone after the browser has copied it. */
function dragPicture(e: React.DragEvent, text: string): void {
  const plate = document.createElement('div')
  plate.className = 'rail-drag-plate silk'
  plate.textContent = text
  document.body.appendChild(plate)
  try { e.dataTransfer.setDragImage(plate, 12, 12) } catch { /* a picture is a nicety */ }
  setTimeout(() => plate.remove(), 0)
}

/**
 * Scroll the rail while a card is carried near its top or bottom edge.
 *
 * Chromium scrolls a list under a drag only inside a thin band at its very
 * edge, and in practice this rail never moved: a card could only be dropped
 * among the cards already on screen. See core/stage dragScrollSpeed for the
 * rule; this owns the frame loop.
 *
 * A FRAME LOOP, NOT dragover. dragover is how the pointer is known, but holding
 * still at the edge must keep scrolling, and dragover is not a clock.
 *
 * THE LOOP AIMS THE DROP AS WELL AS SCROLLING. Measured: with the pointer held
 * still at the edge, Chromium delivered no dragover at all while the rail
 * scrolled - 11 events in a second and a half, none of them during the scroll.
 * The cards streamed past under the pointer and the carried card stayed where
 * it was. So after every step the loop asks what is under the pointer itself.
 *
 * THE RAIL'S COLUMN IS PART OF THE RAIL. The pointer is read from the document,
 * so it is still known when it leaves the rail - pushing below the bottom is
 * the plainest way to say "further". There it aims at the card at the rail's
 * edge, and letting go there lands the drop instead of throwing it away.
 * Sideways out of the rail, onto the stage, it stops scrolling and a drop is
 * not the rail's.
 */
function useDragScroll(
  railRef: React.RefObject<HTMLDivElement | null>,
  headRef: React.RefObject<HTMLDivElement | null>,
  drag: { active: boolean; hover: (id: string) => void; commit: () => void },
  /** A drop strip over the top of the list: the scroll band starts under it, so aiming at it does not scroll. */
  stripRef?: React.RefObject<HTMLDivElement | null>,
) {
  // The newest hover and commit, for listeners installed once per drag: both
  // close over the rail's order, which a snapshot can change mid-drag.
  const latest = useRef(drag)
  latest.current = drag
  const active = drag.active

  useEffect(() => {
    const rail = railRef.current
    if (!active || !rail) return
    let point: { x: number; y: number } | null = null
    let last = performance.now()
    // Sub-pixel movement carried between frames, so a slow scroll near the
    // inner edge of the band is slow rather than stalled at zero.
    let carry = 0
    let frame = 0

    /** The rail's visible span: under the sticky head, to its bottom edge. */
    const span = () => {
      const box = rail.getBoundingClientRect()
      // Never above the rail, should the head ever stop sticking and scroll
      // away, which would put the top band offscreen.
      const strip = stripRef?.current?.getBoundingClientRect() ?? null
      const top = Math.max(box.top, headRef.current?.getBoundingClientRect().bottom ?? box.top, strip?.bottom ?? box.top)
      return { box, top, strip }
    }
    const inColumn = (x: number, box: DOMRect) => x >= box.left && x <= box.right
    const outside = (e: DragEvent) => !(e.target instanceof Node && rail.contains(e.target))

    const track = (e: DragEvent) => {
      point = { x: e.clientX, y: e.clientY }
      if (outside(e) && inColumn(e.clientX, rail.getBoundingClientRect())) {
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      }
    }
    const drop = (e: DragEvent) => {
      if (!outside(e) || !inColumn(e.clientX, rail.getBoundingClientRect())) return
      e.preventDefault()
      latest.current.commit()
    }
    /** Aim at the card under the pointer - or at the rail's edge, if past it. */
    const aim = (x: number, y: number, top: number, bottom: number) => {
      const el = document.elementFromPoint(x, Math.min(Math.max(y, top + 1), bottom - 1))
      const card = el?.closest<HTMLElement>('[data-pane]')
      if (card?.dataset['pane'] && rail.contains(card)) latest.current.hover(card.dataset['pane'])
    }

    const tick = (now: number) => {
      // Capped, so a frame that arrives late (a hidden window, a busy main
      // thread) cannot jump the rail a screen at once.
      const dt = Math.min(now - last, 50)
      last = now
      const { box, top, strip } = span()
      // Over the drop strip the pointer is aiming at it, not asking to scroll.
      const onStrip = point && strip && point.y >= strip.top && point.y <= strip.bottom
      const speed = point && !onStrip && inColumn(point.x, box) ? dragScrollSpeed(point.y, top, box.bottom) : 0
      if (speed === 0) {
        carry = 0
      } else {
        carry += (speed * dt) / 1000
        const whole = Math.trunc(carry)
        if (whole !== 0) {
          const before = rail.scrollTop
          rail.scrollTop += whole
          carry -= whole
          if (point && rail.scrollTop !== before) aim(point.x, point.y, top, box.bottom)
        }
      }
      frame = requestAnimationFrame(tick)
    }
    document.addEventListener('dragover', track)
    document.addEventListener('drop', drop)
    frame = requestAnimationFrame(tick)
    return () => {
      document.removeEventListener('dragover', track)
      document.removeEventListener('drop', drop)
      cancelAnimationFrame(frame)
    }
  }, [railRef, headRef, stripRef, active])
}

/**
 * Context remaining, as a gauge.
 *
 * Labelled CTX, not HP. The RPG framing is a skin over real information and the
 * information here is the context window - calling it hit points made you
 * translate every time you read it, and translation is exactly what a
 * status-at-a-glance rail cannot afford.
 *
 * The bar is back alongside the number because a gauge answers "how much is
 * left" without being read, which is the question this row exists for; the
 * number answers "how much exactly", which is the rarer one. Segments come from
 * core/context, so the drawing cannot disagree with the reading.
 */
function CtxBar({ ctx, fresh = false }: { ctx: ContextHp | null; fresh?: boolean }) {
  if (!ctx) {
    // NEW, NOT "--", BEFORE THE FIRST TURN. No agent reports its context
    // until it has answered once, so a pane that has not answered has nothing
    // to measure - which is a fact about a new pane, not a missing reading.
    // "--" stays for a pane that has answered and still says nothing.
    return (
      <div className={`ctx none${fresh ? ' fresh' : ''}`}>
        <span className="ctx-k">CTX</span>
        <span className="ctx-track" aria-hidden="true" />
        <span className="ctx-v" title={fresh ? 'No turn yet. The agent reports its context after its first reply.' : undefined}>
          {fresh ? 'NEW' : '--'}
        </span>
      </div>
    )
  }
  // THE WINDOW IS NOT KNOWN: it held more than the default window and nothing
  // measured the one it has, so any percentage would be of a guessed window.
  if (ctx.windowUnknown) {
    return (
      <div className="ctx none unknown">
        <span className="ctx-k">CTX</span>
        <span className="ctx-unknown" title={`${formatTokens(ctx.used).replace(' TOK', ' tokens')} in context. The window size is not known yet.`}>
          WINDOW UNKNOWN
        </span>
      </div>
    )
  }
  const cells = Array.from({ length: ctx.segmentCount }, (_, i) => i < ctx.segments)
  return (
    <div className={`ctx ${ctx.tier === 'ok' ? '' : ctx.tier}`}>
      <span className="ctx-k">CTX</span>
      <span className="ctx-track" aria-hidden="true">
        {cells.map((on, i) => (
          <span key={i} className={`ctx-cell ${on ? 'on' : ''}`} />
        ))}
      </span>
      <span className="ctx-v">
        {ctx.remainingPct}
        {/* THE TILDE MEANS ESTIMATED. harNES reads the exact figure when the
            agent prints one; short of that it works the number out from the
            transcript, and a guess printed as though it were a measurement is
            the one thing a gauge must never do. It says so on hover now,
            because a bare "~" is a question nobody can answer from the screen. */}
        {ctx.inferred ? (
          <span
            className="ctx-approx"
            title="Estimated. The agent has not reported its context size yet, so this is worked out from the transcript."
          >
            ~
          </span>
        ) : null}
      </span>
    </div>
  )
}

export function MercRow({
  merc,
  lunging,
  onShow,
}: {
  merc: Mercenary
  lunging: boolean
  onShow: (m: Mercenary) => void
}) {
  // THE SAME WORDS AS THE QUEST LOG. See mercWord.
  // HELD, NOT CONFIRMED: the log's held line, dim, with no running
  // square and no tool or "thinking" - the records do not show it live.
  const held = isHeldMerc(merc)
  const sub =
    held ? (merc.unconfirmed ? unconfirmedText(merc.checkedAt ?? null) : checkedText(merc.checkedAt ?? null))
    : merc.state === 'working'
      ? `${merc.currentTool ? `using ${merc.currentTool}` : 'thinking'}${merc.tokens && !merc.tokensHidden ? `  ${Math.round(merc.tokens / 1000)}K` : ''}`
      : plainWord(mercWord(merc))

  // A ROW IS NOT A REPORT BUTTON. The whole row used to open the merc's report,
  // which handed a raw record to the system and turned the merc into "left the
  // party" on the way - so any stray click on a finished merc did both. A row
  // now shows the merc in the quest log, where its report is read.
  return (
    <button
      type="button"
      className={`merc ${merc.state} ${merc.read ? 'read' : ''} ${lunging ? 'paid-lunge' : ''}${held ? ' held' : ''}`}
      onClick={() => onShow(merc)}
      title={`${merc.agentType ? `${merc.label} (${merc.agentType})` : merc.label} - show in the quest log`}
    >
      <span className="elbow" />
      <MercSprite state={merc.state} seed={merc.agentId} />
      <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <span className="nm">{merc.label}</span>
        <span className="sub">
          {/* The card's status square, not ▶: an arrow means you can click it. */}
          {merc.state === 'working' && !held && <span className="run-sq" aria-hidden="true" />}
          {sub}
        </span>
      </span>
    </button>
  )
}

/**
 * One seat in the rail: a console, or a plain shell wearing the pin flag the
 * ordering rule needs. The `kind` discriminator is what tells the two apart at
 * the point of drawing, so nothing downstream has to guess from a missing field.
 */
type Shell = Terminal
type RailMember = Session | Shell
const useRailLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect

/**
 * THE FAVORITE BADGE, on a rail card.
 *
 * Lifted wholesale from the cartridge in the drawer, on purpose: that star is
 * already how this app says "keep this one at the top", and inventing a second
 * gesture for the same idea one column away is how two halves of an interface
 * stop feeling like one program.
 *
 * WHY NOT RIGHT-CLICK. There is no context menu anywhere in harNES, and a
 * native one would arrive in system chrome - the wrong font, the wrong corners,
 * over a CRT. A menu is also the wrong shape for a single verb: it hides one
 * action behind a gesture with no affordance, which is the problem this badge
 * exists to solve, not a second way to have it.
 *
 * Hidden until you are on the card, so it costs nothing in a column where
 * vertical space is the scarce resource - and it is not hidden at all when it
 * is ON, because then it is not a control, it is the answer.
 */
function FavoriteBadge({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <span
      role="button"
      // A TAB STOP, so the keyboard reaches it: it shows while it or its card has focus.
      tabIndex={0}
      aria-pressed={on}
      aria-label={on ? 'Remove from favorites' : 'Add to favorites'}
      className={`pcard-fav ${on ? 'on' : ''}`}
      title={on ? 'Remove from favorites (⌘P)' : 'Add to favorites (⌘P)'}
      onClick={(e) => {
        // The card underneath is a button that takes the stage; favouriting
        // something is not a request to go and look at it.
        e.stopPropagation()
        onToggle()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        onToggle()
      }}
    >
      ★
    </span>
  )
}

/**
 * THE NAME ROW, with the name you gave the pane beside the project's - and the
 * one way to give it one: double-click the row. A box opens in place, Enter
 * keeps what you typed, Escape keeps what was there, and an empty box clears
 * it. No pencil icon: the row already looks like the thing it edits, and a
 * control that is only ever wanted on one card in twenty would be twenty
 * glyphs for one click.
 *
 * Why a label at all: two consoles on one project are the same card twice, and
 * the agent's own title for each moves as the talk turns - see Session.label.
 */
/**
 * DOES THIS CLICK ON THE CARD OF THE PANE ON THE STAGE GIVE IT THE KEYBOARD? The card, a
 * button, took it, nothing was opened, and what was typed next went nowhere. Only a plain
 * click of the mouse: with ⌘ or ⇧, or while cards are picked, the next key is the rail's
 * (ESC clears them). Not on something of its own inside the card, nor the name's double
 * click, which opens its box; nor when words on it were dragged over.
 */
export function givesPaneKeys(
  e: Pick<React.MouseEvent, 'button' | 'detail' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'> & { target: unknown; currentTarget: unknown },
  doc: Pick<Document, 'querySelector' | 'getSelection'>,
): boolean {
  if (e.button !== 0 || e.detail === 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || doc.querySelector('.cg-selbar')) return false
  const at = e.target as Element
  if (at.closest('button, input, [role="button"]') !== e.currentTarget || (e.detail > 1 && at.closest('.pcard-name'))) return false
  const words = doc.getSelection()
  return e.detail > 1 || !words || words.isCollapsed || !words.containsNode(e.currentTarget as Node, true)
}

const HINT_NAME = 'Double-click the name to change it.'
/** The two things a card does that nothing on it says. */
const CARD_HINT = `Drag to reorder. ${HINT_NAME}`
function PaneName({ paneId, title, label, editing, onEdit, onLabel, children }: {
  /** Whose character sheet hovering it shows (Tips). */
  paneId: string
  title: string
  label: string | null | undefined
  editing: boolean
  onEdit: (on: boolean) => void
  onLabel: (label: string) => void
  children?: React.ReactNode
}) {
  if (editing) {
    return (
      <span className="pcard-name pcard-name-edit" onClick={(e) => e.stopPropagation()}>
        <input
          className="pcard-label-input"
          defaultValue={label ?? ''}
          placeholder={`name this ${title} pane`}
          spellCheck={false}
          aria-label="Label this pane"
          // Mounted on the double-click, so it takes focus when it appears
          // rather than asking the hand to click a second time.
          autoFocus
          onKeyDown={(e) => {
            // Its letters are its own. harNES's chords are not: ⇧⌘N opens a pane from here too.
            if (!e.metaKey && !e.ctrlKey) e.stopPropagation()
            if (e.key === 'Enter') { onLabel(e.currentTarget.value); onEdit(false) }
            if (e.key === 'Escape') onEdit(false)
          }}
          onBlur={(e) => { onLabel(e.currentTarget.value); onEdit(false) }}
        />
      </span>
    )
  }
  return (
    <span
      className="pcard-name silk"
      data-sheet={paneId}
      onDoubleClick={(e) => { e.stopPropagation(); onEdit(true) }}
    >
      {children}
      <span className="pcard-title">{title}</span>
      {label ? <span className="pcard-label">{label}</span> : null}
    </span>
  )
}

/**
 * A SHELL IN THE RAIL: a party seat with nobody in it yet.
 *
 * It is deliberately the same card as a console - same box, same width, same
 * click - wearing none of a console's furniture. No sprite, no class, no
 * context gauge, no subagent band: a plain shell has not got any of those, and
 * drawing empty versions of them would say the pane was broken rather than
 * unassigned. What it keeps is the seat, the folder it is in, and whether
 * something is printing.
 *
 * The empty frame where the sprite goes is the whole idea. It reads as a slot
 * waiting to be filled, which is exactly what it is - start an agent in this
 * shell and `refreshShells` promotes it: the class, the sprite and the gauge
 * arrive, and this card becomes an ordinary member of the party without ever
 * moving or renumbering.
 */
function TerminalCard({
  pane,
  compact = false,
  focused,
  dragging,
  onSelect,
  onRailPin,
  onLabel,
  editing,
  onEdit,
  handlers,
  action,
  selected,
  questsNeedYou = 0,
  away = false,
}: {
  /** A control a feature adds to the card. */
  action?: React.ReactNode
  pane: Terminal
  /** In NEEDS YOU for this many quests its exited agent left: the red frame, and the line that says so. 0 elsewhere. */
  questsNeedYou?: number
  /** In LATER (core/later): the grey frame. */
  away?: boolean
  /** COMPACT (Settings partyDensity). */
  compact?: boolean
  focused: boolean
  dragging: boolean
  onSelect: (id: string, e?: React.MouseEvent) => void
  onRailPin: (id: string) => void
  onLabel: (id: string, label: string) => void
  editing: boolean
  onEdit: (on: boolean) => void
  handlers: (id: string) => Record<string, unknown>
  /** Picked out on the rail. See RailSelection. */
  selected?: boolean
}) {
  const working = pane.status === 'working'
  return (
    <div {...handlers(pane.id)} className={`seat${dragging ? ' dragging' : ''}`}>
      <CardCorner action={action}>
        <FavoriteBadge on={pane.railPinned} onToggle={() => onRailPin(pane.id)} />
      </CardCorner>
      {selected ? <PickedBadge /> : null}
      <button
        type="button"
        className={`pcard shellcard ${focused ? 'active' : 'idle'}${selected ? ' picked' : ''}${away ? ' in-later' : questsNeedYou ? ' in-needs' : ''}${compact ? ' compact' : ''}`}
        aria-pressed={selected || undefined}
        onClick={(e) => onSelect(pane.id, e)}
        data-sheet-focus={pane.id}
        title={[questsNeedYou ? helpersLine(questsNeedYou) : null, 'Start an agent in this terminal and it joins the party.', CARD_HINT].filter(Boolean).join('\n')}
      >
        <span className="pcard-top">
          <span className="party-slot silk">P{pane.slot}</span>
          <PaneName paneId={pane.id} title={pane.title} label={pane.label} editing={editing} onEdit={onEdit} onLabel={(l) => onLabel(pane.id, l)} />
        </span>

        {/* The seat, drawn empty, in the lane the sprite takes on a console
            card, so a rail of both lines up on one grid. */}
        <span className="pcard-body">
          <span className="sprite-cell shell-cell" aria-hidden="true" data-sheet={pane.id}>
            <span className="shell-slot">&gt;_</span>
          </span>
          <span className="pcard-meta">
            <span className={`pcard-status silk ${working ? 'tone-working' : 'tone-idle'}`}>
              <span className="dot" />
              <StatusWord word={cardWord(pane)} />
            </span>
            {/* WHERE THE CLASS WOULD BE. A shell has no class until an agent is
                noticed in it, and saying so is more use than an empty gap. */}
            <span className="pcard-sub tiny shell-sub">SHELL</span>
          </span>
        </span>
        {questsNeedYou ? (
          <span className="pcard-foot"><span className="pcard-peek pcard-why silk"><BangMark />{helpersLine(questsNeedYou)}</span></span>
        ) : null}
      </button>
    </div>
  )
}

/**
 * THE SHARED-FOLDER MARK ⧉, drawn rather than typed: the label face has no
 * such glyph, and the fallback font drew ⧉ in hairlines
 * beside the shell count's 2px strokes. 13px on the counters' line, 2px walls,
 * the same pixels in every system.
 */
function ContestedMark() {
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M1 1H9V9H1Z M3 3V7H7V3Z" fill="currentColor" fillRule="evenodd" />
      <path d="M4 4H12V12H4Z M6 6V10H10V6Z" fill="currentColor" fillRule="evenodd" />
    </svg>
  )
}

/**
 * THE MERC COUNTER, at the end of the status row: how many mercs this pane has
 * AT WORK right now, Claude subagents and Codex jobs, in merc blue. Hidden
 * when none are. Up to four digits, then 9K+. The tooltip adds how many are
 * done: "5 mercs at work · 8 done".
 *
 * It used to count every merc whose record still existed, dim once all were
 * done, so a card read 35 beside a top bar whose MERCS meant the ones at work.
 */
function MercCounter({ tally }: { tally: Pick<MercTally, 'out' | 'done'> }) {
  return (
    <span className="merc-chip pcard-mercs" title={tallyTitle(tally)}>
      <MercIcon size={13} color="currentColor" />
      {mercCountLabel(tally.out)}
    </span>
  )
}

/**
 * HELPERS THAT NEED YOU, at the status row's end beside the merc counter: the
 * quest log's NEEDS YOU rows for this pane (core/questView), in red, as "! 2".
 */
function NeedCounter({ n }: { n: number }) {
  return (
    <span className="pcard-you" title={helpersLine(n).toLowerCase()}>
      <BangMark />{n}
    </span>
  )
}

/**
 * THE "!" OF A NEED, drawn on the pixel grid rather than typed: 3px strokes,
 * 12px tall, the same in every system (the label face's own "!" did not
 * show at 14px on the card).
 */
export function BangMark() {
  return (
    <svg className="bang-mark" width="4" height="12" viewBox="0 0 4 12" shapeRendering="crispEdges" aria-label="!">
      <path d="M0 0H4V8H0Z M0 10H4V12H0Z" fill="currentColor" />
    </svg>
  )
}

/** NEEDS YOU's entry for a pane that is gone (core/closedPanes), or for what fits no pane (NOBODYS): its id is no pane's. */
export type ClosedPanes = { id: string; slot: null; title: string; when?: string; about?: string | null; look?: ClosedPane['look'] }
const noPane = (id: string): boolean => id === NOBODYS || isClosedId(id)

/**
 * A PANE THAT IS GONE and left something that went on: its name, when it was
 * closed, what it was about. One card each, and one, UNKNOWN PANE, for what
 * harNES can match to none, so the cards here are what NEEDS YOU and YOUR TURN
 * count. The terminal card's look and nothing of a pane's: no status word (no
 * terminal is there to be idle), star, drag or slot. Pressing it opens the
 * quest log on those rows, as NEXT does.
 */
function ClosedPanesCard({ title, when, about, look = null, quests, atWork = 0, compact, settings, away = false, open = false, onLater, onDismiss, onOpen }: {
  title: string
  when?: string | undefined
  about?: string | null | undefined
  look?: ClosedPane['look'] | undefined
  quests: number
  /** Nothing needs you yet: so many still run. */
  atWork?: number
  compact: boolean
  settings: Settings
  away?: boolean
  open?: boolean
  onLater?: () => void
  /** Everything of it that has ended leaves the log. */
  onDismiss?: () => void
  onOpen?: () => void
}) {
  const arch = look ? displayArchetype(look, { mode: settings.classMode, roster: settings.roster, families: settings.familyRoster }) : null
  return (
    <div className="seat" data-closed-panes={open ? 'open' : ''}>
      {onLater ? <CardCorner><LaterBadge onLater={onLater} /></CardCorner> : null}
      {onDismiss ? <CardCorner><button type="button" className="pcard-later silk" onClick={(e) => { e.stopPropagation(); onDismiss() }} title="Take everything of it that has ended out of the quest log. The records are kept.">DISMISS</button></CardCorner> : null}
      <button type="button" className={`pcard shellcard ${open ? 'active' : 'idle'} ${away ? 'in-later' : quests > 0 ? 'in-needs' : ''}${compact ? ' compact' : ''}`} onClick={() => onOpen?.()}
        title={[quests > 0 ? helpersLine(quests) : atWork > 0 ? `${atWork} still running` : 'Still reading this chat.', about, when ? 'this pane is no longer on the board' : "harNES can't tell which pane started this", 'open it in the quest log'].filter(Boolean).join('\n')}>
        <span className="pcard-top">{look ? <HarnessMark agentId={look.agentId} /> : null}<span className="pcard-title">{title}</span></span>
        <span className="pcard-body">
          {look && arch
            ? <span className="sprite-cell gone-cell" aria-hidden="true"><Sprite model={look.model} seed={look.id} archetype={arch} height={32} animations={false} pose="idle" /></span>
            : <span className="sprite-cell shell-cell" aria-hidden="true"><span className="shell-slot">&gt;_</span></span>}
          <span className="pcard-gone">
            {quests > 0 ? <span className="pcard-peek pcard-why silk"><BangMark />{helpersLine(quests)}</span>
              : atWork === 0 ? <span className="pcard-peek silk">STILL READING THIS CHAT</span>
              : <span className="pcard-peek silk pcard-running"><span className="run-sq" aria-hidden="true" />{atWork} STILL RUNNING</span>}
            {when ? <span className="pcard-peek silk">{when}</span> : null}
          </span>
        </span>
      </button>
    </div>
  )
}

/** Why a card is in NEEDS YOU. The card gives no waiting time: the list's order is by it. */
export interface CardNeeds {
  why: NeedsWhy
  helpers: number
}

/** What a memoised card compares its NEEDS YOU facts by. */
function needsLook(n: CardNeeds | null | undefined): string {
  return n ? `${n.why}:${n.helpers}` : ''
}

/**
 * THE CARD'S TOP-RIGHT CORNER: a feature's control (the group picker), then the
 * star, outermost. One flex row, so the two can never be placed by two sets of
 * coordinates in two stylesheets again - they were, and whichever file loaded
 * last decided where the picker sat, on top of the star and across the frame.
 * Outside the card's button, which cannot contain another button.
 */
export function CardCorner({ action, children }: { action?: ReactNode; children: ReactNode }) {
  return (
    <span className="pcard-corner">
      {action}
      {children}
    </span>
  )
}

/** The tick in a picked card's corner. Outside the card's button, so its notched corner cannot clip it. */
function PickedBadge() {
  return <span className="pcard-picked" aria-hidden="true">✓</span>
}

/**
 * THE MODEL CHIP, under the character: the tier it is running on now, in one
 * small word (FABLE, SOL). FILLED while the pane is on the model it started
 * on; OUTLINED once the model id has changed at all, even within one tier (one
 * Opus version to another) - the character still wears the class the
 * starting model drew (see displayArchetype), and this is what says the two
 * now differ. Its space is held on every console card whether or not a model
 * is known yet, so the character never moves within its card when one arrives.
 */
function ModelChip({ model: reported, launch, original, arch }: {
  model: string | null
  /** What it was launched on, until a turn reports (Session.launchModel). */
  launch?: string | null
  original: string | null | undefined
  arch: Archetype
}) {
  const dx = useSpriteBodyDx(arch, SPRITE_H)
  // BEFORE THE FIRST TURN, THE LAUNCH. A new Codex pane has no record until it
  // answers, so the chip was blank and older panes had one (live test
  // 2026-12-04, issue 5). What it was started on fills in, and gives way to
  // what the session reports the moment it does.
  const model = reported ?? launch ?? null
  const tier = modelTier(model)
  const switched = !sameModel(model, original)
  // What it started on, in the fewest words that tell the two apart: the tier
  // when that changed, the whole id when the switch stayed inside one tier.
  const fromTier = original ? modelTier(original) : null
  const from = original ? (fromTier && fromTier !== tier ? fromTier : original) : null
  const tip = model
    ? [model, switched && from ? `STARTED ON ${from}` : null, reported ? null : 'AS LAUNCHED, NOT REPORTED YET'].filter(Boolean).join('\n')
    : undefined
  return (
    <span
      className={`pcard-mdl${switched ? ' is-changed' : ''}`}
      style={{ ['--body-dx' as string]: `${dx.toFixed(2)}px` }}
      title={tier ? tip : undefined}
      aria-label={tier ? `Model ${tier}${switched && from ? `, started on ${from}` : ''}` : undefined}
    >
      {tier ? <span className="mdl-now">{tier}</span> : null}
    </span>
  )
}

/** The drawn height of a console card's character. The chip's offset is measured at it. */
const SPRITE_H = 48

interface SessionCardProps {
  s: Session
  /** In NEEDS YOU at the top of the list: a red frame, and why. See core/partyList. */
  needs?: CardNeeds | null
  /** In LATER at the foot of the list (core/later): a grey frame, and nothing moving. */
  away?: boolean
  /** `needs` as a string, which the memo compares (see needsLook). */
  look?: string
  activeId: string | null
  expandedBand: boolean
  /** This card's sprites mid-lunge, as a string so it compares by value. */
  lungingHere: string
  dragging: boolean
  editing: boolean
  settings: Settings
  /** The rail's minute: a feature's lines in the band (a shell's running time) are redrawn on it. */
  now: number
  alwaysDraw: boolean
  featureStamp: string
  row: React.ReactNode
  /** A feature's warning, drawn in place of the preview line. See FeatureUi.cardAlert. */
  alert?: React.ReactNode
  /** This pane's mercs at work and done, every kind. See core/subagents mercTally. */
  tally?: (paneId: string) => MercTally
  /** At the status row's far end, before the merc counter, from features (a running shell). See FeatureUi.cardChip. */
  cardChip?: (paneId: string) => React.ReactNode
  /** In the focused card's band, before its done line. See FeatureUi.bandLines. */
  bandLines?: (paneId: string, show: (m: Mercenary) => void) => React.ReactNode
  /** What a feature says this pane is on now. See FeatureUi.paneTopic. */
  topic: string | null
  /** Features' lines for the card's tooltip. See FeatureUi.cardNote. */
  note: string | null
  action: React.ReactNode
  /** Picked out on the rail, by a feature's selection. See RailSelection. */
  selected: boolean
  handlers: (id: string) => Record<string, unknown>
  onSelect: (id: string, e?: React.MouseEvent) => void
  onRailPin: (id: string) => void
  onLabel: (id: string, label: string) => void
  setEditingId: (id: string | null) => void
  toggleBand: (id: string) => void
  onShowQuest: (sessionId: string, merc: Mercenary | null) => void
}

/** The colour family a card's status square and word take. DONE is its own, quieter one. */
function statusTone(status: string, done: boolean): string {
  if (done) return 'tone-done'
  if (status === 'working') return 'tone-working'
  if (status === 'idle') return 'tone-idle'
  return 'tone-alert'
}

/**
 * The status word, in a box as wide as STANDBY whatever it says (a hidden
 * copy of the widest word shares its grid cell), so the words line up.
 */
function StatusWord({ word }: { word: string }) {
  return (
    <span className="pcard-word">
      <span>{word}</span>
    </span>
  )
}

/** The lunges belonging to one card, as a string. */
function lungeKey(lunging: ReadonlySet<string>, id: string): string {
  return [...lunging].filter((k) => k === id || k.startsWith(`${id}/`)).sort().join('|')
}

/**
 * ONE CARD, redrawn only when something on it changed. A snapshot arrives about once a
 * second and usually moves one pane, and redrawing all of them was most of the rail's
 * cost. `App` keeps a session's object when nothing in it changed, so comparing by
 * identity is enough. Functions are left out: each only reaches refs and setters, so an
 * older one does the same thing.
 */
const SessionCard = memo(function SessionCard({
  s, needs, away = false, activeId, expandedBand, lungingHere, dragging, editing, settings,
  row, alert, topic, note, tally, cardChip, bandLines, action, selected, handlers, onSelect, onRailPin, onLabel, setEditingId, toggleBand, onShowQuest,
}: SessionCardProps) {
  const lunging = new Set(lungingHere ? lungingHere.split('|') : [])
  const foot = cardFoot(s, topic ?? null)
  // COMPACT (Settings partyDensity): three lines,
  // no model chip, CTX bar or helper band. NEEDS YOU too: one card size in one
  // list (two sizes read as inconsistent).
  const compact = settings.partyDensity === 'compact'
  const classOpts = { mode: settings.classMode, roster: settings.roster, families: settings.familyRoster }
        const focused = s.id === activeId
        const band = railBand(s.mercs, {
          focused,
          cap: settings.mercBandCap,
          expanded: expandedBand,
          mode: settings.bandMode,
        })
        // AT WORK and DONE, every kind: the counter, its tooltip and the band's
        // done line. Without a tally (a test), the pane's own mercs.
        const counts = tally?.(s.id) ?? { ...mercWork([{ kind: 'own', mercs: s.mercs }]), done: 0, doneTokens: 0, doneBy: [], atWork: 0, idle: 0, attention: 0, history: 0 }
        // MAIN'S WORD, work included (core/cardStatus paneStatus); this adds the
        // tooltip for a turn that ended while its work runs.
        const shown = cardStatus(s, counts)
        // REASON AND FOCUS TOGETHER. This used to be focus OR status, so a card
        // could not say both. DONE gets its own quieter frame: it needs a look,
        // not an intervention, and the hot red is kept for HELP / FAILED.
        const done = shown.status === 'needs-you' && s.needsReason === 'done'
        const cls = [focused ? 'active' : '', shown.status, done ? 'done' : '', selected ? 'picked' : '', away ? 'in-later' : needs ? 'in-needs' : '', compact ? 'compact' : ''].filter(Boolean).join(' ')
        const tone = statusTone(shown.status, done)
        const arch = displayArchetype(s, classOpts)
        // Drawn on every card: a command still running is news on any pane, not only the one you are on.
        const chip = cardChip?.(s.id)
        // Only under the focused card, like the band's own rows.
        const extraBand = focused ? bandLines?.(s.id, (m) => onShowQuest(s.id, m)) : null
        // THE COUNTER SAYS HOW MANY ARE AT WORK, and is hidden when none are.
        // Unfocused cards collapse their band to it. The focused
        // card with its band open hides it: the band already lists every one at
        // work, its own mercs as rows and a camp's (Codex jobs) as its lines.
        const bandOpen = focused && band.open
        const showMercs = counts.out > 0 && (compact || !bandOpen)
        // HERE FOR ITS HELPERS, ITS AGENT NOT BUSY: the last line says so, in red, in place of the peek.
        const helperFoot = needs?.why === 'helpers' && shown.status !== 'working' ? helpersLine(needs.helpers) : null
        // CUT OFF WHEN harNES CLOSED, until its agent works again: in red while nobody has had it open.
        const cutFoot = s.cutOff && !helperFoot ? cutOffWords(s.cutOff.at, Date.now()) : null
        // HELPERS THAT NEED YOU, in the cards' own "!": the rows under the quest
        // log's NEEDS YOU (core/subagents mercTally `attention`, core/questView). Said
        // once: not on the status row when the red last line already says it.
        const youCount = helperFoot ? 0 : counts.attention

        return (
          <div key={s.id} {...handlers(s.id)} className={`seat${dragging ? ' dragging' : ''}`}>
            <CardCorner action={action}>
              <FavoriteBadge on={s.railPinned} onToggle={() => onRailPin(s.id)} />
            </CardCorner>
            {selected ? <PickedBadge /> : null}
            <button
              type="button"
              className={`pcard ${cls}`}
              aria-pressed={selected || undefined}
              onClick={(e) => onSelect(s.id, e)}
              data-sheet-focus={s.id}
              // Who it is, what it runs on and where is the character sheet's, on the
              // character and the name (core/paneSheet). Here: the conversation, and what a
              // crowded row drops. No times: the cards say none, and neither does this.
              title={[s.aiTitle, note, counts.attention > 0 ? helpersLine(counts.attention) : null, s.access?.text, needs ? HINT_NAME : CARD_HINT]
                .filter(Boolean)
                .join('\n')}
            >
              {/* THE TITLE ROW, across the whole card: which harness, the
                  project, and your label for the pane. Nothing else rides it -
                  the counters went to the status row and the branch and marks
                  to the bottom row, where they no longer cost the name its width. A starred card keeps the
                  star's corner clear (see .pcard-fav). */}
              <span className="pcard-top">
                <HarnessMark agentId={s.agentId} />
                <span className="party-slot silk">P{s.slot}</span>
                <PaneName
                  paneId={s.id}
                  title={s.title}
                  label={s.label}
                  editing={editing}
                  onEdit={(on) => setEditingId(on ? s.id : null)}
                  onLabel={(l) => onLabel(s.id, l)}
                />
              </span>

              {/* THE BODY, 66px on every agent card: the sprite lane, then three
                  readout rows. */}
              <span className="pcard-body">
                {/* THE SPRITE LANE: character and model chip, nothing above
                    them, in slots held whether or not there is a model to name,
                    so the character stands in the same place on every card. */}
                <span
                  data-sheet={s.id}
                  className={`sprite-cell ${
                    lunging.has(s.id)
                      ? 'lunge'
                      : settings.animations && !away && needsIntervention(s.status, s.needsReason)
                        ? 'jump'
                        : ''
                  }`}
                >
                  <Sprite
                    model={s.model}
                    seed={s.id}
                    // The class the session was loaded as wins over the derived
                    // one; null means nobody chose, so the model still decides -
                    // out of the classes the roster allows.
                    archetype={arch}
                    height={SPRITE_H}
                    animations={settings.animations}
                    pose={lunging.has(s.id) ? 'attack' : poseFor(s.status, s.needsReason)}
                  />
                  {!compact && <ModelChip model={s.model} launch={s.launchModel} original={s.originalModel} arch={arch} />}
                </span>

                <span className="pcard-read">
                  {/* STATUS, and at the row's far end the contested
                      folder's mark and what is still running under it:
                      background shells (a feature's), then mercs.
                      No class word: the character already says it, and the
                      card's tooltip names it. */}
                  <span className="pcard-meta">
                    <span
                      className={`pcard-status silk ${tone}`}
                      title={s.standby ? 'Not started yet - it starts when you open it' : (shown.why ?? undefined)}
                    >
                      <span className={`dot ${s.status === 'needs-you' && !done && !away ? 'blink' : ''}`} />
                      {/* STANDBY, not IDLE. Both are quiet, but only one of them
                          is a process you could type into right now. */}
                      <StatusWord word={cardWord(s)} />
                    </span>
                    {s.contested || chip || showMercs || youCount > 0 || s.access ? (
                      // WRITTEN BACKWARDS, DRAWN FORWARDS. The cluster lays out
                      // right to left (CSS row-reverse) and wraps, one 14px line
                      // showing, so when the row is too narrow for everything the
                      // LAST thing written is the first to go, whole: the ⧉ mark,
                      // then the shell count, then the merc counter. "! n" and the
                      // access word always stay. On screen: ⧉ >_1 ^5 !2 NO PROMPTS.
                      <span className="pcard-run silk">
                        {/* MORE ACCESS THAN THE DEFAULT, as its own record shows it
                            (Session.access): a safety label, so written first and
                            never dropped. It and "! 2" fit beside every status word. */}
                        {s.access ? <span className="pcard-access" title={s.access.text}>{s.access.word}</span> : null}
                        {youCount > 0 ? <NeedCounter n={youCount} /> : null}
                        {showMercs ? <MercCounter tally={counts} /> : null}
                        {chip}
                        {/* Another console is in this same folder. A mark, not a
                            block: sometimes two panes on one tree is what you meant. */}
                        {s.contested ? <span className="pcard-mark mark-contested" title="Another pane is working in this folder"><ContestedMark /></span> : null}
                      </span>
                    ) : null}
                  </span>

                  {!compact && <CtxBar ctx={s.context} fresh={!s.model} />}

                  {/* WHAT IT IS DOING, or WHAT IT IS ABOUT, the row's whole width: no card
                      says how long ago.
                      ALWAYS A ROW, even an empty one, so the readouts never
                      shift when a pane goes quiet. */}
                  <span className="pcard-foot">
                  {alert ? (
                    <span className="pcard-peek pcard-alert">{alert}</span>
                  ) : helperFoot ? (
                    <span className="pcard-peek pcard-why silk"><BangMark />{helperFoot}</span>
                  ) : cutFoot ? (
                    <span className={`pcard-peek silk${needs?.why === 'cut' ? ' pcard-why' : ''}`} title={CUT_OFF_SAY}>{needs?.why === 'cut' ? <BangMark /> : null}{cutFoot}</span>
                  ) : foot.kind === 'live' ? (
                    <span className="pcard-peek" title={foot.text}>{foot.text}</span>
                  ) : foot.kind === 'about' ? (
                    <span className="pcard-peek pcard-about" title={s.aiTitle && s.aiTitle !== foot.text ? `${foot.text}\nstarted as ${s.aiTitle}` : foot.text}>{foot.text}</span>
                  ) : (
                    <span className="pcard-peek" aria-hidden="true">{'\u00a0'}</span>
                  )}
                  </span>
                </span>
              </span>

              {/* THE BOTTOM ROWS, each only when it has something to say, under
                  one rule (CSS: the first row after the body draws it). The
                  details first - branch and login, nothing else: the on-stage
                  and contested marks sit on the status row, so a pane that only
                  shares its folder does not grow an empty strip - then a
                  feature's strip (a summon's role and partner). A card with
                  neither reserves nothing. */}
              {s.branch || s.account ? (
                <span className="pcard-row pcard-detail">
                  <span className="pcard-detail-l">
                    {s.branch ? <span className="pcard-branch" title={s.branch}>{s.branch}</span> : null}
                    {s.account ? (
                      <span className="pcard-acct" title={`Login profile: ${s.account}`}>@{s.account}</span>
                    ) : null}
                  </span>
                </span>
              ) : null}
              {row ? <span className="pcard-row pcard-strip">{row}</span> : null}
            </button>

            {!compact && (band.rows.length > 0 || (band.open && counts.done > 0) || extraBand) && (
              <div className="band">
                {/* SHOW FEWER AT THE TOP TOO. A band opened to every runner
                    can be long, and the only way back was under its last row. */}
                {expandedBand && band.rows.length > settings.mercBandCap && (
                  <button type="button" className="band-more" onClick={() => toggleBand(s.id)}>
                    show fewer
                  </button>
                )}
                {band.rows.map((m) => (
                  <MercRow
                    key={m.agentId}
                    merc={m}
                    lunging={lunging.has(`${s.id}/${m.agentId}`)}
                    onShow={(mm) => onShowQuest(s.id, mm)}
                  />
                ))}
                {band.overflow > 0 && (
                  <button type="button" className="band-more" onClick={() => toggleBand(s.id)}>
                    +{band.overflow} more{band.overflowHeld ? '' : ' running'}
                  </button>
                )}
                {extraBand}
                {/* THE FINISHED ONES, AS ONE LINE: a fact, nothing to press. The
                    quest log lists what is at work and what needs you, not these,
                    so a line that opened it on them opened nothing. It
                    counts what the quest panel's DONE counts, Codex jobs
                    included; the tokens are only the kinds that report them. */}
                {band.open && counts.done > 0 && (
                  <span className="band-more band-done" title={doneLineTitle(counts)}>
                    {counts.done} done
                    {counts.doneTokens > 0 ? `${GAP}${formatTokens(counts.doneTokens)}` : ''}
                  </span>
                )}
                {expandedBand && band.rows.length > settings.mercBandCap && (
                  <button type="button" className="band-more" onClick={() => toggleBand(s.id)}>
                    show fewer
                  </button>
                )}
              </div>
            )}
          </div>
        )
}, sameCard)

const NONE_AWAY: readonly string[] = []
const NOTHING_RUNS_ON: ReadonlyArray<{ pane: ClosedPanes; atWork: number; reading?: number }> = []

export function PartyRail({
  sessions,
  terminals,
  activeId,
  onRailPin,
  onLabel,
  onSelect,
  onPickProject,
  onTerminal,
  onConfig,
  onHide,
  onSpells,
  onShowQuest,
  onReorder,
  onSetting,
  systemId,
  settings,
  groups,
  railRow,
  paneTopic,
  cardNote,
  tally,
  cardChip,
  cardAlert,
  bandLines,
  searchTerm,
  sections,
  banner,
  fixed = null,
  cardAction,
  onDropInto,
  railHead,
  railFoot,
  selection,
  dropStrip,
  onStageAlready,
  featureStamp,
  findRef,
  viewRef,
  onNarrowed,
  initialView,
  needs,
  onClosedPanes,
  closedOpen = null,
  runOn = NOTHING_RUNS_ON,
  onDismissClosed,
  away = NONE_AWAY,
  closedAway,
  onLater,
  onBack,
  onNext,
  nextKey,
}: {
  sessions: Session[]
  /**
   * The plain shells. They sit in this rail beside the consoles because they
   * hold party seats - see createTerminal. Passing them anywhere else is what
   * made an opened terminal unreachable the moment it lost the stage.
   */
  terminals?: Terminal[]
  activeId: string | null
  /** Hold this pane at the top of the rail. The star on each card calls it. */
  onRailPin: (id: string) => void
  /** Name a pane yourself; empty clears. Double-clicking the name calls it. */
  onLabel: (id: string, label: string) => void
  /** Panes the features group together, bracketed when they sit side by side. */
  groups?: RailGroup[]
  /** A row a feature adds to a pane's card. */
  railRow?: (paneId: string) => React.ReactNode
  paneTopic?: (paneId: string) => string | null
  /** Lines for a card's tooltip. See FeatureUi.cardNote. */
  cardNote?: (paneId: string) => string | null
  /** Each pane's mercs at work and done. See core/subagents mercTally. */
  tally?: (paneId: string) => MercTally
  cardChip?: (paneId: string) => React.ReactNode
  /** A feature's warning in place of a card's preview line. See FeatureUi.cardAlert. */
  cardAlert?: (paneId: string) => React.ReactNode
  bandLines?: (paneId: string, show: (m: Mercenary) => void) => React.ReactNode
  /** What a feature wants the search box to find a pane by. */
  searchTerm?: (paneId: string) => string | null
  /** Sections a feature draws the rail in. */
  sections?: RailSectionUi[]
  /** What a feature puts under the head. */
  banner?: React.ReactNode
  /** Over the list, where it never scrolls away: at a start the list goes to the open pane's card at once. */
  fixed?: React.ReactNode
  /** A control a feature adds to a card. */
  cardAction?: (paneId: string) => React.ReactNode
  /** Cards were dragged into a section, or out of them all. */
  onDropInto?: (paneIds: readonly string[], sectionId: string | null) => void
  /** What a feature puts in the head, beside the title. */
  railHead?: React.ReactNode
  /** What a feature puts under the list, above the dock. */
  railFoot?: React.ReactNode
  /** Several cards picked out at once, when a feature offers it. See RailSelection. */
  selection?: RailSelection
  /** A strip over the top of the list while a card is dragged. See RailDropStrip. */
  dropStrip?: RailDropStrip
  /** Changes whenever what the features report does, so their pieces on a card are redrawn. */
  featureStamp?: string
  onSelect: (id: string) => void
  /** A plain click on the card of the pane that is on the stage already: it gets the keyboard. */
  onStageAlready?: (id: string) => void
  /** Load into the focused pane's project. No picker - the button loads. */
  /** Open the system picker, which is a different act from loading. */
  /** Open the cartridge tray. The rail's only way to make a pane. */
  onPickProject: () => void
  /** Open a plain shell - the rail's second way to start something (⌘T). */
  onTerminal?: () => void
  onConfig: () => void
  /** Hide the whole rail (⌘B, or the PARTY tab, brings it back). */
  onHide?: () => void
  /** Open the spellbook. Zero layout cost: it is an overlay, like the picker. */
  onSpells: () => void
  /** Show the quest log on this pane: on one merc, or on its finished ones (null). */
  onShowQuest: (sessionId: string, merc: Mercenary | null) => void
  /** Commit a hand-made order. The rail never reorders itself. */
  onReorder: (ids: string[]) => void
  /** Change a setting from the rail's own controls. */
  onSetting: (key: string, value: unknown) => void
  settings: Settings
  /** Which system is on, so the rail's own heading can be themed like the HUD's. */
  systemId: string
  /** The search box, so ⌘F can reach it from anywhere. App owns the chord. */
  findRef?: RefObject<HTMLInputElement>
  /** What App's chords need from the rail's view: the order ⌘[ ⌘] walk, and whether ⌘↑ ⌘↓ may move a card. */
  viewRef?: MutableRefObject<RailViewBridge | null>
  /** Is FIND or a filter leaving cards out? Only then has PARTY in the top bar anything to show. */
  onNarrowed?: (narrowed: boolean) => void
  /** The view to start in, and the menu drawn open: for a test of the markup. */
  initialView?: RailView & { menuOpen?: boolean }
  /**
   * THE PANES THAT NEED YOU, longest wait first, over the whole board
   * (core/partyList needsYouList, App's). Drawn at the top as NEEDS YOU, the
   * ones FIND and VIEW let through; each is drawn there and not in its place.
   */
  needs?: readonly NeedsEntry<Session | ClosedPanes>[]
  /** Open the quest log on this gone pane's quests, or on UNKNOWN PANE's: their card's click. */
  onClosedPanes?: (id: string) => void
  /** The one the quest log is on (NEXT, or a click): its card is the one you are on. */
  closedOpen?: string | null
  /** Closed panes with work still running and nothing for you yet: at the party's foot, so none runs unseen. */
  runOn?: ReadonlyArray<{ pane: ClosedPanes; atWork: number; reading?: number }>
  /** DISMISS on a closed pane's card. */
  onDismissClosed?: (id: string) => void
  /** LATER (core/later): what is put away, by pane id, and CLOSED PANES' own entry when it is. */
  away?: readonly string[]
  closedAway?: NeedsEntry<ClosedPanes> | null
  /** LATER on one card, or ALL LATER. */
  onLater?: (ids: string[]) => void
  /** ALL BACK, or one that was opened. */
  onBack?: (ids: string[], opened: boolean) => void
  /** NEXT: open the next pane that needs you (App's, the same as its key). */
  onNext?: () => void
  /** NEXT's key, as its hint shows it: the letter after ⌘. */
  nextKey?: string
}) {
  const lunging = useBattleAnimations(sessions)
  // Which sessions have been asked to show every mercenary. Per session, because
  // wanting to see one party member's fan-out says nothing about the others.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggleBand = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  /**
   * THE WHOLE RAIL, consoles and shells together, in seat order.
   *
   * Both kinds hold party slots, so both are ordered by the same rule and one
   * drag reorders across both - dragging a shell above a console is a thing you
   * can mean. A shell is never rail-pinned (there is no control for it), which
   * `railOrder` reads off the flag rather than the kind.
   */
  const allSections = sections ?? []
  const isPinned = (id: string): boolean => Boolean([...sessions, ...(terminals ?? [])].find((m) => m.id === id)?.railPinned)
  const members = arrangeBySections(railOrder<RailMember>([...sessions, ...(terminals ?? [])]), allSections)
  // The newest selection, for handlers a memoised card keeps from an older render.
  const selectionRef = useRef(selection)
  selectionRef.current = selection
  /**
   * THE VIEW (VIEW ▾): order, ticks and the current snapshot. Local, like FIND,
   * and for the same reason: a filter that came back after a restart would be a
   * rail missing half its cards with nothing to say why. Only the days are
   * saved (Settings unusedDays). See core/railView.
   */
  const [savedView, setView] = useState<RailView>(() => {
    if (!initialView) return NO_VIEW
    const { menuOpen: _open, ...v } = initialView
    return { ...NO_VIEW, ...v }
  })
  const view = savedView
  const counts = bucketCounts(members)
  const density: PartyDensity = settings.partyDensity ?? 'cards'
  // Why cards cannot be moved now, read by a drag as it starts. Set below, each render.
  const blockedRef = useRef<string | null>(null)
  /** THE ONE LINE over the top of the list: "CHOOSE MANUAL TO MOVE CARDS". Clears itself. */
  const [notice, setNotice] = useState<string | null>(null)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showNotice = (line: string) => {
    setNotice(line)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), NOTICE_MS)
  }
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current) }, [])
  /** The card the pointer is pressed on: a card that stops matching waits for the press to end. */
  const [pressedId, setPressedId] = useState<string | null>(null)
  useEffect(() => {
    if (pressedId === null) return
    const up = () => setPressedId(null)
    document.addEventListener('pointerup', up)
    document.addEventListener('pointercancel', up)
    return () => {
      document.removeEventListener('pointerup', up)
      document.removeEventListener('pointercancel', up)
    }
  }, [pressedId])
  const { carried, overId, handlers, zone, hover, commit, release, unhover, previewOrder } = useDragOrder(
    members,
    (ids, from, onto) => {
      onReorder(ids)
      const target = dropTargetMany(allSections, from, onto, isPinned)
      if (target !== undefined) onDropInto?.(from.filter((id) => !isPinned(id)), target)
    },
    (id) => selectionRef.current?.carried(id) ?? [id],
    () => blockedRef.current,
    (line) => showNotice(line),
  )
  const dragId = carried?.[0] ?? null
  const railRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const stripRef = useRef<HTMLDivElement>(null)
  useDragScroll(railRef, headRef, { active: carried !== null, hover, commit }, dropStrip ? stripRef : undefined)
  // What the pointer is over while a card is carried, when that is not a card:
  // a group's bar, UNGROUPED, an empty group's row, the new-group strip.
  const [overZone, setOverZone] = useState<string | null>(null)
  useEffect(() => { if (carried === null) setOverZone(null) }, [carried])
  /** Something other than a card that takes a drop: lit while it is aimed at, and handed what was carried. */
  const dropZone = (key: string, land: (ids: readonly string[]) => void) => ({
    onDragOver: (e: React.DragEvent) => {
      if (carried === null) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      unhover()
      setOverZone(key)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOverZone((k) => (k === key ? null : k))
    },
    onDrop: (e: React.DragEvent) => {
      if (carried === null) return
      e.preventDefault()
      e.stopPropagation()
      const from = release()
      if (from && from.length > 0) land(from)
    },
  })
  // Only the DRAG is previewed locally; the committed order still comes back
  // from main, so the rail has exactly one source of truth when nothing is
  // being dragged.
  const ordered: readonly RailMember[] = previewOrder ?? members
  /**
   * How this board decides a class: BY MODEL out of each family's own row, or
   * RANDOM out of the whole roster. Built once per render rather than per card -
   * every session on the rail answers the question the same way.
   */
  const classOpts = {
    mode: settings.classMode,
    roster: settings.roster,
    families: settings.familyRoster,
  }
  /**
   * FIND. A rail of twenty cards is several screens deep, and scrolling it to
   * look for one name is the slow way to do the thing a search box is for.
   *
   * IT FILTERS THE DRAWING, NOT THE PARTY. The drag still works on the whole
   * order underneath, so a card dropped while others are hidden lands next to
   * the card you dropped it on, and nothing you cannot see is lost from the
   * order main saves. The stage does not change either: it shows what it was
   * showing.
   *
   * Local state, on purpose. A filter that came back after a restart would be
   * a rail missing half its cards with nothing to say why.
   */
  const [query, setQuery] = useState('')
  // Where the unfiltered list was scrolled to, so clearing FIND puts it back.
  const position = useRef(0)
  const toTop = useRef(false)
  const [jump, setJump] = useState(0)
  /**
   * A JUMP FROM THE HUD (core/railView PartyTarget). ALL clears FIND and the
   * filters and keeps your place; WORKING ticks VIEW's WORKING row and goes to
   * the top.
   */
  function openParty(target: PartyTarget) {
    setQuery('')
    if (target === 'all') setView(clearFilters)
    else setView((v) => ({ ...clearFilters(v), show: ['WORKING'] }))
    toTop.current = target === 'working'
    setJump(n => n + 1)
  }
  // FIND starts at the top; clearing it, or a jump to ALL, goes back to where you were.
  useRailLayout(() => {
    const list = railRef.current
    if (!list) return
    const top = toTop.current
    toTop.current = false
    list.scrollTop = query || top ? 0 : position.current
  }, [query, jump])
  // Which card has its name box open. One at a time, like any rename, and only when it was asked for: it opened
  // itself for a second pane on a project, and the first prompt typed into that pane became its name.
  const [editingId, setEditingId] = useState<string | null>(null)
  /**
   * THE CLOCK VIEW'S AGES ARE READ AGAINST (NOT USED IN N DAYS, `>7d` in FIND),
   * ticked once a minute. No card prints an age.
   */
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])
  // A FILTER WITH NO BOX TO CLEAR IT IN is a rail with one card hidden and no
  // way back: the box only draws for a party of two or more, so a query left
  // behind when the board shrinks to one is dropped with it.
  // A VIEW KEEPS THE ROW: its menu is in it, and so is the way to clear it.
  const viewOn = viewActive(view)
  useEffect(() => {
    if (members.length <= 1 && query && !viewOn) setQuery('')
  }, [members.length, query, viewOn])
  // A group shares one clock - see engagementAt - so its members age together.
  const ageOf = (m: RailMember): number | null => engagementAt(m, members, groups ?? [])
  const searchable = (m: RailMember): Array<string | null | undefined> => {
    if (m.kind === 'shell') return [`P${m.slot}`, m.title, m.label, 'SHELL', 'TERMINAL', cardWord(m), searchTerm?.(m.id)]
    return [
      m.title,
      m.label,
      `P${m.slot}`,
      m.aiTitle,
      paneTopic?.(m.id),
      choiceLabel('agent', m.agentId),
      m.agentId,
      m.model ?? m.launchModel,
      railValue(m, 'model'),
      // As printed (ASTRA 6.2), beside the id it was recorded under.
      modelWords(m.model ?? m.launchModel),
      ARCHETYPE_PARTS[displayArchetype(m, classOpts)].name,
      m.account,
      m.branch,
      // What the card says, so a search for WORKING finds a pane whose helper is.
      cardWord(m),
      searchTerm?.(m.id),
    ]
  }
  /**
   * `>7d` IN THE SEARCH BOX is the review filter: the cards you have not
   * prompted in that long, oldest first. One box, one operator, rather than a
   * second control - and the chip beside the box types it for you when there
   * is anything for it to find. The saved order is never touched: this is a
   * view, and clearing the box puts the rail back exactly as it was.
   */
  const find = parseFindQuery(query)
  // P3 in FIND is that pane alone, not every name with a 3 in it.
  const slot = /^p\d+$/i.test(find.words) ? find.words.toUpperCase() : null
  /**
   * THEN THE VIEW: the ticked statuses, the age (the chosen days, or a typed
   * `>Nd`, which wins for its query), the order (oldest first under an age
   * filter, else the current snapshot, else manual). See core/railView.
   */
  const unusedMs = daysToMs(settings.unusedDays)
  const arranged = arrangeView(
    find.words ? ordered.filter((m) => slot ? `P${m.slot}` === slot : railMatches(find.words, searchable(m))) : ordered,
    { view, ageOf, now, unusedMs, typedMs: find.olderThanMs },
  )
  // A card that stops matching stays while your hand is on it (pressed, or its name box open).
  const drawnBefore = useRef<readonly string[]>([])
  const [laterUnfolded, setLaterUnfolded] = useState(false)
  // Unfolded by a press: the list scrolls until the first card in it can be read.
  const reveal = useRef(false)
  useLayoutEffect(() => {
    if (!reveal.current) return
    reveal.current = false
    railRef.current?.querySelector('.party-later + *')?.scrollIntoView({ block: 'nearest' })
  }, [laterUnfolded])
  const compactSettings = useMemo(() => ({ ...settings, partyDensity: 'compact' as const }), [settings])
  const held = new Set([pressedId, editingId].filter((x): x is string => x !== null))
  const filtered = filterCount(view) > 0 && held.size > 0 ? keepHeld(arranged, drawnBefore.current, ordered, held) : arranged
  const shown = filtered
  /**
   * NEEDS YOU, as drawn: the board's list (App's, longest wait first), the
   * panes FIND and VIEW let through. A card your hand is on (pressed, or its
   * name box open) stays in the section until you let go, so the DONE you
   * clicked does not leave under the pointer.
   */
  const shownIds = new Set(shown.map((m) => m.id))
  const byId = new Map(ordered.map((m) => [m.id, m]))
  const needsBefore = useRef<readonly NeedsEntry<Session>[]>([])
  // A closed pane is no pane any more: FIND finds it by its name, and any other filter, being about panes, leaves it out.
  const closedShown = (title: string) => filterCount(view) === 0 && find.olderThanMs === null && (!find.words || (!slot && railMatches(find.words, [title, 'CLOSED PANE'])))
  const needsNow = (needs ?? []).filter((e) => (noPane(e.pane.id) ? closedShown(e.pane.title) : shownIds.has(e.pane.id))) as NeedsEntry<Session>[]
  const kept = held.size
    ? needsBefore.current.filter((e) => held.has(e.pane.id) && !needsNow.some((n) => n.pane.id === e.pane.id) && byId.has(e.pane.id))
      .map((e) => ({ ...e, pane: byId.get(e.pane.id) as Session }))
    : []
  const needsShown = kept.length ? [...needsNow, ...kept].sort((a, b) => (a.since ?? Infinity) - (b.since ?? Infinity)) : needsNow
  needsBefore.current = needsShown
  // LATER: drawn at the foot and nowhere else. FIND looks in it, and opens it on what it finds.
  const putAway = new Set(away)
  const laterCards = shown.filter((m) => putAway.has(m.id) && !needsShown.some((e) => e.pane.id === m.id))
  const closedLater = closedAway && closedShown(closedAway.pane.title) ? closedAway : null
  const laterCount = laterCards.length + (closedLater ? 1 : 0)
  const laterOpen = laterUnfolded || query !== ''
  const pulled = new Set([...needsShown.map((e) => e.pane.id), ...laterCards.map((m) => m.id)])
  /** What the rail's own merc mark looks like, handed to a group bar's summary. */
  const mercMark = <MercIcon size={13} color="currentColor" />
  // Panes not used in the chosen days, over the whole rail: VIEW's gold count.
  const unused = unusedCount(members, ageOf, now, unusedMs)
  // FILTERED, the count and × show; a list that may hide cards always says how many.
  const counting = query !== '' || filterCount(view) > 0
  useEffect(() => {
    onNarrowed?.(counting)
    return () => onNarrowed?.(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [counting])
  // A SEARCH, A REVIEW OR A VIEW IS A FLAT LIST: it has to find what is in a
  // closed section, and a sort or oldest-first would scatter the headers.
  const flat = query !== '' || viewOn
  const blockedLine = moveBlocked(view, find.olderThanMs)
  blockedRef.current = blockedLine
  // Freeze the complete board, so changing filters never reshuffles equal rows.
  const sortNow = (order: RailView['order']) => setView(v => ({
    ...v, order, snapshot: order === 'manual' ? null : takeSnapshot(members, order),
  }))
  // Gone with the rail (HIDE): App's chords go back to the plain order.
  useEffect(() => () => { if (viewRef) viewRef.current = null }, [viewRef])
  if (viewRef) {
    viewRef.current = {
      open: openParty,
      // ⌘[ ⌘] follow the whole board in the sorted order, including hidden cards.
      order: savedView.order !== 'manual' && savedView.snapshot ? applySnapshot(members, savedView.snapshot).map((m) => m.id) : null,
      blocked: blockedLine,
      notify: showNotice,
    }
  }
  /**
   * ALL · ACTIVE · NONE, for the whole column.
   *
   * THREE STATES, because the rail always had three and only ever named two.
   * "Show every session's subagents" and "show none of them" are the obvious
   * pair, but the state the app actually ships in is neither: only the FOCUSED
   * session unrolls. Leaving that one unnamed made the two-way toggle lie in
   * both directions - ALL was a departure from a baseline nobody could point
   * at, and NONE could not switch off the focused band because the focus rule
   * sat below the control.
   *
   * It is a persisted setting rather than local state: it is a reading
   * preference, it belongs in CONFIG beside BAND SIZE, and a column you set to
   * NONE should still be NONE tomorrow.
   *
   * The row appears only when some session actually has mercenaries. A control
   * that does nothing is worse than an absent one, because it invites the click.
   */
  // What the drop would do, drawn before it happens, duo and all. Nothing here is saved.
  const landing = carried && overId ? dropTargetMany(allSections, carried, overId, isPinned) : undefined
  const drawnSections = landing !== undefined && carried
    ? previewSections(allSections, [...new Set(carried.filter((id) => !isPinned(id)).flatMap((id) => membersWith(groups ?? [], id)))], landing)
    : allSections
  // A SEARCH OR A REVIEW IS A FLAT LIST: it has to find what is in a closed section,
  // and oldest-first would scatter the headers.
  // Anything a feature draws on a card comes from here, so a card redraws when it moves.
  const cardStamp = `${featureStamp ?? ''}:${members.length}`
  // WHAT EACH CARD SAYS, for the group headers' roll-ups: the same displayed
  // status the card draws, helpers and STANDBY included. See core/cardStatus.
  const statusOf = (id: string): string | undefined => {
    const m = members.find((x) => x.id === id)
    if (!m) return undefined
    return m.kind === 'shell' ? m.status : railStatus(m)
  }
  // Leaving a merc mode drops every per-card override with it, wherever the
  // mode is changed from (CONFIG now) - otherwise a card opened by hand stays
  // open under NONE, which is the lie the old toggle told.
  const bandMode = settings.bandMode
  useEffect(() => { setExpanded(new Set()) }, [bandMode])
  const headerOf = (id: string): ReactNode => {
    const h = allSections.find((x) => x.id === id)?.header
    return typeof h === 'function'
      ? h({ statusOf, pulled: (pid) => pulled.has(pid), atWork: (pid) => tally?.(pid).out ?? 0, mercMark })
      : h
  }

  const drawGroup = (group: RailGroupItem, gi: number): ReactNode =>
    group.kind === 'section' ? (
      group.id === null ? (
        /* UNGROUPED, said in words. It was a bare 1px rule that shrank to
           nothing in the flex column; now a labelled row that keeps its height,
           drawn only where there are groups above it and loose cards below. */
        <div
          key="section-rest"
          className={`rail-section-rest${overZone === 'rest' ? ' over' : ''}`}
          // Dropped here, cards leave their groups.
          {...dropZone('rest', (ids) => onDropInto?.(ids, null))}
        >
          <span className="rail-section-rest-k silk">UNGROUPED <span className="rest-n">{panesWord(looseCount)}</span></span>
        </div>
      ) : (
        /* A CARD CAN BE DROPPED ON A HEADER, which is the only way into a closed
           section, there being no cards in it to land on. */
        <div
          key={`section-${group.id}`}
          className={`rail-section-drop${dragId ? ' armed' : ''}${overZone === `section:${group.id}` ? ' over' : ''}`}
          {...dropZone(`section:${group.id}`, (ids) => onDropInto?.(ids, group.id))}
        >
          <Part name="group-bar" what="THIS GROUP’S BAR" className="part-row"><Draw it={() => headerOf(group.id!)} /></Part>
        </div>
      )
    ) : group.kind === 'rule' ? (find.olderThanMs !== null || viewOn ? null :
      /* The pinned group's bottom edge, with the word sitting ON the line.
         A heading above the group would have cost a whole row of a column
         where vertical space is the scarce resource; this is one hairline
         and a label small enough to ride it. */
      /* NOT UNDER REVIEW. Oldest-first ignores the stars, so the line
         that says "everything above is a favorite" would be a lie. */
      <div key="pin-rule" className="pin-rule" aria-hidden="true">
        <span className="pin-rule-label silk">{getSystem(systemId).copy.pinned}</span>
      </div>
    ) : group.kind === 'shell' ? drawTerminal(group.pane, null) : (
    <Fragment key={`seats-${gi}`}>
    {groupRuns(group.items, groups ?? []).map((run) => {
    const cards = run.items.map((s) => drawCard(s, null, run.group !== null))
    // A GROUP IS BRACKETED when its cards sit together. Dragged apart, each
    // keeps its badge and the bracket simply stops spanning; the rail never
    // reorders itself to keep them adjacent.
    // KEYED BY ITS FIRST CARD TOO: a group dragged apart is two runs of one
    // group, and two siblings sharing the group's key made React keep stale
    // copies - the rail grew cards for panes that did not exist.
    // UNDER A VIEW, A BRACKET NEEDS BOTH PARTNERS side by side: a sort or a
    // filter that leaves one partner alone draws it plain, and the card still
    // names its partner on its own strip.
    return run.group && !(viewOn && run.items.length < 2) ? (
      <div key={`${run.group.id}:${run.items[0]!.id}`} className={run.group.className}>
        <span className="rail-group-tag silk">{run.group.tag}</span>
        {cards}
      </div>
    ) : (
      <Fragment key={run.items[0]!.id}>{cards}</Fragment>
    )
    })}
    </Fragment>
    )

  /**
   * A terminal's card, in its place or in NEEDS YOU. App hands NEEDS YOU a
   * session made up for a terminal whose agent has exited but left a quest that
   * needs you (QuestRail questSessions); it is drawn as the terminal it is,
   * never as an agent: no agent is running there to have a mark, class or CTX.
   */
  function drawTerminal(t: Shell, need: NeedsEntry<Session> | null, away = false): ReactNode {
    return (
      <Part key={t.id} name="card" what={`P${t.slot}’S CARD`} className="part-row" runs="The pane keeps running.">
      <TerminalCard
        compact={away || density === 'compact'}
        away={away}
        action={cardButtons(t.id, need !== null)}
        pane={t}
        focused={t.id === activeId}
        dragging={carried?.includes(t.id) ?? false}
        selected={selection?.has(t.id) ?? false}
        onSelect={clickCard}
        onRailPin={onRailPin}
        onLabel={onLabel}
        editing={editingId === t.id}
        onEdit={(on) => setEditingId(on ? t.id : null)}
        handlers={handlers}
        questsNeedYou={need?.helpers ?? 0}
      />
      </Part>
    )
  }
  /** A card's small buttons before the star: LATER while it needs you, then a feature's. */
  function cardButtons(id: string, needs: boolean): ReactNode {
    return <>{needs && onLater ? <LaterBadge onLater={() => onLater([id])} /> : null}{cardAction?.(id)}</>
  }
  function drawNeed(e: NeedsEntry<Session>): ReactNode {
    if (noPane(e.pane.id)) {
      const p = e.pane as unknown as ClosedPanes
      return <ClosedPanesCard key={p.id} title={p.title} when={p.when} about={p.about} look={p.look} settings={settings} quests={e.helpers} compact={density === 'compact'} open={closedOpen === p.id}
        {...(p.id !== NOBODYS ? (onDismissClosed ? { onDismiss: () => onDismissClosed(p.id) } : {}) : onLater ? { onLater: () => onLater([NOBODYS]) } : {})} onOpen={() => onClosedPanes?.(p.id)} />
    }
    const t = (terminals ?? []).find((x) => x.id === e.pane.id)
    return t ? drawTerminal(t, e) : drawCard(e.pane, e)
  }

  /** One pane as a full card: in NEEDS YOU (with why and since), or in its place. */
  function drawCard(s: Session, need: NeedsEntry<Session> | null, inGroup = false, away = false): ReactNode {
    const cardNeeds: CardNeeds | null = need ? { why: need.why, helpers: need.helpers } : null
    return (
      <Part key={s.id} name="card" what={`P${s.slot}’S CARD`} className="part-row" runs="The pane keeps running.">
      <SessionCard
        s={s}
        needs={cardNeeds}
        away={away}
        look={away ? 'later' : needsLook(cardNeeds)}
        activeId={activeId}
        expandedBand={expanded.has(s.id)}
        lungingHere={lungeKey(lunging, s.id)}
        dragging={carried?.includes(s.id) ?? false}
        editing={editingId === s.id}
        settings={away ? compactSettings : settings}
        now={now}
        // A card in a group draws its partner's details, so it cannot go by its own.
        alwaysDraw={inGroup}
        featureStamp={cardStamp}
        row={railRow?.(s.id)}
        alert={cardAlert?.(s.id)}
        topic={paneTopic?.(s.id) ?? null}
        note={cardNote?.(s.id) ?? null}
        tally={tally}
        cardChip={cardChip}
        bandLines={bandLines}
        action={cardButtons(s.id, need !== null)}
        selected={selection?.has(s.id) ?? false}
        handlers={handlers}
        onSelect={clickCard}
        onRailPin={onRailPin}
        onLabel={onLabel}
        setEditingId={setEditingId}
        toggleBand={toggleBand}
        onShowQuest={onShowQuest}
      />
      </Part>
    )
  }



  // A SEARCH OR A REVIEW IS A FLAT LIST: it has to find what is in a closed section,
  // and oldest-first would scatter the headers.
  const drawnAll = railGroups<Session, Shell>(flat ? [...shown] : [...arrangeBySections(shown, drawnSections)], {
    sections: flat ? [] : drawnSections,
    keepOpen: activeId,
  })
  // THE PANES IN NEEDS YOU ARE DRAWN THERE, not again in their place. Group
  // bars stay, so a shut group still says how many panes it holds.
  const drawn = withoutPulled(drawnAll, pulled)
  // A GROUP WITH NO CARDS YET still gets its bar, and a row to drop on. Not
  // while searching: a filtered list is flat.
  const blocks = flat ? sectionBlocks(drawn) : withEmptySections(sectionBlocks(drawn), drawnSections)
  // Label each run using the current reading. A switched model can start a
  // new run until Refresh Order folds it into its peers. Age takes precedence.
  const facet = view.order === 'agent' || view.order === 'model' ? view.order : null
  const bands: { value: string | null; items: RailMember[] }[] = []
  if (facet && !view.unused && find.olderThanMs === null) {
    for (const pane of shown) {
      if (pulled.has(pane.id)) continue
      const value = railValue(pane, facet)
      const last = bands.at(-1)
      if (last && last.value === value) last.items.push(pane)
      else bands.push({ value, items: [pane] })
    }
  }
  // UNGROUPED n PANES counts the loose panes pulled up into NEEDS YOU too, as a group bar does.
  const looseCount = sectionBlocks(drawnAll).find((b) => b.kind === 'rest')?.items.reduce((n, g) => n + seatCount(g), 0) ?? 0
  /** The cards as drawn, top to bottom: what a ⇧-click selects a range across. NEEDS YOU first. */
  const visibleOrder = [
    ...needsShown.map((e) => e.pane.id).filter((id) => !noPane(id)),
    ...drawn.flatMap((g) => (g.kind === 'agents' ? g.items.map((m) => m.id) : g.kind === 'shell' ? [g.pane.id] : [])),
    ...(laterOpen ? laterCards.map((m) => m.id) : []),
  ]
  const visibleRef = useRef(visibleOrder)
  visibleRef.current = visibleOrder
  drawnBefore.current = visibleOrder
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  /**
   * THE CARD YOU ARE ON IS IN SIGHT. ⌘[ ⌘] and ⌘G go to panes whose cards may be
   * scrolled away, CLOSED PANES' among them. A card you clicked is not moved.
   */
  const byHand = useRef<string | null>(null)
  /** The card the last click was on. */
  const byLast = useRef<string | null>(null)
  const wasOn = useRef<string | null | undefined>(undefined)
  const on = closedOpen ?? activeId
  /**
   * THE CARD YOU CLICKED STAYS UNDER THE POINTER: the list of mercs under the pane you
   * left closes above it, and a second click (it labels a pane) would land on its neighbour.
   */
  const clickedAt = useRef<{ id: string; top: number } | null>(null)
  useLayoutEffect(() => {
    const was = clickedAt.current
    clickedAt.current = null
    const list = railRef.current
    const card = was && was.id === on ? list?.querySelector(`[data-pane="${CSS.escape(was.id)}"]`) : null
    if (list && card) list.scrollTop += card.getBoundingClientRect().top - was!.top
  }, [on])
  useEffect(() => {
    const first = wasOn.current === undefined
    const moved = wasOn.current !== on
    wasOn.current = on
    const clicked = byHand.current === on
    if (moved) byHand.current = null
    if (first || !moved || clicked || on === null) return
    const seat = railRef.current?.querySelector(noPane(on) ? '[data-closed-panes="open"]' : `[data-pane="${CSS.escape(on)}"]`)
    seat?.scrollIntoView({ block: 'nearest' })
    // The card itself above all, where its mercs make it taller than the list.
    seat?.querySelector('.pcard')?.scrollIntoView({ block: 'nearest' })
  }, [on])
  const laterRef = useRef((_id: string) => {})
  laterRef.current = (id) => { if (putAway.has(id)) onBack?.([id], true) }
  /**
   * A CLICK ON A CARD. ⌘ and ⇧ are the selection's, when a feature keeps one; a
   * plain click opens the pane exactly as ever (and the selection clears). One
   * function for the rail's life, reading the newest of everything through refs,
   * because a memoised card keeps the handler it was first drawn with.
   */
  const stageRef = useRef({ activeId, onStageAlready })
  stageRef.current = { activeId, onStageAlready }
  const clickCard = useRef((id: string, e?: React.MouseEvent) => {
    // The second half of a double click belongs to the card the first one hit.
    if ((e?.detail ?? 0) > 1 && byLast.current !== null && byLast.current !== id) return
    byLast.current = id
    const sel = selectionRef.current
    const back = id === stageRef.current.activeId && !!e && givesPaneKeys(e, document)
    const mods = { toggle: Boolean(e && (e.metaKey || e.ctrlKey)), range: Boolean(e?.shiftKey) }
    if (sel?.click(id, mods, visibleRef.current)) return
    // Under the pointer already: the list stays where it is.
    byHand.current = id
    const card = railRef.current?.querySelector(`[data-pane="${CSS.escape(id)}"]`)
    clickedAt.current = card ? { id, top: card.getBoundingClientRect().top } : null
    // Opened from LATER: the owner wants it now.
    laterRef.current(id)
    onSelectRef.current(id)
    if (back) stageRef.current.onStageAlready?.(id)
  }).current

  return (
    <div className={`rail${carried ? ' is-dragging' : ''}`} {...zone}>
      <div className="rail-head" ref={headRef}>
        {/* THE HEADING IS THEMED COPY, not the word PARTY. The HUD strip has
            always read this from the system; the rail hardcoded it, so a system
            that renamed the party got HEROES in the strip and PARTY six pixels
            below it - the engine contradicting itself in one glance. */}
        <span className="rail-title silk">{getSystem(systemId).copy.party}</span>
        {/* NO MERC MODES HERE ANY MORE. ALL / ACTIVE / NONE sat beside PARTY and
            read as a filter on the party; it chooses the merc bands under the
            cards, so it is a reading preference and lives in CONFIG (MERC
            ROWS). The quest log keeps its own modes. */}
        {/* A FEATURE'S CONTROL, beside HIDE (groups put GROUPS ▾ here). See
            the rail-head standard in docs/DESIGN-SYSTEM.md §8.2. */}
        {railHead ? <span className="rail-head-extra">{railHead}</span> : null}
        {onHide && (
          <button type="button" className="rail-mode silk rail-hide" onClick={onHide} title="Hide the party (⌘B)">
            HIDE
          </button>
        )}
        {/* IN THE HEAD, so it stays in reach from the bottom of a long rail.
            Not drawn for a party of one: there is nothing to find - unless a
            view is on, whose menu and × are the way back. */}
        {(members.length > 1 || viewOn) && (
          <div className={`rail-find${counting ? ' on' : ''}`}>
            <label className="rail-find-box">
              <PixelGrid grid={MAG} palette={INK} width={12} height={12} />
              <input
                ref={findRef}
                className="rail-find-input"
                value={query}
                // FIND… beside VIEW ▾; nothing once the count needs the room (the magnifier still says it).
                placeholder={counting ? '' : 'FIND…'}
                spellCheck={false}
                aria-label="Find a party member"
                title="Find by project, pane number, agent, model or status"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  // ESCAPE LEAVES THE INNERMOST STATE: the words first, then the
                  // box. Clearing and leaving in one press would make "clear it
                  // and type something else" two trips to the mouse.
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    if (query) setQuery('')
                    else e.currentTarget.blur()
                  } else if (e.key === 'Enter') {
                    // The top match, the way a search box goes to its first hit.
                    // The filter stays: you may want the next one.
                    e.preventDefault()
                    const first = visibleOrder[0]
                    if (first) {
                      onSelect(first)
                      e.currentTarget.blur()
                    }
                  }
                }}
              />
              {counting ? (
                <>
                  {/* HOW MANY ARE HIDDEN, so a short rail is never mistaken for
                      the whole party. */}
                  <span className="rail-find-count silk">
                    {shown.length} OF {ordered.length}
                  </span>
                  {/* × clears FIND and the filters of the current view. */}
                  <button
                    type="button"
                    className="rail-find-clear"
                    onClick={(e) => { e.preventDefault(); setQuery(''); setView(clearFilters) }}
                    title="Clear (esc)"
                    aria-label="Clear filters"
                  >
                    ×
                  </button>
                </>
              ) : (
                <span className="rail-find-hint hk silk" aria-hidden="true">
                  <PixelGrid grid={CMD} palette={INK} width={7} height={7} />
                  <span>F</span>
                </span>
              )}
            </label>
            {/* VIEW ▾: order and filter by status, agent, model and age. */}
            <ViewMenu
              view={view}
              counts={counts}
              unused={unused}
              days={settings.unusedDays}
              initialOpen={initialView?.menuOpen ?? false}
              members={members}
              onChoice={(facet, value) => setView(v => toggleChoice(v, facet, value))}
              onOrder={sortNow}
              onToggle={(b) => setView((v) => toggleRow(v, b))}
              onToggleActive={() => setView(toggleActive)}
              onToggleUnused={() => setView((v) => ({ ...v, unused: !v.unused }))}
              onDays={(n) => onSetting('unusedDays', n)}
              onRefresh={() => sortNow(view.order)}
              onClear={() => { setQuery(''); setView(clearFilters) }}
            />
            {/* FULL | COMPACT, on a row of its own under FIND: how big each
                pane is drawn below NEEDS YOU. Saved (Settings partyDensity). */}
            <span className="rail-switch silk party-density" role="group" aria-label="Party size">
              <button type="button" className={density === 'cards' ? 'on' : ''} aria-pressed={density === 'cards'}
                title="Every pane a full card" onClick={() => onSetting('partyDensity', 'cards')}>FULL</button>
              <button type="button" className={density === 'compact' ? 'on' : ''} aria-pressed={density === 'compact'}
                title="Every pane a compact card: status, counts and last line, no model or CTX" onClick={() => onSetting('partyDensity', 'compact')}>COMPACT</button>
            </span>
          </div>
        )}
        {fixed ? <div className="rail-fixed">{fixed}</div> : null}
      </div>

      {/* THE LIST SCROLLS ON ITS OWN, between a head and a dock that never
          move. It owns the 20px gutter to its left (see .rail-list) so a
          group's membership line can sit there without narrowing a card. */}
      {/* THE DROP STRIP, only while a card is carried, laid OVER the top of the
          list so nothing under it moves when it appears. */}
      {dropStrip && carried ? (
        <div
          ref={stripRef}
          className={`rail-drop-strip silk${overZone === 'strip' ? ' over' : ''}`}
          style={{ top: headRef.current?.offsetHeight ?? 0 }}
          {...dropZone('strip', (ids) => dropStrip.onDrop(ids))}
        >
          {dropStrip.label}
        </div>
      ) : null}
      {/* MOVING IS PAUSED while sorted or filtered: one line over the top of
          the list, where the drop strip goes, then gone. */}
      {notice ? (
        <div className="rail-notice silk" role="status" style={{ top: (headRef.current?.offsetHeight ?? 0) + 4 }}>
          {notice}
        </div>
      ) : null}
      <div
        className={`rail-list${density === 'compact' ? ' party-compact' : ''}`}
        ref={railRef}
        onScroll={e => {
          if (!query) position.current = e.currentTarget.scrollTop
        }}
        onPointerDown={(e) => {
          const card = (e.target as HTMLElement).closest<HTMLElement>('[data-pane]')
          if (card?.dataset['pane']) setPressedId(card.dataset['pane'])
        }}
      >
        {counting && shown.length === 0 && needsShown.length === 0 ? <div className="rail-none silk">NO MATCH</div> : null}

        {banner}
        {/* NEEDS YOU, at the very top: every pane that wants you, longest wait
            first, as full cards in either size. NEXT (and its key) opens them
            in turn. Only while there is one. See core/partyList. */}
        {needsShown.length > 0 ? (
          <>
            <div className="party-head party-needs silk" role="heading" aria-level={2}>
              <span className="party-head-k">NEEDS YOU <span className="party-head-n">{needsShown.length}</span></span>
              <span className="party-head-rule" aria-hidden="true" />
              {onLater ? (
                <button type="button" className="rail-mode silk party-next" onClick={() => onLater(needsShown.map((e) => e.pane.id))}
                  title="Put all of these away until tomorrow. One comes back sooner if something new needs you there.">
                  ALL LATER
                </button>
              ) : null}
              {onNext ? (
                <button type="button" className="rail-mode silk party-next" onClick={onNext}
                  title={`Open the pane that has waited longest, then the next (⌘${nextKey ?? 'G'})`}>
                  NEXT
                  <span className="hk party-next-k" aria-hidden="true">
                    <PixelGrid grid={CMD} palette={INK} width={7} height={7} />
                    <span>{nextKey ?? 'G'}</span>
                  </span>
                </button>
              ) : null}
            </div>
            {needsShown.map(drawNeed)}
            {/* PARTY, over the rest, only when NEEDS YOU is there to tell it from and there is a rest. */}
            {drawn.length > 0 ? (
              <div className="party-head silk" role="heading" aria-level={2}>
                <span className="party-head-k">PARTY</span>
                <span className="party-head-rule" aria-hidden="true" />
              </div>
            ) : null}
          </>
        ) : null}
        {facet && bands.length ? bands.map(band => {
          const label = choiceLabel(facet, band.value)
          return (
            <Fragment key={band.items[0]!.id}>
              <div className="rv-heading silk">
                <span className="rv-label" title={label}>{label}</span>
                <span className="rv-n">{band.items.length}</span>
              </div>
              {railGroups<Session, Shell>(band.items).map(drawGroup)}
            </Fragment>
          )
        }) : blocks.map((b, bi) =>
          b.kind === 'section' ? (
            <Fragment key={`block-${b.head.kind === 'section' ? b.head.id : bi}`}>
              {drawGroup(b.head, bi * 1000)}
              {/* MEMBERSHIP, down the gutter: a line from under the header to the
                  group's last card, so a card scrolled away from its header still
                  says which group it is in. */}
              {b.items.length > 0 ? (
                <div className="rail-members">{b.items.map((g, gi) => drawGroup(g, bi * 1000 + gi + 1))}</div>
              ) : b.empty && b.head.kind === 'section' && b.head.id !== null ? (
                (() => {
                  const id = b.head.id
                  const section = allSections.find((x) => x.id === id)
                  const placeholder = section && !section.collapsed ? section.placeholder : null
                  return placeholder ? (
                    <div
                      className={`rail-section-empty${overZone === `section:${id}` ? ' over' : ''}`}
                      {...dropZone(`section:${id}`, (ids) => onDropInto?.(ids, id))}
                    >
                      {placeholder}
                    </div>
                  ) : null
                })()
              ) : null}
            </Fragment>
          ) : (
            <Fragment key={`block-${b.kind}-${bi}`}>
              {b.head ? drawGroup(b.head, bi * 1000) : null}
              {b.items.map((g, gi) => drawGroup(g, bi * 1000 + gi + 1))}
            </Fragment>
          ),
        )}
        {/* CLOSED PANES WITH WORK STILL RUNNING, under the party: nothing for you yet. */}
        {runOn.filter((g) => closedShown(g.pane.title)).map((g) => (
          <ClosedPanesCard key={g.pane.id} title={g.pane.title} when={g.pane.when} about={g.pane.about} look={g.pane.look} settings={settings} quests={0} atWork={g.atWork} compact={density === 'compact'}
            open={closedOpen === g.pane.id} onOpen={() => onClosedPanes?.(g.pane.id)} />
        ))}
        {/* LATER, after the last card: what you put away until tomorrow. Its line never scrolls out of sight
            (sticky, both ways): it stands on the dock until the list is scrolled down to it. No line when empty. */}
        {laterCount > 0 ? (
          <>
            <LaterHead count={laterCount} open={laterOpen} onToggle={() => { setLaterUnfolded(!laterOpen); reveal.current = !laterOpen }}
              onAllBack={() => onBack?.([...laterCards.map((m) => m.id), ...(closedLater ? [NOBODYS] : [])], false)} />
            {laterOpen ? laterCards.map((m) => (m.kind === 'shell' ? drawTerminal(m, null, true) : drawCard(m, null, false, true))) : null}
            {laterOpen && closedLater ? (
              <ClosedPanesCard title={closedLater.pane.title} settings={settings} quests={closedLater.helpers} compact away
                onOpen={() => { onBack?.([NOBODYS], true); onClosedPanes?.(NOBODYS) }} />
            ) : null}
          </>
        ) : null}
      </div>

      {railFoot ? <div className="rail-foot">{railFoot}</div> : null}

      {/* THE DOCK: the rail's four verbs, held at its foot whatever the list is
          scrolled to. They used to sit after the last card, a screen or more
          down a long party. Equal cells, one stroke; the two that START
          something are filled, the two that open a menu are outlined. The
          chords are in the tooltips - ⌘N, ⌘T, ⌘K and ⌘, are App's own. */}
      <div className="rail-dock">
        <button type="button" className="dock-btn fill silk" onClick={onPickProject} title="Load a cartridge (⌘N)">
          <span>{getSystem(systemId).copy.load}</span>
        </button>
        <button
          type="button"
          className="dock-btn fill silk"
          onClick={onTerminal}
          disabled={!onTerminal}
          title="Opens a plain terminal in your home folder. (⌘T)"
        >
          <span>&gt;_ TERM</span>
        </button>
        <button type="button" className="dock-btn silk" onClick={onSpells} title="Spell book (⌘K)">
          <span>SPELLS</span>
        </button>
        <button type="button" className="dock-btn silk" onClick={onConfig} title="Config (⌘,)">
          <span>CONFIG</span>
        </button>
      </div>
    </div>
  )
}

type RailGroupItem = ReturnType<typeof railGroups<Session, Shell>>[number]

/** How long the "CLEAR FILTERS TO MOVE CARDS" line stays. */
const NOTICE_MS = 2_400

/** What App's chords read from the rail's view (VIEW ▾). */
export interface RailViewBridge {
  open: (target: PartyTarget) => void
  /** The order ⌘[ ⌘] walk while sorted; null for the rail's own order. */
  order: string[] | null
  /** Why ⌘↑ ⌘↓ cannot move a card now, or null. */
  blocked: string | null
  /** Show that line over the list. */
  notify: (line: string) => void
}

/** How many cards one drawn item holds. */
function seatCount(g: RailGroupItem): number {
  return g.kind === 'agents' ? g.items.length : g.kind === 'shell' ? 1 : 0
}

/**
 * The drawn rail, cut into blocks: a group's header with the cards under it,
 * the UNGROUPED row with the loose cards, and whatever comes before the first
 * section (favorites, the pin rule). Pure, so the cut can be tested.
 */
export type SectionBlock<G> =
  | { kind: 'section'; head: G; items: G[]; empty?: boolean }
  | { kind: 'rest'; head: G; items: G[] }
  | { kind: 'lead'; head: null; items: G[] }

export function sectionBlocks<G extends { kind: string; id?: string | null }>(drawn: readonly G[]): Array<SectionBlock<G>> {
  const out: Array<SectionBlock<G>> = []
  let cur: SectionBlock<G> | null = null
  for (const g of drawn) {
    if (g.kind === 'section') {
      cur = g.id === null ? { kind: 'rest', head: g, items: [] } : { kind: 'section', head: g, items: [] }
      out.push(cur)
    } else if (g.kind === 'rule') {
      // The favorites' edge always comes before any section; it leads.
      cur = { kind: 'lead', head: null, items: [g] }
      out.push(cur)
    } else {
      if (!cur) { cur = { kind: 'lead', head: null, items: [] }; out.push(cur) }
      cur.items.push(g)
    }
  }
  // UNGROUPED is said only where there are groups above it AND loose cards in it.
  return out.filter((b) => b.kind !== 'rest' || b.items.length > 0)
}

/**
 * The blocks, with a block for each section that has no cards at all (a group made
 * empty on purpose), placed where the sections' own order puts it.
 */
export function withEmptySections<G extends { kind: string; id?: string | null }>(
  blocks: Array<SectionBlock<G>>,
  sections: readonly RailSectionUi[] | readonly { id: string; memberIds: readonly string[] }[],
): Array<SectionBlock<G>> {
  const drawn = blocks.flatMap((b) => (b.kind === 'section' && typeof b.head.id === 'string' ? [b.head.id] : []))
  const slots = emptySectionSlots(sections, drawn)
  if (slots.length === 0) return blocks
  const out = [...blocks]
  for (const slot of slots) {
    const block = { kind: 'section' as const, head: { kind: 'section', id: slot.id } as unknown as G, items: [], empty: true }
    const at = slot.before === null
      ? (() => { const rest = out.findIndex((b) => b.kind === 'rest'); return rest < 0 ? out.length : rest })()
      : out.findIndex((b) => b.kind === 'section' && b.head.id === slot.before)
    out.splice(at < 0 ? out.length : at, 0, block)
  }
  return out
}

/** The magnifier and the command key, drawn on the pixel grid like everything else. */
const INK = { '#': 'currentColor' }
const MAG = [
  '..####......',
  '.#....#.....',
  '#......#....',
  '#......#....',
  '#......#....',
  '#......#....',
  '.#....#.....',
  '..####.##...',
  '.......###..',
  '........###.',
  '.........###',
  '..........##',
]
const CMD = ['##...##', '#.#.#.#', '#######', '..#.#..', '#######', '#.#.#.#', '##...##']

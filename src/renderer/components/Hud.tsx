/**
 * The HUD.
 *
 * Rebuilt as an actual console status bar, because the first cut was the only
 * surface in the app that was not a window - a flat strip with a hairline under
 * it, while the party cards, quest cards, stage, spell bar and config had all
 * become framed FF windows. It read as application chrome sitting on top of a
 * game instead of part of one.
 *
 * Three things changed:
 *
 *  1. THE BAR IS ONE WINDOW, with the same stroke, inner line and notched
 *     corners as every other window, so it terminates instead of bleeding off
 *     both edges.
 *  2. IT IS DIVIDED INTO ZONES by rules, and the zones stretch. Roughly sixty
 *     percent of the old bar was dead black between the logo and the counters;
 *     an 8-bit HUD has no empty regions, because every region is reporting.
 *  3. NOTHING FLOATS. "LIVE / ALL SESSIONS" was naked grey text declaring the
 *     scope of every number beside it; it is now the legend of the zone it
 *     describes.
 *
 * Every count still spans ALL sessions and all their subagents. A count whose
 * scope you have to guess is worse than no count.
 */

import { Part } from './Part'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { CUT_OFF_MANY_SAY, cutOffManyHead, cutOffTurn } from '@core/cutOff'
import { formatCount, formatUptime } from '@core/hud'
import { hudLevel, type HudLevel } from '@core/hudFit'
import type { NeedsEntry } from '@core/partyList'
import { bucketCounts, type PartyTarget } from '@core/railView'
import { getSystem } from '../../systems'
import type { Hud as HudData, Session, Terminal } from '@shared/types'
import type { HudStat } from '../feature'

/**
 * One tile: a label over a number. A count is zero-padded; a feature's reading
 * (MAC's "OK") is drawn as given. A tile with an action is a button in the
 * same clothes, and whatever it opens (MAC's panel) hangs under it.
 */
function Stat({ label, value, kind, title, onClick, pressed, children }: {
  label: string
  value: number | string
  kind?: string
  title?: string
  onClick?: () => void
  pressed?: boolean
  children?: ReactNode
}) {
  const body = (
    <>
      <span className="stat-k silk">{label}</span>
      <span className="stat-v jersey">{typeof value === 'number' ? formatCount(value) : value}</span>
    </>
  )
  return (
    <div className={`stat-slot ${kind ?? ''}`}>
      {onClick ? (
        <button type="button" className={`stat stat-btn ${kind ?? ''}`} title={title} onClick={onClick} aria-expanded={pressed}>
          {body}
        </button>
      ) : (
        <div className={`stat ${kind ?? ''}`} title={title}>
          {body}
        </div>
      )}
      {children}
    </div>
  )
}

/** Where a feature's tile goes among the counts when it names no place. */
const STAT_ORDER = 50

/**
 * How long this run has been up. UPTIME, not SESSION: a session is a Claude
 * conversation, and this is harNES's own age.
 *
 * IT REPLACED AN AVERAGE, and the average was the problem: CTX AVG reported
 * the mean headroom across the party, which is a number nobody acts on. You
 * care whether THIS pane is about to compact, and every party card already
 * says so on its own CTX bar - so the zone was spending the widest slot on the
 * bar restating, less usefully, what the rail already showed.
 *
 * This is the other thing a bar like it can say that nothing else does, and it
 * costs no new plumbing on either agent: the app knows when it started. It
 * also sits correctly beside TASKS, which is counted over exactly this window.
 *
 * THE LABEL IS FIXED, not per-system copy. The counts beside it are nouns a
 * theme can rename, but this is a unit of time.
 */
function SessionClock({ startedAt, now }: { startedAt: number; now: number }) {
  return (
    <div className="stat" title="Time since harNES opened">
      <span className="stat-k silk">UPTIME</span>
      <span className="stat-v jersey">{formatUptime(now - startedAt)}</span>
    </div>
  )
}


/**
 * YOUR TURN: how many panes need you, then the one a press opens: the longest
 * waiting, or, standing on one of them already, the one after it. Or
 * ALL CLEAR. It gives no waiting time. It replaced a tile that named the pane
 * open in the terminal (ON STAGE, then VIEWING): the party list's gold frame
 * already says that, and the owner wanted the bar to say whose turn it is. It
 * also replaced the alert chips at the bar's right end, which named the panes
 * at HELP or FAILED: a subset of this list, which also counts DONE and the
 * panes whose quests need you.
 *
 * THE SAME LIST AS THE PARTY LIST'S NEEDS YOU, handed down from App:
 * the count here and the count over the cards cannot disagree.
 * Pressing it is NEXT (⌘G), the same function, so it cycles the same way.
 *
 * THE NAME GIVES WAY. A fixed-width zone (see .zone.nowzone): the count
 * keeps its room and the name ellipsises.
 */
export const YOUR_TURN_TITLE = 'Panes waiting on you, longest first. Click or ⌘G for the next.'

/** What the tile names: a pane, or the quest log's DETACHED rows, which have no slot. */
export type YourTurnEntry = NeedsEntry<{ slot: number | null; title: string }>

export function YourTurn({ needs, cutOff = 0, next, onNext }: {
  needs: readonly YourTurnEntry[]
  /** Cut off together and said in one line over the party (core/cutOff): not in NEEDS YOU, and no ALL CLEAR either. */
  cutOff?: number
  /** The id of the one a press opens, which is the one it names. Absent: the first. */
  next?: string | null
  onNext?: () => void
}) {
  const first = needs.find((e) => (e.pane as { id?: string }).id === next) ?? needs[0]
  if (!first && cutOff > 0) {
    return (
      <div className="now yourturn" title={`${cutOffManyHead(cutOff)}. ${CUT_OFF_MANY_SAY}`}>
        <span className="now-k silk">YOUR TURN</span>
        <span className="now-v silk">{cutOffTurn(cutOff)}</span>
      </div>
    )
  }
  if (!first) {
    return (
      <div className="now yourturn" title={YOUR_TURN_TITLE}>
        <span className="now-k silk">YOUR TURN</span>
        <span className="now-v silk empty">ALL CLEAR</span>
      </div>
    )
  }
  return (
    <button type="button" className="now yourturn live" title={YOUR_TURN_TITLE} onClick={() => onNext?.()}>
      <span className="now-k silk">YOUR TURN</span>
      <span className="now-v silk">
        <span className="yt-n">{needs.length}</span>
        {/* ONE SERIES: the party's P-numbers, shells included. */}
        {first.pane.slot === null ? null : <span className="now-slot">P{first.pane.slot}</span>}
        {/* Quests, not closed panes: the number before it counts what needs you. */}
        <span className="yt-name">{first.pane.slot === null && first.pane.title.endsWith('PANES') ? `${first.pane.title}’ QUESTS` : first.pane.title}</span>
      </span>
    </button>
  )
}

/**
 * How much the bar gives up at its present width (core/hudFit). Measured, not a
 * window width: the counts are wider with SUMMONS, a long count or MAC's words.
 * A zone that is hidden keeps the width it last had, to know when it fits again.
 */
function useHudLevel(bar: RefObject<HTMLDivElement>): HudLevel {
  const [level, setLevel] = useState<HudLevel>(0)
  const seen = useRef({ uptime: 0, last: 0 })
  const measure = useRef(() => {})
  measure.current = () => {
    const el = bar.current
    if (!el) return
    const zone = (name: string) => el.querySelector<HTMLElement>(`:scope > .zone.${name}`)
    const pads = (e: HTMLElement) => { const s = getComputedStyle(e); return parseFloat(s.paddingLeft) + parseFloat(s.paddingRight) }
    const uptime = zone('session')
    if (uptime && uptime.offsetWidth > 0) seen.current.uptime = uptime.offsetWidth
    const last = zone('alert')
    const inside = last?.firstElementChild as HTMLElement | null | undefined
    if (!last || !inside) seen.current.last = 0
    else if (last.offsetWidth > 0) seen.current.last = inside.scrollWidth + pads(last)
    setLevel(hudLevel({
      room: el.clientWidth - pads(el),
      fixed: (zone('brand')?.offsetWidth ?? 0) + (zone('counts')?.offsetWidth ?? 0),
      ...seen.current,
    }))
  }
  // After every draw (a count may have grown), and whenever the bar or the counts change size.
  useLayoutEffect(() => measure.current())
  useEffect(() => {
    const el = bar.current
    if (!el) return
    const watch = new ResizeObserver(() => measure.current())
    watch.observe(el)
    for (const z of el.querySelectorAll(':scope > .zone:not(.nowzone):not(.session)')) watch.observe(z)
    return () => watch.disconnect()
  }, [bar])
  return level
}

export function Hud({
  hud,
  systemId,
  sessions,
  needs = [],
  cutOff = 0,
  next,
  onNext,
  startedAt,
  stats,
  onHome,
  terminals = [],
  onParty,
  partyWhole = false,
}: {
  terminals?: Terminal[]
  onParty?: (target: PartyTarget) => void
  /** The whole party is on the screen already: PARTY is a number then, not a button that would change nothing. */
  partyWhole?: boolean
  hud: HudData
  systemId: string
  sessions: Session[]
  /** NEEDS YOU, longest wait first: App's list, the one the party list draws. See core/partyList needsYouList. */
  needs?: readonly YourTurnEntry[]
  /** See YourTurn. */
  cutOff?: number
  /** The one NEXT opens (App). */
  next?: string | null
  /** NEXT (⌘G): open the longest wait, then the one after. */
  onNext?: () => void
  /** When this run of harNES started, epoch ms. See SessionClock. */
  startedAt: number
  /** What features add to the strip. */
  stats?: HudStat[]
  /**
   * Close whatever screen is covering the board. Null when the board IS what
   * you are looking at, and the logo goes back to being a logo.
   */
  onHome: (() => void) | null
}) {
  const copy = getSystem(systemId).copy
  const bar = useRef<HTMLDivElement>(null)
  const level = useHudLevel(bar)
  const counts = bucketCounts([...sessions, ...terminals])
  // The plan's countdown is minute-resolution and must not depend on a snapshot arriving.
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(t)
  }, [])

  return (
    <div ref={bar} className={`hud${level >= 1 ? ' fit-1' : ''}${level >= 2 ? ' fit-2' : ''}${level >= 3 ? ' fit-3' : ''}`}>
      {/* Zone 1 - who you are */}
      <div className="zone brand">
        {/* THE LOGO IS THE WAY BACK, whenever there is anywhere to go back to.
            Every screen that covers the board could be left with Escape and by
            no other means - which is fine once somebody tells you and invisible
            until they do. The mark in the top-left corner is where every
            application on this machine puts "home", so it is the one place a
            person will try before asking. It stays a plain mark on the board
            itself, because a button that goes where you already are is worse
            than no button. */}
        <span
          // Works from behind a screen, as nothing else does (renderer/keyboard).
          data-way-out=""
          className={`hud-brand ${onHome ? 'home' : ''}`}
          {...(onHome
            ? {
                role: 'button' as const,
                tabIndex: 0,
                title: 'Back to the board (ESC)',
                onClick: onHome,
                onKeyDown: (e: ReactKeyboardEvent) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    onHome()
                  }
                },
              }
            : {})}
        >
          <span className="pill">
            <span className="pill-in ps2p">
              har<span className="pill-nes">NES</span>
            </span>
          </span>
          <span className="hud-desc silk" aria-label="Agent console">
            {'AGENT CONSOLE'.split('').map((ch, i) =>
              ch === ' ' ? (
                <span key={i} className="gap" aria-hidden="true" />
              ) : (
                <span key={i} aria-hidden="true">{ch}</span>
              ),
            )}
          </span>
        </span>
      </div>

      {/* Zone 2 - the counts. The scope used to be stated by a legend running
          under the whole zone; every count here spans all sessions and all their
          subagents, which is the only scope this bar has ever reported, so a
          line of type restating it on every render was decoration. */}
      <div className="zone counts">
        <Stat label={copy.party} value={hud.party} title={partyWhole ? 'Panes and terminals on the board' : 'Show the whole party'} onClick={onParty && !partyWhole ? () => onParty('all') : undefined} />
        {/* AT WORK NOW, every pane: the sum of every card's counter. See
            core/subagents mercTally. The all-time figure it carried in its
            tooltip ("M on this board") counted something no other place did. */}
        <Stat label={copy.mercs} value={hud.mercs} kind="mercs" title="Mercs at work right now, across every pane" />
        {/* Features' tiles in the order they ask for: MAC (always, in a fixed
            slot), then SUMMONS (only while a pair exists), so a tile coming or
            going never moves one before it. */}
        {[...(stats ?? [])]
          .sort((a, b) => (a.order ?? STAT_ORDER) - (b.order ?? STAT_ORDER))
          .map((x) => (
            <Part key={x.key} name={`hud.${x.key}`} what={x.label} as="bit">
            <Stat label={x.label} value={x.value} kind={x.className} title={x.title} onClick={x.onClick} pressed={x.pressed}>
              {x.panel}
            </Stat>
            </Part>
          ))}
      </div>

      {/* Zone 4 - how long this run has been up. */}
      <div className="zone session">
        <Part name="hud.uptime" what="UPTIME" as="bit"><SessionClock startedAt={startedAt} now={now} /></Part>
      </div>

      {/* Zone 5 - whose turn it is. */}
      <div className="zone nowzone">
        <Part name="hud.turn" what="YOUR TURN" as="bit"><YourTurn needs={needs} cutOff={cutOff} next={next ?? null} onNext={onNext} /></Part>
      </div>

      {/* Zone 6 - WORKING n, a way into the party list's working panes. YOUR
          TURN says who is waiting and MAC says how the Mac is, so nothing else
          is drawn here. It takes the remaining width; empty, it is a calm panel. */}
      <div className="zone alert">
        {onParty && counts.WORKING > 0 ? (
            <div className="party-activity">
              <button className="silk" type="button" title="Show the working panes in the party list" onClick={() => onParty('working')}>
                WORKING <b>{formatCount(counts.WORKING)}</b>
              </button>
            </div>
          ) : null}
      </div>
    </div>
  )
}

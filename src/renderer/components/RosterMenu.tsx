/**
 * THE ROSTER — which classes a party may draw, and who decides.
 *
 * A LIST OF SPRITES, not a list of words, because the thing being chosen is a
 * drawing. "Do I want a ninja" is a question about a body you either like on
 * your board or you do not, and no settings row phrased in words can ask it.
 *
 * TWO SCREENS IN ONE, because there are two questions and they have different
 * shapes:
 *
 *   BY MODEL   a grid: four model families down the side, twelve classes
 *              across. Tick which classes each family may draw. The hardcoded
 *              mapping - Fable means caster, Opus means holy - is now only the
 *              DEFAULT: a family with nothing ticked keeps its native three, and
 *              anyone who wants their Opus sessions drawn as bards can say so.
 *   RANDOM     one row of twelve. The model has stopped deciding, so there is
 *              one pool and this is it.
 *
 * WHAT SWITCHING ONE OFF DOES. Class is derived from the session id inside
 * whichever pool applies, so a session that would have been a ninja becomes
 * something else in the same pool - deterministically, and for as long as the
 * pool stands. It never hides a session and it cannot leave one with no body: an
 * empty pool falls back to its default, because a pane you cannot tell from
 * another is worse than one wearing a class you dislike.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ALL_ARCHETYPES,
  ARCHETYPE_BLURB,
  ARCHETYPE_PARTS,
  FAMILY_ARCHETYPES,
  MODEL_FAMILIES,
  familyVariants,
  castRowMove,
  type Archetype,
  type ClassMode,
  FAMILY_CODEX_NAME,
  type ModelFamily,
} from '@core/archetypes'
import { Sprite } from './Sprites'

/**
 * The tier's name, as the screen prints it.
 *
 * A LOOKUP TABLE USED TO LIVE HERE, translating `caster` into FABLE - which was
 * the screen quietly correcting a name the data had wrong. The tiers are named
 * after their models now, so this is an uppercase and nothing else.
 */
const familyName = (f: ModelFamily) => f.toUpperCase()

/** The heading: the Claude tier with the Codex level beside it, FABLE / ASTRA. */
const familyLabel = (f: ModelFamily) => `${f.toUpperCase()} / ${FAMILY_CODEX_NAME[f].toUpperCase()}`

const shortName = (a: Archetype) => ARCHETYPE_PARTS[a].name

export function RosterMenu({
  roster,
  familyRoster,
  mode,
  onSet,
  onSetFamily,
  onSetMode,
  onClose,
}: {
  /** RANDOM's pool. EMPTY MEANS ALL - see settings.roster. */
  roster: string[]
  /** BY MODEL's pools. A family with no entry keeps its native classes. */
  familyRoster: Record<string, string[]>
  mode: ClassMode
  onSet: (next: string[]) => void
  onSetFamily: (next: Record<string, string[]>) => void
  onSetMode: (next: ClassMode) => void
  onClose: () => void
}) {
  // The cursor is a cell: a column always, and a row only when the grid has
  // rows. RANDOM is the same screen with one row.
  const [col, setCol] = useState(0)
  const [row, setRow] = useState(0)
  const hostRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    hostRef.current?.focus()
  }, [])
  // ESC GOES BACK TO CONFIG wherever the focus has wandered: a click on the
  // backdrop's edge or a lost focus left the keys going nowhere, and the board's
  // own handler stands aside while an overlay is open.
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || hostRef.current?.contains(document.activeElement)) return
      e.preventDefault()
      onClose()
    }
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const at = ALL_ARCHETYPES[Math.min(col, ALL_ARCHETYPES.length - 1)]!

  /** Is this class in that family's pool? In the whole roster? */
  const litIn = (family: ModelFamily, a: Archetype) => familyVariants(family, familyRoster).includes(a)
  const litAll = (a: Archetype) => roster.length === 0 || roster.includes(a)

  const toggleAll = (a: Archetype) => {
    // The stored list is an ALLOW-list, so the first switch-off has to write out
    // everything that stays. That is what keeps "empty means all" honest.
    //
    // IT USED TO STRIP `a` FIRST and then ask whether the list contained it,
    // which is a question with one answer - so switching a class off switched it
    // straight back on, and only the ones already off could be clicked at all.
    const current = roster.length === 0 ? [...ALL_ARCHETYPES] : [...roster]
    const next = current.includes(a) ? current.filter((x) => x !== a) : [...current, a]
    if (next.length === 0) return // one must survive
    // Back to "all" when everything is on again, so the setting returns to its
    // default shape rather than storing a list that means the same thing.
    onSet(next.length === ALL_ARCHETYPES.length ? [] : next)
  }

  const toggleFamily = (family: ModelFamily, a: Archetype) => {
    const current = familyVariants(family, familyRoster) as Archetype[]
    const next = current.includes(a) ? current.filter((x) => x !== a) : [...current, a]
    if (next.length === 0) return // a family may not be emptied
    const out = { ...familyRoster }
    // A family back on its native three stores nothing, so "put back" is
    // indistinguishable from "never touched".
    const native = FAMILY_ARCHETYPES[family]
    const isNative = next.length === native.length && native.every((x) => next.includes(x))
    if (isNative) delete out[family]
    else out[family] = next
    onSetFamily(out)
  }

  const activate = () => {
    if (mode === 'roster') return toggleAll(at)
    toggleFamily(MODEL_FAMILIES[Math.min(row, MODEL_FAMILIES.length - 1)]!, at)
  }

  // ONE CLASS HAS THE KEYBOARD: when the arrows move the cursor off a class that
  // has the focus, the focus goes along, so the ring and the cursor never part.
  useEffect(() => {
    const body = hostRef.current?.querySelector('.roster-body')
    const at = document.activeElement
    const to = body?.querySelector<HTMLElement>('.cursor')
    if (body && to && at !== to && at instanceof HTMLElement && body.contains(at) && !at.closest('.rgrid-col')) to.focus({ preventScroll: true })
  }, [row, col])

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
      return
    }
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const d = e.key === 'ArrowRight' ? 1 : -1
      setCol((c) => (c + d + ALL_ARCHETYPES.length) % ALL_ARCHETYPES.length)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const d = e.key === 'ArrowDown' ? 1 : -1
      // RANDOM is a grid of cards too: up and down move a whole row of it, the
      // footer's ARROWS MOVE promised that and the keys used to do nothing.
      if (mode !== 'family') setCol((c) => castRowMove(c, d))
      else setRow((r) => (r + d + MODEL_FAMILIES.length) % MODEL_FAMILIES.length)
    } else if (e.key === 'Enter' || e.key === ' ') {
      // RANDOM, BY MODEL and RESET press themselves. Only a class under the
      // cursor, or the window itself, is this key's to switch.
      if (e.target instanceof HTMLButtonElement && !e.target.closest('.roster-body')) return
      e.preventDefault()
      if (e.repeat) return
      activate()
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault()
      onSetMode(mode === 'family' ? 'roster' : 'family')
    }
  }

  /** Which models currently tick the class under the cursor. */
  const drawnBy = useMemo(
    () => MODEL_FAMILIES.filter((f) => familyVariants(f, familyRoster).includes(at)).map(familyName),
    [at, familyRoster],
  )

  const inCount = useMemo(
    () =>
      mode === 'roster'
        ? ALL_ARCHETYPES.filter((a) => roster.length === 0 || roster.includes(a)).length
        : MODEL_FAMILIES.reduce((n, f) => n + familyVariants(f, familyRoster).length, 0),
    [mode, roster, familyRoster],
  )

  // One label column, then one per class. See .rgrid-row: the count is the
  // cast's to state, and a copy of it in the stylesheet went stale immediately.
  const gridCols = { gridTemplateColumns: `92px repeat(${ALL_ARCHETYPES.length}, 1fr)` }

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="cfg roster"
        role="dialog"
        aria-label="Party roster"
        tabIndex={-1}
        ref={hostRef}
        onKeyDown={onKey}
        // A Space let go on a class would press it a second time.
        onKeyUp={(e) => { if (e.key === ' ' && e.target instanceof HTMLElement && e.target.closest('.roster-body')) e.preventDefault() }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="cfg-title silk">
          <span className="cfg-crumb">CONFIG</span>PARTY ROSTER
          <span className="roster-count">
            <span className="mkey">{inCount}</span>{' '}
            {mode === 'roster' ? `OF ${ALL_ARCHETYPES.length}` : 'ASSIGNED'}
          </span>
        </div>

        {/* THE TRADE, stated and switchable, on the screen it governs. */}
        <div className="roster-mode">
          {/* RANDOM FIRST, because it is the default. A row of choices reads
              left to right and the first one is what the screen is claiming to
              be; leading with the option nobody starts on said the opposite. */}
          <span className="roster-mode-k">ASSIGN</span>
          <button
            type="button"
            className={`shelf-btn ${mode === 'roster' ? 'on' : ''}`}
            onClick={() => onSetMode('roster')}
          >
            RANDOM
          </button>
          <button
            type="button"
            className={`shelf-btn ${mode === 'family' ? 'on' : ''}`}
            onClick={() => onSetMode('family')}
          >
            BY MODEL
          </button>
          {/* Nothing here can be emptied, but it CAN be arranged into a state
              you no longer want and cannot remember your way out of - so there
              is one button back to the start. */}
          <button
            type="button"
            className="shelf-btn"
            onClick={() => {
              onSet([])
              onSetFamily({})
            }}
            title="Every class in the draw, every model back to its own three"
          >
            RESET
          </button>
          {/* "Random" is the word for what it LOOKS like, and the note is here
              because it is not what it does: the class comes from the session
              id, so it is arbitrary across sessions and fixed for each one. */}
          <span className="roster-mode-note">
            {mode === 'family'
              ? 'Each model draws from its own row.'
              : 'Any class, whatever is running, spread across the board and kept per pane.'}
          </span>
        </div>

        {/* ONE HEIGHT FOR BOTH MODES. A matrix of four rows and a wrapped cast
            of twelve cards are not the same shape, so switching between them
            resized the window under the cursor - and the two buttons that do
            the switching moved as it happened. The taller of the two sets the
            frame and the shorter sits inside it. */}
        <div className="roster-body">
        {mode === 'family' ? (
          <div className="rgrid">
            <div className="rgrid-row rgrid-head" style={gridCols}>
              <span className="rgrid-fam" />
              {ALL_ARCHETYPES.map((a, i) => (
                <button
                  type="button"
                  key={a}
                  className={`rgrid-col ${i === col ? 'on' : ''}`}
                  onFocus={() => setCol(i)}
                  onClick={() => setCol(i)}
                  title={shortName(a)}
                >
                  <Sprite model={null} archetype={a} height={34} />
                </button>
              ))}
            </div>
            {MODEL_FAMILIES.map((family, r) => (
              <div className={`rgrid-row ${r === row ? 'on' : ''}`} key={family} style={gridCols}>
                <span className="rgrid-fam">
                  <span className="mkey">{familyLabel(family)}</span>
                </span>
                {ALL_ARCHETYPES.map((a, i) => {
                  const lit = litIn(family, a)
                  return (
                    <button
                      type="button"
                      key={a}
                      className={`rcell ${lit ? 'on' : ''} ${r === row && i === col ? 'cursor' : ''}`}
                      onFocus={() => { setRow(r); setCol(i) }}
                      onClick={() => {
                        setRow(r)
                        setCol(i)
                        toggleFamily(family, a)
                      }}
                      title={`${familyLabel(family)} — ${shortName(a)}`}
                    >
                      {lit ? '●' : '·'}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        ) : (
          <div className="roster-cast">
            {ALL_ARCHETYPES.map((a, i) => {
              const lit = litAll(a)
              return (
                <button
                  type="button"
                  key={a}
                  className={`roster-card ${lit ? 'on' : 'off'} ${i === col ? 'cursor' : ''}`}
                  onFocus={() => setCol(i)}
                  onClick={() => {
                    setCol(i)
                    toggleAll(a)
                  }}
                >
                  <Sprite model={null} archetype={a} height={48} />
                  <span className="roster-name">{shortName(a)}</span>
                  <span className="roster-state">{lit ? 'IN' : 'OUT'}</span>
                </button>
              )
            })}
          </div>
        )}
        </div>

        {/* THE CLASS, not the instructions. The rule is stated once, up in the
            mode note and on the key line; repeating it under all twelve made the
            only line that changes per class say nothing about the class. */}
        <div className="cfg-detail">
          {/* The name on its line, what it is on the next. */}
          <b>{shortName(at)}</b>
          {ARCHETYPE_BLURB[at]}
          <div className="roster-who">
            {mode === 'family'
              ? drawnBy.length > 0
                ? // COMMAS. Two spaces made FABLE OPUS read as one thing with a
                  // gap in it rather than as two names in a list - which is what
                  // separators are for when the items really are a list.
                  `DRAWN BY ${drawnBy.join(', ')}`
                : 'DRAWN BY NOBODY — tick it under a model'
              : litAll(at)
                ? 'IN THE DRAW'
                : 'NEVER DRAWN'}
          </div>
        </div>

        <div className="cfg-keys tiny">
          <span><b>ARROWS</b> MOVE</span>
          <span><b>ENTER</b> IN / OUT</span>
          <span><b>M</b> ASSIGN</span>
          <span><b>ESC</b> BACK</span>
        </div>
      </div>
    </div>
  )
}

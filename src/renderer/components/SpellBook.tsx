/**
 * The spellbook: saved prompts for any agent, to cast, write and put on the bar.
 *
 * CARDS, NOT A COLUMN. Every spell is a card with its prompt on
 * it, two to a row across the whole window, and the built-in eight fit without
 * scrolling.
 *
 * A CLICK SELECTS, AND NOTHING ELSE (the owner, 2026-12-21). What can be done
 * with the selected spell is in the footer: CAST, lit, because using a prompt is
 * what most visits are for, then EDIT and its place on the bar. ENTER casts. One
 * that sends by itself says SENDS on its card, on the bar and beside CAST.
 *
 * Selection is a pale-yellow frame and tint on the card, drawn in the 2px border
 * every card already has, so moving it moves nothing. No arrow: the frame is
 * the cursor.
 *
 * SPELLS ARE UNIVERSAL. They are prompts, not abilities - nothing about them
 * belongs to one session. The only thing the focused pane decides is where a
 * cast lands.
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import { NO_CAST_PANE, type CastResult } from '@core/cast'
import {
  EQUIP_SLOTS,
  MAX_DETAIL,
  MAX_NAME,
  MAX_PROMPT,
  SCHOOLS,
  barLabel,
  bookKey,
  bySchool,
  cannotSave,
  equippedSpells,
  filterSpells,
  gridMove,
  missingStarters,
  toggleEquipped,
  type BookFocus,
  type School,
  type Spell,
} from '@core/spells'
import { wrap } from '@core/menuKeys'
import { useDiscard } from './DiscardAsk'
import { HintKeys, keepTab, listKeys, useMenuKeys } from './menuFrame'

/** The browse view's key hints. Exported for the tests: the words are the behaviour. */
export const BOOK_HINTS: ReadonlyArray<readonly [string, string]> = [
  ['↑↓←→', 'MOVE'], ['ENTER', 'CAST'], ['⌘E', 'EDIT'], ['⌘B', 'BAR'], ['ESC', 'CLOSE'],
]
/** While a full bar asks which slot. */
export const SLOT_HINTS: ReadonlyArray<readonly [string, string]> = [['1 TO 6', 'CHOOSE'], ['ESC', 'CANCEL']]
export const EDIT_HINTS: ReadonlyArray<readonly [string, string]> = [
  ['TAB', 'FIELD'], ['←→', 'SCHOOL'], ['SPACE', 'TICK'], ['ESC', 'BACK'],
]

/** A spell NEW starts from: empty, in ACT (the school it has always started in), not sending. */
export function blankSpell(id: string): Spell {
  return { id, name: '', school: 'ACT', detail: '', prompt: '', submit: false }
}

/** Is there anything in the editor that closing it would lose? */
export const draftChanged = (was: Spell, now: Spell): boolean =>
  was.name !== now.name || was.school !== now.school || was.detail !== now.detail || was.prompt !== now.prompt || was.submit !== now.submit

export function SpellBook({
  spells,
  equipped: wanted,
  target,
  onCast,
  onSetSpells,
  onSetEquipped,
  onClose,
  leaveRef,
}: {
  spells: Spell[]
  /** Ids on the fast bar. Shown as slot numbers on the cards. */
  equipped: string[]
  /** The agent pane a cast goes into ("P1 EMBERLY"), or null when none is selected. Never gates anything but casting. */
  target: string | null
  /** Cast it, and what happened. `send: false`: only insert it. */
  onCast: (spellId: string, opts?: { send?: boolean }) => Promise<CastResult>
  onSetSpells: (spells: Spell[]) => void
  onSetEquipped: (ids: string[]) => void
  onClose: () => void
  /**
   * EVERY WAY OUT ASKS HERE (the logo, ⌘W, a banner; ESC and a click outside use
   * the same function): what to do once nothing written would be lost by it.
   */
  leaveRef?: React.MutableRefObject<((go: () => void) => void) | null>
}) {
  // What is really on the bar: a slot whose spell is gone is not one.
  const equipped = useMemo(() => equippedSpells(spells, wanted).map((x) => x.id), [spells, wanted])
  const canCast = target !== null
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [cast, setCast] = useState<{ spell: Spell; sent: boolean; say?: string | undefined } | null>(null)
  /** A cast that did not happen, said in the footer: why, and what can still be done. */
  const [stopped, setStopped] = useState<{ spell: Spell; ask: boolean; say: string } | null>(null)
  const [casting, setCasting] = useState(false)
  /** The spell a full bar is making room for, while the footer asks for which slot. */
  const [choosing, setChoosing] = useState<Spell | null>(null)
  /** The spell as it was when the editor opened. */
  const before = useRef<Spell | null>(null)
  /** The spell being written or rewritten. Null means the cards are showing. */
  const [editing, setEditing] = useState<Spell | null>(null)
  /** DELETE asks once, in the editor's own button row. */
  const [confirming, setConfirming] = useState(false)
  /** The … menu: which spell, and where in the frame it opens. */
  const [menu, setMenu] = useState<{ id: string; top: number; right: number } | null>(null)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const editRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  /** A spell just saved: select it once the book comes back with it in. */
  const reveal = useRef<string | null>(null)

  const matches = useMemo(() => filterSpells(spells, query), [spells, query])
  // School order, so the cards read INSPECT, GUARD, ACT; the label is on each card.
  // While filtering, best match first: a name you typed is not listed under another school's prompt.
  const flat = useMemo(() => (query.trim() ? matches : bySchool(matches).flatMap((g) => g.spells)), [matches, query])
  const starters = useMemo(() => missingStarters(spells), [spells])
  const at = Math.min(cursor, Math.max(flat.length - 1, 0))
  const selected = flat[at] ?? null

  useEffect(() => {
    hostRef.current?.focus()
  }, [])
  useEffect(() => {
    setCursor(0)
  }, [query])
  // After the query reset above, so a saved spell wins over "first card".
  useEffect(() => {
    if (!reveal.current) return
    const i = flat.findIndex((s) => s.id === reveal.current)
    if (i >= 0) {
      setCursor(i)
      reveal.current = null
    }
  }, [flat])
  // Back from the editor, the keyboard comes back to the card; into it, NAME takes it.
  const wasEditing = useRef(false)
  useEffect(() => {
    const now = editing !== null
    if (wasEditing.current && !now) focusCard(at)
    if (!wasEditing.current && now) editRef.current?.querySelector<HTMLElement>('[data-edit-row="name"]')?.focus()
    wasEditing.current = now
    if (!now) {
      setConfirming(false)
    }
  }, [editing])
  // The cursor card stays in view inside the fixed frame.
  useEffect(() => {
    gridRef.current?.querySelector<HTMLElement>('.spell-card.on')?.scrollIntoView({ block: 'nearest' })
  }, [at, flat])
  // The menu's first item takes the keyboard as it opens.
  useEffect(() => {
    if (menu) menuRef.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus()
  }, [menu])

  function focusCard(i: number) {
    window.setTimeout(() => gridRef.current?.querySelector<HTMLElement>(`[data-card="${i}"]`)?.focus(), 0)
  }

  /** Through here goes everything that would close the editor or the book: DISCARD CHANGES? first, when something was written. */
  const after = useRef<() => void>(() => {})
  const discard = useDiscard(!!editing && !!before.current && draftChanged(before.current, editing), () => {
    setEditing(null)
    after.current()
  })
  const leave = (go: () => void) => {
    after.current = go
    setConfirming(false)
    discard.leave()
  }
  useEffect(() => {
    if (!leaveRef) return
    // Out of the cards nothing is lost.
    leaveRef.current = (go) => (editing ? leave(go) : go())
    return () => { leaveRef.current = null }
  })

  const fire = async (spell: Spell | null, opts?: { send?: boolean }) => {
    if (!spell || !canCast || casting) return
    setStopped(null)
    setCasting(true)
    const r = await onCast(spell.id, opts).catch((): CastResult => ({ ok: false, why: 'failed', say: "Couldn't insert the prompt. Check the pane." }))
    setCasting(false)
    if (!r.ok) {
      setStopped({ spell, ask: r.why === 'draft', say: r.say })
      return
    }
    // The message window an RPG always shows as the effect lands: only once it has.
    setCast({ spell, sent: r.sent, say: r.say })
    window.setTimeout(onClose, r.say ? 2_400 : 620)
  }

  const toggleBar = (spell: Spell | null) => {
    if (!spell) return
    setStopped(null)
    if (equipped.includes(spell.id) || equipped.length < EQUIP_SLOTS) onSetEquipped(toggleEquipped(equipped, spell.id))
    else setChoosing(spell)
  }
  /** The slot chosen for it, or none: the keyboard goes back to the card. */
  const choose = (slot: number | null) => {
    if (choosing && slot !== null) onSetEquipped(toggleEquipped(equipped, choosing.id, slot))
    setChoosing(null)
    focusCard(at)
  }

  const open = (spell: Spell | null) => {
    if (!spell) return
    setMenu(null)
    setStopped(null)
    setChoosing(null)
    before.current = { ...spell }
    setEditing({ ...spell })
  }

  const save = (spell: Spell) => {
    const clean = { ...spell, name: spell.name.trim(), detail: spell.detail.trim() }
    const exists = spells.some((s) => s.id === clean.id)
    onSetSpells(exists ? spells.map((s) => (s.id === clean.id ? clean : s)) : [...spells, clean])
    // Show what was saved, even if the filter would hide it.
    reveal.current = clean.id
    if (filterSpells([clean], query).length === 0) setQuery('')
    setEditing(null)
  }

  const remove = (spell: Spell) => {
    onSetSpells(spells.filter((s) => s.id !== spell.id))
    onSetEquipped(equipped.filter((id) => id !== spell.id))
    setEditing(null)
  }

  const openMenu = (spell: Spell, button: HTMLElement) => {
    const frame = hostRef.current?.getBoundingClientRect()
    const r = button.getBoundingClientRect()
    if (!frame) return
    // Below the …, right edges aligned; above it if the frame has no room below.
    const below = r.bottom - frame.top + 4
    const up = below + 118 > frame.height
    setMenu({ id: spell.id, top: up ? r.top - frame.top - 4 - 110 : below, right: frame.right - r.right })
  }
  const closeMenu = () => {
    const id = menu?.id
    setMenu(null)
    if (id) window.setTimeout(() => hostRef.current?.querySelector<HTMLElement>(`[data-more="${id}"]`)?.focus(), 0)
  }

  /** The editor's fields in order, for ↑ ↓. */
  const editRows = (): HTMLElement[] => [...(editRef.current?.querySelectorAll<HTMLElement>('[data-edit-row]') ?? [])]

  /**
   * THE EDITOR'S KEYS (core/menuKeys), as in CONFIG. Tab and ↑ ↓ go from field
   * to field (a PROMPT keeps its own arrows, it is several lines); ← → on SCHOOL
   * change it and on SEND IMMEDIATELY flip it; ESC backs out of a DELETE
   * question first, then goes back to the cards. The card view's keys are
   * bookKey's, below.
   */
  useMenuKeys(hostRef, (a, { el, e }) => {
    // While it asks, every key is the question's.
    if (!editing || discard.asking) return false
    if (a.kind === 'back') {
      if (confirming) setConfirming(false)
      else leave(() => {})
      return true
    }
    if (a.kind === 'move' || a.kind === 'enter') {
      const list = editRows()
      if (list.length === 0) return false
      const i = el ? list.findIndex((r) => r === el || r.contains(el)) : -1
      const next = i < 0 ? 0 : wrap(i, a.kind === 'move' ? a.by : 1, list.length)
      const target = list[next]!
      const into = target.matches('input, textarea, button') ? target : target.querySelector<HTMLElement>('button.on, button:not(:disabled), input') ?? target
      into.focus()
      return true
    }
    const row = el?.closest<HTMLElement>('[data-edit-row]')
    if (a.kind === 'change' && row?.dataset['editRow'] === 'school') {
      const i = SCHOOLS.indexOf(editing.school)
      const school = SCHOOLS[wrap(i, a.by, SCHOOLS.length)] as School
      setEditing({ ...editing, school })
      // The keyboard goes with the choice.
      window.setTimeout(() => editRef.current?.querySelector<HTMLElement>(`[data-school="${school}"]`)?.focus(), 0)
      return true
    }
    if ((a.kind === 'change' || a.kind === 'activate') && row?.dataset['editRow'] === 'submit') {
      if (a.kind === 'activate' && e.key === ' ' && el?.tagName === 'INPUT') return false // Space ticks a checkbox itself
      setEditing({ ...editing, submit: !editing.submit })
      return true
    }
    return false
  }, { tabs: false })

  const focusOf = (t: HTMLElement): BookFocus => {
    if (t.classList.contains('book-find')) return 'filter'
    if (t.classList.contains('spell-card')) return 'card'
    if (t.tagName === 'BUTTON' || t.tagName === 'INPUT') return 'button'
    return 'none'
  }

  // The card view's keys: core/spells bookKey says what each one means.
  const onKey = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement
    keepTab(e, hostRef.current)
    // In the editor too, and at the footer's questions: a held Enter presses no button. A prompt's own line breaks go on.
    const held = t.tagName !== 'TEXTAREA' && bookKey(e, focusOf(t))?.kind === 'held'
    if (held) {
      e.preventDefault()
      e.stopPropagation()
      return
    }
    if (editing) return
    if (choosing) {
      // 1 TO 6 IS THE ANSWER, as they are the keys that cast; ← → walk the six, Enter is the button's own.
      const slots = [...(hostRef.current?.querySelectorAll<HTMLElement>('.slot-pick') ?? [])]
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
      if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ') return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') choose(null)
      else if (!e.metaKey && /^[1-6]$/.test(e.key)) choose(Number(e.key) - 1)
      else if (step) slots[wrap(Math.max(slots.indexOf(t), 0), step, slots.length)]?.focus()
      return
    }
    if (menu && listKeys(e, menuRef.current)) {
      e.stopPropagation()
      return
    }
    const a = bookKey(e, focusOf(t))
    if (!a) return
    e.preventDefault()
    e.stopPropagation()
    if (a.kind === 'close') {
      if (menu) closeMenu()
      else if (stopped) setStopped(null)
      else onClose()
      return
    }
    if (a.kind === 'type') {
      setMenu(null)
      setQuery((q) => q + a.text)
      hostRef.current?.querySelector<HTMLInputElement>('.book-find')?.focus()
      return
    }
    if (a.kind === 'select') return
    if (a.kind === 'edit') open(selected)
    else if (a.kind === 'bar') toggleBar(selected)
    else if (a.kind === 'cast') void fire(selected)
    else if (a.kind === 'move') {
      // From the filter, ↑ ↓ step into the cards where the cursor already is.
      const next = focusOf(t) === 'filter' ? at : gridMove(at, a.dir, flat.length)
      setCursor(next)
      focusCard(next)
    }
  }

  if (cast) {
    return (
      <div className="overlay">
        <div className="cast-msg">
          {/* No caster named. A spell is a prompt, not an ability someone owns. */}
          <span className="silk">
            <b>{cast.spell.name}</b> cast!
          </span>
          <span className="tiny">{cast.say ?? (cast.sent ? 'SENT' : 'ON THE LINE. ADD YOUR PART')}</span>
        </div>
      </div>
    )
  }

  const facts = (
    // Two facts, two boxes: they ran together as one line.
    <span className="book-caster tiny">
      <span className="book-fact book-into" title={target ?? undefined}>
        {target ? <><span className="mkey">CAST INTO</span> {target}</> : NO_CAST_PANE}
      </span>
      <span className="book-fact">
        <span className="mkey">BAR</span> {equipped.length}/{EQUIP_SLOTS}
      </span>
    </span>
  )

  /** The spell the editor shows: the one being written, or a blank one only to size the frame. */
  const draft: Spell = editing ?? blankSpell('')
  const isNew = !spells.some((s) => s.id === draft.id)
  const whyNot = cannotSave(spells, draft)
  const editor = (
    <div className={`book-view book-edit ${editing ? '' : 'menu-hidden'}`} aria-hidden={editing ? undefined : true} ref={editRef}>
      <div className="book-top">
        <span className="book-title silk">{editing && isNew ? 'NEW SPELL' : 'EDIT SPELL'}</span>
        {facts}
      </div>
      <div className="edit">
        <div className="edit-pair">
          <label>
            <span className="tiny">NAME<span className={`edit-help ${draft.name.length >= MAX_NAME ? 'full' : ''}`}>{draft.name.length} of {MAX_NAME}</span></span>
            <input
              data-edit-row="name"
              value={draft.name}
              maxLength={MAX_NAME}
              spellCheck={false}
              onChange={(e) => editing && setEditing({ ...editing, name: e.target.value.toUpperCase() })}
            />
          </label>
          <label>
            <span className="tiny">SCHOOL</span>
            <div className="schoolpick" data-edit-row="school" role="radiogroup" aria-label="School">
              {SCHOOLS.map((sc) => (
                <button
                  key={sc}
                  type="button"
                  role="radio"
                  data-school={sc}
                  aria-checked={draft.school === sc}
                  // One tab stop for the group: the chosen school. ← → change it.
                  tabIndex={draft.school === sc ? 0 : -1}
                  data-menu-row=""
                  className={draft.school === sc ? 'on' : ''}
                  onClick={() => editing && setEditing({ ...editing, school: sc as School })}
                >
                  {sc}
                </button>
              ))}
            </div>
          </label>
        </div>
        <label>
          <span className="tiny">DETAIL</span>
          <input
            data-edit-row="detail"
            value={draft.detail}
            maxLength={MAX_DETAIL}
            onChange={(e) => editing && setEditing({ ...editing, detail: e.target.value })}
          />
        </label>
        <label className="edit-prompt">
          <span className="tiny">PROMPT<span className={`edit-help ${draft.prompt.length >= MAX_PROMPT ? 'full' : ''}`}>{draft.prompt.length.toLocaleString('en-US')} of {MAX_PROMPT.toLocaleString('en-US')} characters. Line breaks are kept.</span></span>
          <textarea
            data-edit-row="prompt"
            value={draft.prompt}
            maxLength={MAX_PROMPT}
            onChange={(e) => editing && setEditing({ ...editing, prompt: e.target.value })}
          />
        </label>
        <label className="row" data-edit-row="submit">
          <input
            type="checkbox"
            checked={draft.submit}
            onChange={(e) => editing && setEditing({ ...editing, submit: e.target.checked })}
          />
          {/* Named for the consequence, not the mechanism. */}
          <span className="tiny">SEND IMMEDIATELY</span>
          <span className="edit-help">Presses Return after inserting the prompt.</span>
        </label>
      </div>
      <div className="edit-acts" data-edit-row="acts">
        {confirming ? (
          // The question sits where the buttons were, so the frame does not move.
          <>
            <span className="edit-ask tiny">DELETE {draft.name || 'THIS SPELL'}? IT LEAVES THE BAR TOO.</span>
            <span className="spacer" />
            <button type="button" className="railbtn danger" onClick={() => editing && remove(editing)}>DELETE</button>
            <button type="button" className="railbtn" autoFocus onClick={() => setConfirming(false)}>KEEP IT</button>
          </>
        ) : (
          <>
            <button type="button" className="railbtn primary" disabled={whyNot !== null}
                    onClick={() => editing && save(editing)}>SAVE</button>
            <button type="button" className="railbtn" onClick={() => leave(() => {})}>CANCEL</button>
            {editing && whyNot && <span className="edit-help" role="status">{whyNot}</span>}
            <span className="spacer" />
            {/* Drawn while sizing too, so the frame is the size of the editor at its fullest. */}
            {(!isNew || !editing) && (
              <button type="button" className="railbtn danger" onClick={() => setConfirming(true)}>DELETE</button>
            )}
          </>
        )}
      </div>
      <HintKeys className="book-keys tiny" hints={EDIT_HINTS} />
    </div>
  )

  const menuSpell = menu ? spells.find((s) => s.id === menu.id) ?? null : null
  const list = (
    <div className={`book-view ${editing ? 'menu-hidden' : ''}`} aria-hidden={editing ? true : undefined}>
      <div className="book-top">
        <span className="book-title silk">SPELLS</span>
        <span className="edit-help book-about">Saved prompts for any agent.</span>
        {facts}
      </div>

      <input
        className="book-find"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="FILTER…"
        spellCheck={false}
        aria-label="Filter spells by name, detail or prompt"
      />

      <div className="book-grid" ref={gridRef}>
        {flat.map((s, i) => {
          const on = i === at
          const slot = equipped.indexOf(s.id)
          return (
            <div
              key={s.id}
              role="button"
              data-menu-row=""
              data-card={i}
              tabIndex={on ? 0 : -1}
              aria-label={`${s.name}${s.submit ? ', sends' : ''}`}
              aria-current={on || undefined}
              className={`spell-card ${on ? 'on' : ''}`}
              // A CLICK SELECTS, and a second one does no more. Hover only
              // underlines the name; it never moves the cursor, or the footer's
              // target would slide away under a pointer on its way down to it.
              onClick={() => {
                setCursor(i)
                focusCard(i)
              }}
            >
              <div className="spell-card-head">
                <span className="school-k silk">{s.school}</span>
                <button
                  type="button"
                  className="spell-more"
                  // Reached by Tab on the card you are on, not on every one.
                  tabIndex={on ? 0 : -1}
                  data-more={s.id}
                  aria-label={`Actions for ${s.name}`}
                  aria-haspopup="menu"
                  aria-expanded={menu?.id === s.id}
                  onClick={(e) => {
                    e.stopPropagation()
                    setCursor(i)
                    if (menu?.id === s.id) setMenu(null)
                    else openMenu(s, e.currentTarget)
                  }}
                >
                  ...
                </button>
              </div>
              <div className="spell-card-name">
                <span className="spell-name silk">{s.name}</span>
                {/* The slot number IS the key that fires it. */}
                {slot >= 0 && <span className="spell-slot tiny">⌘{slot + 1}</span>}
                {s.submit && <span className="spell-send tiny">SENDS</span>}
              </div>
              <div className="spell-prompt">{s.prompt}</div>
            </div>
          )
        })}
        {!query.trim() && starters.length > 0 && (
          <button type="button" className="spell-restore silk" onClick={() => onSetSpells([...spells, ...starters])}>
            RESTORE STARTERS
            <span className="edit-help">{`Adds back ${starters.map((x) => x.name).join(', ')}.`}</span>
          </button>
        )}
        {flat.length === 0 && <div className="book-empty tiny">{spells.length === 0 ? 'NO SPELLS. PRESS NEW TO WRITE ONE.' : 'NO MATCHES. CLEAR THE FILTER OR PRESS NEW.'}</div>}
      </div>

      <div className="book-acts">
        {stopped ? (
          // WHY IT WAS NOT CAST, where the buttons were, and the book stays open.
          <>
            <span className="edit-ask tiny" role="alert">{stopped.say}</span>
            <span className="spacer" />
            {stopped.ask && <button type="button" className="railbtn primary" autoFocus onClick={() => void fire(stopped.spell, { send: false })}>INSERT WITHOUT SENDING</button>}
            <button type="button" className="railbtn" autoFocus={!stopped.ask} onClick={() => setStopped(null)}>{stopped.ask ? 'CANCEL' : 'OK'}</button>
          </>
        ) : choosing ? (
          <>
            <span className="edit-ask tiny" role="status">WHICH SLOT DOES {choosing.name} TAKE?</span>
            <span className="spacer" />
            {equipped.map((id, i) => {
              const name = spells.find((x) => x.id === id)?.name ?? ''
              return <button key={id} type="button" className="railbtn slot-pick" autoFocus={i === 0} title={`Replaces ${name}`} aria-label={`⌘${i + 1}, replaces ${name}`} onClick={() => choose(i)}>{i + 1}</button>
            })}
            <button type="button" className="railbtn" onClick={() => choose(null)}>CANCEL</button>
          </>
        ) : (
          <>
            <button type="button" className="railbtn" onClick={() => open(blankSpell(`spell-${Date.now().toString(36)}`))}>NEW</button>
            <span className="spacer" />
            {/* The footer acts on the cursor card, so it says which one, and whether casting it sends. */}
            <span className="book-target silk">{selected?.name ?? ''}</span>
            {selected?.submit && <span className="spell-send tiny">SENDS</span>}
            <button type="button" className="railbtn primary" disabled={!selected || !canCast || casting}
                    title={canCast ? `${selected?.submit ? 'Send this to' : 'Type this into'} ${target}` : NO_CAST_PANE}
                    onClick={() => void fire(selected)}>{casting ? 'CASTING…' : 'CAST'}</button>
            <button type="button" className="railbtn" disabled={!selected} onClick={() => open(selected)}>EDIT</button>
            <button type="button" className="railbtn" disabled={!selected} onClick={() => toggleBar(selected)}>
              {selected ? barLabel(equipped, selected.id) : 'PUT ON BAR'}
            </button>
          </>
        )}
      </div>

      <div className="book-foot">
        <HintKeys className="book-keys tiny" hints={choosing ? SLOT_HINTS : BOOK_HINTS} />
        <span className="edit-help">Drag spells on the bar to reorder them.</span>
      </div>
    </div>
  )

  return (
    <div className="overlay" onMouseDown={() => (editing ? leave(() => {}) : onClose())}>
      <div
        className="book"
        role="dialog"
        aria-label={editing ? (isNew ? 'New spell' : 'Edit spell') : 'Spells'}
        tabIndex={-1}
        ref={hostRef}
        onKeyDown={onKey}
        onMouseDown={(e) => {
          e.stopPropagation()
          if (menu && !menuRef.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest('.spell-more')) setMenu(null)
        }}
      >
        {/* ONE FRAME FOR BOTH VIEWS: the cards and the editor are drawn into the
            same cell, the one not showing invisible, so opening the editor or
            adding a spell never moves the frame (menu-stack). */}
        <div className="menu-stack book-stack">
          {list}
          {editor}
        </div>
        {menu && menuSpell && !editing && (
          <div className="spell-menu" role="menu" ref={menuRef} style={{ top: menu.top, right: menu.right }}>
            <button type="button" role="menuitem" className="spell-menu-item silk"
                    onClick={() => { toggleBar(menuSpell); if (equipped.includes(menuSpell.id) || equipped.length < EQUIP_SLOTS) closeMenu(); else setMenu(null) }}>
              {barLabel(equipped, menuSpell.id)}
            </button>
            <button type="button" role="menuitem" className="spell-menu-item silk" disabled={!canCast}
                    title={canCast ? undefined : NO_CAST_PANE}
                    onClick={() => { setMenu(null); void fire(menuSpell) }}>
              CAST{menuSpell.submit ? ', SENDS' : ''}
            </button>
            <button type="button" role="menuitem" className="spell-menu-item silk" onClick={() => open(menuSpell)}>
              EDIT
            </button>
          </div>
        )}
      </div>
      {discard.ask}
    </div>
  )
}

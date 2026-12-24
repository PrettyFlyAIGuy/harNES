/**
 * VIEW ▾, at the right end of the party's FIND row (a framed menu button:
 * docs/DESIGN-SYSTEM.md §8.2). How the rail is ordered and which cards it
 * shows. The rules are core/railView; this draws them.
 *
 *   ORDER       MANUAL or a snapshot by STATUS, NAME, AGENT or MODEL
 *   AGENT       open agents and shells, plus a list of observed models
 *   SHOW ONLY   ACTIVE (every word but IDLE and STANDBY, a tick of its own),
 *               then a row per word a card can print, with how many cards print it,
 *               then NOT USED IN [ N ] DAYS with its own count
 *   REFRESH ORDER, CLEAR FILTERS
 *
 * KEYS: ↑ ↓ move between the rows (Home End the first and last), Space and
 * Enter tick or choose, Esc closes. In the days box ← → ↑ ↓ step the number
 * and typing replaces it; Tab leaves it. The number is saved as you change it.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { ORDER_LABELS, RAIL_ROWS, activeCount, bucketTone, viewCaption, filterCount, railChoices, type RailIdentity, type RailBucket, type RailChoice, type RailFacet, type RailView } from '@core/railView'
import { modelWords } from '@core/runsOn'
import { ADAPTERS } from '../../agents'
import { MAX_UNUSED_DAYS } from '@core/settings'

export interface ViewMenuProps {
  view: RailView
  /** How many cards print each row's word, over the whole party. */
  counts: Record<RailBucket, number>
  members: readonly RailIdentity[]
  onChoice: (facet: RailFacet, value: string) => void
  /** Panes not used in the chosen days, over the whole party. */
  unused: number
  /** The chosen days (Settings unusedDays). */
  days: number
  onOrder: (order: RailView['order']) => void
  onToggle: (row: RailBucket) => void
  onToggleActive: () => void
  onToggleUnused: () => void
  onDays: (days: number) => void
  onRefresh: () => void
  onClear: () => void
  /** Drawn open, for a test of the markup. */
  initialOpen?: boolean
}

const ITEM = '[data-rv-item]:not(:disabled)'

export function choiceLabel(facet: RailFacet, value: string | null): string {
  if (value === null || (facet === 'agent' && value === 'shell')) return 'SHELL'
  if (!value) return 'UNREPORTED'
  if (facet === 'model') return modelWords(value) ?? value
  return ADAPTERS.find(a => a.id === value)?.label ?? value
}

export function ViewMenu({ view, counts, members, onChoice, unused, days, onOrder, onToggle, onToggleActive, onToggleUnused, onDays, onRefresh, onClear, initialOpen = false }: ViewMenuProps) {
  const [open, setOpen] = useState(initialOpen)
  // Build these lists only while visible. The board keeps receiving readings.
  const agents = open ? railChoices(members, 'agent', view.filters?.agent) : []
  const models = open ? railChoices(members, 'model', view.filters?.model) : []
  const [modelsOpen, setModelsOpen] = useState(Boolean(view.filters?.model?.length) || view.order === 'model')
  const box = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const cap = viewCaption(view, unused)

  // Closes on a press anywhere else.
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  // THE KEYBOARD LANDS IN THE MENU, on the chosen order.
  useEffect(() => {
    if (!open || initialOpen) return
    const chosen = menu.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]')
    ;(chosen ?? menu.current?.querySelector<HTMLElement>(ITEM))?.focus()
  }, [open, initialOpen])

  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) button.current?.focus()
  }
  const move = (e: KeyboardEvent, to: (i: number, n: number) => number) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>(ITEM) ?? [])]
    if (items.length === 0) return
    e.preventDefault()
    const i = items.indexOf(document.activeElement as HTMLElement)
    items[Math.max(0, Math.min(items.length - 1, to(i, items.length)))]?.focus()
  }
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close(true)
      return
    }
    // The days box keeps its own arrows (it steps the number).
    if (e.target instanceof HTMLInputElement) return
    if (e.key === 'ArrowDown') move(e, (i, n) => (i < 0 ? 0 : (i + 1) % n))
    else if (e.key === 'ArrowUp') move(e, (i, n) => (i <= 0 ? n - 1 : i - 1))
    else if (e.key === 'Home') move(e, () => 0)
    else if (e.key === 'End') move(e, (_, n) => n - 1)
  }

  const choices = (facet: RailFacet, rows: RailChoice[]) => rows.map(({ value, count }) => {
    const on = view.filters?.[facet]?.includes(value) ?? false
    const label = choiceLabel(facet, value)
    return (
      <button
        key={facet + ':' + value}
        type="button"
        role="menuitemcheckbox"
        aria-checked={on}
        aria-label={`${facet === 'agent' ? 'Agent' : 'Model'} ${label}, ${count}`}
        data-rv-item=""
        data-facet={facet}
        data-value={value}
        className={`rv-row rv-choice${on ? ' on' : ''}`}
        title={label}
        onClick={() => onChoice(facet, value)}
      >
        <span className="rv-mark" aria-hidden="true" />
        <span className="rv-label">{label}</span>
        <span className="rv-n">{count}</span>
      </button>
    )
  })

  const title = cap.gold
    ? `The ${unused}: ${unused === 1 ? 'one pane' : `${unused} panes`} not used for ${days === 1 ? 'a day' : `${days} days`}. Open VIEW to show only ${unused === 1 ? 'that one' : 'those'}, or to order and filter the party.`
    : 'Order and filter the party'

  return (
    <span className="rv-wrap" ref={box}>
      <button
        ref={button}
        type="button"
        className="rail-menu silk rail-view"
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        {cap.word}{' '}
        {cap.n !== null ? <span className={cap.gold ? 'rv-gold' : undefined}>{cap.n} </span> : null}
        ▾
      </button>
      {open ? (
        <div ref={menu} className="rail-pop rv-menu silk" role="menu" aria-label="View" onKeyDown={onKeyDown}>
          <div className="rail-pop-head">ORDER</div>
          <div className="rv-orders" role="group" aria-label="Order">
            {(Object.keys(ORDER_LABELS) as RailView['order'][]).map((o) => (
              <button
                key={o}
                type="button"
                role="menuitemradio"
                aria-checked={view.order === o}
                title={o === 'az' ? 'Project name, A to Z' : o === 'za' ? 'Project name, Z to A' : undefined}
                data-rv-item=""
                className={`rv-row rv-radio${view.order === o ? ' on' : ''}`}
                onClick={() => {
                  onOrder(o)
                  if (o === 'model') setModelsOpen(true)
                }}
              >
                <span className="rv-mark" aria-hidden="true" />
                <span>{ORDER_LABELS[o]}</span>
              </button>
            ))}
          </div>
          <div className="rail-pop-rule" />
          <div className="rail-pop-head">AGENT</div>
          {choices('agent', agents)}
          {models.length > 0 && (
            <>
              <div className="rail-pop-rule light" />
              <button
                type="button" role="menuitem" data-rv-item="" aria-expanded={modelsOpen}
                className="rv-row rv-models"
                onClick={() => setModelsOpen(!modelsOpen)}
              >
                <span aria-hidden="true">{modelsOpen ? '▾' : '▸'}</span>
                MODELS
                <span className="rv-n">{view.filters?.model?.length ? view.filters.model.length + '/' : ''}{models.length}</span>
              </button>
              {modelsOpen && choices('model', models)}
            </>
          )}
          <div className="rail-pop-rule" />
          <div className="rail-pop-head">SHOW ONLY</div>
          {/* ACTIVE: HELP, FAILED, DONE and WORKING in one tick. Its square is
              the ink's own colour, as it stands for several. */}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={view.active}
            data-rv-item=""
            data-row="ACTIVE"
            className={`rv-row rv-check${view.active ? ' on' : ''}`}
            onClick={onToggleActive}
          >
            <span className="rv-mark" aria-hidden="true" />
            <span className="rv-word pcard-status">
              <span className="dot" />
              <span>ACTIVE</span>
            </span>
            <span className="rv-n">{activeCount(counts)}</span>
          </button>
          {RAIL_ROWS.map((b) => {
            const on = view.show.includes(b)
            return (
              <button
                key={b}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                data-rv-item=""
                data-row={b}
                className={`rv-row rv-check${on ? ' on' : ''}`}
                onClick={() => onToggle(b)}
              >
                <span className="rv-mark" aria-hidden="true" />
                <span className={`rv-word pcard-status ${bucketTone(b)}`}>
                  <span className="dot" />
                  <span>{b}</span>
                </span>
                <span className="rv-n">{counts[b]}</span>
              </button>
            )
          })}
          <div className="rail-pop-rule light" />
          <AgeRow on={view.unused} days={days} count={unused} onToggle={onToggleUnused} onDays={onDays} />
          <div className="rail-pop-rule" />
          <button type="button" role="menuitem" data-rv-item="" className="rv-row rv-act" disabled={view.order === 'manual'} onClick={onRefresh}>
            REFRESH ORDER
          </button>
          <button type="button" role="menuitem" data-rv-item="" className="rv-row rv-act" disabled={filterCount(view) === 0} onClick={onClear}>
            CLEAR FILTERS
          </button>
        </div>
      ) : null}
    </span>
  )
}

/**
 * NOT USED IN [ N ] DAYS: a tick like the rows above it, with the number in a
 * box of its own. The tick is a button and the box an input, side by side, so
 * the row reads as one line and each part answers its own keys.
 */
function AgeRow({ on, days, count, onToggle, onDays }: { on: boolean; days: number; count: number; onToggle: () => void; onDays: (n: number) => void }) {
  // What is typed, while it is being typed. Null shows the saved number.
  const [draft, setDraft] = useState<string | null>(null)
  const step = (by: 1 | -1) => {
    const base = draft !== null && Number.parseInt(draft, 10) >= 1 ? Number.parseInt(draft, 10) : days
    const n = Math.max(1, Math.min(MAX_UNUSED_DAYS, base + by))
    setDraft(String(n))
    if (n !== days) onDays(n)
  }
  return (
    // A press on the words or the count ticks it too; only the box is the box's.
    <div className={`rv-row rv-age${on ? ' on' : ''}`} title={`Show only panes not used for ${days === 1 ? 'a day' : `${days} days`}. How many there are is the number on the VIEW button.`} onClick={(e) => { if (!(e.target instanceof HTMLInputElement) && !(e.target as HTMLElement).closest('button')) onToggle() }}>
      <button type="button" role="menuitemcheckbox" aria-checked={on} data-rv-item="" className="rv-age-tick" onClick={onToggle}>
        <span className="rv-mark" aria-hidden="true" />
        <span>PANES NOT USED IN</span>
      </button>
      <input
        className="rv-days"
        data-rv-item=""
        inputMode="numeric"
        aria-label="Days"
        maxLength={3}
        value={draft ?? String(days)}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 3)
          setDraft(digits)
          const n = Number.parseInt(digits, 10)
          if (n >= 1) onDays(n)
        }}
        onBlur={() => setDraft(null)}
        onFocus={(e) => e.currentTarget.select()}
        onKeyDown={(e) => {
          const by = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0
          if (by) {
            e.preventDefault()
            e.stopPropagation()
            step(by)
          } else if (e.key === 'Enter') {
            e.preventDefault()
            setDraft(null)
          }
        }}
      />
      <span className="rv-days-k">DAYS</span>
      <span className="rv-n rv-gold">{count}</span>
    </div>
  )
}

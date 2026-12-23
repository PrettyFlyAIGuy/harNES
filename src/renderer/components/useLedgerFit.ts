/**
 * THE ONE-ROW LEDGER'S MEASURE. Reads what each piece of the row costs, asks
 * core/ledgerFit which level fits, and keeps that level in state.
 *
 * Measured against the ROW, not the window: panes split, so the viewport says
 * nothing about how wide a ledger is. A ResizeObserver on the row and on each
 * thing in it catches a resize, a port coming or going, and a feature's
 * control changing its own width without this pane re-rendering.
 *
 * Every piece is read in every form, whatever level is drawn now, so the same
 * row always gives the same answer and a level change cannot feed back on
 * itself: the ports and the model off unseen copies (the `[data-measure]` box),
 * a feature's controls by switching the ledger's own attributes to each form
 * for the read and back before anything paints, and the name by its content
 * width, which a truncated name still reports.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { LEDGER_LEVEL, ledgerNeeds, pickLevel, type LedgerLevel, type LedgerPieces } from '@core/ledgerFit'

function marginX(el: Element): number {
  const s = getComputedStyle(el)
  return (parseFloat(s.marginLeft) || 0) + (parseFloat(s.marginRight) || 0)
}

/** An element's full width with its margins, or its content's when it is clipped. */
function outer(el: Element | null | undefined): number {
  if (!el) return 0
  const h = el as HTMLElement
  return Math.max(h.getBoundingClientRect().width, h.scrollWidth || 0) + marginX(el)
}

type ActionsForm = { tags: 'on' | 'off'; actions: 'full' | 'short' | 'tiny' }

/** Set the ledger's form attributes for a read; returns the undo. */
function setForm(ledger: HTMLElement, f: Record<string, string>): () => void {
  const was = Object.fromEntries(Object.keys(f).map((k) => [k, ledger.dataset[k]]))
  Object.assign(ledger.dataset, f)
  return () => {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete ledger.dataset[k]
      else ledger.dataset[k] = v
    }
  }
}

/** A feature's chip, full and short, with the row gap before it. */
function readChip(ledger: HTMLElement, chip: HTMLElement | null, gap: number) {
  if (!chip) return { full: 0, short: 0 }
  const read = (form: 'full' | 'short') => {
    const undo = setForm(ledger, { chip: form })
    const w = chip.getBoundingClientRect().width + gap
    undo()
    return w
  }
  return { full: read('full'), short: read('short') }
}
const FORMS: Record<'full' | 'noTags' | 'short' | 'tiny', ActionsForm> = {
  full: { tags: 'on', actions: 'full' },
  noTags: { tags: 'off', actions: 'full' },
  short: { tags: 'off', actions: 'short' },
  tiny: { tags: 'off', actions: 'tiny' },
}

/** A feature's controls in each form, read by switching the ledger to it and back. */
function readActions(ledger: HTMLElement, right: HTMLElement | null) {
  const wrap = right?.querySelector<HTMLElement>(':scope > .ledger-actions')
  if (!right || !wrap) return { full: 0, noTags: 0, short: 0, tiny: 0, keep: false }
  const own = right.querySelector(':scope > .ledger-own')
  const gap = own ? parseFloat(getComputedStyle(right).columnGap) || 0 : 0
  const read = (f: ActionsForm) => {
    const undo = setForm(ledger, f)
    const w = wrap.getBoundingClientRect().width + gap
    undo()
    return w
  }
  const out = {
    full: read(FORMS.full),
    noTags: read(FORMS.noTags),
    short: read(FORMS.short),
    tiny: read(FORMS.tiny),
    keep: !!wrap.querySelector('[data-ledger-keep]'),
  }
  return out
}

/**
 * The zoom and EJECT group, read in its full form (zoom on the bar, EJECT in
 * words, no menu) whatever is drawn now, plus the zoom's share of it (with its
 * gap) and EJECT as words and as ✕. See core/ledgerFit levels 13-15.
 */
function readOwn(ledger: HTMLElement, right: HTMLElement) {
  const ownEl = right.querySelector<HTMLElement>(':scope > .ledger-own')
  if (!ownEl) return { full: 0, zoom: 0, ejectFull: 0, ejectShort: 0 }
  const zoomEl = ownEl.querySelector<HTMLElement>(':scope > .ledger-zoom')
  const ejectEl = ownEl.querySelector<HTMLElement>(':scope > .ledger-eject')
  const gap = parseFloat(getComputedStyle(ownEl).columnGap) || 0
  const undo = setForm(ledger, { zoom: 'row', eject: 'full' })
  const z = zoomEl ? zoomEl.getBoundingClientRect().width : 0
  const e = ejectEl ? ejectEl.getBoundingClientRect().width : 0
  undo()
  const undoShort = setForm(ledger, { zoom: 'row', eject: 'short' })
  const es = ejectEl ? ejectEl.getBoundingClientRect().width : 0
  undoShort()
  const zoom = z > 0 ? z + (e > 0 ? gap : 0) : 0
  return { full: zoom + e, zoom, ejectFull: e, ejectShort: es }
}

/** The pieces, read off the row and the unseen copies. Exported for the harness page. */
export function readLedger(row: HTMLElement, measure: HTMLElement): LedgerPieces {
  const ledger = (row.closest('.ledger') as HTMLElement | null) ?? row
  const kids = ([...row.children] as HTMLElement[]).filter((k) => !k.hasAttribute('data-measure-box'))
  // The chip is a level of its own, read below with the gap before it.
  // So are the ports (they can go entirely); each counts the gap before it.
  const chip = kids.find((k) => k.classList.contains('ledger-chip')) ?? null
  const fixed = kids.filter((k) => k !== chip && k.getAttribute('data-ledger') !== 'ports')
  let base = 0
  let title = 0
  let slot = 0
  let titleFixed = 0
  let right: HTMLElement | null = null
  let own = { full: 0, zoom: 0, ejectFull: 0, ejectShort: 0 }
  for (const k of fixed) {
    if (k.classList.contains('stage-title')) {
      // Read in the full form: at NAME_SLOT the name and the SPLIT badge are
      // hidden, and a title measured without them would ask for the fuller
      // level back - which hides them again, every frame.
      const undoName = setForm(ledger, { name: 'full' })
      for (const t of [...k.children]) {
        const part = t.getAttribute('data-ledger')
        if (part === 'about' || part === 'model') continue
        if (part === 'slot') slot = outer(t)
        if (!t.classList.contains('stage-name')) titleFixed += outer(t)
        title += outer(t)
      }
      undoName()
      continue
    }
    if (k.classList.contains('ledger-right')) {
      // The zoom and EJECT are fixed; a feature's controls are read in every form below.
      right = k
      own = readOwn(ledger, k)
      base += own.full
      continue
    }
    // Width only: no other child of the row has a margin that matters.
    base += k.getBoundingClientRect().width
  }
  const gap = parseFloat(getComputedStyle(row).columnGap) || 0
  base += Math.max(0, fixed.length - 1) * gap

  const actions = readActions(ledger, right)
  const chipW = readChip(ledger, chip, gap)
  const m = (key: string) => outer(measure.querySelector(`[data-measure="${key}"]`))
  const port = (key: string) => {
    const w = m(key)
    return w > 0 ? w + gap : 0
  }
  return {
    base,
    title,
    hasAbout: row.getAttribute('data-has-about') === '1',
    portsFull: port('ports-full'),
    portsShort: port('ports-short'),
    portsMenu: port('ports-menu'),
    modelFull: m('model-full'),
    modelShort: m('model-short'),
    actionsFull: actions.full,
    actionsNoTags: actions.noTags,
    actionsShort: actions.short,
    actionsTiny: actions.tiny,
    actionsKeep: actions.keep,
    chipFull: chipW.full,
    chipShort: chipW.short,
    slot,
    titleFixed,
    zoom: own.zoom,
    ejectFull: own.ejectFull,
    ejectShort: own.ejectShort,
    // The ▾ button sits first in the zoom-and-EJECT group, a group gap before what follows.
    menu: m('menu') + (parseFloat(getComputedStyle(right?.querySelector(':scope > .ledger-own') ?? row).columnGap) || 0),
  }
}

export function useLedgerFit(): {
  rowRef: React.RefObject<HTMLDivElement>
  measureRef: React.RefObject<HTMLSpanElement>
  level: LedgerLevel
  /** The feature's controls are live: never hidden, only shortened. */
  keep: boolean
  /** Even the last level does not fit. */
  over: boolean
} {
  const rowRef = useRef<HTMLDivElement>(null)
  const measureRef = useRef<HTMLSpanElement>(null)
  const [fit, setFit] = useState<{ level: LedgerLevel; keep: boolean; over: boolean }>({
    level: LEDGER_LEVEL.FULL,
    keep: false,
    over: false,
  })
  const drawn = useRef(fit)
  drawn.current = fit
  const ro = useRef<ResizeObserver | null>(null)

  const run = useCallback(() => {
    const row = rowRef.current
    const measure = measureRef.current
    if (!row || !measure) return
    const available = row.clientWidth
    if (available <= 0) return // not laid out (a hidden pane): keep what we had
    const pieces = readLedger(row, measure)
    const needs = ledgerNeeds(pieces)
    const level = pickLevel(needs, available, drawn.current.level)
    const over = needs[level]! > available
    const keep = pieces.actionsKeep
    // A split can mount while the previous pane still has queued updates.
    // Even an updater returning the same object can schedule another layout
    // pass then. Never enqueue a measurement the row is already drawing.
    const f = drawn.current
    if (f.level !== level || f.over !== over || f.keep !== keep) setFit({ level, keep, over })
  }, [])

  useEffect(
    () => () => {
      ro.current?.disconnect()
      ro.current = null
    },
    [],
  )

  // EVERY RENDER, BEFORE PAINT: a level change re-renders, and this settles it
  // in the same frame, so no in-between level is ever drawn.
  useLayoutEffect(() => {
    const row = rowRef.current
    const measure = measureRef.current
    // Made here, not in an effect: an effect runs after this one on the first
    // render, and a ledger that never re-renders would then never be watched.
    if (row && !ro.current) ro.current = new ResizeObserver(() => run())
    if (row && ro.current) {
      ro.current.observe(row)
      for (const k of row.children) ro.current.observe(k)
      const right = row.querySelector('.ledger-right')
      if (right) {
        for (const k of right.querySelectorAll(':scope > *, .ledger-own > *, .ledger-own button, .ledger-actions > *, .ledger-actions button')) {
          ro.current.observe(k)
        }
      }
      if (measure) for (const k of measure.children) ro.current.observe(k)
    }
    run()
  })

  return { rowRef, measureRef, level: fit.level, keep: fit.keep, over: fit.over }
}

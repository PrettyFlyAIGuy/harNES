/**
 * harNES'S ONE TOOLTIP, for the whole window: a title attribute anywhere
 * (renderer/titles keeps it as data-tip), or a party member's character sheet
 * (data-sheet, a pane's id). One listener, so a new title needs nothing here.
 *
 * It explains and never takes part: no click, no focus, and never over what it
 * explains. It comes after TIP_DELAY_MS, at once when you go from one to the
 * next, and leaves on a key, a press, a scroll, a drag, or when a screen opens
 * over what it was about. Everything it shows is already in the window, so
 * hovering asks main for nothing.
 */

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { onlyRepeats, placeTip, tipText, type TipPart } from '@core/tip'
import { openSurface } from '../keyboard'
import { TIP } from '../titles'
import { CmdKey } from './CmdKey'

export const TIP_DELAY_MS = 400
/** Leaving one and reaching the next within this is moving on, not starting again. */
const NEXT_MS = 300
const WATCH_MS = 200

interface Shown { el: HTMLElement; sheet: string | null; text: string }

const ANY = `[${TIP}], [data-sheet]`
const cutShort = (el: HTMLElement): boolean => [el, ...el.querySelectorAll<HTMLElement>('*')].some((x) => x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).overflowX !== 'visible')

/** What hovering (or focusing) this element explains, or null. */
function about(at: Element | null, focus: boolean): Shown | null {
  const el = at?.closest<HTMLElement>(ANY)
  if (!el) return null
  // A card with the keyboard shows its member's sheet: there is no hovering a name with a key.
  const sheet = el.dataset['sheet'] ?? (focus ? el.dataset['sheetFocus'] : undefined)
  if (sheet) return { el, sheet, text: '' }
  const text = el.getAttribute(TIP)
  if (!text || onlyRepeats(text, el.innerText ?? '', cutShort(el))) return null
  return { el, sheet: null, text }
}

const Key = ({ of }: { of: string }) => <span className="hk tip-key">{[...of].map((c, i) => (c === '⌘' ? <CmdKey key={i} /> : c))}</span>
const Part = ({ p }: { p: TipPart }) => (typeof p === 'string' ? <>{p}</> : <Key of={p.key} />)

export function TipBody({ text }: { text: string }) {
  const t = tipText(text)
  return (
    <div className="tip-body">
      <div className="tip-words">
        {t.label ? <div className="tip-label silk">{t.label}</div> : null}
        {t.lines.map((l, i) => <div key={i} className="tip-line">{l.map((p, j) => <Part key={j} p={p} />)}</div>)}
      </div>
      {t.key ? <Key of={t.key} /> : null}
    </div>
  )
}

export function Tips({ sheet }: { sheet: (paneId: string) => ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const box = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    let on: Shown | null = null
    /** What the pointer or the focus is on, shown yet or not. */
    let over: HTMLElement | null = null
    /** Sent away by a key, a press or a scroll: not back until the pointer has been elsewhere. */
    let sent: HTMLElement | null = null
    let wait: ReturnType<typeof setTimeout> | undefined
    let watch: ReturnType<typeof setInterval> | undefined
    let left = -Infinity

    const hide = (): void => {
      clearTimeout(wait)
      clearInterval(watch)
      if (on) left = performance.now()
      on = null
      setShown(null)
    }
    const show = (s: Shown): void => {
      if (!s.el.isConnected) return
      on = s
      setShown(s)
      clearInterval(watch)
      // Gone from the page, or a screen has come over it.
      watch = setInterval(() => {
        const top = openSurface(document)
        if (!s.el.isConnected || (top && !top.contains(s.el))) hide()
      }, WATCH_MS)
    }
    const reach = (target: Element | null, focus = false): void => {
      const s = about(target, focus)
      if (s?.el === over) return
      over = s?.el ?? null
      const moving = on !== null || performance.now() - left < NEXT_MS
      hide()
      if (!s || s.el === sent) return
      sent = null
      if (moving) show(s)
      else wait = setTimeout(() => show(s), TIP_DELAY_MS)
    }
    const send = (): void => {
      sent = over
      left = -Infinity
      hide()
    }
    const onOver = (e: PointerEvent): void => {
      if (e.pointerType === 'touch' || e.buttons !== 0) return
      reach(e.target as Element)
    }
    const onOut = (e: PointerEvent): void => { if (!e.relatedTarget) { over = null; hide() } }
    const onFocus = (e: FocusEvent): void => {
      const el = e.target as Element
      if (el.matches?.(':focus-visible') && !el.closest('.xterm')) { sent = null; reach(el, true) }
    }
    const gone = ['keydown', 'pointerdown', 'wheel', 'scroll', 'dragstart'] as const
    document.addEventListener('pointerover', onOver, true)
    document.addEventListener('pointerout', onOut, true)
    document.addEventListener('focusin', onFocus, true)
    for (const g of gone) document.addEventListener(g, send, { capture: true, passive: true })
    window.addEventListener('blur', send)
    return () => {
      hide()
      document.removeEventListener('pointerover', onOver, true)
      document.removeEventListener('pointerout', onOut, true)
      document.removeEventListener('focusin', onFocus, true)
      for (const g of gone) document.removeEventListener(g, send, true)
      window.removeEventListener('blur', send)
    }
  }, [])

  // Beside a card, whatever part of it the pointer is on; else under the thing itself.
  useLayoutEffect(() => {
    if (!shown || !box.current) return setAt(null)
    const card = shown.el.closest<HTMLElement>('.pcard')
    const on = (card ?? shown.el).getBoundingClientRect()
    const own = box.current.getBoundingClientRect()
    setAt(placeTip(on, { w: own.width, h: own.height }, { w: window.innerWidth, h: window.innerHeight }, card !== null))
  }, [shown])

  if (!shown) return null
  const body = shown.sheet ? sheet(shown.sheet) : <TipBody text={shown.text} />
  if (!body) return null
  return createPortal(
    <div ref={box} role="tooltip" className={`tip${shown.sheet ? ' tip-sheet' : ''}`} style={at ?? { left: 0, top: 0, visibility: 'hidden' }}>{body}</div>,
    document.body,
  )
}

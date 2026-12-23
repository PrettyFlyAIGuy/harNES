/**
 * WHAT EVERY harNES MENU WINDOW SHARES: one keyboard handler and
 * one way of keeping a fixed frame. CONFIG and SPELLS use both; see
 * core/menuKeys for the rule itself.
 *
 *  - useMenuKeys: the window's keys, on the window in the capture phase, so
 *    they reach the menu wherever the focus has wandered (a clicked tab, the
 *    page body, the terminal behind the overlay) and never leak through to
 *    the terminal. Only keys the menu uses are taken.
 *  - HintKeys: a row of key hints, each key in the shared shortcut-hint style
 *    (`.hk`, DESIGN-SYSTEM 8.3) and its word beside it.
 *
 * The fixed frame is CSS (`.menu-stack`): every view of the window is drawn
 * into one grid cell, the ones not showing invisible, so the frame is as big
 * as the biggest of them and does not move when the view changes.
 */

import { useEffect, useRef } from 'react'
import { focusKind, menuKey, type MenuAction, type MenuFocus } from '@core/menuKeys'

/** Where the focus is, for the menu inside `host`: outside it counts as nowhere. */
export function focusIn(host: HTMLElement | null): { focus: MenuFocus; el: HTMLElement | null } {
  const el = document.activeElement instanceof HTMLElement ? document.activeElement : null
  if (!host || !el || !host.contains(el) || el === host) return { focus: 'none', el: null }
  return { focus: focusKind(el), el }
}

/**
 * Route the window's keys to `act` while the menu is mounted. `act` returns
 * true when it used the key; the key is then kept from everything else.
 */
export function useMenuKeys(
  host: React.RefObject<HTMLElement | null>,
  act: (a: MenuAction, ctx: { focus: MenuFocus; el: HTMLElement | null; e: KeyboardEvent }) => boolean,
  opts: { tabs: boolean } = { tabs: true },
): void {
  const latest = useRef(act)
  latest.current = act
  // The last Space went to the menu, so its release is not a click as well.
  const spaceUsed = useRef(false)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') spaceUsed.current = false
      if (e.defaultPrevented) return
      const where = focusIn(host.current)
      const a = menuKey(e, where.focus, opts)
      if (!a) return
      if (latest.current(a, { ...where, e })) {
        if (e.key === ' ') spaceUsed.current = true
        e.preventDefault()
        e.stopPropagation()
      }
    }
    // A Space released on a focused button would click it a second time,
    // after the keydown already acted: one press, two toggles.
    const onUp = (e: KeyboardEvent) => {
      if (e.key !== ' ' || !spaceUsed.current) return
      const where = focusIn(host.current)
      if (where.focus === 'row' && where.el?.tagName === 'BUTTON') e.preventDefault()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onUp, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onUp, true)
    }
  }, [host, opts.tabs])
}

/** The next index for a list key in a short menu, or null: ↑ ↓ wrap, Home and End go to the ends. `at` -1: on none of them. */
export function listStep(key: string, at: number, n: number): number | null {
  if (n <= 0) return null
  if (key === 'ArrowDown') return at < 0 ? 0 : (at + 1) % n
  if (key === 'ArrowUp') return at <= 0 ? n - 1 : at - 1
  if (key === 'Home') return 0
  if (key === 'End') return n - 1
  return null
}

const ITEMS = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary'
const seen = (el: HTMLElement) => el.tabIndex >= 0 && el.getClientRects().length > 0

/** ↑ ↓ Home End over a short menu's buttons (GROUPS, the ▾ pane menu, as VIEW). A field keeps its own. True when used. */
export function listKeys(e: { key: string; target: EventTarget | null; preventDefault(): void }, menu: HTMLElement | null): boolean {
  if (!menu || e.target instanceof HTMLInputElement) return false
  const items = [...menu.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter(seen)
  const to = listStep(e.key, items.indexOf(document.activeElement as HTMLElement), items.length)
  if (to === null) return false
  e.preventDefault()
  items[to]?.focus()
  return true
}

/** TAB GOES ROUND IN `host`, a part of a window that holds the keyboard (CONFIG's open command). For whole windows see renderer/keyboard. */
export function keepTab(e: { key: string; shiftKey: boolean; preventDefault(): void }, host: HTMLElement | null): void {
  if (e.key !== 'Tab' || !host) return
  const items = [...host.querySelectorAll<HTMLElement>(ITEMS)].filter(seen)
  const first = items[0], last = items[items.length - 1]
  if (!first || !last) return
  const at = document.activeElement
  const inside = at instanceof HTMLElement && at !== host && host.contains(at)
  if (e.shiftKey ? at === first || !inside : at === last || (!inside && at !== host)) {
    e.preventDefault()
    ;(e.shiftKey ? last : first).focus()
  }
}

/** "←→ CHANGE" as a key and a word: the key part is everything before the last word. */
export function hintParts(hint: string): { key: string; word: string } {
  const cut = hint.lastIndexOf(' ')
  return cut < 0 ? { key: hint, word: '' } : { key: hint.slice(0, cut), word: hint.slice(cut + 1) }
}

/** A row of key hints, the keys in the shared hint style. A pair is [key, words] when the words are more than one. */
export function HintKeys({ hints, className }: { hints: ReadonlyArray<string | readonly [string, string]>; className: string }) {
  return (
    <div className={className}>
      {hints.map((h) => {
        const { key, word } = typeof h === 'string' ? hintParts(h) : { key: h[0], word: h[1] }
        return (
          <span key={`${key} ${word}`}>
            <span className="hk">{key}</span>
            {word ? ` ${word}` : null}
          </span>
        )
      })}
    </div>
  )
}

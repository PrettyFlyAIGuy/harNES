/**
 * LOAD IN A SMALL WINDOW. The shelf took what the box under it left
 * over, and at 960x600 that was nothing: the cartridges lay on the box, nameless.
 * What must be there is one whole row of cartridges with their names, and the
 * button that loads. So things give way, in this order, until there is one:
 *
 *   1  the explanations: where cartridges come from, what is saved, the help line
 *   2  the screen's title: finding and sorting move up beside ESC BACK
 *   3  the box: each label beside its buttons, the path beside the name
 *   4  favorites and the rest scroll as one list, not as two
 *   5  the cartridges' pictures get smaller, never their names
 *   6  the shelf's own heading
 *   7  the launch choices scroll in the box; LOAD stays
 *
 * Measured, not guessed from the window: logins, models and favorites all take
 * room. A window with room for a row as it is gets nothing changed (level 0).
 */

import { useLayoutEffect, useState, type RefObject } from 'react'

export const MOST_GIVEN = 7
export interface LoadFit { shape: string; level: number }

/**
 * After a draw: the next one, or the same when this is it. `shape`: what starts it
 * over, the window's size above all. Within one shape it only gives more, so it
 * ends, and going from cartridge to cartridge does not move the screen about.
 */
export function nextLoadFit(f: LoadFit, shape: string, fits: boolean): LoadFit {
  if (f.shape !== shape) return { shape, level: 0 }
  return fits || f.level >= MOST_GIVEN ? f : { shape, level: f.level + 1 }
}

/** Is a whole row in view, lifted and framed as the chosen cartridge is, and all of the box under it? */
export function rowFits(map: HTMLElement, level: number): boolean {
  const cart = map.querySelector<HTMLElement>('.shelf .cart-wrap')
  const list = level >= 4 ? map.querySelector<HTMLElement>('.drawer-body') : map.querySelector<HTMLElement>('.shelf')
  const box = map.querySelector<HTMLElement>('.d-load')
  if (!cart || !list) return true
  const room = list.clientHeight
  const inside = map.getBoundingClientRect().bottom
  return room >= cart.offsetHeight + ROW_AIR && (!box || box.getBoundingClientRect().bottom <= inside)
}
/** Over a row: its lift and its frame. */
const ROW_AIR = 20

/** Scrolls until this cartridge is in view whole, lifted and framed. By where it stands, not by where its lift has got to. */
export function reveal(cart: HTMLElement, list: HTMLElement): void {
  const wrap = cart.closest<HTMLElement>('.cart-wrap') ?? cart
  const lift = new DOMMatrix(getComputedStyle(wrap).transform).m42
  const top = wrap.getBoundingClientRect().top - lift - list.getBoundingClientRect().top - list.clientTop + list.scrollTop
  const [from, to] = [top - ROW_AIR + 2, top + wrap.offsetHeight + 6]
  if (from < list.scrollTop) list.scrollTop = from
  else if (to > list.scrollTop + list.clientHeight) list.scrollTop = to - list.clientHeight
}

export function useLoadFit(ref: RefObject<HTMLElement | null>, off: boolean, shape: string): number {
  const [fit, setFit] = useState<LoadFit>({ shape: '', level: 0 })
  const [size, setSize] = useState('')
  useLayoutEffect(() => {
    const on = () => setSize(`${window.innerWidth}x${window.innerHeight}`)
    on()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  // After every draw: the box grows without the window changing (a login's name being typed).
  useLayoutEffect(() => {
    if (off || !ref.current) return
    const next = nextLoadFit(fit, `${size}/${shape}`, rowFits(ref.current, fit.level))
    if (next !== fit) setFit(next)
  })
  return off ? 0 : fit.level
}

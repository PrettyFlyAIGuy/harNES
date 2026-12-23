/**
 * A ROW THAT SHOWS ONLY WHAT FITS, WHOLE.
 *
 * The children sit in a one-line box that wraps; whatever wraps onto a second
 * line is out of the row. Clipping alone hid those buttons from the eye but not
 * from Tab, so a keyboard user walked into spells they could not see. Each
 * child that does not fit is made `inert` and `visibility: hidden` (the
 * `.fit-out` class), so it is neither drawn nor focusable nor read out, and it
 * comes back the moment the row is wide enough again.
 */
import { useLayoutEffect, useRef } from 'react'

/** `onHidden`: how many of them did not fit, whenever that changes. */
export function FitRow({ className, children, onHidden }: { className: string; children: React.ReactNode; onHidden?: (n: number) => void }) {
  const ref = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const row = ref.current
    if (!row) return
    const fit = () => {
      const kids = [...row.children] as HTMLElement[]
      const top = kids[0]?.offsetTop ?? 0
      for (const k of kids) {
        const out = k.offsetTop > top + 2
        k.classList.toggle('fit-out', out)
        if (out) k.setAttribute('inert', '')
        else k.removeAttribute('inert')
      }
      onHidden?.(kids.filter((k) => k.classList.contains('fit-out')).length)
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(row)
    // The set of children changes when spells are equipped or reordered.
    const mo = new MutationObserver(fit)
    mo.observe(row, { childList: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  })
  return (
    <div className={className} ref={ref}>
      {children}
    </div>
  )
}

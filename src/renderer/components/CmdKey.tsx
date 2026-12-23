/**
 * The command key, drawn.
 *
 * WHY THIS EXISTS. Every chord in this app is printed with U+2318, and the
 * label face has no glyph there - so the one character that names a shortcut
 * falls back to whatever the system offers, in a different face, with a
 * different baseline and different side bearings. Measured on the stage's own
 * title bar, that put the contents of all three zoom cells two pixels high and
 * two to three pixels left of centre. The cells were centred correctly; their
 * INK was not, because flex centres a line box and the fallback's line box is
 * taller than the label font's.
 *
 * No amount of nudging fixes that honestly - the offset depends on which face
 * the system substituted, which is not something this app gets to know. Drawing
 * the glyph removes the substitution entirely: one face for the text, a pixel
 * grid for the mark, and both under this app's control.
 *
 * SEVEN BY SEVEN, so it sizes cleanly at 14px and 21px. It is deliberately the
 * same construction as every other drawn mark here - the mercenary icon, the
 * cartridge art, the harness marks - because a hand-drawn loop beside pixel
 * type is the house style, and a system glyph beside it never was.
 */

import { PixelGrid } from './Sprites'

/** The four-loop bowen knot, at the smallest size it still reads. */
const CMD = [
  '##...##',
  '#.#.#.#',
  '#######',
  '..#.#..',
  '#######',
  '#.#.#.#',
  '##...##',
]

/**
 * SIZED IN WHOLE CELLS, AND SIZED TO CAP HEIGHT. Seven pixels is one device
 * pixel per cell, which puts the mark at about the height of a capital in 13px
 * label type. Fourteen was tried first and is exactly twice too tall: the mark
 * stood a full line above the letters beside it and read as an icon dropped
 * into the middle of a word. Any size that is not a multiple of seven lands the
 * cells between pixels and undoes the point of drawing it at all.
 */
export function CmdKey({ size = 7, color }: { size?: number; color?: string }) {
  return (
    <span
      className="cmdkey"
      role="img"
      aria-label="Command"
      style={{ width: size, height: size }}
    >
      <PixelGrid grid={CMD} palette={{ '#': color ?? 'currentColor' }} width={size} height={size} />
    </span>
  )
}

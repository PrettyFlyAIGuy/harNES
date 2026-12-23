/**
 * LIGHT (id nes-01l) - the flagship with the lamp on.
 *
 * A SYSTEM IS DATA. Nothing here is imported by name anywhere in the app - the
 * registry beside this file is the only thing that knows it exists - so adding
 * one is writing a file and adding a line, and removing one is deleting both.
 */

import type { System } from '@core/theme'
import { NES_SYSTEM } from './nes'

/**
 * The flagship, lit: LIGHT MODE.
 *
 * NAMED AS A MODE NOW, not a hardware revision. It shipped as "NES-01L" on
 * the argument that a revision letter reads as part of a nameplate - but what
 * people want from it is simply the light version of the default, and the
 * name should say that. The id stays `nes-01l`, so nobody's saved board
 * migrates.
 *
 * WHITE, NOT GREY. The ground used to be stepped back to #e4e4e4 for eye
 * comfort - less total light from a screen that is mostly terminal. Read in
 * practice it looked dim and a little dirty rather than light, and light mode
 * is asked for precisely to be white. So the ground is the NES palette's
 * white ($30), and the ink stays one step off black (#1c1c1c): about 16:1,
 * with the softer ink still taking the edge off every card and window frame.
 *
 * IT IS NOT THE DARK SYSTEM INVERTED. The NES palette's bright column was drawn
 * to sit on black, and #00a800 on white is 2.7:1 - a status word you have to
 * lean into. So the three TEXT hues drop to their dark-column equivalents ($09,
 * $06), the same hues the same hardware could make. Fills keep the bright
 * column: a bar or a border is a SHAPE and needs no text contrast, so the green
 * meter and the red alert frame are unchanged, and the board still reads as the
 * same machine with the lights on.
 *
 * The lockup needs no special case. Its ring, field and ink are all tokens, so
 * it inverts on its own into the console's own colourway: white field,
 * black `har`, orange `NES`.
 */
export const NES_LIGHT_SYSTEM: System = {
  id: 'nes-01l',
  name: 'LIGHT',
  about: 'Light mode: the same colors on white, every status word darkened to read on it.',
  sprites: 'nes',
  palette: {
    // White, and the ink one step off black - see above.
    bg: '#fcfcfc',
    paper: '#fcfcfc',
    text: '#1c1c1c',
    // ...and of its two greys, which is what puts quiet text at mid and rules
    // at light, the same relationship the dark system has in reverse.
    textDim: '#5c5c5c',
    border: '#bcbcbc',
    accent: '#0058f8',
    panelFill: '#3cbcfc',
    // Fills stay bright; only the TEXT roles move down a column.
    workingFill: '#00a800',
    workingText: '#007800',
    idle: '#a06800',
    dangerFill: '#f83800',
    dangerText: '#a81000',
    selected: '#0058f8',
    merc: '#6844fc',
    // GROUP COLOURS. NES $04 / $03. The pale violets wash out on white; these two clear 4.5:1 with room (about 8 and 9:1), so C repeats A and the letter tells them apart.
    groupA: '#940084',
    groupB: '#4428bc',
    groupC: '#940084',
  },
  fonts: { ...NES_SYSTEM.fonts },
  glyphs: { ...NES_SYSTEM.glyphs },
  copy: { ...NES_SYSTEM.copy },
}

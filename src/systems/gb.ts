/**
 * GB-01 - four greens and no hue at all.
 *
 * A SYSTEM IS DATA. Nothing here is imported by name anywhere in the app - the
 * registry beside this file is the only thing that knows it exists - so adding
 * one is writing a file and adding a line, and removing one is deleting both.
 */

import type { System } from '@core/theme'
import { NES_SYSTEM } from './nes'

/**
 * A second system, which exists to prove the engine is an engine.
 * Four greens, status by VALUE - and the colourblind stress test.
 *
 * THE GROUND IS THE LIGHTEST GREEN, not the darkest. This shipped inverted: a
 * near-black ground with bright green ink, which is what a green PHOSPHOR
 * terminal looks like and the opposite of what a handheld looks like. Its
 * screen is a reflective LCD - it has no backlight and emits nothing. Its
 * default state is the pale yellow-green of the glass, and the pixels
 * DARKEN to make an image. Every handheld screenshot is dark ink on pale green
 * for that reason, and getting it backwards read as a different machine.
 *
 * The four values are the original handheld's ramp, and every token is one of them.
 * Status is carried by VALUE rather than hue - the whole point of a system
 * with no hue to spend - so this is also the app's colourblind stress test: if a
 * state is unreadable here, it was being carried by colour alone somewhere it
 * should not have been.
 */
export const GB_SYSTEM: System = {
  id: 'gb-01',
  name: 'HANDHELD',
  about: 'A pocket LCD in four greens: status told by shade, not hue. Cartridges keep their own colors.',
  sprites: 'gb',
  palette: {
    // #9bbc0f the unlit screen · #8bac0f one step down · #306230 dark ·
    // #0f380f the darkest the panel can drive a pixel.
    //
    // WHAT IS READ OR PRESSED IS THE DARKEST GREEN, quiet text too: the second one is
    // 3.3:1 on this screen. It draws the FRAMES, and the third what is unlit, a gauge's
    // empty part or a button under the pointer. With no paler text to say it, what is
    // chosen and what is not are told apart by a filled ground or a frame.
    bg: '#9bbc0f',
    paper: '#9bbc0f',
    text: '#0f380f',
    textDim: '#0f380f',
    border: '#306230',
    track: '#8bac0f',
    accent: '#0f380f',
    panelFill: '#306230',
    workingFill: '#306230',
    workingText: '#0f380f',
    idle: '#0f380f',
    dangerFill: '#0f380f',
    dangerText: '#0f380f',
    selected: '#0f380f',
    merc: '#0f380f',
    // GROUP COLOURS. The darkest green, all three: the original handheld has no hue to tell duos apart with, and #306230 is 3.3:1 - too faint for a tag's letters. The duo's own letter carries it.
    groupA: '#0f380f',
    groupB: '#0f380f',
    groupC: '#0f380f',
    // The harness marks too: a terracotta burst is a colour the original handheld cannot make.
    markInk: '#0f380f',
  },
  fonts: { ...NES_SYSTEM.fonts },
  glyphs: { ...NES_SYSTEM.glyphs },
  copy: { ...NES_SYSTEM.copy },
}

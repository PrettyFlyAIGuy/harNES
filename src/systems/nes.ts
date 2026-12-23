/**
 * NES-01 - the flagship.
 *
 * A SYSTEM IS DATA. Nothing here is imported by name anywhere in the app - the
 * registry beside this file is the only thing that knows it exists - so adding
 * one is writing a file and adding a line, and removing one is deleting both.
 */

import type { System } from '@core/theme'

/**
 * The flagship palette, its contrast measured on its own ground.
 *
 * DARK MODE, the default. THE GROUND AND THE INK BOTH STEP OFF THEIR EXTREME:
 * contrast is not the thing that tires an eye. #f8f8f8 on
 * #000000 is 19.8:1, which is not a readability score so much as a maximum -
 * and most of this screen is terminal, so that maximum is applied to hours of
 * body text rather than to a headline. Stepping the ground to #101010 and the
 * ink to #dcdcdc still leaves 13.9:1, nearly twice AAA, while taking the edge
 * off every glyph.
 *
 * NEITHER VALUE IS ON THE NES PALETTE, and that is deliberate rather than
 * sloppy: the hardware has $0F black and then jumps to #7c7c7c, with nothing
 * in between, so there is no in-palette way to soften a black ground.
 * (LIGHT went the other way on purpose and is plain white.)
 *
 * `paper` STAYS PURE BLACK: a printed mark carries its own field, so the
 * lockup keeps the extreme the casing around it gave up.
 *
 * The hues are untouched. Green, yellow, red and blue were chosen against
 * black and every one of them gains contrast on a ground this close to it -
 * the board still reads as the same machine, just not at full brightness.
 */
export const NES_SYSTEM: System = {
  id: 'nes-01',
  // Plain names: DARK (the default), LIGHT, HANDHELD. The ids keep their
  // model numbers so saved boards still resolve.
  name: 'DARK',
  about: 'Dark mode, the default: bright 8-bit colors on a near-black screen.',
  sprites: 'nes',
  palette: {
    bg: '#101010',
    paper: '#000000',
    text: '#dcdcdc',
    textDim: '#bcbcbc',
    border: '#7c7c7c',
    accent: '#3cbcfc',
    panelFill: '#0058f8',
    workingFill: '#00a800',
    workingText: '#58d854',
    idle: '#f8b800',
    dangerFill: '#f83800',
    dangerText: '#f87858',
    selected: '#f8d878',
    merc: '#3cbcfc',
    // GROUP COLOURS. NES $24 / $23 / $35 - the summon's own violets, 8.2 / 5.8 / 10.0:1 on the ground.
    groupA: '#f878f8',
    groupB: '#9878f8',
    groupC: '#f8a4c0',
  },
  fonts: {
    display: "'Press Start 2P', 'Courier New', monospace",
    label: "'Silkscreen', 'Courier New', monospace",
    // SILKSCREEN, at the label face's own size. It was Tiny5 - five pixels tall,
    // a decoration rather than something you can ask somebody to read - and the
    // first fix pointed it at a modern mono, which read as a different app's
    // type dropped into this one. The right answer was in the set already: the
    // label face is a pixel font that survives 13px, so small text is the same
    // family as everything around it and still legible.
    micro: "'Silkscreen', 'Courier New', monospace",
    numeral: "'Jersey 10', 'Courier New', monospace",
    body: "'IBM Plex Mono', ui-monospace, monospace",
    terminal: "'JetBrains Mono', ui-monospace, 'Courier New', monospace",
    terminalPixel: "'VT323', 'Courier New', monospace",
  },
  glyphs: {
    working: '▶',
    idle: 'z',
    needsYou: '!',
    selected: '▶',
    report: '▼',
    merc: '⚔',
  },
  copy: {
    party: 'PARTY',
    pinned: 'FAVORITES',
    quests: 'QUEST LOG',
    mercs: 'MERCS',
    alert: 'ALERT',
    load: '+ LOAD',
    emptyState: 'PRESS START',
  },
}

/**
 * The system engine.
 *
 * A theme is DATA, not code: palette, fonts, glyphs and copy. Systems become CSS
 * custom properties at :root plus an xterm theme object, swapped wholesale.
 *
 * NES-01 is the pack-in game (locked 2026-08-26), not a hardcode - it goes through
 * exactly the same path a community system would.
 */

/** The curated palette roles. */
export interface Palette {
  bg: string
  /**
   * The PUREST form of the ground, used where a printed mark needs its own
   * field rather than sharing the interface's.
   *
   * On most systems this equals `bg` - except on DARK, whose ground is
   * deliberately stepped off pure black (#101010) for eye comfort. The lockup
   * keeps the pure black as its own field, so the racetrack reads as a badge
   * with its own paper rather than a mark stamped on the panel. A logo is
   * printed, not lit: it keeps its extreme on a machine whose casing does not.
   */
  paper: string
  text: string
  textDim: string
  border: string
  accent: string
  panelFill: string
  workingFill: string
  workingText: string
  idle: string
  dangerFill: string
  dangerText: string
  selected: string
  /** Mercenaries are deliberately their own hue - "not a session" must read instantly. */
  merc: string
  /**
   * GROUP COLOURS: the three colours pane groups A, B, C are marked in. Later
   * groups reuse them in order. Each must read on `bg` BOTH ways round, since a
   * tag may be the colour on the ground or the ground on the colour. Optional: a system that names none gets its own accent roles, never
   * a colour the stylesheet invented (it used to be NES pink, on every system).
   */
  groupA?: string
  groupB?: string
  groupC?: string
  /**
   * ONE INK FOR EVERY HARNESS MARK, for a system with no hue to spend. Claude's
   * burst and OpenAI's knot are drawn in their makers' colours - terracotta,
   * white - which is right wherever a system has colours and wrong on the
   * original handheld, which has four greens. Unset keeps the makers' colours.
   */
  markInk?: string
  /**
   * What is a GROUND and not a frame: the empty part of a gauge, a button under the
   * pointer. Unset, the border's colour does both. The Handheld needs two: a frame
   * that can be seen on its screen is too dark to read a word on.
   */
  track?: string
}

export interface Fonts {
  display: string
  label: string
  micro: string
  numeral: string
  body: string
  /** Terminal content. See `terminalFontFamily` - the user setting outranks this. */
  terminal: string
  /** The opt-in pixel terminal face. */
  terminalPixel: string
}

export interface Glyphs {
  working: string
  idle: string
  needsYou: string
  selected: string
  report: string
  merc: string
}

export interface Copy {
  party: string
  /**
   * The rule that closes the pinned group at the top of the rail.
   *
   * Themed like every other heading, for the reason the rail title already
   * carries: a system that renames the party to HEROES and then draws a
   * hardcoded PINNED six pixels under it is the engine contradicting itself in
   * one glance.
   */
  pinned: string
  quests: string
  mercs: string
  alert: string
  load: string
  emptyState: string
}

/**
 * Which sprite set a system draws, BY NAME.
 *
 * A string rather than a union: enumerating the sets here meant a fork adding
 * one had to edit this contract, the renderer's switch and every system - three
 * files in three layers to add a folder of PNGs. The registry in src/sprites
 * owns the list, and an id nothing has registered falls back to the flagship's
 * art, because missing sprites should cost you the sprites and not the board.
 */
export type SpriteSetId = string

export interface System {
  id: string
  name: string
  /**
   * WHAT THIS SYSTEM IS LOOKING AT, in one line.
   *
   * Every system in here was taken from something real - a machine's casing, a
   * ROM's own background byte, a menu window - and until now that provenance
   * lived only in the file header, where a person using the app never sees it.
   * A name like HANDHELD tells you little; "A pocket LCD in four greens"
   * tells you the whole idea, so the config window prints this
   * beneath the row while you are stepping through the set.
   *
   * One sentence, present tense, naming the SOURCE rather than praising the
   * palette.
   */
  about: string
  /**
   * The sprite set this system draws.
   *
   * A system is not only a palette. The NES cast is full-colour art on black;
   * the Handheld has four greens and no hue at all, so leaving the NES sprites
   * on its screen was the one thing still saying "this is a themed NES app"
   * rather than "this is a handheld". The sets are the SAME twelve bodies -
   * a session's sprite is pane identification, so a class that changed shape
   * with the system would stop identifying anything.
   */
  sprites: SpriteSetId
  palette: Palette
  fonts: Fonts
  glyphs: Glyphs
  copy: Copy
}


/** The terminal font - decided 2026-08-26 as a setting, not a variant. */
export type TerminalFontSetting = 'mono' | 'system' | 'plex' | 'pixel'
export const DEFAULT_TERMINAL_FONT: TerminalFontSetting = 'mono'

/**
 * The faces a terminal can be set to.
 *
 * FOUR, NOT TWO. It was a boolean - the theme's face or a pixel one - which is a
 * choice between a house style and a novelty, and neither of those is "the font
 * I can actually read for six hours". The middle two are the ones somebody
 * reaches for when the answer is comfort: the OS's own terminal face, which is
 * the one they already chose once, and a text face designed for long code.
 *
 * `mono` and `pixel` resolve through the SYSTEM, so a cartridge can still
 * suggest its own; the other two are absolute, because the point of them is to
 * be the same wherever you are.
 */
export const TERMINAL_FACES: Array<{ id: TerminalFontSetting; label: string; stack: string | null }> = [
  { id: 'mono', label: 'MONO', stack: null },
  { id: 'system', label: 'SYSTEM', stack: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" },
  { id: 'plex', label: 'PLEX', stack: "'IBM Plex Mono', ui-monospace, monospace" },
  { id: 'pixel', label: 'PIXEL', stack: null },
]

export const TERMINAL_FACE_IDS = TERMINAL_FACES.map((f) => f.id)

/** Coerce anything into a face this app can render. */
export function cleanTerminalFont(value: unknown): TerminalFontSetting {
  return TERMINAL_FACE_IDS.includes(value as TerminalFontSetting)
    ? (value as TerminalFontSetting)
    : DEFAULT_TERMINAL_FONT
}

/**
 * Which face the terminal actually renders in.
 *
 * `mono` is the default and must stay so: pixel faces lack box-drawing and Nerd Font
 * glyphs and break xterm cell metrics, and Claude Code's own TUI draws boxes. A
 * system may SUGGEST a face; the user setting always wins.
 */
export function terminalFontFamily(
  system: System,
  setting: TerminalFontSetting = DEFAULT_TERMINAL_FONT,
): string {
  if (setting === 'pixel') return system.fonts.terminalPixel
  const face = TERMINAL_FACES.find((f) => f.id === setting)
  return face?.stack ?? system.fonts.terminal
}

/** Whether to warn the user about glyph breakage at the toggle. */
export function terminalFontHasGlyphRisk(setting: TerminalFontSetting): boolean {
  return setting === 'pixel'
}

/**
 * Flatten a system into CSS custom properties for :root.
 *
 * Size tokens are deliberately NOT emitted here - `var()` resolves where it is
 * declared, not where it is used, so each surface redeclares its own scale.
 */
export function systemToCssVars(
  system: System,
  terminalFont: TerminalFontSetting = DEFAULT_TERMINAL_FONT,
): Record<string, string> {
  const vars: Record<string, string> = {}
  for (const [role, hex] of Object.entries(system.palette)) {
    vars[`--hn-${kebab(role)}`] = hex
  }
  for (const [role, stack] of Object.entries(system.fonts)) {
    vars[`--hn-font-${kebab(role)}`] = stack
  }
  // The resolved terminal face, so the renderer never re-decides the setting.
  vars['--hn-font-terminal-active'] = terminalFontFamily(system, terminalFont)
  return vars
}

function kebab(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
}

/** xterm.js wants its own theme object; keep it derived so a system swap moves both. */
export function systemToXtermTheme(system: System): Record<string, string> {
  const p = system.palette
  return {
    background: p.bg,
    foreground: p.text,
    cursor: p.accent,
    cursorAccent: p.bg,
    selectionBackground: p.panelFill,
    black: p.bg,
    red: p.dangerFill,
    green: p.workingFill,
    yellow: p.idle,
    blue: p.accent,
    magenta: p.panelFill,
    cyan: p.merc,
    white: p.textDim,
    brightBlack: p.border,
    brightRed: p.dangerText,
    brightGreen: p.workingText,
    brightYellow: p.selected,
    brightBlue: p.accent,
    brightMagenta: p.panelFill,
    brightCyan: p.merc,
    brightWhite: p.text,
  }
}


/** WCAG relative luminance of a #rrggbb colour. */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 0
  const n = parseInt(m[1]!, 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

/** A ground light enough that ink is darker than it (Light, Handheld). */
export function isLightGround(bg: string): boolean {
  return luminance(bg) > 0.35
}

/**
 * THE INK FOR SMALL QUIET TEXT: the palette's dim text where it reads (4.5:1
 * against the ground), otherwise its full text ink. The Handheld's dim green is
 * 3.3:1 on its own ground, before any opacity, and its pending lines, future
 * phase labels and compact controls all but vanished; borders keep the light
 * line colour, only TEXT moves to the darkest ink.
 */
export function smallInk(palette: { bg: string; text: string; textDim: string }): string {
  return contrast(palette.textDim, palette.bg) >= 4.5 ? palette.textDim : palette.text
}

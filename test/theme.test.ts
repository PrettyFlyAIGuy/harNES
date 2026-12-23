import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { systemToCssVars, systemToXtermTheme, terminalFontFamily, terminalFontHasGlyphRisk, DEFAULT_TERMINAL_FONT, contrast, isLightGround, smallInk } from '@core/theme'
import { validateSystem } from '../src/systems/validate'
import { getSpriteSet, registerSpriteSet } from '../src/sprites'
import { NES_SYSTEM, NES_LIGHT_SYSTEM, GB_SYSTEM, SYSTEMS, getSystem, systemIds, DEFAULT_SYSTEM_ID } from '../src/systems'

describe('systems', () => {
  it('ships NES-01 as the pack-in', () => {
    expect(DEFAULT_SYSTEM_ID).toBe('nes-01')
    expect(getSystem(null).id).toBe('nes-01')
    expect(getSystem('does-not-exist').id).toBe('nes-01')
  })

  it('carries the design palette exactly', () => {
    // The two comfort values, held here on purpose: ground and ink are each a
    // deliberate step off their extreme (see nes.ts), and a well-meaning
    // "restore the pure black" would otherwise sail through green.
    expect(NES_SYSTEM.palette.bg).toBe('#101010')
    expect(NES_SYSTEM.palette.paper).toBe('#000000')
    expect(NES_SYSTEM.palette.text).toBe('#dcdcdc')
    expect(NES_SYSTEM.palette.accent).toBe('#3cbcfc')
    expect(NES_SYSTEM.palette.workingText).toBe('#58d854')
    expect(NES_SYSTEM.palette.idle).toBe('#f8b800')
    expect(NES_SYSTEM.palette.dangerText).toBe('#f87858')
  })

  it('gives mercenaries their own hue, distinct from every session status', () => {
    const p = NES_SYSTEM.palette
    expect(p.merc).not.toBe(p.workingText)
    expect(p.merc).not.toBe(p.idle)
    expect(p.merc).not.toBe(p.dangerText)
  })

  it('ships a second system to prove theming is an engine', () => {
    expect(GB_SYSTEM.id).not.toBe(NES_SYSTEM.id)
    expect(GB_SYSTEM.palette.bg).not.toBe(NES_SYSTEM.palette.bg)
  })
})

describe('terminal font - the setting decided 2026-08-26', () => {
  it('defaults to a real monospace, never a pixel face', () => {
    expect(DEFAULT_TERMINAL_FONT).toBe('mono')
    expect(terminalFontFamily(NES_SYSTEM)).toContain('JetBrains Mono')
  })

  it('switches to the pixel face on request', () => {
    expect(terminalFontFamily(NES_SYSTEM, 'pixel')).toContain('VT323')
  })

  it('flags the glyph risk only for the pixel face', () => {
    // Pixel faces lack box-drawing/Nerd glyphs, and Claude Code's TUI draws boxes.
    expect(terminalFontHasGlyphRisk('pixel')).toBe(true)
    expect(terminalFontHasGlyphRisk('mono')).toBe(false)
  })

  it('keeps chrome pixel regardless of the terminal setting', () => {
    expect(NES_SYSTEM.fonts.display).toContain('Press Start 2P')
    expect(NES_SYSTEM.fonts.label).toContain('Silkscreen')
  })
})

describe('systemToCssVars', () => {
  it('emits every palette role as a custom property', () => {
    const vars = systemToCssVars(NES_SYSTEM)
    expect(vars['--hn-bg']).toBe('#101010')
    expect(vars['--hn-text-dim']).toBe('#bcbcbc')
    expect(vars['--hn-danger-fill']).toBe('#f83800')
    expect(vars['--hn-merc']).toBe('#3cbcfc')
  })

  it('resolves the active terminal face so the renderer never re-decides it', () => {
    expect(systemToCssVars(NES_SYSTEM, 'mono')['--hn-font-terminal-active']).toContain('JetBrains Mono')
    expect(systemToCssVars(NES_SYSTEM, 'pixel')['--hn-font-terminal-active']).toContain('VT323')
  })

  it('emits NO size tokens - var() resolves where declared, so surfaces redeclare', () => {
    const vars = systemToCssVars(NES_SYSTEM)
    expect(Object.keys(vars).some((k) => /size|scale/.test(k))).toBe(false)
  })

  it('changes wholesale when the system changes', () => {
    expect(systemToCssVars(GB_SYSTEM)['--hn-bg']).not.toBe(systemToCssVars(NES_SYSTEM)['--hn-bg'])
  })
})

describe('systemToXtermTheme', () => {
  it('derives the terminal theme from the same palette, so a swap moves both', () => {
    const t = systemToXtermTheme(NES_SYSTEM)
    expect(t['background']).toBe(NES_SYSTEM.palette.bg)
    expect(t['foreground']).toBe(NES_SYSTEM.palette.text)
    expect(t['green']).toBe(NES_SYSTEM.palette.workingFill)
  })

  it('still answers to the id it used to have', () => {
    // A saved layout carries whatever it was written with. Renaming dmg-01 to
    // gb-01 without this drops anyone on that system back to NES with no
    // visible cause.
    expect(getSystem('dmg-01').id).toBe('gb-01')
    expect(getSystem('gb-01').id).toBe('gb-01')
    expect(getSystem('nonsense').id).toBe(NES_SYSTEM.id)
  })

  it('draws the Handheld as dark ink on a pale ground, not the reverse', () => {
    // The original handheld has no backlight. Its default state is the pale green of the
    // screen and its pixels DARKEN to make an image, which is why every
    // handheld screenshot is dark on light. This shipped inverted - a phosphor
    // terminal, not a handheld - so the direction is pinned.
    const lum = (hex: string) => parseInt(hex.slice(1, 3), 16) + parseInt(hex.slice(3, 5), 16)
    expect(lum(GB_SYSTEM.palette.bg)).toBeGreaterThan(lum(GB_SYSTEM.palette.text))
    // ...and the NES system stays the other way round, so this is a property
    // of the system rather than of the engine.
    expect(lum(NES_SYSTEM.palette.bg)).toBeLessThan(lum(NES_SYSTEM.palette.text))
  })

  it('keeps a wide contrast margin while stepping off the extremes', () => {
    // Backing off both ends is only defensible if it stays far past the
    // threshold - this is an eye-comfort change, not a legibility trade.
    const chan = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    const rel = (h: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => chan(parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number]
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [rel(a), rel(b)].sort((x, y) => y - x) as [number, number]
      return (hi + 0.05) / (lo + 0.05)
    }
    // AAA for body text is 7:1.
    expect(ratio(NES_LIGHT_SYSTEM.palette.bg, NES_LIGHT_SYSTEM.palette.text)).toBeGreaterThan(11)
    // ...and the quiet role still clears AA at 4.5:1.
    expect(ratio(NES_LIGHT_SYSTEM.palette.bg, NES_LIGHT_SYSTEM.palette.textDim)).toBeGreaterThan(4.5)
  })

  it('spends only the four greens of the original handheld', () => {
    const RAMP = ['#9bbc0f', '#8bac0f', '#306230', '#0f380f']
    for (const v of Object.values(GB_SYSTEM.palette)) expect(RAMP).toContain(v)
  })

  it('reads on the Handheld: the darkest green for every word, a frame that shows, a ground a word can stand on', () => {
    const p = GB_SYSTEM.palette
    // The ground, a pane's bar (7% ink in it), and what lies under the pointer.
    for (const role of ['text', 'textDim', 'idle', 'merc', 'workingText', 'dangerText', 'selected', 'accent'] as const) {
      for (const under of [p.bg, '#91b30f', p.track!]) expect(contrast(under, p[role]), `${role} on ${under}`).toBeGreaterThan(4.5)
    }
    expect(contrast(p.bg, p.border)).toBeGreaterThan(3)
  })

  it('always sets a background - a transparent window composites onto the desktop', () => {
    for (const c of [NES_SYSTEM, GB_SYSTEM]) {
      expect(systemToXtermTheme(c)['background']).toMatch(/^#/)
    }
  })

  it('provides the full 16-colour set xterm expects', () => {
    const t = systemToXtermTheme(NES_SYSTEM)
    for (const k of ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
                     'brightBlack', 'brightRed', 'brightGreen', 'brightYellow',
                     'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite']) {
      expect(t[k]).toMatch(/^#/)
    }
  })
})

describe('validateSystem', () => {
  const minimal = {
    id: 'custom',
    name: 'Custom',
    palette: { ...NES_SYSTEM.palette },
  }

  it('accepts a minimal system and fills the rest from the flagship', () => {
    const r = validateSystem(minimal)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.system.fonts.display).toBe(NES_SYSTEM.fonts.display)
      expect(r.system.copy.party).toBe('PARTY')
    }
  })

  it('REFUSES a system missing a palette role rather than half-applying it', () => {
    const broken = { ...minimal, palette: { ...minimal.palette, merc: undefined } }
    const r = validateSystem(broken)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join(' ')).toContain('palette.merc')
  })

  it('refuses a non-hex colour', () => {
    const r = validateSystem({ ...minimal, palette: { ...minimal.palette, bg: 'black' } })
    expect(r.ok).toBe(false)
  })

  it('refuses a system with no identity', () => {
    const r = validateSystem({ palette: minimal.palette })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors).toContain('missing id')
  })

  it('never throws on junk', () => {
    expect(() => validateSystem(null)).not.toThrow()
    expect(validateSystem(null).ok).toBe(false)
    expect(validateSystem('nope').ok).toBe(false)
  })

  it('lets a community system override copy strings', () => {
    const r = validateSystem({ ...minimal, copy: { party: 'CREW' } })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.system.copy.party).toBe('CREW')
      expect(r.system.copy.mercs).toBe('MERCS')
    }
  })
})

describe('sprite sets belong to the system', () => {
  it('gives each shipped system its own set', () => {
    // The Handheld drawing the NES cast was the one thing still saying "themed
    // NES app" rather than "handheld" - a palette swap is not a system.
    expect(NES_SYSTEM.sprites).toBe('nes')
    expect(GB_SYSTEM.sprites).toBe('gb')
  })

  it('keeps a sprite id it does not recognise, and resolves it at lookup', () => {
    // The fallback moved DOWNSTREAM on purpose. Rewriting the id at validation
    // meant a theme could not name a set its author had not installed yet -
    // which is exactly what happens while you are making one, and what happens
    // to anyone who downloads the theme before the art. The system keeps what it
    // asked for; getSpriteSet decides what it gets.
    const v = validateSystem({ ...NES_SYSTEM, id: 'x', name: 'X', sprites: 'atari' })
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.system.sprites).toBe('atari')
    expect(getSpriteSet('atari').id).toBe('nes')
    expect(getSpriteSet(undefined).id).toBe('nes')
  })

  it('registers a new sprite set without touching the theme contract', () => {
    const fake = { id: 'fake', bodies: {}, merc: {}, palette: () => ({ hair: '#fff', cloth: '#000', skin: '#fcbcb0' }) }
    expect(registerSpriteSet(fake)).toBe(true)
    expect(getSpriteSet('fake').id).toBe('fake')
    // ...and cannot replace one that is already there.
    expect(registerSpriteSet({ ...fake, id: 'nes' })).toBe(false)
    expect(getSpriteSet('nes').bodies).not.toEqual({})
  })
})

describe('LIGHT - the flagship, lit', () => {
  it('is NOT the dark system inverted', () => {
    // The first cut was a straight swap and it read as harsh. Contrast is not
    // the reason - both directions are about 20:1 - it is TOTAL LIGHT: on a
    // dark ground the bright area is the glyphs, on a light one it is the whole
    // screen. So neither extreme is used.
    expect(NES_LIGHT_SYSTEM.palette.bg).not.toBe(NES_SYSTEM.palette.text)
    expect(NES_LIGHT_SYSTEM.palette.text).not.toBe(NES_SYSTEM.palette.bg)
    const lum = (h: string) => parseInt(h.slice(1, 3), 16)
    expect(lum(NES_LIGHT_SYSTEM.palette.bg)).toBeGreaterThan(lum(NES_LIGHT_SYSTEM.palette.text))
    expect(lum(NES_SYSTEM.palette.bg)).toBeLessThan(lum(NES_SYSTEM.palette.text))
  })

  it('puts quiet text at mid grey and rules at light, the dark system reversed', () => {
    // The role split the Handheld forced: border is a track and must sit near
    // the ground, quiet text must be readable. On a light system those want
    // opposite ends, so getting them the right way round is the whole ballgame.
    const lum = (h: string) => parseInt(h.slice(1, 3), 16)
    expect(lum(NES_LIGHT_SYSTEM.palette.border)).toBeGreaterThan(lum(NES_LIGHT_SYSTEM.palette.textDim))
    expect(lum(NES_SYSTEM.palette.border)).toBeLessThan(lum(NES_SYSTEM.palette.textDim))
  })

  it('darkens the TEXT hues but leaves the FILLS bright', () => {
    // A bar or a border is a shape and needs no text contrast; a status word
    // does. #00a800 on white is 2.7:1 - readable only if you lean in.
    expect(NES_LIGHT_SYSTEM.palette.workingFill).toBe(NES_SYSTEM.palette.workingFill)
    expect(NES_LIGHT_SYSTEM.palette.dangerFill).toBe(NES_SYSTEM.palette.dangerFill)
    const lum = (h: string) => parseInt(h.slice(1, 3), 16) + parseInt(h.slice(3, 5), 16) + parseInt(h.slice(5, 7), 16)
    expect(lum(NES_LIGHT_SYSTEM.palette.workingText)).toBeLessThan(lum(NES_SYSTEM.palette.workingText))
    expect(lum(NES_LIGHT_SYSTEM.palette.dangerText)).toBeLessThan(lum(NES_SYSTEM.palette.dangerText))
  })

  it('is a sibling, not a replacement - the flagship keeps its id', () => {
    expect(getSystem('nes-01').id).toBe('nes-01')
    expect(getSystem('nes-01l').id).toBe('nes-01l')
    expect(NES_LIGHT_SYSTEM.sprites).toBe('nes')
  })
})

describe('about - what a system says it is dressed as', () => {
  it('is carried by every system that ships', () => {
    // The config window prints this under the SYSTEM row, and a set where some
    // themes explain themselves and others go blank is worse than one where
    // none do. A new system has to say what it is looking at.
    for (const id of systemIds()) {
      const about = SYSTEMS[id]!.about
      expect(about.length, id).toBeGreaterThan(20)
    }
  })
})

describe('paper - the field a printed mark keeps', () => {
  it('equals the ground on every system that has not stepped off an extreme', () => {
    expect(GB_SYSTEM.palette.paper).toBe(GB_SYSTEM.palette.bg)
  })

  it('keeps its extreme on the dark flagship, whose ground deliberately does not', () => {
    // The reason the role exists: the dark panel steps off pure black so it
    // does not read as a hole, and the badge keeps the black. A logo is
    // printed, not lit.
    const lum = (h: string) => parseInt(h.slice(1, 3), 16)
    expect(NES_SYSTEM.palette.paper).not.toBe(NES_SYSTEM.palette.bg)
    expect(lum(NES_SYSTEM.palette.paper)).toBeLessThan(lum(NES_SYSTEM.palette.bg))
  })

  it('light mode is white: its ground is the paper', () => {
    // It used to step back to #e4e4e4, which read as dim rather than light.
    expect(NES_LIGHT_SYSTEM.palette.bg).toBe('#fcfcfc')
    expect(NES_LIGHT_SYSTEM.palette.paper).toBe(NES_LIGHT_SYSTEM.palette.bg)
  })

  it('falls a hand-authored palette back to its ground', () => {
    // Most systems would state the same colour twice, so it is not required.
    const { paper, ...rest } = NES_SYSTEM.palette
    const v = validateSystem({ ...NES_SYSTEM, id: 'x', name: 'X', palette: rest })
    expect(v.ok).toBe(true)
    if (v.ok) expect(v.system.palette.paper).toBe(NES_SYSTEM.palette.bg)
  })

  it('reaches the renderer as a variable', () => {
    expect(systemToCssVars(NES_LIGHT_SYSTEM)['--hn-paper']).toBe('#fcfcfc')
  })
})

/**
 * SUMMONS MARKS ARE THE SYSTEM'S OWN.
 *
 * A duo is marked in its sigil colour - the bracket down the rail, the DEV and
 * QA tags, the chip, the quest card's head, the rite's runes. Those were NES
 * violets hard-coded as the stylesheet's fallback, and no system overrode them,
 * so every system drew NES pink: 1.1:1 against the Handheld's green, a colour
 * the original handheld cannot make, and under 3:1 on both light systems. Each shipped system
 * now names its three from its own palette, readable on its own ground.
 */
describe('summon sigils', () => {
  const chan = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const rel = (h: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => chan(parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [rel(a), rel(b)].sort((x, y) => y - x) as [number, number]
    return (hi + 0.05) / (lo + 0.05)
  }

  it('every shipped system names all three', () => {
    for (const id of systemIds()) {
      const p = SYSTEMS[id]!.palette
      for (const role of ['groupA', 'groupB', 'groupC'] as const) expect(p[role], `${id}.${role}`).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('reads on its own ground - tag text both ways round, so AA for small text', () => {
    // The QA tag is the sigil on the ground; the DEV tag is the ground on the
    // sigil. One pair, one ratio.
    for (const id of systemIds()) {
      const p = SYSTEMS[id]!.palette
      for (const role of ['groupA', 'groupB', 'groupC'] as const) {
        expect(ratio(p[role]!, p.bg), `${id}.${role} ${p[role]} on ${p.bg}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('the Handheld spends no hue on them', () => {
    const RAMP = ['#9bbc0f', '#8bac0f', '#306230', '#0f380f']
    for (const role of ['groupA', 'groupB', 'groupC'] as const) expect(RAMP).toContain(GB_SYSTEM.palette[role])
  })

  it('the stylesheet falls back to the system, never to a colour of its own', () => {
    // A community system that names no sigils still gets marks in ITS palette.
    const css = readFileSync(resolve(__dirname, '../src/renderer/styles.css'), 'utf8')
    for (const m of css.matchAll(/var\(--hn-link-[abc],\s*([^)]+)\)/g)) expect(m[1]!.trim(), m[0]).toMatch(/^var\(--hn-/)
  })
})

/**
 * HARNESS MARKS IN A SYSTEM WITH NO HUE. Claude's burst and OpenAI's knot are
 * drawn in their makers' colours - terracotta and white - which is right on a
 * system that has colours and wrong on the original handheld, which has four greens and
 * nothing else. A system says so with `markInk`, and the marks take that ink.
 */
describe('markInk', () => {
  it('the Handheld draws harness marks in its own darkest green', () => {
    expect(GB_SYSTEM.palette.markInk).toBe('#0f380f')
  })

  it('systems with hue keep the makers\' colours', () => {
    for (const id of systemIds()) if (id !== GB_SYSTEM.id) expect(SYSTEMS[id]!.palette.markInk, id).toBeUndefined()
  })

  it('the stylesheet repaints the marks only where a system asks it to', () => {
    const css = readFileSync(resolve(__dirname, '../src/renderer/styles.css'), 'utf8')
    expect(css).toMatch(/\[data-mark-ink\][^{]*\.hmark[^{]*\{[^}]*fill:\s*var\(--hn-mark-ink\)/)
  })
})


describe('small quiet text reads on every system', () => {
  it('a dim ink too faint for its ground gives way to the full one; the Handheld names the full one itself', () => {
    expect(smallInk({ ...GB_SYSTEM.palette, textDim: '#306230' })).toBe(GB_SYSTEM.palette.text)
    expect(smallInk(GB_SYSTEM.palette)).toBe(GB_SYSTEM.palette.text)
    expect(isLightGround(GB_SYSTEM.palette.bg)).toBe(true)
  })
  it('Light: its dim grey already reads, so it stays', () => {
    expect(smallInk(NES_LIGHT_SYSTEM.palette)).toBe(NES_LIGHT_SYSTEM.palette.textDim)
    expect(isLightGround(NES_LIGHT_SYSTEM.palette.bg)).toBe(true)
  })
  it('black ground is not light', () => {
    expect(isLightGround('#000000')).toBe(false)
    expect(contrast('#ffffff', '#000000')).toBeCloseTo(21, 0)
  })
})

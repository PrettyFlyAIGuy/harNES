/**
 * Validating a system that harNES did not write.
 *
 * It lives here rather than in core/theme.ts because it is not about the
 * CONTRACT - it is about instances, and it fills the gaps in one from the
 * flagship, which means it has to know the flagship. core stays the place that
 * defines what a system IS; this is the place that decides whether a particular
 * one is usable.
 *
 * The rule throughout: reject only what would break the interface, and default
 * everything else. A theme is a thing people write by hand in a text editor, and
 * a validator that demands every field is one nobody finishes.
 */

import type { Palette, System } from '@core/theme'
import { NES_SYSTEM } from './nes'

const REQUIRED_PALETTE_ROLES: (keyof Palette)[] = [
  'bg', 'text', 'textDim', 'border', 'accent', 'panelFill', 'workingFill',
  'workingText', 'idle', 'dangerFill', 'dangerText', 'selected', 'merc',
]

/**
 * Validate a community system before loading it.
 *
 * A system missing a role would render an invisible or unstyled UI, so this
 * refuses rather than half-applying.
 */
export function validateSystem(raw: unknown): { ok: true; system: System } | { ok: false; errors: string[] } {
  const errors: string[] = []
  const d = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>

  if (typeof d['id'] !== 'string' || !d['id']) errors.push('missing id')
  if (typeof d['name'] !== 'string' || !d['name']) errors.push('missing name')

  const palette = (d['palette'] && typeof d['palette'] === 'object' ? d['palette'] : {}) as Record<string, unknown>
  for (const role of REQUIRED_PALETTE_ROLES) {
    const v = palette[role]
    if (typeof v !== 'string' || !/^#[0-9a-f]{3,8}$/i.test(v)) errors.push(`palette.${role} must be a hex color`)
  }

  if (errors.length > 0) return { ok: false, errors }

  // Anything unspecified falls back to the flagship, so a minimal system works.
  return {
    ok: true,
    system: {
      id: d['id'] as string,
      name: d['name'] as string,
      // A hand-written theme need not explain itself. The config window prints
      // this line under the row, and an empty one simply leaves that line to
      // the row's own description - a missing sentence is not a broken theme.
      about: typeof d['about'] === 'string' ? (d['about'] as string) : '',
      // Any registered set by name. Sprites are art the app ships, not
      // something a palette file can supply, so an unknown id falls back at
      // LOOKUP time rather than failing validation here - a theme naming a set
      // its author has not installed yet is still a usable theme.
      sprites: typeof d['sprites'] === 'string' ? (d['sprites'] as string) : 'nes',
      // `paper` falls back to the ground: on any system that has not stepped
      // its ground off an extreme, they are the same colour, so a hand-authored
      // palette should not have to state it twice.
      palette: { paper: palette['bg'], ...palette } as unknown as Palette,
      fonts: { ...NES_SYSTEM.fonts, ...((d['fonts'] as object) ?? {}) },
      glyphs: { ...NES_SYSTEM.glyphs, ...((d['glyphs'] as object) ?? {}) },
      copy: { ...NES_SYSTEM.copy, ...((d['copy'] as object) ?? {}) },
    },
  }
}

/**
 * The system registry and its user-theme loader.
 *
 * These tests are the difference between "pluggable" and "plugged in": the
 * validator existed for months with nothing calling it, and nothing failed,
 * because an unused extension point cannot fail.
 */

import { describe, expect, it } from 'vitest'
import { SYSTEMS, NES_SYSTEM, currentSystemId, getSystem, registerSystems, systemIds } from '../src/systems'
import { validateSystem } from '../src/systems/validate'

const minimal = (id: string) => ({
  id,
  name: id.toUpperCase(),
  palette: { ...NES_SYSTEM.palette },
})

describe('the system registry', () => {
  it('accepts a system with only an id, a name and a palette', () => {
    // A theme is written by hand in a text editor. A validator that demands
    // fonts, glyphs and copy is one nobody finishes.
    const v = validateSystem(minimal('handwritten'))
    expect(v.ok).toBe(true)
    if (v.ok) {
      expect(v.system.fonts).toEqual(NES_SYSTEM.fonts)
      expect(v.system.copy).toEqual(NES_SYSTEM.copy)
    }
  })

  it('refuses a palette missing a role the interface paints with', () => {
    const { bg, ...rest } = NES_SYSTEM.palette
    const v = validateSystem({ id: 'x', name: 'X', palette: rest })
    expect(v.ok).toBe(false)
    if (!v.ok) expect(v.errors.join(' ')).toMatch(/bg/)
  })

  it('registers a user system and makes it reachable by id', () => {
    const v = validateSystem(minimal('user-theme'))
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(registerSystems([v.system])).toEqual(['user-theme'])
    expect(getSystem('user-theme').name).toBe('USER-THEME')
    expect(systemIds()).toContain('user-theme')
  })

  it('never lets a user theme replace a built-in', () => {
    // A broken download must not be able to take the flagship away, and a theme
    // shadowing NES-01 would leave no way back to a known-good board.
    const v = validateSystem({ ...minimal('nes-01'), name: 'IMPOSTER' })
    expect(v.ok).toBe(true)
    if (!v.ok) return
    expect(registerSystems([v.system])).toEqual([])
    expect(SYSTEMS['nes-01']!.name).toBe('DARK')
  })

  it('names them DARK, LIGHT and HANDHELD, under the ids saved boards hold; an old name saved as an id still opens its theme', () => {
    expect(['nes-01', 'nes-01l', 'gb-01'].map((id) => getSystem(id).name)).toEqual(['DARK', 'LIGHT', 'HANDHELD'])
    expect(['NES DARK', 'NES LIGHT', 'GAME BOY'].map((n) => getSystem(n).id)).toEqual(['nes-01', 'nes-01l', 'gb-01'])
    expect(currentSystemId('GAME BOY')).toBe('gb-01')
    // A theme file that uses an old name as its own id keeps it.
    const mine = validateSystem(minimal('NES LIGHT'))
    if (!mine.ok) throw new Error('refused')
    registerSystems([mine.system])
    expect(getSystem('NES LIGHT').id).toBe('NES LIGHT')
    delete SYSTEMS['NES LIGHT']
    // What CONFIG prints about each names no console.
    for (const id of ['nes-01', 'nes-01l', 'gb-01']) expect(`${getSystem(id).name} ${getSystem(id).about}`).not.toMatch(/nintendo|game boy|nes\b|dmg/i)
  })

  it('ships dark, light and handheld - and a board saved on a retired theme comes back on dark', () => {
    // SMB-01, ZL-01, DR-01 and FF-01 renamed the party without redrawing it and
    // were retired. Their ids may still be in someone's saved layout.
    expect(['nes-01', 'nes-01l', 'gb-01'].every((id) => SYSTEMS[id])).toBe(true)
    for (const id of ['smb-01', 'zl-01', 'dr-01', 'ff-01']) {
      expect(SYSTEMS[id], id).toBeUndefined()
      expect(getSystem(id).id).toBe(NES_SYSTEM.id)
    }
  })

  it('resolves an unknown id to the flagship rather than throwing', () => {
    // Layouts persist the id, so one can name a theme that has been deleted.
    expect(getSystem('deleted-theme').id).toBe(NES_SYSTEM.id)
  })
})

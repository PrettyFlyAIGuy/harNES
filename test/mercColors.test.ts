import { describe, it, expect } from 'vitest'
import {
  mercPalette,
  gbMercPalette,
  GB_RAMP,
  MERC_CLOTHS,
  MERC_HAIRS,
  MERC_SKINS,
} from '@core/mercColors'

describe('mercPalette - every subagent looks different', () => {
  it('is stable for one agentId - a merc does not strobe between polls', () => {
    expect(mercPalette('agent-42')).toEqual(mercPalette('agent-42'))
  })

  it('varies on the trailing hex, which is what differs between real agentIds', () => {
    // Ids look like `anotion-vole-7ccf1ab0a93a6258`: a shared name prefix and
    // a unique tail. A mixer whose tail bits never reach the top would give a whole
    // session's subagents the same look.
    const ids = Array.from({ length: 300 }, (_, i) =>
      `anotion-vole-${(0x7ccf1ab0a93a6258n + BigInt(i)).toString(16)}`)
    const combos = new Set(ids.map((id) => {
      const p = mercPalette(id)
      return `${p.cloth}/${p.hair}/${p.skin}`
    }))
    expect(combos.size).toBeGreaterThan(290)
  })

  it('reaches every cloth, hair and skin across many agents', () => {
    const seen = Array.from({ length: 60000 }, (_, i) => mercPalette(`agent-${i}`))
    expect(new Set(seen.map((p) => p.cloth)).size).toBe(MERC_CLOTHS.length)
    expect(new Set(seen.map((p) => p.hair)).size).toBe(MERC_HAIRS.length)
    expect(new Set(seen.map((p) => p.skin)).size).toBe(MERC_SKINS.length)
  })

  it('does not correlate the three regions - independence is the point', () => {
    // Taking every choice off one modulus would collapse the space by orders of
    // magnitude; each region gets its own hash so the whole space is reachable.
    // Sampled well past the coupon-collector bound for ~15k combinations.
    const combos = new Set(
      Array.from({ length: 400000 }, (_, i) => {
        const p = mercPalette(`agent-${i}`)
        return `${p.cloth}/${p.hair}/${p.skin}`
      }),
    )
    expect(combos.size).toBe(MERC_CLOTHS.length * MERC_HAIRS.length * MERC_SKINS.length)
  })

  it('varies skin ONLY within the natural range', () => {
    // The source draws flesh in a gold easily mistaken for armour; when it was
    // tinted from the clothing palette, mercs came out with green and violet
    // faces. Skin keeps its own list precisely so that cannot happen again.
    for (let i = 0; i < 500; i++) expect(MERC_SKINS).toContain(mercPalette(`a${i}`).skin)
    for (const c of MERC_SKINS) expect(MERC_CLOTHS).not.toContain(c)
  })

  it('never picks the outline black, which would break the silhouette', () => {
    for (const c of [...MERC_CLOTHS, ...MERC_HAIRS, ...MERC_SKINS]) expect(c).not.toBe('#000000')
  })
})

describe('gbMercPalette - four shades, three regions', () => {
  it('never repeats a shade across the three regions', () => {
    // With four values and no hue, a repeat is a merc that has lost its hair or
    // its face. Drawing WITHOUT replacement is the whole design.
    for (let i = 0; i < 300; i++) {
      const p = gbMercPalette(`agent-${i}`)
      expect(new Set([p.hair, p.cloth, p.skin]).size).toBe(3)
    }
  })

  it('spends only the ramp', () => {
    for (let i = 0; i < 100; i++) {
      const p = gbMercPalette(`a${i}`)
      for (const v of [p.hair, p.cloth, p.skin]) expect(GB_RAMP).toContain(v)
    }
  })

  it('is stable for one agent and varied across agents', () => {
    expect(gbMercPalette('same')).toEqual(gbMercPalette('same'))
    const seen = new Set(
      Array.from({ length: 400 }, (_, i) => JSON.stringify(gbMercPalette(`s${i}`))),
    )
    // 4x3x2 = 24 orderings is the ceiling the hardware allows.
    expect(seen.size).toBeGreaterThan(12)
  })
})

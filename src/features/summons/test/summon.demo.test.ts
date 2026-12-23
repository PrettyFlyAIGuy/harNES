/**
 * The demo summon the booklet follows. Page 13 shows ONE summon at four points
 * in its life, so the pair, the label and the task must be the same at every
 * point, and only the phase may move.
 */

import { describe, expect, it } from 'vitest'
import { demoParties } from '../demo'

const linkA = (story?: string) => demoParties(0, story).find((p) => p.label === 'A')

describe('the demo summon story (HARNES_DEMO_SUMMON)', () => {
  it('is mid-relay by default, and for anything it does not know', () => {
    expect(linkA()?.phase).toBe('building')
    expect(linkA('nonsense')?.phase).toBe('building')
  })

  it('moves Link A through its life with the same pair and task', () => {
    const steps = (['linked', 'building', 'approved'] as const).map((s) => linkA(s)!)
    expect(steps.map((s) => s.phase)).toEqual(['linked', 'building', 'approved'])
    for (const s of steps) {
      expect(s.members).toEqual(steps[0]!.members)
      expect(s.quest).toEqual(steps[0]!.quest)
    }
  })

  it('leaves Link A out before P1 has summoned, and keeps the others', () => {
    const parties = demoParties(0, 'none')
    expect(parties.some((p) => p.label === 'A')).toBe(false)
    expect(parties.map((p) => p.label)).toEqual(['B', 'C'])
  })

  it('states no summons at all when off, for the trailer scene', () => {
    expect(demoParties(0, 'off')).toEqual([])
  })
})

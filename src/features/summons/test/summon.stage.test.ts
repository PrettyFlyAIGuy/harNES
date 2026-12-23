/**
 * ISSUE 8 (live test 2026-12-05): after a summon, switching to an unrelated
 * pane still showed the partner split beside it. The partner was PINNED on
 * summon, and a pin stays when you move on. The duo's split is now derived
 * from its group, so it appears with either member and with nothing else.
 */

import { describe, it, expect } from 'vitest'
import { dropCompanionPins, setActive, visiblePanes, withCompanions, type StageState } from '@core/stage'
import { createSummon, summonGroups, toView } from '../core'

const duo = [toView(createSummon('s', 'A', 'p11', 'p12'))]
const shown = (stage: StageState) => visiblePanes(withCompanions(stage, summonGroups(duo)))

describe('the duo on stage', () => {
  it('summon, switch to an unrelated pane, switch back', () => {
    // The summon opened p12 BESIDE: p11 kept the stage and nothing was pinned.
    let stage: StageState = { active: 'p11', pinned: [] }
    expect(shown(stage)).toEqual(['p11', 'p12'])
    stage = setActive(stage, 'p23')
    expect(shown(stage)).toEqual(['p23'])
    stage = setActive(stage, 'p11')
    expect(shown(stage)).toEqual(['p11', 'p12'])
    // What is saved never holds the partner.
    expect(stage).toEqual({ active: 'p11', pinned: [] })
  })
  it('opening the partner shows the one who called beside it', () => {
    expect(shown({ active: 'p12', pinned: [] })).toEqual(['p12', 'p11'])
  })
  it('a board saved with the partner stuck as a split heals', () => {
    const stale: StageState = { active: 'p23', pinned: ['p12'] }
    const healed = dropCompanionPins(stale, summonGroups(duo))
    expect(healed).toEqual({ active: 'p23', pinned: [] })
    expect(shown(healed)).toEqual(['p23'])
  })
  it('an unlinked pair no longer splits', () => {
    expect(visiblePanes(withCompanions({ active: 'p11', pinned: [] }, summonGroups([])))).toEqual(['p11'])
  })
})

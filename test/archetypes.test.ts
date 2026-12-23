import { describe, it, expect } from 'vitest'
import {
  familyFor,
  FAMILY_RULES,
  registerFamilyRule,
  archetypeFor,
  familyVariants,
  rosterVariants,
  FAMILY_ARCHETYPES,
  ALL_ARCHETYPES,
  ARCHETYPE_LABEL,
  ARCHETYPE_SHORT,
  displayArchetype,
  pickRosterClass,
  pickForSeat,
  type Archetype,
} from '@core/archetypes'

describe('familyFor - class = model, still', () => {
  it('maps each model family', () => {
    // The tiers are named after their models now: a family called `holy`
    // holding a fighter was a name contradicting its own contents.
    expect(familyFor('claude-fable-5')).toBe('fable')
    expect(familyFor('claude-sonnet-5')).toBe('sonnet')
    expect(familyFor('claude-haiku-4-5-20251001')).toBe('haiku')
    expect(familyFor('claude-opus-5')).toBe('opus')
  })

  it('maps Codex levels by suffix, in every version', () => {
    for (const m of ['gpt-6.2-astra', 'gpt-6-astra', 'gpt-5.6-astra']) expect(familyFor(m)).toBe('fable')
    for (const m of ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-7-sol']) expect(familyFor(m)).toBe('opus')
    for (const m of ['gpt-6.1-terra', 'gpt-5.6-terra', 'gpt-6.2-terra']) expect(familyFor(m)).toBe('sonnet')
    for (const m of ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-6.2-luna']) expect(familyFor(m)).toBe('haiku')
  })

  it('matches the whole suffix segment, never a fragment of another word', () => {
    // Not a Codex level: these must fall through to the hash, not claim a tier.
    expect(familyFor('gpt-6-solar')).toBe(familyFor('gpt-6-solar'))
    for (const m of ['gpt-6-solar', 'gpt-6-lunatic', 'gpt-6-astral', 'gpt-6-terrain']) {
      const rule = FAMILY_RULES.find((r) => typeof r.match !== 'string' && r.match.test(m))
      expect(rule).toBeUndefined()
    }
    // Claude names keep their own tiers.
    expect(familyFor('claude-opus-5')).toBe('opus')
  })

  it('has no model at all to go on, and answers anyway', () => {
    expect(familyFor(null)).toBe('opus')
    expect(familyFor('')).toBe('opus')
  })

  it('spreads UNKNOWN models across the families instead of piling them in one', () => {
    // Everything unrecognised used to return 'opus'. Invisible with one vendor,
    // wrong with two: every Codex session drew from the same three bodies, so
    // the sprite stopped saying anything about what was running.
    const others = ['gpt-5-codex', 'gpt-5', 'o3', 'gemini-2.5-pro', 'qwen3-coder', 'llama-4', 'mistral-large']
    expect(new Set(others.map(familyFor)).size).toBeGreaterThan(1)
  })

  it('gives the same unknown model the same family every time', () => {
    // A pane that changed class between restarts would be worse than one that
    // was always a cleric.
    expect(familyFor('gpt-5-codex')).toBe(familyFor('gpt-5-codex'))
  })

  it('lets a fork name a mapping it cares about', () => {
    registerFamilyRule('mycorp', 'sonnet')
    expect(familyFor('mycorp-coder-v2')).toBe('sonnet')
    // ...without disturbing the documented ones.
    expect(familyFor('claude-opus-5')).toBe('opus')
  })
})

describe('archetypeFor - the model picks the family, the session picks the variant', () => {
  it('NEVER leaves the model family, whatever the seed', () => {
    // The sprite is pane identification; a Fable session must always read caster.
    for (let i = 0; i < 50; i++) {
      const arch = archetypeFor('claude-fable-5', `session-${i}`)
      expect(FAMILY_ARCHETYPES.fable).toContain(arch)
    }
  })

  it('is stable for a session across calls - a character keeps its class', () => {
    expect(archetypeFor('claude-sonnet-5', 'abc')).toBe(archetypeFor('claude-sonnet-5', 'abc'))
  })

  it('varies across sessions, so a one-model party is not four clones', () => {
    const seen = new Set(
      Array.from({ length: 40 }, (_, i) => archetypeFor('claude-sonnet-5', `s${i}`)),
    )
    expect(seen.size).toBe(FAMILY_ARCHETYPES.sonnet.length)
  })

  it('falls back to each tier\u2019s first class with no seed', () => {
    // The tiers were remapped to read the models rather than the artwork:
    // Fable thinks, Opus carries weight, Sonnet is versatile, Haiku is quick.
    expect(archetypeFor('claude-fable-5')).toBe('mage')
    expect(archetypeFor('claude-opus-5')).toBe('paladin')
    expect(archetypeFor('claude-sonnet-5')).toBe('bard')
    expect(archetypeFor('claude-haiku-4-5')).toBe('ninja')
  })
})

describe('the roster', () => {
  it('every archetype belongs to exactly one family', () => {
    const all = Object.values(FAMILY_ARCHETYPES).flat()
    expect(all.sort()).toEqual([...ALL_ARCHETYPES].sort())
    expect(new Set(all).size).toBe(all.length)
  })

  it('every archetype has a label naming its weapon', () => {
    for (const a of ALL_ARCHETYPES) {
      expect(ARCHETYPE_LABEL[a]).toContain('\u2003')
    }
  })

  it('the labels name the weapons the sprites now carry', () => {
    expect(ARCHETYPE_LABEL.paladin).toBe('PALADIN\u2003GREATSWORD')
    expect(ARCHETYPE_LABEL.summoner).toBe('SUMMONER\u2003CRYSTAL')
    expect(ARCHETYPE_LABEL.cleric).toBe('CLERIC\u2003STAFF')
    expect(ARCHETYPE_LABEL.martialartist).toBe('MARTIAL ARTIST\u2003KICK')
    // nobody is left claiming bare fists but the monk, who has only fists
    const fists = ALL_ARCHETYPES.filter((a) => ARCHETYPE_LABEL[a].includes('FISTS'))
    expect(fists).toEqual(['monk'])
  })
})

describe('the families', () => {
  it('are even at three each, and the twelfth is not a stranger', () => {
    // A twelfth body once came from a DIFFERENT SHEET purely to make the
    // arithmetic divide, and was removed for it. The paladin is the monk's own
    // body before harNES shaved it - same sheet, same hand - so this pins both
    // the evenness and the count that proves no outsider was imported.
    for (const family of ['fable', 'opus', 'sonnet', 'haiku'] as const) {
      expect(FAMILY_ARCHETYPES[family]).toHaveLength(3)
    }
    expect(ALL_ARCHETYPES).toHaveLength(12)
    expect(new Set(ALL_ARCHETYPES).size).toBe(12)
    // Every class belongs to exactly one tier, and every tier's classes exist.
    const assigned = Object.values(FAMILY_ARCHETYPES).flat()
    expect([...assigned].sort()).toEqual([...ALL_ARCHETYPES].sort())
  })

  it('never leak into one another', () => {
    for (let i = 0; i < 200; i++) {
      expect(FAMILY_ARCHETYPES.sonnet).toContain(archetypeFor('claude-sonnet-5', `s${i}`))
      expect(FAMILY_ARCHETYPES.opus).toContain(archetypeFor('claude-opus-5', `s${i}`))
    }
  })
})

describe('the roster - which classes may be drawn', () => {
  it('draws only from the classes a model family is allowed', () => {
    // Switching a class off does not hide a session; it takes another body from
    // the same pool, deterministically, for as long as the pool stands.
    const families = { opus: ['cleric', 'wizard'] } // martial artist is OUT
    for (let i = 0; i < 60; i++) {
      expect(['cleric', 'wizard']).toContain(archetypeFor('claude-opus-5', `s${i}`, { families }))
    }
  })

  it('lets a model draw a class from any family at all', () => {
    // THE POINT OF MAKING IT EDITABLE: "Fable means caster" was this app's
    // opinion, and a board of Opus bards is a reasonable thing to want.
    const families = { opus: ['bard'] }
    expect(archetypeFor('claude-opus-5', 'x', { families })).toBe('bard')
  })

  it('is stable: the same session keeps its class while the pool does', () => {
    const families = { opus: ['cleric', 'wizard'] }
    expect(archetypeFor('claude-opus-5', 'abc', { families }))
      .toBe(archetypeFor('claude-opus-5', 'abc', { families }))
  })

  it('falls back to the native family rather than leaving a session bodiless', () => {
    // A family with an empty or unrecognisable pool must still answer. A pane
    // with no sprite cannot be identified, which is the sprite's only job.
    expect(FAMILY_ARCHETYPES.opus).toContain(archetypeFor('claude-opus-5', 'x', { families: { opus: [] } }))
    expect(FAMILY_ARCHETYPES.opus).toContain(archetypeFor('claude-opus-5', 'x', {}))
  })

  it('an untouched family keeps exactly the classes it always had', () => {
    // The default has to be the rule this replaced, or every existing board
    // would redraw itself the first time the setting shipped.
    expect(familyVariants('haiku', {})).toEqual(FAMILY_ARCHETYPES.haiku)
    expect(familyVariants('haiku', null)).toEqual(FAMILY_ARCHETYPES.haiku)
    expect(familyVariants('haiku', { haiku: ['ninja'] })).toEqual(['ninja'])
  })
})

describe('assigning classes at random instead of by model', () => {
  it('spreads sessions across the WHOLE cast, not one family', () => {
    // The complaint this answers: a board that only ever runs Opus only ever
    // sees three of the twelve bodies, and the other nine are art nobody meets.
    const drawn = new Set(
      Array.from({ length: 200 }, (_, i) => archetypeFor('claude-opus-5', `s${i}`, { mode: 'roster' })),
    )
    expect(drawn.size).toBeGreaterThan(FAMILY_ARCHETYPES.opus.length)
  })

  it('is still FIXED per session, which is the whole point of a sprite', () => {
    // "Random" describes how it looks across sessions, not what it does to one.
    expect(archetypeFor('claude-opus-5', 'abc', { mode: 'roster' }))
      .toBe(archetypeFor('claude-opus-5', 'abc', { mode: 'roster' }))
  })

  it('still obeys the roster', () => {
    const roster = ['ninja', 'bard']
    for (let i = 0; i < 40; i++) {
      expect(roster).toContain(archetypeFor('claude-opus-5', `s${i}`, { mode: 'roster', roster }))
    }
  })

  it('never empties the cast, whatever the roster says', () => {
    expect(rosterVariants(['nonsense'])).toHaveLength(12)
    expect(rosterVariants([])).toHaveLength(12)
  })

  it('still defaults to BY MODEL when called with no options at all', () => {
    // The FUNCTION's default stays 'family' - it is the older, narrower answer,
    // and a caller that says nothing should get the conservative one. Which mode
    // the APP starts in is a settings question, and that one is RANDOM.
    expect(archetypeFor('claude-opus-5', 'abc')).toBe(archetypeFor('claude-opus-5', 'abc', { mode: 'family' }))
    expect(FAMILY_ARCHETYPES.opus).toContain(archetypeFor('claude-opus-5', 'abc'))
  })
})

describe('RANDOM, balanced: pickRosterClass / pickForSeat / displayArchetype', () => {
  const first = () => 0
  const last = () => 0.999

  it('prefers a class not on the board yet', () => {
    const onBoard = ALL_ARCHETYPES.filter((a) => a !== 'ninja')
    expect(pickRosterClass(null, onBoard, [], first)).toBe('ninja')
    expect(pickRosterClass(null, onBoard, [], last)).toBe('ninja')
  })

  it('then the least represented, never a neighbour while another will do', () => {
    // Every class once, bard and monk twice: the pool is the ten singletons.
    const onBoard = [...ALL_ARCHETYPES, 'bard', 'monk'] as Archetype[]
    for (let i = 0; i < 20; i++) {
      const pick = pickRosterClass(null, onBoard, ['mage', 'wizard'], () => i / 20)
      expect(['bard', 'monk', 'mage', 'wizard']).not.toContain(pick)
    }
  })

  it('stays inside the enabled roster', () => {
    for (let i = 0; i < 20; i++) {
      expect(['bard', 'ninja']).toContain(pickRosterClass(['bard', 'ninja'], [], [], () => i / 20))
    }
  })

  it('a roster of one still answers, even next to itself', () => {
    expect(pickRosterClass(['monk'], ['monk', 'monk'], ['monk'], first)).toBe('monk')
  })

  it('pickForSeat avoids the seats either side and is null outside RANDOM', () => {
    const board = [
      { id: 'a', slot: 1, randomClass: 'bard' },
      { id: 'b', slot: 2, randomClass: 'ninja' },
    ]
    const roster = ['bard', 'ninja', 'monk']
    // Seat 3 sits below ninja only; bard is on the board but monk is absent.
    expect(pickForSeat(board, 3, { mode: 'roster', roster }, first)).toBe('monk')
    // A full board of the three: the next seat avoids its neighbour ninja.
    const full = [...board, { id: 'c', slot: 3, randomClass: 'monk' }]
    for (let i = 0; i < 10; i++) {
      const pick = pickForSeat(full, 4, { mode: 'roster', roster }, () => i / 10)
      expect(pick).not.toBe('monk')
    }
    expect(pickForSeat(board, 3, { mode: 'family' })).toBeNull()
  })

  it('displayArchetype: explicit class wins, randomClass only in RANDOM and only while allowed', () => {
    const pane = { id: 'p1', model: 'claude-opus-5', archetype: null, randomClass: 'ninja' }
    expect(displayArchetype(pane, { mode: 'roster' })).toBe('ninja')
    // BY MODEL: the model decides, as it always did.
    expect(displayArchetype(pane, { mode: 'family' })).toBe(archetypeFor('claude-opus-5', 'p1', { mode: 'family' }))
    // Taken off the roster: back to the derived class.
    expect(displayArchetype(pane, { mode: 'roster', roster: ['bard', 'monk'] })).toBe(
      archetypeFor('claude-opus-5', 'p1', { mode: 'roster', roster: ['bard', 'monk'] }),
    )
    expect(displayArchetype({ ...pane, archetype: 'wizard' }, { mode: 'roster' })).toBe('wizard')
    // A pane made before randomClass existed keeps its hashed class.
    expect(displayArchetype({ id: 'p1', model: null }, { mode: 'roster' })).toBe(archetypeFor(null, 'p1', { mode: 'roster' }))
  })

  it('every class has a card word of at most nine characters', () => {
    for (const a of ALL_ARCHETYPES) expect(ARCHETYPE_SHORT[a].length).toBeLessThanOrEqual(9)
    expect(ARCHETYPE_SHORT.martialartist).toBe('M. ARTIST')
  })
})

import { castRowMove } from '@core/archetypes'

describe('castRowMove: the roster arrows follow the six-column grid', () => {
  it('moves a whole row and wraps within the column', () => {
    expect(castRowMove(0, 1)).toBe(6)
    expect(castRowMove(6, 1)).toBe(0)
    expect(castRowMove(3, -1)).toBe(9)
    expect(castRowMove(11, -1)).toBe(5)
  })
  it('skips a short last row rather than landing past the end', () => {
    expect(castRowMove(4, 1, 8, 6)).toBe(4)
    expect(castRowMove(1, 1, 8, 6)).toBe(7)
  })
})

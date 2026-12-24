import { describe, it, expect } from 'vitest'
import {
  DEFAULT_SETTINGS,
  applySetting,
  cleanSettings,
  loadArgs,
  SETTING_SPECS,
  MIN_BAND_CAP,
  MAX_BAND_CAP,
} from '@core/settings'
import { DRAG_SCROLL_EDGE_PX, DRAG_SCROLL_MAX_PX_S, EMPTY_STAGE, MAX_VISIBLE, ageLabel, daysToMs, runningLabel, applyPartyOrder, compactSlots, cycleActive, dragScrollSpeed, engagementAt, isStale, isVisible, moveInOrder, nextSlot, oldestFirst, parseFindQuery, pin, railGroups, railMatches, railOrder, reconcile, remainingSlots, removeSession, setActive, togglePin, unpin, visiblePanes, withCompanions, dropCompanionPins, type StageState } from '@core/stage'
import type { PaneGroup } from '@core/groups'

describe('visiblePanes - explicit state, never a cursor side effect', () => {
  it('is empty for an empty stage', () => {
    expect(visiblePanes(EMPTY_STAGE)).toEqual([])
  })

  it('leads with the active pane', () => {
    expect(visiblePanes({ active: 'a', pinned: ['b', 'c'] })).toEqual(['a', 'b', 'c'])
  })

  it('never shows the same session twice', () => {
    // The bug this guards: active also present in pinned rendering two panes.
    expect(visiblePanes({ active: 'a', pinned: ['a', 'b'] })).toEqual(['a', 'b'])
  })

  it('caps at four regardless of how many are pinned', () => {
    expect(visiblePanes({ active: 'a', pinned: ['b', 'c', 'd', 'e', 'f'] })).toHaveLength(MAX_VISIBLE)
  })

  it('reports membership and free slots consistently', () => {
    const s = { active: 'a', pinned: ['b'] }
    expect(isVisible(s, 'b')).toBe(true)
    expect(isVisible(s, 'z')).toBe(false)
    expect(remainingSlots(s)).toBe(2)
    expect(remainingSlots({ active: 'a', pinned: ['b', 'c', 'd'] })).toBe(0)
  })
})

describe('setActive', () => {
  it('brings a session to the stage', () => {
    expect(setActive(EMPTY_STAGE, 'a')).toEqual({ active: 'a', pinned: [] })
  })

  it('does NOT auto-pin the outgoing pane - staying visible is something you ask for', () => {
    expect(setActive({ active: 'a', pinned: [] }, 'b')).toEqual({ active: 'b', pinned: [] })
  })

  it('one already in sight only gets the keyboard: nothing leaves, and what is held stays held', () => {
    expect(setActive({ active: 'a', pinned: ['b', 'c'] }, 'b')).toEqual({ active: 'b', pinned: ['b', 'c'], beside: ['a'] })
  })
  it('the pane you are in, clicked again, stays held', () => {
    const s = { active: 'a', pinned: ['a'] }
    expect(setActive(s, 'a')).toBe(s)
  })

  it('ignores an empty id', () => {
    const s = { active: 'a', pinned: [] }
    expect(setActive(s, '')).toBe(s)
  })
})

describe('pin / unpin', () => {
  it('pins a session so it survives the stage moving on', () => {
    const s = pin({ active: 'a', pinned: [] }, 'b')
    expect(s.pinned).toEqual(['b'])
    expect(visiblePanes(setActive(s, 'c'))).toEqual(['c', 'b'])
  })

  it('is idempotent', () => {
    const s = { active: 'a', pinned: ['b'] }
    expect(pin(s, 'b')).toBe(s)
  })

  it('refuses once the stage is full', () => {
    const full = { active: 'a', pinned: ['b', 'c', 'd'] }
    expect(remainingSlots(full)).toBe(0)
    expect(pin(full, 'e')).toBe(full)
  })

  it('unpins and toggles', () => {
    expect(unpin({ active: 'a', pinned: ['b'] }, 'b').pinned).toEqual([])
    expect(togglePin({ active: 'a', pinned: [] }, 'b').pinned).toEqual(['b'])
    expect(togglePin({ active: 'a', pinned: ['b'] }, 'b').pinned).toEqual([])
  })

  it('ignores unpinning something that was not pinned', () => {
    const s = { active: 'a', pinned: ['b'] }
    expect(unpin(s, 'z')).toBe(s)
  })
})

describe('removeSession', () => {
  it('drops a pinned session', () => {
    expect(removeSession({ active: 'a', pinned: ['b', 'c'] }, 'b')).toEqual({ active: 'a', pinned: ['c'] })
  })

  it('promotes a pinned pane when the ACTIVE one dies, rather than going blank', () => {
    expect(removeSession({ active: 'a', pinned: ['b', 'c'] }, 'a')).toEqual({ active: 'b', pinned: ['c'] })
  })

  it('falls back to the party when nothing is pinned', () => {
    expect(removeSession({ active: 'a', pinned: [] }, 'a', 'z')).toEqual({ active: 'z', pinned: [] })
  })

  it('ends up empty when the last session goes', () => {
    expect(removeSession({ active: 'a', pinned: [] }, 'a')).toEqual({ active: null, pinned: [] })
  })
})

describe('reconcile - no ghost panes', () => {
  it('drops sessions that no longer exist', () => {
    expect(reconcile({ active: 'a', pinned: ['b', 'gone'] }, ['a', 'b'])).toEqual({ active: 'a', pinned: ['b'] })
  })

  it('re-seats the stage when the active session vanished', () => {
    expect(reconcile({ active: 'gone', pinned: ['b'] }, ['b', 'c'])).toEqual({ active: 'b', pinned: [] })
  })

  it('picks up the first party member when everything vanished', () => {
    expect(reconcile({ active: 'gone', pinned: [] }, ['x'])).toEqual({ active: 'x', pinned: [] })
  })

  it('empties cleanly when the party is empty', () => {
    expect(reconcile({ active: 'a', pinned: ['b'] }, [])).toEqual({ active: null, pinned: [] })
  })

  it('another pane closed: the active one stays held, and is drawn once', () => {
    const s = reconcile({ active: 'a', pinned: ['a', 'b'] }, ['a', 'b'])
    expect(s.pinned).toEqual(['a', 'b'])
    expect(visiblePanes(s)).toEqual(['a', 'b'])
  })
})

describe('cycleActive - the TAB binding', () => {
  const order = ['a', 'b', 'c']

  it('walks forward and wraps', () => {
    expect(cycleActive({ active: 'a', pinned: [] }, order).active).toBe('b')
    expect(cycleActive({ active: 'c', pinned: [] }, order).active).toBe('a')
  })

  it('walks backward and wraps', () => {
    expect(cycleActive({ active: 'a', pinned: [] }, order, -1).active).toBe('c')
  })

  it('starts at the top when nothing is active', () => {
    expect(cycleActive(EMPTY_STAGE, order).active).toBe('a')
  })

  it('does nothing with an empty party', () => {
    const s = { active: 'a', pinned: [] }
    expect(cycleActive(s, [])).toBe(s)
  })
})

/**
 * Hand-made party order (drag to reorder).
 *
 * The rule these lock down is the one the user asked for: order is theirs, it
 * never changes on its own, and no reorder may ever lose a running session.
 */
describe('moveInOrder', () => {
  it('moves a session down', () => {
    expect(moveInOrder(['a', 'b', 'c', 'd'], 'a', 2)).toEqual(['b', 'c', 'a', 'd'])
  })

  it('moves a session up', () => {
    expect(moveInOrder(['a', 'b', 'c', 'd'], 'd', 0)).toEqual(['d', 'a', 'b', 'c'])
  })

  it('returns the SAME array when nothing moves, so React can skip the render', () => {
    const ids = ['a', 'b', 'c']
    expect(moveInOrder(ids, 'b', 1)).toBe(ids)
    expect(moveInOrder(ids, 'nope', 0)).toBe(ids)
  })

  it('clamps an index off either end rather than dropping the session', () => {
    expect(moveInOrder(['a', 'b', 'c'], 'a', 99)).toEqual(['b', 'c', 'a'])
    expect(moveInOrder(['a', 'b', 'c'], 'c', -5)).toEqual(['c', 'a', 'b'])
  })

  it('never loses or duplicates a session, whatever it is asked', () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    for (const id of ids) {
      for (let to = -2; to < 8; to++) {
        const out = moveInOrder(ids, id, to)
        expect([...out].sort()).toEqual([...ids].sort())
      }
    }
  })
})

/**
 * Carrying a card to the edge of the rail scrolls it, so a drag can reach the
 * cards that are not on screen yet.
 */
describe('dragScrollSpeed', () => {
  // A rail whose cards show between y=100 (under the head) and y=900.
  const top = 100
  const bottom = 900
  const E = DRAG_SCROLL_EDGE_PX
  const MAX = DRAG_SCROLL_MAX_PX_S

  it('holds still away from both edges', () => {
    expect(dragScrollSpeed(500, top, bottom)).toBe(0)
    expect(dragScrollSpeed(bottom - E, top, bottom)).toBe(0)
    expect(dragScrollSpeed(top + E, top, bottom)).toBe(0)
  })

  it('scrolls down near the bottom and up near the top, faster the closer it gets', () => {
    const slow = dragScrollSpeed(bottom - E + 8, top, bottom)
    const fast = dragScrollSpeed(bottom - 4, top, bottom)
    expect(slow).toBeGreaterThan(0)
    expect(fast).toBeGreaterThan(slow)
    expect(dragScrollSpeed(top + 4, top, bottom)).toBeLessThan(0)
    expect(dragScrollSpeed(top + 4, top, bottom)).toBe(-dragScrollSpeed(bottom - 4, top, bottom))
  })

  it('is full speed past either edge - over the head, or below the rail', () => {
    expect(dragScrollSpeed(bottom + 40, top, bottom)).toBe(MAX)
    expect(dragScrollSpeed(bottom, top, bottom)).toBe(MAX)
    expect(dragScrollSpeed(top - 30, top, bottom)).toBe(-MAX)
  })

  it('keeps a still middle in a rail too short for two full bands', () => {
    expect(dragScrollSpeed(150, 100, 200)).toBe(0)
    expect(dragScrollSpeed(195, 100, 200)).toBeGreaterThan(0)
    expect(dragScrollSpeed(105, 100, 200)).toBeLessThan(0)
  })

  it('never scrolls a rail with no room to show anything', () => {
    expect(dragScrollSpeed(100, 100, 100)).toBe(0)
    expect(dragScrollSpeed(100, 100, 50)).toBe(0)
  })
})

describe('applyPartyOrder', () => {
  it('applies the order the user dragged', () => {
    expect(applyPartyOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b'])
  })

  it('keeps a session the renderer had not seen yet, at the end', () => {
    // A pane can be summoned between the drag starting and the drop landing;
    // a stale list must never drop it off the rail.
    expect(applyPartyOrder(['a', 'b', 'new'], ['b', 'a'])).toEqual(['b', 'a', 'new'])
  })

  it('ignores ids for sessions that have since exited', () => {
    expect(applyPartyOrder(['a', 'b'], ['gone', 'b', 'a'])).toEqual(['b', 'a'])
  })

  it('ignores a duplicate id instead of cloning the session', () => {
    expect(applyPartyOrder(['a', 'b'], ['a', 'a', 'b'])).toEqual(['a', 'b'])
  })

  it('leaves the party alone when the order is empty', () => {
    expect(applyPartyOrder(['a', 'b', 'c'], [])).toEqual(['a', 'b', 'c'])
  })

  it('preserves every live session under any input', () => {
    const live = ['a', 'b', 'c', 'd']
    const junk = [['d'], ['x', 'y'], [], ['c', 'c', 'a'], ['d', 'c', 'b', 'a']]
    for (const desired of junk) {
      expect([...applyPartyOrder(live, desired)].sort()).toEqual([...live].sort())
    }
  })
})

describe('railOrder', () => {
  const s = (slot: number, railPinned = false) => ({ id: `s${slot}`, slot, railPinned })

  it('lifts pinned sessions above unpinned ones', () => {
    const out = railOrder([s(1), s(2, true), s(3)])
    expect(out.map((x) => x.id)).toEqual(['s2', 's1', 's3'])
  })

  it('keeps the manual order INSIDE each block', () => {
    // Pinning does not scramble what you arranged; it only lifts a block.
    const out = railOrder([s(4, true), s(1), s(2, true), s(3)])
    expect(out.map((x) => x.id)).toEqual(['s2', 's4', 's1', 's3'])
  })

  it('is a plain slot sort when nothing is pinned', () => {
    expect(railOrder([s(3), s(1), s(2)]).map((x) => x.id)).toEqual(['s1', 's2', 's3'])
  })

  it('does not mutate its input', () => {
    const input = [s(2), s(1, true)]
    const copy = [...input]
    railOrder(input)
    expect(input).toEqual(copy)
  })

  it('never drops or duplicates a session', () => {
    const all = [s(1), s(2, true), s(3), s(4, true), s(5)]
    expect(railOrder(all).map((x) => x.id).sort()).toEqual(all.map((x) => x.id).sort())
  })
})

describe('applySetting', () => {
  it('changes exactly one setting', () => {
    const next = applySetting(DEFAULT_SETTINGS, 'animations', false)
    expect(next.animations).toBe(false)
    expect(next.bandMode).toBe(DEFAULT_SETTINGS.bandMode)
  })

  it('IGNORES an unknown key instead of inventing a setting', () => {
    // The renderer names the key, so a typo must not create a phantom setting
    // that persists to disk and is never read again.
    const next = applySetting(DEFAULT_SETTINGS, 'animationz', false)
    expect(next).toBe(DEFAULT_SETTINGS)
  })

  it('refuses a value of the wrong type', () => {
    expect(applySetting(DEFAULT_SETTINGS, 'animations', 'off').animations)
      .toBe(DEFAULT_SETTINGS.animations)
  })

  it('clamps the band cap to something the rail can survive', () => {
    expect(applySetting(DEFAULT_SETTINGS, 'mercBandCap', 0).mercBandCap).toBe(MIN_BAND_CAP)
    expect(applySetting(DEFAULT_SETTINGS, 'mercBandCap', 500).mercBandCap).toBe(MAX_BAND_CAP)
  })
})

describe('loadArgs - the model a new console runs', () => {
  it('adds nothing for AUTO', () => {
    // Writing today's default model name here would freeze this app's idea of
    // what Claude Code's default is, and that default is not ours to own.
    expect(loadArgs('auto')).toEqual([])
  })

  it('passes the flag for a named model', () => {
    expect(loadArgs('sonnet')).toEqual(['--model', 'sonnet'])
    expect(loadArgs('opus')).toEqual(['--model', 'opus'])
  })

  it('keeps a model core has never heard of', () => {
    // THE BUG THIS PINS: loadModel was a union of Anthropic names, so the
    // moment CONFIG started offering the selected AGENT's models, choosing one
    // of Codex's was silently reverted to AUTO. A picker whose choices do not
    // survive being chosen is worse than a picker with fewer choices.
    expect(cleanSettings({ loadModel: 'gpt-5-codex' }).loadModel).toBe('gpt-5-codex')
    expect(loadArgs('gpt-5-codex')).toEqual(['--model', 'gpt-5-codex'])
  })

  it('still rejects a shape that is not a model name', () => {
    // Core validates the SHAPE; the adapter decides the meaning.
    expect(cleanSettings({ loadModel: '' }).loadModel).toBe('auto')
    expect(cleanSettings({ loadModel: 7 }).loadModel).toBe('auto')
    expect(cleanSettings({ loadModel: null }).loadModel).toBe('auto')
  })
})


describe('pinned cartridges survive a restart', () => {
  it('keeps a list of paths and drops anything that is not one', () => {
    // PATHS, not slugs: the slug is a lossy encoding and two directories can
    // produce the same one, so a pin could follow the wrong project home.
    expect(cleanSettings({ pinnedProjects: ['/a', '/b'] }).pinnedProjects).toEqual(['/a', '/b'])
    expect(cleanSettings({ pinnedProjects: ['/a', 7, '', null] }).pinnedProjects).toEqual(['/a'])
    expect(cleanSettings({ pinnedProjects: 'nope' }).pinnedProjects).toEqual([])
    expect(DEFAULT_SETTINGS.pinnedProjects).toEqual([])
  })
})

describe('one control for which classes appear', () => {
  it('has no SUMMON AS row: the roster is the only place classes are chosen', () => {
    // It was two controls for one question - "always be a wizard" beside "never
    // draw me a ninja" - and the second is the general case of the first.
    expect(SETTING_SPECS.find((s) => s.key === 'summonClass' as never)).toBeUndefined()
    expect(SETTING_SPECS.find((s) => s.key === 'roster')).toBeDefined()
    expect('summonClass' in DEFAULT_SETTINGS).toBe(false)
  })

  it('keeps the roster row as a SCREEN, because eleven sprites is not a value', () => {
    expect(SETTING_SPECS.find((s) => s.key === 'roster')?.kind).toBe('screen')
  })
})

describe('a family may be told which classes it draws', () => {
  it('keeps only families and classes it recognises', () => {
    // Read straight into the thing that decides what a pane draws, so a name
    // nothing recognises would resolve to no sprite at all.
    const clean = cleanSettings({
      familyRoster: { opus: ['bard', 'nonsense'], nope: ['mage'], haiku: 'not-a-list' },
    }).familyRoster
    expect(clean).toEqual({ opus: ['bard'] })
  })

  it('defaults to nothing, which means every family keeps its own classes', () => {
    expect(DEFAULT_SETTINGS.familyRoster).toEqual({})
    expect(cleanSettings({}).familyRoster).toEqual({})
  })

  it('defaults to RANDOM, so a new board sees all eleven classes', () => {
    // CLASS = MODEL is a real signal on a board running several models and
    // nothing at all on one that does not - three bodies, for ever. The narrow
    // rule is still one click away; it is no longer what you get without asking.
    expect(DEFAULT_SETTINGS.classMode).toBe('roster')
    expect(cleanSettings({}).classMode).toBe('roster')
    expect(cleanSettings({ classMode: 'family' }).classMode).toBe('family')
    expect(cleanSettings({ classMode: 'nonsense' }).classMode).toBe('roster')
  })
})

/**
 * The rail's groups, and the rule that closes the pinned set.
 *
 * The rule is drawn from the pinned-to-unpinned TRANSITION rather than from a
 * count of pinned cards, and these are the three boards that distinguish the
 * two: nothing pinned, everything pinned, and the ordinary mix. A count would
 * draw a stray line on two of them.
 */
describe('railGroups - what the rail actually draws', () => {
  const agent = (id: string, railPinned = false) => ({ kind: 'agent' as const, id, railPinned })
  const shell = (id: string, railPinned = false) => ({ kind: 'shell' as const, id, railPinned })
  const kinds = (gs: Array<{ kind: string }>) => gs.map((g) => g.kind)

  it('draws NO rule when nothing is pinned - an unpinned board pays nothing for the feature', () => {
    const groups = railGroups([agent('a'), agent('b')])
    expect(kinds(groups)).toEqual(['agents'])
  })

  it('draws NO trailing rule when everything is pinned - a line under the last card separates nothing', () => {
    const groups = railGroups([agent('a', true), agent('b', true)])
    expect(kinds(groups)).toEqual(['agents'])
  })

  it('closes the pinned group at the first unpinned card', () => {
    const groups = railGroups([agent('a', true), agent('b', true), agent('c'), agent('d')])
    expect(kinds(groups)).toEqual(['agents', 'rule', 'agents'])
    // The pinned pair above the line, everything else below it.
    const ids = groups.map((g) => (g.kind === 'agents' ? g.items.map((x) => x.id) : g.kind))
    expect(ids).toEqual([['a', 'b'], 'rule', ['c', 'd']])
  })

  it('breaks the console run at a shell, so a summon bracket cannot span one', () => {
    const groups = railGroups([agent('a'), shell('t1'), agent('b')])
    expect(kinds(groups)).toEqual(['agents', 'shell', 'agents'])
  })

  it('puts the rule before a pinned shell gives way to an unpinned console', () => {
    // A shell can be pinned like anything else; the rule follows the flag, not the kind.
    const groups = railGroups([shell('t1', true), agent('a')])
    expect(kinds(groups)).toEqual(['shell', 'rule', 'agents'])
  })

  it('draws one rule only, however many groups follow it', () => {
    const groups = railGroups([agent('a', true), agent('b'), shell('t1'), agent('c')])
    expect(groups.filter((g) => g.kind === 'rule')).toHaveLength(1)
  })
})

describe('railMatches - the rail search box', () => {
  const card = ['fern-tidechart', 'fixing the render queue', 'claude', 'MAGE', 'WORKING']

  it('lets everything through an empty or blank query', () => {
    expect(railMatches('', card)).toBe(true)
    expect(railMatches('   ', card)).toBe(true)
  })

  it('matches a piece of any field, in any case', () => {
    expect(railMatches('TIDEC', card)).toBe(true)
    expect(railMatches('render', card)).toBe(true)
    expect(railMatches('mage', card)).toBe(true)
    expect(railMatches('teakettles', card)).toBe(false)
  })

  it('needs EVERY word, so typing more narrows and never widens', () => {
    expect(railMatches('fern working', card)).toBe(true)
    expect(railMatches('fern idle', card)).toBe(false)
  })

  it('lets the words land on different fields, in any order', () => {
    expect(railMatches('working claude fern', card)).toBe(true)
  })

  it('does not let one word span two fields', () => {
    // "claudemage" is not on the card; joining the fields would invent it.
    expect(railMatches('claudemage', card)).toBe(false)
  })

  it('skips missing fields rather than matching the word "null"', () => {
    expect(railMatches('null', ['fern', null, undefined])).toBe(false)
  })
})

/**
 * Seat assignment.
 *
 * The rule is "one past the highest", and these are the boards that tell it
 * apart from "one past the count" - which is what it used to be, and which put
 * a freshly loaded cartridge in the MIDDLE of the rail.
 */
describe('engagement - when you last spoke to a pane', () => {
  const H = 3_600_000, D = 24 * H
  const now = 1_000 * D
  const m = (id: string, lastPromptAt: number | null) => ({ id, lastPromptAt })
  const duo = { memberIds: ['dev', 'qa'] }

  it('prints the age in the smallest unit that is still one number', () => {
    expect(ageLabel(now - 30_000, now)).toBeNull()
    expect(ageLabel(now - 5 * 60_000, now)).toBe('5m')
    expect(ageLabel(now - 3 * H, now)).toBe('3h')
    expect(ageLabel(now - 26 * H, now)).toBe('1d')
    expect(ageLabel(now - 8 * D, now)).toBe('8d')
    expect(ageLabel(null, now)).toBeNull()
    expect(ageLabel(now + H, now)).toBeNull() // a clock from the future is "now"
  })

  it('a running age keeps the minutes past the first hour, so 1h58m is not "1h"', () => {
    const now = 1_700_000_000_000
    const M = 60_000, H = 60 * M, D = 24 * H
    expect(runningLabel(now - 30_000, now)).toBeNull()
    expect(runningLabel(now - 42 * M, now)).toBe('42m')
    expect(runningLabel(now - (H + 58 * M), now)).toBe('1h 58m')
    expect(runningLabel(now - 3 * H, now)).toBe('3h')
    expect(runningLabel(now - (2 * D + 5 * H + 7 * M), now)).toBe('2d 5h')
    expect(runningLabel(now - 2 * D, now)).toBe('2d')
    expect(runningLabel(null, now)).toBeNull()
    expect(runningLabel(now + H, now)).toBeNull()
  })

  it('a duo shares one clock: the newest prompt either half has had', () => {
    const members = [m('dev', now - 10 * D), m('qa', null), m('solo', now - 2 * D)]
    expect(engagementAt(members[0]!, members, [duo])).toBe(now - 10 * D)
    // The QA pane was never prompted directly; it is as old as its partner.
    expect(engagementAt(members[1]!, members, [duo])).toBe(now - 10 * D)
    expect(engagementAt(members[2]!, members, [duo])).toBe(now - 2 * D)
    // A later prompt to the QA side moves the pair.
    const later = [m('dev', now - 10 * D), m('qa', now - H)]
    expect(engagementAt(later[0]!, later, [duo])).toBe(now - H)
  })

  it('a pane with no record is unknown, never stale', () => {
    expect(isStale(null, now, daysToMs(7))).toBe(false)
    expect(isStale(now - 6 * D, now, daysToMs(7))).toBe(false)
    expect(isStale(now - 8 * D, now, daysToMs(7))).toBe(true)
  })

  it('reads the > operator out of the search box and leaves the words', () => {
    expect(parseFindQuery('fern >7d working')).toEqual({ words: 'fern working', olderThanMs: 7 * D })
    expect(parseFindQuery('>12H')).toEqual({ words: '', olderThanMs: 12 * H })
    expect(parseFindQuery('>30m')).toEqual({ words: '', olderThanMs: 30 * 60_000 })
    expect(parseFindQuery('fennel')).toEqual({ words: 'fennel', olderThanMs: null })
    // Not an operator: stays a word, so a typo cannot silently hide the rail.
    expect(parseFindQuery('>7')).toEqual({ words: '>7', olderThanMs: null })
    expect(parseFindQuery('>7d >2d').olderThanMs).toBe(2 * D)
  })

  it('the review order is oldest first, favorites and seats ignored, unknown last', () => {
    const items = [m('a', now - D), m('b', null), m('c', now - 20 * D), m('d', now - 9 * D)]
    expect(oldestFirst(items, (x) => x.lastPromptAt).map((x) => x.id)).toEqual(['c', 'd', 'a', 'b'])
    // Pure: the input is the saved order and it is not touched.
    expect(items.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('nextSlot - a new console always lands at the bottom', () => {
  it('starts at 1 on an empty board', () => {
    expect(nextSlot([])).toBe(1)
  })

  it('follows the last seat on a tidy board', () => {
    expect(nextSlot([1, 2, 3])).toBe(4)
  })

  it('CLEARS the highest seat when panes have been closed, not the count', () => {
    // The regression: nine panes seated up to eleven. Counting hands out ten,
    // which lands the new console above the pane already sitting on eleven.
    const taken = [3, 4, 5, 6, 7, 8, 9, 10, 11]
    expect(taken.length + 1).toBe(10) // what the old rule produced
    expect(nextSlot(taken)).toBe(12)
  })

  it('clears a duplicated seat too', () => {
    expect(nextSlot([9, 9, 10])).toBe(11)
  })

  it('is not confused by junk', () => {
    expect(nextSlot([1, Number.NaN, 2])).toBe(3)
  })
})

describe('compactSlots - closing the gaps without moving anything', () => {
  it('renumbers 1..n and keeps the order', () => {
    const out = compactSlots([
      { slot: 11, id: 'c' },
      { slot: 3, id: 'a' },
      { slot: 9, id: 'b' },
    ])
    expect(out.map((p) => [p.id, p.slot])).toEqual([['a', 1], ['b', 2], ['c', 3]])
  })

  it('separates two panes that claimed the same seat', () => {
    const out = compactSlots([{ slot: 9, id: 'a' }, { slot: 9, id: 'b' }])
    expect(out.map((p) => p.slot)).toEqual([1, 2])
  })

  it('does not mutate what it was given', () => {
    const input = [{ slot: 7, id: 'a' }]
    compactSlots(input)
    expect(input[0]!.slot).toBe(7)
  })
})

describe('withCompanions - a group that shares the stage is split only while one of it is active', () => {
  const duo: PaneGroup = { id: 'g', label: 'A', memberIds: ['dev', 'qa'], active: false, contestedExempt: ['qa'], sharesStage: true }
  const railOnly: PaneGroup = { id: 'r', label: 'R', memberIds: ['x', 'y'], active: false, contestedExempt: [] }

  it('shows the partner beside its active member, from either side', () => {
    expect(visiblePanes(withCompanions({ active: 'dev', pinned: [] }, [duo]))).toEqual(['dev', 'qa'])
    expect(visiblePanes(withCompanions({ active: 'qa', pinned: [] }, [duo]))).toEqual(['qa', 'dev'])
  })
  it('an unrelated pane shows alone, and returning brings the duo back', () => {
    let stage: StageState = { active: 'dev', pinned: [] }
    stage = setActive(stage, 'other')
    expect(visiblePanes(withCompanions(stage, [duo]))).toEqual(['other'])
    stage = setActive(stage, 'dev')
    expect(visiblePanes(withCompanions(stage, [duo]))).toEqual(['dev', 'qa'])
  })
  it('keeps your own splits after the partner', () => {
    expect(visiblePanes(withCompanions({ active: 'dev', pinned: ['z'] }, [duo]))).toEqual(['dev', 'qa', 'z'])
  })
  it('a rail-only group splits nothing', () => {
    const stage = { active: 'x', pinned: [] }
    expect(withCompanions(stage, [railOnly])).toBe(stage)
  })
})

describe('dropCompanionPins - a stored pin of a duo member is healed away', () => {
  const duo: PaneGroup = { id: 'g', label: 'A', memberIds: ['dev', 'qa'], active: false, contestedExempt: ['qa'], sharesStage: true }
  it('drops the partner a summon used to pin, keeps every other split', () => {
    expect(dropCompanionPins({ active: 'other', pinned: ['qa', 'z'] }, [duo])).toEqual({ active: 'other', pinned: ['z'] })
  })
  it('leaves a clean stage as it is', () => {
    const stage = { active: 'other', pinned: ['z'] }
    expect(dropCompanionPins(stage, [duo])).toBe(stage)
  })
})

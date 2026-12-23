/**
 * Spells - prompts you cast into a pane.
 *
 * The rules that matter are about what reaches a live terminal: a spell must not
 * be able to fire itself half-written, and a broken book must not leave the user
 * with a feature that silently does nothing.
 */

import { describe, it, expect } from 'vitest'
import { castPrompt, castText } from '@core/cast'
import { pressesReturn } from '@core/status'
import {
  DEFAULT_SPELLS,
  MAX_PROMPT,
  bySchool,
  cleanSpell,
  cleanSpells,
  filterSpells,
  cannotSave,
  missingStarters,
  toggleEquipped,
  type Spell,
} from '@core/spells'

const spell = (over: Partial<Spell> = {}): Spell => ({
  id: 's', name: 'TEST', school: 'ACT', detail: 'd', prompt: 'do the thing', submit: false, ...over,
})

describe('castPrompt and castText: what goes into the pane', () => {
  const claude = { agentId: 'claude', shell: false }
  const codex = { agentId: 'codex', shell: false }
  it('is the prompt as written: its line breaks and double spaces kept, nothing around it', () => {
    expect(castPrompt(spell({ prompt: '\n  one  two\r\n\n- three \n' }))).toBe('one  two\n\n- three')
    expect(castText(spell({ prompt: 'one\n\n- two' }), claude)).toBe('one\n\n- two')
  })
  it('never a Return, whatever the prompt or the spell says: main presses it, once the text is seen', () => {
    for (const pane of [claude, codex]) expect(pressesReturn(castText(spell({ prompt: 'a\rb\r\n', submit: true }), pane))).toBe(false)
  })
  it('Claude is typed to, a tab as four spaces (a tab would complete a name); Codex and a terminal get a paste', () => {
    expect(castText(spell({ prompt: 'a\tb' }), claude)).toBe('a    b')
    expect(castText(spell({ prompt: 'a\tb\nc' }), codex)).toBe('\u001b[200~a\tb\rc\u001b[201~')
    expect(castText(spell({ prompt: 'a' }), { agentId: 'claude', shell: true })).toBe('\u001b[200~a\u001b[201~')
  })
  it('a long prompt goes into Claude as one paste: typed, it was cut in two', () => {
    const long = `${'fern '.repeat(300)}\nmoss`
    expect(castText(spell({ prompt: long }), claude)).toBe(`\u001b[200~${long.replace('\n', '\r')}\u001b[201~`)
  })
  it('a prompt cannot carry keys: no escape sequence survives, so none can end the paste', () => {
    const out = castText(spell({ prompt: 'a\u001b[201~\u0003\rrm -r fern\r' }), codex)
    expect(out.match(/\u001b/g)).toHaveLength(2)
    expect(out).not.toContain('\u0003')
  })
})

describe('cleanSpell', () => {
  it('refuses a spell that could not cast anything', () => {
    expect(cleanSpell({ id: 'a', name: 'A' })).toBeNull()          // no prompt
    expect(cleanSpell({ id: 'a', prompt: 'x' })).toBeNull()        // no name
    expect(cleanSpell({ name: 'A', prompt: 'x' })).toBeNull()      // no id
    expect(cleanSpell({ id: 'a', name: 'A', prompt: '   ' })).toBeNull()
    expect(cleanSpell(null)).toBeNull()
    expect(cleanSpell('spell')).toBeNull()
  })

  it('shouts the name, because that is what you scan the list for', () => {
    expect(cleanSpell({ id: 'a', name: 'review', prompt: 'x' })?.name).toBe('REVIEW')
  })

  it('falls back to a real school rather than inventing one', () => {
    expect(cleanSpell({ id: 'a', name: 'A', prompt: 'x', school: 'CHAOS' })?.school).toBe('ACT')
  })

  it('treats submit as strictly boolean - a truthy string must not arm it', () => {
    // "yes" arming a spell that sends itself is the difference between a paste
    // and an unrequested turn.
    expect(cleanSpell({ id: 'a', name: 'A', prompt: 'x', submit: 'yes' })?.submit).toBe(false)
    expect(cleanSpell({ id: 'a', name: 'A', prompt: 'x', submit: 1 })?.submit).toBe(false)
    expect(cleanSpell({ id: 'a', name: 'A', prompt: 'x', submit: true })?.submit).toBe(true)
  })

  it('caps a prompt rather than letting an enormous one reach the PTY', () => {
    const huge = 'x'.repeat(MAX_PROMPT + 500)
    expect(cleanSpell({ id: 'a', name: 'A', prompt: huge })?.prompt.length).toBe(MAX_PROMPT)
  })
})

describe('cleanSpells', () => {
  it('drops unusable entries but keeps the rest', () => {
    const out = cleanSpells([spell({ id: 'a' }), { id: 'b', name: 'B' }, spell({ id: 'c' })])
    expect(out.map((s) => s.id)).toEqual(['a', 'c'])
  })

  it('dedupes by id', () => {
    expect(cleanSpells([spell({ id: 'a' }), spell({ id: 'a', name: 'OTHER' })])).toHaveLength(1)
  })

  it('a missing or broken file still gets the starters', () => {
    expect(cleanSpells(undefined)).toEqual(DEFAULT_SPELLS)
    expect(cleanSpells('nonsense')).toEqual(DEFAULT_SPELLS)
    expect(cleanSpells([{ bad: true }])).toEqual(DEFAULT_SPELLS)
  })
  it('a book emptied on purpose stays empty', () => {
    expect(cleanSpells([])).toEqual([])
  })

  it('every shipped spell survives its own cleaner', () => {
    expect(cleanSpells(DEFAULT_SPELLS)).toEqual(DEFAULT_SPELLS)
  })
})

describe('toggleEquipped on a full bar', () => {
  it('takes the slot you choose: the other five keep their keys, and two in a row do not replace each other', () => {
    const bar = ['a', 'b', 'c', 'd', 'e', 'f']
    const one = toggleEquipped(bar, 'x', 2)
    expect(one).toEqual(['a', 'b', 'x', 'd', 'e', 'f'])
    expect(toggleEquipped(one, 'y', 5)).toEqual(['a', 'b', 'x', 'd', 'e', 'y'])
  })
  it('changes nothing until a slot is chosen, or for one that is not there', () => {
    const bar = ['a', 'b', 'c', 'd', 'e', 'f']
    expect(toggleEquipped(bar, 'x')).toEqual(bar)
    expect(toggleEquipped(bar, 'x', 6)).toEqual(bar)
  })
  it('with room, or already on it, no slot is asked for', () => {
    expect(toggleEquipped(['a', 'b'], 'x')).toEqual(['a', 'b', 'x'])
    expect(toggleEquipped(['a', 'b', 'c', 'd', 'e', 'f'], 'c')).toEqual(['a', 'b', 'd', 'e', 'f'])
  })
})

describe('filterSpells', () => {
  const book = [
    spell({ id: '1', name: 'REVIEW', detail: 'look at the diff', prompt: 'x' }),
    spell({ id: '2', name: 'TEST', detail: 'cover the review path', prompt: 'x' }),
  ]

  it('ranks a NAME hit above a description hit', () => {
    expect(filterSpells(book, 'review').map((s) => s.id)).toEqual(['1', '2'])
  })

  it('returns the whole book for an empty query', () => {
    expect(filterSpells(book, '   ')).toHaveLength(2)
  })

  it('is case-insensitive', () => {
    expect(filterSpells(book, 'ReViEw')).toHaveLength(2)
  })

  it('finds nothing when nothing matches, rather than everything', () => {
    expect(filterSpells(book, 'zzz')).toEqual([])
  })
})

describe('bySchool', () => {
  it('groups in a fixed order and omits empty schools', () => {
    const out = bySchool([spell({ id: 'a', school: 'ACT' }), spell({ id: 'b', school: 'INSPECT' })])
    expect(out.map((g) => g.school)).toEqual(['INSPECT', 'ACT'])
  })

  it('keeps every spell exactly once', () => {
    const flat = bySchool(DEFAULT_SPELLS).flatMap((g) => g.spells)
    expect(flat).toHaveLength(DEFAULT_SPELLS.length)
  })
})

describe('starters that were deleted', () => {
  it('only the missing ones come back, and none under a name that is taken', () => {
    expect(missingStarters(DEFAULT_SPELLS)).toEqual([])
    const without = DEFAULT_SPELLS.filter((x) => x.id !== 'why' && x.id !== 'plan')
    expect(missingStarters(without).map((x) => x.id)).toEqual(['plan', 'why'])
    expect(missingStarters([...without, spell({ id: 'mine', name: 'why' })]).map((x) => x.id)).toEqual(['plan'])
    // One you rewrote is still in the book: it is not put back over yours.
    expect(missingStarters(DEFAULT_SPELLS.map((x) => (x.id === 'why' ? { ...x, name: 'BECAUSE', prompt: 'mine' } : x)))).toEqual([])
    expect(missingStarters([])).toHaveLength(DEFAULT_SPELLS.length)
  })
})

describe('what cannot be saved says why', () => {
  it('no name, no prompt, or a name another spell has', () => {
    const book = [spell({ id: 'a', name: 'FERNS' })]
    expect(cannotSave(book, spell({ id: 'b', name: ' ' }))).toBe('A spell needs a name.')
    expect(cannotSave(book, spell({ id: 'b', name: 'MOSS', prompt: ' \n' }))).toBe('A spell needs a prompt.')
    expect(cannotSave(book, spell({ id: 'b', name: ' ferns ' }))).toBe('There is already a spell named FERNS.')
    expect(cannotSave(book, spell({ id: 'a', name: 'FERNS' }))).toBeNull()
  })
})

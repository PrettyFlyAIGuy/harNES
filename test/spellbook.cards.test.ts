/**
 * THE SPELLBOOK AS CARDS: every spell is a card with its prompt
 * on it, a click selects it, Enter casts, ⌘E edits, ⌘B puts it on or takes it off
 * the bar, and the arrows walk a two-column grid.
 */
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SPELLS, DEFAULT_EQUIPPED, EQUIP_SLOTS, barLabel, bookKey, gridMove } from '@core/spells'
import { goesOnHeld } from '@core/boardKeys'
import { BOOK_HINTS, EDIT_HINTS, SpellBook, blankSpell, draftChanged } from '../src/renderer/components/SpellBook'

const book = (over: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(SpellBook, {
    spells: DEFAULT_SPELLS, equipped: DEFAULT_EQUIPPED, target: 'P1 EMBERLY',
    onCast: async () => ({ ok: true as const, sent: false }), onSetSpells: () => {}, onSetEquipped: () => {}, onClose: () => {}, ...over,
  }))

describe('gridMove: two columns, no wrapping', () => {
  // 8 cards:  0 1 / 2 3 / 4 5 / 6 7
  it('← → stay in the row and stop at its ends', () => {
    expect(gridMove(0, 'right', 8)).toBe(1)
    expect(gridMove(1, 'right', 8)).toBe(1)
    expect(gridMove(1, 'left', 8)).toBe(0)
    expect(gridMove(0, 'left', 8)).toBe(0)
    expect(gridMove(2, 'left', 8)).toBe(2)
  })
  it('↑ ↓ stay in the column and stop at the top and bottom', () => {
    expect(gridMove(0, 'down', 8)).toBe(2)
    expect(gridMove(3, 'down', 8)).toBe(5)
    expect(gridMove(7, 'down', 8)).toBe(7)
    expect(gridMove(1, 'up', 8)).toBe(1)
    expect(gridMove(5, 'up', 8)).toBe(3)
  })
  it('a short last row: ↓ from either column lands on its one card; → past it does nothing', () => {
    // 7 cards: 0 1 / 2 3 / 4 5 / 6
    expect(gridMove(4, 'down', 7)).toBe(6)
    expect(gridMove(5, 'down', 7)).toBe(6)
    expect(gridMove(6, 'right', 7)).toBe(6)
    expect(gridMove(6, 'up', 7)).toBe(4)
  })
  it('empty and one-card books, and a cursor past the end, are safe', () => {
    expect(gridMove(0, 'down', 0)).toBe(0)
    expect(gridMove(0, 'right', 1)).toBe(0)
    expect(gridMove(0, 'down', 1)).toBe(0)
    expect(gridMove(9, 'up', 8)).toBe(5)
  })
})

describe('bookKey: what each key does in the card view', () => {
  it('Enter casts, from a card, the frame and the filter; Space on a card only selects', () => {
    for (const f of ['card', 'none', 'filter'] as const) expect(bookKey({ key: 'Enter' }, f)).toEqual({ kind: 'cast' })
    expect(bookKey({ key: ' ' }, 'card')).toEqual({ kind: 'select' })
  })
  it('a key held down does its work once: no second cast, no bar flickering; arrows and typing do repeat', () => {
    for (const f of ['card', 'none', 'filter', 'button'] as const) expect(bookKey({ key: 'Enter', repeat: true }, f)).toEqual({ kind: 'held' })
    expect(bookKey({ key: 'Enter', metaKey: true, repeat: true }, 'card')).toEqual({ kind: 'held' })
    expect(bookKey({ key: 'b', metaKey: true, repeat: true }, 'card')).toEqual({ kind: 'held' })
    expect(bookKey({ key: 'ArrowDown', repeat: true }, 'card')).toEqual({ kind: 'move', dir: 'down' })
    expect(bookKey({ key: 'r', repeat: true }, 'filter')).toBeNull()
  })
  it('⌘1 held casts once', () => {
    expect(goesOnHeld('cast')).toBe(false)
  })
  it('Space in the filter is a space', () => {
    expect(bookKey({ key: ' ' }, 'filter')).toBeNull()
  })
  it('⌘E edits, ⌘B toggles the bar, ⌘↵ casts - from anywhere in the view, Ctrl too', () => {
    for (const f of ['card', 'filter', 'button', 'none'] as const) {
      expect(bookKey({ key: 'e', metaKey: true }, f)).toEqual({ kind: 'edit' })
      expect(bookKey({ key: 'b', metaKey: true }, f)).toEqual({ kind: 'bar' })
      expect(bookKey({ key: 'B', ctrlKey: true }, f)).toBeNull()
      expect(bookKey({ key: 'Enter', metaKey: true }, f)).toEqual({ kind: 'cast' })
    }
  })
  it('Enter no longer puts a spell on the bar', () => {
    expect(bookKey({ key: 'Enter' }, 'card')).not.toEqual({ kind: 'bar' })
  })
  it('a plain button (… or a menu item) keeps Enter and Space for its own click', () => {
    expect(bookKey({ key: 'Enter' }, 'button')).toBeNull()
    expect(bookKey({ key: ' ' }, 'button')).toBeNull()
  })
  it('the four arrows move on a card; in the filter ↑ ↓ go to the cards and ← → stay the caret\'s', () => {
    expect(bookKey({ key: 'ArrowLeft' }, 'card')).toEqual({ kind: 'move', dir: 'left' })
    expect(bookKey({ key: 'ArrowRight' }, 'none')).toEqual({ kind: 'move', dir: 'right' })
    expect(bookKey({ key: 'ArrowDown' }, 'filter')).toEqual({ kind: 'move', dir: 'down' })
    expect(bookKey({ key: 'ArrowUp' }, 'card')).toEqual({ kind: 'move', dir: 'up' })
    expect(bookKey({ key: 'ArrowLeft' }, 'filter')).toBeNull()
    expect(bookKey({ key: 'ArrowRight' }, 'filter')).toBeNull()
  })
  it('Esc closes from anywhere; other chords and letters pass through', () => {
    expect(bookKey({ key: 'Escape' }, 'filter')).toEqual({ kind: 'close' })
    expect(bookKey({ key: 'k', metaKey: true }, 'card')).toBeNull()
    expect(bookKey({ key: 'a' }, 'button')).toBeNull()
    expect(bookKey({ key: 'Enter', altKey: true }, 'card')).toBeNull()
  })
})

describe('typing filters at once', () => {
  it('a character goes to the filter from a card or the frame, in any script; a chord, Space or a named key does not', () => {
    expect(bookKey({ key: 'r' }, 'card')).toEqual({ kind: 'type', text: 'r' })
    expect(bookKey({ key: 'é' }, 'none')).toEqual({ kind: 'type', text: 'é' })
    expect(bookKey({ key: 'r' }, 'filter')).toBeNull()
    expect(bookKey({ key: 'Tab' }, 'card')).toBeNull()
    expect(bookKey({ key: 'k', metaKey: true }, 'card')).toBeNull()
  })
})

describe('what was written is not lost', () => {
  it('any field changed counts; opening and closing does not', () => {
    const s = DEFAULT_SPELLS[0]!
    expect(draftChanged(s, { ...s })).toBe(false)
    for (const o of [{ name: 'X' }, { prompt: 'x' }, { detail: 'x' }, { school: 'ACT' as const }, { submit: true }]) expect(draftChanged(s, { ...s, ...o })).toBe(true)
  })
  it('the app closes the book in one place, which asks the book first', () => {
    const app = readFileSync('src/renderer/App.tsx', 'utf8')
    // Its own close (onClose, already asked) and closeBook: no other way out may skip the question.
    // And a book that failed (components/Part), which has nobody left to ask.
    expect(app.match(/setBook\(false\)/g)).toHaveLength(3)
    expect(app).toContain('onStopped={() => { leaveBook.current = null; setBook(false) }}')
    expect(app).toMatch(/covering === 'book'\) closeBook\(\)/)
  })
})

describe('barLabel', () => {
  it('says TAKE OFF BAR for an equipped spell and PUT ON BAR with room', () => {
    expect(barLabel(['review'], 'review')).toBe('TAKE OFF BAR')
    expect(barLabel(['review'], 'why')).toBe('PUT ON BAR')
  })
  it('on a full bar, promises a choice', () => {
    expect(DEFAULT_EQUIPPED.length).toBe(EQUIP_SLOTS)
    expect(barLabel(DEFAULT_EQUIPPED, 'why')).toBe('PUT ON BAR…')
  })
})

describe('the card view, rendered', () => {
  const html = book()
  const view = html.split('book-edit')[0]!
  it('one card per spell, each with its prompt on it', () => {
    expect(view.match(/class="spell-card[ "]/g)?.length).toBe(DEFAULT_SPELLS.length)
    for (const s of DEFAULT_SPELLS) expect(view).toContain(s.prompt)
  })
  it('the first card is the cursor, and no card draws an arrow', () => {
    expect(view.match(/class="spell-card on"/g)?.length).toBe(1)
    expect(view).not.toContain('▶')
  })
  it('cards run in school order, INSPECT first', () => {
    const schools = [...view.matchAll(/class="school-k silk">([A-Z]+)</g)].map((m) => m[1])
    expect(schools).toEqual(['INSPECT', 'INSPECT', 'INSPECT', 'GUARD', 'GUARD', 'GUARD', 'ACT', 'ACT'])
  })
  it('bar slots and SENDS are on the cards, and every card has its … button', () => {
    expect(view).toContain('⌘1')
    expect(view).toContain('SENDS')
    expect(view.match(/aria-label="Actions for /g)?.length).toBe(DEFAULT_SPELLS.length)
  })
  it('says where a cast goes, or what to do when it can go nowhere, and the bar count', () => {
    expect(view).toContain('CAST INTO</span> P1 EMBERLY')
    expect(view).toContain('BAR</span> 6/6')
    expect(book({ target: null }).split('book-edit')[0]).toContain('Select an agent pane to cast.')
  })
  it('the footer names the selected spell and leads with CAST; EDIT and its place on the bar follow', () => {
    const foot = view.slice(view.indexOf('book-acts'))
    expect(foot).toContain('class="book-target silk">REVIEW<')
    expect(foot).toMatch(/class="railbtn primary"[^>]*>CAST<.*>EDIT<.*>TAKE OFF BAR</)
    expect(foot.match(/railbtn primary/g)).toHaveLength(1)
  })
  it('one that sends says SENDS on its card and beside CAST; one that only types does not', () => {
    const sends = book({ spells: DEFAULT_SPELLS.filter((x) => x.submit) }).split('book-edit')[0]!
    expect(sends.slice(sends.indexOf('book-acts'))).toMatch(/SENDS<.*>CAST</)
    expect(view.slice(view.indexOf('book-acts'))).not.toContain('SENDS')
    // And on the bar: the word, not only its colour.
    expect(readFileSync('src/renderer/App.tsx', 'utf8')).toContain('{sp.submit && <span className="spell-send">SENDS</span>}')
  })
  it('a deleted starter can be brought back, by name; with none missing nothing is offered', () => {
    expect(view).not.toContain('RESTORE STARTERS')
    expect(book({ spells: DEFAULT_SPELLS.filter((x) => x.id !== 'why') })).toMatch(/RESTORE STARTERS.*Adds back WHY\./)
  })
  it('says what it is for, and that the bar can be rearranged', () => {
    expect(view).toContain('Saved prompts for any agent.')
    expect(view).toContain('Drag spells on the bar to reorder them.')
  })
  it('the key hints are the new ones', () => {
    expect(BOOK_HINTS.map(([k, w]) => `${k} ${w}`)).toEqual(['↑↓←→ MOVE', 'ENTER CAST', '⌘E EDIT', '⌘B BAR', 'ESC CLOSE'])
    expect(EDIT_HINTS.map(([k, w]) => `${k} ${w}`)).toEqual(['TAB FIELD', '←→ SCHOOL', 'SPACE TICK', 'ESC BACK'])
    expect(view).not.toContain('PUT ON BAR</span>') // the old ENTER PUT ON BAR hint
  })
  it('CAST is disabled with no agent pane, and says why', () => {
    expect(book({ target: null })).toMatch(/disabled=""[^>]*title="Select an agent pane to cast."[^>]*>CAST</)
  })
  it('an emptied book says how to begin; its bar has nothing on it', () => {
    const none = book({ spells: [] }).split('book-edit')[0]!
    expect(none).toContain('NO SPELLS. PRESS NEW TO WRITE ONE.')
    expect(none).toContain('BAR</span> 0/6')
  })
  it('Tab reaches the … of the card you are on, and no other', () => {
    expect([...view.matchAll(/class="spell-more"[^>]*?tabindex="(-?\d)"|tabindex="(-?\d)"[^>]*?class="spell-more"/gi)].map((m) => m[1] ?? m[2]).filter((x) => x === '0')).toHaveLength(1)
  })
})

describe('NEW', () => {
  it('starts empty, in ACT as it always has, not sending', () => {
    expect(blankSpell('x')).toEqual({ id: 'x', name: '', school: 'ACT', detail: '', prompt: '', submit: false })
  })
})

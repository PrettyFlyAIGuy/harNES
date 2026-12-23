/** Of several notes one is shown, and none is lost behind another (components/DropNote). */
import { expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DropNotes, noteShown, type DropSay } from '../src/renderer/components/DropNote'

const wait = (pane: string, n: number): DropSay => ({ pane, n, say: `${pane} waits`, ask: 'wait' })
const said = (pane: string, n: number): DropSay => ({ pane, n, say: `${pane} said` })
const draw = (notes: DropSay[], active: string | null = null) => renderToStaticMarkup(createElement(DropNotes, { notes, active, onAnswer: () => {}, onGone: () => {} }))

it('what goes by itself stands first, then the pane on the stage, then the oldest', () => {
  expect(noteShown([], null)).toBe(null)
  expect(noteShown([wait('a', 1), wait('b', 2)], null)?.pane).toBe('a')
  expect(noteShown([wait('a', 1), wait('b', 2)], 'b')?.pane).toBe('b')
  expect(noteShown([wait('a', 1), said('', 2), wait('b', 3)], 'b')?.pane).toBe('')
})
it('one line, however many there are, and it says how many', () => {
  expect(draw([])).toBe('')
  const html = draw([wait('a', 1), wait('b', 2)], 'b')
  expect(html.match(/drop-line-say/g)).toHaveLength(1)
  expect(html).toContain('b waits')
  expect(html).toContain('1 OF 2')
  expect(html).toContain("DON&#x27;T ADD")
  expect(draw([wait('a', 1)])).not.toContain('OF')
})

/** A plain click on the card of the pane already on the stage gives that pane the keyboard, and nothing else does (PartyRail givesPaneKeys). */
import { expect, it } from 'vitest'
import { givesPaneKeys } from '../src/renderer/components/PartyRail'

type On = { button?: number; detail?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; inner?: boolean; name?: boolean; picked?: boolean; words?: boolean }
const click = (o: On = {}) => {
  const card = {}
  const target = { closest: (s: string) => (s === '.pcard-name' ? (o.name ? {} : null) : o.inner ? {} : card) }
  const doc = { querySelector: (s: string) => (s === '.cg-selbar' && o.picked ? {} : null), getSelection: () => ({ isCollapsed: !o.words, containsNode: () => !!o.words }) }
  return givesPaneKeys({ button: 0, detail: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...o, target, currentTarget: card } as never, doc as never)
}

it('a plain click, once or twice, anywhere on it', () => {
  expect(click()).toBe(true)
  expect(click({ detail: 2 })).toBe(true)
  expect(click({ name: true })).toBe(true)
  // A double click picks a word that nobody asked for.
  expect(click({ detail: 2, words: true })).toBe(true)
})
it('not with a key held, not by key, not while cards are picked: ESC is the rail\'s then, and never the agent\'s', () => {
  for (const k of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const) expect(click({ [k]: true }), k).toBe(false)
  expect(click({ detail: 0 })).toBe(false)
  expect(click({ picked: true })).toBe(false)
})
it('not on a button or field in it, the name\'s double click, or words dragged over', () => {
  expect(click({ inner: true })).toBe(false)
  expect(click({ name: true, detail: 2 })).toBe(false)
  expect(click({ words: true })).toBe(false)
})

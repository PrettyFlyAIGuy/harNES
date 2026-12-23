/** What is typed while a pane opens is kept for it, in order, and never sent (renderer/keyboard Held). */
import { expect, it } from 'vitest'
import { Held } from '../src/renderer/keyboard'

const key = (k: string, m: Partial<Record<'metaKey' | 'ctrlKey' | 'isComposing', boolean>> = {}, type = 'keydown') => ({ type, key: k, metaKey: false, ctrlKey: false, isComposing: false, ...m }) as KeyboardEvent
const press = (h: Held, keys: string[]) => keys.map((k) => h.takes(key(k)))

it('nothing is kept while no pane opens', () => {
  const h = new Held()
  expect(press(h, ['a', 'Enter'])).toEqual([false, false])
  expect(h.give()).toBe('')
})
it('letters are kept in order, a mistake can be taken back, and ENTER sends nothing', () => {
  const h = new Held()
  h.begin()
  expect(press(h, ['f', 'e', 'r', 'm', 'Backspace', 'n', ' ', 'é', 'Enter', 'Escape', 'ArrowUp']).every(Boolean)).toBe(true)
  h.add('and moss')
  expect(h.end()).toBe(true)
  expect(h.give()).toBe('fern éand moss')
  expect(h.on).toBe(false)
})
it('chords and keys that only start a letter go on: another pane can be opened, FIND too', () => {
  const h = new Held()
  h.begin()
  expect(h.takes(key('n', { metaKey: true }))).toBe(false)
  expect(h.takes(key('Shift'))).toBe(false)
  expect(h.takes(key('Dead'))).toBe(false)
  expect(h.takes(key('k', { isComposing: true }))).toBe(false)
  expect(h.takes(key('a', {}, 'keyup'))).toBe(false)
})
it('several panes opening: it is the last one\'s, once all are open', () => {
  const h = new Held()
  h.begin(); h.begin()
  press(h, ['a'])
  expect(h.end()).toBe(false)
  expect(h.busy).toBe(true)
  press(h, ['b'])
  expect(h.end()).toBe(true)
  expect(h.busy).toBe(false)
  expect(h.give()).toBe('ab')
})

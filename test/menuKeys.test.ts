/**
 * THE KEYS OF A MENU WINDOW (core/menuKeys), as CONFIG and SPELLS use them.
 * The windows themselves are driven in the real app by the smoke (plain board).
 */
import { focusKind, menuKey, wrap, type MenuFocus } from '@core/menuKeys'
import { listStep } from '../src/renderer/components/menuFrame'

const k = (key: string, focus: MenuFocus, tabs = true) => menuKey({ key }, focus, { tabs })

describe('a console menu', () => {
  it('↑ ↓ move between rows; ← → change the row; Enter and Space activate it', () => {
    expect(k('ArrowDown', 'row')).toEqual({ kind: 'move', by: 1 })
    expect(k('ArrowUp', 'row')).toEqual({ kind: 'move', by: -1 })
    expect(k('ArrowRight', 'row')).toEqual({ kind: 'change', by: 1 })
    expect(k('ArrowLeft', 'row')).toEqual({ kind: 'change', by: -1 })
    expect(k('Enter', 'row')).toEqual({ kind: 'activate' })
    expect(k(' ', 'row')).toEqual({ kind: 'activate' })
  })
  it('← → on a row never switch tabs', () => {
    expect(k('ArrowRight', 'row')!.kind).not.toBe('tab')
  })
  it('← → switch tabs from the tab strip and from no row; Home End go to the ends; ↓ goes into the rows', () => {
    expect(k('ArrowRight', 'tabs')).toEqual({ kind: 'tab', by: 1 })
    expect(k('ArrowLeft', 'none')).toEqual({ kind: 'tab', by: -1 })
    expect(k('Home', 'tabs')).toEqual({ kind: 'tabTo', at: 'first' })
    expect(k('End', 'tabs')).toEqual({ kind: 'tabTo', at: 'last' })
    expect(k('ArrowDown', 'tabs')).toEqual({ kind: 'enter' })
    expect(k('ArrowUp', 'none')).toEqual({ kind: 'enter' })
  })
  it('[ ] switch tabs from anywhere but a text field', () => {
    for (const f of ['row', 'none', 'tabs', 'slider', 'select'] as const) expect(k(']', f)).toEqual({ kind: 'tab', by: 1 })
    expect(k('[', 'text')).toBeNull()
    expect(k('[', 'multiline')).toBeNull()
  })
  it('a text field, a textarea, a slider and a select keep their own arrows', () => {
    for (const f of ['text', 'multiline', 'slider', 'select'] as const) {
      expect(k('ArrowLeft', f)).toBeNull()
      expect(k('ArrowRight', f)).toBeNull()
    }
    expect(k('ArrowUp', 'multiline')).toBeNull()
    expect(k('ArrowDown', 'slider')).toBeNull()
    // A single line has no up or down: those still move between rows.
    expect(k('ArrowDown', 'text')).toEqual({ kind: 'move', by: 1 })
  })
  it('Esc backs out everywhere; chords are never the menu\'s', () => {
    for (const f of ['row', 'none', 'tabs', 'text', 'multiline'] as const) expect(k('Escape', f)).toEqual({ kind: 'back' })
    expect(menuKey({ key: 'ArrowRight', metaKey: true }, 'row')).toBeNull()
  })
  it('a window with no tabs (SPELLS) leaves ← → alone off the rows', () => {
    expect(k('ArrowRight', 'none', false)).toBeNull()
    expect(k(']', 'row', false)).toBeNull()
  })
})

describe('where the focus is', () => {
  const el = (tagName: string, attrs: Record<string, string> = {}, inRow = false) => ({
    tagName, getAttribute: (n: string) => attrs[n] ?? null, closest: (s: string) => (s === '[data-menu-row]' && inRow ? {} : null),
  })
  it('reads the element', () => {
    expect(focusKind(el('INPUT'))).toBe('text')
    expect(focusKind(el('INPUT', { type: 'number' }))).toBe('text')
    expect(focusKind(el('INPUT', { type: 'range' }))).toBe('slider')
    expect(focusKind(el('INPUT', { type: 'checkbox' }))).toBe('row')
    expect(focusKind(el('TEXTAREA'))).toBe('multiline')
    expect(focusKind(el('SELECT'))).toBe('select')
    expect(focusKind(el('BUTTON', { role: 'tab' }))).toBe('tabs')
    expect(focusKind(el('BUTTON', {}, true))).toBe('row')
    expect(focusKind(el('DIV', { 'data-arrows': '' }))).toBe('slider')
    expect(focusKind(el('DIV'))).toBe('none')
    expect(focusKind(null)).toBe('none')
  })
  it('wraps at the ends', () => {
    expect(wrap(0, -1, 6)).toBe(5)
    expect(wrap(5, 1, 6)).toBe(0)
    expect(wrap(0, 1, 0)).toBe(0)
  })
})

describe('a short menu (GROUPS, VIEW, the ▾ pane menu)', () => {
  it('↑ ↓ wrap, Home and End go to the ends, anything else is left alone', () => {
    expect([listStep('ArrowDown', -1, 4), listStep('ArrowDown', 3, 4), listStep('ArrowUp', 0, 4), listStep('ArrowUp', -1, 4)]).toEqual([0, 0, 3, 3])
    expect([listStep('Home', 2, 4), listStep('End', 0, 4)]).toEqual([0, 3])
    expect([listStep('ArrowLeft', 1, 4), listStep('Enter', 1, 4), listStep('ArrowDown', 0, 0)]).toEqual([null, null, null])
  })
})

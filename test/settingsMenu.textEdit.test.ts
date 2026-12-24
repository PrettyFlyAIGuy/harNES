/**
 * AN OPEN TEXT FIELD IN CONFIG HOLDS THE WINDOW until Enter or Esc.
 * Typing CLAUDE START, the mouse drifting onto another row used
 * to move the cursor, pull the focus off the field and throw the text away.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { menuKey, type MenuAction } from '@core/menuKeys'
import { DEFAULT_SETTINGS, settingSpecs, settingValue } from '@core/settings'
import { FEATURE_SETTINGS } from '../src/features/data'
import { badCommand, keyWhileEditing, pressWhileEditing, textOnClose, wholeFlags } from '../src/renderer/components/SettingsMenu'

/** A stand-in DOM element: what it is inside, and its classes. */
const el = (inside: string[], classes: string[] = []) => ({
  closest: (sel: string) => (inside.includes(sel) ? {} : null),
  classList: { contains: (c: string) => classes.includes(c) },
})

describe('CONFIG text field: held until Enter or Esc', () => {
  it('covers every text row in CONFIG (the START rows today)', () => {
    const text = settingSpecs(FEATURE_SETTINGS).filter((s) => s.kind === 'text').map((s) => s.key)
    expect(text).toEqual(expect.arrayContaining(['claudeStart', 'codexStart']))
  })

  it('in the field, ← → and [ ] are the field\'s, not the menu\'s', () => {
    for (const key of ['ArrowLeft', 'ArrowRight', '[', ']', 'Home', 'End', 'Enter', ' ', 't', '5']) {
      expect(menuKey({ key }, 'text')).toBeNull()
    }
  })

  it('only Esc reaches the menu while a field is open: no row moves, tab steps or activations', () => {
    const all: MenuAction[] = [
      { kind: 'tab', by: 1 }, { kind: 'tab', by: -1 }, { kind: 'tabTo', at: 'first' }, { kind: 'enter' },
      { kind: 'move', by: 1 }, { kind: 'move', by: -1 }, { kind: 'change', by: 1 }, { kind: 'activate' },
    ]
    for (const a of all) expect(keyWhileEditing(a)).toBe(false)
    expect(keyWhileEditing({ kind: 'back' })).toBe(true)
    // Even with the focus knocked off the field, ← → do not switch tabs under it.
    expect(keyWhileEditing(menuKey({ key: 'ArrowRight' }, 'none')!)).toBe(false)
  })

  it('a press is let through only on the field itself or the list\'s scrollbar', () => {
    expect(pressWhileEditing(el(['.cfg-input']))).toBe(true)
    expect(pressWhileEditing(el([], ['cfg-scroll']))).toBe(true)
    // SAVE and CANCEL.
    expect(pressWhileEditing(el(['.cfg-edit-act', '[data-menu-row]'], ['cfg-edit-act']))).toBe(true)
    // Another row, a tab, RESET, the backdrop: nothing.
    expect(pressWhileEditing(el(['[data-menu-row]'], ['cfg-row']))).toBe(false)
    expect(pressWhileEditing(el([], ['cfg-tab']))).toBe(false)
    expect(pressWhileEditing(el([], ['cfg-restore']))).toBe(false)
    expect(pressWhileEditing(null)).toBe(false)
  })

  it('a command harNES would ignore is refused, with the reason, and not saved by closing either', () => {
    expect(badCommand('claudeStart', 'claude --add-dir "/a b')).toBe('Cannot be saved yet. A double quote is not closed.')
    expect(badCommand('codexStart', "codex -c 'x")).toMatch(/single quote is not closed/)
    expect(badCommand('codexStart', 'codex | tee log')).toMatch(/not through a shell/)
    for (const ok of ['claude --add-dir "/a b"', 'claude', '']) expect(badCommand('claudeStart', ok), ok).toBeNull()
    expect(textOnClose({ key: 'claudeStart', text: 'claude "' }, () => 'claude')).toBeNull()
  })
  it('the help never breaks a flag at its dashes, and what is copied from it is the plain text', () => {
    const text = 'yours: codex --search. A read-only -c'
    const html = renderToStaticMarkup(createElement('p', null, wholeFlags(text)))
    expect(html.match(/nowrap">[^<]+/g)).toEqual(['nowrap">--search', 'nowrap">-c'])
    expect(html.replace(/<[^>]+>/g, '')).toBe(text)
  })
  it('closing CONFIG with a field open saves the typed text', () => {
    const saved = (k: string) => settingValue(DEFAULT_SETTINGS, k, FEATURE_SETTINGS)
    const typed = 'claude --dangerously-skip-permissions'
    expect(textOnClose({ key: 'claudeStart', text: typed }, saved)).toEqual({ key: 'claudeStart', value: typed })
    expect(textOnClose({ key: 'codexStart', text: 'codex --yolo' }, saved)).toEqual({ key: 'codexStart', value: 'codex --yolo' })
    // Nothing changed, nothing written; no field open, nothing written.
    expect(textOnClose({ key: 'claudeStart', text: String(saved('claudeStart')) }, saved)).toBeNull()
    expect(textOnClose(null, saved)).toBeNull()
  })
})

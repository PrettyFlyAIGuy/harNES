/** ⌥⌘N and the ▾ pane menu's OPEN IN (core/otherAgent, OpenInItems). */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { isOtherAgentKey, otherAgent } from '@core/otherAgent'
import { OpenInItems } from '../src/renderer/components/OpenInItems'
import { menuTemplate } from '../src/main/menu'

const key = (over: object) => ({ key: 'n', code: 'KeyN', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false, ...over })

describe('the chord', () => {
  it('is ⌥⌘N as any layout reports it, and never ⌘N, ⇧⌘N or another dead key', () => {
    for (const k of ['n', 'N', '\u02dc', 'Dead']) expect(isOtherAgentKey(key({ key: k })), k).toBe(true)
    for (const over of [{ altKey: false }, { shiftKey: true }, { metaKey: false }, { key: 'Dead', code: 'KeyE' }, { key: 'm' }]) expect(isOtherAgentKey(key(over))).toBe(false)
  })
  it('is in no native menu', () => expect(JSON.stringify(menuTemplate(true, () => {}))).not.toMatch(/accelerator/i))
})

describe('the other agent', () => {
  it('is the first that is not the pane\'s own, or the one asked for', () => {
    expect(otherAgent('claude', ['claude', 'codex'])).toBe('codex')
    expect(otherAgent('codex', ['claude', 'codex'])).toBe('claude')
    expect(otherAgent('claude', ['claude', 'codex'], 'claude')).toBeNull()
    expect(otherAgent('claude', ['claude'])).toBeNull()
  })
  it('the menu names it with its key, and leaves out one that is not on this Mac', () => {
    const draw = (own: string, missing = {}) => renderToStaticMarkup(createElement(OpenInItems, { own, missing, onOpen: () => {} }))
    expect(draw('claude')).toMatch(/OPEN IN CODEX.*⌥.*N</)
    expect(draw('codex')).toContain('OPEN IN CLAUDE<')
    expect(draw('claude')).not.toContain('OPEN IN CLAUDE')
    expect(draw('claude', { codex: true })).toBe('')
  })
})

/** With no pane open CHATS searches the standard login alone, and says so to whoever has another (2026-12-23). */
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { LoginLine } from '../renderer'

const line = (pane: string, logins: string[]): string => renderToStaticMarkup(h(LoginLine, { pane, logins }))
it('no pane, a second login: said, with its name', () => {
  expect(line('', ['work'])).toContain('Searching your standard login only. To search &quot;work&quot;, open a pane with that login first.')
  expect(line('', ['work', 'home'])).toContain('To search another, open')
})
it('one login, or a pane open: nothing to say', () => {
  expect(line('', [])).toBe('')
  expect(line('p1', ['work'])).toBe('')
})

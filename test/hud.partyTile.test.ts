/** PARTY in the top bar is a button only when a press shows something (2026-12-23). */
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { Hud } from '../src/renderer/components/Hud'

const draw = (partyWhole: boolean): string => renderToStaticMarkup(h(Hud as never, {
  hud: { party: 19, mercs: 0, alert: 0 }, terminals: [], sessions: [], needs: [], systemId: 'nes-01', startedAt: 0, onParty() {}, partyWhole,
} as never))
const tile = (html: string): string => /<(button|div)[^>]*class="stat [^>]*>(?=<span class="stat-k silk">PARTY)/.exec(html)?.[1] ?? 'none'

it('the whole list on the screen: a number', () => expect(tile(draw(true))).toBe('div'))
it('hidden, or narrowed by FIND or a filter: the way back to all of it', () => expect(tile(draw(false))).toBe('button'))

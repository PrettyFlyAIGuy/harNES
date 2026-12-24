/**
 * A CARD CLICKED BY HAND, with no DOM: the rail is drawn to markup, and the handler
 * it gave its cards, its list's ref and its layout effects are kept and used after.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { NO_VIEW } from '@core/railView'
import { PartyRail } from '../src/renderer/components/PartyRail'
import { DEMO_PANES } from '../src/main/demo'
import type { Session } from '@shared/types'

const kept = vi.hoisted(() => ({
  select: null as null | ((id: string, e?: unknown) => void),
  list: null as null | { current: unknown },
  layout: [] as Array<() => unknown>,
}))
const keep = vi.hoisted(() => (props: Record<string, any> | null, ref?: unknown) => {
  if (typeof props?.['onSelect'] === 'function' && 'selected' in props) kept.select = props['onSelect']
  if (String(props?.['className'] ?? '').split(' ').includes('rail-list')) kept.list = (ref ?? props!['ref']) as { current: unknown }
})
vi.mock('react', async (original) => {
  const real = await original<typeof import('react')>()
  return { ...real, default: real, useLayoutEffect: (f: () => unknown) => void kept.layout.push(f) }
})
vi.mock('react/jsx-runtime', async (original) => {
  const real = await original<any>()
  const wrap = (make: any) => (type: any, props: any, ...rest: any[]) => (keep(props), make(type, props, ...rest))
  return { ...real, jsx: wrap(real.jsx), jsxs: wrap(real.jsxs) }
})
vi.mock('react/jsx-dev-runtime', async (original) => {
  const real = await original<any>()
  return { ...real, jsxDEV: (type: any, props: any, ...rest: any[]) => (keep(props), real.jsxDEV(type, props, ...rest)) }
})

beforeAll(() => {
  vi.stubGlobal('document', { hidden: false, querySelector: () => null, getSelection: () => null })
  vi.stubGlobal('CSS', { escape: (s: string) => s })
})
afterAll(() => vi.unstubAllGlobals())

function draw(activeId: string | null) {
  kept.select = null
  kept.list = null
  kept.layout.length = 0
  const opened: string[] = []
  const sessions = DEMO_PANES.map((d, i) => ({
    id: `demo-${i + 1}`, slot: i + 1, title: d.title, aiTitle: null, cwd: d.cwd, projectSlug: '-x', model: d.model,
    status: d.status, needsReason: d.needsReason, standby: d.standby, context: null, mercs: [], peek: null, contested: false,
    railPinned: false, label: null, lastPromptAt: null, configDir: null, agentId: d.agentId ?? 'claude', kind: 'agent', ports: [],
  })) as unknown as Session[]
  const noop = () => {}
  renderToStaticMarkup(createElement(PartyRail, {
    sessions, terminals: [], activeId, onRailPin: noop, onLabel: noop, onSelect: (id: string) => opened.push(id), onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: DEFAULT_SETTINGS, systemId: 'ff1', initialView: { ...NO_VIEW },
  } as never))
  return { opened, select: kept.select! }
}

it('the second half of a double click belongs to the card the first one hit', () => {
  const { opened, select } = draw(null)
  select('demo-1', { detail: 1 })
  select('demo-2', { detail: 2 })
  expect(opened).toEqual(['demo-1'])
  // A new click is a new card, and a double click on one card stays its own.
  select('demo-2', { detail: 1 })
  select('demo-2', { detail: 2 })
  expect(opened).toEqual(['demo-1', 'demo-2', 'demo-2'])
})

it('the card you clicked stays where it was when the list above it closes', () => {
  const { select } = draw('demo-2')
  let top = 300
  const list = { scrollTop: 500, querySelector: () => ({ getBoundingClientRect: () => ({ top }) }) }
  expect(kept.list).not.toBeNull()
  kept.list!.current = list
  const settle = () => { for (const f of kept.layout) { try { f() } catch { /* another effect, wanting a real page */ } } }
  select('demo-2')
  top = 158
  settle()
  expect(list.scrollTop).toBe(358)
  // Once: a later change that no click made moves nothing.
  top = 20
  settle()
  expect(list.scrollTop).toBe(358)
})

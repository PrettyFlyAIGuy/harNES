/** The party rail's head, drawn to markup with two cards (so FIND is drawn) and an optional feature control. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { PartyRail } from '../../src/renderer/components/PartyRail'

export function partyHead(railHead?: unknown): string {
  const noop = () => {}
  const s = (id: string, slot: number) => ({
    id, slot, title: id, aiTitle: null, cwd: `/p/${id}`, projectSlug: `-p-${id}`, model: null, status: 'idle', needsReason: null,
    context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null, lastPromptAt: Date.now(),
    configDir: null, agentId: 'claude', kind: 'agent', ports: [],
  })
  const html = renderToStaticMarkup(createElement(PartyRail, {
    sessions: [s('one', 1), s('two', 2)], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop, onHide: noop,
    settings: DEFAULT_SETTINGS, systemId: 'nes-01', railHead,
  } as never))
  return html.slice(html.indexOf('<div class="rail-head"'), html.indexOf('<label class="rail-find'))
}

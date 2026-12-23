import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseRollout } from '../src/agents/codex'
import { QuestRail } from '../src/renderer/components/QuestRail'
import { globalMercCount } from '@core/subagents'
import type { Session } from '@shared/types'

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

function draw(mode: 'all' | 'active', ...events: string[]) {
  const { mercs } = parseRollout(events.map(kind => JSON.stringify({
    type: 'event_msg', payload: { type: 'item_completed', item:
      { type: 'SubAgentActivity', kind, agent_thread_id: 'child', agent_path: '/root/review' } },
  })).join('\n'))
  const sessions = [{ id: 'demo', slot: 1, title: 'Example', agentId: 'codex', mercs } as Session]
  const html = renderToStaticMarkup(createElement(QuestRail, {
    sessions, activeId: 'demo', mode, onSetting: () => {}, onOpenReport: async () => null,
    onRevealReport: () => {}, onClear: () => {},
  }))
  return { html, count: globalMercCount(sessions) }
}

describe('native Codex helpers in the Quest Log', () => {
  it('describes only what has been observed on a new pane', () => {
    expect(draw('all').html).toContain('NO ACTIVE QUESTS IN P1')
  })
  it('shows the actual task name and status without a broken TASK button', () => {
    const { html, count } = draw('active', 'started')
    expect(count).toBe(1)
    expect(html).toContain('>review</span>')
    expect(html).toContain('WORKING')
    expect(html).not.toContain('class="qcard-report"')
  })
  // 2026-12-21 (the always-active log): a finished native reviewer leaves the log. Its end has no time on
  // record (the rollout's activity rows carry none), so nothing can say it is fresh: it is filed, kept, drawn nowhere.
  it('moves the finished reviewer out of AT WORK, and with no end time on record it is filed', () => {
    const { html, count } = draw('all', 'started', 'interacted', 'completed')
    expect(count).toBe(0)
    expect(html).not.toContain('>review</span>')
    expect(html).toContain('NO ACTIVE QUESTS IN P1')
  })
})

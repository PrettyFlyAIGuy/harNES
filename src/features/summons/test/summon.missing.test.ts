/** SUMMON says that the other agent isn't on this Mac before it is pressed (2026-12-23): the window behind it could only fail. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SummonButton } from '../ui/Summon'

const pane = { id: 'p1', slot: 1, title: 'one', cwd: '/w/one', status: 'idle', agentId: 'claude', kind: 'agent', ports: [], mercs: [] }
const draw = (missing?: Record<string, boolean>): string =>
  renderToStaticMarkup(createElement(SummonButton, { pane, missing, catalog: {}, remembered: {}, onAdd: async () => true } as never))

describe('SUMMON and an agent that is not installed', () => {
  it('missing: it says so on the button, on hover and to a screen reader, and cannot be pressed', () => {
    const html = draw({ codex: true })
    expect(html).toContain('NOT INSTALLED')
    expect(html).toContain('disabled=""')
    expect(html).toContain('isn’t installed on this Mac')
    expect(html).toContain('aria-label="SUMMON CODEX, not installed"')
  })
  it('there, or not yet known: as before', () => {
    for (const m of [undefined, {}, { codex: false }, { claude: true }] as Array<Record<string, boolean> | undefined>) {
      const html = draw(m)
      expect(html).toContain('ALPHA')
      expect(html).not.toContain('NOT INSTALLED')
      expect(html).not.toContain('disabled')
    }
  })
})

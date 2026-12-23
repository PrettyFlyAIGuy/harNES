/**
 * WHAT EACH ROW RUNS ON, drawn: model · effort · tokens on a line of its own
 * under the status, for the pane's mercs, their helpers and Codex jobs, and
 * never for a shell. And the pane's own agent under its title bar. Rendered to
 * markup; no window.
 */
import { vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

// HELPERS ARE FOLDED until clicked, and markup has no clicks. So every Set the
// log starts with is seeded with the parent's fold key - the only one that
// matches anything - and the helper rows are drawn as if unfolded.
const PARENT = '00000000000000a1'
vi.mock('react', async (load) => {
  const real = await load<typeof import('react')>()
  return {
    ...real,
    useState: (init: unknown) => {
      const v = typeof init === 'function' ? (init as () => unknown)() : init
      // Round 7: a fold is keyed by camp, account, session and key (questFoldId).
      return real.useState(v instanceof Set ? new Set([`p/${JSON.stringify(['\u0000own', null, null, PARENT])}`]) : v)
    },
  }
})
const { QuestRail } = await import('../src/renderer/components/QuestRail')

const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: state === 'paid', finishedAt: state === 'working' ? null : Date.now() - 49 * 60_000, startedAt: Date.now() - 4 * 60_000, parentKey: null, ...over,
})

const shells = (): QuestCamp => ({
  key: 'shells', title: 'SHELLS', counts: false,
  mercs: [merc('brun', 'working', { label: 'Replay our long anneal', model: 'should-not-show', hasReport: true })],
  word: () => 'RUNNING',
  utility: { mark: () => createElement('svg'), tag: 'SHELL', action: 'OUTPUT', labels: { asked: 'COMMAND', answered: 'OUTPUT', whole: 'WHOLE', reveal: 'SHOW FILE', none: '-' } },
  report: async () => null,
})
const codex = (): QuestCamp => ({
  key: 'hired', title: 'CODEX MERCS', agentId: 'codex',
  mercs: [
    merc('00000000000000c1', 'paid', { label: 'Codex on OpenAI', model: 'gpt-6-astra', effort: 'medium' }),
    merc('00000000000000c2', 'paid', { label: 'Codex on a local model', model: 'qwen3-coder', effort: 'high', provider: 'ollama' }),
  ],
  report: async () => null,
})

function draw(over: Partial<Session> = {}) {
  const session = {
    id: 'p', slot: 11, title: 'fern-lampkeepers', agentId: 'claude', model: 'claude-fable-5-2', effort: 'high',
    mercs: [
      merc(PARENT, 'working', { label: 'Parent quest', model: 'claude-opus-5-5', effort: 'medium', tokens: 53_000 }),
      merc('00000000000000b1', 'paid', { label: 'Helper quest', model: 'claude-sonnet-4-5', effort: 'low', tokens: 1200, parentKey: PARENT }),
      merc('00000000000000d1', 'paid', { label: 'Nothing known' }),
    ],
    ...over,
  } as unknown as Session
  return renderToStaticMarkup(
    createElement(QuestRail, {
      sessions: [session], activeId: 'p', mode: 'all', onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
      camps: () => [shells(), codex()],
    }),
  )
}

/** The markup of the row whose title is `label`. */
const rowOf = (html: string, label: string) => {
  const at = html.indexOf(`>${label}<`)
  const start = html.lastIndexOf('<div data-quest=', at)
  const next = html.indexOf('<div data-quest=', at)
  return html.slice(start, next === -1 ? undefined : next)
}

describe('the run line', () => {
  it('a merc: model · effort · tokens, under the status, model titled with its recorded name', () => {
    const row = rowOf(draw(), 'Parent quest')
    expect(row).toContain('<div class="qcard-meta qcard-run"><span class="qrun-model" title="claude-opus-5-5">OPUS 5.5</span><span class="qrun-fixed">MED</span><span class="qrun-fixed">53K TOK</span></div>')
    // Tokens left the status line.
    expect(row.slice(row.indexOf('qcard-line'), row.indexOf('qcard-run'))).not.toContain('TOK')
  })
  it('a helper gets the same line', () => {
    expect(rowOf(draw(), 'Helper quest')).toContain('<span class="qrun-model" title="claude-sonnet-4-5">SONNET 4.5</span><span class="qrun-fixed">LOW</span><span class="qrun-fixed">1K TOK</span>')
    // 2026-12-21: every attempt is its own row; nothing is folded under a parent.
    expect(rowOf(draw(), 'Helper quest')).not.toContain('q-child')
  })
  it('a Codex job: its own name untouched, and the provider when it is not the default', () => {
    const html = draw()
    expect(rowOf(html, 'Codex on OpenAI')).toContain('<span class="qrun-model" title="gpt-6-astra">ASTRA 6</span><span class="qrun-fixed">MED</span>')
    expect(rowOf(html, 'Codex on a local model')).toContain('<span class="qrun-model" title="ollama\u2003qwen3-coder">ollama\u2003qwen3-coder</span><span class="qrun-fixed">HIGH</span>')
  })
  it('no line where nothing is known, and never on a shell row', () => {
    expect(rowOf(draw(), 'Nothing known')).not.toContain('qcard-run')
    const html = draw()
    const shell = html.slice(html.indexOf('q-util'), html.indexOf('Replay our long anneal') + 200)
    expect(shell).not.toContain('qcard-run')
    expect(html).not.toContain('should-not-show')
  })
})

describe('the pane’s own agent', () => {
  // 2026-12-21: no pane title bar; the line sits under the log's head while it follows one pane, above the sections.
  it('under the log\'s head: its mark, model and effort', () => {
    const html = draw()
    const head = html.indexOf('class="rail-head"')
    const runs = html.indexOf('class="qgroup-runs"')
    expect(runs).toBeGreaterThan(head)
    expect(runs).toBeLessThan(html.indexOf('class="qgroup '))
    expect(html.slice(runs, html.indexOf('</div>', runs))).toMatch(/hmark.*<span class="qrun-model">FABLE 5\.2<\/span><span class="qrun-fixed">HIGH<\/span>/)
    // Named, so it cannot be read as one more helper or as a heading for them.
    expect(html.slice(runs, html.indexOf('</div>', runs))).toContain('PANE AGENT')
  })
  it('the model alone when the effort is not known, nothing when the model is not', () => {
    expect(draw({ effort: null })).toContain('<span class="qrun-model">FABLE 5.2</span></div>')
    expect(draw({ model: null })).not.toContain('qgroup-runs')
  })
})

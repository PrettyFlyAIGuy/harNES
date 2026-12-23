/**
 * THE SUMMON WINDOW is a command window over the board, like CONFIG: it has a
 * title row in CONFIG's type, its HARNESS / MODEL rows come first, and the
 * button mounts it by portal into the board, never inside the stage's header,
 * whose notched frame clipped its top away and left it starting at EFFORT.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Session } from '@shared/types'
import { AUTO } from '@core/models'
import { SummonWindow } from '../ui/Summon'

const pane = {
  id: 'p', slot: 3, title: 'harNES', aiTitle: null, cwd: '/p/harNES', projectSlug: '-p-harNES', model: null,
  status: 'idle', needsReason: null, context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null,
  lastPromptAt: null, configDir: null, agentId: 'claude', kind: 'agent', ports: [],
} as unknown as Session
const noop = () => {}
const draw = (over: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(SummonWindow, {
  verb: 'SUMMON CODEX', pane, others: [{ id: 'codex', label: 'Codex' }], pick: 'codex', onPick: noop,
  models: [AUTO, 'gpt-x'], model: AUTO, onModel: noop, efforts: [AUTO, 'high'], effort: AUTO, onEffort: noop,
  catalog: {}, busy: false, onLink: noop, onClose: noop, ...over,
}))

describe('the summon window', () => {
  it('is an overlay holding a dialog, as CONFIG is', () => {
    const html = draw()
    expect(html).toMatch(/^<div class="overlay"><div class="sm-picker" role="dialog"/)
  })
  it('opens on a title row in CONFIG\'s type naming the verb and the harness', () => {
    const html = draw()
    expect(html).toMatch(/<div class="cfg-head sm-head"><span class="cfg-title silk">SUMMON CODEX<\/span>/)
    expect(html).toContain('FOR HARNES (CLAUDE)')
    expect(html).not.toMatch(/FOR P\d/)
  })
  it('the title comes first, then MODEL, then EFFORT', () => {
    const html = draw()
    const t = html.indexOf('cfg-title'), m = html.indexOf('>MODEL<'), e = html.indexOf('>EFFORT<')
    expect(t).toBeGreaterThan(-1)
    expect(t).toBeLessThan(m)
    expect(m).toBeLessThan(e)
  })
  it('shows the HARNESS row only with more than one other harness', () => {
    expect(draw()).not.toContain('>AGENT<')
    expect(draw({ others: [{ id: 'codex', label: 'Codex' }, { id: 'x', label: 'X' }] })).toContain('>AGENT<')
  })
  // Codex runs in a read-only sandbox. Claude Code only loses its editing tools and keeps Bash.
  it('says READ-ONLY only of a partner that is', () => {
    expect(draw()).toContain('>ROLES / READ-ONLY QA<')
    const claude = draw({ verb: 'SUMMON CLAUDE', others: [{ id: 'claude', label: 'Claude Code' }], pick: 'claude' })
    expect(claude).toContain('>ROLES / QA, EDITS OFF<')
    expect(claude).toContain('title="Its editing tools are off. It can still run commands."')
    expect(claude).not.toMatch(/read-only/i)
  })
  it('ends in CANCEL with its key, not a bare ESC', () => {
    expect(draw()).toMatch(/<button[^>]*>CANCEL <span class="hk">ESC<\/span><\/button>/)
  })
  it('new copy has no middle dots', () => expect(draw()).not.toContain('·'))
  it('spells AND in the go button: the pixel font has no ampersand', () => {
    const html = draw()
    expect(html).toContain('>SUMMON AND WATCH<')
    expect(html).not.toMatch(/SUMMON &amp;/)
  })
  it('is portalled out of the stage header, and capped to the board so its top is never cut', () => {
    const src = readFileSync(join(__dirname, '../ui/Summon.tsx'), 'utf8')
    expect(src).toMatch(/open && createPortal\(\s*<Part [^\n]*>\s*<SummonWindow/)
    const css = readFileSync(join(__dirname, '../styles.css'), 'utf8')
    const rule = /\.sm-picker \{[^}]*\}/.exec(css)![0]
    expect(rule).toContain('max-height: 100%')
    expect(rule).toContain('overflow-y: auto')
  })
})

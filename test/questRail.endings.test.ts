/**
 * ONLY A QUEST THAT IS DONE LOOKS DONE, in all three themes (Handheld once ticked and struck failures). Each ending as the log draws it,
 * against every theme's rules for the title.
 */
import fs from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Mercenary } from '@shared/types'
import { QuestRail } from '../src/renderer/components/QuestRail'
import { DEMO_PANES, demoAsks } from '../src/main/demo'

const NOW = Date.UTC(2026, 11, 21, 15)
const merc = (o: Partial<Mercenary>): Mercenary => ({ agentId: 'f000000000000001', label: 'Count the ferns', agentType: null, model: null, state: 'left', currentTool: null, tokens: 0, hasReport: true, startedAt: NOW - 9e5, finishedAt: NOW - 6e4, parentKey: null, attempt: 'uuid:1', session: 's1', profile: null, ...o })
const draw = (m: Mercenary, o: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(QuestRail, { sessions: [{ id: 'p1', slot: 1, title: 'fern', agentId: 'claude', kind: 'agent', status: 'idle', mercs: [m] }], activeId: 'p1', now: NOW, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, ...o } as never))
const at = NOW - 6e4
const ENDINGS: Array<[string, boolean, Partial<Mercenary>]> = [
  ['✓ DONE', true, { state: 'paid' }],
  ['✗ FAILED', false, { outcome: { state: 'failed', at } }],
  ['STOPPED', false, { outcome: { state: 'killed', at } }],
  ['STOPPED', false, { stopped: { at, by: 'harNES' } }],
  ['RAN OUT OF TURNS', false, { state: 'paid', outcome: { state: 'turn-limit', at } }],
  ['WENT QUIET', false, { uncertain: { state: 'lost-contact', since: at } }],
  ['OUTCOME UNKNOWN', false, { uncertain: { state: 'outcome-unknown', since: null } }],
  ['ENDED', false, { state: 'paid', outcome: { state: 'ended-unknown', at: null, after: at } }],
]
const css = fs.readFileSync('src/renderer/styles.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
/** Every rule that sets how a quest's title looks, with its theme. */
const titleRules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((r) => /\.qcard[^{]*\.qcard-name/.test(r[1]!) && /\.q-(?:done|paid|left|stalled)/.test(r[1]!))

describe('how it ended is how it looks', () => {
  it.each(ENDINGS)('%s: finished look %s', (word, done, o) => {
    const html = draw(merc(o))
    expect(html).toContain(`${word}</span>`)
    expect(/class="qcard [^"]*\bq-done\b/.test(html)).toBe(done)
  })
  it.each([['dark', (s: string) => !s.includes(':root[')], ['light', (s: string) => s.includes('data-light')], ['Handheld', (s: string) => s.includes('gb-01')]] as const)('%s: a title is dimmed, ticked or struck by q-done alone', (_theme, mine) => {
    const rules = titleRules.filter((r) => mine(r[1]!))
    expect(rules.length).toBeGreaterThan(0)
    for (const r of rules) expect(r[1]).not.toMatch(/\.q-(?:paid|left|stalled)[^,{]*\.qcard-name/)
  })
})

it('no title is struck through while its quest needs somebody or waits for its agent, in any theme', () => {
  const struck = [...css.matchAll(/([^{}]+)\{([^}]*line-through[^}]*)\}/g)].filter((r) => r[1]!.includes('.qcard-name'))
  expect(struck.length).toBeGreaterThan(0)
  for (const r of struck) expect(r[1]).toContain('.q-done:not(.q-needs, .q-std-uncollected)')
  expect(draw(merc({ state: 'paid' }))).toMatch(/class="qcard [^"]*q-done q-needs/)
})

describe('a Claude job waiting for an answer', () => {
  it('shows its question whole, the command that answers it on a line of its own, and a way to copy it', () => {
    const job = merc({ agentId: 'claude-job:1a2b3c', attempt: 'blocked:1', finishedAt: null })
    const camp = { key: 'jobs', title: 'CLAUDE JOBS', agentId: 'claude', mercs: [job], word: () => 'NEEDS INPUT', stalled: () => true, clearable: () => false, peek: () => 'May I touch the user files?', report: async () => null }
    const html = draw(merc({ state: 'paid', receipt: { state: 'delivered', at: 1 } }), { camps: () => [camp] })
    expect(html).toContain('<div class="qcard-peek qhow" title="May I touch the user files?">May I touch the user files?</div>')
    expect(html).toContain('<div class="qcard-peek qcommand">claude attach 1a2b3c</div>')
    expect(html).toContain('COPY COMMAND')
    expect(html).not.toContain('last ran')
    // Asked nothing it can name: the command is still there once, not twice.
    const bare = draw(merc({ state: 'paid', receipt: { state: 'delivered', at: 1 } }), { camps: () => [{ ...camp, peek: () => "It's waiting for your answer. Run: claude attach 1a2b3c" }] })
    expect(bare.match(/claude attach 1a2b3c/g)).toHaveLength(1)
    expect(bare).toContain('It is waiting for your answer.')
    // Nothing takes a question away but its answer.
    expect(html).not.toContain('DISMISS')
  })
})

describe('the log around them', () => {
  it('what needs you comes before a summon card; hidden rows can be brought back', () => {
    const html = draw(merc({}), { before: 'SUMMON CARD', hidden: 2 })
    expect(html.indexOf('NEEDS YOU')).toBeLessThan(html.indexOf('SUMMON CARD'))
    expect(html).toMatch(/2 HIDDEN\..*>UNDO<\/button>/)
    expect(draw(merc({}))).not.toContain('UNDO')
  })
  it('on the real demo board, CINDER has one quest that needs you, by the real book: DONE, with RESULT, its result come after a /clear', () => {
    const at = DEMO_PANES.findIndex((p) => p.title === 'cinder')
    const demo = DEMO_PANES[at]!
    const id = `demo-${at + 1}`
    const asks = demoAsks([{ id, demo }])
    const html = draw(merc({}), { now: Date.now(), asks, activeId: id, sessions: [{ id, slot: 8, title: demo.title, agentId: 'claude', kind: 'agent', status: demo.status, mercs: demo.mercs }] })
    expect(html).toContain('title="1 needs you"')
    expect(html).toMatch(/NEEDS YOU.*find the swallowed errors.*✓ DONE.*RESULT.*AT WORK/)
  })
})

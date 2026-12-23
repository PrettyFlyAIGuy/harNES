/**
 * A PANE WITH A HELPER AT WORK IS NOT IDLE, on its card. Drawn to markup; no window.
 * The owner's case: the pane's agent idle, a Codex job seven minutes in. The
 * word is main's (core/cardStatus paneStatus, work included); the card adds
 * the tooltip, and counts from the pane's tally (core/subagents mercWork).
 */
import { mercWork } from '@core/subagents'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { PartyRail } from '../src/renderer/components/PartyRail'
import type { Mercenary, Session } from '@shared/types'
import { readFileSync } from 'node:fs'

const session = (over: Partial<Session> = {}): Session => ({
  id: 'p', slot: 3, title: 'harNES', aiTitle: null, cwd: '/p/harNES', projectSlug: '-p-harNES', model: 'claude-fable-5-2',
  status: 'idle', needsReason: null, context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null,
  lastPromptAt: Date.now() - 60_000, configDir: null, agentId: 'claude', kind: 'agent', ports: [], ...over,
}) as Session
const merc = (state: Mercenary['state']): Mercenary => ({
  agentId: 'a000000000000001', label: 'Own quest', agentType: null, model: null, state, currentTool: null, tokens: 0, hasReport: false,
})

// The sprite asks whether the page is hidden; markup has no page.
beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

function draw(s: Session, opts: { running?: number; activeId?: string | null; bandLines?: boolean } = {}) {
  const noop = () => {}
  return renderToStaticMarkup(
    createElement(PartyRail, {
      sessions: [s], activeId: opts.activeId ?? null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
      onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
      // ACTIVE: the focused card unrolls its band, which is when the chip steps aside.
      settings: { ...DEFAULT_SETTINGS, bandMode: 'active' }, systemId: 'ff1',
      // The pane's tally: its own mercs, plus `running` Codex jobs a camp knows of.
      tally: () => {
        const w = mercWork([{ kind: 'own', mercs: s.mercs }])
        const n = opts.running ?? 0
        return { ...w, out: w.out + n, busy: w.busy + n, done: 0, doneBy: [], doneTokens: 0 }
      },
      bandLines: opts.bandLines ? () => createElement('span', { className: 'camp-band' }, '▶ codex') : undefined,
    } as never),
  )
}
function drawWith(over: Partial<Session>, props: Record<string, unknown>) {
  const noop = () => {}
  return renderToStaticMarkup(createElement(PartyRail, {
    sessions: [session(over)], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: DEFAULT_SETTINGS, systemId: 'ff1', ...props,
  } as never))
}
// [2] the tooltip, [3] the tone class (the colour family), [4] the word.
const statusOf = (html: string) => /<span class="pcard-status silk (tone-[a-z]+)"( title="([^"]*)")?>.*?<span class="pcard-word"><span>([A-Z ]+)<\/span>/.exec(html)
  ?.map((_, i, m) => (i === 2 ? m[3] : i === 3 ? m[1] : m[i]))

describe('the card of a pane whose helper is still working', () => {
  it('reads WORKING in the working colour, says why, and takes the working class', () => {
    const html = draw(session({ status: 'working', agentStatus: 'needs-you' }), { running: 1 })
    const m = statusOf(html)!
    expect(m[4]).toBe('WORKING')
    expect(m[3]).toBe('tone-working')
    expect(m[2]).toBe('Turn finished.\u20031 merc still working')
    expect(html).toContain('class="pcard working')
  })
  it('its agent mid-turn: WORKING with no tooltip', () => {
    expect(statusOf(draw(session({ status: 'working', agentStatus: 'working' }), { running: 1 }))![2]).toBeUndefined()
  })
  it('the character and the name carry the sheet; the card\'s own tooltip has what neither says, and never the pane\'s facts twice', () => {
    const html = draw(session({ effort: 'high' }))
    expect(html).toMatch(/<span class="pcard-name silk" data-sheet="p">/)
    expect(html).toMatch(/<span data-sheet="p" class="sprite-cell/)
    expect(html).toMatch(/data-sheet-focus="p" title="Drag to reorder\. Double-click the name to change it\."/)
    expect(html).not.toMatch(/title="[^"]*(FABLE 5|GREATSWORD|PALADIN)/)
  })
  it('its own running subagent counts too', () => {
    const m = statusOf(draw(session({ status: 'working', agentStatus: 'idle', mercs: [merc('working')] })))!
    expect(m[4]).toBe('WORKING')
    expect(m[2]).toBe('Turn finished.\u20031 merc still working')
  })
  it('stays IDLE with nothing running, and a pane that needs the owner keeps saying so', () => {
    expect(statusOf(draw(session(), { running: 0 }))![4]).toBe('IDLE')
    expect(statusOf(draw(session({ status: 'needs-you', needsReason: 'asked' }), { running: 1 }))![4]).toBe('HELP')
  })
  it('DONE is its own quiet tone and frame, not the alert red; HELP keeps the red', () => {
    const done = draw(session({ status: 'needs-you', needsReason: 'done' }))
    expect(statusOf(done)![3]).toBe('tone-done')
    expect(done).toContain('class="pcard needs-you done"')
    expect(statusOf(draw(session({ status: 'needs-you', needsReason: 'asked' })))![3]).toBe('tone-alert')
  })
  it('focus and reason together: the focused card that needs you carries both classes', () => {
    expect(draw(session({ status: 'needs-you', needsReason: 'asked' }), { activeId: 'p' })).toContain('class="pcard active needs-you"')
  })
  it('the merc counter sits at the status row’s far end, nothing above the character, and there is no class word', () => {
    const html = draw(session({ mercs: [merc('working')] }))
    expect(html).toMatch(/<span class="pcard-meta"><span class="pcard-status[^>]*>.*?<\/span><span class="pcard-run silk"><span class="merc-chip pcard-mercs"[^>]*>.*?1<\/span><\/span><\/span><div class="ctx/)
    expect(html).toMatch(/<span data-sheet="p" class="sprite-cell[^"]*"><img/)
    expect(html).not.toMatch(/pcard-top.*merc-chip.*pcard-body/)
    expect(html).not.toMatch(/pcard-class|pcard-sub|pcard-counters/)
  })
  it('the counter is mercs AT WORK only: every merc done draws none; no mercs and no feature count draw no cluster at all', () => {
    expect(draw(session({ mercs: [merc('paid')] }))).not.toContain('pcard-mercs')
    expect(draw(session({ mercs: [merc('working')] }), { running: 2 })).toMatch(/class="merc-chip pcard-mercs" title="3 mercs at work"><svg[^]*?<\/svg>3<\/span>/)
    expect(draw(session({ mercs: [merc('working'), { ...merc('paid'), agentId: 'b2' }] }))).not.toContain('settled')
    const quiet = draw(session())
    expect(quiet).not.toContain('pcard-run')
    expect(quiet).toMatch(/<span data-sheet="p" class="sprite-cell[^"]*"><img/)
  })
  it('the counter prints four digits, then 9K+', () => {
    const many = (n: number) => session({ mercs: Array.from({ length: n }, (_, i) => ({ ...merc('working'), agentId: `a${i}` })) })
    expect(draw(many(9999))).toMatch(/<\/svg>9999<\/span>/)
    expect(draw(many(10000))).toMatch(/<\/svg>9K\+<\/span>/)
  })
  it('a feature count (a running shell) is drawn before the merc counter (written after it: the row runs right to left)', () => {
    const noop = () => {}
    const html = (mercs: Mercenary[]) => renderToStaticMarkup(createElement(PartyRail, {
      sessions: [session({ mercs })], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
      onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
      settings: DEFAULT_SETTINGS, systemId: 'ff1',
      cardChip: () => createElement('span', { className: 'merc-chip shell-chip' }, '1'),
    } as never))
    const both = html([merc('working')])
    expect(both).toMatch(/<span class="pcard-run silk"><span class="merc-chip pcard-mercs"[^>]*>.*?<\/span><span class="merc-chip shell-chip">1<\/span><\/span>/)
    expect(both).not.toMatch(/pcard-top.*shell-chip.*pcard-body/)
    // The shell count alone: the cluster holds only it.
    expect(html([])).toMatch(/<span class="pcard-run silk"><span class="merc-chip shell-chip">1<\/span><\/span><\/span><div class="ctx/)
    expect(html([])).not.toContain('pcard-mercs')
  })
  it('the focused card with its band open hides the counter: the band lists every merc at work, a camp job by its line', () => {
    const html = draw(session({ mercs: [merc('working')] }), { running: 1, activeId: 'p', bandLines: true })
    expect(html).not.toContain('pcard-mercs')
    expect(html).toContain('▶ codex')
    expect(draw(session({ mercs: [merc('working')] }), { running: 0, activeId: 'p' })).not.toContain('merc-chip')
    // Off stage, the counter stands for the band.
    expect(draw(session({ mercs: [merc('working')] }), { running: 1, activeId: null })).toContain('pcard-mercs')
  })
  it('the title row holds only the mark, the name and the label; branch and login go to the details row, the marks to the status row', () => {
    const html = draw(session({ branch: 'feat/x', account: 'work', contested: true, label: 'mine' }))
    const top = /<span class="pcard-top">(.*?)<\/span><span class="pcard-body">/.exec(html)![1]!
    expect(top).toMatch(/<span class="pcard-title">harNES<\/span><span class="pcard-label">mine<\/span>/)
    expect(top).not.toMatch(/branch|contested|acct|merc-chip/)
    expect(html).toMatch(/<span class="pcard-row pcard-detail"><span class="pcard-detail-l"><span class="pcard-branch"[^>]*>feat\/x<\/span><span class="pcard-acct"[^>]*>@work<\/span><\/span><\/span>/)
    const detail = /<span class="pcard-row pcard-detail">.*$/.exec(html)![0]
    expect(detail).not.toMatch(/pcard-marks|mark-contested/)
    expect(html).toMatch(/<span class="pcard-meta">.*?<span class="pcard-run silk"><span class="pcard-mark mark-contested"/)
  })
  it('with everything on at once, NO PROMPTS and NO SANDBOX are drawn in both sizes: first in the cluster, so never dropped, then "! n"', () => {
    const work = mercWork([{ kind: 'own', mercs: [merc('working')] }])
    for (const partyDensity of ['cards', 'compact'] as const) for (const word of ['NO PROMPTS', 'NO SANDBOX']) {
      const html = drawWith({ status: 'working', contested: true, mercs: [merc('working')], access: { word, text: 'Runs without asking' } } as Partial<Session>, {
        settings: { ...DEFAULT_SETTINGS, partyDensity },
        cardChip: () => createElement('span', { className: 'merc-chip shell-chip' }, '1'),
        tally: () => ({ ...work, done: 0, doneBy: [], doneTokens: 0, atWork: 1, idle: 0, attention: 2, history: 0 }),
      })
      const run = html.slice(html.indexOf('<span class="pcard-run silk">'))
      expect(run).toMatch(new RegExp(`^<span class="pcard-run silk"><span class="pcard-access" title="Runs without asking">${word}</span><span class="pcard-you"`))
      // Drop order, last to first: helpers, shells, the shared folder.
      const at = ['pcard-you', 'pcard-mercs', 'shell-chip', 'mark-contested'].map((c) => run.indexOf(c))
      expect(at).toEqual([...at].sort((a, b) => a - b))
      expect(at).not.toContain(-1)
    }
    // Nothing in the stylesheet reorders or hides it.
    expect(readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8')).not.toMatch(/pcard-access[^{]*\{[^}]*(order:|display: none)/)
  })
  it('elevated access is in the card’s tooltip in both sizes', () => {
    for (const partyDensity of ['cards', 'compact'] as const) {
      const html = drawWith({ access: { word: 'NO PROMPTS', text: 'Runs without asking' } } as Partial<Session>, { settings: { ...DEFAULT_SETTINGS, partyDensity } })
      expect(html).toMatch(/<button type="button" class="pcard [^>]*title="[^"]*Runs without asking/)
    }
  })
  it('no label, no label span', () => {
    expect(draw(session())).not.toContain('pcard-label')
  })
  it('the body holds three readouts: status, CTX, the last line', () => {
    expect(draw(session())).toMatch(/<span class="pcard-read"><span class="pcard-meta">.*?<\/span><\/span><\/span><div class="ctx[^"]*">.*?<\/div><span class="pcard-foot">/)
  })
  it('a card with no details and no feature strip has no bottom row at all', () => {
    const html = draw(session())
    expect(html).not.toContain('pcard-row')
    expect(html).not.toContain('pcard-quiet')
  })
  it('the details row appears for a branch or a login, and only then', () => {
    expect(draw(session({ branch: 'main' }))).toContain('pcard-row pcard-detail')
    expect(draw(session({ account: 'work' }))).toContain('pcard-row pcard-detail')
  })
  it('the shared-folder mark alone does not make a details row: it sits on the status row and the card keeps no bottom row', () => {
    const contested = draw(session({ contested: true }))
    expect(contested).not.toContain('pcard-row')
    expect(contested).toMatch(/<span class="pcard-meta"><span class="pcard-status[^>]*>.*?<\/span><span class="pcard-run silk"><span class="pcard-mark mark-contested" title="Another pane is working in this folder"><svg[^>]*>.*?<\/svg><\/span><\/span><\/span><div class="ctx/)
  })
  it('the running cluster reads the mark, a feature count, the merc counter: written in reverse, so the mark is the first to give way', () => {
    const html = drawWith({ contested: true, mercs: [merc('working')] }, {
      cardChip: () => createElement('span', { className: 'merc-chip shell-chip' }, '1'),
    })
    // Markup order is drop order, last first: ⧉, the shell count, the merc counter.
    expect(html).toMatch(/<span class="pcard-run silk"><span class="merc-chip pcard-mercs"[^>]*>.*?<\/span><span class="merc-chip shell-chip">1<\/span><span class="pcard-mark mark-contested"[^>]*><svg[^>]*>.*?<\/svg><\/span><\/span>/)
    expect(html).not.toContain('pcard-row')
  })
  it('a feature’s row is a full-width bottom row under the body (a summon’s role and partner)', () => {
    const noop = () => {}
    const html = (over: Partial<Session>) => renderToStaticMarkup(createElement(PartyRail, {
      sessions: [session(over)], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
      onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
      settings: DEFAULT_SETTINGS, systemId: 'ff1',
      railRow: () => createElement('span', { className: 'pcard-duo' }, 'DEV'),
    } as never))
    // Alone, straight after the body: it is the first bottom row, so it is the one the rule sits on.
    expect(html({})).toMatch(/<\/span><\/span><span class="pcard-row pcard-strip"><span class="pcard-duo">DEV<\/span><\/span><\/button>/)
    // With details: details first, then the strip; one of each, and the body is followed by the details.
    const both = html({ branch: 'feat/x' })
    expect(both).toMatch(/<span class="pcard-row pcard-detail">.*?<\/span><span class="pcard-row pcard-strip"><span class="pcard-duo">DEV<\/span><\/span><\/button>/)
    expect(both.match(/pcard-row /g)).toHaveLength(2)
  })

})

describe('the card’s stylesheet', () => {
  const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8')
  const rule = (sel: string) => {
    const at = css.lastIndexOf(`\n${sel} {`)
    expect(at, sel).toBeGreaterThan(-1)
    return css.slice(at, css.indexOf('}', at))
  }
  it('draws ONE rule over the bottom rows: only the first row after the body has a border', () => {
    expect(rule('.pcard-body + .pcard-row')).toMatch(/border-top: 1px solid var\(--hn-border\)/)
    expect(rule('.pcard-body + .pcard-row')).toMatch(/padding-top: 6px/)
    expect(rule('.pcard-row')).not.toMatch(/border/)
    expect(rule('.pcard-row')).toMatch(/height: 16px/)
    expect(rule('.pcard-row')).toMatch(/margin-top: 2px/)
  })
  it('keeps a 66px body: character 48 and chip 14 in the lane, readouts 16 / 22 / 18', () => {
    expect(rule('.pcard-body')).toMatch(/height: 66px/)
    expect(rule('.pcard:not(.shellcard) .sprite-cell')).toMatch(/grid-template-rows: 48px 14px/)
    expect(rule('.pcard-read')).toMatch(/grid-template-rows: 16px 22px 18px; row-gap: 5px/)
  })
  it('lays the running cluster out right to left on one clipped, wrapping 14px line, 10px apart', () => {
    const run = rule('.pcard-run')
    expect(run).toMatch(/flex-direction: row-reverse; flex-wrap: wrap;/)
    expect(run).toMatch(/column-gap: 10px/)
    expect(run).toMatch(/height: 14px; overflow: hidden/)
    expect(run).toMatch(/min-width: 0/)
    expect(rule('.pcard .pcard-status')).toMatch(/flex: 0 0 auto/)
  })
  it('a held camp line in the band (job or shell) is not in the working colour: its elbow and word are faint (round 10 final gate)', () => {
    // Real case: the demo board's held Codex job and shell drew a green word and elbow beside "not confirmed".
    const working = css.lastIndexOf('\n.merc.camp-band .nm {')
    for (const sel of ['.merc.camp-band.held .nm', '.merc.camp-band.held .elbow']) {
      expect(rule(sel)).toMatch(/var\(--hn-ink-faint\)/)
      expect(rule(sel)).not.toMatch(/working/)
      expect(css.lastIndexOf(`\n${sel} {`), `${sel} after the working rule`).toBeGreaterThan(working)
    }
  })
  it('hops 4px, no more', () => {
    expect(css).toMatch(/@keyframes hn-hop \{.*translateY\(-4px\)/)
  })
})

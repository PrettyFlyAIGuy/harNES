/**
 * THE CAMP-ROW SEAM, drawn. A camp of commands (background shells) is drawn by
 * the host in its own row shape, under ACTIVE or NEEDS ATTENTION, and left out
 * of the pane's legend and head count. Rendered to markup; no window.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session } from '@shared/types'

const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: state === 'paid', finishedAt: state === 'working' ? null : Date.now() - 49 * 60_000, startedAt: Date.now() - 4 * 60_000, parentKey: null, ...over,
})
const session = (mercs: Mercenary[]) => ({ id: 'p', slot: 11, title: 'fern-lampkeepers', agentId: 'claude', mercs }) as unknown as Session

const shells = (): QuestCamp => ({
  key: 'shells',
  title: 'SHELLS',
  counts: false,
  mercs: [
    merc('brun', 'working', { label: 'Replay our long anneal', hasReport: true, startedAt: Date.now() - 22 * 60_000 }),
    merc('bstop', 'left', { label: 'Check live results', hasReport: true, finishedAt: Date.now() - 31 * 60_000 }),
  ],
  word: (m) => (m.state === 'working' ? 'RUNNING' : '✗ STOPPED'),
  stalled: (m) => m.state !== 'working',
  utility: {
    mark: () => createElement('svg', { 'data-mark': 'shell' }),
    tag: 'SHELL',
    action: 'OUTPUT',
    why: (m) => (m.state === 'working' ? null : 'harNES restarted at 12:26'),
    labels: { asked: 'COMMAND', answered: 'OUTPUT', whole: 'WHOLE COMMAND', reveal: 'SHOW FILE', none: 'Nothing printed yet.' },
  },
  report: async () => null,
})
const codex = (): QuestCamp => ({
  key: 'hired', title: 'CODEX MERCS', agentId: 'codex',
  mercs: [merc('00000000000000c1', 'left', { hasReport: true })],
  word: () => '✗ STALLED', stalled: () => true, report: async () => null,
})

function draw(camps: QuestCamp[], mode: 'all' | 'active' = 'all') {
  return renderToStaticMarkup(
    createElement(QuestRail, {
      sessions: [session([merc('0000000000000001', 'working'), merc('0000000000000002', 'paid')])],
      activeId: 'p', mode, onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
      camps: () => camps,
    }),
  )
}

describe('the quest log draws a camp of commands in its own shape', () => {
  // 2026-12-21 (the always-active log): NEEDS YOU first, then AT WORK; the tag is the row's kind chip.
  it('running under AT WORK, stopped under NEEDS YOU, never under DONE; kind chip, word, action, reason', () => {
    const html = draw([shells()])
    const at = (s: string) => html.indexOf(s)
    expect(html).toContain('! NEEDS YOU')
    expect(html).not.toContain('>DONE<')
    expect(html).not.toContain('>STALLED<')
    expect(at('Check live results')).toBeGreaterThan(at('! NEEDS YOU'))
    expect(at('Check live results')).toBeLessThan(at('class="qgroup qwork"'))
    expect(at('Replay our long anneal')).toBeGreaterThan(at('class="qgroup qwork"'))
    expect(html.match(/class="qcard q-[a-z]+ q-std-[a-z-]+ q-util/g)).toHaveLength(2)
    expect(html.match(/class="qkind">SHELL</g)).toHaveLength(2)
    expect(html).toMatch(/<span class="run-sq" aria-hidden="true"><\/span>RUNNING/)
    expect(html).toContain('>STOPPED<')
    expect(html).toContain('OUTPUT ▾')
    expect(html).toContain('<div class="qutil-why">harNES restarted at 12:26</div>')
    expect(html).toContain('data-mark="shell"')
  })
  it('a command row draws its camp\'s line under it: an UNCONFIRMED shell says when it was last seen running (round 7 final gate)', () => {
    // The demo scene's P8 shell put back from a save and not confirmed since: the
    // camp gave the line, the row dropped it, so the screen read UNCONFIRMED with
    // nothing saying when it was last seen.
    const camp = shells()
    camp.word = (m) => (m.state === 'working' ? 'UNCONFIRMED' : '✗ STOPPED')
    camp.peek = (m) => (m.state === 'working' ? 'last seen running 21:41, not confirmed since' : null)
    const html = draw([camp])
    expect(html).toContain('<div class="qcard-peek qhow">last seen running 21:41, not confirmed since</div>')
    // Said once; the other lines are why the stopped command and the finished helper are here.
    expect(html.match(/last seen running/g)).toHaveLength(1)
    expect(html.match(/class="qcard-peek qhow"/g)).toHaveLength(3)
  })
  it('counted where it is drawn; no legend; both shell rows stay', () => {
    // EVERY COUNT IS ITS ROWS: the running shell is one of AT WORK's two rows (the head's square says 2).
    const html = draw([shells()])
    expect(html).toMatch(/title="2 at work"><span class="run-sq" aria-hidden="true"><\/span>2</)
    expect(html).not.toContain('qgroup-sum')
    expect(html).toContain('Replay our long anneal')
    expect(html).toContain('Check live results')
  })
  // 2026-12-21: the legend (and its kind filter buttons) is gone; the kind is each row's chip.
  it('with two kinds of merc there is no legend; each row says its kind, shells are SHELL', () => {
    const html = draw([shells(), codex()])
    expect(html).not.toContain('qgroup-sum')
    expect(html).not.toContain('qgroup-kind')
    expect(html).toContain('class="qkind">CODEX JOB<')
    expect(html).toContain('class="qkind">CLAUDE HELPER<')
    // The stalled Codex job keeps its own word.
    expect(html).toContain('>STALLED<')
  })
})

/**
 * THE QUEST LOG'S HEAD AND SECTIONS, and the rail-head standard both heads
 * share (docs/DESIGN-SYSTEM.md §8.2): one row, the square and "!" counts, HIDE
 * as a word; NEEDS YOU then AT WORK, each row tagged with its pane and kind;
 * CLEAR on NEEDS YOU and DISMISS on each of its rows; RESULT ▾; ended ages say
 * AGO, running rows a clock. (The ALL | AT WORK switch, the pane panels and
 * DONE went 2026-12-21.) GROUPS ▾ (collections) is tested in its own folder.
 * Rendered to markup; no window.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { QuestRail, PaneClear, STILL_MS, meant, finishedAge, questScope } from '../src/renderer/components/QuestRail'
import { partyHead } from './helpers/partyHead'
import type { Mercenary, Session } from '@shared/types'

const H = 3_600_000
const NOW = Date.parse('2026-12-21T15:00:00Z')
const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: state === 'paid', finishedAt: state === 'working' ? null : NOW - 7 * H, startedAt: NOW - 12 * 60_000, parentKey: null,
  // The attempt drawn: a helper row with none is offered no RESULT or CLEAR.
  attempt: `tool:${id}`, ...over,
})
const pane = (id: string, slot: number, mercs: Mercenary[]) =>
  ({ id, slot, title: `pane-${id}`, agentId: 'claude', mercs }) as unknown as Session

const A = pane('a', 9, [merc('00000000000000a1', 'working', { label: 'Still going' }), merc('00000000000000a2', 'paid', { label: 'Came back' })])
const B = pane('b', 3, [merc('00000000000000b1', 'paid', { label: 'Older one' })])

function draw(activeId: string | null, opts: { hide?: boolean } = {}) {
  return renderToStaticMarkup(
    createElement(QuestRail, {
      sessions: [A, B], activeId, onOpenReport: async () => null, now: NOW,
      onRevealReport: () => {}, onClear: () => {}, onHide: opts.hide === false ? undefined : () => {},
    }),
  )
}
const one = (sessions: Session[], camps: unknown[] = []) => renderToStaticMarkup(createElement(QuestRail, {
  sessions, activeId: sessions[0]!.id, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {}, camps: () => camps as never, now: NOW,
}))
const headOf = (html: string) => { const at = html.indexOf('<div class="rail-head"'); return html.slice(at, html.indexOf('</div>', at) + 6) }
/** A section's markup: `qneeds` (NEEDS YOU) or `qwork` (AT WORK). */
const section = (html: string, cls: 'qneeds' | 'qwork') => {
  const at = html.indexOf(`<div class="qgroup ${cls}">`)
  if (at < 0) return ''
  const next = html.indexOf('<div class="qgroup ', at + 10)
  return html.slice(at, next < 0 ? undefined : next)
}
const cards = (part: string) => part.split(' data-quest="').slice(1).filter((c) => !/^[^"]*" class="[^"]*q-std-just-ended/.test(c)).length
const nOf = (part: string) => Number(/<span class="qgroup-n">(\d+)<\/span>/.exec(part)?.[1] ?? 0)

describe('the quest log head', () => {
  it('one row: the title, the square (at work) and "!" (needs you) counts, then HIDE as a plain word, then the scope', () => {
    const head = headOf(draw('a'))
    expect(head).toMatch(/^<div class="rail-head"><span class="rail-title silk">QUEST LOG<\/span><span class="rail-head-extra qhead-counts">/)
    expect(head).toContain('title="1 at work"><span class="run-sq" aria-hidden="true"></span>1</span>')
    expect(head).toContain('title="1 needs you">!1</span>')
    expect(head).toMatch(/<\/span><\/span><button type="button" class="rail-mode silk rail-hide"[^>]*>HIDE<\/button><span class="rail-scope silk"[^>]*>P9 PANE-A<\/span><\/div>$/)
  })
  // 2026-12-21: the log is always active, so the ALL | AT WORK switch is gone.
  it('has no ALL | AT WORK switch', () => {
    const head = headOf(draw('a'))
    expect(head).not.toContain('rail-switch')
    expect(head).not.toMatch(/>ALL<\/button>|>AT WORK<\/button>/)
  })
  it('all panes: the counts are every pane\'s rows; no CLEAR in the head', () => {
    const head = headOf(draw(null))
    expect(head).toContain('title="2 need you">!2</span>')
    expect(head).toContain('title="1 at work">')
    expect(head).not.toContain('CLEAR')
    expect(head).not.toContain('DONE')
    expect(draw(null)).not.toContain('rail-sweep')
  })
})

describe('the quest log names whose quests it shows', () => {
  it('the pane it follows by slot and name, or ALL PANES with none selected', () => {
    expect(headOf(draw('a'))).toContain('>P9 PANE-A</span>')
    expect(headOf(draw('b'))).toContain('>P3 PANE-B</span>')
    expect(headOf(draw(null))).toContain('<span class="rail-scope silk" title="No pane selected: every pane’s quests">ALL PANES</span>')
    // A selection that is not on the board is no selection.
    expect(headOf(draw('gone'))).toContain('>ALL PANES</span>')
    expect(questScope({ slot: 8, title: 'moonstone' })).toBe('P8 MOONSTONE')
    expect(questScope(null)).toBe('ALL PANES')
  })
  it('no middle dot in the head, and the scope is a full-width row of its own, in the flow, so it never shares the controls\' row', () => {
    for (const id of ['a', null]) expect(headOf(draw(id))).not.toContain('·')
    const css = readFileSync('src/renderer/styles.css', 'utf8')
    const rule = /\.rail-scope \{([^}]*)\}/.exec(css)?.[1] ?? ''
    // Its own line of the head: it hung in the head's bottom space, 2px from the controls and the box under it.
    expect(rule).toContain('flex: 0 0 100%')
    expect(rule).not.toContain('position: absolute')
    expect(css).not.toContain('.quests > .rail-head::after')
    expect(rule).toContain('text-overflow: ellipsis')
    expect(rule).toContain('white-space: nowrap')
    expect(css).not.toContain('.rail-title-wrap')
  })
})

describe('the two sections', () => {
  // 2026-12-21: no pane panels; rows carry their pane's tag instead.
  it('NEEDS YOU first, then AT WORK; no pane panel, no title bar, no DONE, no OLDER', () => {
    const html = draw(null)
    expect(html.indexOf('<div class="qgroup qneeds">')).toBeGreaterThan(-1)
    expect(html.indexOf('<div class="qgroup qneeds">')).toBeLessThan(html.indexOf('<div class="qgroup qwork">'))
    expect(html).not.toContain('<div class="qgroup on">')
    expect(html).not.toContain('qgroup-out')
    expect(html).not.toMatch(/>DONE<\/span><span class="q(?:sec|group)-n"/)
    expect(html).not.toMatch(/\d+ OLDER/)
  })
  it('every row is tagged with its pane (slot and name) and its kind', () => {
    const html = draw(null)
    expect(html).toContain('<span class="qpane" title="P9 pane-a"><b>P9</b><span class="qpane-n">pane-a</span></span><span class="qkind">CLAUDE HELPER</span>')
    expect(html).toContain('<b>P3</b><span class="qpane-n">pane-b</span>')
  })
  it('each section\'s number is its rows; NEEDS YOU carries CLEAR at its end and DISMISS on each row', () => {
    const html = draw(null)
    const needs = section(html, 'qneeds')
    const work = section(html, 'qwork')
    expect(nOf(needs)).toBe(cards(needs))
    expect(nOf(work)).toBe(cards(work))
    expect([nOf(needs), nOf(work)]).toEqual([2, 1])
    expect(needs).toMatch(/NEEDS YOU<\/span><span class="qgroup-n">2<\/span><button type="button" class="qclear silk\s*"[^>]*>CLEAR<\/button><\/div>/)
    expect(needs.match(/>DISMISS<\/button>/g)).toHaveLength(2)
    expect(work).not.toContain('CLEAR')
    expect(work).not.toContain('DISMISS')
    // One CLEAR for the whole scope.
    expect(html.match(/>CLEAR<\/button>/g)).toHaveLength(1)
  })
  it('one pane followed: only its rows, its CLEAR', () => {
    const html = draw('b')
    expect(html).not.toContain('<b>P9</b>')
    expect(nOf(section(html, 'qneeds'))).toBe(1)
    expect(section(html, 'qwork')).toBe('')
  })
  it('a long list is every row, never folded: eleven ended rows (two of them helpers) are eleven rows under NEEDS YOU', () => {
    // It once read "DONE 80" over five rows and "70 OLDER". Each attempt is its own row now.
    const parent = (i: number) => `00000000000001${String(i).padStart(2, '0')}`
    const mercs = Array.from({ length: 9 }, (_, i) => merc(parent(i), 'paid', { label: `Done ${i}`, finishedAt: NOW - (i + 1) * H }))
    mercs.push(merc('00000000000002aa', 'paid', { label: 'Helper', parentKey: parent(8), finishedAt: NOW - 9 * H }))
    mercs.push(merc('00000000000002bb', 'paid', { label: 'Helper', parentKey: parent(8), finishedAt: NOW - 9 * H }))
    const html = one([pane('c', 4, mercs)])
    const needs = section(html, 'qneeds')
    expect(nOf(needs)).toBe(11)
    expect(cards(needs)).toBe(11)
    expect(html).not.toMatch(/OLDER|HELPERS? ▾/)
    expect(html).not.toContain('·')
  })
})

describe('NEEDS YOU counts what it draws', () => {
  it('rows and commands alike, each one counted once; the head says the same', () => {
    // It once read "DONE 76" over 77 entries; the 77th was a shell its agent had stopped.
    const mercs = Array.from({ length: 7 }, (_, i) => merc(`000000000000030${i}`, 'paid', { label: `Done ${i}`, finishedAt: NOW - (i + 2) * H }))
    mercs.push(merc('00000000000003aa', 'paid', { label: 'Helper', parentKey: '0000000000000300', finishedAt: NOW - 2 * H }))
    const shell = {
      key: 'shells', title: 'SHELLS', counts: false,
      mercs: [merc('bstop0001', 'left', { label: 'Wait for the miner', finishedAt: NOW - H })],
      word: () => 'STOPPED', stalled: () => false, peek: () => null,
      utility: { mark: () => null, tag: 'SHELL', action: 'OUTPUT', labels: { asked: 'COMMAND', answered: 'OUTPUT', whole: 'WHOLE', reveal: 'SHOW FILE', none: '-' } },
      report: async () => null,
    }
    const html = one([pane('c', 4, mercs)], [shell])
    const needs = section(html, 'qneeds')
    expect(nOf(needs)).toBe(9)
    expect(cards(needs)).toBe(9)
    expect(headOf(html)).toContain('!9</span>')
    expect(needs).toContain('<span class="qkind">SHELL</span>')
  })
})

describe('CLEAR', () => {
  it('takes one press; not the second of a double-click, nor one on a row that has just come or moved', () => {
    const now = 10_000
    expect(meant(1, now, [now - STILL_MS, 0])).toBe(true)
    expect(meant(2, now, [0])).toBe(false)
    expect(meant(1, now, [0, now - STILL_MS + 1])).toBe(false)
    // From the keyboard.
    expect(meant(0, now, [0])).toBe(true)
  })
  it('says that nothing is stopped, and carries the number it would take', () => {
    const picks = ['x', 'y', 'z'].map((id) => ({ pane: 'b', camp: 'own', id, attempt: `tool:${id}` }))
    const html = renderToStaticMarkup(createElement(PaneClear, { sessionId: 'b', picks, onClear: () => {} }))
    expect(html).toContain('title="Hide these rows. Nothing is stopped, and the records are kept."')
    expect(html).toContain('data-clear="3"')
    expect(html).toContain('>CLEAR</button>')
  })
})

describe('a finished row', () => {
  it('opens with RESULT ▾, never REPORT', () => {
    const html = draw('a')
    expect(html).toContain('RESULT ▾</button>')
    expect(html).not.toContain('REPORT')
    expect(html).not.toMatch(/[▼▲]/)
  })
  it('an ended row always carries an age: JUST NOW in its first minute, then 1M AGO, 7H AGO, 2D AGO', () => {
    expect(finishedAge(null, NOW - 20_000)).toBe('just now')
    expect(finishedAge('1m', NOW - 60_000)).toBe('1m ago')
    expect(finishedAge('7h', 0)).toBe('7h ago')
    expect(finishedAge('2d', 0)).toBe('2d ago')
    expect(finishedAge(null, null)).toBeNull()
    expect(finishedAge(null, undefined)).toBeNull()
    const fresh = pane('c', 4, [merc('00000000000000c1', 'paid', { finishedAt: NOW - 5_000 })])
    expect(one([fresh])).toMatch(/<span class="qage" title="[^"]+">just now<\/span>/)
  })
  it('says how long ago it ended, with AGO; a running row shows its clock instead (AT LEAST, when its start is unknown)', () => {
    const html = draw('a')
    expect(html).toMatch(/<span class="qage" title="[^"]+">7h ago<\/span>/)
    expect(html).toMatch(/<span class="qtime "[^>]*>12M 00S<\/span>/)
    expect(html).not.toContain('12m ago')
    const untimed = pane('d', 5, [merc('00000000000000d1', 'working', { startedAt: null })])
    // Under a minute "at least" says nothing.
    expect(one([untimed])).not.toContain('AT LEAST')
    // Not confirmed now: it stands still at the last time it was seen at work.
    const held = pane('f', 7, [merc('00000000000000f1', 'working', { startedAt: NOW - 20 * 60_000, checkedAt: NOW - 5 * 60_000 })])
    expect(one([held])).toMatch(/<span class="qtime tracked"[^>]*>AT LEAST 15M 00S<\/span>/)
    const long = pane('e', 6, [merc('00000000000000e1', 'working', { startedAt: NOW - (H + 4 * 60_000) })])
    expect(one([long])).toMatch(/<span class="qtime "[^>]*>1H 04M<\/span>/)
  })
})

describe('the party head follows the same standard', () => {
  beforeAll(() => vi.stubGlobal('document', { hidden: false }))
  afterAll(() => vi.unstubAllGlobals())
  it('without a feature control: the title and HIDE, no menu button; HIDE is the same control as the quest log\'s', () => {
    const head = partyHead()
    expect(head).toContain('<button type="button" class="rail-mode silk rail-hide"')
    expect(head).not.toContain('rail-menu')
    expect(head).not.toContain('GROUPS')
    const hide = /<button type="button" class="([^"]+)"[^>]*>HIDE<\/button>/
    expect(hide.exec(head)?.[1]).toBe(hide.exec(headOf(draw('a')))?.[1])
  })
})

describe('the shared head classes', () => {
  const css = readFileSync('src/renderer/styles.css', 'utf8')
  it('the switch and the menu button are defined once, in the host, with the same 2px frame', () => {
    expect(css.match(/^\.rail-switch \{/gm)).toHaveLength(1)
    expect(css.match(/^\.rail-menu \{/gm)).toHaveLength(1)
    expect(css).toMatch(/^\.rail-switch \{[^}]*border: 2px solid var\(--hn-ink-small\)/m)
    expect(css).toMatch(/^\.rail-menu \{[^}]*border: 2px solid var\(--hn-ink-small\)/m)
  })
  it('the dead MERCS-label head rules are gone', () => {
    expect(css).not.toContain('rail-modes-k')
    expect(css).not.toContain('rail-sweep')
  })
  it('the quest log is as wide as the party rail', () => {
    expect(css).toMatch(/^\.rail \{ width: 312px;/m)
    // Its scroller is 312px plus the scrollbar's gutter, hung out past its edge, so what it shows is 312px.
    expect(css).toMatch(/^\.quests \{ width: calc\(312px \+ var\(--rail-scrollbar\)\); margin-right: calc\(-1 \* var\(--rail-scrollbar\)\); scrollbar-gutter: stable;/m)
  })
})

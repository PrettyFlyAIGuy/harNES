/**
 * VIEW ▾ ON THE PARTY RAIL, drawn to markup on the demo board; no window.
 * The menu's counts must equal the number of cards printing each word, the
 * filters must draw exactly the cards they name, and the chosen days must move
 * the button's count and the age row together. No card prints an age.
 */
import { NOBODYS } from '@core/questView'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS } from '@core/settings'
import { ACTIVE_ROWS, NO_VIEW, RAIL_ROWS, takeSnapshot, type RailView } from '@core/railView'
import { PartyRail } from '../src/renderer/components/PartyRail'
import { DEMO_PANES } from '../src/main/demo'
import type { Session, Terminal } from '@shared/types'

const H = 3_600_000
const now = Date.now()

/** The demo party as the rail gets it, plus a needs-you pane with no reason and two shells. */
function board(): { sessions: Session[]; terminals: Terminal[] } {
  const sessions = DEMO_PANES.map((d, i) => ({
    id: `demo-${i + 1}`, slot: i + 1, title: d.title, aiTitle: null, cwd: d.cwd, projectSlug: '-x', model: d.model,
    status: d.status, needsReason: d.needsReason, standby: d.standby, context: null, mercs: [], peek: null, contested: false,
    railPinned: false, label: null, lastPromptAt: d.typedHoursAgo === undefined ? null : now - d.typedHoursAgo * H,
    configDir: null, agentId: d.agentId ?? 'claude', kind: 'agent', ports: [],
  })) as unknown as Session[]
  sessions.push({ ...sessions[0]!, id: 'odd', slot: 20, title: 'oddball', status: 'needs-you', needsReason: null, standby: false } as Session)
  const shell = (id: string, slot: number, status: 'working' | 'idle', hours: number): Terminal => ({
    id, slot, title: id, aiTitle: null, status, needsReason: null, kind: 'shell', ports: [], cwd: '/x', railPinned: false,
    label: null, lastPromptAt: now - hours * H,
  }) as unknown as Terminal
  return { sessions, terminals: [shell('sh-run', 21, 'working', 1), shell('sh-quiet', 22, 'idle', 30 * 24)] }
}

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

function draw(view: Partial<RailView> & { menuOpen?: boolean } = {}, days = 7, over: Partial<typeof DEFAULT_SETTINGS> = {}, props: object = {}) {
  const noop = () => {}
  const { sessions, terminals } = board()
  return renderToStaticMarkup(createElement(PartyRail, {
    sessions, terminals, activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: { ...DEFAULT_SETTINGS, unusedDays: days, ...over }, systemId: 'ff1',
    initialView: { ...NO_VIEW, ...view },
    ...props,
  } as never))
}
/** The word each drawn card prints, in order. */
const cardWords = (html: string) => [...html.matchAll(/<span class="pcard-word"><span>([A-Z ]+)<\/span>/g)].map((m) => m[1]!)
const titles = (html: string) => [...html.matchAll(/class="pcard-title[^"]*"[^>]*>([^<]+)</g)].map((m) => m[1]!)
const menuCounts = (html: string) =>
  Object.fromEntries([...html.matchAll(/data-row="([A-Z]+)"[^>]*>.*?<span class="rv-n">(\d+)<\/span>/g)].map((m) => [m[1]!, Number(m[2])]))
const button = (html: string) => /<button[^>]*class="rail-menu silk rail-view"[^>]*>(.*?)<\/button>/.exec(html)?.[1]?.replace(/<[^>]+>/g, '')
const ageRowCount = (html: string) => /<span class="rv-n rv-gold">(\d+)<\/span>/.exec(html)?.[1]

describe('VIEW ▾ on a mixed board', () => {
  it('lists ACTIVE, then six statuses and no NEEDS YOU row, then the age row; the word stale is nowhere', () => {
    const html = draw({ menuOpen: true })
    expect([...html.matchAll(/data-row="([A-Z]+)"/g)].map((m) => m[1])).toEqual(['ACTIVE', ...RAIL_ROWS])
    expect(html).toContain('NOT USED IN')
    // Not in any text, tooltip or label a person can read (a class name is not UI).
    expect(html.replace(/<[^>]*>/g, ' ')).not.toMatch(/stale/i)
    for (const m of html.matchAll(/(?:title|aria-label|placeholder)="([^"]*)"/g)) expect(m[1]).not.toMatch(/stale/i)
  })

  it('every count in the menu equals the number of cards showing that word, 1:1', () => {
    const html = draw({ menuOpen: true })
    const words = cardWords(html)
    // The oddball (needs-you, no reason) prints HELP: no card says NEEDS YOU.
    expect(words).not.toContain('NEEDS YOU')
    expect(html.replace(/<[^>]*>/g, ' ')).not.toContain('NEEDS YOU')
    expect(words.filter((w) => w === 'WORKING').length).toBeGreaterThan(1)
    const shown: Record<string, number> = Object.fromEntries(RAIL_ROWS.map((r) => [r, 0]))
    for (const w of words) shown[w]!++
    const { ACTIVE: active, ...rows } = menuCounts(html)
    expect(rows).toEqual(shown)
    // And they add up to the party: every card is in exactly one row.
    expect(Object.values(rows).reduce((a, b) => a + b, 0)).toBe(words.length)
    // ACTIVE is every card not IDLE or STANDBY.
    expect(active).toBe(words.filter((w) => w !== 'IDLE' && w !== 'STANDBY').length)
    expect(active).toBeGreaterThan(0)
  })

  it('ticking ACTIVE draws every card but IDLE and STANDBY, ticks no row, and counts as one filter', () => {
    const all = cardWords(draw())
    const html = draw({ active: true, menuOpen: true })
    const words = cardWords(html)
    expect(words.length).toBe(menuCounts(html).ACTIVE)
    expect(new Set(words)).toEqual(new Set(all.filter((w) => (ACTIVE_ROWS as readonly string[]).includes(w))))
    expect(words).not.toContain('IDLE')
    expect(words).not.toContain('STANDBY')
    expect(html).toContain(`${words.length} OF ${all.length}`)
    expect(button(html)).toBe('FILTER 1 ▾')
    expect(html).toMatch(/aria-checked="true"[^>]*data-row="ACTIVE"/)
    for (const row of RAIL_ROWS) expect(html, row).toMatch(new RegExp(`aria-checked="false"[^>]*data-row="${row}"`))
    // OR'd with a ticked row: ACTIVE plus IDLE is everything but STANDBY.
    const plusIdle = cardWords(draw({ active: true, show: ['IDLE'] }))
    expect(plusIdle.length).toBe(all.filter((w) => w !== 'STANDBY').length)
    expect(button(draw({ active: true, show: ['IDLE'] }))).toBe('FILTER 2 ▾')
  })

  it('ticking HELP and WORKING draws exactly the cards printing those words, the oddball among them', () => {
    const all = cardWords(draw())
    const html = draw({ show: ['HELP', 'WORKING'] })
    const words = cardWords(html)
    expect(words.length).toBe(all.filter((w) => w === 'HELP' || w === 'WORKING').length)
    expect(new Set(words)).toEqual(new Set(['HELP', 'WORKING']))
    expect(titles(html)).toContain('oddball')
    expect(html).toContain(`${words.length} OF ${all.length}`)
    expect(button(html)).toBe('FILTER 2 ▾')
  })

  it('every row filters to the cards printing its word, and the count matches', () => {
    const counts = menuCounts(draw({ menuOpen: true }))
    for (const row of RAIL_ROWS) {
      const words = cardWords(draw({ show: [row] }))
      expect(words.length, row).toBe(counts[row])
      expect(words.every((w) => w === row), row).toBe(true)
    }
  })

  it('the chosen days move the button and the age row together; no card, terminal or console, prints an age in either size', () => {
    const at7 = draw({ menuOpen: true }, 7)
    const at1 = draw({ menuOpen: true }, 1)
    expect(button(at7)).toBe(`VIEW ${ageRowCount(at7)} ▾`)
    expect(button(at1)).toBe(`VIEW ${ageRowCount(at1)} ▾`)
    expect(Number(ageRowCount(at1))).toBeGreaterThan(Number(ageRowCount(at7)))
    for (const partyDensity of ['cards', 'compact'] as const) {
      const cards = draw({}, 1, { partyDensity }).split('<button').filter((b) => /^[^>]*class="pcard /.test(b)).map((b) => b.split('</button>')[0]!)
      expect(cards.length).toBeGreaterThan(0)
      for (const c of cards) expect(c.replace(/<[^>]*>/g, ' ')).not.toMatch(/\b\d+[mhd]\b|\bago\b/i)
      expect(cards.join('')).not.toMatch(/pcard-age|last typed/i)
    }
    expect(at1).toContain('value="1"')
  })

  it('the age tick lists oldest first; with HELP ticked too it narrows', () => {
    const html = draw({ unused: true }, 1)
    const t = titles(html)
    expect(t[0]).toBe('sh-quiet')
    expect(t.length).toBe(Number(ageRowCount(draw({ menuOpen: true }, 1))))
    expect(cardWords(draw({ unused: true, show: ['HELP'] }, 1)).every((w) => w === 'HELP')).toBe(true)
  })

  it('sorted: one flat list, HELP first, no group headers or pin rule', () => {
    const { sessions, terminals } = board()
    const html = draw({ order: 'status', snapshot: takeSnapshot([...sessions, ...terminals]) })
    const words = cardWords(html)
    const rank = (w: string) => RAIL_ROWS.indexOf(w as never)
    expect(words.map(rank)).toEqual([...words.map(rank)].sort((a, b) => a - b))
    expect(button(html)).toBe('STATUS ▾')
    expect(html).not.toContain('pin-rule')
  })
})

describe('VIEW by agent and model on the demo board', () => {
  it('shows a menu entry for every agent and includes the two plain shells', () => {
    const html = draw({ menuOpen: true })
    expect(html).toContain('aria-label="Agent CLAUDE CODE, 11"')
    expect(html).toContain('aria-label="Agent CODEX, 2"')
    expect(html).toContain('aria-label="Agent SHELL, 2"')
    const filtered = draw({ filters: { agent: ['codex'], model: ['gpt-6.2-sol'] }, menuOpen: true })
    expect(filtered).toContain('1 OF 15')
    expect(filtered).toContain('aria-label="Model SOL 6.2, 1"')
    expect(filtered).toContain('aria-checked="true" aria-label="Agent CODEX, 2"')
    expect(button(filtered)).toBe('FILTER 2 ▾')
  })
  it('labels sorted runs and restores the raw count when filters clear', () => {
    const { sessions, terminals } = board()
    const snapshot = takeSnapshot([...sessions, ...terminals], 'agent')
    const sorted = draw({ order: 'agent', snapshot })
    expect(button(sorted)).toBe('AGENT ▾')
    expect(sorted.match(/class="rv-heading silk"/g)).toHaveLength(3)
    expect(cardWords(sorted)).toHaveLength(15)
    expect(sorted).not.toContain('pin-rule')
  })
})

describe('VIEW by project name', () => {
  it.each([['az', 'A-Z'], ['za', 'Z-A']] as const)('draws %s across agents and shells and marks the active choice', (order, caption) => {
    const { sessions, terminals } = board()
    const panes = [...sessions, ...terminals]
    const html = draw({ order, snapshot: takeSnapshot(panes, order), menuOpen: true })
    const names = panes.map(p => p.title).sort()
    expect(titles(html)).toEqual(order === 'az' ? names : names.reverse())
    expect(button(html)).toBe(caption + ' ▾')
    const selected = html.match(/<button[^>]*role="menuitemradio" aria-checked="true"[^>]*>.*?<\/button>/g)
    expect(selected).toHaveLength(1)
    expect(selected![0]).toContain('>' + caption + '</span>')
  })
})

describe('LATER', () => {
  const closed = { pane: { id: NOBODYS, slot: null, title: 'CLOSED PANES' }, why: 'helpers', helpers: 2, since: 1 }
  const lateWord = 'class="pcard-later silk"'
  it('is on every card that needs you, CLOSED PANES too, with ALL LATER in the head; nowhere else', () => {
    const one = board().sessions[0]!
    const html = draw({}, 7, {}, { needs: [{ pane: one, why: 'help', helpers: 0, since: 1 }, closed], onLater: () => {}, onNext: () => {} })
    expect(html.split(lateWord)).toHaveLength(3)
    expect(html).toContain('ALL LATER')
    expect(html).not.toContain('party-later')
    expect(draw({}, 7, {}, { onLater: () => {} })).not.toContain(lateWord)
  })
  it('folded, it is one line with its number, and its cards are nowhere in the list', () => {
    const [a, b] = board().sessions
    const all = titles(draw())
    const html = draw({}, 7, {}, { away: [a!.id, b!.id, NOBODYS], closedAway: closed, onLater: () => {} })
    expect(/party-later-k[^>]*>(.*?)<\/button>/.exec(html)![1]!.replace(/<[^>]+>/g, '')).toBe('LATER 3 ▸')
    expect(titles(html)).toHaveLength(all.length - 2)
    expect(html).not.toContain('ALL BACK')
    expect(html).not.toContain('CLOSED PANES')
  })
})

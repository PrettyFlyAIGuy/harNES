/**
 * THE PARTY LIST: NEEDS YOU on top, then PARTY in your order;
 * FULL or COMPACT. Pure rules first (core/partyList), then drawn to markup.
 */
import { readFileSync } from 'node:fs'
import { railMatches } from '@core/stage'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  groupSummary, helpersLine, needsSince, needsYouList, needsYouWhy, nextNeedsYou, panesWord, withoutPulled,
} from '@core/partyList'
import { DEFAULT_SETTINGS, cleanSettings } from '@core/settings'
import { attentionSince, mercTally, mercWork } from '@core/subagents'
import { NOBODYS, needsYouCount, yourTurn } from '@core/questView'
import { PartyRail } from '../src/renderer/components/PartyRail'
import { Hud, YOUR_TURN_TITLE, YourTurn } from '../src/renderer/components/Hud'
import { EMPTY_HUD } from '@core/hud'
import { paneMercLists, questEmptyText, questSessions } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'
import type { Mercenary, Session, Terminal } from '@shared/types'

const T = 1_800_000_000_000
const agent = (id: string, status: Session['status'], needsReason: Session['needsReason'] = null, over: Partial<Session> = {}) =>
  ({ id, kind: 'agent' as const, status, needsReason, ...over })
const merc = (id: string, state: Mercenary['state'], over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: `Quest ${id}`, agentType: null, model: null, state, currentTool: null, tokens: 0,
  hasReport: true, finishedAt: state === 'paid' || state === 'left' ? T - 60_000 : null, startedAt: T - 600_000, parentKey: null, ...over,
})
/** A Codex camp whose jobs that left stalled: under the quest log's NEEDS YOU while fresh. */
const codexCamp = (mercs: Mercenary[]): QuestCamp => ({ key: 'hired', title: 'CODEX', agentId: 'codex', mercs, report: async () => null, stalled: (m) => m.state === 'left' })

describe('NEEDS YOU membership', () => {
  it('HELP, FAILED and DONE are their own words; a helper needing you is the fourth reason', () => {
    expect(needsYouWhy(agent('a', 'needs-you', 'asked'), 0)).toBe('help')
    expect(needsYouWhy(agent('a', 'needs-you', 'failed'), 0)).toBe('failed')
    expect(needsYouWhy(agent('a', 'needs-you', 'done'), 0)).toBe('done')
    expect(needsYouWhy(agent('a', 'idle'), 2)).toBe('helpers')
    expect(needsYouWhy(agent('a', 'working'), 1)).toBe('helpers')
  })
  it('a pane at work, idle or on standby with no helper needing you is not in it; a shell never is', () => {
    expect(needsYouWhy(agent('a', 'working'), 0)).toBeNull()
    expect(needsYouWhy(agent('a', 'idle'), 0)).toBeNull()
    expect(needsYouWhy({ ...agent('a', 'needs-you', 'done'), standby: true }, 0)).toBeNull()
    expect(needsYouWhy({ kind: 'shell', status: 'working' }, 3)).toBeNull()
  })
  it('its own word outranks its helpers, and the wait is from the older of the two', () => {
    expect(needsYouWhy(agent('a', 'needs-you', 'asked'), 4)).toBe('help')
    expect(needsSince('help', T - 10_000, T - 50_000, 4)).toBe(T - 50_000)
    expect(needsSince('help', T - 10_000, null, 0)).toBe(T - 10_000)
    expect(needsSince('helpers', T - 10_000, T - 5_000, 1)).toBe(T - 5_000)
    // No helper row says when: the status change it has.
    expect(needsSince('helpers', T - 10_000, null, 1)).toBe(T - 10_000)
    expect(needsSince('done', null, null, 0)).toBeNull()
  })
  it('the quest count is the quest log\'s NEEDS YOU count (core/questView), through the same tally the card\'s "!" reads', () => {
    const own = [merc('a0000000000000001', 'working')]
    const jobs = [merc('j1', 'left', { finishedAt: T - 90_000 }), merc('j2', 'left', { finishedAt: T - 30_000 }), merc('j3', 'working')]
    const s = { id: 'p', slot: 12, title: 'moonstone', agentId: 'claude', kind: 'agent', mercs: own, status: 'idle', needsReason: null } as unknown as Session
    const camps = [codexCamp(jobs)]
    const lists = paneMercLists(s, camps)
    const tally = mercTally(lists, T)
    // The quest log's own NEEDS YOU rule (drawn rows are pinned against it in test/questView.test.ts).
    expect(tally.attention).toBe(2)
    expect(needsYouCount(lists, T)).toBe(tally.attention)
    // NEEDS YOU takes the same number, and dates it from the oldest of those rows.
    const list = needsYouList([s], () => ({ count: tally.attention, since: attentionSince(lists, T) }))
    expect(list).toEqual([{ pane: s, why: 'helpers', helpers: 2, since: T - 90_000 }])
    // And the card in NEEDS YOU prints it once, on its red last line: not again on the status row.
    const card = drawRail([s], { needs: list, tally: () => tally })
    expect(card).not.toContain('class="pcard-you"')
    expect(card).toMatch(/class="pcard-peek pcard-why silk"><svg class="bang-mark"[^]*?<\/svg>2 QUESTS NEED YOU</)
    expect(card).toContain('aria-label="!"')
  })
  it('without the red line, "! n" is on the status row: its own mark, the cluster\'s first item (the last to go)', () => {
    const own = [merc('a0000000000000001', 'working')]
    const s = { id: 'p', slot: 12, title: 'moonstone', agentId: 'claude', kind: 'agent', mercs: own, status: 'needs-you', needsReason: 'asked', statusSince: T - 9_000 } as unknown as Session
    const tally = { ...mercWork([{ kind: 'own', mercs: own }]), done: 0, doneBy: [], doneTokens: 0, atWork: 1, idle: 0, attention: 1, history: 0 }
    const list = needsYouList([s], () => ({ count: 1, since: T - 9_000 }))
    expect(list[0]?.why).toBe('help')
    for (const partyDensity of ['cards', 'compact'] as const) {
      const html = drawRail([s], { needs: list, tally: () => tally, settings: { ...DEFAULT_SETTINGS, partyDensity } })
      const meta = /<span class="pcard-meta">([^]*?)<span class="pcard-foot">/.exec(html)?.[1] ?? ''
      // "! 1" (bang mark and number in one span), then the rest; the cluster ends the row.
      expect(meta).toMatch(/<span class="pcard-run silk"><span class="pcard-you" title="1 quest needs you"><svg class="bang-mark"[^]*?<\/svg>1<\/span>/)
      expect(meta).not.toMatch(/WAITING|pcard-wait/)
      expect(html).not.toContain('pcard-why')
    }
  })
})

describe('NEEDS YOU order and wait', () => {
  it('longest wait first; a pane whose start is not known goes last, in the order given', () => {
    const panes = [
      agent('new', 'needs-you', 'asked', { statusSince: T - 5_000 }),
      agent('unknown', 'needs-you', 'done', { statusSince: null }),
      agent('old', 'needs-you', 'failed', { statusSince: T - 500_000 }),
      agent('quiet', 'idle', null, { statusSince: T - 900_000 }),
      agent('helped', 'idle', null, { statusSince: T - 900_000 }),
    ]
    const list = needsYouList(panes, (id) => (id === 'helped' ? { count: 1, since: T - 60_000 } : { count: 0, since: null }))
    expect(list.map((e) => e.pane.id)).toEqual(['old', 'helped', 'new', 'unknown'])
  })
  it('the quests line is singular for one', () => {
    expect(helpersLine(1)).toBe('1 QUEST NEEDS YOU')
    expect(helpersLine(3)).toBe('3 QUESTS NEED YOU')
  })
})

describe('NEXT', () => {
  it('opens the longest wait, then walks the section, round to the top', () => {
    const order = ['a', 'b', 'c']
    expect(nextNeedsYou(order, null)).toBe('a')
    expect(nextNeedsYou(order, 'elsewhere')).toBe('a')
    expect(nextNeedsYou(order, 'a')).toBe('b')
    expect(nextNeedsYou(order, 'c')).toBe('a')
    expect(nextNeedsYou([], 'a')).toBeNull()
  })
  it('after CLOSED PANES it skips the pane already on the stage, so every press does something', () => {
    // a on the stage, the log opened on the closed panes' rows, NEXT again.
    expect(nextNeedsYou(['a', NOBODYS], 'a', 'a')).toBe(NOBODYS)
    expect(nextNeedsYou(['a', NOBODYS], NOBODYS, 'a')).toBe(NOBODYS)
    expect(nextNeedsYou(['a', 'b', NOBODYS], NOBODYS, 'a')).toBe('b')
    expect(nextNeedsYou([NOBODYS, 'b'], NOBODYS, 'a')).toBe('b')
  })
  it('a DONE that leaves on being opened hands NEXT the new longest wait', () => {
    // a was DONE, opened, now IDLE: gone from the section.
    expect(nextNeedsYou(['b', 'c'], 'a')).toBe('b')
  })
})

describe('COMPACT', () => {
  const compact = { ...DEFAULT_SETTINGS, partyDensity: 'compact' as const }
  /** One card's button: its class list and its markup. */
  const card = (html: string, title: string) =>
    new RegExp(`<button[^>]*class="(pcard [^"]*)"[^>]*>((?:(?!</button>).)*>${title}<(?:(?!</button>).)*)</button>`).exec(html)
  it('every pane below NEEDS YOU is the compact card: slot and name, status and counts, last line and age', () => {
    const w = session({ id: 'w', slot: 12, title: 'moonstone', status: 'working', peek: 'Running the tests', railPinned: true,
      context: { used: 50_000, limit: 200_000 } as never, access: { word: 'NO PROMPTS', text: 'Runs without asking' }, mercs: [
        { agentId: 'm1', label: 'q', agentType: null, model: null, state: 'working', currentTool: null, tokens: 0, hasReport: false, finishedAt: null, startedAt: Date.now() - 60_000, parentKey: null } as Mercenary,
      ] })
    const q = session({ id: 'q', slot: 5, title: 'quiet', status: 'idle', aiTitle: 'Old topic' })
    const html = drawRail([w, q], { activeId: 'w', settings: compact })
    const sw = card(html, 'moonstone')
    expect(sw?.[1]).toMatch(/\bcompact\b/)
    expect(sw?.[1]).toMatch(/\bactive\b/)
    expect(sw?.[2]).toContain('<span class="party-slot silk">P12</span>')
    expect(sw?.[2]).toContain('WORKING')
    expect(sw?.[2]).toContain('NO PROMPTS')
    expect(sw?.[2]).toContain('merc-chip')
    expect(sw?.[2]).toContain('Running the tests')
    // No model chip, no CTX bar, and no helper band even on the pane you are viewing.
    expect(sw?.[2]).not.toContain('class="ctx')
    expect(sw?.[2]).not.toContain('pcard-mdl')
    expect(html).not.toContain('class="band"')
    // Quiet panes are the same compact card, not a row.
    const sq = card(html, 'quiet')
    expect(sq?.[1]).toMatch(/\bcompact\b/)
    expect(sq?.[2]).toContain('P5')
    expect(sq?.[2]).toContain('Old topic')
    expect(html).not.toContain('prow')
    expect(html).toContain('class="rail-list party-compact"')
  })
  it('a shell is a compact card with its slot', () => {
    const t = { id: 't', kind: 'shell', slot: 7, title: 'zsh', cwd: '/p', status: 'idle', railPinned: false, label: null } as unknown as Terminal
    const html = drawRail([], { terminals: [t], settings: compact })
    expect(html).toMatch(/class="pcard shellcard idle compact"/)
    expect(html).toContain('<span class="party-slot silk">P7</span>')
  })
  it('a terminal whose agent exited with a quest needing you is the terminal card, red, once: no agent mark, class, model or CTX', () => {
    const t = { id: 't', kind: 'shell', slot: 7, title: 'zsh', cwd: '/p', status: 'idle', railPinned: false, label: null, mercs: [merc('a0000000000000001', 'left')] } as unknown as Terminal
    const needs = needsYouList(questSessions([], [t]), () => ({ count: 1, since: T }))
    expect(needs.map((e) => e.why)).toEqual(['helpers'])
    for (const settings of [DEFAULT_SETTINGS, compact]) {
      const html = drawRail([], { terminals: [t], needs, settings })
      expect(html.match(/class="pcard /g)).toHaveLength(1)
      expect(html).toMatch(/class="pcard shellcard idle in-needs/)
      expect(html).toContain('<span class="shell-slot">&gt;_</span>')
      expect(html).toMatch(/pcard-why silk"><svg class="bang-mark"[^]*?<\/svg>1 QUEST NEEDS YOU</)
      expect(html).not.toMatch(/CLAUDE|CODEX|class="ctx|pcard-mdl|harness|<img/i)
    }
    // Out of NEEDS YOU it is the ordinary card.
    expect(drawRail([], { terminals: [t] })).not.toMatch(/in-needs|pcard-why/)
  })
  it('FULL draws full cards, with the slot before the name as COMPACT has it, and no compact class', () => {
    const html = drawRail([session({ id: 'w', slot: 12, title: 'moonstone', context: { used: 1, limit: 10 } as never })], {})
    expect(html).not.toMatch(/class="pcard [^"]*compact/)
    expect(html).toMatch(/<span class="party-slot silk">P12<\/span><span class="pcard-name[^>]*>.*?moonstone/)
    const t = { id: 't', kind: 'shell', slot: 7, title: 'zsh', cwd: '/p', status: 'idle', railPinned: false, label: null } as unknown as Terminal
    expect(drawRail([], { terminals: [t] })).toContain('<span class="party-slot silk">P7</span>')
    expect(html).toContain('class="ctx')
    expect(html).toContain('pcard-mdl')
  })
})

describe('the drawn list', () => {
  it('PARTY heading only when NEEDS YOU has a pane; a pane in NEEDS YOU is drawn once', () => {
    const help = session({ id: 'h', slot: 4, title: 'arcade', status: 'needs-you', needsReason: 'asked', statusSince: Date.now() - 724_000 })
    const idle = session({ id: 'i', slot: 1, title: 'harnes', status: 'idle' })
    const none = drawRail([help, idle], {})
    expect(none).not.toContain('party-head')
    const list = needsYouList([help, idle], () => ({ count: 0, since: null }))
    const some = drawRail([help, idle], { needs: list, onNext: () => {} })
    expect(some).toContain('NEEDS YOU <span class="party-head-n">1</span>')
    expect(some).toMatch(/<span class="party-head-k">PARTY<\/span>/)
    expect(some.match(/>arcade</g)).toHaveLength(1)
    expect(some).toMatch(/class="pcard [^"]*in-needs/)
    // No waiting time on the card or in its tooltip.
    expect(some).not.toMatch(/waiting|12:0\d/i)
    // NEEDS YOU comes before PARTY, and the help card before the idle one.
    expect(some.indexOf('>arcade<')).toBeLessThan(some.indexOf('party-head-k">PARTY'))
    expect(some.indexOf('party-head-k">PARTY')).toBeLessThan(some.indexOf('>harnes<'))
    // NEXT, framed, with its key.
    expect(some).toMatch(/class="rail-mode silk party-next"[^>]*>NEXT/)
  })
  it('NEEDS YOU cards are compact under COMPACT too: one card size in one list', () => {
    const help = session({ id: 'h', slot: 4, title: 'arcade', status: 'needs-you', needsReason: 'asked', statusSince: Date.now() - 5_000 })
    const html = drawRail([help, session({ id: 'i', slot: 1, title: 'harnes' })], {
      needs: needsYouList([help], () => ({ count: 0, since: null })), settings: { ...DEFAULT_SETTINGS, partyDensity: 'compact' },
    })
    // The red frame, the slot; no timer, CTX bar or model chip.
    expect(html).toMatch(/class="pcard needs-you in-needs compact"/)
    expect(html).toContain('<span class="party-slot silk">P4</span>')
    expect(html).not.toMatch(/WAITING|00:0\d/)
    expect(html).not.toContain('class="ctx')
    expect(html).not.toContain('pcard-mdl')
    expect(html).toMatch(/class="pcard idle compact"/)
  })
  it('NEEDS YOU cards stay full cards under FULL', () => {
    const help = session({ id: 'h', slot: 4, title: 'arcade', status: 'needs-you', needsReason: 'asked', statusSince: Date.now() - 5_000 })
    const html = drawRail([help], { needs: needsYouList([help], () => ({ count: 0, since: null })) })
    expect(html).toMatch(/class="pcard needs-you in-needs"/)
    expect(html).toContain('class="ctx')
  })
  it('the FULL | COMPACT switch sits under FIND; NOW, ALL, QUIET and ROWS are gone', () => {
    const html = drawRail([session({ id: 'a', slot: 1 }), session({ id: 'b', slot: 2, title: 'two' })], {})
    expect(html).toMatch(/aria-label="Party size"><button type="button" class="on" aria-pressed="true"[^>]*>FULL<\/button><button[^>]*>COMPACT</)
    expect(html).not.toMatch(/>NOW |>ALL \d|QUIET<|ON STAGE|NEW REPLIES|CHOOSE ALL|>ROWS</)
  })
})

describe('FULL | COMPACT is saved', () => {
  it('defaults to FULL, keeps COMPACT, opens a saved ROWS as COMPACT, and drops a word it does not know', () => {
    expect(DEFAULT_SETTINGS.partyDensity).toBe('cards')
    expect(cleanSettings({ partyDensity: 'compact' }).partyDensity).toBe('compact')
    expect(cleanSettings({ partyDensity: 'rows' }).partyDensity).toBe('compact')
    expect(cleanSettings({ partyDensity: 'tiny' }).partyDensity).toBe('cards')
    expect(cleanSettings({}).partyDensity).toBe('cards')
  })
})

describe('group bars', () => {
  const ids = ['a', 'b', 'c', 'd']
  const working = new Set(['a', 'b'])
  const atWork: Record<string, number> = { a: 2, b: 1, d: 4 }
  it('counts every pane; a shut bar sums the WORKING panes and mercs at work it hides, not the ones pulled up', () => {
    const o = (pulled: string[]) => ({ pulled: (id: string) => pulled.includes(id), working: (id: string) => working.has(id), atWork: (id: string) => atWork[id] ?? 0 })
    expect(groupSummary(ids, o([]))).toEqual({ panes: 4, working: 2, helpers: 7 })
    expect(groupSummary(ids, o(['b', 'd']))).toEqual({ panes: 4, working: 1, helpers: 2 })
    expect(groupSummary(['c'], o([]))).toEqual({ panes: 1, working: 0, helpers: 0 })
    expect(panesWord(1)).toBe('1 PANE')
    expect(panesWord(5)).toBe('5 PANES')
  })
  it('a group whose every card was pulled up keeps its bar; the favorites edge goes with the last favorite', () => {
    const drawn = [
      { kind: 'agents', items: [{ id: 'f' }] }, { kind: 'rule' },
      { kind: 'section', id: 'g' }, { kind: 'agents', items: [{ id: 'x' }] },
      { kind: 'section', id: null }, { kind: 'shell', pane: { id: 's' } }, { kind: 'agents', items: [{ id: 'y' }, { id: 'z' }] },
    ]
    expect(withoutPulled(drawn, new Set(['f', 'x', 's', 'y']))).toEqual([
      { kind: 'section', id: 'g' }, { kind: 'section', id: null }, { kind: 'agents', items: [{ id: 'z' }] },
    ])
    expect(withoutPulled(drawn, new Set())).toEqual(drawn)
  })
})

describe('the quest log, empty', () => {
  it('NO ACTIVE QUESTS over every pane, NO ACTIVE QUESTS IN P12 following one', () => {
    expect(questEmptyText(null)).toBe('NO ACTIVE QUESTS')
    expect(questEmptyText({ slot: 12 })).toBe('NO ACTIVE QUESTS IN P12')
  })
})

describe('CLOSED PANES: quests whose pane is closed or unknown', () => {
  const help = () => session({ id: 'h', slot: 2, title: 'tidepool', status: 'needs-you', needsReason: 'asked', statusSince: T - 1_000 })
  const old = () => session({ id: 'f', slot: 6, title: 'scratch', status: 'needs-you', needsReason: 'failed', statusSince: T - 90_000 })
  const panes = () => [help(), old(), session({ id: 'i', slot: 1, title: 'harnes', status: 'idle' })]
  const turnOf = (count: number, since: number | null = count ? T - 50_000 : null) => yourTurn(needsYouList(panes(), () => ({ count: 0, since: null })), { count, since })
  const needsPart = (html: string) => html.slice(html.indexOf('party-head-n'), html.indexOf('party-head-k">PARTY'))
  const both = [DEFAULT_SETTINGS, { ...DEFAULT_SETTINGS, partyDensity: 'compact' as const }]
  const closedTitle = turnOf(1).find((e) => e.pane.id === NOBODYS)!.pane.title

  it('the NEEDS YOU number, the cards under it and YOUR TURN agree, with and without such quests, in both sizes', () => {
    for (const settings of both) for (const count of [0, 1, 2, 7]) {
      const turn = turnOf(count)
      const rail = needsPart(drawRail(panes(), { needs: turn, settings }))
      const tile = renderToStaticMarkup(createElement(Hud, { hud: EMPTY_HUD, systemId: 'ff1', sessions: [], startedAt: T, onHome: null, needs: turn } as never))
      const said = Number(/party-head-n">(\d+)</.exec(rail)?.[1])
      expect(said).toBe(count ? 3 : 2)
      expect(rail.match(/class="pcard /g)).toHaveLength(said)
      expect(rail.match(/in-needs/g)).toHaveLength(said)
      expect(Number(/yt-n">(\d+)</.exec(tile)?.[1])).toBe(said)
    }
  })
  it('is one plain red card with its line, in its place by age: no agent mark, class, model, CTX, status or slot', () => {
    for (const settings of both) {
      const rail = needsPart(drawRail(panes(), { needs: turnOf(2), settings }))
      const at = ['>scratch<', `>${closedTitle}<`, '>tidepool<'].map((x) => rail.indexOf(x))
      expect(at).not.toContain(-1)
      expect(at).toEqual([...at].sort((a, b) => a - b))
      const card = rail.split('<button').find((c) => c.includes(`>${closedTitle}<`))!.split('</button>')[0]!
      expect(card).toMatch(/class="pcard shellcard idle in-needs/)
      expect(card).toMatch(/pcard-why silk"><svg class="bang-mark"[^]*?<\/svg>2 QUESTS NEED YOU</)
      expect(card).not.toMatch(/CLAUDE|CODEX|harness|class="ctx|pcard-mdl|pcard-status|party-slot|<img/i)
    }
  })
  it('FIND finds it by its name and by the quest log\'s own box names; other words leave it out', () => {
    // The box is typed into, so the rule is read from the words the rail matches it on.
    const src = readFileSync(new URL('../src/renderer/components/PartyRail.tsx', import.meta.url), 'utf8')
    expect(src).toContain("railMatches(find.words, [title, 'PANE CLOSED', 'UNKNOWN PANE'])")
    for (const q of ['unknown', 'closed', 'panes']) expect(railMatches(q, [closedTitle, 'PANE CLOSED', 'UNKNOWN PANE']), q).toBe(true)
    expect(railMatches('tidepool', [closedTitle, 'PANE CLOSED', 'UNKNOWN PANE'])).toBe(false)
  })
  it('is not there when no such quest needs you', () => {
    expect(drawRail(panes(), { needs: turnOf(0) })).not.toContain(`>${closedTitle}<`)
  })
})

/* ------------------------------------------------------------- drawing */

beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())

describe('YOUR TURN, the top bar tile', () => {
  const hud = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(Hud, {
    hud: EMPTY_HUD, systemId: 'ff1', sessions: [], startedAt: T, onHome: null, ...props,
  } as never))
  const board = () => {
    const help = session({ id: 'h', slot: 2, title: 'tidepool', status: 'needs-you', needsReason: 'asked', statusSince: T - 724_000 })
    const failed = session({ id: 'f', slot: 6, title: 'scratch', status: 'needs-you', needsReason: 'failed', statusSince: T - 10_000 })
    const idle = session({ id: 'i', slot: 1, title: 'harnes', status: 'idle' })
    return [help, failed, idle]
  }
  it('reads the count, the longest wait\'s slot and name, and no time', () => {
    const needs = needsYouList(board(), () => ({ count: 0, since: null }))
    const html = hud({ needs })
    expect(html).toContain('<span class="now-k silk">YOUR TURN</span>')
    expect(html).toMatch(/<span class="yt-n">2<\/span><span class="now-slot">P2<\/span><span class="yt-name">tidepool<\/span><\/span><\/button>/)
    expect(html).toContain(`title="${YOUR_TURN_TITLE}"`)
    expect(html).not.toMatch(/VIEWING|ON STAGE|ALL CLEAR/)
    // The HELP and FAILED chips it replaced are gone.
    expect(html).not.toContain('who-one')
  })
  it('an entry with no slot (DETACHED) is its name alone, no P number', () => {
    const html = hud({ needs: [{ pane: { id: 'orphan', slot: null, title: 'DETACHED' }, why: 'helpers', helpers: 1, since: T }] })
    expect(html).toMatch(/<span class="yt-n">1<\/span><span class="yt-name">DETACHED<\/span>/)
  })
  it('names the one a press opens: on the longest wait already, that is the next', () => {
    const needs = needsYouList(board(), () => ({ count: 0, since: null }))
    const order = needs.map((e) => e.pane.id)
    for (const active of ['i', 'h', 'f', null]) {
      const next = nextNeedsYou(order, active)
      const named = needs.find((e) => e.pane.id === next)!.pane
      expect(hud({ needs, next }), String(active)).toMatch(new RegExp(`<span class="yt-n">2</span><span class="now-slot">P${named.slot}</span><span class="yt-name">${named.title}</span>`))
    }
    expect(nextNeedsYou(order, 'h')).toBe('f')
  })
  it('the number is not of closed panes but of what needs you', () => {
    const html = hud({ needs: [{ pane: { id: NOBODYS, slot: null, title: 'CLOSED PANES' }, why: 'helpers', helpers: 3, since: T }], next: NOBODYS })
    expect(html).toContain('<span class="yt-n">1</span><span class="yt-name">CLOSED PANES’ QUESTS</span>')
  })
  it('reads ALL CLEAR, dim and not a button, when nothing needs you', () => {
    const html = hud({ needs: [] })
    expect(html).toMatch(/<div class="now yourturn"[^>]*><span class="now-k silk">YOUR TURN<\/span><span class="now-v silk empty">ALL CLEAR<\/span><\/div>/)
    expect(hud({})).toContain('ALL CLEAR')
  })
  it('a click is NEXT: the very handler ⌘G calls', () => {
    let calls = 0
    const onNext = () => { calls++ }
    const needs = needsYouList(board(), () => ({ count: 0, since: null }))
    const tile = YourTurn({ needs, onNext }) as unknown as { type: string; props: { onClick: () => void } }
    expect(tile.type).toBe('button')
    tile.props.onClick()
    tile.props.onClick()
    expect(calls).toBe(2)
    // Nothing waiting, nothing to press.
    expect((YourTurn({ needs: [], onNext }) as unknown as { type: string }).type).toBe('div')
  })
  it('its count is the party list\'s NEEDS YOU count', () => {
    const panes = board()
    const needs = needsYouList(panes, () => ({ count: 0, since: null }))
    const top = /<span class="yt-n">(\d+)<\/span>/.exec(hud({ needs }))?.[1]
    const rail = /<span class="party-head-n">(\d+)<\/span>/.exec(drawRail(panes, { needs }))?.[1]
    expect(top).toBe('2')
    expect(rail).toBe(top)
  })
})

function session(over: Partial<Session> = {}): Session {
  return {
    id: 'p', slot: 3, title: 'harNES', aiTitle: null, cwd: '/p/harNES', projectSlug: '-p-harNES', model: 'claude-fable-5-2',
    status: 'idle', needsReason: null, context: null, mercs: [], peek: null, contested: false, railPinned: false, label: null,
    lastPromptAt: Date.now() - 60_000, configDir: null, agentId: 'claude', kind: 'agent', ports: [], ...over,
  } as Session
}

function drawRail(sessions: Session[], props: Record<string, unknown> & { terminals?: Terminal[] }): string {
  const noop = () => {}
  return renderToStaticMarkup(createElement(PartyRail, {
    sessions, activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop,
    onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop,
    settings: DEFAULT_SETTINGS, systemId: 'ff1',
    tally: (id: string) => {
      const s = sessions.find((x) => x.id === id)
      return { ...mercWork([{ kind: 'own', mercs: s?.mercs ?? [] }]), done: 0, doneBy: [], doneTokens: 0, atWork: 0, idle: 0, attention: 0, history: 0 }
    },
    ...props,
  } as never))
}

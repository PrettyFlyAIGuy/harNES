/**
 * The demo party exists to answer one question a contact sheet cannot: do twelve
 * silhouettes read apart in a COLUMN, at rail size, next to each other. That only
 * works if the party is actually the whole cast, so this pins the coverage.
 *
 * The bodies are derived here exactly as they are for a real session - family
 * from the model, variant from the pane id - so the demo proves the real
 * derivation instead of bypassing it with a hand-assigned sprite.
 */

import { describe, expect, it, vi } from 'vitest'
import { ALL_ARCHETYPES, archetypeFor } from '@core/archetypes'
import { DEMO_CATALOG, DEMO_PANES, demoAsks, demoReport, demoScreen, demoWrap, startDemo } from '../src/main/demo'
import { TRAILER_PANES, TRAILER_SCENE } from '../src/main/demoTrailer'
import type { Pane } from '../src/main/panes'
import type { Board } from '../src/main/board'
import { EMPTY_STAGE } from '@core/stage'
import { isToken } from '@core/models'
import { atQuestion } from '@core/cast'
import { peekLine } from '@core/status'
import RECORDED from './fixtures/questions.json'
import { agentKey, attentionSince } from '@core/subagents'
import { needsYouList } from '@core/partyList'
import { needsYouCount } from '@core/questView'

/** The id `startDemo` gives the pane at this index. Must match main/index.ts. */
const idFor = (i: number) => `demo-${i + 1}`

describe('the demo party', () => {
  it('draws every archetype exactly once', () => {
    const drawn = DEMO_PANES.map((d, i) => archetypeFor(d.startModel ?? d.model, idFor(i)))
    expect(new Set(drawn).size).toBe(drawn.length)
    expect([...drawn].sort()).toEqual([...ALL_ARCHETYPES].sort())
  })

  it('shows both true interventions and a done that is not one', () => {
    const reasons = DEMO_PANES.filter((d) => d.status === 'needs-you').map((d) => d.needsReason)
    // asked and failed are the two that jump; done is the one that must NOT,
    // and a demo without it cannot show the difference.
    expect(reasons).toContain('asked')
    expect(reasons).toContain('failed')
    expect(reasons).toContain('done')
  })

  it('spans the context gauge from nearly-full to nearly-empty', () => {
    const ctx = DEMO_PANES.map((d) => d.ctxPct)
    expect(Math.min(...ctx)).toBeLessThanOrEqual(10)
    expect(Math.max(...ctx)).toBeGreaterThanOrEqual(90)
  })

  it('gives every pane a screen, and puts exactly two of them in one folder', () => {
    for (const d of DEMO_PANES) expect(d.screen.length).toBeGreaterThan(0)
    // TWO CONSOLES IN ONE TREE is a state you cannot summon on demand to look
    // at, which is what this board is for: it is what the contested mark on a
    // party card reports. Exactly one such pair, so the board shows the case
    // without the rail filling up with warnings.
    const byCwd = new Map<string, number>()
    for (const d of DEMO_PANES) byCwd.set(d.cwd, (byCwd.get(d.cwd) ?? 0) + 1)
    const shared = [...byCwd.values()].filter((n) => n > 1)
    expect(shared).toEqual([2])
    expect(byCwd.size).toBe(DEMO_PANES.length - 1)
  })
})


describe('the demo shows the states a booklet photographs', () => {
  it('gives every finished merc with a report a stated final message', () => {
    for (const d of DEMO_PANES) {
      for (const m of d.mercs.filter((x) => x.hasReport)) {
        const r = demoReport(d, agentKey(m.agentId)!)
        expect(r?.text, `${d.title} / ${m.label}`).toBeTruthy()
        expect(r?.asked).toBeTruthy()
        // No record behind it: SHOW RECORD has no file to reveal.
        expect(r?.file).toBeNull()
      }
    }
    // A merc with no stated report reads as one, not as someone else's.
    expect(demoReport(DEMO_PANES[0]!, 'ffffffffff')).toBeNull()
  })

  it('names an attempt on every finished helper, so its row offers RESULT and CLEAR', async () => {
    const { markable } = await import('../src/renderer/components/QuestRail')
    const { OWN_CAMP } = await import('@core/quests')
    for (const d of DEMO_PANES) {
      for (const m of d.mercs.filter((x) => x.state === 'paid' || x.state === 'left')) {
        expect(m.attempt, `${d.title} / ${m.label}`).toMatch(/^demo:/)
        expect(markable(OWN_CAMP, m), `${d.title} / ${m.label}`).toBe(true)
      }
    }
  })

  it('has one pane serving a port, and one in STANDBY that is not the one on stage', () => {
    const served = DEMO_PANES.filter((d) => (d.ports ?? []).length > 0)
    expect(served).toHaveLength(1)
    expect(served[0]!.ports![0]).toMatchObject({ port: expect.any(Number), role: 'front' })
    const parked = DEMO_PANES.map((d, i) => [d, i] as const).filter(([d]) => d.standby)
    expect(parked).toHaveLength(1)
    expect(parked[0]![1]).not.toBe(0)
  })
})

describe('the demo model catalogue', () => {
  it('is fixed, offers both agents, and every name is safe to launch on', () => {
    expect(Object.keys(DEMO_CATALOG).sort()).toEqual(['claude', 'codex'])
    for (const m of DEMO_CATALOG['codex']!.models) {
      expect(isToken(m.id)).toBe(true)
      for (const e of m.efforts) expect(isToken(e)).toBe(true)
    }
    expect(DEMO_CATALOG['codex']!.models.map((m) => m.id)).toContain(DEMO_CATALOG['codex']!.auto.model)
  })

  it('uses the real Codex naming scheme, one model per level, AUTO on sol at medium', () => {
    expect(DEMO_CATALOG['codex']!.models.map((m) => m.id)).toEqual(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna'])
    expect(DEMO_CATALOG['codex']!.auto).toEqual({ model: 'gpt-6.2-sol', effort: 'medium' })
  })
})

describe('the trailer scene (HARNES_DEMO_SCENE=trailer)', () => {
  it('is an ordinary afternoon on varied projects, with both harnesses', () => {
    const names = TRAILER_PANES.map((d) => d.title)
    expect(names).toEqual(expect.arrayContaining(['cavernrun', 'folio-web', 'meals-ios']))
    expect(new Set(TRAILER_PANES.map((d) => d.cwd)).size).toBe(TRAILER_PANES.length)
    expect(TRAILER_PANES.some((d) => d.agentId === 'codex')).toBe(true)
    expect(TRAILER_PANES.some((d) => (d.agentId ?? 'claude') !== 'codex')).toBe(true)
    for (const d of TRAILER_PANES) expect(d.screen.length).toBeGreaterThan(0)
  })

  it('has one card asking, mercenaries working on the stage pane, and a spread of context', () => {
    expect(TRAILER_PANES.filter((d) => d.needsReason === 'asked')).toHaveLength(1)
    expect(TRAILER_PANES[0]!.mercs.filter((m) => m.state === 'working').length).toBeGreaterThanOrEqual(2)
    const ctx = TRAILER_PANES.map((d) => d.ctxPct)
    expect(Math.min(...ctx)).toBeLessThanOrEqual(20)
    expect(Math.max(...ctx)).toBeGreaterThanOrEqual(80)
  })

  it('builds its own party, without the split, only when asked for', () => {
    const run = (env: Record<string, string>) => {
      const panes = new Map<string, Pane>()
      const board: Board = { stage: EMPTY_STAGE }
      startDemo(env, { panes, board, paint: () => {}, features: () => {}, push: () => {} })
      return { titles: [...panes.values()].map((p) => p.demo?.title), board }
    }
    vi.useFakeTimers()
    try {
      const trailer = run({ HARNES_DEMO_SCENE: TRAILER_SCENE })
      expect(trailer.titles).toEqual(TRAILER_PANES.map((d) => d.title))
      const booklet = run({})
      expect(booklet.titles).toEqual(DEMO_PANES.map((d) => d.title))
      expect(trailer.board.stage.active).toBe('demo-1')
      expect([...trailer.board.stage.pinned]).not.toContain('demo-2')
      expect([...booklet.board.stage.pinned]).toContain('demo-2')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a demo screen is drawn as the agents draw theirs, at the width its pane has', () => {
  const ALL = [...DEMO_PANES, ...TRAILER_PANES]
  const bare = (s: string) => s.replace(/\s+/g, ' ').trim()
  it.each([34, 40, 45, 52, 60, 72, 80, 120])('%s columns: no word is cut, no row is too long, no word is lost', (cols) => {
    for (const d of ALL) {
      const rows = demoScreen(d, cols).split('\r\n')
      for (const row of rows) expect([...row].length, `${d.title}: ${row}`).toBeLessThanOrEqual(cols)
      // The timer may leave its end out; everything else is all there, in order.
      const said = d.screen.filter((l) => !/… \(/.test(l)).join(' ')
      expect(bare(rows.filter((l) => !/…(?: \(|$)/.test(l) || /^[●•]/.test(l.trim())).join(' ')), d.title).toBe(bare(said))
    }
  })
  it('later rows stand under the text, not under the mark', () => {
    expect(demoWrap('● one two three four', 11)).toEqual(['● one two', '  three', '  four'])
    expect(demoWrap('  ⎿ one two three', 12)).toEqual(['  ⎿ one two', '    three'])
    expect(demoWrap('', 10)).toEqual([''])
    expect(demoWrap('> ', 10)).toEqual(['> '])
  })
  it('the timer stays on one line, and gives up its end first', () => {
    const t = '  Hyperspacing… (2m 14s · ↓ 8.1k tokens)'
    expect(demoWrap(t, 45)).toEqual([t])
    expect(demoWrap(t, 34)).toEqual(['  Hyperspacing… (2m 14s)'])
    expect(demoWrap(t, 20)).toEqual(['  Hyperspacing…'])
  })
  it('no paragraph is broken by hand: that is where a break stood in the middle of a pane', () => {
    for (const d of ALL) d.screen.forEach((l, i) => { if (/^ {2}[a-z]/.test(l)) expect(d.screen[i - 1], `${d.title}: ${l}`).toBe('') })
  })
})

it('NEEDS YOU starts with a plain HELP, which YOUR TURN names; the WORKING pane with a result nobody collected comes last', () => {
  vi.useFakeTimers()
  try {
    const panes = new Map<string, Pane>()
    startDemo({}, { panes, board: { stage: EMPTY_STAGE }, paint: () => {}, features: () => {}, push: () => {} })
    const asks = demoAsks(panes.values())
    const now = Date.now()
    const list = needsYouList(
      [...panes.values()].map((p) => ({ id: p.id, title: p.demo!.title, kind: 'agent' as const, status: p.demo!.status, needsReason: p.demo!.needsReason, statusSince: p.statusSince, standby: p.demo!.standby })) as never,
      (id) => {
        const demo = panes.get(id)!.demo!
        const lists = [{ kind: 'own', mercs: demo.mercs, pane: { working: demo.status === 'working', asks } }]
        return { count: needsYouCount(lists, now), since: attentionSince(lists, now) }
      },
    ) as unknown as Array<{ pane: { title: string }; why: string }>
    expect(list.map((e) => `${e.pane.title} ${e.why}`)).toEqual(['tidepool help', 'scratch failed', 'kestrel done', 'cinder helpers'])
  } finally {
    vi.useRealTimers()
  }
})

describe('every demo pane speaks as its own agent, and its status is what its terminal shows', () => {
  const text = (d: (typeof DEMO_PANES)[number]) => d.screen.join('\n')
  it('Codex panes have Codex marks and helpers, Claude panes Claude\'s', () => {
    for (const d of DEMO_PANES) {
      const codex = d.agentId === 'codex'
      expect(text(d), d.title).not.toMatch(codex ? /[●⎿✻❯]|Quick safety check/ : /^[•›]|OpenAI|Codex/m)
      for (const m of [{ model: d.model }, ...d.mercs]) expect(m.model, d.title).toMatch(codex ? /^gpt-/ : /^claude-/)
    }
  })
  it('HELP has a question open, and nothing else has', () => {
    for (const d of DEMO_PANES) for (const cols of [40, 54, 80, 120]) expect(atQuestion(demoScreen(d, cols).replace(/\r/g, '')), `${d.title} at ${cols}`).toBe(d.needsReason === 'asked')
  })
  it('P2 asks as Codex does, and its card says what it has done', () => {
    const d = DEMO_PANES[1]!
    const real = (RECORDED.asks as Array<{ agent: string; what: string; cols: number; screen: string }>).find((q) => q.agent === 'codex' && q.what === 'may this command run' && q.cols === 100)!.screen
    for (const line of ['  Would you like to run the following command?', '  Environment: local', '› 1. Yes, proceed (y)', '  3. No, and tell Codex what to do differently (esc)', '  Press enter to confirm or esc to cancel']) {
      expect(real).toContain(line)
      expect(d.screen).toContain(line)
    }
    expect(demoWrap(d.screen.find((l) => l.startsWith('  2.'))!, 54)[1]).toMatch(/^ {5}\S/)
    expect(peekLine(text(d))).toMatch(/^The search finds the right plans now\./)
  })
  it('a pane with a helper at work is WORKING, as in the app', () => {
    for (const d of DEMO_PANES) if (d.mercs.some((m) => m.state === 'working' || m.state === 'joined')) expect(d.status, d.title).toBe('working')
  })
})

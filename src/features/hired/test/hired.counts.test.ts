/**
 * EVERY COUNT IS THE ROWS DRAWN, on the jobs this feature really sends:
 * rollout to screen, through startHired and its own renderer's
 * camps, to the quest log, the card's tally and YOUR TURN. The shells' twin is
 * shells.counts.test.ts.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { needsYouList } from '@core/partyList'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN } from '@core/quests'
import { needsYouCount, needsYouSince, questView, yourTurn } from '@core/questView'
import { attentionSince, mercTally } from '@core/subagents'
import type { Session } from '@shared/types'
import type { QuestCamp } from '../../../renderer/feature'
import { QuestRail, orphanLists, paneMercLists } from '../../../renderer/components/QuestRail'
import { hiredRenderer } from '../renderer'
import { Board, L, aborted, asked, bash, bashResult, complete, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const ID = '019f0000-0000-7000-8000-00000000aa01'
const MIN = 60_000
let b: Board
afterEach(() => b.dispose())

const session = (id: string, slot: number, status = 'idle') => ({ id, slot, title: 'fern', agentId: 'claude', kind: 'agent', status, needsReason: null, model: null, mercs: [] }) as unknown as Session

function screen(panes: Session[]) {
  const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.f.snapshot!() } }, activeSession: null } as never)
  const camps = (id: string): QuestCamp[] => ui.questCamps!(id) ?? []
  const orphanCamps = (id: string): QuestCamp[] => ui.questOrphanCamps!(id) ?? []
  const now = b.now
  const lists = (s: Session) => paneMercLists(s, camps(s.id))
  const nobodys = [ORPHAN_DETACHED, ORPHAN_UNKNOWN].flatMap((id) => orphanLists([], orphanCamps(id)))
  const html = renderToStaticMarkup(createElement(QuestRail, { sessions: panes, activeId: null, camps, orphanCamps, now, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
  const turn = yourTurn(needsYouList(panes as never, (id) => { const s = panes.find((p) => p.id === id)!; return { count: mercTally(lists(s), now).attention, since: attentionSince(lists(s), now) } }) as never, { count: needsYouCount(nobodys, now), since: needsYouSince(nobodys, now) })
  const rows = (standing: string) => (html.match(new RegExp(`q-std-${standing}\\b`, 'g')) ?? []).length
  const got = { head: [...html.matchAll(/title="(\d+) needs? you">/g)].reduce((n, x) => n + Number(x[1]), 0), drawn: rows('needs-you'), turn: turn.reduce((n, e) => n + e.helpers, 0), atWork: [...html.matchAll(/title="(\d+) at work">/g)].reduce((n, x) => n + Number(x[1]), 0) }
  // ALWAYS: the head and the boxes for closed and unknown panes together, the rows drawn as needing you, and YOUR TURN are one number.
  expect([got.head, got.turn]).toEqual([got.drawn, got.drawn])
  expect(questView([...panes.flatMap(lists), ...nobodys], now).atWork.length).toBe(got.atWork)
  expect(rows('at-work')).toBe(got.atWork)
  return { ...got, waiting: rows('uncollected'), working: rows('at-work'), html }
}

/** One background Codex job of each pane named, begun ten minutes ago; `end` closes its record. */
function job(panes: string[], end: ((at: number) => string) | null, held = end === null) {
  b = new Board(panes.map((id, i) => ({ id, slot: i + 1, cwd: '/w/fern', sessionId: `s-${id}` })))
  const at = b.now - 10 * MIN
  for (const p of panes) b.say(p, [bash(`t-${p}`, at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult(`t-${p}`, at - 500, { task: `bjob0000${p}` })])
  const f = b.rollout(ID, at, [meta(ID, '/w/fern', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), ...(end ? [end(at)] : [])])
  if (held) b.procs = [{ pid: 900, ppid: 1, command: 'codex exec Title: Count the ferns', birth: at, holds: [f] }]
  else b.age(f, 5 * MIN)
}
const failed = (at: number) => aborted('turn-1', at + 5 * MIN)
const told = (task: string, at: number) => L({ type: 'user', timestamp: new Date(at).toISOString(), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<status>completed</status>\n<summary>Background command "codex exec" completed</summary>\n</task-notification>` } })

describe('the counts are the rows, for what the hired feature sends', () => {
  it('running: at work, asking for nothing', async () => {
    job(['p1'], null)
    await b.scan(3)
    expect(screen([session('p1', 1)])).toMatchObject({ drawn: 0, atWork: 1 })
  })
  it('stopped short, nobody told: 1 everywhere; its pane WORKING: 0 everywhere, and still drawn', async () => {
    job(['p1'], failed)
    await b.scan(3)
    expect(screen([session('p1', 1)])).toMatchObject({ drawn: 1, waiting: 0 })
    expect(screen([session('p1', 1, 'working')])).toMatchObject({ drawn: 0, waiting: 1 })
  })
  it('done and its agent told: nowhere', async () => {
    job(['p1'], (at) => complete('turn-1', at + 5 * MIN, 'Nine ferns.'))
    b.say('p1', [told('bjob0000p1', b.now - 5 * MIN + 2_000)])
    await b.scan(3)
    expect(screen([session('p1', 1)])).toMatchObject({ drawn: 0, waiting: 0, atWork: 0 })
  })
  it('its pane closed on it uncollected: 1 everywhere, under CLOSED PANES', async () => {
    job(['p1'], failed)
    await b.scan(3)
    b.eject('p1', 'P1 FERN')
    await b.scan(2)
    expect(screen([])).toMatchObject({ drawn: 1 })
  })
  it('either of two panes could have started it: 1 everywhere, under UNKNOWN PANE; while it runs, drawn and asking for nothing', async () => {
    const two = [session('p1', 1), session('p2', 2)]
    job(['p1', 'p2'], failed)
    await b.scan(3)
    expect(screen(two)).toMatchObject({ drawn: 1 })
    expect(screen(two).html).toContain('UNKNOWN PANE')
    b.dispose()
    job(['p1', 'p2'], null)
    await b.scan(3)
    expect(screen(two)).toMatchObject({ drawn: 0, working: 1 })
  })
})

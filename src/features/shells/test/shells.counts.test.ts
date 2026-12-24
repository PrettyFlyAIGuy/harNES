/**
 * EVERY COUNT IS THE ROWS DRAWN, on rows this feature really sends.
 * test/questView.test.ts pins the rule on rows written by hand, and passed while
 * an untimed ending, a terminal its agent had left and a DETACHED command were
 * each counted in one place and drawn in none. These go transcript to screen:
 * startShells, its own renderer's camps, the quest log, the card and YOUR TURN.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { needsYouList } from '@core/partyList'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN } from '@core/quests'
import { needsYouCount, needsYouSince, questView, yourTurn } from '@core/questView'
import { attentionSince, mercTally } from '@core/subagents'
import type { Session, Terminal } from '@shared/types'
import type { MainHost } from '../../../main/host'
import type { QuestCamp } from '../../../renderer/feature'
import { QuestRail, orphanLists, paneMercLists, questSessions } from '../../../renderer/components/QuestRail'
import { startShells, type ShellsDeps } from '../main'
import { shellsRenderer } from '../renderer'
import type { ShellsView } from '../core'

const T0 = Date.parse('2026-12-21T16:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const L = (o: unknown) => JSON.stringify(o)
const FILE = '/t/-w/sess-1.jsonl'
const OUT = '/tasks/bfern0001.output'

function start(lines: string[], from = T0 + 30_000) {
  let now = from
  const writers = new Set<string>()
  const text = () => lines.join('\n') + '\n'
  const deps = {
    now: () => now, mono: () => now, epoch: () => 0, appStartedAt: T0 - 1_000,
    size: async (f: string) => (f === FILE ? Buffer.byteLength(text()) : f === OUT ? 12 : null),
    linesFrom: async (f: string, at0: number, visit: (l: string) => void) => {
      const buf = Buffer.from(f === FILE ? text() : '')
      let at = at0
      for (let nl = buf.indexOf(10, at); nl >= 0; nl = buf.indexOf(10, at)) { visit(buf.subarray(at, nl).toString()); at = nl + 1 }
      return at
    },
    mtime: async (f: string) => (f === FILE ? T0 : T0 + 1_000), tail: async () => '', head: async () => '', tasksDir: () => '/tasks',
    files: async () => [], children: async () => [], writers: async () => new Set(writers),
  } as unknown as ShellsDeps
  const pane = { id: 'p1', slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0 - 5_000, watcher: { sessionId: 'sess-1', transcriptPath: FILE }, retired: [], ports: [] }
  const panes = new Map([['p1', pane]])
  const heard: Array<(e: unknown) => void> = []
  const f = startShells({ panes, push: vi.fn(), settled: () => true, teardowns: () => [], on: (n: string, fn: (e: unknown) => void) => { if (n === 'pane-ejected') heard.push(fn); return () => {} } } as unknown as MainHost, deps)
  return {
    f, lines, writers, pass: (ms: number) => void (now += ms), now: () => now,
    scan: async (n = 1) => { for (let i = 0; i < n; i++) { await f.scanNow(); now += 3_000 } },
    eject: () => { for (const fn of heard) fn({ paneId: 'p1', label: 'P1 W', sessions: [{ transcript: FILE, owner: 'proved' }] }); panes.delete('p1') },
    view: () => f.snapshot!() as ShellsView,
  }
}
const launch = (command = 'count ferns') => [
  L({ type: 'assistant', timestamp: iso(T0), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command, description: 'Count ferns', run_in_background: true } }] } }),
  L({ type: 'user', timestamp: iso(T0 + 500), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: `Command running in background with ID: bfern0001. Output is being written to: ${OUT}` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: 'bfern0001' } }),
]
const ended = (code: number, at = T0 + 60_000) => L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>failed</status>\n<summary>Background command "Count ferns" failed with exit code ${code}</summary>\n</task-notification>` })

afterEach(() => vi.unstubAllGlobals())

/** The board as App counts and draws it. */
function screen(x: ReturnType<typeof start>, o: { sessions?: Session[]; terminals?: Terminal[] }) {
  const ui = shellsRenderer.useFeature({ snap: { features: { shells: x.view() } } } as never)
  const camps = (id: string): QuestCamp[] => ui.questCamps!(id) ?? []
  const orphanCamps = (id: string): QuestCamp[] => ui.questOrphanCamps!(id) ?? []
  const now = x.now()
  const panes = questSessions(o.sessions ?? [], o.terminals ?? [], camps)
  const lists = (s: Session) => paneMercLists(s, camps(s.id))
  const nobodys = [ORPHAN_DETACHED, ORPHAN_UNKNOWN].flatMap((id) => orphanLists([], orphanCamps(id)))
  const html = renderToStaticMarkup(createElement(QuestRail, { sessions: panes, activeId: null, camps, orphanCamps, now, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
  const turn = yourTurn(needsYouList(panes as never, (id) => { const s = panes.find((p) => p.id === id)!; return { count: mercTally(lists(s), now).attention, since: attentionSince(lists(s), now) } }) as never, { count: needsYouCount(nobodys, now), since: needsYouSince(nobodys, now) })
  const rows = (standing: string) => (html.match(new RegExp(`q-std-${standing}\\b`, 'g')) ?? []).length
  const got = {
    head: [...html.matchAll(/title="(\d+) needs? you">/g)].reduce((n, x) => n + Number(x[1]), 0),
    drawn: rows('needs-you'),
    turn: turn.reduce((n, e) => n + e.helpers, 0),
    atWork: [...html.matchAll(/title="(\d+) at work">/g)].reduce((n, x) => n + Number(x[1]), 0),
  }
  // ALWAYS: the head and the boxes for closed and unknown panes together, the rows drawn as needing you, and YOUR TURN are one number.
  expect([got.head, got.turn]).toEqual([got.drawn, got.drawn])
  expect(questView([...panes.flatMap(lists), ...nobodys], now).atWork.length).toBe(got.atWork)
  expect(rows('at-work')).toBe(got.atWork)
  return { ...got, waiting: rows('uncollected'), html }
}
const session = (status = 'idle') => ({ id: 'p1', slot: 1, title: 'fern', agentId: 'claude', kind: 'agent', status, needsReason: null, model: null, mercs: [] }) as unknown as Session
const terminal = { id: 'p1', kind: 'shell', slot: 1, title: 'fern', cwd: '/w', status: 'idle', needsReason: null, railPinned: false } as unknown as Terminal

describe('the counts are the rows, for what the shells feature sends', () => {
  it('running: at work, in no "needs you"', async () => {
    const x = start(launch())
    x.writers.add(OUT)
    await x.scan(3)
    expect(screen(x, { sessions: [session()] })).toMatchObject({ drawn: 0, atWork: 1 })
  })
  it('failed, nobody told: 1 everywhere; its pane WORKING: 0 everywhere, and still drawn', async () => {
    const x = start([...launch(), ended(3)], T0 + 120_000)
    await x.scan(3)
    expect(screen(x, { sessions: [session()] })).toMatchObject({ drawn: 1, waiting: 0 })
    expect(screen(x, { sessions: [session('working')] })).toMatchObject({ drawn: 0, waiting: 1 })
  })
  it('gone with no word of how, and no time: 1 everywhere', async () => {
    const x = start(launch())
    x.writers.add(OUT)
    await x.scan(3)
    x.writers.clear()
    for (let i = 0; i < 80; i++) await x.scan(1)
    expect(Object.values(x.view()).flat()[0]).toMatchObject({ endedAt: null })
    expect(screen(x, { sessions: [session()] })).toMatchObject({ drawn: 1 })
  })
  it('in a terminal its agent has left: 1 everywhere, with no helper beside it', async () => {
    const x = start([...launch(), ended(3)], T0 + 120_000)
    await x.scan(3)
    expect(screen(x, { terminals: [terminal] })).toMatchObject({ drawn: 1 })
  })
  it('its pane closed: 1 everywhere, under CLOSED PANES; one still running there is drawn and asks for nothing', async () => {
    const x = start([...launch(), ended(3)], T0 + 120_000)
    await x.scan(3)
    x.eject()
    await x.scan(3)
    expect(screen(x, {})).toMatchObject({ drawn: 1 })
    const y = start(launch())
    y.writers.add(OUT)
    await y.scan(3)
    y.eject()
    await y.scan(3)
    const got = screen(y, {})
    expect(got).toMatchObject({ drawn: 0 })
    expect(got.html).toContain('q-std-at-work')
  })
})

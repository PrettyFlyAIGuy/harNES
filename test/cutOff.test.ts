/**
 * AN AGENT CUT OFF IN THE MIDDLE OF A TURN SAYS SO after the restart (2026-12-23). It came back in its chat, idle, and its
 * owner went on believing it was at work. Through the real save, the real chat files and the real restore.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('node-pty', () => ({ spawn: () => { throw new Error('no pty') } }))
import { chatEnd, cutOffWords, CUT_OFF_CARDS, CUT_OFF_SAY } from '@core/cutOff'
import { EMPTY_LAYOUT, parseLayout, serializeLayout, type PersistedLayout } from '@core/layout'
import { needsYouList } from '@core/partyList'
import { DEFAULT_SETTINGS } from '@core/settings'
import { steadyNow } from '@core/steadyClock'
import { CH } from '@shared/ipc'
import type { NeedsReason, Session, SessionStatus } from '@shared/types'
import { createBoard } from '../src/main/board'
import { cutOffDeps, cutOffPanes } from '../src/main/cutOff'
import { transcriptPathsFor } from '../src/main/layout'
import { registerPanesIpc } from '../src/main/ipc/panes'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore } from '../src/main/restore'
import { buildSessions, layoutPanes } from '../src/main/snapshot'
import { evaluateStatuses } from '../src/main/status'
import { SessionWatcher } from '../src/main/watcher'
import { CutOffNotice } from '../src/renderer/components/CutOffNotice'
import { YourTurn } from '../src/renderer/components/Hud'
import { PartyRail } from '../src/renderer/components/PartyRail'
import { makePane } from './helpers/pane'

const MIN = 60_000, T = new Date(2026, 11, 23, 9, 40).getTime()
const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`
const row = (type: string, content: unknown, at: number, more: object = {}) => ({ type, timestamp: new Date(at).toISOString(), message: { role: type, content, ...(type === 'assistant' ? { stop_reason: null } : {}) }, ...more })
const user = (text: string, at: number, more = {}) => row('user', text, at, more)
const call = (at: number, name = 'Bash') => row('assistant', [{ type: 'tool_use', id: 't', name, input: {} }], at)
const result = (at: number) => row('user', [{ type: 'tool_result', tool_use_id: 't', content: 'Exit code 137' }], at)
const done = (at: number) => ({ ...row('assistant', [{ type: 'text', text: 'Done.' }], at), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } })
type Row = Record<string, unknown>
const notice = (at: number) => user('<task-notification>\n<task-id>b1</task-id>\n<status>stopped</status>\n</task-notification>', at, { origin: { kind: 'task-notification' } })

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cut-')); vi.stubEnv('HOME', home); vi.spyOn(os, 'homedir').mockReturnValue(home)
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); fs.rmSync(home, { recursive: true, force: true }) })

/** One pane as harNES last saw it, and its chat. */
interface Was { status: SessionStatus; reason?: NeedsReason; chat: Row[]; more?: Partial<Pane> }
/** harNES as it was, its board saved, then ended (`closedAt`: by a quit; null: killed a moment later) and started again. */
async function next(was: Was[], closedAt: number | null, o: { layout?: (l: PersistedLayout) => void; from?: number } = {}) {
  const from = o.from ?? 1
  const panes = was.map((w, i) => makePane({ id: id(from + i), slot: i + 1, cwd: `/w/p${from + i}`, lastActivityAt: T, agent: { status: w.status, needsReason: w.reason ?? null }, triaged: { status: w.status, needsReason: w.reason ?? null }, ...w.more } as never))
  const layout = parseLayout(JSON.stringify(serializeLayout({ ...EMPTY_LAYOUT, panes: layoutPanes(panes), run: { openedAt: T - 60 * MIN, savedAt: T, ...(closedAt !== null ? { closedAt } : {}) } } as never)))!
  o.layout?.(layout)
  layout.panes.forEach((p, i) => chat(p, was[i]!.chat))
  return { layout, ...(await start(layout)) }
}
const chat = (p: PersistedLayout['panes'][number], rows: Row[]) => {
  const f = transcriptPathsFor(p)[0]!
  expect(f.startsWith(home)).toBe(true)
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rows.map((r) => `${JSON.stringify(r)}\n`).join(''))
}
async function start(layout: PersistedLayout) {
  const panes = new Map<string, Pane>(), board = createBoard(), prefs = createPrefs({})
  prefs.setSetting('restoreMode', 'demand')
  const wrote: string[] = []
  const life = createLifecycle({
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(), spawnPty: (async () => { wrote.push('start'); return {} }) as never,
    ptyPid: () => null, loginShellPath: async () => '/bin', processTable: async () => new Map(), killTree: () => [], sendExit: () => {}, settled: () => true,
  } as LifecycleDeps)
  await createRestore({
    panes, board, prefs, slices: [], isResumable: () => true, cutOff: (l) => cutOffPanes(l), createSession: (c, a, x) => life.createSession(c, a, x),
    member: () => ({ grouped: false }), restored: () => {}, push: () => {}, parked: () => life.standby.size,
  }).run(layout)
  const sessions = (): Session[] => buildSessions({ panes: panes.values(), parked: (x: string) => life.standby.has(x), contestedExempt: new Set() } as never)
  return {
    panes, life, sessions, wrote,
    cut: () => sessions().map((s) => s.cutOff ?? null),
    needs: () => needsYouList(sessions(), () => ({ count: 0, since: null })).map((e) => [e.pane.id, e.why]),
    /** One look at the board at `now`; `front`: the pane in sight; `touched`: when somebody last touched the Mac, null for nobody there. */
    tick: (now: number, front: string | null = null, touched: number | null = null) => evaluateStatuses({ panes: panes.values(), isVisible: (x: string) => x === front, focused: () => false, seenUpTo: () => touched, alert } as never, now),
    /** The owner opens it. */
    open: (x: string) => {
      const on = new Map<string, (...a: unknown[]) => unknown>()
      registerPanesIpc({ on: (k: string, f: never) => on.set(k, f), handle: (k: string, f: never) => on.set(k, f) } as never, { panes, board, prefs, life, push: () => {}, personHere: () => true } as never)
      try { on.get(CH.setActive)!(null, x) } catch { /* what follows in it is not of this */ }
    },
    save: () => parseLayout(JSON.stringify(serializeLayout({ ...EMPTY_LAYOUT, panes: layoutPanes(panes.values(), () => false, (x) => life.standby.has(x)), run: { openedAt: T + MIN, savedAt: T + 9 * MIN, closedAt: T + 9 * MIN } } as never)))!,
  }
}
const alert = vi.fn()
beforeAll(() => vi.stubGlobal('document', { hidden: false }))
afterAll(() => vi.unstubAllGlobals())
const MID: Was = { status: 'working', chat: [user('Go', T - 9 * MIN), call(T - 8 * MIN), result(T - 1 * MIN)] }

describe('after a quit: what harNES saw as it closed', () => {
  it('an agent at work was cut off, at the time of the quit; it needs you, and nothing is typed or started', async () => {
    const x = await next([MID], T)
    expect(x.cut()).toEqual([{ at: T, news: 'card' }])
    expect(x.needs()).toEqual([[id(1), 'cut']])
    expect(x.wrote).toEqual([])
  })
  it.each([
    ['idle', { status: 'idle', chat: [user('Go', T - 9 * MIN), done(T - 8 * MIN)] }],
    ['idle, an old turn left open in its chat', { status: 'idle', chat: [user('Go', T - 9 * MIN), call(T - 8 * MIN), result(T - 8 * MIN)] }],
    ['a question open', { status: 'needs-you', reason: 'asked', chat: [user('Go', T - 9 * MIN), call(T - 8 * MIN)] }],
    ['done, not looked at', { status: 'needs-you', reason: 'done', chat: [user('Go', T - 9 * MIN), done(T - 8 * MIN)] }],
    ['at work to the eye, but its chat says it finished', { status: 'working', chat: [user('Go', T - 9 * MIN), done(T)] }],
    ['its agent dead', { ...MID, more: { diedAt: T - MIN } }],
    ['Codex: its record is not read for this', { ...MID, more: { agentId: 'codex' } }],
    ['its chat says nothing', { ...MID, chat: [] }],
    ['a notice came in last', { ...MID, chat: [...MID.chat, done(T - MIN), notice(T - MIN)] }],
    ['compacted a moment before', { ...MID, chat: [...MID.chat, user('This session is being continued', T - MIN, { isCompactSummary: true })] }],
    ['on another chat after /clear, by its binding', { ...MID, more: { binding: { sessionId: id(8), generation: 1, proof: 'record', since: null } as never } }],
    ['on another chat after /clear, by Claude Code\'s own word', { ...MID, more: { claudePid: { pid: 1, sessionId: id(8), status: 'busy', waitingFor: null, verdict: 'quiet' } as never } }],
    ['a screen that moved over an old open turn', { ...MID, chat: [user('Go', T - 90 * MIN), call(T - 90 * MIN), result(T - 89 * MIN)] }],
    ['gone on elsewhere since', { ...MID, chat: [...MID.chat, user('More', T + 10 * MIN), call(T + 10 * MIN)] }],
  ] as Array<[string, Was]>)('%s: nothing', async (_n, w) => { const x = await next([w], T); expect(x.cut()).toEqual([null]); expect(x.needs()).toEqual([]) })
  it('another program is on that chat now, or that cannot be told: nothing', async () => {
    const { layout } = await next([MID], T), end = cutOffDeps.end
    expect((await cutOffPanes(layout, { end, held: async () => false })).size).toBe(1)
    expect((await cutOffPanes(layout, { end, held: async () => true })).size).toBe(0)
    const dir = path.join(home, '.claude', 'sessions'); fs.mkdirSync(dir, { recursive: true })
    const says = (sessionId: string) => fs.writeFileSync(path.join(dir, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId, cwd: '/w/p1', startedAt: T, procStart: 'x', version: '2.1.356', kind: 'interactive', status: 'busy', updatedAt: T }))
    says(id(1)); expect(await cutOffDeps.held(layout.panes[0]!)).toBe(true)
    says(id(8)); expect(await cutOffDeps.held(layout.panes[0]!)).toBe(false)
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), '{'); expect(await cutOffDeps.held(layout.panes[0]!)).toBe(true)
  })
})

describe('after a crash or a force quit: only what harNES had written down as at work, and its chat agrees', () => {
  const crash = async (rows: Row[], status: SessionStatus = 'working', reason?: NeedsReason) => (await next([{ status, chat: rows, ...(reason ? { reason } : {}) }], null)).cut()[0]
  it.each([
    ['a tool result', [user('Go', T - 9 * MIN), call(T - 8 * MIN), result(T - 7 * MIN)], 7],
    ['a tool call', [user('Go', T - 9 * MIN), call(T - 8 * MIN)], 8],
    ['a prompt nobody answered', [done(T - 20 * MIN), user('And now this', T - 2 * MIN, { origin: { kind: 'human' } })], 2],
    ['a word from another agent', [done(T - 20 * MIN), user('Look at this', T - 2 * MIN, { origin: { kind: 'peer' } })], 2],
    ['the same, a local command after it', [user('Go', T - 3 * MIN), user('<command-name>/model</command-name>', T - MIN)], 3],
  ] as Array<[string, Row[], number]>)('%s', async (_n, rows, ago) => expect(await crash(rows)).toEqual({ at: T - ago * MIN, news: 'card' }))
  it.each([
    ['a finished turn', [user('Go', T - 9 * MIN), done(T - 8 * MIN)], 'working'],
    ['stopped with Esc', [user('Go', T - 9 * MIN), result(T - 8 * MIN), user('[Request interrupted by user for tool use]', T - 8 * MIN)], 'working'],
    ['a question to its owner', [user('Go', T - 9 * MIN), call(T - 8 * MIN, 'AskUserQuestion')], 'working'],
    ['a permission it was waiting for', [user('Go', T - 9 * MIN), call(T - 8 * MIN)], 'needs-you', 'asked'],
    ['idle, a notice last', [done(T - 9 * MIN), notice(T - 8 * MIN)], 'idle'],
    ['at work to the eye, a notice last', [done(T - 9 * MIN), notice(T - 8 * MIN)], 'working'],
    ['idle, a prompt taken back', [done(T - 9 * MIN), user('Go', T - 8 * MIN)], 'idle'],
    ['idle, a tool result last', [user('Go', T - 9 * MIN), call(T - 8 * MIN), result(T - 7 * MIN)], 'idle'],
    ['went on in another terminal after the crash', [user('Go', T - 9 * MIN), call(T - 8 * MIN), user('More', T + 2 * MIN), call(T + 2 * MIN)], 'working'],
    ['an empty chat', [], 'working'],
  ] as Array<[string, Row[], SessionStatus, NeedsReason?]>)('%s: nothing', async (_n, rows, status, reason) => expect(await crash(rows, status, reason)).toBeNull())
  it('a board of a harNES that wrote none of this down: nothing', async () => {
    expect((await next([MID], null, { layout: (l) => { delete l.run; for (const p of l.panes) delete p.midTurn } })).cut()).toEqual([null])
    expect((await next([MID], null, { layout: (l) => { delete l.run } })).cut()).toEqual([null])
  })
})

it('its last line half written: that may have been the end of the turn, so nothing', async () => {
  const { layout } = await next([MID], T)
  fs.appendFileSync(transcriptPathsFor(layout.panes[0]!)[0]!, '{"type":"assistant","mess')
  expect((await cutOffPanes(layout)).size).toBe(0)
})

it('a chat that does not answer: the start goes on, that pane says nothing, and those of another login still do', async () => {
  const { layout } = await next([MID, MID, { ...MID, more: { account: null } }], T)
  layout.panes[0]!.account = layout.panes[1]!.account = 'away'
  let asked = 0
  const cut = await cutOffPanes(layout, { limitMs: 60, held: async () => false, end: (p) => (p.account ? (asked++, new Promise(() => {})) : Promise.resolve({ at: T, how: 'open' as const })) })
  expect([...cut.keys()]).toEqual([id(3)])
  // One at a time of a login that hangs.
  expect(asked).toBe(1)
})

describe('until it works again', () => {
  it('opened: it leaves NEEDS YOU and still says so; at work: gone; no alert for any of it', async () => {
    const x = await next([MID], T), t = steadyNow()
    x.tick(t); x.tick(t + MIN)
    expect(x.needs()).toEqual([[id(1), 'cut']])
    x.open(id(1))
    expect(x.needs()).toEqual([])
    expect(x.cut()).toEqual([{ at: T }])
    // It draws its screen as it starts: not work. Then a prompt, and it works.
    const p = x.panes.get(id(1))!
    x.tick(t + 2 * MIN)
    expect(x.cut()).toEqual([{ at: T }])
    p.settle.submitted(t + 3 * MIN)
    for (let i = 0; i < 40; i++) { p.buffer = `working ${i}`; p.rhythm.onOutput(t + 3 * MIN + i * 200); x.tick(t + 3 * MIN + i * 200) }
    expect(p.agent.status).toBe('working')
    expect(x.cut()).toEqual([null])
    expect(alert).not.toHaveBeenCalled()
  })
  it('on the stage as harNES comes back: read once somebody touches the Mac with it in front of them', async () => {
    const x = await next([MID], T), t = steadyNow() + MIN
    x.tick(t, id(1), t - 1); x.tick(t + 5_000, id(1), t - 1); x.tick(t + 6_000, id(1), null)
    expect(x.needs()).toHaveLength(1)
    x.tick(t + 7_000, id(1), t + 6_500)
    expect(x.needs()).toEqual([])
    expect(x.cut()).toEqual([{ at: T }])
  })
  it('a start later, never opened: it still needs you, with its first time; opened before: it still says so, quietly', async () => {
    const x = await next([MID], T)
    const again = await start(x.save())
    expect(again.cut()).toEqual([{ at: T, news: 'card' }])
    x.panes.get(id(1))!.cutOff!.seen = true
    expect((await start(x.save())).cut()).toEqual([{ at: T }])
  })
  it('spoken to, or its chat went on, however briefly and whoever saw it: gone', async () => {
    const x = await next([MID], T)
    x.life.markPrompt(id(1))
    expect(x.cut()).toEqual([null])
    const y = await next([MID], T), saved = y.save()
    chat(saved.panes[0]!, [...MID.chat, user('continue', T + 2 * MIN), done(T + 3 * MIN)])
    expect((await start(saved)).cut()).toEqual([null])
  })
  it('a new quit that cut others off replaces the old marks: they do not add up', async () => {
    const x = await next([MID, MID, MID], T), saved = x.save()
    for (const p of [4, 5, 6]) saved.panes.push({ ...saved.panes[0]!, id: id(p), cwd: `/w/p${p}`, slot: p, cutOff: undefined as never, midTurn: true })
    saved.panes.slice(3).forEach((p) => chat(p, [user('Go', T + 5 * MIN), call(T + 6 * MIN)]))
    const y = await start(saved)
    expect(y.needs().map((n) => n[0])).toEqual([id(4), id(5), id(6)])
    expect(y.cut().slice(0, 3)).toEqual([null, null, null])
  })
  it('parked, then started: one mark, so what was seen stays seen', async () => {
    const x = await next([MID], T)
    const cut = x.panes.get(id(1))!.cutOff
    await x.life.tryStart([id(1)])
    expect(x.panes.get(id(1))!.cutOff).toBe(cut)
  })
})

describe('many cut off together', () => {
  it('up to three are cards in NEEDS YOU; more are one line, and their cards say it where they stand', async () => {
    const few = await next(Array.from({ length: CUT_OFF_CARDS }, () => MID), T)
    expect(few.needs()).toHaveLength(CUT_OFF_CARDS)
    const many = await next(Array.from({ length: 9 }, () => MID), T)
    expect(many.needs()).toEqual([])
    expect(many.cut()).toEqual(Array.from({ length: 9 }, () => ({ at: T, news: 'line' })))
    many.open(id(1))
    expect(many.cut().filter((c) => c?.news === 'line')).toHaveLength(8)
  })
  it('the line', () => {
    const html = renderToStaticMarkup(createElement(CutOffNotice, { n: 9, onDismiss: () => {} }))
    expect(html).toContain('9 AGENTS WERE CUT OFF')
    expect(html).toContain('DISMISS')
    expect(html).not.toContain('role="alert"')
    expect(renderToStaticMarkup(createElement(CutOffNotice, { n: 0, onDismiss: () => {} }))).toBe('')
  })
  it('the line stands in the head, over the list: a start scrolls the list to the open pane at once', () => {
    const noop = () => {}
    const html = renderToStaticMarkup(createElement(PartyRail, {
      sessions: [], activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop, onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop, onHide: noop,
      settings: DEFAULT_SETTINGS, systemId: 'nes-01', banner: 'IN THE LIST', fixed: createElement(CutOffNotice, { n: 6, onDismiss: noop }),
    } as never))
    const list = html.indexOf('class="rail-list')
    expect(html.indexOf('6 AGENTS WERE CUT OFF')).toBeGreaterThan(0)
    expect(html.indexOf('6 AGENTS WERE CUT OFF')).toBeLessThan(list)
    expect(html.indexOf('IN THE LIST')).toBeGreaterThan(list)
    expect(fs.readFileSync(new URL('../src/renderer/App.tsx', import.meta.url), 'utf8')).toContain('fixed={cutOff > 0 ? <CutOffNotice n={cutOff}')
  })
  it('YOUR TURN says it, neither red nor a count of what needs you; what needs you goes first', () => {
    const turn = (needs: unknown[], cutOff: number) => renderToStaticMarkup(createElement(YourTurn, { needs, cutOff } as never))
    expect(turn([], 6)).toContain('<span class="now-v silk">6 CUT OFF</span>')
    expect(turn([], 6)).not.toMatch(/ALL CLEAR|yt-n|<button/)
    expect(turn([], 0)).toContain('ALL CLEAR')
    expect(turn([{ pane: { id: 'a', slot: 2, title: 'A' }, why: 'help' }], 6)).not.toContain('CUT OFF')
  })
})

describe('the words', () => {
  it('today the time, another day the day too', () => {
    expect(cutOffWords(T, T + 60 * MIN)).toBe('CUT OFF 9:40 AM')
    expect(cutOffWords(T, T + 24 * 60 * MIN)).toBe('CUT OFF DEC 23, 9:40 AM')
  })
  it('on its card, in red only while it needs you', async () => {
    const x = await next([MID], T)
    vi.useFakeTimers({ toFake: ['Date'], now: T + MIN })
    const noop = () => {}
    const html = (needs: boolean) => renderToStaticMarkup(createElement(PartyRail, {
      sessions: x.sessions(), activeId: null, onRailPin: noop, onLabel: noop, onSelect: noop, onPickProject: noop, onConfig: noop, onSpells: noop, onShowQuest: noop, onReorder: noop, onSetting: noop, onHide: noop,
      settings: DEFAULT_SETTINGS, systemId: 'nes-01', ...(needs ? { needs: needsYouList(x.sessions(), () => ({ count: 0, since: null })) } : {}),
    } as never))
    try {
      expect(html(true)).toMatch(/pcard-why" title="This was cut off[^>]*>.*CUT OFF 9:40 AM/)
      expect(html(false)).toContain('CUT OFF 9:40 AM')
      expect(html(false)).not.toContain('pcard-why')
    } finally { vi.useRealTimers() }
    expect(CUT_OFF_SAY).toBe('This was cut off when harNES quit. Type “continue” to pick up where it left off.')
  })
  it('a helper\'s lines and harNES\'s own notes say nothing of the pane', () => {
    expect(chatEnd([done(T), { ...call(T), isSidechain: true }, user('<system>', T, { isMeta: true })] as never)).toEqual({ at: T, how: 'other' })
  })
})

it('main: the last save of a quit says it was one, and only a running board is saved without', () => {
  const main = fs.readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  expect(main).toContain('saveLayout({ ...layoutInput(), run: { openedAt: appStartedAt, savedAt: Date.now(), closedAt: Date.now() } })')
  expect(main).toContain('run: { openedAt: appStartedAt, savedAt: Math.floor(Date.now() / SAVED_STEP_MS) * SAVED_STEP_MS },')
  expect(main).toContain('cutOff: (layout) => cutOffPanes(layout)')
  expect(fs.readFileSync(new URL('../src/renderer/components/Stage.tsx', import.meta.url), 'utf8')).toContain('<span className="stage-note-long">{CUT_OFF_SAY}</span><span className="stage-note-short">{CUT_OFF_SHORT}</span>')
})

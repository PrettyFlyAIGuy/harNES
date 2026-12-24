/**
 * AN AGENT TYPED INTO A TERMINAL COMES BACK: with its chat when that is known,
 * in its seat and with a word about it when it is not. Never dropped unsaid.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_LAYOUT, parseLayout, serializeLayout, type PersistedLayout, type PersistedPane } from '@core/layout'
import { rotateBinding } from '@core/binding'
import { isAgentJob } from '@core/foreground'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import { bindingOf, type Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { createRestore } from '../src/main/restore'
import { layoutPanes } from '../src/main/snapshot'
import { SessionWatcher } from '../src/main/watcher'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

const S = '55555555-5555-4555-8555-555555555555'
const C = '019b4b5e-0000-7000-8000-000000000001'
const UNTOLD = "New chat. harNES couldn't find the one open here. If there was one, type /resume to pick it."

function app(resumable: (p: PersistedPane) => boolean | 'unknown' = () => true, cutOff?: () => Promise<Map<string, { at: number }>>) {
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  prefs.setSetting('restoreMode', 'demand')
  const spawned: Array<{ id: string; command: string; args: string[] }> = []
  const life = createLifecycle({
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(),
    spawnPty: (async (o: { id: string; command: string; args: string[] }) => { spawned.push(o); return {} }) as never,
    ptyPid: () => null, loginShellPath: async () => '/bin', processTable: async () => new Map(), killTree: () => [], sendExit: () => {}, settled: () => true,
  } as LifecycleDeps)
  const restore = createRestore({
    panes, board, prefs, slices: [], ...(cutOff ? { cutOff: cutOff as never } : {}), isResumable: resumable, createSession: life.createSession, keepUnstarted: life.keepUnstarted,
    member: () => ({ grouped: false }), restored: () => {}, push: () => {}, parked: () => life.standby.size,
  })
  const open = async (id: string) => { board.stage = { active: id, pinned: [] }; life.wakeVisible(); await new Promise((r) => setTimeout(r, 0)) }
  return { panes, board, life, restore, spawned, open }
}
type App = ReturnType<typeof app>
const save = (a: App): PersistedLayout =>
  parseLayout(JSON.stringify(serializeLayout({ ...EMPTY_LAYOUT, panes: layoutPanes(a.panes.values()), stage: { active: a.board.stage.active, pinned: [] }, features: {} } as never)))!
/** A terminal with an agent in front of it, as main/reading leaves it. */
async function typed(a: App, agent: 'claude' | 'codex', set: (p: Pane) => void = () => {}): Promise<Pane> {
  const pane = a.panes.get(await a.life.createTerminal(null))!
  Object.assign(pane, { running: agent, agentId: agent, slot: 1, lastPromptAt: 5, label: 'desk' })
  set(pane)
  return pane
}
const next = async (from: App, resumable?: (p: PersistedPane) => boolean | 'unknown'): Promise<App> => { const b = app(resumable); await b.restore.run(save(from)); return b }

beforeEach(() => { vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())

describe('Claude Code typed by hand', () => {
  it('its chat proved: resumed, nothing said', async () => {
    const a = app()
    const p = await typed(a, 'claude', (x) => { x.binding = rotateBinding(bindingOf(x), S, 'session-record', 1); x.adoptedId = S })
    const b = await next(a)
    expect(b.panes.get(p.id)).toMatchObject({ label: 'desk', adoptedId: S })
    expect(b.panes.get(p.id)!.lostChat).toBeUndefined()
    await b.open(p.id)
    expect(b.spawned[0]!.args.join(' ')).toContain(`--resume ${S}`)
  })

  it('its chat never told (21 December: every record refused): kept in its seat, parked, and says so, restart after restart', async () => {
    const a = app()
    const p = await typed(a, 'claude')
    let b = await next(a)
    for (let i = 0; i < 2; i++) {
      expect(b.life.standby.has(p.id)).toBe(true)
      expect(b.panes.get(p.id)).toMatchObject({ label: 'desk', slot: p.slot, lostChat: { id: '', say: UNTOLD } })
      expect(save(b).panes[0]).toMatchObject({ id: p.id, resumeId: null })
      b = await next(b)
    }
    await b.open(p.id)
    expect(b.spawned[0]!.args).not.toContain('--resume')
    b.life.markPrompt(p.id)
    expect(b.panes.get(p.id)!.lostChat!.say).toBeNull()
  })

  it('its chat not known: nothing says "say continue", for that chat is not the one that opens', async () => {
    const a = app()
    const p = await typed(a, 'claude')
    const b = app(undefined, async () => new Map([[p.id, { at: 5 }]]))
    await b.restore.run(save(a))
    expect(b.panes.get(p.id)!.lostChat!.say).toBe(UNTOLD)
    expect(b.panes.get(p.id)!.cutOff).toBeUndefined()
  })

  it('a terminal with no agent in it is still not saved', async () => {
    const a = app()
    await a.life.createTerminal(null)
    expect(save(a).panes).toEqual([])
  })
})

describe('Codex', () => {
  const SAY = 'New chat. To go on with your last one, type /resume.'
  const held = (x: Pane): void => { x.chat = { file: `/x/rollout-${C}.jsonl`, id: C, proof: 'held' } as never }

  it('typed by hand: back in its seat with its name and star, a new chat, and the sentence; nothing opens the old one', async () => {
    const a = app()
    const p = await typed(a, 'codex', (x) => { held(x); x.railPinned = true })
    let b = await next(a)
    for (let i = 0; i < 2; i++) {
      expect(b.panes.get(p.id)).toMatchObject({ kind: 'agent', agentId: 'codex', label: 'desk', slot: 1, railPinned: true, lostChat: { say: SAY } })
      expect(JSON.stringify(save(b))).not.toContain(C)
      b = await next(b)
    }
    await b.open(p.id)
    expect(b.spawned[0]).toMatchObject({ command: 'codex' })
    expect(b.spawned[0]!.args).not.toContain('resume')
    b.life.markPrompt(p.id)
    expect(b.panes.get(p.id)!.lostChat!.say).toBeNull()
  })

  it('one harNES opened: saved as before, the same sentence; none where nobody ever wrote', async () => {
    const a = app()
    const [id, idle] = [await a.life.createSession('/w', null, { agentId: 'codex' }), await a.life.createSession('/w', null, { agentId: 'codex' })]
    a.panes.get(id)!.lastPromptAt = 5
    expect(save(a).panes[0]).not.toHaveProperty('resumeId')
    const b = await next(a)
    expect(b.panes.get(id)!.lostChat!.say).toBe(SAY)
    expect(b.panes.get(idle)!.lostChat).toBeUndefined()
  })

  it('a job typed by hand is not a pane to open again', async () => {
    const a = app()
    await typed(a, 'codex', (x) => { x.agentJob = true })
    await typed(a, 'claude', (x) => { x.agentJob = true })
    expect(save(a).panes).toEqual([])
  })

  it('a chat begun with a word that is also a command (codex "help me") is one', async () => {
    const a = app()
    const p = await typed(a, 'codex', (x) => { held(x); x.agentJob = true })
    expect(save(a).panes.map((x) => x.id)).toEqual([p.id])
  })
})

describe('a job or a chat', () => {
  for (const [line, agent, job] of [
    ['codex', 'codex', false], ['codex exec fix it', 'codex', true], ['codex --yolo exec fix it', 'codex', true], ['codex -m gpt-x e fix', 'codex', true], ['codex login', 'codex', true],
    ['codex resume 019b', 'codex', false], ['codex explain how exec works', 'codex', false], ['node /opt/homebrew/bin/codex exec fix', 'codex', true], ['node /opt/homebrew/bin/codex', 'codex', false],
    ['claude', 'claude', false], ['claude -p hello', 'claude', true], ['claude --model opus --print hello', 'claude', true], ['claude update', 'claude', true],
    ['claude --dangerously-skip-permissions --continue', 'claude', false], ['claude please update the docs', 'claude', false], ['claude --resume 5555', 'claude', false], ['vim codex', 'codex', false],
  ] as const) it(`${line}: ${job ? 'a job' : 'a chat, or not its own'}`, () => expect(isAgentJob([line], agent)).toBe(job))
  it('a chat beside a job is a chat', () => expect(isAgentJob(['claude', 'claude -p x'], 'claude')).toBe(false))
})

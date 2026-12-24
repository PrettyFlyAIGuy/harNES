import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CH } from '@shared/ipc'
import { ORPHAN_UNKNOWN, OWN_CAMP } from '@core/quests'
import { createBoard } from '../src/main/board'
import { registerBoardIpc } from '../src/main/ipc/board'
import { registerPanesIpc, type PanesIpcDeps } from '../src/main/ipc/panes'
import { registerPrefsIpc, type PrefsIpcDeps } from '../src/main/ipc/prefs'
import type { IpcRouter } from '../src/main/ipc/router'
import { registerAttachIpc } from '../src/main/ipc/attach'
import { registerSystemIpc, type SystemIpcDeps } from '../src/main/ipc/system'
import type { Lifecycle } from '../src/main/lifecycle'
import { log } from '../src/main/log'
import type { Pane } from '../src/main/panes'
import { forgetRole } from '../src/main/ports'
import { createPrefs } from '../src/main/prefs'
import { makePane } from './helpers/pane'

vi.mock('../src/main/ports', async (real) => ({ ...(await real<typeof import('../src/main/ports')>()), forgetRole: vi.fn() }))

function router() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const counts = new Map<string, number>()
  const add = (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => {
    handlers.set(c, fn); counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  const ipc: IpcRouter = { handle: add, on: add }
  return { ipc, counts, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) as any } // eslint-disable-line
}

function panesHarness(list: Pane[] = [], over: Partial<PanesIpcDeps> = {}) {
  const r = router()
  const panes = new Map(list.map((p) => [p.id, p]))
  const board = createBoard()
  const prefs = createPrefs({})
  const life = {
    createSession: vi.fn(async () => 'new'), createTerminal: vi.fn(async () => 't'),
    eject: vi.fn(), markPrompt: vi.fn(), standby: {}, wakeVisible: vi.fn(),
  } as unknown as Lifecycle
  const deps: PanesIpcDeps = {
    panes, board, prefs, life,
    writePty: vi.fn(), resizePty: vi.fn(), ackOutput: vi.fn(), outputReady: vi.fn(), paintDemo: vi.fn(), sendOutput: vi.fn(),
    groups: () => [], readTail: async () => '', revealPath: vi.fn(), push: vi.fn(),
    ...over,
  }
  registerPanesIpc(r.ipc, deps)
  return { ...r, deps, panes, board, prefs, life }
}

function systemHarness(list: Pane[] = [], over: Partial<SystemIpcDeps> = {}) {
  const r = router()
  const panes = new Map(list.map((p) => [p.id, p]))
  const deps: SystemIpcDeps = {
    panes, ptyPid: () => 5, killPort: vi.fn(async () => 1), openExternal: vi.fn(),
    chooseFolder: vi.fn(async () => ({ canceled: true, filePaths: [] })),
    attachmentsDir: () => '/nowhere', push: vi.fn(),
    ...over,
  }
  registerSystemIpc(r.ipc, deps)
  return { ...r, deps, panes }
}

function prefsHarness(over: Partial<PrefsIpcDeps> = {}) {
  const r = router()
  const prefs = createPrefs({})
  const deps: PrefsIpcDeps = {
    prefs, userSystems: ['u'], listProfiles: vi.fn(() => []) as never, ensureProfile: vi.fn(async () => ({})) as never,
    discoverProjects: vi.fn(async () => []) as never, push: vi.fn(), ...over,
  }
  registerPrefsIpc(r.ipc, deps)
  return { ...r, deps, prefs }
}

describe('every channel', () => {
  // Pushed from main to the window, so nothing listens for them here.
  const PUSHED = new Set<string>([CH.snapshot, CH.output, CH.exit, CH.showNeeds, CH.attachNote])
  const summon = (c: string) => /^summon/.test(c)

  it('has exactly one handler', () => {
    const r = router()
    registerBoardIpc(r.ipc, { snapshot: vi.fn() as never, sessions: () => [], refreshModels: vi.fn(), checkStart: vi.fn(), dismissStartFailure: vi.fn(), dismissCutOff: vi.fn(), tryStart: vi.fn() })
    registerPanesIpc(r.ipc, panesHarness().deps)
    registerSystemIpc(r.ipc, systemHarness().deps)
    registerPrefsIpc(r.ipc, prefsHarness().deps)
    registerAttachIpc(r.ipc, { panes: new Map(), sweep: false } as never)
    const wanted = Object.entries(CH).filter(([k, v]) => !PUSHED.has(v) && !summon(k)).map(([, v]) => v).sort()
    expect([...r.counts.keys()].sort()).toEqual(wanted)
    expect([...r.counts.values()].every((n) => n === 1)).toBe(true)
  })
})

describe('reading the board', () => {
  it('hands over the snapshot and asks for the catalogues', () => {
    const r = router()
    const refreshModels = vi.fn(() => 'done')
    const checkStart = vi.fn(async () => ({ line: 'x', error: null, suggestion: null, notes: [] }))
    const dismissStartFailure = vi.fn()
    const tryStart = vi.fn(async () => {})
    registerBoardIpc(r.ipc, { snapshot: () => 'snap' as never, sessions: () => [], refreshModels, checkStart, dismissStartFailure, dismissCutOff: vi.fn(), tryStart })
    expect(r.call(CH.getSnapshot)).toBe('snap')
    expect(r.call(CH.refreshModels)).toBe('done')
    // A START line is asked about as text, cut to the setting's own limit.
    void r.call(CH.checkStart, 'codex', `codex ${'x'.repeat(2000)}`)
    expect(checkStart).toHaveBeenCalledWith('codex', expect.stringMatching(/^codex x+$/))
    expect((checkStart.mock.calls[0] as unknown as [string, string])[1].length).toBe(1000)
    r.call(CH.dismissStartFailure, 'codex')
    expect(dismissStartFailure).toHaveBeenCalledWith('codex')
    r.call(CH.tryStart, ['a', 'b'])
    expect(tryStart).toHaveBeenLastCalledWith(['a', 'b'])
    r.call(CH.tryStart, 'nonsense')
    expect(tryStart).toHaveBeenLastCalledWith([])
  })
})

describe('loading', () => {
  it('opens what it was asked to', async () => {
    const { call, life } = panesHarness()
    await call(CH.createSession, { cwd: '/w', account: 'work' })
    expect(life.createSession).toHaveBeenCalledWith('/w', 'work')
  })
  it('load here takes the parent\'s folder and account', async () => {
    const { call, life } = panesHarness([makePane({ id: 'a', cwd: '/p', account: 'work' })])
    await call(CH.loadHere, 'a')
    expect(life.createSession).toHaveBeenCalledWith('/p', 'work', { agentId: 'claude' })
  })
  it('and its agent, whatever the project or CONFIG would open; a plain terminal has none to take', async () => {
    for (const agentId of ['codex', 'claude']) {
      const { call, life } = panesHarness([makePane({ id: 'a', cwd: '/p', agentId })])
      await call(CH.loadHere, 'a')
      expect(life.createSession).toHaveBeenCalledWith('/p', null, { agentId })
    }
    const shell = panesHarness([makePane({ id: 'a', cwd: '/p', kind: 'shell', running: null })])
    await shell.call(CH.loadHere, 'a')
    expect(shell.life.createSession).toHaveBeenCalledWith('/p', null)
  })
  it('with nothing to inherit it opens at home, never the root of the disk', async () => {
    const { call, life } = panesHarness()
    await call(CH.loadHere, null)
    expect(life.createSession).toHaveBeenCalledWith(os.homedir(), null)
  })
  describe('the same folder in the other agent (⌥⌘N)', () => {
    /** The stand-in session joins the board, as a real one does; `here: false` is an agent not on this Mac. */
    const open = async (over: Partial<Pane>, want?: string, here = true) => {
      const h = panesHarness([makePane({ id: 'a', cwd: '/p/copy', ...over })])
      vi.mocked(h.life.createSession).mockImplementation(async () => { if (here) h.panes.set('new', makePane({ id: 'new' })); return 'new' })
      h.board.stage = { active: 'a', pinned: [] }
      h.prefs.rememberProject('/p/copy', { agentId: 'claude', model: 'opus', worktree: true, override: true })
      const saved = JSON.stringify([h.prefs.get().projects, h.prefs.get().settings, h.prefs.get().shelf])
      const got = await h.call(CH.openOther, 'a', want)
      // What the project opens with, its model, its copy setting and the shelf are as they were, whatever happened.
      expect(JSON.stringify([h.prefs.get().projects, h.prefs.get().settings, h.prefs.get().shelf])).toBe(saved)
      return { ...h, got }
    }
    it('Codex from Claude: that very folder, no copy, no Claude login, beside it and in front', async () => {
      const { life, got, board } = await open({ agentId: 'claude', account: 'work' })
      expect(got).toBe('new')
      expect(life.createSession).toHaveBeenCalledWith('/p/copy', null, { agentId: 'codex', caps: { guest: true }, beside: true })
      expect(board.stage).toEqual({ active: 'new', pinned: ['a'] })
    })
    it('Claude from Codex carries a named login; naming the agent works, its own does not', async () => {
      const { life } = await open({ agentId: 'codex', account: 'work' })
      expect(life.createSession).toHaveBeenCalledWith('/p/copy', 'work', { agentId: 'claude', caps: { guest: true }, beside: true })
      expect((await open({ agentId: 'claude' }, 'codex')).got).toBe('new')
      expect((await open({ agentId: 'claude' }, 'claude')).life.createSession).not.toHaveBeenCalled()
    })
    it('a terminal opens nothing; one with an agent running in it is that agent\'s pane', async () => {
      const { life, got, board } = await open({ kind: 'shell' })
      expect([got, vi.mocked(life.createSession).mock.calls.length, board.stage.active]).toEqual([null, 0, 'a'])
      expect((await open({ kind: 'agent', agentId: 'codex' })).got).toBe('new')
    })
    it('an agent that is not here leaves the stage as it was', async () => {
      const { got, board } = await open({ agentId: 'claude' }, undefined, false)
      expect(got).toBeNull()
      expect(board.stage).toEqual({ active: 'a', pinned: [] })
    })
  })
  it('a terminal opens from where it was asked', async () => {
    const { call, life } = panesHarness()
    expect(await call(CH.openTerminal, 'a')).toBe('t')
    expect(life.createTerminal).toHaveBeenCalledWith('a')
  })
  it('eject goes to the lifecycle', async () => {
    const { call, life } = panesHarness()
    await call(CH.closeSession, 'a')
    expect(life.eject).toHaveBeenCalledWith('a')
  })
})

describe('typing', () => {
  it('reaches the pane', () => {
    const { call, deps, life } = panesHarness()
    call(CH.write, 'a', 'x')
    expect(deps.writePty).toHaveBeenCalledWith('a', 'x')
    expect(life.markPrompt).not.toHaveBeenCalled()
  })
  it('Enter is you speaking to it', () => {
    const { call, life } = panesHarness()
    call(CH.write, 'a', 'do it\r')
    expect(life.markPrompt).toHaveBeenCalledWith('a')
  })
  it('resizes', () => {
    const { call, deps } = panesHarness()
    call(CH.resize, 'a', 80, 24)
    expect(deps.resizePty).toHaveBeenCalledWith('a', 80, 24)
  })

  // What moves a pane's screen without asking its agent anything. See
  // core/status ScreenCause and the blips in test/status.blips.test.ts.
  const settleSpy = (p: Pane) => ({
    caused: vi.spyOn(p.settle, 'caused'),
    submitted: vi.spyOn(p.settle, 'submitted'),
  })
  it('a key that is not Enter is typing, not a prompt', () => {
    const p = makePane({ id: 'a' })
    const s = settleSpy(p)
    panesHarness([p]).call(CH.write, 'a', 'x')
    expect(s.caused).toHaveBeenCalledWith('typing', expect.any(Number))
    expect(s.submitted).not.toHaveBeenCalled()
  })
  it('a focus report is a redraw', () => {
    const p = makePane({ id: 'a' })
    const s = settleSpy(p)
    panesHarness([p]).call(CH.write, 'a', '\u001b[I')
    expect(s.caused).toHaveBeenCalledWith('redraw', expect.any(Number))
  })
  it('a digit at an open menu is an answer', () => {
    const p = makePane({ id: 'a', buffer: '  ❯ 1. Yes\n    2. No\n  Enter to confirm · Esc to cancel' })
    const s = settleSpy(p)
    panesHarness([p]).call(CH.write, 'a', '1')
    expect(s.submitted).toHaveBeenCalled()
    expect(s.caused).not.toHaveBeenCalled()
  })
  it('a resize and a selection are redraws', () => {
    const p = makePane({ id: 'a' })
    const s = settleSpy(p)
    const h = panesHarness([p])
    h.call(CH.resize, 'a', 80, 24)
    h.call(CH.setActive, 'a')
    expect(s.caused.mock.calls.map((c) => c[0])).toEqual(['redraw', 'redraw'])
  })
})

describe('the window saying how far it has got', () => {
  it('and that it has begun listening', () => {
    const { call, deps } = panesHarness()
    call(CH.outputReady)
    expect(deps.outputReady).toHaveBeenCalled()
  })
  it('reaches flow control', () => {
    const { call, deps } = panesHarness()
    call(CH.outputAck, 'a', 100)
    expect(deps.ackOutput).toHaveBeenCalledWith('a', 100)
  })
})

describe('the stage', () => {
  it('opening a pane clears its needs-you and pushes at once', () => {
    const p = makePane({ id: 'a', seenAt: 1 })
    const { call, board, deps } = panesHarness([p])
    call(CH.setActive, 'a')
    expect(board.stage.active).toBe('a')
    expect(p.seenAt).toBeGreaterThan(1)
    expect(deps.push).toHaveBeenCalledWith(true)
  })
  it('neither opening nor marking counts as seen with nobody there', () => {
    const p = makePane({ id: 'a', seenAt: 1 })
    const { call, board } = panesHarness([p], { personHere: () => false })
    call(CH.setActive, 'a'); call(CH.markSeen, 'a')
    expect(board.stage.active).toBe('a')
    expect(p.seenAt).toBe(1)
  })
  it('a demo pane is painted on selection, a real one is not', () => {
    const d = makePane({ id: 'd', demo: {} as never })
    const { call, deps } = panesHarness([d, makePane({ id: 'a' })])
    call(CH.setActive, 'a')
    expect(deps.paintDemo).not.toHaveBeenCalled()
    call(CH.setActive, 'd')
    expect(deps.paintDemo).toHaveBeenCalledWith(d)
  })
  it('pins', () => {
    const { call, board, deps } = panesHarness()
    call(CH.setActive, 'a'); call(CH.togglePin, 'b')
    expect([...board.stage.pinned]).toEqual(['b'])
    expect(deps.push).toHaveBeenCalled()
  })
  it('SPLIT answers whether anything changed: a full stage holds no more', () => {
    const { call, board } = panesHarness()
    board.stage = { active: 'a', pinned: ['b', 'c'] }
    expect(call(CH.togglePin, 'a')).toBe(true)
    expect(board.stage.pinned).toEqual(['b', 'c', 'a'])
    expect(call(CH.togglePin, 'a')).toBe(true)
    board.stage = { active: 'a', pinned: ['b', 'c', 'd'] }
    expect(call(CH.togglePin, 'a')).toBe(false)
    expect(board.stage.pinned).toEqual(['b', 'c', 'd'])
  })
  it('marks a pane seen', () => {
    const p = makePane({ id: 'a', seenAt: 1 })
    const { call, deps } = panesHarness([p])
    call(CH.markSeen, 'a')
    expect(p.seenAt).toBeGreaterThan(1)
    expect(deps.push).toHaveBeenCalled()
  })
})

describe('the rail', () => {
  const three = () => [makePane({ id: 'a', slot: 1 }), makePane({ id: 'b', slot: 2 }), makePane({ id: 'c', slot: 3 })]
  it('renumbers to the order asked for', () => {
    const list = three()
    const { call } = panesHarness(list)
    call(CH.setPartyOrder, ['c', 'a', 'b'])
    expect(list.map((p) => [p.id, p.slot])).toEqual([['a', 2], ['b', 3], ['c', 1]])
  })
  it('a stale list cannot drop a pane off the rail', () => {
    const list = three()
    const { call } = panesHarness(list)
    call(CH.setPartyOrder, ['b'])
    expect(list.map((p) => p.slot).sort()).toEqual([1, 2, 3])
  })
  it('ignores anything that is not a list, or not names', () => {
    const list = three()
    const { call } = panesHarness(list)
    call(CH.setPartyOrder, 'nonsense')
    call(CH.setPartyOrder, [1, null])
    expect(list.map((p) => p.slot)).toEqual([1, 2, 3])
  })
  it('a star goes on the whole group', () => {
    const list = three()
    const { call } = panesHarness(list, { groups: () => [{ id: 'g', label: 'A', memberIds: ['a', 'b'], active: false, contestedExempt: [] }] })
    call(CH.toggleRailPin, 'a')
    expect(list.map((p) => p.railPinned)).toEqual([true, true, false])
    call(CH.toggleRailPin, 'b')
    expect(list.map((p) => p.railPinned)).toEqual([false, false, false])
  })
  it('an unknown pane gets no star and no push', () => {
    const { call, deps } = panesHarness()
    call(CH.toggleRailPin, 'nope')
    expect(deps.push).not.toHaveBeenCalled()
  })
  it('a label is trimmed, capped, and blank means none', () => {
    const p = makePane({ id: 'a' })
    const { call } = panesHarness([p])
    call(CH.setLabel, 'a', '  hi  ')
    expect(p.label).toBe('hi')
    // Whole, well past the card's row: the character sheet shows all of it.
    const said = 'Move the pricing page to the new grid and keep its old address'
    call(CH.setLabel, 'a', said)
    expect(p.label).toBe(said)
    call(CH.setLabel, 'a', 'word '.repeat(100))
    expect(p.label).toMatch(/^(word )+word…$/)
    call(CH.setLabel, 'a', '   ')
    expect(p.label).toBeNull()
    call(CH.setLabel, 'a', 42)
    expect(p.label).toBeNull()
  })
})

describe('the screen the window reports', () => {
  it('replaces what main knows of it', () => {
    const p = makePane({ id: 'a', buffer: 'old' })
    panesHarness([p]).call(CH.reportScreen, 'a', 'new')
    expect(p.buffer).toBe('new')
  })
  it('anything but text is refused', () => {
    const p = makePane({ id: 'a', buffer: 'old' })
    panesHarness([p]).call(CH.reportScreen, 'a', { evil: true })
    expect(p.buffer).toBe('old')
  })
})

describe('casting a spell', () => {
  it('names a spell from your list: it cannot type arbitrary text', async () => {
    const { call, deps } = panesHarness([makePane({ id: 'a' })])
    await call(CH.castSpell, 'a', 'not a spell')
    expect(deps.writePty).not.toHaveBeenCalled()
  })
  it('types the spell into the pane', async () => {
    const h = panesHarness([makePane({ id: 'a' })])
    const spell = h.prefs.get().spells[0]!
    await h.call(CH.castSpell, 'a', spell.id)
    expect(h.deps.writePty).toHaveBeenCalledTimes(1)
  })
  it('a demo pane echoes it instead', async () => {
    const h = panesHarness([makePane({ id: 'd', demo: {} as never })])
    await h.call(CH.castSpell, 'd', h.prefs.get().spells[0]!.id)
    expect(h.deps.writePty).not.toHaveBeenCalled()
    expect(h.deps.sendOutput).toHaveBeenCalled()
  })
  it('an unknown pane gets nothing', async () => {
    const h = panesHarness()
    await h.call(CH.castSpell, 'nope', h.prefs.get().spells[0]!.id)
    expect(h.deps.writePty).not.toHaveBeenCalled()
  })
})

describe('quests', () => {
  const watcher = (over: object = {}) => {
    const w = {
      transcriptPath: '/t',
      readReport: async () => ({ text: 'All five passed.', file: '/sub/agent-ak.jsonl' }) as { text: string | null; file: string | null },
      markReportSeen: vi.fn(),
      clearFinished: () => 2,
      ...over,
    }
    // Which watcher holds the record: its file, without reading it. Stamps re-read at the click: unchanged.
    return { reportFile: async () => (await w.readReport()).file, checkStamps: async <P>(p: P[]) => p, ...w }
  }
  it('returns the answer as text and marks it read, opening nothing', async () => {
    const w = watcher()
    const { call, deps } = panesHarness([makePane({ id: 'a', watcher: w as never })])
    expect(await call(CH.openReport, 'a', 'k')).toEqual({ text: 'All five passed.', file: '/sub/agent-ak.jsonl' })
    expect(w.markReportSeen).toHaveBeenCalledWith('k')
    expect(deps.revealPath).not.toHaveBeenCalled()
  })
  it('a running merc\'s TASK reads its record without marking it read', async () => {
    const w = watcher()
    const { call } = panesHarness([makePane({ id: 'a', watcher: w as never })])
    expect(await call(CH.openReport, 'a', 'k', true)).toEqual({ text: 'All five passed.', file: '/sub/agent-ak.jsonl' })
    expect(w.markReportSeen).not.toHaveBeenCalled()
  })
  it('no record, nothing marked', async () => {
    const w = watcher({ readReport: async () => ({ text: null, file: null }) })
    const { call } = panesHarness([makePane({ id: 'a', watcher: w as never })])
    expect(await call(CH.openReport, 'a', 'k')).toEqual({ text: null, file: null })
    expect(w.markReportSeen).not.toHaveBeenCalled()
  })
  it('a pane with no record has no reports', async () => {
    // Said as not found, never as an empty report the panel would call "nothing written".
    expect(await panesHarness([makePane({ id: 'a' })]).call(CH.openReport, 'a', 'k')).toEqual({ text: null, file: null, status: 'not-found', none: 'Its record could not be found.' })
  })
  it('SHOW RECORD reveals the file in Finder', async () => {
    const { call, deps } = panesHarness([makePane({ id: 'a', watcher: watcher() as never })])
    await call(CH.revealReport, 'a', 'k')
    expect(deps.revealPath).toHaveBeenCalledWith('/sub/agent-ak.jsonl')
  })
  it('clears across the panes named and counts them', async () => {
    const { call, deps } = panesHarness([makePane({ id: 'a', watcher: watcher() as never }), makePane({ id: 'b', watcher: watcher() as never })])
    expect(await call(CH.clearQuests, ['a', 'b', 'nope'])).toBe(4)
    expect(deps.push).toHaveBeenCalled()
  })
  it('OWNER UNKNOWN rows open RESULT and clear through the guessed pane\'s watcher (round 5)', async () => {
    const clearPicked = vi.fn(() => 1)
    const w = watcher({ sessionId: 'g1', profile: null, clearPicked, clearFinished: vi.fn(() => 3) })
    const guessed = makePane({ id: 'g', kind: 'shell', running: 'claude', watcher: w as never, adoptedId: 'g1' })
    guessed.binding = { sessionId: 'g1', generation: 0, proof: 'heuristic', since: null }
    const proved = makePane({ id: 'p', watcher: watcher({ sessionId: 'p', profile: null, clearPicked: vi.fn(() => 1) }) as never })
    const { call } = panesHarness([guessed, proved])
    expect(await call(CH.openReport, ORPHAN_UNKNOWN, 'k', false, { session: 'g1' })).toEqual({ text: 'All five passed.', file: '/sub/agent-ak.jsonl' })
    expect(w.markReportSeen).toHaveBeenCalledWith('k')
    const picks = [{ camp: OWN_CAMP, pane: ORPHAN_UNKNOWN, id: 'ak', attempt: 'uuid:1', session: 'g1' }]
    expect(await call(CH.clearQuests, [ORPHAN_UNKNOWN], picks)).toBe(1)
    expect(clearPicked).toHaveBeenCalled()
    expect(await call(CH.clearQuests, [ORPHAN_UNKNOWN])).toBe(3)
  })
  it('nothing cleared is nothing pushed, and a bad list is empty', async () => {
    const { call, deps } = panesHarness([makePane({ id: 'a', watcher: watcher() as never })])
    expect(await call(CH.clearQuests, 'a')).toBe(0)
    expect(deps.push).not.toHaveBeenCalled()
  })
})

describe('a link clicked in a terminal', () => {
  it.each(['http://a.example/', 'https://a.example/x?y=1'])('opens %s', (url) => {
    const { call, deps } = systemHarness()
    call(CH.openUrl, url)
    expect(deps.openExternal).toHaveBeenCalledWith(url)
  })
  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'vscode://x', 'smb://a/b', 'not a url', ''])('refuses %s', (url) => {
    const { call, deps } = systemHarness()
    call(CH.openUrl, url)
    expect(deps.openExternal).not.toHaveBeenCalled()
  })
})

describe('ports', () => {
  it('opens localhost for a real port', () => {
    const { call, deps } = systemHarness()
    call(CH.openPort, 3000)
    expect(deps.openExternal).toHaveBeenCalledWith('http://localhost:3000')
  })
  it.each([[0], [-1], [65536], [1.5], ['3000'], [null]])('refuses %j', (port) => {
    const { call, deps } = systemHarness()
    call(CH.openPort, port)
    expect(deps.openExternal).not.toHaveBeenCalled()
  })
  const serving = () => makePane({ id: 'a', ports: [{ port: 3000, pids: [11] } as never, { port: 4000, pids: [12] } as never] })
  it('stops a port this pane serves, and takes it off the strip at once', async () => {
    const p = serving()
    const { call, deps } = systemHarness([p])
    expect(await call(CH.killPort, 'a', 3000)).toBe(true)
    expect(deps.killPort).toHaveBeenCalledWith(5, [11])
    expect(forgetRole).toHaveBeenCalledWith(3000)
    expect(p.ports.map((x) => x.port)).toEqual([4000])
    expect(deps.push).toHaveBeenCalled()
  })
  it('will not touch a port the pane does not serve', async () => {
    const { call, deps } = systemHarness([serving()])
    expect(await call(CH.killPort, 'a', 9999)).toBe(false)
    expect(deps.killPort).not.toHaveBeenCalled()
  })
  it('no pane or no process, no kill', async () => {
    expect(await systemHarness().call(CH.killPort, 'a', 3000)).toBe(false)
    const h = systemHarness([serving()], { ptyPid: () => null })
    expect(await h.call(CH.killPort, 'a', 3000)).toBe(false)
    expect(h.deps.killPort).not.toHaveBeenCalled()
  })
  it('says when nothing was signalled', async () => {
    const h = systemHarness([serving()], { killPort: async () => 0 })
    expect(await h.call(CH.killPort, 'a', 3000)).toBe(false)
  })
})

describe('choosing a folder', () => {
  it('returns the choice, and null for cancel', async () => {
    const h = systemHarness([], { chooseFolder: async () => ({ canceled: false, filePaths: ['/x'] }) })
    expect(await h.call(CH.browseForProject)).toBe('/x')
    expect(await systemHarness().call(CH.browseForProject)).toBeNull()
  })
  it('never stacks a second chooser, and allows another afterwards', async () => {
    let done = (_v: { canceled: boolean; filePaths: string[] }) => {}
    const chooseFolder = vi.fn(() => new Promise<{ canceled: boolean; filePaths: string[] }>((r) => { done = r }))
    const { call } = systemHarness([], { chooseFolder })
    const first = call(CH.browseForProject)
    expect(await call(CH.browseForProject)).toBeNull()
    expect(chooseFolder).toHaveBeenCalledTimes(1)
    done({ canceled: true, filePaths: [] })
    await first
    void call(CH.browseForProject)
    expect(chooseFolder).toHaveBeenCalledTimes(2)
  })
  it('a chooser that fails does not lock the next one out', async () => {
    const chooseFolder = vi.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue({ canceled: true, filePaths: [] })
    const { call } = systemHarness([], { chooseFolder })
    await expect(call(CH.browseForProject)).rejects.toThrow()
    await call(CH.browseForProject)
    expect(chooseFolder).toHaveBeenCalledTimes(2)
  })
})

describe('files', () => {
  let dir: string
  beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ipc-'))) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('a dropped folder is itself, a dropped file its folder', async () => {
    const f = path.join(dir, 'a.txt'); fs.writeFileSync(f, '')
    const { call } = systemHarness()
    expect(await call(CH.folderForDrop, dir)).toBe(dir)
    expect(await call(CH.folderForDrop, f)).toBe(dir)
  })
  it.each([['.'], ['package.json'], ['relative/path'], [42], [null]])('refuses %j', async (p) => {
    expect(await systemHarness().call(CH.folderForDrop, p)).toBeNull()
  })
  it('a path that is gone is nothing', async () => {
    expect(await systemHarness().call(CH.folderForDrop, path.join(dir, 'gone'))).toBeNull()
  })
  it('saves an attachment, and a second in the same second does not overwrite it', async () => {
    const { call } = systemHarness([], { attachmentsDir: () => path.join(dir, 'att') })
    const a = await call(CH.saveAttachment, new Uint8Array([1]), 'image/png')
    const b = await call(CH.saveAttachment, new Uint8Array([2]), 'image/png')
    expect(a).not.toBe(b)
    expect(fs.readFileSync(a)[0]).toBe(1)
    expect(fs.readFileSync(b)[0]).toBe(2)
  })
  it('a real write failure is not retried forever', async () => {
    fs.chmodSync(dir, 0o500)
    const { call } = systemHarness([], { attachmentsDir: () => dir })
    await expect(call(CH.saveAttachment, new Uint8Array([1]), 'image/png')).rejects.toThrow()
    fs.chmodSync(dir, 0o700)
  }, 1_500)
})

describe('the window\'s log lines', () => {
  it('land in the log, and only well-formed ones, up to the limit', () => {
    const spy = vi.spyOn(log, 'fromRenderer').mockImplementation(() => {})
    const { call } = systemHarness()
    call(CH.log, 'nonsense')
    call(CH.log, { slice: 'not a list' })
    call(CH.log, [null, { msg: 5 }, { lvl: 'info', msg: 'hi', ctx: { a: 1 } }])
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]![1]).toBe('hi')
    spy.mockClear()
    call(CH.log, Array.from({ length: 300 }, () => ({ lvl: 'info', msg: 'x' })))
    expect(spy).toHaveBeenCalledTimes(256)
    spy.mockRestore()
  })
})

describe('choices', () => {
  it('sets the system and pushes', () => {
    const { call, prefs, deps } = prefsHarness()
    call(CH.setSystem, 'gb-01')
    expect(prefs.get().systemId).toBe('gb-01')
    expect(deps.push).toHaveBeenCalled()
  })
  it('a setting that was refused is not pushed', () => {
    const { call, deps } = prefsHarness()
    call(CH.setSetting, 'noSuchKey', 1)
    expect(deps.push).not.toHaveBeenCalled()
  })
  it('one that took is', () => {
    const { call, prefs, deps } = prefsHarness()
    call(CH.setSetting, 'terminalFontSize', 15)
    expect(prefs.get().settings.terminalFontSize).toBe(15)
    expect(deps.push).toHaveBeenCalled()
  })
  it('resets, sets the face, sets spells', () => {
    const { call, prefs, deps } = prefsHarness()
    call(CH.setSetting, 'terminalFace', 'pixel')
    expect(prefs.get().terminalFont).toBe('pixel')
    call(CH.resetSettings)
    expect(prefs.get().terminalFont).toBe('mono')
    const one = prefs.get().spells[0]!
    call(CH.setSpells, [one])
    expect(prefs.get().spells).toEqual([one])
    expect(deps.push).toHaveBeenCalledTimes(3)
  })
  it('lists the user systems and accounts', () => {
    const { call } = prefsHarness({ listProfiles: (() => ['x']) as never })
    expect(call(CH.listUserSystems)).toEqual(['u'])
    expect(call(CH.listAccounts)).toEqual(['x'])
  })
  it('a bad account name is refused', async () => {
    const { call, deps } = prefsHarness()
    await call(CH.createAccount, '../evil')
    expect(deps.ensureProfile).not.toHaveBeenCalled()
    await call(CH.createAccount, 'work')
    expect(deps.ensureProfile).toHaveBeenCalledWith({ account: 'work' })
  })
})

describe('the log', () => {
  it('a START line is never written by value: it can hold a token', () => {
    const info = vi.spyOn(log, 'info')
    const { call } = prefsHarness()
    call(CH.setSetting, 'claudeStart', 'claude --settings sk-secret')
    call(CH.setSetting, 'codexStart', 'codex -c key=sk-secret')
    call(CH.setSetting, 'weapons', false)
    expect(info.mock.calls).toEqual([
      ['setting-changed', { key: 'claudeStart' }], ['setting-changed', { key: 'codexStart' }], ['setting-changed', { key: 'weapons', value: false }],
    ])
    info.mockRestore()
  })
})

describe('the cartridges', () => {
  const found = (p: string) => ({ path: p }) as never
  it('each carries what it will load on: its memory, then CONFIG', async () => {
    const { call, prefs } = prefsHarness({ discoverProjects: (async () => [found('/a'), found('/b')]) as never })
    prefs.rememberProject('/a', { agentId: 'codex', model: 'm', worktree: true })
    prefs.rememberProject('/b', { agentId: 'claude', model: 'auto', worktree: true })
    prefs.setSetting('loadAgent', 'codex')
    const [a, b] = await call(CH.listProjects)
    expect(a).toMatchObject({ path: '/a', agentId: 'codex', model: 'm', worktree: true, remembered: true })
    expect(b).toMatchObject({ path: '/b', agentId: 'codex', model: prefs.get().settings.loadModel, worktree: true, remembered: false })
  })
  it('a choice is remembered against an absolute path only', () => {
    const { call, prefs, deps } = prefsHarness()
    call(CH.setProjectChoice, 'relative', 'claude', 'm', false)
    call(CH.setProjectChoice, 42, 'claude', 'm', false)
    expect(prefs.get().projects).toEqual({})
    expect(deps.push).not.toHaveBeenCalled()
    call(CH.setProjectChoice, '/a', 'codex', 'm', true, true)
    expect(prefs.get().projects['/a']).toEqual({ agentId: 'codex', model: 'm', worktree: true, override: true })
  })
  it('setting isolation preserves the harness policy and any explicit model', () => {
    const { call, prefs } = prefsHarness()
    call(CH.setProjectChoice, '/a', 'claude', 'auto', true, false)
    expect(prefs.get().projects['/a']).toMatchObject({ worktree: true, override: false })
    call(CH.setProjectChoice, '/a', 'codex', 'm', true, true)
    call(CH.setProjectChoice, '/a', 'claude', 'auto', false, false)
    expect(prefs.get().projects['/a']).toEqual({ agentId: 'codex', model: 'm', worktree: false, override: true })
  })
  it('an unknown agent falls back to a real one, and no model means auto', () => {
    const { call, prefs } = prefsHarness()
    call(CH.setProjectChoice, '/a', 'nonsense', '', 'yes', true)
    expect(prefs.get().projects['/a']).toEqual({ agentId: 'claude', model: 'auto', worktree: false, override: true })
  })
})

describe('the shelf harNES keeps', () => {
  const home = '/Users/me'
  const disc = (p: string, n = 1, t = 1) => ({ slug: p.replace(/\W/g, '-'), path: p, sessionCount: n, lastUsedMs: t })

  it('a folder loaded here stays after its session files are deleted', async () => {
    const { call, prefs } = prefsHarness({ home, exists: () => true })
    prefs.recordShelf('/Users/me/p/codex-only', { now: 50, load: true })
    const list = await call(CH.listProjects)
    expect(list.map((p: { path: string }) => p.path)).toEqual(['/Users/me/p/codex-only'])
  })
  it('reads each named account\'s own tree as well', async () => {
    const discoverProjects = vi.fn(async (root?: string) =>
      root === path.join(os.homedir(), '.harnes', 'profiles', 'work', 'projects') ? [disc('/Users/me/p/work-only')] : [disc('/Users/me/p/a')])
    const { call } = prefsHarness({ home, exists: () => true, listProfiles: (async () => ['work']) as never, discoverProjects: discoverProjects as never })
    const list = await call(CH.listProjects)
    expect(list.map((p: { path: string }) => p.path).sort()).toEqual(['/Users/me/p/a', '/Users/me/p/work-only'])
  })
  it('a recorded folder that is missing is not listed, and is still recorded', async () => {
    let there = false
    const { call, prefs } = prefsHarness({ home, exists: () => there })
    prefs.recordShelf('/Volumes/ext/p', { now: 5, load: true })
    expect(await call(CH.listProjects)).toEqual([])
    expect(prefs.get().shelf['/Volumes/ext/p']).toBeDefined()
    there = true
    expect(await call(CH.listProjects)).toHaveLength(1)
  })

  it('two hides in quick succession both land', () => {
    const { call, prefs, deps } = prefsHarness()
    call(CH.hideProjects, ['/a'])
    call(CH.hideProjects, ['/b'])
    expect(prefs.get().settings.hiddenProjects).toEqual(['/a', '/b'])
    expect(deps.push).toHaveBeenCalledTimes(2)
  })
  it('two favorites in quick succession both land, and a mixed set is set, not flipped', () => {
    const { call, prefs } = prefsHarness()
    call(CH.setFavorite, ['/a'], true)
    call(CH.setFavorite, ['/b'], true)
    expect(prefs.get().settings.pinnedProjects).toEqual(['/a', '/b'])
    call(CH.setFavorite, ['/a', '/c'], true)
    expect(prefs.get().settings.pinnedProjects).toEqual(['/a', '/b', '/c'])
    call(CH.setFavorite, ['/a', '/b'], false)
    expect(prefs.get().settings.pinnedProjects).toEqual(['/c'])
  })
  it('two removals then UNDO puts back only the second', () => {
    const { call, prefs } = prefsHarness()
    call(CH.hideProjects, ['/a', '/b'])
    call(CH.hideProjects, ['/c'])
    call(CH.restoreProjects, ['/c'])
    expect(prefs.get().settings.hiddenProjects).toEqual(['/a', '/b'])
  })
  it('UNDO after another change leaves that change alone', () => {
    const { call, prefs } = prefsHarness()
    call(CH.hideProjects, ['/a'])
    call(CH.setFavorite, ['/z'], true)
    call(CH.restoreProjects, ['/a'])
    expect(prefs.get().settings.hiddenProjects).toEqual([])
    expect(prefs.get().settings.pinnedProjects).toEqual(['/z'])
  })
  it('RESTORE of a folder with no session files brings its cartridge back', async () => {
    const { call, prefs } = prefsHarness({ home, exists: () => true })
    call(CH.hideProjects, ['/Users/me/p/gone-from-claude'])
    call(CH.restoreProjects, ['/Users/me/p/gone-from-claude'])
    expect(prefs.get().settings.hiddenProjects).toEqual([])
    const list = await call(CH.listProjects)
    expect(list.map((p: { path: string }) => p.path)).toEqual(['/Users/me/p/gone-from-claude'])
  })
  it('refuses what is not a list of absolute paths', () => {
    const { call, prefs, deps } = prefsHarness()
    call(CH.hideProjects, 'not-a-list')
    call(CH.hideProjects, ['relative', 3])
    call(CH.setFavorite, [null], true)
    expect(prefs.get().settings.hiddenProjects).toEqual([])
    expect(prefs.get().settings.pinnedProjects).toEqual([])
    expect(deps.push).not.toHaveBeenCalled()
  })
  it('all of it survives a restart', async () => {
    const { serializeLayout, parseLayout } = await import('@core/layout')
    const { call, prefs } = prefsHarness()
    call(CH.hideProjects, ['/a'])
    call(CH.setFavorite, ['/b'], true)
    call(CH.restoreProjects, ['/c'])
    const s = prefs.get()
    const saved = serializeLayout({
      window: null, systemId: s.systemId, terminalFont: s.terminalFont, panes: [], projects: s.projects,
      shelf: s.shelf, stage: { active: null, pinned: [] }, settings: s.settings, spells: s.spells,
    })
    const next = createPrefs({})
    next.load(parseLayout(JSON.stringify(saved))!)
    expect(next.get().settings.hiddenProjects).toEqual(['/a'])
    expect(next.get().settings.pinnedProjects).toEqual(['/b'])
    expect(next.get().shelf['/c']).toEqual({ lastUsedMs: 0, loads: 0, chosen: true })
  })
})

describe('LOAD FOLDER is recorded as chosen', () => {
  it('passes the flag through to the load', async () => {
    const { call, life } = panesHarness()
    await call(CH.createSession, { cwd: '/tmp/x', account: 'work', chosen: true })
    expect(life.createSession).toHaveBeenCalledWith('/tmp/x', 'work', { chosen: true })
  })
})

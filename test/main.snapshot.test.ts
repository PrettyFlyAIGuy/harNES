import { buildSessions, buildTerminals, layoutPanes, type BoardInput } from '../src/main/snapshot'
import { claimedSessionIds, resumableShell } from '../src/main/panes'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const board = (panes: Pane[], over: Partial<BoardInput> = {}): BoardInput => ({
  panes,
  parked: () => false,
  contestedExempt: new Set(),
  ...over,
})

const reading = (over: object = {}) => ({
  title: 'the talk', model: 'claude-opus-5-5', stopReason: null, lastTurnId: null,
  tasksCompleted: 0, lastHumanAt: null, mercs: [],
  contextUsed: 50_000, contextWindow: 200_000, contextInferred: false,
  ...over,
}) as Pane['lastReading']

describe('resumableShell', () => {
  it('an agent found in a terminal, with its transcript, can come back', () => {
    expect(resumableShell(makePane({ id: 'a', kind: 'shell', running: 'claude', adoptedId: 's1' }))).toBe(true)
  })
  it('nothing running means nothing to resume', () => {
    expect(resumableShell(makePane({ id: 'a', kind: 'shell', adoptedId: 's1' }))).toBe(false)
  })
  it('no transcript found means no session to name', () => {
    expect(resumableShell(makePane({ id: 'a', kind: 'shell', running: 'claude' }))).toBe(false)
  })
  it('an agent that cannot be told which session to open stays session-only', () => {
    expect(resumableShell(makePane({ id: 'a', kind: 'shell', running: 'codex', adoptedId: 's1', agentId: 'codex' }))).toBe(false)
  })
})

describe('claimedSessionIds', () => {
  it('claims each pane id and the session its watcher follows', () => {
    const watched = makePane({ id: 'p2', watcher: { sessionId: 's2' } as Pane['watcher'] })
    expect([...claimedSessionIds([makePane({ id: 'p1' }), watched])].sort()).toEqual(['p1', 'p2', 's2'])
  })
})

describe('buildSessions', () => {
  it('the card\'s work and READING HISTORY come from the published quest revision', () => {
    const work = { out: 3, commands: 1, busy: 4, byKind: { own: 3 } }
    const [s] = buildSessions({ ...board([makePane({ id: 'a', lastReading: reading() })]), work: () => work, readingHistory: () => true })
    expect(s).toMatchObject({ work, readingHistory: true })
    const [t] = buildSessions(board([makePane({ id: 'a', lastReading: reading() })]))
    expect(t!.readingHistory).toBeUndefined()
  })
  it('a session past the default window with nothing measuring its own says WINDOW UNKNOWN, never a guessed percentage', () => {
    const [s] = buildSessions(board([makePane({ id: 'a', lastReading: reading({ contextUsed: 60_000, contextWindow: 1_000_000, contextInferred: true, contextWindowUnknown: true }) })]))
    expect(s!.context).toMatchObject({ windowUnknown: true, used: 60_000 })
  })
  it('names the card after the folder and carries the talk beside it', () => {
    const [s] = buildSessions(board([makePane({ id: 'a', cwd: '/work/minnows', lastReading: reading() })]))
    expect(s).toMatchObject({ title: 'minnows', aiTitle: 'the talk', model: 'claude-opus-5-5', projectSlug: '-work-minnows' })
  })

  it('reads the status the tick worked out, and never works it out here', () => {
    const [s] = buildSessions(board([makePane({ id: 'a', triaged: { status: 'needs-you', needsReason: 'asked' } })]))
    expect(s).toMatchObject({ status: 'needs-you', needsReason: 'asked' })
  })

  it('has no gauge before a reading, and turns one into HP after', () => {
    const [none] = buildSessions(board([makePane({ id: 'a' })]))
    expect(none!.context).toBeNull()
    const [some] = buildSessions(board([makePane({ id: 'a', lastReading: reading() })]))
    expect(some!.context).not.toBeNull()
  })

  it('a verification override beats any reading', () => {
    const forced = (pct: number) => buildSessions(board(
      [makePane({ id: 'a', lastReading: reading() })], { forcedContextPct: pct },
    ))[0]!.context
    expect(forced(90)).not.toEqual(forced(10))
  })

  it('a NaN override is the same as none', () => {
    const [s] = buildSessions(board([makePane({ id: 'a' })], { forcedContextPct: NaN }))
    expect(s!.context).toBeNull()
  })

  it('reports a parked pane as standby', () => {
    const [s] = buildSessions(board([makePane({ id: 'a' })], { parked: (id) => id === 'a' }))
    expect(s!.standby).toBe(true)
  })

  it('a plain terminal is not a party member', () => {
    expect(buildSessions(board([makePane({ id: 'a', kind: 'shell' })]))).toEqual([])
  })

  it('a terminal with an agent in it is one, for as long as that lasts', () => {
    const [s] = buildSessions(board([makePane({ id: 'a', kind: 'shell', running: 'claude' })]))
    expect(s).toMatchObject({ id: 'a', kind: 'agent' })
  })

  it('flags two panes writing in one folder', () => {
    const sessions = buildSessions(board([
      makePane({ id: 'a', cwd: '/w/same' }), makePane({ id: 'b', cwd: '/w/same', slot: 2 }),
    ]))
    expect(sessions.map((s) => s.contested)).toEqual([true, true])
  })

  it('does not flag a pane exempt from the warning', () => {
    const sessions = buildSessions(board([
      makePane({ id: 'a', cwd: '/w/same' }), makePane({ id: 'b', cwd: '/w/same', slot: 2 }),
    ], { contestedExempt: new Set(['b']) }))
    expect(sessions.map((s) => s.contested)).toEqual([false, false])
  })

  it('an idle terminal does not contest a folder, a busy one does', () => {
    const idle = makePane({ id: 'a', cwd: '/w/same' })
    const shell = makePane({ id: 'b', cwd: '/w/same', slot: 2, kind: 'shell' })
    expect(buildSessions(board([idle, shell]))[0]!.contested).toBe(false)
    const busy = makePane({ id: 'b', cwd: '/w/same', slot: 2, kind: 'shell', running: 'claude' })
    expect(buildSessions(board([idle, busy]))[0]!.contested).toBe(true)
  })

  it('puts starred cards first, and otherwise keeps your order', () => {
    const sessions = buildSessions(board([
      makePane({ id: 'a', slot: 1 }),
      makePane({ id: 'b', slot: 2 }),
      makePane({ id: 'c', slot: 3, railPinned: true }),
    ]))
    expect(sessions.map((s) => s.id)).toEqual(['c', 'a', 'b'])
  })

  it('a demo pane states its values instead of reading them', () => {
    const demo = {
      title: 'Demo', aiTitle: null, cwd: '/demo/x', model: 'opus', status: 'working',
      needsReason: null, ctxPct: 25, mercs: [], screen: ['● doing the thing'],
    } as unknown as Pane['demo']
    const [s] = buildSessions(board([makePane({ id: 'a', demo })]))
    expect(s).toMatchObject({ title: 'Demo', status: 'working', peek: 'doing the thing', configDir: null })
  })
})

describe('buildTerminals', () => {
  it('lists plain shells only', () => {
    const list = buildTerminals([
      makePane({ id: 'a' }),
      makePane({ id: 'b', kind: 'shell', cwd: '/w/repo' }),
      makePane({ id: 'c', kind: 'shell', running: 'claude' }),
    ], 0)
    expect(list.map((t) => t.id)).toEqual(['b'])
    expect(list[0]).toMatchObject({ title: 'repo', kind: 'shell', status: 'idle', needsReason: null })
  })

  it('keeps the pane\'s own seat rather than a private numbering', () => {
    expect(buildTerminals([makePane({ id: 'b', kind: 'shell', slot: 7 })], 0)[0]!.slot).toBe(7)
  })

  it('says working while something prints, and never asks for you', () => {
    const shell = makePane({ id: 'b', kind: 'shell' })
    for (const at of [0, 400, 900]) shell.rhythm.onOutput(at, false)
    expect(buildTerminals([shell], 1000)[0]).toMatchObject({ status: 'working', needsReason: null })
  })
})

describe('layoutPanes', () => {
  it('saves in seat order', () => {
    const saved = layoutPanes([makePane({ id: 'b', slot: 2 }), makePane({ id: 'a', slot: 1 })])
    expect(saved.map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('a demo pane is never written', () => {
    expect(layoutPanes([makePane({ id: 'a', demo: {} as Pane['demo'] })])).toEqual([])
  })

  it('a shell with only scrollback is never written', () => {
    expect(layoutPanes([makePane({ id: 'a', kind: 'shell' })])).toEqual([])
  })

  it('a shell holding a verified conversation keeps its own id, the conversation saved beside it (round 7)', () => {
    const [p] = layoutPanes([makePane({ id: 'pane', kind: 'shell', running: 'claude', adoptedId: 'session', binding: { sessionId: 'session', generation: 1, proof: 'session-record', since: 1 } })])
    expect(p).toMatchObject({ id: 'pane', resumeId: 'session' })
  })

  it('a shell bound by a guess is saved with no conversation to resume (round 7)', () => {
    const [p] = layoutPanes([makePane({ id: 'pane', kind: 'shell', running: 'claude', adoptedId: 'session' })])
    expect(p).toMatchObject({ id: 'pane', resumeId: null })
  })

  it('an agent pane keeps its own id, and absent effort is saved as null', () => {
    const [p] = layoutPanes([makePane({ id: 'a', adoptedId: 'ignored' })])
    expect(p).toMatchObject({ id: 'a', effort: null, model: 'opus', agentId: 'claude' })
  })

  it('carries everything a restore needs', () => {
    const [p] = layoutPanes([makePane({
      id: 'a', account: 'work', label: 'mine', railPinned: true, lastPromptAt: 5, effort: 'high', archetype: 'mage',
    })])
    expect(p).toMatchObject({ account: 'work', label: 'mine', railPinned: true, lastPromptAt: 5, effort: 'high', archetype: 'mage' })
  })
})

describe('a separate copy that failed', () => {
  it('reaches the card, so the stage header can say so', () => {
    const [failed, fine] = buildSessions(board([
      makePane({ id: 'a', slot: 1, copyFailed: true }),
      makePane({ id: 'b', slot: 2 }),
    ]))
    expect(failed!.copyFailed).toBe(true)
    expect(fine!.copyFailed).toBeUndefined()
  })
})

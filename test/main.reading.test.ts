import { steadyNow } from '@core/steadyClock'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { projectSlug } from '@core/transcript'
import { getAdapter } from '../src/agents'
import { nextPartySlot, type Pane } from '../src/main/panes'
import { RECORD_LARGE_BYTES, RECORD_LARGE_EVERY_MS, RECORD_RELOCATE_MS, RECORD_YOUNG_MS, SHELL_QUIET_EVERY_MS, createReader, discoverTranscript, readViaAdapter, type ReaderDeps } from '../src/main/reading'
import { SessionWatcher, type SessionReading } from '../src/main/watcher'
import { makePane } from './helpers/pane'

const reading = (over: Partial<SessionReading> = {}): SessionReading => ({
  title: null, model: null, effort: null, stopReason: null, lastTurnId: null, tasksCompleted: 0,
  lastHumanAt: null, mercs: [], contextUsed: null, contextWindow: 0, contextInferred: false, ...over,
})

function fakeWatcher(next: SessionReading) {
  return {
    sessionId: 'w',
    transcriptPath: '/nowhere',
    read: vi.fn(async () => next),
    observeStatusline: vi.fn(),
    observeScreenPercent: vi.fn(),
    setAgentRun: vi.fn(),
    dispose: vi.fn(),
    start: vi.fn(),
  }
}
const withWatcher = (p: Pane, w: ReturnType<typeof fakeWatcher>) => { p.watcher = w as never; return p }

function reader(list: Pane[], over: Partial<ReaderDeps> = {}) {
  const panes = new Map(list.map((p) => [p.id, p]))
  const deps: ReaderDeps = {
    panes,
    ptyPid: (id) => Number(id.replace(/\D/g, '')) || null,
    foregroundCommands: async () => new Map(),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
    ...over,
  }
  return { r: createReader(deps), panes }
}

let dir: string
const codexReader = getAdapter('codex').reader
const codexChats = getAdapter('codex').chats
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reading-'))
  // Most of this file is about the whole-file path, which an adapter with no reader takes.
  getAdapter('codex').reader = undefined
  // And about an agent that says nothing of whose its chats are. Codex does: test/codexPanes.
  getAdapter('codex').chats = undefined
})
afterEach(() => {
  getAdapter('codex').reader = codexReader
  getAdapter('codex').chats = codexChats
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('finding the transcript a hand-started agent began', () => {
  const cwd = '/work/x'
  const started = Date.now()
  const pane = (id = 's1') => makePane({ id, kind: 'shell', cwd, configDir: dir, startedAt: started })
  const write = (name: string, ageMs: number) => {
    const d = path.join(dir, 'projects', projectSlug(cwd))
    fs.mkdirSync(d, { recursive: true })
    const f = path.join(d, name)
    fs.writeFileSync(f, '')
    const t = new Date(Date.now() - ageMs)
    fs.utimesSync(f, t, t)
  }

  it('finds nothing before the agent has written anything', async () => {
    expect(await discoverTranscript(pane(), [])).toBeNull()
  })
  it('takes the newest record, whatever the names sort to', async () => {
    write('a-old.jsonl', 30_000); write('z-new.jsonl', 1_000)
    expect(await discoverTranscript(pane(), [])).toBe('z-new')
  })
  it('and the other way round', async () => {
    write('a-new.jsonl', 1_000); write('z-old.jsonl', 30_000)
    expect(await discoverTranscript(pane(), [])).toBe('a-new')
  })
  it('never adopts yesterday in the same folder', async () => {
    write('yesterday.jsonl', 24 * 3_600_000)
    expect(await discoverTranscript(pane(), [])).toBeNull()
  })
  it('allows the minute of slack the tick needs', async () => {
    write('just-before.jsonl', 30_000)
    expect(await discoverTranscript(pane(), [])).toBe('just-before')
  })
  it('skips a record another pane holds', async () => {
    write('taken.jsonl', 1_000)
    expect(await discoverTranscript(pane(), [makePane({ id: 'taken' })])).toBeNull()
  })
  it('ignores anything that is not a record', async () => {
    write('notes.txt', 1_000)
    expect(await discoverTranscript(pane(), [])).toBeNull()
  })
})

describe('reading an agent that is not Claude Code', () => {
  const codex = getAdapter('codex')
  const pane = () => makePane({ id: 'c1', agentId: 'codex' })
  const record = () => { const f = path.join(dir, 'r.jsonl'); fs.writeFileSync(f, 'x'); return f }

  it('leaves Claude Code to the watcher', async () => {
    const locate = vi.spyOn(getAdapter('claude'), 'locate')
    expect(await readViaAdapter(makePane({ id: 'a' }))).toBeNull()
    expect(locate).not.toHaveBeenCalled()
  })
  it('no record yet is no reading', async () => {
    vi.spyOn(codex, 'locate').mockReturnValue(null)
    expect(await readViaAdapter(pane())).toBeNull()
  })
  it('a broken adapter cannot take the board down', async () => {
    vi.spyOn(codex, 'locate').mockImplementation(() => { throw new Error('boom') })
    expect(await readViaAdapter(pane())).toBeNull()
    vi.spyOn(codex, 'locate').mockReturnValue(record())
    vi.spyOn(codex, 'parse').mockImplementation(() => { throw new Error('boom') })
    expect(await readViaAdapter(pane())).toBeNull()
  })
  it('a record that vanished between finding and reading is no reading', async () => {
    vi.spyOn(codex, 'locate').mockReturnValue(path.join(dir, 'gone'))
    expect(await readViaAdapter(pane())).toBeNull()
  })
  it('fills what the adapter left out, and passes on what it said', async () => {
    vi.spyOn(codex, 'locate').mockReturnValue(record())
    vi.spyOn(codex, 'parse').mockReturnValue({ title: 'T', contextUsed: 5, tasksCompleted: 2 } as never)
    expect(await readViaAdapter(pane())).toEqual(reading({ title: 'T', contextUsed: 5, tasksCompleted: 2, access: null }))
  })
  it('passes on the permission mode the record shows', async () => {
    vi.spyOn(codex, 'locate').mockReturnValue(record())
    vi.spyOn(codex, 'parse').mockReturnValue({ access: { approval: 'never', sandbox: 'danger-full-access' } } as never)
    expect((await readViaAdapter(pane()))?.access).toEqual({ approval: 'never', sandbox: 'danger-full-access' })
  })
})

describe('reading an adapter pane without repeating the work', () => {
  const codex = getAdapter('codex')
  const record = (name = 'r.jsonl', text = 'x') => { const f = path.join(dir, name); fs.writeFileSync(f, text); return f }
  const old = () => makePane({ id: 'c1', agentId: 'codex', startedAt: Date.now() - RECORD_YOUNG_MS - 1 })

  it('a record already found is not searched for again', async () => {
    const locate = vi.spyOn(codex, 'locate').mockReturnValue(record())
    vi.spyOn(codex, 'parse').mockReturnValue({} as never)
    const p = makePane({ id: 'c1', agentId: 'codex' })
    await readViaAdapter(p); await readViaAdapter(p); await readViaAdapter(p)
    expect(locate).toHaveBeenCalledTimes(1)
  })
  it('it is, once in a while, in case it changed', async () => {
    const locate = vi.spyOn(codex, 'locate').mockReturnValue(record())
    vi.spyOn(codex, 'parse').mockReturnValue({} as never)
    const p = makePane({ id: 'c1', agentId: 'codex' })
    await readViaAdapter(p)
    const later = Date.now() + RECORD_RELOCATE_MS + 1
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await readViaAdapter(p)
    expect(locate).toHaveBeenCalledTimes(2)
  })
  it('a new pane looks every pass until it finds one', async () => {
    const locate = vi.spyOn(codex, 'locate').mockReturnValue(null)
    const p = makePane({ id: 'c1', agentId: 'codex', startedAt: Date.now() })
    await readViaAdapter(p); await readViaAdapter(p)
    expect(locate).toHaveBeenCalledTimes(2)
  })
  it('a new agent in the same terminal does not read the last one\'s record', async () => {
    const first = record('first.jsonl')
    const locate = vi.spyOn(codex, 'locate').mockReturnValue(first)
    vi.spyOn(codex, 'parse').mockReturnValue({ title: 'first' } as never)
    const p = makePane({ id: 'c1', agentId: 'codex', kind: 'shell', running: 'codex' })
    expect((await readViaAdapter(p))!.title).toBe('first')
    locate.mockReturnValue(record('second.jsonl'))
    vi.spyOn(codex, 'parse').mockReturnValue({ title: 'second' } as never)
    p.startedAt += 1
    expect((await readViaAdapter(p))!.title).toBe('second')
    expect(locate).toHaveBeenCalledTimes(2)
  })
  it('an older pane with none looks less often', async () => {
    const locate = vi.spyOn(codex, 'locate').mockReturnValue(null)
    const p = old()
    await readViaAdapter(p); await readViaAdapter(p)
    expect(locate).toHaveBeenCalledTimes(1)
  })
  it('an unchanged record is not read or parsed, and is the same reading', async () => {
    vi.spyOn(codex, 'locate').mockReturnValue(record())
    const parse = vi.spyOn(codex, 'parse').mockReturnValue({} as never)
    const p = old()
    const a = await readViaAdapter(p)
    expect(await readViaAdapter(p)).toBe(a)
    expect(parse).toHaveBeenCalledTimes(1)
  })
  it('a record that moved is parsed', async () => {
    const f = record()
    vi.spyOn(codex, 'locate').mockReturnValue(f)
    const parse = vi.spyOn(codex, 'parse').mockReturnValue({} as never)
    const p = old()
    await readViaAdapter(p)
    fs.appendFileSync(f, 'more')
    await readViaAdapter(p)
    expect(parse).toHaveBeenCalledTimes(2)
  })
  it('a long record growing is parsed less often, and catches up', async () => {
    const f = record('big.jsonl', 'x'.repeat(RECORD_LARGE_BYTES + 1))
    vi.spyOn(codex, 'locate').mockReturnValue(f)
    const parse = vi.spyOn(codex, 'parse').mockReturnValue({} as never)
    const p = old()
    await readViaAdapter(p)
    fs.appendFileSync(f, 'more')
    await readViaAdapter(p)
    expect(parse).toHaveBeenCalledTimes(1)
    const later = Date.now() + RECORD_LARGE_EVERY_MS + 1
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await readViaAdapter(p)
    expect(parse).toHaveBeenCalledTimes(2)
  })
  it('a record deleted is searched for again at once', async () => {
    const f = record()
    const locate = vi.spyOn(codex, 'locate').mockReturnValue(f)
    vi.spyOn(codex, 'parse').mockReturnValue({} as never)
    const p = old()
    await readViaAdapter(p)
    fs.rmSync(f)
    expect(await readViaAdapter(p)).toBeNull()
    await readViaAdapter(p)
    expect(locate).toHaveBeenCalledTimes(2)
  })
})

describe('terminals, when nothing is happening in them', () => {
  const shell = (over: Partial<Pane> = {}) => makePane({ id: 's7', kind: 'shell', slot: 7, ...over })
  it('are asked about once, then left a while', async () => {
    const fg = vi.fn(async () => new Map())
    const { r } = reader([shell()], { foregroundCommands: fg })
    await r.refreshShells(); await r.refreshShells(); await r.refreshShells()
    expect(fg).toHaveBeenCalledTimes(1)
    const later = Date.now() + SHELL_QUIET_EVERY_MS + 1
    vi.spyOn(Date, 'now').mockReturnValue(later)
    await r.refreshShells()
    expect(fg).toHaveBeenCalledTimes(2)
  })
  it('one that has just printed is asked about every pass', async () => {
    const fg = vi.fn(async () => new Map())
    const p = shell()
    // As main/pty stamps it (core/steadyClock).
    p.rhythm.onOutput(steadyNow())
    const { r } = reader([p], { foregroundCommands: fg })
    await r.refreshShells(); await r.refreshShells()
    expect(fg).toHaveBeenCalledTimes(2)
  })
  it('a running agent is never asked where its terminal is', async () => {
    const cwds = vi.fn(async () => new Map())
    const { r } = reader([shell({ running: 'codex', agentId: 'codex' })], { shellCwds: cwds })
    await r.refreshShells()
    expect(cwds).toHaveBeenCalledWith([])
  })
})

describe('a pane that has no record', () => {
  it('a plain terminal reads nothing, even with a record in its folder', async () => {
    const codex = getAdapter('codex')
    const locate = vi.spyOn(codex, 'locate')
    const { r } = reader([])
    expect(await r.refreshPane(makePane({ id: 's1', kind: 'shell', agentId: 'codex' }))).toBe(false)
    expect(locate).not.toHaveBeenCalled()
  })
})

describe('refreshing a pane through its adapter', () => {
  const codex = getAdapter('codex')
  const seed = (next: object) => {
    const f = path.join(dir, 'r.jsonl'); fs.writeFileSync(f, 'x')
    vi.spyOn(codex, 'locate').mockReturnValue(f)
    vi.spyOn(codex, 'parse').mockReturnValue(next as never)
  }
  const pane = (over: Partial<Pane> = {}) => makePane({ id: 'c1', agentId: 'codex', ...over })

  it('no reading is no news', async () => {
    vi.spyOn(codex, 'locate').mockReturnValue(null)
    expect(await reader([]).r.refreshPane(pane())).toBe(false)
  })
  it('the first reading is news', async () => {
    seed({ contextUsed: 1 })
    expect(await reader([]).r.refreshPane(pane())).toBe(true)
  })
  it('a turn finished is news', async () => {
    seed({ tasksCompleted: 5, contextUsed: 1 })
    const { r } = reader([])
    expect(await r.refreshPane(pane({ lastReading: reading({ tasksCompleted: 3, contextUsed: 1 }) }))).toBe(true)
  })
  it('the same reading again is not', async () => {
    seed({ tasksCompleted: 3, contextUsed: 1 })
    const { r } = reader([])
    expect(await r.refreshPane(pane({ lastReading: reading({ tasksCompleted: 3, contextUsed: 1 }) }))).toBe(false)
  })
  it('a new context figure is news', async () => {
    seed({ contextUsed: 2 })
    expect(await reader([]).r.refreshPane(pane({ lastReading: reading({ contextUsed: 1 }) }))).toBe(true)
  })
})

describe('refreshing a watched pane', () => {
  it('the exact statusline figure wins and the screen is not read', async () => {
    const w = fakeWatcher(reading())
    const p = withWatcher(makePane({ id: 'a', buffer: 'Ctx: 41%' }), w)
    const { r } = reader([p], { readContextFile: async () => ({ usedPercentage: 12, windowSize: 200 }) })
    await r.refreshPane(p)
    expect(w.observeStatusline).toHaveBeenCalledWith(12, 200)
    expect(w.observeScreenPercent).not.toHaveBeenCalled()
  })
  it('without one, the figure the agent printed is read off its screen', async () => {
    const w = fakeWatcher(reading())
    const p = withWatcher(makePane({ id: 'a', buffer: 'Ctx: 41%' }), w)
    await reader([p]).r.refreshPane(p)
    expect(w.observeScreenPercent).toHaveBeenCalledWith(41)
    expect(p.ctxMissBuffer).toBeNull()
  })
  it('the same blank screen is not parsed a second time', async () => {
    const w = fakeWatcher(reading())
    const p = withWatcher(makePane({ id: 'a', buffer: 'Ctx: 41%', ctxMissBuffer: 'Ctx: 41%' }), w)
    await reader([p]).r.refreshPane(p)
    expect(w.observeScreenPercent).not.toHaveBeenCalled()
  })
  it('a screen with no figure is not parsed twice, but a new screen is', async () => {
    const w = fakeWatcher(reading())
    const p = withWatcher(makePane({ id: 'a', buffer: 'nothing here' }), w)
    const { r } = reader([p])
    await r.refreshPane(p)
    expect(p.ctxMissBuffer).toBe('nothing here')
    p.buffer = 'still nothing'
    await r.refreshPane(p)
    expect(p.ctxMissBuffer).toBe('still nothing')
  })
  it('a new turn moves the activity clock, a repeat does not', async () => {
    const before = reading({ lastTurnId: 't1' })
    const p = withWatcher(makePane({ id: 'a', lastReading: before }), fakeWatcher(reading({ lastTurnId: 't2' })))
    await reader([p]).r.refreshPane(p)
    expect(p.lastActivityAt).toBeGreaterThan(0)
    p.lastActivityAt = 1
    p.watcher = fakeWatcher(p.lastReading!) as never
    await reader([p]).r.refreshPane(p)
    expect(p.lastActivityAt).toBe(1)
  })
  it('the first reading after a restart leaves the clock alone', async () => {
    const p = withWatcher(makePane({ id: 'a', lastActivityAt: 5 }), fakeWatcher(reading({ lastTurnId: 't1' })))
    await reader([p]).r.refreshPane(p)
    expect(p.lastActivityAt).toBe(5)
  })
  it('the transcript only ever moves the prompt clock forward', async () => {
    const p = withWatcher(makePane({ id: 'a', lastPromptAt: 100 }), fakeWatcher(reading({ lastHumanAt: 50 })))
    await reader([p]).r.refreshPane(p)
    expect(p.lastPromptAt).toBe(100)
    p.watcher = fakeWatcher(reading({ lastHumanAt: 200 })) as never
    await reader([p]).r.refreshPane(p)
    expect(p.lastPromptAt).toBe(200)
  })
  it('backfills a pane with no clock', async () => {
    const p = withWatcher(makePane({ id: 'a' }), fakeWatcher(reading({ lastHumanAt: 50 })))
    await reader([p]).r.refreshPane(p)
    expect(p.lastPromptAt).toBe(50)
  })
  it('the watcher handing back the same object is no change', async () => {
    const same = reading()
    const p = withWatcher(makePane({ id: 'a', lastReading: same }), fakeWatcher(same))
    expect(await reader([p]).r.refreshPane(p)).toBe(false)
  })
  it('a new object is', async () => {
    const p = withWatcher(makePane({ id: 'a', lastReading: reading() }), fakeWatcher(reading()))
    expect(await reader([p]).r.refreshPane(p)).toBe(true)
  })
  it('tells the watcher when the pane’s agent process started, or that none runs', async () => {
    const w = fakeWatcher(reading())
    const launched = withWatcher(makePane({ id: 'p7', launched: { line: '', at: 1234 } }), w)
    await reader([launched]).r.refreshPane(launched)
    expect(w.setAgentRun).toHaveBeenLastCalledWith(1234)
    const w2 = fakeWatcher(reading())
    const parked = withWatcher(makePane({ id: 'parked' }), w2)
    await reader([parked]).r.refreshPane(parked)
    expect(w2.setAgentRun).toHaveBeenLastCalledWith(Number.POSITIVE_INFINITY)
  })
  it('a failed read leaves the other panes refreshing', async () => {
    const w = fakeWatcher(reading())
    w.read.mockRejectedValue(new Error('EIO'))
    const p = withWatcher(makePane({ id: 'a' }), w)
    await expect(reader([p]).r.refreshPane(p)).resolves.toBe(false)
  })
})

describe('an agent starting and stopping in a terminal', () => {
  const shell = (over: Partial<Pane> = {}) => makePane({ id: 's7', kind: 'shell', slot: 7, ...over })
  const running = (cmd: string) => async () => new Map([[7, [cmd]]])

  it('no terminals, no process listing', async () => {
    const foregroundCommands = vi.fn(async () => new Map())
    const { r } = reader([makePane({ id: 'a' })], { foregroundCommands })
    expect(await r.refreshShells()).toBe(false)
    expect(foregroundCommands).not.toHaveBeenCalled()
  })

  it('a terminal with nothing in it stays a terminal', async () => {
    const p = shell()
    expect(await reader([p]).r.refreshShells()).toBe(false)
    expect(p.running).toBeNull()
  })

  it('promotes: it takes the agent and a fresh clock, and keeps its number', async () => {
    const p = shell({ archetype: 'x' as never, stateSince: 5, startedAt: 1, seenAt: 1, configDir: dir })
    const other = makePane({ id: 'a', slot: 9 })
    const was = p.slot
    expect(was).toBeGreaterThan(0)
    const { r } = reader([p, other], { foregroundCommands: running('codex') })
    expect(await r.refreshShells()).toBe(true)
    expect(p).toMatchObject({ running: 'codex', agentId: 'codex', archetype: null, stateSince: null })
    expect(p.slot).toBe(was)
    expect(p.startedAt).toBeGreaterThan(1)
  })

  it('promotes one with no number, from an older board: it gets the next free one', async () => {
    const p = shell({ slot: 0 }), other = makePane({ id: 'a', slot: 9 })
    await reader([p, other], { foregroundCommands: running('codex') }).r.refreshShells()
    expect(p.slot).toBe(nextPartySlot([other]))
  })

  it('a look that failed changes nothing: it is not "nothing is running"', async () => {
    const p = shell({ running: 'claude', agentId: 'claude' })
    const { r } = reader([p], { foregroundCommands: async () => null })
    expect(await r.refreshShells()).toBe(false)
    expect(p.running).toBe('claude')
  })

  it('demotes: everything the agent implied goes with it', async () => {
    const w = fakeWatcher(reading())
    const p = shell({ running: 'claude', adoptedId: 'sess', lastReading: reading() })
    const gate = vi.spyOn(p.gate, 'reset')
    const settle = vi.spyOn(p.settle, 'reset')
    const hold = vi.spyOn(p.hold, 'reset')
    p.watcher = w as never
    expect(await reader([p]).r.refreshShells()).toBe(true)
    expect(w.dispose).toHaveBeenCalled()
    expect(p).toMatchObject({ running: null, adoptedId: null, lastReading: null, watcher: null })
    // A terminal keeps its number: P0 is no pane's.
    expect(p.slot).toBeGreaterThan(0)
    for (const t of [gate, settle, hold]) expect(t).toHaveBeenCalled()
  })

  it('follows a `cd` while the terminal is its own', async () => {
    const p = shell({ cwd: '/a' })
    const { r } = reader([p], { shellCwds: async () => new Map([[7, '/b']]) })
    expect(await r.refreshShells()).toBe(true)
    expect(p.cwd).toBe('/b')
  })

  it('an agent in front of it pins the folder', async () => {
    const p = shell({ cwd: '/a', running: 'claude', configDir: dir })
    const { r } = reader([p], { foregroundCommands: running('claude'), shellCwds: async () => new Map([[7, '/b']]) })
    await r.refreshShells()
    expect(p.cwd).toBe('/a')
  })

  it('promotes in the folder it has moved to, not the one it opened in', async () => {
    const p = shell({ cwd: '/a', configDir: dir })
    const { r } = reader([p], { foregroundCommands: running('claude'), shellCwds: async () => new Map([[7, '/b']]) })
    await r.refreshShells()
    expect(p).toMatchObject({ cwd: '/b', running: 'claude' })
  })

  it('adopts the transcript when it appears, and stops looking', async () => {
    const cwd = '/work/y'
    const d = path.join(dir, 'projects', projectSlug(cwd))
    fs.mkdirSync(d, { recursive: true })
    const start = vi.spyOn(SessionWatcher.prototype, 'start')
    const p = shell({ cwd, running: 'claude', configDir: dir, startedAt: Date.now() })
    const { r } = reader([p], { foregroundCommands: running('claude') })
    expect(await r.refreshShells()).toBe(false) // Nothing written yet: still searching.
    fs.writeFileSync(path.join(d, 'found.jsonl'), '')
    // No session-record folder: taken for an old Claude Code only a minute after it appeared.
    expect(await r.refreshShells()).toBe(false)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
    expect(await r.refreshShells()).toBe(true)
    expect(p.adoptedId).toBe('found')
    expect(p.watcher?.sessionId).toBe('found')
    expect(start).toHaveBeenCalledTimes(1)
    p.watcher?.dispose()
  })

  it('an agent that names its own record is not searched for', async () => {
    const cwd = '/work/z'
    const d = path.join(dir, 'projects', projectSlug(cwd))
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(path.join(d, 'someone-elses.jsonl'), '')
    const p = shell({ cwd, running: 'codex', agentId: 'codex', configDir: dir, startedAt: Date.now() })
    const { r } = reader([p], { foregroundCommands: running('codex') })
    await r.refreshShells()
    expect(p.watcher).toBeNull()
    expect(p.adoptedId).toBeNull()
  })

  it('a terminal with no process yet is passed over', async () => {
    const p = shell({ id: 'nopid' })
    const foregroundCommands = vi.fn(async () => new Map())
    await reader([p], { foregroundCommands }).r.refreshShells()
    expect(foregroundCommands).toHaveBeenCalledWith([])
  })
})

describe('Codex subagents in the board refresh loop', () => {
  it('refreshes the same pane for child events alone, even across partial appends', async () => {
    const codex = getAdapter('codex')
    codex.reader = codexReader
    const f = path.join(dir, 'parent.jsonl')
    fs.writeFileSync(f, '{"type":"event_msg","payload":{"type":"task_started","turn_id":"turn"}}\n')
    vi.spyOn(codex, 'locate').mockReturnValue(f)
    const p = makePane({ id: 'c1', agentId: 'codex' })
    const { r } = reader([p])
    const event = (kind: string) => JSON.stringify({
      type: 'event_msg', payload: { type: 'item_completed', item: {
        type: 'SubAgentActivity', kind, agent_thread_id: 'child', agent_path: '/root/review',
      } },
    })
    expect(await r.refreshPane(p)).toBe(true)
    expect(p.lastReading?.mercs).toEqual([])
    fs.appendFileSync(f, event('started') + '\n')
    expect(await r.refreshPane(p)).toBe(true)
    expect(p.lastReading?.mercs).toMatchObject([{ label: 'review', state: 'working' }])
    fs.appendFileSync(f, event('completed').slice(0, -3))
    expect(await r.refreshPane(p)).toBe(false)
    expect(p.lastReading?.mercs[0]?.state).toBe('working')
    fs.appendFileSync(f, event('completed').slice(-3) + '\n')
    expect(await r.refreshPane(p)).toBe(true)
    expect(p.lastReading?.mercs).toMatchObject([{ label: 'review', state: 'paid' }])
    expect(await r.refreshPane(p)).toBe(false)
  })
})

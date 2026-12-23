/**
 * What a removal carries with it.
 * 1. The `pane-ejected` event names every session the pane showed or had
 *    bound, with its transcript path, profile and whether its owner was
 *    proved, whichever way the pane left and before any feature read it.
 * 2. A helper read cold from its tail publishes no token figure: the tail's
 *    usage is a part, not the total. A checkpoint saved before this round is
 *    read again, never trusted for its count.
 * 3. A helper with no delivery read has no attempt, live or saved: never its
 *    file stamp. A record saved with a stamp draws no attempt.
 * Synthetic fixtures.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { emptyAgentFacts } from '@core/subagents'
import { isCleared, newRecord, questKey, recordMerc } from '@core/quests'
import { createBoard } from '../src/main/board'
import { createEventBus } from '../src/main/events'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import { saveChildFacts } from '../src/main/noticeIndex'
import { printOf } from '../src/main/recordFile'
import type { Pane } from '../src/main/panes'
import { paneRemoved } from '../src/main/paneRemoval'
import { createPrefs } from '../src/main/prefs'
import { profileDir } from '../src/main/profiles'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher, projectsRootFor } from '../src/main/watcher'
import { projectSlug } from '@core/transcript'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

interface Spawn { opts: { id: string }; onExit: (id: string, c: number, sig?: number) => void }
type Heard = { paneId: string; label: string; sessions: Array<{ transcript: string; profile: string | null; owner: 'proved' | 'guessed' }> }

describe('1. the removal event names the pane\'s sessions', () => {
  function harness() {
    const spawns: Spawn[] = []
    const panes = new Map<string, Pane>()
    const quests = new QuestStore({})
    const events = createEventBus()
    const heard: Heard[] = []
    events.on('pane-ejected', (e) => heard.push(e as Heard))
    const deps: LifecycleDeps = {
      panes, board: createBoard(), prefs: createPrefs({}), killPty: vi.fn(), push: vi.fn(),
      spawnPty: (async (opts: Spawn['opts'], _d: unknown, onExit: Spawn['onExit']) => {
        spawns.push({ opts, onExit })
        return {}
      }) as never,
      ptyPid: () => 4242,
      loginShellPath: async () => '/bin',
      processTable: async () => new Map(),
      killTree: () => [],
      sendExit: () => {},
      settled: () => true,
      quests,
      ejected: (pane) => paneRemoved(pane, { quests, events }),
    }
    return { life: createLifecycle(deps), spawns, panes, heard }
  }
  beforeEach(() => { vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {}) })
  afterEach(() => vi.restoreAllMocks())
  const exitOf = (h: ReturnType<typeof harness>, id: string) => h.spawns.find((s) => s.opts.id === id)!.onExit

  for (const way of ['exit', 'crash', 'eject'] as const) {
    // The new rule: a pane somebody typed in stays when its agent crashes, so the crash here is of an untouched one.
    it(`an agent pane that leaves by ${way === 'crash' ? 'a crash as it started, new and never typed in,' : way} before any feature scan: its session, path and proof`, async () => {
      const h = harness()
      const id = await h.life.createSession('/w/p7', null)
      const transcript = h.panes.get(id)!.watcher!.transcriptPath
      expect(path.isAbsolute(transcript)).toBe(true)
      if (way === 'eject') await h.life.eject(id)
      exitOf(h, id)(id, way === 'crash' ? 1 : 0)
      // The reproduction: the event carried only the id and the label.
      expect(h.heard).toEqual([{ paneId: id, label: expect.any(String), sessions: [{ transcript, profile: null, owner: 'proved' }], cwd: expect.any(String), by: expect.any(String) }])
    })
  }

  it('a terminal names none; a guessed binding and a retired session are said as such', async () => {
    const h = harness()
    const t = await h.life.createTerminal(null)
    exitOf(h, t)(t, 0)
    expect(h.heard[0]!.sessions).toEqual([])
    const id = await h.life.createSession('/w/p7', null)
    const pane = h.panes.get(id)!
    pane.binding = { ...pane.binding!, proof: 'heuristic' }
    const older = new SessionWatcher('11111111-1111-4111-8111-111111111111', pane.watcher!.projectSlug, () => {}, pane.watcher!.projectsDir)
    older.setOwner({ paneId: id, generation: 0, proof: 'launched', label: 'P7', profile: '/acct' })
    pane.retired = [older]
    await h.life.eject(id)
    expect(h.heard[1]!.sessions).toEqual([
      { transcript: pane.watcher!.transcriptPath, profile: null, owner: 'guessed' },
      { transcript: older.transcriptPath, profile: '/acct', owner: 'proved' },
    ])
  })
})

describe('1b. a restored pane closed before its watcher exists', () => {
  const RESUME = '55555555-5555-4555-8555-555555555555'
  const transcript = path.join(projectsRootFor(null), projectSlug('/w/p7'), `${RESUME}.jsonl`)
  afterEach(() => vi.restoreAllMocks())

  function harness(hold: Promise<void>) {
    const panes = new Map<string, Pane>()
    const quests = new QuestStore({})
    const events = createEventBus()
    const heard: Heard[] = []
    events.on('pane-ejected', (e) => heard.push(e as Heard))
    const made = vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
    const deps: LifecycleDeps = {
      panes, board: createBoard(), prefs: createPrefs({}), killPty: vi.fn(), push: vi.fn(),
      // ITS LAUNCH STILL AWAITED: the window before the watcher is made.
      spawnPty: (async () => { await hold; return {} }) as never,
      ptyPid: () => null,
      loginShellPath: async () => '/bin',
      processTable: async () => new Map(),
      killTree: () => [],
      sendExit: () => {},
      settled: () => false,
      quests,
      ejected: (pane) => paneRemoved(pane, { quests, events }),
    }
    return { life: createLifecycle(deps), panes, heard, made }
  }

  it('resumed by id, its transcript on disk: named, proved; no watcher is made after', async () => {
    const real = fs.existsSync
    vi.spyOn(fs, 'existsSync').mockImplementation((f) => f === transcript || real(f))
    let release!: () => void
    const h = harness(new Promise<void>((r) => { release = r }))
    const created = h.life.createSession('/w/p7', null, { resumeId: RESUME })
    await new Promise((r) => setTimeout(r, 0))
    expect(h.panes.get(RESUME)?.watcher ?? null).toBeNull()
    await h.life.eject(RESUME)
    // The reproduction: `sessions: []`, so shells opened no reader.
    expect(h.heard).toEqual([{ paneId: RESUME, label: expect.any(String), sessions: [{ transcript, profile: null, owner: 'proved' }], cwd: expect.any(String), by: expect.any(String) }])
    release()
    await created
    expect(h.made).not.toHaveBeenCalled()
  })

  it('saved as a guess (no conversation of its own): named, guessed; a transcript not on disk: nothing', async () => {
    const real = fs.existsSync
    let there = true
    vi.spyOn(fs, 'existsSync').mockImplementation((f) => (f === transcript ? there : real(f)))
    const h = harness(new Promise<void>(() => {}))
    h.life.keepUnstarted('/w/p7', null, { paneId: 'p7-pane', resumeId: null, binding: { sessionId: RESUME, generation: 2 } })
    await h.life.eject('p7-pane')
    expect(h.heard[0]!.sessions).toEqual([{ transcript, profile: null, owner: 'guessed' }])
    there = false
    h.life.keepUnstarted('/w/p7', null, { paneId: 'p8-pane', resumeId: RESUME })
    await h.life.eject('p8-pane')
    expect(h.heard[1]!.sessions).toEqual([])
  })
})

describe('1c. a launch that finishes after its pane left; an account pane kept parked', () => {
  const RESUME = '66666666-6666-4666-8666-666666666666'
  afterEach(() => vi.restoreAllMocks())

  it('the spawn arrives after the eject: exactly that pid\'s tree is stopped, and nothing else of the pane is made', async () => {
    const made = vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
    let release!: () => void
    const hold = new Promise<void>((r) => { release = r })
    let pid: number | null = null
    const table = new Map([[777, { pid: 777, ppid: 1, command: 'claude' }]])
    const killTree = vi.fn((_pid: number, _t: unknown) => [777])
    const killPty = vi.fn()
    const heard: Heard[] = []
    const events = createEventBus()
    events.on('pane-ejected', (e) => heard.push(e as Heard))
    const quests = new QuestStore({})
    const panes = new Map<string, Pane>()
    const life = createLifecycle({
      panes, board: createBoard(), prefs: createPrefs({}), killPty, push: vi.fn(),
      spawnPty: (async () => { await hold; pid = 777; return {} }) as never,
      ptyPid: () => pid,
      loginShellPath: async () => '/bin',
      processTable: async () => table as never,
      killTree: killTree as never,
      sendExit: () => {},
      settled: () => true,
      quests,
      ejected: (pane) => paneRemoved(pane, { quests, events }),
    })
    const created = life.createSession('/w/p7', null, { resumeId: RESUME })
    await new Promise((r) => setTimeout(r, 0))
    await life.eject(RESUME)
    // No process yet: the eject had nothing to stop.
    expect(killTree).not.toHaveBeenCalled()
    release()
    await created
    // The reproduction: the process ran on with no pane, no watcher and no row.
    expect(killTree.mock.calls.map((c) => c[0])).toEqual([777])
    expect(killPty).toHaveBeenCalledWith(RESUME)
    expect(made).not.toHaveBeenCalled()
    expect(panes.has(RESUME)).toBe(false)
    expect(heard).toHaveLength(1)
  })

  it('an account pane parked after a failed creation names its transcript under the account\'s projects tree', async () => {
    vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
    const transcript = path.join(projectsRootFor(profileDir('work')), projectSlug('/w/p7'), `${RESUME}.jsonl`)
    const real = fs.existsSync
    vi.spyOn(fs, 'existsSync').mockImplementation((f) => f === transcript || real(f))
    const heard: Heard[] = []
    const events = createEventBus()
    events.on('pane-ejected', (e) => heard.push(e as Heard))
    const quests = new QuestStore({})
    const life = createLifecycle({
      panes: new Map(), board: createBoard(), prefs: createPrefs({}), killPty: vi.fn(), push: vi.fn(),
      spawnPty: (async () => ({})) as never, ptyPid: () => null, loginShellPath: async () => '/bin',
      processTable: async () => new Map(), killTree: () => [], sendExit: () => {}, settled: () => false,
      quests, ejected: (pane) => paneRemoved(pane, { quests, events }),
    })
    life.keepUnstarted('/w/p7', 'work', { resumeId: RESUME })
    await life.eject(RESUME)
    // The reproduction: looked up under the default root, it named nothing.
    expect(heard[0]!.sessions).toEqual([{ transcript, profile: profileDir('work'), owner: 'proved' }])
  })
})

const SESSION = '99999999-2222-3333-4444-777777777777'
const SLUG = '-home-fixture-r12'
const AGENT = '9cdbfe8e4354fb92'
const T0 = Date.parse('2026-12-12T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

describe('2 and 3. what a helper\'s record is read for', () => {
  let root: string
  let subagents: string
  let parent: string
  let notices: string
  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r12-'))
    parent = path.join(root, SLUG, `${SESSION}.jsonl`)
    subagents = path.join(root, SLUG, SESSION, 'subagents')
    notices = path.join(root, 'cache', 'notices')
    await fsp.mkdir(subagents, { recursive: true })
  })
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }) })

  const record = () => path.join(subagents, `agent-${AGENT}.jsonl`)
  const turn = (n: number, pad = 0) => JSON.stringify({
    type: 'assistant', timestamp: at(1_000 + n), uuid: `x${n}`,
    message: { id: `msg_${n}`, role: 'assistant', model: 'claude-test', stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 100 }, content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { pad: 'p'.repeat(pad) } }] },
  })
  function write(turns: number, pad: number, delivered = true) {
    fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder runner' }))
    const rows = Array.from({ length: turns }, (_, i) => turn(i, pad))
    if (delivered) rows.unshift(JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }))
    fs.writeFileSync(record(), rows.join('\n') + '\n')
    fs.writeFileSync(parent, JSON.stringify({
      type: 'user', timestamp: at(0), uuid: 'l-1',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_launch', content: '[text:10]' }] },
      toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Placeholder runner' },
    }) + '\n')
  }
  const read = async (dir: string | null = null) => {
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, dir, quests)
    w.setOwner({ paneId: 'p9', generation: 0, proof: 'launched', label: 'P9', profile: null })
    const m = (await w.read()).mercs.find((x) => x.agentId === AGENT)!
    w.dispose()
    return { m, quests }
  }

  it('read from the first line: its count is the whole record\'s', async () => {
    write(10, 0)
    expect((await read()).m.tokens).toBe(1_010)
  })

  it('read cold from its tail: no figure, not the tail\'s part; and none after a restart from its checkpoint', async () => {
    write(600, 1_000)
    expect(fs.statSync(record()).size).toBeGreaterThan(256 * 1024)
    // The reproduction: the tail's ~250 turns were shown as the total.
    expect((await read(notices)).m.tokens).toBe(0)
    expect((await read(notices)).m.tokens).toBe(0)
  })

  it('a checkpoint saved before round 12 is not trusted for its count', async () => {
    write(10, 0)
    const st = fs.statSync(record())
    const facts = { ...emptyAgentFacts(true), tokens: 7_749, last: { at: T0, stop: 'tool_use', tool: 'Bash', toolId: 't9', thought: false, spoke: false, apiError: false }, firstWake: { at: T0, uuid: 'w1' }, wake: { at: T0, uuid: 'w1' }, wakes: 1 }
    const h = await fsp.open(record(), 'r')
    const print = await printOf(h, st.size)
    await h.close()
    const dir = path.join(root, 'cache', 'helpers')
    await saveChildFacts(dir, record(), st.size, { facts, sawAssistant: true }, { dev: st.dev, ino: st.ino, print, printAt: st.size })
    expect(fs.readdirSync(dir)).toHaveLength(1)
    expect((await read(notices)).m.tokens).toBe(1_010)
  })

  it('no delivery read: no attempt live or saved, and a stamp saved before draws none', async () => {
    write(3, 0, false)
    const { m, quests } = await read()
    const key = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: AGENT })
    expect(m.attempt).toBeNull()
    // The reproduction: the record took `stamp:<size>:<mtime>`.
    expect(quests.get(key)!.attemptId).toBeNull()
    expect(recordMerc(quests.get(key)!).attempt).toBeNull()
    const old = newRecord('helper', AGENT, { sessionId: SESSION, paneId: 'p9', ownerProof: 'launched', state: 'done', attemptId: 'stamp:123:456', endedAt: 5 })
    expect(recordMerc(old).attempt).toBeNull()
  })

  describe('a CLEAR from the installed build (the v1 file\'s stamp)', () => {
    const say = (uuid: string, ms: number) => JSON.stringify({ type: 'user', timestamp: at(ms), uuid, message: { role: 'user', content: '[text:20]' } })
    const done = (n: number, ms: number) => JSON.stringify({ type: 'assistant', timestamp: at(ms), uuid: `a${n}`, message: { id: `msg_a${n}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:4]' }] } })
    const stampNow = () => {
      const m = fs.statSync(path.join(subagents, `agent-${AGENT}.meta.json`))
      const t = fs.statSync(record())
      return `${m.size}:${m.mtimeMs}|${t.size}:${t.mtimeMs}`
    }
    const key = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: AGENT })
    function setup() {
      write(0, 0, false)
      fs.writeFileSync(record(), [say('w1', 100), done(1, 200)].join('\n') + '\n')
      const quests = new QuestStore()
      const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
      w.setOwner({ paneId: 'p11', generation: 0, proof: 'launched', label: 'P11', profile: null })
      return { quests, w }
    }

    it('saved before any read with no attempt; read, still cleared on the attempt it names; a newer delivery comes back', async () => {
      const { quests, w } = setup()
      quests.importLegacy(SESSION, { cleared: { [AGENT]: stampNow() } }, null)
      // The reproduction: saved with `attemptId: stamp:<file stamp>`.
      expect(quests.get(key)).toMatchObject({ attemptId: null, clearedAttempt: expect.stringMatching(/^stamp:/) })
      expect(quests.data().records.find((r) => questKey(r) === key)!.attemptId).toBeNull()
      expect(isCleared(quests.get(key)!)).toBe(true)
      expect((await w.read()).mercs.map((m) => m.agentId)).toEqual([])
      const named = quests.get(key)!
      expect(named.attemptId).toMatch(/^uuid:/)
      expect(named.clearedAttempt).toBe(named.attemptId)
      expect((await w.read()).mercs).toEqual([])
      fs.appendFileSync(record(), [say('w2', 300), done(2, 400)].join('\n') + '\n')
      expect((await w.read()).mercs.map((m) => m.agentId)).toEqual([AGENT])
      expect(quests.get(key)!.attemptId).not.toBe(named.attemptId)
      w.dispose()
    })

    it('a record changed since the clear comes back on its first read', async () => {
      const { quests, w } = setup()
      quests.importLegacy(SESSION, { cleared: { [AGENT]: stampNow() } }, null)
      fs.appendFileSync(record(), done(3, 500) + '\n')
      expect((await w.read()).mercs.map((m) => m.agentId)).toEqual([AGENT])
      expect(quests.get(key)!.attemptId).toMatch(/^uuid:/)
      w.dispose()
    })

    it('a stamp saved as an attempt by an earlier build loads as none, its CLEAR kept as a token', () => {
      const dir = fs.mkdtempSync(path.join(root, 'q-'))
      const file = path.join(dir, 'quests.json')
      const a = new QuestStore({ file })
      a.importLegacy(SESSION, { cleared: { [AGENT]: '1:2|3:4' } }, null)
      a.saveSync()
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      for (const r of raw.records) if (r.nativeId === AGENT) r.attemptId = r.clearedAttempt
      fs.writeFileSync(file, JSON.stringify(raw))
      const b = new QuestStore({ file })
      expect(b.get(key)).toMatchObject({ attemptId: null, clearedAttempt: 'stamp:1:2|3:4' })
      expect(isCleared(b.get(key)!)).toBe(true)
      a.dispose()
      b.dispose()
    })
  })

  it('no delivery read, swept by CLEAR FINISHED: hidden by its stamp as a token only, back once written again', async () => {
    write(3, 0, false)
    fs.appendFileSync(record(), JSON.stringify({ type: 'assistant', timestamp: at(9_000), uuid: 'end', message: { id: 'msg_end', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:4]' }] } }) + '\n')
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    w.setOwner({ paneId: 'p9', generation: 0, proof: 'launched', label: 'P9', profile: null })
    w.setAgentRun(Number.POSITIVE_INFINITY)
    const key = questKey({ kind: 'helper', profile: null, sessionId: SESSION, nativeId: AGENT })
    expect((await w.read()).mercs.map((m) => m.agentId)).toEqual([AGENT])
    expect(w.clearFinished()).toBe(1)
    expect((await w.read()).mercs).toEqual([])
    // Never named by the stamp: no attempt, and a row drawn from it offers nothing.
    expect(quests.get(key)!.attemptId).toBeNull()
    expect(quests.get(key)!.clearedAttempt).toMatch(/^stamp:/)
    fs.appendFileSync(record(), JSON.stringify({ type: 'assistant', timestamp: at(9_500), uuid: 'more', message: { id: 'msg_more', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:4]' }] } }) + '\n')
    expect((await w.read()).mercs.map((m) => m.agentId)).toEqual([AGENT])
    expect(quests.get(key)!.clearedAttempt).toBeNull()
    w.dispose()
  })
})

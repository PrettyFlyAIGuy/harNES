/**
 * HELP FROM CLAUDE CODE'S OWN PID FILE. A pane showed HELP for a
 * question asked in an earlier reply's prose while ~/.claude/sessions/<pid>.json
 * said `idle`. When the file is readable it decides HELP; otherwise the screen
 * does, as before. Fixtures in fixtures/claude-pid are the recorded files from
 * Claude Code 2.1.331 (cwd redacted).
 */
import fs from 'node:fs'
import path from 'node:path'
import { BlockedGate, looksWaiting } from '@core/status'
import { choosePidFile, helpVerdict, isDescendant, parseClaudePidFile, type ClaudePidFile } from '@core/claudePidFile'
import { readClaudePidStates, sessionsDirFor, type PidFileDeps, type PidPane } from '../src/main/claudePidFiles'
import { createReader, type ReaderDeps } from '../src/main/reading'
import { log } from '../src/main/log'
import { evaluateStatuses } from '../src/main/status'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

const FIX = path.join(__dirname, 'fixtures', 'claude-pid')
const fixture = (name: string) => fs.readFileSync(path.join(FIX, `${name}.json`), 'utf8')
/** The recorded session and pid. */
const REC_SESSION = 'aba37c2c-a0c1-4c45-b7ff-12c8b0c33ff4'
const REC_PID = 41210

/** The shape of the real false HELP: a question in an earlier reply, a statement last, the /clear hint. */
const QUESTION_IN_PROSE = [
  '⏺ Two ways to fix it. Which do you want: patch the reader, or rewrite the gate?',
  '',
  '❯ the reader',
  '',
  '⏺ Done. The reader now skips partial lines and the tests pass.',
  '',
  '─────────────────────────────',
  '❯ ',
  '─────────────────────────────',
  '  new task? /clear to save 153.1k tokens',
].join('\n')

const PERMISSION_SCREEN = ' Do you want to create hello.txt?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend'

describe('parsing the pid file', () => {
  it('reads every recorded shape', () => {
    expect(parseClaudePidFile(fixture('idle'))).toEqual({ pid: REC_PID, sessionId: REC_SESSION, status: 'idle', waitingFor: null })
    expect(parseClaudePidFile(fixture('busy'))?.status).toBe('busy')
    expect(parseClaudePidFile(fixture('permission'))).toMatchObject({ status: 'waiting', waitingFor: 'permission prompt' })
    expect(parseClaudePidFile(fixture('input-needed'))).toMatchObject({ status: 'waiting', waitingFor: 'input needed' })
    expect(parseClaudePidFile(fixture('dialog-open'))).toMatchObject({ status: 'waiting', waitingFor: 'dialog open' })
  })

  it('maps the recorded shapes to a verdict', () => {
    const v = (n: string) => helpVerdict(parseClaudePidFile(fixture(n)))
    expect(v('idle')).toBe('quiet')
    expect(v('busy')).toBe('quiet')
    expect(v('permission')).toBe('help')
    expect(v('input-needed')).toBe('help')
    // The /resume picker: the user's own dialog, not a question for them.
    expect(v('dialog-open')).toBe('quiet')
  })

  it('anything partial or unknown is unknown, never quiet', () => {
    expect(parseClaudePidFile('{"pid":1,"sessionId":"s","sta')).toBeNull()
    expect(parseClaudePidFile('null')).toBeNull()
    expect(parseClaudePidFile('{"pid":1,"sessionId":"s"}')).toBeNull()
    // A status not seen before says nothing of HELP, and the session still counts: `shell` came with 2.1.35x.
    for (const status of ['shell', 'compacting']) {
      const f = parseClaudePidFile(JSON.stringify({ pid: 1, sessionId: 's', status }))
      expect(f).toMatchObject({ pid: 1, sessionId: 's', status })
      // Idle with its own command running is quiet, whatever its last answer looks like; a new word leaves it to the screen.
      expect(helpVerdict(f)).toBe(status === 'shell' ? 'quiet' : 'unknown')
    }
    expect(parseClaudePidFile('{"pid":1,"sessionId":"s"}')).toBeNull()
    expect(parseClaudePidFile('{"pid":"1","sessionId":"s","status":"idle"}')).toBeNull()
    expect(helpVerdict(null)).toBe('unknown')
    expect(helpVerdict({ pid: 1, sessionId: 's', status: 'waiting', waitingFor: 'something new' })).toBe('unknown')
    expect(helpVerdict({ pid: 1, sessionId: 's', status: 'waiting', waitingFor: null })).toBe('unknown')
  })
})

describe('which file is the pane\'s', () => {
  const f = (pid: number, sessionId: string): ClaudePidFile => ({ pid, sessionId, status: 'idle', waitingFor: null })

  it('the one file with the pane\'s session', () => {
    expect(choosePidFile({ files: [f(1, 'other'), f(2, 'mine')], sessionIds: ['mine'], inPane: null })?.pid).toBe(2)
  })

  it('two files on one session: the one inside the pane\'s terminal', () => {
    const files = [f(1, 'mine'), f(2, 'mine')]
    expect(choosePidFile({ files, sessionIds: ['mine'], inPane: (p) => p === 2 })?.pid).toBe(2)
    // Cannot tell them apart: the screen decides.
    expect(choosePidFile({ files, sessionIds: ['mine'], inPane: null })).toBeNull()
  })

  it('no session match (a /clear moved it): the one file inside the pane\'s terminal, else nothing', () => {
    const files = [f(1, 'other'), f(2, 'new-after-clear')]
    expect(choosePidFile({ files, sessionIds: ['mine'], inPane: (p) => p === 2 })?.pid).toBe(2)
    expect(choosePidFile({ files, sessionIds: ['mine'], inPane: null })).toBeNull()
    expect(choosePidFile({ files, sessionIds: ['mine'], inPane: () => false })).toBeNull()
  })

  it('walks the process table up to the pane\'s terminal, and stops on a cycle', () => {
    const parents = new Map([[30, 20], [20, 10], [10, 1], [7, 8], [8, 7]])
    expect(isDescendant(30, 10, parents)).toBe(true)
    expect(isDescendant(10, 10, parents)).toBe(true)
    expect(isDescendant(30, 99, parents)).toBe(false)
    expect(isDescendant(7, 99, parents)).toBe(false)
  })
})

describe('reading the folder', () => {
  const HOME = '/home/u'
  const DIR = sessionsDirFor(null, HOME)
  function deps(files: Record<string, string>, over: Partial<PidFileDeps> = {}): PidFileDeps {
    return {
      home: () => HOME,
      listDir: async (d) => (d === DIR ? Object.keys(files) : Promise.reject(new Error('ENOENT'))),
      readFile: async (p) => {
        const t = files[path.basename(p)]
        return t === undefined ? Promise.reject(new Error('ENOENT')) : t
      },
      alive: () => true,
      ptyPid: () => null,
      processParents: async () => null,
      ...over,
    }
  }
  const pane = (id: string, over: Partial<PidPane> = {}): PidPane => ({ id, configDir: null, adoptedId: null, watcherSessionId: null, ...over })

  it('finds the pane by its session id and reports what the file says', async () => {
    const out = await readClaudePidStates([pane(REC_SESSION)], deps({ [`${REC_PID}.json`]: fixture('permission'), 'x.key': 'k' }))
    expect(out.get(REC_SESSION)).toMatchObject({ pid: REC_PID, status: 'waiting', waitingFor: 'permission prompt', verdict: 'help' })
  })

  it('a missing folder or file is no state', async () => {
    expect((await readClaudePidStates([pane(REC_SESSION, { configDir: '/elsewhere' })], deps({ [`${REC_PID}.json`]: fixture('idle') }))).get(REC_SESSION)).toBeNull()
    expect((await readClaudePidStates([pane(REC_SESSION)], deps({}))).get(REC_SESSION)).toBeNull()
  })

  it('a stale pid (process gone) is no state', async () => {
    const out = await readClaudePidStates([pane(REC_SESSION)], deps({ [`${REC_PID}.json`]: fixture('idle') }, { alive: () => false }))
    expect(out.get(REC_SESSION)).toBeNull()
  })

  it('a file for another session is no state, unless its process runs in the pane', async () => {
    const files = { [`${REC_PID}.json`]: fixture('idle') }
    expect((await readClaudePidStates([pane('someone-else')], deps(files))).get('someone-else')).toBeNull()
    const inPane = deps(files, { ptyPid: () => 100, processParents: async () => new Map([[REC_PID, 100], [100, 1]]) })
    expect((await readClaudePidStates([pane('someone-else')], inPane)).get('someone-else')).toMatchObject({ pid: REC_PID, verdict: 'quiet' })
  })

  it('a background job never answers for the pane\'s HELP, not even alone, nor holding its session', async () => {
    const tree = { ptyPid: () => 100, processParents: async () => new Map([[REC_PID, 200], [200, 100], [100, 1]]) }
    for (const name of ['permission', 'idle']) {
      const job = JSON.stringify({ ...JSON.parse(fixture(name)), kind: 'bg' })
      for (const id of ['the-pane', REC_SESSION]) {
        expect((await readClaudePidStates([pane(id)], deps({ [`${REC_PID}.json`]: job }, tree))).get(id)).toBeNull()
        // Its agent's record half written beside it.
        expect((await readClaudePidStates([pane(id)], deps({ [`${REC_PID}.json`]: job, '200.json': '{"pid":200,"sess' }, tree))).get(id)).toBeNull()
      }
    }
  })

  it('a file whose name disagrees with its pid, or is half-written, is not read', async () => {
    expect((await readClaudePidStates([pane(REC_SESSION)], deps({ '999.json': fixture('idle') }))).get(REC_SESSION)).toBeNull()
    expect((await readClaudePidStates([pane(REC_SESSION)], deps({ [`${REC_PID}.json`]: '{"pid":41210,"sess' }))).get(REC_SESSION)).toBeNull()
  })

  it('asks the process table only when the session id is not enough', async () => {
    const processParents = vi.fn(async () => new Map<number, number>())
    await readClaudePidStates([pane(REC_SESSION)], deps({ [`${REC_PID}.json`]: fixture('idle') }, { processParents, ptyPid: () => 5 }))
    expect(processParents).not.toHaveBeenCalled()
  })
})

describe('a status word harNES does not know', () => {
  it('is one log line for each word and version, with nothing else in it; `shell` is known', async () => {
    const said = vi.spyOn(log, 'once').mockImplementation(() => {})
    const read = (o: object) => readClaudePidStates([{ id: 's', configDir: '/c', adoptedId: null, watcherSessionId: null }], {
      ptyPid: () => null, processParents: async () => null, listDir: async () => ['7.json'], alive: () => true,
      readFile: async () => JSON.stringify({ pid: 7, sessionId: 's', cwd: '/private/place', name: 'private', ...o }),
    })
    expect((await read({ status: 'shell', version: '2.1.355' })).get('s')).toMatchObject({ status: 'shell', verdict: 'quiet' })
    expect(said).not.toHaveBeenCalled()
    expect((await read({ status: 'dreaming', version: '2.1.400' })).get('s')).toMatchObject({ sessionId: 's', verdict: 'unknown' })
    expect(said.mock.calls).toEqual([['warn', 'claude-status-unknown:dreaming:2.1.400', 'claude-status-unknown', { status: 'dreaming', version: '2.1.400' }]])
    said.mockClear()
    await read({ status: 'a private sentence' })
    expect(said.mock.calls[0]![3]).toEqual({ status: '(not a word)', version: 'unknown' })
    said.mockRestore()
  })
})

describe('HELP on the status tick', () => {
  afterEach(() => vi.restoreAllMocks())
  const NOW = 10_000
  const pid = (name: string) => {
    const f = parseClaudePidFile(fixture(name))!
    return { ...f, verdict: helpVerdict(f) }
  }
  /** A pane with the dwell served, so the screen's word lands on the first tick. */
  const claudePane = (buffer: string, claudePid: Pane['claudePid'], over: Partial<Pane> = {}) =>
    makePane({ id: 'p', buffer, gate: new BlockedGate(0), stateSince: 100, seenAt: 200, claudePid, ...over })
  const tick = (p: Pane) => evaluateStatuses({ panes: [p], isVisible: () => false, focused: () => false, alert: () => {} }, NOW)

  it('the real false HELP: the screen still reads as a question without the file', () => {
    expect(looksWaiting(QUESTION_IN_PROSE)).toBe(true)
    const p = claudePane(QUESTION_IN_PROSE, null)
    tick(p)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'asked' })
  })

  it('idle in the file and a question on screen: not HELP, and it says so once', () => {
    const infos: Array<[string, unknown]> = []
    vi.spyOn(log, 'info').mockImplementation((msg: string, ctx?: unknown) => { infos.push([msg, ctx]) })
    const p = claudePane(QUESTION_IN_PROSE, pid('idle'))
    tick(p)
    expect(p.triaged.needsReason).not.toBe('asked')
    expect(p.triaged.status).toBe('idle')
    tick(p)
    const lines = infos.filter(([m]) => m === 'help-suppressed')
    expect(lines).toHaveLength(1)
    expect(lines[0]![1]).toMatchObject({ pane: 'p', screenReason: 'asked', status: 'idle' })
  })

  it('busy in the file: not HELP either', () => {
    const p = claudePane(PERMISSION_SCREEN, pid('busy'))
    tick(p)
    expect(p.triaged.needsReason).not.toBe('asked')
  })

  it('waiting on a permission prompt: HELP', () => {
    const p = claudePane(PERMISSION_SCREEN, pid('permission'))
    tick(p)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'asked' })
  })

  it('waiting on a permission prompt the screen has not shown yet: HELP, logged as the file\'s', () => {
    const infos: string[] = []
    vi.spyOn(log, 'info').mockImplementation((msg: string) => { infos.push(msg) })
    const p = claudePane('⏺ Write(hello.txt)', pid('permission'))
    tick(p)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'asked' })
    expect(infos).toContain('help-from-pidfile')
  })

  it('waiting on an AskUserQuestion: HELP', () => {
    const p = claudePane('⏺ a question', pid('input-needed'))
    tick(p)
    expect(p.triaged.needsReason).toBe('asked')
  })

  it('a dialog open (the /resume picker): not HELP, whatever is on screen', () => {
    const p = claudePane(PERMISSION_SCREEN, pid('dialog-open'))
    tick(p)
    expect(p.triaged.needsReason).not.toBe('asked')
  })

  it('no file: the screen decides, as before', () => {
    const p = claudePane(PERMISSION_SCREEN, null)
    tick(p)
    expect(p.triaged).toEqual({ status: 'needs-you', needsReason: 'asked' })
  })

  it('an unknown shape: the screen decides, as before', () => {
    const p = claudePane(PERMISSION_SCREEN, { pid: 1, sessionId: 'p', status: 'waiting', waitingFor: 'new kind', verdict: 'unknown' })
    tick(p)
    expect(p.triaged.needsReason).toBe('asked')
  })

  it('the file leaving waiting clears HELP on the next tick', () => {
    const p = claudePane(PERMISSION_SCREEN, pid('permission'))
    tick(p)
    expect(p.triaged.needsReason).toBe('asked')
    p.claudePid = pid('busy')
    tick(p)
    expect(p.triaged.needsReason).not.toBe('asked')
  })
})

describe('the reading tick keeps the pane\'s pid state', () => {
  function reader(panes: Pane[], files: Record<string, string>) {
    const map = new Map(panes.map((p) => [p.id, p]))
    const deps: ReaderDeps = {
      panes: map,
      ptyPid: () => null,
      foregroundCommands: async () => new Map(),
      shellCwds: async () => new Map(),
      readContextFile: async () => null,
      isVisible: () => false,
      readBranch: async () => null,
      changed: () => {},
      processParents: async () => null,
      pidFiles: {
        home: () => '/home/u',
        listDir: async () => Object.keys(files),
        readFile: async (p) => files[path.basename(p)] ?? Promise.reject(new Error('ENOENT')),
        alive: () => true,
      },
    }
    return createReader(deps)
  }

  it('sets it for a Claude pane, leaves a Codex pane without one, and reports a change once', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const claude = makePane({ id: REC_SESSION })
    const codex = makePane({ id: 'codex-pane', agentId: 'codex' })
    const r = reader([claude, codex], { [`${REC_PID}.json`]: fixture('idle') })
    expect(await r.refreshClaudePids()).toBe(true)
    expect(claude.claudePid).toMatchObject({ pid: REC_PID, status: 'idle', verdict: 'quiet' })
    expect(codex.claudePid).toBeNull()
    expect(await r.refreshClaudePids()).toBe(false)
    vi.restoreAllMocks()
  })
})

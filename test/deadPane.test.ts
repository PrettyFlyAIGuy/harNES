/** An agent that dies keeps its pane, says so, and opens the same conversation again. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { StartFailure } from '@core/startFlags'
import { StartFailNotice } from '../src/renderer/components/StartFailNotice'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import { folderMissing } from '../src/main/startCheck'
import { cleanPanes } from '@core/layout'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { SessionWatcher } from '../src/main/watcher'
import { layoutPanes } from '../src/main/snapshot'
import { evaluateStatuses } from '../src/main/status'
import { notifyPane } from '../src/main/notify'
import { resetStartReport, startFailures } from '../src/main/startReport'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))

type Exit = (id: string, code: number, sig?: number) => void
let home: string
let work: string
const MIN = 60_000

function harness(over: Partial<LifecycleDeps> = {}) {
  const spawns: Array<{ id: string; args: string[]; exit: Exit; data: (id: string, c: string, e: boolean) => void }> = []
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const sendExit = vi.fn()
  const life = createLifecycle({
    panes, board, prefs: createPrefs({}), push: vi.fn(), killPty: vi.fn(), sendExit,
    spawnPty: (async (o: { id: string; args: string[] }, data: never, exit: Exit) => { spawns.push({ id: o.id, args: o.args, exit, data }); return {} }) as never,
    ptyPid: () => null, loginShellPath: async () => '/bin', processTable: async () => new Map(), killTree: () => [], settled: () => true,
    folderMissing, visible: (id) => board.stage.active === id,
    ...over,
  })
  return { life, spawns, panes, board, sendExit }
}
/** The transcript a real Claude would have written by now. */
function saved(pane: Pane): void {
  fs.mkdirSync(path.dirname(pane.watcher!.transcriptPath), { recursive: true })
  fs.writeFileSync(pane.watcher!.transcriptPath, '{}\n')
}
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

beforeEach(() => {
  resetStartReport()
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dead-')))
  work = path.join(home, 'work')
  fs.mkdirSync(work)
  vi.stubEnv('HOME', home)
  vi.stubEnv('CODEX_HOME', path.join(home, '.codex'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, '.claude'))
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs() })

it.each([['killed', 0, 9], ['SIGTERM caught', 143, undefined], ['an error code', 1, undefined]] as const)('%s after a minute: the pane stays, and the button opens the same chat', async (_n, code, sig) => {
  const h = harness()
  const id = await h.life.createSession(work, null)
  const pane = h.panes.get(id)!
  saved(pane)
  pane.buffer = 'Reading files\n────\n> \nHalf way there\n'
  later(MIN)
  h.spawns[0]!.exit(id, code, sig)
  expect(h.panes.get(id)).toBe(pane)
  expect(h.sendExit).not.toHaveBeenCalled()
  expect(pane.notStarted).toMatchObject({ why: 'ended', lines: ['Reading files', 'Half way there'] })
  expect(pane.notStarted!.say).toContain('Its chat is saved.')
  // Only the button: looking away and back does not wipe the message.
  h.board.stage = { active: null, pinned: [] }
  h.life.wakeVisible()
  h.board.stage = { active: id, pinned: [] }
  h.life.wakeVisible()
  await new Promise((r) => setTimeout(r, 0))
  expect(h.spawns).toHaveLength(1)
  await h.life.tryStart([id])
  expect(h.spawns).toHaveLength(2)
  expect(h.spawns[1]!.args).toEqual(['--resume', id])
  expect(pane.notStarted).toBeNull()
  // It can die again, even at once, and still be there.
  h.spawns[1]!.exit(id, 1)
  expect(pane.notStarted?.why).toBe('ended')
  expect(layoutPanes(h.panes.values()).map((p) => p.id)).toEqual([id])
})
it('/exit and Ctrl-C twice (0) close the pane; so does an eject, and a quit touches nothing', async () => {
  let quitting = false
  const h = harness({ quitting: () => quitting })
  const [a, b, c] = [await h.life.createSession(work, null), await h.life.createSession(work, null), await h.life.createSession(work, null)]
  later(MIN)
  h.spawns[0]!.exit(a, 0)
  expect(h.panes.has(a)).toBe(false)
  await h.life.eject(b)
  h.spawns[1]!.exit(b, 0, 1)
  expect(h.panes.has(b)).toBe(false)
  quitting = true
  h.spawns[2]!.exit(c, 0, 15)
  expect(h.panes.get(c)!.notStarted).toBeFalsy()
})
it('a new pane that quits in its first seconds is a failed start, as before', async () => {
  const h = harness()
  const id = await h.life.createSession(work, null)
  h.spawns[0]!.exit(id, 1)
  expect(h.panes.has(id)).toBe(false)
  expect(startFailures()['claude']).toBeTruthy()
})
it('with no saved chat it says it will start a new one, and does', async () => {
  const h = harness()
  const id = await h.life.createSession(work, null)
  later(MIN)
  h.spawns[0]!.exit(id, 0, 9)
  expect(h.panes.get(id)!.notStarted!.say).toContain('the button starts a new one')
  await h.life.tryStart([id])
  expect(h.spawns[1]!.args).toEqual(['--session-id', id])
})
/** A record as Codex 0.179 writes its first line: long, and cut by a head read. */
function rollout(thread: string, wrote: number, more: Record<string, unknown> = {}, cwd = work): void {
  const day = path.join(home, '.codex/sessions/2026/12/22')
  fs.mkdirSync(day, { recursive: true })
  const f = path.join(day, `rollout-2026-12-22T08-00-00-${thread}.jsonl`)
  fs.writeFileSync(f, JSON.stringify({ timestamp: '2026-12-22T16:00:00Z', type: 'session_meta', payload: { id: thread, cwd, originator: 'codex-tui', source: 'cli', ...more, base_instructions: 'x'.repeat(20_000) } }) + '\n')
  fs.utimesSync(f, wrote / 1000, wrote / 1000)
}
const codexDies = async (records: (t0: number) => void, written = true) => {
  const h = harness()
  const t0 = Date.now()
  const id = await h.life.createSession(work, null, { agentId: 'codex' })
  if (written) h.life.markPrompt(id)
  records(t0)
  vi.setSystemTime(t0 + 90 * MIN)
  h.spawns[0]!.exit(id, 0, 9)
  const say = h.panes.get(id)!.notStarted!.say
  await h.life.tryStart([id])
  return { say, args: h.spawns.at(-1)!.args }
}
it('Codex opens its own chat when only one can be its own; jobs, helpers, other folders and older ones are no rivals', async () => {
  const got = await codexDies((t) => {
    rollout('mine', t + 30 * MIN)
    rollout('job', t + 40 * MIN, { originator: 'codex_exec', source: 'exec' })
    rollout('helper', t + 41 * MIN, { source: { subagent: { other: 'x' } } })
    rollout('elsewhere', t + 42 * MIN, {}, '/somewhere/else')
    rollout('before', t - 5_000)
  })
  expect(got.args).toEqual(['resume', 'mine'])
  expect(got.say).toContain('Its chat is saved.')
})
it.each([['wrote later', 60], ['wrote earlier', 20]])('another Codex in the folder, closed or in another terminal, that %s: no guess', async (_n, at) => {
  const got = await codexDies((t) => { rollout('mine', t + 30 * MIN); rollout('other', t + at * MIN, { source: 'vscode' }) })
  expect(got.args).toEqual([])
  expect(got.say).toContain('the button starts a new one')
})
it('a Codex pane nobody wrote in has no chat, whoever else wrote in the folder', async () => {
  const got = await codexDies((t) => rollout('other', t + 30 * MIN), false)
  expect(got.args).toEqual([])
  expect(got.say).toContain('the button starts a new one')
})
it('"No, exit" to the trust question closes the pane, early or late, with nothing said', async () => {
  for (const wait of [1_000, MIN]) {
    const h = harness()
    const id = await h.life.createSession(work, null)
    h.spawns[0]!.data(id, "\x1b[2mClaude Code didn't start because this folder isn't trusted.\x1b[0m\r\n", false)
    later(wait)
    h.spawns[0]!.exit(id, 1)
    expect(h.panes.has(id)).toBe(false)
    expect(startFailures()).toEqual({})
  }
})
it('a missing folder is named, nothing is started, and it is tried again once it is back', async () => {
  const h = harness()
  const gone = path.join(home, 'gone')
  const id = await h.life.createSession(gone, null, { agentId: 'codex' })
  expect(h.spawns).toEqual([])
  expect(h.panes.get(id)!.notStarted).toEqual({ why: 'folder', say: 'The project folder is missing. Nothing was started.', file: gone })
  expect(startFailures()).toEqual({})
  await h.life.tryStart([id])
  expect(h.spawns).toEqual([])
  fs.mkdirSync(gone)
  await h.life.tryStart([id])
  expect(h.spawns).toHaveLength(1)
  expect(h.panes.get(id)!.notStarted).toBeNull()
})
it('the card says FAILED, once, with a banner that says why', async () => {
  const h = harness()
  const id = await h.life.createSession(work, null)
  const pane = h.panes.get(id)!
  later(MIN)
  h.spawns[0]!.exit(id, 0, 9)
  const alert = vi.fn()
  const tick = () => evaluateStatuses({ panes: h.panes.values(), isVisible: () => false, focused: () => false, alert }, performance.now() + 10 * MIN)
  tick(); tick(); tick()
  expect(pane.triaged).toEqual({ status: 'needs-you', needsReason: 'failed' })
  expect(alert).toHaveBeenCalledTimes(1)
  const show = vi.fn()
  notifyPane(pane, { supported: () => true, show, focusPane: vi.fn() })
  expect(show.mock.calls[0]![0].body).toBe('CLAUDE CODE stopped unexpectedly: something on this Mac ended it.')
})
it('diedAt is set while its agent is dead, saved, and cleared when it is opened again', async () => {
  const h = harness()
  const id = await h.life.createSession(work, null)
  const pane = h.panes.get(id)!
  saved(pane)
  expect(pane.diedAt ?? null).toBeNull()
  later(MIN)
  h.spawns[0]!.exit(id, 0, 9)
  expect(pane.diedAt).toBe(Date.now())
  const at = pane.diedAt!
  const back = cleanPanes(JSON.parse(JSON.stringify(layoutPanes(h.panes.values()))))
  expect(back[0]!.diedAt).toBe(at)
  const again = harness()
  await again.life.createSession(work, null, { resumeId: id, standby: true, diedAt: back[0]!.diedAt! })
  expect(again.panes.get(id)!.diedAt).toBe(at)
  await again.life.tryStart([id])
  expect(again.panes.get(id)!.diedAt).toBeNull()
  await h.life.tryStart([id])
  expect(pane.diedAt).toBeNull()
})
it('a restored pane whose agent is not on this Mac says so, and starts once it is', async () => {
  let missing = true
  const h = harness({ agentMissing: () => missing })
  await h.life.createSession(work, null, { resumeId: 'r1', agentId: 'claude' })
  expect(h.panes.get('r1')!.notStarted).toMatchObject({ why: 'agent' })
  expect(h.panes.get('r1')!.notStarted!.say).toContain('Claude Code')
  missing = false
  await h.life.tryStart(['r1'])
  expect(h.spawns).toHaveLength(1)
  expect(h.panes.get('r1')!.notStarted).toBeNull()
})

describe('who stays when its agent dies: new or restored, typed in or not, at 5 and at 25 seconds', () => {
  it.each([
    ['new', false, 5, false], ['new', true, 5, true], ['new', false, 25, true], ['new', true, 25, true],
    ['restored', false, 5, true], ['restored', true, 5, true], ['restored', false, 25, true], ['restored', true, 25, true],
  ] as const)('%s, typed in: %s, after %i s: stays %s', async (kind, typed, seconds, stays) => {
    for (const [code, sig] of [[1, undefined], [0, 9]] as const) {
      resetStartReport()
      const h = harness()
      const id = await h.life.createSession(work, null, kind === 'restored' ? { resumeId: '11111111-2222-4333-8444-555555555555' } : {})
      const pane = h.panes.get(id)!
      saved(pane)
      if (typed) h.life.noteInput(id, 'h')
      h.spawns[0]!.data(id, '\u2590\u259b\u2588\u2588\u2588\u259c\u258c  Claude Code v2.1.355\r\n\r\nCannot read the settings file\r\n\u2500\u2500\u2500\u2500\r\n', false)
      later(seconds * 1_000)
      h.spawns[0]!.exit(id, code, sig)
      expect(h.panes.has(id)).toBe(stays)
      expect(layoutPanes(h.panes.values()).map((p) => p.id)).toEqual(stays ? [id] : [])
      const told = startFailures()['claude']
      if (stays) {
        expect(pane.notStarted).toMatchObject({ why: 'ended', lines: ['Claude Code v2.1.355', 'Cannot read the settings file'] })
        // Said once: the notice in the party list leaves it to the pane.
        expect(told === undefined || told.kept === true).toBe(true)
        await h.life.tryStart([id])
        expect(h.spawns[1]!.args).toEqual(['--resume', id])
      } else expect(told).toMatchObject({ lines: [sig ? 'Something on this Mac ended it.' : 'Cannot read the settings file'] })
      if (told) expect(told.kept ?? false).toBe(stays)
    }
  })
  it('an error printed as it left, not yet drawn, is its last line', async () => {
    const h = harness()
    const id = await h.life.createSession(work, null)
    h.panes.get(id)!.buffer = '\u2590\u259b\u2588\u2588\u2588\u259c\u258c  Claude Code v2.1.355'
    h.life.noteInput(id, 'h')
    h.spawns[0]!.data(id, 'Cannot read the settings file\r\n', false)
    h.spawns[0]!.exit(id, 1)
    expect(h.panes.get(id)!.notStarted!.lines).toEqual(['Claude Code v2.1.355', 'Cannot read the settings file'])
  })
})
it('the notice at the top of the party leaves a kept pane to its own page', () => {
  const f = { slot: 1, agentLabel: 'CLAUDE', launchedAt: 1, line: '', code: 1, lines: ['Cannot read the settings file'] }
  const html = (failures: Record<string, StartFailure>) => renderToStaticMarkup(createElement(StartFailNotice, { failures, onConfig: () => {}, onDismiss: () => {} }))
  expect(html({ claude: f })).toContain('Cannot read the settings file')
  expect(html({ claude: { ...f, kept: true } })).toBe('')
})
it.each([[0, 1], [1, 0]])('two die together, one stays and one goes: the notice of the one that is gone stands', async (first, second) => {
  const h = harness()
  const ids = [await h.life.createSession(work, null), await h.life.createSession(work, null)]
  h.life.noteInput(ids[0]!, 'h')
  for (const i of [first, second]) h.spawns[i]!.exit(ids[i]!, 0, 9)
  expect([...h.panes.keys()]).toEqual([ids[0]])
  expect(startFailures()['claude']).toMatchObject({ slot: 2 })
  expect(startFailures()['claude']!.kept).toBeUndefined()
})
describe.each(['claude', 'codex'])('Ctrl-C in %s', (agentId) => {
  // Claude catches SIGINT and gives 130; Codex dies of the signal.
  const ends = [[130, undefined], [0, 2]] as const
  it('as it starts, and it goes: a goodbye, the pane closes with nothing said', async () => {
    for (const [code, sig] of ends) {
      const h = harness()
      const id = await h.life.createSession(work, null, { agentId })
      h.life.noteInput(id, '\u0003')
      later(1_000)
      h.spawns[0]!.exit(id, code, sig)
      expect(h.panes.has(id)).toBe(false)
      expect(startFailures()).toEqual({})
    }
  })
  it('pressed as it started, and something else interrupts it hours later: it stays and says STOPPED', async () => {
    for (const [code, sig] of ends) {
      const h = harness()
      const id = await h.life.createSession(work, null, { agentId })
      h.life.noteInput(id, '\u0003')
      later(3 * 60 * MIN)
      h.spawns[0]!.exit(id, code, sig)
      expect(h.panes.get(id)?.notStarted?.why).toBe('ended')
      expect(h.panes.get(id)!.notStarted!.say).toContain('stopped unexpectedly: something on this Mac ended it.')
    }
  })
})

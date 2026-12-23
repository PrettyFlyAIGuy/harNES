import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { EMPTY_STAGE } from '@core/stage'
import { createBoard } from '../src/main/board'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { SessionWatcher } from '../src/main/watcher'
import { runPrelaunch } from '../src/main/launch'
import { resetStartReport, startFailures } from '../src/main/startReport'
import { forgetRole } from '../src/main/ports'
import { ensureProfile, profileDir } from '../src/main/profiles'
import { layoutPanes } from '../src/main/snapshot'
import { loginStopText } from '@core/startCommand'
import { getAdapter } from '../src/agents'
import { makePane } from './helpers/pane'

vi.mock('../src/main/launch', () => ({ runPrelaunch: vi.fn(async () => {}) }))
vi.mock('../src/main/ports', async (real) => ({
  ...(await real<typeof import('../src/main/ports')>()),
  forgetRole: vi.fn(),
}))
vi.mock('../src/main/profiles', async (real) => ({
  ...(await real<typeof import('../src/main/profiles')>()),
  ensureProfile: vi.fn(async ({ account }: { account: string }) => ({ dir: `/profiles/${account}` })),
}))

interface Spawn { opts: { id: string; cwd: string; configDir?: string | null; command: string; args: string[] }; onData: (id: string, c: string, e: boolean) => void; onExit: (id: string, c: number) => void }

function harness(over: Partial<LifecycleDeps> = {}) {
  const spawns: Spawn[] = []
  const exits: Array<[string, number]> = []
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  const push = vi.fn()
  const killPty = vi.fn()
  const deps: LifecycleDeps = {
    panes, board, prefs, killPty, push,
    spawnPty: (async (opts: Spawn['opts'], onData: Spawn['onData'], onExit: Spawn['onExit']) => {
      spawns.push({ opts, onData, onExit })
      return {}
    }) as never,
    ptyPid: () => null,
    loginShellPath: async () => '/bin',
    processTable: async () => new Map(),
    killTree: () => [],
    sendExit: (id, code) => exits.push([id, code]),
    settled: () => true,
    ...over,
  }
  return { life: createLifecycle(deps), spawns, exits, panes, board, prefs, push, killPty }
}

beforeEach(() => {
  vi.mocked(runPrelaunch).mockClear()
  vi.mocked(forgetRole).mockClear()
  vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('the start commands (CONFIG ▸ SESSIONS)', () => {
  it('by default, today\'s launch exactly', async () => {
    const { life, spawns } = harness()
    const id = await life.createSession('/w', null)
    expect(spawns[0]!.opts.command).toBe('claude')
    expect(spawns[0]!.opts.args).toEqual(['--session-id', id])
  })
  it('your flags first, harNES\'s after; a flag harNES always sets is left out of yours', async () => {
    const { life, spawns, prefs } = harness()
    prefs.setSetting('claudeStart', 'claude --verbose --add-dir "/a b" --session-id mine')
    const id = await life.createSession('/w', null)
    expect(spawns[0]!.opts.args).toEqual(['--verbose', '--add-dir', '/a b', '--session-id', id])
  })
  it('where yours and a launch\'s own collide, harNES\'s wins; otherwise yours stands', async () => {
    const { life, spawns, prefs } = harness()
    prefs.setSetting('claudeStart', 'claude --disallowedTools Bash --model haiku')
    await life.createSession('/w', null, { caps: { readOnly: true } })
    const args = spawns[0]!.opts.args.join(' ')
    expect(args).toContain('--disallowedTools Edit,Write,MultiEdit,NotebookEdit')
    expect(args).not.toContain('Bash')
    // No model chosen for the pane: yours.
    expect(args).toContain('--model haiku')
  })
  it('a read-only partner never gets the flag that turns its sandbox or approvals off', async () => {
    const { life, spawns, prefs } = harness()
    prefs.setSetting('codexStart', 'codex --yolo')
    prefs.setSetting('claudeStart', 'claude --dangerously-skip-permissions')
    await life.createSession('/w', null, { agentId: 'codex', caps: { readOnly: true } })
    await life.createSession('/w', null, { caps: { readOnly: true } })
    await life.createSession('/w', null, { agentId: 'codex' })
    expect(spawns[0]!.opts.args).toEqual(['-s', 'read-only'])
    expect(spawns[1]!.opts.args).not.toContain('--dangerously-skip-permissions')
    expect(spawns[2]!.opts.args).toEqual(['--yolo'])
  })
  it('Codex: your flags, its own -C left out, and a line a shell would be needed for falls back to plain codex', async () => {
    const { life, spawns, prefs } = harness()
    prefs.setSetting('codexStart', 'codex --search -C /elsewhere')
    await life.createSession('/w', null, { agentId: 'codex' })
    expect(spawns[0]!.opts).toMatchObject({ command: 'codex', args: ['--search'] })
    prefs.setSetting('codexStart', 'codex --search | tee log')
    await life.createSession('/w2', null, { agentId: 'codex' })
    expect(spawns[1]!.opts).toMatchObject({ command: 'codex', args: [] })
  })
  it('a binary of another name runs only when it is on the PATH', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-start-'))
    const bin = path.join(dir, 'claude-beta')
    fs.writeFileSync(bin, '#!/bin/sh\n')
    fs.chmodSync(bin, 0o755)
    const { life, spawns, prefs } = harness({ loginShellPath: async () => dir })
    prefs.setSetting('claudeStart', 'claude-beta --verbose')
    await life.createSession('/w', null)
    expect(spawns[0]!.opts.command).toBe('claude-beta')
    prefs.setSetting('claudeStart', 'claude-gone --verbose')
    await life.createSession('/w2', null)
    expect(spawns[1]!.opts).toMatchObject({ command: 'claude' })
    expect(spawns[1]!.opts.args[0]).toBe('--verbose')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('an agent that is not on this Mac', () => {
  const only = (...have: string[]) => ({
    agentMissing: ((a: { id: string }) => !have.includes(a.id)) as never,
  })
  beforeEach(() => resetStartReport())

  it('is named, with what to do, and nothing is started', async () => {
    const { life, spawns, panes, exits } = harness(only())
    const id = await life.createSession('/w', null)
    expect(spawns).toEqual([])
    expect(panes.size).toBe(0)
    expect(exits).toEqual([[id, 127]])
    const f = startFailures()['claude']!
    expect(f.missing).toBe(true)
    expect(f.lines[0]!.replace(/\u00a0/g, ' ')).toBe('Claude Code was not found. Install it, or put its full path in CONFIG \u25b8 SESSIONS \u25b8 CLAUDE COMMAND.')
  })
  it('a folder opened in the other agent (⌥⌘N): the usual message when it is missing; else no copy, and nothing remembered changes', async () => {
    const gone = harness(only('claude'))
    await gone.life.createSession('/w', null, { agentId: 'codex', caps: { guest: true }, beside: true })
    expect([gone.spawns.length, gone.panes.size]).toEqual([0, 0])
    expect(startFailures()['codex']!.lines[0]!).toMatch(/^Codex was not found\./)
    const { life, spawns, prefs } = harness(only('claude', 'codex'))
    prefs.rememberProject('/w', { agentId: 'claude', model: 'opus', worktree: true, override: true })
    const saved = JSON.stringify([prefs.get().projects, prefs.get().shelf])
    await life.createSession('/w', null, { agentId: 'codex', caps: { guest: true }, beside: true })
    expect(spawns[0]!.opts).toMatchObject({ command: 'codex', cwd: '/w', args: [] })
    expect(JSON.stringify([prefs.get().projects, prefs.get().shelf])).toBe(saved)
  })
  it('a restored pane keeps its card and starts once the agent is there', async () => {
    let here = false
    const { life, spawns, panes } = harness({ agentMissing: (() => !here) as never, visible: () => true })
    await life.createSession('/w', null, { resumeId: 'r1' })
    expect(panes.has('r1')).toBe(true)
    expect(life.standby.has('r1')).toBe(true)
    here = true
    await life.standby.take('r1')!()
    expect(spawns).toHaveLength(1)
    expect(startFailures()['claude']).toBeUndefined()
  })
  it('with only Codex here, a first load is Codex, and the setting is not touched', async () => {
    const { life, spawns, prefs } = harness(only('codex'))
    await life.createSession('/w', null)
    expect(spawns[0]!.opts.command).toBe('codex')
    expect(prefs.get().settings.loadAgent).toBe('claude')
  })
  it('a Claude model set as the default never follows onto Codex', async () => {
    const { life, spawns, prefs } = harness(only('codex'))
    prefs.setSetting('loadModel', 'opus')
    await life.createSession('/w', null)
    expect(spawns[0]!.opts.args.join(' ')).not.toContain('opus')
  })
  it('whoever chose Claude, for everything or for the folder, gets Claude or is told', async () => {
    const chose = harness(only('codex'))
    chose.prefs.setSetting('loadAgent', 'codex')
    chose.prefs.setSetting('loadAgent', 'claude')
    await chose.life.createSession('/w', null)
    expect(chose.spawns).toEqual([])
    const folder = harness(only('codex'))
    folder.prefs.rememberProject('/w', { agentId: 'claude', model: 'auto', worktree: false, override: true })
    await folder.life.createSession('/w', null)
    expect(folder.spawns).toEqual([])
  })
  it('with both here, or while the shell is still starting, the default stands', async () => {
    const both = harness(only('claude', 'codex'))
    await both.life.createSession('/w', null)
    expect(both.spawns[0]!.opts.command).toBe('claude')
    const slow = harness({ ...only('codex'), shellPathPending: () => true })
    await slow.life.createSession('/w', null)
    expect(slow.spawns).toEqual([])
    expect(startFailures()['claude']!.lines[0]).toContain('Your shell is still starting')
  })
})

describe('what a load launches', () => {
  it('dictates a fresh session id to the agent, so its record can be found', async () => {
    const { life, spawns } = harness()
    const id = await life.createSession('/w', null)
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(spawns[0]!.opts).toMatchObject({ id, cwd: '/w', command: 'claude' })
    expect(spawns[0]!.opts.args).toContain('--session-id')
    expect(spawns[0]!.opts.args).toContain(id)
  })
  it('resumes the conversation it is given, under the same id', async () => {
    const { life, spawns } = harness()
    expect(await life.createSession('/w', null, { resumeId: 'r1' })).toBe('r1')
    expect(spawns[0]!.opts.args).toContain('--resume')
    expect(spawns[0]!.opts.args).not.toContain('--session-id')
  })
  it('an agent that cannot be told a conversation is never asked to resume one', async () => {
    const { life, spawns } = harness()
    const launch = vi.spyOn(getAdapter('codex'), 'launch')
    await life.createSession('/w', null, { resumeId: 'r1', agentId: 'codex' })
    expect(launch.mock.calls[0]![0].resume).toBe(false)
    expect(spawns[0]!.opts.args).not.toContain('resume')
    expect(spawns[0]!.opts.command).toBe('codex')
  })
  it('adds what the capabilities mean to this agent', async () => {
    const { life, spawns } = harness()
    await life.createSession('/w', null, { caps: { readOnly: true } })
    expect(spawns[0]!.opts.args.join(' ')).toContain('--disallowedTools Edit,Write,MultiEdit,NotebookEdit')
  })
  it('an ordinary pane runs nothing first', async () => {
    const { life } = harness()
    await life.createSession('/w', null, { agentId: 'codex' })
    expect(runPrelaunch).not.toHaveBeenCalled()
  })
  it('a capability that needs something running gets it, before the agent', async () => {
    const order: string[] = []
    vi.mocked(runPrelaunch).mockImplementation(async () => { order.push('daemon') })
    const spawnPty = vi.fn(async () => { order.push('agent') })
    const { life } = harness({ spawnPty: spawnPty as never })
    await life.createSession('/w', null, { agentId: 'codex', caps: { acceptInbound: true } })
    expect(order).toEqual(['daemon', 'agent'])
    expect(vi.mocked(runPrelaunch).mock.calls[0]![0]).toEqual({ command: 'codex', args: ['app-server', 'daemon', 'start'] })
    expect(vi.mocked(runPrelaunch).mock.calls[0]![2]).toMatchObject({ PATH: '/bin' })
  })
  it('the pane keeps its capabilities, so a restart can save them', async () => {
    const { life, panes } = harness()
    const id = await life.createSession('/w', null, { caps: { acceptInbound: true } })
    expect(panes.get(id)!.caps).toEqual({ acceptInbound: true })
  })
})

describe('which agent and model', () => {
  it('asked for beats remembered beats the CONFIG default', async () => {
    const { life, panes, prefs } = harness()
    prefs.setSetting('loadAgent', 'claude')
    prefs.rememberProject('/w', { agentId: 'codex', model: 'auto', worktree: false })
    expect(panes.get(await life.createSession('/w', null))!.agentId).toBe('codex')
    expect(panes.get(await life.createSession('/w', null, { agentId: 'claude' }))!.agentId).toBe('claude')
  })
  it('a project never opened takes the default agent', async () => {
    const { life, panes } = harness()
    expect(panes.get(await life.createSession('/fresh', null))!.agentId).toBe('claude')
  })
  it('a remembered model never follows onto a different agent', async () => {
    const { life, panes, prefs } = harness()
    prefs.rememberProject('/w', { agentId: 'claude', model: 'opus', worktree: false })
    const p = panes.get(await life.createSession('/w', null, { agentId: 'codex' }))!
    expect(p.model).not.toBe('opus')
  })
  it('keeps the effort it was asked for, and auto means none', async () => {
    const { life, panes } = harness()
    expect(panes.get(await life.createSession('/w', null, { effort: 'high' }))!.effort).toBe('high')
    expect(panes.get(await life.createSession('/w', null, { effort: 'auto' }))!.effort).toBeNull()
  })
})

describe('what a load remembers', () => {
  it('uses the current Config default for new and previously loaded cartridges', async () => {
    const { life, prefs, spawns } = harness()
    prefs.rememberProject('/legacy', { agentId: 'claude', model: 'auto', worktree: false })
    await life.createSession('/new', null)
    prefs.setSetting('loadAgent', 'codex')
    await life.createSession('/new', null)
    await life.createSession('/legacy', null)
    expect(spawns.map(s => s.opts.command)).toEqual(['claude', 'codex', 'codex'])
    expect(prefs.get().projects['/new']).toBeUndefined()
  })
  it('keeps an explicit cartridge override when restoring another agent', async () => {
    const { life, prefs, spawns } = harness()
    const override = { agentId: 'claude', model: 'auto', worktree: false, override: true }
    prefs.setSetting('loadAgent', 'codex')
    prefs.rememberProject('/w', override)
    await life.createSession('/w', null, { resumeId: 'r', agentId: 'codex', model: 'm1' })
    await life.createSession('/w', null)
    expect(spawns.map(s => s.opts.command)).toEqual(['codex', 'claude'])
    expect(prefs.get().projects['/w']).toEqual(override)
  })
  it('keeps the project\'s isolation choice', async () => {
    const { life, prefs } = harness()
    prefs.rememberProject('/not-a-repo', { agentId: 'claude', model: 'auto', worktree: true })
    await life.createSession('/not-a-repo', null, { resumeId: 'r' })
    expect(prefs.get().projects['/not-a-repo']!.worktree).toBe(true)
  })
  it('a guest is not how you open a project, so nothing is remembered', async () => {
    const { life, prefs } = harness()
    await life.createSession('/w', null, { caps: { guest: true } })
    expect(prefs.get().projects).toEqual({})
    expect(prefs.get().shelf).toEqual({})
  })
})

describe('the shelf a load writes', () => {
  it('a new load goes on the shelf, any agent, any account', async () => {
    const { life, prefs } = harness()
    await life.createSession('/codex-only', null, { agentId: 'codex' })
    await life.createSession('/on-profile', 'work')
    expect(prefs.get().shelf['/codex-only']).toMatchObject({ loads: 1 })
    expect(prefs.get().shelf['/on-profile']).toMatchObject({ loads: 1 })
    expect(prefs.get().shelf['/codex-only']!.lastUsedMs).toBeGreaterThan(0)
  })
  it('chosen with LOAD FOLDER is marked so', async () => {
    const { life, prefs } = harness()
    await life.createSession('/tmp/scratch', null, { chosen: true })
    expect(prefs.get().shelf['/tmp/scratch']).toMatchObject({ loads: 1, chosen: true })
  })
  it('a restore is not a load', async () => {
    const { life, prefs } = harness()
    await life.createSession('/w', null, { resumeId: 'r' })
    expect(prefs.get().shelf).toEqual({})
  })
  it('a guest leaves the launch defaults and the shelf alone', async () => {
    const { life, prefs } = harness()
    prefs.rememberProject('/w', { agentId: 'claude', model: 'opus', worktree: false })
    await life.createSession('/w', null, { caps: { guest: true }, agentId: 'codex' })
    expect(prefs.get().projects['/w']).toEqual({ agentId: 'claude', model: 'opus', worktree: false })
    expect(prefs.get().shelf).toEqual({})
  })
})

describe('its own copy of the repository', () => {
  let repo: string
  beforeEach(() => {
    repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'life-')))
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' })
    git('init', '-q'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'x')
  })
  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

  it('a new load opens in the copy and remembers the project, not the copy', async () => {
    const { life, prefs, spawns } = harness()
    prefs.rememberProject(repo, { agentId: 'claude', model: 'auto', worktree: true })
    await life.createSession(repo, null)
    expect(spawns[0]!.opts.cwd).not.toBe(repo)
    expect(Object.keys(prefs.get().projects)).toEqual([repo])
    // The shelf too: the project, not the copy.
    expect(Object.keys(prefs.get().shelf)).toEqual([repo])
  })
  it('a restored pane already is in its copy', async () => {
    const { life, prefs, spawns } = harness()
    prefs.rememberProject(repo, { agentId: 'claude', model: 'auto', worktree: true })
    await life.createSession(repo, null, { resumeId: 'r' })
    expect(spawns[0]!.opts.cwd).toBe(repo)
  })
  it('a copy that cannot be made opens in the folder, and the pane says so', async () => {
    // A repository with no commits has nothing to branch a copy from.
    const bare = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'life-bare-')))
    execFileSync('git', ['init', '-q'], { cwd: bare, stdio: 'ignore' })
    try {
      const { life, prefs, spawns, panes } = harness()
      prefs.rememberProject(bare, { agentId: 'claude', model: 'auto', worktree: true })
      const id = await life.createSession(bare, null)
      expect(spawns[0]!.opts.cwd).toBe(bare)
      expect(panes.get(id)!.copyFailed).toBe(true)
    } finally {
      fs.rmSync(bare, { recursive: true, force: true })
    }
  })
  it('a copy that was made, or never asked for, is not flagged', async () => {
    const { life, prefs, panes } = harness()
    prefs.rememberProject(repo, { agentId: 'claude', model: 'auto', worktree: true })
    expect(panes.get(await life.createSession(repo, null))!.copyFailed).toBeUndefined()
    expect(panes.get(await life.createSession('/w', null))!.copyFailed).toBeUndefined()
  })
  it('a guest gets no copy', async () => {
    const { life, prefs, spawns } = harness()
    prefs.rememberProject(repo, { agentId: 'claude', model: 'auto', worktree: true })
    await life.createSession(repo, null, { caps: { guest: true } })
    expect(spawns[0]!.opts.cwd).toBe(repo)
  })
})

describe('accounts', () => {
  it('runs inside the account profile', async () => {
    const { life, spawns } = harness()
    await life.createSession('/w', 'work')
    expect(spawns[0]!.opts.configDir).toBe('/profiles/work')
  })
})

/** Was 'a profile that cannot be made still launches', on the default login. Decided otherwise 2026-12-22. */
describe('a login that cannot be prepared: the pane is NOT started on the default one', () => {
  const broken = (code = 'EACCES') => vi.mocked(ensureProfile).mockRejectedValue(Object.assign(new Error('x'), { code }))
  const mended = () => vi.mocked(ensureProfile).mockImplementation(async ({ account }) => ({ dir: `/profiles/${account}` }) as never)
  beforeEach(() => { resetStartReport(); broken() })
  afterEach(() => mended())
  const notice = () => startFailures()['login:work']
  const saved = (panes: Map<string, Pane>) => layoutPanes(panes.values())

  it('a new pane: on the board and the stage, nothing started, and it says why, where, and only once', async () => {
    const { life, spawns, panes, board, push } = harness({ visible: () => true })
    const id = await life.createSession('/w', 'work')
    life.wakeVisible()
    await new Promise((r) => setTimeout(r, 0))
    expect(spawns).toEqual([])
    expect(ensureProfile).toHaveBeenCalledTimes(1)
    expect(board.stage.active).toBe(id)
    expect(life.standby.has(id)).toBe(true)
    expect(panes.get(id)).toMatchObject({ account: 'work', configDir: profileDir('work'), notStarted: { file: profileDir('work') } })
    expect(panes.get(id)!.notStarted!.say.replace(/\u00a0/g, ' ')).toBe("The folder of the login WORK can't be used: harNES has no access to it. Nothing was started, and no other login was used instead.")
    expect(notice()!.login).toEqual({ file: profileDir('work'), slots: [1], panes: [id] })
    expect(push).toHaveBeenCalled()
  })
  it('TRY AGAIN starts it on its own login, as the chat it was to be, and the notice goes', async () => {
    const { life, spawns, panes } = harness()
    const id = await life.createSession('/w', 'work')
    await life.tryStart([id])
    expect(spawns).toEqual([])
    expect(life.standby.has(id)).toBe(true)
    mended()
    await life.tryStart([id])
    expect(spawns).toHaveLength(1)
    expect(spawns[0]!.opts).toMatchObject({ id, configDir: '/profiles/work' })
    expect(spawns[0]!.opts.args).toEqual(['--session-id', id])
    expect(panes.get(id)!.notStarted).toBeNull()
    expect(notice()).toBeUndefined()
    // Pressed again, it is running: nothing.
    await life.tryStart([id])
    expect(spawns).toHaveLength(1)
    // And it is saved as any new pane is: to be resumed under its id.
    expect(saved(panes)[0]).toMatchObject({ id, account: 'work' })
    expect(saved(panes)[0]).not.toHaveProperty('resumeId')
  })
  it('never started before harNES quits: saved with no chat to resume, so a restart keeps it, and starts it then', async () => {
    const a = harness()
    const id = await a.life.createSession('/w', 'work', { label: 'L' })
    const p = saved(a.panes)[0]!
    expect(p).toMatchObject({ id, resumeId: null, account: 'work', cwd: '/w', label: 'L' })
    mended()
    const b = harness()
    await b.life.createSession(p.cwd, p.account, { resumeId: null, paneId: id, slot: p.slot, standby: true })
    await b.life.tryStart([id])
    expect(b.spawns[0]!.opts).toMatchObject({ id, configDir: '/profiles/work' })
    expect(b.spawns[0]!.opts.args[0]).toBe('--session-id')
  })
  it('restored, at once: its chat, name and seat are kept, and it resumes that chat when tried again', async () => {
    const { life, spawns, panes } = harness()
    await life.createSession('/w', 'work', { resumeId: 'r1', slot: 4, label: 'L' })
    expect(spawns).toEqual([])
    expect(saved(panes)[0]).toMatchObject({ id: 'r1', slot: 4, label: 'L', account: 'work' })
    expect(saved(panes)[0]).not.toHaveProperty('resumeId')
    mended()
    await life.tryStart(['r1'])
    expect(spawns[0]!.opts.args).toEqual(['--resume', 'r1'])
    expect(spawns[0]!.opts.configDir).toBe('/profiles/work')
  })
  it('restored ON DEMAND: the login is asked for when it is opened, not before; it fails once, not over and over', async () => {
    let shown = false
    const { life, spawns, panes } = harness({ visible: () => shown })
    await life.createSession('/w', 'work', { resumeId: 'r1', standby: true })
    expect(ensureProfile).not.toHaveBeenCalled()
    expect(panes.get('r1')!.notStarted).toBeFalsy()
    shown = true
    for (let i = 0; i < 4; i++) { life.wakeVisible(); await new Promise((r) => setTimeout(r, 0)) }
    expect(ensureProfile).toHaveBeenCalledTimes(1)
    expect(panes.get('r1')!.notStarted).toBeTruthy()
    // Left and opened again, it is tried again.
    shown = false; life.wakeVisible(); shown = true
    mended()
    life.wakeVisible()
    await vi.waitFor(() => expect(spawns).toHaveLength(1))
    expect(spawns[0]!.opts.configDir).toBe('/profiles/work')
  })
  it('a restored one whose agent is then not found either still keeps its place, and so does a new one', async () => {
    let here = true
    const { life, panes, spawns } = harness({ agentMissing: (() => !here) as never })
    const id = await life.createSession('/w', 'work')
    mended(); here = false
    await life.tryStart([id])
    expect([spawns.length, panes.has(id), life.standby.has(id)]).toEqual([0, true, true])
  })
  it('a summon\'s partner is not kept: nobody to link, and the reason is still said', async () => {
    const { life, spawns, panes } = harness()
    const id = await life.createSession('/w', 'work', { runningOrNothing: true, beside: true })
    expect([spawns.length, panes.has(id)]).toEqual([0, false])
    expect(notice()!.login!.panes).toEqual([])
  })
  it('several panes of one login: one notice naming each, and closing one takes it off', async () => {
    const { life } = harness()
    const a = await life.createSession('/w', 'work')
    const b = await life.createSession('/w', 'work')
    expect(notice()!.login).toMatchObject({ slots: [1, 2], panes: [a, b] })
    await life.eject(a)
    expect(notice()!.login).toMatchObject({ slots: [2], panes: [b] })
    await life.eject(b)
    expect(notice()).toBeUndefined()
  })
  it('closed while its login was looked at: nothing is started and nothing said', async () => {
    let fail = (_e: Error): void => {}
    vi.mocked(ensureProfile).mockImplementationOnce(() => new Promise((_r, no) => { fail = no }))
    const { life, spawns, panes } = harness()
    const made = life.createSession('/w', 'work')
    await vi.waitFor(() => expect(panes.size).toBe(1))
    await life.eject([...panes.keys()][0]!)
    fail(new Error('x'))
    await made
    expect([spawns.length, panes.size, notice()]).toEqual([0, 0, undefined])
  })
  it('the default login is exactly as before: no folder is asked for, none is set', async () => {
    const { life, spawns, panes } = harness()
    const id = await life.createSession('/w', null)
    expect(ensureProfile).not.toHaveBeenCalled()
    expect(spawns[0]!.opts.configDir).toBeNull()
    expect(panes.get(id)!.unstartedFresh).toBeUndefined()
    expect(startFailures()).toEqual({})
  })
  it('each reason in plain words', () => {
    expect(loginStopText('work', 'ENOSPC')).toContain('the disk is full')
    expect(loginStopText('work', 'EEXIST')).toContain('something else is in its place')
    expect(loginStopText('work', 'EIO')).toContain('macOS says EIO')
  })
})

describe('seats and the stage', () => {
  it('takes the next free seat, or the one it is given', async () => {
    const { life, panes } = harness()
    const a = await life.createSession('/a', null)
    const b = await life.createSession('/b', null)
    const c = await life.createSession('/c', null, { slot: 9 })
    expect([a, b, c].map((id) => panes.get(id)!.slot)).toEqual([1, 2, 9])
  })
  it('a new load takes the stage', async () => {
    const { life, board } = harness()
    await life.createSession('/a', null)
    const b = await life.createSession('/b', null)
    expect(board.stage.active).toBe(b)
  })
  it('a restored pane does not, or the board flickers through them all', async () => {
    const { life, board } = harness()
    const a = await life.createSession('/a', null)
    await life.createSession('/b', null, { resumeId: 'r' })
    expect(board.stage.active).toBe(a)
  })
  it('a pane opened beside another (a summon) leaves the stage where it was', async () => {
    const { life, board } = harness()
    const a = await life.createSession('/a', null)
    await life.createSession('/a', null, { beside: true })
    expect(board.stage.active).toBe(a)
  })
  it('unless nothing is on stage', async () => {
    const { life, board } = harness()
    await life.createSession('/b', null, { resumeId: 'r' })
    expect(board.stage.active).toBe('r')
  })
  it('restores what the pane was', async () => {
    const { life, panes } = harness()
    const id = await life.createSession('/w', null, { railPinned: true, label: 'L', lastPromptAt: 5, archetype: 'mage' })
    expect(panes.get(id)).toMatchObject({ railPinned: true, label: 'L', lastPromptAt: 5, archetype: 'mage' })
  })
})

describe('RANDOM, balanced classes', () => {
  it('a new pane is given a class not yet on the board, away from its neighbour, and keeps it', async () => {
    const { life, panes, prefs } = harness()
    prefs.setSetting('classMode', 'roster')
    prefs.setSetting('roster', ['bard', 'ninja', 'monk'])
    expect(prefs.get().settings.roster).toEqual(['bard', 'ninja', 'monk'])
    const ids = [await life.createSession('/a', null), await life.createSession('/b', null), await life.createSession('/c', null)]
    const picks = ids.map((id) => panes.get(id)!.randomClass)
    // Three seats, three classes: nobody repeats while one is unused.
    expect(new Set(picks).size).toBe(3)
    for (const p of picks) expect(['bard', 'ninja', 'monk']).toContain(p)
  })
  it('a restored pane keeps the pick it was saved with, or none', async () => {
    const { life, panes } = harness()
    expect(panes.get(await life.createSession('/a', null, { resumeId: 'r1', randomClass: 'monk' }))!.randomClass).toBe('monk')
    expect(panes.get(await life.createSession('/b', null, { resumeId: 'r2' }))!.randomClass).toBeNull()
  })
  it('BY MODEL picks nothing: the model decides', async () => {
    const { life, panes, prefs } = harness()
    prefs.setSetting('classMode', 'family')
    expect(prefs.get().settings.classMode).toBe('family')
    expect(panes.get(await life.createSession('/a', null))!.randomClass).toBeNull()
  })
})

describe('the record', () => {
  it('an agent told its id is watched', async () => {
    const { life, panes } = harness()
    const id = await life.createSession('/w', null)
    expect(panes.get(id)!.watcher?.sessionId).toBe(id)
    expect(SessionWatcher.prototype.start).toHaveBeenCalledTimes(1)
  })
  it('one that names itself is not', async () => {
    const { life, panes } = harness()
    expect(panes.get(await life.createSession('/w', null, { agentId: 'codex' }))!.watcher).toBeNull()
  })
})

describe('while it runs', () => {
  it('output counts toward its rhythm', async () => {
    const { life, spawns, panes } = harness()
    const id = await life.createSession('/w', null)
    expect(panes.get(id)!.rhythm.lastOutput).toBeNull()
    spawns[0]!.onData(id, 'x', false)
    expect(panes.get(id)!.rhythm.lastOutput).not.toBeNull()
  })
  it('output from a pane already gone is ignored', async () => {
    const { life, spawns } = harness()
    await life.createSession('/w', null)
    expect(() => spawns[0]!.onData('gone', 'x', false)).not.toThrow()
  })
  it('when it exits, it leaves everything', async () => {
    const { life, spawns, panes, board, exits, push } = harness()
    const a = await life.createSession('/a', null)
    const b = await life.createSession('/b', null)
    const dispose = vi.spyOn(panes.get(b)!.watcher!, 'dispose')
    push.mockClear()
    spawns[1]!.onExit(b, 3)
    expect(panes.has(b)).toBe(false)
    expect(dispose).toHaveBeenCalled()
    expect(board.stage.active).toBe(a)
    expect(exits).toEqual([[b, 3]])
    expect(push).toHaveBeenCalled()
  })
})

describe('parked until opened', () => {
  it('has a card and no process', async () => {
    const { life, spawns, panes } = harness()
    const id = await life.createSession('/w', null, { resumeId: 'r', standby: true })
    expect(panes.has(id)).toBe(true)
    expect(spawns).toHaveLength(0)
    expect(life.standby.has(id)).toBe(true)
  })
  it('starts when it comes on stage, exactly as it would have', async () => {
    const { life, spawns, board, panes } = harness()
    const id = await life.createSession('/w', null, { resumeId: 'r', standby: true, caps: { readOnly: true } })
    panes.get(id)!.startedAt = 1
    panes.get(id)!.seenAt = 1
    board.stage = { ...EMPTY_STAGE, active: id }
    life.wakeVisible()
    await vi.waitFor(() => expect(spawns).toHaveLength(1))
    expect(spawns[0]!.opts.args).toContain('--resume')
    expect(spawns[0]!.opts.args).toContain('--disallowedTools')
    expect(life.standby.has(id)).toBe(false)
    expect(panes.get(id)!.startedAt).toBeGreaterThan(1)
    expect(panes.get(id)!.seenAt).toBeGreaterThan(1)
  })
  it('does not start off stage', async () => {
    const { life, spawns, board } = harness()
    const a = await life.createSession('/a', null, { resumeId: 'a', standby: true })
    await life.createSession('/b', null, { resumeId: 'b', standby: true })
    board.stage = { ...EMPTY_STAGE, active: a }
    life.wakeVisible()
    await vi.waitFor(() => expect(spawns).toHaveLength(1))
    expect(spawns[0]!.opts.id).toBe('a')
  })
  it('nothing wakes during a restore', async () => {
    const { life, spawns, board } = harness({ settled: () => false })
    const id = await life.createSession('/w', null, { resumeId: 'r', standby: true })
    board.stage = { ...EMPTY_STAGE, active: id }
    life.wakeVisible()
    await new Promise((r) => setTimeout(r, 5))
    expect(spawns).toHaveLength(0)
  })
  it('a launch that fails leaves the card and does not retry', async () => {
    const spawnPty = vi.fn(async () => { throw new Error('no') })
    const { life, board, panes } = harness({ spawnPty: spawnPty as never })
    const id = await life.createSession('/w', null, { resumeId: 'r', standby: true })
    board.stage = { ...EMPTY_STAGE, active: id }
    life.wakeVisible()
    await vi.waitFor(() => expect(spawnPty).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 5))
    life.wakeVisible()
    expect(spawnPty).toHaveBeenCalledTimes(1)
    expect(panes.has(id)).toBe(true)
  })
  it('ejected while starting, the process that arrives is stopped', async () => {
    let finish = () => {}
    const spawnPty = vi.fn(() => new Promise<void>((r) => { finish = r }))
    const { life, board, panes, killPty } = harness({ spawnPty: spawnPty as never })
    const id = await life.createSession('/w', null, { resumeId: 'r', standby: true })
    board.stage = { ...EMPTY_STAGE, active: id }
    life.wakeVisible()
    await vi.waitFor(() => expect(spawnPty).toHaveBeenCalled())
    panes.delete(id)
    finish()
    await vi.waitFor(() => expect(killPty).toHaveBeenCalledWith(id))
  })
})

describe('a plain terminal', () => {
  it('is the user\'s login shell', async () => {
    const old = process.env['SHELL']
    process.env['SHELL'] = '/bin/fish'
    const { life, spawns, panes } = harness()
    const id = await life.createTerminal(null)
    process.env['SHELL'] = old
    expect(spawns[0]!.opts).toMatchObject({ command: '/bin/fish', args: ['-l'], configDir: null })
    expect(panes.get(id)).toMatchObject({ kind: 'shell', account: null, watcher: null })
  })
  it('opens where its parent is, or at home', async () => {
    const { life, spawns, panes } = harness()
    panes.set('p', makePane({ id: 'p', cwd: '/parent' }))
    await life.createTerminal('p')
    await life.createTerminal(null)
    await life.createTerminal('gone')
    expect(spawns.map((s) => s.opts.cwd)).toEqual(['/parent', os.homedir(), os.homedir()])
  })
  it('takes a real seat and the stage', async () => {
    const { life, panes, board } = harness()
    panes.set('p', makePane({ id: 'p', slot: 4 }))
    const id = await life.createTerminal(null)
    expect(panes.get(id)!.slot).toBe(5)
    expect(board.stage.active).toBe(id)
  })
  it('is never remembered as how a project was opened', async () => {
    const { life, prefs } = harness()
    await life.createTerminal(null)
    expect(prefs.get().projects).toEqual({})
  })
  it('output counts, and `exit` closes the pane', async () => {
    const { life, spawns, panes, exits } = harness()
    const id = await life.createTerminal(null)
    spawns[0]!.onData(id, 'x', false)
    expect(panes.get(id)!.rhythm.lastOutput).not.toBeNull()
    spawns[0]!.onExit(id, 0)
    expect(panes.has(id)).toBe(false)
    expect(exits).toEqual([[id, 0]])
  })
})

describe('you spoke to it', () => {
  it('stamps the clock and tells the board', () => {
    const { life, panes, push } = harness()
    panes.set('a', makePane({ id: 'a' }))
    life.markPrompt('a')
    expect(panes.get('a')!.lastPromptAt).toBeGreaterThan(0)
    expect(push).toHaveBeenCalled()
  })
  it('a demo pane has no clock, and an unknown pane is ignored', () => {
    const { life, panes, push } = harness()
    panes.set('d', makePane({ id: 'd', demo: {} as never }))
    life.markPrompt('d'); life.markPrompt('nope')
    expect(panes.get('d')!.lastPromptAt).toBeNull()
    expect(push).not.toHaveBeenCalled()
  })
})

describe('eject', () => {
  it('reads the process tree before hanging up the shell', async () => {
    const calls: string[] = []
    const table = new Map()
    const { life, panes } = harness({
      ptyPid: () => 77,
      processTable: async () => { calls.push('table'); return table },
      killTree: (pid, t) => { calls.push(`tree:${pid}:${t === table}`); return [1] },
      killPty: () => { calls.push('kill') },
    })
    panes.set('a', makePane({ id: 'a' }))
    await life.eject('a')
    expect(calls).toEqual(['table', 'tree:77:true', 'kill'])
  })
  it('removes it from everything', async () => {
    const { life, panes, board, exits, push } = harness()
    const a = await life.createSession('/a', null)
    const b = await life.createSession('/b', null)
    const dispose = vi.spyOn(panes.get(b)!.watcher!, 'dispose')
    await life.eject(b)
    expect(panes.has(b)).toBe(false)
    expect(board.stage.active).toBe(a)
    expect(exits).toEqual([[b, 0]])
    expect(dispose).toHaveBeenCalled()
    expect(push).toHaveBeenCalled()
  })
  it('a parked pane has only a launch to cancel', async () => {
    const { life, spawns, board } = harness()
    const id = await life.createSession('/w', null, { resumeId: 'r', standby: true })
    await life.eject(id)
    expect(life.standby.has(id)).toBe(false)
    board.stage = { ...EMPTY_STAGE, active: id }
    life.wakeVisible()
    await new Promise((r) => setTimeout(r, 5))
    expect(spawns).toHaveLength(0)
  })
  it('a pane with no process costs no process listing', async () => {
    const processTable = vi.fn(async () => new Map())
    const { life, panes } = harness({ processTable })
    panes.set('a', makePane({ id: 'a' }))
    await life.eject('a')
    expect(processTable).not.toHaveBeenCalled()
  })
  it('its ports forget what they were, for the next server on that number', async () => {
    const { life, panes } = harness()
    panes.set('a', makePane({ id: 'a', ports: [{ port: 3000 } as never, { port: 5173 } as never] }))
    await life.eject('a')
    expect(vi.mocked(forgetRole).mock.calls.map((c) => c[0])).toEqual([3000, 5173])
  })
  it('no process table, no tree to stop, and the pane still goes', async () => {
    const killTree = vi.fn(() => [])
    const { life, panes } = harness({ ptyPid: () => 77, processTable: async () => null, killTree })
    panes.set('a', makePane({ id: 'a' }))
    await life.eject('a')
    expect(killTree).not.toHaveBeenCalled()
    expect(panes.has('a')).toBe(false)
  })
  it('an unknown pane does nothing', async () => {
    const { life, exits, push, killPty } = harness()
    await life.eject('nope')
    expect(exits).toEqual([])
    expect(push).not.toHaveBeenCalled()
    expect(killPty).not.toHaveBeenCalled()
  })
})

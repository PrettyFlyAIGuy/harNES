import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../../../main/pty', () => ({}))
import { DEFAULT_SETTINGS } from '@core/settings'
import type { MainHost } from '../../../main/host'
import type { IntroView } from '../core'
import { INTRO_CH as CH, type IntroApi } from '../ipc'
import { boardSaved, readMark, startIntro, type IntroDeps } from '../main'
import { introBridge } from '../preload'
import { StandInShell } from './shell'

let dir: string
let bin: string
beforeEach(() => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-intro-'))
  dir = path.join(home, '.harnes')
  bin = path.join(home, '.local/bin')
  fs.mkdirSync(bin, { recursive: true })
})
afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(path.dirname(dir), { recursive: true, force: true })
})

/** A stand-in agent: a real file, with what it answers. */
interface Stand { version?: string; signedIn: boolean }

function rig(over: { env?: Record<string, string>; agents?: Partial<Record<'claude' | 'codex', Stand>>; onShell?: boolean; question?: boolean; silent?: boolean; startMs?: number; lookMs?: number } = {}) {
  const agents = { ...over.agents }
  const written: string[] = []
  const killed: string[] = []
  const asked: string[] = []
  let running: string[] = []
  let out = ''
  let onOutput: ((s: string) => void) | null = null
  let shown: boolean | undefined
  const shell = new StandInShell((s) => onOutput?.(s), { question: over.question, silent: over.silent })
  let onExit: (() => void) | null = null
  let spawned = 0
  const deps: IntroDeps = {
    env: { HOME: path.dirname(dir), ...over.env }, home: path.dirname(dir), dir,
    path: async () => `/usr/bin:${bin}`,
    find: (a) => (agents[a] ? path.join(bin, a) : null),
    added: (d) => d === bin && !over.onShell,
    ask: async (file, args) => {
      const a = path.basename(file) as 'claude' | 'codex'
      asked.push(`${a} ${args.join(' ')}`)
      if (args[0] === '--version') return { code: 0, out: agents[a]?.version ?? '2.1.300 (Claude Code)' }
      return { code: agents[a]?.signedIn ? 0 : 1, out: '' }
    },
    shell: '/bin/zsh',
    spawn: (async (_o: unknown, data: (id: string, s: string) => void, exit: () => void) => {
      spawned++
      onOutput = (s) => { out += s; data('', s) }
      onExit = exit
      setTimeout(() => shell.goOn(), over.startMs ?? 5)
    }) as unknown as IntroDeps['spawn'],
    write: ((_id: string, s: string) => { written.push(s); shell.send(s) }) as unknown as IntroDeps['write'],
    resize: (() => {}) as unknown as IntroDeps['resize'],
    drain: (() => { const s = out; out = ''; return s }) as unknown as IntroDeps['drain'],
    pid: (() => 4242) as unknown as IntroDeps['pid'],
    kill: (id) => { killed.push(id) },
    foreground: (async () => { await new Promise((r) => setTimeout(r, over.lookMs ?? 0)); return new Map([[4242, running]]) }) as unknown as IntroDeps['foreground'],
  }
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  const host = { push: vi.fn(), settings: () => DEFAULT_SETTINGS, trusted: () => true, windowShown: () => shown ?? true } as unknown as MainHost
  const handle = startIntro(host, deps)
  handle.ipc?.({ handle: (c: string, f: (...a: unknown[]) => unknown) => { handlers.set(c, f) } } as never)
  const api: IntroApi = introBridge({ invoke: async (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) } as never)
  return {
    api, handle, agents, written, killed, asked, handlers,
    view: () => handle.snapshot!() as IntroView,
    spawned: () => spawned,
    shell,
    print: (s: string) => onOutput?.(s),
    show: (on: boolean) => { shown = on },
    exit: () => onExit?.(),
    run: (c: string[]) => { running = c },
  }
}
const INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash'
const SIGN_IN = '~/.local/bin/claude auth login'

describe('the first start', () => {
  it('plays with no board, and begins again until it ends', async () => {
    expect(rig().view().play).toBe('first')
    expect(readMark(dir)).toBe('begun')
    // harNES saves an empty board while it plays; then it is quit, or crashes.
    fs.writeFileSync(path.join(dir, 'layout.json'), '{}')
    const again = rig()
    expect(again.view().play).toBe('first')
    await again.api.introEnd()
    expect(again.view().play).toBe(null)
    expect(readMark(dir)).toBe('done')
    expect(rig().view().play).toBe(null)
  })
  it('once their own pane is on the board, a quit does not bring it back', async () => {
    const r = rig()
    await r.api.introReached()
    expect(r.view().play).toBe('first')
    expect(rig().view().play).toBe(null)
  })
  it('never for somebody who has a board, and leaves nothing behind there', () => {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'layout.json'), '{}')
    expect(rig().view().play).toBe(null)
    expect(fs.readdirSync(dir)).toEqual(['layout.json'])
  })
  it('a board that could not be read and was set aside is a board', () => {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'layout.unreadable-1.json'), 'x')
    expect(boardSaved(dir)).toBe(true)
    expect(rig().view().play).toBe(null)
  })
  it('never under HARNES_DEMO or a script, and no mark is written', () => {
    expect(rig({ env: { HARNES_DEMO: '1' } }).view().play).toBe(null)
    expect(rig({ env: { HARNES_SMOKE_SCRIPT: 'x' } }).view().play).toBe(null)
    expect(fs.existsSync(dir)).toBe(false)
    // Unless it is asked for.
    const r = rig({ env: { HARNES_DEMO: '1', HARNES_INTRO: '1' } })
    r.handle.demo?.(0)
    expect(r.view().play).toBe('first')
  })
})

describe('Help, Play the Intro', () => {
  it('shows it as a replay and writes no mark', async () => {
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'layout.json'), '{}')
    const r = rig()
    const [item] = r.handle.helpItems!()
    expect(item!.label).toBe('Play the Intro')
    item!.click()
    expect(r.view()).toEqual({ play: 'replay', n: 1 })
    await r.api.introReached()
    await r.api.introEnd()
    expect(r.view().play).toBe(null)
    expect(fs.readdirSync(dir)).toEqual(['layout.json'])
  })
  it('does not turn the first one into a replay', () => {
    const r = rig()
    r.handle.helpItems!()[0]!.click()
    expect(r.view()).toEqual({ play: 'first', n: 1 })
  })
})

describe('the look for the agents', () => {
  it('none, one, both; there but not signed in', async () => {
    const r = rig()
    expect(await r.api.introAgents()).toMatchObject({ claude: 'missing', codex: 'missing' })
    r.agents.codex = { signedIn: false }
    expect(await r.api.introAgents()).toMatchObject({ claude: 'missing', codex: 'signin' })
    r.agents.codex.signedIn = true
    expect(await r.api.introAgents()).toMatchObject({ claude: 'missing', codex: 'ready' })
    r.agents.claude = { signedIn: true }
    expect(await r.api.introAgents()).toMatchObject({ claude: 'ready', codex: 'ready' })
  })
  it('the sign-in is what works in their own shell', async () => {
    const agents = { codex: { signedIn: false } }
    expect((await rig({ agents }).api.introAgents()).signIn).toEqual({ codex: '~/.local/bin/codex login' })
    expect((await rig({ agents, onShell: true }).api.introAgents()).signIn).toEqual({ codex: 'codex login' })
  })
  it('never asks an old Claude Code, which would take the question for a prompt', async () => {
    const r = rig({ agents: { claude: { version: '2.0.14 (Claude Code)', signedIn: false } } })
    expect((await r.api.introAgents()).claude).toBe('ready')
    expect(r.asked).toEqual(['claude --version'])
  })
  it('nothing is started to look while the window is hidden, and one look serves all who ask', async () => {
    const r = rig({ agents: { claude: { signedIn: false }, codex: { signedIn: false } } })
    await Promise.all([r.api.introAgents(), r.api.introAgents(), r.api.introAgents()])
    expect(r.asked.sort()).toEqual(['claude --version', 'claude auth status', 'codex login status'])
    r.show(false)
    r.agents.claude!.signedIn = true
    expect(await r.api.introAgents()).toMatchObject({ claude: 'signin', codex: 'signin' })
    expect(r.asked).toHaveLength(3)
    r.show(true)
    expect(await r.api.introAgents()).toMatchObject({ claude: 'ready', codex: 'signin' })
    // The version was known.
    expect(r.asked).toHaveLength(5)
  })
  it('a ready agent is not run again at every look', async () => {
    const r = rig({ agents: { codex: { signedIn: true } } })
    await r.api.introAgents()
    await r.api.introAgents()
    expect(r.asked).toEqual(['codex login status'])
  })
})

describe('INSTALL IT HERE', () => {
  it('types the command once the prompt is there, once for each press, and never a Return', async () => {
    const r = rig()
    expect(await r.api.introTermOpen(80, 16)).toBe(true)
    expect(r.written).toEqual([])
    expect(await r.api.introTermType('claude')).toEqual({ said: 'typed', line: INSTALL })
    // The person runs it. Installed: nothing appears by itself, however often harNES looks.
    await r.api.introTermWrite('\r')
    r.agents.claude = { signedIn: false }
    r.shell.goOn()
    for (let i = 0; i < 3; i++) await r.api.introAgents()
    expect(r.shell.line).toBe('')
    // By its path: that shell does not know the new folder.
    expect(await r.api.introTermType('claude')).toEqual({ said: 'typed', line: SIGN_IN })
    expect(r.shell.line).toBe(SIGN_IN)
    expect(r.spawned()).toBe(1)
    expect(r.written).toEqual([INSTALL, '\r', SIGN_IN])
  })
  it('a second press, at once or later, does not type it twice', async () => {
    const r = rig()
    await r.api.introTermOpen(80, 16)
    const [a, b] = await Promise.all([r.api.introTermType('claude'), r.api.introTermType('claude')])
    expect([a.said, b.said]).toEqual(['typed', 'typed'])
    expect((await r.api.introTermType('claude')).said).toBe('there')
    expect(r.shell.line).toBe(INSTALL)
  })
  it('not onto what they are typing, and the line comes back to be copied', async () => {
    const r = rig({ agents: { claude: { signedIn: false } } })
    await r.api.introTermOpen(80, 16)
    await new Promise((f) => setTimeout(f, 30))
    await r.api.introTermWrite('claude')
    expect(await r.api.introTermType('claude')).toEqual({ said: 'taken', line: SIGN_IN })
    expect(r.shell.line).toBe('claude')
    // Emptied, and pressed again.
    await r.api.introTermWrite('\x03')
    expect((await r.api.introTermType('claude')).said).toBe('typed')
    expect(r.shell.line).toBe(SIGN_IN)
  })
  it('a prompt drawn again while it is looked at, for a new size of the window, is still an empty prompt', async () => {
    const r = rig({ agents: { claude: { signedIn: false } }, lookMs: 90 })
    await r.api.introTermOpen(80, 16)
    await new Promise((x) => setTimeout(x, 700))
    const said = r.api.introTermType('claude')
    setTimeout(() => r.print('\r\x1b[0m\x1b[27m\x1b[24m\x1b[J~ % \x1b[K'), 40)
    expect((await said).said).toBe('typed')
    expect(r.written).toHaveLength(1)
  })
  it('nor when they begin while it is being seen to', async () => {
    for (const after of [0, 60, 150, 250, 300, 330]) {
      const r = rig()
      await r.api.introTermOpen(80, 16)
      const press = r.api.introTermType('claude')
      await new Promise((f) => setTimeout(f, after))
      const early = r.written.length === 0
      await r.api.introTermWrite('l')
      const said = (await press).said
      if (early) expect([after, said, r.shell.line]).toEqual([after, 'taken', 'l'])
      else expect(r.shell.line).toBe(`${INSTALL}l`)
    }
  })
  it('a shell that asks something as it starts is not answered', async () => {
    vi.useFakeTimers()
    const r = rig({ question: true })
    await r.api.introTermOpen(80, 16)
    const press = r.api.introTermType('claude')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await press).toEqual({ said: 'unsure', line: INSTALL })
    expect([r.shell.at, r.shell.answers, r.written]).toEqual(['asking', [], []])
  })
  it('they answer it, and the line is typed on the prompt that follows', async () => {
    const r = rig({ question: true })
    await r.api.introTermOpen(80, 16)
    const press = r.api.introTermType('claude')
    await new Promise((f) => setTimeout(f, 80))
    await r.api.introTermWrite('n')
    const { said } = await press
    // One key with no Return may be an answer or the beginning of a line: in doubt it is not typed.
    expect([said, r.shell.answers, r.shell.line]).toEqual(['taken', ['n'], ''])
  })
  it('a slow shell is waited for, up to ten seconds', async () => {
    vi.useFakeTimers()
    const slow = rig({ startMs: 8_000 })
    await slow.api.introTermOpen(80, 16)
    const a = slow.api.introTermType('claude')
    await vi.advanceTimersByTimeAsync(7_900)
    expect(slow.written).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect((await a).said).toBe('typed')
    const slower = rig({ startMs: 12_000 })
    await slower.api.introTermOpen(80, 16)
    const b = slower.api.introTermType('claude')
    await vi.advanceTimersByTimeAsync(13_000)
    expect([(await b).said, slower.written]).toEqual(['unsure', []])
  })
  it('a shell that never says it waits is never typed into', async () => {
    vi.useFakeTimers()
    const r = rig({ silent: true })
    await r.api.introTermOpen(80, 16)
    const press = r.api.introTermType('claude')
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await press).toEqual({ said: 'unsure', line: INSTALL })
    expect(r.written).toEqual([])
  })
  it('types nothing over something that runs', async () => {
    const r = rig()
    await r.api.introTermOpen(80, 16)
    await r.api.introTermType('codex')
    await r.api.introTermWrite('\r')
    r.run(['bash', 'curl -fsSL https://x'])
    r.agents.codex = { signedIn: false }
    expect((await r.api.introTermType('codex')).said).toBe('busy')
    expect(r.written).toHaveLength(2)
  })
  it('closing asks when something runs in it, and a quit says so too', async () => {
    const r = rig()
    await r.api.introTermOpen(80, 16)
    r.run(['-zsh', 'sh install.sh'])
    expect(await r.api.introTermClose(false)).toEqual({ closed: false, running: 'sh install.sh' })
    expect(r.killed).toEqual([])
    expect(r.handle.quitReasons!()).toEqual(["The intro's terminal is still running: sh install.sh"])
    expect((await r.api.introTermClose(true)).closed).toBe(true)
    expect(r.killed).toHaveLength(1)
    expect(r.handle.quitReasons!()).toEqual([])
  })
  it('a shell at its prompt closes without a question', async () => {
    const r = rig()
    await r.api.introTermOpen(80, 16)
    r.run(['-zsh'])
    expect((await r.api.introTermClose(false)).closed).toBe(true)
  })
  it('hands over what it prints, and says when it has ended', async () => {
    const r = rig()
    await r.api.introTermOpen(80, 16)
    const first = await r.api.introTermRead()
    expect([first.text.includes('~ % '), first.ended, first.prompts]).toEqual([true, false, 1])
    const waiting = r.api.introTermRead()
    r.print('done')
    expect((await waiting).text).toBe('done')
    r.exit()
    expect((await r.api.introTermRead()).ended).toBe(true)
  })
  it('opens only while the intro plays, and types only for the two agents', async () => {
    const r = rig({ env: { HARNES_DEMO: '1' } })
    expect(await r.api.introTermOpen(80, 16)).toBe(false)
    expect((await r.api.introTermType('claude')).said).toBe('unsure')
    const s = rig()
    await s.api.introTermOpen(80, 16)
    expect((await s.api.introTermType('rm -rf' as never)).said).toBe('unsure')
    expect([r.spawned(), s.written]).toEqual([0, []])
  })
  it('ending the intro closes it', async () => {
    const r = rig()
    await r.api.introTermOpen(80, 16)
    r.run(['sh install.sh'])
    await r.api.introEnd()
    expect(r.killed).toHaveLength(1)
  })
})

it('every call of the bridge is answered', () => {
  const r = rig()
  expect([...r.handlers.keys()].sort()).toEqual(Object.values(CH).sort())
})

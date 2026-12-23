/**
 * The intro in main: whether this start shows it, the look for the two agents,
 * and the one real terminal it can open.
 *
 * THE TERMINAL IS NOT A PANE. It is the person's own shell in their home folder,
 * drawn over the intro, and it takes no seat: installing an agent must not leave a
 * card on a board nobody has seen yet, and a replay must change nothing there.
 * harNES types a command into it when the person asks, and only onto a prompt that
 * is empty (prompt.ts). It NEVER presses Return.
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { log } from '../../main/log'
import { killTree, processTable } from '../../main/ports'
import { harnesHome } from '../../main/profiles'
import { drainPty, foregroundCommands, killPty, ptyPid, resizePty, spawnPty, writePty } from '../../main/pty'
import { loginShellPath, usualFolders } from '../../main/shellPath'
import { agentStart, notePath, resolveBinary } from '../../main/startCheck'
import { getAdapter } from '../../agents'
import {
  AGENTS, AGENT_WORDS, INTRO_KEY, askedFor, hasClaudeStatus, playsAtStart, stateFromExit, typable, typedBinary,
  type AgentId, type AgentState, type AgentStates, type IntroMark, type IntroView,
} from './core'
import { INTRO_CH as CH, type TypeAnswer } from './ipc'
import { PromptWatch } from './prompt'

export const TERM_ID = 'intro-terminal'
/** The prompt is judged once the shell has printed nothing, and the person has sent nothing, for this long: what is on its way has then arrived. */
const PROMPT_QUIET_MS = 300
/** A shell may take this long to its first prompt; after that the command is shown, not typed. */
const FIRST_PROMPT_MS = 10_000
/** A later prompt is there or it is not: only what is being printed is waited for. */
const PROMPT_MS = 1_000
/** A read with nothing to say answers after this, so no call is left hanging. */
const READ_MS = 10_000
/** Output is handed over at most this often. */
const READ_GATHER_MS = 16

export interface IntroDeps {
  env: Readonly<Record<string, string | undefined>>
  home: string
  dir: string
  /** The PATH harNES starts agents with, the usual install folders included. */
  path(): Promise<string>
  /** The agent's program on that PATH, or null. */
  find(agent: AgentId, pathEnv: string): string | null
  /** A folder harNES adds by itself: the shell may not have it. */
  added(folder: string): boolean
  /** Run it and give its exit code and output; null: it did not answer. */
  ask(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<{ code: number | null; out: string }>
  shell: string
  spawn: typeof spawnPty
  write: typeof writePty
  resize: typeof resizePty
  drain: typeof drainPty
  pid: typeof ptyPid
  kill(id: string): void
  foreground: typeof foregroundCommands
}

function realDeps(host: MainHost): IntroDeps {
  return {
    env: process.env,
    home: os.homedir(),
    dir: harnesHome(),
    path: loginShellPath,
    find: (agent, pathEnv) => {
      const settings = host.settings?.()
      return resolveBinary(agentStart(getAdapter(agent), settings, pathEnv).command, pathEnv)
    },
    added: (folder) => usualFolders().includes(folder),
    ask: (file, args, env) => new Promise((resolve) => {
      try {
        execFile(file, [...args], { env, timeout: 8_000, cwd: os.homedir() }, (err, stdout) => {
          const e = err as (Error & { code?: unknown; killed?: boolean }) | null
          resolve({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, out: stdout })
        }).stdin?.end()
      } catch {
        resolve({ code: null, out: '' })
      }
    }),
    shell: process.env['SHELL'] || '/bin/zsh',
    spawn: spawnPty,
    write: writePty,
    resize: resizePty,
    drain: drainPty,
    pid: ptyPid,
    kill: (id) => {
      const pid = ptyPid(id)
      if (pid !== null) void Promise.resolve(processTable()).then((table) => { if (table) killTree(pid, table) }).catch(() => {}).finally(() => killPty(id))
      else killPty(id)
    },
    foreground: foregroundCommands,
  }
}

const markFile = (dir: string): string => path.join(dir, 'intro.json')

export function readMark(dir: string): IntroMark {
  try {
    const state = (JSON.parse(fs.readFileSync(markFile(dir), 'utf8')) as { state?: unknown }).state
    return state === 'begun' || state === 'done' ? state : null
  } catch {
    return null
  }
}

function writeMark(dir: string, state: 'begun' | 'done'): void {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${markFile(dir)}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ state, at: new Date().toISOString() }))
    fs.renameSync(tmp, markFile(dir))
  } catch (err) {
    log.warn('intro-mark-failed', { state, err: String(err) })
  }
}

/** A board was ever saved here: the layout, or one that could not be read and was set aside. */
export function boardSaved(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((f) => f === 'layout.json' || f.startsWith('layout.unreadable-'))
  } catch (err) {
    // No folder: nothing was ever saved. Any other trouble is not a new Mac.
    return (err as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

export function startIntro(host: MainHost, deps: IntroDeps = realDeps(host)): FeatureHandle {
  const view: IntroView = { play: null, n: 0 }
  // Decided before the board is read or saved: harNES saves an empty one within seconds.
  if (playsAtStart({ mark: readMark(deps.dir), board: boardSaved(deps.dir), env: deps.env })) {
    writeMark(deps.dir, 'begun')
    view.play = 'first'
    view.n = 1
    log.info('intro', { play: 'first' })
  }

  // --- the agents ---
  let looking: Promise<AgentStates> | null = null
  let seen: AgentStates | null = null
  /** Claude Codes that have the status command: not asked for their version again. */
  const knows = new Set<string>()
  const last: Partial<Record<AgentId, { file: string; state: AgentState }>> = {}
  async function look(agent: AgentId, pathEnv: string): Promise<AgentState> {
    const file = deps.find(agent, pathEnv)
    if (!file) {
      delete last[agent]
      return 'missing'
    }
    // Signed in stays signed in for as long as the intro plays: asked again only while it is not.
    const was = last[agent]
    if (was?.file === file && was.state === 'ready') return 'ready'
    const env = { ...deps.env, PATH: pathEnv } as NodeJS.ProcessEnv
    let state: AgentState = 'ready'
    if (agent === 'claude' && !knows.has(file) && hasClaudeStatus((await deps.ask(file, ['--version'], env)).out)) knows.add(file)
    if (agent !== 'claude' || knows.has(file)) {
      state = stateFromExit((await deps.ask(file, AGENT_WORDS[agent].status, env)).code)
    }
    if (was?.state !== state) log.info('intro-agent', { agent, state })
    last[agent] = { file, state }
    return state
  }
  function agents(): Promise<AgentStates> {
    // Nobody can see the gates: nothing is started to look, and what was found stands.
    if (seen && host.windowShown?.() === false) return Promise.resolve(seen)
    looking ??= (async () => {
      const pathEnv = await deps.path()
      // What harNES starts panes with learns of a folder an installer has just made.
      notePath(pathEnv)
      const [claude, codex] = await Promise.all(AGENTS.map((a) => look(a, pathEnv)))
      const signIn: Partial<Record<AgentId, string>> = {}
      for (const a of AGENTS) if (last[a]?.state === 'signin') signIn[a] = signInLine(a, last[a]!.file)
      return (seen = { claude: claude!, codex: codex!, signIn })
    })().finally(() => { looking = null })
    return looking
  }

  // --- the terminal ---
  interface Term { ended: boolean; printedAt: number; sentAt: number; wake: (() => void) | null; prompt: PromptWatch; typing: Promise<TypeAnswer> | null }
  let term: Term | null = null
  /** What runs in it, as last seen: a quit is asked about without waiting. */
  let running: string | null = null

  async function runningNow(): Promise<string | null> {
    const pid = term && !term.ended ? deps.pid(TERM_ID) : null
    if (pid === null) return (running = null)
    const list = (await deps.foreground([pid]))?.get(pid) ?? []
    // The shell itself, waiting at its prompt, is not something running.
    const own = new RegExp(`^-?(?:\\S*/)?${path.basename(deps.shell)}(?: -l)?$`)
    const other = list.find((c) => !own.test(c.trim()))
    return (running = other ? other.trim().slice(0, 80) : null)
  }

  function signInLine(agent: AgentId, file: string): string {
    return `${typedBinary(agent, file, deps.home, !deps.added(path.dirname(file)))} ${AGENT_WORDS[agent].signIn}`
  }
  /** The next thing this agent needs: its installer, or its sign-in. */
  async function command(agent: AgentId): Promise<string> {
    const pathEnv = await deps.path()
    const file = deps.find(agent, pathEnv)
    return file ? signInLine(agent, file) : AGENT_WORDS[agent].install
  }

  /**
   * Put the agent's command on the prompt. The prompt is judged by what the shell
   * says and what the person has sent, once more in the same breath as the writing.
   */
  async function type(t: Term, agent: AgentId): Promise<TypeAnswer> {
    const line = typable(await command(agent))
    if (t.prompt.line === line) return { said: 'there', line }
    const until = Date.now() + (t.prompt.prompts ? PROMPT_MS : FIRST_PROMPT_MS)
    const quiet = (): boolean => Date.now() - Math.max(t.printedAt, t.sentAt) >= PROMPT_QUIET_MS
    let busy = false
    do {
      while (term === t && !t.ended && Date.now() < until && !(t.prompt.atPrompt && quiet())) await new Promise((r) => setTimeout(r, 50))
      busy = term === t && !t.ended && (await runningNow()) !== null
      // The shell drew its prompt again meanwhile, told a new size: it is looked at once more while there is time.
    } while (term === t && !t.ended && !busy && t.prompt.atPrompt && t.prompt.empty && !quiet() && Date.now() < until)
    if (term !== t || t.ended) return { said: 'unsure', line }
    if (busy) return { said: 'busy', line }
    if (!t.prompt.atPrompt) return { said: t.prompt.prompts ? 'busy' : 'unsure', line }
    if (!t.prompt.empty) return { said: 'taken', line }
    if (!quiet()) return { said: 'unsure', line }
    t.prompt.typed(line)
    deps.write(TERM_ID, line)
    return { said: 'typed', line }
  }

  async function open(cols: number, rows: number): Promise<boolean> {
    if (term && !term.ended) return true
    const t: Term = { ended: false, printedAt: 0, sentAt: 0, wake: null, prompt: new PromptWatch(), typing: null }
    term = t
    try {
      await deps.spawn(
        { id: TERM_ID, cwd: deps.home, configDir: null, command: deps.shell, args: ['-l'], cols, rows },
        (_id, chunk) => {
          t.printedAt = Date.now()
          t.prompt.printed(chunk)
          t.wake?.()
        },
        () => { t.ended = true; t.wake?.() },
      )
    } catch (err) {
      log.warn('intro-terminal-failed', { err: String(err) })
      if (term === t) term = null
      return false
    }
    log.info('intro-terminal')
    return true
  }

  async function read(): Promise<{ text: string; ended: boolean; prompts: number }> {
    const t = term
    if (!t) return { text: '', ended: true, prompts: 0 }
    let text = deps.drain(TERM_ID)
    if (!text && !t.ended) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, READ_MS)
        t.wake = () => { clearTimeout(timer); setTimeout(resolve, READ_GATHER_MS) }
      })
      t.wake = null
      text = deps.drain(TERM_ID)
    }
    return { text, ended: t.ended || term !== t, prompts: t.prompt.prompts }
  }

  async function close(anyway: boolean): Promise<{ closed: boolean; running: string | null }> {
    if (!term) return { closed: true, running: null }
    const busy = await runningNow()
    if (busy && !anyway) return { closed: false, running: busy }
    const t = term
    term = null
    running = null
    deps.kill(TERM_ID)
    t.ended = true
    t.wake?.()
    return { closed: true, running: null }
  }

  const size = (n: unknown, d: number): number => (typeof n === 'number' && n >= 2 && n <= 1000 ? Math.trunc(n) : d)
  const known = (a: unknown): a is AgentId => a === 'claude' || a === 'codex'
  const ok = (e: unknown): boolean => host.trusted?.(e) ?? true

  return {
    snapshot: () => ({ ...view }),
    demo: () => { if (!askedFor(deps.env)) view.play = null },
    helpItems: () => [{
      label: 'Play the Intro',
      click: () => {
        // The one that must be seen is not turned into a replay.
        if (view.play) return
        view.play = 'replay'
        view.n++
        log.info('intro', { play: 'replay' })
        host.push()
      },
    }],
    quitReasons: () => (term && running ? [`The intro's terminal is still running: ${running}`] : []),
    tick: async () => { if (term) await runningNow() },
    ipc: (ipc) => {
      ipc.handle(CH.introReached, (e) => {
        if (ok(e) && view.play === 'first') writeMark(deps.dir, 'done')
      })
      ipc.handle(CH.introEnd, async (e) => {
        if (!ok(e)) return
        if (view.play === 'first') writeMark(deps.dir, 'done')
        log.info('intro-ended', { play: view.play })
        view.play = null
        await close(true)
        host.push()
      })
      ipc.handle(CH.introAgents, (e) => (ok(e) ? agents() : { claude: 'missing', codex: 'missing' }))
      ipc.handle(CH.introTermOpen, (e, cols: unknown, rows: unknown) => (ok(e) && view.play ? open(size(cols, 80), size(rows, 16)) : false))
      ipc.handle(CH.introTermType, (e, agent: unknown) => {
        const t = term
        if (!ok(e) || !known(agent) || !view.play || !t || t.ended) return { said: 'unsure', line: '' } satisfies TypeAnswer
        // A second press while the first is still being seen to is the same press.
        t.typing ??= type(t, agent).then((a) => {
          log.info('intro-typed', { agent, said: a.said })
          return a
        }).finally(() => { t.typing = null })
        return t.typing
      })
      ipc.handle(CH.introTermRead, (e) => (ok(e) ? read() : { text: '', ended: true, prompts: 0 }))
      ipc.handle(CH.introTermWrite, (e, data: unknown) => {
        if (!ok(e) || !term || typeof data !== 'string') return
        term.prompt.person(data)
        term.sentAt = Date.now()
        deps.write(TERM_ID, data)
      })
      ipc.handle(CH.introTermResize, (e, cols: unknown, rows: unknown) => { if (ok(e) && term) deps.resize(TERM_ID, size(cols, 80), size(rows, 16)) })
      ipc.handle(CH.introTermClose, (e, anyway: unknown) => (ok(e) ? close(anyway === true) : { closed: false, running: null }))
    },
  }
}

export const introMain: MainFeature = { key: INTRO_KEY, start: (host) => startIntro(host) }

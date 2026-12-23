/**
 * THE INTRO, the parts both processes read: when it plays, what each agent's gate
 * needs, and what its sounds may do. Pure, so it is tested without an app.
 *
 * WHEN: at the first start on a Mac that has no board, and again on the next start
 * if it never got to its end. Never on an update: a saved board means somebody
 * already uses harNES. Help > Play the Intro shows it any time and starts nothing.
 */

import type { Settings } from '@core/settings'
import { WORDS } from './words'

export const INTRO_KEY = 'intro'

/** `~/.harnes/intro.json`. `begun` until it ends or is skipped. */
export type IntroMark = 'begun' | 'done' | null

/** What the window is told: nothing, the first start, or a replay. `n` counts the showings. */
export interface IntroView { play: 'first' | 'replay' | null; n: number }

/** Set by a demo, a smoke run or a script: harNES is not being used by a person. Only the log level is not one. */
export function scripted(env: Readonly<Record<string, string | undefined>>): boolean {
  return Object.keys(env).some((k) => k.startsWith('HARNES_') && k !== 'HARNES_LOG' && env[k] !== '')
}

/** A script that wants the intro says so: HARNES_INTRO=1. It then plays as it would for a person, by the same rules. */
export const askedFor = (env: Readonly<Record<string, string | undefined>>): boolean => env['HARNES_INTRO'] === '1'

export function playsAtStart(s: { mark: IntroMark; board: boolean; env: Readonly<Record<string, string | undefined>> }): boolean {
  if (scripted(s.env) && !askedFor(s.env)) return false
  // Begun and not ended: harNES has saved an (empty) board since, so the mark decides.
  return s.mark === 'begun' || (s.mark === null && !s.board)
}

// --- answering ------------------------------------------------------------------

/**
 * HURRYING SHORTENS WALKS, IT NEVER LEAVES OUT A QUESTION. A question is answered
 * only by a key that went down once it had been fully visible for this long: one
 * already on its way, or held down, was not meant for it. ESC SKIP is the one way past.
 */
export const ANSWER_AFTER_MS = 650
/** The second half of a double click is not an answer to what the first one brought up. */
export const CLICK_AFTER_MS = 350
export const answers = (shownAt: number, now: number, held = false, after = ANSWER_AFTER_MS): boolean => !held && now - shownAt >= after

// --- the agents ---------------------------------------------------------------

export type AgentId = 'claude' | 'codex'
export const AGENTS: readonly AgentId[] = ['claude', 'codex']
/** Not on this Mac; there but not signed in; ready to work. */
export type AgentState = 'missing' | 'signin' | 'ready'
/** `signIn`: the command that signs an installed agent in, as it must be typed on this Mac. */
export type AgentStates = Record<AgentId, AgentState> & { signIn?: Partial<Record<AgentId, string>> }

export interface AgentWords {
  name: string
  /** The maker's own installer. THE ONE PLACE these commands stand. */
  install: string
  /** The page the command is printed on, checked 2026-12-22. */
  source: string
  /** What signs it in, after its binary. */
  signIn: string
  /** Exits 0 when signed in, 1 when not, after its binary. */
  status: readonly string[]
}

export const AGENT_WORDS: Readonly<Record<AgentId, AgentWords>> = {
  claude: {
    name: 'Claude Code',
    install: 'curl -fsSL https://claude.ai/install.sh | bash',
    source: 'https://code.claude.com/docs/en/quickstart',
    signIn: 'auth login',
    status: ['auth', 'status'],
  },
  codex: {
    name: 'Codex',
    install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    source: 'https://github.com/openai/codex',
    signIn: 'login',
    status: ['login', 'status'],
  },
}

/**
 * Older Claude Codes read `auth status` as a prompt, which would spend some
 * of the person's allowance. So it is only asked of versions known to have the command.
 */
export const CLAUDE_STATUS_SINCE = [2, 1, 100] as const
export function hasClaudeStatus(versionLine: string): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(versionLine)
  if (!m) return false
  const v = [Number(m[1]), Number(m[2]), Number(m[3])]
  for (let i = 0; i < 3; i++) if (v[i] !== CLAUDE_STATUS_SINCE[i]) return v[i]! > CLAUDE_STATUS_SINCE[i]!
  return true
}

/**
 * How long until the next look for the agents while the gates wait. Each look starts
 * the agents' own programs, so it slows down when nobody has done anything for a minute.
 */
export const lookEvery = (idleMs: number): number => (idleMs < 60_000 ? 3_000 : 15_000)

/** What its status command's exit says. Anything but a plain "no" is taken as ready: harNES cannot know better. */
export const stateFromExit = (code: number | null): AgentState => (code === 1 ? 'signin' : 'ready')

/**
 * `binary` as typed in a terminal: the bare name where the person's OWN shell knows
 * it, else its path, short, and quoted when it must be. An installer's folder is
 * often on harNES's PATH and not yet on the shell's: `codex` alone is not found there.
 */
export function typedBinary(agent: AgentId, file: string, home: string, onPath: boolean): string {
  if (onPath) return agent
  const short = file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file
  if (/^[~\w./+-]+$/.test(short)) return short
  return `'${file.replace(/'/g, `'\\''`)}'`
}

/** A command is typed for the person to run: it can never hold a Return, or anything else that would run it. */
export const typable = (command: string): string => command.replace(/[\x00-\x1f\x7f]/g, '')

// --- the lanterns ---------------------------------------------------------------

/**
 * The lanterns, and the settings they light. Each says what it does and what it costs
 * before anybody presses.
 */
export const LAMPS = [
  { title: WORDS['lamp.warm.title'], lines: [WORDS['lamp.warm.1'], WORDS['lamp.warm.2'], WORDS['lamp.warm.3']], litLines: [WORDS['lamp.warm.lit.1'], WORDS['lamp.warm.lit.2'], WORDS['lamp.warm.lit.3']], key: 'warmCache', lit: 'jobs' },
  { title: WORDS['lamp.labels.title'], lines: [WORDS['lamp.labels.1'], WORDS['lamp.labels.2']], litLines: [WORDS['lamp.labels.1'], WORDS['lamp.labels.2']], key: 'topicLine', lit: 'shared' },
] as const

// --- what can be read -----------------------------------------------------------

/**
 * Words that nobody can read must not appear: once they are there they stand this long.
 * A press of the person's own may end them sooner; nothing that happens by itself may.
 */
export const STAND_MS = 1_000
export const standsFor = (since: number, now: number): number => Math.max(0, since + STAND_MS - now)

// --- the last press ---------------------------------------------------------------

/** The keys that answer an agent's question: ENTER takes what is marked, ESC turns it down, SPACE ticks a box. */
export const answering = (key: string): boolean => key === 'Enter' || key === 'Escape' || key === ' '
/** How long those keys must have been quiet before the keyboard is the agent's. */
export const HUSH_MS = 1_200
/**
 * Behind the last button waits the agent's own first question, and "yes, I trust this
 * folder" is one ENTER away. Somebody who has pressed ENTER all the way here must not
 * give that answer unseen: the board opens, and the keyboard is handed over only once
 * those keys have been still for a moment. `last`: when one was last pressed, or held.
 */
export const hushLeft = (last: number, now: number): number => Math.max(0, last + HUSH_MS - now)

// --- the picture's grid -------------------------------------------------------------

/** What is above and below the road: the words' window, the bar under it, the air between. */
export interface Grid {
  /** Device pixels to one pixel of the words, and to one of the picture. */
  k: number; world: number
  /** The window of the words: its height, and whether the member in it stands at half size. */
  high: number; narrow: boolean
}
export const BAR = 20
/** No picture is shorter than this from the road up: the gates and their signs must fit. */
export const SKY = 134
/**
 * Everything stands on one grid of whole device pixels, about 480 wide, as on a console.
 * Where a window is too low for the picture, the picture alone takes a smaller step: the
 * words stay as large as they are.
 */
export function gridOf(wide: number, tall: number): Grid {
  let k = Math.max(1, Math.floor(Math.min(wide / 470, tall / 268)))
  // Small windows on a plain screen: 410 across still holds the longest line.
  if (wide / (k + 1) >= 410 && tall / (k + 1) >= 230 && k < 2) k++
  const high = tall / k > 320 ? 138 : 128
  const sky = (tall / k - BAR - 6 - high - 8) * k
  let world = k
  while (world > 1 && sky / world < SKY) world--
  return { k, world, high, narrow: wide / k < 470 }
}

// --- sounds ---------------------------------------------------------------------

/**
 * How loud the intro may be, 0 for not at all: CONFIG's own SOUND, VOLUME and
 * QUIET MODE. Read as saved, with the same defaults, because the sound feature is
 * another folder and may not be there.
 */
export function introVolume(settings: Pick<Settings, 'features'> | null | undefined, hour: number): number {
  const f = settings?.features ?? {}
  if (f['sound'] === false) return 0
  const num = (k: string, d: number): number => (typeof f[k] === 'number' && Number.isFinite(f[k]) ? (f[k] as number) : d)
  const quiet = f['soundQuiet']
  if (quiet === 'on') return 0
  if (quiet === 'schedule') {
    const from = num('soundQuietFrom', 22)
    const until = num('soundQuietUntil', 8)
    if (from !== until && (from < until ? hour >= from && hour < until : hour >= from || hour < until)) return 0
  }
  return Math.max(0, Math.min(100, num('soundVolume', 25))) / 100
}

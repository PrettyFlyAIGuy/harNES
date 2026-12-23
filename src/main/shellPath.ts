/**
 * PATH AS THE USER'S OWN SHELL SEES IT.
 *
 * A GUI-launched Electron inherits almost nothing, so without this `claude` is
 * simply not found. Asked of the INTERACTIVE shell first, then the login one,
 * then whatever we inherited. `-lc` alone was the first cut and it is not where
 * people's PATH actually lives: nvm, fnm, pyenv, mise, asdf and every keg-only
 * Homebrew formula write theirs in ~/.zshrc, which a non-interactive shell
 * never reads. The result was a PATH that had `claude` on it - so a pane
 * launched and looked fine - and no `node`, so every hook that shells out to
 * node died with "command not found" the moment the session started. A PATH
 * that is right about the thing we spawn and wrong about the things IT spawns
 * is the worst of the three outcomes, because it fails inside somebody else's
 * process where nothing here is looking.
 *
 * NOBODY WAITS MORE THAN FIVE SECONDS. An interactive zsh ignores SIGTERM, so
 * the old limit did nothing: a slow .zshrc held every launch until it was done,
 * its answer was thrown away, and the poorer PATH was kept for the whole run.
 * Now the wait ends on our own clock, the slow shell is left to finish in the
 * background, and its answer is taken when it comes. Only the interactive
 * shell's answer is ever remembered.
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { log } from './log'

export interface PathLimits {
  /** The interactive shell has this long before the login one is asked too. */
  headStartMs: number
  /** The longest a caller waits. */
  limitMs: number
  /** The longest a slow shell may go on before it is killed. */
  lateMs: number
}
const LIMITS: PathLimits = { headStartMs: 1_500, limitMs: 5_000, lateMs: 60_000 }

/**
 * Markers, so a chatty rc file cannot be mistaken for a PATH.
 *
 * An INTERACTIVE shell prints things - version notices, motd lines, a prompt -
 * and they land on the same stdout as the answer. Only what is between the
 * marks counts.
 */
const PATH_MARK = '__harnes_path__'
const PATH_END = '__harnes_end__'

/** Where the agents' own installers put them, for a PATH that misses them. */
export function usualFolders(): string[] {
  const home = os.homedir()
  return [path.join(home, '.local/bin'), path.join(home, '.claude/local'), '/opt/homebrew/bin', '/usr/local/bin']
}

/** `value` with the usual folders after it: last, so nothing of the user's is overridden. */
function withUsual(value: string): string {
  const have = value.split(':').filter(Boolean)
  return [...have, ...usualFolders().filter((d) => !have.includes(d) && fs.existsSync(d))].join(':')
}

/**
 * EVERY SHELL ASKED IS ENDED, WITH WHAT IT STARTED: when it has answered, when
 * its time is up, and when harNES quits. Each is its own process group, so the
 * signal reaches whatever its rc files started or are stuck on. Asked politely
 * first; an interactive zsh ignores SIGTERM, so then SIGKILL.
 */
const asked = new Set<number>()
const POLITE_MS = 500

function signalGroup(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(-pid, sig)
    return true
  } catch {
    return false // Nobody left in it.
  }
}

function endShell(pid: number): void {
  if (!signalGroup(pid, 'SIGTERM')) return void asked.delete(pid)
  signalGroup(pid, 'SIGHUP')
  setTimeout(() => {
    signalGroup(pid, 'SIGKILL')
    asked.delete(pid)
  }, POLITE_MS)
}

/** Quitting: no time to be polite, and nothing may outlive harNES. */
export function endShellProbes(): void {
  for (const pid of asked) signalGroup(pid, 'SIGKILL')
  asked.clear()
}

/**
 * Ask one shell for its PATH; null when it says nothing usable or runs out of
 * time. No stdin: an interactive shell that finds a live pipe there can sit
 * waiting for input.
 */
function askShell(shell: string, flags: string, killAfterMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ''
    let done = false
    let child: ReturnType<typeof spawn> | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (value: string | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (child?.pid) endShell(child.pid)
      resolve(value)
    }
    try {
      child = spawn(shell, [flags, `printf '%s%s%s' ${PATH_MARK} "$PATH" ${PATH_END}`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      return finish(null)
    }
    if (child.pid) asked.add(child.pid)
    timer = setTimeout(() => finish(null), killAfterMs)
    child.stdout?.on('data', (b: Buffer) => {
      out = (out + b.toString('utf8')).slice(-1024 * 1024)
      // Taken as soon as it is whole: something the rc file left running can
      // hold the pipe open long after the shell has answered.
      const end = out.lastIndexOf(PATH_END)
      const at = end < 0 ? -1 : out.lastIndexOf(PATH_MARK, end)
      if (at >= 0) finish(out.slice(at + PATH_MARK.length, end).trim() || null)
    })
    // A non-zero exit is NOT a failure here: an rc file that ends on a failing
    // command still exported a perfectly good PATH.
    child.on('error', () => finish(null))
    child.on('close', () => finish(null))
  })
}

/** The interactive shell's answer: the only one that is kept. */
let cached: string | null = null
/** The one probe callers are waiting on. */
let asking: Promise<string> | null = null
/** What callers get while a slow shell is still being waited for in the background. */
let meanwhile: string | null = null
let lateListener: ((value: string) => void) | null = null
/** Bumped by the reset, so a probe from before it changes nothing. */
let round = 0

/** The shell has not answered yet, so a program missing from the PATH may only be missing so far. */
export function shellPathPending(): boolean {
  return meanwhile !== null
}

/** Told when a slow shell's answer arrives after callers were given a fallback. */
export function onLateShellPath(fn: (value: string) => void): void {
  lateListener = fn
}

export function loginShellPath(limits: PathLimits = LIMITS): Promise<string> {
  // Looked at again each time: an installer may have made one of the usual folders since.
  if (cached !== null) return Promise.resolve(withUsual(cached))
  if (meanwhile !== null) return Promise.resolve(meanwhile)
  if (!asking) {
    const mine = probe(limits).finally(() => { if (asking === mine) asking = null })
    asking = mine
  }
  return asking
}

async function probe(limits: PathLimits): Promise<string> {
  const mine = round
  const shell = process.env['SHELL'] || '/bin/zsh'
  const inherited = process.env['PATH'] ?? ''
  let waiting = true
  let loginSaid: string | null = null
  const said = (source: string, value: string) => log.info('shell-path', { shell, source, entries: value.split(':').length })

  // `-ilc` is one flag word on purpose: zsh, bash and dash all accept the
  // clustered form, and passing them separately is what some shells reject.
  const interactive = askShell(shell, '-ilc', limits.lateMs).then((value) => {
    if (mine !== round) return value
    if (value) cached = withUsual(value)
    if (!waiting) {
      meanwhile = null
      if (cached) {
        said('interactive, late', cached)
        lateListener?.(cached)
      } else log.warn('shell-path-unanswered', { shell, ms: limits.lateMs })
    }
    return value
  })
  let headStart: ReturnType<typeof setTimeout> | undefined
  let limit: ReturnType<typeof setTimeout> | undefined
  const login = Promise.race([interactive, new Promise((r) => { headStart = setTimeout(r, limits.headStartMs) })])
    .then((early) => (early ? null : askShell(shell, '-lc', limits.limitMs - (early === null ? 0 : limits.headStartMs))))
    .then((value) => (loginSaid = value))
  const answered = await Promise.race([
    interactive.then(async (value) => value ?? (await login)),
    new Promise<undefined>((r) => { limit = setTimeout(() => r(undefined), limits.limitMs) }),
  ])
  clearTimeout(headStart)
  clearTimeout(limit)
  waiting = false
  if (mine === round && cached !== null) {
    said('interactive', cached)
    return cached
  }
  const fallback = withUsual(loginSaid ?? inherited)
  // Undefined: the limit ended it, and the interactive shell is still going.
  if (mine === round && answered === undefined) meanwhile = fallback
  said(`${loginSaid ? 'login' : 'inherited'}${answered === undefined ? ', shell still starting' : ''}`, fallback)
  return fallback
}

/** Tests only: forget everything, so the next call asks again. */
export function resetShellPathCache(): void {
  endShellProbes()
  round++
  cached = null
  asking = null
  meanwhile = null
  lateListener = null
}

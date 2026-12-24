/**
 * What is running in a terminal, read from its foreground command line.
 *
 * A shell pane is a terminal right up until you type `claude` in it, and from
 * that moment it is a console with a session, a context window and a quest log -
 * the app just had no way to notice. This is that notice.
 *
 * THE COMMAND, NOT THE SCREEN. The obvious detector is to scan the pane for an
 * agent's banner, and it is the wrong one: a banner is a fact about a version's
 * cosmetics, so the check would silently stop working the next time somebody
 * redesigns a splash. What actually changed is which process owns the terminal,
 * and that is a thing the operating system will tell you plainly.
 *
 * Pure, so the matching rules can be tested against real command lines without a
 * process table. Main supplies the lines; see pty.foregroundCommands.
 */

/** Last path segment, without importing node:path - core stays pure. */
function base(token: string): string {
  const cut = token.lastIndexOf('/')
  return cut < 0 ? token : token.slice(cut + 1)
}

/**
 * Runtimes that launch somebody else's program.
 *
 * A CLI installed from npm is a script with a shebang, so the process that owns
 * the terminal is `node`, and the name worth matching is the argument after it.
 * Without this, the same agent is detected when installed one way and invisible
 * when installed the other - which would look like a bug in the agent.
 */
const INTERPRETERS = new Set(['node', 'bun', 'deno', 'npx', 'python', 'python3', 'sh', 'bash', 'zsh'])

/** Script suffixes to ignore, so `claude.js` matches the command `claude`. */
const SCRIPT_SUFFIX = /\.(?:m|c)?js$/

/**
 * Script names that identify nothing.
 *
 * An npm-installed CLI is routinely `.../@vendor/thing/cli.js`, where the name
 * that matters is the DIRECTORY and the file is boilerplate. Matching on `cli`
 * would be matching on a convention shared by half of npm.
 */
const ANONYMOUS = new Set(['cli', 'index', 'main', 'bin', 'run'])

function nameOf(token: string): string {
  return base(token).replace(SCRIPT_SUFFIX, '')
}

/** The directory a script sits in, which is the package name often enough. */
function parentName(token: string): string | null {
  const parts = token.split('/').filter(Boolean)
  return parts.length >= 2 ? parts[parts.length - 2]! : null
}

/**
 * The tokens worth testing in one command line.
 *
 * ONLY THE FRONT OF THE LINE - the program, and the script when the program is a
 * runtime. Scanning every argument would match `vim claude.md`, `grep claude .`
 * and `cat claude`, and a party member appearing because you opened a file named
 * after an agent is worse than not detecting the agent at all.
 */
export function launchedNames(commandLine: string): string[] {
  const tokens = commandLine.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return []
  const names = [nameOf(tokens[0]!)]
  if (INTERPRETERS.has(names[0]!)) {
    // The first thing after the runtime that is not a flag.
    const script = tokens.slice(1).find((t) => !t.startsWith('-'))
    if (script) {
      const name = nameOf(script)
      // `.../claude-code/cli.js` names its package, not its file.
      const parent = ANONYMOUS.has(name) ? parentName(script) : null
      names.push(parent ?? name)
    }
  }
  return names
}

export interface AgentCommand {
  id: string
  /** The binary the adapter launches, e.g. `claude`. */
  command: string
}

/**
 * Which agent, if any, these foreground command lines are running.
 *
 * Takes every process in the terminal's foreground group because a shell
 * pipeline puts several there, and returns the FIRST match in registry order so
 * the answer does not depend on process-table ordering.
 */
export function agentInForeground(
  commandLines: readonly string[],
  agents: readonly AgentCommand[],
): string | null {
  const names = new Set(commandLines.flatMap((line) => launchedNames(line)))
  for (const agent of agents) {
    const command = nameOf(agent.command)
    // Exact, or the package that ships it: `claude` is installed as
    // `claude-code`, and a hyphen is where a package name extends a command
    // rather than being a different word that merely starts the same way.
    for (const name of names) {
      if (name === command || name.startsWith(`${command}-`)) return agent.id
    }
  }
  return null
}

/** What makes a command of these agents a job or a chore and not a chat: `codex exec`, `claude -p`, a login, an update. */
const NOT_A_CHAT: Readonly<Record<string, ReadonlySet<string>>> = {
  claude: new Set(['-p', '--print', '-v', '--version', '-h', '--help', 'accept-program', 'agents', 'auth', 'auto-mode', 'config', 'doctor', 'gateway', 'import', 'install', 'kill', 'logs', 'mcp', 'plugin', 'plugins', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'ultrareview', 'update', 'upgrade']),
  codex: new Set(['-V', '--version', '-h', '--help', 'a', 'app', 'app-server', 'apply', 'archive', 'completion', 'debug', 'delete', 'doctor', 'e', 'exec', 'exec-server', 'execpolicy', 'features', 'help', 'login', 'logout', 'mcp', 'mcp-server', 'plugin', 'queue', 'remote-control', 'review', 'sandbox', 'unarchive', 'update']),
}

/**
 * IS EVERY ONE OF THIS AGENT'S FOREGROUND COMMANDS A JOB RATHER THAN A CHAT?
 * Such a terminal is not saved as a pane to open again. Its flags are read up to
 * the first word that is neither a flag nor could be a flag's value; from there
 * on it is a prompt.
 */
export function isAgentJob(commandLines: readonly string[], agent: string): boolean {
  const jobs = NOT_A_CHAT[agent]
  const mine = commandLines.filter((line) => agentInForeground([line], [{ id: agent, command: agent }]) !== null)
  return !!jobs && mine.length > 0 && mine.every((line) => {
    const tokens = line.trim().split(/\s+/)
    // Past the program, and past the script a runtime was given.
    let i = 1
    if (INTERPRETERS.has(nameOf(tokens[0]!))) {
      while (tokens[i]?.startsWith('-')) i++
      i++
    }
    for (let afterFlag = false; i < tokens.length; i++) {
      const t = tokens[i]!
      if (jobs.has(t)) return true
      if (!t.startsWith('-') && !afterFlag) return false
      afterFlag = t.startsWith('-') && !t.includes('=')
    }
    return false
  })
}

/** Flags whose next word is their value for certain. */
const TAKES_VALUE = /^(?:--(?:model|permission-mode|resume|session-id|sandbox|ask-for-approval|profile|config|cd)|-m)$/

/** Was the agent asked something as it was started, `claude "fix it"`? A word that could be a flag's value or a prompt counts as one. */
export const askedOnLine = (commandLines: readonly string[], agent: string): boolean => commandLines.some((line) => {
  if (agentInForeground([line], [{ id: agent, command: agent }]) === null) return false
  const tokens = line.trim().split(/\s+/)
  let i = 1
  if (INTERPRETERS.has(nameOf(tokens[0]!))) i = tokens.findIndex((t, n) => n > 0 && !t.startsWith('-')) + 1
  return tokens.slice(i).some((t, n, args) => !t.startsWith('-') && !TAKES_VALUE.test(args[n - 1] ?? ''))
})

/**
 * The working directory of each process, from `lsof -Fpn` output.
 *
 * WHY A SHELL PANE NEEDS THIS. A terminal is opened somewhere and then you `cd`,
 * and the directory it was opened in stops being the directory you are working
 * in. Nothing on the pane knows that: node-pty reports the process it spawned,
 * not where that process now stands. So a shell where you cd into a repo and run
 * an agent was promoted to a party member named after your HOME - and, worse,
 * its transcript was looked for under the wrong project slug, so the pane got no
 * title, no context gauge and no quest log at all.
 *
 * Pure so the parsing is testable without a process table; see pty.shellCwds for
 * the call. The format is lsof's field mode: a `p<pid>` line opens a process and
 * the `n<path>` line under it is the one file we asked for, its cwd. Any other
 * field line is ignored rather than assumed absent, because lsof prints `f` here
 * whether or not it was asked to.
 */
export function cwdsFromLsof(lines: readonly string[]): Map<number, string> {
  const out = new Map<number, string>()
  let pid: number | null = null
  for (const line of lines) {
    if (line.startsWith('p')) {
      const n = Number(line.slice(1))
      pid = Number.isInteger(n) && n > 0 ? n : null
      continue
    }
    if (line.startsWith('n') && pid !== null) {
      const dir = line.slice(1)
      // A relative or empty answer names nothing; better no cwd than a wrong one.
      if (dir.startsWith('/')) out.set(pid, dir)
      pid = null
    }
  }
  return out
}

/**
 * A process listing's lines, or null when there was no listing.
 *
 * NOTHING MATCHED IS NOT THE SAME AS NO ANSWER. `ps` and `lsof` both exit 1 when
 * nothing matched, and that empty result is real. A listing that was KILLED by its
 * timeout, died on a signal, or could not be spawned tells you nothing. It used to
 * be read as "nothing running", so a busy machine, where `ps` takes longer than
 * two seconds, demoted every shell pane at once. Every re-promotion then reread
 * whole transcripts, which made the machine busier, and the loop kept itself going.
 *
 * Takes the fields of an execFile error rather than the error itself, so core
 * stays free of node types.
 */
export function listingLines(
  err: { killed?: boolean; signal?: string | null; code?: unknown } | null,
  stdout: string | null | undefined,
): string[] | null {
  if (err && (err.killed || err.signal || err.code !== 1)) return null
  return (stdout ?? '').split('\n').filter((l) => l.trim().length > 0)
}

/**
 * Which local ports a pane is serving, and what each one is.
 *
 * THE TRACKING PROBLEM. An agent starts a dev server, the pane fills with other
 * output, and ten minutes later nobody knows what is listening where - or, when
 * a port fails to bind, which pane's server is squatting on it. This module
 * turns two system listings into one answer per pane: the ports its process
 * tree is listening on, named, and told apart as the one you open in a browser
 * and the one behind it.
 *
 * Pure. Main runs `lsof` and `ps` and probes the sockets; everything here works
 * on their text, so the rules can be tested against real output without a
 * process table.
 *
 * ONE PORT SHOWS ONCE. Read naively, the listing gives the same port two and three times, and
 * the reason is in the listing itself: a server that binds `*:3000`
 * holds an IPv4 socket and an IPv6 socket, each its own file descriptor and
 * each its own `n` line from lsof; Next.js and friends then fork a worker that
 * inherits the listening socket, so the same port turns up again under a second
 * pid. Deduplication here is by PORT NUMBER, across the whole machine: a port
 * can only be listened on by one server, so it belongs to one pane, and the
 * pids behind it are merged rather than listed.
 */

/**
 * What a port is for.
 *
 * `front` - answers HTTP with HTML: the app you open in a browser.
 * `back`  - answers HTTP with anything else: an API, JSON, a websocket upgrade.
 * `service` - listens but does not speak HTTP: a database, a cache, a broker.
 * null - not probed yet.
 *
 * Decided by ASKING THE PORT, not by guessing from the number: 3000 is Next.js
 * on one machine and Express on the next, and `lsof` reports both as `node`.
 * A GET to the root and a look at the Content-Type is the only reliable tell.
 */
export type PortRole = 'front' | 'back' | 'service' | null

export interface PortInfo {
  port: number
  /** Every process holding the socket - the server and any worker sharing it. */
  pids: number[]
  /** The tool behind it, read from the command line: `vite`, `uvicorn`, ... */
  label: string | null
  role: PortRole
  /**
   * The background task (a Claude Code background shell) serving it, by the
   * task id in its output file's name: a process behind the port, or one of
   * its parents, writes its stdout to `…/tasks/<id>.output`. Claude Code runs
   * a background command with stdout sent to that file, and every process it
   * starts inherits it. Null or absent when none does (a server started in
   * the pane's own terminal, or one that sent its output elsewhere and whose
   * wrapper has gone). See taskOf.
   */
  task?: string | null
}

export interface Listener {
  pid: number
  /** The process NAME from lsof - `node`, never the script. See toolLabel. */
  command: string
  port: number
}

export interface ProcessRow {
  ppid: number
  pgid: number
  command: string
}

/**
 * Ports above this are handed out by the kernel to whatever asks: HMR
 * channels, debuggers, browser helpers. Never a URL you would type, and a strip
 * that listed them would bury the one port that matters under six that do not.
 */
export const EPHEMERAL_PORT_MIN = 49152

/**
 * Listening sockets from `lsof -nP -iTCP -sTCP:LISTEN -Fpcn`.
 *
 * Field mode: `p<pid>` opens a process, `c<name>` names it, and every `n<addr>`
 * under it is one socket. The IPv4/IPv6 pair for one bind collapses here, per
 * process; the cross-process collapse is assignPorts' job, because that is where
 * ownership is known.
 */
export function parseListeners(lines: readonly string[]): Listener[] {
  const out: Listener[] = []
  const seen = new Set<string>()
  let pid = 0
  let command = ''
  for (const line of lines) {
    const tag = line[0]
    const val = line.slice(1)
    if (tag === 'p') {
      const n = Number(val)
      pid = Number.isInteger(n) && n > 0 ? n : 0
      command = ''
    } else if (tag === 'c') {
      command = val
    } else if (tag === 'n' && pid > 0) {
      // "127.0.0.1:3000" | "*:5173" | "[::1]:8080"
      const cut = val.lastIndexOf(':')
      if (cut < 0) continue
      const port = Number(val.slice(cut + 1))
      if (!Number.isInteger(port) || port <= 0 || port > 65535) continue
      const key = `${pid}:${port}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ pid, command, port })
    }
  }
  return out
}

/** The process table from `ps -axo pid=,ppid=,pgid=,command=`. */
export function parseProcessTable(lines: readonly string[]): Map<number, ProcessRow> {
  const out = new Map<number, ProcessRow>()
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line)
    if (!m) continue
    out.set(Number(m[1]), { ppid: Number(m[2]), pgid: Number(m[3]), command: m[4] ?? '' })
  }
  return out
}

/**
 * Which pane a process belongs to: walk up the parents until a pane's shell is
 * hit. A server that was backgrounded and disowned is reparented to launchd
 * and the walk finds nothing - but it keeps its shell's process group, so the
 * group is the second route home.
 */
export function ownerOf(
  pid: number,
  shells: ReadonlyMap<number, string>,
  table: ReadonlyMap<number, ProcessRow>,
): string | null {
  let cur = pid
  for (let i = 0; i < 64 && cur > 1; i++) {
    const owner = shells.get(cur)
    if (owner !== undefined) return owner
    const next = table.get(cur)?.ppid
    if (next === undefined || next === cur) break
    cur = next
  }
  const pgid = table.get(pid)?.pgid
  if (pgid === undefined) return null
  for (const [shellPid, paneId] of shells) {
    if (table.get(shellPid)?.pgid === pgid) return paneId
  }
  return null
}

/**
 * Every process a pane could own a port through - the pids worth asking `lsof`
 * about. The same test assignPorts applies afterwards, run before the listing
 * instead, so a machine-wide `lsof -iTCP` (a second of CPU with a thousand
 * processes running, every scan) becomes one over a pane's own few dozen.
 */
export function panePids(
  shells: ReadonlyMap<number, string>,
  table: ReadonlyMap<number, ProcessRow>,
): number[] {
  return [...table.keys()].filter((pid) => ownerOf(pid, shells, table) !== null).sort((a, b) => a - b)
}

/**
 * The tool behind a listening process, from its command line.
 *
 * `lsof` says `node`; the command line says `node /x/node_modules/.bin/vite`,
 * and `vite` is the word that tells you what this port is. Matched as whole
 * path segments or words so `next` does not fire on `/nextcloud/`, and ordered
 * so the more specific name wins when a line mentions two.
 */
const TOOLS = [
  'vite', 'next-server', 'next', 'nuxt', 'astro', 'remix', 'sveltekit', 'svelte', 'storybook', 'webpack',
  'expo', 'metro', 'ng', 'parcel', 'turbo', 'wrangler', 'netlify', 'vercel',
  'uvicorn', 'gunicorn', 'hypercorn', 'fastapi', 'flask', 'django', 'manage.py',
  'rails', 'puma', 'sinatra', 'php', 'nest', 'nodemon', 'tsx', 'ts-node', 'bun', 'deno',
  'postgres', 'redis-server', 'mongod', 'mysqld', 'docker', 'caddy', 'nginx', 'ollama',
  'jupyter', 'streamlit', 'gradio', 'remotion', 'electron',
]
const TOOL_ALIAS: Record<string, string> = {
  'next-server': 'next', 'manage.py': 'django', 'redis-server': 'redis', 'ng': 'angular', 'ts-node': 'node',
}

export function toolLabel(command: string): string | null {
  const tokens = command.toLowerCase().split(/\s+/).filter(Boolean)
  const base = (t: string) => t.split(/[/\\]+/).filter(Boolean).pop() ?? ''
  const strip = (t: string) => t.replace(/\.(m?js|cjs|ts|py|rb)$/, '')
  const segments = new Set(tokens.flatMap((t) => t.split(/[/\\]+/)).filter(Boolean))
  for (const tool of TOOLS) {
    if (segments.has(tool)) return TOOL_ALIAS[tool] ?? tool
  }
  // A bare runtime running a script is named by the script: `node server.js`.
  const runtime = strip(base(tokens[0] ?? ''))
  const script = tokens.slice(1).find((t) => !t.startsWith('-'))
  if (['node', 'python', 'python3', 'ruby'].includes(runtime) && script) {
    const parts = script.split(/[/\\]+/).filter(Boolean)
    const name = strip(parts.pop() ?? '')
    // `.../@vendor/thing/cli.js` names its package, not its file. Same rule as
    // core/foreground: a file called cli or index identifies nothing.
    if (ANONYMOUS.has(name)) {
      const dir = [...parts].reverse().find((d) => !ANONYMOUS.has(d) && !d.startsWith('@'))
      if (dir) return dir
    }
    return name || runtime
  }
  return runtime || null
}

/** Script names that identify nothing; the directory above them usually does. */
const ANONYMOUS = new Set(['cli', 'index', 'main', 'bin', 'run', 'dist', 'lib', 'src', 'server', 'start', 'dev'])

/**
 * Every pane's ports, one entry per port machine-wide.
 *
 * Ephemeral ports are dropped; the rest are sorted ascending so the strip reads
 * the same way every tick. An earlier role for a port is kept by the caller -
 * this function only says what is listening, not what it answers.
 */
export function assignPorts(
  listeners: readonly Listener[],
  shells: ReadonlyMap<number, string>,
  table: ReadonlyMap<number, ProcessRow>,
): Map<string, PortInfo[]> {
  const byPort = new Map<number, { owner: string; pids: Set<number>; label: string | null }>()
  for (const l of listeners) {
    if (l.port >= EPHEMERAL_PORT_MIN) continue
    const owner = ownerOf(l.pid, shells, table)
    if (owner === null) continue
    const label = toolLabel(table.get(l.pid)?.command || l.command)
    const held = byPort.get(l.port)
    if (held) {
      held.pids.add(l.pid)
      if (!held.label && label) held.label = label
      continue
    }
    byPort.set(l.port, { owner, pids: new Set([l.pid]), label })
  }
  const out = new Map<string, PortInfo[]>()
  for (const [port, e] of [...byPort.entries()].sort((a, b) => a[0] - b[0])) {
    const list = out.get(e.owner) ?? []
    list.push({ port, pids: [...e.pids].sort((a, b) => a - b), label: e.label, role: null })
    out.set(e.owner, list)
  }
  return out
}

/** The task id in a background task's output file path: `…/tasks/<id>.output`. */
export function taskIdOf(path: string): string | null {
  return /\/tasks\/([^/\s]+)\.output$/.exec(path)?.[1] ?? null
}

/**
 * WHICH BACKGROUND SHELL A PORT BELONGS TO, or null.
 *
 * `stdout` is each process's file descriptor 1, as `lsof -d 1` says it. The
 * port's own processes are looked at first, then each one's parents (up to
 * `stop`, the pane's shell): a dev server that inherited the wrapper's stdout
 * names the task itself, and one that sent its output to a log of its own is
 * still under the wrapper that did not.
 */
export function taskOf(
  pids: readonly number[],
  table: ReadonlyMap<number, Pick<ProcessRow, 'ppid'>>,
  stdout: ReadonlyMap<number, string>,
): string | null {
  for (const pid of pids) {
    let cur = pid
    for (let i = 0; i < 64 && cur > 1; i++) {
      const out = stdout.get(cur)
      const id = out ? taskIdOf(out) : null
      if (id) return id
      const next = table.get(cur)?.ppid
      if (next === undefined || next === cur) break
      cur = next
    }
  }
  return null
}

/** A port's processes and all their parents: the pids taskOf may ask about. */
export function lineageOf(pids: readonly number[], table: ReadonlyMap<number, Pick<ProcessRow, 'ppid'>>): number[] {
  const out = new Set<number>()
  for (const pid of pids) {
    let cur = pid
    for (let i = 0; i < 64 && cur > 1 && !out.has(cur); i++) {
      out.add(cur)
      const next = table.get(cur)?.ppid
      if (next === undefined || next === cur) break
      cur = next
    }
  }
  return [...out].sort((a, b) => a - b)
}

/**
 * `lsof -a -d 1 -Fpn -p …`: each process's stdout path. A process whose stdout
 * is not a file (a terminal, a pipe) is in the listing with that instead,
 * which taskIdOf ignores.
 */
export function parseStdout(lines: readonly string[]): Map<number, string> {
  const out = new Map<number, string>()
  let pid = 0
  for (const line of lines) {
    if (line[0] === 'p') {
      const n = Number(line.slice(1))
      pid = Number.isInteger(n) && n > 0 ? n : 0
    } else if (line[0] === 'n' && pid > 0 && !out.has(pid)) {
      out.set(pid, line.slice(1))
    }
  }
  return out
}

/** What a probe of the root URL says about a port. See PortRole. */
export function roleFromProbe(probe: { http: boolean; contentType: string | null }): PortRole {
  if (!probe.http) return 'service'
  const type = (probe.contentType ?? '').toLowerCase()
  return type.includes('text/html') ? 'front' : 'back'
}

/**
 * CLAUDE CODE'S OWN DAEMON, by its command line as `ps` joins it: `/Users/me/.local/bin/claude daemon run --origin
 * transient --spawned-by {"label":"claude",...}`. The first agent that needs one starts it as its child, and every background
 * job of that login runs under it, other panes' too. Either the program is Claude Code (by name or by its version's file, a
 * runtime in front or not), or it says who spawned it as only that daemon does. Any other `x daemon run` is not it, nor is a
 * shell or a search with those words among its arguments.
 */
export function isClaudeDaemon(command: string): boolean {
  const line = command.trim().replace(/^(?:\/\S*\/)?(?:node|bun)(?: -\S+)* /, '')
  // The program: one path, blanks allowed in it. A second path, an option or a quote before the words, and they are only arguments.
  const m = /^((?:(?! [-/~.])[^'"`;|&<>])+?) daemon run(?: (.*))?$/.exec(line)
  if (!m) return false
  return /^(?:[~./].*\/)?claude$|\/claude\/versions\/[^/ ]+$|\/claude-code\/(?:.*\/)?cli\.m?js$/.test(m[1]!) || /(?:^| )--spawned-by \{.*"pid":\s*\d+/.test(m[2] ?? '')
}

/**
 * Every process under `root` in the table, root excluded, deepest last.
 * Needs only the parent links, so any process listing can be walked with it.
 * `leave`: a process left out with everything under it.
 */
export function descendantsOf(root: number, table: ReadonlyMap<number, Pick<ProcessRow, 'ppid'>>, leave?: (pid: number) => boolean): number[] {
  const children = new Map<number, number[]>()
  for (const [pid, row] of table) {
    const list = children.get(row.ppid) ?? []
    list.push(pid)
    children.set(row.ppid, list)
  }
  const out: number[] = []
  const queue = [root]
  const seen = new Set<number>([root])
  while (queue.length > 0) {
    const cur = queue.shift()!
    for (const child of children.get(cur) ?? []) {
      if (seen.has(child)) continue
      seen.add(child)
      if (leave?.(child)) continue
      out.push(child)
      queue.push(child)
    }
  }
  return out
}

/** The screen label for a role. FRONT / BACK / SVC, or nothing while unprobed. */
export function roleLabel(role: PortRole): string {
  return role === 'front' ? 'FRONT' : role === 'back' ? 'BACK' : role === 'service' ? 'SVC' : ''
}

/**
 * STOPPING A SERVER TAKES TWO PRESSES, like EJECT.
 *
 * The ✕ on a port chip looks like it dismisses the chip and it kills the
 * process tree serving it. The first press arms that one port and says so, the
 * second (within PORT_ARM_MS) stops it. A press on a different port starts over
 * on that one. Pure, so it is testable without a renderer.
 */
export const PORT_ARM_MS = 3_000

export function portStopPress(armed: number | null, port: number): { armed: number | null; stop: boolean } {
  if (armed === port) return { armed: null, stop: true }
  return { armed: port, stop: false }
}

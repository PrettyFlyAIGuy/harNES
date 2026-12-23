/**
 * The port scan, the probe, and the kill. See core/ports for the rules.
 *
 * Main's half is the part that touches the machine: two listings, a GET at each
 * new port to learn what it is, and signals. TWO CALLS PER SCAN whatever the
 * number of panes - and the second asks only about the panes' own processes - on a timer slower than the status tick - a listening socket
 * changes a few times an hour, and parsing these listings too eagerly is a known way to freeze
 * the window.
 */

import { procSnapshots, type ProcSnapshots } from './liveness'
import { PS_UTC, psStartMs } from '@core/procStart'
import { execFile, execFileSync } from 'node:child_process'
import http from 'node:http'
import {
  assignPorts,
  descendantsOf,
  isClaudeDaemon,
  lineageOf,
  panePids,
  parseStdout,
  taskOf,
  parseListeners,
  parseProcessTable,
  roleFromProbe,
  type PortInfo,
  type PortRole,
  type ProcessRow,
} from '@core/ports'
import { listingLines } from '@core/foreground'
import { boundedListing } from './listing'
import { log } from './log'

const LSOF = '/usr/sbin/lsof'
const PS = '/bin/ps'

/**
 * One listing. Null when it failed (timed out, killed, not spawned) rather than
 * matched nothing; both tools exit 1 for the latter, which is an answer.
 */
function run(cmd: string, args: string[], timeout = 4_000): Promise<string[] | null> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => resolve(listingLines(err, stdout)))
    } catch {
      resolve(null)
    }
  })
}

/** The process table, async. Null when the listing failed, which is not "nothing to kill". */
export async function processTable(): Promise<Map<number, ProcessRow> | null> {
  const lines = await run(PS, ['-axo', 'pid=,ppid=,pgid=,command='])
  return lines && parseProcessTable(lines)
}

/**
 * What every pane is serving. `shells` maps a pane's PTY pid to its id.
 *
 * Roles are REMEMBERED across scans by port: a probe is a request to somebody
 * else's server, and one per port per lifetime is polite; one per tick is a
 * load test. A port that vanishes forgets its role, so a different server on
 * the same number next week is probed afresh.
 */
const roles = new Map<number, PortRole>()
const probing = new Set<number>()

/**
 * How old the process list a scan reads may be. The SHARED list (main/liveness),
 * which the other readers keep fresh or read from this: a `ps` of the scan's own
 * every four seconds was a good part of the processes harNES started. Only
 * for looking: whatever signals a process takes its own look first.
 */
export const PORT_LIST_MS = 4_000

export async function scanPorts(
  shells: ReadonlyMap<number, string>,
  snaps: Pick<ProcSnapshots, 'take'> = procSnapshots,
): Promise<Map<string, PortInfo[]> | null> {
  if (shells.size === 0) return new Map()
  // THE TABLE FIRST, THEN `lsof` OVER THE PANES' OWN PROCESSES. Asked of the
  // whole machine, lsof walked every open file of every process - a second of
  // CPU and two of wall time per scan once a thousand processes were running,
  // every four seconds, for a few dozen pids that could ever matter here.
  const snap = await snaps.take(PORT_LIST_MS)
  // A failed listing is not "every port closed". Reading it that way cleared
  // every pane's ports and forgot every role, so each port was probed again on
  // the next scan that worked.
  if (snap === null) return null
  // A row with no group is in one of its own: two of them share nothing.
  const table = new Map<number, ProcessRow>([...snap.rows].map(([pid, r]) => [pid, { ppid: r.ppid, pgid: r.pgid ?? -pid, command: r.command }]))
  const pids = panePids(shells, table)
  // -a ANDs the selections: listening TCP sockets of these pids, not either.
  // -b -w for the reason given at pty.lsof: never block on a slow volume.
  const lsofLines = pids.length
    ? await boundedListing(LSOF, ['-b', '-w', '-nP', '-a', '-iTCP', '-sTCP:LISTEN', '-Fpcn', '-p', pids.join(',')], { kind: 'ports', limitMs: 4_000 })
    : []
  if (lsofLines === null) return null
  const found = assignPorts(parseListeners(lsofLines), shells, table)
  // WHICH BACKGROUND SHELL SERVES EACH PORT: one more lsof, over the ports'
  // processes and their parents only, asking where each one's stdout goes. A
  // Claude Code background command writes to `…/tasks/<id>.output`, and a
  // server it starts inherits that. See core/ports taskOf. A failed listing
  // ties nothing, which leaves every shell counting as work (the safe side).
  const lineage = lineageOf([...found.values()].flat().flatMap((p) => p.pids), table)
  const stdoutLines = lineage.length ? await boundedListing(LSOF, ['-b', '-w', '-nP', '-a', '-d', '1', '-Fpn', '-p', lineage.join(',')], { kind: 'port-output', limitMs: 4_000 }) : []
  const stdout = parseStdout(stdoutLines ?? [])
  for (const list of found.values()) for (const p of list) p.task = taskOf(p.pids, table, stdout)

  const live = new Set<number>()
  for (const list of found.values()) {
    for (const p of list) {
      live.add(p.port)
      p.role = roles.get(p.port) ?? null
      if (p.role === null && !probing.has(p.port)) void probe(p.port)
    }
  }
  for (const port of [...roles.keys()]) if (!live.has(port)) roles.delete(port)
  return found
}

/** Ask the port what it is. Headers only; the body is never read. */
async function probe(port: number): Promise<void> {
  probing.add(port)
  try {
    const role = await new Promise<PortRole>((resolve) => {
      const req = http.request(
        { host: '127.0.0.1', port, method: 'GET', path: '/', timeout: 1_500 },
        (res) => {
          const type = res.headers['content-type']
          resolve(roleFromProbe({ http: true, contentType: Array.isArray(type) ? type[0] ?? null : type ?? null }))
          res.destroy()
        },
      )
      // Refused, reset, or silent: it is listening but does not speak HTTP, or
      // not to us. Either way it is not a page you would open.
      req.on('error', () => resolve('service'))
      req.on('timeout', () => { req.destroy(); resolve('service') })
      req.end()
    })
    roles.set(port, role)
    log.info('port-probed', { port, role })
  } finally {
    probing.delete(port)
  }
}

/** Anything a pane learned about a port it is closing is stale from here. */
export function forgetRole(port: number): void {
  roles.delete(port)
}

/**
 * Stop the server on a port, given the pane's shell and the pids behind it.
 *
 * TWO GUARDS, because a signal has no undo. Every pid must be UNDER this
 * pane's shell - a wrong pid from a stale scan must not reach into another
 * pane, or another app - and the shell itself is never a target: killing it
 * is closing the pane, which is a different button. SIGTERM first, so a server
 * that cleans up after itself can; SIGKILL after two seconds for one that
 * does not.
 */
export async function killPort(
  shellPid: number,
  pids: readonly number[],
  deps: { table?: () => Promise<ReadonlyMap<number, ProcessRow> | null>; look?: (timeout?: number) => Promise<ReadonlyMap<number, ProcIdentity> | null>; later?: KillLaterDeps } = {},
): Promise<number> {
  const read = deps.table ?? processTable
  // No table twice over: every pid is refused below, and the log says so.
  const table = (await read()) ?? (await read()) ?? new Map<number, ProcessRow>()
  // Each target's birth, read BEFORE it is signalled: the SIGKILL later goes
  // only to the process this was.
  const before = await (deps.look ?? processSnapshot)()
  const tree = new Set(descendantsOf(shellPid, table))
  const targeted: number[] = []
  for (const pid of pids) {
    if (pid === shellPid || !tree.has(pid)) {
      log.warn('kill-port-refused', { pid, shellPid, reason: pid === shellPid ? 'is the shell' : 'not in pane tree' })
      continue
    }
    if (signal(pid, 'SIGTERM')) targeted.push(pid)
  }
  if (targeted.length > 0) void killLater(targeted, before, deps.later)
  return targeted.length
}

export interface KillLaterDeps {
  look?: (timeout?: number) => Promise<ReadonlyMap<number, ProcIdentity> | null>
  kill?: (pid: number) => void
  wait?: (ms: number) => Promise<void>
}

/**
 * SIGKILL AFTER THE GRACE, BY IDENTITY. A pid stopped by SIGTERM can
 * be handed to another process within the grace, so each one is killed only if
 * a look taken just before the signal still finds it born when it was first
 * targeted. A birth unknown then or now names nothing: skipped. Returns the
 * pids killed.
 */
export async function killLater(
  pids: readonly number[],
  before: ReadonlyMap<number, ProcIdentity> | null,
  deps: KillLaterDeps = {},
): Promise<number[]> {
  const births = new Map(pids.map((pid) => [pid, before?.get(pid)?.birth ?? null] as const))
  await (deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(KILL_GRACE_MS)
  const look = deps.look ?? processSnapshot
  // Asked again when it fails: no look, and whatever ignored SIGTERM is left running.
  const now = (await look()) ?? (await look(SECOND_LOOK_MS))
  const kill = deps.kill ?? ((pid: number) => { signal(pid, 'SIGKILL') })
  const killed: number[] = []
  for (const [pid, birth] of births) {
    const cur = now?.get(pid)
    if (!cur) continue // Gone, or no look to vouch for it.
    if (typeof birth === 'number' && sameBirth(cur.birth, birth)) {
      kill(pid)
      killed.push(pid)
    } else {
      log.warn('kill-later-skipped', { pid, reason: typeof birth !== 'number' || cur.birth === null ? 'birth unknown' : 'pid reused' })
    }
  }
  return killed
}

/**
 * Everything under a shell, for closing the pane.
 *
 * `pty.kill()` hangs up the shell and nothing else; a dev server the agent put
 * in the background is reparented to launchd and keeps its port. So the tree is
 * read BEFORE the shell goes - afterwards there is no tree to read - and every
 * process in it gets SIGTERM, then SIGKILL for the ones still standing. The
 * caller kills the shell in between; ordering is theirs.
 *
 * Not Claude Code's own daemon, nor the background jobs under it
 * (core/ports isClaudeDaemon): they are not the pane's, whoever started it.
 */
export function killTree(
  shellPid: number,
  table: ReadonlyMap<number, ProcessRow>,
  deps: { look?: (timeout?: number) => ReadonlyMap<number, ProcIdentity> | null; later?: KillLaterDeps } = {},
): number[] {
  if (paneTree(shellPid, table).length === 0) return []
  // Their births, read before the SIGTERM, so the SIGKILL later reaches only them.
  const look = deps.look ?? processSnapshotSync
  const before = look() ?? look(SECOND_LOOK_MS)
  const pids = termTree(shellPid, table)
  if (pids.length > 0) void killLater(pids, before, deps.later)
  return pids
}

/** How long a process gets to stop on SIGTERM before SIGKILL. */
export const KILL_GRACE_MS = 2_000

/** What closing a pane stops: everything under its shell but Claude Code's daemon and what runs under that. */
const paneTree = (shellPid: number, table: ReadonlyMap<number, ProcessRow>): number[] => descendantsOf(shellPid, table, (pid) => isClaudeDaemon(table.get(pid)!.command))

/** SIGTERM to everything under a shell (paneTree), and the pids it went to. */
export function termTree(shellPid: number, table: ReadonlyMap<number, ProcessRow>): number[] {
  const pids = paneTree(shellPid, table)
  // Deepest first, so a supervisor does not respawn a child we just stopped.
  for (const pid of [...pids].reverse()) signal(pid, 'SIGTERM')
  return pids
}

/**
 * The same process still running? A pid can be reused, and SIGKILL to somebody
 * else's process is the one mistake here that cannot be taken back, so the command
 * line has to match what was signalled.
 */
export function survivors(
  signalled: ReadonlyMap<number, string>,
  table: ReadonlyMap<number, ProcessRow>,
): number[] {
  return [...signalled].filter(([pid, command]) => table.get(pid)?.command === command).map(([pid]) => pid)
}

/**
 * STOP WHAT WAS SIGNALLED, then return. For quit, which is about to exit: a timer set
 * for later never fires in a process that is gone, so a child that ignored SIGTERM
 * outlived the app, holding its port. Waits only as long as something is still
 * standing, and never past the grace period.
 */
export async function reapAfterTerm(
  signalled: ReadonlyMap<number, string>,
  deps: {
    table: () => Promise<ReadonlyMap<number, ProcessRow>>
    kill: (pid: number) => void
    sleep?: (ms: number) => Promise<void>
    now?: () => number
  },
  graceMs: number = KILL_GRACE_MS,
): Promise<number[]> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  if (signalled.size === 0) return []
  const deadline = now() + graceMs
  let left = survivors(signalled, await deps.table())
  while (left.length > 0 && now() < deadline) {
    await sleep(100)
    left = survivors(signalled, await deps.table())
  }
  for (const pid of left) deps.kill(pid)
  return left
}

export function signal(pid: number, sig: NodeJS.Signals): boolean {
  try {
    process.kill(pid, sig)
    return true
  } catch {
    return false // Already gone.
  }
}

// --- quit: signals by identity, not by number --------------------------------

/**
 * One process as a quit sees it: its parent, when it was born (epoch ms, null:
 * unreadable), its command; and, from a look that has them, its process group
 * and controlling terminal (null: none, `??`). Absent: the look did not say.
 */
export interface ProcIdentity {
  ppid: number
  birth: number | null
  command: string
  pgid?: number
  tty?: string | null
}

const LSTART = '(\\S+\\s+\\S+\\s+\\d+\\s+\\d+:\\d+:\\d+\\s+\\d+)'

/**
 * `ps -axo pid=,ppid=,pgid=,tty=,lstart=,command=` lines printed under PS_UTC (the
 * older `pid=,ppid=,lstart=,command=` shape still reads). lstart is five
 * fields: `Thu Dec 11 17:50:01 2026`.
 */
export function parseProcessSnapshot(lines: readonly string[]): Map<number, ProcIdentity> {
  const out = new Map<number, ProcIdentity>()
  const full = new RegExp(`^\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+${LSTART}(?:\\s+(.*))?$`)
  for (const line of lines) {
    const f = full.exec(line)
    if (f) {
      const birth = psStartMs(f[5]!)
      out.set(Number(f[1]), { ppid: Number(f[2]), birth, command: f[6] ?? '', pgid: Number(f[3]), tty: f[4] === '??' || f[4] === '-' ? null : f[4]! })
      continue
    }
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)(?:\s+(.*))?$/.exec(line)
    if (!m) {
      // A row whose start does not read: still a process, with no birth to vouch for it.
      const bare = /^\s*(\d+)\s+(\d+)(?:\s+(.*))?$/.exec(line)
      if (bare) out.set(Number(bare[1]), { ppid: Number(bare[2]), birth: null, command: bare[3] ?? '' })
      continue
    }
    const birth = psStartMs(m[3]!)
    out.set(Number(m[1]), { ppid: Number(m[2]), birth, command: m[4] ?? '' })
  }
  return out
}

/**
 * NO COMMAND LINES: nothing that stops a process reads one, and fetching them
 * for every process is most of what a look costs. At a load of 560 with 1,900
 * processes, a look took 0.6 to 2.8 s with them and 0.3 to 1 s without.
 */
const LOOK = 'pid=,ppid=,pgid=,tty=,lstart='
/** Every process, or only `pids`: a fraction of the time again. harNES's own is always asked for, so an answer is never empty. */
const lookArgs = (pids?: readonly number[], columns = LOOK): string[] =>
  pids ? ['-o', columns, '-p', [process.pid, ...pids].join(',')] : ['-axo', columns]

/** Null unless it names harNES itself: a cut or failed listing vouches for nothing. */
function lookIn(stdout: string): Map<number, ProcIdentity> | null {
  const snap = parseProcessSnapshot(stdout.split('\n'))
  return snap.has(process.pid) ? snap : null
}

/** Every process (or `only` these) with its birth, BLOCKING (quit only). Null: could not look - which vouches for nothing. */
export function processSnapshotSync(timeout = 1_500, only?: readonly number[], columns = LOOK): Map<number, ProcIdentity> | null {
  const opts = { encoding: 'utf8' as const, timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...PS_UTC }, stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'] }
  try {
    return lookIn(execFileSync(PS, lookArgs(only, columns), opts))
  } catch (err) {
    // ps exits 1 when one of the pids asked for is gone; what it printed still stands.
    const e = err as { status?: unknown; stdout?: unknown }
    return only && e.status === 1 && typeof e.stdout === 'string' ? lookIn(e.stdout) : null
  }
}

/**
 * WHICH OF THESE ARE CLAUDE CODE'S DAEMON, for a quit, whose looks read no command lines. The shared list
 * (main/liveness) mostly knows them already, by pid and birth; `ps` is asked only about the ones it does not, with their
 * births again. One it saw in its first seconds is asked about too: it may not have become its program yet. `unsure`:
 * those no look could tell.
 */
export function claudeDaemons(
  asked: ReadonlyArray<{ pid: number; birth: number | null }>,
  known: { wall: number; rows: ReadonlyMap<number, { birth: number | null; command: string }> } | null = procSnapshots.latest(),
  look: (pids: readonly number[]) => ReadonlyMap<number, ProcIdentity> | null = (pids) => processSnapshotSync(1_000, pids, `${LOOK},command=`),
): { daemons: number[]; unsure: number[] } {
  const daemons: number[] = []
  const rest: Array<{ pid: number; birth: number | null }> = []
  for (const p of asked) {
    const row = known?.rows.get(p.pid)
    if (row && sameBirth(row.birth, p.birth) && known!.wall - row.birth! >= 3_000) {
      if (isClaudeDaemon(row.command)) daemons.push(p.pid)
    } else rest.push(p)
  }
  if (rest.length === 0) return { daemons, unsure: [] }
  const got = look(rest.map((p) => p.pid))
  if (!got) return { daemons, unsure: rest.map((p) => p.pid) }
  for (const p of rest) {
    const cur = got.get(p.pid)
    if (cur && sameBirth(cur.birth, p.birth) && isClaudeDaemon(cur.command)) daemons.push(p.pid)
  }
  return { daemons, unsure: [] }
}

/** processSnapshotSync, async, for the reap. */
export function processSnapshot(timeout = 1_500): Promise<Map<number, ProcIdentity> | null> {
  return new Promise((resolve) => {
    try {
      execFile(PS, lookArgs(), { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, ...PS_UTC } }, (err, stdout) => resolve(err ? null : lookIn(String(stdout))))
    } catch {
      resolve(null)
    }
  })
}

/** Two births for the same process: both known, within the second `lstart` keeps. */
export function sameBirth(a: number | null | undefined, b: number | null | undefined): boolean {
  return typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) < 1_000
}

export interface TargetPlan {
  /** Deepest first; the root (SIGHUP) last. birth null: in the tree now, but no birth to name it by. */
  send: Array<{ pid: number; birth: number | null; root: boolean }>
  refused: Array<{ pid: number; why: string }>
}

/**
 * WHAT A PANE'S TREE MAY BE SIGNALLED, from a look taken immediately before.
 * `expected`: the pids sampled earlier with their births. A pid sampled with a
 * birth is signalled only while that birth still holds (reparented or not: the
 * pid and birth name the process). Any other pid (a child forked since, or one
 * whose birth did not read) only while it is under the root NOW, with the
 * root's birth unchanged. Nothing else is ever signalled. `leave`: Claude
 * Code's daemon (claudeDaemons), left out with everything under it.
 */
export function planSignals(root: number, expected: ReadonlyMap<number, number | null>, now: ReadonlyMap<number, ProcIdentity>, leave?: (pid: number) => boolean): TargetPlan {
  const plan: TargetPlan = { send: [], refused: [] }
  const r = now.get(root)
  const rootBirth = expected.get(root)
  // The root only by its sampled birth: with none, its pid alone names nothing (the pty's hang-up still reaches it).
  const rootOk = !!r && typeof rootBirth === 'number' && sameBirth(r.birth, rootBirth)
  if (r && !rootOk) plan.refused.push({ pid: root, why: typeof rootBirth === 'number' ? 'root birth changed' : 'root birth unknown' })
  const tree = rootOk ? descendantsOf(root, now, leave) : []
  const inTree = new Set(tree)
  // Deepest first: the tree walk is deepest last; sampled pids no longer under it go first.
  const order = [...[...expected.keys()].filter((p) => p !== root && !inTree.has(p)), ...[...tree].reverse()]
  const seen = new Set<number>()
  for (const pid of order) {
    if (seen.has(pid)) continue
    seen.add(pid)
    const cur = now.get(pid)
    if (!cur) continue // Gone already.
    const was = expected.get(pid)
    if (typeof was === 'number') {
      if (sameBirth(cur.birth, was)) plan.send.push({ pid, birth: cur.birth, root: false })
      else plan.refused.push({ pid, why: cur.birth === null ? 'birth unreadable' : 'birth changed' })
      continue
    }
    if (inTree.has(pid)) plan.send.push({ pid, birth: cur.birth, root: false })
    else plan.refused.push({ pid, why: 'not under the pane now' })
  }
  if (rootOk) plan.send.push({ pid: root, birth: r!.birth, root: true })
  return plan
}

/** One pane's teardown outcome, by its root process. */
export interface TreeVerdict {
  root: number
  rootBirth: number | null
  /** gone: every process looked up is verified gone. alive: one is still there. unverified: one cannot be vouched for either way. */
  verdict: 'gone' | 'alive' | 'unverified'
  /** The pids that kept it from `gone`. */
  held: number[]
}

/**
 * IS THE TREE GONE? Each process ever seen in it, by pid and birth: gone when
 * absent from the look, or its pid now holds a process born at another time.
 * One whose birth was never known and whose pid is still there cannot be told
 * apart from a survivor: UNVERIFIED, never counted gone.
 */
export function treeVerdict(root: number, members: ReadonlyMap<number, number | null>, look: ReadonlyMap<number, ProcIdentity>): TreeVerdict {
  const alive: number[] = []
  const unknown: number[] = []
  for (const [pid, birth] of members) {
    const cur = look.get(pid)
    if (!cur) continue
    if (birth === null || cur.birth === null) unknown.push(pid)
    else if (sameBirth(cur.birth, birth)) alive.push(pid)
  }
  const rootBirth = members.get(root) ?? null
  if (alive.length) return { root, rootBirth, verdict: 'alive', held: alive }
  if (unknown.length) return { root, rootBirth, verdict: 'unverified', held: unknown }
  return { root, rootBirth, verdict: 'gone', held: [] }
}

/** A root's birth in a look falls at its launch: `lstart` keeps whole seconds, the stamp is taken just after the fork. */
export function bornAtLaunch(birth: number | null | undefined, spawnedAt: number): boolean {
  return typeof birth === 'number' && birth >= spawnedAt - 2_000 && birth <= spawnedAt + 1_000
}

/**
 * CONTAINMENT: the processes in a look that are in a pane's process group or
 * on its terminal (the session's mark on macOS, whose `ps` gives no session
 * id). A child forked and reparented between two looks is not under the root
 * any more, but it is still here. Null: the look does not say (no pgid), so
 * nothing about the pane's group can be vouched for.
 */
export function inGroup(group: { pgid: number; tty: string | null }, look: ReadonlyMap<number, ProcIdentity>): number[] | null {
  const out: number[] = []
  for (const [pid, p] of look) {
    if (p.pgid === undefined) return null
    if (p.pgid === group.pgid || (group.tty !== null && p.tty === group.tty)) out.push(pid)
  }
  return out
}

/** The whole quit's teardown is held to this, whatever the machine's load. */
export const QUIT_BUDGET_MS = 12_000
/** A look that did not answer in its usual time gets this long, once. */
const SECOND_LOOK_MS = 4_000

export interface QuitTeardownDeps {
  /** Pane id to its process (the pty's). */
  roots: ReadonlyMap<string, number>
  /**
   * Pane id to when its process was started (main/pty ptyIdentity): the
   * root's identity from launch. A root whose birth in the look does not fall
   * at its launch is not the pane's process any more: nothing is signalled by
   * its pid or under it. Absent for a pane: the look's birth is taken.
   */
  launched?: ReadonlyMap<string, number>
  /** A blocking look; `timeout` when it should get longer than usual, `only` for just these pids (far quicker). */
  snapshotSync(timeout?: number, only?: readonly number[]): Map<number, ProcIdentity> | null
  snapshot(): Promise<Map<number, ProcIdentity> | null>
  /** Which of these are Claude Code's daemon (claudeDaemons): never signalled, nor anything under it. Absent: none. */
  daemons?(asked: ReadonlyArray<{ pid: number; birth: number | null }>): { daemons: readonly number[]; unsure: readonly number[] }
  /** Pending record writes to finish; raced with what is left of the budget (at most a second). */
  drain(): Promise<unknown>
  /** BEFORE ANY SIGNAL: the teardown, its attempts at work and what it means to signal; saved at once. */
  record(at: number, rootProcs: ReadonlyMap<string, { pid: number; birth: number }>, intended: Array<{ pid: number; birth: number }>): void
  send(pid: number, sig: NodeJS.Signals): boolean
  /**
   * Let go of every pane's pty WITHOUT a signal of its own (main/pty
   * releaseAll): node-pty's kill() is a bare SIGHUP to a pid number, which
   * would reach a root `planSignals` refused.
   */
  releaseAll(): void
  /** The signals delivered, each with its own time, the reap's SIGKILLs too; saved at once (called again after the reap). */
  delivered(at: number, list: Array<{ pid: number; birth: number; at: number }>): void
  /** After the reap: the roots verified gone, and the ones that cannot be vouched for; saved at once. */
  gone(at: number, gone: Array<{ pid: number; birth: number }>, unverified: Array<{ pid: number; root: number }>): void
  now(): number
  /** A clock for measuring with, which nobody can set. Absent: `now`. */
  elapsed?(): number
  sleep(ms: number): Promise<void>
  warn(msg: string, ctx: Record<string, unknown>): void
}

/**
 * THE QUIT'S TEARDOWN (2026-12-11 review, finding 3). Each step looks again
 * right before it acts: the record is taken from a look after the drain, and
 * the signals from another taken just before they go; the reap kills only a
 * pid whose birth still matches, from the look just before; the gone verdict
 * refuses `gone` while any process in a tree is unverified. Held to `budget`:
 * the drain and the reap give up their wait when it runs short, and a look
 * that fails vouches for nothing rather than holding the quit.
 */
export async function quitTeardown(deps: QuitTeardownDeps, budget = QUIT_BUDGET_MS, graceMs = KILL_GRACE_MS): Promise<{ timedOut: boolean; verdicts: TreeVerdict[] }> {
  // MEASURED on a clock that cannot be set; `now` is for what is recorded.
  const elapsed = deps.elapsed ?? deps.now
  const start = elapsed()
  const left = () => budget - (elapsed() - start)
  const race = async (p: Promise<unknown>, ms: number): Promise<boolean> => {
    let t: ReturnType<typeof setTimeout> | null = null
    const ok = await Promise.race([p.then(() => true, () => true), new Promise<boolean>((r) => { t = setTimeout(() => r(false), Math.max(0, ms)) })])
    if (t) clearTimeout(t)
    return ok
  }
  /**
   * A LOOK, AND ONE MORE WITH LONGER. On an overloaded Mac `ps`
   * can miss its 1.5 s, and a quit that gives up on the first look signals
   * nothing and cannot say what it stopped. The second asks only about `known`
   * when the step can use that (it misses only what was forked since). Only
   * within the budget; what still fails is in the log by step.
   */
  const lookNow = (step: string, known?: readonly number[]): Map<number, ProcIdentity> | null => {
    const got = deps.snapshotSync(Math.min(1_500, Math.max(200, left()))) ?? (left() > 500 ? deps.snapshotSync(Math.min(SECOND_LOOK_MS, left()), known) : null)
    if (!got) deps.warn('shutdown-look-failed', { step })
    return got
  }
  /**
   * CLAUDE CODE'S DAEMON IS NOT THE PANE'S, and nor is a job under it, or what a job started. Only a process with
   * no terminal and a group of its own can be it (as Claude Code starts it), and each is asked about once. One that could not be
   * told is stopped, as every process of a pane was.
   */
  const told = new Map<string, boolean>()
  const under = (root: number, look: ReadonlyMap<number, ProcIdentity>): number[] => {
    const id = (pid: number) => `${pid}|${look.get(pid)?.birth ?? ''}`
    const all = descendantsOf(root, look)
    if (!deps.daemons) return all
    const ask = all.filter((pid) => { const p = look.get(pid)!; return !p.tty && (p.pgid === undefined || p.pgid === pid) && !told.has(id(pid)) })
    if (ask.length > 0) {
      const got = deps.daemons(ask.map((pid) => ({ pid, birth: look.get(pid)!.birth })))
      if (got.unsure.length) deps.warn('shutdown-look-failed', { step: 'daemon', pids: got.unsure.slice(0, 8) })
      for (const pid of ask) told.set(id(pid), got.daemons.includes(pid))
    }
    return descendantsOf(root, look, (pid) => told.get(id(pid)) === true)
  }
  const drained = await race(deps.drain(), Math.min(1_000, left()))
  // THE RECORD: from a look taken now, after the drain.
  const first = lookNow('record')
  const members = new Map<number, Map<number, number | null>>()
  const groups = new Map<number, { pgid: number; tty: string | null } | null>()
  const rootProcs = new Map<string, { pid: number; birth: number }>()
  for (const [paneId, root] of deps.roots) {
    const m = new Map<number, number | null>()
    const launchedAt = deps.launched?.get(paneId)
    // NOT THE PROCESS IT LAUNCHED: the pid now names another process. Nothing
    // of it is the pane's; its pty is only let go (releaseAll).
    if (first?.has(root) && launchedAt !== undefined && !bornAtLaunch(first.get(root)!.birth, launchedAt)) {
      deps.warn('shutdown-root-not-ours', { pid: root, pane: paneId })
      members.set(root, m)
      continue
    }
    if (first?.has(root)) {
      const r = first.get(root)!
      groups.set(root, r.pgid !== undefined ? { pgid: r.pgid, tty: r.tty ?? null } : null)
      m.set(root, first.get(root)!.birth)
      for (const pid of under(root, first)) m.set(pid, first.get(pid)!.birth)
      const b = first.get(root)!.birth
      if (b !== null) rootProcs.set(paneId, { pid: root, birth: b })
    }
    members.set(root, m)
  }
  const at = deps.now()
  const intended = [...members.values()].flatMap((m) => [...m].filter(([, b]) => b !== null).map(([pid, birth]) => ({ pid, birth: birth! })))
  deps.record(at, rootProcs, intended)
  // THE SIGNALS: each pid checked against a look taken immediately before.
  const delivered: Array<{ pid: number; birth: number; at: number }> = []
  const signalled = new Map<number, number | null>()
  const before = left() > 500 ? lookNow('signal', [...members.values()].flatMap((m) => [...m.keys()])) : null
  if (before) {
    for (const root of deps.roots.values()) {
      const m = members.get(root)!
      const ours = new Set(under(root, before))
      const plan = planSignals(root, m, before, (pid) => !ours.has(pid))
      for (const r of plan.refused) deps.warn('shutdown-signal-refused', { pid: r.pid, root, why: r.why })
      for (const t of plan.send) {
        if (!m.has(t.pid)) m.set(t.pid, t.birth)
        if (!deps.send(t.pid, t.root ? 'SIGHUP' : 'SIGTERM')) continue
        const sentAt = deps.now()
        signalled.set(t.pid, t.birth)
        if (t.birth !== null) delivered.push({ pid: t.pid, birth: t.birth, at: sentAt })
      }
    }
  } else if (left() <= 500) {
    deps.warn('shutdown-look-failed', { step: 'signal' })
  }
  deps.releaseAll()
  deps.delivered(at, delivered)
  // THE REAP: whatever is still the same process after the grace gets SIGKILL.
  const grace = Math.max(0, Math.min(graceMs, left() - 1_500))
  const reapDeadline = elapsed() + grace
  let look = null as Map<number, ProcIdentity> | null
  const standing = (): number[] => [...signalled].filter(([pid, birth]) => birth !== null && sameBirth(look?.get(pid)?.birth, birth)).map(([pid]) => pid)
  if (signalled.size > 0) {
    for (;;) {
      const remain = reapDeadline - elapsed()
      let got = null as Map<number, ProcIdentity> | null
      // A missed grace poll can still fall back to the blocking look below.
      await race(deps.snapshot().then((s) => { got = s }), Math.max(200, remain))
      look = got
      // Children forked since the signal, under one still standing: theirs too.
      if (look) {
        for (const pid of standing()) {
          for (const kid of under(pid, look)) {
            if (signalled.has(kid)) continue
            const b = look.get(kid)!.birth
            signalled.set(kid, b)
            for (const m of members.values()) if (m.has(pid)) m.set(kid, b)
          }
        }
      }
      if ((look && standing().length === 0) || elapsed() >= reapDeadline) break
      await deps.sleep(100)
    }
    // THE KILL'S OWN LOOK, taken immediately before it (round 5 gate): the loop's
    // last async look is raced against what is left of the grace, often 200 ms,
    // and under load `ps` misses that, which left every SIGTERM-ignoring child
    // alive (smoke, load 57). A blocking look, bounded like the others, decides.
    // ITS RESULT STANDS EVEN WHEN IT FAILED: an older successful
    // look cannot plan a SIGKILL, its pids may have been reused since.
    if (!look || standing().length > 0) {
      look = lookNow('kill', [...signalled.keys()])
    }
    // From that look: a pid whose birth no longer matches, or a failed look, kills nothing.
    // EVERY DELIVERY IS RECORDED, the reap's SIGKILLs too.
    let killed = false
    if (look) {
      for (const pid of standing()) {
        const birth = signalled.get(pid)!
        if (!deps.send(pid, 'SIGKILL')) continue
        killed = true
        delivered.push({ pid, birth: birth!, at: deps.now() })
      }
    }
    if (killed) deps.delivered(at, delivered)
  }
  // VERIFIED GONE: a look after all of it, per tree.
  const verdicts: TreeVerdict[] = []
  const last = left() > 0 ? lookNow('gone') : null
  if (last) {
    const gone: Array<{ pid: number; birth: number }> = []
    const unverified: Array<{ pid: number; root: number }> = []
    for (const [root, m] of members) {
      if (m.size === 0) continue
      let v = treeVerdict(root, m, last)
      // GONE ONLY WITH CONTAINMENT EVIDENCE: nothing left in the
      // pane's process group or on its terminal. A look that cannot say, or a
      // root whose group was never read, vouches for nothing.
      if (v.verdict === 'gone') {
        const g = groups.get(root) ?? null
        const left = g ? inGroup(g, last) : null
        if (left === null) v = { ...v, verdict: 'unverified', held: [root] }
        else if (left.length) v = { ...v, verdict: 'alive', held: left }
      }
      verdicts.push(v)
      if (v.verdict === 'gone' && v.rootBirth !== null) gone.push({ pid: root, birth: v.rootBirth })
      if (v.verdict === 'unverified') for (const pid of v.held) unverified.push({ pid, root })
    }
    deps.gone(at, gone, unverified)
  } else if (left() <= 0) {
    deps.warn('shutdown-look-failed', { step: 'gone' })
  }
  return { timedOut: !drained || left() <= 0, verdicts }
}

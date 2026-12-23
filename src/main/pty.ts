/**
 * PTY ownership.
 *
 * Every defence in this file is here because its absence crashed or hung an earlier tool:
 *
 *  - node-pty callbacks fire from a NATIVE thread. A synchronous throw inside one is
 *    not a caught exception, it is SIGABRT. Every callback body is try/caught.
 *  - A pane can be respawned while its old PTY's read thread is still draining, so
 *    every callback is identity-guarded and does nothing if it is not the current PTY.
 *  - The map entry is deleted BEFORE kill(), so a late onExit cannot resurrect it.
 *  - PATH comes from a real INTERACTIVE login shell; GUI-launched Electron
 *    otherwise has a nearly empty PATH and `claude` is not on it. See main/shellPath.
 */

import { START_COLS, START_ROWS } from '@core/stage'
import { composerDraft, pressesReturn } from '@core/status'
import { steadyNow } from '@core/steadyClock'
import * as pty from 'node-pty'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { OutputBuffer, EchoTracker } from '@core/outputBuffer'
import { buildSpawnEnv, wouldDisableTranscript } from '@core/env'
import { cwdsFromLsof, listingLines } from '@core/foreground'
import { PS_UTC, psStartMs } from '@core/procStart'
import { boundedListing } from './listing'
import { log } from './log'
import { procHealth } from './procHealth'
import { loginShellPath } from './shellPath'

export interface PtyHandle {
  id: string
  proc: pty.IPty
  buffer: OutputBuffer
  echo: EchoTracker
  /** Bumped on every respawn; callbacks compare against it to know they are stale. */
  generation: number
  cwd: string
  configDir: string | null
  disposed: boolean
  /** When a key or a paste last went in, from anyone. */
  wroteAt?: number
  /** Bytes this PTY has produced. Zero for longer than a breath means it is deaf. */
  bytes: number
  /**
   * Replaced ON PURPOSE, by the silence watchdog. The exit that follows is one
   * we caused, so it must not reach the caller's exit handler - that handler
   * closes the pane, which is the opposite of what a repair is for.
   */
  superseded: boolean
  /** When its process was started (epoch ms, just after the fork): its identity at launch, for the quit. */
  spawnedAt: number
}

export interface SpawnOptions {
  id: string
  cwd: string
  configDir?: string | null
  cols?: number
  rows?: number
  /** Command to run. Defaults to the Claude CLI. */
  command?: string
  args?: string[]
  env?: Record<string, string | undefined>
}

export type DataListener = (id: string, chunk: string, isEcho: boolean) => void
export type ExitListener = (id: string, code: number, signal?: number) => void

/** Terminals live in a module-level map, never in React state. */
const ptys = new Map<string, PtyHandle>()
let generationCounter = 0

/**
 * How many descriptors this process holds right now.
 *
 * /dev/fd IS the process's own fd table on macOS, so this is the real number
 * rather than an estimate - and reading it opens one descriptor of its own,
 * which is why the count is taken as-is and not corrected: being one out does
 * not change what the number is for.
 */
function openFdCount(): number | null {
  try {
    return fs.readdirSync('/dev/fd').length
  } catch {
    return null
  }
}

/**
 * How long a new PTY may say nothing before it is presumed deaf.
 *
 * THE DEAF PANE. Observed on a real board: node-pty forks a perfectly healthy
 * shell - it reaches its prompt and writes 264 bytes into the tty - and the
 * READ side never registers, so not one of those bytes is ever collected. The
 * pane opens onto a black rectangle, no error, no exit, nothing in the log. On
 * a board of sixteen, eight had died this way.
 *
 * The cause is still open: it is not the descriptor limit (a million here), and
 * twenty panes spawned in a lab with watchers and subprocess churn all spoke
 * inside 560ms. What IS known is that the condition is intermittent - panes born
 * seconds apart, same directory, same shell, one deaf and one fine - which is
 * what makes a retry worth having rather than a fatal error worth reporting.
 *
 * Six seconds is many times the observed first-byte time (90-560ms in the lab)
 * and still short enough to read as a slow open rather than a broken button.
 * Everything harNES spawns announces itself: a login shell prints a prompt, an
 * agent paints its interface. Silence this long is not a quiet pane, it is a
 * pane nobody is listening to.
 */
const SILENT_MS = 6_000

export async function spawnPty(
  opts: SpawnOptions,
  onData: DataListener,
  onExit: ExitListener,
  attempt = 0,
): Promise<PtyHandle> {
  // Replacing an existing pane: tear the old one down first, completely.
  killPty(opts.id)

  const path = await loginShellPath()
  const env = buildSpawnEnv(
    { ...(opts.env ?? process.env) },
    { configDir: opts.configDir ?? null, extra: { PATH: path, TERM: 'xterm-256color' } },
  )

  // Assertion, not decoration: a leaked identity here silently blinds the whole rail.
  if (wouldDisableTranscript(env)) {
    throw new Error(`refusing to spawn ${opts.id}: environment would disable transcript saving`)
  }

  const generation = ++generationCounter
  const proc = pty.spawn(opts.command ?? 'claude', opts.args ?? [], {
    name: 'xterm-256color',
    cols: opts.cols ?? START_COLS,
    rows: opts.rows ?? START_ROWS,
    cwd: opts.cwd,
    env: env as Record<string, string>,
  })

  const handle: PtyHandle = {
    id: opts.id,
    proc,
    buffer: new OutputBuffer(),
    echo: new EchoTracker(),
    generation,
    cwd: opts.cwd,
    configDir: opts.configDir ?? null,
    disposed: false,
    bytes: 0,
    superseded: false,
    spawnedAt: Date.now(),
  }
  ptys.set(opts.id, handle)

  /**
   * WHAT THIS PANE COST IN DESCRIPTORS, recorded on every spawn.
   *
   * The eight-pane ceiling (see raiseFdLimit in main) failed silently: at the
   * limit node-pty still forks a live shell and only its READ side fails to
   * register, so the pane looks opened and is deaf. Nothing in the log said the
   * app was near a wall. This is the number that would have said it, and it
   * costs one directory read per pane launch.
   */
  log.info('pty-spawned', { pane: opts.id, pid: proc.pid, ptys: ptys.size, fds: openFdCount() })

  proc.onData((chunk) => {
    // Native thread: a throw here is SIGABRT, not an exception.
    try {
      const current = ptys.get(opts.id)
      // Identity guard: this callback may belong to a PTY we already replaced.
      if (!current || current.generation !== generation || current.disposed) return
      const isEcho = current.echo.isEcho(chunk, steadyNow())
      current.bytes += chunk.length
      current.buffer.push(chunk)
      // WHAT THE AGENT ACTUALLY SENT, one line per chunk at debug only. The
      // status is computed from chunk TIMING, so when a pane's word is wrong
      // with nothing happening in it, this is the line that says which bytes
      // earned it. Control sequences are stripped so the line stays readable.
      if (log.level === 'debug') log.debug('pty-chunk', { pane: opts.id, bytes: chunk.length, echo: isEcho, text: visibleText(chunk, 80) })
      onData(opts.id, chunk, isEcho)
    } catch (err) {
      // Still swallowed - a throw here is SIGABRT, not an exception. But silence
      // was the other half of the bug: this fires per read, so it is suppressed
      // to one line per minute rather than one per chunk.
      log.once('error', `pty-ondata:${opts.id}`, 'pty-ondata-threw', { pane: opts.id, err })
    }
  })

  proc.onExit(({ exitCode, signal }) => {
    try {
      const current = ptys.get(opts.id)
      if (current && current.generation === generation) {
        current.disposed = true
        ptys.delete(opts.id)
      }
      // An exit WE caused, to replace a deaf PTY. The pane is staying; only the
      // process under it changed, and telling the caller it exited would close
      // the pane the retry just repaired.
      if (handle.superseded) return
      onExit(opts.id, exitCode, signal)
    } catch (err) {
      log.error('pty-onexit-threw', { pane: opts.id, err })
    }
  })

  /**
   * THE SILENCE WATCHDOG. One retry, then it stops and says so.
   *
   * Retrying more than once would be guessing at a cause we do not have: if a
   * second PTY is deaf too, the condition is not the transient one this is for,
   * and a pane that respawns for ever is worse than a pane that is honestly
   * broken in the log.
   */
  if (attempt === 0) {
    const timer = setTimeout(() => {
      const current = ptys.get(opts.id)
      // Gone, replaced, or talking: nothing to repair.
      if (!current || current.generation !== generation || current.disposed) return
      if (current.bytes > 0) return
      log.error('pty-silent', {
        pane: opts.id,
        pid: proc.pid,
        command: opts.command ?? 'claude',
        ms: SILENT_MS,
        ptys: ptys.size,
        fds: openFdCount(),
        action: 'respawning once',
      })
      current.superseded = true
      void spawnPty(opts, onData, onExit, attempt + 1).then((next) => {
        setTimeout(() => {
          // The retry is held to the same standard as the original.
          if (ptys.get(opts.id) === next && !next.disposed && next.bytes === 0) {
            log.error('pty-silent-after-retry', {
              pane: opts.id,
              pid: next.proc.pid,
              ptys: ptys.size,
              fds: openFdCount(),
            })
          }
        }, SILENT_MS)
      })
    }, SILENT_MS)
    // Never a reason to hold the process open on its own.
    timer.unref?.()
  }

  return handle
}

/** The PTY's own process id, or null when the pane has none. */
export function ptyPid(id: string): number | null {
  const handle = ptys.get(id)
  return handle && !handle.disposed ? handle.proc.pid : null
}

/** A pane's process as it was launched: its pid and when it was started. The quit signals only that process. */
export function ptyIdentity(id: string): { pid: number; spawnedAt: number } | null {
  const handle = ptys.get(id)
  return handle && !handle.disposed ? { pid: handle.proc.pid, spawnedAt: handle.spawnedAt } : null
}

/**
 * The command lines running in the FOREGROUND of each pane's terminal.
 *
 * node-pty offers `.process` for this and it does not answer the question on
 * macOS: it reports the name of the process we spawned - always the shell -
 * rather than whichever program currently owns the terminal. Verified against a
 * live PTY before this was written, because the getter looks exactly like the
 * right answer.
 *
 * So the terminal itself is asked, the way a terminal is asked: `tpgid` is the
 * foreground process group of a process's controlling terminal, and the group's
 * members are what is running in front of you.
 *
 * TWO CALLS, whatever the number of panes. This runs on a timer, and one `ps`
 * per pane per second is a process spawn per pane per second for a number that
 * changes a handful of times an hour.
 *
 * NULL WHEN EITHER LISTING FAILED, which is different from an empty map. Empty
 * means nothing is running in front of these terminals. Null means we could not
 * find out, and the caller must leave every pane as it was.
 */
export async function foregroundCommands(pids: number[]): Promise<Map<number, string[]> | null> {
  const out = new Map<number, string[]>()
  const wanted = pids.filter((p) => Number.isInteger(p) && p > 0)
  if (wanted.length === 0) return out

  const groups = await ps(['-o', 'pid=,tpgid=', '-p', wanted.join(',')])
  if (groups === null) return null
  const tpgidOf = new Map<number, number>()
  for (const line of groups) {
    const [pid, tpgid] = line.trim().split(/\s+/).map(Number)
    // -1 is "no foreground group", which a terminal in an odd state can report.
    if (Number.isInteger(pid) && Number.isInteger(tpgid) && tpgid! > 0) {
      tpgidOf.set(pid!, tpgid!)
    }
  }
  if (tpgidOf.size === 0) return out

  const byGroup = new Map<number, string[]>()
  const unique = [...new Set(tpgidOf.values())]
  const members = await ps(['-o', 'pgid=,command=', '-g', unique.join(',')])
  if (members === null) return null
  for (const line of members) {
    const trimmed = line.trim()
    const cut = trimmed.indexOf(' ')
    if (cut < 0) continue
    const pgid = Number(trimmed.slice(0, cut))
    if (!Number.isInteger(pgid)) continue
    const list = byGroup.get(pgid) ?? []
    list.push(trimmed.slice(cut + 1))
    byGroup.set(pgid, list)
  }

  for (const [pid, tpgid] of tpgidOf) out.set(pid, byGroup.get(tpgid) ?? [])
  return out
}

/**
 * Every process's parent, in one `ps`: which Claude process runs inside which
 * pane's terminal (main/claudePidFiles). Null when the listing failed.
 */
export async function processParents(): Promise<Map<number, number> | null> {
  const lines = await ps(['-A', '-o', 'pid=,ppid='])
  procHealth.note('panes', lines !== null)
  if (lines === null) return null
  const out = new Map<number, number>()
  for (const line of lines) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (Number.isInteger(pid) && Number.isInteger(ppid)) out.set(pid!, ppid!)
  }
  return out
}

/**
 * When each of these processes started, as `ps -o lstart` prints it in the C
 * locale, IN UTC: "Fri Dec 11 16:14:38 2026". Claude Code writes the same string
 * into its session record as `procStart`, so a record whose pid now belongs to a
 * different process is told apart (core/binding verifySessionRecord). Null when
 * the listing failed; a pid that is gone is simply absent.
 */
export function processStarts(pids: number[]): Promise<Map<number, string> | null> {
  return startTexts(pids, PS_UTC)
}

/** When each of these processes started, as epoch ms: the same number whatever zone the Mac is in. As
 * processStarts otherwise, and a pid that is running with a start that does not read keeps its place, null. */
export async function processBirths(pids: number[]): Promise<Map<number, number | null> | null> {
  const texts = await startTexts(pids, PS_UTC)
  if (texts === null) return null
  return new Map([...texts].map(([pid, t]) => [pid, psStartMs(t)]))
}

async function startTexts(pids: number[], env: Record<string, string>): Promise<Map<number, string> | null> {
  const wanted = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))]
  if (wanted.length === 0) return new Map()
  const lines = await new Promise<string[] | null>((resolve) => {
    try {
      execFile('/bin/ps', ['-o', 'pid=,lstart=', '-p', wanted.join(',')], { timeout: 2_000, env: { ...process.env, ...env } }, (err, stdout) => {
        // ps exits 1 when one of the pids is gone; what it printed still stands.
        if (err && !stdout) return resolve((err as { code?: unknown }).code === 1 ? [] : null)
        resolve(String(stdout).split('\n').filter(Boolean))
      })
    } catch {
      resolve(null)
    }
  })
  if (lines === null) return null
  const out = new Map<number, string>()
  for (const line of lines) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line)
    if (m) out.set(Number(m[1]), m[2]!.replace(/\s+/g, ' '))
  }
  return out
}

/**
 * Where each terminal is standing right now.
 *
 * A shell pane's directory is not the directory it was opened in - `cd` moves
 * it, and an agent started after a `cd` runs in the new one. `lsof` is asked
 * because there is no portable API for another process's cwd, and it is asked
 * ONCE for every pane rather than once per pane, for the same reason the
 * foreground scan is: this runs on a timer.
 *
 * Never throws. An unreadable answer is an empty map, and the caller keeps the
 * directory it already had.
 */
export async function shellCwds(pids: number[]): Promise<Map<number, string>> {
  const wanted = pids.filter((p) => Number.isInteger(p) && p > 0)
  if (wanted.length === 0) return new Map()
  return cwdsFromLsof((await lsof(['-a', '-d', 'cwd', '-Fpn', '-p', wanted.join(',')])) ?? [])
}

/**
 * One `lsof`, never throwing. Same contract as `ps` below.
 *
 * ALWAYS `-b -w`. Without -b, lsof stats every mounted volume and can block in
 * the kernel on one that is slow to answer (an external disk spinning up, a
 * Time Machine volume mid-backup). Measured on a real machine: 27s and then more
 * than 60s, against 0.14s with -b, and the same answer. The timeout does not
 * rescue it either: it kills lsof but not the child lsof forked, so a stuck
 * lsof every second stacked up into dozens of blocked processes and a frozen
 * machine. -w only silences the warnings -b causes.
 */
function lsof(args: string[]): Promise<string[] | null> {
  return boundedListing('/usr/sbin/lsof', ['-b', '-w', ...args], { kind: 'terminal-folders', limitMs: 2_000 })
}

/**
 * One `ps`, never throwing. Null means there was no listing (timed out, killed,
 * or not spawned), not that nothing matched. See core listingLines.
 */
function ps(args: string[]): Promise<string[] | null> {
  return listing('/bin/ps', args)
}

function listing(cmd: string, args: string[]): Promise<string[] | null> {
  return new Promise<string[] | null>((resolve) => {
    try {
      execFile(cmd, args, { timeout: 2_000 }, (err, stdout) => resolve(listingLines(err, stdout)))
    } catch {
      resolve(null)
    }
  })
}

/** Whether the terminal took it. */
export function writePty(id: string, data: string): boolean {
  const handle = ptys.get(id)
  if (!handle || handle.disposed) return false
  try {
    handle.echo.onInput(data, steadyNow())
    handle.proc.write(data)
    // What the terminal says by itself (focus, the mouse, an answer to the agent) puts nothing in a box.
    if (pressesReturn(data) || data === '\u0003' || composerDraft(data, null, 1) !== null) handle.wroteAt = steadyNow()
    return true
  } catch (err) {
    // A write to a dying PTY is not worth taking the app down for - but a pane
    // that silently stops accepting input looks like a hung Claude, so say it.
    log.once('warn', `pty-write:${id}`, 'pty-write-failed', { pane: id, err })
    return false
  }
}

/** The printable text of a PTY chunk, with escape sequences removed, for the log. */
export function visibleText(chunk: string, max: number): string {
  return chunk
    .replace(/\x1b\[[0-9;?<>=]*[A-Za-z@`]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()#][0-9A-Za-z]|\x1b[=>78]|[\x00-\x1f\x7f]/g, '')
    .slice(0, max)
}

/** Stop reading this pane, so the program printing waits. See core/flow. */
export function pausePty(id: string): void {
  try {
    ptys.get(id)?.proc.pause()
  } catch {
    // Already gone.
  }
}

export function resumePty(id: string): void {
  try {
    ptys.get(id)?.proc.resume()
  } catch {
    // Already gone.
  }
}

export function resizePty(id: string, cols: number, rows: number): void {
  const handle = ptys.get(id)
  if (!handle || handle.disposed) return
  // A 0x0 resize permanently blanks some renderers; refuse it outright.
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return
  try {
    handle.proc.resize(Math.trunc(cols), Math.trunc(rows))
  } catch {
    // Resizing a dead PTY throws; harmless.
  }
}

/**
 * Kill a pane.
 *
 * The map entry goes FIRST. If kill() triggers a synchronous onExit, that callback
 * must not find a live entry to act on.
 */
export function killPty(id: string): void {
  const handle = ptys.get(id)
  if (!handle) return
  handle.disposed = true
  ptys.delete(id)
  try {
    handle.proc.kill()
  } catch {
    // Already gone.
  }
}

/**
 * LET GO OF EVERY PTY AT QUIT, SENDING NOTHING.
 * node-pty's kill() and destroy() are a bare `process.kill(pid, 'SIGHUP')` on
 * a pid that may no longer be the pane's process; the quit's teardown has
 * already signalled each root that still matched its launch identity. The
 * read side is closed so no callback fires into the exit; closing the master
 * is the terminal's own hang-up, which the kernel delivers only to the
 * processes still in that terminal's session.
 */
export function releaseAll(): void {
  for (const [id, handle] of [...ptys]) {
    handle.disposed = true
    ptys.delete(id)
    try {
      ;(handle.proc as unknown as { _socket?: { destroy(): void } })._socket?.destroy()
    } catch {
      // Already closed.
    }
  }
}

/** When a key or a paste last went into it, on the steady clock. Null: none has. */
export function ptyWroteAt(id: string): number | null {
  return ptys.get(id)?.wroteAt ?? null
}

/** It has printed something that has not gone to the window yet. */
export function ptyOwes(id: string): boolean {
  return ptys.get(id)?.buffer.isEmpty === false
}

/** Drain a pane's coalesced output for delivery to the renderer. */
export function drainPty(id: string): string {
  const handle = ptys.get(id)
  if (!handle) return ''
  return handle.buffer.drain()
}

/**
 * Reads Claude Code's pid files for every Claude pane, once per reading tick.
 * See core/claudePidFile for what the file says and why it is trusted over
 * the screen for HELP.
 *
 * READ-ONLY. One directory listing per config directory and a handful of tiny
 * files; the process table is asked only when a pane's file cannot be told
 * apart by its session id. Every failure is "unknown", which leaves the pane
 * on today's screen behaviour.
 */

import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  choosePidFile,
  helpVerdict,
  isDescendant,
  isJobFile,
  parseClaudePidFile,
  unknownStatus,
  parseSessionRecord,
  type ClaudeHelpVerdict,
  type ClaudePidFile,
} from '@core/claudePidFile'
import type { SessionRecordSample } from '@core/binding'
import { sameStart } from '@core/binding'
import { log } from './log'

/** What a pane's status tick reads. Null: no file found, the screen decides. */
export interface ClaudePidState {
  pid: number
  sessionId: string
  status: ClaudePidFile['status']
  waitingFor: string | null
  verdict: ClaudeHelpVerdict
  /** The file as a session record, for binding (core/binding). Absent from older callers. */
  record?: SessionRecordSample | null
  /** Its process runs inside the pane's tree: true, false, or null when that was not looked at. */
  inPane?: boolean | null
}

type LiveFile = ClaudePidFile & { record: SessionRecordSample | null }
/** One folder's files of living processes, and the living processes whose file could not be read. */
interface DirFiles { files: LiveFile[]; unread: number[] }

export interface PidPane {
  id: string
  configDir: string | null
  adoptedId: string | null
  watcherSessionId: string | null
  /** The agent process proved to be this pane's: its pid, and its start as its own session record words it. */
  host?: { pid: number; start: string } | null
}

export interface PidFileDeps {
  /** pid -> parent pid for every process, or null when it could not be read. */
  processParents(): Promise<Map<number, number> | null>
  ptyPid(paneId: string): number | null
  alive?(pid: number): boolean
  listDir?(dir: string): Promise<string[]>
  readFile?(file: string): Promise<string>
  home?(): string
}

const PID_FILE = /^\d+\.json$/

export function sessionsDirFor(configDir: string | null, home: string = os.homedir()): string {
  return path.join(configDir ?? path.join(home, '.claude'), 'sessions')
}

/** Signal 0 checks a pid without touching it. EPERM still means it exists. */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function readDirFiles(dir: string, deps: PidFileDeps): Promise<DirFiles> {
  const listDir = deps.listDir ?? ((d: string) => fsp.readdir(d))
  const readFile = deps.readFile ?? ((f: string) => fsp.readFile(f, 'utf8'))
  const alive = deps.alive ?? pidAlive
  let names: string[]
  try {
    names = await listDir(dir)
  } catch {
    return { files: [], unread: [] }
  }
  const unread: number[] = []
  // Half written, or not telling yet: who it is stays open for this look, and that it is there is known.
  const noWord = (n: string): null => {
    const pid = Number(n.slice(0, -'.json'.length))
    if (alive(pid)) unread.push(pid)
    return null
  }
  const read = await Promise.all(names.filter((n) => PID_FILE.test(n)).map(async (n) => {
    try {
      const text = await readFile(path.join(dir, n))
      const f = parseClaudePidFile(text)
      // The filename is the pid; a file that disagrees with its own name is not trusted.
      if (!f || `${f.pid}.json` !== n) return noWord(n)
      // CLAUDE CODE CHANGED: said once for each word and version, before it costs somebody a quest (`shell` did).
      const news = unknownStatus(f, text)
      if (news) log.once('warn', `claude-status-unknown:${news.status}:${news.version}`, 'claude-status-unknown', news)
      return alive(f.pid) ? { ...f, record: parseSessionRecord(text) } : null
    } catch {
      return noWord(n)
    }
  }))
  return { files: read.filter((f): f is LiveFile => f !== null), unread }
}

/** The sessions of living Claude Code processes in one login's folder, whoever started them. */
export const livePidFiles = (dir: string): Promise<DirFiles> => readDirFiles(dir, { processParents: async () => null, ptyPid: () => null })

/**
 * Every given pane's pid-file state, keyed by pane id. A pane missing from the
 * map, or mapped to null, has no readable file: the screen decides for it.
 */
export async function readClaudePidStates(panes: readonly PidPane[], deps: PidFileDeps): Promise<Map<string, ClaudePidState | null>> {
  const out = new Map<string, ClaudePidState | null>()
  if (panes.length === 0) return out
  const home = deps.home?.() ?? os.homedir()
  const byDir = new Map<string, Promise<DirFiles>>()
  const filesFor = (dir: string) => {
    let p = byDir.get(dir)
    if (!p) byDir.set(dir, (p = readDirFiles(dir, deps)))
    return p
  }
  // The process table is asked at most once a tick, and only if some pane needs it.
  let parents: Promise<Map<number, number> | null> | null = null
  const table = () => (parents ??= deps.processParents().catch(() => null))

  for (const pane of panes) {
    const { files, unread } = await filesFor(sessionsDirFor(pane.configDir, home))
    const sessionIds = [pane.id, pane.adoptedId, pane.watcherSessionId].filter((s): s is string => !!s)
    const known = new Set(sessionIds)
    const matches = files.filter((f) => known.has(f.sessionId) && !isJobFile(f)).length
    let inPane: ((pid: number) => boolean) | null = null
    let descends: ((pid: number, from: number) => boolean) | undefined
    if (matches !== 1 && files.length > 0) {
      const root = deps.ptyPid(pane.id)
      const map = root === null ? null : await table()
      if (root !== null && map) {
        inPane = (pid) => isDescendant(pid, root, map)
        descends = (pid, from) => isDescendant(pid, from, map)
      }
    }
    // THE PROCESS LIST CANNOT BE READ, and no record names a session of this pane's: a /clear while `ps` fails. A record
    // written by the very process proved to be the pane's before (its pid and its start) is the pane's all the same.
    const host = pane.host
    const own = !inPane && matches === 0 && host ? files.find((f) => f.pid === host.pid && sameStart(f.record?.procStart, host.start)) ?? null : null
    if (own) inPane = (pid) => pid === own.pid
    const chosen = own ?? choosePidFile({ files, unread, sessionIds, inPane, descends })
    // A RECORD NAMING ANOTHER SESSION than the one watched is a binding question
    // (core/binding): whether its process is the pane's is asked now, if it was not.
    if (chosen && pane.watcherSessionId !== null && chosen.sessionId !== pane.watcherSessionId && !inPane) {
      const root = deps.ptyPid(pane.id)
      const map = root === null ? null : await table()
      if (root !== null && map) inPane = (pid) => isDescendant(pid, root, map)
    }
    out.set(pane.id, chosen
      ? {
          pid: chosen.pid, sessionId: chosen.sessionId, status: chosen.status, waitingFor: chosen.waitingFor, verdict: helpVerdict(chosen),
          record: chosen.record, inPane: inPane ? inPane(chosen.pid) : null,
        }
      : null)
  }
  return out
}

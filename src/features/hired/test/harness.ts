/**
 * A board for the hired feature's main side, on real files in a folder of its
 * own: Codex's date folders, Claude's transcripts and jobs, the feature's
 * cache. The process table, open files and births are stated. Every fixture
 * here is synthetic, in the shapes Codex and Claude Code write; the named real
 * cases are rebuilt with placeholder text.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MainHost } from '../../../main/host'
import { dayDir } from '../files'
import { realDeps, startHired, type HiredDeps, type HiredHandle } from '../main'
import type { ProcRow } from '../claudeJobs'
import type { HiredSnapshot, HiredView } from '../core'

export const L = (o: unknown) => JSON.stringify(o)
const iso = (t: number) => new Date(t).toISOString()

// --- Codex record lines ---------------------------------------------------------

export const meta = (id: string, cwd: string, at: number, originator = 'codex_exec') =>
  L({ timestamp: iso(at), type: 'session_meta', payload: { id, timestamp: iso(at), cwd, originator, model_provider: 'openai', base_instructions: { text: 'x'.repeat(2000) } } })
export const started = (turn: string, at: number) => L({ timestamp: iso(at), type: 'event_msg', payload: { type: 'task_started', turn_id: turn } })
export const complete = (turn: string | null, at: number, said: string) =>
  L({ timestamp: iso(at), type: 'event_msg', payload: { type: 'task_complete', ...(turn ? { turn_id: turn } : {}), last_agent_message: said } })
export const aborted = (turn: string, at: number) => L({ timestamp: iso(at), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: turn, reason: 'interrupted' } })
export const asked = (text: string, turn: string, at: number) =>
  L({ timestamp: iso(at), type: 'event_msg', payload: { type: 'item_completed', turn_id: turn, item: { type: 'UserMessage', content: [{ type: 'text', text }] } } })
export const ran = (command: string, at: number) =>
  L({ timestamp: iso(at), type: 'event_msg', payload: { type: 'item_completed', item: { type: 'CommandExecution', command: ['/bin/zsh', '-lc', command] } } })
export const traffic = (bytes: number, at: number) => L({ timestamp: iso(at), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'y'.repeat(bytes) }] } })

// --- transcript lines -------------------------------------------------------------

export const bash = (id: string, at: number, command: string, background = true) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: background } }] } })
export const bashResult = (id: string, at: number, opts: { task?: string; outPath?: string; printed?: string } = {}) =>
  L({
    type: 'user', timestamp: iso(at),
    toolUseResult: { stdout: opts.printed ?? '', stderr: '', ...(opts.task ? { backgroundTaskId: opts.task } : {}), ...(opts.outPath ? { backgroundOutputPath: opts.outPath } : {}) },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: opts.task ? `Command running in background with ID: ${opts.task}.` : (opts.printed ?? '') }] },
  })
export const said = (at: number, text = 'placeholder') => L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } })

export interface Proc {
  pid: number
  ppid: number
  command: string
  birth: number
  /** Record files it holds open. */
  holds?: string[]
  stdout?: string
}

export interface PaneSpec {
  id: string
  slot: number
  cwd: string
  sessionId: string
  /** The pane's own process. */
  pid?: number
  generation?: number
}

export class Board {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'hired-'))
  codex = path.join(this.root, 'codex')
  claude = path.join(this.root, 'claude')
  cache = path.join(this.root, 'cache')
  now = Date.now()
  procs: Proc[] | null = null
  /** The open-file listing fails. */
  lsofFails = false
  /** What a direct look at a pid finds, where it differs from the stated table (a partial table). */
  looks = new Map<number, { present: false } | { present: true; birth: number | null } | null>()
  panes = new Map<string, unknown>()
  saved: unknown = undefined
  f!: HiredHandle
  deps!: HiredDeps
  emitted: Array<{ name: string; e: unknown }> = []
  /** harNES's recorded quits (core/quests Teardown), as MainHost.teardowns gives them. */
  teardowns: Array<{ at: number; appStartedAt: number }> = []
  ejectFns: Array<(e: { paneId: string; label: string; by?: 'owner' | 'itself' }) => void> = []

  constructor(specs: PaneSpec[], opts: { saved?: unknown } = {}) {
    for (const s of specs) this.addPane(s)
    this.saved = opts.saved
    this.start()
  }

  addPane(s: PaneSpec): void {
    const transcript = this.transcriptOf(s)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, `${said(this.now - 3 * 86_400_000, 'session begins')}\n`)
    this.panes.set(s.id, {
      id: s.id, slot: s.slot, kind: 'agent', cwd: s.cwd, label: null, lastPromptAt: null, configDir: null,
      watcher: { sessionId: s.sessionId, transcriptPath: transcript },
      binding: { sessionId: s.sessionId, generation: s.generation ?? 0, proof: 'launched', since: null },
      pid: s.pid ?? null,
    })
  }

  transcriptOf(s: Pick<PaneSpec, 'cwd' | 'sessionId'>): string {
    return path.join(this.claude, 'projects', s.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${s.sessionId}.jsonl`)
  }

  start(): void {
    const base = realDeps(() => {}, { codexRoot: this.codex, claudeHome: this.claude, cacheDir: this.cache, home: '/Users/me' })
    this.deps = {
      ...base,
      now: () => this.now,
      outputs: async () => [],
      procs: async () => (this.procs ? new Map(this.procs.map((p) => [p.pid, { ppid: p.ppid, command: p.command } satisfies ProcRow])) : null),
      panePid: (id) => ((this.panes.get(id) as { pid: number | null } | undefined)?.pid ?? null),
      openRollouts: async (pids) => {
        if (this.lsofFails) return null
        const out = new Map<number, string[]>()
        for (const p of this.procs ?? []) if (pids.includes(p.pid) && p.holds?.length) out.set(p.pid, p.holds)
        return out
      },
      births: async (pids) => new Map((this.procs ?? []).filter((p) => pids.includes(p.pid)).map((p) => [p.pid, p.birth])),
      // The direct look at one pid: the stated table's word, unless a test states otherwise (`looks`).
      lookPid: async (pid) => {
        if (this.looks.has(pid)) return this.looks.get(pid)!
        if (this.procs === null) return null
        const p = this.procs.find((x) => x.pid === pid)
        return p ? { present: true as const, birth: p.birth } : { present: false as const }
      },
      stdoutOf: async (pids) => new Map((this.procs ?? []).filter((p) => pids.includes(p.pid) && p.stdout).map((p) => [p.pid, p.stdout!])),
    }
    const host = {
      panes: this.panes,
      push: () => {},
      emit: (name: string, e: unknown) => this.emitted.push({ name, e }),
      teardowns: () => this.teardowns,
      on: (name: string, fn: (e: { paneId: string; label: string; by?: 'owner' | 'itself' }) => void) => {
        if (name === 'pane-ejected') this.ejectFns.push(fn)
        return () => {}
      },
    } as unknown as MainHost
    this.f = startHired(host, this.deps)
    if (this.saved !== undefined) this.f.restore!(this.saved)
  }

  /** A new run of harNES on the same files, the saved board handed back. */
  restart(): void {
    this.saved = JSON.parse(JSON.stringify(this.f.persist!()))
    this.ejectFns = []
    this.start()
  }

  /** A record file, in the date folder of `at` (or `dayOf`), created now. */
  rollout(id: string, at: number, lines: string[], dayOf = at): string {
    const dir = dayDir(this.codex, dayOf)
    fs.mkdirSync(dir, { recursive: true })
    const stamp = new Date(at).toISOString().slice(0, 19).replace(/:/g, '-')
    const file = path.join(dir, `rollout-${stamp}-${id}.jsonl`)
    fs.writeFileSync(file, lines.map((l) => `${l}\n`).join(''))
    return file
  }

  append(file: string, lines: string[]): void {
    fs.appendFileSync(file, lines.map((l) => `${l}\n`).join(''))
  }

  /** Make a file read as last written `ago` ms before the board's now. */
  age(file: string, ago: number): void {
    const t = (this.now - ago) / 1000
    fs.utimesSync(file, t, t)
  }

  write(file: string, lines: string[]): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, lines.map((l) => `${l}\n`).join(''))
  }

  /** A pane's transcript gains lines. */
  say(paneId: string, lines: string[]): void {
    const p = this.panes.get(paneId) as { watcher: { transcriptPath: string } }
    this.write(p.watcher.transcriptPath, lines)
  }

  /** Scan; the process table is read on every scan here (time moves PROC_MS on each). */
  async scan(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
      await this.f.scanNow()
      this.now += 10_000
    }
  }

  snap(): HiredSnapshot {
    return this.f.snapshot!() as HiredSnapshot
  }

  view(): HiredView {
    return this.snap().jobs
  }

  ipc(): Map<string, (...a: unknown[]) => unknown> {
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    this.f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) } as never)
    return handlers
  }

  eject(paneId: string, label: string, by?: 'owner' | 'itself'): void {
    for (const fn of this.ejectFns) fn({ paneId, label, ...(by ? { by } : {}) })
    this.panes.delete(paneId)
  }

  dispose(): void {
    fs.rmSync(this.root, { recursive: true, force: true })
  }
}

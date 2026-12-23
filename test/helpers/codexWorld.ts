/** A folder of Codex records and locks, the processes that hold them, and a board that reads it: for tests of whose a chat is. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'
import { createEventBus } from '../../src/main/events'
import { createOwedReads } from '../../src/main/owedReads'
import { paneRemoved } from '../../src/main/paneRemoval'
import type { Pane } from '../../src/main/panes'
import { createReader, ownerUnknownRows, type Reader } from '../../src/main/reading'
import { QuestStore } from '../../src/main/quests'
import { makePane } from './pane'

let n = 0
/** A version 7 id for that moment. */
const uuid = (at: number): string => {
  const t = Math.floor(at).toString(16).padStart(12, '0')
  n += 1
  return `${t.slice(0, 8)}-${t.slice(8)}-7${String(n % 1000).padStart(3, '0')}-8000-${String(n).padStart(12, '0')}`
}

export interface Chat { id: string; file: string; cwd: string; beganAt: number; pid: number | null; source: string }

export class CodexWorld {
  readonly home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-world-'))
  now = new Date(2026, 11, 22, 12, 0, 0).getTime()
  /** pid -> parent. */
  procs = new Map<number, { ppid: number; command: string }>([[1, { ppid: 0, command: 'launchd' }], [900, { ppid: 1, command: '/x/codex app-server --listen unix:// --managed-daemon' }]])
  ptys = new Map<string, number>()
  panes = new Map<string, Pane>()
  quests: QuestStore
  looks = 0
  /** False: this Codex keeps no locks. */
  locks = true
  lsofFails = false
  reader: Reader
  private pid = 1000
  private readonly was = process.env['CODEX_HOME']

  constructor() {
    process.env['CODEX_HOME'] = this.home
    fs.mkdirSync(path.join(this.home, 'sessions'), { recursive: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(this.now)
    this.quests = new QuestStore({ file: path.join(this.home, 'quests.json') })
    this.reader = this.makeReader()
  }
  dispose(): void {
    vi.useRealTimers()
    vi.restoreAllMocks()
    this.quests.dispose()
    if (this.was === undefined) delete process.env['CODEX_HOME']
    else process.env['CODEX_HOME'] = this.was
    fs.rmSync(this.home, { recursive: true, force: true })
  }
  private makeReader(): Reader {
    return createReader({
      panes: this.panes, ptyPid: (id) => this.ptys.get(id) ?? null, foregroundCommands: async () => new Map(), shellCwds: async () => new Map(),
      readContextFile: async () => null, isVisible: () => true, readBranch: async () => null, changed: () => {}, quests: this.quests, noticeDir: null,
      processParents: async () => new Map([...this.procs].map(([p, x]) => [p, x.ppid])),
      lockHolders: async (_program, dir) => {
        this.looks += 1
        return this.lsofFails ? null : [...this.held].filter(([, pid]) => this.procs.has(pid)).map(([id, pid]) => ({ file: path.join(dir, `${id}.lock`), pid, command: this.procs.get(pid)!.command }))
      },
    })
  }
  held = new Map<string, number>()

  /** `ms` later, looked at each second. */
  async pass(ms = 1_000): Promise<void> {
    for (let left = ms; left > 0; left -= 1_000) {
      this.now += Math.min(1_000, left)
      vi.setSystemTime(this.now)
      await Promise.all([this.reader.refreshShells(), ...[...this.panes.values()].map((p) => this.reader.refreshPane(p))])
      // The process listing answers in the background.
      await new Promise((r) => setImmediate(r))
    }
  }
  later(ms: number): void { this.now += ms; vi.setSystemTime(this.now) }

  pane(id: string, cwd = '/work/same', over: Partial<Pane> = {}): Pane {
    const pid = (this.pid += 10)
    this.procs.set(pid, { ppid: 1, command: 'codex' })
    this.ptys.set(id, pid)
    const p = makePane({ id, cwd, agentId: 'codex', slot: this.panes.size + 1, startedAt: this.now, launched: { line: '', at: this.now }, ...over })
    this.panes.set(id, p)
    this.quests.paneBack(id)
    return p
  }
  close(id: string, by: 'owner' | 'itself' = 'owner'): Pane {
    const p = this.panes.get(id)!
    const pid = this.ptys.get(id)!
    this.panes.delete(id)
    this.ptys.delete(id)
    this.kill(pid)
    paneRemoved(p, { quests: this.quests, events: createEventBus() }, by)
    return p
  }
  kill(pid: number): void {
    this.procs.delete(pid)
    for (const [id, x] of this.held) if (x === pid) this.unlock(id)
  }
  private lockFile = (id: string): string => path.join(this.home, 'thread-writer-locks', `${id}.lock`)
  lock(id: string, pid: number): void {
    if (!this.locks) return
    fs.mkdirSync(path.dirname(this.lockFile(id)), { recursive: true })
    fs.writeFileSync(this.lockFile(id), '')
    fs.utimesSync(this.lockFile(id), this.now / 1000, this.now / 1000)
    this.held.set(id, pid)
  }
  unlock(id: string): void { this.held.delete(id); fs.rmSync(this.lockFile(id), { force: true }) }

  /** A chat begins in this pane: its lock, no record. `by` 'server': the daemon runs it. */
  chat(pane: string, by: 'itself' | 'server' = 'itself', cwd = this.panes.get(pane)!.cwd): Chat {
    const id = uuid(this.now)
    const d = new Date(this.now)
    const two = (x: number) => String(x).padStart(2, '0')
    const file = path.join(this.home, 'sessions', String(d.getFullYear()), two(d.getMonth() + 1), two(d.getDate()), `rollout-${d.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`)
    const pid = by === 'server' ? 900 : this.ptys.get(pane)!
    this.lock(id, pid)
    return { id, file, cwd, beganAt: this.now, pid, source: by === 'server' ? 'vscode' : 'cli' }
  }
  row(file: string, type: string, payload: object): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${JSON.stringify({ timestamp: new Date(this.now).toISOString(), type, payload })}\n`)
    fs.utimesSync(file, this.now / 1000, this.now / 1000)
  }
  head(c: Chat, over: object = {}): void {
    if (!fs.existsSync(c.file)) this.row(c.file, 'session_meta', { id: c.id, timestamp: new Date(c.beganAt).toISOString(), cwd: c.cwd, originator: 'codex-tui', source: c.source, thread_source: 'user', ...over, base_instructions: { text: 'x'.repeat(20_000) } })
  }
  /** ENTER in this pane, and what Codex writes of it. */
  say(pane: string | null, c: Chat, model = `model-${c.id.slice(-4)}`): void {
    const p = pane ? this.panes.get(pane) : null
    if (p) p.lastPromptAt = this.now
    this.head(c)
    this.row(c.file, 'event_msg', { type: 'task_started', turn_id: `t${++n}` })
    this.row(c.file, 'turn_context', { model })
  }
  helper(c: Chat, id: string): void { this.row(c.file, 'event_msg', { type: 'collab_agent_spawn_end', call_id: `c-${id}`, new_thread_id: id, new_agent_nickname: `kid ${id}`, status: 'running' }) }
  ends(c: Chat, id: string): void { this.row(c.file, 'event_msg', { type: 'collab_waiting_end', call_id: `w-${id}`, statuses: { [id]: { completed: 'Done.' } } }) }

  /** Every helper drawn: `pane helper state`; `?` for OWNER UNKNOWN. */
  drawn(): string[] {
    return [
      ...[...this.panes.values()].flatMap((p) => (p.lastReading?.mercs ?? []).map((m) => `${p.id} ${m.agentId} ${m.state}`)),
      ...ownerUnknownRows(this.panes.values(), this.quests).map((m) => `? ${m.agentId} ${m.state}`),
    ].sort()
  }
  /** Every helper on record: `helper pane state`. */
  stored(): string[] { return this.quests.all().map((r) => `${r.nativeId} ${r.paneId ?? '?'} ${r.state}`).sort() }
  model(id: string): string | null { return this.panes.get(id)!.lastReading?.model ?? null }

  /** harNES goes, with every agent (a crash: nothing is said), and comes back with these panes. */
  async crash(back: ReadonlyArray<{ id: string; cwd?: string }>): Promise<void> {
    this.quests.saveSync()
    for (const id of [...this.panes.keys()]) this.kill(this.ptys.get(id)!)
    this.panes.clear()
    this.ptys.clear()
    this.later(5_000)
    this.quests = new QuestStore({ file: path.join(this.home, 'quests.json') })
    this.reader = this.makeReader()
    for (const b of back) this.pane(b.id, b.cwd)
    await createOwedReads({ quests: this.quests, panes: this.panes, events: createEventBus(), noticeDir: null, sleep: async () => {} }).start()
  }
}

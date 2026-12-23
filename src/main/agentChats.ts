/**
 * THE CHATS OF AGENTS THAT NAME THEIR OWN (Codex), and the pane each belongs to
 * (core/chatOwner). One for the whole board: it hands a chat to one pane at
 * most, remembers panes that have closed, and keeps what cannot be told apart.
 *
 * WHAT IT COSTS. A look asks four folders for their time (the records of today
 * and a day either side, the locks) and lists one only when that moved. A record's head
 * is read once. The process listing runs when a lock appears, and once a minute
 * while such a pane is open. The walk over every record there is, which each
 * pane used to make once a minute, is made for the board, and only for an agent
 * that keeps no locks.
 */
import { ADAPTERS } from '../agents'
import { NODE_FS } from '../agents/nodeFs'
import type { AgentAdapter, ChatFinder, FileSystemPort } from '../agents/types'
import { chatOnScreen, isProof, ownerOfChat, type ChatProof, type Holder, type PaneFacts } from '@core/chatOwner'
import { steadyNow } from '@core/steadyClock'
import { log } from './log'
import type { Pane } from './panes'
import { realFolder } from './realFolder'

/** How often who holds the locks is asked again with nothing new to ask about. */
const HOLDERS_EVERY_MS = 60_000
/** Looks that found nobody holding a lock before nobody is taken to. */
const NOBODY_AFTER = 3
/** A chat whose holder cannot be looked up waits this long before it is judged without. */
const WAIT_MS = 20_000
/** How often every record is walked, for an agent without locks. */
const WALK_EVERY_MS = 60_000
/** A pane that closed may still be a chat's owner for this long. */
const CLOSED_KEPT_MS = 10 * 60_000
/** A terminal's agent is noticed this long after it started, at most. */
const TERMINAL_SLACK_MS = 60_000
const PANE_SLACK_MS = 5_000
const DAY_MS = 86_400_000

/** How far a chat that began then is from this launch: 0 while it ran. */
const apart = (r: { startedAt: number; closedAt: number | null }, at: number): number =>
  r.closedAt !== null && at > r.closedAt ? at - r.closedAt : at < r.startedAt ? r.startedAt - at : 0

/** A process of the agent's program, and a lock file it holds open. */
export interface LockHolder {
  /** Empty: it holds none. It is listed all the same, so one the agent started inside another is told apart. */
  file: string
  pid: number
  /** Empty: not known. */
  command: string
}
export interface AgentChatsDeps {
  panes: ReadonlyMap<string, Pane>
  ptyPid(id: string): number | null
  processParents?(): Promise<Map<number, number> | null>
  /** The processes of this program that hold a file under this folder open. Omitted: nobody can say. Null: the look failed. */
  lockHolders?(program: string, dir: string): Promise<LockHolder[] | null>
  /** The panes this chat's helpers are on record under; null among them: OWNER UNKNOWN. */
  recordedUnder?(file: string): ReadonlyArray<string | null>
  fs?: FileSystemPort
}

/** One launch of an agent in a pane. */
interface Run {
  key: string
  paneId: string
  pane: Pane
  adapter: AgentAdapter
  startedAt: number
  closedAt: number | null
  goneAt: number
  /** Its agent is not running since then, though its pane is there. */
  downAt: number | null
  holdsOwn: boolean
  /** The process it runs, as of the last look. */
  proc: string
  folders?: { of: string; all: string[] }
}
export interface AgentChat {
  file: string
  id: string | null
  adapter: AgentAdapter
  cwd: string
  beganAt: number
  movedAt: number
  /** The launch it belongs to, and how that is known. */
  owner: { run: Run; proof: ChatProof } | null
  /** When its owner opened it. */
  openedAt: number
  /** It is one of these panes', and which cannot be told. */
  unsure: string[] | null
  /** Its lock was there at some look. */
  locked: boolean
  /** It could be these panes': who holds it is being looked up. */
  waiting: string[] | null
}
interface Lock { at: number; seenAt: number; holder: Holder; looks: number }
interface Agent {
  adapter: AgentAdapter
  finder: ChatFinder
  /** Record file -> its chat; null: not a terminal's chat, or older than every pane. */
  records: Map<string, AgentChat | null>
  /** The chats among them, oldest first. */
  chats: AgentChat[]
  /** The pane that held a chat's lock, kept once the lock is gone. */
  heldBy: Map<string, string>
  /** Records whose first line is not whole yet. */
  partial: Set<string>
  byId: Map<string, string>
  dirs: Map<string, number>
  scannedAt: number | null
  locks: Map<string, Lock> | null
  locksMoved: number | null
  askedAt: number
  asking: Promise<void> | null
  retryAt: number
  fails: number
  walkedAt: number
  /** Locked chats whose record was looked for by its day. */
  soughtAt: Map<string, number>
}

export class AgentChats {
  private readonly fs: FileSystemPort
  private readonly runs = new Map<string, Run>()
  private readonly agents = new Map<string, Agent>()

  constructor(private readonly deps: AgentChatsDeps) {
    this.fs = deps.fs ?? NODE_FS
  }

  /** Read what is new. */
  look(): void {
    const steady = steadyNow()
    this.seePanes()
    if (this.runs.size === 0) return
    for (const adapter of ADAPTERS) {
      if (!adapter.chats || ![...this.runs.values()].some((r) => r.adapter === adapter)) continue
      try {
        this.lookAt(this.agentOf(adapter), steady)
      } catch (err) {
        // A broken adapter must not take the board down with it.
        log.once('warn', `chats:${adapter.id}`, 'agent-chats-failed', { agent: adapter.id, err: String(err) })
      }
    }
    for (const r of this.runs.values()) if (r.closedAt === null) this.settlePane(r)
  }

  /** The chat this pane is in now, or null: none yet, or none that is certainly its own. */
  current(pane: Pane): AgentChat | null {
    return pane.chat ? (this.chats().find((c) => c.file === pane.chat!.file) ?? null) : null
  }

  /** Every chat that was ever this pane's, on this run of harNES. */
  ownedBy(paneId: string): AgentChat[] {
    return this.chats().filter((c) => c.owner?.run.paneId === paneId)
  }

  /** The chats of panes that have closed, and of terminals whose agent is not in front any more. */
  left(): Array<{ chat: AgentChat; pane: Pane; gone: boolean }> {
    return this.chats().flatMap((chat) => {
      const pane = chat.owner?.run.pane
      if (!pane) return []
      const gone = !this.deps.panes.has(pane.id)
      return gone || (pane.kind === 'shell' && !pane.running) ? [{ chat, pane, gone }] : []
    })
  }

  /** The chats that are one of several panes'. */
  unsure(): AgentChat[] {
    return this.chats().filter((c) => c.unsure !== null)
  }

  paneOf(paneId: string): Pane | null {
    return [...this.runs.values()].reverse().find((r) => r.paneId === paneId)?.pane ?? null
  }
  isOpen(pane: Pane): boolean {
    return this.deps.panes.has(pane.id)
  }

  /** Does the board read this record: an open pane's, or one of several panes'? */
  reads(file: string): boolean {
    for (const a of this.agents.values()) {
      const c = a.records.get(file)
      if (c) return c.unsure !== null || (c.owner !== null && this.deps.panes.has(c.owner.run.paneId))
    }
    return false
  }

  /** Chats that could be an open pane's, while who holds them is looked up. */
  waiting(): AgentChat[] {
    return this.chats().filter((c) => c.waiting !== null)
  }

  /** The process that held this chat has let it go. False when that is not known. */
  over(c: AgentChat): boolean {
    const a = this.agents.get(c.adapter.id)
    return !!a?.locks && c.id !== null && a.heldBy.has(c.id) && !a.locks.has(c.id)
  }

  /**
   * ONE OF SEVERAL PANES' CHATS, OVER: its lock is gone, and so is an agent it may have been in. Either alone says
   * nothing: a shared server lets an idle chat go, and the agent that went may have been another's.
   */
  wentWithOne(c: AgentChat): boolean {
    const a = this.agents.get(c.adapter.id)
    if (!a?.locks || !c.locked || c.id === null || a.locks.has(c.id)) return false
    return [...this.runs.values()].some((r) => c.unsure!.includes(r.paneId) && ((r.closedAt ?? r.downAt) !== null || (r.pane.launched?.at ?? 0) > c.openedAt + PANE_SLACK_MS))
  }

  /** The last look at who holds the locks, if one is under way (tests). */
  async idle(): Promise<void> {
    await Promise.all([...this.agents.values()].map((a) => a.asking))
  }

  private chats(): AgentChat[] {
    return [...this.agents.values()].flatMap((a) => a.chats)
  }

  private agentOf(adapter: AgentAdapter): Agent {
    let a = this.agents.get(adapter.id)
    if (!a) {
      a = {
        adapter, finder: adapter.chats!, records: new Map(), chats: [], heldBy: new Map(), partial: new Set(), byId: new Map(), dirs: new Map(), scannedAt: null, locks: null, locksMoved: null,
        askedAt: -Infinity, asking: null, retryAt: -Infinity, fails: 0, walkedAt: -Infinity, soughtAt: new Map(),
      }
      this.agents.set(adapter.id, a)
    }
    return a
  }

  /** The launches on the board, and the ones that ended. */
  private seePanes(): void {
    const now = Date.now()
    const open = new Set<string>()
    for (const pane of this.deps.panes.values()) {
      const adapter = pane.demo || (pane.kind === 'shell' && !pane.running) ? undefined : ADAPTERS.find((x) => x.id === pane.agentId)
      if (!adapter?.chats) {
        if (pane.chat) pane.chat = null
        continue
      }
      const key = `${pane.id}:${adapter.id}:${pane.startedAt}`
      open.add(key)
      let r = this.runs.get(key)
      const runs = pane.kind === 'shell' || this.deps.ptyPid(pane.id) !== null
      if (!r) {
        // ON STANDBY: nothing has been started in it, so no chat is its own.
        if (!runs) {
          pane.chat = null
          continue
        }
        r = { key, paneId: pane.id, pane, adapter, startedAt: Math.max(pane.startedAt, pane.launched?.at ?? 0), closedAt: null, goneAt: 0, downAt: null, holdsOwn: false, proc: '' }
        this.runs.set(key, r)
        pane.chat = null
      }
      r.pane = pane
      r.downAt = runs ? null : (r.downAt ?? now)
      // ANOTHER PROCESS IN IT: a lock left behind may have a new holder, and its folder does not show that.
      const proc = `${this.deps.ptyPid(pane.id)}:${pane.launched?.at ?? 0}`
      if (proc !== r.proc) {
        r.proc = proc
        const a = this.agents.get(adapter.id)
        if (a) a.askedAt = -Infinity
        // Whether the new one holds its own is asked anew: the daemon may serve it now.
        r.holdsOwn = false
        for (const l of a?.locks?.values() ?? []) if (l.holder.by === 'pane' && l.holder.paneId === pane.id) Object.assign(l, { holder: { by: 'unknown' }, looks: 0, seenAt: steadyNow() })
      }
      // The clock set back since: it began before now.
      r.startedAt = Math.min(r.startedAt, now)
    }
    for (const [key, r] of this.runs) {
      if (open.has(key)) continue
      if (r.closedAt === null) {
          // Its agent may have gone before the pane was seen to: opened again, or closed.
        r.closedAt = r.downAt ?? now
        r.goneAt = steadyNow()
      } else if (steadyNow() - r.goneAt > CLOSED_KEPT_MS && !this.chats().some((c) => c.unsure?.includes(r.paneId))) {
        this.runs.delete(key)
        // Read to its end long ago. The record stays known, so it is nobody else's.
      }
    }
  }

  private lookAt(a: Agent, steady: number): void {
    const mine = [...this.runs.values()].filter((r) => r.adapter === a.adapter)
    this.newRecords(a, mine)
    this.readLocks(a, steady)
    this.walk(a, mine, steady)
    if (a.locks && this.deps.lockHolders) this.askHolders(a, steady)
    this.judge(a, mine)
  }

  /** Records that appeared since the last look, in the folders of the days since. */
  private newRecords(a: Agent, runs: readonly Run[]): void {
    const now = Date.now()
    const first = Math.min(now, ...runs.map((r) => r.startedAt))
    // Without locks every day since the oldest of them started: only its folder says that a record came late.
    const from = Math.max(Math.min(a.locks ? (a.scannedAt ?? first) : first, now), now - 60 * DAY_MS) - DAY_MS
    const days = new Set<string>()
    // Tomorrow's too: an agent started in another time zone files by its own.
    for (let t = from; t < now + DAY_MS; t += DAY_MS) days.add(a.finder.dayDir(this.fs, t))
    days.add(a.finder.dayDir(this.fs, now))
    days.add(a.finder.dayDir(this.fs, now + DAY_MS))
    // A CHAT OPENED DAYS AGO AND NOT WRITTEN IN YET: its record comes with its first prompt, under the day it was opened.
    for (const id of a.locks?.keys() ?? []) {
      const began = a.byId.has(id) ? null : a.finder.idOf(`x-${id}.jsonl`)?.beganAt
      if (began) days.add(a.finder.dayDir(this.fs, began))
    }
    for (const dir of days) this.listDay(a, dir, first)
    a.scannedAt = now
    for (const file of [...a.partial]) this.meet(a, file, true)
  }

  private listDay(a: Agent, dir: string, first: number): void {
    const moved = this.fs.mtime(dir)
    // The time first, then the names: one that lands in between is listed next time.
    if (moved === null || a.dirs.get(dir) === moved) return
    a.dirs.set(dir, moved)
    for (const e of this.fs.list(dir)) {
      if (e.isDir || !a.finder.isRecord(e.name)) continue
      const file = this.fs.join(dir, e.name)
      if (a.records.has(file) || a.partial.has(file)) continue
      const named = a.finder.idOf(file)
      if (named) a.byId.set(named.id, file)
      // Older than every pane: only its lock or a write to it brings it back.
      if (named?.beganAt && named.beganAt < first - TERMINAL_SLACK_MS) {
        a.records.set(file, null)
        continue
      }
      this.meet(a, file, false)
    }
  }

  /** Read a record's first line. `again`: though it was passed over as an old one. */
  private meet(a: Agent, file: string, again: boolean): void {
    if (!again && a.records.has(file)) return
    const text = this.fs.head(file, a.finder.headBytes)
    const head = text ? a.finder.head(text) : 'partial'
    if (head === 'partial') {
      if (this.fs.mtime(file) === null) a.partial.delete(file)
      else a.partial.add(file)
      return
    }
    a.partial.delete(file)
    const moved = this.fs.mtime(file) ?? Date.now()
    if (head === 'not-one') {
      a.records.set(file, null)
      return
    }
    const id = head.id ?? a.finder.idOf(file)?.id ?? null
    if (id) a.byId.set(id, file)
    a.records.set(file, {
      file, id, adapter: a.adapter, cwd: head.cwd, beganAt: head.beganAt ?? moved, movedAt: moved, owner: null, openedAt: 0, unsure: null, waiting: null, locked: false,
    })
    a.chats = [...a.records.values()].filter((c): c is AgentChat => c !== null).sort((x, y) => x.beganAt - y.beganAt)
  }

  private readLocks(a: Agent, steady: number): void {
    const dir = a.finder.lockDir(this.fs)
    const moved = this.fs.mtime(dir)
    if (moved === null) {
      a.locks = null
      a.locksMoved = null
      return
    }
    if (a.locks === null || moved !== a.locksMoved) {
      a.locksMoved = moved
      const next = new Map<string, Lock>()
      for (const e of this.fs.list(dir)) {
        const id = a.finder.lockId(e.name)
        const at = id ? this.fs.mtime(this.fs.join(dir, e.name)) : null
        if (!id || at === null) continue
        const was = a.locks?.get(id)
        next.set(id, was && was.at === at ? was : { at, seenAt: steady, holder: { by: 'unknown' }, looks: 0 })
      }
      a.locks = next
    }
    // An older chat opened again: its record is filed under the day it began.
    for (const [id, lock] of a.locks) {
      const file = a.byId.get(id)
      if (file) {
        if (a.records.get(file) === null && !a.soughtAt.has(`${id}:${lock.at}`)) {
          a.soughtAt.set(`${id}:${lock.at}`, steady)
          this.meet(a, file, true)
        }
        continue
      }
      const sought = a.soughtAt.get(id)
      if (sought !== undefined && steady - sought < WALK_EVERY_MS) continue
      a.soughtAt.set(id, steady)
      const began = a.finder.idOf(`x-${id}.jsonl`)?.beganAt
      if (began === null || began === undefined) continue
      for (const dirAt of new Set([-DAY_MS, 0, DAY_MS].map((d) => a.finder.dayDir(this.fs, began + d)))) {
        for (const e of this.fs.list(dirAt)) {
          const at = this.fs.join(dirAt, e.name)
          if (a.finder.isRecord(e.name) && a.finder.idOf(at)?.id === id) this.meet(a, at, true)
        }
      }
    }
  }

  /** Every record there is, for one that went on without a lock to say it was opened. */
  private walk(a: Agent, runs: readonly Run[], steady: number): void {
    const open = runs.filter((r) => r.closedAt === null)
    if (open.length === 0 || a.locks !== null) return
    // The first look finds what is new by its day; the first walk comes a period later.
    if (a.walkedAt === -Infinity) a.walkedAt = steady
    if (steady - a.walkedAt < WALK_EVERY_MS) return
    a.walkedAt = steady
    const first = Math.min(...open.map((r) => r.startedAt))
    for (const file of a.finder.all(this.fs)) {
      const t = this.fs.mtime(file)
      if (t === null) continue
      if (t < first) break
      const had = a.records.get(file)
      if (had) had.movedAt = t
      else if (had === undefined || (a.finder.idOf(file)?.beganAt ?? 0) < first - TERMINAL_SLACK_MS) this.meet(a, file, true)
    }
  }

  /** Ask which processes hold the locks: when one is not known yet, and once in a while. In the background. */
  private askHolders(a: Agent, steady: number): void {
    if (a.asking || a.locks!.size === 0 || steady < a.retryAt) return
    const open = [...a.locks!].some(([id, l]) => l.holder.by === 'unknown' && !(a.byId.has(id) && a.records.get(a.byId.get(id)!) === null))
    if (!open && a.fails === 0 && steady - a.askedAt < HOLDERS_EVERY_MS) return
    a.askedAt = steady
    const asked = new Map(a.locks!)
    const dir = a.finder.lockDir(this.fs)
    a.asking = (async () => {
      const [holders, parents] = await Promise.all([this.deps.lockHolders!(a.finder.command, dir), this.deps.processParents?.() ?? null])
      if (!holders || !parents) return this.askLater(a, false)
      const roots = new Map<number, string>()
      for (const p of this.deps.panes.values()) {
        const pid = this.deps.ptyPid(p.id)
        if (pid !== null) roots.set(pid, p.id)
      }
      const programs = new Set(holders.map((h) => h.pid))
      // ITS OWN TERMINAL'S AGENT ONLY: not one that its agent started in turn.
      const paneOf = (pid: number): string | null => {
        for (let at: number | undefined = pid, n = 0; at !== undefined && at > 1 && n < 64; at = parents.get(at), n++) {
          if (at !== pid && programs.has(at)) return null
          if (roots.has(at)) return roots.get(at)!
        }
        return null
      }
      const byId = new Map(holders.map((h) => [a.finder.lockId(h.file.slice(h.file.lastIndexOf('/') + 1)), h]))
      for (const [id, lock] of asked) {
        // Taken anew while this look ran: the next one says.
        if (a.locks?.get(id) !== lock) continue
        const h = byId.get(id)
        // Came or went between the two listings: no answer, which is not "nobody".
        if (h && (!h.command || !parents.has(h.pid))) continue
        lock.looks += 1
        if (!h) {
          if (lock.looks >= NOBODY_AFTER || lock.holder.by !== 'unknown') lock.holder = { by: 'nobody' }
          continue
        }
        const server = a.finder.server.test(h.command)
        const paneId = server ? null : paneOf(h.pid)
        if (paneId) a.heldBy.set(id, paneId)
        lock.holder = paneId ? { by: 'pane', paneId } : server ? { by: 'server' } : { by: 'other' }
      }
      this.askLater(a, true)
    })().catch((err) => {
      log.once('warn', `chat-holders:${a.adapter.id}`, 'chat-holders-failed', { err: String(err) })
      this.askLater(a, false)
    }).finally(() => { a.asking = null })
  }

  private askLater(a: Agent, ok: boolean): void {
    a.fails = ok ? 0 : a.fails + 1
    a.retryAt = steadyNow() + (ok ? 1_000 : Math.min(5_000, 1_000 * 2 ** a.fails))
  }

  private holderOf(a: Agent, c: AgentChat): { holder: Holder; lockedAt: number | null; live: boolean } {
    const lock = c.id ? a.locks?.get(c.id) : undefined
    const live = lock?.holder.by === 'pane'
    // Let go of since: whose it was stands.
    const paneId = c.id ? a.heldBy.get(c.id) : undefined
    const stood: Holder = paneId ? { by: 'pane', paneId } : { by: 'nobody' }
    if (!lock) return { holder: stood, lockedAt: null, live }
    // NO ANSWER, or none that names anybody: what was proven stands, and nothing else is proof.
    if (lock.holder.by === 'nobody' || (lock.holder.by === 'unknown' && (!this.deps.lockHolders || steadyNow() - lock.seenAt > WAIT_MS))) return { holder: stood, lockedAt: lock.at, live }
    return { holder: lock.holder, lockedAt: lock.at, live }
  }

  private judge(a: Agent, runs: readonly Run[]): void {
    for (const lock of a.locks?.values() ?? []) {
      const h = lock.holder
      if (h.by === 'pane') for (const r of runs) if (r.paneId === h.paneId && r.closedAt === null) r.holdsOwn = true
    }
    let facts: PaneFacts[] | null = null
    for (const c of a.chats) {
      const { holder, lockedAt, live } = this.holderOf(a, c)
      if (lockedAt !== null) c.locked = true
      if (c.owner && !this.openAgain(c, holder, lockedAt, live)) continue
      facts ??= runs.map((r) => this.factsOf(r, a.chats))
      const v = ownerOfChat({ id: c.id, cwd: c.cwd, beganAt: c.beganAt, movedAt: c.movedAt, lockedAt }, holder, facts)
      // IT COULD BE SEVERAL PANES' ONCE: that all but one have closed since does not make it that one's.
      const others = (c.unsure ?? c.waiting ?? []).filter((id) => v.is === 'owned' && id !== v.paneId)
      if (v.is === 'owned' && v.proof === 'only' && others.some((id) => !runs.some((r) => r.paneId === id && r.holdsOwn))) {
        c.unsure ??= [v.paneId, ...others]
        c.waiting = null
        continue
      }
      // ON RECORD AS SOMEBODY ELSE'S, OR AS UNKNOWN, from before harNES or this pane started: being the only one now is no proof.
      const elsewhere = v.is === 'owned' && v.proof === 'only' ? (this.deps.recordedUnder?.(c.file) ?? []).filter((id) => id !== v.paneId) : []
      if (v.is === 'owned' && elsewhere.length > 0) {
        c.unsure = [v.paneId, ...new Set(elsewhere.filter((id) => id !== null))]
        c.waiting = null
        // Not its closed owner's any more either: read as that one's, its new helpers were filed as stopped with it.
        c.owner = null
        continue
      }
      if (v.is === 'owned') {
        const of = runs.filter((r) => r.paneId === v.paneId)
        const open = live || v.proof === 'named' ? of.find((r) => r.closedAt === null) : undefined
        // A pane may have had several launches: the one it was opened in.
        const run = open ?? of.sort((x, y) => apart(x, c.beganAt) - apart(y, c.beganAt) || y.startedAt - x.startedAt)[0]
        if (run && this.give(c, run, v.proof, lockedAt)) facts = null
      } else if (!c.owner || (v.is !== 'none' && c.owner.run.closedAt !== null)) {
        // ITS OWNER IS GONE AND IT GOES ON in one of these: no longer the closed one's, or nobody reads it.
        c.owner = null
        // Still being looked up: said by nobody yet, unless it takes long.
        c.unsure = v.is === 'unsure' ? v.paneIds : null
        c.waiting = v.is === 'wait' ? v.paneIds : null
        c.openedAt = Math.max(c.beganAt, lockedAt ?? 0)
      }
    }
  }

  /** A chat that has its owner is judged again only on proof that it is somebody else's, or once its owner is gone and it goes on. */
  private openAgain(c: AgentChat, holder: Holder, lockedAt: number | null, live: boolean): boolean {
    const { run, proof } = c.owner!
    if (holder.by === 'pane') return holder.paneId !== run.paneId || proof !== 'held' || (live && run.closedAt !== null)
    if (holder.by === 'other') return false
    if (run.closedAt === null) return false
    if ([...this.runs.values()].some((r) => r.closedAt === null && c.id !== null && r.pane.reopened === c.id)) return true
    return lockedAt !== null ? lockedAt > run.closedAt : c.movedAt > run.closedAt + WAIT_MS
  }

  private factsOf(r: Run, chats: readonly AgentChat[]): PaneFacts {
    return {
      id: r.paneId,
      folders: this.foldersOf(r),
      startedAt: r.startedAt, closedAt: r.closedAt ?? r.downAt, slackMs: r.pane.kind === 'shell' ? TERMINAL_SLACK_MS : PANE_SLACK_MS,
      holdsOwn: r.holdsOwn, opened: r.closedAt === null ? (r.pane.reopened ?? null) : null, hasChat: chats.some((c) => c.owner?.run === r),
    }
  }

  private foldersOf(r: Run): readonly string[] {
    if (r.folders?.of !== r.pane.cwd) r.folders = { of: r.pane.cwd, all: [r.pane.cwd, realFolder(r.pane.cwd)].map((p) => p.normalize('NFC')) }
    return r.folders.all
  }

  private give(c: AgentChat, run: Run, proof: ChatProof, lockedAt: number | null): boolean {
    const was = c.owner
    // Proof is not given up for a guess about the same launch.
    if (was?.run === run && (was.proof === proof || !isProof(proof))) return false
    if (was?.run !== run) {
      const opened = Math.max(c.beganAt, lockedAt ?? 0)
      // Begun before this launch: opened again in it, some time after it started.
      c.openedAt = opened >= run.startedAt - TERMINAL_SLACK_MS ? opened : proof === 'named' ? run.startedAt : Date.now()
    }
    c.owner = { run, proof }
    c.unsure = null
    c.waiting = null
    log.info('chat-owner', { pane: run.paneId, chat: c.id, proof, moved: was !== null && was.run.paneId !== run.paneId })
    return true
  }

  /** Which of its own chats the pane is in. */
  private settlePane(r: Run): void {
    const own = this.chats().filter((c) => c.owner?.run === r)
    const c = chatOnScreen(own)
    // One opened since may be this pane's too: which it is in cannot be told, and the older one's words would be wrong.
    const moved = !r.holdsOwn && this.unsure().some((u) => u.unsure!.includes(r.paneId) && u.openedAt > (c?.openedAt ?? 0))
    const next = c && !moved ? { file: c.file, id: c.id, proof: c.owner!.proof } : null
    // A chat begun in it and not written to: there is nothing on disk to open again.
    if (r.downAt === null) {
      r.pane.chatUnwritten = [...(this.agents.get(r.adapter.id)?.locks ?? [])].some(([id, l]) =>
        l.holder.by === 'pane' && l.holder.paneId === r.paneId && l.at > (c?.openedAt ?? 0) && !this.agents.get(r.adapter.id)!.byId.has(id))
    }
    const was = r.pane.chat
    if (was?.file !== next?.file || was?.proof !== next?.proof) r.pane.chat = next
  }
}

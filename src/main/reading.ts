/**
 * WHAT EACH PANE IS DOING, as read from outside it: the session record on disk,
 * and what is running in a terminal. The slow half of watching a pane, on the
 * reading tick. See main/status for the fast half.
 *
 * The process table and the status drop-file are passed in, so none of this
 * needs Electron or a PTY to be tested.
 */

import { harnesHome } from './profiles'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { ADAPTERS, getAdapter } from '../agents'
import type { AgentAdapter, AgentReading, RecordReader } from '../agents/types'
import { NODE_FS } from '../agents/nodeFs'
import { AgentChats, type AgentChat, type LockHolder } from './agentChats'
import { contextPercentFromScreen } from '@core/context'
import { agentInForeground, askedOnLine, isAgentJob, type AgentCommand } from '@core/foreground'
import { sharedProjects } from '@core/branch'
import { sortMercs } from '@core/subagents'
import { fallbackTitle, projectSlug } from '@core/transcript'
import { realFolder, sessionSlug } from './realFolder'
import { log } from './log'
import { printBefore, readLinesFrom, type WatcherFiles } from './recordFile'
import { leftSession, bindingIsGuess, bindingOf, claimedSessionIds, nextPartySlot, noteFirstModel, type Pane } from './panes'
import { settleAdapterHelpers } from './adapterHelpers'
import { steadyFromWall, steadyNow } from '@core/steadyClock'
import { readToEnd } from './lastRead'
import { psStartMs, startedThen } from '@core/procStart'
import { SessionWatcher, projectsRootFor, type HelperOwner, type SessionReading } from './watcher'
import { readClaudePidStates, sessionsDirFor, type ClaudePidState, type PidFileDeps } from './claudePidFiles'
import { isDescendant } from '@core/claudePidFile'
import { rotateBinding, verifySessionRecord } from '@core/binding'
import { helperId, owedEnding, isActive, paneLabel, type OwnerProof, type QuestRecord } from '@core/quests'
import { readerKey, setBoardQuests, type QuestStore } from './quests'
import { lstartToMs, procSnapshots } from './liveness'
import type { ProcSnapshot } from '@core/liveness'
import type { Mercenary } from '@shared/types'

/** How often a record already found is searched for again, in case it changed. */
export const RECORD_RELOCATE_MS = 60_000
/** How long a new pane's record is searched for every pass. */
export const RECORD_YOUNG_MS = 120_000
/** How often after that, while none has turned up. */
export const RECORD_SEARCH_MS = 15_000
/** A record this long is parsed less often while it grows. */
export const RECORD_LARGE_BYTES = 5 * 1024 * 1024
export const RECORD_LARGE_EVERY_MS = 10_000

interface RecordMemo {
  owner: string
  file: string | null
  lookedAt: number
  stamp: string
  parsedAt: number
  reading: SessionReading | null
  /** How far an adapter with a `reader` has got through the record. */
  follow: RecordFollow | null
}
interface RecordFollow {
  reader: RecordReader
  offset: number
  print: string
}
const recordMemos = new WeakMap<Pane, RecordMemo>()

export interface ReaderDeps {
  panes: Map<string, Pane>
  ptyPid(id: string): number | null
  /** Null when it could not look, which is not the same as nothing running. */
  foregroundCommands(pids: number[]): Promise<Map<number, string[]> | null>
  shellCwds(pids: number[]): Promise<Map<number, string>>
  readContextFile(id: string): Promise<{ usedPercentage: number; windowSize: number } | null>
  isVisible(id: string): boolean
  readBranch(cwd: string): Promise<string | null>
  /** Something a watcher sees has moved. */
  changed(): void
  /** pid -> parent for every process. Omitted: pid files are matched by session id alone. */
  processParents?(): Promise<Map<number, number> | null>
  /** Test seams for the pid-file read. */
  pidFiles?: Omit<PidFileDeps, 'processParents' | 'ptyPid'>
  /**
   * When each of these processes started, `ps -o lstart` in UTC (core/binding verifySessionRecord).
   * Omitted or null: nothing can be verified, so no pane is bound to a session
   * it did not launch.
   */
  processStarts?(pids: number[]): Promise<Map<number, string> | null>
  /** The board's quest records. Omitted: each watcher keeps its own (tests). */
  quests?: QuestStore
  /** Where watchers keep their notice checkpoints. Omitted: ~/.harnes/cache/notices. */
  noticeDir?: string | null
  /**
   * The shared process sample (main/liveness procSnapshots), for re-checking
   * a demoted terminal's remembered hosts. Omitted: the app's own. Null: the
   * listing failed or was partial, which proves nothing.
   */
  procSnapshot?(): Promise<ProcSnapshot | null>
  /**
   * How the watchers this reader makes reach transcripts (recordFile
   * WatcherFiles): a pane's, and the host re-checks' one-off reads. Omitted:
   * the disk. A replay hands in a view frozen at its recorded moment.
   */
  watcherFiles?: WatcherFiles
  /** Which processes of a program hold a file under a folder open: whose each Codex chat is (main/agentChats). Omitted: nobody can say. */
  lockHolders?(program: string, dir: string): Promise<LockHolder[] | null>
}

export interface Reader {
  /** Read the branch of every pane sharing a project. Returns whether any moved. */
  refreshBranches(): Promise<boolean>
  refreshShells(): Promise<boolean>
  refreshPane(pane: Pane): Promise<boolean>
  /** Read Claude Code's pid file for every Claude pane. Returns whether any pane's moved. */
  refreshClaudePids(): Promise<boolean>
}

/**
 * Read a pane whose agent is not Claude Code.
 *
 * The watcher is Claude Code's reader - it tails a transcript and assembles
 * mercenaries from a second tree, neither of which another agent has. So an
 * adapter that does not `assign` gets a simpler loop: locate the record, read
 * it, parse it. Everything expensive about the watcher is absent because
 * everything it does is absent.
 */
export async function readViaAdapter(pane: Pane): Promise<SessionReading | null> {
  const adapter = getAdapter(pane.agentId)
  if (adapter.identity === 'assign') return null
  // Its pauses are measured on a clock that never goes back (core/steadyClock).
  const now = steadyNow()
  // A DIFFERENT CONVERSATION STARTS CLEAN. A terminal that ended one agent and started
  // another is the same Pane, in a folder that may have changed, on a new clock.
  const owner = `${pane.cwd}:${pane.startedAt}`
  const held = recordMemos.get(pane)
  const memo = held?.owner === owner
    ? held
    : { owner, file: null, lookedAt: -Infinity, stamp: '', parsedAt: -Infinity, reading: null, follow: null }
  recordMemos.set(pane, memo)
  // A SEARCH WALKS THE AGENT'S WHOLE HISTORY, synchronously, so it is not repeated
  // for an answer already held. Still looked for at the old pace while a pane is new
  // and its record has yet to appear.
  const young = now - steadyFromWall(pane.startedAt) < RECORD_YOUNG_MS
  const lookEvery = memo.file ? RECORD_RELOCATE_MS : young ? 0 : RECORD_SEARCH_MS
  if (now - memo.lookedAt >= lookEvery) {
    memo.lookedAt = now
    try {
      memo.file = adapter.locate(
        { cwd: pane.cwd, realCwd: realFolder(pane.cwd), sessionId: pane.id, startedAt: pane.startedAt, configDir: pane.configDir },
        NODE_FS,
      )
    } catch (err) {
      // A broken adapter must not take the board down with it - an agent that
      // cannot be read is a terminal that still works.
      log.error('adapter-locate', { pane: pane.id, agent: adapter.id, err: String(err) })
      memo.file = null
      return null
    }
  }
  if (!memo.file) return null
  return readRecord(memo, adapter, pane.id, now)
}

/** What this record says now, reading only what is new. Null: it is not there. */
async function readRecord(memo: RecordMemo, adapter: AgentAdapter, paneId: string | null, now: number): Promise<SessionReading | null> {
  const file = memo.file!
  const st = await fsp.stat(file).catch(() => null)
  if (!st) {
    memo.file = null
    memo.lookedAt = -Infinity
    return null
  }
  // UNCHANGED, nothing to do.
  const stamp = `${file}:${st.size}:${st.mtimeMs}`
  if (memo.reading && stamp === memo.stamp) return memo.reading
  let r: AgentReading
  if (adapter.reader) {
    try {
      r = await followRecord(memo, file, adapter.reader.bind(adapter))
    } catch (err) {
      // Lines may have gone in twice or not at all, so the next pass starts over.
      memo.follow = null
      log.once('warn', `follow:${file}`, 'record-follow-failed', { pane: paneId, agent: adapter.id, err: String(err) })
      return memo.reading
    }
  } else {
    // A long record that is growing is parsed whole each time, so it is parsed less
    // often rather than every second.
    if (memo.reading && st.size > RECORD_LARGE_BYTES && now - memo.parsedAt < RECORD_LARGE_EVERY_MS) return memo.reading
    let text: string
    try {
      text = await fsp.readFile(file, 'utf8')
    } catch {
      return null
    }
    try {
      r = adapter.parse(text)
    } catch (err) {
      log.error('adapter-parse', { pane: paneId, agent: adapter.id, err: String(err) })
      return null
    }
  }
  memo.stamp = stamp
  memo.parsedAt = now
  memo.reading = {
    title: r.title ?? null,
    model: r.model ?? null,
    effort: r.effort ?? null,
    stopReason: r.stopReason ?? null,
    lastTurnId: r.lastTurnId ?? null,
    tasksCompleted: r.tasksCompleted ?? 0,
    // No adapter backfills this yet; the stamp on Enter covers every agent.
    lastHumanAt: null,
    mercs: r.mercs ?? [],
    contextUsed: r.contextUsed ?? null,
    contextWindow: r.contextWindow ?? 0,
    contextInferred: r.contextInferred ?? false,
    access: r.access ?? null,
    ...(r.accessAt ? { accessAt: r.accessAt } : {}),
  }
  return memo.reading
}

/** The conversation a pane's adapter last read: its record, whose, and the composed reading it gave. */
interface AdapterRead { file: string; agentId: string; owner: HelperOwner; raw: SessionReading | null; print: string; reading: SessionReading | null }
const adapterReads = new WeakMap<Pane, AdapterRead>()

/** The record a pane's adapter is reading now, or null: not found yet. */
export const adapterFileOf = (pane: Pane): string | null => pane.chat !== undefined ? (pane.chat?.file ?? null) : adapterReads.get(pane)?.file ?? recordMemos.get(pane)?.file ?? null

const conversationOf = (file: string): string => path.basename(file).replace(/\.jsonl?$/, '')

/**
 * AN ADAPTER'S PANE, ITS HELPERS ON RECORD (main/adapterHelpers): what the
 * adapter read of this conversation, and what the records hold of the pane's
 * earlier ones. A conversation the pane moved on from is read to its end first.
 */
export async function readAdapterPane(pane: Pane, quests: QuestStore | undefined, since: number | null, b: ChatBoard | null = null): Promise<SessionReading | null> {
  if (b && getAdapter(pane.agentId).chats) return readChats(b, pane, quests, since)
  const raw = await readViaAdapter(pane)
  const file = recordMemos.get(pane)?.file ?? null
  if (!quests) return raw
  const was = adapterReads.get(pane)
  // NO RECORD YET: what it had before harNES started is still said.
  if (!file && !was) return getAdapter(pane.agentId).chats ? pastOnly(quests, pane) : null
  // A record not found this time is not a new conversation.
  if (!raw || !file) return raw
  if (was && was.file !== file) {
    adapterReads.delete(pane)
    if (await lastAdapterRead(was, quests, since)) quests.unfollowLater(conversationOf(was.file), pane.configDir, 0)
  }
  const owner = ownerOf(pane)
  quests.follow({ sessionId: conversationOf(file), profile: pane.configDir, slug: '', paneId: pane.id, label: owner.label ?? '', cwd: pane.cwd, guessed: owner.paneId === null, file, agentId: pane.agentId })
  const at: AdapterRead = { file, agentId: pane.agentId, owner, raw, print: '', reading: null }
  const now = adapterReads.get(pane)
  // The rows are the records' every time: a CLEAR or a look moves them too.
  const own = settleAdapterHelpers(raw.mercs, { sessionId: conversationOf(file), agentId: pane.agentId, owner, agentSince: since }, quests)
  const past = quests.frozenRows(pane.id, new Set([conversationOf(file)]))
  if (raw.mercs.length === 0 && past.length === 0) {
    adapterReads.set(pane, { ...at, reading: raw })
    return raw
  }
  const mercs = [...own, ...past]
  at.print = JSON.stringify(mercs)
  // An unchanged pane hands back the same reading.
  at.reading = now?.raw === raw && now.print === at.print && now.reading ? now.reading : { ...raw, mercs }
  adapterReads.set(pane, at)
  return at.reading
}

/** A pane whose agent has written nothing yet: the helpers of its earlier conversations, or null when it has none. */
function pastOnly(quests: QuestStore, pane: Pane, live: ReadonlySet<string> = new Set(), rows: readonly Mercenary[] = []): SessionReading | null {
  const mercs = [...rows, ...quests.frozenRows(pane.id, live)]
  const held = pane.lastReading
  // Something was said of it that no longer holds (a chat that proved to be another pane's): unsaid.
  if (mercs.length === 0 && !held) return null
  if (held && held.lastTurnId === null && held.model === null && JSON.stringify(held.mercs) === JSON.stringify(mercs)) return held
  return {
    title: null, model: null, effort: null, stopReason: null, lastTurnId: null, tasksCompleted: 0,
    lastHumanAt: null, mercs, contextUsed: null, contextWindow: 0, contextInferred: false,
  }
}

/** The chats of the board's Codex panes, and how far each record is read (createReader). */
let board: ChatBoard | null = null
const chatBoards = new WeakMap<ReaderDeps, ChatBoard>()
interface ChatBoard { chats: AgentChats; memos: Map<string, RecordMemo>; unsure: Mercenary[]; done: Set<string>; listed: Set<string>; pass: Promise<boolean> | null; since(pane: Pane): number | null }

function chatBoard(deps: ReaderDeps): ChatBoard {
  const memos = new Map<string, RecordMemo>()
  const chats = new AgentChats({ panes: deps.panes, ptyPid: deps.ptyPid, processParents: deps.processParents, lockHolders: deps.lockHolders, recordedUnder: (file) => deps.quests?.sessionRecords(conversationOf(file)).map((r) => r.paneId) ?? [] })
  return { chats, memos, unsure: [], done: new Set(), listed: new Set(), pass: null, since: (p) => agentSince(p, deps.ptyPid(p.id) !== null) }
}

/** Is this record read as one of the board's chats? */
export const boardReads = (file: string): boolean => board?.chats.reads(file) ?? false

const readChat = (b: ChatBoard, c: AgentChat): Promise<SessionReading | null> => {
  let memo = b.memos.get(c.file)
  if (!memo) b.memos.set(c.file, (memo = { owner: '', file: c.file, lookedAt: 0, stamp: '', parsedAt: -Infinity, reading: null, follow: null }))
  // A record that was away is looked for where it was.
  memo.file = c.file
  return readRecord(memo, c.adapter, c.owner?.run.paneId ?? null, steadyNow())
}

/** Put what this chat's record says of its helpers on record, as this owner's. Its rows, or null when it could not be read. */
async function settleChat(b: ChatBoard, c: AgentChat, quests: QuestStore, owner: HelperOwner, cwd: string, paneId: string, since: number | null): Promise<{ raw: SessionReading; rows: Mercenary[] } | null> {
  const sessionId = conversationOf(c.file)
  // On the list before it is read: a crash in the next moment must find it.
  quests.follow({ sessionId, profile: owner.profile, slug: '', paneId, label: owner.label ?? '', cwd, guessed: owner.paneId === null, file: c.file, agentId: c.adapter.id })
  const raw = await readChat(b, c)
  if (!raw) return null
  return { raw, rows: settleAdapterHelpers(raw.mercs, { sessionId, agentId: c.adapter.id, owner, agentSince: since }, quests) }
}

/**
 * A PANE WHOSE AGENT NAMES ITS OWN CHATS (Codex): what the chat it is in says,
 * and the helpers of every chat it has had. An earlier one is read for as long
 * as the pane is open: /new stops none of its helpers.
 */
async function readChats(b: ChatBoard, pane: Pane, quests: QuestStore | undefined, since: number | null): Promise<SessionReading | null> {
  const asked = steadyNow()
  await chatPass(b, quests)
  const now = b.chats.current(pane)
  if (!quests) return now ? readChat(b, now) : null
  const owner = ownerOf(pane)
  let raw: SessionReading | null = null
  let own: Mercenary[] = []
  const earlier: Mercenary[] = []
  const live = new Set<string>()
  // One that may be this pane's is not read as its own.
  let whole = !b.chats.unsure().some((c) => c.unsure!.includes(pane.id))
  for (const c of b.chats.ownedBy(pane.id)) {
    // Its pane may close again.
    b.done.delete(c.file)
    const got = await settleChat(b, c, quests, owner, pane.cwd, pane.id, since)
    if (!got) {
      whole = false
      continue
    }
    if (c === now) {
      raw = got.raw
      own = got.rows
      live.add(conversationOf(c.file))
    } else if (got.rows.some((m) => m.state === 'working' || m.state === 'joined')) {
      // Read just now, so its rows are as good as the newest chat's.
      earlier.push(...got.rows)
      live.add(conversationOf(c.file))
    }
  }
  const was = adapterReads.get(pane)
  if (now && !raw) return null
  if (whole) readWhole.set(pane, asked)
  if (!now || !raw) return pastOnly(quests, pane, live, earlier)
  const past = [...earlier, ...quests.frozenRows(pane.id, live)]
  const at: AdapterRead = { file: now.file, agentId: pane.agentId, owner, raw, print: '', reading: raw }
  if (raw.mercs.length > 0 || past.length > 0) {
    const mercs = [...own, ...past]
    at.print = JSON.stringify(mercs)
    // An unchanged pane hands back the same reading.
    at.reading = was?.raw === raw && was.print === at.print && was.reading ? was.reading : { ...raw, mercs }
  }
  adapterReads.set(pane, at)
  return at.reading
}

/** When every chat of a pane was last read, by when that read was asked for. */
const readWhole = new WeakMap<Pane, number>()
/** Has every chat of this pane been read since then? What a quit may say it stopped (main/index freshHelperReadings). */
export const chatsReadSince = (pane: Pane, at: number): boolean => (readWhole.get(pane) ?? -Infinity) >= at

/** Find the chats (the panes of one pass ask together, and share it), and read those no open pane reads: one that may be any of several panes', and those of panes that have gone. */
function chatPass(b: ChatBoard, quests: QuestStore | undefined, fresh = false): Promise<boolean> {
  if (b.pass) return fresh ? b.pass.then(() => chatPass(b, quests, true)) : b.pass
  b.pass = (async () => {
    b.chats.look()
    if (!quests) return false
    // ON THE LIST BEFORE ITS OWNER IS KNOWN: a quit in the next moment finds it.
    for (const c of b.chats.waiting()) {
      const pane = b.chats.paneOf(c.waiting![0]!)
      if (pane) quests.follow({ sessionId: conversationOf(c.file), profile: null, slug: '', paneId: pane.id, label: ownerOf(pane).label ?? '', cwd: c.cwd, guessed: c.waiting!.length > 1, file: c.file, agentId: c.adapter.id })
      b.listed.add(c.file)
    }
    for (const file of b.listed) {
      if (b.chats.waiting().some((c) => c.file === file)) continue
      b.listed.delete(file)
      // It turned out to be nobody's here.
      if (!b.chats.reads(file) && !b.chats.left().some((l) => l.chat.file === file)) quests.unfollowLater(conversationOf(file), null, 0)
    }
    const rows: Mercenary[] = []
    for (const c of b.chats.unsure()) {
      const panes = c.unsure!.map((id) => b.chats.paneOf(id)).filter((p): p is Pane => p !== null)
      const label = panes.map((p) => ownerOf(p).label).filter(Boolean).join(' OR ') || null
      const open = panes.some((p) => b.chats.isOpen(p))
      // It went with its agent once none of them runs the agent it may have been started by.
      const since = panes.map((p) => (b.chats.isOpen(p) ? b.since(p) : Number.POSITIVE_INFINITY))
      const all = b.chats.wentWithOne(c) ? Number.POSITIVE_INFINITY : since.includes(null) ? null : Math.min(...(since as number[]))
      // All of them gone: read once more to its end, and from the records after that.
      if (!open && b.done.has(c.file)) continue
      const got = await settleChat(b, c, quests, { paneId: null, generation: null, proof: 'ambiguous', label, profile: null }, c.cwd, c.unsure![0]!, all)
      // One that is on record under a pane from before is drawn there.
      const owned = new Set(quests.sessionRecords(conversationOf(c.file)).filter((r) => r.paneId !== null).map((r) => r.nativeId))
      if (!open) {
        if (got || !fs.existsSync(c.file)) b.done.add(c.file)
        if (got) quests.unfollowLater(conversationOf(c.file), null, 0)
        continue
      }
      b.done.delete(c.file)
      rows.push(...(got?.rows ?? []).filter((m) => !owned.has(helperId(m.agentId))).map((m) => ({ ...m, owner: { state: 'unknown' as const, label } })))
    }
    for (const { chat, pane, gone } of b.chats.left()) {
      if (b.done.has(chat.file)) continue
      const over = gone || b.chats.over(chat)
      const got = await settleChat(b, chat, quests, ownerOf(pane), pane.cwd, pane.id, over ? Number.POSITIVE_INFINITY : null)
      if (!gone) continue
      // One that could not be read is tried again.
      if (got || !fs.existsSync(chat.file)) b.done.add(chat.file)
      if (got) quests.unfollowLater(conversationOf(chat.file), pane.configDir, 0)
    }
    const moved = JSON.stringify(rows) !== JSON.stringify(b.unsure)
    b.unsure = rows
    return moved
  })().finally(() => { b.pass = null })
  return b.pass
}

/** One conversation's record read whole, by a reader of its own. */
async function lastAdapterRead(was: Pick<AdapterRead, 'file' | 'agentId' | 'owner'>, quests: QuestStore, since: number | null): Promise<boolean> {
  const adapter = getAdapter(was.agentId)
  try {
    const memo: RecordMemo = { owner: '', file: was.file, lookedAt: 0, stamp: '', parsedAt: 0, reading: null, follow: null }
    const r = adapter.reader ? await followRecord(memo, was.file, adapter.reader.bind(adapter)) : adapter.parse(await fsp.readFile(was.file, 'utf8'))
    settleAdapterHelpers(r.mercs ?? [], { sessionId: conversationOf(was.file), agentId: was.agentId, owner: was.owner, agentSince: since }, quests)
    return true
  } catch (err) {
    log.once('warn', `adapter-last:${was.file}`, 'last-read-failed', { err: String(err) })
    // Not there any more: nothing left to read.
    return (err as NodeJS.ErrnoException)?.code === 'ENOENT'
  }
}

/** A conversation no pane is on any more, read whole (main/owedReads). False: it could not be read. */
export const readAdapterSession = (s: { file: string; agentId: string; owner: HelperOwner }, quests: QuestStore): Promise<boolean> => lastAdapterRead(s, quests, Number.POSITIVE_INFINITY)

/** The pane is gone: the conversation it was on, read to its end (main/paneRemoval). */
export async function lastAdapterReadOf(pane: Pane, quests: QuestStore): Promise<void> {
  // Its last chat may have begun a moment ago: looked for now, and every one of its chats read to its end.
  if (board && getAdapter(pane.agentId).chats) return void await chatPass(board, quests, true)
  const file = recordMemos.get(pane)?.file ?? null
  const was = adapterReads.get(pane) ?? (file ? { file, agentId: pane.agentId, owner: ownerOf(pane), raw: null, print: '', reading: null } : null)
  // Nothing runs in it any more.
  if (was && await lastAdapterRead(was, quests, Number.POSITIVE_INFINITY)) quests.unfollowLater(conversationOf(was.file), pane.configDir, 0)
}

/**
 * Read only what a record has gained since last time. The reading passes cannot
 * overlap, so nothing else is feeding this reader while it waits on the file.
 *
 * A RECORD THAT WAS REPLACED, not added to, starts over. See printBefore.
 */
async function followRecord(memo: RecordMemo, file: string, reader: () => RecordReader): Promise<AgentReading> {
  const held = memo.follow
  const same = held !== null && await printBefore(file, held.offset) === held.print
  const follow = same ? held : { reader: reader(), offset: 0, print: '' }
  memo.follow = follow
  const { end, rest } = await readLinesFrom(file, follow.offset, (line) => follow.reader.feed(line))
  follow.offset = end
  // A last line with no newline yet may still be being written. Half an object never
  // parses, so one that does parse is whole, and is not left waiting for a newline
  // that may never come.
  const last = rest.toString('utf8')
  if (isWholeJson(last)) {
    follow.reader.feed(last)
    follow.offset += rest.length
  }
  follow.print = await printBefore(file, follow.offset) ?? ''
  return follow.reader.reading()
}

function isWholeJson(text: string): boolean {
  if (!text.trim()) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/**
 * The commands the installed adapters launch, for matching against a shell.
 *
 * READ FROM THE REGISTRY rather than written down here: an agent's binary is
 * the adapter's business, and a second copy of `claude` in this file is a second
 * thing to update when a fork adds an agent - which is exactly what the registry
 * exists to prevent.
 */
function adapterCommands(): AgentCommand[] {
  return ADAPTERS.map((a) => ({
    id: a.id,
    command: a.launch({ sessionId: '', resume: false, model: null }).command,
  }))
}

/**
 * Find the transcript a hand-started Claude Code just began writing.
 *
 * A loaded pane does not need this: harNES dictates its session id, so it
 * knows the path before the process exists. A session somebody started by typing
 * `claude` named ITSELF, so the only way to know which record is this pane's is
 * to look for one that appeared in this directory after the pane started and is
 * not already spoken for.
 *
 * Deliberately narrow. It refuses anything older than the moment the agent
 * appeared in the foreground, so the pane cannot adopt a transcript from
 * yesterday's session in the same folder and report someone else's context as
 * its own.
 */
export async function discoverTranscript(pane: Pane, panes: Iterable<Pane>): Promise<string | null> {
  const all = await newTranscripts(pane, panes)
  return all?.[0] ?? null
}

/**
 * Every unclaimed transcript in the pane's folder written since its agent
 * appeared, newest first. Null when the folder could not be read for a
 * reason other than not being there yet.
 */
async function newTranscripts(pane: Pane, panes: Iterable<Pane>): Promise<string[] | null> {
  const dir = path.join(projectsRootFor(pane.configDir), projectSlug(realFolder(pane.cwd)))
  const claimed = claimedSessionIds(panes)
  const found: Array<{ id: string; mtime: number }> = []
  let names: string[]
  try {
    names = await fsp.readdir(dir)
  } catch (err) {
    // The directory does not exist until the agent writes its first line.
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null
  }
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const id = name.slice(0, -'.jsonl'.length)
    if (claimed.has(id)) continue
    try {
      const st = await fsp.stat(path.join(dir, name))
      // A minute of slack: the pane notices the process a tick or so after the
      // agent started, and the file is written in between.
      if (st.mtimeMs < pane.startedAt - 60_000) continue
      found.push({ id, mtime: st.mtimeMs })
    } catch {
      return null
    }
  }
  return found.sort((a, b) => b.mtime - a.mtime).map((x) => x.id)
}

/** When the last look that found no agent in a terminal began. */
const bareAt = new WeakMap<Pane, number>()
/** An agent is in the process list this soon after the ENTER that ran it. */
const RUNS_WITHIN_MS = 2_000

/**
 * Notice an agent starting or stopping inside a shell pane.
 *
 * The whole feature in one loop: ask each terminal what is running in front of
 * it, and if the answer changed, change what the pane is presented as.
 */
async function refreshShells(deps: ReaderDeps, wanted: () => boolean): Promise<boolean> {
  const { panes, ptyPid, foregroundCommands, shellCwds } = deps
  const shells = [...panes.values()].filter((p) => p.kind === 'shell')
  // HELD HELPERS' HOSTS, ON EVERY BOARD: an all-agent board holds
  // older sessions' helpers after a restore too, so the re-check runs before
  // the no-terminal return (it keeps its own pace: recheckHeld).
  if (shells.length === 0) return recheckHeld(deps)
  if (!wanted()) return false
  // HELD HELPERS OF A BACKGROUNDED AGENT: their host, re-checked on this look.
  const rechecked = await recheckHeld(deps)

  const looked = Date.now()
  const pids = new Map<number, Pane>()
  for (const pane of shells) {
    const pid = ptyPid(pane.id)
    if (pid !== null) pids.set(pid, pane)
  }
  const [foreground, cwds] = await Promise.all([
    foregroundCommands([...pids.keys()]),
    // Only a terminal that is its own can have moved. See below.
    shellCwds([...pids].filter(([, pane]) => !pane.running).map(([pid]) => pid)),
  ])
  // COULD NOT LOOK, so nothing changes. A timed-out `ps` read as "nothing
  // running" demoted every pane at once on a busy machine, and each re-promotion
  // reread whole transcripts, which kept the machine busy.
  if (foreground === null) return rechecked
  const commands = adapterCommands()
  let changed = rechecked

  for (const [pid, pane] of pids) {
    // WHERE THE TERMINAL IS NOW, before asking what is running in it. A shell
    // opened in one directory and `cd`-ed into another launches its agent in the
    // second, so promoting on the launch directory named the pane after $HOME and
    // then hunted for its transcript under the wrong project entirely - a party
    // member with your username for a name and no gauge, no title, no quests.
    //
    // Only while the terminal is its own: an agent in the foreground cannot move
    // the shell, and re-reading the directory under a live session would invite a
    // pane to change project mid-conversation.
    const here = cwds.get(pid)
    if (!pane.running && here && here !== pane.cwd) {
      pane.cwd = here
      changed = true
    }

    const found = agentInForeground(foreground.get(pid) ?? [], commands)
    pane.agentJob = found !== null && isAgentJob(foreground.get(pid) ?? [], found)
    if (found !== pane.running) {
      if (found) {
        // PROMOTED. It takes the class and the agent it is actually running, as a load would have given it, and
        // KEEPS ITS NUMBER: counted among the others it went from P3 to P4. 0 is a board saved before terminals had one.
        // STARTED, NOT ASKED ANYTHING (2026-12-23): the ENTER that ran it was the shell's and no prompt, or its banner reads
        // WORKING and then DONE. From here on as a pane harNES starts itself ('boot'). Left as it was when in doubt: a
        // second ENTER that may be a prompt already, a question on the line, an agent back from Ctrl-Z.
        if (!pane.suspended && (pane.promptBefore ?? 0) < (bareAt.get(pane) ?? pane.startedAt) - RUNS_WITHIN_MS && !askedOnLine(foreground.get(pid) ?? [], found)) {
          pane.settle.reset()
          pane.settle.caused('boot', steadyNow())
        }
        pane.suspended = false
        pane.running = found
        pane.agentId = found
        if (pane.slot === 0) pane.slot = nextPartySlot(panes.values())
        pane.archetype = null
        pane.firstModel = null
        pane.startedAt = Date.now()
        pane.stateSince = null
        pane.seenAt = Date.now()
        // Back in the foreground: its sessions are read again, not re-checked from outside.
        heldHosts.delete(pane)
        log.info('pane-promoted', { pane: pane.id, agent: found, cwd: pane.cwd })
      } else {
        // DEMOTED, and everything the party membership implied goes with it. A
        // reading left behind would keep reporting a context gauge for a
        // conversation that has ended. ITS HELPERS STAY: read one
        // last time, then listed from the records under this pane (endedRows)
        // until cleared, the pane promoted or closed. LEAVING THE FOREGROUND
        // IS NOT AN EXIT: a session is read as ended only when the
        // process it was proved to run in is verified gone. A backgrounded
        // agent (Ctrl-Z), a guessed transcript or an unknown host ends
        // nothing: its helpers keep what their records prove, held.
        const gone = await goneHosts(deps, pane)
        const held = heldHostsOf(pane, gone)
        await endSessionsOf(deps, pane, gone)
        hosts.delete(pane)
        if (held.length) heldHosts.set(pane, held)
        else heldHosts.delete(pane)
        if (pane.watcher) leftSession(pane, pane.watcher)
        pane.watcher?.dispose()
        for (const w of pane.retired ?? []) w.dispose()
        pane.retired = []
        pane.watcher = null
        pane.running = null
        pane.adoptedId = null
        pane.lastReading = endedReading(deps, pane)
        pane.firstModel = null
        // ITS NUMBER STAYS: a terminal has one of its own from birth. At 0 its card said P0 and moved to the front, and its quests said P0.
        pane.gate.reset()
        pane.settle.reset()
        pane.hold.reset()
        log.info('pane-demoted', { pane: pane.id })
      }
      changed = true
    }

    if (!found) bareAt.set(pane, looked)

    // The transcript appears a moment after the process does, so the search runs
    // every tick until it finds one rather than once at promotion.
    if (pane.running && !pane.watcher && getAdapter(pane.agentId).identity === 'assign') {
      const found = await sessionOfShell(deps, pane)
      if (found) {
        const { sessionId, proof } = found
        // The agent's name for this conversation, which is what reopens it after
        // a restart. See Pane.adoptedId and resumableShell.
        // The binding first: bindingOf reads a pane with an adopted id and no
        // binding as an old guess.
        pane.binding = rotateBinding(bindingOf(pane), sessionId, proof, Date.now())
        pane.adoptedId = sessionId
        pane.watcher = newWatcher(deps, pane, sessionId)
        pane.watcher.start()
        log.info('pane-adopted', { pane: pane.id, session: sessionId, cwd: pane.cwd, proof, generation: pane.binding.generation })
        changed = true
      }
    }
  }
  return changed
}

const noticesOf = (deps: Pick<ReaderDeps, 'noticeDir'>): string | null => (deps.noticeDir === undefined ? path.join(harnesHome(), 'cache', 'notices') : deps.noticeDir)

/** How long a session read to its end stays on the list of those followed (main/owedReads SETTLE_MS). */
const LET_GO_MS = 3 * 60_000
/** At most this many pages are read to bring an ended session's helpers to its end. */
const ENDED_READ_PAGES = 12

/**
 * THE PROCESS EACH PROVED SESSION OF A TERMINAL RAN IN: its pid and
 * birth, from the session record verified when the binding was made or
 * proved (core/binding). Only these are evidence that a session's helpers
 * lost their host; a guessed session has none.
 */
const hosts = new WeakMap<Pane, Map<string, { pid: number; start: string; birth: number | null }>>()

/** Keep the verified process of one of the pane's sessions. */
/**
 * THE AGENT PROCESS PROVED TO RUN IN THIS PANE, by its pid and its start as its
 * own session record words it. What it writes later is the pane's, though the
 * process list cannot be read then: a /clear while `ps` fails.
 */
/** `birth`: its start as harNES's own `ps` gave it when it was proved; the record's text does not say its zone. */
const provedHosts = new WeakMap<Pane, { pid: number; start: string; birth: number | null }>()
const hostTried = new WeakMap<Pane, number>()
/** How often a proof that could not be had is tried again. */
const HOST_TRY_MS = 10_000

/** Prove the process behind the session this pane was launched on, once: until `ps` fails nothing else asks. */
async function proveHost(deps: ReaderDeps, pane: Pane, state: ClaudePidState): Promise<void> {
  const start = state.record?.procStart
  const had = provedHosts.get(pane)
  if (!start || (had?.pid === state.pid && had.start === start)) return
  const now = steadyNow()
  if (now - (hostTried.get(pane) ?? -Infinity) < HOST_TRY_MS) return
  hostTried.set(pane, now)
  const root = deps.ptyPid(pane.id)
  const parents = root === null || !deps.processParents ? null : await deps.processParents().catch(() => null)
  if (root === null || !parents || !isDescendant(state.pid, root, parents)) return
  const verdict = await verifyState(deps, pane, { ...state, inPane: true })
  if (verdict.ok) provedHosts.set(pane, { pid: state.pid, start, birth: verdict.birth })
}

function noteHost(pane: Pane, sessionId: string, state: Pick<ClaudePidState, 'pid' | 'record'>, birth: number | null): void {
  const start = state.record?.procStart
  if (!start) return
  provedHosts.set(pane, { pid: state.pid, start, birth })
  let m = hosts.get(pane)
  if (!m) hosts.set(pane, (m = new Map()))
  m.set(sessionId, { pid: state.pid, start, birth })
}

/**
 * THE PANE'S SESSIONS WHOSE HOST IS VERIFIED GONE: its pid is no longer
 * listed, or now belongs to a process born at another time. A session with
 * no verified host, or a listing that failed, is not among them.
 */
async function goneHosts(deps: ReaderDeps, pane: Pane): Promise<Set<string>> {
  const out = new Set<string>()
  const m = hosts.get(pane) ?? new Map<string, { pid: number; start: string }>()
  const all = [pane.watcher, ...(pane.retired ?? [])].filter((w): w is SessionWatcher => !!w)
  // A REMEMBERED HOST (proved binding): its pid and start, as verified then.
  const proved = all.filter((w) => !w.ownerUnproven)
  const known = proved.map((w) => [w.sessionId, m.get(w.sessionId)] as const).filter((x): x is readonly [string, { pid: number; start: string }] => !!x[1])
  if (known.length && deps.processStarts) {
    const starts = await deps.processStarts([...new Set(known.map(([, h]) => h.pid))]).catch(() => null)
    if (starts) {
      for (const [session, h] of known) {
        const live = starts.get(h.pid)
        const birth = live ? psStartMs(live) : null
        // Claude Code's text is in the zone the Mac was in then. One of ours that cannot be read proves nothing.
        if (!live || (birth !== null && !startedThen(h.start, birth))) out.add(session)
      }
    }
  }
  // ANY OTHER SESSION, GUESSED OR NOT: its own session records,
  // against the shared process sample. No record, or one that cannot be
  // checked, proves nothing: held.
  const byProfile = new Map<string | null, Promise<Map<string, RecordedHost[]> | null>>()
  const named: Array<[string, RecordedHost[]]> = []
  for (const w of all) {
    if (out.has(w.sessionId) || (m.has(w.sessionId) && !w.ownerUnproven)) continue
    let recs = byProfile.get(w.profile)
    if (!recs) byProfile.set(w.profile, (recs = recordedHosts(deps, w.profile)))
    const list = (await recs)?.get(w.sessionId) ?? []
    if (list.length) named.push([w.sessionId, list])
  }
  // The sample is taken only for a session some record names.
  const snap = named.length ? await takeSnapshot(deps) : null
  if (snap) for (const [session, list] of named) if (hostState(list, snap) === 'gone') out.add(session)
  return out
}

/** One session record's process: its pid, its birth (epoch ms; null when it states none) and folder. */
interface RecordedHost {
  pid: number
  birth: number | null
  /** Its start as Claude Code wrote it, in the zone the Mac was in then. */
  start: string | null
  cwd: string | null
}

/** The shared process sample (main/liveness), or the test's. Null: the listing failed or was partial. */
function takeSnapshot(deps: ReaderDeps): Promise<ProcSnapshot | null> {
  return (deps.procSnapshot ?? (() => procSnapshots.take(HELD_FRESH_MS)))().catch(() => null)
}

/**
 * EVERY SESSION RECORD OF A PROFILE, by session: Claude Code's
 * `sessions/<pid>.json`, live or not (a record outlives its process). The
 * birth is the record's `procStart` (`ps -o lstart`), else its `startedAt`.
 * Null: the folder could not be listed, which proves nothing.
 */
async function recordedHosts(deps: ReaderDeps, profile: string | null): Promise<Map<string, RecordedHost[]> | null> {
  const listDir = deps.pidFiles?.listDir ?? ((d: string) => fsp.readdir(d))
  const readFile = deps.pidFiles?.readFile ?? ((f: string) => fsp.readFile(f, 'utf8'))
  const dir = sessionsDirFor(profile, deps.pidFiles?.home?.() ?? os.homedir())
  let names: string[]
  try {
    names = await listDir(dir)
  } catch {
    return null
  }
  const out = new Map<string, RecordedHost[]>()
  await Promise.all(names.filter((n) => /^\d+\.json$/.test(n)).map(async (n) => {
    try {
      const o = JSON.parse(await readFile(path.join(dir, n))) as Record<string, unknown>
      const pid = o['pid']
      const sid = o['sessionId']
      // The filename is the pid; a record of a background job is not a terminal's session.
      if (typeof pid !== 'number' || `${pid}.json` !== n || typeof sid !== 'string' || !sid) return
      if (typeof o['kind'] === 'string' && o['kind'] !== 'interactive') return
      const start = typeof o['procStart'] === 'string' && lstartToMs(o['procStart']) !== null ? o['procStart'] : null
      const birth = (start ? lstartToMs(start) : null) ?? (typeof o['startedAt'] === 'number' && Number.isFinite(o['startedAt']) ? o['startedAt'] : null)
      const list = out.get(sid) ?? []
      list.push({ pid, birth, start, cwd: typeof o['cwd'] === 'string' ? o['cwd'] : null })
      out.set(sid, list)
    } catch {
      // A torn record says nothing.
    }
  }))
  return out
}

/** How far a record's stated birth may be from the process's (its `startedAt` is the program's own start). */
const BIRTH_SLACK_MS = 5_000

/**
 * A SESSION'S HOST, FROM ITS RECORDS: alive when a record's pid is
 * in the sample with that birth; unknown with no record, or when a listed
 * pid's birth cannot be compared; gone when every record's pid is either not
 * listed or listed with another birth.
 */
function hostState(recs: readonly RecordedHost[], snap: ProcSnapshot): 'alive' | 'gone' | 'unknown' {
  if (recs.length === 0) return 'unknown'
  let unknown = false
  for (const r of recs) {
    const row = snap.rows.get(r.pid)
    if (!row) continue
    if (r.birth === null || row.birth === null) unknown = true
    else if (r.start ? startedThen(r.start, row.birth, BIRTH_SLACK_MS) : Math.abs(row.birth - r.birth) <= BIRTH_SLACK_MS) return 'alive'
  }
  return unknown ? 'unknown' : 'gone'
}

/** A demoted terminal's proved session whose host was alive when it left the foreground: re-checked on each look. */
interface HeldHost {
  sessionId: string
  profile: string | null
  slug: string
  root: string
  owner: import('./watcher').HelperOwner
  pid: number
  start: string
}

/** Per demoted terminal, its sessions held for want of proof. */
const heldHosts = new Map<Pane, HeldHost[]>()

/** The pane's proved sessions not ended now that have a remembered host: held, to be re-checked. */
function heldHostsOf(pane: Pane, gone: ReadonlySet<string>): HeldHost[] {
  const m = hosts.get(pane)
  if (!m) return []
  const owner = ownerOf(pane)
  const out: HeldHost[] = []
  for (const w of [pane.watcher, ...(pane.retired ?? [])]) {
    if (!w || w.ownerUnproven || gone.has(w.sessionId)) continue
    const h = m.get(w.sessionId)
    if (h) out.push({ sessionId: w.sessionId, profile: w.profile, slug: w.projectSlug, root: projectsRootFor(pane.configDir), owner, pid: h.pid, start: h.start })
  }
  return out
}

/** How fresh a shared process sample the re-check accepts (the shells' own freshness, so one `ps` serves both). */
const HELD_FRESH_MS = 10_000

/**
 * A BACKGROUNDED AGENT KILLED LATER: while a demoted terminal holds
 * helpers of a session whose host is remembered, that host is looked for in
 * the shared process sample. Verified gone (its pid not listed, or listed
 * with another birth), the session is ended as the proved-gone demotion ends
 * it: read once with no agent running, then what is still at work ends as
 * its session ended, on the time of the look that proved it. A failed or
 * partial listing, or a birth that cannot be read, proves nothing.
 */
async function recheckHeld(deps: ReaderDeps): Promise<boolean> {
  const a = await recheckHeldHosts(deps)
  // The records' look: one at a time per reader, and not more often than the sample refreshes.
  const prev = heldLooks.get(deps)
  const now = steadyNow()
  if (prev && (prev.running || now - prev.at < HELD_FRESH_MS / 2)) return a
  const look = { at: now, running: true }
  heldLooks.set(deps, look)
  try {
    return (await recheckRecorded(deps)) || a
  } finally {
    look.running = false
  }
}

/** When each reader last looked at its held helpers' session records. */
const heldLooks = new WeakMap<ReaderDeps, { at: number; running: boolean }>()

/**
 * HELD HELPERS WITH NO REMEMBERED HOST: every helper record still
 * at work that no refreshing watcher reads (a demoted terminal's, a guessed
 * session's, OWNER UNKNOWN), guessed binding or not. Its session's host is
 * looked for in its own session records against the shared process sample;
 * verified gone, the session is ended as a proved-gone demotion ends it, on
 * the time of the look. No record, a folder that cannot be listed or a birth
 * that cannot be compared proves nothing: held.
 */
async function recheckRecorded(deps: ReaderDeps): Promise<boolean> {
  const quests = deps.quests
  if (!quests?.heldHelpers) return false
  const remembered = new Set([...heldHosts.values()].flat().map((h) => readerKey(h.sessionId, h.profile)))
  const groups = new Map<string, QuestRecord[]>()
  for (const r of quests.heldHelpers(readerSessions(deps.panes.values()))) {
    const k = readerKey(r.sessionId!, r.profile)
    if (remembered.has(k)) continue
    const list = groups.get(k) ?? []
    list.push(r)
    groups.set(k, list)
  }
  if (groups.size === 0) return false
  const byProfile = new Map<string | null, Promise<Map<string, RecordedHost[]> | null>>()
  const recordsOf = (profile: string | null) => {
    let p = byProfile.get(profile)
    if (!p) byProfile.set(profile, (p = recordedHosts(deps, profile)))
    return p
  }
  // Only sessions some record names: the sample is not taken for nothing.
  const named: Array<[string, QuestRecord[], RecordedHost[]]> = []
  for (const [k, list] of groups) {
    const r0 = list[0]!
    const recs = (await recordsOf(r0.profile))?.get(r0.sessionId!) ?? []
    if (recs.length) named.push([k, list, recs])
  }
  if (named.length === 0) return false
  const snap = await takeSnapshot(deps)
  if (!snap) return false
  let changed = false
  for (const [k, list, recs] of named) {
    if (hostState(recs, snap) !== 'gone') continue
    const r0 = list[0]!
    // Where its transcript is read from: a watcher of this board that read it (a demoted pane keeps none in the app), else its profile's folder.
    const known = [...deps.panes.values()].flatMap((p) => [p.watcher, ...(p.retired ?? [])]).find((w) => !!w && w.sessionId === r0.sessionId && (w.profile ?? null) === (r0.profile ?? null))
    const slug = known?.projectSlug ?? (typeof r0.extra?.['slug'] === 'string' ? (r0.extra['slug'] as string) : recs[0]?.cwd ? projectSlug(realFolder(recs[0].cwd)) : null)
    const root = known?.projectsDir ?? projectsRootFor(r0.profile)
    // Read once more only where its transcript is: a read that finds nothing would take the helper for lost.
    const transcript = slug ? path.join(root, slug, `${r0.sessionId}.jsonl`) : null
    if (transcript && (deps.watcherFiles ? await deps.watcherFiles.exists(transcript) : fs.existsSync(transcript))) {
      const owner: HelperOwner = r0.paneId ? { paneId: r0.paneId, generation: r0.generation, proof: r0.ownerProof, label: r0.ownerLabel, profile: r0.profile } : { paneId: null, generation: null, proof: 'ambiguous', label: r0.ownerLabel, profile: r0.profile }
      await readToEnd({ sessionId: r0.sessionId!, slug: slug!, root, owner, noticeDir: noticesOf(deps), files: deps.watcherFiles }, quests, deps.changed)
    }
    let n = 0
    for (const paneId of new Set(list.map((r) => r.paneId ?? ''))) n += quests.endSessions(paneId, new Set([k]), snap.wall)
    log.info('held-session-host-gone', { session: r0.sessionId, n })
    changed = true
  }
  if (changed) for (const p of deps.panes.values()) if (p.kind === 'shell' && !p.running) p.lastReading = endedReading(deps, p)
  return changed
}

async function recheckHeldHosts(deps: ReaderDeps): Promise<boolean> {
  const quests = deps.quests
  for (const [pane, list] of [...heldHosts]) {
    // Closed, or back at work: nothing to re-check.
    if (deps.panes.get(pane.id) !== pane || pane.running) {
      heldHosts.delete(pane)
      continue
    }
    // Only while a helper of the session is still held.
    const still = quests ? list.filter((h) => quests.sessionRecords(h.sessionId, h.profile).some((r) => r.kind === 'helper' && r.paneId === pane.id && r.detachedAt === null && isActive(r))) : []
    if (still.length) heldHosts.set(pane, still)
    else heldHosts.delete(pane)
  }
  if (!quests || heldHosts.size === 0) return false
  const snap = await (deps.procSnapshot ?? (() => procSnapshots.take(HELD_FRESH_MS)))().catch(() => null)
  if (!snap) return false
  let changed = false
  for (const [pane, list] of [...heldHosts]) {
    const gone = list.filter((h) => {
      const row = snap.rows.get(h.pid)
      if (!row) return true
      return row.birth !== null && !startedThen(h.start, row.birth)
    })
    if (gone.length === 0) continue
    const keys = new Set<string>()
    for (const h of gone) {
      keys.add(readerKey(h.sessionId, h.profile))
      await readToEnd({ sessionId: h.sessionId, slug: h.slug, root: h.root, owner: h.owner, noticeDir: noticesOf(deps), files: deps.watcherFiles }, quests, deps.changed)
    }
    const n = quests.endSessions(pane.id, keys, snap.wall)
    log.info('pane-held-host-gone', { pane: pane.id, sessions: keys.size, n })
    const left = list.filter((h) => !gone.includes(h))
    if (left.length) heldHosts.set(pane, left)
    else heldHosts.delete(pane)
    pane.lastReading = endedReading(deps, pane)
    changed = true
  }
  return changed
}

/**
 * THE PANE'S AGENT LEFT THE FOREGROUND: each session it was
 * reading is read one last time. One whose host is verified gone (`gone`) is
 * read with no agent running (agentSince +Infinity), so a helper whose record
 * proves an end keeps it and one cut off mid-work reads as its session ended;
 * what a read could not reach is ended the same way from the records
 * (QuestStore.endSessions). Any other session ends nothing: its helpers keep
 * what their records prove, and one at work is listed held (frozenRows,
 * ownerlessRows), not confirmed and not busy.
 */
async function endSessionsOf(deps: ReaderDeps, pane: Pane, gone: ReadonlySet<string>): Promise<void> {
  if (!deps.quests || !pane.watcher) return
  const all = [pane.watcher, ...(pane.retired ?? [])]
  const keys = new Set<string>()
  pane.watcher.setOwner?.(ownerOf(pane))
  for (const w of all) {
    const ended = gone.has(w.sessionId)
    if (ended) keys.add(readerKey(w.sessionId, w.profile))
    try {
      if (ended) w.setAgentRun(Number.POSITIVE_INFINITY)
      for (let i = 0; i < ENDED_READ_PAGES; i++) {
        await w.read()
        if ((w.helperCoverage?.() ?? 'complete') === 'complete') break
      }
    } catch {
      // Ended from the records below.
    }
  }
  for (const w of all) if ((w.helperCoverage?.() ?? 'complete') === 'complete') deps.quests.unfollowLater(w.sessionId, w.profile, LET_GO_MS)
  const n = keys.size ? deps.quests.endSessions(pane.id, keys) : 0
  if (n > 0) log.info('pane-helpers-ended', { pane: pane.id, n })
  if (keys.size < all.length) log.info('pane-helpers-held', { pane: pane.id, sessions: all.length - keys.size })
}

/**
 * A TERMINAL'S HELPER ROWS: the records of the sessions it ran
 * before it was demoted, under the same pane, until cleared or the pane is
 * closed. Null when it has none.
 */
function endedReading(deps: ReaderDeps, pane: Pane): SessionReading | null {
  const mercs = deps.quests ? deps.quests.frozenRows(pane.id, new Set()) : []
  if (mercs.length === 0) return null
  return {
    title: null, model: null, effort: null, stopReason: null, lastTurnId: null, tasksCompleted: 0,
    lastHumanAt: null, mercs: sortMercs(mercs), contextUsed: null, contextWindow: 0, contextInferred: false,
  }
}

/** A watcher for one of this pane's sessions, on the board's records. */
function newWatcher(deps: ReaderDeps, pane: Pane, sessionId: string): SessionWatcher {
  const notices = noticesOf(deps)
  return new SessionWatcher(sessionId, sessionSlug(projectsRootFor(pane.configDir), pane.cwd, sessionId), deps.changed, projectsRootFor(pane.configDir), notices, deps.quests, deps.watcherFiles)
}

/**
 * THE SESSION A HAND-STARTED CLAUDE IN A TERMINAL IS HAVING, from its own
 * session record: the one whose process runs in this terminal and started
 * when the record says (core/binding). Folder and time are not proof - two
 * terminals in one folder share both, and prompt times can come in either
 * order. Only a Claude Code too old to keep session records at all falls back
 * to the newest unclaimed transcript (discoverTranscript), marked as a guess.
 */
async function sessionOfShell(deps: ReaderDeps, pane: Pane): Promise<{ sessionId: string; proof: 'session-record' | 'heuristic' } | null> {
  const kept = await sessionRecordsFolder(pane.configDir, deps.pidFiles ?? {})
  // The folder could not be read: whether records are kept is unknown. Nothing is guessed; asked again next tick.
  if (kept === 'unknown') return null
  if (kept === 'none') {
    // A Claude Code that keeps records writes its folder as it starts: give it that long before taking it for an old one.
    if (Date.now() - pane.startedAt < NO_RECORDS_GRACE_MS) return null
    // Only one candidate is ever taken: two new unclaimed transcripts in the folder is not knowable.
    const all = await newTranscripts(pane, deps.panes.values())
    return all && all.length === 1 ? { sessionId: all[0]!, proof: 'heuristic' } : null
  }
  let states: Map<string, ClaudePidState | null>
  try {
    states = await readClaudePidStates(
      [{ id: pane.id, configDir: pane.configDir, adoptedId: null, watcherSessionId: null }],
      { ...deps.pidFiles, ptyPid: deps.ptyPid, processParents: deps.processParents ?? (async () => null) },
    )
  } catch {
    return null
  }
  const state = states.get(pane.id) ?? null
  const verdict = await verifyState(deps, pane, state)
  if (!state || !verdict.ok) return null
  noteHost(pane, state.sessionId, state, verdict.birth)
  return { sessionId: state.sessionId, proof: 'session-record' }
}

/** How long after its agent appears a terminal with no session-record folder is taken for an old Claude Code. */
export const NO_RECORDS_GRACE_MS = 60_000

/**
 * Does this profile keep session records: `kept` (the folder lists), `none`
 * (it is not there: a Claude Code too old to write them), or `unknown` (it
 * could not be listed for another reason, which says nothing either way).
 */
async function sessionRecordsFolder(configDir: string | null, deps: Pick<PidFileDeps, 'listDir' | 'home'>): Promise<'kept' | 'none' | 'unknown'> {
  const listDir = deps.listDir ?? ((d: string) => fsp.readdir(d))
  try {
    await listDir(sessionsDirFor(configDir, deps.home?.() ?? os.homedir()))
    return 'kept'
  } catch (err) {
    return (err as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'none' : 'unknown'
  }
}

/** Is this pane's chosen session record its own process? See core/binding verifySessionRecord. */
async function verifyState(deps: ReaderDeps, pane: Pane, state: ClaudePidState | null): Promise<{ ok: boolean; why: string; birth: number | null }> {
  if (!state?.record) return { ok: false, why: 'no session record', birth: null }
  const starts = deps.processStarts ? await deps.processStarts([state.pid]).catch(() => null) : null
  const live = starts?.get(state.pid) ?? null
  const had = provedHosts.get(pane)
  const before = starts === null && had?.pid === state.pid ? had : null
  const claimed = new Set<string>()
  for (const p of deps.panes.values()) {
    if (p === pane) continue
    for (const id of [p.id, p.adoptedId, p.watcher?.sessionId ?? null]) if (id) claimed.add(id)
  }
  const v = verifySessionRecord(state.record, {
    inPane: state.inPane ?? null,
    // Its start could not be read now: the process proved to be this pane's before, by its pid and its record's own start.
    liveStart: live ?? before?.start ?? null,
    paneCwd: pane.cwd,
    claimed,
  })
  // NEVER SILENT: every record was refused for its zone, and nothing said so. The pane's own living
  // agent, refused over its start, is one line per pane with both texts.
  if (!v.ok && state.inPane && live && (v.why === 'pid reused' || v.why === 'record states no start')) {
    log.once('warn', `session-record-refused:${pane.id}`, 'session-record-refused', { pane: pane.id, pid: state.pid, why: v.why, record: state.record.procStart, ps: live })
  }
  return v.ok ? { ok: true, why: '', birth: live ? psStartMs(live) : before?.birth ?? null } : { ok: false, why: v.why, birth: null }
}

/**
 * A /CLEAR GAVE THE PANE A NEW SESSION. Claude Code moved its record to a new
 * session id and starts a new transcript; the watcher stayed on the old one,
 * so the pane's new helpers never showed. When the record is verified as the
 * pane's own process, the pane is rebound: a new watcher on the new session,
 * the old one retired (read while its helpers work), the generation one up.
 * Old rows keep the session and generation they were seen under.
 */
async function rebind(deps: ReaderDeps, pane: Pane, state: ClaudePidState): Promise<boolean> {
  const watching = pane.watcher
  if (!watching || state.sessionId === watching.sessionId) return false
  if (getAdapter(pane.agentId).identity !== 'assign') return false
  const verdict = await verifyState(deps, pane, state)
  if (!verdict.ok) {
    log.once('info', `binding-refused:${pane.id}:${state.sessionId}`, 'binding-refused', { pane: pane.id, session: state.sessionId, why: verdict.why })
    return false
  }
  const from = watching.sessionId
  leftSession(pane, watching)
  pane.retired = [...(pane.retired ?? []), watching]
  pane.binding = rotateBinding(bindingOf(pane), state.sessionId, 'session-record', Date.now())
  if (pane.kind === 'shell') pane.adoptedId = state.sessionId
  pane.watcher = newWatcher(deps, pane, state.sessionId)
  pane.watcher.start()
  noteHost(pane, state.sessionId, state, verdict.birth)
  log.info('pane-rebound', { pane: pane.id, from, to: state.sessionId, generation: pane.binding.generation })
  return true
}

/**
 * A PANE BOUND BY A GUESS, PROVED LATER. The session record, verified
 * as the pane's own process, names the session the pane was already following
 * on a guess: the binding takes the record as its proof, same session and
 * generation, so its helpers stop being OWNER UNKNOWN and become the pane's.
 */
async function proveGuess(deps: ReaderDeps, pane: Pane, state: ClaudePidState): Promise<boolean> {
  // The pid file reader skips the tree look when one record matches the watched
  // session; a proof needs it, so it is asked here.
  let checked = state
  if (checked.inPane == null) {
    const root = deps.ptyPid(pane.id)
    const map = root !== null && deps.processParents ? await deps.processParents().catch(() => null) : null
    if (root !== null && map) checked = { ...state, inPane: isDescendant(state.pid, root, map) }
  }
  const verdict = await verifyState(deps, pane, checked)
  if (!verdict.ok) {
    log.once('info', `binding-unproved:${pane.id}:${state.sessionId}`, 'binding-unproved', { pane: pane.id, session: state.sessionId, why: verdict.why })
    return false
  }
  const b = bindingOf(pane)
  pane.binding = { ...b, sessionId: state.sessionId, proof: 'session-record' }
  noteHost(pane, state.sessionId, checked, verdict.birth)
  log.info('binding-proved', { pane: pane.id, session: state.sessionId, generation: b.generation })
  return true
}

/** When the process this session was proved to run in started, by its session record (noteHost). Null: not known. */
const hostStart = (pane: Pane, sessionId: string): number | null => {
  return hosts.get(pane)?.get(sessionId)?.birth ?? null
}

/**
 * WHEN THE PANE'S AGENT PROCESS STARTED, for the watcher's cut-off rule
 * (core/subagents cutOff): the launch harNES made, or +Infinity when no
 * process runs in the pane (a restored pane on standby), or null when harNES
 * cannot say (one runs that harNES did not start: a shell it promoted).
 */
export function agentSince(pane: Pick<Pane, 'launched' | 'adoptedId' | 'kind' | 'diedAt'>, hasProcess: boolean, guessed = false, hostStart: number | null = null): number | null {
  // IT DIED, and its pane waits to be opened again (Pane.diedAt): none runs, and what ran in it is over with it.
  // Not said of a session only guessed to be this pane's: it may run in another.
  if (pane.diedAt && !guessed) return Number.POSITIVE_INFINITY
  // A START STILL TO COME: the clock was set back since. It started before now, and what it writes from now is its own.
  if (pane.launched && pane.launched.at > Date.now()) pane.launched.at = Date.now()
  if (pane.launched) return pane.launched.at
  // TYPED IN BY THE OWNER: harNES did not start it, but its verified session record says when it started.
  if (hostStart !== null) return hostStart
  // A terminal's agent is looked for by itself (hostGone). A session only guessed to be this pane's may run in
  // another: nothing running here says nothing of it.
  return hasProcess || pane.kind === 'shell' || (pane.adoptedId && guessed) ? null : Number.POSITIVE_INFINITY
}

/**
 * Did the agent do something that counts, between two readings? A new turn on the
 * record, or a subagent starting or finishing. There must be a reading to compare
 * with, or a resume replaying its history would count as activity.
 */
export function activityMoved(prev: SessionReading | null, next: SessionReading): boolean {
  if (!prev) return false
  if (prev.lastTurnId !== next.lastTurnId) return true
  const mercs = (r: SessionReading) => r.mercs.map((m) => `${m.agentId}:${m.state}`).sort().join()
  return mercs(prev) !== mercs(next)
}

/** Whose a pane's helpers are, for their records. */
export function ownerOf(pane: Pane): HelperOwner {
  const b = bindingOf(pane)
  const label = paneLabel(pane.slot, fallbackTitle(pane.cwd), pane.label)
  // A GUESSED TRANSCRIPT (the newest unclaimed one, or an old adopted id with
  // no binding) proves no owner: its helpers' records are OWNER UNKNOWN, with
  // the pane as the candidate's label, until a session record links them.
  if (b.proof === 'heuristic') return { paneId: null, generation: null, proof: 'ambiguous', label, profile: pane.configDir }
  return { paneId: pane.id, generation: b.generation, proof: b.proof, label, profile: pane.configDir }
}

/**
 * The helper rows no pane owns for sure, per pane they were read under: a
 * guessed pane's own watcher's, and any retired watcher's that was read under
 * a guess (round 6: routed by each watcher's own proof, not the pane's now).
 */
const unknownRows = new Map<string, Mercenary[]>()

/**
 * ROWS NO PANE OWNS FOR SURE, every one in exactly one list: those the live
 * watchers read under a guess, and (with `quests`) every ownerless record no
 * watcher reads any more - a retired guessed session let go, a pane demoted
 * or gone - until it is proved or cleared.
 */
export function ownerUnknownRows(panes: Iterable<Pane>, quests?: Pick<QuestStore, 'ownerlessRows'> | null): Mercenary[] {
  const list = [...panes]
  const unsure = board?.unsure ?? []
  // Only panes still reading: one gone or without a watcher lists nothing live (its records still do, below).
  const live = new Set(list.filter(refreshing).map((p) => p.id))
  for (const id of [...unknownRows.keys()]) if (!live.has(id)) unknownRows.delete(id)
  const rows = [...[...unknownRows.values()].flat(), ...unsure]
  if (!quests) return rows
  // EVERY SESSION A WATCHER STILL REFRESHING READS: its rows are listed where its proof puts them.
  const read = readerSessions(list)
  const rowId = (m: Mercenary) => `${m.session ?? ''}/${m.agentId}`
  const listed = new Set(rows.map(rowId))
  return [...rows, ...quests.ownerlessRows(read).filter((m) => !listed.has(rowId(m)))]
}

/**
 * IS THIS PANE STILL READ EVERY TICK (refreshPane)? It has a live watcher and
 * is not a terminal whose agent has gone. Its retired watchers are read only
 * while it is: a demoted pane's are not.
 */
export function refreshing(p: Pane): boolean {
  return !!p.watcher && !(p.kind === 'shell' && !p.running)
}

/**
 * THE SESSIONS WATCHERS STILL REFRESHING READ, by profile and session
 * (quests readerKey): each refreshing pane's own watcher and its retired ones.
 * An ownerless record of any other session is listed from the records
 * (QuestStore.ownerlessRows). A retired watcher of a demoted pane is not read
 * any more, so it no longer keeps its session's records off the list.
 */
export function readerSessions(panes: Iterable<Pane>): Set<string> {
  const out = new Set<string>()
  for (const p of panes) {
    if (!refreshing(p)) continue
    for (const w of [p.watcher, ...(p.retired ?? [])]) if (w) out.add(readerKey(w.sessionId, w.profile))
  }
  return out
}

/** Is this pane following a guessed transcript (ownerOf)? Its helpers are not its own for sure. */
export function followsGuess(pane: Pane): boolean {
  return bindingIsGuess(pane)
}

/** One watcher's helper rows and the proof of the binding it was read under (divertHelpers). */
export interface HelperSource {
  paneId: string
  /** The pane's label ("P3 HARNES"), named as the candidate when the proof is a guess. */
  label: string | null
  /** The proof of the binding this watcher was read under: the pane's own for its live watcher. */
  proof: OwnerProof
  mercs: Mercenary[]
}

/** An OWNER UNKNOWN row and the pane it may be. */
export interface OwnerlessRow {
  candidate: string
  row: Mercenary
}

/**
 * WHOSE ROWS ARE WHOSE, as production routes them: a source read under a guess
 * ('heuristic', a transcript followed because it was the newest unclaimed one)
 * proves no owner, so its rows go to OWNER UNKNOWN, marked with the candidate
 * pane's label; every other source's rows are its pane's. Pure: the board's
 * OWNER UNKNOWN window runs this one rule.
 */
export function divertHelpers(sources: readonly HelperSource[]): { byPane: Map<string, Mercenary[]>; ownerless: OwnerlessRow[] } {
  const byPane = new Map<string, Mercenary[]>()
  const ownerless: OwnerlessRow[] = []
  for (const s of sources) {
    if (!byPane.has(s.paneId)) byPane.set(s.paneId, [])
    if (s.proof === 'heuristic') {
      for (const m of s.mercs) ownerless.push({ candidate: s.paneId, row: { ...m, owner: { state: 'unknown', label: s.label } } })
    } else {
      byPane.get(s.paneId)!.push(...s.mercs)
    }
  }
  return { byPane, ownerless }
}

/** A retired watcher's rows as last read, kept for a pass whose read fails. */
const retiredRows = new WeakMap<SessionWatcher, Mercenary[]>()

/** The last composed reading per pane, so an unchanged board hands back the same object. */
const composed = new WeakMap<Pane, { own: SessionReading; print: string; reading: SessionReading; unknown: Mercenary[] }>()

/** A pane's older sessions' rows, split by the proof each was read under. */
interface PastRows {
  /** Retired watchers read under a proved binding, and the records the pane owns (frozenRows). */
  proved: Mercenary[]
  /** Retired watchers read under a guess: OWNER UNKNOWN, naming the pane. */
  guessed: Mercenary[]
}

/**
 * THE PANE'S OLDER SESSIONS' ROWS: helpers of a retired watcher (read while
 * any is at work), and what the records hold of sessions the pane is no
 * longer bound to. A retired watcher with nothing at work is let go; its rows
 * stay, from the records (an ownerless one in OWNER UNKNOWN, ownerUnknownRows).
 */
async function pastSessions(deps: ReaderDeps, pane: Pane): Promise<PastRows> {
  const proved: Mercenary[] = []
  const guessed: Mercenary[] = []
  const live = new Set<string>([pane.watcher!.sessionId])
  for (const w of [...(pane.retired ?? [])]) {
    // BY ITS OWN PROOF: a watcher retired while its pane's binding was a guess keeps its rows ownerless.
    const into = w.ownerUnproven ? guessed : proved
    try {
      // Its owner stays as it was set while it was the pane's: its rows keep their generation.
      w.setAgentRun(agentSince(pane, deps.ptyPid(pane.id) !== null, w.ownerUnproven, hostStart(pane, w.sessionId)))
      const r = await w.read()
      // KEPT WHILE ANY IS AT WORK, OR WHILE ITS READ IS NOT WHOLE: a partial
      // reading with no active rows has not shown that none is at work (a
      // folder, the parent or a helper's record not read in full), so the
      // watcher is not let go on it.
      const whole = (w.helperCoverage?.() ?? 'complete') === 'complete'
      if (!whole || r.mercs.some((m) => m.state === 'working' || m.state === 'joined')) {
        retiredRows.set(w, r.mercs)
        live.add(w.sessionId)
        into.push(...r.mercs)
        continue
      }
    } catch {
      // A FAILED READ KEEPS ITS ROWS: the last ones it read, or, with none,
      // what the records hold of its session (frozenRows, so not `live`). The
      // watcher is kept to be read again; the quit check counts it unread.
      const kept = retiredRows.get(w)
      if (kept) {
        live.add(w.sessionId)
        into.push(...kept)
      }
      continue
    }
    retiredRows.delete(w)
    w.dispose()
    // Whole and at rest: off the list once the features have read it too.
    deps.quests?.unfollowLater(w.sessionId, w.profile, LET_GO_MS)
    pane.retired = (pane.retired ?? []).filter((x) => x !== w)
  }
  if (deps.quests) proved.push(...deps.quests.frozenRows(pane.id, live))
  return { proved, guessed }
}

/**
 * THE PANE'S READING, ITS HELPERS ROUTED (divertHelpers): its own watcher's
 * rows by the pane's binding now, each older session's by its own proof.
 * Rows read under a guess go to OWNER UNKNOWN, naming the pane.
 */
function compose(pane: Pane, own: SessionReading, past: PastRows): SessionReading {
  const proof = bindingOf(pane).proof
  const print = JSON.stringify([proof, past.proved, past.guessed])
  const held = composed.get(pane)
  if (held && held.own === own && held.print === print) {
    if (held.unknown.length) unknownRows.set(pane.id, held.unknown)
    else unknownRows.delete(pane.id)
    return held.reading
  }
  const label = paneLabel(pane.slot, fallbackTitle(pane.cwd), pane.label)
  const out = divertHelpers([
    { paneId: pane.id, label, proof, mercs: own.mercs },
    { paneId: pane.id, label, proof: 'transcript', mercs: past.proved },
    { paneId: pane.id, label, proof: 'heuristic', mercs: past.guessed },
  ])
  // By session and id: helper ids recur across sessions (core/quests questKey).
  const rowId = (m: Mercenary) => `${m.session ?? ''}/${m.agentId}`
  const dedupe = (list: Mercenary[]) => {
    const seen = new Set<string>()
    return list.filter((m) => (seen.has(rowId(m)) ? false : (seen.add(rowId(m)), true)))
  }
  const mine = dedupe(out.byPane.get(pane.id) ?? [])
  const unknown = dedupe(out.ownerless.map((o) => o.row))
  const same = mine.length === own.mercs.length && mine.every((m, i) => m === own.mercs[i])
  const reading = same ? own : { ...own, mercs: mine }
  composed.set(pane, { own, print, reading, unknown })
  if (unknown.length) unknownRows.set(pane.id, unknown)
  else unknownRows.delete(pane.id)
  return reading
}

/** One pane's disk reading. Returns whether anything the snapshot shows moved. */
async function refreshPane(deps: ReaderDeps, pane: Pane): Promise<boolean> {
  // A shell writes no session record; the adapter fallback would hand it
  // whichever unrelated transcript `locate` found in that directory.
  if (pane.kind === 'shell' && !pane.running) {
    // ITS HELD HELPERS' HOST, re-checked from the records; then its
    // past helpers, from the records: a CLEAR or a seen mark moves them.
    await recheckHeld(deps)
    const prev = pane.lastReading
    const next = endedReading(deps, pane)
    const print = (r: SessionReading | null) => JSON.stringify(r?.mercs ?? [])
    if (print(prev) === print(next)) return false
    pane.lastReading = next
    return true
  }

  if (!pane.watcher) {
    const reading = await readAdapterPane(pane, deps.quests, agentSince(pane, deps.ptyPid(pane.id) !== null), chatBoards.get(deps) ?? null)
    if (!reading) return false
    const prev = pane.lastReading
    pane.lastReading = reading
    noteFirstModel(pane, reading.model)
    if (prev === reading) return false
    const moved = activityMoved(prev, reading)
    if (moved) pane.lastActivityAt = Date.now()
    // A child may start or finish without a parent turn or token change.
    return !prev || moved || prev.contextUsed !== reading.contextUsed || prev.tasksCompleted !== reading.tasksCompleted ||
      JSON.stringify(prev.mercs) !== JSON.stringify(reading.mercs)
  }

  try {
    pane.watcher.setAgentRun(agentSince(pane, deps.ptyPid(pane.id) !== null, bindingOf(pane).proof === 'heuristic', hostStart(pane, pane.watcher.sessionId)))
    const owner = ownerOf(pane)
    pane.watcher.setOwner?.(owner)
    if (pane.watcher.sessionId) deps.quests?.follow({ sessionId: pane.watcher.sessionId, profile: pane.configDir, slug: pane.watcher.projectSlug, paneId: pane.id, label: owner.label ?? '', cwd: pane.cwd, guessed: owner.paneId === null })
    const [own, ctx] = await Promise.all([pane.watcher.read(), deps.readContextFile(pane.id)])
    const reading = compose(pane, own, await pastSessions(deps, pane))
    const prev = pane.lastReading
    pane.lastReading = reading
    noteFirstModel(pane, reading.model)
    if (reading !== prev && activityMoved(prev, reading)) pane.lastActivityAt = Date.now()
    if (ctx) {
      // Exact context, when this pane's own statusline has run.
      pane.watcher.observeStatusline(ctx.usedPercentage, ctx.windowSize)
    } else {
      // NO STATUSLINE OF OURS, which is every pane not running under an auth
      // profile - so read the number the agent is already printing at the foot
      // of its own screen. Costs a regex on a string main was handed anyway,
      // and it is what the terminal says, which is the answer the rail is
      // supposed to agree with.
      //
      // NOT RE-READ UNTIL THE SCREEN MOVES. Most misses are a pane whose foot
      // carries no figure at all - usually one you are not looking at - and
      // re-parsing the same screen every second can only miss again. The label
      // can still appear later in a pane's life, so this skips the repeat, not
      // the pane.
      const prevMiss = pane.ctxMissBuffer
      const pct = pane.buffer === prevMiss ? null : contextPercentFromScreen(pane.buffer)
      pane.ctxMissBuffer = pct === null ? pane.buffer : null
      if (pct !== null) pane.watcher.observeScreenPercent(pct)
      // WHY A CARD SHOWS THE ESTIMATE MARK. When this misses, the rail falls
      // back to inferring the number and wears a tilde - and from the screen
      // alone there is no way to tell whether the agent printed no figure or
      // harNES failed to find the one it printed. Once per pane, so a screen
      // that never carries a percentage costs one line and not one a second.
      else if (pane.buffer !== prevMiss) {
        log.once('info', `ctx-screen:${pane.id}`, 'ctx-screen-miss', {
          pane: pane.id,
          active: deps.isVisible(pane.id),
          sawCtxWord: /ctx|context/i.test(pane.buffer ?? ''),
          bufferChars: (pane.buffer ?? '').length,
        })
      }
    }
    // The transcript's word only ever moves the clock FORWARD, and only when
    // the app has nothing newer: the stamp on Enter is the record, this is
    // the backfill for a pane that predates it.
    if (reading.lastHumanAt !== null && (pane.lastPromptAt === null || reading.lastHumanAt > pane.lastPromptAt)) {
      pane.lastPromptAt = reading.lastHumanAt
    }
    // The watcher hands back the same object when nothing on disk moved.
    return reading !== prev
  } catch {
    return false // A transient read failure must not stop the other panes refreshing.
  }
}

async function refreshBranches(deps: ReaderDeps): Promise<boolean> {
  const all = [...deps.panes.values()].filter((p) => !p.demo && (p.kind === 'agent' || p.running))
  const shared = sharedProjects(all.map((pane) => ({ pane, project: fallbackTitle(pane.cwd) })))
  const read = await Promise.all(shared.map(async ({ pane }) => {
    const branch = await deps.readBranch(pane.cwd)
    if (branch === pane.branch) return false
    pane.branch = branch
    return true
  }))
  return read.some(Boolean)
}

/** Is this pane running Claude Code right now. */
function runsClaude(pane: Pane): boolean {
  if (pane.demo) return false
  if (pane.kind === 'shell') return pane.running === 'claude'
  return pane.agentId === 'claude'
}

const samePid = (a: Pane['claudePid'], b: Pane['claudePid']) =>
  a === b || (!!a && !!b && a.pid === b.pid && a.sessionId === b.sessionId && a.status === b.status && a.waitingFor === b.waitingFor)

/**
 * CLAUDE CODE'S OWN STATUS, once a tick (main/claudePidFiles). It decides HELP
 * on the status tick; a pane with no readable file keeps the screen's word.
 */
async function refreshClaudePids(deps: ReaderDeps): Promise<boolean> {
  const all = [...deps.panes.values()]
  const claude = all.filter(runsClaude)
  let changed = false
  for (const pane of all) {
    if (!runsClaude(pane) && pane.claudePid !== null) {
      pane.claudePid = null
      changed = true
    }
  }
  if (claude.length === 0) return changed
  let states: Awaited<ReturnType<typeof readClaudePidStates>>
  try {
    states = await readClaudePidStates(
      claude.map((p) => ({ id: p.id, configDir: p.configDir, adoptedId: p.adoptedId, watcherSessionId: p.watcher?.sessionId ?? null, host: provedHosts.get(p) ?? null })),
      { ...deps.pidFiles, ptyPid: deps.ptyPid, processParents: deps.processParents ?? (async () => null) },
    )
  } catch (err) {
    log.once('warn', 'claude-pid-read', 'claude-pid-read-failed', { err: String(err) })
    return changed
  }
  for (const pane of claude) {
    const next = states.get(pane.id) ?? null
    if (next && pane.watcher && next.sessionId !== pane.watcher.sessionId && await rebind(deps, pane, next)) changed = true
    // A GUESS PROVED: the session record now verifies the very session the pane was guessed onto.
    else if (next && pane.watcher && next.sessionId === pane.watcher.sessionId && bindingIsGuess(pane) && await proveGuess(deps, pane, next)) changed = true
    if (next && next.sessionId === pane.watcher?.sessionId && !bindingIsGuess(pane)) await proveHost(deps, pane, next)
    if (samePid(pane.claudePid, next)) continue
    log.info('pane-claude-pid', {
      pane: pane.id,
      pid: next?.pid ?? null,
      status: next?.status ?? null,
      waitingFor: next?.waitingFor ?? null,
      verdict: next?.verdict ?? 'unknown',
      sameSession: next ? next.sessionId === pane.id || next.sessionId === pane.adoptedId : null,
    })
    pane.claudePid = next
    changed = true
  }
  return changed
}

/** With every terminal quiet, ask this seldom. Two `ps` and an `lsof` a second add up. */
export const SHELL_QUIET_EVERY_MS = 5_000
/** A terminal that has printed this recently may be starting or ending something. */
const SHELL_BUSY_MS = 5_000

/** How often a look at the last quit's processes is tried, the pause doubling. */
const QUIT_LOOKS = 10

/**
 * THE LAST QUIT, LOOKED AT ONCE MORE. It notes what it signalled, then what a look
 * found gone, but on a slow Mac it may run out of time before that look. What it
 * signalled it stopped, unless it still runs now, by pid and birth: then its
 * helpers' end is not that quit's. While no look has worked nothing is said; when
 * none ever does, it was the quit: the owner asked for it.
 */
async function lookAtLastQuit(deps: ReaderDeps, quests: QuestStore): Promise<void> {
  const t = quests.teardowns().at(-1)
  const open = t?.processes?.filter((p) => !t.gone?.some((g) => g.pid === p.pid && Math.abs(g.birth - p.birth) < 1_000)) ?? []
  if (!t || open.length === 0) return
  quests.teardownLooking(t.at, true)
  for (let i = 0; i < QUIT_LOOKS; i++) {
    const snap = await takeSnapshot(deps).catch(() => null)
    if (snap) {
      const runs = open.filter((p) => {
        const row = snap.rows.get(p.pid)
        return !!row && (row.birth === null || Math.abs(row.birth - p.birth) < 1_000)
      })
      const gone = open.filter((p) => !runs.includes(p)).map(({ pid, birth }) => ({ pid, birth }))
      quests.noteTeardownGone(t.at, [...(t.gone ?? []), ...gone], [...(t.unverified ?? []), ...runs.map((p) => ({ pid: p.pid, root: p.pid }))])
      return
    }
    await new Promise((r) => setTimeout(r, 50 * 2 ** i).unref?.())
  }
  quests.teardownLooking(t.at, false)
}

export function createReader(deps: ReaderDeps): Reader {
  // The board's store, for features asking whose an older session was (quests sessionReadUnderGuess).
  if (deps.quests) {
    const quests = deps.quests
    setBoardQuests(quests)
    const readOnce = (records: readonly QuestRecord[]): void => void (async () => {
      for (const r of records) {
        const slug = r.extra?.['slug']
        if (typeof slug !== 'string' || !r.sessionId) continue
        await readToEnd({ sessionId: r.sessionId, slug, root: projectsRootFor(r.profile), owner: { paneId: r.paneId, generation: r.generation, proof: r.ownerProof, label: r.ownerLabel, profile: r.profile }, noticeDir: noticesOf(deps), files: deps.watcherFiles }, quests)
      }
      deps.changed()
    })().catch((err) => log.warn('last-read-failed', { err: String(err) }))
    // SAVED BEFORE RECEIPTS WERE KEPT, and ended in the last day: whether its launcher was told is read once from
    // its session, which nothing may read any more (cleared since, its pane closed).
    const unsaid = quests.all().filter((r) => r.kind === 'helper' && r.extra?.['receipt'] === undefined && r.ownerProof !== 'legacy' && owedEnding(r, Date.now()))
    const sessions = new Map(unsaid.map((r) => [readerKey(r.sessionId ?? '', r.profile), r]))
    if (sessions.size) readOnce([...sessions.values()])
    void lookAtLastQuit(deps, quests)
  }
  const chats = chatBoard(deps)
  board = chats
  chatBoards.set(deps, chats)
  let lastLook = -Infinity
  const wanted = (): boolean => {
    const now = steadyNow()
    const busy = [...deps.panes.values()].some((p) => p.kind === 'shell' && (
      // An agent whose record has yet to be found is still being looked for.
      (p.running && !p.watcher && getAdapter(p.agentId).identity === 'assign')
      || (p.rhythm.lastOutput !== null && now - p.rhythm.lastOutput < SHELL_BUSY_MS)
    ))
    if (!busy && now - lastLook < SHELL_QUIET_EVERY_MS) return false
    lastLook = now
    return true
  }
  return {
    refreshBranches: () => refreshBranches(deps),
    // The chats no open pane reads are looked at on every board, whoever is on it.
    refreshShells: async () => {
      const [shells, moved] = await Promise.all([refreshShells(deps, wanted), chatPass(chats, deps.quests)])
      return shells || moved
    },
    refreshPane: (pane) => refreshPane(deps, pane),
    refreshClaudePids: () => refreshClaudePids(deps),
  }
}

/**
 * ROUND 4, helpers, core and persistence.
 *
 *  - #2 A notice is a helper's only when it names its launch or a SendMessage
 *    to it; a teammate envelope counts only as Claude Code delivers it; a
 *    relaunch alone is a new verdict.
 *  - #5 Records are reconciled and migrated per (profile, session).
 *  - #7 A checkpoint is certified by the bytes that were reduced; the parent
 *    watcher catches a rewrite in place that keeps the size.
 *  - #9 Every watcher that contributes rows is ticketed; a retired one that
 *    fails keeps its rows.
 *  - #10 A quests.json that could not be read is never written over; a
 *    migration merges tokens before it removes the source.
 *  - #4 A guessed transcript's helpers are OWNER UNKNOWN, not the pane's.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  activityFromAgentEntries,
  emptyParentFacts,
  foldParentRecords,
  helperVerdict,
  linkedCalls,
  parentRecords,
  type HelperEvidence,
} from '../src/core/subagents'
import { newRecord, questKey, type QuestRecord } from '../src/core/quests'
import { QuestStore, importMark, parseQuestStore } from '../src/main/quests'
import { loadCheckpoint, saveCheckpoint } from '../src/main/checkpoint'
import { readLinesFrom } from '../src/main/recordFile'
import { SessionWatcher, type SessionReading } from '../src/main/watcher'
import { createReader, ownerUnknownRows, type ReaderDeps } from '../src/main/reading'
import type { Pane } from '../src/main/panes'
import type { Mercenary } from '../src/shared/types'
import { makePane } from './helpers/pane'

const SESSION = '44444444-2222-3333-4444-555555555555'
const SLUG = '-home-fixture-r4'
const AGENT = 'a0123456789abcdef'
const KEY = '0123456789abcdef'
const T0 = Date.parse('2026-12-11T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
let parent: string
let subagents: string

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r4-'))
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fsp.rm(root, { recursive: true, force: true })
})

// --- rows in Claude Code's own shapes (scrubbed) ------------------------------

const launchRow = (toolUseId: string, ms: number, extra: Record<string, unknown> = {}) => JSON.stringify({
  type: 'user', timestamp: at(ms), uuid: `l-${toolUseId}`,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Helper', ...extra },
})
const noticeRow = (toolUseId: string, ms: number, status = 'completed') => JSON.stringify({
  type: 'queue-operation', operation: 'enqueue', timestamp: at(ms),
  content: `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<status>${status}</status>\n<summary>[summary]</summary>\n</task-notification>`,
})
const sendRow = (toolUseId: string, to: string, ms: number) => JSON.stringify({
  type: 'assistant', timestamp: at(ms), uuid: `s-${toolUseId}`,
  message: { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'SendMessage', input: { to, message: '[text:10]', summary: '[s]' } }] },
})
const teamText = (name: string, type: string, ms: number) =>
  `Another Claude session sent a message:\n<teammate-message teammate_id="${name}" color="green">\n${JSON.stringify({ type, from: name, timestamp: at(ms) })}\n</teammate-message>`

function facts(lines: string[]) {
  const f = emptyParentFacts()
  for (const l of lines) foldParentRecords(f, parentRecords(l))
  return f
}

const child = activityFromAgentEntries([
  { type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } },
  { type: 'assistant', timestamp: at(30_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
])

function evidenceFrom(lines: string[], over: Partial<HelperEvidence> = {}): HelperEvidence {
  const f = facts(lines)
  const launch = f.launches[KEY] ?? null
  return {
    teammate: false, hasOutput: true, activity: child, notice: f.notices[KEY] ?? null,
    metaFinished: false, metaWrittenMs: null, lastWriteMs: T0 + 30_000, agentSince: null,
    launchToolUseId: launch?.toolUseId ?? null, launchAt: launch?.at ?? null,
    linkedToolUseIds: linkedCalls(f, KEY, launch?.name ?? null),
    ...over,
  }
}

describe('#2 a notice is linked to the helper by its call', () => {
  it('a later notice naming a call that is neither the launch nor a SendMessage to it does not close it', () => {
    const v = helperVerdict(evidenceFrom([launchRow('toolu_launch', 0), noticeRow('toolu_someone_else', 60_000)]))
    expect(v.state).toBe('working')
  })

  it('the notice of a SendMessage that continued it closes it (it names the SendMessage)', () => {
    const lines = [launchRow('toolu_launch', 0), sendRow('toolu_send', AGENT, 40_000), noticeRow('toolu_send', 60_000)]
    expect(helperVerdict(evidenceFrom(lines))).toMatchObject({ state: 'done', by: 'notice' })
    // Addressed by name, as some are.
    const named = [launchRow('toolu_launch', 0, { name: 'card-spike' }), sendRow('toolu_send2', 'card-spike', 40_000), noticeRow('toolu_send2', 60_000)]
    expect(helperVerdict(evidenceFrom(named)).state).toBe('done')
  })

  it('its own launch call still closes it, as before', () => {
    expect(helperVerdict(evidenceFrom([launchRow('toolu_launch', 0), noticeRow('toolu_launch', 60_000)])).state).toBe('done')
  })

  it('SendMessage ids are kept per target, and old checkpoint facts without them still read', () => {
    const f = facts([sendRow('toolu_a', AGENT, 1), sendRow('toolu_a', AGENT, 2), sendRow('toolu_b', 'card-spike', 3)])
    expect(f.sends).toEqual({ [KEY]: ['toolu_a'], 'name:card-spike': ['toolu_b'] })
    expect(linkedCalls({ notices: {}, launches: {}, team: {} }, KEY, null)).toEqual([])
  })
})

describe('#2 a teammate envelope counts only as Claude Code delivers it', () => {
  const delivered = (text: string, extra: Record<string, unknown> = {}) => JSON.stringify({
    type: 'user', timestamp: at(50_000), uuid: 'u1', userType: 'external', promptId: 'p', turnPosition: 1, ...extra,
    message: { role: 'user', content: text },
  })

  it('a delivery (no origin, no prompt fields) is the teammate\'s word', () => {
    expect(parentRecords(delivered(teamText('builder', 'idle_notification', 50_000))).team).toHaveLength(1)
  })

  it('the same envelope typed as a prompt (permissionMode, promptSource) is the person\'s text', () => {
    const typed = delivered(teamText('builder', 'idle_notification', 50_000), { permissionMode: 'default', promptSource: 'user' })
    expect(parentRecords(typed).team).toEqual([])
    const human = delivered(teamText('builder', 'shutdown_approved', 50_000), { origin: { kind: 'human' }, permissionMode: 'default', promptSource: 'user' })
    expect(parentRecords(human).team).toEqual([])
  })

  it('an idle from before this launch says nothing of a relaunch under the same name', () => {
    const lines = [
      launchRow('toolu_first', 0, { name: 'builder' }),
      delivered(teamText('builder', 'idle_notification', 10_000)),
      launchRow('toolu_again', 20_000, { name: 'builder' }),
    ]
    const f = facts(lines)
    const ev = evidenceFrom(lines, {
      teammate: true,
      activity: activityFromAgentEntries([{ type: 'user', timestamp: at(21_000), uuid: 'w2', message: { role: 'user', content: '[text:20]' } }]),
      idle: f.team['builder']!.idle,
    })
    expect(ev.launchAt).toBe(T0 + 20_000)
    expect(helperVerdict(ev).state).not.toBe('idle')
  })
})

describe('#2 the watcher: a relaunch alone is a new verdict', () => {
  it('DONE by its first launch, then relaunched with no new files: not DONE any more', async () => {
    fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Helper' }))
    fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [
      JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
      JSON.stringify({ type: 'assistant', timestamp: at(30_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
    ].join('\n') + '\n')
    fs.writeFileSync(parent, `${launchRow('toolu_launch', 0)}\n${noticeRow('toolu_launch', 60_000)}\n`)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
    expect((await w.read()).mercs.find((m) => m.agentId === AGENT)?.state).toBe('paid')
    // The relaunch: a new call, after the notice. The helper's own files do not move yet.
    fs.appendFileSync(parent, `${launchRow('toolu_again', 90_000)}\n`)
    const m = (await w.read()).mercs.find((x) => x.agentId === AGENT)!
    expect(m.state).not.toBe('paid')
    w.dispose()
  })
})

describe('#5 a session id under two profiles is two sources', () => {
  const rec = (profile: string | null, id: string, over: Partial<QuestRecord> = {}) =>
    newRecord('helper', id, { profile, sessionId: SESSION, paneId: 'p1', ownerProof: 'transcript', state: 'working', attemptId: `uuid:${id}`, ...over })

  it('a complete read under one profile never settles the other\'s rows', () => {
    const q = new QuestStore()
    q.settle(SESSION, [rec('/acct/b', 'hb')], true, '/acct/b')
    q.settle(SESSION, [rec(null, 'ha')], true, null)
    // A complete read of the default login that no longer sees ha: ha settles; hb is untouched.
    q.settle(SESSION, [], true, null)
    expect(q.sessionRecords(SESSION, '/acct/b').map((r) => [r.nativeId, r.state])).toEqual([['hb', 'working']])
    expect(q.sessionRecords(SESSION, null).map((r) => [r.nativeId, r.state])).toEqual([['ha', 'lost-contact']])
  })

  it('a legacy row moved to a profile gives its seen and CLEAR to a record already there, before it goes', () => {
    // An EARLY build's import (its unscoped mark), not today's default-login one.
    const early = new QuestStore()
    early.importLegacy(SESSION, { read: ['k1'], cleared: { k2: '1:2|3:4' } }, null)
    const file = path.join(root, 'quests-early.json')
    fs.writeFileSync(file, JSON.stringify({ ...early.data(), imported: [`mercs:${SESSION}`] }))
    early.dispose()
    const q = new QuestStore({ file })
    // The profile already has a record for k2, read since, with no CLEAR yet.
    q.settle(SESSION, [rec('/acct/b', 'k2', { state: 'done', attemptId: 'stamp:1:2|3:4' })], false, '/acct/b')
    q.importLegacy(SESSION, null, '/acct/b')
    const k2 = q.get(questKey({ kind: 'helper', profile: '/acct/b', sessionId: SESSION, nativeId: 'k2' }))!
    expect(k2.clearedAttempt).toBe('stamp:1:2|3:4')
    expect(k2.state).toBe('done')
    expect(q.get(questKey({ kind: 'helper', profile: '/acct/b', sessionId: SESSION, nativeId: 'k1' }))?.seenAttempt).toBe('legacy')
    expect(q.sessionRecords(SESSION, null)).toEqual([])
    expect(q.data().imported).toContain(importMark('/acct/b', SESSION))
  })
})

describe('#10 a quests.json that could not be read is never written over', () => {
  it('holds every write while the read fails, retries, and merges what it finds under what was read since', () => {
    const file = path.join(root, 'quests.json')
    const saved = newRecord('helper', 'old', { sessionId: 's-old', paneId: 'p1', state: 'failed', attemptId: 'uuid:o', seenAttempt: 'uuid:o', ownerProof: 'transcript' })
    const body = JSON.stringify({ v: 2, records: [saved], imported: ['mercs:|s-old'], teardowns: [{ at: 5, appStartedAt: 1 }] })
    fs.writeFileSync(file, body)
    let fail = true
    const read = (f: string) => {
      if (fail) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' })
      return fs.readFileSync(f, 'utf8')
    }
    const q = new QuestStore({ file, read })
    expect(q.writesHeld).toBe(true)
    q.settle('s-new', [newRecord('helper', 'new', { sessionId: 's-new', paneId: 'p1', state: 'working', attemptId: 'uuid:n' })], true)
    q.saveSync()
    expect(fs.readFileSync(file, 'utf8')).toBe(body)
    // The read comes back: the file's acknowledgement and records are kept, beside today's.
    fail = false
    q.saveSync()
    expect(q.writesHeld).toBe(false)
    const out = parseQuestStore(fs.readFileSync(file, 'utf8'))!
    expect(out.records.map((r) => [r.nativeId, r.seenAttempt]).sort()).toEqual([['new', null], ['old', 'uuid:o']])
    expect(out.imported).toContain('mercs:|s-old')
    expect(out.teardowns.map((t) => t.at)).toEqual([5])
    q.close()
  })

  it('a missing file is a fresh start, written at once', () => {
    const file = path.join(root, 'none', 'quests.json')
    const q = new QuestStore({ file })
    expect(q.writesHeld).toBe(false)
    q.settle('s', [newRecord('helper', 'h', { sessionId: 's', state: 'working' })], true)
    q.saveSync()
    expect(parseQuestStore(fs.readFileSync(file, 'utf8'))!.records).toHaveLength(1)
  })
})

describe('#7 a checkpoint is certified by the bytes that were reduced', () => {
  it('cut short and regrown in place between the read and the save: nothing is saved', async () => {
    const src = path.join(root, 'src.jsonl')
    const a = Array.from({ length: 50 }, (_, i) => JSON.stringify({ n: i, v: 'a'.repeat(100) })).join('\n') + '\n'
    fs.writeFileSync(src, a)
    const seen: string[] = []
    const read = await readLinesFrom(src, 0, (l) => seen.push(l))
    expect(read.id.print).toBeTruthy()
    // Same inode: truncated, then rewritten to the same length with other bytes.
    const ino = fs.statSync(src).ino
    fs.truncateSync(src, 0)
    fs.writeFileSync(src, a.replace(/a/g, 'b'), { flag: 'r+' })
    expect(fs.statSync(src).ino).toBe(ino)
    const cache = path.join(root, 'cache')
    await saveCheckpoint(cache, src, 'test-v1', read.end, { n: seen.length }, read.id)
    expect(await loadCheckpoint(cache, src, 'test-v1', (x): x is { n: number } => !!x)).toBeNull()
    // Unchanged since the read: saved and loaded.
    fs.writeFileSync(src, a)
    const again = await readLinesFrom(src, 0, () => {})
    await saveCheckpoint(cache, src, 'test-v1', again.end, { n: 50 }, again.id)
    expect(await loadCheckpoint(cache, src, 'test-v1', (x): x is { n: number } => !!x)).toMatchObject({ through: again.end, facts: { n: 50 } })
  })

  it('a print taken by a continued read equals printBefore at its end', async () => {
    const src = path.join(root, 'grow.jsonl')
    fs.writeFileSync(src, 'x'.repeat(5000) + '\n')
    const first = await readLinesFrom(src, 0, () => {})
    fs.appendFileSync(src, 'y'.repeat(300) + '\n')
    const second = await readLinesFrom(src, first.end, () => {})
    const whole = await readLinesFrom(src, 0, () => {})
    expect(second.id.print).toBe(whole.id.print)
  })

  it('the running parent watcher catches a rewrite that keeps the size', async () => {
    fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Helper' }))
    fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [
      JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
      JSON.stringify({ type: 'assistant', timestamp: at(30_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
    ].join('\n') + '\n')
    const failed = `${launchRow('toolu_launch', 0)}\n${noticeRow('toolu_launch', 60_000, 'failed')}\n`
    fs.writeFileSync(parent, failed)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
    expect((await w.read()).mercs.find((m) => m.agentId === AGENT)?.outcome?.state).toBe('failed')
    // Rewritten in place, same length: the notice now says killed.
    const killed = failed.replace('<status>failed</status>', '<status>killed</status>')
    expect(killed.length).toBe(failed.length)
    fs.writeFileSync(parent, killed, { flag: 'r+' })
    const later = new Date(Date.now() + 5_000)
    fs.utimesSync(parent, later, later)
    expect((await w.read()).mercs.find((m) => m.agentId === AGENT)?.outcome?.state).toBe('killed')
    w.dispose()
  })
})

// --- the reader: freshness, retired watchers and guessed transcripts -----------

const reading = (over: Partial<SessionReading> = {}): SessionReading => ({
  title: null, model: null, effort: null, stopReason: null, lastTurnId: null, tasksCompleted: 0,
  lastHumanAt: null, mercs: [], contextUsed: null, contextWindow: 0, contextInferred: false, ...over,
})
const merc = (id: string, state: Mercenary['state'], session: string): Mercenary => ({
  agentId: id, label: id, agentType: null, model: null, effort: null, state, currentTool: null, tokens: 0,
  hasReport: false, read: false, finishedAt: null, parentKey: null, session,
} as Mercenary)

function fakeWatcher(sessionId: string, next: () => Promise<SessionReading>) {
  let seq = 0
  let ok = 0
  let from = 0
  return {
    sessionId,
    transcriptPath: '/nowhere',
    read: vi.fn(async () => {
      const mine = ++seq
      const r = await next()
      ok = Math.max(ok, mine)
      return r
    }),
    requestFresh: () => (from = seq + 1),
    readSince: (t: number) => ok >= t,
    get from() { return from },
    observeStatusline: vi.fn(),
    observeScreenPercent: vi.fn(),
    setAgentRun: vi.fn(),
    setOwner: vi.fn(),
    dispose: vi.fn(),
    start: vi.fn(),
  }
}

function readerOf(list: Pane[], over: Partial<ReaderDeps> = {}) {
  const panes = new Map(list.map((p) => [p.id, p]))
  const deps: ReaderDeps = {
    panes,
    ptyPid: () => 1,
    foregroundCommands: async () => new Map(),
    shellCwds: async () => new Map(),
    readContextFile: async () => null,
    readBranch: async () => null,
    isVisible: () => false,
    changed: () => {},
    ...over,
  }
  return createReader(deps)
}

describe('#9 every watcher that contributes rows is ticketed, and keeps its rows on failure', () => {
  it('a retired watcher that throws keeps the rows it last read, and the pane is not fresh', async () => {
    let fail = false
    const old = fakeWatcher('old', async () => {
      if (fail) throw new Error('EIO')
      return reading({ mercs: [merc('aold000000000001', 'working', 'old')] })
    })
    const cur = fakeWatcher('cur', async () => reading({ mercs: [merc('acur000000000001', 'paid', 'cur')] }))
    const pane = makePane({ id: 'p1', watcher: cur as never, retired: [old] as never })
    const r = readerOf([pane])
    await r.refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.agentId).sort()).toEqual(['acur000000000001', 'aold000000000001'])
    // The quit's fresh check: tickets for both.
    fail = true
    const tickets = [cur, old].map((w) => ({ w, t: w.requestFresh() }))
    await r.refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.agentId).sort()).toEqual(['acur000000000001', 'aold000000000001'])
    expect(pane.retired).toContain(old)
    expect(tickets[0]!.w.readSince(tickets[0]!.t)).toBe(true)
    expect(tickets.every(({ w, t }) => w.readSince(t))).toBe(false)
  })

  it('a retired watcher that throws with no rows read leaves its session to the records', async () => {
    const quests = new QuestStore()
    quests.settle('old', [newRecord('helper', 'aold000000000002', { sessionId: 'old', paneId: 'p1', state: 'working', ownerProof: 'transcript', attemptId: 'uuid:x', title: 'Saved' })], false)
    const old = fakeWatcher('old', async () => { throw new Error('EIO') })
    const cur = fakeWatcher('cur', async () => reading())
    const pane = makePane({ id: 'p1', watcher: cur as never, retired: [old] as never })
    await readerOf([pane], { quests }).refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.agentId)).toEqual(['aold000000000002'])
  })
})

describe('#4 a guessed transcript proves no owner', () => {
  it('a pane bound by the newest-unclaimed guess lists no helpers; they are OWNER UNKNOWN on the board', async () => {
    const cur = fakeWatcher('guess', async () => reading({ mercs: [merc('aguess0000000001', 'working', 'guess')] }))
    const pane = makePane({ id: 'p7', slot: 7, kind: 'shell', running: 'claude', watcher: cur as never, adoptedId: 'guess' })
    pane.binding = { sessionId: 'guess', generation: 0, proof: 'heuristic', since: null }
    await readerOf([pane]).refreshPane(pane)
    expect(pane.lastReading!.mercs).toEqual([])
    const rows = ownerUnknownRows([pane])
    expect(rows.map((m) => [m.agentId, m.owner?.state])).toEqual([['aguess0000000001', 'unknown']])
    // Its records carry no pane: OWNER UNKNOWN until a session record links them.
    expect(cur.setOwner).toHaveBeenCalledWith(expect.objectContaining({ paneId: null, proof: 'ambiguous' }))
    // Linked by a session record: the pane's own again.
    pane.binding = { sessionId: 'guess', generation: 1, proof: 'session-record', since: null }
    await readerOf([pane]).refreshPane(pane)
    expect(pane.lastReading!.mercs.map((m) => m.agentId)).toEqual(['aguess0000000001'])
    expect(ownerUnknownRows([pane])).toEqual([])
  })
})

describe('#3 a teardown lists only signals that were delivered', () => {
  it('a pid already gone (ESRCH) is not in processes, and its row keeps its own end evidence', async () => {
    const { deliverSignals } = await import('../src/main/quests')
    const { teardownSignalled, teardownCovers, settleUnobserved } = await import('../src/core/quests')
    const births = new Map([[100, 1_000], [200, 2_000], [300, 3_000]])
    // 200 is gone before its signal: process.kill throws ESRCH, signal() returns false. 400 has no verified birth.
    const sent: number[] = []
    const delivered = deliverSignals([100, 200, 300, 400], births, (pid) => { sent.push(pid); return pid !== 200 }, () => 9_000)
    expect(sent).toEqual([100, 200, 300, 400])
    expect(delivered).toEqual([{ pid: 100, birth: 1_000, at: 9_000 }, { pid: 300, birth: 3_000, at: 9_000 }])
    const q = new QuestStore()
    const at = 10_000
    const helper = newRecord('helper', 'h200', { sessionId: 's', paneId: 'p', state: 'working', attemptId: 'uuid:h', lastObservedAt: at - 100, ownerProof: 'transcript' })
    q.settle('s', [helper], true)
    q.noteTeardown(at, 0, { covered: q.atWork(() => true, () => ({ pid: 200, birth: 2_000 })), intended: [...births].map(([pid, birth]) => ({ pid, birth })) })
    // Before delivery is recorded (a crash in between), nothing was signalled.
    expect(teardownSignalled(q.teardowns()[0]!, { pid: 100, birth: 1_000 })).toBe(false)
    q.noteTeardownDelivered(at, delivered)
    q.noteTeardownGone(at, [{ pid: 100, birth: 1_000 }, { pid: 200, birth: 2_000 }, { pid: 300, birth: 3_000 }])
    const t = q.teardowns()[0]!
    // A feature's row whose verified process is 200 (shells, hired): not signalled by this quit.
    expect(teardownSignalled(t, { pid: 200, birth: 2_000 })).toBe(false)
    expect(teardownSignalled(t, { pid: 300, birth: 3_000 })).toBe(true)
    // The helper run by 200: not covered, so it keeps its own evidence (LOST CONTACT here), never STOPPED ON QUIT.
    expect(teardownCovers(t, questKey(helper), 'uuid:h')).toBe(false)
    expect(settleUnobserved(helper, [t])?.state).toBe('lost-contact')
    // Saved and read back: the delivery times survive, the intent is kept apart.
    const file = path.join(root, 'quests.json')
    const s = new QuestStore({ file })
    s.noteTeardown(at, 0, { covered: [], intended: [{ pid: 1, birth: 2 }] })
    s.noteTeardownDelivered(at, [{ pid: 1, birth: 2, at: 9_500 }])
    s.saveSync()
    const back = parseQuestStore(fs.readFileSync(file, 'utf8'))!.teardowns[0]!
    expect([back.processes, back.intended]).toEqual([[{ pid: 1, birth: 2, at: 9_500 }], [{ pid: 1, birth: 2 }]])
  })
})

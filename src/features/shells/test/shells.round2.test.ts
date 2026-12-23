/**
 * Round 2 of the quest-log accuracy work (2026-12-11 review and live recording):
 *
 *  #1  only a producer's notice ends a shell: never one quoted in a tool's
 *      output or in prose (replay fixture), never a status
 *      that is not an end, never one naming another call;
 *  #3  a command's own time limit only once the limit was reached;
 *  #6  a failed look in the task folder is tried again;
 *  #7  each helper transcript is its own file: replaced or cut short, the
 *      session is read again and what the old bytes said is gone;
 *  NEW Monitor tasks have rows (replay fixture), ended by TaskStop,
 *      a terminal notice, expiry, or their time out with their process gone;
 *      a Codex wrapper shell is its own row once its job ended; scanNow and
 *      complete() for a replay.
 *
 * Fixtures under ./fixtures are cut from the real transcripts and scrubbed
 * (ids, times, keys and statuses kept; every text a placeholder).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import type { Teardown } from '@core/quests'
import { mercWork } from '@core/subagents'
import { absorb, cleanShell, judge, newBook, reasonText, shellKey, type ShellFacts, type ShellsView } from '../core'
import { endedAtLimit, timeLimitOf } from '../limit'
import { lstartMs, procTableIn, realDeps, startShells, writersIn, type FileStat, type ShellsDeps, type WriterSet } from '../main'
import { shellsRenderer } from '../renderer'
import type { MainHost } from '../../../main/host'
import { printBefore } from '../../../main/recordFile'

const L = (o: unknown) => JSON.stringify(o)
const iso = (t: number) => new Date(t).toISOString()
const H = 60 * 60_000
const FIX = path.join(__dirname, 'fixtures')
const fixture = (dir: string, name: string) => fs.readFileSync(path.join(FIX, dir, name), 'utf8').split('\n').filter(Boolean)

const PROJECT = '/projects/-p-site'
const SESSION = 'sess-0002'
const TRANSCRIPT = `${PROJECT}/${SESSION}.jsonl`
const SUBAGENTS = `${PROJECT}/${SESSION}/subagents`
const DIR = `/private/tmp/claude-501/-p-site/${SESSION}/tasks`
const out = (id: string) => `${DIR}/${id}.output`

const bashUse = (toolId: string, at: number, command: string, description = 'Placeholder') =>
  L({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description, run_in_background: true } }] } })
const bgResult = (toolId: string, id: string, at: number) =>
  L({
    type: 'user', timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${out(id)}.`, is_error: false }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: out(id) },
  })
const envelope = (id: string, toolId: string | null, status: string | null, summary: string, extra = '') =>
  `<task-notification>\n<task-id>${id}</task-id>\n${toolId ? `<tool-use-id>${toolId}</tool-use-id>\n` : ''}<output-file>${out(id)}</output-file>\n${status ? `<status>${status}</status>\n` : ''}<summary>${summary}</summary>\n${extra}</task-notification>`
const enqueue = (body: string, at: number) => L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: body })
const delivered = (body: string, at: number) => L({ type: 'user', timestamp: iso(at), origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: body } })
const covers = (...ids: string[]) => ({ covered: ids.map((id) => ({ key: shellKey(id), attempt: id })) })

// --- a main harness over fake files and processes ---------------------------------

interface Opts {
  now: number
  transcript?: string[]
  children?: Record<string, string[]>
  outputs?: Record<string, { text: string; mtime: number }>
  writers?: Record<string, number[]>
  procs?: Map<number, { ppid: number; birth: number | null; command?: string | null }> | null
  agentPid?: number | null
  paneStartedAt?: number
  teardowns?: Teardown[]
  facts?: Map<string, { through: number; facts: ShellFacts }>
  claimed?: (id: string) => boolean
  claimEnded?: (id: string) => boolean
}

function harness(o: Opts) {
  let now = o.now
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const inodes = new Map<string, number>()
  let nextIno = 100
  const put = (f: string, text: string, ino?: number) => {
    files.set(f, text)
    if (ino !== undefined || !inodes.has(f)) inodes.set(f, ino ?? nextIno++)
  }
  if (o.transcript) put(TRANSCRIPT, o.transcript.join('\n') + '\n')
  for (const [id, lines] of Object.entries(o.children ?? {})) {
    put(`${SUBAGENTS}/agent-${id}.jsonl`, lines.join('\n') + '\n')
    put(`${SUBAGENTS}/agent-${id}.meta.json`, JSON.stringify({ description: 'placeholder helper' }))
  }
  for (const [id, x] of Object.entries(o.outputs ?? {})) {
    put(out(id), x.text)
    mtimes.set(out(id), x.mtime)
  }
  const state = { writers: new Map(Object.entries(o.writers ?? {}).map(([id, pids]) => [out(id).replace(/^\/private/, ''), pids])), writersFail: false, procs: o.procs ?? null }
  const facts = o.facts ?? new Map()
  const bytes = (f: string) => Buffer.byteLength(files.get(f) ?? '')
  const deps: ShellsDeps = {
    now: () => now,
    appStartedAt: now - H,
    size: async (f) => (files.has(f) ? bytes(f) : null),
    stat: async (f): Promise<FileStat | null> => (files.has(f) ? { size: bytes(f), mtimeMs: mtimes.get(f) ?? now - H, ino: inodes.get(f) ?? null, birthtimeMs: null } : null),
    linesFrom: async (f, start, visit, maxBytes) => {
      const buf = Buffer.from(files.get(f) ?? '')
      let end = start
      while (end < buf.length) {
        const nl = buf.indexOf(0x0a, end)
        if (nl < 0) break
        visit(buf.subarray(end, nl).toString('utf8'))
        end = nl + 1
        if (maxBytes !== undefined && end - start >= maxBytes) break
      }
      return end
    },
    mtime: async (f) => (files.has(f) ? (mtimes.get(f) ?? now - H) : null),
    tail: async (f, n) => (files.get(f) ?? '').slice(-n),
    head: async (f, n) => Buffer.from(files.get(f) ?? '').subarray(0, n).toString('utf8'),
    tasksDir: () => DIR,
    files: async () => [...files.keys()].filter((f) => f.startsWith(`${DIR}/`)).map((f) => ({ name: f.slice(DIR.length + 1), file: f, mtimeMs: mtimes.get(f) ?? now, bornMs: (mtimes.get(f) ?? now) - H })),
    children: async (t) => (t === TRANSCRIPT ? [...files.keys()].filter((f) => f.startsWith(`${SUBAGENTS}/`) && f.endsWith('.jsonl')) : []),
    writers: async (list) => {
      if (state.writersFail) return null
      const set: WriterSet = new Set()
      set.pids = new Map()
      for (const f of list) {
        const k = f.replace(/^\/private/, '')
        const pids = state.writers.get(k)
        if (pids) {
          set.add(k)
          set.pids.set(k, pids)
        }
      }
      return set
    },
    procs: async () => state.procs,
    loadFacts: async (t) => facts.get(t) ?? null,
    saveFacts: async (t, through, f) => { facts.set(t, { through, facts: JSON.parse(JSON.stringify(f)) }) },
    reveal: vi.fn(),
    pageBytes: 1024 * 1024,
  }
  const panes = new Map<string, unknown>([
    ['a', { id: 'a', slot: 23, label: null, kind: 'agent', cwd: '/p/site', startedAt: o.paneStartedAt ?? now - 2 * H, watcher: { transcriptPath: TRANSCRIPT }, ports: [], claudePid: o.agentPid ? { pid: o.agentPid } : null }],
  ])
  const host = {
    panes, push: vi.fn(), settled: () => true, teardowns: () => (o.teardowns ?? []).map((q) => ({ ...q, ...(q.processes ? { processes: q.processes.map((p) => ({ at: q.at, ...p })) } : {}) })), on: () => () => {},
    claimed: o.claimed, claimEnded: o.claimEnded,
  } as unknown as MainHost
  const f = startShells(host, deps)
  return {
    f, files, put, mtimes, state, facts, deps,
    now: () => now,
    later: (ms: number) => { now += ms },
    scan: async () => { await f.scanNow(); now += 3_000 },
    view: () => (f.snapshot!() as ShellsView)['a'] ?? [],
    busy: () => mercWork(f.workLists!('a')).commands,
  }
}

// --- #1 only a producer's notice ------------------------------------------------------

describe('#1 a quoted notice never ends a shell', () => {
  // A shell launched and failed, by its notice as enqueued and as delivered. A helper's row a
  // day later is a
  // Bash result whose output happened to contain that notice's markup.
  const parent = fixture('p11-quoted-notice', 'parent.jsonl')
  const helper = fixture('p11-quoted-notice', 'agent-add51a56260263a9a.jsonl')
  const failedAt = Date.parse('2026-12-10T09:37:14.071Z')

  it('FAILED, exit 1, at its own notice\'s time, not the quote\'s', () => {
    const b = newBook()
    for (const l of parent) absorb(b, l)
    for (const l of helper) absorb(b, l, { helper: 'add51a56260263a9a' })
    const j = judge(b.shells.get('b3gq36t8y')!, { now: Date.parse('2026-12-11T08:00:00Z'), paneStartedAt: null })
    expect(j).toMatchObject({ state: 'failed', exitCode: 1, endedAt: failedAt })
  })
  it('replayed through main, the helper transcript read beside the parent', async () => {
    const h = harness({ now: Date.parse('2026-12-11T08:00:00Z'), transcript: parent, children: { add51a56260263a9a: helper } })
    await h.scan()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'b3gq36t8y', state: 'failed', exitCode: 1, endedAt: failedAt })])
  })
  const T = Date.parse('2026-12-11T10:00:00Z')
  const live = [bashUse('toolu_live', T, 'npx serve'), bgResult('toolu_live', 'blive0001', T)]
  const running = (lines: string[]) => {
    const b = newBook()
    for (const l of [...live, ...lines]) absorb(b, l)
    return judge(b.shells.get('blive0001')!, { now: T + 60_000, paneStartedAt: T - H })
  }
  it('a completed envelope pasted into prose, or carried in a tool result, leaves a running shell running', () => {
    const body = envelope('blive0001', 'toolu_live', 'completed', 'Background command "x" completed (exit code 0)')
    // Ordinary prose (no producer origin).
    expect(running([L({ type: 'user', timestamp: iso(T + 1000), message: { role: 'user', content: body } })])).toMatchObject({ state: 'running' })
    // A tool result's text, even in a row Claude Code marked as a notice delivery.
    expect(running([L({ type: 'user', timestamp: iso(T + 1000), origin: { kind: 'task-notification' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_z', content: body }] } })])).toMatchObject({ state: 'running' })
    // A queue removal, an attachment copy.
    expect(running([L({ type: 'queue-operation', operation: 'remove', timestamp: iso(T + 1000), content: body })])).toMatchObject({ state: 'running' })
    // The producer's own: it ends.
    expect(running([enqueue(body, T + 1000)])).toBeNull()
    expect(running([delivered(`[SYSTEM NOTIFICATION - NOT USER INPUT]\nplaceholder preamble\n\n${body}`, T + 1000)])).toBeNull()
  })
  it('a status that is not an end, or none, changes nothing: never STOPPED by default', () => {
    expect(running([enqueue(envelope('blive0001', 'toolu_live', 'running', 'x'), T + 1000)])).toMatchObject({ state: 'running' })
    expect(running([enqueue(envelope('blive0001', 'toolu_live', null, 'x'), T + 1000)])).toMatchObject({ state: 'running' })
    // A saved record with a status absorb never takes: read hostilely, still not an end.
    const s = cleanShell({ id: 'blive0001', startedAt: T, notice: { status: 'pending', at: T + 1000 }, aliveAt: T + 50_000 })!
    expect(judge(s, { now: T + 60_000, paneStartedAt: T - H })).toMatchObject({ state: 'running' })
  })
  it('a notice naming another call for this id is not about this shell; its identity is read from the head, not the summary', () => {
    expect(running([enqueue(envelope('blive0001', 'toolu_other', 'failed', 'failed with exit code 1'), T + 1000)])).toMatchObject({ state: 'running' })
    // A summary quoting a task id is not the notice's task.
    expect(running([enqueue(envelope('bsomeone1', null, 'failed', 'about <task-id>blive0001</task-id> failed with exit code 1'), T + 1000)])).toMatchObject({ state: 'running' })
  })
  it('the exit code is the summary\'s own, not one quoted in the description', () => {
    const b = newBook()
    for (const l of [...live, enqueue(envelope('blive0001', 'toolu_live', 'failed', 'Background command "retry on exit code 7" failed with exit code 2'), T + 1000)]) absorb(b, l)
    expect(judge(b.shells.get('blive0001')!, { now: T + H, paneStartedAt: T - H })).toMatchObject({ state: 'failed', exitCode: 2 })
  })
})

// --- #3 a time limit only when reached ----------------------------------------------------

describe('#3 TIME LIMIT only for a run that reached its limit', () => {
  it('timeout 1s and an immediate 124 is the command\'s own failure; a 124 at the limit is the wrapper\'s', () => {
    const lim = timeLimitOf('timeout 1s ./run.sh')!
    const t0 = 1_000_000
    expect(endedAtLimit(lim, 124, t0, t0 + 300)).toBe(false)
    expect(endedAtLimit(lim, 124, t0, t0 + 990)).toBe(false)
    expect(endedAtLimit(lim, 124, t0, t0 + 1_050)).toBe(true)
    // Long limits keep their small proportional slack.
    const eight = timeLimitOf('timeout 8h x')!
    expect(endedAtLimit(eight, 124, t0, t0 + 8 * H - 30_000)).toBe(true)
    expect(endedAtLimit(eight, 124, t0, t0 + 8 * H - 120_000)).toBe(false)
    const T = Date.parse('2026-12-11T10:00:00Z')
    const b = newBook()
    for (const l of [bashUse('toolu_t', T, 'timeout 1s ./run.sh'), bgResult('toolu_t', 'btime0001', T + 5), enqueue(envelope('btime0001', 'toolu_t', 'failed', 'failed with exit code 124'), T + 400)]) absorb(b, l)
    expect(judge(b.shells.get('btime0001')!, { now: T + H, paneStartedAt: T - H })).toMatchObject({ state: 'failed', exitCode: 124, reason: { kind: 'exit', code: 124 } })
  })
})

// --- #6 a failed look is tried again ----------------------------------------------------

describe('#6 the look in the task folder is retried until it works', () => {
  it('a shell held open whose launch no line holds, named by its producer (a task status line), is found once lsof answers', async () => {
    const T = Date.parse('2026-12-11T10:00:00Z')
    // Round 5: a writer alone is no row; Claude Code's own task status line names it as a background task.
    const status = L({ type: 'attachment', timestamp: iso(T - H), attachment: { type: 'task_status', taskType: 'local_bash', taskId: 'bheld0001', description: 'Serve the site' } })
    const h = harness({ now: T, transcript: [L({ type: 'user', timestamp: iso(T - H), message: { role: 'user', content: 'x' } }), status], outputs: { bheld0001: { text: 'up\n', mtime: T - 10_000 } }, writers: { bheld0001: [501] } })
    h.state.writersFail = true
    await h.scan()
    expect(h.view()).toEqual([])
    expect(h.f.complete('a')).toBe(false)
    h.state.writersFail = false
    h.later(10_000)
    await h.scan()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bheld0001', state: 'running', alive: true })])
    expect(h.f.complete('a')).toBe(true)
  })
})

// --- #7 each helper transcript is its own file ---------------------------------------------

describe('#7 a replaced or shortened helper transcript is read again', () => {
  const T = Date.parse('2026-12-11T10:00:00Z')
  const parent = [L({ type: 'user', timestamp: iso(T - H), message: { role: 'user', content: 'x' } })]
  const helperLines = [bashUse('toolu_h', T, 'npx serve'), bgResult('toolu_h', 'bchild001', T)]

  it('replaced with the same size: the checkpoint\'s facts from the old file are dropped', async () => {
    const first = harness({ now: T + 60_000, transcript: parent, children: { a1234567890abcdef: helperLines } })
    await first.scan()
    expect(first.view().map((s) => s.id)).toEqual(['bchild001'])
    first.later(31_000)
    await first.scan()
    const saved = first.facts.get(TRANSCRIPT)!
    const child = Object.values(saved.facts.children)[0]!
    expect(child).toMatchObject({ head: expect.any(String), headLen: expect.any(Number) })
    // Same size, other bytes, same inode (rewritten in place).
    const original = first.files.get(`${SUBAGENTS}/agent-a1234567890abcdef.jsonl`)!
    const replaced = original.replaceAll('bchild001', 'bother001').replaceAll('toolu_h', 'toolu_q')
    expect(Buffer.byteLength(replaced)).toBe(Buffer.byteLength(original))
    const second = harness({ now: T + 2 * 60_000, transcript: parent, children: { a1234567890abcdef: [] }, facts: first.facts })
    second.put(`${SUBAGENTS}/agent-a1234567890abcdef.jsonl`, replaced)
    await second.scan()
    await second.scan()
    expect(second.view().map((v) => v.id)).toEqual(['bother001'])
  })
  it('cut short while running: read again, and the shell it no longer names stays as it was known (core/questFacts)', async () => {
    const h = harness({ now: T + 60_000, transcript: parent, children: { a1234567890abcdef: helperLines } })
    await h.scan()
    expect(h.view().map((s) => s.id)).toEqual(['bchild001'])
    h.put(`${SUBAGENTS}/agent-a1234567890abcdef.jsonl`, L({ type: 'user', timestamp: iso(T), message: { role: 'user', content: 'x' } }) + '\n')
    h.mtimes.set(`${SUBAGENTS}/agent-a1234567890abcdef.jsonl`, h.now())
    // A quiet helper transcript is looked at once a minute.
    h.later(61_000)
    await h.scan()
    await h.scan()
    expect(h.view().map((s) => s.id)).toEqual(['bchild001'])
  })
  it('a replacement by a new inode is seen without reading the head', async () => {
    const h = harness({ now: T + 60_000, transcript: parent, children: { a1234567890abcdef: helperLines } })
    await h.scan()
    const f = `${SUBAGENTS}/agent-a1234567890abcdef.jsonl`
    const text = h.files.get(f)!
    h.put(f, text.replaceAll('bchild001', 'bchild002'), 999)
    h.mtimes.set(f, h.now())
    h.later(61_000)
    await h.scan()
    await h.scan()
    expect(h.view().map((s) => s.id).sort()).toEqual(['bchild001', 'bchild002'])
  })
})

// --- Monitor tasks ---------------------------------------------------------------------

describe('Monitor tasks have rows', () => {
  // A helper started three Monitors: one stopped by TaskStop seconds later, one with its "stream
  // ended" notice in the parent, one under the pane's claude process and gone after its 5m
  // expiry notice.
  // The scrubbed TaskStop message gets back Claude Code's own fixed opening.
  const helper = fixture('monitor-task-by-helper', 'helper.jsonl').map((l) => l.replace('"message":"[text:390]"', '"message":"Successfully stopped task: bivlbn465 ([text:351])"'))
  const parent = fixture('monitor-task-by-helper', 'parent.jsonl')
  const launched = Date.parse('2026-12-11T18:52:06.954Z')
  const expiry = enqueue(`<task-notification>\n<task-id>byury2sar</task-id>\n<summary>Monitor event: "[text:30]"</summary>\n<event>[Monitor expired after 5m with no events delivered. Re-arm it if you still need the watch.]</event>\n</task-notification>`, Date.parse('2026-12-11T18:57:06.963Z'))
  const event = (at: number) => enqueue(`<task-notification>\n<task-id>byury2sar</task-id>\n<summary>Monitor event: "[text:30]"</summary>\n<event>placeholder line</event>\n</task-notification>`, at)
  // How Claude Code runs a Monitor's command (zsh -c ... eval '<command>'), the command scrubbed as in the fixture.
  const RUNS = "/bin/zsh -c source /placeholder/snapshot.sh 2>/dev/null || true && eval '[text:334]' < /dev/null && pwd -P >| /tmp/placeholder-cwd"
  type Row = { ppid: number; birth: number | null; command?: string | null }
  const table = (alive: boolean) => new Map<number, Row>([
    [3341, { ppid: 3009, birth: Date.parse('2026-12-11T16:05:00Z'), command: 'claude' }],
    ...(alive ? [[40728, { ppid: 3341, birth: Date.parse('2026-12-11T18:52:06Z'), command: RUNS }] as [number, Row]] : []),
    [40956, { ppid: 40728, birth: Date.parse('2026-12-11T18:52:12Z'), command: 'tail -f placeholder' }],
  ])

  it('reads the launches: the stopped one is STOPPED by its agent, the finished one is gone, the running one is a MONITOR row by its helper', async () => {
    const h = harness({ now: launched + 60_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await h.scan()
    const rows = h.view()
    expect(rows.map((s) => [s.id, s.state, s.kind])).toEqual([['byury2sar', 'running', 'monitor'], ['bivlbn465', 'stopped', 'monitor']])
    expect(rows[0]).toMatchObject({ helper: 'placeholder helper', alive: true, startedAt: launched })
    expect(reasonText(rows[1]!.reason)).toBe('its agent stopped it')
  })
  it('a running monitor is running work: kept at work, warned about at quit, listed in the teardown', async () => {
    const h = harness({ now: launched + 2 * 60_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'running', alive: true })
    expect(h.busy()).toBe(1)
    expect(h.f.quitReasons!()).toEqual(['1 background command is still running (P23 SITE). Quitting stops it.'])
    expect(h.f.atTeardown!()).toEqual([{ key: shellKey('byury2sar'), attempt: 'byury2sar' }])
  })
  it('found by its process (one child of the pane\'s agent born as it launched), then known by pid and birth', async () => {
    const h = harness({ now: launched + 61_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await h.scan()
    const rec = (h.f.persist!() as { records: Array<{ nativeId: string; process: unknown; extra: Record<string, unknown> }> }).records.find((r) => r.nativeId === 'byury2sar')!
    expect(rec.process).toEqual({ pid: 40728, birth: Date.parse('2026-12-11T18:52:06Z') })
    expect(rec.extra).toMatchObject({ kind: 'monitor', timeoutMs: 300000 })
  })
  it('its expiry notice ends it: TIME LIMIT, DONE, no exit code', async () => {
    const h = harness({ now: launched + 6 * 60_000, transcript: [...parent, event(launched + 30_000), expiry], children: { ae995c59cb594d220: helper } })
    await h.scan()
    const v = h.view().find((s) => s.id === 'byury2sar')!
    expect(v).toMatchObject({ state: 'time-limit', exitCode: null, endedAt: Date.parse('2026-12-11T18:57:06.963Z') })
    expect(reasonText(v.reason)).toBe('ran to its 5m limit')
    expect(h.f.quitReasons!()).toEqual([])
  })
  it('an event notice is word from it, not an end', () => {
    const b = newBook()
    for (const l of helper) absorb(b, l, { helper: 'ae995c59cb594d220' })
    absorb(b, event(launched + 3 * 60_000))
    expect(judge(b.shells.get('byury2sar')!, { now: launched + 4 * 60_000, paneStartedAt: null })).toMatchObject({ state: 'running', alive: true })
  })
  it('its process gone at its time with no expiry notice: OUTCOME UNKNOWN (round 5: never TIME LIMIT on a disappearance); gone before its time with no word: LOST CONTACT', async () => {
    const h = harness({ now: launched + 61_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'running', alive: true })
    // Gone early: missing, then missing again 30 s on.
    h.state.procs = table(false)
    h.later(60_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ state: 'running' })
    h.later(31_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'lost-contact' })

    const late = harness({ now: launched + 4 * 60_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await late.scan()
    late.state.procs = table(false)
    late.later(60_000)
    await late.scan()
    late.later(31_000)
    await late.scan()
    expect(late.view()[0]).toMatchObject({ id: 'byury2sar', state: 'outcome-unknown', endedAt: null })
  })
  it('a failed process look, or an agent that is not the one that launched it, concludes nothing', async () => {
    const h = harness({ now: launched + 5 * 60_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: null })
    await h.scan()
    h.later(91_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'running', alive: false })
    expect(h.f.quitReasons!()[0]).toMatch(/may still be running/)
    const newer = new Map(table(false))
    newer.set(3341, { ppid: 3009, birth: launched + 60_000 })
    const r = harness({ now: launched + 5 * 60_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: newer })
    await r.scan()
    r.later(91_000)
    await r.scan()
    expect(r.view()[0]).toMatchObject({ id: 'byury2sar', state: 'running', alive: false })
    // Ten minutes past its time with no word at all: no longer RUNNING, but passing the deadline
    // proves no expiry: OUTCOME UNKNOWN, history, leaving the log a day after its deadline.
    h.later(10 * 60_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'outcome-unknown', endedAt: null })
    expect(h.f.quitReasons!()).toEqual([])
    h.later(24 * H)
    await h.scan()
    expect(h.view().find((s) => s.id === 'byury2sar')).toBeUndefined()
  })
  it('a birth window alone never binds: an unrelated child of the agent born as it launched is not its process', async () => {
    const other = new Map(table(false))
    other.set(40800, { ppid: 3341, birth: Date.parse('2026-12-11T18:52:06Z'), command: "/bin/zsh -c eval 'npm run build' < /dev/null" })
    // Past the four minutes its launch, read live, stands as proof of life; before its deadline.
    const h = harness({ now: launched + 4 * 60_000 + 30_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: other })
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'running', alive: false })
    const rec = (h.f.persist!() as { records: Array<{ nativeId: string; process: unknown }> }).records.find((r) => r.nativeId === 'byury2sar')!
    expect(rec.process).toBeNull()
    // Nor is it taken as gone: a candidate was there.
    h.later(61_000)
    await h.scan()
    h.later(61_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ state: 'running' })
  })
  it('a child whose birth cannot be read is never dropped: nothing is concluded, never bound, never gone', async () => {
    const blind = new Map(table(false))
    blind.set(40728, { ppid: 3341, birth: null, command: RUNS })
    const h = harness({ now: launched + 4 * 60_000 + 30_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: blind })
    await h.scan()
    h.later(61_000)
    await h.scan()
    h.later(61_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'running', alive: false })
  })
  it('PID REUSE: its pid there born at another time is not it, on that one verified look', async () => {
    const h = harness({ now: launched + 61_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await h.scan()
    expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
    const reused = new Map(table(false))
    reused.set(40728, { ppid: 1, birth: launched + 90_000, command: 'something else' })
    h.state.procs = reused
    h.later(61_000)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'byury2sar', state: 'lost-contact' })
    // Its birth unreadable on a later look is not it gone either (another case): known pid, unknown birth, nothing concluded.
    const k = harness({ now: launched + 61_000, transcript: parent, children: { ae995c59cb594d220: helper }, agentPid: 3341, procs: table(true) })
    await k.scan()
    const unknown = new Map(table(false))
    unknown.set(40728, { ppid: 3341, birth: null, command: RUNS })
    k.state.procs = unknown
    k.later(61_000)
    await k.scan()
    k.later(31_000)
    await k.scan()
    expect(k.view()[0]).toMatchObject({ state: 'running' })
  })
  it('the window tags it MONITOR, a shell SHELL', () => {
    const view: ShellsView = {
      a: [
        { id: 'byury2sar', paneId: 'a', description: 'Watch', state: 'running', startedAt: 1, endedAt: null, lastOutputAt: null, reason: null, serving: false, alive: true, kind: 'monitor' },
        { id: 'bshell001', paneId: 'a', description: 'Serve', state: 'running', startedAt: 0, endedAt: null, lastOutputAt: null, reason: null, serving: false, alive: true },
      ],
    }
    const ui = shellsRenderer.useFeature({ snap: { features: { shells: view } } } as never)
    const [camp] = ui.questCamps!('a')
    const tag = camp!.utility!.tag as (m: unknown) => string
    expect(camp!.mercs.map((m) => tag(m))).toEqual(['MONITOR', 'SHELL'])
  })
})

// --- a Codex wrapper after its job ----------------------------------------------------------

describe('a wrapper shell that outlives its Codex job is its own row again', () => {
  const T = Date.parse('2026-12-11T10:00:00Z')
  const lines = [bashUse('toolu_c', T, 'codex exec placeholder; sleep 600'), bgResult('toolu_c', 'bwrap0001', T)]
  const head = 'OpenAI Codex\nsession id: 01a26672-f8fb-7730-a557-8629e298a98b\n'
  const job = '01a26672-f8fb-7730-a557-8629e298a98b'
  it('hidden while its job runs; RUNNING by itself once the job ended and it is still held', async () => {
    let ended = false
    const h = harness({ now: T + 60_000, transcript: lines, outputs: { bwrap0001: { text: head, mtime: T + 30_000 } }, writers: { bwrap0001: [600] }, claimed: (id) => id === job, claimEnded: (id) => id === job && ended })
    await h.scan()
    expect(h.view()).toEqual([])
    expect(h.busy()).toBe(0)
    ended = true
    await h.scan()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bwrap0001', state: 'running', alive: true })])
    expect(h.busy()).toBe(1)
  })
  it('once it has ended too, the job\'s row is the one row again', async () => {
    const done = [...lines, enqueue(envelope('bwrap0001', 'toolu_c', 'failed', 'failed with exit code 1'), T + 90_000)]
    const h = harness({ now: T + 2 * 60_000, transcript: done, outputs: { bwrap0001: { text: head, mtime: T + 30_000 } }, claimed: (id) => id === job, claimEnded: () => true })
    await h.scan()
    expect(h.view()).toEqual([])
  })
})

// --- the replay seam ------------------------------------------------------------------------

describe('scanNow and complete for a replay', () => {
  it('complete only once every session is read whole; scanNow waits for its scan', async () => {
    const T = Date.parse('2026-12-11T10:00:00Z')
    const h = harness({ now: T, transcript: [bashUse('toolu_1', T - 60_000, 'x'), bgResult('toolu_1', 'bscan0001', T - 60_000)] })
    expect(h.f.complete()).toBe(true) // nothing followed yet
    h.f.tick!()
    await h.f.scanNow()
    expect(h.f.complete()).toBe(true)
    expect(h.view().map((s) => s.id)).toEqual(['bscan0001'])
  })
})

// --- small parsers ---------------------------------------------------------------------------

describe('process looks', () => {
  it('lsof -F pan names the writers and their pids; ps lstart is local time', () => {
    const w = writersIn(['p40728', 'f1', 'aw', `n${out('bxx000001')}`, 'p41', 'f3', 'ar', `n${out('bxx000002')}`])
    expect([...w]).toEqual([out('bxx000001').replace(/^\/private/, '')])
    expect(w.pids!.get(out('bxx000001').replace(/^\/private/, ''))).toEqual([40728])
    expect(lstartMs('Fri Dec 11 10:52:06 2026')).toBe(new Date(2026, 11, 11, 10, 52, 6).getTime())
    expect(lstartMs('garbage')).toBeNull()
    expect(procTableIn(['  40728  3341 Fri Dec 11 10:52:06 2026', 'bad'])).toEqual(new Map([[40728, { ppid: 3341, birth: new Date(2026, 11, 11, 10, 52, 6).getTime() }]]))
  })
  it('a shell\'s writer is kept by pid and birth, so a teardown that signalled it can be told', async () => {
    const T = Date.parse('2026-12-11T10:00:00Z')
    const h = harness({
      now: T + 2 * 60_000, transcript: [bashUse('toolu_w', T, 'npx serve'), bgResult('toolu_w', 'bwrit0001', T)],
      outputs: { bwrit0001: { text: 'up\n', mtime: T } }, writers: { bwrit0001: [777] }, procs: new Map([[777, { ppid: 1, birth: T + 1000 }]]),
    })
    await h.scan()
    const rec = (h.f.persist!() as { records: Array<{ nativeId: string; process: unknown }> }).records.find((r) => r.nativeId === 'bwrit0001')!
    expect(rec.process).toEqual({ pid: 777, birth: T + 1000 })
  })
})

describe('#3 "harNES restarted" by the processes the quit signalled', () => {
  it('a writer verified before the quit, listed among the signalled, reads harNES restarted; another birth of that pid does not', async () => {
    const T = Date.parse('2026-12-11T10:00:00Z')
    const quitAt = T + 10 * 60_000
    const lines = [bashUse('toolu_p', T, 'npx serve'), bgResult('toolu_p', 'bproc0001', T)]
    const before = harness({ now: T + 2 * 60_000, transcript: lines, outputs: { bproc0001: { text: 'up\n', mtime: T + 60_000 } }, writers: { bproc0001: [777] }, procs: new Map([[777, { ppid: 1, birth: T + 1000 }]]) })
    await before.scan()
    const saved = JSON.parse(JSON.stringify(before.f.persist!()))
    const after = (processes: Array<{ pid: number; birth: number }>) => {
      const h = harness({ now: quitAt + 5 * 60_000, paneStartedAt: quitAt + 60_000, transcript: lines, outputs: { bproc0001: { text: 'up\n', mtime: T + 60_000 } }, teardowns: [{ at: quitAt, appStartedAt: T - H, covered: [{ key: shellKey('bproc0001'), attempt: 'bproc0001' }], processes }], procs: new Map() })
      h.f.restore!(saved)
      return h
    }
    const yes = after([{ pid: 777, birth: T + 1000 }])
    await yes.scan()
    expect(yes.view()[0]).toMatchObject({ id: 'bproc0001', state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: quitAt } })
    const no = after([{ pid: 777, birth: T + 50_000 }])
    await no.scan()
    // Not harNES's quit: an absence, so a second look a minute on must agree (core/liveness).
    expect(no.view()[0]).toMatchObject({ id: 'bproc0001', state: 'running' })
    no.later(61_000)
    await no.scan()
    expect(no.view()[0]).toMatchObject({ id: 'bproc0001', state: 'lost-contact' })
  })
})

// The teardown key shape is the store's: a covered entry made here matches what core reads.
describe('teardown cover', () => {
  it('a covered entry names the shell by its quest key and attempt', () => {
    expect(covers('b1').covered[0]).toEqual({ key: 'shell||b1', attempt: 'b1' })
  })
})

describe('a checkpoint is bound to the file read', () => {
  it('a paged read says which file (device and inode) it read; a line longer than the page is still whole', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shells-read-'))
    try {
      const file = path.join(dir, 't.jsonl')
      fs.writeFileSync(file, 'a'.repeat(100) + '\nb\n')
      const deps = realDeps(() => {}, path.join(dir, 'cache'))
      const seen: string[] = []
      const end = await deps.linesFrom(file, 0, (l) => seen.push(l), 10)
      // Whole lines only, the one longer than the page among them.
      expect(seen[0]).toBe('a'.repeat(100))
      expect(end).toBe(seen.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0))
      const st = fs.statSync(file)
      // And the read-time print at the offset reached, as recordFile's own.
      expect(deps.readIdOf!(file)).toEqual({ dev: st.dev, ino: st.ino, print: await printBefore(file, end), printAt: end })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

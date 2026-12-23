/**
 * Shells recovered: a `killed` notice as the
 * session closed, the output's other end mark, shells launched before the
 * part of the transcript read (from their output files and from the saved
 * board), and a shell whose process is gone with no word at all.
 *
 * Fixtures are synthetic, in the shapes Claude Code writes.
 */

import { describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import {
  absorb, absorbOutputEnd, hasEndMark, judge, listShells, needsAttention, newBook, reasonText, recoverShell, seedRecords, shellIdOfOutput,
  type ShellsView,
} from '../core'
import { judge as judgeShell, shellFromRecord, shellQuestRecord, viewOf } from '../core'
import { shellFacts } from '../renderer'
import { LIVE_CHECK_MS, QUIET_MS, startShells, type ShellsDeps } from '../main'
import type { MainHost } from '../../../main/host'
import { mercWork } from '@core/subagents'

const L = (o: unknown) => JSON.stringify(o)
const T0 = Date.parse('2026-12-09T19:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const DIR = '/private/tmp/claude-501/-p-site/sess/tasks'

const launch = (toolId: string, at: number, description = 'Serve the mock on port 8801') =>
  L({
    type: 'assistant',
    timestamp: iso(at),
    message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command: 'npx serve -p 8801', description, run_in_background: true } }] },
  })
const started = (toolId: string, id: string, at: number) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${DIR}/${id}.output. You will be notified when it completes.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: `${DIR}/${id}.output` },
  })
const notice = (id: string, status: string, summary: string, at: number) =>
  L({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: iso(at),
    content: `<task-notification>\n<task-id>${id}</task-id>\n<output-file>${DIR}/${id}.output</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`,
  })
/** The one-shell orphan notice: the shell's own id, and only the summary says why. */
const orphanOne = (id: string, at: number) =>
  notice(id, 'stopped', `Background shell command "Serve the mock on port 8801" didn't finish before the previous session ended.`, at)

const ctx = (over: Partial<{ now: number; paneStartedAt: number | null; appStartedAt: number }> = {}) => ({
  now: T0 + 2 * 60 * 60_000,
  paneStartedAt: T0 - 60 * 60_000,
  appStartedAt: T0 - 2 * 60 * 60_000,
  ...over,
})

describe('a killed notice as the session closed', () => {
  // Seen live: two dev servers, "killed" in the transcript's last
  // lines as the session ended; the pane came back hours later.
  const lines = [launch('toolu_1', T0), started('toolu_1', 'bserve001', T0), notice('bserve001', 'killed', 'Background command "Serve the mock on port 8801" was stopped', T0 + 60 * 60_000)]
  const b = newBook()
  for (const l of lines) absorb(b, l)
  const s = b.shells.get('bserve001')!

  it('written before the pane started: KILLED, cause not on record; its time alone is not "the session restarted" (round 7)', () => {
    const j = judge(s, ctx({ paneStartedAt: T0 + 90 * 60_000 }))!
    expect(j).toMatchObject({ state: 'stopped', endedAt: T0 + 60 * 60_000, reason: { kind: 'killed', by: null } })
    expect(reasonText(j.reason)).toBeNull()
  })
  it('the same while the session that wrote it runs', () => {
    expect(judge(s, ctx({ paneStartedAt: T0 - 60 * 60_000 }))!.reason).toEqual({ kind: 'killed', by: null })
  })
  it('the orphan notice written when the session resumes keeps the time it was killed', () => {
    const r = newBook()
    for (const l of [...lines, orphanOne('bserve001', T0 + 5 * 60 * 60_000)]) absorb(r, l)
    const j = judge(r.shells.get('bserve001')!, ctx({ paneStartedAt: T0 + 5 * 60 * 60_000 }))!
    expect(j.endedAt).toBe(T0 + 60 * 60_000)
    expect(j.reason).toMatchObject({ kind: 'restart', at: T0 + 60 * 60_000 })
  })
})

describe('the end marks an output file carries', () => {
  it('reads the detached mark as an end, how unknown', () => {
    const tail = 'listening on 8801\n\n[process exited while detached; exit code unknown]\n'
    expect(hasEndMark(tail)).toBe(true)
    expect(hasEndMark('[exited with code 0]\n')).toBe(true)
    expect(hasEndMark('[killed]')).toBe(true)
    expect(hasEndMark('still going\n')).toBe(false)
    const b = newBook()
    for (const l of [launch('toolu_1', T0), started('toolu_1', 'bdetach01', T0)]) absorb(b, l)
    const s = b.shells.get('bdetach01')!
    expect(absorbOutputEnd(s, tail, T0 + 1000)).toBe(true)
    // Not an end until a look finds nothing holding the file to write.
    expect(judge(s, ctx({ paneStartedAt: T0 - 1000 }))).toMatchObject({ state: 'running', alive: false })
    s.noWriterAt = T0 + 2000
    expect(judge(s, ctx({ paneStartedAt: T0 - 1000 }))).toMatchObject({ state: 'ended', reason: { kind: 'detached' } })
  })
  it('names only shell outputs, not a subagent link', () => {
    expect(shellIdOfOutput('bqfrb7378.output')).toBe('bqfrb7378')
    expect(shellIdOfOutput('afern-tales-911a1b421d271a0a.output')).toBeNull()
    expect(shellIdOfOutput('b12.output')).toBeNull()
  })
})

describe('a shell launched before the part read', () => {
  it('takes a notice read before it was known', () => {
    const b = newBook()
    absorb(b, notice('bearly001', 'killed', 'Background command "Long watch" was stopped', T0 + 1000))
    expect(b.shells.size).toBe(0)
    expect(recoverShell(b, 'bearly001', `${DIR}/bearly001.output`, T0)).toBe(true)
    expect(b.shells.get('bearly001')).toMatchObject({ description: 'Long watch', notice: { status: 'killed' } })
    expect(recoverShell(b, 'bearly001', `${DIR}/bearly001.output`, T0)).toBe(false)
  })
  it('a legacy saved list seeds a book', () => {
    const saved = [{ id: 'brun00001', toolUseId: 'toolu_1', description: 'Serve the mock on port 8801', command: 'npx serve -p 8801', startedAt: T0, outputFile: `${DIR}/brun00001.output` }]
    const back = newBook()
    expect(seedRecords(back, JSON.parse(JSON.stringify(saved)))).toBe(1)
    expect(seedRecords(back, [{ nope: true }, 'x', null])).toBe(0)
    expect(seedRecords(back, 'not a list')).toBe(0)
    expect(listShells(back, 'p', ctx({ paneStartedAt: T0 - 1 }))).toEqual([expect.objectContaining({ id: 'brun00001', state: 'running', description: 'Serve the mock on port 8801' })])
  })
})

describe('the shells feature, past the transcript', () => {
  /**
   * `files` is the session's task folder; `writers` the files some process
   * holds to write (null: the look failed).
   */
  function harness(opts: {
    lines?: string[]
    files?: Array<{ name: string; tail: string; bornMs: number; mtimeMs: number }>
    writers?: string[] | null
    restore?: unknown
    paneStartedAt?: number
  }) {
    let now = T0 + 60 * 60_000
    const text = (opts.lines ?? [L({ type: 'user', timestamp: iso(T0), message: { content: 'hi' } })]).join('\n') + '\n'
    const file = '/projects/-p-site/sess.jsonl'
    const mtimes = new Map<string, number>()
    let writers: Set<string> | null = opts.writers === null ? null : new Set((opts.writers ?? []).map((n) => `/tmp/claude-501/-p-site/sess/tasks/${n}`))
    const deps: ShellsDeps = {
      now: () => now,
      appStartedAt: T0 - 2 * 60 * 60_000,
      size: async (f) => (f === file ? Buffer.byteLength(text) : f.endsWith('.output') ? 10 : null),
      linesFrom: async (_f, start, visit) => {
        if (start === 0) for (const l of text.trimEnd().split('\n')) visit(l)
        return Buffer.byteLength(text)
      },
      mtime: async (f) => mtimes.get(f) ?? opts.files?.find((x) => `${DIR}/${x.name}` === f)?.mtimeMs ?? T0,
      tail: async (f) => opts.files?.find((x) => `${DIR}/${x.name}` === f)?.tail ?? '',
      head: async () => '',
      tasksDir: () => DIR,
      files: async () => (opts.files ?? []).map((x) => ({ name: x.name, file: `${DIR}/${x.name}`, bornMs: x.bornMs, mtimeMs: x.mtimeMs })),
      writers: vi.fn(async (list: readonly string[]) => (writers === null ? null : new Set(list.map((f) => f.replace(/^\/private/, '')).filter((f) => writers!.has(f))))),
      reveal: vi.fn(),
    }
    const panes = new Map<string, unknown>([
      ['a', { id: 'a', slot: 1, label: null, kind: 'agent', cwd: '/p/site', startedAt: opts.paneStartedAt ?? T0 - 60 * 60_000, watcher: { transcriptPath: file }, ports: [] }],
    ])
    const f = startShells({ panes, push: vi.fn(), settled: () => true } as unknown as MainHost, deps)
    if (opts.restore !== undefined) f.restore!(opts.restore)
    const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }
    return {
      f, deps, mtimes,
      setWriters: (names: string[] | null) => { writers = names === null ? null : new Set(names.map((n) => `/tmp/claude-501/-p-site/sess/tasks/${n}`)) },
      tick: async () => { f.tick!(); await settle(); now += 3_000 },
      later: (ms: number) => { now += ms },
      now: () => now,
      view: () => (f.snapshot!() as ShellsView)['a'] ?? [],
      busy: () => mercWork(f.workLists!('a')).commands,
    }
  }

  it('finds a running shell whose launch no line holds from its output file, held to write, when its producer names it', async () => {
    // Seen live: a quiet watch, 0 bytes of output, still held by its process.
    // Round 5: only with an identity from its producer (here its task status line); a writer alone is no row.
    const status = L({ type: 'attachment', timestamp: iso(T0), attachment: { type: 'task_status', taskType: 'local_bash', taskId: 'bwatch001', description: 'Watch the miner' } })
    const bare = harness({
      lines: [launch('toolu_f', T0 + 1000, 'A foreground build')],
      files: [{ name: 'bwatch001.output', tail: '', bornMs: T0 - 60_000, mtimeMs: T0 - 60_000 }],
      writers: ['bwatch001.output'],
    })
    await bare.tick()
    expect(bare.view()).toEqual([])
    const h = harness({
      lines: [status, launch('toolu_f', T0 + 1000, 'A foreground build')],
      files: [
        { name: 'bwatch001.output', tail: '', bornMs: T0 - 60_000, mtimeMs: T0 - 60_000 },
        { name: 'bended001.output', tail: 'ok\n[exited with code 0]\n', bornMs: T0 - 60_000, mtimeMs: T0 },
        // No end mark and nobody writing to it: proof of nothing (shells from no transcript).
        { name: 'bstray001.output', tail: 'some output', bornMs: T0 - 60_000, mtimeMs: T0 },
        // Born as an unanswered Bash call was made: that foreground call's own output.
        { name: 'bfore0001.output', tail: 'building', bornMs: T0 + 1000, mtimeMs: T0 + 2000 },
        { name: 'aagent-0123456789abcdef.output', tail: '', bornMs: T0 - 60_000, mtimeMs: T0 },
      ],
      writers: ['bwatch001.output', 'bfore0001.output'],
    })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bwatch001', state: 'running', alive: true, startedAt: T0 - 60_000, description: 'Watch the miner' })])
    expect(h.deps.writers).toHaveBeenCalledWith([`${DIR}/bwatch001.output`, `${DIR}/bstray001.output`])
  })
  it('recovers nothing when the look for writers fails', async () => {
    const h = harness({ files: [{ name: 'bwatch001.output', tail: '', bornMs: T0 - 60_000, mtimeMs: T0 }], writers: null })
    await h.tick()
    expect(h.view()).toEqual([])
  })
  it('a shell saved with the board, launch unread and nothing writing to it: OUTCOME UNKNOWN, named as saved, never a guessed restart', async () => {
    const saved = { cleared: [], seen: [], running: { a: { file: '/projects/-p-site/sess.jsonl', shells: [{ id: 'bsaved001', toolUseId: 'toolu_9', description: 'Watch the miner', command: 'tail -f log', startedAt: T0 - 2 * 60 * 60_000, outputFile: `${DIR}/bsaved001.output` }] } } }
    const h = harness({ restore: saved })
    await h.tick()
    // Two looks a minute apart must agree (core/liveness).
    h.later(61_000)
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bsaved001', description: 'Watch the miner', state: 'outcome-unknown' })])
    expect(needsAttention(h.view()[0]!)).toBe(false)
    expect((h.f.persist!() as { running: Record<string, unknown> }).running).toEqual({})
  })
  it('a saved shell from an older transcript of the pane stays with the pane', async () => {
    const saved = { running: { a: { file: '/projects/-p-site/other.jsonl', shells: [{ id: 'bsaved001', description: 'x', startedAt: T0 }] } } }
    const h = harness({ restore: saved, writers: ['bsaved001.output'] })
    await h.tick()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bsaved001', state: 'running', alive: true })])
  })
  it('persists records and the running ones with the transcript they came from, and still reads a bare cleared list', async () => {
    const h = harness({ lines: [launch('toolu_1', T0), started('toolu_1', 'brun00001', T0)], writers: ['brun00001.output'] })
    await h.tick()
    expect(h.f.persist!()).toMatchObject({
      cleared: [], seen: [],
      running: { a: { file: '/projects/-p-site/sess.jsonl', shells: [expect.objectContaining({ id: 'brun00001', description: 'Serve the mock on port 8801', startedAt: T0 })] } },
      records: [expect.objectContaining({ nativeId: 'brun00001', state: 'working' })],
    })
    const old = harness({ restore: ['bgone0001'] })
    expect((old.f.persist!() as { cleared: string[] }).cleared).toEqual(['bgone0001'])
  })

  describe('a shell whose process is gone, with no word', () => {
    const lines = [launch('toolu_1', T0), started('toolu_1', 'bghost001', T0)]
    it('nothing holds it to write and it is quiet: never RUNNING for good, and keeps nothing at work', async () => {
      // Seen live: RUNNING for hours, card WORKING, keep-alives sent for it.
      const h = harness({ lines, writers: [] })
      h.mtimes.set(`${DIR}/bghost001.output`, T0)
      await h.tick()
      // The first look with no writer only marks it unconfirmed; it keeps nothing at work meanwhile.
      expect(h.view()[0]).toMatchObject({ state: 'running', alive: false })
      expect(h.busy()).toBe(0)
      h.later(61_000)
      await h.tick()
      expect(h.view()[0]).toMatchObject({ state: 'outcome-unknown' })
      expect(h.busy()).toBe(0)
      // It writes again: alive after all.
      h.later(61_000)
      h.mtimes.set(`${DIR}/bghost001.output`, h.now() - 1000)
      await h.tick()
      expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
      expect(h.busy()).toBe(1)
      // Quiet again, and held: alive.
      h.setWriters(['bghost001.output'])
      h.later(10 * 60_000)
      await h.tick()
      expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
      // Quiet, and let go: harNES saw it alive, so it is LOST CONTACT, news until seen.
      h.setWriters([])
      h.later(2 * 60_000)
      await h.tick()
      expect(h.view()[0]).toMatchObject({ state: 'running' })
      h.later(61_000)
      await h.tick()
      expect(h.view()[0]).toMatchObject({ state: 'lost-contact' })
      expect(reasonText(h.view()[0]!.reason)).toMatch(/^no word from it since \d\d:\d\d$/)
      expect(needsAttention(h.view()[0]!)).toBe(true)
    })
    it('a quiet shell held to write stays RUNNING; a failed look concludes nothing', async () => {
      const held = harness({ lines, writers: ['bghost001.output'] })
      await held.tick()
      expect(held.view()[0]).toMatchObject({ state: 'running', alive: true })
      const failed = harness({ lines, writers: null })
      await failed.tick()
      expect(failed.view()[0]).toMatchObject({ state: 'running', alive: false })
    })
    it('is not found dead while it is still writing', async () => {
      const h = harness({ lines, writers: [] })
      h.mtimes.set(`${DIR}/bghost001.output`, T0 + 60 * 60_000 - 1000)
      await h.tick()
      expect(h.view()[0]).toMatchObject({ state: 'running', alive: true })
    })
  })
})

describe('round 8: an end line states an exact time only when a record proves the end then', () => {
  // The orphan notice alone: written when the next session starts, it says only that the shell did not outlive its session.
  const lines = [launch('toolu_1', T0), started('toolu_1', 'borph0008', T0), orphanOne('borph0008', T0 + 5 * 60 * 60_000)]
  const seenAt = T0 + 20 * 60_000
  const shell = () => {
    const b = newBook()
    for (const l of lines) absorb(b, l)
    const s = b.shells.get('borph0008')!
    s.aliveAt = seenAt
    return s
  }

  it('no end time on record: "last active at" its last proof of life, no ENDED time, never the pane\'s start or the notice\'s time', () => {
    const j = judgeShell(shell(), ctx({ now: T0 + 5 * 60 * 60_000 + 60_000, paneStartedAt: T0 + 4 * 60 * 60_000 }))!
    expect(j).toMatchObject({ state: 'stopped', endedAt: null, reason: { kind: 'restart', by: 'session', at: null, after: seenAt } })
    expect(reasonText(j.reason)).toBe(`last active at ${new Date(seenAt).toTimeString().slice(0, 5)}, then its session closed`)
    const v = viewOf(shell(), 'p', ctx({ now: T0 + 5 * 60 * 60_000 + 60_000, paneStartedAt: T0 + 4 * 60 * 60_000 }))!
    expect(shellFacts(v, T0 + 6 * 60 * 60_000)).not.toMatch(/ENDED/)
    // Never seen alive: the fact alone, no time.
    const b = newBook()
    for (const l of lines) absorb(b, l)
    expect(reasonText(judgeShell(b.shells.get('borph0008')!, ctx())!.reason)).toBe('its session closed')
  })

  it('the same words, end and listing from the saved record after a restart, whatever the pane\'s new start', () => {
    const live = judgeShell(shell(), ctx({ now: T0 + 5 * 60 * 60_000 + 60_000, paneStartedAt: T0 + 4 * 60 * 60_000 }))!
    const rec = shellQuestRecord(shell(), live, { paneId: 'p', file: '/projects/-p/sess.jsonl', sessionId: 'sess', ownerLabel: null, now: T0 + 5 * 60 * 60_000 + 60_000 }, { cleared: false, seen: false })
    expect(rec.endedAt).toBeNull()
    const back = shellFromRecord(JSON.parse(JSON.stringify(rec)))!
    const again = judgeShell(back, ctx({ now: T0 + 6 * 60 * 60_000, paneStartedAt: T0 + 6 * 60 * 60_000 - 1_000 }))!
    expect(again).toEqual(live)
    expect(reasonText(again.reason)).toBe(rec.cause)
    // Still listed a while after the notice, gone a day after it.
    expect(viewOf(back, 'p', ctx({ now: T0 + 6 * 60 * 60_000 }))).not.toBeNull()
    expect(viewOf(back, 'p', ctx({ now: T0 + 5 * 60 * 60_000 + 25 * 60 * 60_000 }))).toBeNull()
  })

  it('an earlier failure or kill on record keeps its proven time', () => {
    const b = newBook()
    for (const l of [launch('toolu_1', T0), started('toolu_1', 'borph0009', T0), notice('borph0009', 'failed', 'failed with exit code 144', T0 + H1), orphanOne('borph0009', T0 + 5 * H1)]) absorb(b, l)
    const j = judgeShell(b.shells.get('borph0009')!, ctx({ now: T0 + 6 * H1, paneStartedAt: T0 + 5 * H1 }))!
    expect(j).toMatchObject({ endedAt: T0 + H1, reason: { kind: 'restart', by: 'session', at: T0 + H1 } })
  })
})
const H1 = 60 * 60_000

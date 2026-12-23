/**
 * Round 5 of the quest accuracy work, the shells part:
 *  1. no row from an output file with a writer alone (a helper's foreground call): only a launch
 *     or producer identity makes one;
 *  2. the writer look's control file: every look fails until it exists and is
 *     verified in that same look;
 *  3. checkpoints bound to the read-time print, none saved without one;
 *  4. a Monitor bound only to a process running its whole command, in order,
 *     under the pane's agent; TIME LIMIT only on its expiry notice, its `[killed]` mark no
 *     expiry evidence;
 *  5. exit 124: the output's final write is the end while the file is there;
 *  6. a guessed session's shells are OWNER UNKNOWN, counted for no pane;
 *  7. "harNES restarted" against the signal's own delivery time.
 *
 * Fixtures are scrubbed from the real records (placeholders for all text).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { ORPHAN_UNKNOWN, type Teardown } from '@core/quests'
import { mercWork } from '@core/subagents'
import { absorb, asMerc, judge, newBook, runsCommand, shellKey, type ShellRecord, type ShellsView, type ShellView } from '../core'
import { realDeps, startShells, windowLines, type ShellsDeps, type WriterSet } from '../main'
import { lsofHolding } from './lsofStandIn'
import type { MainHost } from '../../../main/host'
import { checkpointFile } from '../../../main/checkpoint'

const L = (o: unknown) => JSON.stringify(o)
const H = 60 * 60_000
const iso = (t: number) => new Date(t).toISOString()
const FIX = path.join(__dirname, 'fixtures')
const fixLines = (dir: string, name: string): string[] => fs.readFileSync(path.join(FIX, dir, name), 'utf8').trimEnd().split('\n')
const fixMeta = (dir: string): Record<string, any> => JSON.parse(fs.readFileSync(path.join(FIX, dir, 'meta.json'), 'utf8'))

const tasksOf = (transcript: string) => `/private/tmp/claude-501/${path.basename(path.dirname(transcript))}/${path.basename(transcript, '.jsonl')}/tasks`
const outOf = (transcript: string, id: string) => `${tasksOf(transcript)}/${id}.output`
const helperFile = (transcript: string, id: string) => `${transcript.replace(/\.jsonl$/, '')}/subagents/agent-${id}.jsonl`

const bashUse = (toolId: string, at: number, command: string, description: string, background = true) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description, ...(background ? { run_in_background: true } : {}) } }] } })
const fgResult = (toolId: string, at: number) =>
  L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: 'ok' }] }, toolUseResult: { stdout: 'ok', stderr: '', interrupted: false, isImage: false, noOutputExpected: false } })
const bgResult = (toolId: string, id: string, at: number, file: string) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${file}.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id, backgroundOutputPath: file },
  })
const enqueue = (id: string, toolId: string, status: string, summary: string, at: number) =>
  L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${toolId}</tool-use-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>` })
const statusLine = (id: string, at: number) => L({ type: 'attachment', timestamp: iso(at), attachment: { type: 'task_status', taskType: 'local_bash', taskId: id, description: 'Placeholder task' } })
const monitorUse = (toolId: string, at: number, command: string) =>
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'Monitor', input: { command, description: 'Watch' } }] } })
const monitorResult = (toolId: string, id: string, at: number, timeoutMs: number) =>
  L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: 'Monitor started' }] }, toolUseResult: { taskId: id, timeoutMs, persistent: false } })

interface Opts {
  now: number
  file: string
  transcript: string[]
  /** Helper transcripts by helper id, listed in this order. */
  helpers?: Record<string, string[]>
  outputs?: Record<string, { text: string; mtime: number; born?: number }>
  held?: string[]
  pageBytes?: number
  procs?: Map<number, { ppid: number; birth: number | null; command?: string | null }> | null
  agentPid?: number
  teardowns?: Teardown[]
  binding?: { proof: string } | null
  facts?: Map<string, { through: number; facts: unknown }>
  readIdOf?: ShellsDeps['readIdOf']
}

function harness(o: Opts) {
  let now = o.now
  let mono = 1_000_000
  const files = new Map<string, string>()
  const mtimes = new Map<string, number>()
  const borns = new Map<string, number>()
  files.set(o.file, o.transcript.join('\n') + '\n')
  mtimes.set(o.file, o.now)
  const helperFiles: string[] = []
  for (const [id, lines] of Object.entries(o.helpers ?? {})) {
    const f = helperFile(o.file, id)
    helperFiles.push(f)
    files.set(f, lines.join('\n') + '\n')
    mtimes.set(f, o.now)
  }
  for (const [f, x] of Object.entries(o.outputs ?? {})) {
    files.set(f, x.text)
    mtimes.set(f, x.mtime)
    if (x.born !== undefined) borns.set(f, x.born)
  }
  const state = { held: new Set((o.held ?? []).map((f) => f.replace(/^\/private/, ''))), procs: o.procs ?? null, windowReads: 0 }
  const facts = o.facts ?? new Map()
  const bytes = (f: string) => Buffer.byteLength(files.get(f) ?? '')
  const deps: ShellsDeps = {
    now: () => now,
    mono: () => mono,
    epoch: () => 0,
    appStartedAt: o.now - H,
    size: async (f) => (files.has(f) ? bytes(f) : null),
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
    tail: async (f, n) => {
      const text = files.get(f) ?? ''
      if (Buffer.byteLength(text) <= n) return text
      const cut = Buffer.from(text).subarray(-n).toString('utf8')
      return cut.slice(cut.indexOf('\n') + 1)
    },
    head: async (f, n) => (files.get(f) ?? '').slice(0, n),
    tasksDir: tasksOf,
    files: async (dir) => [...files.keys()].filter((f) => f.startsWith(`${dir}/`)).map((f) => ({ name: f.slice(dir.length + 1), file: f, mtimeMs: mtimes.get(f) ?? now, bornMs: borns.get(f) ?? (mtimes.get(f) ?? now) - H })),
    children: async (t) => (t === o.file ? helperFiles : []),
    writers: async (list) => {
      const held = list.map((f) => f.replace(/^\/private/, '')).filter((f) => state.held.has(f))
      return Object.assign(new Set(held), { pids: new Map<string, number[]>() }) as WriterSet
    },
    procs: async () => state.procs,
    loadFacts: async (t) => (facts.get(t) as never) ?? null,
    saveFacts: async (t, through, f) => { facts.set(t, { through, facts: JSON.parse(JSON.stringify(f)) }) },
    reveal: vi.fn(),
    pageBytes: o.pageBytes ?? 1024 * 1024,
    ...(o.readIdOf ? { readIdOf: o.readIdOf } : {}),
    // As realDeps: the transcript's lines from `from` to `to`, found by time over its bytes (windowLines).
    launchWindow: async (f, from, to) => {
      const buf = Buffer.from(files.get(f) ?? '')
      state.windowReads += 1
      return windowLines(async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)), buf.length, from, to)
    },
  }
  const pane = { id: 'a', slot: 8, label: null, kind: 'agent', cwd: '/p/site', startedAt: o.now - 2 * H, watcher: { transcriptPath: o.file }, ports: [], claudePid: o.agentPid ? { pid: o.agentPid } : null, ...(o.binding ? { binding: { sessionId: 's', generation: 0, since: null, ...o.binding } } : {}) }
  const panes = new Map<string, unknown>([['a', pane]])
  const host = { panes, push: vi.fn(), settled: () => true, teardowns: () => o.teardowns ?? [], on: () => () => {} } as unknown as MainHost
  const f = startShells(host, deps)
  return {
    f, files, mtimes, state, pane, facts,
    now: () => now,
    later: (ms: number) => { now += ms; mono += ms },
    scan: async () => { await f.scanNow(); now += 3_000; mono += 3_000 },
    all: () => f.snapshot!() as ShellsView,
    view: (pane = 'a'): ShellView[] => ((f.snapshot!() as ShellsView)[pane] ?? []),
    readAll: async () => { for (let i = 0; i < 200 && f.reading!('a'); i++) await f.scanNow() },
  }
}

// --- 1. a writer alone is no row ------------------------------------------------

describe('1. an output file some process writes, with no launch or producer identity, is no row', () => {
  const file = '/projects/-p-moonstone/sess-p8.jsonl'
  const meta = fixMeta('p8-foreground-writer')
  const fg = fixLines('p8-foreground-writer', 'helper.jsonl')
  const born: number = meta['output'].bornMs
  const out = outOf(file, 'bctwqjnh4')
  // The session's other helpers: more foreground Bash calls read after it than the bounded list of calls keeps.
  const busy = Array.from({ length: 700 }, (_, i) => [bashUse(`toolu_busy${i}`, born + 60_000 + i * 10, 'placeholder', 'Placeholder', false), fgResult(`toolu_busy${i}`, born + 60_005 + i * 10)]).flat()
  const setup = (extra: string[] = [], pageBytes?: number) => harness({
    now: born + 2 * 60_000,
    file,
    transcript: ['{"type":"user","timestamp":"2026-12-12T00:00:00.000Z","message":{"role":"user","content":"x"}}', ...extra],
    // The real helper's foreground call and its answer, then a busy helper read after it.
    helpers: { 'afern-count-ed5784910113ec55': fg, 'zbusy-0000000000000000': busy },
    outputs: { [out]: { text: 'placeholder output\n', mtime: born + 60_000, born } },
    held: [out],
    ...(pageBytes ? { pageBytes } : {}),
  })

  it('the fixture is the real shape: a foreground call answered with no background task id', () => {
    const b = newBook()
    for (const l of fg) absorb(b, l)
    expect(b.shells.size).toBe(0)
    expect(JSON.parse(fg[1]!).toolUseResult.backgroundTaskId).toBeUndefined()
    expect(Date.parse(JSON.parse(fg[0]!).timestamp)).toBe(born - 5)
  })
  it('once the session is read whole (the look in the task folder): no row, no record, nothing at work', async () => {
    const h = setup()
    await h.readAll()
    for (let i = 0; i < 5; i++) {
      h.later(61_000)
      await h.scan()
    }
    expect(h.f.complete('a')).toBe(true)
    expect(Object.values(h.all()).flat().map((s) => s.id)).not.toContain('bctwqjnh4')
    expect(((h.f.persist!() as { records: Array<{ nativeId: string }> }).records).map((r) => r.nativeId)).not.toContain('bctwqjnh4')
    expect(mercWork(h.f.workLists!('a')).commands).toBe(0)
  })
  it('while the session is still being read (shown at once only with an identity): no row at any point', async () => {
    const h = setup([], 4096)
    for (let i = 0; i < 200; i++) {
      await h.scan()
      expect(Object.values(h.all()).flat().map((s) => s.id)).not.toContain('bctwqjnh4')
      if (!h.f.reading!('a') && i > 3) break
    }
    expect(h.f.reading!('a')).toBe(false)
  })
  it('the same file named by its producer (a task status line) is a row: an identity, not a writer, makes it one', async () => {
    const h = setup([statusLine('bctwqjnh4', born + 1_000)])
    await h.readAll()
    await h.scan()
    expect(h.view().map((s) => s.id)).toEqual(['bctwqjnh4'])
  })
  it('a row put back from an output file alone by an older build (a checkpoint) is let go once the read is whole', async () => {
    const legacy: ShellRecord = { id: 'bctwqjnh4', toolUseId: '', description: 'Background command', command: '', startedAt: born, outputFile: out, notice: null, helper: null, helperName: null, trailer: null, aliveAt: born + 60_000, noWriterAt: null, kind: 'shell', timeoutMs: null, launchedAt: null, procs: [], workDir: null }
    const facts = new Map([[file, { through: 1, facts: { v: 2, shells: [legacy], unplaced: [], pending: [], ended: [], children: {} } }]])
    const h = harness({ now: born + 2 * 60_000, file, transcript: ['{"type":"user","timestamp":"2026-12-12T00:00:00.000Z","message":{"role":"user","content":"x"}}'], facts, outputs: { [out]: { text: 'x\n', mtime: born + 60_000, born } }, held: [out] })
    await h.readAll()
    await h.scan()
    expect(h.view()).toEqual([])
  })
})

// --- 2. the control file -----------------------------------------------------------------------

describe('2. the look for writers: no control, no look', () => {
  it('a control that cannot be made fails every look (never a listing without it); made later, looks work; removed, it is made again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shells-ctl-'))
    const cache = path.join(dir, 'cache')
    const target = path.join(dir, 'target.output')
    fs.writeFileSync(target, '')
    const fd = fs.openSync(target, 'a')
    try {
      // A FILE where the cache folder should be: the control cannot be made.
      fs.writeFileSync(cache, 'not a folder')
      // A stand-in answers for `lsof` (the real one is asked once, in shells.lsofHangs.test.ts): the control is what is tested.
      const deps = realDeps(() => {}, cache, undefined, { cmd: lsofHolding(dir, [target]), limitMs: 60_000 })
      expect(await deps.writers!([target])).toBeNull()
      expect(await deps.writers!([target])).toBeNull()
      // The folder can be made now: the next look makes the control, verifies it, and sees the writer.
      fs.rmSync(cache)
      const seen = await deps.writers!([target])
      expect(seen).not.toBeNull()
      expect([...seen!]).toEqual([fs.realpathSync(target).replace(/^\/private(?=\/(tmp|var)\/)/, '')])
      // Removed between looks: made again, never a look without it.
      fs.rmSync(path.join(cache, 'writer-control'))
      const again = await deps.writers!([target])
      expect(again).not.toBeNull()
      expect(fs.existsSync(path.join(cache, 'writer-control'))).toBe(true)
    } finally {
      fs.closeSync(fd)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 200_000)
})

// --- 3. checkpoints and the read-time print ------------------------------------------------------

describe('3. a checkpoint is bound to the read-time print', () => {
  const facts = { v: 2 as const, shells: [], unplaced: [], pending: [], ended: [], children: {} }
  it('a paged read gives a print; a save without one is refused; a rewrite on the same inode is not certified', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shells-print-'))
    try {
      const cache = path.join(dir, 'cache')
      const file = path.join(dir, 't.jsonl')
      const text = Array.from({ length: 50 }, (_, i) => `{"n":${i},"pad":"${'a'.repeat(100)}"}`).join('\n') + '\n'
      fs.writeFileSync(file, text)
      const deps = realDeps(() => {}, cache)
      const end = await deps.linesFrom(file, 0, () => {}, 1000)
      const id = deps.readIdOf!(file)!
      expect(typeof id.print).toBe('string')
      expect(id.printAt).toBe(end)
      // No print: refused.
      await deps.saveFacts!(file, end, facts, { dev: id.dev, ino: id.ino })
      expect(fs.existsSync(checkpointFile(cache, file))).toBe(false)
      // REWRITTEN ON THE SAME INODE, same length, other bytes: the print taken at the read refuses it.
      const fd = fs.openSync(file, 'r+')
      fs.writeSync(fd, Buffer.from(text.replace(/a/g, 'b')), 0, Buffer.byteLength(text), 0)
      fs.closeSync(fd)
      expect(fs.statSync(file).ino).toBe(id.ino)
      await deps.saveFacts!(file, end, facts, id)
      expect(fs.existsSync(checkpointFile(cache, file))).toBe(false)
      // A read of the new bytes: saved, and loaded back with its own print, so a save needs no new read.
      const end2 = await deps.linesFrom(file, 0, () => {}, 1000)
      await deps.saveFacts!(file, end2, facts, deps.readIdOf!(file))
      expect(fs.existsSync(checkpointFile(cache, file))).toBe(true)
      const other = realDeps(() => {}, cache)
      const back = await other.loadFacts!(file)
      expect(back?.through).toBe(end2)
      // (The module keeps one read map: the loaded print is the one stored.)
      expect(other.readIdOf!(file)).toMatchObject({ printAt: end2, print: deps.readIdOf!(file)!.print })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('the feature keeps a session dirty, unsaved, while the host has no print for its offset', async () => {
    const file = '/projects/-p-site/sess-print.jsonl'
    const lines = [bashUse('toolu_1', Date.parse('2026-12-11T09:00:00Z'), 'npx serve', 'Serve'), bgResult('toolu_1', 'bprint001', Date.parse('2026-12-11T09:00:01Z'), outOf(file, 'bprint001'))]
    let id: { dev: number; ino: number; print?: string | null; printAt?: number } | null = { dev: 1, ino: 2 }
    const h = harness({ now: Date.parse('2026-12-11T10:00:00Z'), file, transcript: lines, readIdOf: () => id })
    await h.readAll()
    await h.scan()
    // Identity without a print: nothing saved.
    expect(h.facts.size).toBe(0)
    // A print for another offset: still nothing.
    id = { dev: 1, ino: 2, print: 'p', printAt: 3 }
    h.later(31_000)
    await h.scan()
    expect(h.facts.size).toBe(0)
    // Its print at the offset read: saved (it stayed dirty meanwhile).
    id = { dev: 1, ino: 2, print: 'p', printAt: Buffer.byteLength(lines.join('\n') + '\n') }
    h.later(31_000)
    await h.scan()
    expect(h.facts.get(file)?.through).toBe(id.printAt)
  })
})

// --- 4. monitors -------------------------------------------------------------------------------

describe('4. a Monitor: bound only to a process running its whole command, in order; TIME LIMIT only on its expiry notice', () => {
  it('runsCommand: one contiguous sequence in order, as ps shows it inside eval; never a set of its words', () => {
    const cmd = 'tail -f /tmp/x.log | grep --line-buffered ERROR'
    expect(runsCommand(`/bin/zsh -c source /s.sh 2>/dev/null || true && eval '${cmd}' < /dev/null`, cmd)).toBe(true)
    // The same words, in another order: not this command.
    expect(runsCommand("/bin/zsh -c eval 'grep --line-buffered ERROR | tail -f /tmp/x.log'", cmd)).toBe(false)
    // Its words spread over another command line: not it.
    expect(runsCommand('/usr/bin/tail -f /tmp/x.log /dev/null grep --line-buffered ERROR', cmd)).toBe(false)
    // A quote and a newline, as ps prints them (\'' and \012).
    expect(runsCommand("/bin/zsh -c eval 'echo '\\''hi'\\''\\012sleep 300' < /dev/null", "echo 'hi'\nsleep 300")).toBe(true)
    expect(runsCommand('/bin/zsh -c eval ls', 'ls')).toBe(false)
  })
  it('bound to a descendant of the pane\'s agent born in the launch window, whose command carries it; another child with its words reordered is not', async () => {
    const file = '/projects/-p-site/sess-mon.jsonl'
    const t0 = Date.parse('2026-12-11T18:52:06Z')
    const cmd = 'until [ -f /tmp/done ]; do sleep 2; done'
    const lines = [monitorUse('toolu_m', t0, cmd), monitorResult('toolu_m', 'bmon00001', t0 + 900, 300_000)]
    const procs = new Map<number, { ppid: number; birth: number | null; command?: string | null }>([
      [3341, { ppid: 1, birth: t0 - H, command: 'claude' }],
      // Its words, another order, a direct child: not it.
      [40700, { ppid: 3341, birth: t0, command: "/bin/zsh -c eval 'done; sleep 2; do until [ -f /tmp/done ];'" }],
      // Under a wrapper the agent started (a grandchild), its command whole and in order: it.
      [40727, { ppid: 3341, birth: t0 - H, command: 'wrapper' }],
      [40728, { ppid: 40727, birth: t0, command: `/bin/zsh -c eval '${cmd}' < /dev/null` }],
    ])
    const h = harness({ now: t0 + 61_000, file, transcript: lines, procs, agentPid: 3341 })
    await h.readAll()
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'bmon00001', state: 'running', alive: true, kind: 'monitor' })
    const s = (h.f.persist!() as { records: Array<{ nativeId: string; process: { pid: number } | null }> }).records.find((r) => r.nativeId === 'bmon00001')
    expect(s?.process?.pid).toBe(40728)
  })
  it('the producer\'s expiry event (queued in the parent, delivered in the helper) is TIME LIMIT; its [killed] mark alone is OUTCOME UNKNOWN', async () => {
    const meta = fixMeta('monitor-expiry-killed')
    const helper = fixLines('monitor-expiry-killed', 'helper.jsonl')
    const parent = fixLines('monitor-expiry-killed', 'parent.jsonl')
    const file = '/projects/-p-birdhouse/sess-p23.jsonl'
    const out = outOf(file, 'byury2sar')
    const end = meta['output'].mtimeMs as number
    const outputs = { [out]: { text: meta['output'].text as string, mtime: end, born: meta['output'].bornMs as number } }
    const withNotice = harness({ now: end + 2 * 60_000, file, transcript: parent, helpers: { ae995c59cb594d220: helper }, outputs })
    await withNotice.readAll()
    await withNotice.scan()
    expect(withNotice.view()[0]).toMatchObject({ id: 'byury2sar', kind: 'monitor', state: 'time-limit' })
    // The same, the expiry event not read (neither copy): its [killed] mark at its deadline, nothing writing.
    const noNotice = harness({ now: end + 2 * 60_000, file, transcript: ['{"type":"user","timestamp":"2026-12-11T18:00:00.000Z","message":{"role":"user","content":"x"}}'], helpers: { ae995c59cb594d220: helper.slice(0, 2) }, outputs, agentPid: 3341, procs: new Map([[3341, { ppid: 1, birth: end - H, command: 'claude' }]]) })
    await noNotice.readAll()
    for (let i = 0; i < 3; i++) {
      noNotice.later(61_000)
      await noNotice.scan()
    }
    // Its process looked for under the agent and gone, its [killed] mark read: not TIME LIMIT, not STOPPED.
    expect(noNotice.view()[0]).toMatchObject({ id: 'byury2sar', state: 'outcome-unknown' })
    expect(judge({ id: 'byury2sar', toolUseId: 't', description: 'Watch', command: 'x', startedAt: end - 300_000, outputFile: out, notice: null, helper: null, helperName: null, trailer: { status: 'killed', exitCode: null, at: end }, aliveAt: end - 60_000, noWriterAt: end + 60_000, kind: 'monitor', timeoutMs: 300_000, launchedAt: end - 300_000, procs: [], workDir: null }, { now: end + 2 * 60_000, paneStartedAt: null })).toMatchObject({ state: 'outcome-unknown' })
  })
})

// --- 5. exit 124 --------------------------------------------------------------------------------

describe('5. exit 124: the output\'s final write is the end while the file is there', () => {
  const file = '/projects/-p-qdc/sess-p24.jsonl'
  const call = Date.parse('2026-12-11T07:27:11.402Z')
  const result = Date.parse('2026-12-11T07:27:11.412Z')
  const cmd = 'cd placeholder && timeout 8h python3 -m http.server 8765 --bind 0.0.0.0'
  const lines = (noticeAt: number) => [bashUse('toolu_p24', call, cmd, 'Serve the mocks'), bgResult('toolu_p24', 'b2n7dzfip', result, outOf(file, 'b2n7dzfip')), enqueue('b2n7dzfip', 'toolu_p24', 'failed', 'Background command "Serve the mocks" failed with exit code 124', noticeAt)]

  it(': the notice, then the final write (its end mark) 14 ms later: TIME LIMIT, ended at the final write', async () => {
    const finalWrite = Date.parse('2026-12-11T15:27:11.580Z')
    const h = harness({ now: finalWrite + H, file, transcript: lines(Date.parse('2026-12-11T15:27:11.566Z')), outputs: { [outOf(file, 'b2n7dzfip')]: { text: 'GET / 200\n\n[exited with code 124]\n', mtime: finalWrite } } })
    await h.readAll()
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'b2n7dzfip', state: 'time-limit', endedAt: finalWrite, exitCode: 124 })
  })
  it('an inner command\'s own 124 whose notice came late: the final write is before the limit fell due, so FAILED', async () => {
    const finalWrite = result + 30 * 60_000
    const h = harness({ now: call + 9 * H, file, transcript: lines(result + 8 * H + 10_000), outputs: { [outOf(file, 'b2n7dzfip')]: { text: 'x\n[exited with code 124]\n', mtime: finalWrite } } })
    await h.readAll()
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'b2n7dzfip', state: 'failed', exitCode: 124 })
  })
  it('the output file gone and no proof saved: a notice reaching the deadline is not proof by itself (round 7): FAILED, exit 124', async () => {
    const h = harness({ now: call + 9 * H, file, transcript: lines(result + 8 * H + 10_000) })
    await h.readAll()
    await h.scan()
    expect(h.view()[0]).toMatchObject({ id: 'b2n7dzfip', state: 'failed', exitCode: 124, reason: { kind: 'exit', code: 124 } })
  })
  it('no end mark yet at the notice (still being finished): not dated from a write before it', async () => {
    const noticeAt = Date.parse('2026-12-11T15:27:11.566Z')
    const h = harness({ now: noticeAt + 5_000, file, transcript: lines(noticeAt), outputs: { [outOf(file, 'b2n7dzfip')]: { text: 'GET / 200\n', mtime: result + 7 * H } } })
    await h.readAll()
    await h.scan()
    // Until the mark lands, no final write is on record: not TIME LIMIT on the notice's time, and not dated from the last log line.
    expect(h.view()[0]).toMatchObject({ state: 'failed', exitCode: 124 })
    h.files.set(outOf(file, 'b2n7dzfip'), 'GET / 200\n\n[exited with code 124]\n')
    h.mtimes.set(outOf(file, 'b2n7dzfip'), noticeAt + 14)
    await h.scan()
    expect(h.view()[0]).toMatchObject({ state: 'time-limit', endedAt: noticeAt + 14 })
  })
})

// --- 6. a guessed session ---------------------------------------------------------------------

describe('6. a guessed session\'s shells are OWNER UNKNOWN, counted for no pane, until the binding is proved', () => {
  it('listed in OWNER UNKNOWN naming the candidate, not under the pane, holding nothing at work; proved, back under the pane', async () => {
    const file = '/projects/-p-site/sess-guess.jsonl'
    const t0 = Date.parse('2026-12-11T10:00:00Z')
    const out = outOf(file, 'bguess001')
    const h = harness({ now: t0 + 60_000, file, transcript: [bashUse('toolu_g', t0, 'npx serve', 'Serve'), bgResult('toolu_g', 'bguess001', t0 + 100, out)], held: [out], outputs: { [out]: { text: 'up\n', mtime: t0 + 50_000 } }, binding: { proof: 'heuristic' } })
    await h.readAll()
    await h.scan()
    expect(h.view('a')).toEqual([])
    expect(h.view(ORPHAN_UNKNOWN)).toEqual([expect.objectContaining({ id: 'bguess001', state: 'running', ownerUnknown: { label: expect.stringMatching(/^P8/) } })])
    expect(asMerc(h.view(ORPHAN_UNKNOWN)[0]!).owner).toEqual({ state: 'unknown', label: expect.stringMatching(/^P8/) })
    expect(h.f.workLists!('a')).toEqual([])
    // A later verified record proves the same session.
    ;(h.pane as { binding: { proof: string } }).binding.proof = 'session-record'
    await h.scan()
    expect(h.view('a').map((s) => s.id)).toEqual(['bguess001'])
    expect(h.view(ORPHAN_UNKNOWN)).toEqual([])
  })
})

// --- 7. a quit's delivery time ------------------------------------------------------------------

describe('7. "harNES restarted" only for an end at or after the signal\'s own delivery to the task', () => {
  const t0 = Date.parse('2026-12-11T10:00:00Z')
  const quit = t0 + H
  const proc = { pid: 4242, birth: t0 }
  const shell = (endAt: number): ShellRecord => ({
    id: 'bquit0001', toolUseId: 'toolu_q', description: 'Serve', command: 'npx serve', startedAt: t0, outputFile: null,
    notice: { status: 'failed', exitCode: 143, at: endAt, orphan: false }, helper: null, helperName: null, trailer: null,
    aliveAt: quit - 30_000, noWriterAt: null, kind: 'shell', timeoutMs: null, launchedAt: t0, procs: [proc], workDir: null,
  })
  const teardown = (deliveredAt?: number): Teardown => ({ at: quit, appStartedAt: t0 - H, covered: [{ key: shellKey('bquit0001'), attempt: 'bquit0001' }], processes: [{ ...proc, ...(deliveredAt !== undefined ? { at: deliveredAt } : {}) }] })
  const ctx = (q: Teardown) => ({ now: quit + H, paneStartedAt: quit + 120_000, teardowns: [q] })

  it('an exit after the teardown began but before its signal reached the task is its own, not the quit\'s', () => {
    expect(judge(shell(quit + 1_000), ctx(teardown(quit + 3_000)))).toMatchObject({ state: 'failed', exitCode: 143 })
    expect(judge(shell(quit + 4_000), ctx(teardown(quit + 3_000)))).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES' } })
  })
  it('a signal with no recorded delivery time covers nothing', () => {
    expect(judge(shell(quit + 4_000), ctx(teardown()))).toMatchObject({ state: 'failed', exitCode: 143 })
  })
})

// --- 1b. a running shell found by time, before the first read reaches it --------------------------

describe('1b. a held output with no identity yet: its launch looked for by time, without reading the history', () => {
  const file = '/projects/-p-site/sess-deep.jsonl'
  const t0 = Date.parse('2026-12-10T00:00:00Z')
  // A SPARSE LARGE TRANSCRIPT: a line every second for a day, ~6 MB, timestamps in order.
  const pad = 'p'.repeat(200)
  const filler = (at: number) => L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: pad } })
  const deepAt = t0 + 12 * H
  const out = outOf(file, 'bdeep0001')
  const build = (launch: string[], mangle?: (lines: string[]) => string[]) => {
    const lines: string[] = []
    for (let i = 0; i < 24 * 3600; i += 3) {
      const at = t0 + i * 1000
      if (at >= deepAt && lines.length && launch.length && !lines.includes(launch[0]!)) lines.push(...launch)
      lines.push(filler(at))
    }
    return mangle ? mangle(lines) : lines
  }
  const launch = [bashUse('toolu_deep', deepAt, 'python3 -m http.server 8801', 'Serve the mocks'), bgResult('toolu_deep', 'bdeep0001', deepAt + 120, out)]
  const setup = (lines: string[]) => harness({ now: t0 + 24 * H + 60_000, file, transcript: lines, pageBytes: 64 * 1024, held: [out], outputs: { [out]: { text: 'serving\n', mtime: deepAt + 30 * 60_000, born: deepAt + 121 } } })

  it('the launch deep in a large transcript shows RUNNING, named, on the first look, before the full read; reading bounded', async () => {
    const lines = build(launch)
    const h = setup(lines)
    expect(Buffer.byteLength(lines.join('\n'))).toBeGreaterThan(5 * 1024 * 1024)
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bdeep0001', state: 'running', alive: true, description: 'Serve the mocks' })])
    // And once the read is whole, the same row.
    await h.readAll()
    expect(h.view()).toEqual([expect.objectContaining({ id: 'bdeep0001', state: 'running', description: 'Serve the mocks' })])
  })
  it('windowLines: only the window, and at most a bounded read', async () => {
    const buf = Buffer.from(build(launch).join('\n') + '\n')
    let bytes = 0
    const got = await windowLines(async (pos, len) => { const b = buf.subarray(pos, Math.min(buf.length, pos + len)); bytes += b.length; return b }, buf.length, deepAt - 30_000, deepAt + 60_000)
    expect(got!.some((l) => l.includes('bdeep0001'))).toBe(true)
    expect(got!.every((l) => { const t = Date.parse(JSON.parse(l).timestamp); return t >= deepAt - 30_000 && t <= deepAt + 60_000 })).toBe(true)
    expect(bytes).toBeLessThan(2 * 1024 * 1024)
  })
  it('realDeps: the same window through one descriptor of a real file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shells-window-'))
    try {
      const f = path.join(dir, 't.jsonl')
      fs.writeFileSync(f, build(launch).join('\n') + '\n')
      const got = await realDeps(() => {}, path.join(dir, 'cache')).launchWindow!(f, deepAt - 30_000, deepAt + 60_000)
      expect(got!.filter((l) => l.includes('bdeep0001')).length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('timestamps out of order near the window: not found, no row (looked for again), never a wrong row', async () => {
    const lines = build(launch, (ls) => {
      const k = ls.findIndex((l) => l.includes('toolu_deep'))
      // A line stamped an hour earlier just before the launch.
      return [...ls.slice(0, k), filler(deepAt - H), ...ls.slice(k)]
    })
    const h = setup(lines)
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view()).toEqual([])
    const buf = Buffer.from(lines.join('\n') + '\n')
    expect(await windowLines(async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)), buf.length, deepAt - 30_000, deepAt + 60_000)).toBeNull()
  })
  it('timestamps missing around the window: not found, no row', async () => {
    const strip = (l: string) => L({ ...JSON.parse(l), timestamp: undefined })
    const lines = build(launch, (ls) => ls.map((l) => {
      const at = Date.parse(JSON.parse(l).timestamp)
      return Math.abs(at - deepAt) < 30 * 60_000 ? strip(l) : l
    }))
    const h = setup(lines)
    await h.scan()
    expect(h.f.reading!('a')).toBe(true)
    expect(h.view()).toEqual([])
  })
  it('a foreground call in the window (no background id): no row; a helper\'s own call likewise', async () => {
    const fg = [bashUse('toolu_fgd', deepAt, 'npm test', 'Run the tests', false), fgResult('toolu_fgd', deepAt + 40_000)]
    const h = setup(build(fg))
    await h.scan()
    expect(h.view()).toEqual([])
    expect(h.state.windowReads).toBeGreaterThan(0)
  })
})

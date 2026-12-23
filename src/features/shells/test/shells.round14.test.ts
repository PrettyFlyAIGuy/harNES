/**
 * Round 14: a text is a claim. OUTPUT
 * said "Nothing printed yet." for a shell whose launch names an output
 * file that was never written: the tail read gave the same '' for a missing
 * file as for an empty one. Fixtures are scrubbed: placeholder commands and
 * paths; ids, line kinds and fields kept.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { RECORD_COMMAND_MAX, absorb, newBook, shellFromRecord, shellQuestRecord, judge, type ShellsView } from '../core'
import { startShells, type ShellsDeps } from '../main'
import { outputWords, shellsRenderer } from '../renderer'
import { readTailStatus } from '../../../main/watcher'
import type { MainHost } from '../../../main/host'
import type { ShellDetail } from '../ipc'

const L = (o: unknown) => JSON.stringify(o)
const iso = (t: number) => new Date(t).toISOString()
const T = Date.parse('2026-12-11T09:12:40.000Z')
const FILE = '/projects/-p-app/sess.jsonl'
const OUT = '/private/tmp/claude-501/-p-app/sess/tasks'
const out = (id: string) => `${OUT}/${id}.output`

const launch = (toolId: string, at: number, command = 'npm run placeholder') =>
  L({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description: 'Run the placeholder', run_in_background: true } }] } })
const started = (toolId: string, id: string, at: number) =>
  L({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${out(id)}` }] }, toolUseResult: { backgroundTaskId: id, backgroundOutputPath: out(id) } })
const failed = (id: string, toolId: string, at: number) =>
  L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>${toolId}</tool-use-id>\n<status>failed</status>\n<summary>Background command "Run the placeholder" failed with exit code 1</summary>\n</task-notification>` })

type Tail = Awaited<ReturnType<NonNullable<ShellsDeps['tailRead']>>>

function harness(lines: string[], o: { tail?: Tail; stat?: { size: number; mtimeMs: number } | null; restore?: unknown } = {}) {
  let now = T + 10 * 60_000
  let text = lines.join('\n') + '\n'
  const deps: ShellsDeps = {
    now: () => now,
    appStartedAt: T - 60 * 60_000,
    size: async (f) => (f === FILE ? Buffer.byteLength(text) : null),
    linesFrom: async (_f, start, visit) => {
      const rest = Buffer.from(text).subarray(start).toString('utf8')
      const end = rest.lastIndexOf('\n')
      for (const l of rest.slice(0, end).split('\n')) visit(l)
      return start + Buffer.byteLength(rest.slice(0, end + 1))
    },
    mtime: async () => now - 5 * 60_000,
    ...(o.stat !== undefined ? { stat: async (f: string) => (f === FILE ? { size: Buffer.byteLength(text), mtimeMs: now - 60_000 } : o.stat ?? null) } : {}),
    tail: async () => '',
    tailRead: async () => o.tail ?? { ok: false, why: 'not-found' },
    head: async () => '',
    writers: async (files) => Object.assign(new Set(files.map((f) => f.replace(/^\/private/, ''))), { pids: new Map() }),
    reveal: vi.fn(),
  }
  const panes = new Map<string, unknown>([['a', { id: 'a', slot: 2, label: null, kind: 'agent', cwd: '/p/app', startedAt: T - 60 * 60_000, watcher: { transcriptPath: FILE }, ports: [] }]])
  const f = startShells({ panes, push: vi.fn(), settled: () => true, teardowns: () => [] } as unknown as MainHost, deps)
  if (o.restore !== undefined) f.restore!(o.restore)
  const handlers = new Map<string, (...a: unknown[]) => unknown>()
  f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) } as never)
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)) }
  return {
    f, deps,
    tick: async () => { f.tick!(); await settle(); now += 3_000 },
    append: (l: string) => { text += `${l}\n` },
    detail: (id: string) => handlers.get('harnes:shellsDetail')!({}, id) as Promise<ShellDetail | null>,
    view: () => f.snapshot!() as ShellsView,
  }
}

describe('round 14: OUTPUT says what its read found', () => {
  it('its launch names an output file that is not there: unavailable, not found, never "nothing printed"', async () => {
    const h = harness([launch('toolu_01M5', T), started('toolu_01M5', 'bzy0xsq8g', T + 200)], { tail: { ok: false, why: 'not-found' } })
    await h.tick()
    const d = (await h.detail('bzy0xsq8g'))!
    expect(d).toMatchObject({ output: null, read: 'not-found', file: out('bzy0xsq8g') })
    expect(outputWords(d).none).toBe('Output unavailable: its file was not found.')
    expect(outputWords(d).note).toBe('OUTPUT FILE NOT FOUND')
  })
  it('a file that could not be read says so', async () => {
    const h = harness([launch('toolu_1', T), started('toolu_1', 'b1aaaaaaa', T)], { tail: { ok: false, why: 'unreadable' } })
    await h.tick()
    const d = (await h.detail('b1aaaaaaa'))!
    expect(d).toMatchObject({ output: null, read: 'unreadable' })
    expect(outputWords(d)).toEqual({ none: 'Output unavailable: its file could not be read.', note: 'OUTPUT FILE COULD NOT BE READ', status: 'unavailable' })
  })
  it('an empty file: "Nothing printed yet." while it runs; finished, it printed nothing', async () => {
    const lines = [launch('toolu_1', T), started('toolu_1', 'b1aaaaaaa', T)]
    const h = harness(lines, { tail: { ok: true, text: '', size: 0, omitted: 0 } })
    await h.tick()
    const run = (await h.detail('b1aaaaaaa'))!
    expect(run).toMatchObject({ output: null, read: 'empty', running: true })
    expect(outputWords(run).none).toBe('Nothing printed yet.')
    h.append(failed('b1aaaaaaa', 'toolu_1', T + 60_000))
    await h.tick()
    const fin = (await h.detail('b1aaaaaaa'))!
    expect(fin).toMatchObject({ output: null, read: 'empty', running: false })
    expect(outputWords(fin)).toEqual({ none: 'It printed nothing.', note: 'PRINTED NOTHING' })
  })
  it('an output over the cap says how much is cut and how much is shown', async () => {
    const h = harness([launch('toolu_1', T), started('toolu_1', 'b1aaaaaaa', T)], { tail: { ok: true, text: 'step 9\nstep 10\n', size: 3 * 1024 * 1024, omitted: 3 * 1024 * 1024 - 16 * 1024 } })
    await h.tick()
    const d = (await h.detail('b1aaaaaaa'))!
    expect(d).toMatchObject({ output: 'step 9\nstep 10', read: 'ok', size: 3 * 1024 * 1024, omitted: 3 * 1024 * 1024 - 16 * 1024 })
    expect(outputWords(d).note).toBe('FIRST 3 MB CUT, LAST 16 KB SHOWN')
  })
  it('the open panel: its facts line says what the read found, and its empty line claims nothing', async () => {
    const view: ShellsView = { a: [{ id: 'bzy0xsq8g', paneId: 'a', description: 'Run the placeholder', state: 'done', startedAt: T, endedAt: T + 60_000, lastOutputAt: null, reason: null, serving: false }] }
    const shellsDetail = vi.fn(async (): Promise<ShellDetail> => ({ command: 'npm run placeholder', output: null, file: out('bzy0xsq8g'), read: 'not-found', running: false }))
    const shellsSeen = vi.fn(async () => {})
    vi.stubGlobal('window', { harnes: { shellsDetail, shellsSeen } })
    try {
      const [camp] = shellsRenderer.useFeature({ snap: { features: { shells: view } } } as never).questCamps!('a')
      const m = camp!.mercs[0]!
      expect(camp!.utility!.labels.none).not.toMatch(/printed/i)
      expect(await camp!.report(m)).toMatchObject({ text: null, asked: 'npm run placeholder', none: 'Output unavailable: its file was not found.', status: 'not-found' })
      // No output to read: the row is not collected by the open.
      expect(shellsSeen).not.toHaveBeenCalled()
      // Read: collected. A panel only refreshing off screen is not a look.
      shellsDetail.mockResolvedValue({ command: 'npm run placeholder', output: 'step 1', file: out('bzy0xsq8g'), read: 'ok', running: false })
      await camp!.report(m, false)
      expect(shellsSeen).not.toHaveBeenCalled()
      await camp!.report(m)
      expect(shellsSeen).toHaveBeenCalledWith(['bzy0xsq8g'])
      shellsDetail.mockResolvedValue({ command: 'npm run placeholder', output: null, file: out('bzy0xsq8g'), read: 'not-found', running: false })
      await camp!.report(m)
      expect(camp!.facts!(m)).toMatch(/OUTPUT FILE NOT FOUND$/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('the body line for each read: a failed read has a status, an empty file read whole has none', async () => {
    const view: ShellsView = { a: [{ id: 'b1aaaaaaa', paneId: 'a', description: 'Run the placeholder', state: 'failed', startedAt: T, endedAt: T + 60_000, lastOutputAt: null, reason: { kind: 'exit', code: 1 }, serving: false }] }
    const cases: Array<[Partial<ShellDetail>, Record<string, unknown>]> = [
      [{ read: 'unreadable', running: false }, { none: 'Output unavailable: its file could not be read.', status: 'unavailable' }],
      [{ read: 'no-file', running: false, file: null }, { none: 'Output unavailable: no output file is on record.', status: 'not-found' }],
      [{ read: 'empty', running: false }, { none: 'It printed nothing.' }],
      [{ read: 'empty', running: true }, { none: 'Nothing printed yet.' }],
      [{ read: 'ok', output: 'step 10', omitted: 10, size: 20, command: 'x'.repeat(10), commandCut: 5 }, { text: 'step 10', askedCut: 5, askedRest: null }],
      [{ read: 'ok', output: 'step 10', command: '' }, { asked: null, askedNone: 'No command on record.' }],
    ]
    for (const [over, want] of cases) {
      const d: ShellDetail = { command: 'npm run placeholder', output: null, file: out('b1aaaaaaa'), ...over }
      vi.stubGlobal('window', { harnes: { shellsDetail: vi.fn(async () => d), shellsSeen: vi.fn(async () => {}) } })
      try {
        const [camp] = shellsRenderer.useFeature({ snap: { features: { shells: view } } } as never).questCamps!('a')
        const r = await camp!.report(camp!.mercs[0]!)
        expect(r).toMatchObject(want)
        if (over.read === 'empty' || over.read === 'ok') expect(r!.status).toBeUndefined()
        if (over.read === 'ok') expect(r!.none).toBeUndefined()
      } finally {
        vi.unstubAllGlobals()
      }
    }
  })
  it('LAST OUTPUT is never an empty file\'s time: it was made then, nothing was printed', async () => {
    const h = harness([launch('toolu_1', T), started('toolu_1', 'b1aaaaaaa', T)], { stat: { size: 0, mtimeMs: T + 200 } })
    await h.tick()
    await h.tick()
    expect(h.view()['a']).toEqual([expect.objectContaining({ id: 'b1aaaaaaa', lastOutputAt: null })])
  })
  it('a command a saved record cut is never sent as whole; its launch, read, gives it whole', async () => {
    const long = `node placeholder.js ${'--flag value '.repeat(300)}`.trim()
    expect(long.length).toBeGreaterThan(RECORD_COMMAND_MAX)
    const b = newBook()
    absorb(b, launch('toolu_1', T, long))
    absorb(b, started('toolu_1', 'b1aaaaaaa', T))
    const s = b.shells.get('b1aaaaaaa')!
    const now = T + 60_000
    const rec = shellQuestRecord(s, judge(s, { now, paneStartedAt: T - 60 * 60_000, appStartedAt: T - 60 * 60_000 }), { paneId: 'a', file: FILE, sessionId: 'sess', ownerLabel: null, now }, { cleared: false, seen: false })
    expect(shellFromRecord(rec)).toMatchObject({ commandCut: long.length - RECORD_COMMAND_MAX })
    // Restored, its transcript not read yet: the detail says how much is cut.
    const h = harness([], { tail: { ok: true, text: 'ok\n', size: 3, omitted: 0 }, restore: { cleared: [], seen: [], running: [], records: [rec] } })
    expect(await h.detail('b1aaaaaaa')).toMatchObject({ commandCut: long.length - RECORD_COMMAND_MAX })
    // Its launch read: whole again.
    h.append(launch('toolu_1', T, long))
    h.append(started('toolu_1', 'b1aaaaaaa', T))
    await h.tick()
    await h.tick()
    const d = (await h.detail('b1aaaaaaa'))!
    expect(d.command).toBe(long)
    expect(d.commandCut).toBeUndefined()
  })
})

describe('round 14: the status tail read', () => {
  const dirs: string[] = []
  afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
  const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'hn-r14-')); dirs.push(d); return d }
  it('tells a missing file, an unreadable one, an empty one and a cut tail apart', async () => {
    const d = tmp()
    expect(await readTailStatus(path.join(d, 'none.output'), 1024)).toEqual({ ok: false, why: 'not-found' })
    fs.writeFileSync(path.join(d, 'empty.output'), '')
    expect(await readTailStatus(path.join(d, 'empty.output'), 1024)).toEqual({ ok: true, text: '', size: 0, omitted: 0 })
    fs.mkdirSync(path.join(d, 'dir.output'))
    expect(await readTailStatus(path.join(d, 'dir.output'), 1024)).toEqual({ ok: false, why: 'unreadable' })
    const big = Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n') + '\n'
    fs.writeFileSync(path.join(d, 'big.output'), big)
    const r = await readTailStatus(path.join(d, 'big.output'), 64)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.size).toBe(Buffer.byteLength(big))
      expect(big.endsWith(r.text)).toBe(true)
      expect(r.omitted).toBe(Buffer.byteLength(big) - Buffer.byteLength(r.text))
      expect(r.text.startsWith('line ')).toBe(true)
    }
  })
})

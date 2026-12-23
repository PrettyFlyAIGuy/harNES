/**
 * WORKFLOW RUNS: background jobs started by Claude Code's
 * Workflow tool are rows in the shells camp, tagged WORKFLOW. Their ends need
 * proof (a terminal notice, a TaskStop result, a recorded quit); without one,
 * the agent process that runs them is their proof of life, and its going,
 * seen at two looks, is LOST CONTACT. Their own agents are the workflow's,
 * never helper rows of the pane.
 *
 * Fixture: fixtures/workflow-runs (scrubbed from a real session, see its README).
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { MONITOR_GONE_MS, startShells, type ShellsDeps } from '../main'
import {
  RECENT_MS, absorb, isResolvedState, judge, needsAttention, newBook, reasonText, shellFromRecord, shellQuestRecord, viewOf, workflowWarning, type ShellsView,
} from '../core'
import { shellWord } from '../renderer'
import type { MainHost } from '../../../main/host'
import { SessionWatcher } from '../../../main/watcher'

const FIXTURE = path.join(__dirname, 'fixtures', 'workflow-runs', 'parent.jsonl')
const lines = fs.readFileSync(FIXTURE, 'utf8').split('\n').filter(Boolean)
const at = (s: string) => Date.parse(s)

function bookOf(rows: readonly string[]) {
  const book = newBook()
  for (const l of rows) absorb(book, l)
  return book
}

describe('the records a Workflow leaves, read as rows', () => {
  const book = bookOf(lines)
  const now = at('2026-10-05T02:00:00Z')
  const ctx = { now, paneStartedAt: at('2026-10-05T01:19:00Z') }

  it('each launch is one WORKFLOW task, titled by its summary, its script as its command', () => {
    expect([...book.shells.keys()].sort()).toEqual(['w0demo3ra', 'wk5demo2b', 'wz4demo7c'])
    const w = book.shells.get('wz4demo7c')!
    expect(w.kind).toBe('workflow')
    expect(w.description).toBe('Placeholder workflow summary')
    expect(w.command).toMatch(/workflows\/scripts\/placeholder-workflow-wf_00000000-000\.js$/)
    expect(w.workDir).toMatch(/subagents\/workflows\/wf_00000000-000$/)
    expect(w.toolUseId).toBe('toolu_01ufOfbu0pYwbQArbKFLMFjA')
    // Started when it was called (the tool_use), not when the launch came back.
    expect(w.startedAt).toBe(at(JSON.parse(lines[0]!).timestamp))
  })

  it('completed: DONE at the producer\'s time (the enqueue, not the delivery five hours later), listed a day, then gone', () => {
    const w = book.shells.get('wz4demo7c')!
    const j = judge(w, { ...ctx, now: at('2026-09-27T15:00:00Z') })!
    expect(j).toMatchObject({ state: 'done', endedAt: at('2026-09-27T09:51:42.037Z'), reason: null })
    expect(isResolvedState('done')).toBe(true)
    const v = viewOf(w, 'pane-a', { ...ctx, now: at('2026-09-27T15:00:00Z') })!
    expect(v.kind).toBe('workflow')
    expect(needsAttention(v)).toBe(false)
    expect(shellWord(v)).toBe('DONE')
    expect(viewOf(w, 'pane-a', { ...ctx, now: at('2026-09-27T09:51:42.037Z') + RECENT_MS + 1 })).toBeNull()
  })

  it('its agent\'s TaskStop (task_type local_workflow): STOPPED, by its agent, DONE at once', () => {
    const w = book.shells.get('w0demo3ra')!
    const j = judge(w, ctx)!
    expect(j).toMatchObject({ state: 'stopped', endedAt: at('2026-09-27T15:19:49.533Z'), reason: { kind: 'killed', by: 'agent' } })
    expect(reasonText(j.reason)).toBe('its agent stopped it')
    expect(needsAttention({ state: j.state, reason: j.reason })).toBe(false)
  })

  it('"didn\'t finish before the previous session ended": stopped by the session, not by harNES (no recorded quit)', () => {
    const w = book.shells.get('wk5demo2b')!
    const j = judge(w, ctx)!
    expect(j.state).toBe('stopped')
    expect(j.reason).toMatchObject({ kind: 'restart', by: 'session' })
    expect(needsAttention({ state: j.state, reason: j.reason })).toBe(true)
  })

  it('a notice read before its launch (a helper transcript read later) is kept for it', () => {
    const b = bookOf([lines[2]!, lines[0]!, lines[1]!])
    expect(judge(b.shells.get('wz4demo7c')!, ctx)?.state).toBe('done')
  })

  it('a TaskStop result for a shell type does not stop a workflow, nor the other way round', () => {
    const b = bookOf(lines.slice(4, 6))
    const stop = JSON.parse(lines[7]!) as { toolUseResult: Record<string, unknown> }
    stop.toolUseResult['task_type'] = 'local_bash'
    absorb(b, JSON.stringify(stop))
    expect(b.shells.get('w0demo3ra')!.notice).toBeNull()
  })

  it('a record keeps everything: kind, folder, notice; a restart puts it back whole', () => {
    const w = book.shells.get('wz4demo7c')!
    const j = judge(w, ctx)
    const r = shellQuestRecord(w, j, { paneId: 'pane-a', file: '/t.jsonl', sessionId: 's', ownerLabel: 'P1 SAMPLE', now }, { cleared: false, seen: false })
    expect(r.state).toBe('done')
    const back = shellFromRecord(r)!
    expect(back.kind).toBe('workflow')
    expect(back.workDir).toBe(w.workDir)
    expect(judge(back, ctx)?.state).toBe('done')
  })

  it('the quit warning says workflows in their own words', () => {
    expect(workflowWarning(1, ['P3 SAMPLE'])).toBe('1 workflow is still running (P3 SAMPLE). Quitting stops it.')
    expect(workflowWarning(0, [], 2, ['P3 SAMPLE'])).toBe('2 workflows (P3 SAMPLE) may still be running. harNES cannot check them yet.')
    expect(workflowWarning(0, [])).toBeNull()
  })
})

// --- in main: proof of life, LOST CONTACT, the quit -----------------------------

const L = (o: unknown) => JSON.stringify(o)
const T0 = Date.parse('2026-12-11T19:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const WDIR = '/projects/-p-sample/sess/subagents/workflows/wf_00000000-001'
const launchRows = (at0: number) => [
  L({ type: 'assistant', timestamp: iso(at0), message: { content: [{ type: 'tool_use', id: 'toolu_wf1', name: 'Workflow', input: { script: 'placeholder' } }] } }),
  L({
    type: 'user', timestamp: iso(at0 + 400),
    message: { role: 'user', content: [{ tool_use_id: 'toolu_wf1', type: 'tool_result', content: 'Workflow launched in background. Task ID: wtest0001' }] },
    toolUseResult: { status: 'async_launched', taskId: 'wtest0001', taskType: 'local_workflow', workflowName: 'placeholder', runId: 'wf_00000000-001', summary: 'Placeholder run', transcriptDir: WDIR, scriptPath: '/projects/-p-sample/sess/workflows/scripts/placeholder.js' },
  }),
]

function harness(opts: { teardownCovers?: boolean } = {}) {
  let now = T0 + 30 * 60_000
  const text = launchRows(T0).join('\n') + '\n'
  const file = '/projects/-p-sample/sess.jsonl'
  const AGENT = 4242
  const agentBirth = T0 - 60 * 60_000
  let agentAlive = true
  let dirMtime = T0 + 60_000
  const teardowns: Array<{ at: number; appStartedAt: number; covered?: Array<{ key: string; attempt: string | null }>; processes?: unknown[] }> = []
  const deps: ShellsDeps = {
    now: () => now,
    appStartedAt: T0 - 2 * 60 * 60_000,
    size: async (f) => (f === file ? Buffer.byteLength(text) : null),
    linesFrom: async (_f, start, visit) => {
      if (start === 0) for (const l of text.trimEnd().split('\n')) visit(l)
      return Buffer.byteLength(text)
    },
    mtime: async () => null,
    tail: async () => '',
    head: async () => '',
    tasksDir: () => '/private/tmp/claude-501/-p-sample/sess/tasks',
    files: async (dir) => (dir === WDIR ? [{ name: 'agent-a1.jsonl', file: `${WDIR}/agent-a1.jsonl`, mtimeMs: dirMtime, bornMs: T0 }] : []),
    writers: async () => new Set<string>(),
    procs: async () => new Map(agentAlive ? [[AGENT, { ppid: 1, birth: agentBirth }]] : []),
    reveal: vi.fn(),
  }
  const panes = new Map<string, unknown>([
    ['pane-a', { id: 'pane-a', slot: 3, label: 'Sample', kind: 'agent', cwd: '/p/sample', startedAt: agentBirth, claudePid: { pid: AGENT }, watcher: { transcriptPath: file }, ports: [] }],
  ])
  const host = { panes, push: vi.fn(), settled: () => true, teardowns: () => teardowns.map((q) => ({ ...q, ...(q.processes ? { processes: (q.processes as Array<{ pid: number; birth: number }>).map((p) => ({ at: q.at, ...p })) } : {}) })) } as unknown as MainHost
  const f = startShells(host, deps)
  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }
  const row = () => ((f.snapshot!() as ShellsView)['pane-a'] ?? []).find((s) => s.id === 'wtest0001') ?? null
  return {
    f, row,
    scan: async () => { await f.scanNow(); await settle() },
    later: (ms: number) => { now += ms },
    agentGone: () => { agentAlive = false },
    wrote: (t: number) => { dirMtime = t },
    quit: (atQ: number, covered: boolean) => teardowns.push({ at: atQ, appStartedAt: T0 - 2 * 60 * 60_000, covered: covered ? [{ key: 'shell||wtest0001', attempt: 'wtest0001' }] : [], processes: covered ? [{ pid: AGENT, birth: agentBirth }] : [] }),
    get now() { return now },
  }
}

describe('a running workflow in main', () => {
  afterEach(() => vi.restoreAllMocks())

  it('its launching agent alive: RUNNING with a proof of life; it keeps the pane at work, warns at quit, and is listed at teardown', async () => {
    const h = harness()
    await h.scan()
    await h.scan()
    const r = h.row()!
    expect(r).toMatchObject({ state: 'running', alive: true, kind: 'workflow', description: 'Placeholder run' })
    expect(h.f.atTeardown!()).toEqual([{ key: 'shell||wtest0001', attempt: 'wtest0001' }])
    expect(h.f.quitReasons!()).toEqual(['1 workflow is still running (P3 SAMPLE). Quitting stops it.'])
    expect(h.f.workLists!('pane-a')[0]!.holds!({ agentId: 'wtest0001' } as never)).toBe(true)
  })

  it('its agent gone at two looks a while apart: LOST CONTACT (seen alive), not DONE', async () => {
    const h = harness()
    await h.scan()
    await h.scan()
    h.agentGone()
    h.later(61_000)
    await h.scan()
    expect(h.row()!.state).toBe('running')
    h.later(MONITOR_GONE_MS + 1_000)
    await h.scan()
    expect(h.row()!.state).toBe('lost-contact')
    expect(h.f.quitReasons!()).toEqual([])
  })

  it('a recorded quit that listed it at work covers its going: stopped when harNES quit', async () => {
    const h = harness()
    await h.scan()
    await h.scan()
    h.later(61_000)
    h.quit(h.now, true)
    h.agentGone()
    h.later(5_000)
    await h.scan()
    h.later(MONITOR_GONE_MS + 1_000)
    await h.scan()
    expect(h.row()).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES' } })
  })

  it('a write in its own folder is LAST OUTPUT; silence there alone ends nothing', async () => {
    const h = harness()
    await h.scan()
    h.later(61_000)
    const wrote = h.now - 10_000
    h.wrote(wrote)
    await h.scan()
    expect(h.row()!.lastOutputAt).toBe(wrote)
    h.later(60 * 60_000)
    await h.scan()
    expect(h.row()!.state).toBe('running')
  })
})

describe('a workflow\'s own agents are not helper rows of the pane', () => {
  let root: string
  afterEach(async () => { await fsp.rm(root, { recursive: true, force: true }).catch(() => {}) })

  it('records under subagents/workflows/<run> are never listed by the session watcher', async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-wf-'))
    const S = '00000000-0000-4000-8000-0000000000aa'
    const dir = path.join(root, '-p-sample', S, 'subagents', 'workflows', 'wf_00000000-000')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(root, '-p-sample', `${S}.jsonl`), lines.join('\n') + '\n')
    await fsp.writeFile(path.join(dir, 'agent-a9bcec282515a3a52.jsonl'), L({ type: 'user', timestamp: '2026-09-26T23:29:00.000Z', message: { role: 'user', content: 'placeholder' } }) + '\n')
    await fsp.writeFile(path.join(dir, 'agent-a9bcec282515a3a52.meta.json'), L({ agentType: 'workflow-agent', description: 'placeholder' }))
    const w = new SessionWatcher(S, '-p-sample', () => {}, root, null)
    w.setAgentRun(Date.parse('2026-09-26T00:00:00Z'))
    expect((await w.read()).mercs).toEqual([])
    w.dispose()
  })
})

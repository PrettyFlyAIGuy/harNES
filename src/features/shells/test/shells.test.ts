import { describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null }))
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import {
  RECENT_MS, absorb, absorbOutputEnd, claimIdsIn, cleanOutput, judge, listShells, mayMatter, needsAttention, newBook, quitWarning, reasonText, clockOf, shellKey,
  type ShellsView,
} from '../core'
import { startShells, type ShellsDeps } from '../main'
import { asMerc, bandShells, shellFacts, shellsRenderer } from '../renderer'
import type { FeatureHandle, MainHost } from '../../../main/host'
import { mercWork } from '@core/subagents'
import { ORPHAN_DETACHED, type QuestRecord } from '@core/quests'
import { paneMercLists } from '../../../renderer/components/QuestRail'

/** A recorded quit's processes with their delivery time (round 5: core quitAt compares the end with it): at the quit itself unless the test says. */
const delivered = <Q extends { at: number; processes?: Array<{ pid: number; birth: number; at?: number }> }>(q: Q): Q => ({ ...q, ...(q.processes ? { processes: q.processes.map((p) => ({ at: q.at, ...p })) } : {}) })
const judgeD = (s: Parameters<typeof judge>[0], c: Parameters<typeof judge>[1]) => judge(s, { ...c, ...(c.teardowns ? { teardowns: c.teardowns.map(delivered) } : {}) })

/** Running shells that keep the pane at work, as main counts them (core/subagents mercWork). */
const busy = (h: { f: FeatureHandle }, paneId: string) => mercWork(h.f.workLists!(paneId)).commands

// Shapes copied from a real Claude Code transcript (2026-11-17/18).
const L = (o: unknown) => JSON.stringify(o)
const T0 = Date.parse('2026-11-18T20:00:00Z')
const iso = (t: number) => new Date(t).toISOString()
const OUT = '/private/tmp/claude-501/-p-app/sess/tasks'

const launch = (toolId: string, at: number, description = 'Replay the long anneal', command = 'ssh box run.sh', bg = true) =>
  L({
    type: 'assistant',
    timestamp: iso(at),
    message: { content: [{ type: 'tool_use', id: toolId, name: 'Bash', input: { command, description, timeout: 2400000, ...(bg ? { run_in_background: true } : {}) } }] },
  })
const started = (toolId: string, id: string, at: number) =>
  L({
    type: 'user',
    timestamp: iso(at),
    message: {
      role: 'user',
      content: [{ tool_use_id: toolId, type: 'tool_result', content: `Command running in background with ID: ${id}. Output is being written to: ${OUT}/${id}.output. You will be notified when it completes.`, is_error: false }],
    },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: id },
  })
/** A notice as Claude Code writes it: queued, or delivered as a row whose origin says it is one. `toolId`: the launch it names. */
const notice = (id: string, status: string, summary: string, at: number, type: 'queue-operation' | 'user' = 'queue-operation', toolId?: string) => {
  const body = `<task-notification>\n<task-id>${id}</task-id>\n${toolId ? `<tool-use-id>${toolId}</tool-use-id>\n` : ''}<output-file>${OUT}/${id}.output</output-file>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`
  return type === 'queue-operation'
    ? L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: body })
    : L({ type: 'user', timestamp: iso(at), origin: { kind: 'task-notification', producer: 'session-task' }, message: { role: 'user', content: body } })
}
const orphan = (ids: string[], at: number) =>
  L({
    type: 'queue-operation',
    operation: 'enqueue',
    timestamp: iso(at),
    content: `<task-notification>\n${ids.map((i) => `<task-id>${i}</task-id>\n`).join('')}<task-id>__orphan_summary__:shell</task-id>\n<status>stopped</status>\n<summary>${ids.length} background shell command tasks didn't finish before the previous session ended. Task ids: ${ids.join(', ')}.</summary>\n<note>They have been marked stopped.</note>\n</task-notification>`,
  })

/** The agent's TaskStop and its result, as Claude Code wrote them on 2026-12-10. */
const taskStop = (toolId: string, id: string, at: number, message = `Successfully stopped task: ${id} (ssh box wait.sh)`) =>
  [
    L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: toolId, name: 'TaskStop', input: { task_id: id } }] } }),
    L({
      type: 'user',
      timestamp: iso(at),
      message: { role: 'user', content: [{ tool_use_id: toolId, type: 'tool_result', content: JSON.stringify({ message, task_id: id, task_type: 'local_bash' }) }] },
      toolUseResult: { message, task_id: id, task_type: 'local_bash', command: 'ssh box wait.sh' },
    }),
  ].join('\n')

/** A shell's process as harNES verified it (pid and birth), made up per id. */
const procOf = (id: string) => ({ pid: 4000 + [...id].reduce((n, c) => n + c.charCodeAt(0), 0), birth: T0 - 60 * 60_000 })
/**
 * What a recorded quit lists when it began (core/quests Teardown): the exact
 * attempts at work and the processes it signalled. Both are needed.
 */
const covers = (...ids: string[]) => ({ covered: ids.map((id) => ({ key: shellKey(id), attempt: id })), processes: ids.map(procOf) })
/** The shell, with its process verified by harNES (what a teardown's processes are checked against). */
const verified = <S extends { id: string; procs: Array<{ pid: number; birth: number }> }>(s: S): S => {
  s.procs = [procOf(s.id)]
  return s
}

const book = (lines: string[]) => {
  const b = newBook()
  for (const l of lines) absorb(b, l)
  return b
}
const ctx = (over: Partial<{ now: number; paneStartedAt: number | null; appStartedAt: number }> = {}) => ({
  now: T0 + 30 * 60_000,
  paneStartedAt: T0 - 60 * 60_000,
  appStartedAt: T0 - 60 * 60_000,
  ...over,
})

describe('absorb and judge - reading the transcript', () => {
  it('a launch and its result make a running shell, with its output file and description', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b6899gi6a', T0 + 1000)])
    const s = b.shells.get('b6899gi6a')!
    expect(s).toMatchObject({ description: 'Replay the long anneal', command: 'ssh box run.sh', startedAt: T0, outputFile: `${OUT}/b6899gi6a.output` })
    expect(judgeD(s, ctx())).toMatchObject({ state: 'running', endedAt: null, reason: null })
  })
  it('a command sent to the background part-way counts too; a foreground one that finished does not', () => {
    const b = book([launch('toolu_2', T0, 'Build', 'make', false), started('toolu_2', 'bfg', T0 + 5000), launch('toolu_3', T0, 'ls', 'ls', false)])
    expect([...b.shells.keys()]).toEqual(['bfg'])
  })
  it('completed (exit code 0) is dropped: a clean finish is never listed', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0), notice('b1', 'completed', 'Background command "Replay" completed (exit code 0)', T0 + 60_000)])
    expect(judgeD(b.shells.get('b1')!, ctx())).toBeNull()
    expect(listShells(b, 'p', ctx())).toEqual([])
  })
  it('failed carries its exit code, from a queue entry or a delivered user entry', () => {
    for (const type of ['queue-operation', 'user'] as const) {
      const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0), notice('b1', 'failed', 'Background command "x" failed with exit code 1', T0 + 60_000, type)])
      expect(judgeD(b.shells.get('b1')!, ctx())).toMatchObject({ state: 'failed', endedAt: T0 + 60_000, reason: { kind: 'exit', code: 1 }, exitCode: 1 })
    }
    expect(reasonText({ kind: 'exit', code: 1 })).toBe('exit 1')
  })
  it('the orphan notice after a restart marks its shells stopped, at the time the old process killed them', () => {
    const killedAt = T0 + 26 * 60_000
    const b = book([
      launch('toolu_1', T0), started('toolu_1', 'bqp6ankus', T0),
      launch('toolu_2', T0 + 1000, 'Check live results'), started('toolu_2', 'bniy5u2fi', T0 + 1000),
      notice('bniy5u2fi', 'failed', 'Background command "x" failed with exit code 144', killedAt),
      orphan(['bqp6ankus', 'bniy5u2fi'], killedAt + 7 * 60_000),
      // Delivered again as a user entry, later: the kill time must survive it.
      orphan(['bqp6ankus', 'bniy5u2fi'], killedAt + 8 * 60_000).replace('"queue-operation"', '"user"').replace('"content":', '"message":{"role":"user","content":').replace(/}$/, '}}'),
    ])
    // harNES's own quit, recorded as it went: that quit took them.
    const c = { ...ctx({ paneStartedAt: killedAt + 6 * 60_000, appStartedAt: killedAt + 5 * 60_000 }), teardowns: [{ at: killedAt, appStartedAt: T0 - 1000, ...covers('bniy5u2fi', 'bqp6ankus') }] }
    // A quit that did not list them is no proof it stopped them.
    expect(judgeD(b.shells.get('bniy5u2fi')!, { ...c, teardowns: [{ at: killedAt, appStartedAt: T0 - 1000 }] })!.reason).toMatchObject({ kind: 'restart', by: 'session' })
    // Nor one that listed them while harNES never verified their processes: the attempt alone is not the signal.
    expect(judgeD(b.shells.get('bniy5u2fi')!, c)!.reason).toMatchObject({ kind: 'restart', by: 'session' })
    verified(b.shells.get('bniy5u2fi')!)
    verified(b.shells.get('bqp6ankus')!)
    // Its processes signalled, but the attempt listed loosely (no attempt): not this launch.
    expect(judgeD(b.shells.get('bniy5u2fi')!, { ...c, teardowns: [{ at: killedAt, appStartedAt: T0 - 1000, covered: [{ key: shellKey('bniy5u2fi'), attempt: null }], processes: [procOf('bniy5u2fi')] }] })!.reason).toMatchObject({ kind: 'restart', by: 'session' })
    expect(judgeD(b.shells.get('bniy5u2fi')!, c)).toMatchObject({ state: 'stopped', endedAt: killedAt, reason: { kind: 'restart', by: 'harNES', at: killedAt } })
    expect(judgeD(b.shells.get('bqp6ankus')!, c)).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: killedAt } })
    // No recorded quit: the session ended under them, which is all Claude Code says.
    const none = ctx({ paneStartedAt: killedAt + 6 * 60_000, appStartedAt: killedAt + 5 * 60_000 })
    expect(judgeD(b.shells.get('bniy5u2fi')!, none)).toMatchObject({ state: 'stopped', endedAt: killedAt, reason: { kind: 'restart', by: 'session', at: killedAt } })
    expect(reasonText({ kind: 'restart', by: 'harNES', at: killedAt })).toBe(`stopped when harNES quit at ${clockOf(killedAt)}`)
  })
  it('a later copy of the old failure does not undo the orphan notice; completed beats both', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0), orphan(['b1'], T0 + 9000), notice('b1', 'failed', 'failed with exit code 144', T0 + 9999, 'user')])
    expect(b.shells.get('b1')!.notice!.orphan).toBe(true)
    absorb(b, notice('b1', 'completed', 'completed (exit code 0)', T0 + 1))
    expect(judgeD(b.shells.get('b1')!, ctx())).toBeNull()
  })
  it('a launch from before the pane’s process started is not, by that alone, stopped: a reparented command runs on', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0)])
    const restarted = T0 + 10 * 60_000
    expect(judgeD(b.shells.get('b1')!, ctx({ paneStartedAt: restarted, appStartedAt: restarted - 1000 }))).toMatchObject({ state: 'running', alive: false })
    // A killed-by-signal failure is harNES's quit only when a recorded quit covers it.
    absorb(b, notice('b1', 'failed', 'failed with exit code 144', T0 + 60_000))
    expect(judgeD(b.shells.get('b1')!, ctx({ paneStartedAt: restarted, appStartedAt: restarted }))).toMatchObject({ state: 'failed', exitCode: 144 })
    expect(judgeD(b.shells.get('b1')!, { ...ctx({ paneStartedAt: restarted }), teardowns: [{ at: T0 + 59_000, appStartedAt: T0 - 1000, ...covers('b1') }] })).toMatchObject({ state: 'failed', exitCode: 144 })
    expect(judgeD(verified(b.shells.get('b1')!), { ...ctx({ paneStartedAt: restarted }), teardowns: [{ at: T0 + 59_000, appStartedAt: T0 - 1000, ...covers('b1') }] })).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: T0 + 59_000 } })
  })
  it('TaskStop on a shell stops it on purpose, with or without a notice after; a failed TaskStop or one on another task does not', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0), ...taskStop('toolu_s', 'b1', T0 + 60_000).split('\n')])
    expect(judgeD(b.shells.get('b1')!, ctx())).toMatchObject({ state: 'stopped', endedAt: T0 + 60_000, reason: { kind: 'killed', by: 'agent' } })
    expect(reasonText({ kind: 'killed', by: 'agent' })).toBe('its agent stopped it')
    // The exit-143 failure the killed process may write after it does not make it a failure.
    absorb(b, notice('b1', 'failed', 'Background command "x" failed with exit code 143', T0 + 61_000))
    expect(judgeD(b.shells.get('b1')!, ctx())!.reason).toEqual({ kind: 'killed', by: 'agent' })
    // The `killed` notice Claude Code sometimes writes instead: stopped on purpose, by someone.
    const k = book([launch('toolu_1', T0), started('toolu_1', 'b2', T0), notice('b2', 'killed', 'Background command "x" was stopped', T0 + 5000)])
    expect(judgeD(k.shells.get('b2')!, ctx())).toMatchObject({ state: 'stopped', endedAt: T0 + 5000, reason: { kind: 'killed', by: null } })
    // TaskStop that failed, or that named an agent: the shell runs on.
    const r = book([launch('toolu_1', T0), started('toolu_1', 'b3', T0), ...taskStop('toolu_s', 'b3', T0, 'No task found with ID: b3').split('\n'), ...taskStop('toolu_t', 'a0fc4647697368870', T0).split('\n')])
    expect(judgeD(r.shells.get('b3')!, ctx())!.state).toBe('running')
    expect(mayMatter(taskStop('toolu_s', 'b1', T0).split('\n')[1]!)).toBe(true)
  })
  it('a normal notice still decides: done is dropped, a failure keeps its own exit code, and one shell’s notice never touches another', () => {
    // Two "Wait (up to 15 minutes) …" shells: one really failed (exit 1), one completed.
    const b = book([
      launch('toolu_1', T0, 'Wait (up to 15 minutes) for the governor to restart the miner after the second rehearsal'), started('toolu_1', 'b3gq36t8y', T0),
      launch('toolu_2', T0 + 1000, 'Wait (up to 15 minutes) for Basalt to unload the idle model, then read GPU memory'), started('toolu_2', 'b2o9xo97s', T0 + 1000),
      notice('b3gq36t8y', 'failed', 'Background command "Wait (up to 15 minutes) for the governor to restart the miner after the second rehearsal" failed with exit code 1', T0 + 60_000),
      notice('b2o9xo97s', 'completed', 'Background command "Wait (up to 15 minutes) for Basalt to unload the idle model, then read GPU memory" completed (exit code 0)', T0 + 90_000),
    ])
    expect(listShells(b, 'p', ctx()).map((s) => [s.id, s.state, s.reason])).toEqual([['b3gq36t8y', 'failed', { kind: 'exit', code: 1 }]])
  })
  it('the one-shell notice after a session restart is the restart, as the many-shell one is', () => {
    const b = book([
      launch('toolu_1', T0), started('toolu_1', 'blwcrbji2', T0),
      notice('blwcrbji2', 'stopped', "Background shell command didn't finish before the previous session ended", T0 + 9000),
    ])
    const back = T0 + 8000
    expect(judgeD(b.shells.get('blwcrbji2')!, ctx({ paneStartedAt: back, appStartedAt: T0 - 1000 }))).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'session' } })
  })
  it('the output end mark: an end only once nothing holds the file to write, only alone on the last line, and outranked by any notice', () => {
    const fresh = () => book([launch('toolu_1', T0), started('toolu_1', 'b1', T0)]).shells.get('b1')!
    const s = fresh()
    expect(absorbOutputEnd(s, 'ok\n[killed]', T0 + 5)).toBe(true)
    expect(judgeD(s, ctx())!.state).toBe('running')
    s.noWriterAt = T0 + 6
    expect(judgeD(s, ctx())).toMatchObject({ state: 'stopped', endedAt: T0 + 5, reason: { kind: 'stopped' } })
    // A recorded quit just before it: that quit killed it. A restart of the pane alone says nothing.
    expect(judgeD(s, ctx({ paneStartedAt: T0 + 10 }))!.reason).toEqual({ kind: 'stopped' })
    expect(judgeD(verified(s), { ...ctx({ paneStartedAt: T0 + 10 }), teardowns: [{ at: T0 + 4, appStartedAt: T0 - 1000, ...covers('b1') }] })!.reason).toMatchObject({ kind: 'restart', by: 'harNES' })
    expect(absorbOutputEnd(fresh(), 'printed [killed] and went on\n', T0)).toBe(false)
    const ok = fresh()
    expect(absorbOutputEnd(ok, '\n[exited with code 0]\n', T0)).toBe(true)
    ok.noWriterAt = T0 + 1
    expect(judgeD(ok, ctx())).toBeNull()
    const stopped = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0), ...taskStop('toolu_s', 'b1', T0).split('\n')]).shells.get('b1')!
    absorbOutputEnd(stopped, '[exited with code 1]', T0)
    stopped.noWriterAt = T0 + 1
    expect(judgeD(stopped, ctx())!.reason).toEqual({ kind: 'killed', by: 'agent' })
  })
  it('a quiet running command stays RUNNING: silence is not death', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0)])
    expect(judgeD(b.shells.get('b1')!, ctx({ now: T0 + 10 * 60 * 60_000 }))!.state).toBe('running')
  })
  it('skips lines that do not parse, other kinds, other agents’ notices and request copies', () => {
    const b = newBook()
    expect(absorb(b, 'not json "Bash"')).toBe(false)
    expect(absorb(b, L({ type: 'mystery', content: '<task-notification><task-id>b1</task-id></task-notification>' }))).toBe(false)
    absorb(b, launch('toolu_1', T0))
    absorb(b, started('toolu_1', 'b1', T0))
    // A subagent's notice names an id that is not a shell.
    expect(absorb(b, notice('a70ccf093bf40e686', 'completed', 'Agent finished', T0))).toBe(false)
    // A copy of the request, which repeats old notices, is not read.
    expect(absorb(b, L({ type: 'api-request-blob', message: [{ type: 'text', text: '<task-notification><task-id>b1</task-id><status>completed</status></task-notification>' }] }))).toBe(false)
    expect(b.shells.get('b1')!.notice).toBeNull()
    expect(mayMatter('{"type":"assistant","message":{"content":"hello"}}')).toBe(false)
  })
  it('a stopped or failed shell older than a day is history; a cleared one is gone; running stays', () => {
    const b = book([launch('toolu_1', T0), started('toolu_1', 'b1', T0), notice('b1', 'failed', 'exit code 1', T0)])
    expect(listShells(b, 'p', ctx({ now: T0 + RECENT_MS + 1 }))).toEqual([])
    expect(listShells(b, 'p', ctx(), { cleared: new Set(['b1']) })).toEqual([])
    const r = book([launch('toolu_2', T0), started('toolu_2', 'b2', T0)])
    expect(listShells(r, 'p', ctx(), { cleared: new Set(['b2']) })).toHaveLength(1)
  })
  it('output is cleaned of colour codes and carriage-return redraws', () => {
    expect(cleanOutput('\x1b[32mok\x1b[0m\n10%\r50%\r100%\n\n')).toBe('ok\n100%')
  })
  it('the quit warning', () => {
    expect(quitWarning(0, [])).toBeNull()
    expect(quitWarning(1, ['fern-lampkeepers'])).toBe('1 background command is still running (fern-lampkeepers). Quitting stops it.')
    expect(quitWarning(2, ['a', 'b'])).toBe('2 background commands are still running (a, b). Quitting stops them.')
    // Listed running with no proof either way: named as may still be running, never left out.
    expect(quitWarning(0, [], 1, ['P2 SITE'])).toBe('1 background command (P2 SITE) may still be running. harNES cannot check it yet.')
    expect(quitWarning(1, ['P2 SITE'], 2, ['P3 APP'])).toBe('1 background command is still running (P2 SITE). Quitting stops it. 2 more background commands (P3 APP) may still be running. harNES cannot check them yet.')
  })
})

describe('the shells feature in main', () => {
  function harness(lines: string[], opts: { now?: number; paneStartedAt?: number; appStartedAt?: number; heads?: Record<string, string>; claimed?: (id: string) => boolean; ports?: unknown[]; teardowns?: Array<{ at: number; appStartedAt: number; covered?: Array<{ key: string; attempt: string | null }>; processes?: Array<{ pid: number; birth: number }> }>; held?: (file: string) => boolean } = {}) {
    let now = opts.now ?? T0 + 30 * 60_000
    let text = lines.join('\n') + '\n'
    const file = '/projects/-p-app/sess.jsonl'
    const reads: Array<{ start: number }> = []
    const deps: ShellsDeps = {
      now: () => now,
      appStartedAt: opts.appStartedAt ?? T0 - 60 * 60_000,
      size: async (f) => (f === file ? Buffer.byteLength(text) : f.endsWith('.output') ? 100 : null),
      linesFrom: async (_f, start, visit) => {
        reads.push({ start })
        const buf = Buffer.from(text)
        const rest = buf.subarray(start).toString('utf8')
        const end = rest.lastIndexOf('\n')
        for (const l of rest.slice(0, end).split('\n')) visit(l)
        return start + Buffer.byteLength(rest.slice(0, end + 1))
      },
      mtime: async () => now - 5 * 60_000,
      tail: async () => '\x1b[1mblocks scanned: 75291 to 77283\x1b[0m\n',
      head: vi.fn(async (f: string) => opts.heads?.[f] ?? ''),
      // Every output held to write unless the test says otherwise: a running shell proven alive.
      // Each holder named by pid (procOf its shell id), verified by birth in the process table below.
      writers: async (files) => {
        const held = files.filter((f) => (opts.held ?? (() => true))(f)).map((f) => f.replace(/^\/private/, ''))
        return Object.assign(new Set(held), { pids: new Map(held.map((f) => [f, [procOf(f.replace(/^.*\//, '').replace(/\.output$/, '')).pid]])) })
      },
      procs: async () => new Map(['b1', 'b2', 'b3'].map((id) => [procOf(id).pid, { ppid: 1, birth: procOf(id).birth }])),
      reveal: vi.fn(),
    }
    const panes = new Map<string, unknown>([
      ['a', { id: 'a', slot: 2, label: null, kind: 'agent', cwd: '/p/fern-lampkeepers', startedAt: opts.paneStartedAt ?? T0 - 60 * 60_000, watcher: { transcriptPath: file }, ports: opts.ports ?? [] }],
    ])
    const push = vi.fn()
    const f = startShells({ panes, push, claimed: opts.claimed, settled: () => true, teardowns: () => (opts.teardowns ?? []).map(delivered) } as unknown as MainHost, deps)
    const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)) }
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) } as never)
    return {
      f, push, deps, settle, reads, handlers,
      tick: async () => { f.tick!(); await settle(); now += 3_000 },
      append: (l: string) => { text += `${l}\n` },
      view: () => f.snapshot!() as ShellsView,
    }
  }

  /** The board as the run before a quit saved it, at `at`: every shell proven alive then, its process verified (pid and birth). */
  async function savedAlive(lines: string[], at: number): Promise<unknown> {
    const before = harness(lines, { now: at, appStartedAt: T0 - 60 * 60_000 })
    await before.tick()
    return JSON.parse(JSON.stringify(before.f.persist!()))
  }

  it('lists a running shell, warns before quitting, and reads only what the transcript gained', async () => {
    const h = harness([launch('toolu_1', T0), started('toolu_1', 'b1', T0)])
    await h.tick()
    expect(h.view()['a']).toEqual([expect.objectContaining({ id: 'b1', state: 'running', description: 'Replay the long anneal', lastOutputAt: expect.any(Number) })])
    expect(h.f.quitReasons!()).toEqual([quitWarning(1, ['P2 FERN-LAMPKEEPERS'])])
    expect(h.push).toHaveBeenCalledTimes(1)
    const firstEnd = Buffer.byteLength([launch('toolu_1', T0), started('toolu_1', 'b1', T0)].join('\n') + '\n')
    h.append(notice('b1', 'completed', 'completed (exit code 0)', T0 + 60_000))
    await h.tick()
    expect(h.reads.map((r) => r.start)).toEqual([0, firstEnd])
    expect(h.view()).toEqual({})
    expect(h.f.quitReasons!()).toEqual([])
    // Nothing gained: nothing read.
    await h.tick()
    expect(h.reads).toHaveLength(2)
  })
  it('a long transcript is read whole, from its start', async () => {
    const filler = L({ type: 'assistant', message: { content: 'x'.repeat(1024 * 1024) } })
    const h = harness([launch('toolu_1', T0), started('toolu_1', 'b1', T0), ...Array.from({ length: 9 }, () => filler)])
    await h.tick()
    expect(h.reads[0]!.start).toBe(0)
    expect(h.view()['a']).toHaveLength(1)
  })
  it('after a recorded harNES quit, a shell nothing holds is STOPPED by it and nothing warns at quit; one still held runs on', async () => {
    const back = T0 + 10 * 60_000
    const quit = [{ at: back - 30_000, appStartedAt: T0 - 60 * 60_000, ...covers('b1') }]
    const lines = [launch('toolu_1', T0), started('toolu_1', 'b1', T0)]
    const saved = await savedAlive(lines, back - 90_000)
    const h = harness(lines, { paneStartedAt: back, appStartedAt: back, teardowns: quit, held: () => false })
    h.f.restore!(saved)
    await h.tick()
    expect(h.view()['a']![0]).toMatchObject({ state: 'stopped', reason: { kind: 'restart', by: 'harNES', at: back - 30_000 } })
    expect(h.f.quitReasons!()).toEqual([])
    // THE SAME QUIT, but harNES never verified the shell's process: not its stop (no proof the quit signalled it).
    const unverified = harness(lines, { paneStartedAt: back, appStartedAt: back, teardowns: quit, held: () => false })
    await unverified.tick()
    expect(unverified.view()['a']![0]!.reason?.kind).not.toBe('restart')
    const held = harness([launch('toolu_1', T0), started('toolu_1', 'b1', T0)], { paneStartedAt: back, appStartedAt: back, teardowns: quit })
    await held.tick()
    expect(held.view()['a']![0]).toMatchObject({ state: 'running', alive: true })
    expect(held.f.quitReasons!()).toHaveLength(1)
  })
  it('CLEAR sweeps stopped and failed shells, keeps running ones, and remembers', async () => {
    const h = harness([
      launch('toolu_1', T0), started('toolu_1', 'b1', T0), notice('b1', 'failed', 'exit code 1', T0 + 1000),
      launch('toolu_2', T0), started('toolu_2', 'b2', T0),
    ])
    await h.tick()
    expect(h.view()['a']!.map((s) => s.state).sort()).toEqual(['failed', 'running'])
    h.handlers.get('harnes:shellsClear')!({}, ['a'])
    expect(h.view()['a']!.map((s) => s.id)).toEqual(['b2'])
    expect(h.f.persist!()).toMatchObject({ cleared: ['b1'], seen: [] })
  })
  it('SEEN: a shell whose OUTPUT the owner opened is remembered as read, a failure too (2026-12-21: opened is collected)', async () => {
    const back = T0 + 10 * 60_000
    const lines = [
      launch('toolu_1', T0), started('toolu_1', 'b1', T0),
      launch('toolu_2', T0 + 1000), started('toolu_2', 'b2', T0 + 1000), notice('b2', 'failed', 'exit code 1', T0 + 2000),
    ]
    const saved = await savedAlive(lines, back - 90_000)
    const h = harness(lines, { paneStartedAt: back, appStartedAt: back, teardowns: [{ at: back - 30_000, appStartedAt: T0 - 60 * 60_000, ...covers('b1') }], held: () => false })
    h.f.restore!(saved)
    await h.tick()
    const before = h.view()['a']!
    expect(before.map((s) => [s.id, s.state, needsAttention(s)])).toEqual([['b2', 'failed', true], ['b1', 'stopped', true]])
    h.push.mockClear()
    await h.handlers.get('harnes:shellsSeen')!({}, ['b1', 'b2'])
    const after = h.view()['a']!
    expect(after.find((s) => s.id === 'b1')).toMatchObject({ state: 'stopped', seen: true })
    expect(needsAttention(after.find((s) => s.id === 'b1')!)).toBe(false)
    // exit 1 is a real failure: still one (its colour), and read, so the quest log files it.
    expect(after.find((s) => s.id === 'b2')).toMatchObject({ state: 'failed', seen: true })
    expect(needsAttention(after.find((s) => s.id === 'b2')!)).toBe(true)
    expect(asMerc(after.find((s) => s.id === 'b2')!).read).toBe(true)
    expect(h.push).toHaveBeenCalledTimes(1)
    // Seen twice is nothing new.
    await h.handlers.get('harnes:shellsSeen')!({}, ['b1'])
    expect(h.push).toHaveBeenCalledTimes(1)
    expect(h.f.persist!()).toMatchObject({ cleared: [], seen: expect.arrayContaining(['b1', 'b2']) })
  })
  it('SEEN survives a restart of harNES; a board saved before it existed keeps what it cleared', async () => {
    const back = T0 + 10 * 60_000
    const lines = [launch('toolu_1', T0), started('toolu_1', 'b1', T0), launch('toolu_2', T0), started('toolu_2', 'b2', T0), notice('b2', 'failed', 'exit code 2', T0)]
    const quit = { teardowns: [{ at: back - 30_000, appStartedAt: T0 - 60 * 60_000, ...covers('b1') }], held: () => false }
    const alive = (await savedAlive(lines, back - 90_000)) as { records: unknown[] }
    const h = harness(lines, { paneStartedAt: back, appStartedAt: back, ...quit })
    h.f.restore!({ cleared: ['b2'], seen: ['b1', 7], records: alive.records })
    await h.tick()
    expect(h.view()['a']).toEqual([expect.objectContaining({ id: 'b1', seen: true })])
    const old = harness(lines, { paneStartedAt: back, appStartedAt: back, ...quit })
    old.f.restore!({ records: alive.records })
    old.f.restore!(['b2'])
    await old.tick()
    expect(old.view()['a']).toEqual([expect.objectContaining({ id: 'b1', state: 'stopped' })])
    expect(old.view()['a']![0]!.seen).toBeUndefined()
  })
  it('OUTPUT reads the command and the cleaned tail of the output file, on demand', async () => {
    const h = harness([launch('toolu_1', T0), started('toolu_1', 'b1', T0)])
    await h.tick()
    expect(await h.handlers.get('harnes:shellsDetail')!({}, 'b1')).toMatchObject({
      command: 'ssh box run.sh',
      output: 'blocks scanned: 75291 to 77283',
      file: `${OUT}/b1.output`,
      read: 'ok',
      running: true,
    })
    expect(await h.handlers.get('harnes:shellsDetail')!({}, 'nope')).toBeNull()
    h.handlers.get('harnes:shellsReveal')!({}, 'b1')
    expect(h.deps.reveal).toHaveBeenCalledWith(`${OUT}/b1.output`)
  })
  describe('a shell that ended without a notice', () => {
    it('STOPPED BY TaskStop: leaves AT WORK, keeps nothing at work, warns of nothing, and is DONE', async () => {
      // Stopped by TaskStop, no notice ever came, and the log said RUNNING for hours while
      // keep-alives kept arriving.
      const h = harness([launch('toolu_1', T0, 'Wait for idle unload and miner restart'), started('toolu_1', 'b8isnus89', T0)])
      await h.tick()
      expect(busy(h, 'a')).toBe(1)
      h.append(taskStop('toolu_s', 'b8isnus89', T0 + 60_000))
      await h.tick()
      const [s] = h.view()['a']!
      expect(s).toMatchObject({ id: 'b8isnus89', state: 'stopped', endedAt: T0 + 60_000, reason: { kind: 'killed', by: 'agent' } })
      expect(needsAttention(s!)).toBe(false)
      expect(busy(h, 'a')).toBe(0)
      expect(h.f.quitReasons!()).toEqual([])
    })
    it('PROCESS GONE: the output’s own end mark ends it when the notice was lost', async () => {
      const h = harness([
        launch('toolu_1', T0), started('toolu_1', 'bk', T0),
        launch('toolu_2', T0), started('toolu_2', 'bf', T0),
        launch('toolu_3', T0), started('toolu_3', 'bok', T0),
        launch('toolu_4', T0), started('toolu_4', 'brun', T0),
      ], { held: (f) => f.endsWith('/brun.output') })
      const ends: Record<string, string> = {
        [`${OUT}/bk.output`]: 'waiting\n[killed]\n',
        [`${OUT}/bf.output`]: 'boom\n\n[exited with code 1]\n',
        [`${OUT}/bok.output`]: 'all good\n\n[exited with code 0]\n',
        // A command that prints the words mid-line is not ended by them.
        [`${OUT}/brun.output`]: 'step [killed] retrying\nstill going\n',
      }
      h.deps.tail = vi.fn(async (f: string) => ends[f] ?? '')
      await h.tick()
      const byId = Object.fromEntries(h.view()['a']!.map((s) => [s.id, s]))
      expect(byId['bk']).toMatchObject({ state: 'stopped', reason: { kind: 'stopped' } })
      expect(byId['bf']).toMatchObject({ state: 'failed', reason: { kind: 'exit', code: 1 } })
      expect(byId['bok']).toBeUndefined()
      expect(byId['brun']).toMatchObject({ state: 'running' })
      expect(busy(h, 'a')).toBe(1)
      // Read once per change of the file, not every scan.
      const reads = (h.deps.tail as ReturnType<typeof vi.fn>).mock.calls.filter(([f]) => f === `${OUT}/brun.output`).length
      expect(reads).toBe(1)
    })
    it('a notice that does come outranks the end mark', async () => {
      const h = harness([launch('toolu_1', T0), started('toolu_1', 'b1', T0)], { held: () => false })
      h.deps.tail = async () => 'x\n[exited with code 1]\n'
      await h.tick()
      expect(h.view()['a']![0]).toMatchObject({ state: 'failed' })
      h.append(notice('b1', 'completed', 'Background command "x" completed (exit code 0)', T0 + 60_000))
      await h.tick()
      expect(h.view()).toEqual({})
    })
  })
  describe('what keeps a pane at work', () => {
    it('a plain long shell does; a dev server (a port tied to the shell) does not, and is still listed', async () => {
      const lines = [launch('toolu_1', T0, 'npm run dev', 'npm run dev'), started('toolu_1', 'b1', T0), launch('toolu_2', T0, 'Long anneal'), started('toolu_2', 'b2', T0)]
      const plain = harness(lines)
      await plain.tick()
      expect(busy(plain, 'a')).toBe(2)
      const served = harness(lines, { ports: [{ port: 5173, pids: [42], label: 'vite', role: 'front', task: 'b1' }] })
      await served.tick()
      expect(served.view()['a']!.map((s) => [s.id, s.serving])).toEqual([['b1', true], ['b2', false]])
      expect(busy(served, 'a')).toBe(1)
      // The window's camp counts it the same way.
      const ui = shellsRenderer.useFeature({ snap: { features: { shells: served.view() } } } as never)
      expect(mercWork(paneMercLists({ agentId: 'claude', mercs: [] }, ui.questCamps!('a'))).commands).toBe(1)
    })
    it('a shell another feature proved hosts its job (claimed by the shell id) is that job, not a row or a count', async () => {
      const lines = [launch('toolu_1', T0, 'Ask Codex', 'cd ../x && codex exec "review" > log2.txt 2>&1'), started('toolu_1', 'b1', T0)]
      const h = harness(lines, { claimed: (id) => id === 'b1' })
      await h.tick()
      expect(h.view()).toEqual({})
      expect(busy(h, 'a')).toBe(0)
    })
  })
  describe('one job, one row: a shell another feature lists is left out', () => {
    const JOB = '019a8c3e-1f2b-7f82-9b0b-73f8c8d67377'
    const codexHead = `OpenAI Codex v0.149.1 (research preview)\n--------\nworkdir: /p/app\nmodel: gpt-6-astra\nsession id: ${JOB.toUpperCase()}\n--------\n`
    const lines = [launch('toolu_1', T0, 'Codex review', 'codex exec "review" < /dev/null'), started('toolu_1', 'b1', T0), launch('toolu_2', T0), started('toolu_2', 'b2', T0)]
    it('a covered shell is gone from the rows, the chip, the band and the quit warning; an uncovered one stays', async () => {
      let claim = true
      const h = harness(lines, { heads: { [`${OUT}/b1.output`]: codexHead }, claimed: (id) => claim && id === JOB })
      await h.tick()
      // The renderer's rows, chip and band lines are all drawn from this list.
      expect(h.view()['a']!.map((s) => s.id)).toEqual(['b2'])
      expect(h.f.quitReasons!()).toEqual([quitWarning(1, ['P2 FERN-LAMPKEEPERS'])])
      // Running work for the pane, after claims: the Codex job is counted by its own feature.
      expect(busy(h, 'a')).toBe(1)
      expect(busy(h, 'elsewhere')).toBe(0)
      // The claim goes (the Codex camp removed, or it stopped listing the job): the shell is back.
      claim = false
      expect(h.view()['a']!.map((s) => s.id).sort()).toEqual(['b1', 'b2'])
      expect(h.f.quitReasons!()).toEqual([quitWarning(2, ['P2 FERN-LAMPKEEPERS'])])
      expect(busy(h, 'a')).toBe(2)
    })
    it('a wrapper shell that ended with its job is still the job\'s one row; its own exit code stays in its record', async () => {
      const ended = [...lines.slice(0, 2), notice('b1', 'failed', 'Background command "Codex review" failed with exit code 3', T0 + 60_000)]
      const h = harness(ended, { heads: { [`${OUT}/b1.output`]: codexHead }, claimed: (id) => id === JOB })
      await h.tick()
      expect(h.view()['a'] ?? []).toEqual([])
      expect(busy(h, 'a')).toBe(0)
      const rec = (h.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === 'b1')
      expect(rec).toMatchObject({ state: 'failed', exitCode: 3 })
    })
    it('with no feature claiming anything, the same shell shows', async () => {
      const h = harness(lines, { heads: { [`${OUT}/b1.output`]: codexHead } })
      await h.tick()
      expect(h.view()['a']!.map((s) => s.id).sort()).toEqual(['b1', 'b2'])
    })
    it('a head is read once it says something, and looked at again while the header may still be coming', async () => {
      const heads: Record<string, string> = {}
      // Started a moment ago (the harness's clock is T0 + 30m), so its header may still be coming.
      const fresh = T0 + 29 * 60_000
      const h = harness([launch('toolu_1', fresh, 'Codex review', 'codex exec "review"'), started('toolu_1', 'b1', fresh), launch('toolu_2', T0), started('toolu_2', 'b2', T0)], { heads, claimed: (id) => id === JOB })
      await h.tick()
      expect(h.view()['a']!.map((s) => s.id).sort()).toEqual(['b1', 'b2'])
      // The header lands a moment after the shell starts.
      heads[`${OUT}/b1.output`] = codexHead
      await h.tick()
      expect(h.view()['a']!.map((s) => s.id)).toEqual(['b2'])
      const reads = vi.mocked(h.deps.head).mock.calls.filter(([f]) => f === `${OUT}/b1.output`).length
      await h.tick()
      expect(vi.mocked(h.deps.head).mock.calls.filter(([f]) => f === `${OUT}/b1.output`).length).toBe(reads)
    })
    it('the ids are read off codex exec’s header', () => {
      expect(claimIdsIn(codexHead)).toEqual([JOB])
      expect(claimIdsIn('blocks scanned: 1 to 2')).toEqual([])
    })
  })
  it('a restored cleared list is honoured; the stated shells on the demo board', async () => {
    const h = harness([launch('toolu_1', T0), started('toolu_1', 'b1', T0), notice('b1', 'failed', 'exit code 2', T0)])
    h.f.restore!(['b1'])
    await h.tick()
    expect(h.view()).toEqual({})
    h.f.demo!(1_000_000)
    const shown = h.f.snapshot!() as ShellsView
    expect(shown['demo-8']!.map((s) => s.state)).toEqual(['running', 'failed'])
    expect(h.f.quitReasons!()).toEqual([])
    expect(busy(h, 'demo-8')).toBe(0)
    // OUTPUT opens the stated command and output.
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    h.f.ipc!({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) } as never)
    const failed = (await handlers.get('harnes:shellsDetail')!({}, 'demo-shell-2')) as { command: string; output: string }
    expect(failed.command).toBe('npm run test:e2e')
    expect(failed.output).toContain('failed')
    expect(await handlers.get('harnes:shellsDetail')!({}, 'nope')).toBeNull()
  })
})

describe('the shells feature in the window', () => {
  const view: ShellsView = {
    a: [
      { id: 'b1', paneId: 'a', description: 'Replay our long anneal', state: 'running', startedAt: T0, endedAt: null, lastOutputAt: T0 + 8 * 60_000, reason: null, serving: false, alive: true },
      { id: 'b2', paneId: 'a', description: 'Check live results', state: 'stopped', startedAt: T0 - 60_000, endedAt: T0, lastOutputAt: null, reason: { kind: 'restart', by: 'harNES', at: T0 }, serving: false },
      { id: 'b3', paneId: 'a', description: 'Bench', state: 'failed', startedAt: T0 - 90_000, endedAt: T0, lastOutputAt: null, reason: { kind: 'exit', code: 1 }, serving: false },
    ],
  }
  const ui = shellsRenderer.useFeature({ snap: { features: { shells: view } } } as never)

  it('is one camp of utility rows that does not count as mercs', () => {
    const [camp] = ui.questCamps!('a')
    expect(camp!.counts).toBe(false)
    expect((camp!.utility!.tag as (m: unknown) => string)(camp!.mercs[0])).toBe('SHELL')
    expect(camp!.utility).toMatchObject({ action: 'OUTPUT', labels: { asked: 'COMMAND', answered: 'OUTPUT', whole: 'WHOLE COMMAND', reveal: 'SHOW FILE' } })
    const [run, stop, fail] = camp!.mercs
    expect(camp!.word!(run!)).toBe('RUNNING')
    expect(camp!.word!(stop!)).toBe('✗ STOPPED')
    expect(camp!.word!(fail!)).toBe('✗ FAILED')
    expect([run, stop, fail].map((m) => camp!.stalled!(m!))).toEqual([false, true, true])
    expect(camp!.utility!.why!(fail!)).toBe('exit 1')
    expect(camp!.utility!.why!(run!)).toBeNull()
    // Counted as commands, never mercs: a running one keeps its pane at work.
    expect(mercWork(paneMercLists({ agentId: 'claude', mercs: [] }, ui.questCamps!('a')))).toMatchObject({ out: 0, commands: 1, busy: 1 })
    expect(ui.questCamps!('nobody')).toEqual([])
  })
  it('a restart stop the owner has seen is DONE, and tells main what the log showed', () => {
    const seenView: ShellsView = { a: view['a']!.map((s) => (s.id === 'b2' ? { ...s, seen: true } : s)) }
    const ui2 = shellsRenderer.useFeature({ snap: { features: { shells: seenView } } } as never)
    const [camp] = ui2.questCamps!('a')
    expect(camp!.mercs.map((m) => camp!.stalled!(m))).toEqual([false, false, true])
    // The word stays: it was stopped, and the row says so in DONE.
    expect(camp!.word!(camp!.mercs[1]!)).toBe('✗ STOPPED')
    // Every ended row not read yet is sent on; a running one never is.
    const shellsSeen = vi.fn(async () => {})
    vi.stubGlobal('window', { harnes: { shellsSeen } })
    try {
      const [fresh] = ui.questCamps!('a')
      fresh!.seen!(fresh!.mercs)
      expect(shellsSeen).toHaveBeenCalledWith(['b2', 'b3'])
      shellsSeen.mockClear()
      camp!.seen!(camp!.mercs.slice(0, 2))
      expect(shellsSeen).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('needsAttention: running never; a failure or an unseen restart stop yes; a seen restart stop no', () => {
    const base = view['a']![1]!
    expect(needsAttention(view['a']![0]!)).toBe(false)
    expect(needsAttention(base)).toBe(true)
    expect(needsAttention({ ...base, seen: true })).toBe(false)
    expect(needsAttention({ ...base, reason: { kind: 'restart', by: 'session', at: T0 }, seen: true })).toBe(false)
    expect(needsAttention({ ...view['a']![2]!, seen: true })).toBe(true)
    expect(needsAttention({ ...base, reason: { kind: 'stopped' }, seen: true })).toBe(true)
    // Stopped on purpose is DONE at once, and its word carries no ✗.
    const asked: ShellsView = { a: [{ ...base, id: 'b9', reason: { kind: 'killed', by: 'agent' } }] }
    expect(needsAttention(asked['a']![0]!)).toBe(false)
    const [camp] = shellsRenderer.useFeature({ snap: { features: { shells: asked } } } as never).questCamps!('a')
    expect(camp!.word!(camp!.mercs[0]!)).toBe('STOPPED')
    expect(camp!.stalled!(camp!.mercs[0]!)).toBe(false)
    expect(camp!.utility!.why!(camp!.mercs[0]!)).toBe('its agent stopped it')
  })
  it('the panel opens on when it started and when it last printed', () => {
    expect(shellFacts(view['a']![0]!, T0 + 30 * 60_000)).toBe(`STARTED ${clockOf(T0)}\u2003LAST OUTPUT 22M AGO`)
    expect(shellFacts(view['a']![2]!, T0 + 30 * 60_000)).toBe(`STARTED ${clockOf(T0 - 90_000)}\u2003ENDED ${clockOf(T0)}`)
  })
  it('a chip on the card while one runs, naming it, and nothing otherwise', () => {
    const html = renderToStaticMarkup(createElement('div', null, ui.cardChip!('a')))
    expect(html).toContain('shell-chip')
    expect(html).toContain('Replay our long anneal')
    expect(html).toMatch(/<\/svg>1<\/span>/)
    expect(ui.cardChip!('nobody')).toBeNull()
  })
  it('the band: one line each up to two, then the oldest and +N; clicking shows the row', () => {
    const r = (id: string, at: number) => ({ ...view['a']![0]!, id, startedAt: at })
    expect(bandShells([r('x', 2), r('y', 1)]).shown.map((s) => s.id)).toEqual(['y', 'x'])
    expect(bandShells([r('x', 2), r('y', 1), r('z', 3)])).toMatchObject({ shown: [{ id: 'y' }], more: 2 })
    const show = vi.fn()
    const lines = ui.bandLines!('a', show) as Array<{ props: { onClick: () => void } }>
    expect(lines).toHaveLength(1)
    lines[0]!.props.onClick()
    expect(show).toHaveBeenCalledWith(asMerc(view['a']![0]!))
    // No running shell: nothing, so the band is not drawn for it.
    expect(ui.bandLines!('nobody', show)).toBeNull()
  })
  it('the new ends in words: TIME LIMIT is DONE, LOST CONTACT news until seen, OUTCOME UNKNOWN history, a closed pane\'s in DETACHED', () => {
    const base = view['a']![2]!
    const rows: ShellsView = {
      a: [
        { ...base, id: 'bt', state: 'time-limit', exitCode: 124, reason: { kind: 'time-limit', limit: 'timeout 8h', code: 124 } },
        { ...base, id: 'bl', state: 'lost-contact', endedAt: null, reason: { kind: 'lost', since: T0 } },
        { ...base, id: 'bu', state: 'outcome-unknown', endedAt: null, reason: { kind: 'unknown' } },
        { ...view['a']![0]!, id: 'bh', alive: false, helper: 'Screenshot the pages' },
      ],
      [ORPHAN_DETACHED]: [{ ...view['a']![0]!, id: 'bd', paneId: ORPHAN_DETACHED, alive: false, detached: { label: 'P4 SITE' } }],
    }
    const ui3 = shellsRenderer.useFeature({ snap: { features: { shells: rows } } } as never)
    const [camp] = ui3.questCamps!('a')
    const m = Object.fromEntries(camp!.mercs.map((x) => [x.agentId, x]))
    // Running with no proof of life: never RUNNING.
    expect(['bt', 'bl', 'bu', 'bh'].map((id) => camp!.word!(m[id]!))).toEqual(['TIME LIMIT', 'LOST CONTACT', 'OUTCOME UNKNOWN', 'UNCONFIRMED'])
    expect(['bt', 'bl', 'bu', 'bh'].map((id) => camp!.stalled!(m[id]!))).toEqual([false, true, false, false])
    expect(camp!.utility!.why!(m['bt']!)).toBe('ran to its 8h limit, exit 124')
    expect(m['bu']).toMatchObject({ state: 'left', uncertain: { state: 'outcome-unknown' } })
    // Running with no proof of life: listed, but it keeps nothing at work.
    expect(mercWork(paneMercLists({ agentId: 'claude', mercs: [] }, ui3.questCamps!('a'))).commands).toBe(0)
    expect(shellFacts(rows['a']![3]!, T0 + 30 * 60_000)).toContain('BY HELPER SCREENSHOT THE PAGES')
    expect(ui3.questCamps!(ORPHAN_DETACHED)).toEqual([])
    const [orphan] = ui3.questOrphanCamps!(ORPHAN_DETACHED)
    expect(orphan!.mercs[0]).toMatchObject({ state: 'left', owner: { state: 'detached', label: 'P4 SITE' } })
    expect(orphan!.word!(orphan!.mercs[0]!)).toBe('RUNNING')
  })
  it('nothing at all on the demo board', () => {
    expect(shellsRenderer.useFeature({ snap: { features: { shells: null } } } as never)).toEqual({})
  })
})

it('a time that is not today\'s says its day on the row; the saved cause keeps the clock alone', () => {
  const now = new Date(2026, 11, 21, 12).getTime()
  const at = (day: number) => new Date(2026, 11, day, 17, 26).getTime()
  const said = (r: Parameters<typeof reasonText>[0]) => reasonText(r, now)
  expect(said({ kind: 'restart', by: 'session', at: null, after: at(20) })).toBe('last active yesterday at 17:26, then its session closed')
  expect(said({ kind: 'closed', at: at(19) })).toBe('stopped when its pane was closed on 19 Dec at 17:26')
  expect(said({ kind: 'lost', since: at(20) })).toBe('no word from it since yesterday at 17:26')
  expect(reasonText({ kind: 'closed', at: at(19) })).toBe('stopped when its pane was closed at 17:26')
})

/**
 * Hired work: Codex jobs tied to
 * their pane by its scratchpad number, by a subagent's launch and by a launch
 * further back than the first look; `codex exec --ephemeral` runs seen in the
 * process table; Claude's own background jobs; and the title of a big record.
 *
 * Fixtures are synthetic, in the shapes Codex and Claude Code write.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { mercWork } from '@core/subagents'
import { absorbLaunch, attribute, ephemeralExec, ephemeralTitle, hiredWorkList, newLaunchBook, readJob } from '../core'
import {
  CLAUDE_JOBS_KEY, claudeJobState, claudeJobWorkList, paneOfProcess, readBgSession, readClaudeJob, spawnedBy,
  type ClaudeJobState, type ProcRow,
} from '../claudeJobs'
import { scratchIdOf } from '../main'
import { Board, bash, meta as metaLine, started } from './harness'

const boards: Board[] = []
const newBoard = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
})

const L = (o: unknown) => JSON.stringify(o)
const SESSION = '00000000-1111-2222-3333-444444444444'
const JOB = '01a1ef62-0000-7410-9e90-000000000001'

describe('the scratchpad route', () => {
  it("works out a session's scratchpad number as Claude Code does", () => {
    expect(scratchIdOf(SESSION)).toBe('615760850646')
    expect(scratchIdOf(SESSION)).toMatch(/^\d{12}$/)
  })
  it('owns a job run in the pane’s scratchpad', () => {
    const panes = [
      { id: 'a', sessionId: SESSION, cwd: '/p/site', lastPromptAt: 1, scratchIds: ['615760850646'] },
      { id: 'b', sessionId: 'other', cwd: '/p/site', lastPromptAt: 2, scratchIds: ['000000000001'] },
    ]
    expect(attribute({ id: JOB, cwd: '/private/tmp/claude-501/s/615760850646/scratchpad/review', startedAt: 10 }, panes)).toMatchObject({ paneId: 'a', route: 'scratch' })
  })
  it('reads the number a transcript states in its environment note', () => {
    const b = newLaunchBook()
    const env = L({ type: 'attachment', attachment: { type: 'environment', snapshot: { workingDirectory: '/p/site', scratchpadDirectory: '/private/tmp/claude-501/s/123456789012/scratchpad' } } })
    expect(absorbLaunch(b, env)).toBe(true)
    expect(b.scratch).toEqual(['123456789012'])
    // Quoted inside another entry's text, it is not the pane's own.
    const quoted = L({ type: 'user', message: { content: [{ type: 'tool_result', content: env }] } })
    expect(absorbLaunch(newLaunchBook(), quoted)).toBe(false)
  })
})

describe('launches', () => {
  const launch = (id: string, at: string) =>
    L({ type: 'assistant', timestamp: at, message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'codex exec --skip-git-repo-check "Title: Review the copy"' } }] } })
  it('are taken once when a look back reads a line twice', () => {
    const b = newLaunchBook()
    absorbLaunch(b, launch('toolu_1', '2026-12-10T10:00:00Z'))
    absorbLaunch(b, launch('toolu_1', '2026-12-10T10:00:00Z'))
    expect(b.launches).toHaveLength(1)
  })
})

describe('a big record', () => {
  it('keeps its prompt and Title wherever they are', () => {
    // The header line carries Codex's instructions (30KB); the prompt is a few lines in.
    const meta = L({ type: 'session_meta', payload: { id: JOB, originator: 'codex_exec', cwd: '/p/site', timestamp: '2026-12-10T18:08:37.777Z', base_instructions: { text: 'x'.repeat(30_000) } } })
    const prompt = L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Title: Audit the quest log counts\n\nRead the code.' }] } } })
    const tail = L({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'Three counts disagree.' } })
    const j = readJob([meta, '{"type":"response_item","payload":{"cut here', prompt, tail])!
    expect(j).toMatchObject({ task: 'Audit the quest log counts', done: true, answer: 'Three counts disagree.' })
  })
})

describe('an ephemeral codex exec', () => {
  it('is read from its command line', () => {
    const cmd = 'node /opt/homebrew/bin/codex exec -s read-only --skip-git-repo-check --ephemeral -c model_reasoning_effort=high -o /tmp/hv/framing.json -'
    expect(ephemeralExec(cmd)).toEqual({ outFile: '/tmp/hv/framing.json', model: null, effort: 'high' })
    expect(ephemeralTitle({ outFile: '/tmp/hv/naturalness_check.json' })).toBe('Codex job: naturalness check')
    expect(ephemeralTitle({ outFile: null })).toBe('Codex job')
    expect(ephemeralExec('node /opt/homebrew/bin/codex exec -o /tmp/a.md -')).toBeNull()
    expect(ephemeralExec('grep --ephemeral codex.txt')).toBeNull()
  })
})

describe("Claude's background jobs", () => {
  const state = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      state: 'working',
      detail: 'checking the preview build',
      respawnFlags: ['--plugin-dir', '/Users/me/.harnes/summon-link/pane-a', '--permission-mode', 'bypassPermissions', '--model', 'opus'],
      intent: 'send me the preview link when it is up',
      name: 'Preview link',
      sessionId: 'bg-session',
      linkScanPath: '/Users/me/.claude/projects/-p-site/bg-session.jsonl',
      cwd: '/p/site',
      createdAt: '2026-12-10T08:53:31.843Z',
      updatedAt: '2026-12-10T09:20:00.000Z',
      output: null,
      ...over,
    })
  it('reads state.json, and the pane named by its harNES link', () => {
    expect(readClaudeJob('job00001', state())).toMatchObject({
      id: 'job00001', phase: 'working', name: 'Preview link', linkPane: 'pane-a', model: 'opus', transcript: '/Users/me/.claude/projects/-p-site/bg-session.jsonl',
    })
    expect(readClaudeJob('job00001', state({ state: 'done', output: { result: 'It is live.' } }))!.answer).toBe('It is live.')
    expect(readClaudeJob('job00001', state({ state: 'blocked', needs: 'Which branch?', output: { result: 'An older run is live.' } }))).toMatchObject({ answer: 'Which branch?', detail: 'Which branch?' })
    expect(readClaudeJob('x', '{not json')).toBeNull()
    expect(readClaudeJob('x', '{}')).toBeNull()
  })
  it('reads a bg session file, and only a bg one', () => {
    expect(readBgSession(L({ pid: 82001, sessionId: 'bg-session', kind: 'bg', jobId: 'job00001', status: 'busy', procStart: 'Fri Dec 11 16:14:38 2026' }))).toEqual({ pid: 82001, jobId: 'job00001', status: 'busy', procStart: 'Fri Dec 11 16:14:38 2026' })
    expect(readBgSession(L({ pid: 68001, sessionId: 'pane-a', kind: 'interactive', status: 'idle' }))).toBeNull()
  })
  it('walks from its process to the pane, through the daemon that names who asked', () => {
    const daemon = 'claude daemon run --origin transient --spawned-by {"label":"claude","cwd":"/p/site","pid":68001}'
    expect(spawnedBy(daemon)).toBe(68001)
    expect(spawnedBy('claude bg-spare --bg-spare /tmp/x.sock')).toBeNull()
    const table = new Map<number, ProcRow>([
      [82001, { ppid: 82000, command: 'claude bg-spare --bg-spare /tmp/cc/spare.claim.sock' }],
      [82000, { ppid: 81000, command: 'claude bg-pty-host --bg-pty-host /tmp/cc/spare.pty.sock 200 50' }],
      // The daemon outlived its parent: launchd took it, and only --spawned-by remembers.
      [81000, { ppid: 1, command: daemon }],
      [68001, { ppid: 500, command: 'claude --resume pane-a' }],
    ])
    expect(paneOfProcess(82001, table, new Map([[68001, 'pane-a']]))).toBe('pane-a')
    expect(paneOfProcess(82001, table, new Map([[99999, 'pane-b']]))).toBeNull()
  })
  it('is working while its process works a turn or its state says so; done; blocked asks for you', () => {
    const j: Pick<ClaudeJobState, 'phase' | 'updatedAt'> = { phase: 'done', updatedAt: 0 }
    expect(claudeJobState(j, { status: 'busy' }, 10)).toBe('working')
    expect(claudeJobState(j, null, 10)).toBe('done')
    // Written as working, no process of its own, an hour stale: never seen at work, or lost.
    expect(claudeJobState({ phase: 'working', updatedAt: 0 }, null, 60 * 60_000)).toBe('outcome-unknown')
    expect(claudeJobState({ phase: 'working', updatedAt: 0 }, null, 60 * 60_000, true)).toBe('lost-contact')
    expect(claudeJobState({ phase: 'working', updatedAt: 0 }, null, 60_000)).toBe('working')
    expect(claudeJobState({ phase: 'working', updatedAt: 0 }, { status: 'idle' }, 60 * 60_000)).toBe('working')
    expect(claudeJobState({ phase: 'blocked', updatedAt: 0 }, null, 10)).toBe('needs-input')
    expect(claudeJobState({ phase: 'stopped', updatedAt: 0 }, null, 10)).toBe('stopped')
    expect(claudeJobState({ phase: 'failed', updatedAt: 0 }, null, 10)).toBe('failed')
    expect(claudeJobState({ phase: 'mystery', updatedAt: 0 }, null, 10)).toBe('outcome-unknown')
  })

  describe('in main', () => {
    const panes = [
      { id: 'pane-a', slot: 1, cwd: '/p/site', sessionId: 'pane-a', pid: 68001 },
      { id: 'pane-b', slot: 2, cwd: '/p/other', sessionId: 'pane-b', pid: 69001 },
    ]
    const job = (b: Board, id: string, text: string) => {
      fs.mkdirSync(path.join(b.claude, 'jobs', id), { recursive: true })
      fs.writeFileSync(path.join(b.claude, 'jobs', id, 'state.json'), text)
    }

    it("lists a pane's job under CLAUDE JOBS, counts it as work while it runs, and never as Codex", async () => {
      // Seen live: a pane IDLE for hours while its bg job worked.
      const b = newBoard(panes)
      job(b, 'job00001', state({ state: 'working', updatedAt: new Date(b.now).toISOString() }))
      await b.scan()
      const [row] = b.view()['pane-a']!
      expect(row).toMatchObject({ id: 'claude-job:job00001', agent: 'claude', task: 'Preview link', state: 'working' })
      const lists = b.f.workLists!('pane-a')
      expect(lists.map((l) => l.kind)).toEqual([CLAUDE_JOBS_KEY])
      expect(mercWork(lists).busy).toBe(1)
      expect(hiredWorkList(b.view()['pane-a']!).mercs).toEqual([])
      // It runs as a detached session of Claude's daemon and outlives harNES: quitting does not stop it.
      expect(b.f.quitReasons!()).toEqual([])
      job(b, 'job00001', state({ state: 'done', updatedAt: new Date(b.now).toISOString(), output: { result: 'It is live.' } }))
      await b.scan()
      expect(b.view()['pane-a']![0]).toMatchObject({ state: 'done', answer: 'It is live.' })
      expect(mercWork(b.f.workLists!('pane-a')).busy).toBe(0)
      expect(claudeJobWorkList(b.view()['pane-a']!).mercs[0]).toMatchObject({ state: 'paid', agentType: 'claude job' })
    })
    it('ties a job with no harNES link through its live process', async () => {
      const b = newBoard(panes)
      job(b, 'job00002', state({ respawnFlags: ['--model', 'opus'], updatedAt: new Date(b.now - 3_600_000).toISOString() }))
      fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
      const born = Date.parse('2026-12-11T08:05:46.000Z')
      fs.writeFileSync(path.join(b.claude, 'sessions', '82001.json'), L({ pid: 82001, kind: 'bg', jobId: 'job00002', status: 'busy', procStart: '2026-12-11T08:05:46.000Z' }))
      b.procs = [
        { pid: 82001, ppid: 81000, command: 'claude bg-spare', birth: born },
        { pid: 81000, ppid: 1, command: 'claude daemon run --spawned-by {"pid":69001}', birth: 1 },
        { pid: 69001, ppid: 500, command: 'claude', birth: 1 },
      ]
      await b.scan()
      expect(b.view()['pane-b']).toEqual([expect.objectContaining({ id: 'claude-job:job00002', state: 'working', route: 'process' })])
      expect(b.view()['pane-a']).toBeUndefined()
      const saved = b.f.persist!() as { records: Array<{ nativeId: string; ownerProof: string }> }
      expect(saved.records.find((r) => r.nativeId === 'claude-job:job00002')!.ownerProof).toBe('ancestry')
    })
    it('lists an ephemeral codex exec while it runs, claims its shell, and reads its answer when it ends', async () => {
      const b = newBoard(panes)
      const out = path.join(b.root, 'framing.json')
      const cmd = `node /opt/homebrew/bin/codex exec --ephemeral -o ${out} -`
      b.procs = [
        { pid: 70000, ppid: 68001, command: '/bin/zsh -c source snapshot.sh && eval codex', birth: 5 },
        { pid: 70001, ppid: 70000, command: cmd, birth: 6, stdout: '/private/tmp/claude-501/-p-site/pane-a/tasks/bcodex001.output' },
        // The native binary under the node wrapper: one job, not two.
        { pid: 70002, ppid: 70001, command: `/opt/homebrew/lib/node_modules/@openai/codex/bin/codex exec --ephemeral -o ${out} -`, birth: 6 },
      ]
      await b.scan()
      expect(b.view()['pane-a']).toEqual([expect.objectContaining({ id: 'codex-ephemeral:70001:6', task: 'Codex job: framing', state: 'working' })])
      expect(b.f.claims!('bcodex001')).toBe(true)
      expect(b.f.quitReasons!()).toHaveLength(1)
      fs.writeFileSync(out, 'The framing holds.\n')
      b.procs = [b.procs[0]!]
      await b.scan()
      // Its answer file is all there is: ENDED, never DONE.
      expect(b.view()['pane-a']![0]).toMatchObject({ state: 'ended-unknown', answer: 'The framing holds.' })
      // Still one piece of work after the run: the shell stays the job's row.
      expect(b.f.claims!('bcodex001')).toBe(true)
    })
  })
})

describe('Codex jobs tied by launches the first look did not read', () => {
  const launch = (at: number) => bash('toolu_9', at, 'cd /p/bench && codex exec "Title: Review the bench"')
  const filler = (at: number) => L({ type: 'user', timestamp: new Date(at).toISOString(), message: { content: 'w'.repeat(100_000) } })
  // Two panes that could own it by folder; only the launch says which.
  const panes = [
    { id: 'a', slot: 1, cwd: '/p', sessionId: 'sa' },
    { id: 'b', slot: 2, cwd: '/p', sessionId: 'sb' },
  ]
  const record = (b: Board, t: number) => b.rollout(JOB, t, [metaLine(JOB, '/p/bench', t), started('t', t + 1)])

  it('looks back to the start of the transcript when the job began before the part read first', async () => {
    const b = newBoard(panes)
    b.deps.limits = { tailFirst: 512 * 1024 }
    const t = b.now - 50 * 60_000
    record(b, t)
    b.say('a', [launch(t - 2_000), ...Array.from({ length: 20 }, (_, i) => filler(t + i))])
    await b.scan()
    expect(b.view()['a']).toEqual([expect.objectContaining({ id: JOB, route: 'launch' })])
    expect(b.view()['b']).toBeUndefined()
  })
  it("takes a subagent's launch as its pane's", async () => {
    const b = newBoard(panes)
    const t = b.now - 50 * 60_000
    record(b, t)
    const main = b.transcriptOf({ cwd: '/p', sessionId: 'sa' })
    b.write(path.join(main.replace(/\.jsonl$/, ''), 'subagents', 'agent-a1.jsonl'), [launch(t - 2_000)])
    await b.scan()
    expect(b.view()['a']).toEqual([expect.objectContaining({ id: JOB, route: 'launch' })])
    const saved = b.f.persist!() as { records: Array<{ nativeId: string; parentKey: string | null }> }
    expect(saved.records.find((r) => r.nativeId === JOB)!.parentKey).toBe('helper:a1')
  })
})

describe('a Codex job a script started', () => {
  // Seen live: `./scripts/critique.sh` ran `codex exec`; no command said so, and the job was nobody's.
  it('is owned by the pane whose process tree holds its writer', () => {
    const panes = [
      { id: 'a', sessionId: 'sa', cwd: '/p/site', lastPromptAt: 1 },
      { id: 'b', sessionId: 'sb', cwd: '/p/other', lastPromptAt: 2 },
    ]
    expect(attribute({ id: JOB, cwd: '/p/status', startedAt: 1 }, panes, { writerPane: 'a' })).toMatchObject({ paneId: 'a', route: 'process' })
    expect(attribute({ id: JOB, cwd: '/p/status', startedAt: 1 }, panes, {})).toBeNull()
  })

  it('in main: from the process table and the record its codex exec holds open', async () => {
    const b = newBoard([{ id: 'a', slot: 1, cwd: '/p/site', sessionId: 'sa', pid: 68001 }])
    const t = b.now - 60_000
    const file = b.rollout(JOB, t, [metaLine(JOB, '/p/status', t), started('t', t + 1), L({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: 'Title: IA check' }] } } })])
    b.procs = [
      { pid: 70000, ppid: 68001, command: '/bin/sh ./scripts/critique.sh ia2', birth: 1 },
      { pid: 70001, ppid: 70000, command: 'node /opt/homebrew/bin/codex exec --skip-git-repo-check -o out.md -', birth: 2 },
      { pid: 70002, ppid: 70001, command: '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex exec --skip-git-repo-check -o out.md -', birth: 2, holds: [file] },
    ]
    await b.scan()
    expect(b.view()['a']).toEqual([expect.objectContaining({ id: JOB, route: 'process', task: 'IA check', state: 'working' })])
  })
})

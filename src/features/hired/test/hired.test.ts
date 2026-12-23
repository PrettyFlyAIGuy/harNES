import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { afterEach, describe, it, expect, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
import { TITLE_MAX, absorbLaunch, attribute, jobTitle, launchDir, matchLaunch, newLaunchBook, offDefaultModel, quitWarning, readJob, sessionIdsIn } from '../core'
import { mercWork } from '@core/subagents'
import type { FeatureHandle } from '../../../main/host'
import { LOST_TEXT, asMerc, bandJobs, hiredRenderer } from '../renderer'
import { log } from '../../../main/log'
import { Board, bash, bashResult } from './harness'

/** Running jobs for a pane, as main counts them (core/subagents mercWork). */
const running = (f: FeatureHandle, paneId: string) => mercWork(f.workLists!(paneId)).out

const ID = '01a1ef62-88b0-7fc6-93c7-3bc58b0aab93'
const L = (o: unknown) => JSON.stringify(o)
const meta = (cwd: string, originator = 'codex_exec') =>
  L({ type: 'session_meta', payload: { id: ID, originator, cwd, timestamp: '2026-11-18T15:59:53.771Z' } })
const item = (it: unknown) => L({ type: 'event_msg', payload: { type: 'item_completed', item: it } })
const task = item({ type: 'UserMessage', content: [{ type: 'text', text: 'Review the scene inventory\nand recommend cuts' }] })
const cmd = item({ type: 'CommandExecution', command: ['/bin/zsh', '-lc', 'cat inventory.txt'], exit_code: 0 })
const final = item({ type: 'AgentMessage', phase: 'final_answer', content: [{ type: 'Text', text: '43% of spoken seconds sit on text cards.' }] })
const complete = L({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: '43% of spoken seconds sit on text cards.' } })

describe('readJob - a Codex record', () => {
  it('reads the job, its task, its last command and its answer', () => {
    const j = readJob([meta('/p/app'), task, cmd, final, complete, 'not json', L({ type: 'mystery' })])!
    expect(j).toMatchObject({ id: ID, cwd: '/p/app', originator: 'codex_exec', task: 'Review the scene inventory and recommend cuts', done: true, lastCommand: 'cat inventory.txt' })
    expect(j.answer).toBe('43% of spoken seconds sit on text cards.')
    expect(j.prompt).toBe('Review the scene inventory\nand recommend cuts')
    expect(j.startedAt).toBe(Date.parse('2026-11-18T15:59:53.771Z'))
  })
  it('is working until task_complete, and null without a header', () => {
    expect(readJob([meta('/p'), task, cmd])!.done).toBe(false)
    expect(readJob([task, cmd])).toBeNull()
  })
})

describe('jobTitle - a short title for a job that has only a prompt', () => {
  it('takes a Title line when the agent wrote one', () => {
    expect(jobTitle('Title: Review hero spacing\n\nYou are reviewing the hero section of a marketing site.')).toBe('Review hero spacing')
    expect(jobTitle('# title: Audit the rollout plan.\nbody')).toBe('Audit the rollout plan')
  })
  it('takes a first sentence that says what to do', () => {
    expect(jobTitle('Review the scene inventory\nand recommend cuts')).toBe('Review the scene inventory and recommend cuts')
    expect(jobTitle('Check the diff for bugs. Be thorough.')).toBe('Check the diff for bugs')
    expect(jobTitle('Hero polish review\n\nYou are reviewing the hero section of the site.')).toBe('Hero polish review')
  })
  it('finds the work inside a role sentence instead of dropping it', () => {
    expect(
      jobTitle(
        'You are reviewing the hero (splash) section of a marketing site, a Next.js + Tailwind 4 page. Markup: app/page.tsx, the Home() hero section (around lines 146-170).',
      ),
    ).toBe('Reviewing the hero (splash) section of a marketing site')
    expect(jobTitle('You are a senior motion and UI designer reviewing frames from internal training videos for moderators.')).toBe(
      'Reviewing frames from internal training videos for moderators',
    )
    expect(jobTitle('You are an independent reviewer of a short internal training video (92 seconds) for moderators. You did not make it.')).toBe(
      'Review a short internal training video (92 seconds) for moderators',
    )
  })
  it('falls back to the first instruction, then to the role itself', () => {
    expect(jobTitle('You are a writing assistant. You did not write this. Fix the grammar in notes.md. Be brief.')).toBe('Fix the grammar in notes.md')
    expect(jobTitle('You are a careful statistician. Be critical and specific.')).toBe('Careful statistician')
  })
  it('never runs past the cap, and cuts at a clause or a word', () => {
    const long = jobTitle(`You are reviewing ${'a rebuilt set of narrated training videos '.repeat(4)}for the team.`)!
    expect(long.length).toBeLessThanOrEqual(TITLE_MAX)
    expect(long.endsWith('…')).toBe(true)
    expect(jobTitle('')).toBeNull()
    expect(jobTitle(null)).toBeNull()
  })
})

describe('attribute - which pane started it', () => {
  const panes = [
    { id: 'a', sessionId: '174d86ef-c02b-4bd7-abc6-433ec0b665c7', cwd: '/Users/me/bot', lastPromptAt: 100 },
    { id: 'b', sessionId: 'e9991800-0000-0000-0000-000000000000', cwd: '/Users/me/bot', lastPromptAt: 200 },
  ]
  it('exactly, by the session scratch folder it ran in', () => {
    const job = { id: ID, cwd: '/private/tmp/claude-501/-Users-me-bot/174d86ef-c02b-4bd7-abc6-433ec0b665c7/scratchpad/x', startedAt: 300 }
    expect(attribute(job, panes)).toMatchObject({ paneId: 'a', route: 'scratch' })
  })
  it('exactly, by a task output that printed its id', () => {
    expect(attribute({ id: ID, cwd: '/elsewhere', startedAt: 300 }, panes, new Map([[ID, 'a']]))).toMatchObject({ paneId: 'a', route: 'output' })
  })
  it('never by folder, nor by who was prompted last: a folder alone proves nothing', () => {
    expect(attribute({ id: ID, cwd: '/Users/me/bot/src', startedAt: 300 }, panes)).toBeNull()
    expect(attribute({ id: ID, cwd: '/Users/me/bot', startedAt: 150 }, panes)).toBeNull()
  })
  it('not at all from somewhere no pane is', () => {
    expect(attribute({ id: ID, cwd: '/Users/me/other', startedAt: 300 }, panes)).toBeNull()
    expect(attribute({ id: ID, cwd: '/Users/me/botany', startedAt: 300 }, panes)).toBeNull()
  })
  it('finds a session id in printed output', () => {
    expect(sessionIdsIn(`model: x\nsession id: ${ID.toUpperCase()}\n`)).toEqual([ID])
  })
})

describe('the hired camp in main', () => {
  const T = Date.now() - 10 * 60_000
  const boards: Board[] = []
  afterEach(() => { for (const b of boards.splice(0)) b.dispose() })
  /** One pane on /p/app whose transcript launched the job, with its record written as `lines`. */
  async function harness(lines: string[], opts: { launched?: boolean; writer?: boolean } = {}) {
    const b = new Board([{ id: 'a', slot: 1, cwd: '/p/app', sessionId: 's1', pid: 100 }])
    boards.push(b)
    const file = b.rollout(ID, T, lines)
    if (opts.launched !== false) b.say('a', [bash('toolu_x', T - 1000, 'codex exec "Review the scene inventory"'), bashResult('toolu_x', T - 900, { task: 'b0000aaaa' })])
    if (opts.writer) b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: T, holds: [file] }]
    await b.scan()
    return { b, f: b.f, file, view: () => b.view() }
  }
  const metaAt = (cwd: string, originator = 'codex_exec') =>
    L({ type: 'session_meta', payload: { id: ID, originator, cwd, timestamp: new Date(T).toISOString() } })

  it('lists a finished job under its pane with its answer', async () => {
    const h = await harness([metaAt('/p/app'), task, cmd, final, complete])
    const [job] = h.view()['a']!
    expect(job).toMatchObject({ state: 'done', route: 'launch', task: 'Review the scene inventory and recommend cuts', answer: '43% of spoken seconds sit on text cards.' })
    expect(asMerc(job!)).toMatchObject({ state: 'paid', hasReport: true })
  })
  it('asks before quitting while a job runs, and not after', async () => {
    const h = await harness([metaAt('/p/app'), task, cmd], { writer: true })
    expect(h.f.quitReasons!()).toEqual([quitWarning(1, ['P1 APP'])])
    h.b.procs = []
    await h.b.scan(2)
    expect(h.view()['a']![0]!.state).toBe('lost-contact')
    expect(h.f.quitReasons!()).toEqual([])
  })
  it('counts a running job as work still running for its pane, and not once it is done or lost', async () => {
    const h = await harness([metaAt('/p/app'), task, cmd], { writer: true })
    expect(running(h.f, 'a')).toBe(1)
    expect(running(h.f, 'b')).toBe(0)
    h.b.procs = []
    await h.b.scan(2)
    expect(running(h.f, 'a')).toBe(0)
    const done = await harness([metaAt('/p/app'), task, final, complete])
    expect(running(done.f, 'a')).toBe(0)
  })
  it('a job whose writer went is LOST CONTACT in the log, with what it was asked and last ran', async () => {
    const h = await harness([metaAt('/p/app'), task, cmd], { writer: true })
    h.b.procs = []
    await h.b.scan(2)
    // RESULT is read from main: the bridge is the feature's own IPC.
    const ipc = h.b.ipc()
    vi.stubGlobal('window', { harnes: { hiredSeen: vi.fn(async () => {}), hiredReport: (k: string, a: string | null) => ipc.get('harnes:hiredReport')!({}, k, a) } })
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: h.b.snap() } } } as never)
    const [camp] = ui.questCamps!('a')
    const [m] = camp!.mercs
    expect(camp!.agentId).toBe('codex')
    expect(m).toMatchObject({ state: 'left', uncertain: { state: 'lost-contact' } })
    expect(camp!.word!(m!)).toBeNull()
    expect(camp!.peek!(m!)).toMatch(/^no word from it since/)
    expect(await camp!.report(m!)).toMatchObject({
      text: null,
      none: LOST_TEXT,
      asked: 'Review the scene inventory\nand recommend cuts',
      lastRan: 'cat inventory.txt',
    })
    vi.unstubAllGlobals()
  })
  it('claims every job it lists, cleared ones too, and nothing else', async () => {
    const h = await harness([metaAt('/p/app'), task, final, complete])
    expect(h.f.claims!(ID)).toBe(true)
    expect(h.f.claims!(ID.toUpperCase())).toBe(true)
    expect(h.f.claims!('00000000-0000-0000-0000-000000000000')).toBe(false)
    h.b.ipc().get('harnes:hiredClear')!({}, ['a'], (h.view()['a'] ?? []).map((j) => ({ pane: 'a', id: j.id, attempt: j.attempt ?? null })))
    expect(h.view()).toEqual({})
    // Swept from the camp, but still this camp's: it must not come back as a shell.
    expect(h.f.claims!(ID)).toBe(true)
  })
  it('does not list or claim a job no pane launched', async () => {
    const h = await harness([metaAt('/p/app'), task, cmd], { launched: false })
    expect(h.view()).toEqual({})
    expect(h.f.claims!(ID)).toBe(false)
  })
  it('leaves a person’s own Codex alone', async () => {
    const h = await harness([metaAt('/p/app', 'codex_cli_rs'), task])
    expect(h.view()).toEqual({})
  })
  it('a cleared job stays cleared until it starts a new turn; the stated jobs on the demo board', async () => {
    const h = await harness([metaAt('/p/app'), task, final, complete])
    h.b.ipc().get('harnes:hiredClear')!({}, ['a'], (h.view()['a'] ?? []).map((j) => ({ pane: 'a', id: j.id, attempt: j.attempt ?? null })))
    expect(h.view()).toEqual({})
    const saved = h.f.persist!() as Record<string, unknown>
    expect(saved[ID]).toEqual(expect.any(Number))
    expect(saved['records']).toEqual([expect.objectContaining({ nativeId: ID, clearedAttempt: expect.stringMatching(/^turn:/) })])
    // The demo board shows the jobs it states, not the ones on disk: one in each state.
    h.f.demo!(1_000_000)
    const shown = (h.f.snapshot!() as { jobs: Record<string, Array<{ state: string; answer: string | null; lastCommand: string | null }>> }).jobs
    expect(Object.keys(shown)).toEqual(['demo-8'])
    expect(shown['demo-8']!.map((j) => j.state)).toEqual(['working', 'done', 'lost-contact'])
    expect(shown['demo-8']!.find((j) => j.state === 'done')!.answer).toBeTruthy()
    expect(shown['demo-8']!.find((j) => j.state === 'lost-contact')!.lastCommand).toBeTruthy()
    // ...and a stated job keeps the pane no busier: nothing is running.
    expect(running(h.f, 'demo-8')).toBe(0)
  })
})

describe('a model that is not Codex’s own shows its name', () => {
  const metaWith = (provider: string) =>
    L({ type: 'session_meta', payload: { id: ID, originator: 'codex_exec', cwd: '/p/app', timestamp: '2026-11-18T15:59:53.771Z', model_provider: provider } })
  const ctx = L({ type: 'turn_context', payload: { model: 'qwen3-coder', effort: 'medium' } })

  it('reads the provider from the header', () => {
    expect(readJob([metaWith('ollama'), ctx, task])!).toMatchObject({ provider: 'ollama', model: 'qwen3-coder' })
    expect(readJob([meta('/p/app'), task])!.provider).toBeNull()
  })
  it('reads the effort from the newest turn, and null when no turn says', () => {
    expect(readJob([metaWith('openai'), ctx, task])!.effort).toBe('medium')
    const later = L({ type: 'turn_context', payload: { model: 'gpt-6-astra', effort: 'xhigh' } })
    expect(readJob([metaWith('openai'), ctx, later, task])!).toMatchObject({ model: 'gpt-6-astra', effort: 'xhigh' })
    expect(readJob([meta('/p/app'), task])!.effort).toBeNull()
  })
  it('the merc carries model and effort always, the provider only off the default', () => {
    const job = (provider: string | null) => ({
      id: ID, paneId: 'a', route: 'launch' as const, task: 'T', prompt: null, state: 'done' as const, startedAt: 1, finishedAt: 2,
      lastCommand: null, answer: 'x', model: provider === 'openai' ? 'gpt-6-astra' : 'qwen3-coder', effort: 'medium', provider, file: '/f',
    })
    const camp = (provider: string | null) =>
      hiredRenderer.useFeature({ snap: { features: { hired: { a: [job(provider)] } } } } as never).questCamps!('a')[0]!
    expect(camp('ollama').mercs[0]).toMatchObject({ model: 'qwen3-coder', effort: 'medium', provider: 'ollama' })
    // The host's own facts line is used: the camp no longer brings one.
    expect(camp('ollama').facts).toBeUndefined()
    for (const p of ['openai', 'OpenAI', null]) {
      expect(camp(p).mercs[0]).toMatchObject({ effort: 'medium', provider: null })
    }
    expect(offDefaultModel({ provider: 'lmstudio', model: null })).toEqual({ provider: 'lmstudio', model: null })
  })
})

describe('a running job in the band under the focused card', () => {
  const job = (id: string, startedAt: number, state: 'working' | 'done' = 'working') => ({
    id, paneId: 'a', route: 'launch' as const, task: `Job ${id}`, prompt: null, state, startedAt, finishedAt: null,
    lastCommand: null, answer: null, model: 'gpt-6-astra', effort: 'medium', provider: 'openai', file: '/f',
  })
  it('one line each up to two, then the oldest and +N; finished jobs are not in the band', () => {
    expect(bandJobs([job('x', 2), job('y', 1)]).shown.map((j) => j.id)).toEqual(['y', 'x'])
    expect(bandJobs([job('x', 2), job('y', 1), job('z', 3)])).toMatchObject({ shown: [{ id: 'y' }], more: 2 })
    expect(bandJobs([job('x', 2, 'done')]).shown).toEqual([])
  })
  it('says codex, the job and its age; clicking shows its row; nothing when none runs', () => {
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: { a: [job('x', Date.now() - 7 * 60_000)] } } } } as never)
    const show = vi.fn()
    const lines = ui.bandLines!('a', show) as Array<{ props: { onClick: () => void; className: string; children: unknown[] } }>
    expect(lines).toHaveLength(1)
    const html = renderToStaticMarkup(createElement('div', null, ui.bandLines!('a', show)))
    expect(html).toContain('<span class="run-sq" aria-hidden="true"></span>codex')
    expect(html).toContain('Job x')
    expect(html).toContain('7m')
    expect(html).toContain('camp-band')
    lines[0]!.props.onClick()
    expect(show).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'x', state: 'working' }))
    expect(ui.bandLines!('nobody', show)).toBeNull()
  })
})

/**
 * FERN-WEBSITE, 2026-11-23 (status audit, Q13300-13318 and C1/C2/C58, shapes
 * sanitised). P10 ran `codex exec` from a background Bash in the SIBLING folder
 * fern-website-maps, output redirected (no `session id:` header anywhere). P17
 * sat on the home folder, an ancestor of everything, and won the job by folder.
 */
describe('proof before folders: the FERN-WEBSITE job', () => {
  const HOME = '/Users/me'
  const P10 = { id: 'p10', sessionId: '0eada953-dde3-4f2c-b897-4ff86c710372', cwd: `${HOME}/projects-fern/fern-website`, lastPromptAt: 100 }
  const P17 = { id: 'p17', sessionId: '172cbe83-60b3-4f6d-aa98-b8432853f474', cwd: HOME, lastPromptAt: 200 }
  const JOB_ID = '01a20a47-db84-7c80-906c-ffa55f09e8a0'
  const T = Date.parse('2026-11-23T21:19:54.363Z')
  const COMMAND = 'cd ../fern-website-maps && codex exec --skip-git-repo-check "$(cat /tmp/astra-prompt.md)" > log2.txt 2>&1'
  const bash = L({
    type: 'assistant', timestamp: '2026-11-23T21:19:52.950Z',
    message: { content: [{ type: 'tool_use', id: 'toolu_q13300', name: 'Bash', input: { command: COMMAND, description: 'Ask Codex (Astra) for an independent opinion', run_in_background: true } }] },
  })
  const result = L({
    type: 'user', timestamp: '2026-11-23T21:19:53.719Z', toolUseResult: { backgroundTaskId: 'bzn5eocwj' },
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q13300', content: 'Command running in background with ID: bzn5eocwj.' }] },
  })
  const job = { id: JOB_ID, cwd: `${HOME}/projects-fern/fern-website-maps`, startedAt: T }

  it('reads the launch and the shell it became', () => {
    const book = newLaunchBook()
    expect(absorbLaunch(book, bash)).toBe(true)
    expect(absorbLaunch(book, result)).toBe(true)
    expect(book.launches).toEqual([{ toolUseId: 'toolu_q13300', at: Date.parse('2026-11-23T21:19:52.950Z'), command: COMMAND, task: 'bzn5eocwj' }])
    // Its own result printing the session names the job exactly.
    const printed = L({ type: 'user', timestamp: '2026-11-23T21:19:53.719Z', toolUseResult: { stdout: '' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q13300', content: `session id: ${JOB_ID}` }] } })
    expect(absorbLaunch(book, printed)).toBe(true)
    expect(book.launches[0]!.sessions).toEqual([JOB_ID])
    expect(absorbLaunch(book, L({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } }))).toBe(false)
  })
  it('knows where a launch ran: relative cds from the pane, ~, -C', () => {
    expect(launchDir(COMMAND, P10.cwd, HOME)).toBe(job.cwd)
    expect(launchDir('cd ~/x && codex exec hi', '/a', HOME)).toBe(`${HOME}/x`)
    expect(launchDir('codex exec -C /tmp/y "hi"', '/a', HOME)).toBe('/tmp/y')
    expect(launchDir('codex -m gpt exec hi', '/a', HOME)).toBeNull()
    // Through a variable: not knowable from the text.
    expect(launchDir('cd "$DIR" && codex exec hi', '/a', HOME)).toBeNull()
    expect(launchDir('codex exec -C "$OUT" hi', '/a', HOME)).toBeNull()
    expect(launchDir('ls', '/a', HOME)).toBeNull()
  })
  it('credits P10 by its launch, with the shell it runs in; P17 never gains it', () => {
    const launches = new Map([['p10', [{ toolUseId: 'toolu_q13300', at: Date.parse('2026-11-23T21:19:52.950Z'), command: COMMAND, task: 'bzn5eocwj' }]]])
    expect(attribute(job, [P10, P17], { launches, home: HOME })).toEqual({ paneId: 'p10', route: 'launch', task: 'bzn5eocwj', launch: 'toolu_q13300', parentKey: null })
    // Without the launch read yet: nobody, rather than the home pane.
    expect(attribute(job, [P10, P17], { home: HOME })).toBeNull()
    // A launch too long before the job, or in another folder, proves nothing.
    expect(matchLaunch(job, [P10], new Map([['p10', [{ toolUseId: 'x', at: T - 120_000, command: COMMAND, task: null }]]]), HOME)).toBeNull()
    expect(matchLaunch(job, [P10], new Map([['p10', [{ toolUseId: 'x', at: T - 1_000, command: 'cd /elsewhere && codex exec hi', task: null }]]]), HOME)).toBeNull()
  })

  /** The hired feature in main, with P10's transcript gaining the launch only on the second look. */
  const boards: Board[] = []
  afterEach(() => { for (const b of boards.splice(0)) b.dispose() })
  async function board() {
    const b = new Board([
      { id: 'p10', slot: 10, cwd: P10.cwd, sessionId: P10.sessionId, pid: 100 },
      { id: 'p17', slot: 17, cwd: HOME, sessionId: P17.sessionId, pid: 170 },
    ])
    boards.push(b)
    const t = b.now - 60_000
    const file = b.rollout(JOB_ID, t, [
      L({ type: 'session_meta', payload: { id: JOB_ID, originator: 'codex_exec', cwd: job.cwd, timestamp: new Date(t).toISOString() } }),
      L({ type: 'event_msg', payload: { type: 'task_started' } }),
      task,
    ])
    b.procs = [{ pid: 300, ppid: 1, command: 'codex exec x', birth: t, holds: [file] }]
    const at = (dt: number) => new Date(t + dt).toISOString()
    return {
      b,
      f: b.f,
      file,
      write: () => b.say('p10', [
        L({ type: 'assistant', timestamp: at(-1400), message: { content: [{ type: 'tool_use', id: 'toolu_q13300', name: 'Bash', input: { command: COMMAND, run_in_background: true } }] } }),
        L({ type: 'user', timestamp: at(-600), toolUseResult: { backgroundTaskId: 'bzn5eocwj' }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q13300', content: 'Command running in background with ID: bzn5eocwj.' }] } }),
      ]),
      view: () => b.view(),
    }
  }

  it('in main: unowned until the launch is read, then P10, never P17; the shell is the job\'s during and after the run', async () => {
    const b = await board()
    await b.b.scan()
    expect(b.view()).toEqual({})
    expect(mercWork(b.f.workLists!('p17')).out).toBe(0)
    b.write()
    await b.b.scan()
    expect(b.view()['p10']!.map((j) => [j.id, j.route, j.state])).toEqual([[JOB_ID, 'launch', 'working']])
    expect(b.view()['p17']).toBeUndefined()
    expect(mercWork(b.f.workLists!('p10')).out).toBe(1)
    expect(b.f.claims!('bzn5eocwj')).toBe(true)
    b.b.append(b.file, [complete])
    b.b.procs = []
    await b.b.scan()
    expect(b.view()['p10']![0]!.state).toBe('done')
    expect(mercWork(b.f.workLists!('p10')).out).toBe(0)
    // The wrapper and its job are one piece of work, after the run too: one row, the job's.
    expect(b.f.claims!('bzn5eocwj')).toBe(true)
    expect(b.f.claims!(JOB_ID)).toBe(true)
  })

  it('an exact proof found later moves a job proved only by a launch, and says so in the log', async () => {
    const info = vi.spyOn(log, 'info').mockImplementation(() => {})
    const b = await board()
    b.write()
    await b.b.scan()
    expect(b.view()['p10']!.map((j) => j.route)).toEqual(['launch'])
    // Its writer turns out to run under P17.
    b.b.procs = [{ pid: 300, ppid: 170, command: 'codex exec x', birth: 0, holds: [b.file] }]
    await b.b.scan()
    expect(b.view()['p17']!.map((j) => j.route)).toEqual(['process'])
    expect(info).toHaveBeenCalledWith('hired-owner-changed', expect.objectContaining({ id: JOB_ID, from: 'p10', to: 'p17', fromRoute: 'launch', route: 'process' }))
    info.mockRestore()
  })
})

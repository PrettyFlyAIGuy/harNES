/**
 * PACKAGE 5 OF THE QUEST ACCURACY PLAN: hired jobs (findings A3, A5, A6 and
 * the hired parts of B1 and B2). Each named real case is rebuilt with
 * placeholder text; the rest are the shapes the plan asks to be tried.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { ORPHAN_UNKNOWN, ORPHAN_DETACHED, isRecordedStop } from '@core/quests'
import { mercWord, mercWork } from '@core/subagents'
import { absorbRollout, newRolloutFacts, rolloutAttempt, rolloutState } from '../rollout'
import { asMerc, attribute, paneTotal, quitWarning } from '../core'
import { hiredRenderer } from '../renderer'
import {
  Board, aborted, asked, bash, bashResult, complete, meta, ran, started, traffic, L,
} from './harness'

const boards: Board[] = []
const board = (...a: ConstructorParameters<typeof Board>) => {
  const b = new Board(...a)
  boards.push(b)
  return b
}
afterEach(() => {
  for (const b of boards.splice(0)) b.dispose()
})

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'

describe('A3: a job resumed after it finished', () => {
  const ID = '01a25940-357e-7931-a89b-8c7448633cff'
  const T1 = '01a25940-faa0-72e8-9e9b-dc7a35e04b3c'
  const T2 = '01a25949-e258-727a-aa70-89227d88178a'
  const t0 = Date.parse('2026-12-09T05:22:05.810Z')
  const head = [meta(ID, '/p/recipelab', t0), started(T1, t0 + 1000), asked('Title: Placeholder recipe check\n\nPlaceholder.', T1, t0 + 2000), ran('placeholder', t0 + 3000)]
  const line247 = complete(T1, t0 + 9 * MIN, 'First answer.')
  const line250 = started(T2, t0 + 10 * MIN)
  const line559 = complete(T2, t0 + 20 * MIN, 'Second answer.')

  it('the reducer at each boundary: done, then working with the old answer cleared, then done on its own turn only', () => {
    const f = newRolloutFacts()
    for (const l of head) absorbRollout(f, l)
    expect(rolloutState(f, 'present', 0, 0, true)).toBe('working')
    absorbRollout(f, line247)
    expect(rolloutState(f, 'gone', 0, 0, true)).toBe('done')
    expect(f.turn).toMatchObject({ id: T1, outcome: 'done', answer: 'First answer.' })
    const firstAttempt = rolloutAttempt(f)
    absorbRollout(f, line250)
    expect(f.turn).toMatchObject({ id: T2, outcome: 'open', answer: null, endedAt: null })
    expect(rolloutAttempt(f)).not.toBe(firstAttempt)
    expect(rolloutState(f, 'present', 0, 0, true)).toBe('working')
    // T1's end again (a replay, or a late line) is old news: it does not close T2.
    absorbRollout(f, line247)
    expect(f.turn!.outcome).toBe('open')
    absorbRollout(f, line559)
    expect(f.turn).toMatchObject({ id: T2, outcome: 'done', answer: 'Second answer.' })
    expect(f.asked).toMatch(/^Title: Placeholder recipe check/)
  })

  it('a turn_aborted for the open turn is STOPPED, never DONE', () => {
    const f = newRolloutFacts()
    for (const l of [...head, aborted(T1, t0 + 5 * MIN)]) absorbRollout(f, l)
    expect(rolloutState(f, 'gone', 0, 0, true)).toBe('stopped')
  })

  it('in main: DONE, CLEARed, then resumed it reappears WORKING, then DONE with the new answer', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: '/p/recipelab', sessionId: S1, pid: 100 }])
    const now = b.now
    const t = now - 30 * MIN
    const lines = [meta(ID, '/p/recipelab', t), started(T1, t + 1000), asked('Title: Placeholder recipe check', T1, t + 2000), complete(T1, t + 9 * MIN, 'First answer.')]
    const file = b.rollout(ID, t, lines)
    b.say('p1', [bash('toolu_a3', t - 2000, 'codex exec "Title: Placeholder recipe check"'), bashResult('toolu_a3', t - 1000, { task: 'b0000a3aa' })])
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.state, j.answer])).toEqual([[ID, 'done', 'First answer.']])
    b.ipc().get('harnes:hiredClear')!({}, ['p1'], (b.view()['p1'] ?? []).map((j) => ({ pane: 'p1', id: j.id, attempt: j.attempt ?? null })))
    expect(b.view()['p1']).toBeUndefined()
    // `codex exec resume`: a new turn in the same record, its writer alive.
    b.append(file, [started(T2, now), ran('placeholder', now + 1000)])
    b.procs = [{ pid: 300, ppid: 100, command: `codex exec resume ${ID}`, birth: now, holds: [file] }]
    await b.scan()
    const [job] = b.view()['p1']!
    expect(job).toMatchObject({ id: ID, state: 'working', answer: null })
    expect(mercWork(b.f.workLists!('p1')).out).toBe(1)
    b.append(file, [complete(T2, now + 5 * MIN, 'Second answer.')])
    b.procs = []
    await b.scan()
    expect(b.view()['p1']![0]).toMatchObject({ state: 'done', answer: 'Second answer.' })
    expect(b.emitted.some((e) => e.name === 'job-done')).toBe(true)
  })
})

describe('A3: the title sits past a line of megabytes (the message at byte 2,497,554)', () => {
  it('is found wherever it is, and the big line is never decoded', async () => {
    const ID = '01a25858-eeb6-75b4-8828-b6a330b145df'
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1 }])
    const t = b.now - 10 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('turn-1', t + 1), traffic(2_400_000, t + 2), asked('Title: Probe the hidden title\n\nPlaceholder body.', 'turn-1', t + 3), complete('turn-1', t + 4 * MIN, 'Placeholder answer.')])
    expect(fs.statSync(file).size).toBeGreaterThan(2_400_000)
    b.say('p1', [bash('toolu_t', t - 1000, `cd ${SITE} && codex exec -o /tmp/x.md "Title: Probe the hidden title"`)])
    await b.scan()
    expect(b.view()['p1']![0]).toMatchObject({ id: ID, task: 'Probe the hidden title', state: 'done' })
  })
})

describe('A3: an open turn is checked against its writer', () => {
  const ID = '01a26000-0000-7000-8000-000000000001'
  const setup = () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 5 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('turn-1', t + 1), asked('Title: Placeholder writer check', 'turn-1', t + 2)])
    b.say('p1', [bash('toolu_w', t - 1000, 'codex exec "Title: Placeholder writer check"'), bashResult('toolu_w', t - 500, { task: 'b0000w0ww' })])
    return { b, file, t }
  }

  it('working while a codex exec holds it; LOST CONTACT once two looks find no writer; never DONE', async () => {
    const { b, file } = setup()
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec "Title: Placeholder writer check"', birth: b.now, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('working')
    expect(b.f.claims!('b0000w0ww')).toBe(true)
    expect(b.f.quitReasons!()).toEqual([quitWarning(1, ['P1 SITE'])])
    b.procs = []
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('working')
    await b.scan()
    const [job] = b.view()['p1']!
    expect(job!.state).toBe('lost-contact')
    expect(b.f.quitReasons!()).toEqual([])
    expect(mercWork(b.f.workLists!('p1')).out).toBe(0)
    // In the log: LOST CONTACT under NEEDS ATTENTION, its report says why; opened, it is history.
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const [camp] = ui.questCamps!('p1')
    const [m] = camp!.mercs
    expect(m).toMatchObject({ state: 'left', uncertain: { state: 'lost-contact' }, read: false })
    vi.stubGlobal('window', { harnes: { hiredSeen: vi.fn(async () => {}) } })
    expect((await camp!.report(m!))!.none).toMatch(/cannot say how it ended/)
    vi.unstubAllGlobals()
    b.ipc().get('harnes:hiredSeen')!({}, [job!.key])
    expect(b.view()['p1']![0]!.seen).toBe(true)
  })

  it('cut off by harNES\'s own quit, on a recorded teardown: STOPPED at the quit\'s time, never LOST CONTACT', async () => {
    const { b, file } = setup()
    const appStartedAt = b.now - 60 * MIN
    const birth = b.now
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('working')
    // harNES quits a minute later: its teardown lists the job as at work (the feature's atTeardown) and the writer it signalled; the next run finds no writer.
    const quitAt = b.now + 60_000
    const covered = b.f.atTeardown!()
    expect(covered).toEqual([{ key: `hired||${ID}`, attempt: expect.stringMatching(/^turn:/) }])
    b.teardowns = [{ at: quitAt, appStartedAt, covered, processes: [{ pid: 300, birth }] } as never]
    b.restart()
    b.now = quitAt + 5 * MIN
    b.procs = []
    await b.scan(3)
    const [job] = b.view()['p1']!
    expect(job).toMatchObject({ state: 'stopped', quitAt, cause: 'harNES quit' })
    const m = asMerc(job!)
    expect(m.stopped).toEqual({ at: quitAt, by: 'harNES' })
    expect(mercWord(m)).toBe('STOPPED')
    // It stays said on the next look.
    await b.scan()
    expect(b.view()['p1']![0]).toMatchObject({ state: 'stopped', quitAt })
  })

  it('a recorded quit that did not list the job as at work, or did not signal its writer, is not its cause: LOST CONTACT', async () => {
    for (const [withCover, processes] of [[true, undefined], [true, [{ pid: 300, birth: 1 }]], [true, [{ pid: 301 }]], [false, 'writer']] as const) {
      const { b, file } = setup()
      const appStartedAt = b.now - 60 * MIN
      const birth = b.now
      b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth, holds: [file] }]
      await b.scan()
      const quitAt = b.now + 60_000
      const list = processes === 'writer' ? [{ pid: 300, birth }] : processes
      b.teardowns = [{ at: quitAt, appStartedAt, ...(withCover ? { covered: b.f.atTeardown!() } : {}), ...(list ? { processes: list } : {}) } as never]
      b.restart()
      b.now = quitAt + 5 * MIN
      b.procs = []
      await b.scan(3)
      expect(b.view()['p1']![0]).toMatchObject({ state: 'lost-contact' })
      expect(b.view()['p1']![0]!.quitAt).toBeUndefined()
    }
  })

  it('no recorded quit covers it: LOST CONTACT, as before', async () => {
    const { b, file } = setup()
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: b.now, holds: [file] }]
    await b.scan()
    // A quit recorded long before this run saw it at work covers nothing.
    b.teardowns = [{ at: b.now - 120 * MIN, appStartedAt: b.now - 180 * MIN }]
    b.procs = []
    await b.scan(3)
    expect(b.view()['p1']![0]!.state).toBe('lost-contact')
  })

  it('a job harNES cannot check (no process table) is named in the quit warning as may still be running', async () => {
    const { b, file } = setup()
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: b.now, holds: [file] }]
    await b.scan()
    b.lsofFails = true
    await b.scan()
    const said = b.f.quitReasons!()
    // Still working by its record, and listed as running: counted there, not twice.
    expect(said).toEqual([quitWarning(1, ['P1 SITE'])])
    // Restored and not read again yet: may still be running, never left out.
    b.restart()
    expect(b.f.quitReasons!()).toEqual([quitWarning(0, [], 1, ['P1 SITE'])])
    expect(quitWarning(0, [], 1, ['P1 SITE'])).toBe('1 Codex job (P1 SITE) may still be running. harNES cannot check it yet.')
  })

  it('a failed look at open files says nothing: still working, not lost', async () => {
    const { b, file } = setup()
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: b.now, holds: [file] }]
    await b.scan()
    b.lsofFails = true
    await b.scan(3)
    expect(b.view()['p1']![0]!.state).toBe('working')
  })

  it('without the process table: working until thirty minutes of silence, then LOST CONTACT', async () => {
    const { b, file } = setup()
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('working')
    b.now += 31 * MIN
    b.age(file, 31 * MIN)
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('lost-contact')
  })
})

describe('A3: a record in an older date folder that is still being written', () => {
  it('is followed through the writer that holds it, and owned by that writer’s pane', async () => {
    const ID = '01a20000-0000-7000-8000-00000000000a'
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 4 * DAY
    const file = b.rollout(ID, t, [meta(ID, '/elsewhere/repo', t), started('turn-1', t + 1), asked('Title: Placeholder old folder', 'turn-1', t + 2), complete('turn-1', t + HOUR, 'Old.')])
    await b.scan()
    expect(b.view()).toEqual({})
    // Resumed today from a script the pane runs: its writer runs under the pane.
    b.append(file, [started('turn-2', b.now)])
    b.procs = [
      { pid: 200, ppid: 100, command: '/bin/zsh -c ./review.sh', birth: b.now },
      { pid: 300, ppid: 200, command: `codex exec resume ${ID}`, birth: b.now, holds: [file] },
    ]
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.state, j.route])).toEqual([[ID, 'working', 'process']])
  })
})

describe('B1: two panes on one folder', () => {
  const ID = '01a26100-0000-7000-8000-000000000001'
  const panes = [
    { id: 'p1', slot: 1, cwd: SITE, sessionId: S1 },
    { id: 'p2', slot: 2, cwd: SITE, sessionId: S2 },
  ]
  const job = (b: Board) => {
    const t = b.now - 10 * MIN
    b.rollout(ID, t, [meta(ID, SITE, t), started('t', t + 1), asked('Title: Placeholder shared folder', 't', t + 2), complete('t', t + MIN, 'Done.')])
    return t
  }

  it('the pane whose Bash call ran it owns it', async () => {
    const b = board(panes)
    const t = job(b)
    b.say('p2', [bash('toolu_p2', t - 3000, 'codex exec "Title: Placeholder shared folder"')])
    await b.scan()
    expect(b.view()['p2']!.map((j) => [j.id, j.route])).toEqual([[ID, 'launch']])
    expect(b.view()['p1']).toBeUndefined()
  })

  it('both launched then: OWNER UNKNOWN, naming both, counted for neither', async () => {
    const b = board(panes)
    const t = job(b)
    b.say('p1', [bash('toolu_p1', t - 2000, 'codex exec "Title: A"')])
    b.say('p2', [bash('toolu_p2', t - 3000, 'codex exec "Title: B"')])
    await b.scan()
    expect(b.view()['p1']).toBeUndefined()
    expect(b.view()['p2']).toBeUndefined()
    const [row] = b.view()[ORPHAN_UNKNOWN]!
    expect(row).toMatchObject({ id: ID, owner: { state: 'unknown', label: 'P1 SITE or P2 SITE' } })
    expect(b.snap().totals).toEqual({})
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    expect(ui.questOrphanCamps!(ORPHAN_UNKNOWN)[0]!.mercs[0]).toMatchObject({ state: 'left', owner: { state: 'unknown' } })
    // CLEAR in that window sweeps it.
    b.ipc().get('harnes:hiredClear')!({}, [ORPHAN_UNKNOWN], (b.view()[ORPHAN_UNKNOWN] ?? []).map((j) => ({ pane: ORPHAN_UNKNOWN, id: j.id, attempt: j.attempt ?? null })))
    expect(b.view()[ORPHAN_UNKNOWN]).toBeUndefined()
  })

  it('no launch anywhere: off the board, whatever the folder says', async () => {
    const b = board(panes)
    job(b)
    await b.scan(2)
    expect(b.view()).toEqual({})
    expect(b.f.claims!(ID)).toBe(false)
  })

  it('pure: a folder that names a variable is not a folder named; the pane folder still fits', () => {
    const t = 1_000_000
    const launches = new Map([['p1', [{ toolUseId: 'x', at: t - 1000, command: 'cd /p/site/og && codex exec -C "$OUT" -o "$OUT/a.md" "Title: x"', task: null }]]])
    expect(attribute({ id: 'j', cwd: '/p/site/og', startedAt: t }, [{ id: 'p1', sessionId: null, cwd: '/p/site', lastPromptAt: null }], { launches })).toMatchObject({ paneId: 'p1', route: 'launch' })
  })
})

describe('A5: CODEX N IN ALL', () => {
  it('counts every proven job of the session, past the 24-hour list, RECORDED until the history is read, and keeps it through CLEAR and a restore', async () => {
    const b = board([{ id: 'p24', slot: 24, cwd: SITE, sessionId: S1 }])
    const launches: string[] = []
    // 29 jobs today, one two days ago in an older folder: 30.
    for (let i = 0; i < 30; i++) {
      const id = `01a2${String(i).padStart(4, '0')}-0000-7000-8000-000000000000`
      const t = i === 0 ? b.now - 2 * DAY : b.now - (60 - i) * MIN
      b.rollout(id, t, [meta(id, SITE, t), started(`t${i}`, t + 1), asked(`Title: Placeholder job ${i}`, `t${i}`, t + 2), complete(`t${i}`, t + 30_000, 'Done.')])
      launches.push(bash(`toolu_${i}`, t - 1000, `codex exec "Title: Placeholder job ${i}"`))
    }
    b.say('p24', launches)
    // Before any read: nothing to say.
    expect(b.snap().totals).toEqual({})
    await b.scan()
    expect(b.view()['p24']).toHaveLength(29)
    expect(b.snap().totals['p24']).toEqual({ count: 30, complete: true })
    // The legend draws it.
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    expect(ui.questCamps!('p24').find((c) => c.key === 'hired')!.total).toEqual({ count: 30, complete: true })
    // CLEAR does not take from the count.
    b.ipc().get('harnes:hiredClear')!({}, ['p24'], (b.view()['p24'] ?? []).map((j) => ({ pane: 'p24', id: j.id, attempt: j.attempt ?? null })))
    expect(b.view()['p24']).toBeUndefined()
    expect(b.snap().totals['p24']).toEqual({ count: 30, complete: true })
    // A restore keeps it before anything is read again.
    b.restart()
    expect(b.snap().totals['p24']).toEqual({ count: 30, complete: true })
    await b.scan()
    expect(b.snap().totals['p24']!.count).toBe(30)
  })

  it('RECORDED while an older part of the transcript is still to be read', async () => {
    const b = board([{ id: 'p8', slot: 8, cwd: SITE, sessionId: S1 }])
    const id = '01a20008-0000-7000-8000-000000000000'
    const t = b.now - 20 * MIN
    b.rollout(id, t, [meta(id, SITE, t), started('t', t + 1), complete('t', t + 1000, 'Done.')])
    // The launch, then 5MB of other work: the first look reads only the newest 4MB.
    const filler = Array.from({ length: 60 }, (_, i) => L({ type: 'user', timestamp: new Date(t + i).toISOString(), message: { content: 'z'.repeat(90_000) } }))
    b.say('p8', [bash('toolu_8', t - 1000, 'codex exec "Title: x"'), ...filler])
    // Budget so small the look back cannot finish in one scan.
    b.deps.limits = { tailFirst: 1024 * 1024, backfill: 1024 * 1024 }
    await b.f.scanNow()
    const first = b.snap().totals['p8']
    // Either not yet proved, or proved but not yet IN ALL: never a complete count from a partial read.
    if (first) expect(first.complete).toBe(false)
    await b.scan(6)
    expect(b.snap().totals['p8']).toEqual({ count: 1, complete: true })
  })

  it('pure: generations add up; a generation never counted keeps it RECORDED', () => {
    expect(paneTotal({ 'p|0': { ids: ['a', 'b'], complete: true }, 'p|1': { ids: ['b', 'c'], complete: true } }, 'p', 1)).toEqual({ count: 3, complete: true })
    expect(paneTotal({ 'p|1': { ids: ['c'], complete: true } }, 'p', 1)).toEqual({ count: 1, complete: false })
  })
})

describe('A6: Claude background jobs', () => {
  const P23 = 'c11d2c18-a845-4adb-b642-30b78c9c0794'
  const AFF = '/Users/me/projects-fern/fern-birdhouse'
  const OG = `${AFF}/portal-design/fern-edition/og`
  const jobState = (id: string, over: Record<string, unknown>) =>
    JSON.stringify({
      state: 'working', detail: 'placeholder', intent: 'placeholder intent', name: 'Placeholder job',
      respawnFlags: ['--plugin-dir', `/Users/me/.harnes/summon-link/${P23}`, '--model', 'opus'],
      sessionId: `${id}-5f29-4505-8dbf-ddadd673af91`, cwd: AFF, createdAt: '2026-12-11T00:53:31.843Z', updatedAt: '2026-12-11T07:46:03.019Z',
      ...over,
    })

  it('the job is the pane’s by its harNES link; Codex jobs its helper started are listed under the pane', async () => {
    const b = board([{ id: P23, slot: 23, cwd: AFF, sessionId: S1, pid: 100 }])
    const jobTranscript = path.join(b.claude, 'projects', '-Users-me-projects-fern-fern-birdhouse', '069a4d89-4346-4e1e-8af0-6e46ec257aff.jsonl')
    const helper = path.join(jobTranscript.replace(/\.jsonl$/, ''), 'subagents', 'agent-a47489f68e017ba97.jsonl')
    const jobDir = path.join(b.claude, 'jobs', '069a4d89')
    fs.mkdirSync(jobDir, { recursive: true })
    fs.writeFileSync(path.join(jobDir, 'state.json'), jobState('069a4d89', { state: 'blocked', needs: 'placeholder question', linkScanPath: jobTranscript, firstTerminalAt: '2026-12-11T00:58:53.844Z' }))
    const A = '01a2640a-c7ac-740c-96f0-397b4d76e271'
    const B2 = '01a2640d-cb65-722b-9294-2abfb48cfc50'
    const ta = b.now - 40 * MIN
    const tb = b.now - 37 * MIN
    b.write(jobTranscript, [L({ type: 'user', timestamp: new Date(ta - HOUR).toISOString(), message: { content: 'placeholder' } })])
    b.write(helper, [
      bash('toolu_011l', ta - 300, `cd ${OG} && codex exec -s workspace-write -C "$OUT" -o "$OUT/og-v1.md" "Title: Placeholder OG pass one"`),
      bashResult('toolu_011l', ta - 290, { task: 'bf5y5xtae', outPath: '/private/tmp/claude-501/x/tasks/bf5y5xtae.output' }),
      bash('toolu_01OC', tb - 8000, `cd ${OG} && sed -i '' 's/a/b/' x.js && codex exec -C "$OUT" -o "$OUT/og.md" "Title: Placeholder OG pass two"`),
      bashResult('toolu_01OC', tb - 7990, { task: 'b7pa9xirp' }),
    ])
    b.rollout(A, ta, [meta(A, OG, ta), started('ta', ta + 1), asked('Title: Placeholder OG pass one', 'ta', ta + 2), complete('ta', ta + 2 * MIN, 'One.')])
    b.rollout(B2, tb, [meta(B2, OG, tb), started('tb', tb + 1), asked('Title: Placeholder OG pass two', 'tb', tb + 2), complete('tb', tb + 2 * MIN, 'Two.')])
    await b.scan(2)
    const rows = b.view()[P23]!
    const claude = rows.find((j) => j.agent === 'claude')!
    expect(claude).toMatchObject({ id: 'claude-job:069a4d89', state: 'needs-input', route: 'link' })
    expect(rows.filter((j) => j.agent !== 'claude').map((j) => [j.id, j.state, j.route]).sort()).toEqual([[A, 'done', 'launch'], [B2, 'done', 'launch']])
    const persisted = b.f.persist!() as { records: Array<{ nativeId: string; parentKey: string | null; ownerProof: string }> }
    expect(persisted.records.find((r) => r.nativeId === A)).toMatchObject({ parentKey: 'claude-job:069a4d89', ownerProof: 'launch-id' })
    // NEEDS INPUT: in NEEDS ATTENTION, not at work.
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!(P23).find((c) => c.key === 'hired-claude')!
    expect(camp.word!(camp.mercs[0]!)).toBe('NEEDS INPUT')
    expect(camp.stalled!(camp.mercs[0]!)).toBe(true)
    expect(mercWork(b.f.workLists!(P23)).out).toBe(0)
  })

  it('fee58c23: a recorded stop is STOPPED, never DONE; a job with no harNES link and no live process stays off the board', async () => {
    const b = board([{ id: P23, slot: 23, cwd: AFF, sessionId: S1 }])
    for (const [id, over] of [
      ['fee58c23', { state: 'stopped', updatedAt: new Date(b.now - HOUR).toISOString(), lastTerminalAt: new Date(b.now - HOUR).toISOString() }],
      ['55fe4627', { state: 'done', respawnFlags: [], updatedAt: new Date(b.now - HOUR).toISOString() }],
    ] as const) {
      fs.mkdirSync(path.join(b.claude, 'jobs', id), { recursive: true })
      fs.writeFileSync(path.join(b.claude, 'jobs', id, 'state.json'), jobState(id, over))
    }
    await b.scan()
    const rows = b.view()[P23]!
    expect(rows.map((j) => [j.id, j.state])).toEqual([['claude-job:fee58c23', 'stopped']])
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!(P23).find((c) => c.key === 'hired-claude')!
    // Its own state file proves the stop: a proved stop, never a session that ended.
    expect(camp.mercs[0]).toMatchObject({ state: 'left', outcome: { state: 'stopped' } })
    expect(camp.mercs[0]!.stopped).toBeUndefined()
    const saved = (b.f.persist!() as { records: Array<{ nativeId: string; cause: string | null }> }).records.find((r) => r.nativeId === 'claude-job:fee58c23')!
    expect(isRecordedStop(saved.cause)).toBe(true)
  })

  it('its live process is joined by job id and birth: a reused pid is not it', async () => {
    const b = board([{ id: P23, slot: 23, cwd: AFF, sessionId: S1, pid: 100 }])
    fs.mkdirSync(path.join(b.claude, 'jobs', '7178d1da'), { recursive: true })
    fs.writeFileSync(path.join(b.claude, 'jobs', '7178d1da', 'state.json'), jobState('7178d1da', { state: 'working', updatedAt: new Date(b.now - 2 * HOUR).toISOString() }))
    fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
    const birth = Date.parse('Fri Dec 11 16:14:38 2026')
    fs.writeFileSync(path.join(b.claude, 'sessions', '777.json'), L({ pid: 777, kind: 'bg', jobId: '7178d1da', status: 'busy', procStart: 'Fri Dec 11 16:14:38 2026' }))
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth: birth + 60_000 }]
    await b.scan()
    // Written as working two hours ago, its pid now someone else's: not at work, and never seen at work.
    expect(b.view()[P23]![0]).toMatchObject({ state: 'outcome-unknown' })
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth }]
    await b.scan()
    expect(b.view()[P23]![0]).toMatchObject({ state: 'working' })
    // It goes with no end written: LOST CONTACT now that it was seen at work.
    b.procs = []
    await b.scan()
    // One look without its process is not enough (core/liveness): a second, a scan on, must agree.
    expect(b.view()[P23]![0]).toMatchObject({ state: 'working' })
    await b.scan()
    expect(b.view()[P23]![0]).toMatchObject({ state: 'lost-contact' })
  })
})

describe('B2: runs that leave no record', () => {
  const eph = (pid: number, birth: number, out: string | null) => ({
    pid, ppid: 100, birth, command: `node /opt/homebrew/bin/codex exec --ephemeral -s read-only${out ? ` -o ${out}` : ''} -`,
  })

  it('are known by pid and birth: a reused pid is a new run; ENDED with its answer file, OUTCOME UNKNOWN without, never DONE', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const out = path.join(b.root, 'answer.md')
    b.procs = [eph(500, b.now, out)]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    fs.writeFileSync(out, 'Placeholder answer.')
    b.procs = []
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.state, j.answer])).toEqual([['ended-unknown', 'Placeholder answer.']])
    // The same pid, born again, writing nothing.
    b.procs = [eph(500, b.now, null)]
    await b.scan()
    const rows = b.view()['p1']!
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map((j) => j.id)).size).toBe(2)
    b.procs = []
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state).sort()).toEqual(['ended-unknown', 'outcome-unknown'])
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!('p1').find((c) => c.key === 'hired')!
    expect(camp.mercs.map((m) => camp.word!(m) ?? m.uncertain?.state).sort()).toEqual(['ENDED', 'outcome-unknown'])
  })

  it('claims its wrapper shell during the run and after it, so the two are one row with the job\'s state', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.procs = [{ ...eph(501, b.now, null), stdout: '/private/tmp/claude-501/x/tasks/b12345678.output' }]
    await b.scan()
    expect(b.f.claims!('b12345678')).toBe(true)
    b.procs = []
    await b.scan()
    expect(b.f.claims!('b12345678')).toBe(true)
    // Something else entirely is not claimed.
    expect(b.f.claims!('b99999999')).toBe(false)
  })

  it('a run seen at work before a restart and gone after it is OUTCOME UNKNOWN, not DONE', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.procs = [eph(502, b.now, null)]
    await b.scan()
    b.restart()
    b.procs = []
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
  })
})

describe('restore and eject', () => {
  it('a known record is followed from its checkpoint after a restart, and a closed pane’s open work and uncollected endings are DETACHED', async () => {
    const ID = '01a26200-0000-7000-8000-000000000001'
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 5 * MIN
    const file = b.rollout(ID, t, [meta(ID, SITE, t), started('t', t + 1), asked('Title: Placeholder restore', 't', t + 2)])
    b.say('p1', [bash('toolu_r', t - 1000, 'codex exec "Title: Placeholder restore"')])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: b.now, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']![0]!.state).toBe('working')
    const checked = b.now - 10_000
    b.restart()
    // Held until read again, and still shown: as the records last said, with when that was checked.
    expect(b.view()['p1']!.map((j) => [j.state, j.checkedAt])).toEqual([['working', checked]])
    // Not counted as proved running for the quit: named as one that may still be.
    expect(b.f.quitReasons!()).toEqual([quitWarning(0, [], 1, ['P1 SITE'])])
    b.append(file, [complete('t', b.now, 'Restored answer.')])
    await b.scan()
    expect(b.view()['p1']![0]).toMatchObject({ state: 'done', answer: 'Restored answer.' })
    // A second job at work, then its pane is ejected: DETACHED, with whose it was.
    const ID2 = '01a26200-0000-7000-8000-000000000002'
    const t2 = b.now - MIN
    const file2 = b.rollout(ID2, t2, [meta(ID2, SITE, t2), started('t', t2 + 1)])
    b.say('p1', [bash('toolu_r2', t2 - 1000, 'codex exec "Title: two"')])
    b.procs = [{ pid: 301, ppid: 100, command: 'codex exec x', birth: b.now, holds: [file2] }]
    await b.scan()
    b.eject('p1', 'P1 SITE')
    // 2026-12-21: the finished job nobody collected (its answer never reached its launcher, a minute old) goes
    // DETACHED too, so closing the pane cannot drop it; filed a day past its end.
    expect(b.view()[ORPHAN_DETACHED]!.map((j) => [j.id, { state: j.owner?.state, label: j.owner?.label }]).sort()).toEqual([[ID, { state: 'detached', label: 'P1 SITE' }], [ID2, { state: 'detached', label: 'P1 SITE' }]])
  })
})

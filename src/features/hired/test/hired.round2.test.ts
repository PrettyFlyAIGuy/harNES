/**
 * ROUND 2 OF THE QUEST ACCURACY WORK, hired jobs (review findings 3, 4, 6, 7
 * and 8, the checker's Codex totals, and a live recording's double
 * count). Real cases are rebuilt with placeholder text; ids, times and
 * folders are kept where they are the point.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { ORPHAN_UNKNOWN, newRecord } from '@core/quests'
import { absorbLaunch, attribute, launchDirOf, newLaunchBook, stripHeredocs, type CodexLaunch } from '../core'
import { absorbRollout, newRolloutFacts, quitStop } from '../rollout'
import { writableRollouts } from '../files'
import { readClaudeJob } from '../claudeJobs'
import { scratchIdOf } from '../main'
import { Board, L, bash, bashResult, complete, meta, started, asked } from './harness'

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
const HOME = '/Users/me'
const SITE = `${HOME}/projects/site`
const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
const launch = (id: string, at: number, command: string, extra: Partial<CodexLaunch> = {}): CodexLaunch => ({ toolUseId: id, at, command, task: null, ...extra })

describe('finding 4: an owner needs proof, and conflicting proofs are OWNER UNKNOWN', () => {
  const T = Date.parse('2026-12-11T06:49:55.329Z')
  const A = { id: 'a', sessionId: S1, cwd: `${HOME}/projects/a`, lastPromptAt: null }
  const B = { id: 'b', sessionId: S2, cwd: `${HOME}/projects/b`, lastPromptAt: null }

  it('a lone launch whose folder is not known, for a job outside the pane, is timing only: OWNER UNKNOWN with that pane', () => {
    const job = { id: 'job-1', cwd: '/elsewhere/x', startedAt: T }
    const launches = new Map([['a', [launch('t1', T - 2000, 'cd "$DIR" && codex exec hi')]]])
    expect(attribute(job, [A, B], { launches, home: HOME })).toEqual({ ambiguous: true, candidates: ['a'] })
  })

  it('a job in two panes\' folders (a transcript that stated the other session\'s scratchpad) is not proof for either', () => {
    const n = scratchIdOf(S1)
    const job = { id: 'job-2', cwd: `/private/tmp/claude-501/s/${n}/scratchpad/x`, startedAt: T }
    expect(attribute(job, [{ ...A, scratchIds: [n] }, { ...B, scratchIds: [n] }], {})).toEqual({ ambiguous: true, candidates: ['a', 'b'], strength: 3 })
    // One pane's own: its.
    expect(attribute(job, [{ ...A, scratchIds: [n] }, B], {})).toMatchObject({ paneId: 'a', route: 'scratch' })
  })

  it('a launch printed by two panes names neither', () => {
    const job = { id: '01a26000-0000-7000-8000-00000000000a', cwd: '/x', startedAt: T }
    const printed = (id: string) => [launch(id, T - 1000, 'codex exec hi', { sessions: [job.id] })]
    expect(attribute(job, [A, B], { launches: new Map([['a', printed('t1')], ['b', printed('t2')]]) })).toEqual({ ambiguous: true, candidates: ['a', 'b'], strength: 3 })
  })

  it('only a writable descriptor makes a writer: a reader of the record is not one', () => {
    const lines = ['p300', 'f12', 'aw', 'n/r/rollout-1.jsonl', 'f13', 'ar', 'n/r/rollout-2.jsonl', 'p301', 'f4', 'ar', 'n/r/rollout-1.jsonl', 'p302', 'f9', 'au', 'n/r/rollout-3.jsonl']
    expect(writableRollouts(lines)).toEqual(new Map([[300, ['/r/rollout-1.jsonl']], [302, ['/r/rollout-3.jsonl']]]))
  })

  it('in main: two proofs of equal strength for the same turn are a conflict; the pane credited first loses it from its count', async () => {
    const ID = '01a26100-0000-7000-8000-000000000001'
    const n = scratchIdOf(S2)
    const b0 = board([{ id: 'pa', slot: 1, cwd: A.cwd, sessionId: S1, pid: 100 }, { id: 'pb', slot: 2, cwd: B.cwd, sessionId: S2, pid: 200 }])
    const t = b0.now - 10 * MIN
    // Saved: credited to pa by an output, counted there, on turn t1.
    const saved = newRecord('hired', ID, {
      attemptId: 'turn:t1', paneId: 'pa', ownerProof: 'output', state: 'done', generation: 0, startedAt: t, endedAt: t + MIN,
      extra: { agent: 'codex', route: 'output', file: '' },
    })
    const b = board([{ id: 'pa', slot: 1, cwd: A.cwd, sessionId: S1, pid: 100 }, { id: 'pb', slot: 2, cwd: B.cwd, sessionId: S2, pid: 200 }], {
      saved: { records: [saved], tally: { 'pa|0': { ids: [ID], complete: false } } },
    })
    // The record says it ran in pb's own scratchpad: as strong as the output.
    b.rollout(ID, t, [meta(ID, `/private/tmp/claude-501/s/${n}/scratchpad/job`, t), started('t1', t + 1), asked('Title: Placeholder', 't1', t + 2), complete('t1', t + MIN, 'Done.')])
    await b.scan(2)
    expect(b.view()['pa']).toBeUndefined()
    expect(b.view()['pb']).toBeUndefined()
    expect(b.view()[ORPHAN_UNKNOWN]!.map((j) => j.id)).toEqual([ID])
    const p = b.f.persist!() as { tally: Record<string, { ids: string[] }> }
    expect(p.tally['pa|0']!.ids).not.toContain(ID)
    // Stays OWNER UNKNOWN on later looks: an equal proof does not take it back.
    await b.scan(2)
    expect(b.view()[ORPHAN_UNKNOWN]!.map((j) => j.id)).toEqual([ID])
  })

  it('in main: a new turn run by another pane is that pane\'s from then; the first pane keeps it in its count', async () => {
    const ID = '01a26100-0000-7000-8000-000000000002'
    const specs = [{ id: 'pa', slot: 1, cwd: A.cwd, sessionId: S1, pid: 100 }, { id: 'pb', slot: 2, cwd: B.cwd, sessionId: S2, pid: 200 }]
    const b = board(specs)
    const t = b.now - 30 * MIN
    const file = b.rollout(ID, t, [meta(ID, `${A.cwd}/w`, t), started('t1', t + 1), asked('Title: Placeholder', 't1', t + 2), complete('t1', t + MIN, 'First.')])
    // pa's own launch printed the session: the strongest proof, for turn t1.
    b.say('pa', [bash('toolu_pa', t - 1000, `cd ${A.cwd}/w && codex exec hi`, false), bashResult('toolu_pa', t + MIN, { printed: `session id: ${ID}\nFirst.` })])
    await b.scan()
    expect(b.view()['pa']!.map((j) => [j.id, j.route])).toEqual([[ID, 'output']])
    // pb resumes it: a new turn, its writer under pb (a weaker proof than pa's, but for the turn now running).
    b.append(file, [started('t2', b.now)])
    b.procs = [{ pid: 900, ppid: 200, command: `codex exec resume ${ID}`, birth: b.now, holds: [file] }]
    await b.scan()
    expect(b.view()['pb']!.map((j) => [j.id, j.state])).toEqual([[ID, 'working']])
    expect(b.view()['pa']).toBeUndefined()
    expect(b.snap().totals['pa']!.count).toBe(1)
    expect(b.snap().totals['pb']!.count).toBe(1)
  })
})

describe('a session one pane started and another resumed by id, read from history', () => {
  it('the resumer owns the turn now; both count it', async () => {
    const ID = '01a26100-0000-7000-8000-000000000003'
    const b = board([{ id: 'pa', slot: 1, cwd: `${HOME}/projects/a`, sessionId: S1, pid: 100 }, { id: 'pb', slot: 2, cwd: `${HOME}/projects/b`, sessionId: S2, pid: 200 }])
    const t = b.now - 60 * MIN
    const t2 = b.now - 20 * MIN
    b.say('pa', [bash('toolu_a', t - 1000, `cd ${HOME}/projects/a/w && codex exec hi`)])
    b.say('pb', [bash('toolu_b', t2 - 2000, `codex exec resume ${ID} "and now this"`)])
    b.rollout(ID, t, [meta(ID, `${HOME}/projects/a/w`, t), started('t1', t + 1), complete('t1', t + MIN, 'First.'), started('t2', t2), complete('t2', t2 + MIN, 'Second.')])
    await b.scan(3)
    expect(b.view()['pb']!.map((j) => [j.id, j.state, j.answer])).toEqual([[ID, 'done', 'Second.']])
    expect(b.view()['pa']).toBeUndefined()
    expect(b.snap().totals['pa']).toEqual({ count: 1, complete: true })
    expect(b.snap().totals['pb']).toEqual({ count: 1, complete: true })
  })
})

describe('the launching Bash call, read as the shell runs it', () => {
  it('relative folders are resolved from the pane but not sure; $PWD and variables set in the command are known', () => {
    expect(launchDirOf('cd ../sib && codex exec hi', '/p/a', HOME)).toEqual({ dir: '/p/sib', sure: false })
    expect(launchDirOf('cd /p/og && codex exec -C "$PWD" -o "$PWD/x.md" hi', '/p/a', HOME)).toEqual({ dir: '/p/og', sure: true })
    // Seen live: S and R set in the command itself.
    const cmd = 'S=/Users/me/projects-a/hazelwood-orchard; R=$S; cd "$S" && codex exec -C $R/v1-maple -o out.md hi'
    expect(launchDirOf(cmd, '/Users/me/projects-a/hazelwood', HOME)).toEqual({ dir: '/Users/me/projects-a/hazelwood-orchard/v1-maple', sure: true })
    // Set from a substitution: not knowable.
    expect(launchDirOf('D=$(mktemp -d); cd "$D" && codex exec hi', '/p/a', HOME)).toBeNull()
  })

  it('a heredoc that only mentions codex exec is not a launch; the script it writes is, when a later call runs it', () => {
    const write = `cd ~/projects-fern/status.fern.example && cat > scripts/critique.sh <<'EOF'\n#!/bin/sh\nDIR="$(cd "$(dirname "$0")/.." && pwd)"\ncd "$DIR"\ncodex exec -s read-only -o out.md "$(cat prompt.md)" < /dev/null > log 2>&1\nEOF\nchmod +x scripts/critique.sh`
    expect(stripHeredocs(write).written).toEqual([{ file: 'scripts/critique.sh', body: expect.stringContaining('codex exec') }])
    const book = newLaunchBook()
    const at = (s: number) => new Date(Date.parse('2026-12-08T20:00:00Z') + s * 1000).toISOString()
    const call = (id: string, t: number, command: string) => L({ type: 'assistant', timestamp: at(t), message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } })
    absorbLaunch(book, call('toolu_w', 0, write))
    expect(book.launches).toEqual([])
    expect(book.scripts).toEqual([{ name: 'critique.sh', codex: 1 }])
    absorbLaunch(book, call('toolu_cat', 5, 'cat scripts/critique.sh'))
    absorbLaunch(book, call('toolu_r1', 10, 'cd ~/projects-fern/status.fern.example && ./scripts/critique.sh 1'))
    expect(book.launches.map((l) => [l.toolUseId, l.script])).toEqual([['toolu_r1', 'critique.sh']])
    const l = book.launches[0]!
    expect(launchDirOf(l.command, '/Users/me/projects-fern/fern-website', HOME, l.script)).toEqual({ dir: '/Users/me/projects-fern/status.fern.example', sure: false })
    const job = { id: 'job-s', cwd: '/Users/me/projects-fern/status.fern.example', startedAt: l.at + 3000 }
    const P10 = { id: 'p10', sessionId: S1, cwd: '/Users/me/projects-fern/fern-website', lastPromptAt: null }
    expect(attribute(job, [P10], { launches: new Map([['p10', book.launches]]), home: HOME })).toMatchObject({ paneId: 'p10', route: 'launch' })
  })

  it('a launch naming the very folder may be minutes early under load; any other fit in the window wins over it', () => {
    const T = Date.parse('2026-12-10T16:03:36Z')
    const P8 = { id: 'p8', sessionId: S1, cwd: `${HOME}/projects-a/moonstone`, lastPromptAt: null }
    const dir = `${HOME}/projects-a/otter/den/.codex-jobs/poster-review`
    const early = launch('t-early', T - 98_000, `cd ~/projects-a/otter/den/.codex-jobs/poster-review && codex exec -o result.md hi`)
    const job = { id: 'job-p', cwd: dir, startedAt: T }
    expect(attribute(job, [P8], { launches: new Map([['p8', [early]]]), home: HOME })).toMatchObject({ paneId: 'p8', route: 'launch', launch: 't-early' })
    // Not a folder it names for sure: too early to be anything.
    const vague = launch('t-vague', T - 98_000, 'codex exec -o result.md hi')
    expect(attribute(job, [P8], { launches: new Map([['p8', [vague]]]), home: HOME })).toBeNull()
  })
})

describe('a job in an older date folder, its launch 62 s before it', () => {
  it('the history walk follows it and counts it', async () => {
    const ID = '01a25b93-78ab-7b9b-a199-c4840918ba30'
    const b = board([{ id: 'p8', slot: 8, cwd: `${HOME}/projects-a/moonstone`, sessionId: S1, pid: 800 }])
    const t = b.now - 2 * 24 * 3_600_000
    b.say('p8', [bash('toolu_slow', t - 62_000, 'git commit -qm "x"; cd ~/projects-a/otter/den && codex exec -o .codex-jobs/r.md hi')])
    b.rollout(ID, t, [meta(ID, `${HOME}/projects-a/otter/den`, t), started('t1', t + 1), complete('t1', t + MIN, 'Done.')])
    await b.scan(3)
    expect(b.snap().totals['p8']).toEqual({ count: 1, complete: true })
  })
})

describe('a job launched by a Claude job, in that job\'s own folder', () => {
  it('the job\'s transcript is beside the folder linkScanPath names', () => {
    const j = readClaudeJob('069a4d89', L({ state: 'blocked', linkScanPath: '/c/projects/-p/069a4d89-4346-4e1e-8af0-6e46ec257aff' }))
    expect(j!.transcript).toBe('/c/projects/-p/069a4d89-4346-4e1e-8af0-6e46ec257aff.jsonl')
  })

  it('in main: owned by the pane its Claude job is linked to, through the job\'s folder; another pane\'s launch 11 s after it began is not its', async () => {
    const ID = '01a263dd-fe27-70fd-a97e-29dc98fabd43'
    const P23 = 'c11d2c18-a845-4adb-b642-30b78c9c0794'
    const P8 = 'dac2d6e2-e978-41b1-a62c-6f7cc87f04c8'
    const JOBSESS = '069a4d89-4346-4e1e-8af0-6e46ec257aff'
    const b = board([
      { id: P23, slot: 23, cwd: `${HOME}/projects-fern/fern-birdhouse`, sessionId: P23, pid: 2300 },
      { id: P8, slot: 8, cwd: `${HOME}/projects-a/moonstone`, sessionId: P8, pid: 800 },
    ])
    const t = Date.parse('2026-12-11T06:49:55.329Z')
    b.now = t + 30 * MIN
    // The Claude job, linked to the pane, its transcript beside the folder its state names.
    const jobTranscript = path.join(b.claude, 'projects', '-p-fern-birdhouse', `${JOBSESS}.jsonl`)
    b.write(jobTranscript, [
      bash('toolu_ee', t - 970, 'codex exec -s read-only --skip-git-repo-check -C . -o codex-verdict.md "$(cat codex-prompt.md)"', false),
      bashResult('toolu_ee', t + 15_000, { printed: 'exit 0\nPlaceholder verdict.' }),
    ])
    fs.mkdirSync(path.join(b.claude, 'jobs', '069a4d89'), { recursive: true })
    fs.writeFileSync(path.join(b.claude, 'jobs', '069a4d89', 'state.json'), L({
      state: 'blocked', name: 'Placeholder job', sessionId: JOBSESS, cwd: `${HOME}/projects-fern/fern-birdhouse`,
      linkScanPath: jobTranscript.replace(/\.jsonl$/, ''), respawnFlags: ['--plugin-dir', `/h/.harnes/summon-link/${P23}`],
      createdAt: new Date(t - 6 * 3_600_000).toISOString(), updatedAt: new Date(t + 60_000).toISOString(),
    }))
    b.say(P8, [bash('toolu_p8', t + 10_853, 'cd ~/projects-a/otter && codex exec -o result4.md hi')])
    b.rollout(ID, t, [meta(ID, path.join(b.claude, 'jobs', '069a4d89', 'tmp'), t), started('t1', t + 1), asked('Title: Placeholder judge', 't1', t + 2), complete('t1', t + 14_000, 'Placeholder verdict.')])
    await b.scan(3)
    expect(b.view()[P23]!.filter((j) => j.agent !== 'claude').map((j) => [j.id, j.route])).toEqual([[ID, 'scratch']])
    expect(b.view()[P8]).toBeUndefined()
  })
})

describe('finding 6: an incomplete read is retried, never taken as none', () => {
  it('a record first seen before its header line is whole is found once it is (and the count waits)', async () => {
    const ID = '01a26200-0000-7000-8000-000000000001'
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 2 * MIN
    const n = scratchIdOf(S1)
    const whole = meta(ID, `/private/tmp/claude-501/s/${n}/scratchpad/j`, t)
    const file = b.rollout(ID, t, [])
    fs.writeFileSync(file, whole.slice(0, 200))
    await b.scan()
    expect(b.view()['p1']).toBeUndefined()
    expect(b.snap().totals['p1']?.complete ?? false).toBe(false)
    fs.writeFileSync(file, `${whole}\n${started('t1', t + 1)}\n${complete('t1', t + MIN, 'Done.')}\n`)
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([[ID, 'done']])
  })

  it('a Codex date folder that cannot be listed is not covered: the count says RECORDED', async () => {
    const ID = '01a26200-0000-7000-8000-000000000002'
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 2 * MIN
    b.rollout(ID, t, [meta(ID, `/private/tmp/claude-501/s/${scratchIdOf(S1)}/scratchpad/j`, t), started('t1', t + 1), complete('t1', t + MIN, 'Done.')])
    await b.scan(3)
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: true })
    b.deps.records = async () => null
    await b.scan()
    expect(b.snap().totals['p1']).toEqual({ count: 1, complete: false })
  })

  it('Claude jobs: a jobs folder that cannot be listed keeps what was known; a saved LOST CONTACT with no folder is still listed', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    fs.mkdirSync(path.join(b.claude, 'jobs', 'job00001'), { recursive: true })
    fs.writeFileSync(path.join(b.claude, 'jobs', 'job00001', 'state.json'), L({
      state: 'blocked', name: 'Placeholder ask', respawnFlags: ['--plugin-dir', '/h/.harnes/summon-link/p1'],
      createdAt: new Date(b.now - MIN).toISOString(), updatedAt: new Date(b.now - MIN).toISOString(),
    }))
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([['claude-job:job00001', 'needs-input']])
    const real = b.deps.claudeJobs!
    b.deps.claudeJobs = async () => null
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => [j.id, j.state])).toEqual([['claude-job:job00001', 'needs-input']])
    b.deps.claudeJobs = real

    const lost = newRecord('hired', 'claude-job:gone0001', {
      paneId: 'p1', ownerProof: 'link', state: 'lost-contact', attemptId: 'lost:1', title: 'Placeholder lost job', generation: 0,
      lastObservedAt: b.now - 5 * MIN, endedAt: b.now - 5 * MIN, extra: { agent: 'claude', route: 'link', phase: 'working' },
    })
    const c = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }], { saved: { records: [lost] } })
    await c.scan(2)
    expect(c.view()['p1']!.map((j) => [j.id, j.state, j.task])).toEqual([['claude-job:gone0001', 'lost-contact', 'Placeholder lost job']])
  })
})

describe('finding 7: a replaced file is read again from nothing', () => {
  it('a record replaced by another of the same size: its facts are rebuilt', async () => {
    const ID = '01a26300-0000-7000-8000-000000000001'
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const t = b.now - 5 * MIN
    const cwd = `/private/tmp/claude-501/s/${scratchIdOf(S1)}/scratchpad/j`
    const file = b.rollout(ID, t, [meta(ID, cwd, t), started('t1', t + 1), complete('t1', t + MIN, 'AAAA')])
    await b.scan()
    expect(b.view()['p1']![0]).toMatchObject({ state: 'done', answer: 'AAAA' })
    const size = fs.statSync(file).size
    // Same bytes up to the answer, another answer of the same length, written to a new file and renamed over.
    const next = [meta(ID, cwd, t), started('t1', t + 1), complete('t1', t + MIN, 'BBBB')].map((l) => `${l}\n`).join('')
    expect(Buffer.byteLength(next)).toBe(size)
    fs.writeFileSync(`${file}.tmp`, next)
    fs.renameSync(`${file}.tmp`, file)
    await b.scan()
    expect(b.view()['p1']![0]).toMatchObject({ state: 'done', answer: 'BBBB' })
  })
})

describe('finding 8: missing process evidence is unknown, never an end', () => {
  it('an ephemeral run whose birth cannot be read this look is not ended while its pid is there', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const cmd = 'codex exec --ephemeral -o /tmp/none.md -'
    b.procs = [{ pid: 700, ppid: 100, command: cmd, birth: 7 }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    const real = b.deps.births!
    b.deps.births = async () => new Map()
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    b.deps.births = async () => null
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['working'])
    b.deps.births = real
    b.procs = []
    await b.scan()
    expect(b.view()['p1']!.map((j) => j.state)).toEqual(['outcome-unknown'])
  })

  it('a bg session with no recorded birth, or a birth not readable, does not prove the job lives', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    fs.mkdirSync(path.join(b.claude, 'jobs', 'job00003'), { recursive: true })
    fs.writeFileSync(path.join(b.claude, 'jobs', 'job00003', 'state.json'), L({
      state: 'working', respawnFlags: [], createdAt: new Date(b.now - 3 * 3_600_000).toISOString(), updatedAt: new Date(b.now - 3 * 3_600_000).toISOString(),
    }))
    fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
    fs.writeFileSync(path.join(b.claude, 'sessions', '83001.json'), L({ pid: 83001, kind: 'bg', jobId: 'job00003', status: 'busy' }))
    b.procs = [{ pid: 83001, ppid: 100, command: 'claude bg', birth: 5 }]
    await b.scan()
    // No birth in its session file: not tied to the pane by its process, nor taken to be working.
    expect(b.view()['p1']).toBeUndefined()
  })

  it('a named open turn is closed only by an end naming it', () => {
    const f = newRolloutFacts()
    absorbRollout(f, meta('j', '/x', 1))
    absorbRollout(f, started('t1', 2))
    absorbRollout(f, L({ timestamp: new Date(3).toISOString(), type: 'event_msg', payload: { type: 'task_complete', last_agent_message: 'no id' } }))
    expect(f.turn).toMatchObject({ id: 't1', outcome: 'open' })
    absorbRollout(f, complete('t1', 4, 'Named.'))
    expect(f.turn).toMatchObject({ id: 't1', outcome: 'done', answer: 'Named.' })
  })
})

describe('finding 3: harNES\'s quit is the cause only when its teardown signalled the writer', () => {
  it('quitStop needs the job listed as at work (this turn) and its writer among the teardown\'s processes, by pid and birth', () => {
    const prev = { state: 'working' as const, attemptId: 'turn:t1', endedAt: null }
    const K = 'hired||job-1'
    const covered = [{ key: K, attempt: 'turn:t1' }]
    const w = { pid: 5, birth: 100 }
    const td = (extra: object) => [{ at: 1_000_000, appStartedAt: 0, ...extra }]
    expect(quitStop('lost-contact', prev, 'turn:t1', 999_000, td({ covered, processes: [w] }), w, K)).toMatchObject({ at: 1_000_000 })
    expect(quitStop('lost-contact', prev, 'turn:t1', 999_000, td({ processes: [w] }), w, K)).toBeNull()
    expect(quitStop('lost-contact', prev, 'turn:t1', 999_000, td({ covered: [{ key: K, attempt: 'turn:t0' }], processes: [w] }), w, K)).toBeNull()
    expect(quitStop('lost-contact', prev, 'turn:t1', 999_000, td({ covered }), w, K)).toBeNull()
    expect(quitStop('lost-contact', prev, 'turn:t1', 999_000, td({ covered, processes: [{ pid: 5, birth: 99_000 }] }), w, K)).toBeNull()
    expect(quitStop('lost-contact', prev, 'turn:t1', 999_000, td({ covered, processes: [w] }), null, K)).toBeNull()
  })
})

describe('live recording: a Codex job and the background shell that runs it are one row', () => {
  it('tied by process ancestry: the codex writer descends from the shell whose output is the task\'s', async () => {
    const ID = '01a26672-f8fb-7730-a557-8629e298a98b'
    const b = board([{ id: 'p8', slot: 8, cwd: `${HOME}/projects-a/moonstone`, sessionId: S1, pid: 800 }])
    const t = b.now - MIN
    const file = b.rollout(ID, t, [meta(ID, `${HOME}/projects-a/otter/den/.codex-jobs/publishing-page`, t), started('t1', t + 1), asked('Title: Placeholder page', 't1', t + 2)])
    // No launch read (the shell's output had no `session id:`, 29 bytes); its writer runs under the shell.
    b.procs = [
      { pid: 810, ppid: 800, command: '/bin/zsh -c source snapshot.sh && eval cd "$D" && codex exec -o r.md hi', birth: t - 500, stdout: '/private/tmp/claude-501/-p-moonstone/s1/tasks/beaj1r2p5.output' },
      { pid: 811, ppid: 810, command: 'node /opt/homebrew/bin/codex exec -o r.md hi', birth: t, holds: [file], stdout: '/Users/me/projects-a/otter/den/.codex-jobs/publishing-page/codex.log' },
    ]
    await b.scan()
    expect(b.view()['p8']!.map((j) => [j.id, j.state, j.route])).toEqual([[ID, 'working', 'process']])
    expect(b.f.claims!('beaj1r2p5')).toBe(true)
    expect(b.f.claims!('bother001')).toBe(false)
  })
})

/** ONE NAME FOR A CLAUDE JOB'S RUN, from its start to its end: its state file, written every few seconds, is not a new run each time. */
import { claudeProcStart } from '../../../../test/helpers/lstart'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isCleared, isSeen, newRecord, type QuestRecord } from '@core/quests'
import { asMerc } from '../core'
import { questRowId } from '../../../renderer/components/QuestRail'
import { Board } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const fixture = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures/perm-question', f), 'utf8')
const KEY = 'claude-job:cj1'
let b: Board
let start = 0
afterEach(() => b.dispose())
const at = (ms: number) => new Date(start + ms).toISOString()
const put = (f: string, s: object) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)) }
const transcript = () => path.join(b.claude, 'projects', 'job.jsonl')
/** Its state file, written `ms` in. */
const state = (ms: number, o: object = {}) => {
  const s: Record<string, unknown> = { ...JSON.parse(fixture('state-after.json')), state: 'working', tempo: 'active', detail: `step ${ms}`, createdAt: at(0), updatedAt: at(ms), linkScanPath: transcript(), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }
  for (const k of ['lastTerminalAt', 'firstTerminalAt']) if (!(k in o)) delete s[k]
  put(path.join(b.claude, 'jobs', 'cj1', 'state.json'), s)
}
const over = (ms: number, phase = 'done', o: object = {}) => state(ms, { state: phase, tempo: 'idle', lastTerminalAt: at(ms), firstTerminalAt: at(ms), output: { result: `answer ${ms}` }, ...o })
const process = (status: string | null) => {
  const f = path.join(b.claude, 'sessions', '700.json')
  if (status === null) { fs.rmSync(f, { force: true }); b.procs = []; return }
  const birth = Math.floor(start / 1000) * 1000
  b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]
  put(f, { kind: 'bg', pid: 700, jobId: 'cj1', status, procStart: claudeProcStart(birth) })
}
const board = (saved?: unknown) => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }], { saved })
  start = b.now
  fs.mkdirSync(path.dirname(transcript()), { recursive: true })
  fs.writeFileSync(transcript(), JSON.stringify({ type: 'user', timestamp: at(0), message: { role: 'user', content: 'count' } }) + '\n')
  process('busy')
}
const look = async (n = 1) => { for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow() } }
const job = () => b.view()['p1']?.find((j) => j.id === KEY)
const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === KEY)!
const handler = (name: RegExp) => {
  const m = new Map<string, (...a: unknown[]) => unknown>()
  b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => m.set(k, f), on: () => {} } as never)
  return [...m].find(([k]) => name.test(k))![1]
}
const dismiss = () => handler(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: job()!.attempt }])
const rowId = () => questRowId('hired-claude', { ...asMerc(job()!, 'claude job'), attempt: job()!.attempt ?? null })

describe('one run', () => {
  it('seven writes while it works, a question, its answer, its end: one name, one row; its TASK reads on', async () => {
    board()
    state(1_000)
    await look()
    const first = rec().attemptId, row = rowId()
    for (let i = 2; i <= 8; i++) {
      state(i * 8_000)
      await look()
      expect([rec().attemptId, rowId(), job()!.state]).toEqual([first, row, 'working'])
      expect(await handler(/hiredReport/)(null, job()!.key, first)).toMatchObject({ asked: expect.any(String) })
    }
    state(70_000, { state: 'blocked', tempo: 'blocked', needs: 'Which bed?' })
    process('waiting')
    await look()
    expect([rec().attemptId, job()!.state]).toEqual([first, 'needs-input'])
    state(80_000)
    process('busy')
    await look()
    expect([rec().attemptId, job()!.state]).toEqual([first, 'working'])
    over(90_000)
    process('idle')
    await look()
    expect([rec().attemptId, rowId(), job()!.state, isSeen(rec()), isCleared(rec())]).toEqual([first, row, 'done', false, false])
    // Its file written once more, about the same end.
    over(90_000, 'done', { updatedAt: at(95_000), detail: 'tidied' })
    await look()
    expect(rec().attemptId).toBe(first)
  })

  it('across a restart of harNES in the middle of it', async () => {
    board()
    state(1_000)
    await look()
    const first = rec().attemptId
    b.restart()
    state(30_000)
    await look()
    expect(rec().attemptId).toBe(first)
  })
})

describe('a new run, once it went to work again', () => {
  const ended = async () => { board(); state(1_000); await look(); over(20_000); process('idle'); await look() }
  it('from done to working to done', async () => {
    await ended()
    const first = rec().attemptId
    dismiss()
    expect(job()).toBeUndefined()
    // As a file that names no earlier end: the job's first run is not taken for this one.
    state(40_000); process('busy')
    await look()
    const second = rec().attemptId
    expect([second === first, job()?.state]).toEqual([false, 'working'])
    state(48_000)
    await look()
    expect(rec().attemptId).toBe(second)
    over(60_000); process('idle')
    await look()
    expect([rec().attemptId, job()!.state, isSeen(rec()), isCleared(rec())]).toEqual([second, 'done', false, false])
  })
  it('from done straight to done, asked something short: its second answer is not filed with the first', async () => {
    await ended()
    const first = rec().attemptId
    handler(/hiredSeen/)(null, [job()!.key], [first])
    expect(isSeen(rec())).toBe(true)
    over(40_000)
    await look()
    expect([rec().attemptId === first, isSeen(rec()), job()!.answer]).toEqual([false, false, 'answer 40000'])
  })
  it('ended, asked again and at work, all while harNES was closed', async () => {
    await ended()
    const first = rec().attemptId
    dismiss()
    b.restart()
    state(500_000, { firstTerminalAt: at(20_000) }); process('busy')
    await look()
    expect([rec().attemptId === first, job()?.state]).toEqual([false, 'working'])
  })
  it('lost and dismissed, then written again: shown', async () => {
    board()
    state(1_000)
    await look()
    process(null)
    b.now += 31 * 60_000
    await look(6)
    expect(job()!.state).toBe('lost-contact')
    dismiss()
    expect(job()).toBeUndefined()
    over(3_000_000)
    await look()
    expect(job()?.state).toBe('done')
  })
})

describe('told No, dismissed, its process gone', () => {
  it('and back idle, nothing written: still dismissed. Written again: shown', async () => {
    board()
    const stop = (ms: number) => JSON.stringify({ type: 'user', timestamp: at(ms), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }) + '\n'
    state(1_000, { tempo: 'idle', inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 }, fan: null, needs: null })
    fs.appendFileSync(transcript(), stop(2_000))
    process('idle')
    await look(10)
    expect(job()!.state).toBe('needs-input')
    dismiss()
    process(null)
    b.now += 31 * 60_000
    await look(6)
    expect(job()).toBeUndefined()
    process('idle')
    for (let i = 0; i < 12; i++) { await look(); expect(job()).toBeUndefined() }
    fs.appendFileSync(transcript(), JSON.stringify({ type: 'user', timestamp: at(2_500_000), message: { role: 'user', content: 'go on' } }) + '\n')
    state(2_500_000); process('busy')
    await look()
    expect(job()?.state).toBe('working')
  })
})

describe('what the installed version saved', () => {
  const saved = (attempt: string, o: Partial<QuestRecord>, phase: string, ms: number) => ({
    records: [{ ...newRecord('hired', KEY, {
      profile: null, attemptId: attempt, paneId: 'p1', ownerProof: 'launched', ownerLabel: 'P1 SITE', state: 'working', startedAt: start, lastObservedAt: start + ms,
      evidence: [{ source: 'claude-job', fileId: 'cj1', offset: null, eventId: `cj1:${phase}:${start + ms}`, eventAt: start + ms }], extra: { agent: 'claude', route: 'link' },
    }), ...o }], tally: {}, at: start + ms,
  })
  /** The saved board comes back before the first look, or after it. */
  const upgrade = async (late: boolean, make: () => ReturnType<typeof saved>) => {
    if (late) await look()
    b.f.restore!(make())
    await look()
  }
  it('at rest there, its process dead since; the loss dismissed before the saved board is back; its process back, idle: it stays away', async () => {
    board()
    state(1_000, { tempo: 'idle', inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 }, fan: null, needs: null })
    fs.appendFileSync(transcript(), JSON.stringify({ type: 'user', timestamp: at(2_000), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }) + '\n')
    process(null)
    b.now += 31 * 60_000
    await look(2)
    expect(job()!.state).toBe('outcome-unknown')
    dismiss()
    b.f.restore!(saved(`run:${start}`, { state: 'needs-input', extra: { agent: 'claude', route: 'link', restedAt: start + 2_000 } }, 'working', 1_000))
    await look(3)
    expect(job()).toBeUndefined()
    process('idle')
    for (let i = 0; i < 12; i++) { await look(); expect(job()).toBeUndefined() }
    state(3_000_000); process('busy')
    await look()
    expect(job()?.state).toBe('working')
  })
  describe.each([[false], [true]])('restored after a first look: %s', (late) => {
    it('dismissed when it had ended: stays dismissed, under the name it had', async () => {
      board()
      over(20_000); process('idle')
      const name = `done:${start + 20_000}`
      await upgrade(late, () => saved(name, { state: 'done', endedAt: start + 20_000, clearedAttempt: name }, 'done', 20_000))
      expect([job(), rec().attemptId]).toEqual([undefined, name])
    })
    it('at work, named by its last write: the same run, shown once, and its end asks', async () => {
      board()
      state(30_000)
      const name = `working:${start + 20_000}`
      await upgrade(late, () => saved(name, {}, 'working', 20_000))
      expect([rec().attemptId, job()!.state]).toEqual([name, 'working'])
      over(40_000); process('idle')
      await look()
      expect([rec().attemptId, job()!.state, isSeen(rec()), isCleared(rec())]).toEqual([name, 'done', false, false])
    })
    it('told No and dismissed there: stays dismissed', async () => {
      board()
      state(1_000, { tempo: 'idle', inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 }, fan: null, needs: null })
      fs.appendFileSync(transcript(), JSON.stringify({ type: 'user', timestamp: at(2_000), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }) + '\n')
      process('idle')
      const name = `rest:${start + 2_000}`
      await upgrade(late, () => saved(name, { state: 'needs-input', clearedAttempt: name, extra: { agent: 'claude', route: 'link', restedAt: start + 2_000 } }, 'working', 1_000))
      for (let i = 0; i < 10; i++) { await look(); expect(job()).toBeUndefined() }
      expect(rec().attemptId).toBe(name)
    })
  })
})

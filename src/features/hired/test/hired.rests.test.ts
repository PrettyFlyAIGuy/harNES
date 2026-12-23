/** S19: a live Claude job that was interrupted and is idle waits for the owner. Its guards matter more than the rule: a job that may still go on by itself is at work. */
import { claudeProcStart } from '../../../../test/helpers/lstart'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QUIET_LINE, answerCommand } from '@core/questPlain'
import type { QuestRecord } from '@core/quests'
import { asMerc, awaiting, clearableJob } from '../core'
import { AskBook } from '../../../main/askBook'
import { claudeJobWorkList, interruptedAt } from '../claudeJobs'
import { openOf, sweepPicks } from '../../../renderer/components/QuestRail'
import { askKey, questView } from '@core/questView'
import { HiddenQuests } from '../../../renderer/hiddenQuests'
import { Board } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const fixture = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures/perm-question', f), 'utf8')
const RECORDED = fixture('transcript.jsonl').trimEnd()
const KEY = 'claude-job:cj1'
let b: Board
let birth = 0
let start = 0
afterEach(() => b.dispose())
const file = () => path.join(b.claude, 'projects', 'job.jsonl')
const at = (ms = 0) => new Date(start + ms).toISOString()
const state = (o: object = {}) => {
  fs.mkdirSync(path.join(b.claude, 'jobs', 'cj1'), { recursive: true })
  const s = { ...JSON.parse(fixture('state-after.json')), createdAt: at(), updatedAt: at(1_000), linkScanPath: file(), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }
  for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k]
  fs.writeFileSync(path.join(b.claude, 'jobs', 'cj1', 'state.json'), JSON.stringify(s))
}
const session = (o: object = {}) => {
  fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
  const s: Record<string, unknown> = { kind: 'bg', pid: 700, jobId: 'cj1', status: 'idle', procStart: claudeProcStart(birth), ...o }
  for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k]
  fs.writeFileSync(path.join(b.claude, 'sessions', '700.json'), JSON.stringify(s))
}
const said = (rows: object[] = [], base = RECORDED) => { fs.mkdirSync(path.dirname(file()), { recursive: true }); fs.writeFileSync(file(), [base, ...rows.map((r) => JSON.stringify(r))].join('\n') + '\n') }
const board = () => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  start = b.now
  birth = Math.floor(b.now / 1000) * 1000
  b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]
  state(); session(); said()
}
const job = () => b.view()['p1']?.find((j) => j.id === KEY)
/** Looks ten seconds apart, as the app makes them. */
const looks = async (n: number) => { const out: string[] = []; for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow(); out.push(job()?.state ?? 'none') } return out }

it('after No: NEEDS INPUT once it was idle for thirty seconds of looks, with what to do; its clock stopped', async () => {
  board()
  const seen = await looks(6)
  expect(seen).toEqual(['working', 'working', 'working', 'needs-input', 'needs-input', 'needs-input'])
  expect(job()).toMatchObject({ lastCommand: 'Stopped. Waiting for your next message.', answer: 'Stopped. Waiting for your next message.', finishedAt: null })
  const m = asMerc(job()!, 'claude job')
  expect(m.state).toBe('left')
  // It waits on the owner, whatever its pane does; and unlike a question it can be dismissed.
  expect([awaiting([job()!])(m), clearableJob(job()!)]).toEqual([true, true])
})

describe('what keeps it at work', () => {
  const user = (o: object) => ({ type: 'user', timestamp: at(5_000), message: { role: 'user', content: 'go on' }, ...o })
  it.each([
    ['its state file says it works', () => state({ tempo: 'active' })],
    ['its session says it works', () => session({ status: 'busy' })],
    ['a command, helper or watch of its own', () => state({ inFlight: { tasks: 1, queued: 0, kinds: ['local_bash'], drainableMonitors: 0 } })],
    ['a message queued for it', () => state({ inFlight: { tasks: 0, queued: 1, kinds: [], drainableMonitors: 0 } })],
    ['a watch', () => state({ inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 1 } })],
    ['a helper not done', () => state({ fan: [{ id: 'a', kind: 'agent', startedAt: 1 }] })],
    ['a timer it set, which no field of its state shows', () => said([], `${JSON.stringify({ type: 'assistant', timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'ScheduleWakeup', input: {} }] } })}\n${RECORDED}`)],
    ['its turn ended by itself: such a job goes on later', () => said([{ type: 'assistant', timestamp: at(5_000), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'I will look again.' }] } }])],
    ['the owner wrote since', () => said([user({})])],
    ['a notice queued since', () => said([{ type: 'queue-operation', operation: 'enqueue', timestamp: at(5_000), content: 'x' }])],
    ['no tempo (an older Claude Code)', () => state({ tempo: undefined })],
    ['a tempo new to us', () => state({ tempo: 'resting' })],
    ['no inFlight', () => state({ inFlight: undefined })],
    ['a field new to us in inFlight', () => state({ inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0, timers: 1 } })],
    ['a count that is no number', () => state({ inFlight: { tasks: null, queued: 0, kinds: [], drainableMonitors: 0 } })],
    ['no session status', () => session({ status: undefined })],
    ['a session status new to us', () => session({ status: 'resting' })],
    ['no transcript to read', () => fs.rmSync(file())],
    ['a transcript ending mid-line', () => fs.appendFileSync(file(), '{"type":"user","mess')],
  ] as Array<[string, () => void]>)('%s', async (_n, change) => {
    board()
    change()
    expect(new Set(await looks(8))).toEqual(new Set(['working']))
  })
  it('idle for less than thirty seconds, then at work', async () => {
    board()
    expect(await looks(3)).toEqual(['working', 'working', 'working'])
    session({ status: 'busy' })
    await looks(1)
    session()
    expect(await looks(3)).toEqual(['working', 'working', 'working'])
  })
  it('one that finished keeps its own ending', async () => {
    board()
    state({ state: 'done', tempo: 'idle', lastTerminalAt: at(1_000) })
    expect(new Set(await looks(6))).toEqual(new Set(['done']))
  })
})

describe('once it is said', () => {
  it.each([
    ['its state file half written', () => fs.writeFileSync(path.join(b.claude, 'jobs', 'cj1', 'state.json'), '{"state":"wor')],
    ['its session file half written', () => fs.writeFileSync(path.join(b.claude, 'sessions', '700.json'), '')],
    ['a field it no longer has', () => state({ inFlight: undefined })],
    ['its transcript not to be read', () => fs.rmSync(file())],
  ] as Array<[string, () => void]>)('%s: unchanged', async (_n, change) => {
    board()
    await looks(5)
    change()
    expect(new Set(await looks(3))).toEqual(new Set(['needs-input']))
    expect(job()!.lastCommand).toBe('Stopped. Waiting for your next message.')
  })
  it('harNES restarts: said at the first look, not thirty seconds later', async () => {
    board()
    await looks(5)
    b.restart()
    expect(await looks(1)).toEqual(['needs-input'])
  })
  it('it goes on: at work, by its own line', async () => {
    board()
    await looks(5)
    state({ tempo: 'active', detail: 'counting ferns', updatedAt: at(90_000) }); session({ status: 'busy' })
    expect(await looks(1)).toEqual(['working'])
    expect(job()!.lastCommand).toBe('counting ferns')
  })
  it('dismissed: gone, also after a restart, until it did something new and stopped again', async () => {
    board()
    await looks(5)
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => handlers.set(k, f), on: () => {} } as never)
    const clear = [...handlers].find(([k]) => /hiredClear/.test(k))![1]
    const j = job()!
    clear(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: j.attempt }])
    expect(job()).toBeUndefined()
    expect(new Set(await looks(4))).toEqual(new Set(['none']))
    b.restart()
    expect(new Set(await looks(4))).toEqual(new Set(['none']))
    state({ tempo: 'active', updatedAt: at(200_000) }); session({ status: 'busy' })
    said([{ type: 'user', timestamp: at(200_000), message: { role: 'user', content: 'try again' } }])
    expect(await looks(1)).toEqual(['working'])
    state({ updatedAt: at(210_000) }); session()
    said([{ type: 'user', timestamp: at(200_000), message: { role: 'user', content: 'try again' } }, { type: 'user', timestamp: at(210_000), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }])
    expect((await looks(5)).at(-1)).toBe('needs-input')
  })
  const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === KEY)!
  const dies = async () => { fs.rmSync(path.join(b.claude, 'sessions', '700.json')); b.procs = []; b.now += 31 * 60_000; return (await looks(6)).at(-1) }
  it('its process gone, nothing new done: the same run, ended after the last look that found it alive', async () => {
    board()
    await looks(12)
    const alive = b.now, run = rec().attemptId
    expect(run).toMatch(/^run:/)
    expect(await dies()).toBe('lost-contact')
    expect([rec().attemptId, rec().extra!['aliveAt']]).toEqual([run, alive])
    b.restart()
    await looks(3)
    expect([rec().attemptId, rec().state, rec().extra!['aliveAt']]).toEqual([run, 'lost-contact', alive])
  })
  it('waits two days, then its process goes with no word: it asks, dated by the last look, until somebody looked', async () => {
    board()
    await looks(5)
    const book = new AskBook()
    const note = () => { book.note('p1', [claudeJobWorkList(b.view()['p1'] ?? []) as never], false, b.now, false); return Object.values(book.view()) }
    expect(note()).toEqual([])
    b.now += 2 * 86_400_000
    await looks(2)
    note()
    const alive = b.now
    expect(await dies()).toBe('lost-contact')
    expect(rec().extra!['aliveAt']).toBe(alive)
    note(); b.now += 60_000; note()
    expect(note()).toEqual([expect.any(Number)])
    b.now += 5 * 86_400_000
    await looks(1)
    expect([note().length, typeof note()[0]]).toEqual([1, 'number'])
  })
  it('dismissed, then its process gone: nothing new, so it stays away', async () => {
    board()
    await looks(5)
    const handlers = new Map<string, (...a: unknown[]) => unknown>()
    b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => handlers.set(k, f), on: () => {} } as never)
    ;[...handlers].find(([k]) => /hiredClear/.test(k))![1](null, ['p1'], [{ pane: 'p1', id: KEY, attempt: job()!.attempt }])
    expect(await dies()).toBe('none')
    b.restart()
    expect(new Set(await looks(4))).toEqual(new Set(['none']))
  })
  it('it worked again and then went: a run of its own, and it asks', async () => {
    board()
    await looks(5)
    const run = rec().attemptId
    state({ tempo: 'active', updatedAt: at(90_000) }); session({ status: 'busy' })
    await looks(2)
    expect(await dies()).toBe('lost-contact')
    expect(rec().attemptId).not.toBe(run)
  })
  it('its process gone: no longer waiting for ever', async () => {
    board()
    await looks(5)
    fs.rmSync(path.join(b.claude, 'sessions', '700.json')); b.procs = []
    b.now += 31 * 60_000
    expect((await looks(6)).at(-1)).toBe('lost-contact')
    expect((b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === KEY)!.state).toBe('lost-contact')
  })
})

it('idle, and not known to wait: at work, its line says so; no word of it on record, and its own line back once it moves', async () => {
  board()
  said([{ type: 'assistant', timestamp: at(5_000), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'I will look again.' }] } }])
  const lines: Array<[string, string | null]> = []
  for (let i = 0; i < 5; i++) { await looks(1); lines.push([job()!.state, job()!.lastCommand]) }
  const own = 'Creating empty hello.txt file via touch'
  expect(lines).toEqual([['working', own], ['working', own], ['working', own], ['working', QUIET_LINE], ['working', QUIET_LINE]])
  // Whole in the quest log's row, which has room for about 33 characters.
  expect(QUIET_LINE.length).toBeLessThanOrEqual(28)
  const m = asMerc(job()!, 'claude job')
  expect([m.state, awaiting([job()!])(m), clearableJob(job()!), answerCommand(m)]).toEqual(['working', false, false, 'claude attach cj1'])
  expect(JSON.stringify(b.f.persist!())).not.toContain('Quiet')
  // Work of its own: not quiet.
  state({ inFlight: { tasks: 1, queued: 0, kinds: ['local_bash'], drainableMonitors: 0 } })
  await looks(5)
  expect(job()!.lastCommand).toBe(own)
  // A field new to us says nothing.
  state({ inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0, timers: 0 } })
  await looks(5)
  expect(job()!.lastCommand).toBe(own)
})

it('in the window: it needs the owner, and DISMISS takes it; a question cannot be dismissed', async () => {
  board()
  await looks(5)
  const j = job()!
  const m = asMerc(j, 'claude job')
  const c = { clearable: () => clearableJob(j), open: awaiting([j]) }
  expect(openOf(c)!(m)).toBe(true)
  expect(sweepPicks('p1', [{ kind: 'hired-claude', merc: { ...m, attempt: j.attempt ?? null } as never, children: [] }], () => c)).toMatchObject([{ pane: 'p1', id: KEY, attempt: j.attempt }])
  const q = { ...j, rested: undefined }
  expect([awaiting([q])(m), clearableJob(q)]).toEqual([true, false])
})

it('dismissed in the window: gone at once, back on UNDO; a real question stays whatever the asks say', async () => {
  board()
  await looks(5)
  const j = job()!
  const m = { ...asMerc(j, 'claude job'), attempt: j.attempt ?? null }
  const hidden = new HiddenQuests(() => {}, () => {})
  const view = () => questView([{ kind: 'hired-claude', mercs: [m], open: awaiting([j]), pane: { working: false, asks: hidden.over({}) } }] as never, b.now).needsYou.length
  expect(view()).toBe(1)
  hidden.hide(['p1'], [{ pane: 'p1', camp: 'hired-claude', id: KEY, attempt: j.attempt ?? null }] as never)
  expect(view()).toBe(0)
  hidden.undo()
  expect(view()).toBe(1)
  // Main's book never says `filed` of a row that waits.
  const book = new AskBook([{ key: askKey('hired-claude', m), state: 'filed', since: 1, looked: null, place: 'p1', seen: 1 }])
  book.note('p1', [{ kind: 'hired-claude', name: 'C', mercs: [m], open: awaiting([j]) }] as never, false, b.now, false)
  expect(book.view()).toEqual({})
})

it('a transcript longer than the end that is read: a timer set at its start still counts', async () => {
  board()
  const filler = Array.from({ length: 400 }, (_, i) => JSON.stringify({ type: 'progress', n: i, text: 'x'.repeat(1_000) })).join('\n')
  said([], `${filler}\n${RECORDED}`)
  expect((await looks(5)).at(-1)).toBe('needs-input')
  b.dispose()
  board()
  said([], `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'CronCreate', id: 't', input: {} }] } })}\n${filler}\n${RECORDED}`)
  expect((await looks(6)).at(-1)).toBe('working')
})

it('interruptedAt: the last word only', () => {
  board()
  expect(interruptedAt(RECORDED)).not.toBeNull()
  expect(interruptedAt('')).toBeNull()
  // A list of the tools it may use is no timer set.
  expect(interruptedAt(`${JSON.stringify({ type: 'api-request-blob', tools: [{ name: 'ScheduleWakeup' }] })}\n${RECORDED}`)).not.toBeNull()
})

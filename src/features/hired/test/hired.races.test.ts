/** RACES AROUND A CLAUDE JOB (11h, 2026-12-21), each made to happen on purpose: the pane closing while a scan runs, and a state file caught half written. */
import { claudeProcStart } from '../../../../test/helpers/lstart'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ORPHAN_DETACHED, type QuestRecord } from '@core/quests'
import { Board } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
let b: Board
afterEach(() => b.dispose())
const file = () => path.join(b.claude, 'jobs', 'cj1', 'state.json')
const state = (o: object = {}) => JSON.stringify({ state: 'working', name: 'Sort the ferns', intent: 'Sort', createdAt: new Date(b.now - 1_000).toISOString(), updatedAt: new Date(b.now - 1_000).toISOString(), sessionId: 'cs1', respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o })
const job = (o: object = {}) => {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
  fs.writeFileSync(file(), state(o))
  const birth = Math.floor(b.now / 1000) * 1000
  fs.writeFileSync(path.join(b.claude, 'sessions', '700.json'), JSON.stringify({ kind: 'bg', pid: 700, jobId: 'cj1', status: 'busy', procStart: claudeProcStart(birth) }))
  b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]
}
/** It ends: its state file says so, and its session rests. */
const ends = (mtime: number) => {
  fs.writeFileSync(file(), state({ state: 'done', lastTerminalAt: new Date(b.now).toISOString(), updatedAt: new Date(b.now).toISOString() }))
  fs.utimesSync(file(), mtime / 1000, mtime / 1000)
  const sess = path.join(b.claude, 'sessions', '700.json')
  fs.writeFileSync(sess, fs.readFileSync(sess, 'utf8').replace('busy', 'idle'))
}
const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === 'claude-job:cj1')
const board = () => { b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }]); b.procs = [] }

it('its pane closes while a scan that has listed the jobs already is still running: it is that pane\'s, by name', async () => {
  board()
  await b.scan(2)
  // The scan is held after it has listed Claude's jobs; the job starts, and its pane closes, before it goes on.
  let go = (): void => {}
  const real = b.deps.subagents!
  let once = true
  b.deps.subagents = async (f) => { if (once) { once = false; await new Promise<void>((r) => { go = r }) } return real(f) }
  const scan = b.f.scanNow()
  await vi.waitFor(() => expect(once).toBe(false))
  job()
  b.eject('p1', 'P1 SITE', 'owner')
  go()
  await scan
  // Scans come every five seconds and jobs are listed every ten.
  for (let i = 0; i < 6; i++) { b.now += 5_000; await b.f.scanNow() }
  expect(rec()).toMatchObject({ paneId: 'p1', ownerLabel: 'P1 SITE', state: 'working' })
  expect(b.view()[ORPHAN_DETACHED]).toHaveLength(1)
  ends(b.now)
  await b.scan(2)
  expect(rec()).toMatchObject({ state: 'done', ownerLabel: 'P1 SITE' })
})

it.each([['empty', (): string => ''], ['cut short', (): string => state().slice(0, 40)], ['not to be opened', null]] as const)('its state file is %s at one look: that look is no answer', async (_n, text) => {
  board()
  job()
  await b.scan(2)
  expect(rec()!.state).toBe('working')
  if (text) fs.writeFileSync(file(), text())
  else fs.chmodSync(file(), 0)
  fs.utimesSync(file(), b.now / 1000, b.now / 1000)
  const said: string[] = []
  for (let i = 0; i < 4; i++) { await b.scan(1); said.push(rec()!.state) }
  expect(said).toEqual(['working', 'working', 'working', 'working'])
  if (!text) fs.chmodSync(file(), 0o644)
  // Whole again, though its time says nothing has changed.
  ends(b.now - 40_000)
  await b.scan(2)
  expect(rec()!.state).toBe('done')
})

it('its session file is caught half written at one look: the job is not lost, and its end is still seen', async () => {
  board()
  job()
  await b.scan(2)
  const sess = path.join(b.claude, 'sessions', '700.json')
  const whole = fs.readFileSync(sess, 'utf8')
  fs.writeFileSync(sess, '')
  const said: string[] = []
  for (let i = 0; i < 4; i++) { await b.scan(1); said.push(rec()!.state) }
  expect(said).toEqual(['working', 'working', 'working', 'working'])
  fs.writeFileSync(sess, whole)
  ends(b.now)
  await b.scan(2)
  expect(rec()!.state).toBe('done')
})

it.each([['a finished quit', true, 'stopped-on-quit'], ['a crash', false, 'outcome-unknown']] as const)('a Codex run that leaves no record, taken by %s', async (_n, finished, says) => {
  board()
  const birth = b.now - 20_000
  b.procs = [
    { pid: 100, ppid: 1, command: 'claude', birth: b.now - 3_600_000 },
    { pid: 300, ppid: 100, command: 'codex exec --ephemeral -o /tmp/none.md -', birth },
  ]
  await b.scan(3)
  const run = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId.startsWith('codex-ephemeral:'))
  expect(run()!.state).toBe('working')
  const at = b.now
  b.teardowns = [{ at, appStartedAt: at - 7_200_000, covered: [], intended: [{ pid: 300, birth }], ...(finished ? { processes: [{ pid: 300, birth, at }], gone: [{ pid: 300, birth }] } : {}) }] as never
  b.procs = []
  b.restart()
  b.now += 60_000
  await b.scan(4)
  expect(run()!.state).toBe(says)
})

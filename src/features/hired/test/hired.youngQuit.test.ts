/** A JOB SECONDS OLD AT A FINISHED QUIT, its process never seen (ruled 2026-12-21): stopped by the quit, unless anything records an ending of its own from before the quit's first signal. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { sessionAtQuit, type QuestRecord } from '@core/quests'
import { Board, asked, bash, bashResult, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const A = '019f0000-0000-7000-8000-00000000aa01'
let b: Board
afterEach(() => b.dispose())
const state = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === A)?.state
const notice = (at: number, status: string) => JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date(at).toISOString(), content: `<task-notification>\n<task-id>bjob00001</task-id>\n<status>${status}</status>\n<summary>x</summary>\n</task-notification>` })

// Times from the first signal, in milliseconds.
it.each([
  ['nothing says how it ended', null, null, 'stopped-on-quit'],
  ['its output ends with an exit code from before', { text: 'x\n[exited with code 1]\n', at: -400 }, null, 'lost-contact'],
  ['its output was closed by the quit itself', { text: 'x\n[exited with code 143]\n', at: 200 }, null, 'stopped-on-quit'],
  ['its output has no end mark', { text: 'still going', at: -400 }, null, 'stopped-on-quit'],
  ['its launcher was sent word before', null, -400, 'lost-contact'],
  ['its launcher was sent word after', null, 200, 'stopped-on-quit'],
] as Array<[string, { text: string; at: number } | null, number | null, string]>)('%s', async (_n, out, word, says) => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  const at = b.now - 2_000
  const file = path.join(b.claude, 'tasks', 'bjob00001.output')
  const result = JSON.parse(bashResult('t1', at, { task: 'bjob00001' }))
  result.message.content[0].content = `Command running in background with ID: bjob00001. Output is being written to: ${file}. You will be notified when it completes.`
  b.say('p1', [bash('t1', at - 500, 'codex exec "Title: Count the ferns" < /dev/null'), JSON.stringify(result)])
  b.rollout(A, at, [meta(A, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200)])
  const quit = b.now, first = quit + 100
  if (word !== null) b.say('p1', [notice(first + word, 'failed')])
  if (out) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, out.text)
    fs.utimesSync(file, (first + out.at) / 1000, (first + out.at) / 1000)
  }
  const host = { pid: 100, birth: Math.floor((quit - 3_600_000) / 1000) * 1000 }
  // The job's own process first, its pane's half a second later: an end mark between the two is the quit's.
  b.teardowns = [{ at: quit, appStartedAt: quit - 7_200_000, covered: [{ key: sessionAtQuit('s1'), attempt: 's1', proc: host }], processes: [{ pid: 300, birth: at, at: first }, { ...host, at: first + 500 }], gone: [host] }] as never
  b.procs = []
  b.now += 60_000
  await b.scan(6)
  expect(state()).toBe(says)
})

// Times from the close, in milliseconds. `seen`: a look found it at work this long before.
it.each([
  ['its launcher was sent word before', -6_000, 'lost-contact', null],
  ['its launcher was sent word after', 500, 'stopped', 'its pane was closed'],
  ['nothing said how it ended', null, 'stopped', 'its pane was closed'],
] as Array<[string, number | null, string, string | null]>)('at work at the last look, then the owner closes its pane: %s', async (_n, word, says, cause) => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  const at = b.now - 2_000
  b.say('p1', [bash('t1', at - 500, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at, { task: 'bjob00001' })])
  const f = b.rollout(A, at, [meta(A, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200)])
  b.procs = [{ pid: 100, ppid: 1, command: 'claude', birth: at - 60_000 }, { pid: 300, ppid: 100, command: 'codex exec x', birth: at, holds: [f] }]
  await b.scan(2)
  expect(state()).toBe('working')
  b.now += 9_000
  const close = b.now
  if (word !== null) b.say('p1', [notice(close + word, 'failed')])
  b.procs = []
  b.eject('p1', 'P1 SITE', 'owner')
  await b.scan(5)
  const r = (b.f.persist!() as { records: QuestRecord[] }).records.find((x) => x.nativeId === A)!
  expect(r.state).toBe(says)
  if (cause) expect(r.cause).toBe(cause)
})

/** The owner closes the pane of a job that left no ending anywhere: by the last process list from before the close. */
it.each([
  ['its writer missing from it: it had died, and asks', 'writer', 'dead', 'lost-contact'],
  ['its writer in it: the close stopped it', 'writer', 'alive', 'stopped'],
  ['too young for its writer to be known, its launching shell missing from it: asks', 'shell', 'dead', 'lost-contact'],
  ['too young, its shell in it: the close stopped it', 'shell', 'alive', 'stopped'],
  ['no list on hand: the close is taken for its end', 'writer', 'none', 'stopped'],
] as const)('%s', async (_n, by, last, says) => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  // Launched after harNES started: what runs from before it is in no list of its own.
  b.now += 10_000
  const at = b.now - 2_000, cmd = 'codex exec "Title: Count the ferns" < /dev/null'
  b.say('p1', [bash('t1', at - 500, cmd), bashResult('t1', at, { task: 'bjob00001' })])
  const f = b.rollout(A, at, [meta(A, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200)])
  const claude = { pid: 100, ppid: 1, command: 'claude', birth: at - 60_000 }
  const shell = { pid: 299, ppid: 100, command: `/bin/zsh -c source /x.sh 2>/dev/null || true && eval '${cmd}' < /dev/null && pwd -P >| /tmp/claude-1a-cwd`, birth: at }
  const codex = { pid: 300, ppid: 299, command: 'codex exec x', birth: at, holds: [f] }
  let seq = 0, list: unknown = null
  const look = (rows: Array<{ pid: number; ppid: number; command: string; birth: number }>) => { list = { wall: b.now, mono: b.now, epoch: 0, seq: ++seq, rows: new Map(rows.map((r) => [r.pid, r])) } }
  b.deps.lastProcs = () => list as never
  b.procs = [claude, shell, codex]
  // Which record a young job writes cannot be listed yet: only its launch is known.
  b.lsofFails = by === 'shell'
  look(b.procs)
  await b.scan(2)
  expect(state()).toBe('working')
  b.now += 6_000
  if (last !== 'alive') b.procs = [claude]
  if (last === 'none') list = null
  else look(b.procs)
  b.now += 3_000
  b.procs = []
  b.lsofFails = false
  b.eject('p1', 'P1 SITE', 'owner')
  await b.scan(6)
  expect(state()).toBe(says)
})

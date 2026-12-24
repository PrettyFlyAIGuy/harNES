/** A CLAUDE JOB THAT WAITS FOR THE OWNER says so in any of three places; it is NEEDS INPUT until all of them are rewritten. And one begun around a close, or while harNES was closed, is never left out. */
import { claudeProcStart } from '../../../../test/helpers/lstart'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORPHAN_DETACHED } from '@core/quests'
import { Board } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
let b: Board
afterEach(() => b.dispose())
const MIN = 60_000
const write = (id: string, state: object, session: object | null, linked = 'p1', createdAt = b.now - 5 * MIN) => {
  const dir = path.join(b.claude, 'jobs', id)
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ state: 'working', name: 'Sort the ferns', intent: 'Sort', createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(b.now).toISOString(), sessionId: 'cs1', respawnFlags: ['--plugin-dir', `/x/summon-link/${linked}`], ...state }))
  if (session) fs.writeFileSync(path.join(b.claude, 'sessions', '700.json'), JSON.stringify({ kind: 'bg', pid: 700, jobId: id, status: 'busy', procStart: claudeProcStart(birth), ...session }))
}
let birth = 0
const board = () => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  birth = Math.floor((b.now - 5 * MIN) / 1000) * 1000
  b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]
}
const row = (pane = 'p1') => { const j = b.view()[pane]?.[0]; return j && { state: j.state, answer: j.answer, line: j.lastCommand } }

describe('waiting', () => {
  it.each([
    ['a question: its state file still says working', { tempo: 'blocked', needs: 'answer: Which colour?' }, { status: 'waiting', waitingFor: 'input needed' }, 'Which colour?'],
    ['a question the session file has not said yet', { tempo: 'blocked', needs: 'answer: Which colour?' }, { status: 'busy' }, 'Which colour?'],
    ['a permission prompt: only the session file says so', { tempo: 'active', detail: 'starting…' }, { status: 'waiting', waitingFor: 'permission to use Bash' }, 'waiting for: permission to use Bash'],
    ['an older state file with no tempo', { needs: 'answer: Which colour?' }, { status: 'busy' }, 'Which colour?'],
    ['it waits, and nothing says what for', { tempo: 'blocked', detail: 'starting…' }, { status: 'waiting' }, "It's waiting for your answer. Run: claude attach cj1"],
    ['a login', { state: 'blocked', needs: 'login required' }, null, 'login required'],
  ] as Array<[string, object, object | null, string]>)('%s; and answered, it works again', async (_n, state, session, says) => {
    board()
    write('cj1', {}, {})
    await b.scan(2)
    expect(row()!.state).toBe('working')
    write('cj1', state, session)
    await b.scan(2)
    expect(row()).toEqual({ state: 'needs-input', answer: says, line: says })
    write('cj1', { tempo: 'active', needs: null }, { status: 'busy', waitingFor: null })
    await b.scan(2)
    expect(row()!.state).toBe('working')
    write('cj1', { state: 'done', tempo: 'blocked', lastTerminalAt: new Date(b.now).toISOString() }, { status: 'idle' })
    await b.scan(2)
    expect(row()!.state).toBe('done')
  })
})

it('a permission answered while the state file stays as it was: the old question is not kept', async () => {
  board()
  write('cj1', { detail: 'counting ferns' }, { status: 'waiting', waitingFor: 'permission to use Bash' })
  await b.scan(2)
  expect(row()).toMatchObject({ state: 'needs-input', line: 'waiting for: permission to use Bash' })
  const sess = path.join(b.claude, 'sessions', '700.json')
  fs.writeFileSync(sess, fs.readFileSync(sess, 'utf8').replace('"waiting"', '"busy"'))
  await b.scan(2)
  expect(row()).toEqual({ state: 'working', answer: 'counting ferns', line: 'counting ferns' })
})

it('begun by a pane nobody knows, since harNES last ran: under CLOSED PANES; one from before stays out', async () => {
  board()
  await b.scan(1)
  b.restart()
  b.now += 3 * 86_400_000
  write('new1', {}, {}, 'gone-pane', b.now - 86_400_000)
  write('old1', {}, null, 'gone-pane', b.now - 30 * 86_400_000)
  await b.scan(2)
  expect(b.view()[ORPHAN_DETACHED]!.map((j) => j.id)).toEqual(['claude-job:new1'])
})

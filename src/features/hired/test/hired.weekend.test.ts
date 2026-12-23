/** A job that ended on Friday with nobody looking (test/questDb/weekend.ts). */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, it, vi } from 'vitest'
import { startHired } from '../main'
import { Board, asked, bash, bashResult, complete, meta, started } from './harness'
import type { MainHost } from '../../../main/host'
import { setBoardQuests } from '../../../main/quests'
import { claudeProcStart } from '../../../../test/helpers/lstart'
import { cleanUp } from '../../../../test/questDb/helpers'
import { fridayToMonday, type World } from '../../../../test/questDb/weekend'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

let boards: Board[] = []
afterEach(() => { setBoardQuests(null); for (const b of boards) b.dispose(); boards = []; cleanUp() })

/** The jobs feature on the harness's files, telling the database as the app's does. */
function jobs(key: string, set: (b: Board) => void): World {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  boards.push(b)
  // Its files are of today: today is its Friday.
  set(b)
  let ejected: Array<(e: unknown) => void> = []
  return {
    key, at: b,
    start: (record, saved) => {
      ejected = []
      const f = startHired({
        panes: b.panes, push: () => {}, emit: () => {}, teardowns: () => [], onQuestRecord: record,
        on: (name: string, fn: (e: unknown) => void) => { if (name === 'pane-ejected') ejected.push(fn); return () => {} },
      } as unknown as MainHost, b.deps)
      if (saved !== undefined) f.restore!(saved)
      return { lists: () => f.workLists!('p1'), saved: () => f.persist!(), more: () => f.questRecords!(), scan: async () => { await f.scanNow() } }
    },
    closePane: () => { for (const fn of ejected) fn({ paneId: 'p1', label: 'P1 SITE', by: 'owner' }); b.panes.delete('p1') },
  }
}

const codex = (): World => jobs('019f0000-0000-7000-8000-00000000aa01', (b) => {
  const id = '019f0000-0000-7000-8000-00000000aa01'
  const at = b.now - 60_000
  b.procs = []
  b.say('p1', [bash('t1', at - 1_000, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at - 900, { task: 'bfern0001' })])
  b.rollout(id, at, [meta(id, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), complete('turn-1', at + 9_000, 'Nine ferns.')])
})

const claude = (): World => jobs('claude-job:cj1', (b) => {
  const iso = (ms: number) => new Date(b.now + ms).toISOString()
  const file = path.join(b.claude, 'projects', 'job.jsonl')
  const fixtures = path.join(__dirname, 'fixtures/perm-question')
  const put = (f: string, s: object) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)) }
  b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth: b.now }]
  put(path.join(b.claude, 'jobs', 'cj1', 'state.json'), {
    ...JSON.parse(fs.readFileSync(path.join(fixtures, 'state-after.json'), 'utf8')), state: 'done', tempo: 'idle', createdAt: iso(0), updatedAt: iso(1_000), lastTerminalAt: iso(1_000), linkScanPath: file, respawnFlags: ['--plugin-dir', '/x/summon-link/p1'],
  })
  put(path.join(b.claude, 'sessions', '700.json'), { kind: 'bg', pid: 700, jobId: 'cj1', status: 'idle', procStart: claudeProcStart(b.now) })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, fs.readFileSync(path.join(fixtures, 'transcript.jsonl'), 'utf8'))
})

describe('ended on Friday, looked at by nobody, its pane closed', () => {
  it.each([['a Codex job', codex], ['a Claude job', claude]] as const)('%s: on Monday it is still on the board and in the database, as it ended and unseen', (_name, make) => fridayToMonday(make, 'hired', 'hired', 'done'))
})

/** A JOB THAT OUTLIVES ITS EJECTED PANE is on the close's own list (core/closedPanes), and is never filed unseen: through the real feature, on files. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NO_CLOSES, closedGroups, stillGoing, withCloses, type Closes } from '@core/closedPanes'
import { ORPHAN_DETACHED } from '@core/quests'
import { questView } from '@core/questView'
import type { MercList } from '@core/subagents'
import { claudeProcStart } from '../../../../test/helpers/lstart'
import { Board } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const MIN = 60_000
let b: Board
let birth = 0
let closes: Closes = NO_CLOSES
afterEach(() => { closes = NO_CLOSES; b.dispose() })
const session = () => path.join(b.claude, 'sessions', '700.json')
const write = (state: object, live: object | null) => {
  const dir = path.join(b.claude, 'jobs', 'cj1')
  fs.mkdirSync(dir, { recursive: true })
  fs.mkdirSync(path.dirname(session()), { recursive: true })
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ state: 'working', name: 'Sort the ferns', intent: 'Sort', createdAt: new Date(birth).toISOString(), updatedAt: new Date(b.now).toISOString(), sessionId: 'cs1', respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], linkScanPath: b.transcriptOf({ cwd: '/w/site', sessionId: 's1' }), cwd: '/w/site', ...state }))
  if (live) fs.writeFileSync(session(), JSON.stringify({ kind: 'bg', pid: 700, jobId: 'cj1', status: 'busy', procStart: claudeProcStart(birth), spawnedBy: { pid: 100 }, ...live }))
}
const board = () => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  birth = Math.floor((b.now - 5 * MIN) / 1000) * 1000
  b.procs = [{ pid: 100, ppid: 1, command: 'claude', birth: birth - MIN }, { pid: 700, ppid: 100, command: 'claude --bg', birth }]
}
const eject = () => {
  closes = { panes: [{ label: 'P1 SITE', at: b.now, about: null, reopen: false, look: null, list: stillGoing(b.f.workLists!('p1') as MercList[], 'own') }], since: null, run: b.now }
  b.eject('p1', 'P1 SITE', 'owner')
}
/** What its card and its box draw. */
const drawn = () => {
  const [g, ...more] = closedGroups(withCloses(b.f.workLists!(ORPHAN_DETACHED) as MercList[], closes, 'own'), closes.panes)
  expect(more).toEqual([])
  const v = questView(g?.lists ?? [], b.now)
  return { name: g?.name ?? null, asks: v.needsYou.length, work: v.atWork.length }
}

describe('a background job of an ejected pane', () => {
  it('waits for an answer and has no process: there from the first moment, after an hour, and after a restart', async () => {
    board(); write({ state: 'working', tempo: 'blocked', needs: 'answer: Which color?' }, null); b.procs = b.procs!.slice(0, 1)
    await b.scan(2)
    eject()
    expect(closes.panes[0]!.list).toHaveLength(1)
    expect(drawn()).toEqual({ name: 'SITE', asks: 1, work: 0 })
    b.now += 60 * MIN; await b.scan(2)
    expect(drawn()).toMatchObject({ asks: 1 })
    b.restart(); await b.scan(2)
    expect(drawn()).toMatchObject({ asks: 1 })
  })
  it('is at work, harNES is killed right after the eject, and the job dies without a word: it asks at the next start', async () => {
    board(); write({}, {})
    await b.scan(2)
    expect((b.f.workLists!('p1') as MercList[]).flatMap((l) => l.mercs)).toHaveLength(1)
    eject(); b.restart()
    b.procs = []; fs.rmSync(session()); b.now += 60 * MIN
    for (let i = 0; i < 30; i++) await b.scan(1)
    expect(drawn()).toEqual({ name: 'SITE', asks: 1, work: 0 })
    // Without the list it would have been filed with the pane.
    closes = { ...closes, panes: closes.panes.map((c) => ({ ...c, list: [] })) }
    expect(drawn()).toEqual({ name: null, asks: 0, work: 0 })
  })
  it('runs on: its card has it at work', async () => {
    board(); write({}, {}); await b.scan(2); eject(); await b.scan(2)
    expect(drawn()).toEqual({ name: 'SITE', asks: 0, work: 1 })
  })
})

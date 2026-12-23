/**
 * THE OWNER CLOSES THE PANE OF A CLAUDE JOB (random tester, seed 900335, 2026-12-22): that never stops the job. One whose process
 * had died without a word, its state file still saying working, was filed as stopped by the close, and nobody was told.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { savedQuestRecords } from '../../../main/questLog'
import { questStanding } from '@core/questView'
import { claudeProcStart } from '../../../../test/helpers/lstart'
import { asMerc } from '../core'
import { Board } from './harness'

const boards: Board[] = []
afterEach(() => { for (const b of boards.splice(0)) b.dispose() })
const MIN = 60_000

function world() {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }, { id: 'p2', slot: 2, cwd: '/w/other', sessionId: 's2', pid: 200 }])
  boards.push(b)
  const born = b.now, home = path.join(b.claude, 'jobs', 'cj1'), session = path.join(b.claude, 'sessions', '700.json')
  const put = (f: string, s: object) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(s)) }
  const at = (ms: number) => new Date(ms).toISOString()
  const state = (s: string, more: object = {}) => put(path.join(home, 'state.json'), { state: s, tempo: s === 'working' ? 'active' : 'idle', name: 'Count the ferns', intent: 'Count the ferns', sessionId: 'sj1', cwd: '/w/site', createdAt: at(born), updatedAt: at(b.now), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...more })
  b.procs = [{ pid: 100, ppid: 1, command: 'claude', birth: born - MIN }, { pid: 700, ppid: 1, command: 'claude --bg', birth: born }]
  state('working')
  put(session, { kind: 'bg', pid: 700, jobId: 'cj1', status: 'busy', procStart: claudeProcStart(born) })
  const record = () => savedQuestRecords({ hired: b.f.persist!() }).find((r) => r.nativeId === 'claude-job:cj1') ?? null
  /** The row the owner sees, wherever it is listed. */
  const stand = () => {
    const r = record(), j = Object.values(b.view()).flat().find((v) => v.id === 'claude-job:cj1')
    return r && j ? { state: r.state, stand: questStanding(asMerc(j, 'claude job'), b.now), detached: r.detachedAt !== null } : null
  }
  return {
    b, stand, record,
    dies: () => { b.procs = b.procs!.filter((p) => p.pid !== 700); fs.rmSync(session, { force: true }) },
    ends: (s: string) => state(s, { lastTerminalAt: at(b.now) }),
    pass: async (ms: number) => { await b.scan(Math.ceil(ms / 10_000)) },
    /** How often it begins to ask, over this long. */
    asks: async (ms: number) => { let n = 0, was = stand()?.stand === 'needs-you'; if (was) n++; for (let i = 0; i < ms / 10_000; i++) { await b.scan(); const is = stand()?.stand === 'needs-you'; if (is && !was) n++; was = is } return n },
  }
}

describe.each([['harNES runs on', false], ['harNES quits right after the close', true]])('%s', (_n, quits) => {
  const close = (x: ReturnType<typeof world>) => { x.b.eject('p1', 'P1 SITE', 'owner'); if (quits) x.b.restart() }
  it.each([10_000, MIN, 20 * MIN])('it had died without a word %i ms before the close: it asks, once', async (ms) => {
    const x = world()
    await x.pass(2 * MIN)
    x.dies()
    await x.pass(ms)
    close(x)
    expect(await x.asks(60 * MIN)).toBe(1)
    expect(x.stand()).toMatchObject({ state: 'lost-contact', stand: 'needs-you', detached: true })
  })
  it('it runs on: listed under the closed pane, at work; then it dies without a word, and asks', async () => {
    const x = world()
    await x.pass(2 * MIN)
    close(x)
    for (let i = 0; i < 60; i++) { await x.pass(MIN); expect(x.stand()).toMatchObject({ state: 'working', stand: 'at-work', detached: true }) }
    x.dies()
    expect(await x.asks(60 * MIN)).toBe(1)
  })
  it.each([['done', 'done'], ['failed', 'failed']])('it runs on and ends %s: its true end, once', async (word, state) => {
    const x = world()
    await x.pass(2 * MIN)
    close(x)
    await x.pass(5 * MIN)
    x.ends(word); x.dies()
    const n = await x.asks(10 * MIN)
    expect(x.stand()).toMatchObject({ state, detached: true })
    expect(n).toBeLessThanOrEqual(1)
  })
  it.each([['done', 'done'], ['failed', 'failed'], ['stopped', 'stopped']])('it ended %s just before the close: as it ended, never the close', async (word, state) => {
    const x = world()
    await x.pass(2 * MIN)
    x.ends(word); x.dies()
    close(x)
    await x.pass(10 * MIN)
    expect(x.record()).toMatchObject({ state })
    expect(x.record()!.cause).not.toBe('its pane was closed')
  })
  it.each(['dismissed', 'opened'])('the owner had %s it before the close: it does not come back', async (how) => {
    const x = world()
    await x.pass(2 * MIN)
    x.dies()
    await x.pass(40 * MIN)
    expect(x.stand()).toMatchObject({ stand: 'needs-you' })
    const j = x.b.view()['p1']![0]!
    if (how === 'dismissed') x.b.ipc().get('harnes:hiredClear')!({}, ['p1'], [{ pane: 'p1', id: j.id, attempt: j.attempt }])
    else x.b.ipc().get('harnes:hiredSeen')!({}, [j.key], [j.attempt])
    close(x)
    for (let i = 0; i < 60; i++) { await x.pass(MIN); expect(Object.values(x.b.view()).flat().filter((v) => !v.seen)).toEqual([]) }
  })
})

/** WHAT THE OWNER DEALT WITH STAYS AWAY WHEN ITS PANE GOES, though its file is still on disk. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORPHAN_DETACHED, isCleared, isSeen, type QuestRecord } from '@core/quests'
import { savedHiredRecords } from '../core'
import { Board, asked, bash, bashResult, meta, started } from './harness'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
let b: Board
afterEach(() => b.dispose())
const KEY = 'claude-job:cj1', CODEX = '019f0000-0000-7000-8000-00000000aa01'
const dir = () => path.join(b.claude, 'jobs', 'cj1')
const write = (o: object = {}) => {
  fs.mkdirSync(dir(), { recursive: true })
  const t = new Date(b.now).toISOString()
  fs.writeFileSync(path.join(dir(), 'state.json'), JSON.stringify({ state: 'failed', name: 'Sort the ferns', intent: 'Sort', createdAt: new Date(b.now - 60_000).toISOString(), updatedAt: t, lastTerminalAt: t, sessionId: 'cs1', respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }))
}
const all = () => (b.f.persist!() as { records: QuestRecord[] }).records
const rec = (id = KEY) => all().find((r) => r.nativeId === id)
const asks = (id = KEY) => Object.entries(b.view()).flatMap(([pane, l]) => l.filter((j) => j.id === id && !j.seen).map(() => pane))
const call = (name: RegExp, ...a: unknown[]) => { const h = new Map<string, (...x: unknown[]) => unknown>(); b.f.ipc!({ handle: (k: string, f: (...x: unknown[]) => unknown) => h.set(k, f), on: () => {} } as never); return [...h].find(([k]) => name.test(k))![1](null, ...a) }
const deal = (how: string, id = KEY) => {
  const j = b.view()['p1']!.find((x) => x.id === id)!
  if (how === 'dismissed') call(/hiredClear/, ['p1'], [{ pane: 'p1', id, attempt: j.attempt }])
  else call(/hiredSeen/, [j.key], [j.attempt])
}
const board = async () => {
  b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }])
  b.procs = []
  await b.scan(1)
}
const marked = (how: string) => (r: QuestRecord | undefined) => !!r && (how === 'dismissed' ? isCleared(r) : isSeen(r))

describe.each(['dismissed', 'opened'])('a Claude job, ended and %s', (how) => {
  it.each(['owner', 'itself'] as const)('its pane closed by %s: it stays away, marked, also after a restart', async (by) => {
    await board(); write(); await b.scan(2)
    expect(asks()).toEqual(['p1'])
    deal(how)
    b.now += 20_000
    b.eject('p1', 'P1 SITE', by)
    await b.scan(8)
    expect(asks()).toEqual([])
    expect(marked(how)(rec())).toBe(true)
    // The database is given the board's saved records on an import: the mark is in them.
    expect(marked(how)(savedHiredRecords({ records: all() }).find((r) => r.nativeId === KEY))).toBe(true)
    b.restart()
    await b.scan(8)
    expect(asks()).toEqual([])
    expect(marked(how)(rec())).toBe(true)
  })
  it('something new after it: it asks again', async () => {
    await board(); write(); await b.scan(2)
    deal(how)
    b.eject('p1', 'P1 SITE', 'owner')
    await b.scan(3)
    b.now += 60_000
    write()
    await b.scan(3)
    expect(asks()).toEqual([ORPHAN_DETACHED])
  })
  it('its file gone: its record goes too, and nothing asks', async () => {
    await board(); write(); await b.scan(2)
    deal(how)
    b.eject('p1', 'P1 SITE', 'owner')
    await b.scan(3)
    // One look that cannot read it is not that.
    fs.writeFileSync(path.join(dir(), 'state.json'), '')
    await b.scan(2)
    expect(rec()).toBeDefined()
    fs.rmSync(dir(), { recursive: true })
    await b.scan(3)
    expect([rec(), asks()]).toEqual([undefined, []])
  })
  it('a Codex job the same way: its rollout still there, it stays away', async () => {
    await board()
    const at = b.now + 1_000
    b.now += 2_000
    b.say('p1', [bash('t1', at - 500, 'codex exec "Title: Count the ferns" < /dev/null'), bashResult('t1', at, { task: 'bjob00001' })])
    b.rollout(CODEX, at, [meta(CODEX, '/w/site', at), started('turn-1', at + 100), asked('Title: Count the ferns', 'turn-1', at + 200), JSON.stringify({ timestamp: new Date(at + 300).toISOString(), type: 'event_msg', payload: { type: 'turn_aborted', turn_id: 'turn-1', reason: 'interrupted' } })])
    await b.scan(3)
    expect(asks(CODEX)).toEqual(['p1'])
    deal(how, CODEX)
    b.eject('p1', 'P1 SITE', 'itself')
    await b.scan(8)
    b.restart()
    await b.scan(8)
    expect(asks(CODEX)).toEqual([])
  })
})

it('one nobody dealt with still asks when its pane goes', async () => {
  await board(); write(); await b.scan(2)
  b.eject('p1', 'P1 SITE', 'owner')
  await b.scan(4)
  expect(asks()).toEqual([ORPHAN_DETACHED])
})

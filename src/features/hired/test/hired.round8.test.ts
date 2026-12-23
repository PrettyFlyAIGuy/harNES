/**
 * ROUND 8 OF THE QUEST ACCURACY WORK, hired jobs. The lifetime Codex total
 * (IN ALL / RECORDED) holds jobs on record only: an ephemeral run, a row shown
 * before its read ("reading"), a saved row not read again yet and a Claude job
 * are rows, never ids in a pane's tally (section 11). And an end line names
 * only the time its record proves: a Claude job gone with no end written says
 * "no word from it since" its last write, not an earlier turn's end.
 * Fixtures are synthetic, with placeholder text.
 */

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Main's pty module loads node-pty, built for Electron; nothing here has a pty.
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { newRecord, uncertainText } from '@core/quests'
import { addToTally, cleanTally, paneTotal } from '../core'
import { claudeJobEndedAt, claudeJobRow, type ClaudeJobState } from '../claudeJobs'
import { hiredRenderer } from '../renderer'
import { Board, L, asked, complete, meta, started, traffic } from './harness'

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
const HOUR = 60 * MIN
const SITE = '/Users/me/projects/site'
const S1 = '11111111-1111-4111-8111-111111111111'
const ID = '01a26a00-0000-7000-8000-000000000001'
const EPH = 'codex-ephemeral:1600:1797000000000'

type Persisted = { tally: Record<string, { ids: string[]; complete: boolean }> }
const tallyIds = (b: Board, paneId: string): string[] =>
  Object.entries((b.f.persist!() as Persisted).tally).filter(([k]) => k.startsWith(`${paneId}|`)).flatMap(([, v]) => v.ids)

describe('the lifetime tally holds jobs on record only', () => {
  it('core: an ephemeral run or a Claude job id is never added, and a saved tally holding one is cleaned on load', () => {
    const t = {}
    addToTally(t, 'p1', 0, [ID, EPH, 'claude-job:7178d1da'], true)
    expect(paneTotal(t, 'p1', 0)).toEqual({ count: 1, complete: true })
    const loaded = cleanTally({ 'p1|0': { ids: [ID, EPH, 'claude-job:7178d1da'], complete: true }, 'p1|1': { ids: [EPH], complete: false } })
    expect(loaded).toEqual({ 'p1|0': { ids: [ID], complete: true }, 'p1|1': { ids: [], complete: false } })
  })

  it('an ephemeral run under the pane is a row, not in its tally, and adds nothing to its total', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    const out = path.join(b.root, 'framing.json')
    b.procs = [{ pid: 1600, ppid: 100, command: `node /opt/homebrew/bin/codex exec --ephemeral -o ${out} -`, birth: 6 }]
    await b.scan(2)
    expect(b.view()['p1']!.map((j) => j.id)).toEqual(['codex-ephemeral:1600:6'])
    expect(tallyIds(b, 'p1')).toEqual([])
    // Round 8: a pane with a Codex row states its total, 0 jobs: the legend says RECORDED, never IN ALL.
    expect(b.snap().totals['p1']?.count).toBe(0)
    // Ended, and still not counted.
    fs.writeFileSync(out, 'placeholder answer\n')
    b.procs = []
    await b.scan(2)
    expect(b.view()['p1']![0]).toMatchObject({ id: 'codex-ephemeral:1600:6', state: 'ended-unknown' })
    expect(tallyIds(b, 'p1')).toEqual([])
    expect(b.snap().totals['p1']?.count).toBe(0)
  })

  it('a saved tally holding an ephemeral id: cleaned on restore, the total counts the job on record only', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }], {
      saved: { records: [], tally: { 'p1|0': { ids: [ID, EPH], complete: true } } },
    })
    expect(tallyIds(b, 'p1')).toEqual([ID])
    await b.scan(2)
    expect(tallyIds(b, 'p1')).toEqual([ID])
    expect(b.snap().totals['p1']!.count).toBe(1)
  })

  it('a row shown before its read ("reading") is not counted until its record is read', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }])
    b.deps.limits = { rollout: 4096 }
    const t = b.now - 3 * MIN
    const file = b.rollout(ID, t, [
      meta(ID, SITE, t), started('t1', t + 1), ...Array.from({ length: 8 }, (_, i) => traffic(3000, t + 10 + i)), asked('Title: Placeholder job', 't1', t + 100),
    ])
    b.procs = [{ pid: 300, ppid: 100, command: 'codex exec x', birth: t, holds: [file] }]
    await b.scan()
    expect(b.view()['p1']!.map((j) => [j.id, j.task])).toEqual([[ID, 'reading']])
    expect(tallyIds(b, 'p1')).not.toContain(ID)
    // Read on: once the record is read and proves the pane, it is counted.
    await b.scan(12)
    expect(b.view()['p1']!.map((j) => [j.id, j.task])).toEqual([[ID, 'Placeholder job']])
    expect(tallyIds(b, 'p1')).toEqual([ID])
  })

  it('a saved row not read again yet (held) is not counted from the save', async () => {
    const t0 = Date.now() - 30 * MIN
    const saved = newRecord('hired', ID, {
      attemptId: 'turn:t1', paneId: 'p1', ownerProof: 'ancestry', state: 'working', generation: 0, startedAt: t0, lastObservedAt: t0,
      extra: { agent: 'codex', route: 'process', file: '' },
    })
    const b = board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }], { saved: { records: [saved], tally: {} } })
    b.deps.limits = { rollout: 2048 }
    const file = b.rollout(ID, t0, [meta(ID, SITE, t0), started('t1', t0 + 1), ...Array.from({ length: 12 }, (_, i) => traffic(3000, t0 + 10 + i))])
    // The saved record names its file now, so it is followed (held until read).
    b.saved = { records: [{ ...saved, extra: { ...saved.extra, file } }], tally: {} }
    b.start()
    b.deps.limits = { rollout: 2048 }
    b.procs = []
    await b.scan()
    // Shown as saved, not read yet: not in the count.
    expect(b.view()['p1']!.map((j) => j.id)).toEqual([ID])
    expect(b.view()['p1']![0]!.checkedAt).toBeDefined()
    expect(tallyIds(b, 'p1')).not.toContain(ID)
  })

  it('an OWNER UNKNOWN row is in no pane\'s tally', async () => {
    const b = board([{ id: 'pa', slot: 1, cwd: SITE, sessionId: S1, pid: 100 }, { id: 'pb', slot: 2, cwd: SITE, sessionId: '22222222-2222-4222-8222-222222222222', pid: 200 }])
    const t = b.now - 10 * MIN
    // Two panes in one folder, nothing else ties it: timing at most, OWNER UNKNOWN.
    b.rollout(ID, t, [meta(ID, `${SITE}/sub`, t), started('t1', t + 1), asked('Title: Placeholder', 't1', t + 2), complete('t1', t + MIN, 'Done.')])
    await b.scan(2)
    expect(b.view()['pa']).toBeUndefined()
    expect(b.view()['pb']).toBeUndefined()
    expect(tallyIds(b, 'pa')).toEqual([])
    expect(tallyIds(b, 'pb')).toEqual([])
  })
})

describe('end lines name only what the record proves', () => {
  const state = (over: Partial<ClaudeJobState>): ClaudeJobState => ({
    id: '7178d1da', phase: 'working', name: 'Placeholder job', intent: 'placeholder', detail: null, answer: null, model: null,
    sessionId: null, cwd: SITE, createdAt: 1, updatedAt: null, lastTerminalAt: null, transcript: null, linkPane: null,
    ...over,
  } as ClaudeJobState)

  it('core: a Claude job gone with no end written ends at its last write, never an earlier turn\'s end', () => {
    const j = state({ updatedAt: 2_000, lastTerminalAt: 1_000 })
    expect(claudeJobEndedAt(j, 'lost-contact')).toBe(2_000)
    expect(claudeJobEndedAt(j, 'outcome-unknown')).toBe(2_000)
    expect(claudeJobRow(j, 'p1', 'lost-contact').finishedAt).toBe(2_000)
    // A recorded end: at its own time.
    expect(claudeJobEndedAt(state({ phase: 'stopped', updatedAt: 2_000, lastTerminalAt: 1_500 }), 'stopped')).toBe(1_500)
    expect(claudeJobEndedAt(j, 'working')).toBeNull()
  })

  it('in main: a resumed Claude job that goes silent says "no word from it since" its last write', async () => {
    const P = 'p23'
    const b = board([{ id: P, slot: 23, cwd: SITE, sessionId: S1, pid: 100 }])
    const lastWrite = b.now - 2 * HOUR
    const earlierEnd = b.now - 5 * HOUR
    fs.mkdirSync(path.join(b.claude, 'jobs', '7178d1da'), { recursive: true })
    fs.writeFileSync(path.join(b.claude, 'jobs', '7178d1da', 'state.json'), L({
      state: 'working', detail: 'placeholder', intent: 'placeholder intent', name: 'Placeholder job',
      respawnFlags: ['--plugin-dir', `/Users/me/.harnes/summon-link/${P}`],
      sessionId: '7178d1da-2fde-43d9-8bfa-e8c351840c7f', cwd: SITE, createdAt: new Date(b.now - 6 * HOUR).toISOString(),
      updatedAt: new Date(lastWrite).toISOString(), lastTerminalAt: new Date(earlierEnd).toISOString(),
    }))
    fs.mkdirSync(path.join(b.claude, 'sessions'), { recursive: true })
    const birth = Date.parse('Fri Dec 11 16:14:38 2026')
    fs.writeFileSync(path.join(b.claude, 'sessions', '777.json'), L({ pid: 777, kind: 'bg', jobId: '7178d1da', status: 'busy', procStart: 'Fri Dec 11 16:14:38 2026' }))
    b.procs = [{ pid: 777, ppid: 1, command: 'claude --bg', birth }]
    await b.scan()
    expect(b.view()[P]![0]).toMatchObject({ state: 'working' })
    b.procs = []
    await b.scan(2)
    const row = b.view()[P]![0]!
    expect(row).toMatchObject({ state: 'lost-contact', since: lastWrite })
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!(P).find((c) => c.key === 'hired-claude')!
    expect(uncertainText(camp.mercs[0]!.uncertain!)).toBe(uncertainText({ state: 'lost-contact', since: lastWrite }))
    // The same line from its saved record, after a restart.
    b.restart()
    const saved = (b.saved as { records: Array<{ nativeId: string; endedAt: number | null }> }).records.find((r) => r.nativeId === 'claude-job:7178d1da')!
    expect(saved.endedAt).toBe(lastWrite)
  })
})

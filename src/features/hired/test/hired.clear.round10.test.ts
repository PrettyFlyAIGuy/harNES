/**
 * ONE CLEAR RULE. A Claude job is NEEDS INPUT.
 * Its row's state is `left`, so the
 * rail's test (not running) counted it in CLEAR's hover as a finished quest,
 * while the handler (never a record still isActive) left it. Now the camp
 * says which rows CLEAR may take (QuestCamp.clearable, from clearableJob, the
 * handler's own rule), and the hover's count, the picks sent and the rows
 * that disappear are the same number. Fixtures are synthetic.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail, sweepPicks } from '../../../renderer/components/QuestRail'
import type { QuestCamp } from '../../../renderer/feature'
import { ACTIVE_STATES, ENDED_STATES, ORPHAN_DETACHED, ORPHAN_UNKNOWN, UNKNOWN_STATES, isActive, type QuestState } from '@core/quests'
import { questJournal } from '@core/subagents'
import type { Mercenary, Session } from '@shared/types'
import { Board, L, asked, bash, bashResult, complete, meta, started } from './harness'
import { hiredRenderer, campsFor } from '../renderer'
import { clearableJob, hiredStateOf, type HiredJob, type HiredState } from '../core'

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
const P23 = 'c11d2c18-a845-4adb-b642-30b78c9c0794'
const S1 = '11111111-1111-4111-8111-111111111111'
const AFF = '/Users/me/projects/birdhouse'

/** The number CLEAR's hover gives, or null with no CLEAR drawn. */
const hoverCount = (html: string): number | null => {
  const n = / data-clear="(\d+)"/.exec(html)?.[1]
  return n === undefined ? null : Number(n)
}
const rail = (paneId: string, camps: QuestCamp[], orphan = false) =>
  renderToStaticMarkup(createElement(QuestRail, {
    sessions: orphan ? [] : [{ id: paneId, slot: 23, title: 'P23', agentId: 'claude', mercs: [] } as unknown as Session],
    activeId: orphan ? null : paneId, mode: 'all', onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
    camps: () => (orphan ? [] : camps), orphanCamps: (id: string) => (orphan && id === paneId ? camps : []),
  } as never))
/** The picks CLEAR sends for these camps: the rows its sections draw, by the same rule as the hover. */
const picksOf = (paneId: string, camps: QuestCamp[]) => {
  const j = questJournal(camps.map((c) => ({ kind: c.key, mercs: c.mercs, stalled: c.stalled })))
  return sweepPicks(paneId, [...j.done, ...j.stalled, ...j.history], (k) => camps.find((c) => c.key === k))
}

describe('a Claude job awaiting input beside a finished Codex job', () => {
  it('the hover counts only what CLEAR takes, and that many rows disappear', async () => {
    const b = board([{ id: P23, slot: 23, cwd: AFF, sessionId: S1, pid: 100 }])
    const jobTranscript = path.join(b.claude, 'projects', '-Users-me-projects-airdhouse', '069a4d89-4346-4e1e-8af0-6e46ec257aff.jsonl')
    const jobDir = path.join(b.claude, 'jobs', '069a4d89')
    fs.mkdirSync(jobDir, { recursive: true })
    fs.writeFileSync(path.join(jobDir, 'state.json'), JSON.stringify({
      state: 'blocked', needs: 'placeholder question', detail: 'placeholder', intent: 'placeholder intent', name: 'Placeholder job',
      respawnFlags: ['--plugin-dir', `/Users/me/.harnes/summon-link/${P23}`, '--model', 'opus'], linkScanPath: jobTranscript,
      sessionId: '069a4d89-4346-4e1e-8af0-6e46ec257aff', cwd: AFF, createdAt: '2026-12-11T00:53:31.843Z', updatedAt: '2026-12-11T07:46:03.019Z',
      firstTerminalAt: '2026-12-11T00:58:53.844Z',
    }))
    b.write(jobTranscript, [L({ type: 'user', timestamp: new Date(b.now - 2 * HOUR).toISOString(), message: { content: 'placeholder' } })])
    // A Codex job the pane launched, its turn over: a row CLEAR may take.
    const ID = '01a26b00-0000-7000-8000-0000000000a1'
    const t = b.now - 30 * MIN
    b.say(P23, [bash('toolu_a', t - 2000, `cd ${AFF} && codex exec "Title: one"`), bashResult('toolu_a', t - 1000, { task: 'b0000a1aa' })])
    b.rollout(ID, t, [meta(ID, AFF, t), started('t1', t + 1000), asked('Title: Placeholder', 't1', t + 2000), complete('t1', t + 5 * MIN, 'One.')])
    await b.scan(2)
    const before = b.view()[P23]!
    expect(before.find((j) => j.agent === 'claude')).toMatchObject({ id: 'claude-job:069a4d89', state: 'needs-input' })
    expect(before.length).toBe(2)

    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camps = ui.questCamps!(P23)
    const shown = hoverCount(rail(P23, camps))
    const picks = picksOf(P23, camps)
    // The job awaiting input is neither counted nor picked.
    expect(picks.map((p) => p.id)).not.toContain('claude-job:069a4d89')
    expect(shown).toBe(picks.length)
    expect(shown).toBe(1)
    b.ipc().get('harnes:hiredClear')!({}, [P23], picks.filter((p) => p.camp === 'hired' || p.camp === 'hired-claude').map(({ pane, id, attempt }) => ({ pane, id, attempt })))
    const after = b.view()[P23] ?? []
    expect(before.length - after.length).toBe(shown)
    expect(after.map((j) => j.id)).toEqual(['claude-job:069a4d89'])
  })
})

describe('the rule is the handler\'s', () => {
  it('clearableJob is "not isActive" for every record state, through the row state the record is drawn as', () => {
    for (const s of [...ACTIVE_STATES, ...ENDED_STATES, ...UNKNOWN_STATES] as QuestState[]) {
      expect([s, clearableJob({ state: hiredStateOf(s) })]).toEqual([s, !isActive({ state: s })])
    }
  })

  const STATES: HiredState[] = ['working', 'needs-input', 'done', 'failed', 'stopped', 'lost-contact', 'outcome-unknown', 'ended-unknown']
  const job = (id: string, state: HiredState, agent: 'codex' | 'claude', owner: HiredJob['owner'] = null): HiredJob => ({
    id, key: `hired||${id}`, paneId: 'p1', task: `Job ${id}`, prompt: null, lastCommand: null, answer: null, model: null, effort: null, provider: null,
    file: '', agent, state, startedAt: Date.now() - HOUR, finishedAt: state === 'working' || state === 'needs-input' ? null : Date.now() - MIN,
    attempt: `turn:${id}`, seen: false, ...(owner ? { owner } : {}),
  } as unknown as HiredJob)
  const clearableCount = (jobs: HiredJob[]) => jobs.filter(clearableJob).length

  it('every state, both camps, in a pane: the hover is the number of rows the handler would take', () => {
    const jobs = STATES.flatMap((s, i) => [job(`c${i}`, s, 'codex'), job(`k${i}`, s, 'claude')])
    const camps = campsFor(jobs, new Map(jobs.map((j) => [j.id, j])), null)
    const html = rail('p1', camps)
    expect(hoverCount(html)).toBe(clearableCount(jobs))
    expect(picksOf('p1', camps).length).toBe(clearableCount(jobs))
    expect(picksOf('p1', camps).map((p) => p.id)).not.toEqual(expect.arrayContaining(['c1']))
  })

  for (const [orphan, state] of [[ORPHAN_DETACHED, 'detached'], [ORPHAN_UNKNOWN, 'unknown']] as const) {
    it(`the ${state === 'detached' ? 'DETACHED' : 'OWNER UNKNOWN'} window: a job still at work or awaiting input is drawn \`left\` and is never counted`, () => {
      const jobs = STATES.map((s, i) => job(`o${i}`, s, i % 2 ? 'claude' : 'codex', { state, label: 'P9' }))
      const camps = campsFor(jobs, new Map(jobs.map((j) => [j.id, j])), null)
      // Every row is drawn `left` here, whatever its job is doing.
      expect(camps.flatMap((c) => c.mercs).every((m: Mercenary) => m.state === 'left')).toBe(true)
      const html = rail(orphan, camps, true)
      expect(hoverCount(html)).toBe(clearableCount(jobs))
      expect(clearableCount(jobs)).toBe(STATES.length - 2)
    })
  }
})

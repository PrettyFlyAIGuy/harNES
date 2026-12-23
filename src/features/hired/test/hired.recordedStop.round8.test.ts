/**
 * A RECORDED STOP IS A PROVED STOP. A Codex turn whose rollout
 * records the abort, and a Claude job whose own state file says `stopped`,
 * read "its session ended after HH:MM": the record proves the stop at that
 * time and no session ended. They read STOPPED, "stopped at HH:MM", placed and
 * moving on as a notice-proved stop does. The saved cause says so
 * (core/quests recordedStopCause). Hovers say what each time is. Fixtures are
 * synthetic, in the shapes Codex and Claude Code write.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
import { SESSION_ENDED_CAUSE, isRecordedStop } from '@core/quests'
import { isStopped, mercWord, outcomeText, questJournal, seenOnSight } from '@core/subagents'
import { asMerc, type HiredJob } from '../core'
import { hiredRenderer, timeTitleOf } from '../renderer'
import { Board, aborted, asked, bash, bashResult, meta, started } from './harness'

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
const S1 = '11111111-1111-4111-8111-111111111111'
const ID = '019a0000-0000-7000-8000-00000000ab01'
const clock = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

describe('a Codex turn whose rollout records the abort', () => {
  it('saves a recorded-stop cause and reads STOPPED, "stopped at" the abort, in NEEDS ATTENTION until opened', async () => {
    const b = board([{ id: 'p1', slot: 1, cwd: '/p/site', sessionId: S1, pid: 100 }])
    const t = b.now - 30 * MIN
    const end = t + 7 * MIN
    b.rollout(ID, t, [meta(ID, '/p/site', t), started('t1', t + 1000), asked('Title: Placeholder abort check', 't1', t + 2000), aborted('t1', end)])
    b.say('p1', [bash('toolu_ab', t - 2000, 'codex exec "Title: Placeholder abort check"'), bashResult('toolu_ab', t - 1000, { task: 'b0000abab' })])
    await b.scan()
    const job = b.view()['p1']!.find((j) => j.id === ID)!
    expect(job.state).toBe('stopped')
    expect(isRecordedStop(job.cause)).toBe(true)
    expect(job.finishedAt).toBe(end)
    const ui = hiredRenderer.useFeature({ snap: { features: { hired: b.snap() } } } as never)
    const camp = ui.questCamps!('p1').find((c) => c.key === 'hired')!
    const m = camp.mercs.find((x) => x.agentId === ID)!
    expect(m.stopped).toBeUndefined()
    expect(m.outcome).toEqual({ state: 'stopped', at: end })
    expect(mercWord(m)).toBe('STOPPED')
    expect(camp.peek!(m)).toBe(`stopped at ${clock(end)}`)
    // Placed as a notice-proved stop: NEEDS ATTENTION, and not moved on by being seen in the list.
    expect(isStopped(m)).toBe(true)
    expect(seenOnSight(m)).toBe(false)
    expect(questJournal([{ kind: 'hired', mercs: [m] }]).stalled).toHaveLength(1)
  })
})

describe('the row for each kind of stop', () => {
  const T = Date.parse('2026-12-11T19:40:00')
  const job = (over: Partial<HiredJob>): HiredJob => ({ id: 'j1', paneId: 'p1', route: 'launch', task: 'Placeholder', prompt: null, state: 'stopped', startedAt: T - MIN, finishedAt: T, answer: null, lastCommand: null, model: null, effort: null, file: '/f', ...over } as HiredJob)
  it('a Claude job stopped by its own state file, saved before causes were kept: a proved stop', () => {
    const m = asMerc(job({ agent: 'claude', cause: null }))
    expect(m.outcome).toEqual({ state: 'stopped', at: T })
    expect(outcomeText(m.outcome!)).toBe(`stopped at ${clock(T)}`)
  })
  it('an end proved only by its session going away: "its session ended after"', () => {
    const m = asMerc(job({ cause: SESSION_ENDED_CAUSE }))
    expect(m.stopped).toEqual({ at: T, by: 'session' })
    expect(m.outcome).toBeUndefined()
  })
  it('harNES\'s quit on a recorded teardown keeps its time', () => {
    expect(asMerc(job({ quitAt: T })).stopped).toEqual({ at: T, by: 'harNES' })
  })
  it('hovers: a recorded failure is its end; a run found ended by a look says so', () => {
    const when = new Date(T).toLocaleString()
    expect(timeTitleOf(job({ state: 'failed', agent: 'claude' }), asMerc(job({ state: 'failed', agent: 'claude' })))).toBe(`Failed ${when}`)
    const eph = job({ id: 'codex-ephemeral:1:2', state: 'ended-unknown' })
    expect(timeTitleOf(eph, asMerc(eph))).toBe(`Found ended ${when}; outcome not on record`)
    const lost = job({ state: 'lost-contact', since: T })
    expect(timeTitleOf(lost, asMerc(lost))).toBeUndefined()
  })
})

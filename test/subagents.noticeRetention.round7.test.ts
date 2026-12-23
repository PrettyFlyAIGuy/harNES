/**
 * THE CURRENT ATTEMPT'S NOTICE IS KEPT. Notices are kept per call, at most 20 calls per
 * helper; 20 later notices for other calls evicted the one that ends the
 * current attempt, and the helper read as still at work. Its calls are kept
 * until a newer launch supersedes it; the rest stay bounded.
 */
import { emptyParentFacts, foldParentRecords, helperVerdict, noticeCandidates, type HelperLaunch, type HelperNotice } from '@core/subagents'

const KEY = '7e00000000000001'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const launch = (toolUseId: string, at: number): HelperLaunch => ({ key: KEY, agentId: `a${KEY}`, toolUseId, at, title: 'Placeholder', teammate: false, name: null })
const notice = (toolUseId: string, at: number): HelperNotice => ({ key: KEY, toolUseId, status: 'completed', at, event: `ev-${toolUseId}-${at}`, outputFile: null, via: 'enqueue' })

function facts25() {
  const f = emptyParentFacts()
  foldParentRecords(f, { notices: [], launch: launch('toolu_cur', T0), team: [] })
  foldParentRecords(f, { notices: [notice('toolu_cur', T0 + 1_000)], launch: null, team: [] })
  // 25 later notices, each for another call (stale calls of earlier launches, delivered late).
  for (let i = 0; i < 25; i++) foldParentRecords(f, { notices: [notice(`toolu_old${i}`, T0 + 2_000 + i)], launch: null, team: [] })
  return f
}

describe('notices kept per call', () => {
  it('keep the current attempt\'s notice through 25 later notices for other calls', () => {
    const f = facts25()
    const kept = noticeCandidates(f, KEY)
    expect(kept.some((n) => n.toolUseId === 'toolu_cur')).toBe(true)
    // The verdict still finds it: DONE, by its notice, on the current attempt.
    const v = helperVerdict({ activity: null, notices: kept, lastWriteMs: T0 + 900, launchToolUseId: 'toolu_cur', launchAt: T0 } as never)
    // Round 12: no record read, so no delivery to name the attempt by (never the launch call).
    expect(v).toMatchObject({ state: 'done', by: 'notice', attempt: null })
  })

  it('bound the other calls', () => {
    const calls = Object.keys(facts25().noticesByCall![KEY]!)
    expect(calls).toContain('toolu_cur')
    expect(calls.filter((c) => c !== 'toolu_cur')).toHaveLength(20)
    // The oldest others went first.
    expect(calls).not.toContain('toolu_old0')
    expect(calls).toContain('toolu_old24')
  })

  it('let the old attempt\'s notice go once a newer launch supersedes it', () => {
    const f = facts25()
    foldParentRecords(f, { notices: [], launch: launch('toolu_next', T0 + 10_000), team: [] })
    for (let i = 0; i < 25; i++) foldParentRecords(f, { notices: [notice(`toolu_more${i}`, T0 + 20_000 + i)], launch: null, team: [] })
    const calls = Object.keys(f.noticesByCall![KEY]!)
    expect(calls).not.toContain('toolu_cur')
    expect(calls).toHaveLength(20)
  })
})

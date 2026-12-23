/**
 * NOTICES KEPT PER ATTEMPT, CHOSEN AFTER BINDING.
 * A notice for an old call, delivered late with a later producer time, must
 * not displace the current attempt's notice before attribution rejects it.
 * Constructed: helper relaunched (call B after call A); A's notice arrives last.
 */
import { emptyParentFacts, foldParentRecords, helperVerdict, isParentFacts, linkedCalls, noticeCandidates, type HelperEvidence, type HelperNotice } from '@core/subagents'

const KEY = '0123456789abcdef'
const T = Date.parse('2026-12-11T10:00:00Z')
const notice = (call: string, at: number, status: HelperNotice['status'] = 'completed'): HelperNotice =>
  ({ key: KEY, toolUseId: call, status, at, event: `ev:${call}:${at}`, outputFile: null, via: 'enqueue' })

function facts(order: HelperNotice[]) {
  const f = emptyParentFacts()
  foldParentRecords(f, { notices: [], launch: { key: KEY, agentId: `a${KEY}`, toolUseId: 'toolu_A', at: T, title: null, teammate: false, name: null }, team: [] })
  foldParentRecords(f, { notices: [], launch: { key: KEY, agentId: `a${KEY}`, toolUseId: 'toolu_B', at: T + 60_000, title: null, teammate: false, name: null }, team: [] })
  for (const n of order) foldParentRecords(f, { notices: [n], launch: null, team: [] })
  return f
}

const evidence = (f: ReturnType<typeof facts>, over: Partial<HelperEvidence> = {}): HelperEvidence => ({
  teammate: false, hasOutput: true, activity: null, notice: f.notices[KEY] ?? null, notices: noticeCandidates(f, KEY),
  metaFinished: false, metaWrittenMs: null, lastWriteMs: null, agentSince: null,
  launchToolUseId: f.launches[KEY]!.toolUseId, launchAt: f.launches[KEY]!.at, linkedToolUseIds: linkedCalls(f, KEY, null),
  ...over,
})

describe('a late notice for the old call', () => {
  it('the current attempt\'s notice still decides: DONE on call B, not left at work', () => {
    // B completes at +120 s; A's notice, timed later (+180 s, a delayed failure), is read after it.
    const f = facts([notice('toolu_B', T + 120_000), notice('toolu_A', T + 180_000, 'failed')])
    // The one slot now holds A's: alone it would be rejected and the helper left with no end.
    expect(f.notices[KEY]!.toolUseId).toBe('toolu_A')
    const alone = helperVerdict(evidence(f, { notices: undefined }))
    expect(alone.by).not.toBe('notice')
    const v = helperVerdict(evidence(f))
    expect(v).toMatchObject({ state: 'done', by: 'notice' })
    expect(v.notice?.toolUseId).toBe('toolu_B')
  })

  it('kept per call, newest per call, and read back from a checkpoint', () => {
    const f = facts([notice('toolu_B', T + 120_000), notice('toolu_A', T + 180_000, 'failed'), notice('toolu_B', T + 130_000, 'killed')])
    expect(Object.keys(f.noticesByCall![KEY]!).sort()).toEqual(['toolu_A', 'toolu_B'])
    expect(f.noticesByCall![KEY]!['toolu_B']!.status).toBe('killed')
    expect(isParentFacts(JSON.parse(JSON.stringify(f)))).toBe(true)
    expect(isParentFacts({ ...f, noticesByCall: { [KEY]: { x: { bad: true } } } })).toBe(false)
  })
})

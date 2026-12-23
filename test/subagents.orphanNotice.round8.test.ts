/**
 * "DIDN'T FINISH BEFORE THE PREVIOUS SESSION ENDED". Claude Code writes this stopped notice when the NEXT session
 * starts, for a helper with no completion record. Its time is that new
 * session's start, not the helper's end: helpers on a real board showed the notice's time as
 * their end, hours to a day
 * after their last write. The helper's session ended after its last write;
 * no end time is saved or shown, and the notice only places the record.
 * An earlier kill or failure keeps its proven time. Placeholders only.
 */
import { describe, it, expect } from 'vitest'
import {
  activityFromAgentEntries, emptyParentFacts, foldParentRecords, helperMerc, helperVerdict, noticeCandidates, noticesInEnvelope,
  parentRecords, stoppedText, type HelperEvidence,
} from '@core/subagents'
import { newRecord, recordMerc, retainRecords } from '../src/core/quests'
import { endTitle } from '../src/renderer/components/QuestRail'

const AGENT = 'ad584ba4f781d92ad'
const KEY = 'd584ba4f781d92ad'
const T0 = Date.parse('2026-11-22T08:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const LAST_WRITE = T0 + 52 * 60_000
const NOTICE_AT = T0 + 19 * 3_600_000
const hhmm = (t: number) => { const d = new Date(t); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

/** The orphan notice as Claude Code writes it: no tool-use id, the summary in its own words. */
const orphanText = `<task-notification>\n<task-id>${AGENT}</task-id>\n<output-file>/tmp/x.output</output-file>\n<status>stopped</status>\n<summary>Background agent "Placeholder check" didn't finish before the previous session ended</summary>\n<note>[note]</note>\n</task-notification>`
const orphanRow = JSON.stringify({ type: 'user', timestamp: new Date(NOTICE_AT).toISOString(), uuid: 'o1', origin: { kind: 'task-notification' }, message: { role: 'user', content: orphanText } })
const launchRow = JSON.stringify({
  type: 'user', timestamp: at(0), uuid: 'l1',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_L', content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Placeholder check' },
})
const killedRow = (ms: number) => JSON.stringify({
  type: 'queue-operation', operation: 'enqueue', timestamp: at(ms),
  content: `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>toolu_L</tool-use-id>\n<status>killed</status>\n<summary>Agent "Placeholder check" was stopped by Claude</summary>\n</task-notification>`,
})

const child = activityFromAgentEntries([
  { type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } },
  { type: 'assistant', timestamp: new Date(LAST_WRITE).toISOString(), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
])

function evidence(lines: string[]): HelperEvidence {
  const f = emptyParentFacts()
  for (const l of lines) foldParentRecords(f, parentRecords(l))
  const launch = f.launches[KEY] ?? null
  return {
    teammate: false, hasOutput: true, activity: child, notice: f.notices[KEY] ?? null, notices: noticeCandidates(f, KEY),
    metaFinished: false, metaWrittenMs: null, lastWriteMs: LAST_WRITE, agentSince: null,
    launchToolUseId: launch?.toolUseId ?? null, launchAt: launch?.at ?? null, linkedToolUseIds: ['toolu_L'],
  }
}

const merc = (e: HelperEvidence) => helperMerc({
  agentId: AGENT, label: 'Placeholder check', meta: { agentType: null, model: null, parentAgentId: null } as never,
  activity: child, read: false, verdict: helperVerdict(e), lastWriteMs: LAST_WRITE,
} as never)

describe('the orphan stopped notice', () => {
  it('is told apart from other stopped notices by its summary', () => {
    expect(noticesInEnvelope(orphanText, NOTICE_AT, 'enqueue')[0]).toMatchObject({ status: 'stopped', orphan: true, toolUseId: null })
    const plain = orphanText.replace("didn't finish before the previous session ended", 'was stopped')
    expect(noticesInEnvelope(plain, NOTICE_AT, 'enqueue')[0]!.orphan).toBeUndefined()
  })

  it('ends the helper as its session ended, after its last write, with no end time', () => {
    const v = helperVerdict(evidence([launchRow, orphanRow]))
    expect(v).toMatchObject({ state: 'session-ended', at: LAST_WRITE, by: 'notice', noEnd: true })
    const m = merc(evidence([launchRow, orphanRow]))
    expect(m.state).toBe('left')
    expect(m.finishedAt).toBeNull()
    expect(m.stopped).toEqual({ at: LAST_WRITE, by: 'session' })
    expect(m.outcome).toBeUndefined()
    expect(stoppedText(m.stopped!)).toBe(`its session ended after ${hhmm(LAST_WRITE)}`)
    // The hover matches: its last write, never the notice's time.
    expect(endTitle(m)).toContain('its session ended after')
    expect(endTitle(m)).toContain(new Date(LAST_WRITE).toLocaleString())
    expect(endTitle(m)).not.toContain(new Date(NOTICE_AT).toLocaleString())
  })

  it('an earlier kill keeps its proven time', () => {
    const v = helperVerdict(evidence([launchRow, killedRow(53 * 60_000), orphanRow]))
    expect(v).toMatchObject({ state: 'killed', at: T0 + 53 * 60_000 })
    expect(v.noEnd).toBeUndefined()
  })
})

describe('its record', () => {
  const saved = () => newRecord('helper', KEY, {
    sessionId: 's1', paneId: 'p1', ownerProof: 'session-record', title: 'Placeholder check', state: 'stopped',
    cause: 'its session ended', endedAt: null, lastObservedAt: NOTICE_AT + 3_600_000,
    extra: { agentId: AGENT, endedAfter: LAST_WRITE, agesFrom: NOTICE_AT },
  })

  it('draws from the records as the live read does: its session ended after its last write, no end time', () => {
    const m = recordMerc(saved())
    expect(m.finishedAt).toBeNull()
    expect(m.stopped).toEqual({ at: LAST_WRITE, by: 'session' })
    expect(m.outcome).toBeUndefined()
  })

  it('is placed by the notice that proved it, never its read time', () => {
    const later = newRecord('helper', 'eeee000000000001', { sessionId: 's1', state: 'done', endedAt: NOTICE_AT + 60_000, lastObservedAt: NOTICE_AT + 60_000 })
    const earlier = newRecord('helper', 'eeee000000000002', { sessionId: 's1', state: 'done', endedAt: NOTICE_AT - 60_000, lastObservedAt: NOTICE_AT - 60_000 })
    const kept = retainRecords([saved(), later, earlier], 2).map((r) => r.nativeId)
    expect(kept).toEqual(['eeee000000000001', KEY])
  })
})

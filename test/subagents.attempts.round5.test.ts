/**
 * HELPER ATTEMPTS, KEPT APART (round 5, finding 2). SendMessage evidence is
 * per attempt, and a name points at one launch until a later launch reuses it.
 *
 * Real case: a session launched two different helpers named `logos`; then comes a name-only idle
 * after the second launch. Scrubbed in test/fixtures/logos-p24/parent.jsonl.
 */
import fs from 'node:fs'
import path from 'node:path'
import { agentKey, emptyParentFacts, foldParentRecords, helperVerdict, linkedCalls, parentRecords, teamFor, type HelperEvidence } from '@core/subagents'

const lines = fs.readFileSync(path.join(__dirname, 'fixtures/logos-p24/parent.jsonl'), 'utf8').split('\n').filter(Boolean)
const first = agentKey('alogos-41d90baeef3168db')!
const second = agentKey('alogos-074eb372669348af')!

function facts() {
  const f = emptyParentFacts()
  for (const l of lines) foldParentRecords(f, parentRecords(l))
  return f
}

const evidence = (f: ReturnType<typeof facts>, key: string, over: Partial<HelperEvidence> = {}): HelperEvidence => {
  const launch = f.launches[key]!
  const team = teamFor(f, key, launch.name)
  return {
    teammate: true, hasOutput: true, activity: null, notice: null,
    idle: team?.idle ?? null, shutdown: team?.shutdown ?? null,
    metaFinished: false, metaWrittenMs: null, lastWriteMs: null, agentSince: null,
    launchToolUseId: launch.toolUseId, launchAt: launch.at, linkedToolUseIds: linkedCalls(f, key, launch.name),
    ...over,
  }
}

describe('two helpers named logos', () => {
  it('both launches are read, under the one name', () => {
    const f = facts()
    expect(f.launches[first]?.name).toBe('logos')
    expect(f.launches[second]?.name).toBe('logos')
    expect(f.nameLaunches?.['logos']?.map((l) => l.key)).toEqual([first, second])
  })

  it('the name-only idle goes to the second launch only', () => {
    const f = facts()
    expect(teamFor(f, second, 'logos')?.idle?.at).toBe(Date.parse('2026-12-11T23:27:53.351Z'))
    expect(teamFor(f, first, 'logos')).toEqual({ idle: null, shutdown: null })
  })

  it('the first helper reads ENDED, outcome unknown, from its own record, never IDLE', () => {
    const f = facts()
    // Its file stopped before the current process was born; it last answered at rest.
    const lastWrite = Date.parse('2026-12-11T01:00:00Z')
    const v = helperVerdict(evidence(f, first, {
      lastWriteMs: lastWrite, agentSince: Date.parse('2026-12-11T20:00:00Z'),
      activity: { atRest: true, stopReason: 'end_turn', lastAssistantAt: lastWrite } as HelperEvidence['activity'],
    }))
    expect(v.state).toBe('ended-unknown')
    // With its process still running, the second's idle still does not make it IDLE.
    const alive = helperVerdict(evidence(f, first, { lastWriteMs: lastWrite, agentSince: Date.parse('2026-12-10T20:00:00Z') }))
    expect(alive.state).not.toBe('idle')
  })

  it('the second helper reads IDLE from that idle', () => {
    const f = facts()
    const v = helperVerdict(evidence(f, second, { lastWriteMs: Date.parse('2026-12-11T23:27:53Z'), agentSince: Date.parse('2026-12-11T20:00:00Z') }))
    expect(v.state).toBe('idle')
  })
})

describe('SendMessage evidence per attempt', () => {
  const launch = (id: string, tool: string, at: string) => JSON.stringify({
    type: 'user', timestamp: at,
    message: { role: 'user', content: [{ tool_use_id: tool, type: 'tool_result', content: [{ type: 'text', text: '[text:1]' }] }] },
    toolUseResult: { status: 'teammate_spawned', agentId: id, name: 'scout' },
  })
  const send = (tool: string, to: string, at: string) => JSON.stringify({
    type: 'assistant', timestamp: at,
    message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name: 'SendMessage', input: { to, message: '[text:1]' } }] },
  })
  const a = 'ascout-aaaaaaaaaaaaaaaa'
  const b = 'ascout-bbbbbbbbbbbbbbbb'
  const build = () => {
    const f = emptyParentFacts()
    for (const l of [
      launch(a, 'toolu_launchA', '2026-12-11T10:00:00Z'),
      send('toolu_toA_byname', 'scout', '2026-12-11T10:05:00Z'),
      send('toolu_toA_byid', a, '2026-12-11T10:06:00Z'),
      launch(b, 'toolu_launchB', '2026-12-11T11:00:00Z'),
      send('toolu_toB_byname', 'scout', '2026-12-11T11:05:00Z'),
    ]) foldParentRecords(f, parentRecords(l))
    return f
  }
  it('a send by name before a later launch is the earlier attempt’s, and never links the later one', () => {
    const f = build()
    expect(linkedCalls(f, agentKey(b)!, 'scout')).toEqual(['toolu_launchB', 'toolu_toB_byname'])
    expect(linkedCalls(f, agentKey(a)!, 'scout')).toEqual(['toolu_launchA', 'toolu_toA_byid', 'toolu_toA_byname'])
  })
  it('a delayed notice for the earlier send cannot close the newer launch', () => {
    const f = build()
    const key = agentKey(b)!
    const l = f.launches[key]!
    const v = helperVerdict({
      teammate: false, hasOutput: true, activity: null,
      notice: { key, toolUseId: 'toolu_toA_byname', status: 'completed', at: Date.parse('2026-12-11T11:10:00Z'), event: 'e1', outputFile: null, via: 'result' } as HelperEvidence['notice'],
      idle: null, shutdown: null, metaFinished: false, metaWrittenMs: null, lastWriteMs: null, agentSince: null,
      launchToolUseId: l.toolUseId, launchAt: l.at, linkedToolUseIds: linkedCalls(f, key, 'scout'),
    })
    expect(v.state).toBe('working')
  })
  it('a send to an id before that id was launched again belongs to the earlier launch', () => {
    const f = emptyParentFacts()
    for (const l of [
      launch(a, 'toolu_L1', '2026-12-11T10:00:00Z'),
      send('toolu_old', a, '2026-12-11T10:05:00Z'),
      launch(a, 'toolu_L2', '2026-12-11T12:00:00Z'),
    ]) foldParentRecords(f, parentRecords(l))
    expect(linkedCalls(f, agentKey(a)!, 'scout')).toEqual(['toolu_L2'])
  })
})
